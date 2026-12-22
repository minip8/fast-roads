import { expect, it } from 'vitest';
import { CARS } from '../src/cars';

it('the menu lists each car at the weight its physics has', () => {
  for (const c of Object.values(CARS)) expect(c.kg, c.id).toBe(Math.round(c.mass));
});
