import type { FieldReply, FieldStep } from './aiField';
import type { FieldStart } from './aiWorker';
import { CARS, type CarId } from './cars';
import type { Multiplayer } from './multiplayer';
import { clampOpponents, type Skill } from './offlinePrefs';
import { NetClient } from './net';
import type { Transport, TransportState } from './net/transport';
import { remoteTraffic, towOf, trafficOf, type Traffic } from './racer';
import type { TrackPos } from './track';
import type { TrackDef } from './tracks';

const OFFLINE_ROOM = 'AI';
const OPEN_SECS = 30;

interface OfflineOptions {
  def: TrackDef;
  name: string; car: CarId;     // the player's
  opponents: number; skill: Skill;
  seed?: number;
}

// Where the field runs: a worker in the game, the same thread in the tests.
export interface FieldPort {
  post(m: FieldStep): void;
  onReply: ((r: FieldReply) => void) | null;
  onError: ((why: string) => void) | null;
  close(): void;
}

// Race vs AI, the page's side: the player's client (the room's host) and the race clock. The room and the AI drivers
// are in the field (aiField.ts).
export class OfflineRace {
  t = 0;                        // the race clock (s): runs only while the game does
  readonly player: NetClient;
  opponents: number;
  skill: Skill;
  private mp: Multiplayer | null = null;
  private running = false;
  private waiting = false;      // for the last step's answer: a slow field gets fewer, longer steps rather than a queue
  private last: FieldReply | null = null;
  private readonly link = new FieldLink();
  private readonly seen = new Map<number, { at: TrackPos; car: Traffic }>();   // the AI cars, for the player's tow

  private constructor(private readonly o: OfflineOptions, private readonly port: FieldPort) {
    this.opponents = clampOpponents(o.opponents);
    this.skill = o.skill;
    this.player = new NetClient(this.link, { room: OFFLINE_ROOM, name: o.name, car: o.car, mode: 'create', circuit: o.def.id, clock: () => this.t, timeout: 1e9 });
    port.onReply = (r) => { this.waiting = false; this.last = r; for (const m of r.net) this.link.onMessage?.(m); };
    port.onError = (why) => { console.error(why); this.link.close('error'); };
  }

  static open(o: OfflineOptions, port: FieldPort = workerPort({ track: o.def.id, seed: o.seed ?? ((Date.now() >>> 0) ^ 0x5bd1e995) })): Promise<OfflineRace> {
    const r = new OfflineRace(o, port), take = port.onReply!, until = performance.now() + OPEN_SECS * 1000;
    return new Promise((resolve, reject) => {
      const poll = () => {
        r.player.update(r.t);
        if (r.player.status !== 'joined' && r.player.status !== 'closed' && performance.now() < until) { r.post(); return; }
        clearInterval(timer);
        port.onReply = take;
        if (r.player.status === 'joined') { resolve(r); return; }
        port.close();
        reject(new Error(`Race vs AI: the room did not open (${r.player.closeReason})`));
      };
      const timer = setInterval(poll, 250);   // (also sees an error or a field that never answers)
      port.onReply = (m) => { take(m); poll(); };
      poll();
    });
  }

  // The player's Multiplayer (built by the game around `player`).
  attach(mp: Multiplayer) { this.mp = mp; }

  get phase() { return this.player.session.phase; }
  // The car the AI drivers race: the room's, else the player's.
  get car(): CarId {
    const only = this.player.settings.car;
    return only && only in CARS ? only as CarId : (this.mp?.session.car.spec.id as CarId | undefined) ?? this.o.car;
  }
  hidden(id: number) { return this.phase === 'lobby' && id !== this.player.selfId; }

  get filled() {
    const r = this.last;
    return this.phase !== 'lobby' || (!!r && r.full && r.opponents === this.opponents && r.car === this.car);
  }

  setOpponents(n: number) { this.opponents = clampOpponents(n); }
  setSkill(s: Skill) { this.skill = s; }

  // Every frame, before the player's Multiplayer.update.
  frame(dt: number, running: boolean) {
    this.running = running;
    if (running) this.t += dt;
  }

  // Before each of the player's ticks: the tow of the AI cars ahead, as they get it.
  tow() {
    const mp = this.mp;
    if (!mp) return;
    const car = mp.session.car, tr = mp.session.track, all: Traffic[] = [];
    if (this.phase !== 'lobby') for (const p of mp.players.values()) {
      if (!p.hasSample) continue;
      let k = this.seen.get(p.id);
      if (!k) this.seen.set(p.id, k = { at: { i: -1, s: 0, lat: 0 }, car: { id: p.id, s: 0, off: 0, v: 0, front: 0, rear: 0, half: 0, solid: false } });
      all.push(remoteTraffic(p.id, p.sample, p.body.shape, tr, k.at, k.car));
    }
    car.setTow?.(all.length ? towOf(trafficOf(car, tr, this.player.selfId, true), all, tr) : 1);
  }

  // Every frame, after the player's ticks: the field works on this frame's time while the page draws, and its answer
  // is there for the next.
  post() {
    if (this.waiting) return;
    this.waiting = true;
    const net = this.link.sent;
    this.link.sent = [];
    this.port.post({ t: this.t, running: this.running, car: this.car, opponents: this.opponents, skill: this.skill, net });
  }

  close() { this.mp?.session.car.setTow?.(1); this.player.close('left'); this.port.close(); }
}

// The player's end of its connection: what it sends waits for the frame's step.
class FieldLink implements Transport {
  state: TransportState = 'open';
  sent: Uint8Array[] = [];
  onOpen: (() => void) | null = null;
  onMessage: ((data: Uint8Array) => void) | null = null;
  onClose: ((reason: string) => void) | null = null;
  send(_lane: unknown, data: Uint8Array) { if (this.state === 'open') this.sent.push(data.slice()); }
  close(reason = 'closed') { if (this.state === 'closed') return; this.state = 'closed'; this.onClose?.(reason); }
}

function workerPort(start: FieldStart): FieldPort {
  const w = new Worker(new URL('./aiWorker.ts', import.meta.url), { type: 'module', name: 'ai-field' });
  const port: FieldPort = { post: (m) => w.postMessage(m), onReply: null, onError: null, close: () => w.terminate() };
  w.onmessage = (e: MessageEvent<FieldReply>) => port.onReply?.(e.data);
  w.onerror = (e) => port.onError?.(e.message || 'the AI field failed to load');
  w.postMessage(start);
  return port;
}
