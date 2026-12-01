import { autopilot, speedPlan } from './autopilot';
import type { CarId } from './cars';
import type { Session } from './sim';
import { pointAt, type Track } from './track';
import { clamp, wrapI } from './util';
import type { DriveInput, Vehicle } from './vehicle';

// ============================================================================
// The time trial's lead-in: every start and restart begins about LEAD_SECS before the start spot (Session.startS),
// with the autopilot driving while five lights come on (startLights.ts), evenly over the lead-in. At the start spot
// they go out and the player drives from that tick, at about the place and speed of a start without one. Nothing in
// the lead-in counts: the timing is reset at the handover, and the car gets what a placement at the start spot gives
// it (Vehicle.freshStart: tyres, brakes and battery as a placement there makes them). Session.restart() alone
// is the start without a lead-in (the setting off, the tests, the RL environment): none of this runs then.
// ============================================================================
export const LIGHTS = 5;
export const LEAD_SECS = 5;              // the lead-in's length, aimed for
const MIN_SECS = 4, MAX_SECS = 7;        // ...and the range a steadier spot may be picked from
const STRAIGHT = 1 / 300;                // curvature (1/m) under which a spot counts as straight...
const STRAIGHT_M = 15;                   // ...for this far either side

// Each car's acceleration flat out on a straight (m/s², the climb taken out) at 2.5, 7.5, 12.5... m/s: the median
// of the autopilot's at every circuit (TC on; below 25 m/s, where it is rarely flat out on a straight, the value
// there), to the speed it stops gaining at. The lead-in's speeds are the autopilot's plan (dryPlan / speedPlan),
// which is the most a car may do through the corners, capped by what this lets it reach out of them.
const ACCEL: Record<CarId, readonly number[]> = {
  lcf1: [9, 9, 9, 9, 9, 9, 8.5, 8, 7.3, 5.8, 5.3, 3.4, 2.6, 2.3, 1.1, 0.5, 0],   // (measured with no hybrid deployment)
  lc25: [9.5, 9.5, 9.5, 9.5, 9.5, 9.5, 9.5, 9, 8.5, 7.5, 6.8, 5.5, 4.5, 3.6, 2.5, 1.5, 0.7, 0],
  lcgt3: [7.8, 7.8, 7.8, 7.8, 7.8, 7.8, 6.4, 5.7, 4.7, 4.2, 3.4, 2.9, 2.35, 1.9, 1.3, 1.0, 0],
  drift: [8.5, 8.5, 8.5, 8.5, 8.6, 8.1, 9.2, 7.5, 7.2, 5.6, 5.2, 4.5, 0],
};
const ACCEL_STEP = 5;

function accel(car: CarId, v: number): number {
  const t = ACCEL[car], x = Math.max(0, v / ACCEL_STEP - 0.5), k = Math.floor(x);
  if (k >= t.length - 1) return Math.max(0, t[t.length - 1]);
  return Math.max(0, t[k] + (t[k + 1] - t[k]) * (x - k));
}

// Where the lead-in starts: `s` on the lap and the speed `speed` (m/s) the car is placed at there (on the centreline),
// and the estimated time (s) and distance (m) from it to the start spot, with the time at each sample along the way
// (`times[j]`: from the spot to the j-th sample after it), for the lights.
// `speeds`: leadSpeeds, which the lead-in's driving keeps to.
export interface LeadSpot {
  readonly s: number; readonly speed: number; readonly secs: number; readonly dist: number; readonly times: Float64Array;
  readonly speeds: Float64Array;
}

// The speeds the autopilot drives at (m/s per sample, estimated): its plan for the car (dry, or for the car's grip),
// capped by what ACCEL, times `gain`, reaches out of each corner. A forward pass from the plan's slowest point, where
// the car is at the plan's speed, once round the lap.
function passSpeeds(car: Vehicle, tr: Track, plan: Float64Array, gain: number, v = new Float64Array(tr.N)): Float64Array {
  const N = tr.N, id = car.spec.id;
  let i0 = 0;
  for (let i = 1; i < N; i++) if (plan[i] < plan[i0]) i0 = i;
  v[i0] = plan[i0];
  for (let k = 1; k <= N; k++) {
    const p = wrapI(i0 + k - 1, N), i = wrapI(i0 + k, N), ds = tr.S[p + 1] - tr.S[p], vp = v[p];
    v[i] = Math.min(plan[i], Math.sqrt(vp * vp + 2 * gain * accel(id, vp) * ds));
  }
  return v;
}

// passSpeeds with ACCEL scaled (by 0.25 to 4) so the car reaches the start spot (sample `end`) at `arrive` m/s, the
// speed it really has there on a lap (Session.flyingSpeed: TrackDef.flying, for the car's grip): what the table leaves
// out (the circuit's grades, the F1's energy, a wet track's traction) is then made up on the straight before it.
// Without `arrive` (0) the table as it is.
export function leadSpeeds(car: Vehicle, tr: Track, end: number, arrive: number): Float64Array {
  const plan = speedPlan(car, tr), v = new Float64Array(tr.N);
  if (!(arrive > 0)) return passSpeeds(car, tr, plan, 1, v);
  let lo = 0.25, hi = 4;
  for (let it = 0; it < 20; it++) {
    const m = Math.sqrt(lo * hi);
    if (passSpeeds(car, tr, plan, m, v)[end] < arrive) lo = m; else hi = m;
  }
  return passSpeeds(car, tr, plan, Math.sqrt(lo * hi), v);
}

// The lead-in for the car before the start spot (startS), reached at `arrive` m/s: walking back along leadSpeeds,
// the sample nearest LEAD_SECS between MIN_SECS and MAX_SECS that is straight for STRAIGHT_M either side (a car
// dropped in mid-corner, with no yaw yet, runs wide), else the straightest of them.
export function leadSpot(car: Vehicle, tr: Track, startS: number, arrive: number): LeadSpot {
  const N = tr.N, end = pointAt(tr, startS).i, v = leadSpeeds(car, tr, end, arrive), ds = tr.L / N;
  const reach = Math.ceil(STRAIGHT_M / ds);
  const bend = (i: number) => { let m = 0; for (let k = -reach; k <= reach; k++) m = Math.max(m, Math.abs(tr.KS[wrapI(i + k, N)])); return m; };
  let t = 0, best = -1, bestKey = Infinity;
  for (let k = 1; k < N; k++) {
    const i = wrapI(end - k, N), seg = tr.S[i + 1] - tr.S[i];
    t += seg / Math.max(1, 0.5 * (v[i] + v[wrapI(i + 1, N)]));
    if (t < MIN_SECS) continue;
    if (t > MAX_SECS) break;
    const b = bend(i), off = Math.abs(t - LEAD_SECS);
    // straight spots by their distance from LEAD_SECS; the rest after all of them, by how much they bend
    const key = b <= STRAIGHT ? off : 1e3 + b * 1e4 + off;
    if (key < bestKey) { bestKey = key; best = i; }
  }
  if (best < 0) best = wrapI(end - 1, N);   // (no sample in the window: never on a real circuit)
  // the times along it, from the spot to the start spot
  const n = wrapI(end - best, N), times = new Float64Array(n + 1);
  for (let j = 1; j <= n; j++) {
    const i = wrapI(best + j - 1, N), seg = tr.S[i + 1] - tr.S[i];
    times[j] = times[j - 1] + seg / Math.max(1, 0.5 * (v[i] + v[wrapI(i + 1, N)]));
  }
  const dist = wrapI(startS - tr.S[best], tr.L);
  // A car dropped in a bend (no straight spot in the window) starts with no yaw yet and runs wide at full cornering
  // speed; trimming the placement speed slightly lets it turn in cleanly and still reach arrive by the start spot.
  const speed = bend(best) > STRAIGHT ? v[best] * 0.92 : v[best];
  return { s: tr.S[best], speed, secs: times[n], dist, times, speeds: v };
}

// The lead-in under way: started (begin) by the game for each time trial start, ticked with the session (input before
// the tick, afterTick after it).
export class LeadIn {
  active = false;
  lit = 0;                          // lights on (0..LIGHTS)
  outAt: number | null = null;      // sim time of the last handover (the lights shown out for a moment)
  spot: LeadSpot | null = null;
  private resets = 0;               // Session.resets at the start: another placement (a stuck car put back) ends it
  private ers = false;              // Conditions.ers before the lead-in, which runs with it on (begin)

  constructor(private readonly session: Session) {}

  // Start the lead-in: the car put at its spot, a fresh car rolling at the speed there, the lights all off.
  // The hybrid deploys for the lead-in whatever the conditions say (the time trial's have it off): on its engine
  // alone the F1 cannot always gain the speed it brings to the start spot on a lap in the few hundred metres before
  // it (flat out all the way it came to Jeddah's 6 km/h slow), and with it the capped throttle (input) takes it there
  // at that speed. The handover gives the conditions and the battery back (end, Vehicle.freshStart).
  begin() {
    const ses = this.session, car = ses.car;
    if (!this.active) this.ers = ses.conditions.ers;
    ses.setConditions({ ers: true });
    const spot = this.spot = leadSpot(car, ses.track, ses.startS, ses.flyingSpeed(car, ses.startS));
    ses.restartAt(spot.s, spot.speed);
    this.resets = ses.resets;
    this.active = true; this.lit = 0; this.outAt = null;
  }

  // Ended without a handover (the setting turned off, the autopilot switched on, a room's weekend placing the car).
  // (The car goes on as it is: every caller but the autopilot's switch places it afresh.)
  cancel() { this.end(); this.lit = 0; }

  private end() {
    if (this.active) this.session.setConditions({ ers: this.ers });
    this.active = false;
  }

  // This tick's input: the autopilot's during the lead-in, else the player's. The lead-in's speeds (leadSpeeds, where
  // the car is) cap its throttle, flat out up to them and off 0.5 m/s over (braking from 3 m/s over), so a car
  // stronger than they say (the F1 deploying its full battery) still reaches the start spot at the speed a lap brings
  // it there, and one that is not is driven as the autopilot drives it.
  input(player: DriveInput): DriveInput {
    const spot = this.spot;
    if (!this.active || !spot) return player;
    const car = this.session.car, tr = this.session.track, inp = autopilot(car, tr), cap = this.capped;
    const v = Math.max(0, car.speedF), vc = spot.speeds[car.proj.i];
    Object.assign(cap, inp);
    cap.throttle = Math.min(inp.throttle, clamp((vc + 0.5 - v) * 2, 0, 1));
    cap.brake = Math.max(inp.brake, clamp((v - vc - 3) * 0.4, 0, 1));
    return cap;
  }
  private readonly capped: DriveInput = { throttle: 0, brake: 0, steer: 0, analog: true, steerAngle: 0 };

  // After the session's tick: the lights, and the handover once the car is at the start spot. True on the handover.
  afterTick(): boolean {
    const ses = this.session, spot = this.spot;
    if (!this.active || !spot) return false;
    if (ses.resets !== this.resets) { this.cancel(); return false; }   // (put back at the start spot: today's start)
    const tr = ses.track;
    let d = wrapI(ses.car.proj.s - spot.s, tr.L);
    if (d > tr.L - 200) d = 0;      // (just behind the spot)
    if (d >= spot.dist) {
      this.end();
      ses.car.freshStart?.();
      ses.timing.reset();           // nothing the autopilot did counts
      this.lit = 0; this.outAt = ses.simTime;
      return true;
    }
    const j = Math.min(spot.times.length - 1, Math.round(d / (tr.L / tr.N)));
    this.lit = clamp(Math.floor((LIGHTS + 1) * spot.times[j] / spot.secs), 0, LIGHTS);
    return false;
  }
}
