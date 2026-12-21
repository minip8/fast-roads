import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { DT, S_ASPHALT } from '../src/config';
import type { DriveInput, Vehicle } from '../src/vehicle';
import { ourCar, session } from './harness';

const rearSlide = (c: Vehicle) => Math.atan2(c.vel.dot(c.left) + c.angv.dot(c.up) * c.spec.zRear, Math.max(Math.abs(c.speedF), 3)) * 180 / Math.PI;

describe('drift car', () => {
  const straight: DriveInput = { throttle: 1, brake: 0, steer: 0, analog: true, steerAngle: 0, autoGears: true };

  // Driven with the mouse: steering is a position (-1..1, + = left) that the hand moves at up to 5 units/s, the
  // throttle is a button.
  interface Log { out: number[]; v: number[]; course: number; spun: boolean }
  const at = (arr: number[], secs: number) => arr[Math.min(arr.length - 1, Math.round(secs / DT))];
  const peakRate = (arr: number[], from = 0) => {     // fastest change over any 0.1 s (per second)
    let p = 0;
    for (let i = Math.max(12, Math.round(from / DT)); i < arr.length; i++) p = Math.max(p, Math.abs(arr[i] - arr[i - 12]) / 0.1);
    return p;
  };
  const spread = (arr: number[], from: number) => {
    const a = arr.slice(Math.round(from / DT)), mean = a.reduce((x, y) => x + y, 0) / a.length;
    return { mean, sd: Math.sqrt(a.reduce((x, y) => x + (y - mean) ** 2, 0) / a.length) };
  };
  async function mouse(secs: number, plan: (t: number, log: Log) => { m: number; throttle: number }, { tc = true } = {}) {
    const { car, drive } = await session('drift', { tc, walls: false });
    car.forceSurface = S_ASPHALT;
    const log: Log = { out: [], v: [], course: 0, spun: false };
    let upToSpeed = false, t0 = -1, now = 0, m = 0, heading: number | null = null;
    drive(30, (c, t) => {
      now = t;
      upToSpeed ||= c.speedF >= 25;
      if (!upToSpeed) return straight;
      if (t0 < 0) t0 = t;
      const want = plan(t - t0, log);
      m += Math.max(-5 * DT, Math.min(5 * DT, want.m - m));
      const out = -rearSlide(c), dir = Math.atan2(c.vel.x, c.vel.z);
      if (heading != null) log.course += Math.abs(Math.atan2(Math.sin(dir - heading), Math.cos(dir - heading))) * 180 / Math.PI;
      heading = dir;
      log.out.push(out); log.v.push(c.vel.length());
      if (Math.abs(out) > 100 || c.speedF < -1) log.spun = true;
      return { throttle: want.throttle, brake: 0, steer: m, analog: true, autoGears: true };
    }, () => t0 >= 0 && (now - t0 > secs || log.spun));
    return log;
  }
  // A driver holding the slide near `target(t)` deg, reacting 0.2 s late to the angle and how fast it is changing.
  const holding = (target: (t: number) => number) => (t: number, log: Log) => {
    const k = Math.max(0, log.out.length - 1 - Math.round(0.2 / DT)), seen = log.out[k] ?? 0, rate = (seen - (log.out[Math.max(0, k - 12)] ?? 0)) / 0.1;
    const want = target(t);
    return { m: Math.max(-1, Math.min(1, Math.sign(want) * 0.45 - (seen - want) / 30 - rate * 0.004)), throttle: 1 };
  };

  it('turning in on the throttle swings the tail out progressively: 20 deg in about a second, never a snap', async () => {
    const log = await mouse(3.5, () => ({ m: 0.5, throttle: 1 }));
    const past20 = log.out.findIndex((o) => o > 20) * DT;
    expect(past20).toBeGreaterThan(0.6);
    expect(past20).toBeLessThan(1.6);
    expect(Math.max(...log.out)).toBeLessThan(50);
    expect(peakRate(log.out)).toBeLessThan(45);       // deg/s
    expect(log.spun).toBe(false);
  });

  it('a slide holds steadily for as long as the throttle is down, keeps its speed, and follows its nose', async () => {
    for (const pos of [0, -0.25]) {
      const log = await mouse(7, (t) => (t < 1.5 ? { m: 0.5, throttle: 1 } : { m: pos, throttle: 1 }));
      const slide = spread(log.out, 4);
      expect(slide.mean).toBeGreaterThan(22);
      expect(slide.mean).toBeLessThan(38);
      expect(slide.sd).toBeLessThan(6);
      expect(at(log.v, 7) * 3.6).toBeGreaterThan(70);  // entered at 90 km/h; it used to bog down to about 30
      expect(at(log.v, 7) * 3.6).toBeLessThan(120);
      expect(log.course / 7).toBeGreaterThan(18);     // deg/s the direction of travel turns
      expect(log.spun).toBe(false);
    }
  });

  it('lifting off and centring the mouse straightens the car in about a second, without swinging back', async () => {
    const log = await mouse(5, (t) => (t < 1.6 ? { m: 0.5, throttle: 1 } : { m: 0, throttle: 0 }));
    const after = log.out.slice(Math.round(1.6 / DT)), back = after.findIndex((o) => Math.abs(o) < 8) * DT;
    expect(at(log.out, 1.6)).toBeGreaterThan(25);
    expect(back).toBeGreaterThan(0.6);
    expect(back).toBeLessThan(2.2);
    expect(Math.min(...after)).toBeGreaterThan(-8);
  });

  it('switching from a left slide to a right one does not whip the tail round', async () => {
    const log = await mouse(7.5, holding((t) => (t < 3 ? 25 : -25)));
    const after = log.out.slice(Math.round(3 / DT)), settled = spread(log.out, 5);
    expect(log.spun).toBe(false);
    expect(Math.min(...after)).toBeGreaterThan(-52);  // it used to swing to 70-80 deg and spin
    expect(peakRate(log.out, 3)).toBeLessThan(115);   // deg/s
    expect(settled.mean).toBeLessThan(-18);
    expect(settled.mean).toBeGreaterThan(-42);
    expect(settled.sd).toBeLessThan(12);
  });

  // Hold the left key from `kmh` with the given throttle for 4 s (stopping early past 80 deg): how far the tail goes.
  async function holdKey(kmh: number, throttle: number, { tc = true, assist = false } = {}) {
    const { car, drive } = await session('drift', { tc, walls: false });
    car.forceSurface = S_ASPHALT;
    car.assist = assist;
    let upToSpeed = false, t0 = -1, now = 0, max = 0;
    drive(12, (c, t) => {
      now = t;
      upToSpeed ||= c.speedF >= kmh / 3.6;
      if (!upToSpeed) return straight;
      if (t0 < 0) t0 = t;
      max = Math.max(max, Math.abs(rearSlide(c)));
      return { throttle, brake: 0, steer: 1, analog: false, autoGears: true };
    }, () => t0 >= 0 && (now - t0 > 4 || Math.abs(rearSlide(car)) > 80));
    return { max, end: Math.abs(rearSlide(car)), wheel: car.steer, speed: car.speedF };
  }

  it('a held steering key slides the car but never spins it, off the throttle or on it', async () => {
    for (const kmh of [65, 90, 130]) {
      const coasting = await holdKey(kmh, 0);
      expect(coasting.max).toBeGreaterThan(10);
      expect(coasting.max).toBeLessThan(35);
      expect(coasting.speed).toBeGreaterThan(0);
    }
    const power = await holdKey(65, 1, { tc: false });
    expect(power.max).toBeGreaterThan(25);
    expect(power.max).toBeLessThan(55);
  });
});

describe('manual gearbox', () => {
  for (const id of ['drift'] as const) {
    it(`${id}: a downshift that would over-rev is refused at once; neutral is below first, reverse below neutral`, async () => {
      const { car, drive } = await session(id, { walls: false });
      car.forceSurface = S_ASPHALT;
      car.manual = true;
      const spec = ourCar(car).spec, limit = spec.gearTop[1] * spec.overRev / spec.redline;   // m/s: first gear's over-rev speed
      const pedals = (throttle: number, brake: number): DriveInput => ({ throttle, brake, steer: 0, analog: true, steerAngle: 0, autoGears: false });
      car.pendingShift = 1;
      drive(15, () => pedals(1, 0), () => car.speedF > limit * 1.05);
      expect(car.gear).toBe(2);
      car.pendingShift = -1;
      drive(DT, () => pedals(0.3, 0));
      expect([car.gear, car.shiftDenied, car.pendingShift]).toEqual([2, true, 0]);
      car.shiftDenied = false;
      drive(5, () => pedals(0, 0.5), () => car.speedF < limit * 0.95);
      car.pendingShift = -1;
      drive(DT, () => pedals(0, 0.5));
      expect([car.gear, car.shiftDenied, car.pendingShift]).toEqual([1, false, 0]);

      car.pendingShift = -1;
      drive(DT, () => pedals(0, 0));
      expect(car.gear).toBe(0);
      const coasting = car.speedF;
      drive(1, () => pedals(1, 0));
      expect(car.speedF).toBeLessThan(coasting);
      expect(car.rpm).toBeGreaterThan(spec.redline * 0.9);
      car.pendingShift = -1;
      drive(DT, () => pedals(0, 0));
      expect(car.gear).toBe(0);
      drive(10, () => pedals(0, 0.6), () => Math.abs(car.speedF) < 0.1);
      drive(1, () => pedals(0, 1));
      expect(car.gear).toBe(0);
      car.pendingShift = -1;
      drive(DT, () => pedals(0, 0));
      expect(car.gear).toBe(-1);
      // In reverse the throttle drives backwards and the brake brakes, as in a real car; neither leaves reverse
      drive(5, () => pedals(1, 0));
      expect([car.gear, car.throttle, car.brake]).toEqual([-1, 1, 0]);
      expect(-car.speedF).toBeGreaterThan(0.7 * spec.reverseTop);
      expect(-car.speedF).toBeLessThan(spec.reverseTop);
      drive(5, () => pedals(0, 1), () => Math.abs(car.speedF) < 0.1);
      expect([car.gear, car.throttle, car.brake]).toEqual([-1, 0, 1]);
      drive(1, () => pedals(0, 1));
      expect(car.gear).toBe(-1);
      car.pendingShift = 2;
      drive(DT, () => pedals(0, 0));
      expect(car.gear).toBe(0);
      drive(DT, () => pedals(0, 0));
      expect(car.gear).toBe(1);
      drive(1, () => pedals(0, 1));
      expect(car.gear).toBe(1);
      car.pendingShift = -1;
      drive(DT, () => pedals(0, 0));
      expect(car.gear).toBe(0);
      drive(DT, () => ({ ...pedals(0, 0), autoGears: true }));
      expect(car.gear).toBe(1);
    });
  }
});

describe('reverse', () => {
  for (const id of ['drift'] as const) {
    it(`${id}: automatic: holding the brake backs up, topping out at reverseTop, and the throttle stops it`, async () => {
      const { car, drive } = await session(id);
      car.forceSurface = S_ASPHALT;
      const pedals = (throttle: number, brake: number): DriveInput => ({ throttle, brake, steer: 0, analog: true, steerAngle: 0, autoGears: true });
      drive(6, () => pedals(0, 1));
      expect([car.gear, car.throttle, car.brake]).toEqual([-1, 1, 0]);
      expect(-car.speedF).toBeGreaterThan(0.7 * ourCar(car).spec.reverseTop);
      expect(-car.speedF).toBeLessThan(ourCar(car).spec.reverseTop);
      const v0 = -car.speedF;
      drive(1, () => pedals(0, 0));
      expect(-car.speedF).toBeLessThan(v0 - 0.2);
      let slowed = false;
      drive(1.5, () => pedals(1, 0), () => { slowed ||= car.gear === -1 && car.brake === 1 && car.throttle === 0; return false; });
      expect(slowed).toBe(true);
      expect(car.gear).toBeGreaterThan(0);
      expect(car.speedF).toBeGreaterThan(0);
    });
  }
});

it('a car left on its side is put back on its wheels', async () => {
  const s = await session('drift'), car = ourCar(s.car), { drive } = s;   // the drift car's boxy body rests on its side
  const roll = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2);
  car.body.setRotation(car.quat.clone().multiply(roll), true);
  car.body.setTranslation({ x: car.pos.x, y: car.spec.hull[0] + 0.05, z: car.pos.z }, true);
  car.readState();
  drive(1, () => ({ throttle: 0, brake: 0, steer: 0, analog: false }));
  expect(Math.abs(car.up.y)).toBeLessThan(0.1);
  drive(1.5, () => ({ throttle: 0, brake: 0, steer: 0, analog: false }));
  expect(car.up.y).toBeGreaterThan(0.99);
});

it('non-finite drive input is ignored instead of breaking the physics', async () => {
  const { car, drive } = await session('drift');
  car.forceSurface = S_ASPHALT;
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  drive(1, () => ({ throttle: 1, brake: 0, steer: 0, analog: true, steerAngle: 0, autoGears: true }));
  const v0 = car.speedF;
  drive(0.2, () => ({ throttle: NaN, brake: Infinity, steer: NaN, analog: true, steerAngle: NaN }));
  drive(0.5, () => ({ throttle: 1, brake: 0, steer: 0, analog: true, steerAngle: 0, autoGears: true }));
  expect([car.pos.x, car.pos.y, car.pos.z, car.speedF].every(Number.isFinite)).toBe(true);
  expect(car.speedF).toBeGreaterThan(v0);
  vi.restoreAllMocks();
});

