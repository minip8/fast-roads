// The 2026 F1 on LibreCorsa's engine in the game's session (the suite is in lc-car.ts): its flaps and hybrid too.
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { FLAP_SECS, setCarModelSource } from '../src/carMeshes';
import { DT } from '../src/config';
import { projectOnTrack } from '../src/track';
import { cruise, inp, lc, lcCarSuite } from './lc-car';
import { session } from './harness';

lcCarSuite('lcf1');

describe('lcf1', () => {
  it('opens its flaps on the start straight at full throttle and closes them on the brakes', async () => {
    const { car, drive } = await session('lcf1');
    const v = lc(car).vehicle;
    drive(8, (c) => inp({ throttle: cruise(c, 40, 0.7) }), () => car.speedF > 38);
    expect(v.drsOpen).toBe(false);                    // not below full throttle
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

  // With a model's flaps (a stand-in: Node loads no model files), the drawn flaps ease open over FLAP_SECS when the
  // engine's open and shut again when they close.
  it('draws its flaps opening and closing with the engine\'s', async () => {
    const scene = new THREE.Group(), geo = new THREE.BoxGeometry(0.1, 0.1, 0.1), mat = new THREE.MeshStandardMaterial();
    for (const [name, extras] of [['body', {}], ['steering_wheel', { grip: 0.12 }], ['flap_R1', { open: [-0.1392, 0, 0, 0.9903] }]] as const) {
      const m = new THREE.Mesh(geo, mat);
      m.name = name; m.userData = { frame: { origin: [0, 0, 0], rake: 0 }, ...extras };
      scene.add(m);
    }
    setCarModelSource(async () => scene);
    try {
      const { car, drive } = await session('lcf1');
      await new Promise((r) => setTimeout(r, 0));
      const v = lc(car).vehicle, flap = car.mesh.flaps[0], angle = () => { car.render(1, DT); return flap.pivot.quaternion.angleTo(new THREE.Quaternion()); };
      const open = flap.open.angleTo(new THREE.Quaternion());
      drive(8, (c) => inp({ throttle: cruise(c, 40, 0.7) }), () => car.speedF > 38);
      drive(1, () => inp({ throttle: 1 }), () => v.drsOpen);
      expect(angle()).toBeLessThan(open * 0.01);        // starting to move in the tick they opened
      drive(FLAP_SECS / 2 - DT, () => inp({ throttle: 1 }));
      expect(angle()).toBeCloseTo(open / 2, 2);         // halfway, half open
      drive(FLAP_SECS / 2, () => inp({ throttle: 1 }));
      expect(angle()).toBeCloseTo(open, 6);
      drive(0.05, () => inp({ brake: 0.3 }));
      expect(v.drsOpen).toBe(false);
      expect(angle()).toBeGreaterThan(open * 0.9);     // closing...
      drive(FLAP_SECS, () => inp({ brake: 0.3 }));
      expect(angle()).toBeLessThan(1e-6);              // ...and shut
    } finally { setCarModelSource(null); }
  });

  it('resets its lap energy allowance as it crosses the line', async () => {
    const { car, track, drive, session: s } = await session('lcf1');
    s.setConditions({ ers: true });                     // the hybrid deploys, as in a race
    const v = lc(car).vehicle;
    car.placeAt(track.L - 370);                       // the start of the straight, to be past 100 km/h well before the line
    // The engine wraps its lap at the centre of mass during a tick; proj is where the tick started
    let before = 0, after = -1, at = NaN;
    drive(15, (c) => inp({ throttle: cruise(c, 60, c.speedF < 20 ? 0.6 : 0.8) }), () => {
      if (v.lapDeployJ >= before) { before = v.lapDeployJ; return false; }
      const p = projectOnTrack(track, car.pos.x, car.pos.z, -1, { i: 0, s: 0, lat: 0 });
      after = v.lapDeployJ; at = Math.min(p.s, track.L - p.s);
      return true;
    });
    expect(before).toBeGreaterThan(300e3);            // deployed on the way to the line
    expect(after).toBeGreaterThanOrEqual(0);
    expect(after).toBeLessThan(10e3);                 // and starting again from nothing after it
    expect(at).toBeLessThan(car.speedF * DT + 0.1);   // within the tick that crossed the line
  });

  // The hybrid: no deployment in the time trial (the default conditions), so the battery stays full and the car is
  // slower down a straight; in a race (Conditions.ers) it deploys while the player's switch is on (the default). The
  // switch off deploys nothing again, a restart keeps it, and back on it deploys as before.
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
      expect(r.spent).toBeLessThanOrEqual(0);         // nothing deployed (harvesting is still on)
      expect(r.speed).toBeLessThan(race.speed - 5);   // about half the power
    }
    expect([tt.speed, tt.v.ersEnergyJ]).toEqual([off.speed, off.v.ersEnergyJ]);   // the same car either way
    expect(off.car.ersDeploy).toBe(false);
    off.s.restart();
    expect([off.car.ersDeploy, lc(off.car).vehicle.performanceMode]).toEqual([false, 'LIC']);   // a fresh engine, still off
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
