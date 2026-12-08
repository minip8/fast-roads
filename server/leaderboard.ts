import {
  BOARD_KEEP, BOARD_TOP, boardFromPath, checkSubmission, MAX_BODY_BYTES, type BoardId, type BoardRow, type BoardView,
  type SubmitError, type SubmitReply,
} from '../src/net/leaderboard';
import { sanitiseName } from './relay';

// ============================================================================
// The online time-trial leaderboard on the relay (docs/net.md, **Leaderboard**; the wire format and the checks are
// src/net/leaderboard.ts). Pure and transport-agnostic, as Relay is: `Board` (one circuit and car: ranking, one entry
// per player, the best kept), `RateLimit`, and `leaderboardRequest`, the HTTP handler both servers call (server/ws.ts
// with a `MemoryBoards` store, server/cf/worker.ts with one Durable Object per board and its storage).
// ============================================================================
export interface StoredEntry {
  id: string;                         // the player's id (never sent to anyone)
  name: string;
  time: number;
  sectors: [number, number, number];
  at: number;                         // Unix ms
  build: string;
}

export class Board {
  // best first; equal times: the earlier first
  constructor(readonly key: string, public entries: StoredEntry[] = []) { this.entries.sort(order); }

  // A lap in: a player's first entry, or a better time (the name follows the latest submission whatever the time).
  // changed: anything to store.
  submit(e: StoredEntry): { reply: Extract<SubmitReply, { ok: true }>; changed: boolean } {
    const k = this.entries.findIndex((x) => x.id === e.id);
    const old = k >= 0 ? this.entries[k] : null;
    let changed = false;
    const improved = !old || e.time < old.time;
    if (improved) {
      if (old) this.entries.splice(k, 1);
      let at = this.entries.findIndex((x) => order(e, x) < 0);
      if (at < 0) at = this.entries.length;
      this.entries.splice(at, 0, e);
      if (this.entries.length > BOARD_KEEP) this.entries.length = BOARD_KEEP;
      changed = true;
    } else if (old.name !== e.name) { old.name = e.name; changed = true; }
    const r = this.entries.findIndex((x) => x.id === e.id);
    const best = r >= 0 ? this.entries[r].time : e.time;
    return { reply: { ok: true, rank: r >= 0 ? r + 1 : null, best, improved, total: this.entries.length }, changed };
  }

  view(player: string | null): BoardView {
    const row = (e: StoredEntry, k: number): BoardRow => ({ rank: k + 1, name: e.name, time: e.time, sectors: e.sectors, at: e.at, ...(e.id === player ? { you: true as const } : {}) });
    const k = player ? this.entries.findIndex((e) => e.id === player) : -1;
    return { board: this.key, total: this.entries.length, top: this.entries.slice(0, BOARD_TOP).map(row), you: k >= 0 ? row(this.entries[k], k) : null };
  }
}
const order = (a: StoredEntry, b: StoredEntry) => a.time - b.time || a.at - b.at;

// Token buckets by key (an address, a player id): `burst` at once, then one every `every` seconds. Forgets idle keys.
export class RateLimit {
  private readonly buckets = new Map<string, { tokens: number; at: number }>();
  constructor(readonly burst: number, readonly every: number) {}
  take(key: string, now: number): boolean {
    if (this.buckets.size > 10_000) for (const [k, b] of this.buckets) if (now - b.at > this.burst * this.every) this.buckets.delete(k);
    const b = this.buckets.get(key) ?? { tokens: this.burst, at: now };
    b.tokens = Math.min(this.burst, b.tokens + (now - b.at) / this.every);
    b.at = now;
    this.buckets.set(key, b);
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  }
}
// Submissions: 6 at once, then one every 10 s, per address and per player id, on each board.
export const SUBMIT_BURST = 6, SUBMIT_EVERY = 10;

// Where the boards live: load one (null: empty), save one after a change.
export interface BoardStore {
  load(key: string): Promise<StoredEntry[] | null>;
  save(key: string, entries: StoredEntry[]): Promise<void>;
}

// Boards in memory, optionally kept in a JSON file (`npm run server`'s LEADERBOARD_FILE): written at most once a
// second after a change.
export class MemoryBoards implements BoardStore {
  private boards = new Map<string, StoredEntry[]>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  constructor(private readonly file?: { read(): string | null; write(text: string): void }) {
    const text = file?.read();
    if (text) {
      try {
        const v = JSON.parse(text) as Record<string, StoredEntry[]>;
        for (const [k, list] of Object.entries(v)) if (Array.isArray(list)) this.boards.set(k, list);
      } catch { /* a corrupt file: start empty (it is overwritten at the next change) */ }
    }
  }
  load(key: string) { return Promise.resolve(this.boards.get(key) ?? null); }
  save(key: string, entries: StoredEntry[]) {
    this.boards.set(key, entries);
    if (this.file && !this.timer) {
      this.timer = setTimeout(() => this.flush(), 1000);
      (this.timer as { unref?: () => void }).unref?.();
    }
    return Promise.resolve();
  }
  flush() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.file?.write(JSON.stringify(Object.fromEntries(this.boards)));
  }
}

export interface LbRequest { method: string; path: string; query: URLSearchParams; body: string; ip: string }
export interface LbResponse { status: number; body: unknown }
export const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400',
};

// The leaderboard's side of a relay: boards loaded once and kept, the rate limits. One per process on Node; one per
// board (its own Durable Object) on Cloudflare.
export class Leaderboards {
  private readonly boards = new Map<string, Promise<Board>>();
  private readonly byIp = new RateLimit(SUBMIT_BURST, SUBMIT_EVERY);
  private readonly byPlayer = new RateLimit(SUBMIT_BURST, SUBMIT_EVERY);
  constructor(private readonly store: BoardStore, private readonly now: () => number = Date.now, private readonly log: (line: string) => void = () => {}) {}

  board(key: string): Promise<Board> {
    let b = this.boards.get(key);
    if (!b) {
      b = this.store.load(key).then((list) => new Board(key, list ?? []));
      b.catch(() => this.boards.delete(key));
      this.boards.set(key, b);
    }
    return b;
  }

  // A request for /leaderboard/... (anything else is not the leaderboard's: undefined path -> 404).
  async handle(req: LbRequest): Promise<LbResponse> {
    if (req.method === 'OPTIONS') return { status: 204, body: null };
    const id = boardFromPath(req.path);
    if (!id) return fail(404, 'badBoard', id === null ? 'no such board' : 'not found');
    if (req.method === 'GET') {
      const player = req.query.get('player');
      return { status: 200, body: (await this.board(id.key)).view(player) };
    }
    if (req.method !== 'POST') return fail(405, 'badRequest', 'GET or POST');
    return this.submit(id, req);
  }

  private async submit(id: BoardId, req: LbRequest): Promise<LbResponse> {
    if (req.body.length > MAX_BODY_BYTES) return fail(413, 'badRequest', 'too big');
    let json: unknown;
    try { json = JSON.parse(req.body); } catch { return fail(400, 'badRequest', 'not JSON'); }
    const s = checkSubmission(json, id);
    if ('error' in s) {
      if (s.error === 'implausible') this.log(`leaderboard ${id.key}: refused (${s.message})`);
      return fail(s.error === 'implausible' ? 422 : 400, s.error, s.message);
    }
    const name = sanitiseName(s.name);
    if (!name) return fail(400, 'badName', 'empty name');
    const t = this.now() / 1000;
    if (!this.byIp.take(`${id.key} ${req.ip}`, t) || !this.byPlayer.take(`${id.key} ${s.player}`, t)) return fail(429, 'rate', 'too many laps: wait a minute');
    const board = await this.board(id.key);
    const { reply, changed } = board.submit({ id: s.player, name, time: s.time, sectors: s.sectors, at: Math.round(this.now()), build: s.build });
    if (changed) await this.store.save(id.key, board.entries);
    if (reply.improved) this.log(`leaderboard ${id.key}: ${name} ${s.time.toFixed(3)} (#${reply.rank ?? '-'} of ${reply.total})`);
    return { status: 200, body: reply };
  }
}
const fail = (status: number, error: SubmitError, message: string): LbResponse => ({ status, body: { ok: false, error, message } satisfies SubmitReply });
