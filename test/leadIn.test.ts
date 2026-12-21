import { describe, expect, it } from 'vitest';
import { DT } from '../src/config';
import { LeadIn, LIGHTS } from '../src/leadIn';
import { LcCar } from '../src/lc/lcCar';
import type { DriveInput, Vehicle } from '../src/vehicle';
import { session } from './harness';
import { runLeadIn } from './leadInRun';

// The time trial's lead-in (src/leadIn.ts) as a state machine, at Melbourne.
const PLAYER: DriveInput = { throttle: 0.3, brake: 0.2, steer: -1, analog: false, steerAngle: null };
const pose = (c: Vehicle) => [c.pos.x, c.pos.y, c.pos.z, c.speedF, c.quat.y, c.gear];

describe('lead-in', () => {
  it('lights one after another, evenly, and hands over at the start spot', async () => {
    const r = await runLeadIn('lcgt3', 'melbourne');
    expect(r.handedOver).toBe(true);
    expect(r.lightsOn).toHaveLength(LIGHTS);
    // evenly: a sixth of the lead-in apart (the last gap is the hold before lights out)
    const gaps = [r.lightsOn[0], ...r.lightsOn.slice(1).map((t, k) => t - r.lightsOn[k]), r.secs - r.lightsOn[LIGHTS - 1]];
    for (const g of gaps) expect(g).toBeCloseTo(r.secs / (LIGHTS + 1), 0);
    expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThan(0.3);
    expect(r.overshoot).toBeGreaterThanOrEqual(0);
    expect(r.overshoot).toBeLessThan(r.kmh / 3.6 * DT + 0.5);
    expect(r.lead.active).toBe(false);
    expect(r.lead.lit).toBe(0);
    expect(r.lead.outAt).toBeCloseTo(r.ses.session.simTime, 6);
    // the player's input is ignored until then, and is the input from then on
    expect(r.lead.input(PLAYER)).toBe(PLAYER);
  });

  it('places the car as a fresh car and hands it over with the start spot\'s tyres and brakes', async () => {
    const r = await runLeadIn('lcf1', 'melbourne'), car = r.ses.session.car as LcCar;
    const placed = await session('lcf1', { flying: true });   // today's start, at the start spot
    const tyres = (c: Vehicle) => c.tyres!.wheels.map((w) => [w.surfaceC, w.coreC, w.pressurePsi, w.brakeC, ...w.bandsC]);
    expect(tyres(car)).toEqual(tyres(placed.car));
    expect(r.ses.timing.lapStart).toBeNull();
  });

  it('starts again on a restart during it, and is ended by any other placement', async () => {
    const h = await session('drift', { flying: true }), s = h.session, lead = new LeadIn(s);
    lead.begin();
    const spot = pose(s.car);
    for (let k = 0; k < 3 / DT; k++) { s.tick(lead.input(PLAYER), true); lead.afterTick(); }
    expect(lead.lit).toBeGreaterThan(1);
    lead.begin();
    expect(pose(s.car)).toEqual(spot);
    expect(lead.lit).toBe(0);
    expect(lead.active).toBe(true);
    // put back at the start spot by the session (a stuck car): the start without a lead-in, the player driving
    s.restart();
    expect(lead.afterTick()).toBe(false);
    expect(lead.active).toBe(false);
    expect(lead.outAt).toBeNull();
    expect(lead.input(PLAYER)).toBe(PLAYER);
  });

  it('runs with the hybrid on and gives the conditions and a full battery back at the handover', async () => {
    const h = await session('lcf1', { track: 'jeddah', flying: true }), s = h.session, lead = new LeadIn(s);
    expect(s.conditions.ers).toBe(false);
    lead.begin();
    expect(s.conditions.ers).toBe(true);
    let low = 1, handed = false;
    for (let k = 0; k < 20 / DT && !handed; k++) { s.tick(lead.input(PLAYER), true); low = Math.min(low, s.car.battery!); handed = lead.afterTick(); }
    expect(handed).toBe(true);
    expect(low).toBeLessThan(0.99);
    expect([s.conditions.ers, s.car.ersAllowed, s.car.battery]).toEqual([false, false, 1]);
    h.drive(3);
    expect(s.car.battery).toBe(1);
    // cancelled on the way, the conditions are the session's own again (here with the hybrid on: ?ers=1)
    s.setConditions({ ers: true });
    lead.begin();
    for (let k = 0; k < 1 / DT; k++) { s.tick(lead.input(PLAYER), true); lead.afterTick(); }
    lead.cancel();
    expect(s.conditions.ers).toBe(true);
    s.setConditions({ ers: false });
    lead.begin(); lead.begin();                          // (R during a lead-in: the second keeps the first's)
    lead.cancel();
    expect(s.conditions.ers).toBe(false);
  });
});
