import { describe, expect, it } from 'vitest';
import { cruise, inp, lc, lcCarSuite } from './lc-car';
import { session } from './harness';

lcCarSuite('lcf1');

describe('lcf1', () => {
  it('opens its flaps on the start straight at full throttle and closes them on the brakes', async () => {
    const { car, drive } = await session('lcf1');
    const v = lc(car).vehicle;
    drive(8, (c) => inp({ throttle: cruise(c, 40, 0.7) }), () => car.speedF > 38);
    expect(v.drsOpen).toBe(false);
    drive(1, () => inp({ throttle: 1 }), () => v.drsOpen);
    expect(v.drsOpen).toBe(true);
    drive(0.05, () => inp({ brake: 0.3 }));
    expect(v.drsOpen).toBe(false);
    // ...and open again when the brake is let go, even if the throttle never lifted (the engine refuses a request
    // made on the brake, and only looks at a new one)
    drive(0.1, () => inp({ throttle: 1, brake: 0.2 }));
    expect(v.drsOpen).toBe(false);
    drive(0.5, () => inp({ throttle: 1 }), () => v.drsOpen);
    expect(v.drsOpen).toBe(true);
  });

  // The hybrid: no deployment in the time trial (the default conditions), so the battery stays full and the car is
  // slower down a straight; in a race (Conditions.ers) it deploys while the player's switch is on (the default).
  it('deploys its hybrid only in a race, and only while the player has it on', async () => {
    const run = async (ers: boolean, on: boolean) => {
      const { car, track, drive, session: s } = await session('lcf1');
      const v = lc(car).vehicle;
      expect([car.ersDeploy, car.ersAllowed, v.performanceMode]).toEqual([true, false, 'LIC']);
      s.setConditions({ ers });
      if (!on) car.setErsDeploy!(false);
      car.placeAt(track.L - 400, 0, 30);              // rolling down the start straight at 108 km/h
      const charge = v.ersEnergyJ;
      drive(3, () => inp({ throttle: 1 }));
      return { car, v, s, drive, spent: charge - v.ersEnergyJ, speed: car.speedF };
    };
    const race = await run(true, true), tt = await run(false, true), off = await run(true, false);
    expect(race.v.performanceMode).toBe('RAC');
    expect(race.spent).toBeGreaterThan(300e3);
    for (const r of [tt, off]) {
      expect(r.v.performanceMode).toBe('LIC');
      expect(r.spent).toBeLessThanOrEqual(0);
      expect(r.speed).toBeLessThan(race.speed - 5);
    }
    expect([tt.speed, tt.v.ersEnergyJ]).toEqual([off.speed, off.v.ersEnergyJ]);
    expect(off.car.ersDeploy).toBe(false);
    off.s.restart();
    expect([off.car.ersDeploy, lc(off.car).vehicle.performanceMode]).toEqual([false, 'LIC']);
    off.car.setErsDeploy!(true);
    off.car.placeAt(off.s.track.L - 400, 0, 30);
    const v = lc(off.car).vehicle, charge = v.ersEnergyJ;
    off.drive(3, () => inp({ throttle: 1 }));
    expect(charge - v.ersEnergyJ).toBeCloseTo(race.spent, -3);   // as if it had never been off
    // back in the time trial (leaving a room): no deployment, whatever the switch
    off.s.setConditions({ ers: false });
    expect([off.car.ersDeploy, v.performanceMode]).toEqual([true, 'LIC']);
  });
});
