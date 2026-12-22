import type * as THREE from 'three';
import type { CarMesh } from './carMeshes';
import type { ContactDelta, ContactShape } from './collide';
import type { CarInfo } from './cars';
import type { Compound, CompoundId, Conditions, FitHeat, GripPlan } from './conditions';
import type { TrackPos } from './track';

export interface DriveInput {
  throttle: number; brake: number;   // 0..1
  steer: number;                     // -1 (right) .. 1 (left); each engine turns it into a wheel angle its own way
  analog: boolean;
  steerAngle?: number | null;        // direct wheel angle (rad), overrides steer (autopilot)
  autoGears?: boolean;
}

// One wheel, as the HUD, timing, camera, dust and sound read it. Order: FL, FR, RL, RR (as the mesh's wheels).
export interface VehicleWheel {
  readonly grounded: boolean;
  readonly surf: number;             // surface index (SURF in config.ts)
  readonly out: boolean;
  readonly slip: number;             // combined slip, 1 at the tyre's grip peak whichever way it slips (tyre sound, RL)
  readonly contact: { readonly x: number; readonly y: number; readonly z: number };
}

// Tyre and brake condition of one wheel (order as `wheels`), for the HUD. Refreshed every tick, never reallocated.
export interface TyreState {
  readonly coreC: number;            // carcass temperature (deg C): what the working window is about
  readonly surfaceC: number;         // tread surface temperature (deg C): reacts within seconds, a quarter of the grip's
  readonly bandsC: readonly [inner: number, middle: number, outer: number];
  readonly pressurePsi: number;      // hot inflation pressure (psi gauge)
  readonly brakeC: number;           // brake disc surface temperature (deg C)
  readonly wear?: number;            // tread worn, 0..1; undefined: the car does not wear its tyres
}
export interface VehicleTyres {
  readonly wheels: readonly TyreState[];
  readonly windowC: readonly (readonly [number, number])[];
  readonly optimalPsi: readonly number[];
}

export interface Vehicle {
  readonly spec: CarInfo;
  readonly mesh: CarMesh;
  readonly wheels: readonly VehicleWheel[];
  // Physics state after the last tick (readState). prevPos/prevQuat: the state a tick earlier, which stepPhysics
  // copies in before each tick and render() interpolates from.
  readonly proj: TrackPos;
  readonly pos: THREE.Vector3; readonly quat: THREE.Quaternion; readonly vel: THREE.Vector3; readonly angv: THREE.Vector3;
  readonly up: THREE.Vector3; readonly fwd: THREE.Vector3; readonly left: THREE.Vector3;
  readonly prevPos: THREE.Vector3; readonly prevQuat: THREE.Quaternion;
  readonly speedF: number;           // forward speed (m/s), negative backwards
  readonly gear: number;             // -1 = reverse, 0 = neutral (manual box only), 1.. forward
  readonly rpm: number; readonly steer: number; readonly throttle: number; readonly brake: number;   // steer: front wheel angle (rad)
  tc: boolean; manual: boolean;
  pendingShift: number;
  shiftDenied: boolean;              // set when a manual downshift was refused (it would over-rev); the game clears it
  forceSurface?: number;
  readonly tipped: number;
  readonly tcActive: boolean; readonly absActive: boolean;
  readonly battery?: number;         // energy store charge, 0..1 (hybrids)
  // The hybrid's deployment (a car with a hybrid; undefined: none). The autopilot never switches it.
  readonly ersDeploy?: boolean;
  readonly ersAllowed?: boolean;
  setErsDeploy?(on: boolean): void;
  readonly flapsOpen?: boolean;
  readonly tyres?: VehicleTyres;
  readonly shape: ContactShape;
  // Tyres and conditions (conditions.ts). The time trial's defaults change nothing: no wear, dry, the first compound.
  readonly compounds: readonly Compound[];
  readonly compound: Compound;
  readonly tyreWear: readonly number[];   // tread worn per wheel (order as `wheels`), 0 new .. 1 finished; 0 while wear is off
  readonly wearing: boolean;
  fitTyres(compound: CompoundId, heat?: FitHeat): void;
  // The session's conditions, applied from the next tick (the Session calls it: use Session.setConditions).
  setConditions(c: Readonly<Conditions>): void;
  // The grip the autopilot should plan with, or null while that is the dry, fresh grip its profile assumes.
  gripPlan(): GripPlan | null;

  step(dt: number, input: DriveInput): void;   // before world.step(): apply this tick's forces
  readState(): void;
  // On the track at (s, lat) facing the racing direction (turned `heading` rad to the left of it, rolling along its
  // nose), stopped or already rolling at `speed` (m/s) in the gear for it; state refreshed and prev = current.
  placeAt(s: number, lat?: number, speed?: number, heading?: number, fresh?: boolean): void;
  // Where it is, moving as it is, the tyres, brakes and battery a placement at the start spot would have given it
  // (the lead-in's handover: tyres at the heat of a lap, kept while they wear; a full battery). Cars without tyre
  // heat have none.
  freshStart?(): void;
  // The air drag left in the tow of the cars ahead (1: clean air), until set again.
  setTow?(drag: number): void;
  far?: boolean;                     // an AI driver's car nobody is near: its physics may take coarser steps
  applyContact(d: ContactDelta): void;
  destroy(): void;
  render(alpha: number, dt: number): void;
}
