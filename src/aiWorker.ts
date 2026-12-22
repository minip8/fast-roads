import { AiField, type FieldStep } from './aiField';
import { loadCircuit } from './circuit';
import { TRACKS, type TrackId } from './tracks';

// The AI field on a thread of its own: 19 cars' physics do not fit in a frame beside the drawing.
export interface FieldStart { track: TrackId; seed: number }

let field: Promise<AiField> | null = null;
onmessage = async ({ data }: MessageEvent<FieldStart | FieldStep>) => {
  try {
    if ('seed' in data) { field = loadCircuit(TRACKS[data.track]).then((track) => new AiField({ track, def: TRACKS[data.track], seed: data.seed })); await field; }
    else postMessage((await field!).step(data));
  } catch (err) { setTimeout(() => { throw err; }); }   // (an error in a promise would not reach the page's onerror)
};
