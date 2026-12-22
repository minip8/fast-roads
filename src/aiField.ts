import * as THREE from 'three';
import { Relay, type RelayOptions } from '../server/relay';
import { CARS, type CarId } from './cars';
import type { CompoundId } from './conditions';
import { Multiplayer } from './multiplayer';
import { MAX_OPPONENTS, type Skill, skillPace } from './offlinePrefs';
import { CAR_REASON, NetClient, STATE_FLAG } from './net';
import { LoopbackNet, PERFECT_LINK } from './net/loopback';
import { raceLine } from './raceLine';
import { seededRandom } from './net/weather';
import { fieldPaces, Racer, towOf, trafficOf, type Traffic } from './racer';
import { Session } from './sim';
import { DT } from './config';
import type { Transport, TransportState } from './net/transport';
import { projectOnTrack, type Track } from './track';
import type { TrackDef } from './tracks';
import type { DriveInput } from './vehicle';

const OFFLINE_ROOM = 'AI';
const MAX_CATCH_UP = 12;       // ticks in one step: a field that cannot keep up runs slow instead of falling ever further behind
const BOT_SEND_HZ = 20;
const FAR = 300, NEAR = 250;  // m along the lap from the player: coarser physics past FAR, fine again within NEAR
const SPREAD = 0.08;          // the field's paces: from the difficulty's down to this share below it

const AI_NAMES = [
  'Ines Varga', 'Tomas Rudd', 'Mika Solberg', 'Ada Kwame', 'Luca Ferro', 'June Hartley', 'Ravi Menon', 'Odile Brandt',
  'Kenji Arao', 'Petra Lind', 'Sam Okoro', 'Nora Quist', 'Felix Dahl', 'Yara Costa', 'Ivo Marek', 'Lena Vos',
  'Omar Haddad', 'Greta Holm', 'Pablo Ruiz',
];

const RELAY: Partial<RelayOptions> = { maxPlayers: MAX_OPPONENTS + 1, maxRooms: 1, maxConnections: MAX_OPPONENTS + 8, minLapSecs: 20 };

interface Bot {
  readonly name: string;
  readonly session: Session;
  readonly mp: Multiplayer;
  readonly racer: Racer;
  readonly me: Traffic;
  resets: number;
  plan: number[];               // the race's planned stops: after this many laps
  planKey: string;
}

export interface FieldOptions { track: Track; def: TrackDef; seed: number; relay?: Partial<RelayOptions> }

// The page to the field, once a frame: the race clock (s), whether it runs, the AI wanted, and what the player's client
// sent since the last one.
export interface FieldStep { t: number; running: boolean; car: CarId; opponents: number; skill: Skill; net: Uint8Array[] }
// ...and the field's answer: what the relay sent the player, and whether the field is the one asked for.
export interface FieldReply { net: Uint8Array[]; car: CarId; opponents: number; full: boolean }

// The relay and the AI drivers of a Race vs AI. It runs in a worker (aiWorker.ts): nothing here may need the page.
export class AiField {
  readonly relay: Relay;
  readonly bots: Bot[] = [];
  private t = 0;
  private simT = 0;                    // the time of the last tick
  private readonly net: LoopbackNet;
  private readonly page = new PageEnd();
  private skill: Skill | null = null;
  private lastRelay = 0;
  private due: number | null = null;
  private readonly scene = new THREE.Scene();
  private readonly rand: () => number;
  private readonly traffic: Traffic[] = [];
  private readonly player: Traffic = { id: 0, s: 0, off: 0, v: 0, front: 0, rear: 0, half: 0, solid: false };
  private readonly playerAt = { i: -1, s: 0, lat: 0 };
  private readonly names: string[];

  constructor(private readonly o: FieldOptions) {
    this.rand = seededRandom(o.seed);
    this.net = new LoopbackNet(o.seed >>> 0 || 1);
    this.relay = new Relay({ ...RELAY, random: this.rand, schedule: (at) => { this.due = at; }, ...o.relay, now: () => this.t });
    this.names = shuffle([...AI_NAMES], this.rand);
    this.relay.accept(this.page);
  }

  private get phase() { return this.bots[0]?.mp.net.session.phase ?? 'lobby'; }

  step(m: FieldStep): FieldReply {
    if (m.running) this.t = m.t;
    for (const data of m.net) this.page.onMessage?.(data);
    this.pump();
    const joined = this.relay.rooms.size > 0;
    if (joined && this.phase === 'lobby') this.fill(m);
    if (this.skill !== m.skill) { this.skill = m.skill; this.repace(); }
    const lobby = this.phase === 'lobby';
    for (const b of this.bots) {
      b.mp.update(this.t, lobby || !m.running);
      b.mp.takeNotices();
      if (lobby && m.running) b.mp.idle(this.t);
    }
    if (lobby) this.simT = this.t;
    else {
      for (let k = 0; k < MAX_CATCH_UP && this.simT + DT <= this.t + 1e-6; k++) this.tick(this.simT += DT);
      if (this.simT + DT <= this.t) this.simT = this.t;
    }
    this.pump();
    const net = this.page.sent;
    this.page.sent = [];
    return { net, car: m.car, opponents: m.opponents, full: !lobby || (this.bots.length === m.opponents && this.bots.every((b) => b.session.car.spec.id === m.car)) };
  }

  // One driver in or out a step, so the page's messages are answered in between.
  private fill({ car, opponents }: FieldStep) {
    const wrong = this.bots.find((b) => b.session.car.spec.id !== car);
    if (wrong) this.remove(wrong);
    else if (this.bots.length > opponents) this.remove(this.bots[this.bots.length - 1]);
    else if (this.bots.length < opponents) { this.add(car); this.repace(); }
  }

  private tick(tickAt: number) {
    const tr = this.o.track, all = this.traffic;
    all.length = 0;
    const watched = this.seePlayer(tr);
    if (watched) all.push(this.player);
    for (const b of this.bots) all.push(trafficOf(b.session.car, tr, b.mp.net.selfId, solid(b.mp), b.me));
    for (const b of this.bots) {
      const s = b.session, w = b.mp.weekend;
      s.car.setTow?.(towOf(b.me, all, tr));
      const d = Math.abs(b.me.s - this.player.s), gap = Math.min(d, tr.L - d);
      s.car.far = watched && gap > (s.car.far ? NEAR : FAR);
      if (s.resets !== b.resets) { b.resets = s.resets; b.racer.reset(); }
      this.strategy(b);
      const inp: DriveInput = b.racer.input(s.car, tr, b.me, all, w.pitPlan, w.pit.inLane);
      b.mp.tick(inp, true, tickAt);
    }
    this.pump();
  }

  // The player's car, as the first AI driver's client has it.
  private seePlayer(tr: Track): boolean {
    for (const p of this.bots[0].mp.players.values()) {
      if (!p.hasSample || this.bots.some((b) => b.mp.net.selfId === p.id)) continue;
      const s = p.sample, t = this.player, at = projectOnTrack(tr, s.x, s.z, this.playerAt.i, this.playerAt), sh = p.body.shape;
      t.id = p.id; t.s = at.s; t.off = at.lat - raceLine(tr).lat[at.i];
      t.v = s.vx * tr.TX[at.i] + s.vz * tr.TZ[at.i];
      t.front = sh.front; t.rear = sh.rear; t.half = sh.halfWidth;
      t.solid = s.reason === CAR_REASON.none && !(s.flags & STATE_FLAG.paused);
      return true;
    }
    return false;
  }

  private client(name: string, car: CarId) {
    const pair = this.net.pair(PERFECT_LINK);
    this.relay.accept(pair.server);
    return new NetClient(pair.client, { room: OFFLINE_ROOM, name, car, mode: 'join', circuit: this.o.def.id, sendHz: BOT_SEND_HZ, clock: () => this.t, timeout: 1e9 });
  }

  private pump() {
    this.net.advance(this.t);
    if (this.t - this.lastRelay >= 1 || (this.due != null && this.t >= this.due)) { this.relay.update(); this.lastRelay = this.t; this.net.advance(this.t); }
  }

  // Run the network at the clock as it is until `done` (a join): every client's update, then deliveries.
  private settle(done: () => boolean, joining: NetClient) {
    for (let k = 0; k < 50 && !done(); k++) {
      for (const b of this.bots) b.mp.net.update(this.t);
      joining.update(this.t);
      this.pump();
    }
  }

  private add(car: CarId) {
    const name = this.names[this.bots.length % this.names.length];
    const spec = CARS[car];
    const session = new Session(this.o.track, this.scene, spec, this.o.def, { persist: false, ai: true });
    const net = this.client(name, car);
    this.settle(() => net.status === 'joined' || net.status === 'closed', net);
    if (net.status !== 'joined') { session.car.destroy(); return; }
    const mp = new Multiplayer(net, session, this.o.def);
    mp.sparse = true;
    const me: Traffic = { id: net.selfId, s: 0, off: 0, v: 0, front: 0, rear: 0, half: 0, solid: false };
    this.bots.push({ name, session, mp, racer: new Racer(1), me, resets: session.resets, plan: [], planKey: '' });
  }

  private remove(b: Bot) {
    const k = this.bots.indexOf(b);
    if (k >= 0) this.bots.splice(k, 1);
    b.mp.close('left');
    b.session.car.destroy();
    this.pump();
  }

  // Each AI driver's pace: the field spread below the difficulty's (a seeded shuffle, so the quickest varies).
  private repace() {
    const p = fieldPaces(this.bots.length, skillPace(this.skill ?? 'medium'), SPREAD, this.rand);
    this.bots.forEach((b, k) => { b.racer.pace = p[k]; });
  }

  // Pit stops: in a race, the mandatory stops spread over the race (a lap either way at random), and any the weekend
  // advises (a stop owed with the laps running out, worn tyres, tyres wrong for the weather); outside a race a fresh
  // set (a restart) once a tyre is worn.
  private strategy(b: Bot) {
    const w = b.mp.weekend, car = b.session.car;
    if (w.held || w.finished || w.pit.service > 0 || w.pit.inLane || w.recovering > 0) return;
    if (w.phase !== 'race') {
      const fresh = w.phase === 'practice' || (w.phase === 'qualifying' && !b.mp.net.session.oneShot);
      if (fresh && car.tyreWear.some((x) => x >= 0.8)) w.requestRestart();
      return;
    }
    const key = `${b.mp.net.session.start}`, laps = b.mp.net.settings.raceLaps, m = w.mandatoryStops;
    if (b.planKey !== key) {
      b.planKey = key;
      b.plan = Array.from({ length: m }, (_, k) => Math.max(1, Math.min(laps - 2, Math.round((laps * (k + 1)) / (m + 1) + (this.rand() * 2 - 1)))));
    }
    if (w.pitRequest) return;
    const owed = w.pit.stops < m && w.raceLaps >= b.plan[w.pit.stops];
    if (!owed && !w.pitAdvice) return;
    if (!w.tyresWrong()) {
      const next: Partial<Record<CompoundId, CompoundId>> = { soft: 'medium', medium: 'hard', hard: 'medium' };
      const want = next[car.compound.id];
      if (want && car.compounds.some((c) => c.id === want)) w.nextCompound = want;
    }
    w.setPitRequest(true);
  }
}

// Whether a car takes up room on the track for the others: driving, not a ghost for the weekend's reasons, not in the
// pit lane.
const solid = (mp: Multiplayer) => mp.weekend.reason === CAR_REASON.none && !mp.weekend.pit.inLane;

function shuffle<T>(a: T[], rand: () => number): T[] {
  for (let k = a.length - 1; k > 0; k--) { const j = Math.floor(rand() * (k + 1)); [a[k], a[j]] = [a[j], a[k]]; }
  return a;
}

// The relay's end of the player's connection: what it sends waits for the step's answer.
class PageEnd implements Transport {
  state: TransportState = 'open';
  sent: Uint8Array[] = [];
  onOpen: (() => void) | null = null;
  onMessage: ((data: Uint8Array) => void) | null = null;
  onClose: ((reason: string) => void) | null = null;
  send(_lane: unknown, data: Uint8Array) { if (this.state === 'open') this.sent.push(data.slice()); }
  close(reason = 'closed') { if (this.state === 'closed') return; this.state = 'closed'; this.onClose?.(reason); }
}
