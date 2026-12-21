import type { DriveInput } from '../vehicle';
import type { VehicleInputs, VehiclePhysics } from './vendor/sim/f12026-car/VehiclePhysics';

// What sits between the game's DriveInput and the LibreCorsa engine's VehicleInputs for one car: pedal ramps for
// keys, steering shaping per device, traction control and ABS.
// The order LcCar calls it in, each 120 Hz tick:
//   frame(dt, input, tc)       once
//   for each 2 ms engine tick:
//     inputs(h, out); vehicle.step(h, out); afterStep(h)
export interface EngineDriver {
  reset(): void;
  frame(dt: number, input: DriveInput, tc: boolean): void;    // tc: the player's traction control setting
  inputs(h: number, out: VehicleInputs): void;                // steer is the engine's: -1..1, + = right
  afterStep(h: number): void;
  readonly tcActive: boolean; readonly absActive: boolean;
}

// Builds a car's driver around its engine instance (a car spec carries one of these).
export type EngineDriverFactory = (vehicle: VehiclePhysics) => EngineDriver;
