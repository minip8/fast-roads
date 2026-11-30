import type { DriveInput } from '../vehicle';
import { Aids, F1_DIALS, F1_ELECTRONICS, GT3_DIALS, type AidDials, type CarElectronicsProfile } from './aids';
import type { EngineDriver, EngineDriverFactory } from './engineDriver';
import { KeyboardSteering, Pedals, RackRateLimiter, type KeyboardSteerProfile } from './steering';
import { AMG_GT3_ELECTRONICS } from './vendor/sim/gt3/AmgGt3Config';
import type { VehicleInputs, VehiclePhysics } from './vendor/sim/f12026-car/VehiclePhysics';

// ============================================================================
// The driver of a LibreCorsa-engine car (EngineDriver): the game's DriveInput (+ steer = left) to the engine's
// VehicleInputs (+ steer = right), by device:
//   keys (analog false)       pedal ramps; LibreCorsa's keyboard steering assist, then the rack-rate limit
//   analog (mouse, gamepad)   pedal ramps (mouse buttons are keys too); the input straight to the rack, rate-limited
//   steerAngle (autopilot)    pedals as given; the angle straight to the road wheels
// ABS is always on at the car's semi_pro dial, TC at its semi_pro dial or off, for the autopilot too (LibreCorsa's
// drives through the same aids). With TC off the throttle's slip help acts on keys and analog pedals alike. Steering
// and aids run every 2 ms engine step, as LibreCorsa's adapter does: their filters are tuned for 500 Hz.
// ============================================================================

export interface DriverCar {
  electronics: CarElectronicsProfile;
  tcMinSpeedMs: number;              // the car profile's own TC floor (CarSimProfile.tcMinSpeedMs)
  dials: AidDials;                   // with TC on; TC off sets tcLevel 0
  assisted: AidDials;                // their "assisted" preset, which the autopilot's dials move to on a wet road
  keyboardSteer: KeyboardSteerProfile;
  padLateralMu: number;              // grip the keyboard assist's yaw-rate guard assumes
  steerRatio: number;                // rim deg per road-wheel deg, for the rack-rate limit
}

// Analog steering (mouse, stick) goes to the rack as it is, at any speed, as LibreCorsa's does: full deflection is
// full lock (25.4 deg on the GT3, 19.3 on the F1). The tyres' cornering peak sits well inside that, and further in the
// faster the car goes: at 0.65 of the travel at 50 km/h on the GT3, 0.41 at 80, 0.31 at 150 and 0.29 from 220 up; on
// the F1 at 0.53 at 80 km/h, 0.33 at 150, 0.27 at 220 and 0.225 at 280. Past it the GT3 scrubs its fronts; the F1 spins.

// Mercedes-AMG GT3: profile values from AmgGt3Sim.ts at e2430c3: an endurance GT3's electronics (twelve ABS maps,
// a slip-angle traction dial), its 14.2 : 1 rack.
export const GT3_DRIVER: DriverCar = {
  electronics: { ...AMG_GT3_ELECTRONICS, enduranceAbsMaps: true, tcSlipAngleDial: true },
  tcMinSpeedMs: AMG_GT3_ELECTRONICS.tcMinSpeedKmh / 3.6,
  dials: GT3_DIALS,
  assisted: { tcLevel: 12, tc2Level: 9, absLevel: 11, tcSlipAngleLevel: 12 },
  keyboardSteer: { lowSpeedRate: 1.18, highSpeedRate: 0.78, returnRate: 1.0 },
  padLateralMu: 1.63,
  steerRatio: 14.2,
};

// LC26 2026 F1 car: profile values from Lc26Sim.ts (keyboard curve OPEN_WHEEL_KEYBOARD_STEER in keyboard-steer.ts).
export const F1_DRIVER: DriverCar = {
  electronics: F1_ELECTRONICS,
  tcMinSpeedMs: 2,
  dials: F1_DIALS,
  assisted: { tcLevel: 8, tc2Level: 9, absLevel: 9 },
  keyboardSteer: { lowSpeedRate: 1.3, highSpeedRate: 0.8, returnRate: 1 },
  padLateralMu: 1.75,
  steerRatio: 14,
};

class LcDriver implements EngineDriver {
  private readonly aids: Aids;
  private readonly keys: KeyboardSteering;
  private readonly rack: RackRateLimiter;
  private readonly pedals: Pedals;
  private readonly tcOff: AidDials;
  private dials: AidDials;
  private throttle = 0; private brake = 0;   // this tick's pedals
  private steer = 0;                         // this tick's steering input, + = left
  private angle: number | null = null;       // the autopilot's road-wheel angle (rad, + = left)
  private analog = false;
  private keysEngaged = false;               // the keyboard assist steered the last step

  constructor(private readonly v: VehiclePhysics, private readonly car: DriverCar) {
    this.aids = new Aids(v, car.electronics, car.tcMinSpeedMs, v.config.chassis.maxRoadWheelDeg * car.steerRatio);
    this.keys = new KeyboardSteering(v, car);
    this.rack = new RackRateLimiter(v, car.steerRatio);
    this.pedals = new Pedals(v);
    this.dials = car.dials;
    this.tcOff = { ...car.dials, tcLevel: 0, tcSlipAngleLevel: car.dials.tcSlipAngleLevel === undefined ? undefined : 0 };
  }

  reset() {
    this.aids.reset(); this.keys.reset(); this.rack.reset(); this.pedals.reset();
    this.throttle = this.brake = this.steer = 0;
    this.angle = null; this.analog = false; this.keysEngaged = false;
  }

  frame(dt: number, input: DriveInput, tc: boolean) {
    this.dials = !tc ? this.tcOff : input.steerAngle != null ? autopilotDials(this.car, this.v.wetness) : this.car.dials;
    this.steer = input.steer;
    this.analog = input.analog;
    this.angle = input.steerAngle ?? null;
    if (this.angle !== null) {
      this.pedals.hold(input.throttle, input.brake);
      this.throttle = input.throttle; this.brake = input.brake;
    } else {
      this.throttle = this.pedals.update(input.throttle, input.brake, !tc, dt);
      this.brake = this.pedals.brake;
    }
  }

  inputs(h: number, out: VehicleInputs) {
    const v = this.v;
    let steer: number;
    if (this.angle !== null) {
      steer = Math.max(-1, Math.min(1, -this.angle / v.maxSteerRad));
      this.rack.cmd = steer;   // a hand-back is rate-limited from here
    } else if (this.analog) {
      steer = this.rack.step(-this.steer, h);
    } else {
      if (!this.keysEngaged) this.keys.reset();   // the assist takes over from a clean state, as theirs does
      steer = this.rack.step(this.keys.update(-Math.sign(this.steer), this.brake, h), h);
    }
    this.keysEngaged = this.angle === null && !this.analog;
    const a = this.aids.update(this.brake, steer, h, this.dials);
    out.throttle = this.throttle;
    out.brake = this.brake;
    out.steer = steer;
    out.ignitionCut = a.ignitionCut;
    out.brakeWheelScale = a.brakeWheelScale;
  }

  afterStep() { this.aids.afterStep(); }
  get tcActive() { return this.aids.tcActive; }
  get absActive() { return this.aids.absActive; }
}

// The autopilot's dials (F12026CarSim.ts autopilotDials): the car's own up to a wetness of 0.2, then stepped towards
// the assisted preset's, reached at 0.8 (each dial rounded; never below the car's own). With TC off it has none.
function autopilotDials(car: DriverCar, wetness: number): AidDials {
  const d = car.dials, a = car.assisted, u = Math.min(1, Math.max(0, (wetness - 0.2) / 0.6));
  if (u <= 0) return d;
  const step = (x: number, y: number) => Math.round(x + (Math.max(x, y) - x) * u);
  return { tcLevel: step(d.tcLevel, a.tcLevel), tc2Level: step(d.tc2Level, a.tc2Level), absLevel: step(d.absLevel, a.absLevel),
    tcSlipAngleLevel: d.tcSlipAngleLevel !== undefined && a.tcSlipAngleLevel !== undefined ? step(d.tcSlipAngleLevel, a.tcSlipAngleLevel) : d.tcSlipAngleLevel };
}

export const makeDriver = (car: DriverCar): EngineDriverFactory => (v) => new LcDriver(v, car);
export const gt3Driver: EngineDriverFactory = makeDriver(GT3_DRIVER);
export const f1Driver: EngineDriverFactory = makeDriver(F1_DRIVER);
