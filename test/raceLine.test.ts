import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { CARS, type CarId } from '../src/cars';
import { raceLine } from '../src/raceLine';
import { MAX_PACE, Racer, trafficOf } from '../src/racer';
import { Session } from '../src/sim';
import { TRACKS, type TrackId } from '../src/tracks';
import { trackFor } from './harness';

it('the racing line stays on the road and within the cars\' turning circle at every circuit', async () => {
  for (const id of Object.keys(TRACKS) as TrackId[]) {
    const tr = await trackFor(id), l = raceLine(tr);
    for (let i = 0; i < tr.N; i++) if (l.lat[i] > tr.WL[i] - 1 || l.lat[i] < 1 - tr.WR[i]) expect.fail(`${id}: off the road at ${tr.S[i].toFixed(0)} m`);
    expect(1 / Math.max(...l.k.map(Math.abs)), id).toBeGreaterThan(9.7);
  }
}, 60_000);

// Flat out, alone, with an AI driver's car (aiField.ts): two laps on end, so the second is on the heat of the first.
describe('an AI driver at its quickest', () => {
  for (const [track, car, wetness] of [['shanghai', 'lcgt3', 0], ['monaco', 'lcf1', 0], ['spa', 'lc25', 0], ['monaco', 'lcgt3', 0.8]] as [TrackId, CarId, number][]) {
    it(`laps ${track} cleanly in the ${car}${wetness ? ' in the wet' : ''}`, async () => {
      const tr = await trackFor(track), s = new Session(tr, new THREE.Scene(), CARS[car], TRACKS[track], { persist: false, ai: true }), r = new Racer(MAX_PACE);
      if (wetness) { s.setConditions({ wetness }); s.car.fitTyres('wet'); s.restart(); }
      let resets = 0;
      s.onReset = () => { resets++; };
      for (let k = 0; k < 120 * 400 && s.timing.laps.length < 2 && !resets; k++) { const me = trafficOf(s.car, tr, 1, true); s.tick(r.input(s.car, tr, me, [me]), true); }
      expect(resets).toBe(0);
      expect(s.timing.laps.map((l) => l.valid)).toEqual([true, true]);
    }, 120_000);
  }
});
