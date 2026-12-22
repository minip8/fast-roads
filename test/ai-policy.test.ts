import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parsePolicy } from '../src/ai/policy';

// The fixtures come from ai/rl/tests/make_policy_fixture.py: random weights and observations, and the actions
// ai/rl/policy_np.py gives for them.

const file = (name: string) => { const b = readFileSync(name); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer; };
const fixture = (kind: string) => file(`test/fixtures/policy-${kind}.bin`);
const parity = JSON.parse(readFileSync('test/fixtures/policy-parity.json', 'utf8')) as { obs: number[][]; simba: number[][]; mlp: number[][] };

describe('policy inference', () => {
  for (const kind of ['simba', 'mlp'] as const) {
    it(`gives numpy's actions for the ${kind} actor, to 1e-5`, () => {
      const p = parsePolicy(fixture(kind)), act = new Float32Array(2);
      let worst = 0;
      parity.obs.forEach((o, n) => {
        p.run(Float32Array.from(o), act);
        for (let k = 0; k < 2; k++) worst = Math.max(worst, Math.abs(act[k] - parity[kind][n][k]));
      });
      expect(worst).toBeLessThan(1e-5);
      const a = p.run(Float32Array.from(parity.obs[3])).slice(), b = p.run(Float32Array.from(parity.obs[3]));
      expect(b).toEqual(a);
    });
  }
});

