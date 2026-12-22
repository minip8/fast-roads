import { DT } from '../config';
import type { Track } from '../track';
import type { DriveInput, Vehicle } from '../vehicle';
import { Controller } from './control';
import { pitOpen } from './pitOpen';
import type { Policy } from './policy';

export { loadPolicyFor } from './policy';

// A trained policy driving the game's car: the DriveInput for every physics tick, exactly as the RL environment would
// give it (RaceEnv.step through the same Controller): every ticksPerAction ticks the car is observed and the policy
// asked, and each tick the commands slew towards its action. game.ts loads this module only for ?autopilot=rl (a
// dynamic import), so the game's own bundle does not carry it.
interface PolicyCarSource {
  readonly car: Vehicle;
  readonly resets: number;
  readonly simTime: number;
  readonly track: Track;
}

export class PolicyDriver {
  readonly control: Controller;
  readonly obs: Float32Array;
  readonly action = new Float32Array(2);
  steps = 0;
  private k = 0;
  private car: Vehicle | null = null;
  private resets = -1; private time = Number.NaN;

  constructor(readonly policy: Policy, readonly source: PolicyCarSource) {
    this.control = new Controller(policy.env);
    this.obs = new Float32Array(policy.obsDim);
    pitOpen(source.track);   // (built now, not at the first observation: tens of ms)
  }

  // Forget the state: the next input() observes the car as an episode's first step.
  reset() { this.car = null; }

  input(): DriveInput {
    const src = this.source, car = src.car, tr = src.track, c = this.control;
    if (car !== this.car || src.resets !== this.resets || src.simTime !== this.time) {
      this.car = car; this.resets = src.resets;
      c.reset(car, tr);
      this.k = 0; this.steps = 0;
    } else c.afterTick(car, tr);
    if (this.k === 0) {
      if (this.steps > 0) c.endStep();
      const n = c.observe(this.obs, car, tr);
      if (n !== this.obs.length) throw new Error(`observation wrote ${n} values, the policy has ${this.obs.length}`);
      this.policy.run(this.obs, this.action);
      c.act(this.action[0], this.action[1]);
      c.beginStep();
      this.steps++;
    }
    if (++this.k === c.ticksPerAction) this.k = 0;
    c.beforeTick(car);
    this.time = src.simTime + DT;
    return c.input();
  }
}
