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
// what the run-up leaves them: tyres placed at the heat of a lap; the F1 runs without its hybrid, as the time trial does). If you changed handling on purpose, check the car still behaves, then update them here.
// Each lap has its own test file (laps-*.test.ts), so Vitest runs them in parallel.
const EXPECTED = {
  drift: { track: 'melbourne', car: 'drift', tc: true, time: '157.515', limit: 200 },
  driftNoTc: { track: 'melbourne', car: 'drift', tc: false, time: '157.492', limit: 200 },
  silverstoneDrift: { track: 'silverstone', car: 'drift', tc: true, time: '169.787', limit: 220 },
  // on LibreCorsa's engine (src/lc)
  lcGt3: { track: 'melbourne', car: 'lcgt3', tc: true, time: '137.786', limit: 170 },
  silverstoneLcGt3: { track: 'silverstone', car: 'lcgt3', tc: true, time: '148.519', limit: 190 },
  lcF1: { track: 'melbourne', car: 'lcf1', tc: true, time: '120.704', limit: 150 },
  silverstoneLcF1: { track: 'silverstone', car: 'lcf1', tc: true, time: '128.277', limit: 160 },
  lc25: { track: 'melbourne', car: 'lc25', tc: true, time: '111.269', limit: 150 },
  silverstoneLc25: { track: 'silverstone', car: 'lc25', tc: true, time: '117.427', limit: 160 },
} satisfies Record<string, { track: TrackId; car: CarId; tc: boolean; time: string; limit: number }>;

export function lapTest(lap: keyof typeof EXPECTED) {
  const { track, car, tc, time, limit } = EXPECTED[lap];
  it(`${car} laps ${track} cleanly with TC ${tc ? 'on' : 'off'} in ${time} s`, () => lapCheck(track, car, tc, time, limit));
}

// The rest of the calendar, TC on: run by npm run test:laps (test/calendar/<circuit>.test.ts, one file per circuit).
type Times = Record<CarId, string>;
const CALENDAR: Record<Exclude<TrackId, 'melbourne' | 'silverstone'>, Times> = {
  shanghai: { lcf1: '124.090', lc25: '114.712', lcgt3: '143.316', drift: '165.785' },
  suzuka: { lcf1: '122.236', lc25: '110.979', lcgt3: '141.928', drift: '167.857' },
  miami: { lcf1: '117.077', lc25: '107.041', lcgt3: '132.926', drift: '154.793' },
  montreal: { lcf1: '97.238', lc25: '89.442', lcgt3: '109.777', drift: '125.142' },
  monaco: { lcf1: '98.707', lc25: '93.360', lcgt3: '110.975', drift: '129.083' },
  barcelona: { lcf1: '101.532', lc25: '92.813', lcgt3: '117.883', drift: '139.399' },
  spielberg: { lcf1: '87.911', lc25: '79.893', lcgt3: '101.871', drift: '116.288' },
  spa: { lcf1: '142.087', lc25: '128.279', lcgt3: '163.823', drift: '193.451' },
  hungaroring: { lcf1: '106.763', lc25: '98.994', lcgt3: '122.002', drift: '141.232' },
  zandvoort: { lcf1: '100.105', lc25: '92.279', lcgt3: '115.015', drift: '134.713' },
  monza: { lcf1: '109.621', lc25: '98.994', lcgt3: '123.623', drift: '139.617' },
  madrid: { lcf1: '132.371', lc25: '122.669', lcgt3: '152.072', drift: '177.288' },
  baku: { lcf1: '137.655', lc25: '127.439', lcgt3: '157.126', drift: '174.202' },
  singapore: { lcf1: '122.165', lc25: '114.032', lcgt3: '139.582', drift: '159.087' },
  austin: { lcf1: '133.078', lc25: '123.845', lcgt3: '152.843', drift: '174.846' },
  mexico: { lcf1: '105.417', lc25: '98.504', lcgt3: '119.447', drift: '135.949' },
  saopaulo: { lcf1: '96.755', lc25: '88.833', lcgt3: '111.517', drift: '131.180' },
  lasvegas: { lcf1: '122.003', lc25: '110.616', lcgt3: '139.053', drift: '158.490' },
  lusail: { lcf1: '117.677', lc25: '107.225', lcgt3: '136.147', drift: '158.021' },
  yasmarina: { lcf1: '117.443', lc25: '107.958', lcgt3: '133.531', drift: '152.470' },
  bahrain: { lcf1: '121.734', lc25: '112.600', lcgt3: '139.186', drift: '156.183' },
  jeddah: { lcf1: '128.480', lc25: '116.553', lcgt3: '148.095', drift: '175.161' },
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
