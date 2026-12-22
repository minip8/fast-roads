import { LcCar } from '../lc/lcCar';
import type { VehicleInputs } from '../lc/vendor/sim/f12026-car/VehiclePhysics';
import type { Vehicle } from '../vehicle';

// Barrier contact per physics tick, for the RL environment's reward and observation, never acted on.
const owner = new WeakMap<object, WallSensor>();

export class WallSensor {
  contact = false; hit = 0;
  private lcContact = false; private lcHit = 0;

  // After a placement: hook a LibreCorsa engine's steps.
  attach(car: Vehicle) {
    this.contact = false; this.hit = 0;
    if (!(car instanceof LcCar)) return;
    const v = car.vehicle, hooked = owner.has(v);
    owner.set(v, this);
    if (hooked) return;
    const step = v.step.bind(v);
    v.step = (dt: number, inputs: VehicleInputs) => {
      step(dt, inputs);
      const t = v.telemetry, s = owner.get(v)!;
      if (t.wallContact) s.lcContact = true;
      if (t.wallImpactMs > s.lcHit) s.lcHit = t.wallImpactMs;
    };
  }

  beforeTick() {
    this.lcContact = false; this.lcHit = 0;
  }

  afterTick() { this.contact = this.lcContact; this.hit = this.lcHit; }
}
