import { beforeAll, describe, expect, it } from 'vitest';
import { type Gt3Measurement, measureGt3 } from './lc-gt3-reference';

describe('LibreCorsa engine: GT3 against their reference table', () => {
  let m: Gt3Measurement;
  let ours: Record<'lateral' | 'braking' | 'throttle', number[]>;
  beforeAll(() => {
    m = measureGt3();
    ours = { lateral: m.lateralG.map((p) => p[1]), braking: m.brakingG.map((p) => p[1]), throttle: m.throttleG.map((p) => p[1]) };
  });

  // The vendored engine at e2430c3 measured by the port of their script, pinned to four decimals so any change to
  // src/lc/vendor/ shows up.
  it('matches the vendored engine at e2430c3', () => {
    const pinned = {
      lateral: [1.71899, 1.75478, 1.81022, 1.91087, 1.95570],
      braking: [1.64960, 1.68013, 1.87320, 2.08018, 2.21728, 2.26295],
      throttle: [0.79579, 0.73630, 0.53897, 0.40394, 0.25936, 0.12991],
    };
    for (const k of ['lateral', 'braking', 'throttle'] as const)
      ours[k].forEach((v, i) => expect(v).toBeCloseTo(pinned[k][i], 4));
    expect(m.understeerDegPerG).toBeCloseTo(1.5429, 4);
  });
});

