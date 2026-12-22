import { expect, it } from 'vitest';
import { matches } from '../src/menuSettings';

it('the settings search matches the start of words, in any order and case', () => {
  expect(matches('sens MOUSE', 'Controls Mouse sensitivity')).toBe(true);
  expect(matches('tc', 'Switch the camera')).toBe(false);
  expect(matches('mouse volume', 'Controls Mouse sensitivity')).toBe(false);
});
