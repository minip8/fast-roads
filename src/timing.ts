import { DT } from './config';
import { GhostRecorder, GHOST_SUFFIX, ghostPose, loadGhost, saveGhost, unpackGhost, type GhostLap } from './ghost';
import { laneGate } from './pitLane';
import { inPitLane, projectOnTrack, type Track } from './track';
import { lerp } from './util';
import type { Vehicle } from './vehicle';

// ============================================================================
// Lap timing
// ============================================================================
type SectorTimes = (number | null)[];            // 3 sectors; null = not reached yet

// Saved per car in localStorage.
export interface BestStore {
  bestLap: number | null;
  bestSectors: SectorTimes;                      // best of each sector across all valid laps
  bestTrace: number[] | null;                    // elapsed time at every 10 m of the best lap (for the live delta)
  bestLapSectors: SectorTimes | null;            // sector times of the best lap itself
}

export interface Lap { time: number; sectors: SectorTimes; classes: string[]; valid: boolean; pb: boolean; reason: string }

export type TimingEvent =
  | { type: 'invalid'; reason: string; laps: 'this' | 'next' | 'both' }   // which laps it deletes
  | { type: 'sector'; k: number; t: number }
  | { type: 'lap'; lap: Lap; delta: number | null };   // delta: to the reference lap, else to the best lap before it (null: there was none, or this is the new best)

// A lap to count the delta against: its time and its trace (the elapsed time at every 10 m, as BestStore.bestTrace).
export interface DeltaLap { lapTime: number; trace: number[] }

// A timing line: across the track at sample i (s), and across the pit lane where the lane passes s (pit lanes have
// their own timing loops): each a segment (a to b) with the racing direction (tx, tz) there.
interface TimingSeg { tx: number; tz: number; ax: number; az: number; bx: number; bz: number }
interface TimingLine { i: number; s: number; segs: TimingSeg[] }

export class Timing {
  readonly lines: TimingLine[];                  // start/finish, then the two sector lines
  events: TimingEvent[] = [];                    // drained by the HUD each frame
  storeKey!: string; store!: BestStore;
  sessionBestSectors!: SectorTimes; sessionBest!: number | null;
  laps!: Lap[]; lastLap!: Lap | null;
  // current lap
  lapStart!: number | null; valid!: boolean; invalidReason!: string;
  cur!: SectorTimes; trace!: number[];
  next!: number; sectorStart!: number;           // next line expected (-1 after wrong-way); current sector start
  nextInvalid!: string;                          // why the next lap is deleted before it starts ('' if it is not)
  // A standing start (startStanding): the lap under way began on the grid, behind the line, so the first crossing of
  // the line does not end it (it carries on into sector 1, which includes the run from the grid).
  standing = false;
  // The best lap's recording (ghost.ts), replayed by the ghost car; saved next to the best times. Null if there is
  // no best lap, or its recording was lost (storage full) or is from before ghosts were recorded.
  ghost!: GhostLap | null;
  ghostSaved = true;                             // whether the last new best lap's recording fitted in storage
  lastRecording: Uint8Array | null = null;       // the last finished lap's recording, packed (valid or not; null: none)
  // The lap the delta counts against (the live delta, and a finished lap's) when it is not the best lap: the ghost
  // car's, when that drives another lap (the autopilot's: main.ts sets it). Null: the best lap, which is the ghost's.
  reference: DeltaLap | null = null;
  private readonly rec = new GhostRecorder();    // the lap under way

  // runup: how far before the line the car starts (TrackDef.startBack). That stretch is the run-up to every lap, the
  // first one from the start spot and each later one at the end of the lap before: going off the track there (all
  // four wheels out) gains speed for the lap that follows, so that lap is deleted too, as well as the lap under way.
  // A race sets it to 0: there every lap counts, and going off before the line costs only the lap under way.
  // pitLaneInvalid: a lap that goes into the pit lane is deleted (PIT LANE); a race turns it off.
  pitLaneInvalid = true;
  // persist: false keeps the best times in memory only, starting empty (another driver's timing: an AI car's)
  constructor(private readonly track: Track, storeKey: string, public runup = 0, readonly persist = true) {
    const N = track.N;
    this.lines = [0, Math.round(N / 3), Math.round((2 * N) / 3)].map((i) => {
      let l = Math.max(track.barL[i], track.WL[i] + 30) + 2, r = Math.max(track.barR[i], track.WR[i] + 30) + 2;
      const gate = track.pit && laneGate(track.pit, track.L, track.S[i]);
      // (where the lane passes the line, the track's segment stops at the lane's road, where the lane's starts)
      if (gate) { if (track.pit!.side > 0) l = Math.min(l, gate.reach(track.X[i], track.Z[i], track.NX[i], track.NZ[i])); else r = Math.min(r, gate.reach(track.X[i], track.Z[i], -track.NX[i], -track.NZ[i])); }
      const segs: TimingSeg[] = [{ tx: track.TX[i], tz: track.TZ[i],
        ax: track.X[i] - track.NX[i] * r, az: track.Z[i] - track.NZ[i] * r,
        bx: track.X[i] + track.NX[i] * l, bz: track.Z[i] + track.NZ[i] * l }];
      if (gate) segs.push(gate.seg);
      return { i, s: track.S[i], segs };
    });
    this.useStore(storeKey);
    this.reset();
  }
  // Best times are kept per car; switching store also clears this session's laps.
  useStore(key: string) {
    this.storeKey = key; this.store = this.persist ? loadStore(key) : emptyStore();
    this.ghost = this.persist ? loadGhost(key, this.store.bestLap) : null;
    this.sessionBestSectors = [null, null, null]; this.sessionBest = null;
    this.laps = []; this.lastLap = null; this.lastRecording = null;
  }
  reset() {
    this.lapStart = null; this.next = 0; this.valid = true; this.sectorStart = 0;
    this.cur = [null, null, null]; this.trace = []; this.invalidReason = ''; this.nextInvalid = '';
    this.standing = false;
    this.rec.stop();
  }
  // A race's first lap, from the grid (behind the line) at sim time t: timed from t, through the first crossing of
  // the line, to the second. Not recorded as a ghost (it is not a lap from the line).
  startStanding(t: number) {
    this.reset();
    this.lapStart = t; this.sectorStart = t; this.next = 0; this.standing = true;
  }
  // Deletes the lap under way, and with `next` the one after it too.
  invalidate(reason: string, next = false) {
    const now = this.lapStart != null && this.valid, later = next && !this.nextInvalid;
    if (now) { this.valid = false; this.invalidReason = reason; }
    if (later) this.nextInvalid = reason;
    if (now || later) this.events.push({ type: 'invalid', reason, laps: now && later ? 'both' : now ? 'this' : 'next' });
  }
  // Called once per physics tick. t0 = sim time at start of tick.
  tick(prev: { x: number; z: number }, curr: { x: number; z: number }, t0: number, dt: number, car: Vehicle) {
    const rx = curr.x - prev.x, rz = curr.z - prev.z;
    this.rec.tick(car);
    for (let k = 0; k < 3; k++) for (const ln of this.lines[k].segs) {
      const sx = ln.bx - ln.ax, sz = ln.bz - ln.az;
      const den = rx * sz - rz * sx;
      if (Math.abs(den) < 1e-9) continue;
      const qx = ln.ax - prev.x, qz = ln.az - prev.z;
      const t = (qx * sz - qz * sx) / den, u = (qx * rz - qz * rx) / den;
      if (t < 0 || t > 1 || u < 0 || u > 1) continue;
      const tc = t0 + t * dt;
      if (rx * ln.tx + rz * ln.tz < 0) { this.invalidate('WRONG WAY'); if (k === 0) this.next = -1; continue; }
      this.cross(k, tc, t0, t0 + dt, car);
    }
    // the pit lane: a lap through it is no lap for the best times (in the time trial it would be a shortcut at full
    // speed); a race times it as any other (the limiter makes it slow)
    if (this.pitLaneInvalid && inPitLane(this.track, curr.x, curr.z, car.proj.i)) this.invalidate('PIT LANE');
    // track limits
    if (car.wheels.every((w) => w.out)) {
      // in the run-up: on the out lap, or in the last sector at most `runup` m before the line
      const runup = (this.lapStart == null || this.next === 0) && car.proj.s > this.track.L - this.runup;
      this.invalidate('TRACK LIMITS', runup);
    }
    // delta trace (10 m buckets)
    if (this.lapStart != null) {
      const el = t0 + dt - this.lapStart, d = car.proj.s;
      if (!(d > this.track.L - 60 && el < 6)) {
        const bkt = Math.floor(d / 10);
        if (this.trace[bkt] == null && (bkt === 0 || this.trace[bkt - 1] != null)) this.trace[bkt] = el;
      }
    }
  }
  // tc: when the line was crossed; tStart, tEnd: sim time at the start and end of this tick
  private cross(k: number, tc: number, tStart: number, tEnd: number, car: Vehicle) {
    if (k === 0) {
      if (this.standing && this.next === 0) { this.standing = false; this.next = 1; return; }
      if (this.lapStart != null && this.next === 0) {
        this.cur[2] = tc - this.sectorStart;
        this.rec.finish(car, tEnd - this.lapStart, tc - this.lapStart);
        this.completeLap(tc - this.lapStart);
      }
      this.rec.begin(car, tStart - tc);
      this.lapStart = tc; this.sectorStart = tc; this.next = 1;
      this.valid = !this.nextInvalid; this.invalidReason = this.nextInvalid; this.nextInvalid = '';
      this.cur = [null, null, null]; this.trace = [0];
      return;
    }
    if (this.lapStart != null && this.next === k) {
      this.cur[k - 1] = tc - this.sectorStart;
      this.sectorStart = tc;
      this.next = (k + 1) % 3;
      this.events.push({ type: 'sector', k: k - 1, t: this.cur[k - 1]! });
    }
  }
  sectorClass(k: number, t: number | null) {
    if (t == null) return '';
    if (!this.valid) return 'yellow';
    const pb = this.store.bestSectors[k];
    if (pb == null || t <= pb + 1e-6) return 'purple';
    const sb = this.sessionBestSectors[k];
    if (sb == null || t <= sb + 1e-6) return 'green';
    return 'yellow';
  }
  private completeLap(lapTime: number) {
    const sectors = this.cur.slice();
    const valid = this.valid;
    const classes = sectors.map((t, k) => this.sectorClass(k, t));
    const packed = this.lastRecording = this.rec.pack();
    let pb = false;
    if (valid) {
      sectors.forEach((st, k) => {
        const t = st!;   // a valid lap crossed every sector line, so all three are set
        if (this.sessionBestSectors[k] == null || t < this.sessionBestSectors[k]) this.sessionBestSectors[k] = t;
        if (this.store.bestSectors[k] == null || t < this.store.bestSectors[k]) this.store.bestSectors[k] = t;
      });
      if (this.sessionBest == null || lapTime < this.sessionBest) this.sessionBest = lapTime;
      if (this.store.bestLap == null || lapTime < this.store.bestLap) {
        pb = true;
        this.store.bestLap = lapTime; this.store.bestTrace = this.trace.slice(); this.store.bestLapSectors = sectors;
      }
      if (this.persist) saveStore(this.storeKey, this.store);   // first: the times must not depend on the recording fitting
      if (pb && this.persist) {
        this.ghost = packed && unpackGhost(packed);   // as it will load next time
        this.ghostSaved = saveGhost(this.storeKey, packed);
      }
    }
    const against = this.reference ? this.reference.lapTime : pb ? null : this.store.bestLap;
    this.lastLap = { time: lapTime, sectors, classes, valid, pb, reason: this.invalidReason };
    this.laps.unshift(this.lastLap);
    this.events.push({ type: 'lap', lap: this.lastLap, delta: against != null ? lapTime - against : null });
  }
  // How far behind (+) or ahead (-) of the reference lap, else the best lap, the car is at lap position s, in seconds.
  liveDelta(simTime: number, s: number) {
    const bt = this.reference ? this.reference.trace : this.store.bestTrace;
    if (this.lapStart == null || !bt || !bt.length) return null;
    const el = simTime - this.lapStart;
    if (s > this.track.L - 60 && el < 6) return 0;
    const f = s / 10, b = Math.floor(f);
    if (bt[b] == null || bt[b + 1] == null) return null;
    return el - lerp(bt[b], bt[b + 1], f - b);
  }
}
// A recorded lap's trace: the elapsed time at every 10 m of the lap, taken from its playback tick by tick by the rule
// Timing.tick takes the lap under way's by, so the live delta against it reads zero when the car is level with the
// ghost that replays it.
export function lapTrace(track: Track, g: GhostLap): number[] {
  const trace: number[] = [0], proj = { i: -1, s: 0, lat: 0 };
  const pose = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, roll: 0, steer: 0, dist: 0 };
  for (let k = 1, t = DT; t <= g.lapTime; t = ++k * DT) {
    ghostPose(g, t, pose);
    const d = projectOnTrack(track, pose.x, pose.z, proj.i, proj).s;
    if (d > track.L - 60 && t < 6) continue;
    const bkt = Math.floor(d / 10);
    if (trace[bkt] == null && (bkt === 0 || trace[bkt - 1] != null)) trace[bkt] = t;
  }
  return trace;
}
// Saved best times, or empty ones if there are none or they're unreadable (corrupt, or from an incompatible version).
const emptyStore = (): BestStore => ({ bestLap: null, bestSectors: [null, null, null], bestTrace: null, bestLapSectors: null });
export function loadStore(key: string): BestStore {
  const empty = emptyStore();
  try {
    const s: unknown = JSON.parse(localStorage.getItem(key) ?? 'null');
    const store = s && typeof s === 'object' ? { ...empty, ...s } : null;   // fields added later default to empty
    if (isBestStore(store)) return store;
  } catch { /* storage unavailable or corrupt */ }
  return empty;
}
const isTime = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v > 0;
const isSectors = (v: unknown) => Array.isArray(v) && v.length === 3 && v.every((t) => t === null || isTime(t));
function isBestStore(s: object | null): s is BestStore {
  if (!s) return false;
  const b = s as Record<keyof BestStore, unknown>;
  return (b.bestLap === null || isTime(b.bestLap)) && isSectors(b.bestSectors)
    && (b.bestTrace === null || (Array.isArray(b.bestTrace) && b.bestTrace.every((t) => t === null || Number.isFinite(t))))
    && (b.bestLapSectors === null || isSectors(b.bestLapSectors));
}
// Deletes the best times and ghost saved for a key ("Reset best times"); useStore(key) then starts afresh.
export function clearStore(key: string) {
  try { localStorage.removeItem(key); localStorage.removeItem(key + GHOST_SUFFIX); } catch { /* storage unavailable */ }
}
function saveStore(key: string, s: BestStore) { try { localStorage.setItem(key, JSON.stringify(s)); } catch { /* storage unavailable */ } }
