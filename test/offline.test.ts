import { describe, expect, it, vi } from 'vitest';
import { autopilot } from '../src/autopilot';
import type { CarId } from '../src/cars';
import { DT } from '../src/config';
import { PRESETS, withPreset } from '../src/lobby';
import { Multiplayer } from '../src/multiplayer';
import type { RoomSettings } from '../src/net';
import { AiField } from '../src/aiField';
import { type FieldPort, OfflineRace } from '../src/offline';
import { skillPace, type Skill } from '../src/offlinePrefs';
import { TRACKS, type TrackId } from '../src/tracks';
import { session } from './harness';
import { FAST } from './weekendRoom';

// Race vs AI, its field on this thread instead of in a worker, stepped as game.ts does.
const TRACK: TrackId = 'spielberg';

async function race(opponents: number, { skill = 'hard' as Skill, car = 'lcf1' as CarId } = {}) {
  const h = await session(car, { flying: true, track: TRACK });
  const field = new AiField({ track: h.track, def: TRACKS[TRACK], seed: 7, relay: FAST });
  const port: FieldPort = { post: (m) => port.onReply?.(field.step(m)), onReply: null, onError: null, close: () => {} };
  const off = await OfflineRace.open({ def: TRACKS[TRACK], name: 'Player', car, opponents, skill }, port);
  const mp = new Multiplayer(off.player, h.session, TRACKS[TRACK]);
  off.attach(mp);
  const net = off.player, w = mp.weekend;
  const step = (running = true) => {
    off.frame(DT, running);
    mp.update(off.t, !running);
    if (!running) { mp.idle(off.t); off.post(); return; }
    if (w.pitAdvice) w.setPitRequest(true);
    off.tow();
    mp.tick(autopilot(h.session.car, h.track, 0, w.pitPlan), true, off.t);
    off.post();
  };
  const run = (seconds: number, until?: () => boolean) => { for (let k = 0, n = Math.round(seconds / DT); k < n; k++) { step(); if (until?.()) return; } };
  const set = (s: Partial<RoomSettings>) => { net.setSettings({ ...net.settings, ...s }); run(0.05); };
  run(0.5, () => off.filled);
  expect(off.filled).toBe(true);
  return { h, field, off, mp, net, w, step, run, set };
}

describe('Race vs AI', () => {
  it('races a weekend against the AI: grid, lights, every mandatory stop, the classification', async () => {
    const r = await race(2);
    const { field, net } = r;
    r.set({ ...withPreset(net.settings, PRESETS[0]), raceLaps: 2, pitStops: 1, tyreWear: 5 });
    net.startWeekend();
    r.run(0.1);
    expect(net.session.phase).toBe('race');
    expect(net.session.grid).toHaveLength(3);
    // held on the grid until the lights go out, then racing
    r.run(0.5);
    for (const b of field.bots) { expect(b.mp.weekend.held).toBe(true); expect(Math.abs(b.session.car.speedF)).toBeLessThan(0.5); }
    let recoveries = 0;
    r.run(600, () => {
      for (const b of field.bots) if (b.mp.weekend.recovering > 4.99) recoveries++;
      return net.session.phase === 'lobby';
    });
    expect(net.standingsFinal).toBe(true);
    expect(recoveries).toBe(0);
    const st = net.standings;
    expect(st).toHaveLength(3);
    for (const x of st) {
      expect(x.status, x.name).toBe('finished');
      expect(x.laps, x.name).toBe(2);
      expect(x.pits, x.name).toBe(1);
      expect(x.penalty, x.name).toBe(0);
    }
    // the AI's timing kept nothing (no storage), and their paces are the difficulty's field
    for (const b of field.bots) {
      expect(b.session.timing.persist).toBe(false);
      expect(b.racer.pace).toBeLessThanOrEqual(skillPace('hard') + 1e-9);
      expect(b.racer.pace).toBeGreaterThanOrEqual(skillPace('hard') * 0.92 - 1e-9);
    }
  }, 120_000);

  it('stops with the game: the clock, the relay and the AI cars wait while paused', async () => {
    const r = await race(2);
    const { field, off, net } = r;
    r.set({ ...withPreset(net.settings, PRESETS[0]), raceLaps: 3 });
    net.startWeekend();
    r.run(7);   // (lights out after 1 s of grid, 4 s of lights coming on and 0.2-0.4 s more: racing)
    expect(field.bots.every((b) => !b.mp.weekend.held)).toBe(true);
    const t = off.t, start = net.session.start, at = field.bots.map((b) => b.session.car.pos.clone()), sim = field.bots.map((b) => b.session.simTime);
    for (let k = 0; k < 600; k++) r.step(false);
    expect(off.t).toBe(t);
    expect(net.session.start).toBe(start);
    field.bots.forEach((b, k) => { expect(b.session.simTime).toBe(sim[k]); expect(b.session.car.pos.distanceTo(at[k])).toBe(0); });
    expect(net.status).toBe('joined');
    r.run(1);
    expect(off.t).toBeCloseTo(t + 1, 6);
    field.bots.forEach((b, k) => expect(b.session.car.pos.distanceTo(at[k])).toBeGreaterThan(10));
  }, 60_000);

  it('gives the player the tow of an AI car ahead in a race, and takes it away on leaving', async () => {
    const { h, field, off, net, run, set } = await race(1);
    const tow = vi.spyOn(h.session.car, 'setTow'), last = () => tow.mock.lastCall![0];
    set({ ...withPreset(net.settings, PRESETS[0]), raceLaps: 3 });
    expect(last()).toBe(1);
    net.startWeekend();
    run(18);
    const ahead = field.bots[0].session.car;
    h.session.placeCar(ahead.proj.s - 15, ahead.proj.lat, ahead.speedF);
    run(0.1);
    expect(last()).toBeLessThan(0.95);
    off.close();
    expect(last()).toBe(1);
  }, 60_000);
});
