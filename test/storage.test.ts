// Saved settings and best times: corrupt or old data must load as defaults, not break the game.
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_BINDINGS, loadBindings, saveBindings } from '../src/keys';
import { DEFAULT_SETTINGS, loadSettings } from '../src/settings';
import { loadStore } from '../src/bestTimes';

afterEach(() => localStorage.clear());

describe('loadSettings', () => {
  it('ignores corrupt or non-object data', () => {
    for (const raw of ['{not json', '"garbage"', '42', 'null', '[1,2]']) {
      localStorage.setItem('fastroads.settings', raw);
      expect(loadSettings()).toEqual(DEFAULT_SETTINGS);
    }
  });
  it('keeps valid choices and drops unknown keys and values', () => {
    localStorage.setItem('fastroads.settings', JSON.stringify({ car: 'drift', camera: 'nope', extra: 1 }));
    expect(loadSettings()).toEqual({ ...DEFAULT_SETTINGS, car: 'drift' });
  });
  it('loads settings saved before the newer settings existed, giving those their defaults', () => {
    const old = { track: 'silverstone', car: 'drift', gearbox: 'manual', steering: 'mouse', mouseSens: 'low', mouseDeadzone: 'off',
      camera: 'chase', hands: 'on', tc: 'off', assist: 'on', sound: 'off' };
    localStorage.setItem('fastroads.settings', JSON.stringify(old));
    expect(loadSettings()).toEqual({ ...DEFAULT_SETTINGS, ...old });
  });
  it('replaces a removed car with its LibreCorsa-engine twin', () => {
    for (const [old, now] of [['f1', 'lcf1'], ['gt3', 'lcgt3']]) {
      localStorage.setItem('fastroads.settings', JSON.stringify({ car: old }));
      expect(loadSettings().car).toBe(now);
    }
  });
});

describe('the ghost car setting', () => {
  it('loads a save from when it was only shown or hidden: shown is your best lap, hidden stays hidden', () => {
    for (const [old, now] of [['on', 'best'], ['off', 'off'], ['auto', 'auto'], ['best', 'best'], ['nope', 'best']]) {
      localStorage.setItem('fastroads.settings', JSON.stringify({ ghost: old }));
      expect(loadSettings().ghost).toBe(now);
    }
  });
});

describe('key bindings', () => {
  it('load as defaults from nothing or corrupt data', () => {
    expect(loadBindings()).toEqual(DEFAULT_BINDINGS);
    for (const raw of ['{not json', '"x"', '42', 'null']) {
      localStorage.setItem('fastroads.keys', raw);
      expect(loadBindings()).toEqual(DEFAULT_BINDINGS);
    }
  });
  const V1 = (() => {
    const b: Record<string, unknown> = Object.fromEntries(Object.entries(DEFAULT_BINDINGS).filter(([a]) => a !== 'ers'));
    return { ...b, gearbox: ['KeyG', null], mute: ['KeyM', null], lookBack: ['KeyB', null] };
  })();
  const noKeyTwice = (b: ReturnType<typeof loadBindings>) => {
    const codes = Object.values(b).flat().filter((c) => c != null);
    expect(new Set(codes).size).toBe(codes.length);
  };
  it('move a version 1 save still on the old defaults to the new ones: M gears, G ERS, B sound, Shift look behind', () => {
    expect(DEFAULT_BINDINGS.gearbox).toEqual(['KeyM', null]);
    expect(DEFAULT_BINDINGS.mute).toEqual(['KeyB', null]);
    expect(DEFAULT_BINDINGS.lookBack).toEqual(['ShiftLeft', 'ShiftRight']);
    localStorage.setItem('fastroads.keys', JSON.stringify(V1));
    const b = loadBindings();
    expect(b).toEqual(DEFAULT_BINDINGS);
    noKeyTwice(b);
    expect(loadBindings()).toEqual(b);
    saveBindings(b);
    expect(JSON.parse(localStorage.getItem('fastroads.keys')!).v).toBe(2);
    expect(loadBindings()).toEqual(b);
  });
});

describe('loadStore', () => {
  const key = 'test.store';
  const empty = { bestLap: null, bestSectors: [null, null, null], bestTrace: null, bestLapSectors: null };
  it('rejects corrupt or wrong-shaped data', () => {
    for (const raw of ['{not json', '"x"', '{"bestSectors":[1,"x"]}', '{"bestSectors":[1,2,3],"bestLap":"fast"}', '{"bestSectors":[null,null,null],"bestTrace":7}']) {
      localStorage.setItem(key, raw);
      expect(loadStore(key)).toEqual(empty);
    }
  });
  it('loads a valid store, filling fields older versions lacked', () => {
    localStorage.setItem(key, JSON.stringify({ bestLap: 90.5, bestSectors: [30, 30, 30.5], bestTrace: [0, 1.2, null] }));
    expect(loadStore(key)).toEqual({ bestLap: 90.5, bestSectors: [30, 30, 30.5], bestTrace: [0, 1.2, null], bestLapSectors: null });
  });
});
