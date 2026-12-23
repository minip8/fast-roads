import { clearStore, loadStore } from './bestTimes';
import { CAR_LIST, type CarId } from './carList';
import type { Live } from './game';
import { Input } from './input';
import { bindKey, copyBindings, DEFAULT_BINDINGS, loadBindings, saveBindings, type Bindings } from './keys';
import { netName, type NetModule, reachRoom, serverFor, takeLaunch } from './launch';
import { httpBase, Leaderboard } from './leaderboard';
import { Menu, type Launch, type MenuHost, type Pick } from './menu';
import type { NetClient } from './net';
import { loadNetPrefs, roomFromUrl, roomUrl, saveNetPrefs } from './netPrefs';
import { loadOfflinePrefs, offlineFromUrl, patchOfflinePrefs } from './offlinePrefs';
import { DEFAULT_SETTINGS, loadSettings, nextOption, saveSettings, SETTING_KEYS } from './settings';
import { StartupError } from './startup';
import { TRACKS, type TrackId } from './tracks';

// The page until something is launched: the menu. No physics or 3D code is imported here (test/menuBundle.test.ts).
export async function main() {
  const params = new URLSearchParams(location.search);
  const settings = loadSettings();
  const live: Live = { bindings: loadBindings(), netStatus: { state: 'off', text: '' }, onBindings: () => {} };
  const boardFor = (car: CarId) => CAR_LIST[car].storeKey;
  const board = new Leaderboard({ base: () => httpBase(serverFor()), name: netName, onChange: () => queueMicrotask(() => menu.refresh()) });
  // Best laps for the menu, read once each until the menu next opens
  const bestCache = new Map<string, number | null>();
  const savedBest = ({ track, car }: Pick) => {
    const key = TRACKS[track].storeKey + CAR_LIST[car].storeKey;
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
    bindings: () => live.bindings,
    rebind: (action, slot, code) => { setBindings(bindKey(live.bindings, action, slot, code)); menu.rebuild(); },
    resetBindings: () => { setBindings(copyBindings(DEFAULT_BINDINGS)); menu.rebuild(); },
    restart: () => {},
    resetBestTimes: ({ track, car }) => { clearStore(TRACKS[track].storeKey + CAR_LIST[car].storeKey); bestCache.clear(); menu.rebuild(); },
    ready: () => null, onOpen: () => {}, onClose: () => {},
    net: {
      status: () => live.netStatus,
      prefs: () => loadNetPrefs(),
      setPrefs: (p) => saveNetPrefs({ ...loadNetPrefs(), ...p }),
      retry: () => { if (lastTry) launched(lastTry); },
      leave: () => {}, room: () => null, raceGoesOn: () => false, tyre: null,
      offline: { prefs: () => loadOfflinePrefs(), setPrefs: patchOfflinePrefs },
    },
    board: {
      state: ({ track, car }) => board.state(track, boardFor(car)),
      refresh: ({ track, car }, maxAge = 0) => { void board.refresh(track, boardFor(car), maxAge); },
    },
  };
  const setBindings = (b: Bindings) => { live.bindings = b; saveBindings(b); live.onBindings(b); };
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
      live.netStatus = { state: 'off', text: '' };
      if (r.net.circuit !== settings.track && r.net.circuit in TRACKS) { settings.track = r.net.circuit as TrackId; saveSettings(settings); }
      booted = { mod: r.mod, net: r.net, server };
      // keep the link alive while the circuit is built (the relay drops a client it has not heard from in 10 s); the
      // events wait in the client for Multiplayer
      const net = r.net;
      bootKeep = window.setInterval(() => net.update(performance.now() / 1000), 250);
      break;
    }
    live.netStatus = { state: 'error', text: r.text, offer: r.offer, room: r.room };
    history.replaceState(null, '', roomUrl(null));
  }

  const def = TRACKS[settings.track];
  menu.loading(def.id, 'Loading the circuit…');
  // The code that drives: its own download, so the menu never waits for it (vite.config.ts has it prefetched).
  const { startGame } = await import('./game').catch((err: unknown) => { throw new StartupError('download', 'game modules failed to load', { cause: err }); });
  await startGame({ params, settings, live, menu, frontHost, input, board, savedBest, forgetBests: () => bestCache.clear(), launch, booted, bootKeep, def });
}
