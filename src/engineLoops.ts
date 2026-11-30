// ============================================================================
// Engine loops: a piston engine's exhaust sound, synthesised into seamless loop buffers that SoundGraph plays the
// way sample-based racing sims play recordings (one loop per rpm point and load, crossfaded, playbackRate
// following rpm). Plain JS, no Web Audio, so it runs (and is tested) in Node.
//
// Per firing: an exhaust blowdown pulse (fast rise, decay over part of the firing interval) with combustion noise
// riding on it, into its bank's pipe (a waveguide: the pulse reflects inverted from the open end, which gives the
// pipe its resonances). A cross-plane V8's banks each fire unevenly (90-180-270 degree gaps), so each bank's pulse
// train holds half orders of the crank that the two banks together cancel; with side exits the banks reach the
// listener at different distances and levels, so some of them stay. Fixed differences between cylinders and
// random cycle-to-cycle variation (much more on the overrun) add the lump. Then the radiated sound (pressure plus
// its rate of change), saturation (the bark) and a lowpass, both harder on load, with a low resonance of the
// exhaust and body between them (the weight, fullest on the overrun). Those numbers (SHAPE) are the GT3's; a voice
// changes any of them (LoopVoice.shape): the F1's flat-plane V8 fires each bank evenly into short pipes, with hard
// pulses and a bright lowpass, made at twice the sample rate and band-limited, and with common phases (LoopShape.phases).
// Everything is periodic over the loop: pulses and noise wrap around, and the filters run over the loop twice so
// only their steady state is kept. loopSteps makes a loop a few ms at a time, so the graph spreads it over frames.
// ============================================================================

export interface LoopVoice {
  firing: number[];            // bank (0 or 1) of each cylinder in firing order; firings are evenly spaced in crank angle
  rpms: number[];              // the loops' rpm points (of the note: EngineVoice.pitch times the engine's), rising; each
                               // loop's exact rpm is within a few rpm of these
  pipes: [number, number];     // m: exhaust length per bank
  exitGap: number;             // m: how much further the second bank's exit is from the listener
  body: [hz: number, q: number, dbCoast: number, dbLoad: number];   // resonance of the exhaust and body (the GT3's: its weight)
  level: number;               // gain of the loops into the engine chain (they are all at LOOP_RMS)
  rough: number;               // slow random level wobble on top of the loops, 0..1
  crackle: number;             // overrun pop level (0: none)
  whine: [hzPerMs: number, level: number];   // straight-cut gear whine: pitch per m/s of road speed, level (0: none)
  shape?: Partial<LoopShape>;  // the synthesis' numbers, where they differ from SHAPE's (the GT3's)
}

// How the loops are made. [overrun, full throttle] pairs change with the load.
export interface LoopShape {
  pulse: Pair;                 // blowdown pulse height
  rise: Pair;                  // s: pulse rise time (a big charge blows down hard)
  decay: Pair;                 // pulse decay, in firing intervals
  jitter: Pair;                // random pulse height variation per firing (the overrun burble)
  noise: Pair;                 // combustion / flow noise riding on the pulses
  bright: Pair;                // Hz: radiated lowpass
  drive: Pair;                 // saturation
  reflect: Pair;               // pipe end reflection
  bankGain: number;            // the far bank's level at the listener
  radiateHz: number;           // radiated sound: the pressure and its rate of change weigh the same here
  spread: [gain: number, deg: number];   // fixed differences between cylinders: height (+-half of it), crank degrees (+-half)
  oversample: number;          // made at this multiple of the sample rate, then band-limited (the saturation's aliases)
  // The loop's periodic part (its mean engine cycle) given the phases of decaying pulses with this decay (firing
  // intervals): the same at each order in every loop, so the graph's crossfades between rpm points and loads add
  // in phase instead of notching out lines where the loops' own phases differ (the pipes' and filters' phase moves
  // with rpm). 0: the loop's own phases.
  phases: number;
}
type Pair = readonly [overrun: number, load: number];

export interface EngineLoop {
  data: Float32Array<ArrayBuffer>;   // mono, at the sample rate it was made for; loops seamlessly
  rpm: number;                 // the exact rpm it was made at (play at rate = rpm / this)
  cycles: number;              // engine cycles (two crank turns) in the loop
}

const LOOP_SECONDS = 1.1;      // long enough that the cycle-to-cycle variation does not audibly repeat
const SOUND_SPEED = 520;       // m/s in the hot exhaust
const AIR_SPEED = 343;         // m/s outside
export const LOOP_RMS = 0.2;   // every loop is normalised to this level (the graph sets the loudness)

// The GT3's, and every voice's where it gives none of its own.
export const SHAPE: Readonly<LoopShape> = {
  pulse: [0.3, 1], rise: [0.5e-3, 0.16e-3], decay: [0.22, 0.32], jitter: [0.3, 0.06], noise: [0.12, 0.2],
  bright: [1000, 2800], drive: [0.5, 1.3], reflect: [0.4, 0.45],
  bankGain: 0.6, radiateHz: 1600, spread: [0.3, 3], oversample: 1, phases: 0,
};

// Working buffers, zeroed, kept from loop to loop (allocating a loop's megabytes afresh each time stalled the GC).
const work: Float32Array<ArrayBuffer>[] = [];
function scratch(i: number, n: number) {
  if (!work[i] || work[i].length < n) work[i] = new Float32Array(n);
  const b = work[i].subarray(0, n); b.fill(0); return b;
}

// Seeded random (mulberry32): the same loops on every run.
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const lerp = (pair: readonly [number, number], load: number) => pair[0] + (pair[1] - pair[0]) * load;

// One loop at about `rpm`, at load 0 (overrun) to 1 (full throttle). Loops made with the same seed at the same rpm
// share their firing times, so the graph can crossfade them in phase.
export function engineLoop(v: LoopVoice, sr: number, rpm: number, load: number, seed = 1): EngineLoop {
  const steps = loopSteps(v, sr, rpm, load, seed);
  for (;;) { const r = steps.next(); if (r.done) return r.value; }
}

// The same, a step at a time (each a few ms at most), so the graph can spread a loop over several frames.
export function* loopSteps(v: LoopVoice, sr: number, rpm: number, load: number, seed = 1): Generator<void, EngineLoop> {
  const s = v.shape ? { ...SHAPE, ...v.shape } : SHAPE, os = s.oversample, fs = sr * os;
  const cyl = v.firing.length;
  const base = Math.round(sr * 120 / rpm);                   // samples per engine cycle, whole: the loop is exact
  const cycles = Math.max(1, Math.round(sr * LOOP_SECONDS / base));
  const cycle = base * os, n = cycle * cycles, interval = cycle / cyl;   // made at fs

  // Excitation per bank: pulses (the envelope the combustion noise then follows).
  const exc = [scratch(0, n), scratch(1, n)];
  const timing = rng(seed), height = rng(seed * 7 + 3);
  // fixed per-cylinder differences (breathing, runner length): the GT3's +-15% height, +-1.5 crank degrees
  const cylGain = v.firing.map(() => 1 + s.spread[0] * (timing() - 0.5));
  const cylShift = v.firing.map(() => (timing() - 0.5) * s.spread[1] / 720 * cycle);
  const tr = lerp(s.rise, load) * fs, td = lerp(s.decay, load) * interval;
  const span = Math.ceil(tr * 4 + td * 7), m1 = Math.exp(-1 / tr), m2 = Math.exp(-1 / td);
  const amp = lerp(s.pulse, load), jit = lerp(s.jitter, load) * (1 + 2000 / rpm) * 0.5;   // more at low rpm
  for (let c = 0; c < cycles; c++) {
    for (let k = 0; k < cyl; k++) {
      const t0 = c * cycle + k * interval + cylShift[k] + (timing() - 0.5) * 0.004 * interval;
      const a = amp * cylGain[k] * Math.max(0.05, 1 + jit * (height() + height() - 1));
      const e = exc[v.firing[k]];
      const i0 = Math.ceil(t0);
      let r = Math.exp((t0 - i0) / tr), d = a * Math.exp((t0 - i0) / td), j = i0 % n;
      for (let i = 0; i < span; i++) {   // a (1 - exp(-tau / tr)) exp(-tau / td), by recurrence
        const p = d * (1 - r);
        e[j] += p;
        r *= m1; d *= m2; if (++j === n) j = 0;
      }
    }
    if (c % 64 === 63) yield;
  }
  yield;
  const noiseAmp = lerp(s.noise, load);
  let ns = (seed * 2654435761) >>> 0 || 1;
  for (let b = 0; b < 2; b++) {
    const e = exc[b];
    let prev = 0;
    for (let i = 0; i < n; i++) {   // xorshift white noise, differenced: hiss rather than rumble
      ns ^= ns << 13; ns ^= ns >>> 17; ns ^= ns << 5;
      const w = (ns >>> 0) / 2147483648 - 1;
      e[i] += noiseAmp * e[i] * (w - 0.6 * prev); prev = w;
    }
    yield;
  }

  // Each bank's pipe, then to the listener: the second bank's exit is further away.
  let out = os > 1 ? scratch(2, n) : new Float32Array(n);
  const gap = v.exitGap / AIR_SPEED * fs, dull = os === 1 ? 0.55 : 1 - 0.45 ** (1 / os);
  for (let b = 0; b < 2; b++) {
    const y = pipe(exc[b], scratch(3, n), 2 * v.pipes[b] / SOUND_SPEED * fs, lerp(s.reflect, load), dull);
    const g = b ? s.bankGain : 1, delay = b ? gap : 0, d0 = Math.floor(delay), fr = delay - d0;
    for (let i = 0, ja = (n - d0) % n, jz = (n - d0 - 1) % n; i < n; i++) {
      out[i] += g * (y[ja] + (y[jz] - y[ja]) * fr);
      if (++ja === n) ja = 0; if (++jz === n) jz = 0;
    }
    yield;
  }

  // Radiated: the pressure (the low burble) plus its rate of change (the edge of each pulse).
  const dk = fs / (2 * Math.PI * s.radiateHz);
  for (let i = 0, prev = out[n - 1]; i < n; i++) { const x = out[i]; out[i] = x + dk * (x - prev); prev = x; }
  highpass(out, fs, 25);
  yield;

  // Saturation from unit RMS, harder on load (rasp), band-limited back to the sample rate if made above it, then the
  // lowpass (which also takes off what the saturation adds up high) and the common level.
  scale(out, 1 / rmsOf(out));
  const drive = lerp(s.drive, load), norm = Math.tanh(drive);
  for (let i = 0; i < n; i++) out[i] = Math.tanh(drive * out[i]) / norm;
  yield;
  if (os > 1) { out = decimate(out, os); yield; }
  peaking(out, sr, v.body[0], v.body[1], v.body[2] + (v.body[3] - v.body[2]) * load);
  const bright = lerp(s.bright, load);
  lowpass(out, sr, bright); lowpass(out, sr, bright * 2.5); highpass(out, sr, 20);
  yield;
  if (s.phases) yield* setPhases(out, base, cycles, s.phases, cyl);
  scale(out, LOOP_RMS / rmsOf(out));
  let peak = 0; for (let i = 0; i < out.length; i++) peak = Math.max(peak, Math.abs(out[i]));
  if (peak > 0.98) scale(out, 0.98 / peak);
  return { data: out, rpm: 120 * sr / base, cycles };
}

// Replaces the mean cycle of x (`cycles` of `cycle` samples) by one with the same line amplitudes and the phases of
// decaying pulses: line h (h / 2 crank order) at -atan(2 pi h decay / cyl). What varies from cycle to cycle stays.
function* setPhases(x: Float32Array, cycle: number, cycles: number, decay: number, cyl: number) {
  const mean = new Float64Array(cycle), cos = new Float64Array(cycle), sin = new Float64Array(cycle);
  for (let i = 0; i < x.length; i++) mean[i % cycle] += x[i] / cycles;
  for (let j = 0; j < cycle; j++) { cos[j] = Math.cos(2 * Math.PI * j / cycle); sin[j] = Math.sin(2 * Math.PI * j / cycle); }
  const next = new Float64Array(cycle);
  for (let h = 1; 2 * h < cycle; h++) {
    let re = 0, im = 0;
    for (let j = 0, q = 0; j < cycle; j++) { re += mean[j] * cos[q]; im -= mean[j] * sin[q]; q += h; if (q >= cycle) q -= cycle; }
    const a = 2 * Math.hypot(re, im) / cycle, ph = -Math.atan(2 * Math.PI * h * decay / cyl);
    const c = a * Math.cos(ph), s = a * Math.sin(ph);   // a cos(w j + ph) = c cos(w j) - s sin(w j)
    for (let j = 0, q = 0; j < cycle; j++) { next[j] += c * cos[q] - s * sin[q]; q += h; if (q >= cycle) q -= cycle; }
    if (h % 128 === 0) yield;
  }
  for (let i = 0; i < x.length; i++) { const j = i % cycle; x[i] += next[j] - mean[j]; }   // (the mean's DC goes)
}

// Every os-th sample of the periodic x after a lowpass at the new Nyquist (Blackman-windowed sinc, 16 os + 1 taps:
// down 74 dB from 1.33 times it, so what would fold into the audible band is gone; the rest folds above 16 kHz at
// 48 kHz, under the loop's own lowpass).
function decimate(x: Float32Array, os: number) {
  const taps = 16 * os + 1, half = (taps - 1) / 2, h = new Float64Array(taps), fc = 0.5 / os;
  let sum = 0;
  for (let k = 0; k < taps; k++) {
    const t = k - half, w = 0.42 - 0.5 * Math.cos(2 * Math.PI * k / (taps - 1)) + 0.08 * Math.cos(4 * Math.PI * k / (taps - 1));
    h[k] = w * (t ? Math.sin(2 * Math.PI * fc * t) / (Math.PI * t) : 2 * fc); sum += h[k];
  }
  const n = x.length, m = n / os, y = new Float32Array(m);
  for (let i = 0; i < m; i++) {
    let acc = 0;
    for (let k = 0, j = (i * os - half + n) % n; k < taps; k++) { acc += h[k] * x[j]; if (++j === n) j = 0; }
    y[i] = acc / sum;
  }
  return y;
}

// The loops a voice plays, in order: point k's on-load loop is number 2k, its overrun loop 2k + 1.
export const loopCount = (v: LoopVoice) => v.rpms.length * 2;
export const makeLoop = (v: LoopVoice, sr: number, k: number) => engineLoop(v, sr, v.rpms[k >> 1], k & 1 ? 0 : 1, (k >> 1) + 1);
export const makeLoopSteps = (v: LoopVoice, sr: number, k: number) => loopSteps(v, sr, v.rpms[k >> 1], k & 1 ? 0 : 1, (k >> 1) + 1);

// A pipe as a waveguide: what goes in comes back after the round trip `delay` (samples, fractional), inverted by
// the open end, a little duller and weaker each time. Run over the periodic input twice; the second pass is kept.
function pipe(x: Float32Array, y: Float32Array, delay: number, reflect: number, dull: number) {
  const n = x.length, d0 = Math.floor(delay), fr = delay - d0;
  let lp = 0;
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0, ja = n - d0, jb = n - d0 - 1; i < n; i++) {
      lp += dull * (y[ja] + (y[jb] - y[ja]) * fr - lp);
      y[i] = x[i] - reflect * lp;
      if (++ja === n) ja = 0; if (++jb === n) jb = 0;
    }
  }
  return y;
}

// One-pole filters (the lowpass two in a row), warmed up on one pass over the loop so they start in steady state.
function lowpass(x: Float32Array, sr: number, hz: number) {
  const k = 1 - Math.exp(-2 * Math.PI * hz / sr);
  let s1 = 0, s2 = 0;
  for (let i = 0; i < x.length; i++) { s1 += k * (x[i] - s1); s2 += k * (s1 - s2); }
  for (let i = 0; i < x.length; i++) { s1 += k * (x[i] - s1); s2 += k * (s1 - s2); x[i] = s2; }
}
// Peaking EQ (RBJ cookbook, as Web Audio's 'peaking' biquad), run twice over the loop like the others.
function peaking(x: Float32Array, sr: number, hz: number, q: number, db: number) {
  const A = 10 ** (db / 40), w = 2 * Math.PI * hz / sr, al = Math.sin(w) / (2 * q), c = Math.cos(w), a0 = 1 + al / A;
  const b0 = (1 + al * A) / a0, b1 = -2 * c / a0, b2 = (1 - al * A) / a0, a1 = -2 * c / a0, a2 = (1 - al / A) / a0;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < x.length; i++) {
      const x0 = x[i], y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1; x1 = x0; y2 = y1; y1 = y0;
      if (pass) x[i] = y0;
    }
  }
}
function highpass(x: Float32Array, sr: number, hz: number) {
  const k = 1 - Math.exp(-2 * Math.PI * hz / sr);
  let s = 0;
  for (let i = 0; i < x.length; i++) s += k * (x[i] - s);
  for (let i = 0; i < x.length; i++) { s += k * (x[i] - s); x[i] -= s; }
}
function rmsOf(x: Float32Array) { let s = 0; for (let i = 0; i < x.length; i++) s += x[i] * x[i]; return Math.sqrt(s / x.length) || 1; }
function scale(x: Float32Array, k: number) { for (let i = 0; i < x.length; i++) x[i] *= k; }
