// Best times in localStorage, one store for each circuit and car (timing.ts keeps them; the menu shows them).
export const GHOST_SUFFIX = '.ghost';   // the best lap's recording is beside its times (ghost.ts)
export type SectorTimes = (number | null)[];

export interface BestStore {
  bestLap: number | null;
  bestSectors: SectorTimes;
  bestTrace: number[] | null;                    // elapsed time at every 10 m of the best lap (for the live delta)
  bestLapSectors: SectorTimes | null;
}

export const emptyStore = (): BestStore => ({ bestLap: null, bestSectors: [null, null, null], bestTrace: null, bestLapSectors: null });
export function loadStore(key: string): BestStore {
  const empty = emptyStore();
  try {
    const s: unknown = JSON.parse(localStorage.getItem(key) ?? 'null');
    const store = s && typeof s === 'object' ? { ...empty, ...s } : null;
    if (isBestStore(store)) return store;
  } catch { /* storage unavailable or corrupt */ }
  return empty;
}
const isTime = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v > 0;
const isSectors = (v: unknown) => Array.isArray(v) && v.length === 3 && v.every((t) => t === null || isTime(t));
function isBestStore(s: object | null): s is BestStore {
  if (!s) return false;
  const b = s as Record<keyof BestStore, unknown>;
  return (b.bestLap === null || isTime(b.bestLap)) && isSectors(b.bestSectors)
    && (b.bestTrace === null || (Array.isArray(b.bestTrace) && b.bestTrace.every((t) => t === null || Number.isFinite(t))))
    && (b.bestLapSectors === null || isSectors(b.bestLapSectors));
}
export function clearStore(key: string) {
  try { localStorage.removeItem(key); localStorage.removeItem(key + GHOST_SUFFIX); } catch { /* storage unavailable */ }
}
export function saveStore(key: string, s: BestStore) { try { localStorage.setItem(key, JSON.stringify(s)); } catch { /* storage unavailable */ } }
