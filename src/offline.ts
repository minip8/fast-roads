import * as THREE from 'three';
import { Relay, type RelayOptions } from '../server/relay';
import { CARS, type CarId } from './cars';
import type { CompoundId } from './conditions';
import { Multiplayer } from './multiplayer';
import { clampOpponents, MAX_OPPONENTS, type Skill, skillPace } from './offlinePrefs';
import { CAR_REASON, NetClient } from './net';
import { LoopbackNet, PERFECT_LINK } from './net/loopback';
import { seededRandom } from './net/weather';
import { fieldPaces, Racer, trafficOf, type Traffic } from './racer';
import { Session } from './sim';
import type { Track } from './track';
import type { TrackDef } from './tracks';
import type { DriveInput } from './vehicle';

// ============================================================================
// Race vs AI: a race weekend against AI drivers, offline. The real relay (server/relay.ts) runs in the page over a
// perfect in-process network (LoopbackNet: no latency, no loss), the player joins it as the host of room OFFLINE_ROOM
// exactly as an online room, and every AI driver is one more client: its own Session (its car, timing kept in memory),
// NetClient and Multiplayer, so the weekend (sessions, the grid, lights, pit stops, tyre wear, weather, recoveries,
// classification) is the multiplayer one, untouched, and so are the HUD and the menu's room tab. Each AI car is driven
// by a Racer (racer.ts) that reads every car each tick, at a pace from the difficulty, and makes its pit stops
// (`strategy`). The page loads this module only for Race vs AI (it is the one module in src/ that imports server/).
//
// The race clock (`t`) runs only while the game does: the menu pauses the race, unlike an online one. Every client
// and the relay read it, so nothing times out or moves on while paused. In the lobby the AI cars wait unseen (not
// simulated, `hidden`); in practice, qualifying and the race they drive.
// ============================================================================
export const OFFLINE_ROOM = 'AI';
const SPREAD = 0.04;          // the field's paces: from the difficulty's down to this share below it

// Made-up drivers (none is a real racing driver).
export const AI_NAMES = [
  'Ines Varga', 'Tomas Rudd', 'Mika Solberg', 'Ada Kwame', 'Luca Ferro', 'June Hartley', 'Ravi Menon', 'Odile Brandt',
  'Kenji Arao', 'Petra Lind', 'Sam Okoro', 'Nora Quist', 'Felix Dahl', 'Yara Costa', 'Ivo Marek', 'Lena Vos',
  'Omar Haddad', 'Greta Holm', 'Pablo Ruiz',
];

// The relay as the page runs it: one room, up to the player and MAX_OPPONENTS, and nothing ever timing out (the clock
// stops with the game).
const RELAY: Partial<RelayOptions> = { maxPlayers: MAX_OPPONENTS + 1, maxRooms: 1, maxConnections: MAX_OPPONENTS + 8, minLapSecs: 20 };

interface Bot {
  readonly name: string;
  readonly session: Session;
  readonly mp: Multiplayer;
  readonly racer: Racer;
  readonly me: Traffic;
  resets: number;               // Session.resets last seen (a placement: the racer starts its line afresh)
  plan: number[];               // the race's planned stops: after this many laps
  planKey: string;
}

export interface OfflineOptions {
  track: Track; def: TrackDef;
  name: string; car: CarId;     // the player's
  opponents: number; skill: Skill;
  seed?: number;
  relay?: Partial<RelayOptions>;   // tests: shorter sessions
}

export class OfflineRace {
  t = 0;                        // the race clock (s): runs only while the game does
  readonly net: LoopbackNet;
  readonly relay: Relay;
  readonly player: NetClient;
  readonly bots: Bot[] = [];
  opponents: number;
  skill: Skill;
  private mp: Multiplayer | null = null;   // the player's (attach)
  private lastRelay = 0;
  private due: number | null = null;
  private readonly scene = new THREE.Scene();   // the AI cars' own bodies (never drawn: RemoteCars draws them)
  private readonly rand: () => number;
  private readonly traffic: Traffic[] = [];
  private readonly mine: Traffic = { id: 0, s: 0, lat: 0, v: 0, front: 0, rear: 0, half: 0, solid: false };
  private names: string[];

  private constructor(private readonly o: OfflineOptions) {
    this.rand = seededRandom(o.seed ?? ((Date.now() >>> 0) ^ 0x5bd1e995));
    this.net = new LoopbackNet((o.seed ?? 1) >>> 0 || 1);
    this.relay = new Relay({ ...RELAY, random: this.rand, schedule: (at) => { this.due = at; }, ...o.relay, now: () => this.t });
    this.opponents = clampOpponents(o.opponents);
    this.skill = o.skill;
    this.names = shuffle([...AI_NAMES], this.rand);
    this.player = this.client(o.name, o.car, 'create');
  }

  // A room with the player in it as the host (the AI drivers join with `fill`).
  static open(o: OfflineOptions): OfflineRace {
    const r = new OfflineRace(o);
    r.settle(() => r.player.status === 'joined' || r.player.status === 'closed');
    if (r.player.status !== 'joined') throw new Error(`Race vs AI: the room did not open (${r.player.closeReason})`);
    return r;
  }

  // The player's Multiplayer (built by the game around `player`): its car is traffic for the AI.
  attach(mp: Multiplayer) { this.mp = mp; }

  get phase() { return this.player.session.phase; }
  // The car the AI drivers race: the room's, else the player's.
  get car(): CarId {
    const only = this.player.settings.car;
    return only && only in CARS ? only as CarId : (this.mp?.session.car.spec.id as CarId | undefined) ?? this.o.car;
  }
  isBot(id: number) { return this.bots.some((b) => b.mp.net.selfId === id); }
  // An AI car the game does not draw: waiting in the lobby.
  hidden(id: number) { return this.phase === 'lobby' && this.isBot(id); }

  // Add or remove AI drivers to `opponents` (and replace any in another car than `car`), one more each call so the
  // page stays responsive; true once the field is complete. Only in the lobby (a weekend's grid is the room's).
  fill(): boolean {
    if (this.phase !== 'lobby') return true;
    const car = this.car, wrong = this.bots.find((b) => b.session.car.spec.id !== car);
    if (wrong) { this.remove(wrong); return false; }
    if (this.bots.length > this.opponents) { this.remove(this.bots[this.bots.length - 1]); return false; }
    if (this.bots.length < this.opponents) { this.add(car); this.repace(); return false; }
    return true;
  }
  get filled() { return this.phase !== 'lobby' || (this.bots.length === this.opponents && this.bots.every((b) => b.session.car.spec.id === this.car)); }

  setOpponents(n: number) { this.opponents = clampOpponents(n); }
  setSkill(s: Skill) { this.skill = s; this.repace(); }

  // Every frame, before the player's Multiplayer.update: the clock (while the game runs), the network and relay, the
  // AI drivers' own updates. In the lobby, or paused, they are not simulated (idle).
  frame(dt: number, running: boolean) {
    if (running) this.t += dt;
    this.pump();
    const lobby = this.phase === 'lobby';
    for (const b of this.bots) {
      b.mp.update(this.t, lobby || !running);
      b.mp.takeNotices();
      if (lobby && running) b.mp.idle(this.t);
    }
  }

  // Every physics tick, after the player's Multiplayer.tick (tickAt: the local time it is for): every AI car's input
  // from its racer, then its tick.
  tick(tickAt: number) {
    if (this.phase === 'lobby') return;
    const tr = this.o.track, all = this.traffic;
    all.length = 0;
    if (this.mp) all.push(trafficOf(this.mp.session.car, tr, this.mp.net.selfId, solid(this.mp), this.mine));
    for (const b of this.bots) all.push(trafficOf(b.session.car, tr, b.mp.net.selfId, solid(b.mp), b.me));
    for (const b of this.bots) {
      const s = b.session, w = b.mp.weekend;
      if (s.resets !== b.resets) { b.resets = s.resets; b.racer.reset(); }
      this.strategy(b);
      const inp: DriveInput = b.racer.input(s.car, tr, b.me, all, w.pitPlan, w.pit.inLane);
      b.mp.tick(inp, true, tickAt);
    }
    this.pump();
  }

  close() {
    for (const b of [...this.bots]) this.remove(b);
    this.player.close('left');
    this.pump();
  }

  // ------------------------------------------------------------------------
  private client(name: string, car: CarId, mode: 'create' | 'join') {
    const pair = this.net.pair(PERFECT_LINK);
    this.relay.accept(pair.server);
    return new NetClient(pair.client, { room: OFFLINE_ROOM, name, car, mode, circuit: this.o.def.id, clock: () => this.t, timeout: 1e9 });
  }

  // Deliver everything due and run the relay when its next deadline (or a second) has come.
  private pump() {
    this.net.advance(this.t);
    if (this.t - this.lastRelay >= 1 || (this.due != null && this.t >= this.due)) { this.relay.update(); this.lastRelay = this.t; this.net.advance(this.t); }
  }

  // Run the network at the clock as it is until `done` (a join): every client's update, then deliveries.
  private settle(done: () => boolean, joining: NetClient | null = null) {
    for (let k = 0; k < 50 && !done(); k++) {
      this.player.update(this.t);
      for (const b of this.bots) b.mp.net.update(this.t);
      joining?.update(this.t);
      this.pump();
    }
  }

  private add(car: CarId) {
    const name = this.names[this.bots.length % this.names.length];
    const spec = CARS[car];
    const session = new Session(this.o.track, this.scene, spec, this.o.def, { persist: false, walls: spec.physics === 'rapier' });
    const net = this.client(name, car, 'join');
    this.settle(() => net.status === 'joined' || net.status === 'closed', net);
    if (net.status !== 'joined') { session.car.destroy(); session.world.free(); return; }
    const mp = new Multiplayer(net, session, this.o.def);
    const me: Traffic = { id: net.selfId, s: 0, lat: 0, v: 0, front: 0, rear: 0, half: 0, solid: false };
    this.bots.push({ name, session, mp, racer: new Racer(1), me, resets: session.resets, plan: [], planKey: '' });
  }

  private remove(b: Bot) {
    const k = this.bots.indexOf(b);
    if (k >= 0) this.bots.splice(k, 1);
    b.mp.close('left');
    b.session.car.destroy();
    b.session.world.free();
    this.pump();
  }

  // Each AI driver's pace: the field spread below the difficulty's (a seeded shuffle, so the quickest varies).
  private repace() {
    const p = fieldPaces(this.bots.length, skillPace(this.skill), SPREAD, this.rand);
    this.bots.forEach((b, k) => { b.racer.pace = p[k]; });
  }

  // Pit stops: in a race, the mandatory stops spread over the race (a lap either way at random), and any the weekend
  // advises (a stop owed with the laps running out, worn tyres, tyres wrong for the weather); outside a race a fresh
  // set (a restart) once a tyre is worn.
  private strategy(b: Bot) {
    const w = b.mp.weekend, car = b.session.car;
    if (w.held || w.finished || w.pit.service > 0 || w.pit.inLane || w.recovering > 0) return;
    if (w.phase !== 'race') {
      const fresh = w.phase === 'practice' || (w.phase === 'qualifying' && !this.player.session.oneShot);
      if (fresh && car.tyreWear.some((x) => x >= 0.8)) w.requestRestart();
      return;
    }
    const key = `${this.player.session.start}`, laps = this.player.settings.raceLaps, m = w.mandatoryStops;
    if (b.planKey !== key) {
      b.planKey = key;
      b.plan = Array.from({ length: m }, (_, k) => Math.max(1, Math.min(laps - 2, Math.round((laps * (k + 1)) / (m + 1) + (this.rand() * 2 - 1)))));
    }
    if (w.pitRequest) return;
    const owed = w.pit.stops < m && w.raceLaps >= b.plan[w.pit.stops];
    if (!owed && !w.pitAdvice) return;
    // (a dry stop: the next harder set, for the run to the end; the weekend fits rain tyres for a wet track itself)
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
