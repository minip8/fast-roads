import type { EngineVoice } from './audioGraph';
import { CAR_LIST, type CarEntry, type CarId } from './carList';
import { buildCarMesh, buildGt3Mesh, type CarMesh, type CarModelDef, LC_F1_MODEL, LC_GT3_MODEL, type Paint } from './carMeshes';
import type { EngineDriverFactory } from './lc/engineDriver';
import { f1Driver, gt3Driver } from './lc/driver';
import type { CompoundId } from './conditions';
import { compoundData, deriveRainCompound, type CarPhysicsConfig, type PerformanceModeName } from './lc/vendor/sim/f12026-car/F12026CarConfig';
import { LC25_CAR_CONFIG } from './lc/vendor/sim/f12025-car/Lc25Config';
import { LC26_TUNED_CONFIG } from './lc/vendor/sim/f12026-car/Lc26Tune';
import { LC26_TYRES } from './lc/vendor/sim/lc26-data';
import { AMG_GT3_CONFIG } from './lc/vendor/sim/gt3/AmgGt3Config';

// What the car can do on level ground at a speed (m/s), in g: cornering and braking, warm tyres. LibreCorsa's
// measurements on this engine (their src/lib/sim/ai/ggv.ts, commit 0c8c1a1d, AGPL-3.0-or-later).
interface GripLimits { speeds: readonly number[]; lat: readonly number[]; brake: readonly number[] }
const LIMIT_SPEEDS = [15, 25, 35, 45, 55, 65, 75, 85];

// What the rest of the game reads from a car's spec, the menu and best times, the body
// for the meshes and autopilot, the engine for the HUD and sound, the cameras, and what the autopilot plans with.
export interface CarInfo extends CarEntry {
  hint?: string;
  mesh: (spec: CarInfo) => CarMesh;
  mass: number;
  comHeight: number; wheelRadius: number; trackHalf: number;
  zFront: number; zRear: number;            // axle positions relative to the centre of mass (m)
  // aero and grip (the autopilot's speed plan)
  ClA: number; rho: number;
  gripFront: number; gripRear: number;
  redline: number; idle: number;
  shiftPoint: number; shiftLightsFrom: number;
  sound: EngineVoice;
  limits: GripLimits;                       // the AI drivers' plan (raceLine.ts)
  autoGrip: number; autoLong: number;
  autoUndersteer: number;                   // extra lock the autopilot adds per m/s2 of cornering (rad), for a car that understeers
  // race weekends (multiplayer): s stationary for a set of tyres at a pit stop, and the wear scale that makes one
  // of the room's tyre-wear steps wear this car's tyres about as fast in laps as the F1's (raceWear.ts)
  race: { pitSecs: number; wearScale: number };
  tyreW: [front: number, rear: number];
  cam: { up: number; back: number; down: number };
}

// A car on LibreCorsa's engine: its car data, as theirs, and what our adapter (LcCar) adds around it. The CarInfo
// geometry is read from the car data (lcBody).
export interface LcSpec extends CarInfo {
  config: CarPhysicsConfig;                 // LibreCorsa's car (each car built gets its own copy)
  driver: EngineDriverFactory;
  fuelKg: number;                           // on board at the start (their garage default); never burnt
  turbo: boolean;
  straightMode: boolean;
  warmTyres: { front: TyreHeat; rear: TyreHeat };
  // Multiplier on the engine's wear rate per compound (absent: 1), for a car whose compounds have no wear data of
  // their own in the engine (the F1's: see F1_COMPOUND_WEAR).
  compoundWear: Partial<Record<CompoundId, number>>;
  // The engine's performance mode with the MGU-K's deployment switched off (Vehicle.ersDeploy), for a
  // hybrid the player controls; deployment on is RAC. Absent: no hybrid to control.
  ersOff?: PerformanceModeName;
}
interface TyreHeat { surface: Band3; bulk: Band3; core: Band3; gas: number; rim: number }
type Band3 = [inner: number, middle: number, outer: number];

export type { CarId };

// The F1 2025's own engine: a 90 degree turbo V6 on three crankpins, which fires unevenly (90 and 150 degrees apart).
// That puts strong lines at 1.5, 4.5 and 7.5 times the crank speed beside the firing note's: the real cars' growl.
// By choice the note climbs faster than the engine and fires more evenly as it does: the car spends a lap between
// 10,000 and 12,000 rpm, where the true note hardly moves.
const F1_V6_VOICE: EngineVoice = {
  firingDiv: 20, stretch: [5000, 0.55],
  harmonics: [0.6, 1, 0.8, 0.15, 0.5, 0.35, 0.15, 0.25, 0.15, 0.1, 0.1],
  orders: [[0.5, 0.08], [1, 0.1], [2, 0.08], [2.5, 0.1], [3.5, 0.08]],
  detune: 0, level: 0.2, coast: 0.42, bright: [3, 8], body: [1500, 0.8, 0, 3], weight: [220, 2], rough: 0.12, squealHz: 950, blip: 0.8,
  loops: {
    firing: [0, 1, 0, 1, 0, 1], angles: [0, 90, 240, 330, 480, 570], anglesHigh: [0, 110, 240, 350, 480, 590],
    rpms: [3000, 4000, 5300, 7000, 9100, 11700, 14600, 18000, 22000],
    pipes: [0.5, 0.58], exitGap: 0, body: [1500, 0.8, 0, 4],
    level: 2.6, rough: 0.06, crackle: 0.4, whine: [40, 0.006], turbo: [3200, 7200, 0.008], shiftCrack: 0.5,
    shape: {
      pulse: [0.35, 1], rise: [0.3e-3, 0.08e-3], decay: [0.22, 0.3], jitter: [0.3, 0.14], noise: [0.15, 0.22],
      bright: [1700, 10000], drive: [0.6, 1.8], reflect: [0.4, 0.45], bankGain: 0.85, radiateHz: 1200, spread: [0.4, 4],
      oversample: 2, phases: 0.3,
    },
  },
};
// The F1 2026 is voiced, by choice, as a V8-era F1 (the 2.4 l flat-plane V8s of 2006-2013, screaming to 18,000 rpm);
// its engine physics stay the 2026 car's.
const F1_VOICE: EngineVoice = {
  firingDiv: 15, pitch: 1.44,
  harmonics: [0.28, 1, 0.26, 0.47, 0.44, 0.21, 0.4, 0.12, 0.2, 0.1, 0.15, 0.09, 0.1, 0.07, 0.06, 0.06],
  orders: [],
  detune: 0, level: 0.2, coast: 0.5, bright: [2.7, 7.7], body: [4700, 0.8, -5.5, 0], weight: [800, -2.5], rough: 0.03, squealHz: 950,
  loops: {
    firing: [0, 1, 0, 1, 0, 1, 0, 1],
    rpms: [5200, 6400, 7800, 9300, 10800, 12400, 14100, 16000, 18000],
    pipes: [0.16, 0.17], exitGap: 0.04, body: [2600, 1.2, 0, 3],
    level: 2.3, rough: 0.03, crackle: 0.1, whine: [40, 0.01],
    shape: {
      pulse: [0.35, 1], rise: [0.12e-3, 0.05e-3], decay: [0.2, 0.28], jitter: [0.12, 0.03], noise: [0.06, 0.05],
      bright: [2500, 9000], drive: [0.4, 1.3], reflect: [0.35, 0.4], bankGain: 0.85, radiateHz: 1100, spread: [0.06, 0.8],
      oversample: 2, phases: 0.28,
    },
  },
};
const GT3_VOICE: EngineVoice = {
  firingDiv: 15,
  harmonics: [0.7, 1, 0.45, 0.45, 0.25, 0.25, 0.12, 0.12, 0.06, 0.06, 0.04, 0.03],
  orders: [[0.5, 0.15], [1, 0.25], [1.5, 0.45], [2.5, 0.45], [3.5, 0.2]],
  detune: 7, level: 0.2, coast: 0.5, bright: [2.7, 6], body: [140, 0.9, 3, 5], weight: [180, 4], rough: 0.16, squealHz: 850,
  loops: {
    firing: [0, 1, 0, 1, 1, 0, 1, 0],
    rpms: [2000, 2800, 3900, 5300, 7000, 8400],
    pipes: [1.15, 1.22], exitGap: 0.15, body: [130, 0.8, 8, 5],
    level: 3.5, rough: 0.08, crackle: 0.5, whine: [38, 0.01],
  },
};

// The body numbers of a LibreCorsa car from its data, for our meshes and autopilot: mass with its fuel, centre of
// mass height, axles from the wheelbase and weight split, the mean of the two axles' track and soft tyre radius.
function lcBody(config: CarPhysicsConfig, fuelKg: number) {
  const ch = config.chassis, t = compoundData(config, config.compoundSlots.soft);
  return {
    mass: ch.totalMassKg + fuelKg, comHeight: ch.cgHeight,
    zFront: ch.wheelbase * (1 - ch.frontWeightFraction), zRear: -ch.wheelbase * ch.frontWeightFraction,
    trackHalf: (ch.trackWidthFront + ch.trackWidthRear) / 4, wheelRadius: (t.front.radius + t.rear.radius) / 2,
    tyreW: [t.front.width, t.rear.width] as [number, number],
  };
}
// The F1's rain tyres. LibreCorsa builds them from the medium with a third-party temperature curve (CC BY-NC-SA) that
// is not vendored (src/lc/vendor/README.md, edit 4); on the placeholder left in its place the intermediate and wet
// would grip the same at any temperature, cold or overheated. They are built here instead as the engine builds the
// GT3's: deriveRainCompound without that pack, so they take the engine's generic rain-tyre traits (WET_TYRE_TRAITS)
// and the medium's own temperature curve moved down to the rain tyre's window (70-95 deg C intermediate, 58-83 wet).
function withGenericRainTyres(cfg: CarPhysicsConfig): CarPhysicsConfig {
  const slots = cfg.compoundSlots, medium = compoundData(cfg, slots.medium);
  return {
    ...cfg,
    tyreCompounds: {
      ...cfg.tyreCompounds,
      [slots.intermediate]: deriveRainCompound(medium, 'intermediate', slots.intermediate, 'Intermediate'),
      [slots.wet]: deriveRainCompound(medium, 'wet', slots.wet, 'Full Wet'),
    },
  };
}
// ERS deployment off: RAC as it is (its harvest under braking and on the lift, its store floor), with the MGU-K
// deploying nothing (deployFraction 0: no deploy and no turbo-lag fill), in the LIC slot, which the game never uses.
function withErsOffMode(cfg: CarPhysicsConfig): CarPhysicsConfig {
  const rac = cfg.performanceModes.RAC;
  return { ...cfg, performanceModes: { ...cfg.performanceModes, LIC: { ...rac, performance_mode_name: 'LIC', deployFraction: 0 } } };
}
const LC26_CONFIG = withErsOffMode(withGenericRainTyres(LC26_TUNED_CONFIG));
const LC25_CONFIG = withErsOffMode(withGenericRainTyres(LC25_CAR_CONFIG));

// The F1's compounds have no wear data in the engine (VehiclePhysics wears them all at its one generic rate), but
// LibreCorsa's LC26 data gives each a wear rate (lc26-data.ts wearPerJ: the medium 0.65 and the hard 0.45 of the
// soft's; its rain tyres the medium's).
const wearPerJ = (c: 'soft' | 'medium' | 'hard') => LC26_TYRES[c].front.wearPerJ;
const F1_COMPOUND_WEAR: Partial<Record<CompoundId, number>> = {
  soft: wearPerJ('soft') / wearPerJ('medium'), hard: wearPerJ('hard') / wearPerJ('medium'),
};

const LC_GT3_PAINT: Paint = { body: 0xc3c7cc, accent: 0x00a19b, stripe: 0x00a19b };   // silver, teal (the built body, until its model loads)
const LC_F1_PAINT: Paint = { body: 0x1b2a4e, accent: 0xe8112d, stripe: 0xf5f5f5 };   // navy, red (the built body, until its model loads; the model is painted the same)
const LC25_PAINT: Paint = { body: 0xc8102e, accent: 0x18181b, stripe: 0xf5f5f5 };
// The F1 2025 rides on the F1 2026's model in its own livery, fitted to its longer wheelbase and wider track (the file
// was made for the F1 2026's axles); only the rear wing's flaps move (its DRS: the front wing's stay shut).
const LC25_MODEL: CarModelDef = {
  ...LC_F1_MODEL, madeFor: lcBody(LC26_CONFIG, 35), flaps: ['flap_R1', 'flap_R2'],
  driver: { ...LC_F1_MODEL.driver, suit: LC25_PAINT.body },
};

export const CARS: Record<CarId, LcSpec> = {
  // LibreCorsa's 2026 F1 car (the LC26, tuned) on their engine: 768 kg, a hybrid and flaps that open on every
  // straight.
  lcf1: {
    ...CAR_LIST.lcf1, mesh: (spec) => buildCarMesh(spec, LC_F1_PAINT, LC_F1_MODEL),
    hint: 'LibreCorsa physics: flaps work themselves · hybrid power in race weekends only · ABS always on · keep TC on unless you like spinning',
    config: LC26_CONFIG, driver: f1Driver, fuelKg: 35, turbo: true, straightMode: true, compoundWear: F1_COMPOUND_WEAR, ersOff: 'LIC',
    // The autopilot's tyres passing the start spot after seven laps (Melbourne, Silverstone, Monza averaged): carcass
    // 95 deg C front, 106 rear, in the 95-110 window, the tread 62-75; the rears' gas and rims hot from the brakes
    warmTyres: {
      front: { surface: [75, 70, 62.5], bulk: [102, 90, 76], core: [106, 95.5, 83.5], gas: 103, rim: 113.5 },
      rear: { surface: [74.5, 72.5, 70], bulk: [98, 94, 88], core: [110.5, 107, 101.5], gas: 149, rim: 225 },
    },
    ...lcBody(LC26_CONFIG, 35),
    rho: 1.225,
    ClA: 5.0,                                 // measured on the engine, flaps shut: 2.75 N per (m/s)^2 at 108 km/h, 3.19 from 180
    gripFront: 1.63 / 1.65, gripRear: 1.63 / 1.65,   // their autopilot's cornering mu 1.63 (Lc26Sim)
    limits: { speeds: LIMIT_SPEEDS, lat: [1.799, 2.11, 2.456, 2.931, 3.482, 4.069, 4.676, 5.118], brake: [2.027, 2.201, 2.482, 2.941, 3.318, 3.755, 4.252, 4.645] },
    autoGrip: 0.85, autoLong: 1.2,            // 0.85 of their envelope's 1.6 g low-speed braking
    autoUndersteer: 0,
    redline: 12500, idle: 4000, shiftPoint: 12200, shiftLightsFrom: 10800,
    sound: F1_VOICE,
    race: { pitSecs: 2.5, wearScale: 1 },     // a front-running crew's four tyres; the wear the steps are set for
    cam: { up: 0.98, back: 0.3, down: 1.1 },
  },
  // LibreCorsa's 2025 ground-effect F1 car (LC25 Prototype) on their engine: 800 kg, 608 kW ICE + 120 kW MGU-K + 75
  // kW MGU-H, rear-wing DRS on straights.
  lc25: {
    ...CAR_LIST.lc25, mesh: (spec) => buildCarMesh(spec, LC25_PAINT, LC25_MODEL),
    hint: 'LibreCorsa physics: DRS works itself on straights · hybrid power in race weekends only · ABS always on · keep TC on unless you like spinning',
    config: LC25_CONFIG, driver: f1Driver, fuelKg: 35, turbo: true, straightMode: true, compoundWear: {}, ersOff: 'LIC',
    // The autopilot's tyres passing the start spot after seven laps (Melbourne, Silverstone, Monza averaged): carcass
    // 105 deg C front, 104 rear, just above the 82-102 window, the tread 66.5-85
    warmTyres: {
      front: { surface: [85, 78, 66.5], bulk: [115.5, 100.5, 82.5], core: [118, 106, 91.5], gas: 117.5, rim: 133.5 },
      rear: { surface: [83, 77, 67.5], bulk: [110, 98, 82.5], core: [115, 105, 92.5], gas: 124.5, rim: 160.5 },
    },
    ...lcBody(LC25_CONFIG, 35),
    rho: 1.225,
    ClA: 5.8,
    gripFront: 1.68 / 1.65, gripRear: 1.68 / 1.65,
    limits: { speeds: LIMIT_SPEEDS, lat: [1.83, 2.18, 2.58, 3.11, 3.74, 4.42, 5.13, 5.64], brake: [2.08, 2.28, 2.6, 3.05, 3.61, 4.1, 4.6, 5.08] },
    autoGrip: 0.85, autoLong: 1.2,
    autoUndersteer: 0,
    redline: 13000, idle: 4000, shiftPoint: 11950, shiftLightsFrom: 10500,
    sound: F1_V6_VOICE,
    race: { pitSecs: 2.5, wearScale: 0.65 },
    cam: { up: 0.98, back: 0.3, down: 1.1 },
  },
  // LibreCorsa's Mercedes-AMG GT3 on their engine (src/lc/vendor).
  lcgt3: {
    ...CAR_LIST.lcgt3, mesh: (spec) => buildGt3Mesh(spec, LC_GT3_PAINT, LC_GT3_MODEL),
    hint: 'LibreCorsa physics: tyre heat and pressure change the grip · ABS always on · with TC off the throttle steers it',
    config: AMG_GT3_CONFIG, driver: gt3Driver, fuelKg: 50, turbo: false, straightMode: false,
    compoundWear: {},                         // each compound has its own wear curve in the car's data
    // As the F1's: carcass 80 front, 82 rear, in the 70-85 window, the inner shoulders hottest
    warmTyres: {
      front: { surface: [71.5, 66, 57.5], bulk: [90.5, 79.5, 67], core: [89.5, 80.5, 70.5], gas: 80.5, rim: 81 },
      rear: { surface: [78.5, 71, 60.5], bulk: [97, 84, 70], core: [93, 82.5, 71.5], gas: 74, rim: 62 },
    },
    ...lcBody(AMG_GT3_CONFIG, 50),
    rho: 1.225,
    ClA: 2.5,                                 // measured on the engine: 1.53 N per (m/s)^2 of downforce at 108-252 km/h
    // Their autopilot's cornering mu 1.52 (AmgGt3Sim since the endurance trim), over our asphalt's 1.65 that the plan
    // multiplies by
    gripFront: 1.52 / 1.65, gripRear: 1.52 / 1.65,
    limits: { speeds: LIMIT_SPEEDS, lat: [1.63, 1.711, 1.803, 1.937, 2.083, 2.247, 2.408, 2.487], brake: [1.68, 1.757, 1.86, 1.985, 2.129, 2.266, 2.337, 2.411] },
    autoGrip: 0.85, autoLong: 1.2,            // 0.85 of their envelope's 1.7 g low-speed braking, as their plan takes it
    autoUndersteer: 0.0027,                   // the 1.54 deg/g their reference manoeuvre measures on this engine
    redline: 7450, idle: 2100, shiftPoint: 7250, shiftLightsFrom: 5850,
    sound: GT3_VOICE,
    // a sprint-race tyre change with GT rules' small crew (two wheel guns); its tyres last about 4.1 times the F1's
    // laps at Melbourne (soft 170 / 43, medium 263 / 64, hard 385 / 90 at scale 1)
    race: { pitSecs: 8, wearScale: 4.1 },
    cam: { up: 0.58, back: -0.8, down: 0.3 },
  },
};
