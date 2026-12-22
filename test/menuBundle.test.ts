import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { expect, it } from 'vitest';

it('the menu page imports no physics or 3D code (it would wait for it to download)', () => {
  const seen = new Set<string>(), packages: string[] = [];
  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const [, typeOnly, from] of readFileSync(file, 'utf8').matchAll(/^(?:import|export)( type)?\s[^;]*?from '([^']+)';/gm)) {
      if (typeOnly) continue;
      if (!from.startsWith('.')) { packages.push(`${file}: ${from}`); continue; }
      const base = resolve(dirname(file), from);
      visit(base.endsWith('/net') ? `${base}/index.ts` : `${base}.ts`);
    }
  };
  visit(resolve('src/main.ts'));
  expect(seen.size).toBeGreaterThan(10);
  expect(packages).toEqual([]);
  expect([...seen].filter((f) => /\/(lc|ai|net\/index)|\/cars\.ts/.test(f))).toEqual([]);
});
