import type { RoomSettings } from './net/race';

// ============================================================================
// Race vs AI's choices, without the race itself (main.ts and menu.ts import this; offline.ts, the relay and the AI
// load only when a race is set up): how many AI drivers, how quick, and the weekend last set up, kept in localStorage
// (`fastroads.offline`). The page's address carries ?race=ai while the player is in one, so a reload (and the circuit
// changing, which reloads the page) sets it up again.
// ============================================================================
export const MAX_OPPONENTS = 19;
export const DEFAULT_OPPONENTS = 5;

// The difficulty: the quickest AI driver's pace (racer.ts: 1 is the autopilot's own lap, safe up to MAX_PACE 1.04).
export type Skill = 'easy' | 'medium' | 'hard' | 'expert';
export const SKILLS: readonly { id: Skill; name: string; pace: number; hint: string }[] = [
  { id: 'easy', name: 'Easy', pace: 0.9, hint: 'Brake early and take the corners gently.' },
  { id: 'medium', name: 'Medium', pace: 0.95, hint: 'Quick, with some time left on the table.' },
  { id: 'hard', name: 'Hard', pace: 1, hint: 'As quick as the autopilot.' },
  { id: 'expert', name: 'Expert', pace: 1.04, hint: 'Later braking and faster corners than the autopilot.' },
];
export const DEFAULT_SKILL: Skill = 'medium';
export const skillPace = (s: Skill) => (SKILLS.find((k) => k.id === s) ?? SKILLS[1]).pace;

export interface OfflinePrefs {
  opponents: number;            // 1..MAX_OPPONENTS
  skill: Skill;
  settings: Partial<RoomSettings> | null;   // the weekend last set up (circuit and car aside), or null: the default format
}

const KEY = 'fastroads.offline';
export const OFFLINE_PARAM = 'race', OFFLINE_VALUE = 'ai';

export const clampOpponents = (n: number) => Math.max(1, Math.min(MAX_OPPONENTS, Math.round(Number.isFinite(n) ? n : DEFAULT_OPPONENTS)));

export function loadOfflinePrefs(store: Pick<Storage, 'getItem'> | null = storage()): OfflinePrefs {
  const d: OfflinePrefs = { opponents: DEFAULT_OPPONENTS, skill: DEFAULT_SKILL, settings: null };
  try {
    const v: unknown = JSON.parse(store?.getItem(KEY) ?? 'null');
    if (!v || typeof v !== 'object') return d;
    const o = v as Record<string, unknown>;
    if (typeof o.opponents === 'number' && Number.isFinite(o.opponents)) d.opponents = clampOpponents(o.opponents);
    if (SKILLS.some((k) => k.id === o.skill)) d.skill = o.skill as Skill;
    // (the relay normalises whatever is sent: a field it does not know, or out of range, cannot do harm)
    if (o.settings && typeof o.settings === 'object' && !Array.isArray(o.settings)) d.settings = o.settings as Partial<RoomSettings>;
  } catch { /* storage unavailable or corrupt */ }
  return d;
}
export function saveOfflinePrefs(p: OfflinePrefs, store: Pick<Storage, 'setItem'> | null = storage()) {
  try { store?.setItem(KEY, JSON.stringify(p)); } catch { /* storage unavailable */ }
}

// Whether the page's address asks for Race vs AI (?race=ai).
export const offlineFromUrl = (params: URLSearchParams) => params.get(OFFLINE_PARAM) === OFFLINE_VALUE;
// The page's address with ?race=ai (on) or without it; other parameters are kept.
export function offlineUrl(on: boolean): string {
  const u = new URL(location.href);
  if (on) u.searchParams.set(OFFLINE_PARAM, OFFLINE_VALUE); else u.searchParams.delete(OFFLINE_PARAM);
  return u.toString();
}

function storage(): Storage | null { try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch { return null; } }
