import RAPIER from '@dimforge/rapier3d-compat';
import type { PolicyMeta } from './ai/policy';
import { EngineAudio } from './audio';
import { autopilot } from './autopilot';
import { CameraRig } from './camera';
import { showHalo } from './carMeshes';
import { CARS, type CarId } from './cars';
import { CockpitDisplay } from './cockpitDisplay';
import { conditionsFromUrl, type CompoundId } from './conditions';
import { DT, MAX_STEPS_PER_FRAME } from './config';
import { $ } from './dom';
import { Dust } from './dust';
import { autoGhostFile, loadAutoGhost, type GhostLap } from './ghost';
import { GhostCar } from './ghostCar';
import { Hud } from './hud';
import { Input, MOUSE_DEADZONE, MOUSE_RANGE, PAD_DEADZONE } from './input';
import { LeadIn } from './leadIn';
import { httpBase, LapGate, Leaderboard } from './leaderboard';
import { bindKey, copyBindings, DEFAULT_BINDINGS, keyLabel, keysFor, loadBindings, MENU_KEY, saveBindings, type Action } from './keys';
import { Menu, type Launch, type MenuHost, type NetStatus, type Pick } from './menu';
import { RearMirror } from './mirror';
import type { Multiplayer } from './multiplayer';
import type { NetClient, NetEvent } from './net';
import type { Joined } from './netGame';
import { clearSeat, defaultServer, inviteUrl, loadNetPrefs, loadSeat, randomName, roomFromUrl, roomUrl, saveNetPrefs, saveSeat } from './netPrefs';
import type { OfflineRace } from './offline';
import { loadOfflinePrefs, offlineFromUrl, offlineUrl, saveOfflinePrefs, type OfflinePrefs } from './offlinePrefs';
import { DEFAULT_SETTINGS, loadSettings, nextOption, saveSettings, SETTING_KEYS, type SettingKey, type Settings } from './settings';
import { Session } from './sim';
import { buildStage } from './stage';
import { StartLights } from './startLights';
import { timeFromUrl } from './timeOfDay';
import { StartupError } from './startup';
import { clearStore, lapTrace, loadStore, type DeltaLap, type Timing } from './timing';
import { loadCircuit } from './circuit';
import type { Track } from './track';
import { TRACKS, type TrackId } from './tracks';
import { clamp, fmtTime } from './util';
import type { DriveInput, Vehicle } from './vehicle';
import { Weather, weatherFromUrl } from './weather';

type Driver = boolean | 'rl' | ((car: Vehicle, simTime: number) => DriveInput);
interface ProbeSample { t: number; s: number; kmh: number; g: number; lat: number; y: number; up: number }
interface GameHook {
  simulate(seconds: number, driver?: Driver, probeSecs?: number | null): ProbeSample[];
  setAutopilot(on: boolean | 'rl'): Promise<boolean>;
  readonly policy: { readonly file: string; readonly meta: PolicyMeta } | null;
  setSetting<K extends SettingKey>(key: K, value: Settings[K]): void;
  readonly car: Vehicle;
  readonly simTime: number;
  readonly session: Session; readonly timing: Timing; readonly track: Track; readonly input: Input;
  readonly autopilot: typeof autopilot;
  readonly brakeMarkers: ReturnType<typeof buildStage>['brakeMarkers'];
  readonly stage: ReturnType<typeof buildStage>;
  readonly mirror: RearMirror;                      // the rear-view mirror (its pass's draw calls: mirror.stats)
  readonly multiplayer: Multiplayer | null;
  readonly weather: Weather;
}
type NetModule = typeof import('./netGame');
type RlDriver = InstanceType<typeof import('./ai/policyDriver')['PolicyDriver']>;
interface NetRuntime {
  mp: Multiplayer; view: InstanceType<NetModule['RemoteCars']>; board: InstanceType<NetModule['NetHud']>;
  mod: NetModule; server: string; log: InstanceType<NetModule['lobby']['RoomLog']>;   // (for the menu)
  race: InstanceType<NetModule['RaceHud']>;   // the race weekend's HUD
  offline: OfflineRace | null;
}
declare global { interface Window { __game?: GameHook } }

export async function main() {
  const params = new URLSearchParams(location.search);
  const settings = loadSettings();
  let bindings = loadBindings();
  let netStatus: NetStatus = { state: 'off', text: '' };
  const serverFor = (fromLink = '') => fromLink || loadNetPrefs().server || defaultServer();
  const boardFor = (car: CarId) => CARS[car].storeKey;
  const board = new Leaderboard({ base: () => httpBase(serverFor()), name: netName, onChange: () => queueMicrotask(() => menu.refresh()) });
  const offlinePrefs = (patch: Partial<OfflinePrefs>) => saveOfflinePrefs({ ...loadOfflinePrefs(), ...patch });
  // Best laps for the menu, read once each until the menu next opens
  const bestCache = new Map<string, number | null>();
  const savedBest = ({ track, car }: Pick) => {
    const key = TRACKS[track].storeKey + CARS[car].storeKey;
    if (!bestCache.has(key)) bestCache.set(key, loadStore(key).bestLap);
    return bestCache.get(key)!;
  };

  // The menu before anything is built: choices are only saved. Nothing of a circuit loads until one is launched.
  let launched: (l: Launch) => void = () => {}, lastTry: Launch | null = null;
  const frontHost: MenuHost = {
    settings,
    loaded: () => null, started: () => false,
    launch: (l, pick) => { frontHost.keepPick(pick); launched(l); },
    keepPick: ({ track, car }) => { settings.track = track; settings.car = car; saveSettings(settings); },
    bestLap: (track, car) => savedBest({ track, car }),
    setSetting: (key, value) => { settings[key] = value; saveSettings(settings); menu.refresh(); },
    cycleSetting: (key, dir = 1) => menu.host.setSetting(key, nextOption(key, settings[key], dir)),
    resetSettings: () => {
      for (const k of SETTING_KEYS) if (k !== 'car' && k !== 'track' && settings[k] !== DEFAULT_SETTINGS[k]) menu.host.setSetting(k, DEFAULT_SETTINGS[k]);
    },
    bindings: () => bindings,
    rebind: (action, slot, code) => { setBindings(bindKey(bindings, action, slot, code)); menu.rebuild(); },
    resetBindings: () => { setBindings(copyBindings(DEFAULT_BINDINGS)); menu.rebuild(); },
    restart: () => {},
    resetBestTimes: ({ track, car }) => { clearStore(TRACKS[track].storeKey + CARS[car].storeKey); bestCache.clear(); menu.rebuild(); },
    onOpen: () => {}, onClose: () => {},
    net: {
      status: () => netStatus,
      prefs: () => loadNetPrefs(),
      setPrefs: (p) => saveNetPrefs({ ...loadNetPrefs(), ...p }),
      retry: () => { if (lastTry) launched(lastTry); },
      leave: () => {}, room: () => null, raceGoesOn: () => false, tyre: null,
      offline: { prefs: () => loadOfflinePrefs(), setPrefs: offlinePrefs },
    },
    board: {
      state: ({ track, car }) => board.state(track, boardFor(car)),
      refresh: ({ track, car }, maxAge = 0) => { void board.refresh(track, boardFor(car), maxAge); },
    },
  };
  let setBindings = (b: typeof bindings) => { bindings = b; saveBindings(b); };
  // Before the menu: its key listener must run first, or a key that closes the menu (Esc, Enter) is the game's as well.
  const input = new Input();
  const menu = new Menu(frontHost);

  // What to launch: a room in the link (?room=CODE), what the last page left for this one (another circuit means a new
  // page: launchFrom), the autopilot flag; else whatever the player picks. A room is entered before the circuit is
  // built, since the room's circuit is the one to build.
  const link = roomFromUrl(params);
  let next: Launch | null = link ? { kind: 'join', room: link.room, server: link.server } : takeLaunch() ?? (params.has('autopilot') ? { kind: 'trial' } : null);
  let booted: { mod: NetModule; net: NetClient; server: string } | null = null, bootKeep = 0, launch: Launch;
  for (let mode: 'trial' | 'race' | 'online' = offlineFromUrl(params) ? 'race' : 'trial'; ; mode = 'online') {
    if (!next) { menu.showFront(mode); next = await new Promise<Launch>((resolve) => { launched = resolve; }); }
    launch = lastTry = next; next = null;
    if (launch.kind !== 'join' && launch.kind !== 'create') break;
    menu.loading(null, launch.kind === 'join' ? `Joining room ${launch.room}…` : 'Opening a room…');
    const server = serverFor(launch.kind === 'join' ? launch.server : '');
    const r = await reachRoom(launch, server, settings.track, settings.car);
    if (r.ok) {
      netStatus = { state: 'off', text: '' };
      if (r.net.circuit !== settings.track && r.net.circuit in TRACKS) { settings.track = r.net.circuit as TrackId; saveSettings(settings); }
      booted = { mod: r.mod, net: r.net, server };
      // keep the link alive while the circuit is built (the relay drops a client it has not heard from in 10 s); the
      // events wait in the client for Multiplayer
      const net = r.net;
      bootKeep = window.setInterval(() => net.update(performance.now() / 1000), 250);
      break;
    }
    netStatus = { state: 'error', text: r.text, offer: r.offer, room: r.room };
    history.replaceState(null, '', roomUrl(null));
  }

  const def = TRACKS[settings.track];
  menu.loading(def.id, 'Loading the circuit…');
  $('trkName').textContent = `${def.name} · ${def.place}`;
  await painted();
  const [track] = await Promise.all([
    loadCircuit(def).catch((err: unknown) => { throw new StartupError('download', `${def.name} failed to load`, { cause: err }); }),
    RAPIER.init().catch((err: unknown) => { throw new StartupError('physics', 'Rapier failed to initialise', { cause: err }); }),
  ]);
  // ?time=night (or day, dusk, or a look's id: timeOfDay.ts) shows that time of day whatever the setting (a development tool)
  const devTime = timeFromUrl(params);
  const stage = buildStage($<HTMLCanvasElement>('view'), track, def, devTime ?? settings.time);
  const { renderer, scene, camera } = stage;

  const session = new Session(track, scene, CARS[settings.car], def), { timing } = session;
  const devRace = conditionsFromUrl(params);
  const fitDevCompound = (car: Vehicle) => {
    const c = devRace?.compound;
    if (c && c !== car.compound.id && car.compounds.some((k) => k.id === c)) car.fitTyres(c, 'lap');
  };
  if (devRace) {
    session.setStoreTag('.dev');
    session.setConditions(devRace.conditions);
    fitDevCompound(session.car);
    session.restart();
  }
  // ?opponents=N (that many of the player's car) or ?opponents=lcgt3,drift: autopilot cars starting 30 m apart ahead
  // of the player, to see car-to-car contact.
  for (const [k, id] of opponentCars(params.get('opponents'), settings.car).entries()) {
    fitDevCompound(session.addCar(CARS[id], { s: track.L - def.startBack + 30 * (k + 1) }).car);
  }
  input.bindings = bindings;
  const audio = new EngineAudio();
  const dust = new Dust(scene);
  const hud = new Hud(track, stage.bounds, timing);
  const cam = new CameraRig(stage);
  const cockpitDisplay = new CockpitDisplay();
  const ghost = new GhostCar(scene, renderer);
  const mirror = new RearMirror($('mirror'));
  const weather = new Weather(stage, audio), devWeather = weatherFromUrl(params);
  hud.setKeys(bindings);
  // The time trial's lead-in (leadIn.ts): the autopilot drives the last seconds to the start spot under the start lights
  const leadIn = new LeadIn(session), startLights = new StartLights($('hud'));

  let started = false, paused = true, raceOnFill = false, autoOn = params.has('autopilot');
  let acc = 0, last = performance.now(), menuTick = 0;
  session.onReset = () => cam.reset();
  // ?autopilot=rl: a trained policy drives instead (src/ai/policyDriver.ts, imported only then), the file for this
  // car and circuit from public/ai/policies.json; the built-in autopilot stands in where there is none.
  let rlOn = params.get('autopilot') === 'rl', rl: RlDriver | null = null, rlFile = '', rlLoads = 0;
  const loadRl = async () => {
    const n = ++rlLoads, car = session.car.spec.id;
    rl = null; rlFile = '';
    const mod = await import('./ai/policyDriver').catch((err: unknown) => { console.warn('The policy driver failed to load', err); return null; });
    const r = mod ? await mod.loadPolicyFor(`${import.meta.env.BASE_URL}ai/`, car, def.id) : { ok: false as const, error: 'the policy driver failed to load' };
    if (n !== rlLoads || !rlOn) return;
    if (!r.ok || !mod) {
      console.warn(`Trained policy: ${r.ok ? '' : r.error}; the built-in autopilot drives`);
      hud.showMsg(`Autopilot<small>No trained policy for the ${CARS[car].name} here</small>`, 2.5);
      return;
    }
    rl = new mod.PolicyDriver(r.policy, session); rlFile = r.file;
    const pv = r.policy.meta.provenance, env = r.policy.env;
    console.info(`Trained policy ${r.file} drives (run ${String(pv.run)}, ${String(pv.env_steps ?? '?')} env steps)`, pv);
    if (env.tc !== session.car.tc) console.warn(`Trained policy: trained with TC ${env.tc ? 'on' : 'off'}, the car has it ${session.car.tc ? 'on' : 'off'}`);
    hud.showMsg(`Trained policy<small>${r.file}</small>`, 2.5);
  };
  // The Ghost car setting's Autopilot choice: the game's own driver's lap in this car here (public/ghosts/), fetched
  // when first wanted and again for another car.
  let autoLap: GhostLap | null = null, autoRef: DeltaLap | null = null, autoLapCar = '';
  const loadAutoLap = () => {
    const car = session.car.spec.id;
    if (autoLapCar === car) return;
    autoLapCar = car; autoLap = null; autoRef = null;
    void loadAutoGhost(import.meta.env.BASE_URL, car, def.id).then((lap) => {
      if (autoLapCar !== car) return;
      autoLap = lap; autoRef = lap && { lapTime: lap.lapTime, trace: lapTrace(track, lap) };
      if (!lap) { autoLapCar = ''; console.warn(`Ghost car: no autopilot lap for the ${CARS[car].name} here (${autoGhostFile(car, def.id)})`); }
    });
  };
  const autoInput = () => {
    const pit = netRt?.mp.weekend.pitPlan ?? null;
    return rl && !pit ? rl.input() : autopilot(session.car, track, 0, pit);
  };

  // The player's own laps sent to the relay's boards (src/leaderboard.ts): in the time trial proper only (not in a
  // room: those ticks taint the gate; not with the dev flags for conditions or extra cars).
  const gate = new LapGate(), boardLaps = !devRace && session.others.length === 0;
  const sendLap = (lap: ReturnType<LapGate['afterTick']>) => {
    if (!lap || !boardLaps || session.storeTag || netRt) return;
    const car = session.car.spec.id;
    void board.submit(def.id, boardFor(car), lap).then((r) => {
      // (after the lap's own message has been read)
      if (r?.ok && r.improved && r.rank != null) setTimeout(() => { if (!netRt) hud.showMsg(`Leaderboard: P${r.rank}<small>${CARS[car].name} at ${def.name} · ${fmtTime(r.best)} · ${r.total} ${r.total === 1 ? 'driver' : 'drivers'}</small>`, 3); }, 2500);
    });
  };

  // A time trial start: with the lead-in (the Start lights setting) unless the autopilot drives, when nobody takes over;
  // else at the start spot (Session.restart), driving at once.
  const leadInWanted = () => settings.leadIn === 'on' && !autoOn && !netRt;
  const startLap = () => {
    if (leadInWanted()) { leadIn.begin(); hud.showMsg('Get ready<small>You drive when the lights go out</small>', 2); }
    else { leadIn.cancel(); session.restart(); hud.showMsg('Flying lap<small>Starts at the line</small>', 1.5); }
  };
  const restart = () => {
    if (netRt) { netRt.mp.requestRestart(); return; }
    startLap();
  };

  // Entering a room (create, join, a link, a retry), leaving it, and what the room's events mean for the
  // page: a circuit change reloads onto it with this tab's seat, a car the room requires is switched to, the race's
  // results open the menu.
  let netRt: NetRuntime | null = null;
  let lastAttempt: (() => void) | null = null;
  // The starting compound chosen in the menu's car pane (null: the weekend picks by the weather).
  let startTyre: CompoundId | null = null;
  const labels = document.createElement('div');
  labels.id = 'netLabels';
  $('hud').before(labels);
  const followRoomCar = (net: NetClient) => {
    const only = net.settings.car;
    if (!only || !(only in CARS) || only === settings.car) return;
    setSetting('car', only as CarId);
    const name = CARS[only as CarId].name;
    hud.showMsg(`${name}<small>Room ${net.room} races the ${name}: ${net.isHost ? 'you chose it' : 'the host chose it'}</small>`, 4);
  };
  const startNet = (mod: NetModule, net: NetClient, server: string, offline: OfflineRace | null = null) => {
    clearInterval(bootKeep);
    leadIn.cancel();
    const mp = new mod.Multiplayer(net, session, def), race = new mod.RaceHud($('hud'));
    offline?.attach(mp);
    race.tyreKey = keysFor(bindings, 'tyre').map(keyLabel)[0] ?? ''; race.pitKey = keysFor(bindings, 'pit').map(keyLabel)[0] ?? '';
    hud.setPitLane(track, mp.weekend.lane);
    mp.weekend.setStartCompound(startTyre);
    hud.clearLaps();   // (the time trial's laps are not the room's)
    const view = new mod.RemoteCars(scene, labels);
    if (offline) view.hidden = (id) => offline.hidden(id);
    netRt = { mp, view, board: new mod.NetHud($('leftCol')), race, mod, server, log: new mod.lobby.RoomLog(net), offline };
    netStatus = { state: 'joined', text: '' };
    if (offline) {
      lastAttempt = () => { void enterOffline(); };
      history.replaceState(null, '', offlineUrl(true));
    } else {
      lastAttempt = () => { void enterRoom({ kind: 'join', room: net.room, server }); };
      saveSeat({ room: net.room, server, token: net.token });
      history.replaceState(null, '', roomUrl(net.room, server));
    }
    followRoomCar(net);
    if (!offline) menu.enterRoom();
  };
  const stopNet = (status: NetStatus) => {
    if (!netRt) return;
    netRt.mp.close(); netRt.offline?.close(); netRt.view.dispose(); netRt.board.dispose(); netRt.race.dispose(); netRt = null;
    hud.setPitLane(track, null);
    session.proxies.length = 0;
    hud.clearLaps();
    netStatus = status;
    history.replaceState(null, '', offlineUrl(false));
    history.replaceState(null, '', roomUrl(null));
  };
  // The connection ended. fatal: the relay's last fatal error (code), if it sent one.
  const netClosed = (reason: string, fatal: { code: number; message: string } | null) => {
    if (!netRt) return;
    const room = netRt.mp.net.room;
    stopNet({ state: 'error', text: netRt.mod.lobby.closedText(room, reason, fatal), offer: 'retry', room });
    paused = true;
    menu.showFront('online');
  };
  // A room we opened: everyone in our car, in the default format (lobby.ts newRoomSettings; set here rather than in
  // the relay's defaults, which cannot know the circuit's length the format's tyre wear follows from).
  const setUpRoom = (mod: NetModule, net: NetClient) => {
    if (net.isHost && net.session.phase === 'lobby') net.setSettings(mod.lobby.newRoomSettings(net.settings, session.car.spec.id));
  };
  const enterRoom = async (l: Launch & { kind: 'join' | 'create' }) => {
    if (netRt || netStatus.state === 'connecting') return;
    const server = serverFor(l.kind === 'join' ? l.server : '');
    lastAttempt = () => { void enterRoom(l); };
    netStatus = { state: 'connecting', text: l.kind === 'join' ? `Joining room ${l.room}…` : 'Opening a room…' };
    menu.refresh();
    const r = await reachRoom(l, server, def.id, session.car.spec.id);
    if (!r.ok) { netStatus = { state: 'error', text: r.text, offer: r.offer, room: r.room }; menu.refresh(); return; }
    if (r.net.circuit !== def.id && r.net.circuit in TRACKS) {
      saveSeat({ room: r.net.room, server, token: r.net.token });
      r.net.close('reload');
      moveTo(r.net.circuit as TrackId, roomUrl(r.net.room, server));
      return;
    }
    startNet(r.mod, r.net, server);
    if (l.kind === 'create') setUpRoom(r.mod, r.net);
  };
  // Race vs AI (offline.ts, loaded only then): the room in the page, the player its host, the AI drivers joining one
  // a frame (OfflineRace.fill, from the frame loop), and the race started once they are all in (raceOnFill).
  const enterOffline = async () => {
    if (netRt || netStatus.state === 'connecting') return;
    lastAttempt = () => { void enterOffline(); };
    netStatus = { state: 'connecting', text: '' };
    menu.loading(def.id, 'The AI drivers are joining…');
    const [mod, off] = await Promise.all([import('./netGame'), import('./offline')]).catch(() => [null, null] as const);
    if (!mod || !off) { netStatus = { state: 'error', text: 'The race failed to load.', offer: 'reload' }; menu.showFront('race'); return; }
    const prefs = loadOfflinePrefs(), car = session.car.spec.id;
    const race = off.OfflineRace.open({ track, def, name: netName(), car, opponents: prefs.opponents, skill: prefs.skill });
    raceOnFill = true;
    startNet(mod, race.player, '', race);
    race.player.setSettings(mod.lobby.raceSettings(prefs.settings, def.id, car));
  };
  // The page's one circuit is built at startup, so another one is another page, which picks up at `url` or at the
  // launch left for it.
  const moveTo = (id: TrackId, url: string) => {
    settings.track = id; saveSettings(settings);
    menu.loading(id, 'Loading the circuit…');
    location.href = url;
  };
  const launchFrom = (l: Launch, pick: Pick) => {
    if (pick.car !== settings.car) setSetting('car', pick.car);
    if (l.kind !== 'join' && pick.track !== def.id) {
      leaveLaunch(l);
      const u = new URL(location.href);
      for (const k of ['room', 'server', 'race']) u.searchParams.delete(k);
      settings.track = pick.track; saveSettings(settings);
      menu.loading(pick.track, 'Loading the circuit…');
      if (u.href === location.href) location.reload(); else location.href = u.href;
    } else if (l.kind === 'trial') { startLap(); menu.close(); }
    else if (l.kind === 'ai') void enterOffline();
    else void enterRoom(l);
  };

  // Every room event, in order (after Multiplayer has handled it).
  const onNetEvent = (e: NetEvent) => {
    if (!netRt) return;
    const { net } = netRt.mp;
    netRt.log.feed(e);
    if (e.type === 'settings' && netRt.offline) {
      offlinePrefs({ settings: e.settings });
      if (e.circuitChanged && e.settings.circuit in TRACKS) {
        stopNet({ state: 'off', text: '' });
        launchFrom({ kind: 'ai' }, { track: e.settings.circuit as TrackId, car: settings.car });
        return;
      }
      followRoomCar(net);
    } else if (e.type === 'settings') {
      if (e.circuitChanged && e.settings.circuit in TRACKS) {
        saveSeat({ room: net.room, server: netRt.server, token: net.token });
        netRt.mp.close('reload');
        moveTo(e.settings.circuit as TrackId, roomUrl(net.room, netRt.server));
        return;
      }
      followRoomCar(net);
    }
    // the race is over: its results
    if (e.type === 'session' && e.session.phase === 'race' && e.session.stage === 'results' && e.before.stage !== 'results') {
      menu.showPause('times');
    }
    menu.roomEvent(e);
  };
  const netHost: MenuHost['net'] = {
    ...frontHost.net,
    retry: () => lastAttempt?.(),
    raceGoesOn: () => !!netRt?.mp.weekend.keepsRunning && !netRt.offline,
    leave: () => {
      const offline = !!netRt?.offline;
      if (!offline) clearSeat();
      lastAttempt = null;
      stopNet({ state: 'off', text: '' });
      session.restart();
      menu.showFront(offline ? 'race' : 'online');
    },
    room: () => {
      if (!netRt) return null;
      const { mp, mod, server, log, offline } = netRt;
      return { net: mp.net, kit: mod.lobby, log, invite: offline ? '' : inviteUrl(mp.net.room, server),
        now: () => (offline ? offline.t : performance.now() / 1000),
        offline: offline && {
          opponents: () => offline.opponents,
          setOpponents: (n) => { offline.setOpponents(n); offlinePrefs({ opponents: offline.opponents }); },
          skill: () => offline.skill,
          setSkill: (k) => { offline.setSkill(k); offlinePrefs({ skill: k }); },
          filled: () => offline.filled,
        } };
    },
    tyre: {
      options: () => session.car.compounds.map((c) => ({ id: c.id, name: c.name })),
      get: () => (netRt ? netRt.mp.weekend.startCompound : startTyre),
      set: (id) => { startTyre = id as CompoundId | null; netRt?.mp.weekend.setStartCompound(startTyre); },
    },
  };

  const applySetting: { [K in SettingKey]: (v: Settings[K]) => void } = {
    track: () => {},   // (the next session's: launchFrom)
    car: (id) => {
      if (session.car.spec.id === id) return;
      session.setCar(CARS[id]);
      if (devRace?.compound) { fitDevCompound(session.car); session.restart(); }
      applySetting.gearbox(settings.gearbox); applySetting.tc(settings.tc); applySetting.assist(settings.assist);
      hud.clearLaps(); acc = 0;
      if (rlOn) void loadRl();
      if (settings.ghost === 'auto') loadAutoLap();
      if (leadInWanted()) leadIn.begin(); else leadIn.cancel();
      const { name, hint } = CARS[id];
      if (hint) hud.showMsg(`${name}<small>${hint}</small>`, 3);
    },
    gearbox: (v) => { session.car.manual = v === 'manual'; },
    tc: (v) => { session.car.tc = v === 'on'; },
    assist: (v) => { session.car.assist = v === 'on'; },
    ghost: (v) => { ghost.enabled = v !== 'off'; if (v === 'auto') loadAutoLap(); },
    leadIn: (v) => { if (v === 'off' && leadIn.active) { leadIn.cancel(); session.restart(); } },
    steering: (v) => { input.setMouse(v === 'mouse'); applySetting.mouseBar(settings.mouseBar); },
    mouseSens: (v) => { input.mouse.range = MOUSE_RANGE[v]; },
    mouseDeadzone: (v) => { input.mouse.deadzone = MOUSE_DEADZONE[v]; },
    padDeadzone: (v) => { input.padDeadzone = PAD_DEADZONE[v]; },
    camera: (v) => { cam.mode = v; },
    fov: (v) => { cam.fovOffset = v; },
    speedFov: (v) => { cam.speedFov = v === 'on'; },
    shake: (v) => { cam.shake = v === 'on'; },
    hands: (v) => { cam.hands = v === 'on'; },
    halo: (v) => showHalo(v === 'on'),
    units: (v) => { hud.setUnits(v); cockpitDisplay.unit = v; },
    timingPanel: (v) => hud.setTimingPanel(v),
    delta: (v) => hud.setDelta(v === 'on'),
    minimap: (v) => hud.setMinimap(v),
    tyres: (v) => hud.setTyres(v === 'on'),
    mirror: (v) => { mirror.mode = v; },
    mouseBar: (v) => { $('mouseSteer').hidden = settings.steering !== 'mouse' || v === 'off'; },
    help: (v) => hud.setHelpMode(v),
    fps: (v) => hud.setFps(v === 'on'),
    hudScale: (v) => hud.setScale(v),
    hudOpacity: (v) => hud.setOpacity(v),
    resolution: (v) => stage.setResolution(v / 100),
    shadows: (v) => stage.setShadows(v),
    brightness: (v) => stage.setBrightness(v / 100),
    weather: (v) => { weather.quality = v; },
    time: (v) => { if (!devTime && v !== stage.time) { weather.dispose(); stage.setTime(v); } },
    scenery: (v) => stage.setDetail(v),
    sound: (v) => { audio.setMuted(v === 'off'); },
    volume: (v) => audio.setVolume(v / 100),
  };
  const setSetting = <K extends SettingKey>(key: K, value: Settings[K]) => {
    settings[key] = value;
    saveSettings(settings);
    applySetting[key](value);
    menu.refresh();
  };
  const cycleSetting = (key: SettingKey, dir = 1) => setSetting(key, nextOption(key, settings[key], dir));
  setBindings = (b) => {
    bindings = b; input.bindings = b; saveBindings(b); hud.setKeys(b);
    if (netRt) { netRt.race.tyreKey = keysFor(b, 'tyre').map(keyLabel)[0] ?? ''; netRt.race.pitKey = keysFor(b, 'pit').map(keyLabel)[0] ?? ''; }
  };
  const keyText = (a: Action) => keysFor(bindings, a).map(keyLabel).join(' / ') || 'unbound';

  menu.host = {
    ...frontHost,
    loaded: () => def.id, started: () => started,
    launch: launchFrom, keepPick: () => {},
    setSetting, cycleSetting, restart,
    // (the live store for this car here: a lap just driven, or a room's own times)
    bestLap: (id, car) => (id === def.id && car === session.car.spec.id ? timing.store.bestLap : savedBest({ track: id, car })),
    resetBestTimes: (pick) => {
      frontHost.resetBestTimes(pick);
      if (pick.track !== def.id || pick.car !== session.car.spec.id) return;
      timing.useStore(timing.storeKey);
      hud.clearLaps();
      menu.rebuild();
    },
    net: netHost,
    onOpen: () => { paused = true; bestCache.clear(); },
    onClose: () => {
      if (!started && leadInWanted() && !leadIn.active) startLap();
      started = true; paused = false; hud.hidden = false; audio.start();
      input.resume();
    },
  };
  for (const k of SETTING_KEYS) setSetting(k, settings[k]);

  // Run the simulation headless (no rendering), e.g. __game.simulate(90, true)
  const simulate = (seconds: number, driver: Driver = true, probe: number | null = null) => {
    const n = Math.round(seconds / DT), log: ProbeSample[] = [];
    for (let k = 0; k < n; k++) {
      const c = session.car;
      // (a lead-in under way drives itself, whatever the driver, and hands over at the start spot)
      const inp = leadIn.input(typeof driver === 'function' ? driver(c, session.simTime) : driver === 'rl' && rl ? rl.input() : driver ? autopilot(c, track) : input.poll(DT));
      session.tick(inp, driver === true || driver === 'rl' || leadIn.active);
      leadIn.afterTick();
      gate.taint(session.simTime);
      if (probe && k % Math.round(probe / DT) === 0) {
        log.push({ t: +session.simTime.toFixed(2), s: Math.round(c.proj.s), kmh: Math.round(c.speedF * 3.6), g: c.gear, lat: +c.proj.lat.toFixed(1), y: +c.pos.y.toFixed(3), up: +c.up.y.toFixed(3) });
      }
    }
    return log;
  };
  window.__game = {
    simulate, setSetting,
    setAutopilot: async (on) => {
      autoOn = on !== false; rlOn = on === 'rl'; rl?.reset();
      if (autoOn) leadIn.cancel();
      if (rlOn) await loadRl(); else { rl = null; rlFile = ''; rlLoads++; }
      return !!rl;
    },
    get policy() { return rl ? { file: rlFile, meta: rl.policy.meta } : null; },
    get car() { return session.car; }, get simTime() { return session.simTime; },
    session, timing, track, input, autopilot, brakeMarkers: stage.brakeMarkers, stage, mirror, weather,
    get multiplayer() { return netRt?.mp ?? null; },
  };

  const handleHotkeys = () => {
    const car = session.car;
    if (menu.isOpen) input.pressed.clear();
    if (input.takeAction('menu') || input.takePressed(MENU_KEY)) menu.open();
    if (input.takeAction('camera')) cycleSetting('camera');
    if (input.takeAction('gearbox')) {
      cycleSetting('gearbox');
      hud.showMsg(`${car.manual ? 'Manual' : 'Automatic'} gears<small>${car.manual ? `${keyText('shiftUp')} up, ${keyText('shiftDown')} down (or RB / LB)` : 'Shifts for you'}</small>`, 1.8);
    }
    if (input.takeAction('shiftUp')) car.pendingShift = Math.min(car.pendingShift + 1, 2);
    if (input.takeAction('shiftDown')) car.pendingShift = Math.max(car.pendingShift - 1, -2);
    if (car.shiftDenied) { car.shiftDenied = false; hud.showMsg('Downshift blocked<small>Engine would over-rev</small>', 1); }
    if (input.takeAction('tc')) { cycleSetting('tc'); hud.showMsg(`Traction control ${car.tc ? 'ON' : 'OFF'}`, 1.2); }
    if (input.takeAction('ers')) {
      if (car.ersDeploy == null || !car.setErsDeploy) hud.showMsg(`ERS<small>${car.spec.name} has no hybrid to control</small>`, 1.2);
      else if (!car.ersAllowed) hud.showMsg('No ERS in the time trial<small>The engine alone: the hybrid deploys in race weekends</small>', 1.8);
      else { car.setErsDeploy(!car.ersDeploy); hud.showMsg(car.ersDeploy ? 'ERS deployment ON<small>The hybrid deploys and harvests by itself</small>' : 'ERS deployment OFF<small>Harvesting only: saving the battery</small>', 1.5); }
    }
    if (input.takeAction('mute')) { cycleSetting('sound'); hud.showMsg(audio.muted ? 'Sound off' : 'Sound on', 1); }
    if (input.takeAction('steering')) {
      cycleSetting('steering');
      hud.showMsg(input.mouse.enabled ? 'Mouse steering<small>Cursor left/right of centre steers · left click throttle · right click brake · scroll to shift</small>' : 'Keyboard steering', 2.2);
    }
    if (input.takeAction('help')) hud.toggleHelp();
    if (input.takeAction('tyre')) {
      const w = netRt?.mp.weekend;
      if (w && car.compounds.length > 1) { w.cycleCompound(); const c = car.compounds.find((k) => k.id === w.nextCompound)!; hud.showMsg(`Next tyres: ${c.name}<small>Fitted at your next pit stop or restart</small>`, 1.5); }
      else if (!w) hud.showMsg('Tyre choice<small>For pit stops in a race weekend: Race vs AI or online</small>', 1.5);
    }
    if (input.takeAction('pit')) {
      const w = netRt?.mp.weekend;
      if (w) hud.showMsg(w.togglePitRequest() ? 'Box this lap<small>Follow the pit guidance into the lane</small>' : 'Pit request off<small>Staying out</small>', 1.5);
      else hud.showMsg('Pit stops<small>In a race weekend: Race vs AI or online</small>', 1.5);
    }
    if (input.takeAction('restart')) restart();
    input.pressed.clear();
  };

  const frame = (now: number) => {
    requestAnimationFrame(frame);
    const fdt = clamp((now - last) / 1000, 0, 0.1); last = now;   // (never negative: a timestamp that steps back would send the camera's easing off to infinity)
    const off = netRt?.offline ?? null, live = started && !paused, running = live || (!!netRt?.mp.weekend.keepsRunning && !off);
    if (off) { off.frame(fdt, running); if (!off.filled) off.fill();
      else if (raceOnFill) { raceOnFill = false; netRt!.mp.net.startWeekend(); menu.close(); } }
    const nowS = off ? off.t : now / 1000;
    if (netRt) {
      let fatal: { code: number; message: string } | null = null;
      for (const e of netRt.mp.update(nowS, !running)) {
        if (e.type === 'error' && e.fatal) fatal = { code: e.code, message: e.message };
        if (e.type === 'closed') { netClosed(e.reason, fatal); break; }
        onNetEvent(e);
        if (!netRt) break;   // (left: the page is reloading onto another circuit)
      }
      if (netRt) for (const n of netRt.mp.takeNotices()) {
        if (off && (n.kind === 'join' || n.kind === 'leave')) continue;
        if (n.kind === 'flag') hud.showMsg(`${n.text}${n.sub ? `<small>${n.sub}</small>` : ''}`, 2.5);
        else netRt.board.notice(n);
      }
      if (netRt && menu.isOpen && now - menuTick > 250) { menuTick = now; menu.refresh(); }   // the room page's clocks
    }

    const padMenu = input.pollMenuPad();   // every frame, so a button held when the menu opens doesn't count
    if (menu.isOpen) for (const code of padMenu) menu.press(code);
    handleHotkeys();
    input.mouse.active = live && !autoOn;   // (with the frame's ticks: the one that opens the menu still drives, so nothing held eases off)

    if (running) {
      acc += fdt;
      let steps = 0;
      while (acc >= DT && steps < MAX_STEPS_PER_FRAME) {
        // (the player's input is polled during a lead-in too, so the pedals held then are down at the handover)
        const inp = !live ? PARKED : autoOn ? autoInput() : leadIn.input(input.poll(DT));
        if (netRt) {
          const tickAt = nowS - (acc - DT);   // (the local time this tick's state is for)
          netRt.mp.tick(inp, autoOn && live, tickAt, !live);
          netRt.offline?.tick(tickAt);
          gate.taint(session.simTime);
        }
        else {
          const bot = autoOn || leadIn.active;
          session.tick(inp, bot); leadIn.afterTick();
          sendLap(gate.afterTick(timing, session.simTime, bot));
        }
        acc -= DT; steps++;
      }
      if (steps === MAX_STEPS_PER_FRAME) acc = 0;
    } else netRt?.mp.idle(nowS);
    const alpha = clamp(acc / DT, 0, 1), car = session.car, simDt = running ? fdt : 0;
    car.render(alpha, simDt);
    for (const o of session.others) o.car.render(alpha, simDt);
    dust.update(simDt, car, camera, renderer);
    cam.lookBack = !menu.isOpen && input.lookingBack();
    cam.update(fdt, car);
    const ghostOn = settings.ghost !== 'off' && !netRt?.mp.weekend.inRace;
    if (ghost.enabled !== ghostOn) ghost.enabled = ghostOn;
    const autoGhost = ghostOn && settings.ghost === 'auto';
    timing.reference = autoGhost ? autoRef : null;   // the delta is to the ghost's lap
    ghost.update(car, autoGhost ? autoLap : timing.ghost, timing.lapStart, session.simTime, alpha, camera);
    if (netRt) netRt.view.update(netRt.mp, nowS - DT, camera, simDt, !hud.hidden && !menu.isOpen);
    cockpitDisplay.update(car, timing, session.simTime, alpha, cam.mode === 'driver' && !cam.lookBack);
    if (netRt) weather.set({ rain: netRt.mp.weekend.rain, wetness: netRt.mp.weekend.wetness });   // the room's weather
    else weather.set(devWeather ?? DRY);
    weather.update(simDt, cam, session, netRt?.view);
    audio.update(car, fdt, started && !paused);

    hud.handleEvents(timing);
    startLights.update(leadIn, session.simTime);
    hud.update({ car, timing, simTime: session.simTime, alpha, dt: fdt, autoOn: autoOn || leadIn.active, paused, mouseSteer: input.mouse.enabled ? input.mouse.steer : null, ghost: ghost.shown ? ghost.mapPos : null,
      others: netRt?.view.dots, netGhost: netRt?.mp.noCollide, lapState: netRt?.mp.weekend.lapState, pitRequest: !!netRt?.mp.weekend.pitRequest });
    if (netRt && !hud.hidden) { netRt.board.update(netRt.mp, netRt.view.status, fdt, !live); netRt.race.update(netRt.mp, nowS, fdt); }

    if (menu.covers) return;
    renderer.render(scene, camera);
    const cockpitView = cam.mode === 'onboard' || cam.mode === 'driver';
    mirror.render(renderer, scene, stage.sun, car, mirror.wanted(cockpitView) && !hud.hidden && !menu.isOpen && !cam.lookBack, ghost, camera);
  };
  if (booted) {
    startNet(booted.mod, booted.net, booted.server);
    if (launch.kind === 'create') setUpRoom(booted.mod, booted.net);
  } else if (launch.kind === 'ai') void enterOffline();
  else menu.close();
  if (rlOn) await loadRl();   // (before the first tick: the policy starts from the start spot, as in training)
  last = performance.now();
  requestAnimationFrame(frame);
  // A hidden tab gets no frames: keep a room's connection alive meanwhile (the relay drops a client it has not heard
  // from for 10 s), with the car sent as paused (the simulation is stopped too: frames cap their time step).
  setInterval(() => {
    const t = performance.now();
    if (!netRt || netRt.offline || t - last < 500) return;   // (Race vs AI's clock stops with the frames: nothing to keep alive)
    for (const e of netRt.mp.update(t / 1000, true)) {
      if (e.type === 'closed') { netClosed(e.reason, null); return; }
      onNetEvent(e);
      if (!netRt) return;
    }
    netRt.mp.idle(t / 1000);
  }, 1000);
}

// Two frames: the loading screen is on the screen before the build holds up the page.
const painted = () => new Promise<void>((r) => { if (document.hidden) r(); else requestAnimationFrame(() => requestAnimationFrame(() => r())); });

// A launch left for the next page (another circuit), in this tab only.
const LAUNCH_KEY = 'fastroads.launch';
function leaveLaunch(l: Launch) { try { sessionStorage.setItem(LAUNCH_KEY, JSON.stringify(l)); } catch { /* storage unavailable: the next page shows the menu */ } }
function takeLaunch(): Launch | null {
  try {
    const l = JSON.parse(sessionStorage.getItem(LAUNCH_KEY) ?? 'null') as Launch | null;
    sessionStorage.removeItem(LAUNCH_KEY);
    return l && ['trial', 'ai', 'create'].includes(l.kind) ? l : null;
  } catch { return null; }
}

// Into a room: joined (with this tab's seat, if it has one there), or created (a made-up code, or the one given).
type Reached = { ok: true; mod: NetModule; net: NetClient } | { ok: false; text: string; offer?: NetStatus['offer']; room?: string };
async function reachRoom(l: Launch & { kind: 'join' | 'create' }, server: string, circuit: TrackId, car: CarId): Promise<Reached> {
  const mod = await import('./netGame').catch(() => null);
  if (!mod) return { ok: false, text: 'Multiplayer failed to load.', offer: 'reload', room: l.room };
  const o = { server, name: netName(), car, circuit };
  const r: Joined = l.kind === 'create' ? await mod.createRoom(o, l.room, l.room ? 1 : 5)
    : await mod.connect({ ...o, room: l.room, mode: 'join', token: loadSeat(l.room, server) ?? undefined });
  return r.ok ? { ok: true, mod, net: r.net } : { ok: false, text: r.text, offer: r.offer, room: l.room };
}

// The player's name in rooms: the saved one, or one made up (and saved) the first time.
function netName(): string {
  const p = loadNetPrefs();
  if (p.name.trim()) return p.name.trim();
  const name = randomName();
  saveNetPrefs({ ...p, name });
  return name;
}

const DRY = { rain: 0, wetness: 0 } as const;
const PARKED: DriveInput = { throttle: 0, brake: 0, steer: 0, analog: false, steerAngle: null };

// The ?opponents value: a count of the player's car (none given: one), or car ids separated by commas (unknown ids
// are skipped).
function opponentCars(value: string | null, player: CarId): CarId[] {
  if (value == null) return [];
  const n = value === '' ? 1 : Number(value);
  if (Number.isInteger(n)) return Array<CarId>(Math.max(0, Math.min(n, 12))).fill(player);
  return value.split(',').map((v) => v.trim()).filter((v): v is CarId => v in CARS);
}
