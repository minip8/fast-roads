// The Ghost car setting's Autopilot laps (public/ghosts/, test/autoGhost.ts): a file for every car at every circuit
// that is the lap its lap test pins (checked cheaply here by its lap time; the lap tests compare the whole lap), and
// loadAutoGhost.
import { readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CARS, type CarId } from '../src/cars';
import { autoGhostFile } from '../src/ghost';
import { TRACKS, type TrackId } from '../src/tracks';
import { readAutoGhost } from './autoGhost';
import { pinnedLap } from './laps';

const cars = Object.keys(CARS) as CarId[], tracks = Object.keys(TRACKS) as TrackId[];

describe('the autopilot ghost laps', () => {
  it('are one file per car and circuit, and no others', () => {
    const want = tracks.flatMap((t) => cars.map((c) => autoGhostFile(c, t).replace('ghosts/', ''))).sort();
    expect(readdirSync('public/ghosts').sort()).toEqual(want);
  });

  it.each(tracks)('at %s are the laps the lap tests pin', (track) => {
    for (const car of cars) {
      const lap = readAutoGhost(car, track), file = autoGhostFile(car, track);
      // from the line to the line: it starts within a tick of the lap's start and ends as the lap does
      expect(lap.t0, file).toBeLessThanOrEqual(0);
      expect(lap.tEnd, file).toBeGreaterThanOrEqual(lap.lapTime);
      expect(lap.dist[lap.n - 1] / (TRACKS[track].lengthKm * 1000), file).toBeGreaterThan(0.97);
      expect(lap.dist[lap.n - 1] / (TRACKS[track].lengthKm * 1000), file).toBeLessThan(1.06);
      expect(lap.lapTime.toFixed(3), file).toBe(pinnedLap(track, car));
    }
  });
});

