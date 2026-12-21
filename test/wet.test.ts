// A wet track (Conditions.wetness): loose bounds on what the LibreCorsa engine's water model, the cars' rain tyres
// and the drift car's grip scale should do over a stretch of the autopilot's lap (test/tyres.ts); the autopilot plans
// with the grip left (Vehicle.gripPlan).
import { describe, expect, it } from 'vitest';
import { session } from './harness';
import { setWear, timedStretch } from './tyres';

describe('wet track', () => {
  it('costs a slick grip; the wet tyre beats it in the wet and loses to it in the dry', async () => {
    const soft = (await timedStretch('lcf1')).time;
    const softWet = await timedStretch('lcf1', { conditions: { wetness: 0.6 } });
    const wets = await timedStretch('lcf1', { compound: 'wet', conditions: { wetness: 0.6 } });
    const wetsDry = (await timedStretch('lcf1', { compound: 'wet' })).time;
    expect(softWet.time).toBeGreaterThan(soft * 1.15);
    expect(wets.resets).toBe(0);
    expect(wets.time).toBeLessThan(softWet.time);
    expect(wetsDry).toBeGreaterThan(soft);
  });
});

describe('drift car', () => {
  it('loses grip on worn tyres and in the wet, simply, and wears its tyres while it slides', async () => {
    const dry = (await timedStretch('drift')).time;
    const worn = await timedStretch('drift', { before: (h) => setWear(h, 1) });
    const wet = await timedStretch('drift', { conditions: { wetness: 0.8 } });
    expect(worn.time).toBeGreaterThan(dry + 0.3);
    expect(wet.resets).toBe(0);
    expect(wet.time).toBeGreaterThan(worn.time);
    const h = await session('drift', { flying: true });
    h.session.setConditions({ wearScale: 10 });
    h.drive(10);
    expect(h.car.wearing).toBe(true);
    for (const w of h.car.tyreWear) expect(w).toBeGreaterThan(0);
    expect(h.car.tyreWear[2] + h.car.tyreWear[3]).toBeGreaterThan(h.car.tyreWear[0] + h.car.tyreWear[1]);
    h.car.fitTyres('allweather');
    expect(h.car.tyreWear).toEqual([0, 0, 0, 0]);
  });
});
