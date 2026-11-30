// Saved settings and best times: corrupt or old data must load as defaults, not break the game.
import { afterEach, describe, expect, it } from 'vitest';
import { ACTIONS, bindKey, DEFAULT_BINDINGS, keyLabel, loadBindings, saveBindings } from '../src/keys';
import { DEFAULT_SETTINGS, loadSettings, nextOption, SETTING_DEFS, SETTING_KEYS } from '../src/settings';
import { loadStore } from '../src/timing';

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
  it('accepts only listed slider values', () => {
    localStorage.setItem('fastroads.settings', JSON.stringify({ fov: 10, volume: 55, hudScale: '120', resolution: 50 }));
    const s = loadSettings();
    expect([s.fov, s.volume, s.hudScale, s.resolution]).toEqual([10, DEFAULT_SETTINGS.volume, DEFAULT_SETTINGS.hudScale, 50]);
  });
  it('replaces a removed car with its LibreCorsa-engine twin', () => {
    for (const [old, now] of [['f1', 'lcf1'], ['gt3', 'lcgt3']]) {
      localStorage.setItem('fastroads.settings', JSON.stringify({ car: old }));
      expect(loadSettings().car).toBe(now);
    }
  });
});

describe('the F1 halo setting', () => {
  it('shows the halo unless hidden on purpose', () => {
    expect(loadSettings().halo).toBe('on');
    for (const [saved, now] of [['off', 'off'], ['on', 'on'], [false, 'on'], ['hidden', 'on']]) {
      localStorage.setItem('fastroads.settings', JSON.stringify({ halo: saved }));
      expect(loadSettings().halo).toBe(now);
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

describe('settings definitions', () => {
  it('give every setting a default among its options', () => {
    for (const k of SETTING_KEYS) expect(SETTING_DEFS[k].options.map(([v]) => v)).toContain(DEFAULT_SETTINGS[k]);
  });
  it('name only real actions in their hints', () => {
    for (const k of SETTING_KEYS) for (const [, a] of (SETTING_DEFS[k].hint ?? '').matchAll(/\{(\w+)\}/g)) expect(Object.keys(ACTIONS)).toContain(a);
  });
  it('step sliders to their ends and wrap the others round', () => {
    expect(nextOption('volume', 100, 1)).toBe(100);
    expect(nextOption('volume', 0, -1)).toBe(0);
    expect(nextOption('volume', 50, 1)).toBe(60);
    expect(nextOption('units', 'mph', 1)).toBe('kmh');
    expect(nextOption('camera', 'onboard', -1)).toBe('far');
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
  it('keep valid saved actions, drop invalid ones and a key bound twice', () => {
    localStorage.setItem('fastroads.keys', JSON.stringify({ throttle: ['KeyI', null], brake: ['KeyK', 7], camera: ['KeyI', 'Escape'], left: 'KeyJ' }));
    const b = loadBindings();
    expect(b.throttle).toEqual(['KeyI', null]);
    expect(b.brake).toEqual(DEFAULT_BINDINGS.brake);    // 7 is not a key
    expect(b.camera).toEqual(DEFAULT_BINDINGS.camera);  // Esc can't be bound
    expect(b.left).toEqual(DEFAULT_BINDINGS.left);
  });
  it('move a key to its new action, and never bind Esc', () => {
    let b = bindKey(DEFAULT_BINDINGS, 'camera', 1, 'KeyW');
    expect(b.camera).toEqual(['KeyC', 'KeyW']);
    expect(b.throttle).toEqual([null, 'ArrowUp']);
    b = bindKey(b, 'camera', 0, null);
    expect(b.camera).toEqual([null, 'KeyW']);
    expect(bindKey(b, 'help', 0, 'Escape')).toEqual(b);
    saveBindings(b);
    expect(loadBindings()).toEqual(b);
    expect(DEFAULT_BINDINGS.throttle).toEqual(['KeyW', 'ArrowUp']);   // the defaults are never changed in place
  });
  it('give an action added since the save its default key, unless the save already uses that key', () => {
    expect(DEFAULT_BINDINGS.ers).toEqual(['KeyG', null]);
    const old = { v: 2, ...Object.fromEntries(Object.entries(DEFAULT_BINDINGS).filter(([a]) => a !== 'ers')) };
    localStorage.setItem('fastroads.keys', JSON.stringify(old));
    expect(loadBindings()).toEqual(DEFAULT_BINDINGS);
    localStorage.setItem('fastroads.keys', JSON.stringify({ ...old, help: ['KeyG', null] }));
    const b = loadBindings();
    expect(b.help).toEqual(['KeyG', null]);
    expect(b.ers).toEqual([null, null]);
    expect(bindKey(b, 'ers', 1, 'KeyJ').ers).toEqual([null, 'KeyJ']);   // rebindable as any other
  });
  // Version 1 (no `v`): gearbox G, sound M, look behind B, and no ERS action.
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
    expect(loadBindings()).toEqual(b);                 // the same again on the next load
    saveBindings(b);                                   // and once saved (as version 2)
    expect(JSON.parse(localStorage.getItem('fastroads.keys')!).v).toBe(2);
    expect(loadBindings()).toEqual(b);
  });
  it('keep the keys a version 1 save chose itself', () => {
    // gearbox moved to X by the player: kept, and G is free for ERS; sound and look behind on the old defaults move
    localStorage.setItem('fastroads.keys', JSON.stringify({ ...V1, gearbox: ['KeyX', null] }));
    let b = loadBindings();
    expect([b.gearbox, b.ers, b.mute, b.lookBack]).toEqual([['KeyX', null], ['KeyG', null], ['KeyB', null], ['ShiftLeft', 'ShiftRight']]);
    noKeyTwice(b);
    // G given to the camera, B to the help, Shift to shift down: the player's keys win, the moved defaults give way
    localStorage.setItem('fastroads.keys', JSON.stringify({ ...V1, camera: ['KeyC', 'KeyG'], help: ['KeyB', null], shiftDown: ['ShiftLeft', null] }));
    b = loadBindings();
    expect([b.camera, b.help, b.shiftDown]).toEqual([['KeyC', 'KeyG'], ['KeyB', null], ['ShiftLeft', null]]);
    expect([b.gearbox, b.ers, b.mute, b.lookBack]).toEqual([['KeyM', null], [null, null], [null, null], [null, 'ShiftRight']]);
    noKeyTwice(b);
    expect(loadBindings()).toEqual(b);
    // a version 2 save that chose an old default (G for the gearbox) keeps it
    saveBindings(bindKey(DEFAULT_BINDINGS, 'gearbox', 0, 'KeyG'));
    b = loadBindings();
    expect([b.gearbox, b.ers]).toEqual([['KeyG', null], [null, null]]);
    noKeyTwice(b);
  });
  it('label keys briefly', () => {
    expect(['KeyW', 'Digit3', 'ArrowLeft', 'Numpad8', 'ShiftLeft', 'Space', 'F5'].map(keyLabel)).toEqual(['W', '3', '←', 'Num 8', 'L Shift', 'Space', 'F5']);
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
