import { WEATHER_KINDS, type WeatherKind } from './weather';

// Race weekends (docs/net.md): the room's settings, its session (phase), the race classification,
// and the pure helpers both sides use.
export const QUALIFYING = ['none', 'timed', 'oneShot'] as const;
export type Qualifying = (typeof QUALIFYING)[number];
export const GRID_ORDERS = ['qualifying', 'random', 'reversed', 'joinOrder'] as const;
export type GridOrder = (typeof GRID_ORDERS)[number];
// Multipliers of the tyre model's wear (never 0), as the F1 wears; the game scales each car's own to match
// (CarInfo.race).
export const TYRE_WEAR = [0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5, 6, 7, 8, 9, 10, 12, 15, 20] as const;
// Track limits in the race (RoomSettings.trackLimits; docs/net.md): every STRIKES_PER_PENALTY-th
// excursion beyond the track limits puts the car on the pit limiter for LIMITER_PENALTY_SECS.
export const STRIKES_PER_PENALTY = 3;
export const LIMITER_PENALTY_SECS = 3;

export interface RoomSettings {
  circuit: string;
  car: string;
  practice: number;
  practiceMinutes: number;
  qualifying: Qualifying;
  qualifyingMinutes: number;
  raceLaps: number;
  grid: GridOrder;
  pitStops: number;
  tyreWear: number;
  weather: WeatherKind;
  collisions: boolean;           // in the race (practice and timed qualifying always collide; one-shot never)
  trackLimits: boolean;          // the race's track limits rule: strikes, every third a spell on the pit limiter (the client's)
  finishSecs: number;            // s the others have to finish after the winner, 30-600
}
export const SETTING_RANGES = {
  practice: [0, 3], practiceMinutes: [1, 120], qualifyingMinutes: [1, 60], raceLaps: [1, 99], pitStops: [0, 3],
  finishSecs: [30, 600],
} as const;

export function defaultSettings(circuit: string): RoomSettings {
  return {
    circuit, car: '', practice: 1, practiceMinutes: 10, qualifying: 'timed', qualifyingMinutes: 10, raceLaps: 5,
    grid: 'qualifying', pitStops: 0, tyreWear: 1, weather: 'dry', collisions: true, trackLimits: false, finishSecs: 120,
  };
}

// Settings made valid: numbers rounded and clamped to their ranges, tyre wear to the nearest allowed value, unknown
// enum values to the default, the grid order to joinOrder when there is no qualifying to order by.
export function normaliseSettings(s: RoomSettings): RoomSettings {
  const d = defaultSettings(s.circuit);
  const int = (v: number, [lo, hi]: readonly [number, number], dflt: number) => (Number.isFinite(v) ? Math.max(lo, Math.min(hi, Math.round(v))) : dflt);
  const nearest = (v: number, opts: readonly number[], dflt: number) => (Number.isFinite(v) ? opts.reduce((a, b) => (Math.abs(b - v) < Math.abs(a - v) ? b : a)) : dflt);
  const r = SETTING_RANGES;
  const qualifying = QUALIFYING.includes(s.qualifying) ? s.qualifying : d.qualifying;
  let grid = GRID_ORDERS.includes(s.grid) ? s.grid : d.grid;
  if (qualifying === 'none' && (grid === 'qualifying' || grid === 'reversed')) grid = 'joinOrder';
  return {
    circuit: s.circuit, car: s.car,
    practice: int(s.practice, r.practice, d.practice), practiceMinutes: int(s.practiceMinutes, r.practiceMinutes, d.practiceMinutes),
    qualifying, qualifyingMinutes: int(s.qualifyingMinutes, r.qualifyingMinutes, d.qualifyingMinutes),
    raceLaps: int(s.raceLaps, r.raceLaps, d.raceLaps), grid, pitStops: int(s.pitStops, r.pitStops, d.pitStops),
    tyreWear: nearest(s.tyreWear, TYRE_WEAR, d.tyreWear), weather: WEATHER_KINDS.includes(s.weather) ? s.weather : d.weather,
    collisions: !!s.collisions, trackLimits: !!s.trackLimits,
    finishSecs: int(s.finishSecs, r.finishSecs, d.finishSecs),
  };
}

export const PHASES = ['lobby', 'practice', 'qualifying', 'race'] as const;
export type Phase = (typeof PHASES)[number];
// running: the session's clock is on. finishing: timed qualifying's last laps after the flag, or the race after
// the winner finished. results: the race is over (classification final) until `end`, then the lobby.
export const STAGES = ['running', 'finishing', 'results'] as const;
export type Stage = (typeof STAGES)[number];

// Every time is the relay clock (s). null: none.
export interface SessionInfo {
  phase: Phase;
  index: number;                 // practice: 1-3; otherwise 0
  stage: Stage;
  collisions: boolean;
  oneShot: boolean;
  start: number;
  end: number | null;
  lightsAt: number | null;
  goAt: number | null;
  finishAt: number | null;       // race: the winner's crossing of the line (finishing and results)
  seed: number;                  // u32 of this session (its weather; free for the game's own use)
  grid: number[];                // race: player ids in grid order (slot = index); one-shot: who takes part
}
export function lobbySession(start: number): SessionInfo {
  return { phase: 'lobby', index: 0, stage: 'running', collisions: true, oneShot: false, start, end: null,
    lightsAt: null, goAt: null, finishAt: null, seed: 0, grid: [] };
}

// One-shot qualifying releases its entrants one at a time, in `grid` order, ONE_SHOT_GAP s apart from goAt, so that
// nobody's lap is driven inside or behind another car's (in identical cars the gap holds round the lap).
export const ONE_SHOT_GAP = 20;
export function oneShotRelease(s: Pick<SessionInfo, 'oneShot' | 'goAt' | 'grid'>, id: number): number | null {
  const k = s.grid.indexOf(id);
  return !s.oneShot || s.goAt == null || k < 0 ? null : s.goAt + k * ONE_SHOT_GAP;
}

export const LIGHTS = 5;
export type RaceStage = 'grid' | 'lights' | 'racing' | 'finishing' | 'results';
export function raceStage(s: SessionInfo, t: number): RaceStage | null {
  if (s.phase !== 'race') return null;
  if (s.stage === 'results') return 'results';
  if (s.stage === 'finishing') return 'finishing';
  if (s.goAt != null && t >= s.goAt) return 'racing';
  if (s.lightsAt != null && t >= s.lightsAt) return 'lights';
  return 'grid';
}
// How many of the five start lights are lit at relay time t (0 before the sequence and once they are out).
export function lightsLit(s: SessionInfo, t: number): number {
  if (s.phase !== 'race' || s.lightsAt == null || s.goAt == null || t < s.lightsAt || t >= s.goAt) return 0;
  return Math.min(LIGHTS, 1 + Math.floor(t - s.lightsAt));
}

export const STANDING_STATUS = ['racing', 'finished', 'dnf', 'outOfTime'] as const;
export type StandingStatus = (typeof STANDING_STATUS)[number];
export interface Standing {
  player: number;                // 0 once the player has left for good
  name: string; car: string;
  status: StandingStatus;        // dnf: left the race; outOfTime: still racing when the race ended
  grid: number | null;
  laps: number;
  time: number | null;           // s from the lights going out to the last crossing (null: no lap yet), penalty excluded
  penalty: number;               // s: a missed mandatory stop, once the race is over
  best: number | null;           // best valid lap (s)
  pits: number;
  invalid: number;
}

export const COMPOUND = { unknown: 0, soft: 1, medium: 2, hard: 3, inter: 4, wet: 5 } as const;
export const CAR_REASON = { none: 0, pits: 1, spectator: 2, ghost: 3, paused: 4, finished: 5, retired: 6 } as const;
