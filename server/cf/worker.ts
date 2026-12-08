import { DurableObject } from 'cloudflare:workers';
import { boardFromPath, MAX_BODY_BYTES } from '../../src/net/leaderboard';
import { roomFromPath, truncUtf8 } from '../../src/net/protocol';
import type { Lane, Transport, TransportState } from '../../src/net/transport';
import { relayEnv } from '../env';
import { CORS_HEADERS, Leaderboards, type LbResponse, type StoredEntry } from '../leaderboard';
import { Relay, RELAY_DEFAULTS } from '../relay';

// ============================================================================
// The relay on Cloudflare Workers (`npm run relay:cf` locally, `npm run relay:deploy`; docs/net.md, **On
// Cloudflare**). The Worker routes each WebSocket to one Durable Object per room, by the /room/CODE at the end of
// the address (the code checked first, so junk addresses never create an object); the object runs the same Relay
// as `npm run server`, for its one room. Plain (non-hibernating) WebSockets: cars send 40 states a second, so an
// object with players never has the idle time hibernation needs. The 1 s timeout timer runs only while the object
// has connections; with none it does no work and Cloudflare evicts it (and the room's board with it).
// The time-trial leaderboard (/leaderboard/<circuit>/<car>, plain HTTP): one Durable Object per board (`LeaderBoard`),
// which keeps it in its storage. The Worker answers CORS preflights and bad addresses itself.
// ============================================================================
export interface Env {
  ROOMS: DurableObjectNamespace<RelayRoom>;
  BOARDS: DurableObjectNamespace<LeaderBoard>;
  MAX_PLAYERS?: string; BATCH_MS?: string; MIN_LAP_SECS?: string; WEEKEND_SCALE?: string;
}

// Connections an object takes beyond its players: joiners still sending their hello, and the slack for a
// reconnect while the old socket times out. More is refused (serverFull) before the hello is read.
const SPARE_CONNECTIONS = 8;

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname.startsWith('/leaderboard')) return leaderboardFetch(req, url, env);
    const room = roomFromPath(url.pathname);
    if (room === undefined) {
      return url.pathname === '/' ? new Response('fast-roads relay: open a WebSocket to /room/CODE\n') : new Response('not found\n', { status: 404 });
    }
    if (room === null) return new Response('bad room code\n', { status: 400 });
    if (req.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return new Response('expected a WebSocket upgrade\n', { status: 426 });
    try {
      return await env.ROOMS.getByName(room).fetch(req);
    } catch (err) {   // e.g. the day's Durable Object requests used up (docs/net.md, **Capacity on the Free plan**)
      console.log(`room ${room}: ${err instanceof Error ? err.message : String(err)}`);
      return new Response('relay unavailable\n', { status: 503 });
    }
  },
} satisfies ExportedHandler<Env>;

async function leaderboardFetch(req: Request, url: URL, env: Env): Promise<Response> {
  if (req.method === 'OPTIONS') return json({ status: 204, body: null });
  const id = boardFromPath(url.pathname);
  if (!id) return json({ status: 404, body: { ok: false, error: 'badBoard', message: 'no such board' } });
  if (req.method !== 'GET' && req.method !== 'POST') return json({ status: 405, body: { ok: false, error: 'badRequest', message: 'GET or POST' } });
  if (Number(req.headers.get('Content-Length') ?? 0) > MAX_BODY_BYTES) return json({ status: 413, body: { ok: false, error: 'badRequest', message: 'too big' } });
  try {
    return await env.BOARDS.getByName(id.key).fetch(req);
  } catch (err) {
    console.log(`leaderboard ${id.key}: ${err instanceof Error ? err.message : String(err)}`);
    return json({ status: 503, body: { ok: false, error: 'unavailable', message: 'the leaderboard is unavailable' } });
  }
}
const json = (r: LbResponse) => new Response(r.body == null ? null : JSON.stringify(r.body), {
  status: r.status, headers: { ...CORS_HEADERS, 'Cache-Control': 'no-store', ...(r.body == null ? {} : { 'Content-Type': 'application/json' }) },
});

// One leaderboard (a circuit and a car): the board in the object's storage under 'entries' (one value, at most
// BOARD_KEEP entries, ~70 KB), read once when the object starts; the rate limits in memory.
export class LeaderBoard extends DurableObject<Env> {
  private readonly boards: Leaderboards;
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.boards = new Leaderboards({
      load: async () => (await ctx.storage.get<StoredEntry[]>('entries')) ?? null,
      save: (_key, entries) => ctx.storage.put('entries', entries),
    }, Date.now, (line) => console.log(line));
  }
  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    let body = '';
    if (req.method === 'POST') {
      const buf = await req.arrayBuffer();
      if (buf.byteLength > MAX_BODY_BYTES) return json({ status: 413, body: { ok: false, error: 'badRequest', message: 'too big' } });
      body = new TextDecoder().decode(buf);
    }
    const ip = req.headers.get('CF-Connecting-IP') ?? '';
    return json(await this.boards.handle({ method: req.method, path: url.pathname, query: url.searchParams, body, ip }));
  }
}

export class RelayRoom extends DurableObject<Env> {
  private readonly relay: Relay;
  private room: string | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private batch: ReturnType<typeof setInterval> | null = null;
  private deadline: ReturnType<typeof setTimeout> | null = null;
  private due: number | null = null;   // the relay's next phase deadline (relay time)

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const opt = relayEnv(env as unknown as Record<string, unknown>);
    const maxPlayers = opt.maxPlayers ?? RELAY_DEFAULTS.maxPlayers;
    // performance.now() is Date.now() in Workers (timeOrigin 0), whole ms, and does not advance while code runs:
    // every reading in one event is the time the event started (docs/net.md, **On Cloudflare**, Clock).
    const start = performance.now();
    this.relay = new Relay({
      ...opt, maxRooms: 1, maxConnections: maxPlayers + SPARE_CONNECTIONS,
      now: () => (performance.now() - start) / 1000,
      log: (line) => console.log(line),
      schedule: (at) => { this.due = at; this.armDeadline(); },
    });
  }

  async fetch(req: Request): Promise<Response> {
    const room = roomFromPath(new URL(req.url).pathname);
    if (!room || (this.room !== null && room !== this.room)) return new Response('bad room code\n', { status: 400 });
    if (req.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return new Response('expected a WebSocket upgrade\n', { status: 426 });
    this.room = room;
    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    server.accept();
    if (!this.timer) this.relay.update();   // first connection after a quiet spell: drop the room if it outlived roomLinger
    this.relay.accept(new SocketTransport(server), { room });
    this.startTimers();
    return new Response(null, { status: 101, webSocket: client });
  }

  // relay.update() every second while anyone is connected, and at the relay's next phase deadline; all stopped
  // with the last connection, so an empty object does nothing and can be evicted (deadlines that pass meanwhile
  // are caught up, each at its own time, by the update() the next connection runs first).
  private startTimers() {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.relay.update();
      if (this.relay.connectionCount === 0) this.stopTimers();
    }, 1000);
    const iv = this.relay.opt.batchInterval;
    if (iv > 0) this.batch = setInterval(() => this.relay.flush(), iv * 1000);
    this.armDeadline();
  }
  private armDeadline() {
    if (this.deadline) clearTimeout(this.deadline);
    this.deadline = null;
    if (this.due == null || !this.timer) return;
    this.deadline = setTimeout(() => {
      this.deadline = null;
      this.relay.update();
      if (this.relay.connectionCount === 0) this.stopTimers();
    }, Math.max(0, (this.due - this.relay.opt.now()) * 1000) + 1);
  }
  private stopTimers() {
    if (this.timer) clearInterval(this.timer);
    if (this.batch) clearInterval(this.batch);
    if (this.deadline) clearTimeout(this.deadline);
    this.timer = this.batch = this.deadline = null;
  }
}

// The relay's side of a Workers WebSocket. Both lanes share it. Unlike server/ws.ts it cannot drop car states when
// the socket is backed up: a Workers WebSocket has no bufferedAmount.
class SocketTransport implements Transport {
  onOpen: (() => void) | null = null;
  onMessage: ((data: Uint8Array) => void) | null = null;
  onClose: ((reason: string) => void) | null = null;
  state: TransportState = 'open';
  private notified = false;

  constructor(private readonly ws: WebSocket) {
    ws.binaryType = 'arraybuffer';   // (at this compatibility date the default is 'blob', as in browsers)
    ws.addEventListener('message', (ev) => {
      if (typeof ev.data === 'string') { this.close('text frame'); return; }
      this.onMessage?.(new Uint8Array(ev.data as ArrayBuffer));
    });
    ws.addEventListener('close', (ev) => {
      try { ws.close(1000, 'closed'); } catch { /* already closed */ }   // answer the client's close
      this.finish(ev.reason || `closed (${ev.code})`);
    });
    ws.addEventListener('error', () => this.finish('socket error'));
  }

  send(_lane: Lane, data: Uint8Array) {
    if (this.state !== 'open') return;
    try { this.ws.send(data); } catch { this.finish('send failed'); }
  }

  close(reason = 'closed') {
    if (this.state === 'closed') return;
    try { this.ws.close(1000, truncUtf8(reason, 120)); } catch { /* already closing */ }
    this.finish(reason);
  }

  private finish(reason: string) {
    this.state = 'closed';
    if (this.notified) return;
    this.notified = true;
    this.onClose?.(reason);
  }
}
