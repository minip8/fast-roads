// The time trial's lead-in (src/leadIn.ts) run headless, as the game runs it: the session at the circuit, a lead-in
// begun, the session ticked with the lead-in's input until the handover at the start spot.
import { expect, it } from 'vitest';
import type { CarId } from '../src/cars';
import { DT } from '../src/config';
import { LeadIn, LIGHTS } from '../src/leadIn';
import { TRACKS, type TrackId } from '../src/tracks';
import type { DriveInput } from '../src/vehicle';
import { session } from './harness';

const PLAYER: DriveInput = { throttle: 1, brake: 0, steer: 1, analog: false, steerAngle: null };   // ignored throughout

export interface LeadRun {
  handedOver: boolean;      // reached the start spot (no reset on the way)
  secs: number;             // how long the lead-in took
  estimate: number;         // ...and its estimate (LeadSpot.secs)
  kmh: number;              // the speed at the handover...
  flying: number;           // ...and the car's TrackDef.flying there (km/h)
  placedKmh: number;        // the speed it was placed at
  nearWall: number;         // how close the car's centre came to a barrier (m)
  out: boolean;             // all four wheels off the track at some point
  lightsOn: number[];       // when each light came on (s into the lead-in)
  lat: number;              // the car's offset from the centreline at the handover (m)
  overshoot: number;        // m past the start spot at the handover
}

export async function runLeadIn(car: CarId, track: TrackId, setup?: (lead: LeadIn, s: Awaited<ReturnType<typeof session>>) => void): Promise<LeadRun & { lead: LeadIn; ses: Awaited<ReturnType<typeof session>> }> {
  const h = await session(car, { track, flying: true }), s = h.session, tr = h.track;
  const lead = new LeadIn(s);
  setup?.(lead, h);
  lead.begin();
  const t0 = s.simTime, lightsOn: number[] = [], placedKmh = s.car.speedF * 3.6;
  let nearWall = Infinity, out = false, handedOver = false;
  for (let k = 0; k < 20 / DT && lead.active; k++) {
    s.tick(lead.input(PLAYER), true);
    handedOver = lead.afterTick();
    const c = s.car, p = c.proj;
    if ((p.lat > 0 ? tr.barLValid : tr.barRValid)[p.i]) nearWall = Math.min(nearWall, (p.lat > 0 ? tr.barL : tr.barR)[p.i] - Math.abs(p.lat));
    out ||= c.wheels.every((w) => w.out);
    while (lightsOn.length < Math.min(LIGHTS, lead.lit)) lightsOn.push(s.simTime - t0);
  }
  const c = s.car;
  return { handedOver, secs: s.simTime - t0, estimate: lead.spot!.secs, kmh: c.speedF * 3.6, flying: TRACKS[track].flying[car], placedKmh, nearWall, out, lightsOn,
    lat: c.proj.lat, overshoot: c.proj.s - s.startS, lead, ses: h };
}

// Every circuit's lead-in in a car (test/leadIn-<car>.test.ts): the autopilot reaches the start spot with no reset,
// never near a wall, on the track, in about the time planned (4 to 7 s), all five lights on before they go out, at
// about the car's flying speed there (read at run time: TrackDef.flying moves with the physics).
export function leadInCircuits(car: CarId) {
  for (const id of Object.keys(TRACKS) as TrackId[]) {
    it(`${car} is driven to ${id}'s start spot`, async () => {
      const r = await runLeadIn(car, id), timing = r.ses.timing;
      expect(r.handedOver).toBe(true);
      expect(r.secs).toBeGreaterThan(3.5);
      expect(r.secs).toBeLessThan(7.6);
      expect(Math.abs(r.secs - r.estimate)).toBeLessThan(0.75);
      expect(r.nearWall).toBeGreaterThan(2);
      expect(r.out).toBe(false);
      expect(Math.abs(r.kmh - r.flying)).toBeLessThan(5);
      expect(Math.abs(r.lat)).toBeLessThan(4);
      expect(r.lightsOn.length).toBe(LIGHTS);
      expect(r.lightsOn[LIGHTS - 1]).toBeLessThan(r.secs - 0.4);   // (the last light on a moment before they go out)
      expect(timing.lapStart).toBeNull();
      expect(timing.valid && !timing.nextInvalid).toBe(true);
    });
  }
}
