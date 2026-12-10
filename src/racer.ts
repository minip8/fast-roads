import { autopilot, type PitPlan, type RaceDrive } from './autopilot';
import { DT } from './config';
import { pointAt, type Track } from './track';
import { clamp } from './util';
import type { DriveInput, Vehicle } from './vehicle';

// ============================================================================
// An AI racing driver (Race vs AI, offline.ts): the autopilot (pure pursuit of an offset from the centreline, its
// speed plan) with racecraft on top. No DOM: the tests drive it in a Session as the game does.
// - Pace: the driver's skill scales the speed plan (RaceDrive.pace; 1 is the autopilot's own lap, which is safe up to
//   about 1.04: MAX_PACE).
// - Traffic: every other car is read each tick (Traffic: track position, speed along the track, footprint). The
//   nearest car ahead in our line that we are catching (or are close behind) is passed on whichever side has room
//   (on the road, no other car there, the side needing the smaller move, else the inside of the next corner), the side
//   kept until the pass is done; with no side free the driver follows it (RaceDrive.cap: its speed, closing to a
//   gap that grows with speed). A car alongside is never moved into, nor one just behind on the side we would move
//   to. Back to the centreline when the road is clear.
// - The line moves at most LAT_RATE m/s, so a car changes lanes as a driver would, never darting across.
// Cars that do not collide (ghosts: after a restart, recovering, in the pit lane, finished) are ignored.
// ============================================================================
export const MAX_PACE = 1.04;
const LAT_RATE = 2.5;       // m/s: how fast the line moves across the road
const EDGE = 0.5;           // m kept between the car's side and the edge of the road
const LAT_GAP = 0.6;        // m between two cars side by side
const FOLLOW_GAP = 4;       // m nose to tail when following at walking pace, plus FOLLOW_SECS of speed
const FOLLOW_SECS = 0.3;
const CATCH_SECS = 3.5;     // a car ahead counts once we would reach it within this

// One car as the racers see it.
export interface Traffic {
  id: number;
  s: number; lat: number;   // track position (m along the lap, m left of the centreline)
  v: number;                // speed along the track (m/s)
  front: number; rear: number; half: number;   // footprint: nose and tail from the centre, half width (m)
  solid: boolean;           // collides: not a ghost, not in the pit lane
}

// A car's Traffic, into `out`.
export function trafficOf(car: Vehicle, tr: Track, id: number, solid: boolean, out: Traffic = { id, s: 0, lat: 0, v: 0, front: 0, rear: 0, half: 0, solid }): Traffic {
  const i = car.proj.i < 0 ? 0 : car.proj.i, sh = car.shape;
  out.id = id; out.s = car.proj.s; out.lat = car.proj.lat;
  out.v = car.vel.x * tr.TX[i] + car.vel.z * tr.TZ[i];
  out.front = sh.front; out.rear = sh.rear; out.half = sh.halfWidth;
  out.solid = solid;
  return out;
}

export class Racer {
  lat: number | null = null;          // the line: m left of the centreline (null: take the car's own on the next tick)
  following = 0;                      // id of the car we are held behind (0: none)
  passing = 0;                        // id of the car we are passing (0: none)
  private passSide = 0;
  private readonly drive: RaceDrive = { pace: 1, cap: Infinity };

  constructor(public pace = 1) {}

  // Forget the line (after the car is placed somewhere: the grid, a recovery, the pit lane).
  reset() { this.lat = null; this.following = 0; this.passing = 0; this.passSide = 0; }

  // This tick's input. me: our own Traffic; others: every other car (ours among them is skipped by id). pit: the
  // weekend's pit plan (the autopilot drives the stop). inLane: in the pit lane (the lane's own path: no line).
  input(car: Vehicle, tr: Track, me: Traffic, others: readonly Traffic[], pit: PitPlan | null = null, inLane = false): DriveInput {
    const d = this.drive;
    d.pace = this.pace; d.cap = Infinity;
    if (inLane) { this.reset(); return autopilot(car, tr, 0, pit, d); }
    const L = tr.L, i = car.proj.i < 0 ? 0 : car.proj.i, v = Math.max(0, me.v);
    // the road here, as room for our centre
    let lo = -(tr.WR[i] - me.half - EDGE), hi = tr.WL[i] - me.half - EDGE;
    if (lo > hi) lo = hi = (lo + hi) / 2;
    if (this.lat == null || Math.abs(this.lat - me.lat) > 4) this.lat = clamp(me.lat, lo, hi);
    const lat = this.lat;
    const ahead = (o: Traffic) => { let ds = o.s - me.s; if (ds > L / 2) ds -= L; else if (ds < -L / 2) ds += L; return ds; };
    const clear = (o: Traffic) => me.half + o.half + LAT_GAP;
    const followCap = (o: Traffic, gap: number) => Math.max(0, o.v + 0.8 * (gap - (FOLLOW_GAP + FOLLOW_SECS * v)));
    // another car on that line, from `back` m behind us to `fwd` m ahead (except `skip`)
    const taken = (at: number, back: number, fwd: number, skip: number) => {
      for (const o of others) {
        if (!o.solid || o.id === me.id || o.id === skip) continue;
        const ds = ahead(o);
        if (ds > -(me.rear + o.front + back) && ds < fwd && Math.abs(o.lat - at) < clear(o)) return true;
      }
      return false;
    };

    const passLat = (o: Traffic, side: number) => o.lat + side * (clear(o) + 0.2);
    // room on that side of `o` (on the road here and where it is, nobody else there)
    const room = (o: Traffic, side: number, gapTo: number) => {
      const j = pointAt(tr, o.s).i, at = passLat(o, side);
      const rlo = Math.max(lo, -(tr.WR[j] - me.half - EDGE)), rhi = Math.min(hi, tr.WL[j] - me.half - EDGE);
      return at >= rlo && at <= rhi && !taken(at, 3, Math.max(0, gapTo) + 30, o.id);
    };

    let want = 0;
    this.following = 0;
    // a pass under way: kept on its side until we are past the car (or it stops being possible)
    if (this.passing) {
      const o = others.find((x) => x.id === this.passing);
      const ds = o ? ahead(o) : 0;
      if (!o || !o.solid || ds < -(me.rear + o.front + 1) || ds > 60 || !room(o, this.passSide, ds - me.front - o.rear)) { this.passing = 0; this.passSide = 0; }
      else {
        want = passLat(o, this.passSide);
        // until beside it, no faster than it lets us
        if (ds > 0 && Math.abs(lat - o.lat) < clear(o) - 0.1) d.cap = followCap(o, ds - me.front - o.rear);
      }
    }
    if (!this.passing) {
      // the car in our way: the nearest ahead on our line that we are catching, or are close behind
      let block: Traffic | null = null, gap = Infinity;
      const look = Math.min(220, 25 + 2.5 * v);
      for (const o of others) {
        if (!o.solid || o.id === me.id) continue;
        const ds = ahead(o);
        if (ds <= 0 || ds > look || Math.abs(o.lat - lat) >= clear(o)) continue;
        const g = ds - me.front - o.rear, closing = v - o.v;
        if (g > FOLLOW_GAP + 1.5 * v * FOLLOW_SECS + 8 && !(closing > 0 && g / closing < CATCH_SECS)) continue;
        if (g < gap) { gap = g; block = o; }
      }
      if (block) {
        // a side to pass on: the smaller move, else the inside of the next corner
        const inside = nextCorner(tr, me.s + Math.max(0, gap), 250);
        let pick = 0, cost = Infinity;
        for (const side of [1, -1]) {
          if (!room(block, side, gap)) continue;
          const c = Math.abs(passLat(block, side) - lat) - (side === inside ? 3 : 0);
          if (c < cost) { cost = c; pick = side; }
        }
        if (pick) {
          this.passing = block.id; this.passSide = pick;
          want = passLat(block, pick);
          if (Math.abs(lat - block.lat) < clear(block) - 0.1) d.cap = followCap(block, gap);
        } else {
          this.following = block.id;
          d.cap = followCap(block, gap);
          want = lat;   // (hold the line: there may be room further on)
        }
      } else if (taken(clamp(0, lo, hi), 6, me.front + 2, 0)) want = lat;   // (back to the centreline, not into a car on it)
    }

    // never into a car alongside
    for (const o of others) {
      if (!o.solid || o.id === me.id) continue;
      const ds = ahead(o);
      if (ds > me.front + o.rear + 1 || ds < -(me.rear + o.front + 1)) continue;
      if (o.lat >= lat) hi = Math.min(hi, o.lat - clear(o)); else lo = Math.max(lo, o.lat + clear(o));
    }
    if (lo <= hi) want = clamp(want, lo, hi); else want = lat;
    this.lat = lat + clamp(want - lat, -LAT_RATE * DT, LAT_RATE * DT);
    return autopilot(car, tr, this.lat, pit, d);
  }
}

// The side (+1 left, -1 right) of the first real corner (radius under 150 m) from s to `within` m beyond it, 0: none.
function nextCorner(tr: Track, s: number, within: number): number {
  const step = tr.L / tr.N;
  for (let d = 0; d < within; d += 2 * step) {
    const k = tr.KS[pointAt(tr, s + d).i];
    if (Math.abs(k) > 1 / 150) return Math.sign(k);
  }
  return 0;
}

// Paces for a field of n drivers at a difficulty (a pace for the quickest): spread evenly over `spread` below it,
// then shuffled by the seed, so the quickest is not always the first added.
export function fieldPaces(n: number, top: number, spread: number, rand: () => number): number[] {
  const p = Array.from({ length: n }, (_, k) => Math.min(MAX_PACE, top * (1 - (n > 1 ? (spread * k) / (n - 1) : 0))));
  for (let k = n - 1; k > 0; k--) { const j = Math.floor(rand() * (k + 1)); [p[k], p[j]] = [p[j], p[k]]; }
  return p;
}
