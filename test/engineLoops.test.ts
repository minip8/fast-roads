// The synthesised engine loops (src/engineLoops.ts): seamless, bounded, the same every time; the GT3's with the
// spectrum of a cross-plane V8 (the firing order strongest, half orders of the crank present, weight under the firing
// note and little buzz above it), the F1's with that of a V8-era F1 scream (the firing order strongest, no half
// orders, a bright stack above it, every loop in phase with the others); both brighter on load than on the overrun,
// and still plainly there on the overrun and at idle.
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { engineGain, engineLoad } from '../src/audioGraph';
import { CARS } from '../src/cars';
import { engineLoop, LOOP_RMS, loopCount, loopSteps, makeLoop, type EngineLoop, type LoopVoice } from '../src/engineLoops';
import { aWeight } from './aWeight';

const SR = 48000;
const voice = CARS.lcgt3.sound.loops!;
const loops = Array.from({ length: loopCount(voice) }, (_, k) => makeLoop(voice, SR, k));
const f1Voice = CARS.lcf1.sound.loops!;
const f1Loops = Array.from({ length: loopCount(f1Voice) }, (_, k) => makeLoop(f1Voice, SR, k));

// Amplitude (and phase) of crank order `order`: the loop holds a whole number of engine cycles (two crank turns), so
// every half order falls exactly on a DFT bin, and that bin is the same bin of the loop's mean cycle.
const means = new WeakMap<EngineLoop, Float64Array>();
function orderDft(l: EngineLoop, order: number) {
  let m = means.get(l);
  if (!m) {
    const c = l.data.length / l.cycles; m = new Float64Array(c);
    for (let i = 0; i < l.data.length; i++) m[i % c] += l.data[i] / l.cycles;
    means.set(l, m);
  }
  const w = 2 * Math.PI * Math.round(2 * order) / m.length;
  let re = 0, im = 0;
  for (let i = 0; i < m.length; i++) { re += m[i] * Math.cos(w * i); im -= m[i] * Math.sin(w * i); }
  return { amp: Math.hypot(re, im) * 2 / m.length, phase: Math.atan2(im, re) };
}
const orderAmp = (l: EngineLoop, order: number) => orderDft(l, order).amp;
const db = (a: number, b: number) => 20 * Math.log10(a / b);
// Amplitude-weighted mean frequency of the half-order lines up to 8 kHz.
function centroid(l: EngineLoop) {
  const f0 = l.rpm / 120; let num = 0, den = 0;
  for (let h = 1; h * f0 < 8000; h++) { const a = orderAmp(l, h / 2); num += a * h * f0; den += a; }
  return num / den;
}

describe.each([['GT3', voice, loops], ['F1', f1Voice, f1Loops]] as const)('%s engine loops', (_, v, ls) => {
  it('has an on-load and an overrun loop per rpm point, in phase with each other', () => {
    expect(ls).toHaveLength(v.rpms.length * 2);
    v.rpms.forEach((rpm, p) => {
      const on = ls[2 * p], off = ls[2 * p + 1];
      expect(on.rpm).toBe(off.rpm);
      expect(on.data.length).toBe(off.data.length);
      expect(Math.abs(on.rpm - rpm)).toBeLessThan(rpm * 0.005);
      expect(on.data.length).toBe(Math.round(SR * 120 / on.rpm) * on.cycles);   // whole engine cycles
    });
  });

  it('is bounded, at the common level, and the same every time', () => {
    for (const l of ls) {
      let peak = 0, ss = 0;
      for (const s of l.data) { expect(Number.isFinite(s)).toBe(true); peak = Math.max(peak, Math.abs(s)); ss += s * s; }
      expect(peak).toBeLessThanOrEqual(0.981);
      expect(Math.sqrt(ss / l.data.length)).toBeGreaterThan(LOOP_RMS * 0.9);
      expect(Math.sqrt(ss / l.data.length)).toBeLessThan(LOOP_RMS * 1.01);
    }
    expect(engineLoop(v, SR, 4000, 1, 3).data).toEqual(engineLoop(v, SR, 4000, 1, 3).data);
  });

  // Each loop is a whole number of engine cycles, so its seam falls on a cycle start: the step across it must be
  // like the step at the other cycle starts (a firing may begin there), not a jump.
  it('loops without a click: the seam is like any other cycle start', () => {
    for (const l of ls) {
      const x = l.data, n = x.length, cycle = n / l.cycles;
      const d2 = (i: number) => Math.abs(x[(i + 1 + n) % n] - 2 * x[(i + n) % n] + x[(i + n - 1) % n]);
      const step = (i: number) => Math.max(d2(i), d2(i - 1));
      const others = Array.from({ length: l.cycles - 1 }, (_, c) => step((c + 1) * cycle));
      expect(step(0)).toBeLessThan(1.5 * Math.max(...others));
    }
  });

  it('is brighter on load than on the overrun', () => {
    for (let p = 0; p < v.rpms.length; p++) expect(centroid(ls[2 * p])).toBeGreaterThan(1.5 * centroid(ls[2 * p + 1]));
  });
});

describe('GT3 engine loops', () => {
  // The F1's voice made its numbers per voice (LoopShape) and the loops a step at a time: the GT3's must not move.
  it('are the same loops as before the F1 had loops of its own', () => {
    const h = createHash('sha256');
    for (const l of loops) { h.update(new Uint8Array(l.data.buffer, l.data.byteOffset, l.data.byteLength)); h.update(`${l.rpm},${l.cycles};`); }
    expect(h.digest('hex')).toBe('94263d0e25606c1f79f21e98c200bb6a2d737d4ac80f6b82273eafe40747798c');
  });

  it('has the firing order strongest and the cross-plane half orders', () => {
    for (const l of loops) {
      const fire = orderAmp(l, 4);
      for (const o of [0.5, 1, 2, 3, 3.5, 5, 6]) expect(db(orderAmp(l, o), fire)).toBeLessThan(-6);
      // each bank fires unevenly: 1.5 and 2.5 come through from the side exits
      expect(db(Math.max(orderAmp(l, 1.5), orderAmp(l, 2.5)), fire)).toBeGreaterThan(-25);
    }
  });

  // Share of the loop's power in the half orders under the firing order (the rumble), above four times it (the
  // buzz), and from 1 to 4 kHz. Before the loops were deepened: 8-27% under from 2,800 rpm, up to 25% buzz and 38%
  // from 1 to 4 kHz on load. At 2,000 rpm the firing note itself (133 Hz) is the low end.
  function shares(l: EngineLoop) {
    const f0 = l.rpm / 120; let all = 0, under = 0, buzz = 0, mid = 0;
    for (let h = 1; h * f0 < 12000; h++) {
      const e = orderAmp(l, h / 2) ** 2, f = h * f0;
      all += e; if (h < 8) under += e; if (h > 32) buzz += e; if (f >= 1000 && f < 4000) mid += e;
    }
    return { under: under / all, buzz: buzz / all, mid: mid / all };
  }
  it('has weight under the firing note and little buzz above it, rounder still on the overrun', () => {
    voice.rpms.forEach((rpm, p) => {
      const on = shares(loops[2 * p]), off = shares(loops[2 * p + 1]);
      if (rpm > 2500) { expect(on.under).toBeGreaterThan(0.25); expect(off.under).toBeGreaterThan(0.3); }
      expect(on.buzz).toBeLessThan(0.06); expect(on.mid).toBeLessThan(0.2);
      expect(off.buzz).toBeLessThan(on.buzz / 3); expect(off.mid).toBeLessThan(on.mid / 3);
    });
  });
});

// The F1 2026 is voiced as a 2.4 l flat-plane V8 of 2006-2013 at up to 18,000 rpm (EngineVoice.pitch 1.44: the
// loops' rpm points are the note's).
describe('F1 engine loops', () => {
  const ON_TRACK = 9000;   // the note's rpm at the lowest engine rpm a lap uses (6,300 x 1.44)
  const lines = (l: EngineLoop) => {   // power per half order up to the Nyquist frequency
    const f0 = l.rpm / 120, e: number[] = [];
    for (let h = 1; h * f0 < SR / 2; h++) e[h] = orderAmp(l, h / 2) ** 2;
    return e;
  };
  // Share of the power off the 2nd order and its multiples (each bank's firing rate): the half orders and odd orders.
  const offOrder = (l: EngineLoop) => { const e = lines(l); let all = 0, on = 0; e.forEach((p, h) => { all += p; if (h % 4 === 0) on += p; }); return 1 - on / all; };

  // Flat-plane crank, each bank firing evenly (every 180 degrees) into its own exhaust: the 4th order (the whole
  // engine's firing) strongest, the 2nd (one bank's) and its multiples under it, no half or odd orders. Now from
  // 9,000 rpm the 4th leads by 1-10 dB; at the lowest points (an idle) the 8th rides up to 1 dB over it.
  it('fires evenly: the 4th order strongest, the 2nd and its multiples under it, no half orders', () => {
    for (const l of f1Loops) {
      const fire = orderAmp(l, 4);
      const strongest = Math.max(...Array.from({ length: 32 }, (_, k) => orderAmp(l, (k + 1) / 2)));
      if (l.rpm > ON_TRACK) expect(fire).toBe(strongest); else expect(db(strongest, fire)).toBeLessThan(3);
      for (const o of [0.5, 1, 1.5, 2.5, 3, 3.5, 5, 7]) expect(db(orderAmp(l, o), fire)).toBeLessThan(-25);   // now -34 or under
      if (l.rpm > ON_TRACK) expect(db(orderAmp(l, 2), fire)).toBeGreaterThan(-25);                       // now -23 to -4
      expect(offOrder(l)).toBeLessThan(0.01);                                                               // now 0.5% at most
    }
  });

  // A hard, bright stack on load (centroid of the lines up to 8 kHz now 2.4-3.0 kHz, rising with rpm), thinner on
  // the overrun: fewer harmonics (1.3-1.9 kHz, 0.56-0.65 of the load's) and none of the GT3's burble under it.
  it('screams on load and thins out on the overrun', () => {
    f1Voice.rpms.forEach((_, p) => {
      const on = f1Loops[2 * p], off = f1Loops[2 * p + 1];
      expect(centroid(on)).toBeGreaterThan(2200);
      expect(centroid(off)).toBeLessThan(0.7 * centroid(on));
      expect(offOrder(off)).toBeLessThan(0.005);
    });
  });

  // What is not on the loop's lines at all (combustion noise, cycle-to-cycle variation) is a small part: now 0.1-2.9%.
  it('is a clean pitched note', () => {
    for (const l of f1Loops) {
      let all = 0; for (const s of l.data) all += s * s;
      const on = lines(l).reduce((a, b) => a + (b ?? 0), 0) / 2;
      expect(1 - on / (all / l.data.length)).toBeLessThan(0.04);
    }
  });

  // The saturation at a 1.2 kHz firing note makes lines past the Nyquist frequency; at the sample rate they would fold
  // back onto other half orders (a cycle is a whole number of samples), which 2x oversampling stops. Without noise,
  // jitter or cylinder differences, at 44.1 kHz and 18,000 rpm, the power off the 2nd order's multiples: 0.7% made at
  // the sample rate, under 0.05% oversampled.
  it('is band-limited: no aliases folded onto other orders', () => {
    const clean = (oversample: number): LoopVoice => ({ ...f1Voice, shape: { ...f1Voice.shape, noise: [0, 0], jitter: [0, 0], spread: [0, 0], oversample } });
    const at = (oversample: number) => offOrder(engineLoop(clean(oversample), 44100, 18000, 1, 1));
    expect(at(f1Voice.shape!.oversample!)).toBeLessThan(0.001);
    expect(at(1)).toBeGreaterThan(0.003);
  });

  // The graph crossfades neighbouring rpm points (and the two loads) in amplitude: every loop has the same phase at
  // each order (LoopShape.phases), so they add rather than notching lines out. With each loop's own phases a rendered
  // rev sweep lost the 4th order by 17 dB between two points.
  it('has the same phase at each order in every loop', () => {
    for (const o of [2, 4, 8, 12]) {
      const ph = f1Loops.map((l) => orderDft(l, o).phase);
      for (const p of ph) expect(Math.abs(Math.atan2(Math.sin(p - ph[0]), Math.cos(p - ph[0])))).toBeLessThan(0.02);
    }
  });

  // The graph makes the loops a step at a time (a few ms each), spread over frames.
  it('makes a loop in steps, the same as at once', () => {
    const steps = loopSteps(f1Voice, SR, 18000, 1, 9);
    let n = 0, r = steps.next();
    while (!r.done) { n++; r = steps.next(); }
    expect(n).toBeGreaterThan(8);
    expect(r.value.data).toEqual(engineLoop(f1Voice, SR, 18000, 1, 9).data);
  });
});

// The loops as the graph plays them at one rpm point: its on-load and overrun loop mixed in amplitude by the load
// (they are in phase), times the engine's gain. A-weighted level in dB, from the half-order lines up to 12 kHz.
describe.each([['lcgt3', loops], ['lcf1', f1Loops]] as const)('%s engine off the throttle', (id, ls) => {
  const spec = CARS[id], pitch = spec.sound.pitch ?? 1;
  function heard(p: number, throttle: number, rpm = ls[2 * p].rpm / pitch) {   // rpm: the engine's
    const on = ls[2 * p], off = ls[2 * p + 1], load = engineLoad(throttle, rpm, spec.idle);
    const data = on.data.map((x, i) => load * x + (1 - load) * off.data[i]);
    const l: EngineLoop = { ...on, data }, f0 = on.rpm / 120;
    let pw = 0;
    for (let h = 1; h * f0 < 12000; h++) pw += (orderAmp(l, h / 2) * aWeight(h * f0)) ** 2;
    return 10 * Math.log10(pw) + 20 * Math.log10(engineGain(spec.sound, load, rpm / spec.redline));
  }

  // Quieter and duller on the overrun, not gone: 4-10 dB under full throttle at every point from the idle up (now GT3
  // 5-9 dB, F1 5-7; before, the GT3's overrun gain was 0.4 of full, 8-11 dB down in a render, under the wind at
  // speed). Under the idle the engine only idles (the next test).
  it('stays audible on the overrun', () => {
    ls.forEach((l, p) => {
      if (p & 1 || l.rpm / pitch < spec.idle) return;
      const drop = heard(p / 2, 1) - heard(p / 2, 0);
      expect(drop).toBeGreaterThan(4);
      expect(drop).toBeLessThan(10);
    });
  });

  // At idle (played from the lowest point) the engine is running, not on the overrun: within 20 dB of full throttle at
  // the top point (now GT3 16 dB, F1 7; before: the GT3 22 dB in a render).
  it('is heard idling', () => {
    expect(heard(ls.length / 2 - 1, 1) - heard(0, 0, spec.idle)).toBeLessThan(20);
  });
});
