// fast-roads: not LibreCorsa's file. Their src/lib/text.ts looks up the words their UI shows (labels of the realism
// levels and track grip levels in sim-realism.ts and track-evolution.ts) in their message catalogue, which is not
// vendored. The car physics never shows words: this stand-in returns the key.
export const text = (key: string): string => key;
