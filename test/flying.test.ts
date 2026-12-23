import { writeSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CARS, type CarId } from '../src/cars';
import type { Track } from '../src/track';
import { TRACKS, type TrackDef, type TrackId } from '../src/tracks';
import { wrapI } from '../src/util';
import { RUNUP_SHARE, runupShare, session, trackFor } from './harness';

// Where each circuit's flying start goes, and each car's speed there: `FLYING=monza npm run tracks:flying` (several
// circuits separated by spaces or commas, or `all`: about 12 s of computing per lap, three laps a circuit). Skipped
// without FLYING.
const RULE = { corner: 150, straight: 300, run: 40, lead: 1, inset: 15 };

type Pass = { s: number; v: number; t: number };   // a tick of the end of the lap: where, km/h, sim time

// The rule's start spot (m before the line), from the cars' passes over the end of their laps: before the GT3's braking
// point, at the last corner that every car's driver has to brake for from the speed it starts at.
export function ruleStart(tr: Track, passes: Record<CarId, Pass[]>): number {
  const gt3 = passes.lcgt3;
  const ds = tr.L / tr.N, back = (k: number) => wrapI(-k, tr.N);   // k samples before the line
  let k = 1;
  while (Math.abs(tr.KS[back(k)]) < 1 / RULE.corner) k++;
  for (;;) {
    while (Math.abs(tr.KS[back(k)]) >= 1 / RULE.straight) k++;
    const near = k;
    while (Math.abs(tr.KS[back(k)]) < 1 / RULE.straight) k++;
    const from = near * ds, to = (k - 1) * ds - RULE.inset;   // m before the line, nearest the line first
    if (to - from + RULE.inset < RULE.run) continue;
    const on = gt3.filter((p) => tr.L - p.s >= from && tr.L - p.s <= to);
    const brake = on.reduce((a, p) => (p.v > a.v ? p : a));
    const lead = on.filter((p) => p.t <= brake.t && brake.t - p.t <= RULE.lead);
    const start = Math.round(tr.L - lead[0].s);
    if ((Object.keys(passes) as CarId[]).every((car) => runupShare(tr, car, start, passes[car].find((p) => p.s >= tr.L - start)!.v) <= RUNUP_SHARE)) return start;
  }
}

const want = process.env.FLYING;
const ids = (want === 'all' ? Object.keys(TRACKS) : (want ?? '').split(/[\s,]+/).filter(Boolean)) as TrackId[];

describe.runIf(want)('flying starts', () => {
  for (const id of ids) {
    it(id, { timeout: 600_000 }, async () => {
      const def: TrackDef = TRACKS[id], tr = await trackFor(id);
      expect(def, `no circuit ${id}`).toBeDefined();
      const passes = {} as Record<CarId, Pass[]>, laps = {} as Record<CarId, string>, lapEnd = {} as Record<CarId, number>;
      for (const car of Object.keys(CARS) as CarId[]) {
        const { timing, drive, car: c, session: s } = await session(car, { track: id, flying: true });
        const out: Pass[] = passes[car] = [];
        drive(300, null, () => {
          if (timing.lapStart != null && s.simTime - timing.lapStart > 10 && c.proj.s > tr.L - 3000) out.push({ s: c.proj.s, v: c.speedF * 3.6, t: s.simTime });
          return timing.laps.length > 0;
        });
        const lap = timing.laps[0];
        laps[car] = lap ? `${lap.time.toFixed(3)}${lap.valid ? '' : ' (invalid)'}` : 'none';
        lapEnd[car] = timing.lapStart ?? NaN;
      }
      const rule = ruleStart(tr, passes), back = def.startManual ? def.startBack : rule;
      const at = (car: CarId) => passes[car].find((p) => p.s >= tr.L - back);
      const flying = Object.keys(CARS).map((car) => `${car}: ${Math.round(at(car as CarId)?.v ?? NaN)}`).join(', ');
      const runup = Object.keys(CARS).map((car) => `${car} ${(lapEnd[car as CarId] - (at(car as CarId)?.t ?? NaN)).toFixed(1)} s`).join(', ');
      writeSync(1, `${id}: startBack: ${back}, flying: { ${flying} },` + (def.startManual ? `   (by hand; the rule says ${rule})` : '')
        + `\n  run-up ${runup}\n  slowest corner on it / start speed ${(Object.keys(CARS) as CarId[]).map((car) => `${car} ${runupShare(tr, car, back, at(car)?.v ?? NaN).toFixed(2)}`).join(', ')}\n  laps from the current start (startBack ${def.startBack}): `
        + Object.entries(laps).map(([car, t]) => `${car} ${t}`).join(', ') + '\n');
    });
  }
});
