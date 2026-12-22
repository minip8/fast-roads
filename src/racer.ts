import { autopilot, type PitPlan, type RaceDrive } from './autopilot';
import type { ContactShape } from './collide';
import { DT } from './config';
import { evaluateAeroWakeDeficit, type WakeEmitterCar } from './lc/vendor/sim/aero-wake';
import { CAR_REASON, STATE_FLAG, type RemoteSample } from './net';
import { centreLine, linePlan, raceLine, V_MAX } from './raceLine';
import { pointAt, projectOnTrack, type Track, type TrackPos } from './track';
import { clamp } from './util';
import type { DriveInput, Vehicle } from './vehicle';

// An AI racing driver (Race vs AI, aiField.ts): the racing line at a share of the car's grip, with racecraft on top. A
// car alongside is never moved into, nor one just behind on the side we would move to. Places across the road are
// measured from the racing line (`off`), so two cars side by side both follow its bends.
export const MAX_PACE = 1;
const LAT_RATE = 2.5, YIELD_RATE = 4;   // m/s: how fast a driver moves off the line or back, and away from a car alongside
const LAT_SHARE = 0.12;     // ...and no more than this share of its speed: a car on the grid cannot move sideways
const EDGE = 0.5;           // m kept between the car's side and the edge of the road
const LAT_GAP = 0.9;        // m between two cars side by side
const FOLLOW_GAP = 3, FOLLOW_SECS = 0.1;   // m nose to tail, plus s of speed
const FOLLOW_DECEL = 2.5;   // m/s^2: closing no faster than this could undo: both cars brake about as hard as each other
const PIT_MOVE = 700, PIT_HANDOVER = 350, PIT_ENTRY = 100, PIT_RATE = 4;   // a stop: to the centreline from this far before the lane (m, m/s), then the autopilot's
const LOOK_MIN = 8, LOOK_SECS = 0.28;            // m, s: how far ahead it aims
const PULL = 2.5, DAMP = 2.5, PULL_MAX = 8;      // 1/s^2, 1/s, m/s^2: back onto the line
const DIVE_SECS = 1.5;      // s before the braking a pass on the brakes begins
const DIVE_SHARE = 0.6;     // of what braking later should gain that a driver counts on
const PACE_SECS = 3;        // s over which a driver learns the pace of the car ahead
const PULL_OUT_SECS = 2;
const SLOW_SHARE = 0.75;    // of the speed we would do: a car slower than this is in trouble, not racing
const OFF_LINE = 2;         // m off the line at which none of its speed is left
const FRONT_SLIP = 0.13;    // rad: the most slip asked of the front tyres, about their peak
const EASE = 2, CRAWL = 5;  // m/s: how much slower than a car beside us to let it go, and never slower than this
const SPACE_SECS = [0, 0.4, 0.8, 1.2];   // s ahead
const SIDE_SHARE = 0.98;    // of its speed through a bend for the car behind of two side by side: the pair sorts itself out
const CATCH_SECS = 3.5;     // a car ahead counts once we would reach it within this

export interface Traffic {
  id: number;
  s: number; off: number;   // track position (m along the lap, m left of the racing line)
  v: number;                // speed along the track (m/s)
  front: number; rear: number; half: number;   // footprint: nose and tail from the centre, half width (m)
  solid: boolean;
}

// A car's Traffic, into `out`.
export function trafficOf(car: Vehicle, tr: Track, id: number, solid: boolean, out: Traffic = { id, s: 0, off: 0, v: 0, front: 0, rear: 0, half: 0, solid }): Traffic {
  const i = car.proj.i < 0 ? 0 : car.proj.i, sh = car.shape;
  out.id = id; out.s = car.proj.s; out.off = car.proj.lat - raceLine(tr).lat[i];
  out.v = car.vel.x * tr.TX[i] + car.vel.z * tr.TZ[i];
  out.front = sh.front; out.rear = sh.rear; out.half = sh.halfWidth;
  out.solid = solid;
  return out;
}

// The same for a car known from the network; at: its last track position, kept between calls.
export function remoteTraffic(id: number, s: RemoteSample, shape: ContactShape, tr: Track, at: TrackPos, out: Traffic): Traffic {
  projectOnTrack(tr, s.x, s.z, at.i, at);
  out.id = id; out.s = at.s; out.off = at.lat - raceLine(tr).lat[at.i];
  out.v = s.vx * tr.TX[at.i] + s.vz * tr.TZ[at.i];
  out.front = shape.front; out.rear = shape.rear; out.half = shape.halfWidth;
  out.solid = s.reason === CAR_REASON.none && !(s.flags & STATE_FLAG.paused);
  return out;
}

// The air drag left to a car in the tow of the others (Vehicle.setTow). Not their dirty air: the AI drivers' plan is for clean-air grip.
const air: WakeEmitterCar[] = [];
export function towOf(me: Traffic, all: readonly Traffic[], tr: Track): number {
  air.length = 0;
  for (const o of all) if (o.solid && o.id !== me.id) air.push({ sMeters: o.s, lateralOffsetM: o.off, speedMs: o.v });
  return evaluateAeroWakeDeficit(me.s, me.off, me.v, air, tr.L).dragMultiplier;
}

export class Racer {
  off: number | null = null;          // where it drives (null: take the car's own on the next tick)
  following = 0;
  passing = 0;
  private passSide = 0;
  private readonly pitDrive: RaceDrive = { pace: 1, cap: Infinity };
  private plan: Float64Array | null = null;
  private widePlan: Float64Array | null = null;   // for driving off the line, where the bends are tighter
  private planKey = '';
  private trim = 0;
  private pacing = 0;                  // the car ahead whose pace itsPace is
  private itsPace = 1;

  // pace: the share of the car's grip it uses
  constructor(public pace = 1) {}

  reset() { this.off = null; this.trim = 0; this.following = 0; this.passing = 0; this.passSide = 0; }

  // This tick's input. me: our own Traffic; others: every other car (ours among them is skipped by id). pit: the
  // weekend's pit plan (the autopilot drives the stop). inLane: in the pit lane (the lane's own path: no line).
  input(car: Vehicle, tr: Track, me: Traffic, others: readonly Traffic[], pit: PitPlan | null = null, inLane = false): DriveInput {
    const d = this.pitDrive;
    d.cap = Infinity;
    if (inLane) { this.reset(); return autopilot(car, tr, 0, pit, d); }
    const line = raceLine(tr);
    const L = tr.L, i = car.proj.i < 0 ? 0 : car.proj.i, v = Math.max(0, me.v);
    let lo = -(tr.WR[i] - me.half - EDGE) - line.lat[i], hi = tr.WL[i] - me.half - EDGE - line.lat[i];
    if (lo > hi) lo = hi = (lo + hi) / 2;
    if (this.off == null || Math.abs(this.off - me.off) > 4) this.off = clamp(me.off, lo, hi);
    const off = this.off;
    const ahead = (o: Traffic) => { let ds = o.s - me.s; if (ds > L / 2) ds -= L; else if (ds < -L / 2) ds += L; return ds; };
    const clear = (o: Traffic) => me.half + o.half + LAT_GAP;
    const followCap = (o: Traffic, gap: number) => {
      if (gap < 0) return Math.max(CRAWL, o.v - EASE);   // beside it: easing off is enough, and a stop would jam the road
      const spare = gap - FOLLOW_GAP - FOLLOW_SECS * v;
      return Math.max(0, o.v + (spare > 0 ? Math.sqrt(2 * FOLLOW_DECEL * spare) : 2 * spare));
    };
    // how far apart across the road, for where we are and where we are going
    const apart = (o: Traffic) => Math.min(Math.abs(off - o.off), Math.abs(me.off - o.off));
    // another car on that line, from `back` m behind us to `fwd` m ahead (except `skip`)
    const taken = (at: number, back: number, fwd: number, skip: number) => {
      for (const o of others) {
        if (!o.solid || o.id === me.id || o.id === skip) continue;
        const ds = ahead(o);
        if (ds > -(me.rear + o.front + back) && ds < fwd && Math.abs(o.off - at) < clear(o)) return true;
      }
      return false;
    };

    const passOff = (o: Traffic, side: number) => o.off + side * (clear(o) + 0.2);
    // room on that side of `o` (on the road here and where it is, nobody else there)
    const room = (o: Traffic, side: number, gapTo: number) => {
      const j = pointAt(tr, o.s).i, at = passOff(o, side);
      const rlo = Math.max(lo, -(tr.WR[j] - me.half - EDGE) - line.lat[j]), rhi = Math.min(hi, tr.WL[j] - me.half - EDGE - line.lat[j]);
      return at >= rlo && at <= rhi && !taken(at, 3, Math.max(0, gapTo) + 12, o.id);
    };

    // whether we can draw level with it before the braking for the next corner: a lunge that cannot only loses time, off
    // the line. One far off the pace is passed anywhere.
    // whether we can draw level with it before the braking for the next corner, with the speed we have on it, or on the
    // brakes where our own plan is quicker: a lunge that cannot only loses time, off the line. A car far off the pace is
    // passed anywhere.
    const plan = this.linePlan(car, tr);
    let look: { straight: number; braking: number } | null = null;
    const next = () => {
      if (!look) {
        const corner = nextCorner(tr, me.s, 600), vc = corner.side ? plan[pointAt(tr, me.s + corner.d).i] : v;
        const braking = Math.max(0, v * v - vc * vc) / (2 * 9.81 * car.spec.limits.brake[3]);
        look = { straight: corner.d - braking, braking };
      }
      return look;
    };
    // what we make up on it (m) by the next corner: the speed we have on it now, and braking later
    const gain = (o: Traffic) => {
      const n = next(), q = this.pacing === o.id ? this.itsPace : 1;
      return Math.max(0, v - o.v) * Math.max(0, n.straight) / Math.max(10, v) + DIVE_SHARE * n.braking * Math.max(0, 1 / (q * q) - 1);
    };
    const stricken = (o: Traffic) => o.v < SLOW_SHARE * Math.min(v + 5, plan[i]);
    const feasible = (o: Traffic, gap: number) => stricken(o) || gap + 2 < gain(o);
    // in its tow until near enough to use the speed that gave us, or until it is time to brake
    const near = (o: Traffic, gap: number) => stricken(o) || gap < FOLLOW_GAP + PULL_OUT_SECS * Math.max(0, v - o.v) || next().straight < DIVE_SECS * v;

    let want = 0;
    this.following = 0;
    // a pass under way: kept on its side until we are past the car (or it stops being possible)
    if (this.passing) {
      const o = others.find((x) => x.id === this.passing);
      const ds = o ? ahead(o) : 0;
      if (!o || !o.solid || ds < -(me.rear + o.front + 1) || ds > 60 || (ds > me.front + o.rear && !(room(o, this.passSide, ds - me.front - o.rear) && feasible(o, ds - me.front - o.rear)))) { this.passing = 0; this.passSide = 0; }
      else {
        want = passOff(o, this.passSide);
        // until beside it, no faster than it lets us
        if (ds > 0 && apart(o) < clear(o) - LAT_GAP / 2) d.cap = followCap(o, ds - me.front - o.rear);
      }
    }
    if (!this.passing) {
      let block: Traffic | null = null, gap = Infinity;
      const sight = Math.min(220, 25 + 2.5 * v);
      for (const o of others) {
        if (!o.solid || o.id === me.id) continue;
        const ds = ahead(o);
        if (ds <= 0 || ds > sight || apart(o) >= clear(o) - LAT_GAP / 2) continue;
        const g = ds - me.front - o.rear, closing = v - o.v;
        if (g > FOLLOW_GAP + 1.5 * v * FOLLOW_SECS + 8 && !(closing > 0 && g / closing < CATCH_SECS)) continue;
        if (g < gap) { gap = g; block = o; }
      }
      if (block) {
        // its pace through the bends and braking, as a share of ours
        if (this.pacing !== block.id) { this.pacing = block.id; this.itsPace = 1; }
        const its = plan[pointAt(tr, block.s).i];
        if (its < 0.9 * V_MAX) this.itsPace += (clamp(block.v / its, 0.7, 1) - this.itsPace) * DT / PACE_SECS;
        // a side to pass on: the smaller move, else the inside of the next corner
        const inside = nextCorner(tr, me.s, 250).side;
        let pick = 0, cost = Infinity;
        if (near(block, gap) && feasible(block, gap)) for (const side of [1, -1]) {
          if (!room(block, side, gap)) continue;
          const c = Math.abs(passOff(block, side) - off) - (side === inside ? 3 : 0);
          if (c < cost) { cost = c; pick = side; }
        }
        if (pick) {
          this.passing = block.id; this.passSide = pick;
          want = passOff(block, pick);
          if (apart(block) < clear(block) - LAT_GAP / 2) d.cap = followCap(block, gap);
        } else {
          this.following = block.id;
          d.cap = followCap(block, gap);
          want = 0;
        }
      } else if (taken(clamp(0, lo, hi), 6, me.front + 2, 0)) want = off;
    }

    // never into a car alongside; with no road left for both, the one behind gives way
    let rate = LAT_RATE, side = false;
    for (const o of others) {
      if (!o.solid || o.id === me.id) continue;
      const ds = ahead(o);
      if (ds > me.front + o.rear + 1 || ds < -(me.rear + o.front + 1)) continue;
      // where the line runs to the edge of the road, a car inside us cannot follow it there: its room is left in time
      const left = o.off >= me.off;
      for (const secs of SPACE_SECS) {
        const j = pointAt(tr, me.s + secs * v).i, wl = tr.WL[j] - o.half - EDGE - line.lat[j], wr = -(tr.WR[j] - o.half - EDGE) - line.lat[j];
        const its = wr < wl ? clamp(o.off, wr, wl) : o.off;
        if (left) hi = Math.min(hi, its - clear(o)); else lo = Math.max(lo, its + clear(o));
      }
      side = side || ds > 0;
      if (off > hi || off < lo) rate = YIELD_RATE;
      if (lo > hi && ds > 0) d.cap = Math.min(d.cap, Math.max(CRAWL, o.v - EASE));
    }
    if (side) d.cap = Math.min(d.cap, SIDE_SHARE * this.planned(car, tr));
    if (lo <= hi) want = clamp(want, lo, hi); else want = off;
    if (pit?.stop && tr.pit) {
      const toLane = ((tr.pit.sStart - me.s) % L + L) % L;
      if (toLane < PIT_HANDOVER || toLane > L - PIT_ENTRY) return autopilot(car, tr, 0, pit, d);
      if (toLane < PIT_MOVE) { want = -line.lat[i]; rate = PIT_RATE; }
    }
    rate = Math.min(rate, Math.max(LAT_SHARE * v, this.passing ? 0.5 : 0));   // (round a stopped car, from a standstill)
    this.off = off + clamp(want - off, -rate * DT, rate * DT);
    return this.follow(car, tr, this.off, d.cap);
  }

  private linePlan(car: Vehicle, tr: Track): Float64Array {
    const grip = car.gripPlan(), key = `${car.spec.id}:${this.pace}:${grip?.key ?? ''}`;
    if (!this.plan || key !== this.planKey) { this.plan = linePlan(raceLine(tr), car.spec, this.pace, grip); this.widePlan = linePlan(centreLine(tr), car.spec, this.pace, grip); this.planKey = key; }
    return this.plan;
  }
  private planned(car: Vehicle, tr: Track) { return this.linePlan(car, tr)[pointAt(tr, car.proj.s + Math.max(4, car.speedF * 0.12)).i]; }

  // The pedals and wheel for the line `off` m to the side: the path's own curvature with a pull back onto it, then the
  // yaw rate held to it, so understeer does not carry the car wide (as LibreCorsa's autopilot).
  private follow(car: Vehicle, tr: Track, off: number, cap: number): DriveInput {
    const line = raceLine(tr), plan = this.linePlan(car, tr);
    const { i, s, lat } = car.proj, v = Math.max(0, car.speedF), slow = Math.max(3, v), half = car.shape.halfWidth + EDGE;
    const at = (d: number) => { const p = pointAt(tr, s + d), j = (p.i + 1) % tr.N, f = clamp(wrap(s + d - tr.S[p.i], tr.L) / (tr.S[p.i + 1] - tr.S[p.i]), 0, 1); return { i: p.i, j, f }; };
    const mix = (a: Float64Array, p: Between) => a[p.i] + (a[p.j] - a[p.i]) * p.f;
    const side = (p: Between) => clamp(mix(line.lat, p) + off, half - tr.WR[p.i], tr.WL[p.i] - half);
    const here = at(0), Ld = Math.max(LOOK_MIN, v * LOOK_SECS), far = at(Ld), n = side(far);
    const tx = mix(tr.X, far) + tr.NX[far.i] * n - car.pos.x, tz = mix(tr.Z, far) + tr.NZ[far.i] * n - car.pos.z;
    const a = Math.atan2(tx * car.left.x + tz * car.left.z, tx * car.fwd.x + tz * car.fwd.z);
    const err = side(here) - lat, drift = v * mix(line.slope, here) - (car.vel.x * tr.NX[i] + car.vel.z * tr.NZ[i]);
    const kappa = (2 * Math.sin(a)) / Math.max(5, Math.hypot(tx, tz)) + clamp(PULL * err + DAMP * drift, -PULL_MAX, PULL_MAX) / Math.max(100, v * v);
    const wb = car.spec.zFront - car.spec.zRear, vl = car.vel.dot(car.left), slip = Math.atan2(vl, slow);
    const front = Math.atan2(vl + car.angv.y * car.spec.zFront, slow);
    const yaw = v * kappa - car.angv.y, gain = wb / Math.max(10, v), sharp = 0.5 + 3 * clamp((v - 65) / 30, 0, 1);
    const wish = Math.atan(wb * kappa) + car.spec.autoUndersteer * v * v * kappa + 0.8 * slip + sharp * gain * yaw + this.trim;
    const steerAngle = clamp(wish, front - FRONT_SLIP, front + FRONT_SLIP);
    if (steerAngle === wish) this.trim = clamp(this.trim + 2 * gain * yaw * DT, -0.05, 0.05);
    const ahead = at(Math.max(4, v * 0.12)), fast = mix(plan, ahead);
    const vt = Math.min(cap, fast + Math.min(0, mix(this.widePlan!, ahead) - fast) * clamp(Math.abs(off) / OFF_LINE, 0, 1));
    return { throttle: clamp((vt - v) * 0.5, 0, 1), brake: clamp((v - vt) * 0.4, 0, 1), steer: 0, analog: true, steerAngle, autoGears: true };
  }
}

interface Between { i: number; j: number; f: number }   // two track samples and the share from the first to the second
const wrap = (d: number, L: number) => (d < 0 ? d + L : d >= L ? d - L : d);

// The first real corner (radius under 150 m) from s: its side (+1 left, -1 right, 0: none within `within` m) and how far off.
interface Corner { side: number; d: number }
function nextCorner(tr: Track, s: number, within: number): Corner {
  const step = tr.L / tr.N;
  for (let d = 0; d < within; d += 2 * step) {
    const k = tr.KS[pointAt(tr, s + d).i];
    if (Math.abs(k) > 1 / 150) return { side: Math.sign(k), d };
  }
  return { side: 0, d: within };
}

// Paces for a field of n drivers at a difficulty (a pace for the quickest): spread evenly over `spread` below it,
// then shuffled by the seed, so the quickest is not always the first added.
export function fieldPaces(n: number, top: number, spread: number, rand: () => number): number[] {
  const p = Array.from({ length: n }, (_, k) => Math.min(MAX_PACE, top * (1 - (n > 1 ? (spread * k) / (n - 1) : 0))));
  for (let k = n - 1; k > 0; k--) { const j = Math.floor(rand() * (k + 1)); [p[k], p[j]] = [p[j], p[k]]; }
  return p;
}
