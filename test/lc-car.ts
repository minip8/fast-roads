import { describe, expect, it } from 'vitest';
import { DT, S_ASPHALT } from '../src/config';
import { LcCar } from '../src/lc/lcCar';
import { pointAt } from '../src/track';
import type { DriveInput, Vehicle } from '../src/vehicle';
import { REST_BACK, session } from './harness';

export const lc = (car: Vehicle) => { if (!(car instanceof LcCar)) throw new Error(`${car.spec.id} is not on LibreCorsa's engine`); return car; };
export const inp = (o: Partial<DriveInput> = {}): DriveInput => ({ throttle: 0, brake: 0, steer: 0, analog: true, steerAngle: 0, ...o });
// Throttle that holds about `v` m/s (a gentle pedal: the stand-in driver has no traction control)
export const cruise = (car: Vehicle, v: number, max = car.spec.id === 'lc25' ? 0.65 : 0.4) => Math.min(max, Math.max(0, 0.1 + 0.15 * (v - car.speedF)));
const finite = (car: Vehicle) => [...car.pos.toArray(), ...car.quat.toArray(), ...car.vel.toArray(), ...car.angv.toArray(), car.rpm, car.steer]
  .every(Number.isFinite) && lc(car).vehicle.stateIsSane();

// What every car on the engine must do, as the game uses it. Each car runs it from its own file, in parallel.
export function lcCarSuite(id: 'lcgt3' | 'lcf1' | 'lc25') {
  describe(id, () => {
    it.each(['melbourne', 'silverstone'] as const)('starts on the grid at %s: at rest, settled, on its wheels on the asphalt', async (track) => {
      const { car, track: tr, drive } = await session(id, { track });
      const grid = pointAt(tr, tr.L - REST_BACK[track]!, 0);
      expect(Math.hypot(car.pos.x - grid.x, car.pos.z - grid.z)).toBeLessThan(0.05);
      expect(car.fwd.x * tr.TX[grid.i] + car.fwd.z * tr.TZ[grid.i]).toBeGreaterThan(0.9999);
      expect(car.up.y).toBeGreaterThan(0.999);
      expect(car.vel.length()).toBeLessThan(0.05);
      expect(Math.abs(car.pos.y - car.spec.comHeight)).toBeLessThan(0.03);
      expect(car.prevPos.equals(car.pos) && car.prevQuat.equals(car.quat)).toBe(true);
      expect(car.wheels.every((w) => w.grounded && w.surf === S_ASPHALT && !w.out)).toBe(true);
      expect([car.gear, car.tipped, car.speedF]).toEqual([1, 0, expect.closeTo(0, 1)]);
      const v = lc(car).vehicle, mg = v.totalMassKg * 9.81;
      expect(v.wheels.reduce((a, w) => a + w.fz, 0) / mg).toBeCloseTo(1, 1);
      // settled: left alone it stays put
      const at = car.pos.clone();
      drive(1, () => inp());
      expect(car.pos.distanceTo(at)).toBeLessThan(0.02);
    });

    it('is stopped by the barrier', async () => {
      const { car, track, drive } = await session(id);
      drive(3, (c) => inp({ throttle: cruise(c, 15) }), () => car.speedF > 14);
      let contact = false, maxLat = -Infinity, ok = true;
      const v = lc(car).vehicle, step = v.step.bind(v);
      v.step = (h, i) => { step(h, i); contact ||= v.telemetry.wallContact; };
      drive(4, () => inp({ throttle: 0.25, steerAngle: 0.25 }), () => {
        maxLat = Math.max(maxLat, car.proj.lat - track.barL[car.proj.i]);
        ok &&= finite(car);
        return false;
      });
      expect(contact).toBe(true);
      expect(maxLat).toBeLessThan(-1);
      expect(Math.abs(car.speedF)).toBeLessThan(0.5);
      expect(ok).toBe(true);
    });

    it('is put back on the track (same car, fresh tyres) and restarted (a fresh car at the start)', async () => {
      const { car, track, drive, session: s } = await session(id, { walls: false });
      // the F1's hybrid deploys, as in a race, to have spent some battery; the tyres' heat live, as in a race, to move
      // (the car placed again in that: the time trial's placement held them at the optimum)
      s.setConditions({ ers: true, tyreHeat: 'live' });
      s.restart();
      const first = lc(car).vehicle, start = first.wheels.map((w) => w.surfaceTempC);
      drive(6, (c, t) => inp({ throttle: cruise(c, 30, 0.6), steerAngle: 0.02 * Math.sin(t) }));
      const v = lc(car).vehicle, battery = v.ersEnergyJ, deployed = v.lapDeployJ, at = car.proj.s;
      expect(v.wheels.map((w) => w.surfaceTempC)).not.toEqual(start);
      car.placeAt(at);
      expect(lc(car).vehicle).toBe(first);
      expect(Math.abs(car.proj.s - at)).toBeLessThan(0.5);
      expect(Math.abs(car.proj.lat)).toBeLessThan(0.05);
      expect([car.gear, car.tipped, car.prevPos.equals(car.pos)]).toEqual([1, 0, true]);
      expect(car.vel.length()).toBeLessThan(0.05);
      expect([v.ersEnergyJ, v.lapDeployJ]).toEqual([battery, deployed]);
      expect(v.wheels.map((w) => w.surfaceTempC)).toEqual(start);
      expect(car.tyres!.wheels.map((t) => t.surfaceC)).toEqual(start);
      s.restart();
      const fresh = lc(car).vehicle;
      expect(fresh).not.toBe(first);
      expect(fresh.ersEnergyJ).toBe(fresh.config.ers.ERS_MAX_CHARGE);
      expect(fresh.fuelMassKg).toBe(lc(car).spec.fuelKg);
      const grid = pointAt(track, track.L - REST_BACK.melbourne!, 0);
      expect(Math.hypot(car.pos.x - grid.x, car.pos.z - grid.z)).toBeLessThan(0.05);
      expect(car.vel.length()).toBeLessThan(0.05);
      // An engine state gone non-finite in the middle of a tick is put back at the start within that tick (a fresh
      // car again): nothing that reads the car afterwards (timing, camera) ever sees it
      drive(2, (c) => inp({ throttle: cruise(c, 15) }));
      expect(Math.hypot(car.pos.x - grid.x, car.pos.z - grid.z)).toBeGreaterThan(3);
      const step = fresh.step.bind(fresh);
      let calls = 0;
      fresh.step = (h, i) => { step(h, i); if (++calls === 3) fresh.velocity.x = Number.NaN; };
      drive(DT, () => inp());
      expect(finite(car)).toBe(true);
      expect(lc(car).vehicle).not.toBe(fresh);
      expect(Math.hypot(car.pos.x - grid.x, car.pos.z - grid.z)).toBeLessThan(0.05);
      drive(2, (c) => inp({ throttle: cruise(c, 15) }));
      lc(car).vehicle.velocity.x = Number.NaN;
      drive(DT, () => inp());
      expect(finite(car)).toBe(true);
      expect(Math.hypot(car.pos.x - grid.x, car.pos.z - grid.z)).toBeLessThan(0.05);
    });

    it('shifts by hand (every queued press in turn), refuses a downshift that would over-rev, has a neutral, and reverses: on the throttle in R by hand, on the brake in the automatic box', async () => {
      const { car, drive } = await session(id, { walls: false });
      car.forceSurface = S_ASPHALT;
      car.manual = true;
      const manual = (o: Partial<DriveInput>) => inp({ autoGears: false, ...o });
      // Three quick presses are three gears, each waiting for the shift before it (the engine keeps only one press
      // while it shifts); then back down to second the same way
      let rpmPerMs = 0;
      drive(10, (c) => { if (c.speedF > 12) rpmPerMs = c.rpm / c.speedF; return manual({ throttle: cruise(c, 15) }); }, () => car.speedF > 14);
      expect(car.gear).toBe(1);
      car.pendingShift = 2;
      drive(DT, () => manual({ throttle: 0.3 }));
      expect([car.gear, car.pendingShift]).toEqual([2, 1]);
      car.pendingShift++;
      drive(0.5, () => manual({ throttle: 0.3 }));
      expect([car.gear, car.pendingShift]).toEqual([4, 0]);
      car.pendingShift = -2;
      drive(0.5, () => manual({ throttle: 0.3 }));
      expect([car.gear, car.pendingShift, car.shiftDenied]).toEqual([2, 0, false]);
      // Second gear, faster than first can rev to (redline plus the box's margin, 500 rpm on the GT3, -200 on the F1)
      const margin = lc(car).spec.config.gearbox.downshift?.overRevRpm ?? -200, limit = (car.spec.redline + margin) / rpmPerMs;
      drive(15, () => manual({ throttle: 0.5 }), () => car.speedF > limit * 1.05);
      expect(car.gear).toBe(2);
      car.pendingShift = -1;
      drive(DT, () => manual({ throttle: 0.5 }));
      expect([car.gear, car.shiftDenied, car.pendingShift]).toEqual([2, true, 0]);
      car.shiftDenied = false;
      drive(10, () => manual({ brake: 0.3 }), () => car.speedF < limit * 0.8);
      car.pendingShift = -1;
      drive(0.2, () => manual({ brake: 0.3 }));
      expect([car.gear, car.shiftDenied]).toEqual([1, false]);

      car.pendingShift = -1;
      drive(0.3, () => manual({}));
      expect(car.gear).toBe(0);
      const coasting = car.speedF;
      drive(1, () => manual({ throttle: 1 }));
      expect(car.speedF).toBeLessThan(coasting);
      expect(car.rpm).toBeGreaterThan(car.spec.redline * 0.8);
      car.pendingShift = -1;
      drive(0.2, () => manual({}));
      expect([car.gear, car.pendingShift]).toEqual([0, 0]);
      drive(10, () => manual({ brake: 0.5 }), () => Math.abs(car.speedF) < 0.1);
      drive(1, () => manual({ brake: 1 }));
      expect(car.gear).toBe(0);
      car.pendingShift = -1;
      // the throttle already down: no creeping forwards on the way in (the body may still be rocking on its springs
      // after the stop, a few cm/s, which must only die away)
      let forwards = false; const rocking = Math.max(0.05, car.speedF) + 0.01;
      drive(0.3, () => manual({ throttle: 0.3 }), () => { forwards ||= car.speedF > rocking; return false; });
      expect([car.gear, forwards]).toEqual([-1, false]);
      const back = car.pos.clone();
      drive(2, () => manual({ throttle: 0.3 }));
      expect(car.speedF).toBeLessThan(-3);
      expect(car.pos.distanceTo(back)).toBeGreaterThan(3);
      expect([car.gear, car.throttle, car.brake]).toEqual([-1, 0.3, 0]);
      drive(5, () => manual({ brake: 0.5 }), () => Math.abs(car.speedF) < 0.1);
      expect([car.gear, car.throttle, car.brake]).toEqual([-1, 0, 0.5]);
      drive(1, () => manual({ brake: 1 }));
      expect(car.gear).toBe(-1);
      car.pendingShift = 1;
      drive(0.3, () => manual({}));
      expect(car.gear).toBe(0);
      car.pendingShift = 1;
      drive(0.3, () => manual({}));
      expect(car.gear).toBe(1);
      drive(1, () => manual({ brake: 1 }));
      expect(car.gear).toBe(1);

      // The automatic box's reverse: hold the brake at a standstill, then the brake drives backwards and the throttle
      // brakes; the throttle near a standstill selects first again
      car.manual = false;
      drive(10, () => inp({ brake: 0.4 }), () => car.speedF < 0.1);
      drive(0.3, () => inp({ brake: 1 }));
      expect(car.gear).toBe(1);
      let revved = false;                                  // the brake stays the brake until the engine is in reverse
      drive(0.2, () => inp({ brake: 1 }), () => { revved ||= car.gear > 0 && car.throttle > 0; return false; });
      expect([car.gear, revved]).toEqual([-1, false]);
      const from = car.pos.clone();
      drive(2, () => inp({ brake: 0.3 }));
      expect(car.speedF).toBeLessThan(-3);
      expect(car.pos.distanceTo(from)).toBeGreaterThan(3);
      expect([car.throttle, car.brake]).toEqual([0.3, 0]);
      let slowed = false;
      drive(4, () => inp({ throttle: 0.3 }), () => { slowed ||= car.gear === -1 && car.brake === 0.3; return car.gear === 1; });
      expect(slowed).toBe(true);
      expect(car.speedF).toBeGreaterThan(-1);
      drive(2, () => inp({ throttle: 0.4 }));
      expect([car.gear, car.speedF > 1]).toEqual([1, true]);
    });

    // A spin at speed leaves the car rolling backwards in a forward gear. The engine's clutch used to close on the
    // backwards-turning wheels and drag the engine through zero, and the GT3's engine never ran again: at 0 rpm the
    // throttle did nothing, in either box.
    it.each([false, true])('keeps its engine running rolling backwards in gear after a spin, and pulls away (manual %s)', async (manual) => {
      const { car, drive } = await session(id, { walls: false });
      car.forceSurface = S_ASPHALT;
      car.manual = manual;
      const idle = lc(car).spec.config.engine.idleRpm, box = (o: Partial<DriveInput>) => inp({ autoGears: !manual, ...o });
      drive(10, () => inp({ throttle: 1, autoGears: true }), () => car.speedF > 30);
      car.applyContact({ dx: 0, dz: 0, dvx: -2 * car.vel.x, dvz: -2 * car.vel.z, dyaw: 0 });
      let low = Infinity;
      const watch = () => { low = Math.min(low, car.rpm); return false; };
      drive(1, () => box({}), watch);
      drive(8, () => box({ brake: 1 }), () => watch() || car.vel.length() < 0.3);
      expect(car.gear).toBeGreaterThan(0);
      drive(4, () => box({ throttle: 1 }), watch);
      expect(low).toBeGreaterThan(idle * 0.7);
      expect(car.speedF).toBeGreaterThan(8);
    });

    it('is deterministic: the same inputs give bit-identical state', async () => {
      const run = async () => {
        const { car, drive } = await session(id);
        drive(4, (c, t) => inp({ throttle: t < 2.5 ? cruise(c, 25, 0.6) : 0, brake: t < 2.5 ? 0 : 0.3, steerAngle: 0.05 * Math.sin(2 * t) }));
        const v = lc(car).vehicle;
        return [...car.pos.toArray(), ...car.quat.toArray(), ...car.vel.toArray(), ...car.angv.toArray(), car.rpm, car.gear, car.steer,
          v.engineOmega, v.ersEnergyJ, ...v.wheels.flatMap((w) => [w.omega, w.hubY, w.slipRatio, w.surfaceTempC, w.brakeDisc.surfaceTempC])];
      };
      const a = await run(), b = await run();
      expect(a.every(Number.isFinite)).toBe(true);
      expect(a.every((x, i) => Object.is(x, b[i]))).toBe(true);
    });
  });
}
