import type { CarId } from './carList';
import type { Launch, NetStatus } from './menu';
import type { NetClient } from './net';
import type { Joined } from './netGame';
import { loadNetPrefs, loadSeat, defaultServer, randomName, saveNetPrefs } from './netPrefs';
import type { TrackId } from './tracks';

export type NetModule = typeof import('./netGame');
export const serverFor = (fromLink = '') => fromLink || loadNetPrefs().server || defaultServer();

// Two frames: the loading screen is on the screen before the build holds up the page.
export const painted = () => new Promise<void>((r) => { if (document.hidden) r(); else requestAnimationFrame(() => requestAnimationFrame(() => r())); });

// A launch left for the next page (another circuit), in this tab only.
const LAUNCH_KEY = 'fastroads.launch';
export function leaveLaunch(l: Launch) { try { sessionStorage.setItem(LAUNCH_KEY, JSON.stringify(l)); } catch { /* storage unavailable: the next page shows the menu */ } }
export function takeLaunch(): Launch | null {
  try {
    const l = JSON.parse(sessionStorage.getItem(LAUNCH_KEY) ?? 'null') as Launch | null;
    sessionStorage.removeItem(LAUNCH_KEY);
    return l && ['trial', 'ai', 'create'].includes(l.kind) ? l : null;
  } catch { return null; }
}

// Into a room: joined (with this tab's seat, if it has one there), or created (a made-up code, or the one given).
export type Reached = { ok: true; mod: NetModule; net: NetClient } | { ok: false; text: string; offer?: NetStatus['offer']; room?: string };
export async function reachRoom(l: Launch & { kind: 'join' | 'create' }, server: string, circuit: TrackId, car: CarId): Promise<Reached> {
  const mod = await import('./netGame').catch(() => null);
  if (!mod) return { ok: false, text: 'Multiplayer failed to load.', offer: 'reload', room: l.room };
  const o = { server, name: netName(), car, circuit };
  const r: Joined = l.kind === 'create' ? await mod.createRoom(o, l.room, l.room ? 1 : 5)
    : await mod.connect({ ...o, room: l.room, mode: 'join', token: loadSeat(l.room, server) ?? undefined });
  return r.ok ? { ok: true, mod, net: r.net } : { ok: false, text: r.text, offer: r.offer, room: l.room };
}

// The player's name in rooms: the saved one, or one made up (and saved) the first time.
export function netName(): string {
  const p = loadNetPrefs();
  if (p.name.trim()) return p.name.trim();
  const name = randomName();
  saveNetPrefs({ ...p, name });
  return name;
}
