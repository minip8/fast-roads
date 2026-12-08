import type { EngineVoice } from './audioGraph';
import { buildCarMesh, buildDriftMesh, buildGt3Mesh, type CarMesh, type CarModelDef, LC_F1_MODEL, LC_GT3_MODEL, type Paint } from './carMeshes';
import type { EngineDriverFactory } from './lc/engineDriver';
import { f1Driver, gt3Driver } from './lc/driver';
import type { CompoundId } from './conditions';
import { compoundData, deriveRainCompound, type CarPhysicsConfig, type PerformanceModeName } from './lc/vendor/sim/f12026-car/F12026CarConfig';
import { LC25_CAR_CONFIG } from './lc/vendor/sim/f12025-car/Lc25Config';
import { LC26_TUNED_CONFIG } from './lc/vendor/sim/f12026-car/Lc26Tune';
import { LC26_TYRES } from './lc/vendor/sim/lc26-data';
import { AMG_GT3_CONFIG } from './lc/vendor/sim/gt3/AmgGt3Config';

export interface PacejkaCoeffs { B: number; C: number; E: number }
type Box = [hx: number, hy: number, hz: number, x: number, y: number, z: number];

// The physics engines a car can run on: 'rapier' is ours (Car in car.ts), 'lc' LibreCorsa's (LcCar in lc/lcCar.ts).
// createVehicle (sim.ts) builds each.
export type PhysicsId = 'rapier' | 'lc';

// What the rest of the game reads from a car's spec, whichever engine drives it: the menu and best times, the body
// for the meshes and autopilot, the engine for the HUD and sound, the cameras, and what the autopilot plans with.
export interface CarInfo {
  id: CarId; name: string;
  hint?: string;                            // how to drive it, shown under the name when the player switches to it
  blurb: string;                            // what it is, in a few words (the menu's car card)
  powerKw: number;                          // peak power (the menu's car card)
  storeKey: string;                         // this car's suffix on the circuit's localStorage key for best times
  physics: PhysicsId;                       // which engine drives it
  mesh: (spec: CarInfo) => CarMesh;
  halo?: boolean;                           // its body has a halo the F1 halo setting hides (the menu dims the row without)
  // body
  mass: number;
  comHeight: number; wheelRadius: number; trackHalf: number;
  zFront: number; zRear: number;            // axle positions relative to the centre of mass (m)
  // aero and grip (the autopilot's speed plan)
  ClA: number; rho: number;
  gripFront: number; gripRear: number;
  // engine: rpm range, auto upshift point and the shift lights' start
  redline: number; idle: number;
  shiftPoint: number; shiftLightsFrom: number;
  sound: EngineVoice;                       // engine and tyre sound (audioGraph.ts)
  // autopilot
  autoGrip: number; autoLong: number; autoCounter: number; autoLift: number;
  autoUndersteer: number;                   // extra lock the autopilot adds per m/s2 of cornering (rad), for a car that understeers
  // race weekends (multiplayer): s stationary for a set of tyres at a pit stop, and the wear scale that makes one
  // of the room's tyre-wear steps wear this car's tyres about as fast in laps as the F1's (raceWear.ts)
  race: { pitSecs: number; wearScale: number };
  // visuals
  tyreW: [front: number, rear: number];
  cam: { up: number; back: number; down: number };   // onboard camera offset
}

// Car specs for our physics (the drift car). Every per-car number (physics, engine, sound, autopilot, cameras) lives
// here. Each handling feature has a neutral value that turns it off (e.g. brakeKick 0, yawCap gain 0), so another car
// on this physics can leave out what it does not want.
export interface CarSpec extends CarInfo {
  physics: 'rapier';
  // body
  inertia: { x: number; y: number; z: number };   // pitch, yaw, roll (body axes)
  forceHeight: number;                      // m above the road at which the tyres' grip acts on the body: above 0, the car rolls and pitches less than its centre of mass height says
  hull: Box;                                // main collider (hits ground and walls)
  parts: Box[];                             // wall-only colliders
  // suspension
  suspLen: number; kFront: number; kRear: number; damp: number; arbFront: number; arbRear: number;
  // aero
  CdA: number; aeroFront: number;
  // brakes and grip
  brakeMax: number; brakeFront: number;
  absMin: number;                           // brakes always get at least this share of a tyre's grip
  brakeGrip: number;                        // braking grip relative to cornering grip (1 = the same)
  driveGrip: number;                        // traction under power relative to cornering grip (1 = the same)
  brakeKick: number;                        // rear grip lost when braking while turning
  // Countersteer assist for the player (see Car.step): wheel angle added per radian of rear slide past fromSlip
  // (rad); damp (s) times how fast the slide is changing; and the driver's steering into the slide fades out over
  // span (rad) of slide past fromSlip. Gain 0 turns it off.
  counterSteer: [gain: number, fromSlip: number, damp: number, span: number];
  tcSlack: number;                          // wheelspin traction control still allows (share of tyre grip)
  spinDrive: number;                        // share of its traction a spinning driven tyre keeps whatever its cornering force (0 = friction circle only)
  spinLat: number;                          // share of its cornering force a spinning driven tyre keeps (0 = friction circle only)
  // rear grip lost at low speed on the throttle, faded out by this speed (m/s). offThrottle = share of that loss
  // that remains when coasting (1 = always the same); steerIn = share that steering into the turn brings; ease =
  // seconds over which it comes and goes
  rearLoose: [share: number, fadedBy: number, offThrottle: number, ease: number, steerIn: number];
  // slide angles (rad) between which that looseness fades out again, and the share of extra rear grip gained by then
  rearCatch: [from: number, by: number, extra: number];
  pac: PacejkaCoeffs;                       // lateral tyre curve (rear, and front unless pacFront is set)
  pacFront?: PacejkaCoeffs;
  // engine and gearbox
  gearTop: number[];                        // m/s at redline per gear (index 0 unused)
  torque: [rpm: number, nm: number][];
  overRev: number;
  launchRpm: number; engineBrake: number; reverseForce: number; reverseTop: number;   // reverse drive (N), fading out by reverseTop (m/s)
  // steering: [lock (rad), speed (m/s) at which the lock halves]
  steerLock: number; steerAnalog: [number, number]; steerKeys: [number, number]; steerRateKeys: number;
  steerRateAnalog: number;                  // how fast the wheels follow a mouse or stick (rad/s)
  counterLock: [perSlide: number, rate: number];   // steering into a slide: lock per radian of slide, and how much faster the keys wind it on
  angDamp: number;
  yawCap: [margin: number, latAccel: number, gain: number];   // soft limit on yaw rate: margin (rad/s) over latAccel (m/s2) / speed; excess decays at gain (1/s); gain 0 = off
}

// A car on LibreCorsa's engine: its car data, as theirs, and what our adapter (LcCar) adds around it. The CarInfo
// geometry is read from the car data (lcBody).
export interface LcSpec extends CarInfo {
  physics: 'lc';
  config: CarPhysicsConfig;                 // LibreCorsa's car (each car built gets its own copy)
  driver: EngineDriverFactory;              // pedals, steering and aids between our DriveInput and the engine
  fuelKg: number;                           // on board at the start (their garage default); never burnt
  turbo: boolean;
  straightMode: boolean;                    // 2026 F1: flaps fitted, opening by themselves on every straight
  // The tyres' heat when the car is placed (LcCar.warmTyres): as on a lap, not out of the blankets. Per axle, the
  // engine's three nodes of each tread band (inner, middle, outer: surface, bulk, core), the inflation gas and the rim (deg C).
  warmTyres: { front: TyreHeat; rear: TyreHeat };
  // Multiplier on the engine's wear rate per compound (absent: 1), for a car whose compounds have no wear data of
  // their own in the engine (the F1's: see F1_COMPOUND_WEAR).
  compoundWear: Partial<Record<CompoundId, number>>;
  // The engine's performance mode with the MGU-K's deployment switched off (Vehicle.ersDeploy), for a
  // hybrid the player controls; deployment on is RAC. Absent: no hybrid to control.
  ersOff?: PerformanceModeName;
}
export interface TyreHeat { surface: Band3; bulk: Band3; core: Band3; gas: number; rim: number }
type Band3 = [inner: number, middle: number, outer: number];

// A spec for any engine: a union of each engine's spec type, told apart by `physics`.
export type AnyCarSpec = CarSpec | LcSpec;

export type CarId = 'drift' | 'lcgt3' | 'lcf1' | 'lc25';

// Whether the Countersteer assist setting does anything on this car.
export const hasAssist = (spec: AnyCarSpec) => spec.physics === 'rapier' && spec.counterSteer[0] !== 0;

// The F1 2026 is voiced, by choice, as a V8-era F1 (the 2.4 l flat-plane V8s of 2006-2013, screaming to 18,000 rpm);
// its engine physics stay the 2026 car's. The note plays at 1.44 times the engine's rpm (`pitch`), so its 12,500 rpm
// limit sounds as 18,000 (a 1,200 Hz firing note) and its 4,000 rpm idle as a V8's fast idle. Synthesised loops
// (engineLoops.ts): each bank fires evenly (every 180 degrees) into short pipes whose exits sit close together, so
// the 4th crank order (the firing note) leads, the 2nd (one bank's) and its multiples stand under and over it, and
// there are no half orders; hard, short pulses, little noise or cylinder-to-cylinder difference, a bright stack up to
// several kHz on load (made at twice the sample rate: the saturation's lines past the Nyquist frequency would fold
// onto other orders), thinner and still clearly pitched on the overrun with barely a crackle, a faint straight-cut
// gear whine. Every loop shares its phases (`phases`), so the crossfades between its nine rpm points add in phase.
// The oscillators (the even orders only, no detune) are its voice while the loops are made: the same note, the loops'
// mean spectrum from 9,000 rpm, a level within 1 dB of theirs.
const F1_VOICE: EngineVoice = {
  firingDiv: 15, pitch: 1.44,
  harmonics: [0.28, 1, 0.26, 0.47, 0.44, 0.21, 0.4, 0.12, 0.2, 0.1, 0.15, 0.09, 0.1, 0.07, 0.06, 0.06],
  orders: [],
  detune: 0, level: 0.2, coast: 0.5, bright: [2.7, 7.7], body: [4700, 0.8, -5.5, 0], weight: [800, -2.5], rough: 0.03, squealHz: 950,
  loops: {
    firing: [0, 1, 0, 1, 0, 1, 0, 1],         // flat plane: the banks alternate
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
// 6.2 l cross-plane V8 (the AMG M159) at 7,900 rpm, side exits: synthesised loops (engineLoops.ts), the deepest of
// the voices. The oscillator numbers are its voice for the moment its loops take to make, and set the level.
const GT3_VOICE: EngineVoice = {
  firingDiv: 15,
  harmonics: [0.7, 1, 0.45, 0.45, 0.25, 0.25, 0.12, 0.12, 0.06, 0.06, 0.04, 0.03],
  orders: [[0.5, 0.15], [1, 0.25], [1.5, 0.45], [2.5, 0.45], [3.5, 0.2]],
  detune: 7, level: 0.2, coast: 0.5, bright: [2.7, 6], body: [140, 0.9, 3, 5], weight: [180, 4], rough: 0.16, squealHz: 850,
  loops: {
    firing: [0, 1, 0, 1, 1, 0, 1, 0],         // 1-5-4-8-6-3-7-2, cylinders 1-4 on one bank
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
export function withGenericRainTyres(cfg: CarPhysicsConfig): CarPhysicsConfig {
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
// CHR is not this: it also harvests off the engine at part throttle and in top gear, which costs power.
function withErsOffMode(cfg: CarPhysicsConfig): CarPhysicsConfig {
  const rac = cfg.performanceModes.RAC;
  return { ...cfg, performanceModes: { ...cfg.performanceModes, LIC: { ...rac, performance_mode_name: 'LIC', deployFraction: 0 } } };
}
const LC26_CONFIG = withErsOffMode(withGenericRainTyres(LC26_TUNED_CONFIG));
const LC25_CONFIG = withErsOffMode(withGenericRainTyres(LC25_CAR_CONFIG));

// The F1's compounds have no wear data in the engine (VehiclePhysics wears them all at its one generic rate), but
// LibreCorsa's LC26 data gives each a wear rate (lc26-data.ts wearPerJ: the medium 0.65 and the hard 0.45 of the
// soft's; its rain tyres the medium's). Those ratios scale the engine's rate here, about the medium: the rain tyres are
// built on the medium, and the generic rate is the engine's for a tyre with no data of its own.
const wearPerJ = (c: 'soft' | 'medium' | 'hard') => LC26_TYRES[c].front.wearPerJ;
const F1_COMPOUND_WEAR: Partial<Record<CompoundId, number>> = {
  soft: wearPerJ('soft') / wearPerJ('medium'), hard: wearPerJ('hard') / wearPerJ('medium'),
};

const LC_GT3_PAINT: Paint = { body: 0xc3c7cc, accent: 0x00a19b, stripe: 0x00a19b };   // silver, teal (the built body, until its model loads)
const LC_F1_PAINT: Paint = { body: 0x1b2a4e, accent: 0xe8112d, stripe: 0xf5f5f5 };   // navy, red (the built body, until its model loads; the model is painted the same)
const LC25_PAINT: Paint = { body: 0xc8102e, accent: 0x18181b, stripe: 0xf5f5f5 };    // scarlet, charcoal, white
// The F1 2025 rides on the F1 2026's model in its own livery, fitted to its longer wheelbase and wider track (the file
// was made for the F1 2026's axles); only the rear wing's flaps move (its DRS: the front wing's stay shut).
export const LC25_MODEL: CarModelDef = {
  ...LC_F1_MODEL, madeFor: lcBody(LC26_CONFIG, 35), flaps: ['flap_R1', 'flap_R2'],
  driver: { ...LC_F1_MODEL.driver, suit: LC25_PAINT.body },
};

export const CARS: Record<CarId, AnyCarSpec> = {
  // LibreCorsa's 2026 F1 car (the LC26, tuned) on their engine: 768 kg, a hybrid and flaps that open on every
  // straight. The hybrid deploys only in a race weekend (Conditions.ers), by itself (RAC mode) unless the player
  // switches it off (ersOff); in the time trial the car runs on its engine alone. Its best times are '.lcf1v3': the
  // '.lcf1' ones were set with the hybrid's power in the time trial too, the '.lcf1v2' ones on LibreCorsa's engine
  // before its re-vendoring at e2430c3.
  lcf1: {
    id: 'lcf1', name: 'F1 2026', storeKey: '.lcf1v3', physics: 'lc', mesh: (spec) => buildCarMesh(spec, LC_F1_PAINT, LC_F1_MODEL), halo: true,
    blurb: 'Single-seater with active aero', powerKw: 421,   // the engine (Lc26Tune); a race adds the MGU-K's 350 kW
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
    autoGrip: 0.85, autoLong: 1.2,            // 0.85 of their envelope's 1.6 g low-speed braking
    autoCounter: 0, autoLift: 0,
    autoUndersteer: 0,                        // their plan computes none for it
    redline: 12500, idle: 4000, shiftPoint: 12200, shiftLightsFrom: 10800,
    sound: F1_VOICE,
    race: { pitSecs: 2.5, wearScale: 1 },     // a front-running crew's four tyres; the wear the steps are set for
    cam: { up: 0.98, back: 0.3, down: 1.1 },
  },
  // LibreCorsa's 2025 ground-effect F1 car (LC25 Prototype) on their engine: 800 kg, 608 kW ICE + 120 kW MGU-K
  // + 75 kW MGU-H, rear-wing DRS on straights. Hybrid deploys only in race weekends (Conditions.ers), as the F1 2026.
  lc25: {
    id: 'lc25', name: 'F1 2025', storeKey: '.lc25', physics: 'lc', mesh: (spec) => buildCarMesh(spec, LC25_PAINT, LC25_MODEL), halo: true,
    blurb: 'Ground-effect F1 with DRS', powerKw: 608,   // the engine (Lc25Config); a race adds the MGU-K's 120 kW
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
    ClA: 5.8,                                 // ground-effect floor + wings, DRS shut (effective in corners)
    gripFront: 1.68 / 1.65, gripRear: 1.68 / 1.65,
    autoGrip: 0.85, autoLong: 1.2,
    autoCounter: 0, autoLift: 0,
    autoUndersteer: 0,
    redline: 13000, idle: 4000, shiftPoint: 11950, shiftLightsFrom: 10500,
    sound: F1_VOICE,
    race: { pitSecs: 2.5, wearScale: 0.65 },
    cam: { up: 0.98, back: 0.3, down: 1.1 },
  },
  // LibreCorsa's Mercedes-AMG GT3 on their engine (src/lc/vendor). Its best times are '.lcgt3v2': the '.lcgt3' ones
  // were set on the engine and car data before the re-vendoring at e2430c3 (the car is now an endurance GT3).
  lcgt3: {
    id: 'lcgt3', name: 'GT3', storeKey: '.lcgt3v2', physics: 'lc', mesh: (spec) => buildGt3Mesh(spec, LC_GT3_PAINT, LC_GT3_MODEL),
    blurb: 'Front-engined V8 GT racer', powerKw: 385,   // AmgGt3Config's crank power under its endurance trim (354 kW at the driveshafts)
    hint: 'LibreCorsa physics: tyre heat and pressure change the grip · ABS always on · with TC off the throttle steers it',
    config: AMG_GT3_CONFIG, driver: gt3Driver, fuelKg: 50, turbo: false, straightMode: false,
    compoundWear: {},                         // each compound has its own wear curve in the car's data
    // As the F1's: carcass 80 front, 82 rear, in the 70-85 window, the inner shoulders hottest
    warmTyres: {
      front: { surface: [71.5, 66, 57.5], bulk: [90.5, 79.5, 67], core: [89.5, 80.5, 70.5], gas: 80.5, rim: 81 },
      rear: { surface: [78.5, 71, 60.5], bulk: [97, 84, 70], core: [93, 82.5, 71.5], gas: 74, rim: 62 },
    },
    ...lcBody(AMG_GT3_CONFIG, 50),
    rho: 1.225,                               // sea level, as their adapter runs it
    ClA: 2.5,                                 // measured on the engine: 1.53 N per (m/s)^2 of downforce at 108-252 km/h
    // Their autopilot's cornering mu 1.52 (AmgGt3Sim since the endurance trim), over our asphalt's 1.65 that the plan
    // multiplies by
    gripFront: 1.52 / 1.65, gripRear: 1.52 / 1.65,
    autoGrip: 0.85, autoLong: 1.2,            // 0.85 of their envelope's 1.7 g low-speed braking, as their plan takes it
    autoCounter: 0, autoLift: 0,
    autoUndersteer: 0.0027,                   // the 1.54 deg/g their reference manoeuvre measures on this engine
    redline: 7450, idle: 2100, shiftPoint: 7250, shiftLightsFrom: 5850,   // their limiter, idle and upshift; the lights 1600 rpm under it
    sound: GT3_VOICE,
    // a sprint-race tyre change with GT rules' small crew (two wheel guns); its tyres last about 4.1 times the F1's
    // laps at Melbourne (soft 170 / 43, medium 263 / 64, hard 385 / 90 at scale 1)
    race: { pitSecs: 8, wearScale: 4.1 },
    cam: { up: 0.58, back: -0.8, down: 0.3 },
  },
  // Rear-drive coupe: light, little downforce, lots of torque, loose rear. The tail swings a long way out and digs
  // in before it comes all the way round; opposite lock brings it back. Best with TC off.
  drift: {
    id: 'drift', name: 'Drift car', storeKey: '.drift', physics: 'rapier', mesh: buildDriftMesh,
    blurb: 'Rear-drive V8 coupe built to slide', powerKw: 361,   // the torque curve's peak: 460 Nm at 7,500 rpm
    hint: 'The throttle slides it: turn in on the power and the tail swings out and holds · lift off to straighten',
    mass: 1000,
    inertia: { x: 1360, y: 1700, z: 384 },   // enough yaw inertia that the tail swings rather than snaps
    comHeight: 0.45, forceHeight: 0.12,
    wheelRadius: 0.33,
    trackHalf: 0.80,
    zFront: 1.3, zRear: -1.3,
    suspLen: 0.25,
    kFront: 40000, kRear: 36000,
    damp: 4160,
    arbFront: 11200, arbRear: 20800,   // stiffer rear bar: the rear lets go first in corners
    ClA: 0.3, CdA: 0.75, aeroFront: 0.45, rho: 1.225,
    brakeMax: 17600, brakeFront: 0.68,   // front-biased, so braking doesn't swap the ends
    gripFront: 0.86, gripRear: 0.96,   // the rear must out-grip the front at speed or the car turns itself round
    // ...but loses this share of grip at low speed (fading out by this speed, m/s) on the throttle, half of that
    // when steering into the turn, and about a third of it when coasting: lifting off gives the rear its grip back.
    // It comes and goes over 0.3 s, so the tail swings out rather than snapping.
    rearLoose: [0.36, 50, 0.35, 0.3, 0.5],
    // ...and past 14 deg of slide the looseness fades, gone by 40 with 10% more grip on top: the tail digs in, so a
    // slide settles at about 30 deg for as long as the throttle is down instead of running on round
    rearCatch: [0.25, 0.7, 0.1],
    absMin: 0.3,
    brakeGrip: 1.08,                   // the tyres stop a little harder than they corner (about 1.4 g)
    driveGrip: 1.12,                   // ...and put power down a little better too
    brakeKick: 0.25,
    // optional assist (off unless the player turns it on): catches slides past ~8 deg; a held key settles near 30 deg
    counterSteer: [1.2, 0.14, 0.3, 0.45],
    tcSlack: 0.25,                     // lenient TC: the throttle can still swing the rear
    // wheelspin leaves the rear most of its cornering force: power slides build gradually, and a sliding car turns
    // (its path follows its nose) instead of spending the rear tyres on gaining speed
    spinLat: 0.9, spinDrive: 0.7,
    pac: { B: 9, C: 1.35, E: 0.1 },    // rear: grip barely drops off past the peak, so a big slide can still be caught
    pacFront: { B: 10, C: 1.25, E: 0.1 },   // front: holds grip when over-steered, so it doesn't wash wide
    gearTop: [0, 14, 22, 30, 39, 49, 60],
    redline: 7500, idle: 1000,
    torque: [[1000, 345], [2500, 460], [4000, 540], [5000, 552], [6500, 518], [7500, 460], [7800, 0]],
    shiftPoint: 7200, overRev: 7700, shiftLightsFrom: 5200,
    launchRpm: 3500, engineBrake: 480, reverseForce: 3600, reverseTop: 12,
    // steerLock is the wheels' full travel; steering into a corner uses less, the rest is for opposite lock
    steerLock: 0.9, steerAnalog: [0.6, 90], steerKeys: [0.5, 50], steerRateKeys: 2.6,   // quick keys: opposite lock in about 0.2 s
    // opposite lock: 0.4 of the slide angle, which leaves the slide to the throttle (held with it down, back when
    // you lift) rather than dragging the nose straight, wound on up to twice as fast
    counterLock: [0.4, 2],
    steerRateAnalog: 6,
    angDamp: 0.25,
    yawCap: [0.5, 12, 10],             // the tail can swing about 30 deg/s faster than the car can corner, no more
    // Cross-plane V8 at 7,500 rpm: strong half orders give the lumpy burble, darker overall.
    sound: {
      firingDiv: 15,
      harmonics: [0.6, 1, 0.45, 0.35, 0.22, 0.18, 0.1, 0.08, 0.05, 0.04, 0.03, 0.02],
      orders: [[0.5, 0.12], [1, 0.2], [1.5, 0.3], [2.5, 0.25], [3, 0.1], [3.5, 0.12]],
      detune: 9, level: 0.225, coast: 0.45, bright: [2.7, 6], body: [180, 0.9, 2, 4], weight: [180, 1], rough: 0.22, squealHz: 780,
    },
    autoGrip: 0.6, autoLong: 0.75, autoCounter: 0.9, autoLift: 6, autoUndersteer: 0,
    hull: [0.82, 0.28, 2.15, 0, 0.18, 0],
    parts: [[0.7, 0.2, 0.95, 0, 0.53, -0.35]],
    tyreW: [0.25, 0.27],
    // a club crew's tyre change; its all-weather tyre lasts about as many laps as the F1's medium (DRIFT_TYRE)
    race: { pitSecs: 6, wearScale: 1 },
    cam: { up: 0.6, back: -1.0, down: 0.35 },  // bonnet camera, just ahead of the windscreen
  },
};
