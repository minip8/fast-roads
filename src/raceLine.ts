import type { CarInfo } from './cars';
import type { GripPlan } from './conditions';
import type { Track } from './track';
import { clamp, smoothClosed, wrapI } from './util';

// The AI drivers' racing line (the least curved path the road has room for) and how fast a car can take it. The
// autopilot keeps to the centreline: its laps are pinned.
export interface RaceLine {
  readonly lat: Float64Array;          // m left of the centreline, per track sample
  readonly slope: Float64Array;        // its change per metre
  readonly k: Float64Array;            // the path's own curvature (1/m, + left)
  readonly ds: Float64Array;           // m along the path to the next sample
}

const EDGE = 1.6;                      // m from the car's centre line to the edge of the road
const TURN_R = 11;                     // m: a hairpin's inside is out of reach where the path would be tighter (the F1s' full lock: 9.7)
const STEPS = [32, 16, 8, 4, 2, 1];    // samples between the points moved, coarse to fine: the long bends settle first
const SWEEPS = 300, OVER_RELAX = 1.5;

const lines = new WeakMap<Track, RaceLine>();
export function raceLine(tr: Track): RaceLine {
  let l = lines.get(tr);
  if (!l) lines.set(tr, l = build(tr));
  return l;
}

type Path = Pick<RaceLine, 'k' | 'ds'>;
export const centreLine = (tr: Track): Path => ({ k: tr.KS, ds: tr.K.map((_, i) => tr.S[i + 1] - tr.S[i]) });

function build(tr: Track): RaceLine {
  const N = tr.N, lo = new Float64Array(N), hi = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    lo[i] = Math.min(0, EDGE - tr.WR[i]); hi[i] = Math.max(0, tr.WL[i] - EDGE);
    for (let j = i - 3; j <= i + 3; j++) {
      const c = tr.K[wrapI(j, N)], reach = 1 / Math.max(1e-6, Math.abs(c)) - TURN_R;
      if (c > 0) hi[i] = Math.max(lo[i], Math.min(hi[i], reach)); else lo[i] = Math.min(hi[i], Math.max(lo[i], -reach));
    }
  }
  let lat = new Float64Array(N);
  for (const step of STEPS) {
    const M = Math.floor(N / step), at = Array.from({ length: M }, (_, k) => Math.round((k * N) / M) % N);
    const n = Float64Array.from(at, (i) => lat[i]), x = new Float64Array(M), z = new Float64Array(M);
    const put = (k: number) => { const i = at[k]; x[k] = tr.X[i] + tr.NX[i] * n[k]; z[k] = tr.Z[i] + tr.NZ[i] * n[k]; };
    for (let k = 0; k < M; k++) put(k);
    // Gauss-Seidel on the sum of squared second differences, each point along its normal and inside the road
    for (let sweep = 0; sweep < SWEEPS; sweep++) for (let k = 0; k < M; k++) {
      const a = wrapI(k - 2, M), b = wrapI(k - 1, M), c = (k + 1) % M, d = (k + 2) % M, i = at[k];
      const gx = x[a] - 4 * x[b] + 6 * x[k] - 4 * x[c] + x[d], gz = z[a] - 4 * z[b] + 6 * z[k] - 4 * z[c] + z[d];
      n[k] = clamp(n[k] - (OVER_RELAX * (tr.NX[i] * gx + tr.NZ[i] * gz)) / 6, lo[i], hi[i]);
      put(k);
    }
    for (let k = 0; k < M; k++) {
      const c = (k + 1) % M, len = wrapI(at[c] - at[k], N) || 1;
      for (let j = 0; j < len; j++) { const i = (at[k] + j) % N, f = j / len; lat[i] = clamp(n[k] * (1 - f) + n[c] * f, lo[i], hi[i]); }
    }
  }
  lat = smoothClosed(lat, 2, 2);
  const X = lat.map((n, i) => tr.X[i] + tr.NX[i] * n), Z = lat.map((n, i) => tr.Z[i] + tr.NZ[i] * n);
  const ds = X.map((x, i) => Math.hypot(X[(i + 1) % N] - x, Z[(i + 1) % N] - Z[i]));
  const k = ds.map((d, i) => {
    const a = wrapI(i - 1, N), b = (i + 1) % N, ux = X[i] - X[a], uz = Z[i] - Z[a], vx = X[b] - X[i], vz = Z[b] - Z[i];
    return Math.asin(clamp((uz * vx - ux * vz) / (ds[a] * d), -1, 1)) / (0.5 * (ds[a] + d));
  });
  const slope = lat.map((_, i) => (lat[(i + 1) % N] - lat[wrapI(i - 1, N)]) / (tr.S[i + 1] - tr.S[i]) / 2);
  return { lat, slope, k: smoothClosed(k, 3, 1), ds };
}

function table(speeds: readonly number[], g: readonly number[], v: number) {
  let i = 1;
  while (i < speeds.length - 1 && speeds[i] < v) i++;
  return 9.81 * (g[i - 1] + (g[i] - g[i - 1]) * clamp((v - speeds[i - 1]) / (speeds[i] - speeds[i - 1]), 0, 1));
}

export const V_MAX = 95;
// The most speed the car may carry at each sample: held round the line's bends, and braked for in time with the grip
// the cornering leaves. share: of the car's measured grip (the driver's skill); plan: worn tyres or a wet road.
export function linePlan(line: Path, spec: CarInfo, share: number, plan: GripPlan | null): Float64Array {
  const { k, ds } = line, N = k.length, v = new Float64Array(N), t = spec.limits;
  // tabled by whole m/s: a plan is remade whenever the tyres or the weather change
  const lat = new Float64Array(V_MAX + 2), brake = new Float64Array(V_MAX + 2);
  for (let s = 0; s < lat.length; s++) {
    const g = share * (plan ? plan.at(s) : 1);
    lat[s] = g * table(t.speeds, t.lat, s); brake[s] = g * table(t.speeds, t.brake, s);
  }
  const at = (a: Float64Array, s: number) => { const i = Math.floor(s); return a[i] + (a[i + 1] - a[i]) * (s - i); };
  for (let i = 0; i < N; i++) {
    const c = Math.abs(k[i]);
    let lo = 0, hi = V_MAX;
    if (at(lat, hi) >= c * hi * hi) lo = hi;
    else for (let it = 0; it < 14; it++) { const m = 0.5 * (lo + hi); if (at(lat, m) >= c * m * m) lo = m; else hi = m; }
    v[i] = lo;
  }
  for (let n = 2 * N - 1; n >= 0; n--) {
    const i = n % N, next = v[(i + 1) % N], used = Math.min(1, (Math.abs(k[i]) * next * next) / at(lat, next));
    v[i] = Math.min(v[i], Math.sqrt(next * next + 2 * at(brake, next) * Math.sqrt(1 - used * used) * ds[i]));
  }
  return v;
}
