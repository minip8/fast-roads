// One-shot qualifying in the game (src/weekend.ts): the entrants wait in the pit lane and go out one at a time,
// ONE_SHOT_GAP s apart in the session's order, each only once the start spot is clear; a car whose lap is done goes
// back to the pits.
import { describe, expect, test } from 'vitest';
import { CAR_REASON, ONE_SHOT_GAP, oneShotRelease } from '../src/net';
import { inPitLane } from '../src/track';
import { type Client, distXZ, FAST, Room } from './weekendRoom';

const inLane = (c: Client) => inPitLane(c.s.track, c.s.car.pos.x, c.s.car.pos.z);
const serverT = (c: Client, room: Room) => c.mp.net.serverTime(room.t);

// Each entrant's release (relay time), recorded as it happens; and at every tick, how many cars were out of the pit
// lane at once.
function watch(room: Room, cs: Client[]) {
  const released = new Map<string, number>();
  let mostOut = 0;
  const every = () => {
    let out = 0;
    for (const c of cs) {
      const w = c.mp.weekend;
      if (w.phase !== 'qualifying') continue;
      if (!released.has(c.name) && !w.held && !w.finished) released.set(c.name, serverT(c, room));
      if (!inLane(c)) out++;
    }
    mostOut = Math.max(mostOut, out);
  };
  return { released, every, mostOut: () => mostOut };
}

describe('one-shot qualifying', () => {
  test('two entrants: out one at a time from the pit lane, one lap each, back to the pits; a wet race on wets; a joiner spectates', async () => {
    const room = new Room();
    const a = await room.join('Ann', 'lcf1', 'create'), b = await room.join('Ben', 'lcgt3');
    room.run(0.3);
    a.mp.net.setSettings({ practice: 0, qualifying: 'oneShot', raceLaps: 1, weather: 'wet', tyreWear: 5 });
    room.run(0.3);
    a.mp.net.startWeekend();
    room.until(() => [a, b].every((c) => c.mp.weekend.phase === 'qualifying'), 2, 'qualifying');
    room.run(0.2);
    const s = a.mp.net.session;
    expect(s.end).toBe(s.goAt! + ONE_SHOT_GAP + FAST.oneShotLimit!);
    for (const c of [a, b]) {
      expect(c.mp.weekend.held).toBe(true);
      expect(Math.abs(c.s.car.speedF)).toBeLessThan(0.2);
      expect(inLane(c)).toBe(true);
      expect(c.mp.weekend.lapState).toEqual({ text: 'IN THE PITS', clock: false });
      expect(c.mp.weekend.reason).toBe(CAR_REASON.pits);
      // the relay's weather in the physics: a wet track, and wets fitted for it
      expect(c.s.conditions.wetness).toBeGreaterThan(0.6);
      expect(c.s.car.compound.id).toBe('wet');
    }
    expect(distXZ(a.s.car.pos, b.s.car.pos)).toBeGreaterThan(6);
    expect(a.mp.takeNotices().find((n) => n.text === 'ONE-SHOT QUALIFYING')?.sub).toMatch(/you go out 1st of 2/);
    expect(b.mp.takeNotices().find((n) => n.text === 'ONE-SHOT QUALIFYING')?.sub).toMatch(/you go out 2nd of 2, in 2\d s/);
    expect(b.mp.weekend.oneShotIn(room.t)).toBeGreaterThan(ONE_SHOT_GAP);
    const w = watch(room, [a, b]);
    room.until(() => !a.mp.weekend.held, 3, 'the first release');
    room.run(0.1, w.every);
    // Ann at the start spot at speed, Ben still waiting; Ben's HUD names Ann on track
    expect(a.s.car.speedF).toBeGreaterThan(12); expect(a.mp.noCollide).toBe(true);
    expect(Math.abs(a.s.car.proj.s - a.s.startS)).toBeLessThan(20);
    expect(b.mp.weekend.held).toBe(true); expect(inLane(b)).toBe(true);
    room.run(0.5, w.every);
    expect(b.mp.weekend.oneShotRunners(room.t).map((r) => r.state)).toEqual(['out', 'waiting']);
    room.hopLap(a, 0.4);
    room.run(0.2, w.every);
    expect(a.mp.stats.lapsSent).toBe(1);
    expect(a.mp.weekend.finished).toBe(true);
    expect(inLane(a)).toBe(true); expect(a.mp.weekend.held).toBe(true);
    expect(a.mp.weekend.lapState).toEqual({ text: 'SESSION OVER', clock: false });
    room.hopLap(a, 0.4, false);
    expect(a.mp.stats.lapsSent).toBe(1);
    room.run(0.5, w.every);
    expect(b.mp.weekend.oneShotRunners(room.t).map((r) => r.state)).toEqual(['done', 'waiting']);
    room.until(() => !b.mp.weekend.held, ONE_SHOT_GAP + 1, 'the second release');
    room.run(0.1, w.every);
    expect(w.released.get('Ben')! - oneShotRelease(s, b.mp.net.selfId)!).toBeLessThan(0.1);
    expect(w.released.get('Ben')! - w.released.get('Ann')!).toBeGreaterThan(ONE_SHOT_GAP - 0.2);
    room.hopLap(b, 0.5);
    room.until(() => a.mp.weekend.phase === 'race', 5, 'the race');
    expect(a.mp.net.session.grid.map((id) => a.mp.net.players.get(id)!.name)).toEqual(['Ann', 'Ben']);
    room.until(() => a.mp.weekend.raceStage === 'racing', 10, 'lights out');
    for (const x of [a, b]) expect(x.mp.takeNotices().filter((n) => /Drive-through/.test(n.text))).toEqual([]);
    const c = await room.join('Cat', 'drift');
    room.run(0.5);
    expect(c.mp.weekend.spectator).toBe(true);
    expect(c.mp.weekend.reason).toBe(CAR_REASON.spectator);
    expect(inPitLane(c.s.track, c.s.car.pos.x, c.s.car.pos.z)).toBe(false);
    room.hopLap(c, 0.4);
    expect(c.mp.stats.lapsSent).toBe(1);   // counted by us, but NetClient does not send a spectator's laps
    expect(a.mp.net.standings.map((st) => st.name)).toEqual(['Ann', 'Ben']);
  }, 120_000);
});
