// The 2025 F1 (LC25 Prototype) on LibreCorsa's engine in the game's session (the suite is in lc-car.ts): DRS and hybrid too.
import { describe, expect, it } from 'vitest';
import { cruise, inp, lc, lcCarSuite } from './lc-car';
import { session } from './harness';

lcCarSuite('lc25');

describe('lc25', () => {
  it('opens DRS on the start straight at full throttle and closes it on the brakes', async () => {
    const { car, drive } = await session('lc25');
    const v = lc(car).vehicle;
    drive(8, (c) => inp({ throttle: cruise(c, 40, 0.7) }), () => car.speedF > 38);
    expect(v.drsOpen).toBe(false);                    // not below full throttle
    drive(1, () => inp({ throttle: 1 }), () => v.drsOpen);
    expect(v.drsOpen).toBe(true);
    drive(0.05, () => inp({ brake: 0.3 }));
    expect(v.drsOpen).toBe(false);
    drive(0.1, () => inp({ throttle: 1, brake: 0.2 }));
    expect(v.drsOpen).toBe(false);
    drive(0.5, () => inp({ throttle: 1 }), () => v.drsOpen);
    expect(v.drsOpen).toBe(true);
  });

  it('deploys its hybrid only when conditions.ers and the player switch are both on', async () => {
    const { car, drive, session: s } = await session('lc25', { flying: true });
    const v = lc(car).vehicle, full = v.config.ers.ERS_MAX_CHARGE;
    expect(car.ersAllowed).toBe(false);
    expect(car.ersDeploy).toBe(true);
    drive(5);
    expect(v.lapDeployJ).toBe(0);
    s.setConditions({ ers: true });
    expect(car.ersAllowed).toBe(true);
    let minEnergy = full;
    drive(10, null, () => { minEnergy = Math.min(minEnergy, v.ersEnergyJ); return false; });
    expect(v.lapDeployJ).toBeGreaterThan(5e4);
    expect(minEnergy).toBeLessThan(full);
    car.setErsDeploy!(false);
    const dep = v.lapDeployJ;
    drive(5);
    expect(v.lapDeployJ).toBe(dep);
  });
});
