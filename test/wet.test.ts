import { describe, expect, it } from 'vitest';
import { timedStretch } from './tyres';

describe('wet track', () => {
  it('costs a slick grip; the wet tyre beats it in the wet and loses to it in the dry', async () => {
    const soft = (await timedStretch('lcf1')).time;
    const softWet = await timedStretch('lcf1', { conditions: { wetness: 0.6 } });
    const wets = await timedStretch('lcf1', { compound: 'wet', conditions: { wetness: 0.6 } });
    const wetsDry = (await timedStretch('lcf1', { compound: 'wet' })).time;
    expect(softWet.time).toBeGreaterThan(soft * 1.15);
    expect(wets.resets).toBe(0);
    expect(wets.time).toBeLessThan(softWet.time);
    expect(wetsDry).toBeGreaterThan(soft);
  });
});
