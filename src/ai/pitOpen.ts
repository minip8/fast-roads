import { inPitLane, type Track } from '../track';
import { dilate } from '../util';

// Where the pit lane is open to the track, for the observation: per track sample and side, whether the lane's road
// adjoins the track's edge there with nothing between, so that a car leaving the road on that side would be in the
// pit lane (Timing's PIT LANE rule: inPitLane, the car's centre on the lane's road and off the track's) and its lap
// deleted.
interface PitOpen { left: Uint8Array; right: Uint8Array }

const PIT_OPEN_PAST = [0.05, 0.5, 1, 1.5, 2, 2.5, 3];   // m past the track's edge
const ALONG = [-1, -0.5, 0, 0.5, 1];                            // m along the track from the sample

const cache = new WeakMap<Track, PitOpen>();
export function pitOpen(tr: Track): PitOpen {
  let o = cache.get(tr);
  if (!o) cache.set(tr, (o = buildPitOpen(tr)));
  return o;
}

function buildPitOpen(tr: Track): PitOpen {
  const N = tr.N, left = new Uint8Array(N), right = new Uint8Array(N), l = tr.pit;
  if (!l) return { left, right };
  const at = { d: 0 };
  for (const side of [1, -1] as const) {
    const flag = side > 0 ? left : right, W = side > 0 ? tr.WL : tr.WR;
    const bar = side > 0 ? tr.barL : tr.barR, valid = side > 0 ? tr.barLValid : tr.barRValid;
    for (let i = 0; i < N; i++) {
      const nx = side * tr.NX[i], nz = side * tr.NZ[i];
      test: for (const u of ALONG) {
        const cx = tr.X[i] + tr.TX[i] * u, cz = tr.Z[i] + tr.TZ[i] * u;
        for (const o of PIT_OPEN_PAST) {
          const off = W[i] + o;
          if (valid[i] && off >= bar[i]) break;
          if (inPitLane(tr, cx + nx * off, cz + nz * off, i, at) && (at.d < l.nose || at.d > l.tail)) { flag[i] = 1; break test; }
        }
      }
    }
  }
  return { left: dilate(left, 1, 1), right: dilate(right, 1, 1) };
}
