import { NET_CARS, NET_CIRCUITS } from './ids';

// ============================================================================
// The online time-trial leaderboard's wire format and rules, shared by the game (src/leaderboard.ts) and both relays
// (server/leaderboard.ts: the board itself). Plain HTTP + JSON beside the relay's WebSockets (docs/net.md,
// **Leaderboard**):
//   GET  /leaderboard/<circuit>/<car>?player=<id>   -> BoardView (the top BOARD_TOP, and the asker's own row)
//   POST /leaderboard/<circuit>/<car>               <- Submission (JSON, sent as text/plain: no CORS preflight)
//                                                   -> SubmitReply
// <car> is the car's best-times key without its dot (CarInfo.storeKey: '.lcf1v3' -> 'lcf1v3'), so a board starts
// afresh when a car's physics change bumps that key, as the local best times do. One entry per player (a random id
// per browser, not a secret) per board, its best lap kept. Laps are reported by the client: trust-based, with only
// the plausibility checks below. Imports only ids.ts (the Cloudflare relay type-checks it without the DOM).
// ============================================================================
export const BOARD_TOP = 20;          // rows a GET returns
export const BOARD_KEEP = 500;        // entries a board keeps (the slowest beyond it drop off: no rank for them)
export const MAX_BODY_BYTES = 1024;   // a submission's size
export const MAX_LAP_SECS = 3600;

// Official lap lengths (km), for the plausibility floor (test/leaderboard.test.ts checks them against TRACKS).
export const CIRCUIT_KM: Record<(typeof NET_CIRCUITS)[number], number> = {
  melbourne: 5.278, shanghai: 5.451, suzuka: 5.807, miami: 5.412, montreal: 4.361, monaco: 3.337, barcelona: 4.657,
  spielberg: 4.318, silverstone: 5.891, spa: 7.004, hungaroring: 4.381, zandvoort: 4.259, monza: 5.793, madrid: 5.414,
  baku: 6.003, singapore: 4.927, austin: 5.513, mexico: 4.304, saopaulo: 4.309, lasvegas: 6.201, lusail: 5.419,
  yasmarina: 5.281, bahrain: 5.412, jeddah: 6.174,
};
// The highest average lap speed (km/h) a board takes for each car: well above anything the cars do (the built-in
// autopilot's fastest, at Monza, averages 190 km/h in the F1 2026, 211 in the F1 2025, 169 in the GT3, 149 in the
// drift car; real F1 qualifying at Monza 264), so it only catches nonsense.
export const MAX_AVG_KMH: Record<(typeof NET_CARS)[number], number> = { lcf1: 300, lc25: 300, lcgt3: 250, drift: 230 };

export interface BoardRow {
  rank: number;                       // 1..
  name: string;
  time: number;                       // s
  sectors: [number, number, number];
  at: number;                         // when it was set (Unix ms, the relay's clock)
  you?: true;                         // the asker's own entry
}
export interface BoardView {
  board: string;                      // '<circuit>/<car>'
  total: number;                      // entries on the board
  top: BoardRow[];                    // the best BOARD_TOP
  you: BoardRow | null;               // the asker's entry (also when it is in top), null: none
}
export interface Submission {
  player: string;                     // the browser's id (PLAYER_RE)
  name: string;                       // sanitised by the relay as a room name is
  time: number;
  sectors: [number, number, number];
  build: string;                      // the game's build (its git commit), for telling laps from old builds apart
}
export type SubmitReply =
  | { ok: true; rank: number | null; best: number; improved: boolean; total: number }   // rank null: beyond BOARD_KEEP
  | { ok: false; error: SubmitError; message: string };
export type SubmitError = 'badBoard' | 'badRequest' | 'badName' | 'implausible' | 'rate' | 'unavailable';

export const PLAYER_RE = /^[A-Za-z0-9_-]{16,64}$/;
const BUILD_RE = /^[\w.+-]{1,40}$/;
const CAR_KEY_RE = /^[a-z][a-z0-9]{0,23}$/;

export type BoardId = { circuit: (typeof NET_CIRCUITS)[number]; car: (typeof NET_CARS)[number]; key: string };

// The board an address names: undefined if it is no leaderboard address at all, null if it is one for a circuit or
// car the relay does not know. key: '<circuit>/<car key>'.
export function boardFromPath(path: string): BoardId | null | undefined {
  const m = /^\/leaderboard\/([^/]*)\/([^/]*)\/?$/.exec(path);
  if (!m) return path.startsWith('/leaderboard') ? null : undefined;
  return boardId(m[1], m[2]);
}
export function boardId(circuit: string, carKey: string): BoardId | null {
  if (!(NET_CIRCUITS as readonly string[]).includes(circuit) || !CAR_KEY_RE.test(carKey)) return null;
  // the car: the id the key starts with (the longest, should one id start another)
  const car = [...NET_CARS].sort((a, b) => b.length - a.length).find((c) => carKey.startsWith(c));
  return car ? { circuit: circuit as BoardId['circuit'], car, key: `${circuit}/${carKey}` } : null;
}
export const boardPath = (circuit: string, carKey: string) => `/leaderboard/${circuit}/${carKey.replace(/^\./, '')}`;

// The quickest lap a board takes (s): its circuit at the car's MAX_AVG_KMH.
export const lapFloor = (b: BoardId) => (CIRCUIT_KM[b.circuit] * 3600) / MAX_AVG_KMH[b.car];

// A submission's body checked (the name is the relay's to sanitise): the submission, or why not.
export function checkSubmission(body: unknown, b: BoardId): Submission | { error: SubmitError; message: string } {
  if (!body || typeof body !== 'object') return { error: 'badRequest', message: 'not a JSON object' };
  const o = body as Record<string, unknown>;
  const { player, name, time, sectors, build } = o;
  if (typeof player !== 'string' || !PLAYER_RE.test(player)) return { error: 'badRequest', message: 'bad player id' };
  if (typeof name !== 'string' || name.length > 200) return { error: 'badName', message: 'bad name' };
  if (typeof build !== 'string' || !BUILD_RE.test(build)) return { error: 'badRequest', message: 'bad build' };
  if (typeof time !== 'number' || !Number.isFinite(time)) return { error: 'badRequest', message: 'bad time' };
  if (!Array.isArray(sectors) || sectors.length !== 3 || !sectors.every((s) => typeof s === 'number' && Number.isFinite(s) && s > 0)) {
    return { error: 'badRequest', message: 'bad sectors' };
  }
  const sec = sectors as [number, number, number];
  if (Math.abs(sec[0] + sec[1] + sec[2] - time) > 0.002) return { error: 'implausible', message: 'the sectors do not add up to the lap' };
  const floor = lapFloor(b);
  if (time < floor) return { error: 'implausible', message: `faster than ${floor.toFixed(1)} s is not possible here` };
  if (time > MAX_LAP_SECS) return { error: 'implausible', message: 'too slow' };
  // (sectors under a tenth of the floor: a line crossed twice, not a lap)
  if (sec.some((s) => s < floor / 10)) return { error: 'implausible', message: 'a sector too short' };
  return { player, name, time, sectors: [sec[0], sec[1], sec[2]], build };
}
