import { pitFootprint } from '../src/pitLane';
import { laneWalls, type Track } from '../src/track';
import { expect, it } from 'vitest';
import type { CarId } from '../src/cars';
import { TRACKS, type TrackId } from '../src/tracks';
import { checkAutoGhost, policyOwnsGhost } from './autoGhost';
import { session } from './harness';
import { policyLaps } from './policyLap';

// Autopilot lap times from the game's flying start, pinned to the millisecond. The simulation is deterministic, so
// they only change when physics or car tuning changes (or the start: TrackDef.startBack and .flying, before the last
// corners: the drift car's laps come out the same as a lap after a lap, to a few ms; the LibreCorsa cars' depend on
// what the run-up leaves them: the tyres held at their optimum heat and the F1 without its hybrid, as the time trial runs). If you changed handling on purpose, check the car still behaves, then update them here.
// Each lap has its own test file (laps-*.test.ts), so Vitest runs them in parallel.
const EXPECTED = {
  drift: { track: 'melbourne', car: 'drift', tc: true, time: '157.515', limit: 200 },
  driftNoTc: { track: 'melbourne', car: 'drift', tc: false, time: '157.492', limit: 200 },
  silverstoneDrift: { track: 'silverstone', car: 'drift', tc: true, time: '169.787', limit: 220 },
  // on LibreCorsa's engine (src/lc)
  lcGt3: { track: 'melbourne', car: 'lcgt3', tc: true, time: '137.744', limit: 170 },
  silverstoneLcGt3: { track: 'silverstone', car: 'lcgt3', tc: true, time: '148.465', limit: 190 },
  lcF1: { track: 'melbourne', car: 'lcf1', tc: true, time: '120.659', limit: 150 },
  silverstoneLcF1: { track: 'silverstone', car: 'lcf1', tc: true, time: '128.251', limit: 160 },
  lc25: { track: 'melbourne', car: 'lc25', tc: true, time: '111.335', limit: 150 },
  silverstoneLc25: { track: 'silverstone', car: 'lc25', tc: true, time: '117.474', limit: 160 },
} satisfies Record<string, { track: TrackId; car: CarId; tc: boolean; time: string; limit: number }>;

export function lapTest(lap: keyof typeof EXPECTED) {
  const { track, car, tc, time, limit } = EXPECTED[lap];
  it(`${car} laps ${track} cleanly with TC ${tc ? 'on' : 'off'} in ${time} s`, () => lapCheck(track, car, tc, time, limit));
}

// The rest of the calendar, TC on: run by npm run test:laps (test/calendar/<circuit>.test.ts, one file per circuit).
type Times = Record<CarId, string>;
const CALENDAR: Record<Exclude<TrackId, 'melbourne' | 'silverstone'>, Times> = {
  shanghai: { lcf1: '124.033', lc25: '114.743', lcgt3: '143.282', drift: '165.785' },
  suzuka: { lcf1: '122.241', lc25: '111.033', lcgt3: '141.879', drift: '167.857' },
  miami: { lcf1: '117.033', lc25: '107.095', lcgt3: '132.887', drift: '154.793' },
  montreal: { lcf1: '97.148', lc25: '89.483', lcgt3: '109.738', drift: '125.142' },
  monaco: { lcf1: '98.634', lc25: '93.372', lcgt3: '110.934', drift: '129.083' },
  barcelona: { lcf1: '101.498', lc25: '92.850', lcgt3: '117.856', drift: '139.399' },
  spielberg: { lcf1: '87.888', lc25: '79.944', lcgt3: '101.851', drift: '116.288' },
  spa: { lcf1: '142.099', lc25: '128.353', lcgt3: '163.806', drift: '193.451' },
  hungaroring: { lcf1: '106.683', lc25: '99.029', lcgt3: '121.956', drift: '141.232' },
  zandvoort: { lcf1: '100.095', lc25: '92.305', lcgt3: '114.984', drift: '134.713' },
  monza: { lcf1: '109.626', lc25: '99.082', lcgt3: '123.585', drift: '139.617' },
  madrid: { lcf1: '132.329', lc25: '122.708', lcgt3: '152.025', drift: '177.288' },
  baku: { lcf1: '137.596', lc25: '127.506', lcgt3: '157.099', drift: '174.202' },
  singapore: { lcf1: '122.072', lc25: '114.072', lcgt3: '139.531', drift: '159.087' },
  austin: { lcf1: '133.013', lc25: '123.883', lcgt3: '152.793', drift: '174.846' },
  mexico: { lcf1: '105.375', lc25: '98.550', lcgt3: '119.428', drift: '135.949' },
  saopaulo: { lcf1: '96.749', lc25: '88.905', lcgt3: '111.456', drift: '131.180' },
  lasvegas: { lcf1: '121.956', lc25: '110.708', lcgt3: '139.014', drift: '158.490' },
  lusail: { lcf1: '117.696', lc25: '107.275', lcgt3: '136.130', drift: '158.021' },
  yasmarina: { lcf1: '117.418', lc25: '108.019', lcgt3: '133.470', drift: '152.470' },
  bahrain: { lcf1: '121.674', lc25: '112.658', lcgt3: '139.167', drift: '156.183' },
  jeddah: { lcf1: '128.450', lc25: '116.638', lcgt3: '148.043', drift: '175.161' },
};

// Laps pinned as they are although not clean: the drift car slides wide in Spa's fast sweepers (Blanchimont, then
// into the Bus Stop) and has the lap deleted. Its time is still pinned, so a change shows up.
const NOT_CLEAN: Partial<Record<TrackId, CarId[]>> = { spa: ['drift'] };

export function calendarLaps(track: keyof typeof CALENDAR) {
  for (const [car, time] of Object.entries(CALENDAR[track]) as [CarId, string][]) {
    const clean = !NOT_CLEAN[track]?.includes(car);
    it(`${car} laps ${track} ${clean ? 'cleanly ' : ''}in ${time} s`, () => lapCheck(track, car, true, time, 240, clean));
  }
  policyLaps(track);   // (and the trained policies installed for it: test/policyLap.ts)
}

async function lapCheck(track: TrackId, car: CarId, tc: boolean, time: string, limit: number, clean = true) {
  const { timing, drive, car: c, track: tr, session: s } = await session(car, { tc, track, flying: true });
  const startS = tr.L - TRACKS[track].startBack, flying = TRACKS[track].flying[car];
  expect(c.speedF * 3.6).toBeCloseTo(flying, 0);
  let atStart = -1;   // the speed (km/h) passing the start spot again at the end of the lap
  let resets = 0, nearWall = Infinity;   // how close the car's centre came to a wall (m)
  s.onReset = () => { resets++; };
  drive(limit, null, () => {   // stops after the first lap; the limit catches a car that never gets there
    const p = c.proj;
    if ((p.lat > 0 ? tr.barLValid : tr.barRValid)[p.i]) nearWall = Math.min(nearWall, (p.lat > 0 ? tr.barL : tr.barR)[p.i] - Math.abs(p.lat));
    // (and the pit lane's walls: the pit wall, the far wall, the joins)
    if (tr.pit && pitFootprint(tr.pit, c.pos.x, c.pos.z, 3)) nearWall = Math.min(nearWall, laneWallDistance(tr, c.pos.x, c.pos.z));
    if (atStart < 0 && timing.lapStart != null && timing.next === 0 && p.s >= startS && p.s < tr.L - 1) atStart = c.speedF * 3.6;
    return timing.laps.length > 0;
  });
  expect.soft(timing.laps.map((l) => [l.time.toFixed(3), l.valid])).toEqual([[time, clean]]);   // soft: the checks below still run
  expect(resets).toBe(0);
  if (clean) expect(nearWall).toBeGreaterThan(2);   // never within reach of a wall (the cars are about 2 m wide)
  // the flying start is the speed the car really has there on a lap: retake TrackDef.flying if this drifts
  expect(atStart).toBeGreaterThan(flying - 2);
  expect(atStart).toBeLessThan(flying + 2);
  // this lap is the Ghost car setting's Autopilot lap, unless a trained policy's is (test/autoGhost.ts)
  if (tc && !policyOwnsGhost(car, track)) checkAutoGhost(car, track, timing.lastRecording);
}

// The pinned time of the autopilot's lap (TC on) in a car at a circuit.
export function pinnedLap(track: TrackId, car: CarId): string {
  if (track !== 'melbourne' && track !== 'silverstone') return CALENDAR[track][car];
  const lap = Object.values(EXPECTED).find((e) => e.track === track && e.car === car && e.tc);
  if (!lap) throw new Error(`no pinned lap for ${car} at ${track}`);
  return lap.time;
}

// The distance from (x, z) to the nearest of the pit lane's walls.
export function laneWallDistance(tr: Track, x: number, z: number): number {
  let best = Infinity;
  for (const [pl] of laneWalls(tr.pit!)) for (let j = 0; j + 3 < pl.length; j += 2) {
    const ax = pl[j], az = pl[j + 1], dx = pl[j + 2] - ax, dz = pl[j + 3] - az, l2 = dx * dx + dz * dz;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2)) : 0;
    best = Math.min(best, Math.hypot(ax + t * dx - x, az + t * dz - z));
  }
  return best;
}
