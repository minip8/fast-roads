import { pitFootprint } from '../src/pitLane';
import { laneWalls, type Track } from '../src/track';
import { expect, it } from 'vitest';
import type { CarId } from '../src/cars';
import { TRACKS, type TrackId } from '../src/tracks';
import { checkAutoGhost } from './autoGhost';
import { session } from './harness';

// Autopilot lap times from the game's flying start, pinned to the millisecond.
const EXPECTED = {
  // on LibreCorsa's engine (src/lc)
  lcGt3: { track: 'melbourne', car: 'lcgt3', tc: true, time: '137.755', limit: 170 },
  silverstoneLcGt3: { track: 'silverstone', car: 'lcgt3', tc: true, time: '148.465', limit: 190 },
  lcF1: { track: 'melbourne', car: 'lcf1', tc: true, time: '120.664', limit: 150 },
  silverstoneLcF1: { track: 'silverstone', car: 'lcf1', tc: true, time: '128.251', limit: 160 },
  lc25: { track: 'melbourne', car: 'lc25', tc: true, time: '111.331', limit: 150 },
  silverstoneLc25: { track: 'silverstone', car: 'lc25', tc: true, time: '117.474', limit: 160 },
} satisfies Record<string, { track: TrackId; car: CarId; tc: boolean; time: string; limit: number }>;

export function lapTest(lap: keyof typeof EXPECTED) {
  const { track, car, tc, time, limit } = EXPECTED[lap];
  it(`${car} laps ${track} cleanly with TC ${tc ? 'on' : 'off'} in ${time} s`, () => lapCheck(track, car, tc, time, limit));
}

type Times = Record<CarId, string>;
const CALENDAR: Record<Exclude<TrackId, 'melbourne' | 'silverstone'>, Times> = {
  shanghai: { lcf1: '124.033', lc25: '114.743', lcgt3: '143.282' },
  suzuka: { lcf1: '122.241', lc25: '111.033', lcgt3: '141.879' },
  miami: { lcf1: '117.031', lc25: '107.096', lcgt3: '132.894' },
  montreal: { lcf1: '97.148', lc25: '89.483', lcgt3: '109.738' },
  monaco: { lcf1: '98.634', lc25: '93.372', lcgt3: '110.934' },
  barcelona: { lcf1: '101.502', lc25: '92.851', lcgt3: '117.862' },
  spielberg: { lcf1: '87.888', lc25: '79.944', lcgt3: '101.851' },
  spa: { lcf1: '142.099', lc25: '128.353', lcgt3: '163.806' },
  hungaroring: { lcf1: '106.683', lc25: '99.029', lcgt3: '121.956' },
  zandvoort: { lcf1: '100.099', lc25: '92.313', lcgt3: '114.983' },
  monza: { lcf1: '109.626', lc25: '99.082', lcgt3: '123.585' },
  madrid: { lcf1: '132.329', lc25: '122.708', lcgt3: '152.025' },
  baku: { lcf1: '137.595', lc25: '127.507', lcgt3: '157.221' },
  singapore: { lcf1: '122.072', lc25: '114.072', lcgt3: '139.531' },
  austin: { lcf1: '133.013', lc25: '123.883', lcgt3: '152.793' },
  mexico: { lcf1: '105.375', lc25: '98.550', lcgt3: '119.428' },
  saopaulo: { lcf1: '96.750', lc25: '88.900', lcgt3: '111.493' },
  lasvegas: { lcf1: '121.965', lc25: '110.709', lcgt3: '139.225' },
  lusail: { lcf1: '117.696', lc25: '107.275', lcgt3: '136.130' },
  yasmarina: { lcf1: '117.418', lc25: '108.019', lcgt3: '133.470' },
  bahrain: { lcf1: '121.674', lc25: '112.658', lcgt3: '139.167' },
  jeddah: { lcf1: '128.450', lc25: '116.638', lcgt3: '148.043' },
};

export function calendarLaps(track: keyof typeof CALENDAR) {
  for (const [car, time] of Object.entries(CALENDAR[track]) as [CarId, string][]) {
    it(`${car} laps ${track} cleanly in ${time} s`, () => lapCheck(track, car, true, time, 240));
  }
}

async function lapCheck(track: TrackId, car: CarId, tc: boolean, time: string, limit: number) {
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
  expect.soft(timing.laps.map((l) => [l.time.toFixed(3), l.valid])).toEqual([[time, true]]);
  expect(resets).toBe(0);
  expect(nearWall).toBeGreaterThan(2);   // never within reach of a wall (the cars are about 2 m wide)
  expect(atStart).toBeGreaterThan(flying - 2);
  expect(atStart).toBeLessThan(flying + 2);
  checkAutoGhost(car, track, timing.lastRecording);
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
