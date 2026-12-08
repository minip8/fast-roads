import { boardPath, type BoardView, type Submission, type SubmitReply } from './net/leaderboard';

// ============================================================================
// The online time-trial leaderboard, the game's side (docs/net.md, **Leaderboard**): the relay's boards fetched for
// the menu, and the player's own laps sent to them. Small and static (no WebSocket code): the relay's address is the
// multiplayer one (netPrefs.ts), over http(s) instead of ws(s).
// - Which laps: `LapGate` passes a finished lap that is valid and was driven by the player alone, from its start to
//   its end (no autopilot, trained policy, lead-in or test-hook tick in it). main.ts calls it only in the time trial
//   proper: not in a room, not with the dev URL flags that change the conditions or add cars.
// - `Leaderboard.submit` sends such a lap when it beats the best this browser has sent to that board (kept in
//   localStorage `fastroads.board`); a lap that could not be sent (offline, rate-limited) is kept and sent again at
//   the next refresh.
// - Identity: a random id per browser (`fastroads.player`), not a secret: it only keeps one entry per player.
// ============================================================================
declare const __GAME_BUILD__: string;
export const GAME_BUILD: string = typeof __GAME_BUILD__ === 'string' ? __GAME_BUILD__ : 'dev';

// The relay's HTTP address from its WebSocket one (ws -> http, wss -> https; a path kept, as relayUrl keeps it).
export function httpBase(server: string): string | null {
  try {
    const u = new URL(server.trim());
    if (u.protocol !== 'ws:' && u.protocol !== 'wss:') return null;
    return `${u.protocol === 'wss:' ? 'https:' : 'http:'}//${u.host}${u.pathname.replace(/\/+$/, '')}`;
  } catch { return null; }
}

type Store = Pick<Storage, 'getItem' | 'setItem'>;
const localStore = (): Store | null => { try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch { return null; } };

// This browser's player id: made (random, 22 base64url characters) and saved the first time.
const PLAYER_KEY = 'fastroads.player';
export function playerId(store: Store | null = localStore()): string {
  try {
    const v = store?.getItem(PLAYER_KEY);
    if (v && /^[A-Za-z0-9_-]{16,64}$/.test(v)) return v;
  } catch { /* storage unavailable */ }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  const id = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  try { store?.setItem(PLAYER_KEY, id); } catch { /* storage unavailable: a new id each visit */ }
  return id;
}

// ---------------------------------------------------------------------------- which laps
export interface GateLap { time: number; sectors: readonly (number | null)[]; valid: boolean }
export interface GateTiming { readonly lastLap: GateLap | null; readonly lapStart: number | null }

// Watches the ticks (afterTick after each one) and hands out each finished lap the player drove alone, valid.
export class LapGate {
  private botAt = -Infinity;          // sim time at the end of the last tick anything else drove
  private seen: GateLap | null = null;
  // bot: the tick's input was not the player's (autopilot, trained policy, lead-in, a test driver)
  afterTick(timing: GateTiming, simTime: number, bot: boolean): { time: number; sectors: [number, number, number] } | null {
    if (bot) this.botAt = simTime;
    const lap = timing.lastLap;
    if (!lap || lap === this.seen) return null;
    this.seen = lap;
    // (the lap began lap.time before the line crossing that began the next one)
    const began = (timing.lapStart ?? simTime) - lap.time;
    const [a, b, c] = lap.sectors;
    if (!lap.valid || a == null || b == null || c == null || !(this.botAt < began)) return null;
    return { time: lap.time, sectors: [a, b, c] };
  }
  // anything else drove (the test hook's simulate, which can take any driver)
  taint(simTime: number) { this.botAt = Math.max(this.botAt, simTime); }
}

// ---------------------------------------------------------------------------- the boards
export type BoardStatus = 'loading' | 'ok' | 'offline';
export interface BoardState { status: BoardStatus; view: BoardView | null; error: string; at: number }
interface Saved { sent: Record<string, number>; pending: Record<string, { time: number; sectors: [number, number, number] }> }
const SAVE_KEY = 'fastroads.board';
const TIMEOUT_MS = 8000;

export interface LeaderboardOptions {
  base: () => string | null;          // the relay's HTTP address (null: none)
  name: () => string;
  player?: string;
  build?: string;
  fetch?: typeof fetch;
  store?: Store | null;
  now?: () => number;                 // ms
  onChange?: () => void;              // a board's state changed (the menu redraws)
}

export class Leaderboard {
  private readonly states = new Map<string, BoardState>();
  private readonly player: string;
  private readonly store: Store | null;
  private readonly saved: Saved;
  constructor(private readonly o: LeaderboardOptions) {
    this.store = o.store === undefined ? localStore() : o.store;
    this.player = o.player ?? playerId(this.store);
    this.saved = load(this.store);
  }
  private now() { return (this.o.now ?? Date.now)(); }
  private key(circuit: string, carKey: string) { return boardPath(circuit, carKey); }

  state(circuit: string, carKey: string): BoardState | null { return this.states.get(this.key(circuit, carKey)) ?? null; }
  // The best this browser has had accepted on the board (null: none).
  sentBest(circuit: string, carKey: string): number | null { return this.saved.sent[this.key(circuit, carKey)] ?? null; }

  // Fetch the board, unless it was fetched in the last maxAge ms (or is being fetched). Sends a lap waiting for it first.
  async refresh(circuit: string, carKey: string, maxAge = 0): Promise<void> {
    const k = this.key(circuit, carKey), st = this.states.get(k), base = this.o.base();
    if (st && (st.status === 'loading' || this.now() - st.at < maxAge)) return;
    if (!base) { this.set(k, { status: 'offline', view: st?.view ?? null, error: 'No relay address', at: this.now() }); return; }
    this.set(k, { status: 'loading', view: st?.view ?? null, error: '', at: this.now() });
    const pending = this.saved.pending[k];
    if (pending) await this.post(circuit, carKey, pending);
    try {
      const r = await this.call(`${base}${k}?player=${encodeURIComponent(this.player)}`);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const view = await r.json() as BoardView;
      if (!view || !Array.isArray(view.top)) throw new Error('not a board');
      if (view.you && !(view.you.time >= (this.saved.sent[k] ?? Infinity))) { this.saved.sent[k] = view.you.time; this.save(); }
      this.set(k, { status: 'ok', view, error: '', at: this.now() });
    } catch (err) {
      this.set(k, { status: 'offline', view: st?.view ?? null, error: err instanceof Error ? err.message : String(err), at: this.now() });
    }
  }

  // A lap the gate passed: sent if it beats what this browser has sent to the board. null: not sent (not better,
  // or no relay: then kept for later), else the relay's reply.
  async submit(circuit: string, carKey: string, lap: { time: number; sectors: [number, number, number] }): Promise<SubmitReply | null> {
    const k = this.key(circuit, carKey);
    if (lap.time >= (this.saved.sent[k] ?? Infinity) || lap.time >= (this.saved.pending[k]?.time ?? Infinity)) return null;
    this.saved.pending[k] = { time: lap.time, sectors: lap.sectors };
    this.save();
    const reply = await this.post(circuit, carKey, this.saved.pending[k]);
    if (reply?.ok) void this.refresh(circuit, carKey);
    return reply;
  }

  // POST the lap; settles `pending` and `sent` by the answer. null: not reached (kept pending).
  private async post(circuit: string, carKey: string, lap: { time: number; sectors: [number, number, number] }): Promise<SubmitReply | null> {
    const k = this.key(circuit, carKey), base = this.o.base();
    if (!base) return null;
    const body: Submission = { player: this.player, name: this.o.name(), time: lap.time, sectors: lap.sectors, build: this.o.build ?? GAME_BUILD };
    let reply: SubmitReply;
    try {
      // text/plain: a "simple" request, so the browser sends no CORS preflight first
      const r = await this.call(base + k, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(body) });
      reply = await r.json() as SubmitReply;
      if (!reply || typeof reply.ok !== 'boolean') return null;
    } catch { return null; }
    if (reply.ok) {
      this.saved.sent[k] = Math.min(reply.best, this.saved.sent[k] ?? Infinity);
      if (this.saved.pending[k]?.time === lap.time) delete this.saved.pending[k];
    } else if (reply.error !== 'rate' && reply.error !== 'unavailable') {
      delete this.saved.pending[k];   // refused for good: never sent again
    }
    this.save();
    return reply;
  }

  private call(url: string, init: RequestInit = {}) {
    const f = this.o.fetch ?? fetch;
    const signal = typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal ? AbortSignal.timeout(TIMEOUT_MS) : undefined;
    return f(url, { ...init, signal, cache: 'no-store' });
  }
  private set(k: string, s: BoardState) { this.states.set(k, s); this.o.onChange?.(); }
  private save() { try { this.store?.setItem(SAVE_KEY, JSON.stringify(this.saved)); } catch { /* storage unavailable */ } }
}

function load(store: Store | null): Saved {
  const out: Saved = { sent: {}, pending: {} };
  try {
    const v = JSON.parse(store?.getItem(SAVE_KEY) ?? 'null') as Partial<Saved> | null;
    if (v && typeof v === 'object') {
      for (const [k, t] of Object.entries(v.sent ?? {})) if (typeof t === 'number' && t > 0) out.sent[k] = t;
      for (const [k, p] of Object.entries(v.pending ?? {})) {
        if (p && typeof p.time === 'number' && Array.isArray(p.sectors) && p.sectors.length === 3 && p.sectors.every((s) => typeof s === 'number')) out.pending[k] = { time: p.time, sectors: [p.sectors[0], p.sectors[1], p.sectors[2]] };
      }
    }
  } catch { /* corrupt: start afresh */ }
  return out;
}
