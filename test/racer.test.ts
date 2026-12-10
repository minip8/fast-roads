import { describe, expect, it } from 'vitest';
import { CARS, type CarId } from '../src/cars';
import { DT } from '../src/config';
import { seededRandom } from '../src/net/weather';
import { gridSlots } from '../src/raceGeometry';
import { fieldPaces, MAX_PACE, Racer, trafficOf, type Traffic } from '../src/racer';
import type { TrackId } from '../src/tracks';
import type { Vehicle } from '../src/vehicle';
import { session } from './harness';

// The AI's racing driver (src/racer.ts) in one Session: the first car is the session's own, the rest added cars, every
// one driven by a Racer reading all of them each tick. Contacts are the Session's (collide.ts).
async function field(car: CarId, track: TrackId, starts: { s: number; lat: number; speed: number; pace: number }[]) {
  const h = await session(car, { flying: true, track });
  const s = h.session, tr = h.track;
  let resets = 0;
  s.autoReset = () => { resets++; };
  const racers = starts.map((p) => new Racer(p.pace));
  const traffic: Traffic[] = starts.map((_, k) => ({ id: k + 1, s: 0, lat: 0, v: 0, front: 0, rear: 0, half: 0, solid: true }));
  const cars: Vehicle[] = [];
  s.car.placeAt(starts[0].s, starts[0].lat, starts[0].speed);
  cars.push(s.car);
  for (let k = 1; k < starts.length; k++) {
    const o = s.addCar(CARS[car], { ...starts[k], driver: (c) => racers[k].input(c, tr, traffic[k], traffic) });
    cars.push(o.car);
  }
  const dist = new Float64Array(cars.length), last = cars.map((c) => c.proj.s);
  let contactTicks = 0, minGap = Infinity;
  const run = (seconds: number, each?: () => void) => {
    for (let t = 0, n = Math.round(seconds / DT); t < n; t++) {
      cars.forEach((c, k) => trafficOf(c, tr, k + 1, true, traffic[k]));
      s.tick(racers[0].input(s.car, tr, traffic[0], traffic), true);
      if (s.contacts.length) contactTicks++;
      cars.forEach((c, k) => {
        let d = c.proj.s - last[k];
        if (d > tr.L / 2) d -= tr.L; else if (d < -tr.L / 2) d += tr.L;
        dist[k] += d; last[k] = c.proj.s;
      });
      for (let i = 0; i < cars.length; i++) for (let j = i + 1; j < cars.length; j++) minGap = Math.min(minGap, cars[i].pos.distanceTo(cars[j].pos));
      each?.();
    }
  };
  return { s, tr, cars, racers, traffic, dist, run, get contactTicks() { return contactTicks; }, get resets() { return resets; }, get minGap() { return minGap; } };
}

describe('racer', () => {
  it('spreads a field\'s paces below the quickest, shuffled, never past MAX_PACE', () => {
    const p = fieldPaces(8, 0.95, 0.04, seededRandom(3));
    expect(Math.max(...p)).toBeCloseTo(0.95, 12);
    expect(Math.min(...p)).toBeCloseTo(0.95 * 0.96, 12);
    expect(new Set(p).size).toBe(8);
    expect(p).not.toEqual([...p].sort((a, b) => b - a));   // (shuffled)
    expect(fieldPaces(3, 1.2, 0.04, seededRandom(1)).every((x) => x <= MAX_PACE)).toBe(true);
    expect(fieldPaces(1, 1, 0.04, seededRandom(1))).toEqual([1]);
  });

  it('passes a slower car cleanly and leaves the line clear behind it', async () => {
    // a quick car 25 m behind a slow one at Melbourne's start spot (the straight before the last corners)
    const h = await session('lcgt3', { flying: true });
    const s0 = h.session.startS;
    const f = await field('lcgt3', 'melbourne', [{ s: s0, lat: 0, speed: 45, pace: MAX_PACE }, { s: s0 + 25, lat: 0, speed: 45, pace: 0.85 }]);
    let passed = -1;
    f.run(60, () => { if (passed < 0 && f.dist[0] > f.dist[1] + 25 + 10) passed = f.s.simTime; });
    expect(passed, 'never got by').toBeGreaterThan(0);
    expect(f.contactTicks).toBe(0);
    expect(f.resets).toBe(0);
    expect(f.minGap).toBeGreaterThan(2.5);
    expect(f.racers[0].passing).toBe(0);   // done: no longer passing anyone
  }, 60_000);

  it('never moves into a car alongside', async () => {
    const h = await session('lcf1', { flying: true });
    const s0 = h.session.startS;
    // side by side on the straight at the same pace, both wanting the centreline
    const f = await field('lcf1', 'melbourne', [{ s: s0, lat: 2, speed: 50, pace: 1 }, { s: s0, lat: -2, speed: 50, pace: 1 }]);
    let sep = Infinity;
    f.run(6, () => { if (Math.abs(f.dist[0] - f.dist[1]) < 6) sep = Math.min(sep, Math.abs(f.traffic[0].lat - f.traffic[1].lat)); });
    expect(f.contactTicks).toBe(0);
    expect(sep).toBeGreaterThan(2 * f.traffic[0].half + 0.4);
  }, 60_000);

  it('starts six cars from the grid without a pile-up', async () => {
    const h = await session('lcgt3', { flying: true });
    const slots = gridSlots(h.track, 6);
    // the quickest at the front, as a grid by qualifying
    const f = await field('lcgt3', 'melbourne', slots.map((g, k) => ({ s: g.s, lat: g.lat, speed: 0, pace: 1.03 - (0.08 * k) / 5 })));
    f.run(45);
    expect(f.resets).toBe(0);
    expect(f.contactTicks).toBeLessThan(20);   // (a brush or two in the first corners at most)
    expect(Math.min(...f.dist)).toBeGreaterThan(1200);   // everyone got going (about 1,450 m in 45 s)
  }, 120_000);
});
