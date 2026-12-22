// Headless game session for tests: the game's own Session (track, physics world, one car and lap timing), with no
// rendering.
import * as THREE from 'three';
import { autopilot } from '../src/autopilot';
import { CARS, type CarId } from '../src/cars';
import { DT } from '../src/config';
import { LcCar } from '../src/lc/lcCar';
import { Session } from '../src/sim';
import { loadCircuit } from '../src/circuit';
import type { Track } from '../src/track';
import { TRACKS, type TrackId } from '../src/tracks';
import type { DriveInput, Vehicle } from '../src/vehicle';

const tracks: Partial<Record<TrackId, Track>> = {};
export async function trackFor(id: TrackId): Promise<Track> {
  return tracks[id] ??= await loadCircuit(TRACKS[id]);
}

// Where a car starting at rest is put: on the start straight, this far before the line (m).
export const REST_BACK: Partial<Record<TrackId, number>> = { melbourne: 160, silverstone: 60 };

export async function session(carId: CarId, { tc = true, walls = true, track = 'melbourne' as TrackId, flying = false } = {}) {
  const def = TRACKS[track], tr = await trackFor(track), rest = REST_BACK[track];
  if (!flying && rest == null) throw new Error(`no REST_BACK for ${track}`);
  const s = new Session(tr, new THREE.Scene(), CARS[carId], flying ? def : { storeKey: def.storeKey, startBack: rest! });
  const { car, timing } = s;
  car.tc = tc;
  if (!walls && car instanceof LcCar) car.setBarriers(false);

  // Drive for `seconds`, or until `until()` is true after a tick; the default driver is the autopilot. Same ticks and
  // resets as the game loop.
  const drive = (seconds: number, driver?: ((car: Vehicle, t: number) => DriveInput) | null, until?: () => boolean) => {
    for (let k = 0, n = Math.round(seconds / DT); k < n; k++) {
      s.tick(driver ? driver(car, s.simTime) : autopilot(car, tr), !driver);
      if (until?.()) return;
    }
  };
  return { track: tr, car, timing, drive, session: s };
}
