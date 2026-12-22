/// <reference types="vitest/config" />
import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { defineConfig, type Plugin } from 'vite';

// Rapier's -compat package inlines its WebAssembly as a 2 MB base64 string; ship the byte-identical .wasm file instead
// (~210 KB less gzipped, streaming compilation). The build fails if the two ever differ, so the browser runs exactly
// the binary the tests run.
function rapierWasmFile(): Plugin {
  let swapped = false;
  return {
    name: 'rapier-wasm-file',
    apply: 'build',
    transform(code, id) {
      if (!/rapier3d-compat[\\/]rapier\.mjs$/.test(id)) return;
      swapped = true;
      const inline = /\b[\w$]+\.toByteArray\("([A-Za-z0-9+/=]{100000,})"\)\.buffer/g;
      const found = [...code.matchAll(inline)];
      const wasm = readFileSync(join(dirname(id), 'rapier_wasm3d_bg.wasm'));
      if (found.length !== 1 || !Buffer.from(found[0][1], 'base64').equals(wasm)) {
        this.error('rapier-wasm-file: the inline WebAssembly in rapier.mjs is not the shipped .wasm; update this plugin');
      }
      const ref = this.emitFile({ type: 'asset', name: 'rapier_wasm3d_bg.wasm', source: wasm });
      return code.replace(found[0][0], () => `{ module_or_path: import.meta.ROLLUP_FILE_URL_${ref} }`);
    },
    buildEnd(err) {
      if (!err && !swapped) this.error('rapier-wasm-file: rapier.mjs was not in the build (package layout changed?); update this plugin');
    },
  };
}

// boot.ts loads the menu (main.ts) with a dynamic import (so a failed download can be reported), and the menu loads the
// game (game.ts) when something is launched. index.html preloads the menu's chunks, alongside the boot module, and
// prefetches the game's and the .wasm: fetched when the page is idle, so they are ready by then.
function preloadGame(): Plugin {
  return {
    name: 'preload-game',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(_html, { bundle, chunk: entry }) {
        if (!bundle || !entry) return;
        if (!entry.dynamicImports.length) throw new Error('preload-game: the entry no longer imports the game dynamically; update this plugin');
        const game = Object.values(bundle).find((c) => c.type === 'chunk' && c.facadeModuleId?.endsWith('/src/game.ts'));
        if (!game) throw new Error('preload-game: no chunk for src/game.ts; update this plugin');
        const seen = new Set([entry.fileName, ...entry.imports]);
        const withImports = (f: string): string[] => {
          const c = bundle[f];
          if (c?.type !== 'chunk' || seen.has(f)) return [];
          seen.add(f);
          return [f, ...c.imports.flatMap(withImports)];
        };
        const menuFiles = entry.dynamicImports.flatMap(withImports), gameFiles = withImports(game.fileName);
        const wasm = Object.values(bundle).filter((a) => a.type === 'asset' && a.fileName.endsWith('.wasm'));
        return [
          ...menuFiles.map((f) => ({ tag: 'link', attrs: { rel: 'modulepreload', crossorigin: true, href: `./${f}` }, injectTo: 'head' as const })),
          ...gameFiles.map((f) => ({ tag: 'link', attrs: { rel: 'prefetch', as: 'script', crossorigin: true, href: `./${f}` }, injectTo: 'head' as const })),
          ...wasm.map((a) => ({ tag: 'link', attrs: { rel: 'prefetch', as: 'fetch', crossorigin: true, href: `./${a.fileName}` }, injectTo: 'head' as const })),
        ];
      },
    },
  };
}

const MODEL_DIR = 'public/cars';
function carModels(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const id of readdirSync(MODEL_DIR)) {
    const file = `${MODEL_DIR}/${id}/model.glb`;
    try { out[`cars/${id}/model.glb`] = createHash('sha256').update(readFileSync(file)).digest('hex').slice(0, 12); } catch { /* no model */ }
  }
  return out;
}
const CAR_MODELS = carModels();

// Writes dist/sw.js (from src/sw.js) with the list of every built file to precache, and a version that changes
// whenever any of them does, so a new deploy installs a new service worker.
// Not precached: car models (kept on first use by sw.js), trained policies and ghost laps (left to the network).
function serviceWorker(): Plugin {
  let root = '', outDir = '';
  return {
    name: 'service-worker',
    apply: 'build',
    configResolved(config) { root = config.root; outDir = resolve(root, config.build.outDir); },
    closeBundle() {
      const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true })
        .flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
      const files = walk(outDir).map((f) => relative(outDir, f).split(sep).join('/')).filter((f) => f !== 'sw.js').sort();
      const hash = createHash('sha256');
      for (const f of files) hash.update(f).update(readFileSync(join(outDir, f)));
      const lazy = files.filter((f) => f in CAR_MODELS);
      if (lazy.length !== Object.keys(CAR_MODELS).length) this.error('service-worker: a car model is missing from the build');
      const urls = files.filter((f) => !lazy.includes(f) && !f.startsWith('ai/') && !f.startsWith('ghosts/')).map((f) => (f === 'index.html' ? './' : './' + f));
      const template = readFileSync(resolve(root, 'src/sw.js'), 'utf8');
      for (const p of ['__VERSION__', '__FILES__', '__LAZY__']) if (!template.includes(p)) this.error(`service-worker: src/sw.js has no ${p} placeholder`);
      const src = template
        .replace('__VERSION__', JSON.stringify(hash.digest('hex').slice(0, 12)))
        .replace('__FILES__', JSON.stringify(urls))
        .replace('__LAZY__', JSON.stringify(lazy.map((f) => `./${f}?v=${CAR_MODELS[f]}`)));
      writeFileSync(join(outDir, 'sw.js'), src);
    },
  };
}

// The game's build for the online leaderboard (src/leaderboard.ts GAME_BUILD): the commit, '+' if the tree was dirty.
const GAME_BUILD = (() => {
  try {
    const commit = execSync('git rev-parse --short=10 HEAD', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return commit + (execSync('git status --porcelain', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() ? '+' : '');
  } catch { return 'unknown'; }
})();

export default defineConfig({
  base: './',   // so the built dist/ folder works from any path
  define: { __CAR_MODELS__: JSON.stringify(CAR_MODELS), __GAME_BUILD__: JSON.stringify(GAME_BUILD) },
  plugins: [rapierWasmFile(), preloadGame(), serviceWorker()],
  server: {
    // Not the page's, and tens of thousands of files (training runs, a Python environment): watching them holds the dev
    // server up for seconds after it starts.
    watch: { ignored: ['**/ai/rl/**', '**/dist/**', '**/build/**', '**/.claude/**', '**/.wrangler/**'] },
    warmup: { clientFiles: ['./src/boot.ts', './src/main.ts'] },
  },
  build: {
    chunkSizeWarningLimit: 600,   // the three.js chunk is ~530 kB minified
    rolldownOptions: {
      output: {
        // Libraries in their own chunks, so a game-code change doesn't invalidate them in the browser cache.
        codeSplitting: { groups: [
          { name: 'gltf', test: /node_modules[\\/]three[\\/]examples[\\/]jsm[\\/](loaders[\\/]GLTFLoader|libs[\\/]meshopt_decoder)/, includeDependenciesRecursively: false },
          { name: 'three', test: /node_modules[\\/]three[\\/]/ },
          { name: 'rapier', test: /node_modules[\\/]@dimforge[\\/]/ },
          { name: 'librecorsa', test: /src[\\/]lc[\\/]vendor[\\/]/ },
        ] },
      },
    },
  },
  // Only this checkout's tests (agents' git worktrees under .claude/ hold copies), in two sets: npm test runs `unit`
  // (everything in test/, with the pinned laps at Melbourne and Silverstone), npm run test:laps runs `laps` (the
  // pinned autopilot laps at every other circuit, a few minutes on a desktop CPU).
  test: {
    testTimeout: 60_000, setupFiles: ['test/setup.ts'],
    projects: [
      { extends: true, test: { name: 'unit', include: ['test/*.test.ts'] } },
      { extends: true, test: { name: 'laps', include: ['test/calendar/*.test.ts'], testTimeout: 300_000 } },   // three laps a file
    ],
  },
});
