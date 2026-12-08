import * as THREE from 'three';
import type RAPIER from '@dimforge/rapier3d-compat';
import { S_ASPHALT } from '../config';
import { type CarMesh, easeFlaps, poseCockpit, poseFlaps } from '../carMeshes';
import type { LcSpec } from '../cars';
import type { ContactDelta, ContactShape } from '../collide';
import { COMPOUND_COLOURS, TIME_TRIAL, waterMm, type Compound, type CompoundId, type Conditions, type FitHeat, type GripPlan } from '../conditions';
import { locate, pointAt, wheelGround, type SurfaceRes, type Track, type TrackPos } from '../track';
import type { DriveInput, TyreState, Vehicle, VehicleTyres, VehicleWheel } from '../vehicle';
import type { EngineDriver } from './engineDriver';
import { trackGround, trackWalls } from './ground';
import { wearGripMultiplier } from './vendor/sim/ac-tyre';
import { resetBrakeDiscState } from './vendor/sim/brake-physics';
import { compoundData, type BaseCompoundSlot, type CarPhysicsConfig, type TyresCompoundData } from './vendor/sim/f12026-car/F12026CarConfig';
import { createTyreRuntime, defaultColdPressurePsi, VehiclePhysics, type TyreRuntime, type VehicleInputs, type WheelState } from './vendor/sim/f12026-car/VehiclePhysics';
import { tyreGaugePressureOfGas } from './vendor/sim/tyre-pressure';
import { straightModeWindows } from './vendor/sim/straight-mode-zones';
import { SLICK_TRAITS, wetGripFactor, wetnessFromWater } from './vendor/sim/wet-tyres';

// ============================================================================
// A car on LibreCorsa's engine (src/lc/vendor), as the game sees any car. The engine runs its own fixed 500 Hz
// steps; each 120 Hz game tick runs four or five of them, with the spec's driver (pedals, steering, aids) around
// each one. This class owns the gearbox in our conventions (the automatic box's reverse on the brake at a
// standstill, queued manual shifts, a neutral the engine's box does not have), the 2026 F1's flaps, and turning the
// engine's state into ours.
// ============================================================================
const H = VehiclePhysics.FIXED_DT;
const STALL_SHARE = 0.25; // an engine under this share of its idle has stalled (antiStall starts it again)
const SLIP_MAX = 4;       // VehicleWheel.slip (1 at the grip peak) runs to thousands on a locked wheel: kept to a few times the peak

// VehicleWheel.slip from the engine's wheel: 1 at the tyre's grip peak whichever way it slips. The engine's
// combinedSlip is the theoretical slip vector's length over the lateral peak slip, but a brush tyre's longitudinal
// peak comes sooner, at 1 / longStiffnessMult of it (0.85 on the F1's fronts), so pure braking or wheelspin read low.
// Rescaled along the slip's direction, on the ellipse through both peaks (the combined-slip exponent is 2 on both
// cars): longMult is 1 for a tyre whose combinedSlip already measures each axis against its own peak.
export function peakSlip(e: WheelState, longMult: number) {
  const total = e.combinedSlip * Math.tan(e.peakSlipAngleRad);
  if (!(total > 0) || longMult === 1) return e.combinedSlip;
  const sx = e.slipRatio / Math.max(1e-3, 1 + e.slipRatio);   // as the engine's brush tyre takes it
  return e.combinedSlip * Math.sqrt(1 + (longMult * longMult - 1) * Math.min(1, (sx / total) ** 2));
}

// 2026 Straight Mode windows (lap fractions): LibreCorsa's own rule (straight-mode-zones.ts straightModeWindows: every
// stretch of at least 250 m whose curvature stays within 1/800 m, joined across short gentle kinks), on our samples and
// smoothed curvature.
const windows = new WeakMap<Track, readonly { start: number; end: number }[]>();
export function straightWindows(tr: Track): readonly { start: number; end: number }[] {
  let out = windows.get(tr);
  if (!out) {
    const samples = Array.from({ length: tr.N }, (_, i) => ({ s: tr.S[i], curvature: tr.KS[i] }));
    windows.set(tr, (out = straightModeWindows({ samples, totalLengthM: tr.L })));
  }
  return out;
}

// The compounds a LibreCorsa car can fit: its data's slots that it has, soft first (the time trial's).
// (A super soft slot, which some of their cars have, is not one of the game's compounds.)
const SLOTS: readonly BaseCompoundSlot[] = ['soft', 'medium', 'hard', 'intermediate', 'wet'];
const compoundLists = new WeakMap<CarPhysicsConfig, Compound[]>();
function lcCompounds(cfg: CarPhysicsConfig): Compound[] {
  let out = compoundLists.get(cfg);
  if (!out) {
    out = SLOTS.filter((k) => cfg.tyreCompounds[cfg.compoundSlots[k]]).map((id) => {
      const d = compoundData(cfg, cfg.compoundSlots[id]);
      return { id, name: d.name, letter: d.shortName, colour: COMPOUND_COLOURS[id], rain: (d.wetTraits?.treadDepthMm ?? 0) > 0 };
    });
    compoundLists.set(cfg, out);
  }
  return out;
}

// The tyre state a restart carries into the rebuilt engine while wear is on (all that setTyreBlanketState sets).
const TYRE_NUMS = ['surfaceTempC', 'coreTempC', 'rimTempC', 'gasTempC', 'wear', 'flatSpotSeverity', 'grainLevel', 'blisterLevel', 'dirtyLevel', 'coldPressurePsi', 'pressurePsi'] as const;
const TYRE_ARRAYS = ['bandTempsC', 'bandCarcassTempsC', 'bandCoreTempsC', 'circumferentialTempsC', 'circumferentialWear'] as const;
function copyTyre(from: WheelState, to: WheelState) {
  for (const k of TYRE_NUMS) to[k] = from[k];
  for (const k of TYRE_ARRAYS) for (let i = 0; i < from[k].length; i++) to[k][i] = from[k][i];
  Object.assign(to.brakeDisc, from.brakeDisc);
}

// The autopilot's grip plan in the wet (gripPlan): the engine's own water factor for the fitted tyre, less this share
// per unit of the engine's wetness, for what that factor leaves out (a slick cooling out of its window, kerbs and
// paint going slicker than the asphalt, and since e2430c3 the engine's rubber-temperature grip on a wet road,
// evaluateWlfGripMultiplier, down to 0.84).
const WET_PLAN_MARGIN = 0.2;

class LcWheel implements VehicleWheel {
  grounded = false; surf = S_ASPHALT; out = false; slip = 0;
  readonly contact = new THREE.Vector3();
  readonly proj: TrackPos = { i: -1, s: 0, lat: 0 };
  readonly sres: SurfaceRes = { surf: 0, h: 0 };
}

class LcTyre implements TyreState {
  coreC = 0; surfaceC = 0; pressurePsi = 0; brakeC = 0; wear?: number;
  readonly bandsC: [number, number, number] = [0, 0, 0];
}

export class LcCar implements Vehicle {
  readonly wheels = [new LcWheel(), new LcWheel(), new LcWheel(), new LcWheel()];
  readonly mesh: CarMesh;
  readonly shape: ContactShape;            // the barrier probes' outline (nose, tail, widest), the engine's mass and yaw inertia
  // The engine's tyre temperatures, pressures and brake discs; the windows are the compound's (set in build)
  readonly tyres: VehicleTyres & { wheels: LcTyre[]; windowC: [number, number][]; optimalPsi: number[] } =
    { wheels: [new LcTyre(), new LcTyre(), new LcTyre(), new LcTyre()], windowC: [[0, 0], [0, 0]], optimalPsi: [0, 0] };
  vehicle!: VehiclePhysics;                // replaced on a spawn (placeAt on the grid): read it at call time
  private driver!: EngineDriver;
  // driver-facing state
  gear = 1; rpm = 0; steer = 0; throttle = 0; brake = 0;
  tcActive = false; absActive = false;      // the aids cut in on any engine step of the last tick
  private ersOn = true;                     // ERS deployment (ersDeploy)
  tc = true; manual = false; assist = false;
  pendingShift = 0; shiftDenied = false;
  forceSurface?: number;
  tipped = 0;
  private barriers = true;                  // the engine meets the track's barriers (tests may take them away)
  private revTimer = 0;                     // s the brake has been held at a standstill (reverse after 0.35)
  private shiftBusy = 0;                    // s until the engine has finished the manual shift under way
  private neutral = false;                  // our neutral: the engine's box has none, so its clutch is held open
  private flapAsked = false;                // the last engine step asked for the flaps (the engine acts on the rising edge)
  private flapPos = 0; private flapPrev = 0; // how far open the drawn flaps are (0..1), this tick and the last (looks only)
  private ticks = 0;                        // engine steps owed, in 1/(game tick rate) units of a second
  private groundFor?: number;               // the forceSurface the engine's ground was built for
  private spawnS?: number;                  // where the first placement put the car: placing it there again is a spawn
  private placed = false;                   // placed at all yet (the first placement is a spawn wherever it is)
  private progressI = -1;                   // locateProgress's search hint
  private readonly progress: TrackPos = { i: -1, s: 0, lat: 0 };
  private readonly inp: VehicleInputs = { throttle: 0, brake: 0, steer: 0 };
  private readonly swapped: DriveInput = { throttle: 0, brake: 0, steer: 0, analog: false };
  // The fitted compound (fitTyres) and, per axle, its data, runtime (wear curve) and the tyres' lateral over
  // longitudinal peak slip (peakSlip)
  readonly compounds: readonly Compound[];
  compound!: Compound;
  private longMult: [front: number, rear: number] = [1, 1];
  private tyreData!: [front: TyresCompoundData, rear: TyresCompoundData];
  private runtimes!: [front: TyreRuntime, rear: TyreRuntime];
  private heatShift: [front: number, rear: number] = [0, 0];   // the compound's window centre over the soft's (warmTyres)
  private conditions: Readonly<Conditions> = TIME_TRIAL;
  readonly tyreWear = [0, 0, 0, 0];
  private plan: GripPlan | null = null;
  // physics state, refreshed by readState()
  proj: TrackPos = { i: -1, lat: 0, s: 0 };
  pos = new THREE.Vector3(); quat = new THREE.Quaternion(); vel = new THREE.Vector3(); angv = new THREE.Vector3();
  up = new THREE.Vector3(); fwd = new THREE.Vector3(); left = new THREE.Vector3();
  prevPos = new THREE.Vector3(); prevQuat = new THREE.Quaternion();
  speedF = 0;

  // The Rapier world is not used: the engine has its own body, and meets our walls through trackWalls.
  constructor(_world: RAPIER.World, readonly track: Track, readonly scene: THREE.Scene, readonly spec: LcSpec) {
    this.compounds = lcCompounds(spec.config);
    this.useCompound(this.compounds[0].id);
    this.build();
    const v = this.vehicle, ch = spec.config.chassis, probes = v.wallProbePoints;
    this.shape = {
      front: Math.max(...probes.map((p) => p.z)), rear: -Math.min(...probes.map((p) => p.z)),
      halfWidth: Math.max(...probes.map((p) => Math.abs(p.x))),
      mass: v.totalMassKg, yawInertia: ch.inertia.yaw * v.totalMassKg / ch.totalMassKg,   // as setFuelMass scales it
    };
    this.mesh = spec.mesh(spec);
    scene.add(this.mesh.root);
  }

  // A new engine instance, as the car leaves the garage: fuel, full battery, discs at their start temperature (the
  // tyres, in their blankets here, are warmed on placement: warmTyres). Not yet placed.
  private build() {
    const sp = this.spec, tr = this.track;
    const v = new VehiclePhysics({
      ground: trackGround(tr, this.forceSurface), walls: this.barriers ? trackWalls(tr) : undefined,
      config: structuredClone(sp.config), compound: sp.config.compoundSlots[this.compound.id as BaseCompoundSlot], performanceMode: 'RAC',
      airDensity: sp.rho, ambientC: 27,
      drsZones: [], straightZones: sp.straightMode ? straightWindows(tr) : [],
      // lap progress: the per-lap energy allowances reset when it wraps, and the straights are found by it
      locateProgress: (x, z) => {
        if (!Number.isFinite(x + z)) return Number.NaN;
        this.progressI = locate(tr, x, z, this.progressI, this.progress).i;
        return this.progress.s / tr.L;
      },
    });
    v.turbocharged = sp.turbo;
    v.drsFitted = sp.straightMode;          // VehiclePhysics fits flaps by default; the GT3 has none
    v.drsFlaps = 'front-rear';
    v.drsGatedByDetection = false;          // 2026: every straight, no detection point (gated, the windows never open)
    v.realism = { tyreWearScale: 0, thermalGripScale: 1, fuelUse: false, wetSeverity: 1, coldGarageStart: false };
    this.applyConditions(v);
    v.setFuelMass(sp.fuelKg);
    v.refreshStaticGeometry();              // spring preloads for that load
    this.readWindows(v);
    this.vehicle = v;
    this.groundFor = this.forceSurface;
    this.driver = sp.driver(v);
  }

  // Fresh tyres and brakes as the engine's own placement makes them (its setTyreBlanketState: no wear, graining,
  // blisters, dirt or flat spots, the cold pressures that reach the optimum with the carcass mid-window, discs at their
  // start temperature), but with the tyres' heat as on a lap (spec.warmTyres: every band's surface, bulk and core
  // node, the rim and the inflation gas) and their pressure at the gas's heat by the engine's own gas law. The engine then places the car keeping that
  // state (reset's keepTyres), so its settle runs on these tyres; the state is the same on every placement, which
  // keeps the settle memo's reuse.
  // A compound other than the soft (whose heat spec.warmTyres is) gets that heat moved by the difference of their
  // windows' centres: a rough start, which a lap then corrects. `discs`: the brake discs too (false keeps their heat).
  // While the conditions hold the tyres' heat (the time trial), that heat is the optimum instead (holdHeat).
  private warmTyres(discs = true) {
    const v = this.vehicle, br = v.config.brakes, mean = (a: readonly number[]) => (a[0] + a[1] + a[2]) / 3;
    for (const w of v.wheels) {
      const d = this.tyreData[w.isFront ? 0 : 1], h = this.spec.warmTyres[w.isFront ? 'front' : 'rear'], dc = this.heatShift[w.isFront ? 0 : 1];
      for (let b = 0; b < 3; b++) { w.bandTempsC[b] = h.surface[b] + dc; w.bandCarcassTempsC[b] = h.bulk[b] + dc; w.bandCoreTempsC[b] = h.core[b] + dc; }
      w.surfaceTempC = mean(h.surface) + dc; w.coreTempC = mean(h.core) + dc;
      w.circumferentialTempsC.fill(w.surfaceTempC);
      w.circumferentialWear.fill(0);
      w.wear = 0; w.flatSpotSeverity = 0; w.grainLevel = 0; w.blisterLevel = 0; w.dirtyLevel = 0;
      w.gasTempC = h.gas + dc; w.rimTempC = h.rim + dc;
      if (discs) resetBrakeDiscState(w.brakeDisc, br.discStartTempC ?? 380, br.discMaterial ?? 'carbon-ceramic', br.padMuCurve);
      w.coldPressurePsi = defaultColdPressurePsi(d);
      const rt = this.runtimes[w.isFront ? 0 : 1];
      w.pressurePsi = tyreGaugePressureOfGas(w.coldPressurePsi, d.pressureData.coldRefC, w.gasTempC, rt.rimGas.carcassVolumeStretchPerPsi);
    }
    // the rest of what the engine's own fresh set resets (setTyreBlanketState)
    v.plankWearMm.fill(0); v.coolantTempC = 90;
    if (this.heldHeat) this.holdHeat();
  }

  // The time trial's tyres (Conditions.tyreHeat 'optimal'): each tyre's heat put at the fitted compound's optimum,
  // after every engine step and every placement, so the next step's grip is the most the heat gives. Every node of the
  // tread (the I/M/O bands' surface, bulk and core), the derived surface and carcass temperatures, the circumferential
  // grid, the inflation gas and the rim go to the centre of the axle's working window, where the compound's
  // temperature curve is at its peak, and the hot pressure to its optimum (what the engine's gas law gives at that gas
  // temperature from the cold pressure it sets, to within its 0.1 psi rounding, except where the data sets a cold
  // pressure of its own: the GT3's dry medium and hard, which would run 0.8 and 1.3 psi over). The cold pressure is
  // left as the engine set it, so heat made live again (a room) runs from the engine's own. Wear, graining, blisters
  // and the brake discs are not touched.
  private holdHeat() {
    const T = this.tyres;
    for (const w of this.vehicle.wheels) {
      const a = w.isFront ? 0 : 1, [lo, hi] = T.windowC[a], c = 0.5 * (lo + hi);
      w.bandTempsC[0] = w.bandTempsC[1] = w.bandTempsC[2] = c;
      w.bandCarcassTempsC[0] = w.bandCarcassTempsC[1] = w.bandCarcassTempsC[2] = c;
      w.bandCoreTempsC[0] = w.bandCoreTempsC[1] = w.bandCoreTempsC[2] = c;
      w.surfaceTempC = w.coreTempC = w.gasTempC = w.rimTempC = c;
      w.circumferentialTempsC.fill(c);
      w.pressurePsi = T.optimalPsi[a];
    }
  }
  private get heldHeat() { return this.conditions.tyreHeat === 'optimal'; }

  // The fitted compound's data and runtimes, and what is derived from them (peakSlip, warmTyres, the plan).
  private useCompound(id: CompoundId) {
    const c = this.compounds.find((k) => k.id === id);
    if (!c) throw new Error(`${this.spec.name} has no ${id} tyres (it has ${this.compounds.map((k) => k.id).join(', ')})`);
    const cfg = this.spec.config, rt = (t: TyresCompoundData) => [createTyreRuntime(t), createTyreRuntime(t, true)] as [TyreRuntime, TyreRuntime];
    const mid = (r: TyreRuntime) => (r.data.thermalData.optimalTempC[0] + r.data.thermalData.optimalTempC[1]) / 2;
    const soft = rt(compoundData(cfg, cfg.compoundSlots.soft));
    this.compound = c;
    this.runtimes = rt(compoundData(cfg, cfg.compoundSlots[id as BaseCompoundSlot]));
    this.tyreData = [this.runtimes[0].data, this.runtimes[1].data];
    this.longMult = [this.runtimes[0].brush?.longStiffnessMult ?? 1, this.runtimes[1].brush?.longStiffnessMult ?? 1];
    this.heatShift = [mid(this.runtimes[0]) - mid(soft[0]), mid(this.runtimes[1]) - mid(soft[1])];
    this.plan = null;
  }

  // A fresh set (Vehicle.fitTyres). 'blanket' is the engine's own fitting (setCompound: its blanket temperature, the
  // cold pressures that reach the optimum with the carcass mid-window, no wear); 'lap' is the heat of a lap
  // (warmTyres). The brake discs keep their heat either way: a pit stop does not cool them.
  fitTyres(id: CompoundId, heat: FitHeat = 'blanket') {
    this.useCompound(id);
    const v = this.vehicle, discs = v.wheels.map((w) => ({ ...w.brakeDisc }));
    v.setCompound(this.spec.config.compoundSlots[id as BaseCompoundSlot]);
    v.wheels.forEach((w, k) => Object.assign(w.brakeDisc, discs[k]));
    this.readWindows(v);
    if (heat === 'lap') this.warmTyres(false);
    else if (this.heldHeat) this.holdHeat();
    this.applyConditions(v);
    this.refresh();
  }

  // The fitted compound's working windows and optimum pressures, for the HUD.
  private readWindows(v: VehiclePhysics) {
    for (const axle of [0, 1] as const) {
      const o = v.tyreOptimum(axle);
      this.tyres.windowC[axle] = [o.tempC[0], o.tempC[1]]; this.tyres.optimalPsi[axle] = o.psi;
    }
  }

  get wearing() { return this.conditions.wearScale > 0; }

  setConditions(c: Readonly<Conditions>) {
    this.conditions = c;
    this.plan = null;
    this.applyConditions(this.vehicle);
    if (this.heldHeat) { this.holdHeat(); if (this.placed) this.refresh(); }
  }

  // The conditions as the engine takes them: its wear scale (times the compound's rate where the car's data has no
  // wear of its own: LcSpec.compoundWear), the water film on the road and how wet that makes it act, the air and track
  // temperatures, and the hybrid's mode (RAC while it may deploy and the player has it on, else the spec's mode
  // without deployment: ersOff). The time trial's tyres, water and temperatures are what build() always gave the engine.
  private applyConditions(v: VehiclePhysics) {
    const c = this.conditions, mm = waterMm(c.wetness), off = this.spec.ersOff;
    v.realism.tyreWearScale = c.wearScale * (this.spec.compoundWear[this.compound.id] ?? 1);
    v.waterMm = mm; v.wetness = wetnessFromWater(mm);
    v.ambientC = c.airC; v.trackTempC = c.trackC;
    if (off) v.setPerformanceMode(c.ers && this.ersOn ? 'RAC' : off);
  }

  // The autopilot's plan (Vehicle.gripPlan): the fitted compound's peak grip over the soft's, the grip left at the
  // mean wear (the compound's own wear curve, else the engine's generic one) and the engine's water factor at the
  // speed (film, a slick's boundary loss, aquaplaning past what the tread clears), less WET_PLAN_MARGIN. Wear and
  // wetness go in steps of 0.02, so over a race the plan (and the profile built from it) changes a few dozen times.
  gripPlan(): GripPlan | null {
    const W = this.vehicle.wheels, wq = Math.round(12.5 * (W[0].wear + W[1].wear + W[2].wear + W[3].wear)) / 50;
    const wetQ = Math.round(this.conditions.wetness * 50) / 50, key = `${this.compound.id}:${wq}:${wetQ}`;
    if (this.compound === this.compounds[0] && wq === 0 && wetQ === 0) return null;
    if (this.plan?.key === key) return this.plan;
    const cfg = this.spec.config, base = this.tyreData[0].modelData.Dy0 / compoundData(cfg, cfg.compoundSlots.soft).modelData.Dy0;
    const wearG = Math.min(...this.runtimes.map((rt) => rt.wearCurve ? rt.wearCurve.evaluate(wq * rt.wearOutKm) : wearGripMultiplier(wq)));
    const traits = this.tyreData[0].wetTraits ?? SLICK_TRAITS, mm = waterMm(wetQ);
    const margin = 1 - WET_PLAN_MARGIN * wetnessFromWater(mm);
    this.plan = { key, at: (v) => base * wearG * margin * wetGripFactor(traits, mm, v, 1, wq) };
    return this.plan;
  }

  // Testing: without barriers, as a session whose Rapier walls were removed.
  setBarriers(on: boolean) {
    this.barriers = on;
    this.vehicle.setWalls(on ? trackWalls(this.track) : undefined);
  }

  destroy() {
    this.scene.remove(this.mesh.root);
    this.mesh.dispose();
  }

  // At (s, lat), facing the racing direction (or `heading` rad left of it), at rest or rolling at `speed` (the
  // engine's rolling start: settled with the aero load on the springs, in the gear for the speed, turbo spooled). The
  // first placement of a new car (wherever it is: the RL environment's random starts) is a spawn, and so is placing
  // it where it was first placed (the start spot: the session puts it there to start and on every restart): a fresh
  // car as from the garage, whose settle at the start spot the engine has usually done before (its settle memo).
  // Anywhere else (the tests) the same car is put back, with its fuel, battery and lap energy, on fresh tyres and
  // brakes. Either way the tyres are as on a lap (warmTyres), not out of the blankets. At rest that settle is new
  // every time, so it is the engine's rolling one at 1 mm/s: a third of the cost, because it skips the 1.2 s on the
  // brakes that winds the tyres up against a slope, and our ground is flat.
  // `fresh` makes any placement a spawn (the time trial's lead-in, before the start spot), without making it the
  // first-placement spot.
  placeAt(s: number, lat = 0, speed = 0, heading = 0, fresh = false) {
    const tr = this.track, p = pointAt(tr, s, lat);
    let spawn = !this.placed;
    // While wear is on the tyres are part of the race: a placement (a restart, a stuck car put back) keeps them as they
    // are, wear and heat, into the rebuilt engine too. Only a new car's first placement fits them fresh.
    const keep = this.placed && this.conditions.wearScale > 0;
    if (this.spawnS === undefined && !fresh) this.spawnS = s;
    if (this.placed && (fresh || (s === this.spawnS && lat === 0))) {
      const old = this.vehicle;
      this.build();
      if (keep) old.wheels.forEach((w, k) => copyTyre(w, this.vehicle.wheels[k]));
      spawn = true;
    }
    this.placed = true;
    if (this.groundFor !== this.forceSurface) { this.vehicle.setGround(trackGround(tr, this.forceSurface)); this.groundFor = this.forceSurface; }
    if (!keep) this.warmTyres();
    this.vehicle.reset(p.x, p.z, Math.atan2(tr.TX[p.i], tr.TZ[p.i]) + heading, speed > 0 ? speed : spawn ? 0 : 1e-3, true);
    if (this.heldHeat) this.holdHeat();     // the settle has moved the heat
    this.driver.reset();
    this.revTimer = 0; this.shiftBusy = 0; this.neutral = false; this.flapAsked = false; this.tipped = 0; this.ticks = 0; this.progressI = -1;
    this.flapPos = this.flapPrev = 0;
    this.throttle = this.brake = 0; this.tcActive = this.absActive = false;
    this.readState();
    this.proj.i = -1;
    locate(tr, this.pos.x, this.pos.z, -1, this.proj);
    this.refresh();
    this.prevPos.copy(this.pos); this.prevQuat.copy(this.quat);
  }

  // Vehicle.freshStart: the battery (full, nothing deployed or harvested this lap: the lead-in runs with the hybrid
  // on) and the tyres and brakes a placement at the start spot gives (warmTyres; kept while wear is on), the body left
  // moving as it is.
  freshStart() {
    const v = this.vehicle;
    v.ersEnergyJ = v.config.ers.ERS_MAX_CHARGE; v.lapDeployJ = v.lapHarvestJ = 0;
    if (this.wearing) return;
    this.warmTyres();
    this.refresh();
  }

  // A car-to-car contact: the engine's body state is public, so it is written straight in (its next step starts from
  // it; the barrier sweep runs from the last step's position, so a shove through a wall is still caught).
  applyContact(d: ContactDelta) {
    const v = this.vehicle;
    v.position.x += d.dx; v.position.z += d.dz;
    v.velocity.x += d.dvx; v.velocity.z += d.dvz;
    v.angularVelocity.y += d.dyaw;           // world-frame, as ours
    this.readState();
  }

  readState() {
    const v = this.vehicle;
    if (!v.stateIsSane()) return;           // blown up: keep the last good state for timing, camera and the reset
    this.pos.copy(v.position); this.quat.copy(v.quaternion);
    this.vel.copy(v.velocity); this.angv.copy(v.angularVelocity);
    this.up.set(0, 1, 0).applyQuaternion(this.quat);     // the engine's body axes are ours: x left, y up, z forward
    this.fwd.set(0, 0, 1).applyQuaternion(this.quat);
    this.left.set(1, 0, 0).applyQuaternion(this.quat);
    this.speedF = this.vel.dot(this.fwd);
  }

  step(dt: number, input: DriveInput) {
    const v = this.vehicle, tr = this.track;
    this.readState();
    if (!v.stateIsSane()) { this.tipped = Infinity; return; }   // blown up: needsReset puts it back on track
    locate(tr, this.pos.x, this.pos.z, this.proj.i, this.proj);
    const vF = this.speedF;
    this.tipped = this.up.y < 0.3 && this.vel.length() < 2 ? this.tipped + dt : 0;
    if (this.groundFor !== this.forceSurface) { v.setGround(trackGround(tr, this.forceSurface)); this.groundFor = this.forceSurface; }

    // --- gearbox, as Car's: one engine paddle (+1 up, -1 down) at most this tick. The engine's automatic box never
    // enters or leaves reverse (its -1), so that is done with the paddles in either mode. The engine's box is R, N, 1..
    // (its own neutral, 0, between first and reverse, which it leaves for first on the throttle): reverse is two
    // paddles down from first, a tick apart. Ours backs up on the brake:
    // held at a standstill it selects reverse, and the throttle near a standstill selects first again. The manual
    // box goes in and out of reverse only by the shifts.
    const autoBox = !this.manual || !!input.autoGears, g = v.gear, top = this.spec.config.gearbox.ratios.length;
    v.autoShift = autoBox;
    if (autoBox) this.neutral = false;      // the automatic box has no neutral
    // Manual shifts wait for the one under way: the engine keeps a single paddle press while it shifts, so presses
    // sent meanwhile would replace each other (three quick presses gave two gears).
    this.shiftBusy = Math.max(0, this.shiftBusy - dt);
    let shift = 0;
    if (this.neutral) {
      // Neutral is the clutch held open (below) with the engine's box in a forward gear: first out of reverse, and
      // up through the gears while the road speed would over-rev the one it is in, so that leaving neutral fits.
      this.revTimer = 0;
      if (this.pendingShift >= 0 && this.shiftBusy <= 0 && (g <= 0 || (g < top && this.overRevs(g)))) shift = 1;   // (not on the way down to reverse)
    } else if (!autoBox) this.revTimer = 0;
    else if (g === -1) {
      if (input.throttle > 0.1 && vF > -1) shift = 1;
      this.revTimer = 0;
    } else if (Math.abs(vF) < 0.6 && input.brake > 0.5 && input.throttle < 0.05) {
      this.revTimer += dt;
      if (this.revTimer > 0.35) shift = -1;   // down a gear a tick until reverse (a shift under way queues the next)
    } else this.revTimer = 0;
    if (!autoBox && this.pendingShift !== 0 && shift === 0 && this.shiftBusy <= 0) {
      // One press: reverse, neutral, first... A press in neutral is held while the box is still finding its gear.
      const dir = Math.sign(this.pendingShift);
      let held = false;
      if (this.neutral) {
        if (dir > 0) { if (g >= 1 && !this.overRevs(g)) this.neutral = false; else held = true; }
        else if (Math.abs(vF) < 1) { if (g === -1) this.neutral = false; else { shift = -1; held = true; } }   // reverse, only at a standstill
      } else if (dir > 0) {
        if (g === -1) { this.neutral = true; shift = 1; }
        else if (g < top) shift = 1;
      } else if (g > 1) {
        if (this.overRevs(g - 1)) this.shiftDenied = true; else shift = -1;
      } else if (g === 1) this.neutral = true;   // at any speed
      if (!held) this.pendingShift -= dir;
    }
    if (autoBox) this.pendingShift = 0;
    if (shift !== 0) { const gb = this.spec.config.gearbox; this.shiftBusy = shift < 0 ? gb.downshiftTimeS ?? gb.shiftTimeS : gb.shiftTimeS; }
    // In reverse the throttle drives backwards and the brake brakes, as in gear (the engine's own reverse), except in
    // the automatic box's reverse, which the brake selected: there the brake pedal drives backwards and the throttle
    // brakes. The pedals swap only while the engine is in reverse: on the way in (the downshift from first can take
    // 0.1 s) the brake stays the brake, and on the way out the throttle waits for first gear instead of driving
    // backwards.
    let inp = input;
    if (g === -1 && autoBox) {
      inp = Object.assign(this.swapped, input);
      inp.throttle = shift > 0 ? 0 : input.brake; inp.brake = shift > 0 ? 0 : input.throttle;
    }

    // --- the engine's fixed steps owed this tick, counted in whole units so they never drift (dt is 1/120 s)
    const tickHz = Math.round(1 / dt), stepHz = Math.round(1 / H);
    this.ticks += stepHz;
    const n = Math.floor(this.ticks / tickHz);
    this.ticks -= n * tickHz;
    this.driver.frame(dt, inp, this.tc);
    const out = this.inp;
    let tcOn = false, absOn = false;
    for (let k = 0; k < n; k++) {
      this.driver.inputs(H, out);
      out.shiftUp = k === 0 && shift > 0;
      out.shiftDown = k === 0 && shift < 0;
      if (this.neutral) out.clutch = 1; else if (out.clutch !== undefined) out.clutch = undefined;
      this.antiStall(out);
      // Their autopilot's flap rule, so the flaps work themselves: ask whenever they may open and the foot is down.
      // The engine acts on the request's rising edge and refuses it while the brake is touched, so the request is
      // dropped every other step and made again: held, one refusal kept the flaps shut for the rest of the straight.
      out.drs = this.flapAsked = !this.flapAsked && this.spec.straightMode && v.telemetry.drsAvailable && !v.drsOpen && out.throttle > 0.95;
      v.step(H, out);
      if (this.heldHeat) this.holdHeat();
      this.driver.afterStep(H);
      tcOn ||= this.driver.tcActive; absOn ||= this.driver.absActive;
    }
    this.tcActive = tcOn; this.absActive = absOn;
    if (!v.stateIsSane()) this.tipped = Infinity;   // blown up within this tick: reset before anything renders it
    this.throttle = out.throttle; this.brake = out.brake;
    this.flapPrev = this.flapPos; this.flapPos = easeFlaps(this.flapPos, v.drsOpen, dt);
    this.refresh();
  }

  // What the engine's auto-clutch leaves out, before each engine step. It closes the clutch whenever the driven
  // wheels turn faster than its lock speed in either direction, so a car spun round and rolling backwards in a forward
  // gear (or forwards in reverse) had its engine dragged down through zero, and an engine at 0 rpm never runs again:
  // the GT3's makes no power there (the F1's power curve starts at 1000 rpm, so it picked itself up). The throttle
  // then did nothing. With the wheels turning against the gear the clutch bites only as far as the engine's revs
  // allow (the engine side of its bite window), so it slips, the engine runs on above its bite speed and the
  // throttle slows the car and pulls it away. An engine stopped anyway is started again at its idle.
  private antiStall(out: VehicleInputs) {
    const v = this.vehicle, cfg = v.config, gb = cfg.gearbox, cl = cfg.clutch, idle = cfg.engine.idleRpm;
    if (v.rpm < STALL_SHARE * idle) v.engineOmega = idle * Math.PI / 30;
    if (v.gear === 0) return;
    const ratio = v.gear > 0 ? gb.ratios[v.gear - 1] : -gb.reverse, [dl, dr] = v.drivenWheels;
    if ((v.wheels[dl].omega + v.wheels[dr].omega) * ratio >= 0) return;
    const t = Math.min(1, Math.max(0, (v.rpm - cl.biteRpm) / (cl.lockRpm - cl.biteRpm))), bite = t * t * (3 - 2 * t);
    if (bite < 1) out.clutch = Math.max(out.clutch ?? 0, 1 - bite);
  }

  // Whether a downshift into gear `to` would be refused: the engine's own test (requestShift), road rpm over the
  // redline plus the box's margin, so shiftDenied is set without waiting a tick to see the gear stay.
  private overRevs(to: number) {
    const v = this.vehicle, gb = this.spec.config.gearbox, [dl, dr] = v.drivenWheels;
    const r = Math.max(0.2, 0.5 * (v.wheels[dl].rollingRadius + v.wheels[dr].rollingRadius) || 0.35);
    const roadRpm = (Math.abs(this.speedF) / r) * gb.ratios[to - 1] * gb.finalDrive * 60 / (2 * Math.PI);
    return roadRpm > gb.gears.redline_rpm + (gb.downshift?.overRevRpm ?? -200);
  }

  // Instruments: the 2026 F1's battery and flaps (the GT3 has neither; its engine keeps a 1 J store for the maths).
  get battery() { const v = this.vehicle, max = v.config.ers.ERS_MAX_CHARGE; return max > 1000 ? v.ersEnergyJ / max : undefined; }
  get flapsOpen() { return this.spec.straightMode ? this.vehicle.drsOpen : undefined; }
  // The hybrid (Vehicle.ersDeploy / ersAllowed): the player's switch, kept on the car, so a rebuilt engine (a restart)
  // starts in it too; it deploys only while the conditions allow it as well (applyConditions).
  get ersDeploy() { return this.spec.ersOff ? this.ersOn : undefined; }
  get ersAllowed() { return this.spec.ersOff ? this.conditions.ers : undefined; }
  setErsDeploy(on: boolean) {
    if (!this.spec.ersOff) return;
    this.ersOn = on;
    this.applyConditions(this.vehicle);
  }

  // Our view of the engine's driver-facing and wheel state after a tick.
  private refresh() {
    const v = this.vehicle, tr = this.track, W = v.wheels;
    this.gear = this.neutral ? 0 : v.gear;   // the engine's numbers are ours: -1 reverse, 1.. forward
    this.rpm = v.rpm;
    this.steer = 0.5 * (W[0].steerRad + W[1].steerRad);
    for (let k = 0; k < 4; k++) {
      const w = this.wheels[k], e = W[k], hp = e.hardpointWorld;
      w.grounded = e.grounded;
      w.contact.set(hp.x, e.ground.height, hp.z);
      w.out = wheelGround(tr, hp.x, hp.z, this.proj.i, w.proj, w.sres);
      w.surf = this.forceSurface ?? w.sres.surf;
      w.slip = e.grounded ? Math.min(SLIP_MAX, peakSlip(e, this.longMult[k < 2 ? 0 : 1])) : 0;
      const t = this.tyres.wheels[k];
      t.coreC = e.coreTempC; t.surfaceC = e.surfaceTempC; t.pressurePsi = e.pressurePsi; t.brakeC = e.brakeDisc.surfaceTempC;
      t.bandsC[0] = e.bandTempsC[0]; t.bandsC[1] = e.bandTempsC[1]; t.bandsC[2] = e.bandTempsC[2];
      this.tyreWear[k] = e.wear;
      t.wear = this.conditions.wearScale > 0 || e.wear > 0 ? e.wear : undefined;   // wear off and none yet: no number that never moves
    }
  }

  render(alpha: number) {
    const m = this.mesh, W = this.vehicle.wheels;
    m.root.position.lerpVectors(this.prevPos, this.pos, alpha);
    m.root.quaternion.slerpQuaternions(this.prevQuat, this.quat, alpha);
    for (let k = 0; k < 4; k++) {
      const e = W[k], wm = m.wheels[k];
      // the hub sits staticHubDist below the hardpoint at rest, less the suspension's compression
      wm.pivot.position.set(e.hardpoint.x, e.hardpoint.y - (e.staticHubDist - e.compression), e.hardpoint.z);
      wm.pivot.rotation.y = e.steerRad;
      wm.spinner.rotation.x = e.rotationRad;
    }
    poseCockpit(m.cockpit, this.steer);
    poseFlaps(m, this.flapPrev + (this.flapPos - this.flapPrev) * alpha);
    m.brakeLight.material.emissiveIntensity = this.brake > 0.1 ? 3 : 0.4;
  }
}
