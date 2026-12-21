// Tyre wear and compounds (conditions.ts, Vehicle.fitTyres / tyreWear): loose bounds on what the LibreCorsa engine's
// wear model and the cars' compound data should do, over a stretch of the autopilot's lap (test/tyres.ts).
import { describe, expect, it } from 'vitest';
import { TIME_TRIAL } from '../src/conditions';
import { session } from './harness';
import { setWear, stretch, timedStretch } from './tyres';
import { tyreBand } from '../src/tyreHud';

describe('time trial', () => {
  it('is the default, wears nothing and plans with the dry grip', async () => {
    for (const id of ['lcf1', 'lcgt3', 'drift'] as const) {
      const h = await session(id, { flying: true });
      expect(h.session.conditions).toEqual(TIME_TRIAL);
      expect(h.car.compound).toBe(h.car.compounds[0]);
      h.drive(5);
      expect(h.car.wearing).toBe(false);
      expect(h.car.tyreWear).toEqual([0, 0, 0, 0]);
      expect(h.car.gripPlan()).toBeNull();
      expect(h.car.tyres?.wheels.map((t) => t.wear)).toEqual(h.car.tyres ? [undefined, undefined, undefined, undefined] : undefined);
    }
  });
  it('holds the tyres at their optimum heat and pressure; in a race the heat is live', async () => {
    for (const id of ['lcf1', 'lc25', 'lcgt3'] as const) {
      const h = await session(id, { flying: true }), T = h.car.tyres!;
      const held = () => T.wheels.every((t, k) => {
        const a = k < 2 ? 0 : 1, [lo, hi] = T.windowC[a], c = (lo + hi) / 2;
        return t.coreC === c && t.surfaceC === c && t.bandsC.every((b) => b === c) && t.pressurePsi === T.optimalPsi[a] &&
          tyreBand(t.coreC, T.windowC[a]) === 'ok';
      });
      expect(held()).toBe(true);
      h.drive(8);
      expect(held()).toBe(true);
      h.car.fitTyres('medium', 'blanket');
      expect(held()).toBe(true);
      h.session.setConditions({ tyreHeat: 'live' });
      h.drive(3);
      expect(held()).toBe(false);
      h.session.setConditions({ tyreHeat: 'optimal' });
      expect(held()).toBe(true);
    }
  });
});

describe('wear', () => {
  it('accumulates on every wheel, faster on softer compounds, and is the same run after run', async () => {
    const wearAfter = async (id: 'lcf1' | 'lcgt3', compound: 'soft' | 'medium' | 'hard') => {
      const h = await session(id, { flying: true });
      h.session.setConditions({ wearScale: 10 });
      if (compound !== 'soft') h.car.fitTyres(compound, 'lap');
      h.drive(15);
      expect(h.car.wearing).toBe(true);
      expect(h.car.tyres!.wheels.map((t) => t.wear)).toEqual(h.car.tyreWear);
      return { wear: h.car.tyreWear.slice(), pos: h.car.pos.clone() };
    };
    for (const id of ['lcf1', 'lcgt3'] as const) {
      const [s, m, hd] = [await wearAfter(id, 'soft'), await wearAfter(id, 'medium'), await wearAfter(id, 'hard')];
      for (const w of s.wear) expect(w).toBeGreaterThan(0);
      const mean = (a: number[]) => a.reduce((x, y) => x + y) / 4;
      expect(mean(s.wear)).toBeGreaterThan(mean(m.wear) * 1.2);
      expect(mean(m.wear)).toBeGreaterThan(mean(hd.wear) * 1.2);
      if (id === 'lcf1') {   // deterministic with wear on: the same 15 s again, bit for bit
        const again = await wearAfter(id, 'soft');
        expect(again.wear).toEqual(s.wear);
        expect(again.pos.toArray()).toEqual(s.pos.toArray());
      }
    }
  });

  it('costs lap time, and a fresh set gives it back; a restart keeps the worn set while wear is on', async () => {
    for (const id of ['lcf1', 'lcgt3'] as const) {
      const fresh = await timedStretch(id);
      const worn = await timedStretch(id, { before: (h) => setWear(h, 0.6) });
      expect(worn.resets).toBe(0);
      expect(worn.time).toBeGreaterThan(fresh.time + 0.15);
      expect(worn.time).toBeLessThan(fresh.time * 1.1);
      // wear on: worn tyres stay worn through a restart, until a new set
      const { h } = worn;
      h.session.setConditions({ wearScale: 1 });
      setWear(h, 0.6);
      h.session.restart();
      expect(Math.min(...h.car.tyreWear)).toBeGreaterThanOrEqual(0.6);
      h.car.fitTyres('soft', 'lap');
      expect(h.car.tyreWear).toEqual([0, 0, 0, 0]);
      h.session.restart();
      expect(Math.max(...h.car.tyreWear)).toBeLessThan(0.001);
      const again = stretch(h);
      expect(Math.abs(again.time - fresh.time)).toBeLessThan(0.15);
    }
  });
});

