// Car-to-car contact (src/collide.ts) and the Session's extra cars: the solver's deltas on their own, then real cars on
// both engines meeting on Melbourne's start straight.
import { describe, expect, test } from 'vitest';
import { CARS, type CarId } from '../src/cars';
import { collide, MAX_PUSH, newBody, type ContactBody, type ContactShape } from '../src/collide';
import { DT } from '../src/config';
import type { CarContact } from '../src/sim';
import type { DriveInput, Vehicle } from '../src/vehicle';
import { session } from './harness';

const coast = (): DriveInput => ({ throttle: 0, brake: 0, steer: 0, analog: true, steerAngle: 0, autoGears: true });
const GT3: ContactShape = { front: 2.3, rear: 2.4, halfWidth: 1.03, mass: 1460, yawInertia: 2600 };
const F1: ContactShape = { front: 3.2, rear: 2.1, halfWidth: 0.93, mass: 803, yawInertia: 1100 };
const body = (shape: ContactShape, b: Partial<ContactBody>): ContactBody => Object.assign(newBody(shape), b);
const cross = (rx: number, rz: number, jx: number, jz: number) => rz * jx - rx * jz;

describe('collide (the solver alone)', () => {
  test('a glancing hit: equal and opposite impulses, angular momentum kept, overlap undone at most MAX_PUSH a side', () => {
    // b ahead of a and to its left, turned 0.3 rad, a closing at 10 m/s and turning
    const a = body(GT3, { x: 0, z: 0, vz: 20, yawRate: 0.2 });
    const b = body(F1, { x: 1.2, z: 4.2, fwdX: Math.sin(0.3), fwdZ: Math.cos(0.3), vx: 1, vz: 10 });
    const c = collide(a, b)!;
    expect(c).not.toBeNull();
    expect(c.speed).toBeGreaterThan(5);
    const ja = [c.a.dvx * a.shape.mass, c.a.dvz * a.shape.mass], jb = [c.b.dvx * b.shape.mass, c.b.dvz * b.shape.mass];
    expect(ja[0] + jb[0]).toBeCloseTo(0, 6); expect(ja[1] + jb[1]).toBeCloseTo(0, 6);
    expect(c.b.dvz).toBeGreaterThan(0);
    expect(c.a.dx).toBeCloseTo(-c.b.dx, 9); expect(c.a.dz).toBeCloseTo(-c.b.dz, 9);
    expect(Math.hypot(c.a.dx, c.a.dz)).toBeLessThanOrEqual(MAX_PUSH + 1e-9);
    // angular momentum about the contact point: I dw + (cg - p) x m dv sums to 0 over both cars
    const L = (bd: ContactBody, d: typeof c.a) => bd.shape.yawInertia * d.dyaw + cross(bd.x - c.x, bd.z - c.z, d.dvx * bd.shape.mass, d.dvz * bd.shape.mass);
    expect(L(a, c.a) + L(b, c.b)).toBeCloseTo(0, 6);
    // the contact is at the front of a (its box runs 2.3 m ahead of its centre of mass), not beyond it
    expect(c.z).toBeGreaterThan(1.8); expect(c.z).toBeLessThan(2.4);
  });
});

// A session on Melbourne's start straight with the player's car and one more, both placed by the test.
async function pair(playerId: CarId, otherId: CarId) {
  const t = await session(playerId);
  const { car, track } = t, s0 = track.L - 160;
  const other = t.session.addCar(CARS[otherId], { s: s0, speed: 0, driver: coast });
  const contacts: CarContact[] = [];
  const run = (secs: number, driver: (c: Vehicle) => DriveInput = coast, every?: () => void) => {
    for (let k = 0, n = Math.round(secs / DT); k < n; k++) {
      t.session.tick(driver(car), false);
      contacts.push(...t.session.contacts);
      every?.();
    }
  };
  return { ...t, s0, other, contacts, run };
}
const place = (car: Vehicle, s: number, lat: number, kmh: number, heading = 0) => car.placeAt(s, lat, kmh / 3.6, heading);
const yawRate = (c: Vehicle) => Math.abs(c.angv.y);
const along = (a: Vehicle, b: Vehicle) => b.proj.s - a.proj.s, across = (a: Vehicle, b: Vehicle) => b.proj.lat - a.proj.lat;

describe('cars in a session', () => {
  test('rear-end, GT3 into GT3: the one behind slows, the one ahead is pushed on, nobody spins', async () => {
    const { car, other, s0, run, contacts } = await pair('lcgt3', 'lcgt3');
    place(car, s0, 0, 150); place(other.car, s0 + 12, 0, 80);
    let worstYaw = 0;
    run(1.5, coast, () => { worstYaw = Math.max(worstYaw, yawRate(car), yawRate(other.car)); });
    expect(contacts.length).toBeGreaterThan(0);
    expect(contacts[0].contact.speed).toBeGreaterThan(15);   // about 70 km/h closing
    expect(contacts[0].contact.speed).toBeLessThan(22);
    expect(along(car, other.car)).toBeGreaterThan(4.6);
    expect(other.car.speedF).toBeGreaterThanOrEqual(car.speedF - 0.5);
    expect(other.car.speedF * 3.6).toBeGreaterThan(95);
    expect(car.speedF * 3.6).toBeLessThan(125);
    expect(worstYaw).toBeLessThan(0.3);
    expect(Math.abs(across(car, other.car))).toBeLessThan(0.5);
    for (const c of [car, other.car]) expect(c.up.y).toBeGreaterThan(0.98);
  });

  // 300 km/h into a car at rest: 83 m/s closing, 0.7 m a tick, then head-on at the same closing speed
  for (const [what, kmh, heading] of [['rear-end', 0, 0], ['head-on', 150, Math.PI]] as const) {
    test(`no tunnelling: F1 at ${300 - kmh} km/h ${what} into a GT3 at ${kmh}`, async () => {
      const { car, other, s0, run, contacts } = await pair('lcf1', 'lcgt3');
      place(car, s0, 0, 300 - kmh); place(other.car, s0 + 20, 0, kmh, heading);
      run(0.6);
      expect(contacts.length).toBeGreaterThan(0);
      expect(contacts[0].contact.speed).toBeGreaterThan(80);
      expect(Math.max(...contacts.map((c) => c.contact.depth))).toBeLessThan(0.8);   // never more than a tick's travel
      expect(along(car, other.car)).toBeGreaterThan(4);
      expect(car.speedF).toBeLessThan(other.car.speedF * Math.cos(heading) + 0.5);
      for (const c of [car, other.car]) expect(c.up.y).toBeGreaterThan(0.9);
    });
  }

  test('both sides applied: the impulses are equal and opposite (drift car into a GT3)', async () => {
    const { car, other, s0, run, contacts } = await pair('drift', 'lcgt3');
    place(car, s0, 0.3, 140); place(other.car, s0 + 10, 0, 90);
    run(1);
    expect(contacts.length).toBeGreaterThan(0);
    for (const { a, b, contact: c } of contacts) {
      const mb = (b as Vehicle).shape.mass;
      expect(c.a.dvx * a.shape.mass + c.b.dvx * mb).toBeCloseTo(0, 6);
      expect(c.a.dvz * a.shape.mass + c.b.dvz * mb).toBeCloseTo(0, 6);
    }
    expect(contacts[0].a).toBe(car);
    expect(other.car.speedF * 3.6).toBeGreaterThan(100);
    expect(car.speedF * 3.6).toBeLessThan(125);
    for (const c of [car, other.car]) { expect(c.up.y).toBeGreaterThan(0.98); expect(yawRate(c)).toBeLessThan(0.5); }
  });

  test('extra cars: autopilot opponents lap with the player, are put back on restart, and can be removed', async () => {
    const t = await session('lcgt3', { flying: true }), { car, session: s } = t;
    const children = (car.mesh.root.parent?.children.length ?? 0);
    const o = s.addCar(CARS.lcf1, { s: s.track.L - 300 });   // 260 m ahead of the GT3's start spot, at the F1's flying speed
    expect(car.mesh.root.parent?.children.length).toBe(children + 1);
    t.drive(3);
    expect(o.car.proj.s).toBeGreaterThan(s.track.L - 300 + 100);
    expect(s.contacts.length).toBe(0);
    s.restart();
    expect(Math.abs(o.car.proj.s - (s.track.L - 300))).toBeLessThan(1);
    s.removeCar(o);
    expect(s.others.length).toBe(0);
    expect(car.mesh.root.parent?.children.length).toBe(children);
  });
});
