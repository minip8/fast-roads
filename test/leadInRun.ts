import type { CarId } from '../src/cars';
import { DT } from '../src/config';
import { LeadIn, LIGHTS } from '../src/leadIn';
import { TRACKS, type TrackId } from '../src/tracks';
import type { DriveInput } from '../src/vehicle';
import { session } from './harness';

const PLAYER: DriveInput = { throttle: 1, brake: 0, steer: 1, analog: false, steerAngle: null };

export interface LeadRun {
  handedOver: boolean;
  secs: number;
  estimate: number;
  kmh: number;
  flying: number;           // ...and the car's TrackDef.flying there (km/h)
  placedKmh: number;
  nearWall: number;         // how close the car's centre came to a barrier (m)
  out: boolean;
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
