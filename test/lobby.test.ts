import { describe, expect, it } from 'vitest';
import { presetOf, PRESETS, raceSettings, ROOM_FIELDS, tyreLaps, tyreLifeShort, withPreset } from '../src/lobby';
import { defaultSettings, normaliseSettings, type RoomSettings, SETTING_RANGES } from '../src/net';
import { decodeMessage, encodeMessage } from '../src/net/protocol';
import { TRACKS, type TrackId } from '../src/tracks';

// The menu's side of multiplayer without a browser: room codes, invite links, the tab's seat, the weekend settings
// as menu controls, presets, the session in words, results tables, and what the menu keeps between events.

describe('the weekend settings as menu controls', () => {
  const s0 = defaultSettings('melbourne');
  it('offer only values the relay keeps as they are (normaliseSettings), the defaults among them', () => {
    for (const f of ROOM_FIELDS) {
      expect(f.options.length).toBeGreaterThan(1);
      expect(f.options.map(([v]) => v)).toContain(s0[f.key]);
      for (const [v] of f.options) {
        const s = { ...s0, qualifying: 'timed' as const, [f.key]: v };
        expect(normaliseSettings(s)[f.key]).toBe(v);
      }
      if (f.key in SETTING_RANGES) {
        const [lo, hi] = SETTING_RANGES[f.key as keyof typeof SETTING_RANGES];
        expect(f.options[0][0]).toBe(lo); expect(f.options.at(-1)![0]).toBe(hi);
      }
    }
  });
});

describe('presets', () => {
  const CIRCUITS = Object.keys(TRACKS) as TrackId[];
  const KEYS = (Object.keys(defaultSettings('melbourne')) as (keyof RoomSettings)[]).filter((k) => k !== 'circuit' && k !== 'car');
  it('set every option but the circuit and the car, and survive the relay (normaliseSettings and the wire) at every circuit', () => {
    for (const p of PRESETS) {
      expect([...Object.keys(p.settings), 'tyreWear'].sort()).toEqual([...KEYS].sort());
      for (const id of CIRCUITS) {
        const s = withPreset({ ...defaultSettings(id), car: 'lcgt3' }, p);
        expect(normaliseSettings(s)).toEqual(s);
        expect(s.circuit).toBe(id);
        expect(s.car).toBe('lcgt3');
        expect(presetOf(s)).toBe(p);
        const m = decodeMessage(encodeMessage({ type: 'settings', settings: s }));
        expect(m.ok && m.msg.type === 'settings' && m.msg.settings).toEqual(s);
      }
    }
    expect(new Set(PRESETS.map((p) => p.name)).size).toBe(PRESETS.length);
    for (const p of PRESETS) expect(p.blurb.length).toBeLessThan(70);
  });
  it('wear the tyres so the race wants the stops they make every car stop, at every circuit', () => {
    // (life of the race tyre as a share of the race: README's numbers through a stint model, lobby.ts presets)
    const bounds: Record<number, [number, number]> = { 0: [1.15, 1.75], 1: [0.5, 0.85], 2: [0.35, 0.6] };
    for (const p of PRESETS) for (const id of CIRCUITS) for (const car of ['lcf1', 'lcgt3', 'drift']) {
      const s = withPreset({ ...defaultSettings(id), car }, p), N = s.raceLaps, k = s.pitStops;
      const [lo, hi] = bounds[k];
      const slick = tyreLaps(p.tyre, s.tyreWear, id);
      expect(slick / N, `${p.id} at ${id}`).toBeGreaterThanOrEqual(lo);
      expect(slick / N, `${p.id} at ${id}`).toBeLessThanOrEqual(hi);
      const one = tyreLaps('allweather', s.tyreWear, id);   // the drift car's one tyre: enough sets for the stops, not fewer
      expect(one * (k + 1)).toBeGreaterThan(N);
      if (k > 0) expect(one).toBeLessThan(N * 1.25);
      if (car === 'drift') expect(tyreLifeShort(s)).toMatch(/^Tyres ~/);
    }
    expect(PRESETS.map((p) => [p.id, p.settings.raceLaps, p.settings.pitStops])).toEqual(
      [['quick', 5, 0], ['sprint', 8, 0], ['gp', 15, 1], ['endurance', 25, 2], ['wet', 10, 0]]);
    expect(tyreLaps('soft', 1, 'melbourne')).toBeCloseTo(43, 6);
  });
});


describe('Race vs AI settings', () => {
  it('keep the chosen format at another circuit, with its tyre wear for that length', () => {
    const quick = PRESETS.find((p) => p.id === 'quick')!;
    const saved = withPreset({ ...defaultSettings('monaco'), car: 'lcf1' }, quick);
    const s = raceSettings(saved, 'spa', 'lcgt3');
    expect(s).toMatchObject({ circuit: 'spa', car: 'lcgt3' });
    expect(presetOf(s)).toBe(quick);
    expect(presetOf(raceSettings(null, 'spa', 'lcf1'))).not.toBeNull();
  });
});
