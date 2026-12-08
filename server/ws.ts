import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { performance } from 'node:perf_hooks';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import { MAX_BODY_BYTES } from '../src/net/leaderboard';
import { MAX_CLIENT_MSG, roomFromPath, truncUtf8 } from '../src/net/protocol';
import type { Lane, Transport, TransportState } from '../src/net/transport';
import { CORS_HEADERS, Leaderboards, MemoryBoards, type BoardStore } from './leaderboard';
import { Relay, type RelayOptions } from './relay';

// ============================================================================
// The relay on a WebSocket server (the `ws` package): every socket becomes a Transport handed to Relay.accept. Both
// lanes share the socket; the unreliable one drops a message rather than queue it behind more than
// UNRELIABLE_BACKLOG unsent bytes (a client on a slow link gets fewer car states, not later ones).
// No compression (car states do not compress, and permessage-deflate costs memory per socket).
// Any path is accepted; one ending in /room/CODE (what the game opens: relayUrl) ties the connection to that room
// (a hello for another is refused), and /room/<not a room code> is refused at the handshake (HTTP 400), as the
// Cloudflare relay does.
// Plain HTTP requests on the same port: /leaderboard/... is the time-trial leaderboard (server/leaderboard.ts, boards
// in `leaderboard`'s store: in memory unless given one), / a line of text, anything else 404.
// ============================================================================
export const UNRELIABLE_BACKLOG = 32 * 1024;

export interface ListenOptions {
  port: number;                   // 0: any free port (see RelayServer.port)
  host?: string;
  relay?: Partial<Omit<RelayOptions, 'now'>>;
  tickMs?: number;                // how often relay.update() runs (default 1000)
  leaderboard?: BoardStore;       // where the leaderboard's boards live (default: in memory)
}

export interface RelayServer {
  readonly relay: Relay;
  readonly leaderboard: Leaderboards;
  readonly port: number;
  close(): Promise<void>;
}

export function listen(opt: ListenOptions): Promise<RelayServer> {
  const start = performance.now();
  // phase deadlines (a session's end, lights out...): a timer for the next one, so they do not wait for the tick
  let deadline: ReturnType<typeof setTimeout> | null = null;
  const schedule = (at: number | null) => {
    if (deadline) clearTimeout(deadline);
    deadline = null;
    if (at == null) return;
    deadline = setTimeout(() => { deadline = null; relay.update(); }, Math.max(0, (at - relay.opt.now()) * 1000) + 1);
    deadline.unref();
  };
  const relay: Relay = new Relay({ ...opt.relay, now: () => (performance.now() - start) / 1000, schedule });
  const boards = new Leaderboards(opt.leaderboard ?? new MemoryBoards(), Date.now, relay.opt.log);
  const http = createServer((req, res) => { void serveHttp(boards, req, res); });
  const wss = new WebSocketServer({
    server: http, maxPayload: MAX_CLIENT_MSG, perMessageDeflate: false, clientTracking: true,
    verifyClient: (info, done) => (roomOf(info.req.url) === null ? done(false, 400, 'bad room code') : done(true)),
  });
  wss.on('connection', (ws, req) => relay.accept(new WsTransport(ws), { room: roomOf(req.url) ?? undefined }));
  const timer = setInterval(() => relay.update(), opt.tickMs ?? 1000);
  timer.unref();
  const batch = relay.opt.batchInterval > 0 ? setInterval(() => relay.flush(), relay.opt.batchInterval * 1000) : null;
  batch?.unref();
  return new Promise((resolve, reject) => {
    http.once('error', reject);
    http.listen(opt.port, opt.host, () => {
      http.off('error', reject);
      http.on('error', (e) => relay.opt.log(`server error: ${e.message}`));
      wss.on('error', (e) => relay.opt.log(`server error: ${e.message}`));
      const addr = http.address();
      resolve({
        relay, leaderboard: boards,
        port: typeof addr === 'object' && addr ? addr.port : opt.port,
        close: () => new Promise<void>((done) => {
          clearInterval(timer);
          if (batch) clearInterval(batch);
          if (deadline) clearTimeout(deadline);
          relay.shutdown();
          for (const ws of wss.clients) ws.terminate();
          wss.close(() => { http.closeAllConnections(); http.close(() => done()); });
        }),
      });
    });
  });
}

// An HTTP request (not a WebSocket upgrade): the leaderboard, with CORS for the game's page on another origin.
async function serveHttp(boards: Leaderboards, req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? '/', 'http://relay');
  const send = (status: number, body: unknown) => {
    const text = body == null ? '' : typeof body === 'string' ? body : JSON.stringify(body);
    res.writeHead(status, { ...CORS_HEADERS, 'Cache-Control': 'no-store',
      ...(text ? { 'Content-Type': typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json' } : {}) });
    res.end(text);
  };
  if (!url.pathname.startsWith('/leaderboard')) {
    send(url.pathname === '/' ? 200 : 404, url.pathname === '/' ? 'fast-roads relay: open a WebSocket to /room/CODE\n' : 'not found\n');
    return;
  }
  let body = '';
  if (req.method === 'POST') {
    const text = await new Promise<string | null>((done) => {
      const chunks: Buffer[] = [];
      let size = 0;
      req.on('data', (c: Buffer) => { size += c.length; if (size <= MAX_BODY_BYTES) chunks.push(c); });
      req.on('end', () => done(size > MAX_BODY_BYTES ? null : Buffer.concat(chunks).toString('utf8')));
      req.on('error', () => done(null));
    });
    if (text === null) { send(413, { ok: false, error: 'badRequest', message: 'too big' }); return; }
    body = text;
  }
  try {
    const r = await boards.handle({ method: req.method ?? 'GET', path: url.pathname, query: url.searchParams, body, ip: req.socket.remoteAddress ?? '' });
    send(r.status, r.body);
  } catch {
    send(503, { ok: false, error: 'unavailable', message: 'the leaderboard failed' });
  }
}

const roomOf = (url: string | undefined) => roomFromPath(new URL(url ?? '/', 'ws://relay').pathname);

class WsTransport implements Transport {
  onOpen: (() => void) | null = null;
  onMessage: ((data: Uint8Array) => void) | null = null;
  onClose: ((reason: string) => void) | null = null;
  state: TransportState = 'open';
  private notified = false;

  constructor(private readonly ws: WebSocket) {
    ws.on('message', (data: RawData, isBinary: boolean) => {
      if (!isBinary) { this.close('text frame'); return; }
      const buf = Array.isArray(data) ? Buffer.concat(data) : data instanceof ArrayBuffer ? Buffer.from(data) : data;
      this.onMessage?.(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
    });
    ws.on('close', (code, reason) => this.finish(reason.toString() || `closed (${code})`));
    ws.on('error', (e) => this.finish(`socket error: ${e.message}`));   // e.g. a frame over maxPayload
  }

  send(lane: Lane, data: Uint8Array) {
    if (this.state !== 'open' || this.ws.readyState !== WebSocket.OPEN) return;
    if (lane === 'unreliable' && this.ws.bufferedAmount > UNRELIABLE_BACKLOG) return;
    this.ws.send(data);
  }

  close(reason = 'closed') {
    if (this.state === 'closed') return;
    this.state = 'closed';
    // let the queued error message go out first (close sends after it); terminate if the peer never answers
    try { this.ws.close(1000, truncUtf8(reason, 120)); } catch { this.ws.terminate(); }
    setTimeout(() => this.ws.terminate(), 2000).unref();
    this.finish(reason);
  }

  private finish(reason: string) {
    this.state = 'closed';
    if (this.notified) return;
    this.notified = true;
    this.onClose?.(reason);
  }
}
