import { readdirSync, readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CARS } from '../src/cars';
import { httpBase, LapGate, Leaderboard, playerId, type GateLap } from '../src/leaderboard';
import { NET_CARS, NET_CIRCUITS } from '../src/net/ids';
import {
  BOARD_KEEP, BOARD_TOP, boardFromPath, boardId, boardPath, checkSubmission, CIRCUIT_KM, lapFloor, MAX_AVG_KMH, type BoardView, type SubmitReply,
} from '../src/net/leaderboard';
import { TRACKS } from '../src/tracks';
import { Board, Leaderboards, MemoryBoards, RateLimit, type StoredEntry } from '../server/leaderboard';
import { listen, type RelayServer } from '../server/ws';

// The online time-trial leaderboard: the shared rules (src/net/leaderboard.ts), the board (server/leaderboard.ts),
// the Node relay's HTTP endpoint (server/ws.ts), and the game's side (src/leaderboard.ts: which laps, when they are
// sent). The Cloudflare relay's endpoint: test/net-cf.test.ts.

const ID = (k: number) => `player-${String(k).padStart(12, '0')}`;
const melb = boardId('melbourne', 'lcf1v3')!;
const lap = (time: number, o: Partial<Record<string, unknown>> = {}) =>
  ({ player: ID(1), name: 'Ann', time, sectors: [time / 3, time / 3, time - (2 * time) / 3], build: 'abc123', ...o });
const memStore = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, m }; };

describe('leaderboard rules', () => {
  it('knows every circuit by its official length, and takes every autopilot lap with room to spare', () => {
    for (const c of NET_CIRCUITS) expect(CIRCUIT_KM[c], c).toBe(TRACKS[c].lengthKm);
    // the game's own laps (public/ghosts: the pinned autopilot laps) average well under each car's cap
    for (const f of readdirSync('public/ghosts')) {
      const [car, circuit] = f.replace('.bin', '').split('-');
      const t = readFileSync(`public/ghosts/${f}`).readDoubleLE(1);
      const b = boardId(circuit, CARS[car as keyof typeof CARS].storeKey.slice(1))!;
      expect(b, f).not.toBeNull();
      expect(t, f).toBeGreaterThan(lapFloor(b) / 0.75);
    }
    expect(Object.keys(MAX_AVG_KMH).sort()).toEqual([...NET_CARS].sort());
  });

  it('reads board addresses', () => {
    expect(boardFromPath('/leaderboard/melbourne/lcf1v3')).toEqual({ circuit: 'melbourne', car: 'lcf1', key: 'melbourne/lcf1v3' });
    expect(boardFromPath('/leaderboard/spa/lcgt3v2/')).toMatchObject({ car: 'lcgt3', key: 'spa/lcgt3v2' });
    expect(boardFromPath('/leaderboard/spa/drift')).toMatchObject({ car: 'drift' });
    expect(boardFromPath('/leaderboard/nowhere/lcf1')).toBeNull();
    expect(boardFromPath('/leaderboard/spa/kart')).toBeNull();
    expect(boardFromPath('/leaderboard/spa/LCF1')).toBeNull();
    expect(boardFromPath('/leaderboard/spa')).toBeNull();
    expect(boardFromPath('/room/ABCD')).toBeUndefined();
    expect(boardPath('melbourne', '.lcf1v3')).toBe('/leaderboard/melbourne/lcf1v3');
    for (const car of Object.values(CARS)) expect(boardId('monza', car.storeKey.slice(1))?.car, car.id).toBe(car.id);
  });

  it('checks submissions', () => {
    expect(checkSubmission(lap(90), melb)).toMatchObject({ player: ID(1), time: 90 });
    const bad = (o: unknown) => (checkSubmission(o, melb) as { error?: string }).error;
    expect(bad(null)).toBe('badRequest');
    expect(bad(lap(90, { player: 'short' }))).toBe('badRequest');
    expect(bad(lap(90, { build: 'has space' }))).toBe('badRequest');
    expect(bad(lap(90, { name: 7 }))).toBe('badName');
    expect(bad(lap(NaN))).toBe('badRequest');
    expect(bad(lap(90, { sectors: [30, 30] }))).toBe('badRequest');
    expect(bad(lap(90, { sectors: [30, 30, -30] }))).toBe('badRequest');
    expect(bad(lap(90, { sectors: [30, 30, 31] }))).toBe('implausible');
    expect(bad(lap(lapFloor(melb) - 0.1))).toBe('implausible');   // 63.3 s: 300 km/h on average
    expect(bad(lap(4000))).toBe('implausible');
    expect(bad(lap(90, { sectors: [1, 44, 45] }))).toBe('implausible');
  });
});

describe('Board', () => {
  const e = (k: number, time: number, at = k): StoredEntry => ({ id: ID(k), name: `P${k}`, time, sectors: [time / 3, time / 3, time / 3], at, build: 'x' });
  it('ranks, keeps one entry per player with its best, and renames', () => {
    const b = new Board('melbourne/lcf1v3');
    expect(b.submit(e(1, 100)).reply).toEqual({ ok: true, rank: 1, best: 100, improved: true, total: 1 });
    expect(b.submit(e(2, 95)).reply).toMatchObject({ rank: 1, total: 2 });
    expect(b.submit(e(3, 100, 0)).reply).toMatchObject({ rank: 2 });   // equal times: the earlier first
    expect(b.submit(e(1, 101))).toEqual({ reply: { ok: true, rank: 3, best: 100, improved: false, total: 3 }, changed: false });
    expect(b.submit({ ...e(1, 102), name: 'Ann' })).toMatchObject({ reply: { rank: 3, improved: false }, changed: true });
    expect(b.submit(e(1, 90)).reply).toMatchObject({ rank: 1, best: 90, improved: true, total: 3 });
    expect(b.entries.map((x) => x.id)).toEqual([ID(1), ID(2), ID(3)]);
    expect(b.entries[0].name).toBe('P1');
    const v = b.view(ID(3));
    expect(v.top.map((r) => r.rank)).toEqual([1, 2, 3]);
    expect(v.you).toMatchObject({ rank: 3, name: 'P3', you: true });
    expect(JSON.stringify(v)).not.toContain(ID(1));   // ids are never sent
    expect(b.view(null).you).toBeNull();
  });

  it('shows the top and your place further down, and keeps at most BOARD_KEEP', () => {
    const b = new Board('k');
    for (let k = 0; k < BOARD_KEEP + 10; k++) b.submit(e(k, 100 + k));
    expect(b.entries.length).toBe(BOARD_KEEP);
    const v = b.view(ID(250));
    expect(v.top.length).toBe(BOARD_TOP);
    expect(v.you).toMatchObject({ rank: 251, you: true });
    expect(b.submit(e(9999, 9999)).reply).toMatchObject({ rank: null, improved: true, total: BOARD_KEEP });
  });

  it('rate-limits by key', () => {
    const r = new RateLimit(3, 10);
    expect([1, 2, 3, 4].map(() => r.take('a', 0))).toEqual([true, true, true, false]);
    expect(r.take('b', 0)).toBe(true);
    expect(r.take('a', 9)).toBe(false);
    expect(r.take('a', 10.5)).toBe(true);
  });

  it('handles requests, and keeps the boards in a file', async () => {
    let file: string | null = null;
    const store = new MemoryBoards({ read: () => file, write: (t) => { file = t; } });
    let now = 1_000_000;
    const lb = new Leaderboards(store, () => now);
    const req = (method: string, path: string, body = '', ip = '1.2.3.4', q = '') => lb.handle({ method, path, query: new URLSearchParams(q), body, ip });
    expect(await req('OPTIONS', '/leaderboard/melbourne/lcf1v3')).toEqual({ status: 204, body: null });
    expect((await req('GET', '/leaderboard/atlantis/lcf1v3')).status).toBe(404);
    expect((await req('PUT', '/leaderboard/melbourne/lcf1v3')).status).toBe(405);
    expect((await req('POST', '/leaderboard/melbourne/lcf1v3', 'nope')).status).toBe(400);
    expect((await req('POST', '/leaderboard/melbourne/lcf1v3', JSON.stringify(lap(10)))).status).toBe(422);
    expect((await req('POST', '/leaderboard/melbourne/lcf1v3', JSON.stringify(lap(90, { name: '​ ' })))).body).toMatchObject({ error: 'badName' });
    const ok = await req('POST', '/leaderboard/melbourne/lcf1v3', JSON.stringify(lap(90, { name: '  Ann‮  ' })));
    expect(ok).toEqual({ status: 200, body: { ok: true, rank: 1, best: 90, improved: true, total: 1 } });
    const got = (await req('GET', '/leaderboard/melbourne/lcf1v3', '', '', `player=${ID(1)}`)).body as BoardView;
    expect(got).toMatchObject({ board: 'melbourne/lcf1v3', total: 1, you: { rank: 1, name: 'Ann', time: 90, at: 1_000_000 } });
    // six at once per address (and per player), then one every 10 s
    for (let k = 2; k <= 6; k++) expect((await req('POST', '/leaderboard/melbourne/lcf1v3', JSON.stringify(lap(90 + k, { player: ID(k) })))).status).toBe(200);
    expect((await req('POST', '/leaderboard/melbourne/lcf1v3', JSON.stringify(lap(99, { player: ID(7) })))).status).toBe(429);
    expect((await req('POST', '/leaderboard/melbourne/lcf1v3', JSON.stringify(lap(99, { player: ID(7) })), '5.6.7.8')).status).toBe(200);
    expect((await req('POST', '/leaderboard/spa/lcf1v3', JSON.stringify(lap(110)))).status).toBe(200);   // another board, its own limit
    now += 10_000;
    expect((await req('POST', '/leaderboard/melbourne/lcf1v3', JSON.stringify(lap(99, { player: ID(8) })))).status).toBe(200);
    store.flush();
    const again = new Leaderboards(new MemoryBoards({ read: () => file, write: () => {} }));
    expect(((await again.handle({ method: 'GET', path: '/leaderboard/melbourne/lcf1v3', query: new URLSearchParams(), body: '', ip: '' })).body as BoardView).total).toBe(8);
    expect(new MemoryBoards({ read: () => '{corrupt', write: () => {} })).toBeTruthy();
  });
});

describe('the Node relay and the game client', () => {
  let server: RelayServer, base = '';
  beforeAll(async () => { server = await listen({ port: 0, host: '127.0.0.1', relay: { log: () => {} } }); base = `http://127.0.0.1:${server.port}`; });
  afterAll(async () => { await server?.close(); });

  it('serves the leaderboard over HTTP with CORS, beside the WebSockets', async () => {
    const pre = await fetch(`${base}/leaderboard/monza/lc25`, { method: 'OPTIONS' });
    expect(pre.status).toBe(204);
    expect(pre.headers.get('access-control-allow-origin')).toBe('*');
    const post = await fetch(`${base}/leaderboard/monza/lc25`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(lap(80)) });
    expect(post.headers.get('access-control-allow-origin')).toBe('*');
    expect(await post.json()).toMatchObject({ ok: true, rank: 1 });
    const get = await fetch(`${base}/leaderboard/monza/lc25?player=${ID(1)}`);
    expect(await get.json()).toMatchObject({ total: 1, you: { rank: 1 } });
    expect((await fetch(`${base}/leaderboard/monza/lc25`, { method: 'POST', body: 'x'.repeat(5000) })).status).toBe(413);
    expect((await fetch(`${base}/leaderboard/x/y`)).status).toBe(404);
    expect((await fetch(`${base}/elsewhere`)).status).toBe(404);
    expect(await (await fetch(`${base}/`)).text()).toContain('fast-roads relay');
  });

  it('sends a lap only when it beats the best sent, keeps it while offline, and drops one refused', async () => {
    expect(httpBase('ws://h:8787')).toBe('http://h:8787');
    expect(httpBase('wss://relay.example.dev/')).toBe('https://relay.example.dev');
    expect(httpBase('https://x')).toBeNull();
    const store = memStore();
    expect(playerId(store)).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(playerId(store)).toBe(playerId(store));
    let online = false;
    const client = new Leaderboard({ base: () => (online ? base : 'http://127.0.0.1:1'), name: () => 'Bea', store, build: 'test' });
    const s3 = (t: number): [number, number, number] => [t / 3, t / 3, t - (2 * t) / 3];
    // offline: kept, sent at the next refresh
    expect(await client.submit('suzuka', '.lcgt3v2', { time: 130, sectors: s3(130) })).toBeNull();
    expect(JSON.parse(store.m.get('fastroads.board')!).pending['/leaderboard/suzuka/lcgt3v2'].time).toBe(130);
    expect(await client.submit('suzuka', '.lcgt3v2', { time: 131, sectors: s3(131) })).toBeNull();   // (slower than the one waiting)
    await client.refresh('suzuka', '.lcgt3v2');
    expect(client.state('suzuka', '.lcgt3v2')?.status).toBe('offline');
    online = true;
    await client.refresh('suzuka', '.lcgt3v2');
    expect(client.state('suzuka', '.lcgt3v2')).toMatchObject({ status: 'ok', view: { total: 1, you: { name: 'Bea', time: 130, rank: 1 } } });
    expect(client.sentBest('suzuka', '.lcgt3v2')).toBe(130);
    // slower than the best sent: not sent; quicker: sent
    expect(await client.submit('suzuka', '.lcgt3v2', { time: 135, sectors: s3(135) })).toBeNull();
    const r = await client.submit('suzuka', '.lcgt3v2', { time: 128, sectors: s3(128) }) as Extract<SubmitReply, { ok: true }>;
    expect(r).toMatchObject({ ok: true, rank: 1, best: 128, improved: true });
    // refused for good (implausible): not kept
    expect(await client.submit('suzuka', '.lcgt3v2', { time: 20, sectors: s3(20) })).toMatchObject({ ok: false, error: 'implausible' });
    expect(JSON.parse(store.m.get('fastroads.board')!).pending).toEqual({});
    // another browser sees it, and its own row
    const other = new Leaderboard({ base: () => base, name: () => 'Cy', store: memStore(), build: 'test' });
    await other.refresh('suzuka', '.lcgt3v2');
    expect(other.state('suzuka', '.lcgt3v2')?.view).toMatchObject({ total: 1, you: null, top: [{ name: 'Bea', time: 128 }] });
  });
});

describe('LapGate: which laps go on the leaderboard', () => {
  // a scripted timing: a lap ends at `end` (the next one starting there)
  const run = (bots: (t: number) => boolean, laps: { end: number; time: number; valid?: boolean; sectors?: (number | null)[] }[]) => {
    const gate = new LapGate(), timing = { lastLap: null as GateLap | null, lapStart: null as number | null }, out: (number | null)[] = [];
    let k = 0;
    for (let n = 0; n < 120 * 400; n++) {
      const t = (n + 1) / 120, l = laps[k];
      const ended = !!l && t >= l.end;
      if (ended) {
        timing.lastLap = { time: l.time, valid: l.valid ?? true, sectors: l.sectors ?? [l.time / 3, l.time / 3, l.time / 3] };
        timing.lapStart = l.end; k++;
      }
      const got = gate.afterTick(timing, t, bots(t));
      if (ended) out.push(got?.time ?? null);
      else expect(got).toBeNull();
    }
    return out;
  };
  it('passes valid laps the player drove from start to finish', () => {
    // the autopilot drove the run-up (until 5 s); lap 1 from 10 s to 100 s, lap 2 to 190 s, lap 3 to 280 s
    const laps = [{ end: 100, time: 90 }, { end: 190, time: 90 }, { end: 280, time: 90 }];
    expect(run((t) => t < 5, laps)).toEqual([90, 90, 90]);
    // the autopilot on for a moment in lap 2: only that lap is out
    expect(run((t) => t < 5 || (t > 150 && t < 151), laps)).toEqual([90, null, 90]);
    // the autopilot (or lead-in) still driving as the lap began: out
    expect(run((t) => t <= 10.01, laps)).toEqual([null, 90, 90]);
    // the autopilot driving the tick that crosses the line: both laps it touches are out
    expect(run((t) => t > 189.99 && t <= 190, laps)).toEqual([90, null, null]);
    expect(run((t) => t > 189.97 && t <= 189.98, laps)).toEqual([90, null, 90]);
    // invalid laps and laps without all three sectors: out
    expect(run(() => false, [{ end: 100, time: 90, valid: false }, { end: 190, time: 90, sectors: [30, null, 60] }])).toEqual([null, null]);
  });
  it('is tainted by the test hook', () => {
    const gate = new LapGate();
    gate.taint(50);
    expect(gate.afterTick({ lastLap: { time: 60, valid: true, sectors: [20, 20, 20] }, lapStart: 100 }, 100, false)).toBeNull();
    expect(gate.afterTick({ lastLap: { time: 40, valid: true, sectors: [20, 10, 10] }, lapStart: 100 }, 100, false)).toEqual({ time: 40, sectors: [20, 10, 10] });
  });
});
