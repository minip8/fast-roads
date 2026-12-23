import { allCircuits, circuitInfo } from './catalog';
import { CAR_LIST, type CarId } from './carList';
import { $ } from './dom';
import { MENU_KEY, type Action, type Bindings, type Slot } from './keys';
import type { BoardState } from './leaderboard';
import type { JoinOffer, RoomLog } from './lobby';
import { boardHtml, buildRaceEditor, type AiChoices, type LobbyKit, raceLine } from './menuRace';
import { buildDrivers, buildRoomCol, buildRoomRace, buildRoomTimes, carLock, roomEditable } from './menuRoom';
import { buildSearch, buildSettings, nameRow } from './menuSettings';
import { button, choiceRow, circuitMap, h, textField, type MenuBuilder, type MenuItem, type Region } from './menuUi';
import type { NetClient, RoomSettings } from './net';
import { parseInvite, type NetPrefs } from './netPrefs';
import { SKILLS, type OfflinePrefs } from './offlinePrefs';
import { SECTIONS, type SettingKey, type Settings, type SettingSection } from './settings';
import { TRACKS, type TrackId } from './tracks';
import { clamp, fmtTime, wrapI } from './util';

// What to drive next. Choosing only changes this: the circuit is built when a session is launched.
export interface Pick { track: TrackId; car: CarId }
export type Launch = { kind: 'trial' } | { kind: 'ai' } | { kind: 'create'; room?: string } | { kind: 'join'; room: string; server: string };

export interface MenuHost {
  readonly settings: Readonly<Settings>;
  loaded(): TrackId | null;             // the circuit built in this page (null: none yet)
  started(): boolean;                   // the car has been driven
  launch(l: Launch, pick: Pick): void;
  keepPick(pick: Pick): void;           // a choice made, not launched
  bestLap(track: TrackId, car: CarId): number | null;
  setSetting<K extends SettingKey>(key: K, value: Settings[K]): void;
  cycleSetting(key: SettingKey, dir?: number): void;
  resetSettings(): void;
  bindings(): Readonly<Bindings>;
  rebind(action: Action, slot: Slot, code: string | null): void;
  resetBindings(): void;
  restart(): void;
  resetBestTimes(pick: Pick): void;
  ready(): Promise<void> | null;        // what the game still loads before it can be shown (null: nothing)
  onOpen(): void;
  onClose(): void;
  readonly net: NetHost;
  readonly board: { state(p: Pick): BoardState | null; refresh(p: Pick, maxAge?: number): void };
}

// Multiplayer, as the menu sees it off: not in a room (text: why it was left, if it was); connecting; joined; error
// (text: what went wrong, offer: the one thing to do about it, room: the room it was about).
export interface NetStatus { state: 'off' | 'connecting' | 'joined' | 'error'; text: string; offer?: JoinOffer; room?: string }
interface NetHost {
  status(): NetStatus;
  prefs(): NetPrefs;
  setPrefs(p: Partial<NetPrefs>): void;
  retry(): void;                        // the last room tried again (rejoining with this tab's seat)
  leave(): void;
  room(): RoomView | null;
  raceGoesOn(): boolean;
  // The starting tyre for the room's sessions (Weekend.setStartCompound fits it whenever a session puts the car on track).
  readonly tyre: TyreChoice | null;
  readonly offline: { prefs(): OfflinePrefs; setPrefs(p: Partial<OfflinePrefs>): void };
}
// A room, or a race against the AI, which is one too (offline.ts): `offline` has the AI's options, live.
export interface RoomView {
  readonly net: NetClient;
  readonly kit: LobbyKit;
  readonly log: RoomLog;
  readonly invite: string;
  now(): number;                        // local clock (s) for net.serverTime / sample
  readonly offline: (AiChoices & { filled(): boolean }) | null;
}
interface TyreChoice {
  options(): { id: string; name: string }[];   // the current car's compounds
  get(): string | null;
  set(id: string | null): void;
}

type Mode = 'trial' | 'race' | 'online' | 'settings';
const MODES: [Mode, string][] = [['trial', 'Time trial'], ['race', 'Race AI'], ['online', 'Online'], ['settings', 'Settings']];
type Pane = 'circuit' | 'car' | 'times' | 'race' | 'join' | 'drivers';
const PANE_TITLES: Record<Pane, string> = { circuit: 'Circuit', car: 'Car', times: 'Times', race: 'Race', join: 'Join a room', drivers: 'Drivers' };
interface Confirm { id: string; label: string; confirm: string; run: () => void; visible?: () => boolean }
type NavItem = MenuItem & { region: Region };

const NARROW = '(max-width: 760px)';

// The menu has two pages. front: the full-screen way in (a mode, what to drive, one button). pause: a column over the
// game. Both are a column on the left whose rows open a pane beside it (over it on a phone).
export class Menu implements MenuBuilder {
  isOpen = true;
  draft: Pick;
  capture: { action: Action; slot: Slot } | null = null;   // the key being rebound
  moreOpen = false;
  private page: 'front' | 'pause' = 'front';
  private mode: Mode = 'trial';
  private pauseSettings = false;
  private section: SettingSection = 'general';
  private readonly panes = new Map<string, Pane | null>([['trial', 'circuit'], ['race', 'race'], ['online', 'join']]);
  private opened = false;               // on a phone: the pane is showing, over the column
  private readonly overlay = $('overlay');
  private readonly menuEl = $('menu');
  private readonly head = $('menuHead');
  private readonly col = $('menuCol');
  private readonly pane = $('menuPane');
  private items: NavItem[] = [];
  private updates: { fn: () => void; region: Region }[] = [];
  private region: Region = 'col';
  private focus: NavItem | null = null;
  private primary: MenuItem | null = null;
  private armed = '';                   // a confirm button pressed once (a second press within 3 s does it)
  private armTimer = 0;
  private shows = 0;                    // +1 for each page or loading screen shown
  private joinText = '';
  private query = '';                   // the Settings search: its results replace the section
  private searchBox: HTMLInputElement | null = null;
  private kit: LobbyKit | null = null;
  private kitAsked = false;
  private built = '';
  // The host's settings changes not yet echoed by the relay: shown at once, and merged into the next change (the
  // relay takes the settings whole).
  private pending: Partial<RoomSettings> = {};
  private pendingN = 0;
  private pendingAt = 0;

  constructor(public host: MenuHost) {
    this.draft = this.current();
    addEventListener('keydown', (e) => this.onKey(e));
    this.overlay.addEventListener('focusin', (e) => {
      const it = this.items.find((x) => x.el.contains(e.target as Node));
      if (it) { this.focus = it; this.region = it.region; }
    });
    // a click anywhere else gives up on rebinding
    addEventListener('pointerdown', (e) => {
      if (this.capture && !(e.target as Element).closest?.('.keycap.capturing')) { this.capture = null; this.build(); }
    }, true);
  }

  private get shown() { return this.isOpen && !this.menuEl.hidden; }
  // Nothing of the game can be seen: it need not be drawn.
  get covers() { return this.isOpen && (this.menuEl.hidden || this.page === 'front'); }

  // The loading screen, in place of the menu until the next page is shown.
  loading(track: TrackId | null, text: string) {
    this.isOpen = true; this.shows++;
    this.overlay.classList.remove('hidden');
    this.menuEl.hidden = true; $('loading').hidden = false; $('loading').className = '';
    this.overlay.classList.add('front');
    $('loadState').textContent = text;
    if (!track) return;
    const info = circuitInfo(TRACKS[track]);
    $('loadMap').innerHTML = circuitMap(info, 3);
    $('loadName').textContent = info.name;
  }

  showFront(mode: Mode = this.mode) {
    this.page = 'front'; this.mode = mode; this.pauseSettings = false; this.opened = false;
    this.reveal();
  }
  // The room's page, or the paused time trial's.
  showPause(pane?: Pane | null) {
    this.page = 'pause'; this.pauseSettings = false; this.opened = !!pane;
    this.panes.set(this.key(), pane ?? null);
    this.reveal();
  }
  // The race just entered: what the player can do there first.
  enterRoom() { const r = this.host.net.room(); this.showPause(r && !matchMedia(NARROW).matches ? (r.net.isHost ? 'race' : 'drivers') : null); }

  private reveal() {
    const was = this.isOpen;
    this.isOpen = true; this.shows++; this.armed = ''; this.capture = null; this.focus = null; this.region = 'col';
    this.draft = this.current();
    this.overlay.classList.remove('hidden');
    $('loading').hidden = true; this.menuEl.hidden = false;
    if (!was) this.host.onOpen();
    this.build();
  }

  open() { if (!this.isOpen) this.showPause(null); }

  close() {
    const wait = this.host.ready();
    if (wait) {
      this.loading(this.host.loaded(), 'Loading the car…');
      const shows = this.shows;
      void wait.then(() => { if (shows === this.shows) this.close(); });   // (unless another page came up meanwhile)
      return;
    }
    this.isOpen = false; this.capture = null; this.overlay.classList.add('hidden');
    // drop focus so a held key can't press a button while the menu fades out
    if (this.overlay.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
    this.host.onClose();
  }

  refresh() { if (this.shown) this.update(); }
  rebuild() { if (this.shown) this.build(); }

  // A room event (game.ts passes them all): the host's settings coming back, and what changes the page's structure
  // (the host role, a session starting or ending) rebuilds it; the rest only updates.
  roomEvent(e: { type: string; session?: { phase: string; stage: string }; before?: unknown }) {
    if (e.type === 'settings' && --this.pendingN <= 0) { this.pending = {}; this.pendingN = 0; }
    if (!this.shown || this.page !== 'pause') return;
    const b = e.before as { phase: string; stage: string } | undefined;
    if (e.type === 'host' || e.type === 'welcome' || (e.type === 'session' && (b!.phase !== e.session!.phase || b!.stage !== e.session!.stage))) this.build();
    else if (e.type !== 'state' && e.type !== 'contact') this.update();
  }

  // The room's settings as shown: the relay's, with the host's changes still on their way on top.
  roomSettings(r: RoomView): RoomSettings {
    if (this.pendingN > 0 && performance.now() - this.pendingAt > 2000) { this.pending = {}; this.pendingN = 0; }
    return this.pendingN > 0 ? r.kit.normaliseSettings({ ...r.net.settings, ...this.pending }) : r.net.settings;
  }
  setRoom(r: RoomView, patch: Partial<RoomSettings>) {
    if (!roomEditable(r)) return;
    this.pending = { ...this.pending, ...patch }; this.pendingN++; this.pendingAt = performance.now();
    r.net.setSettings(this.roomSettings(r));
    this.update();
  }

  // What is loaded and driven now; before anything is, the last choice.
  private current(): Pick { return { track: this.host.loaded() ?? this.host.settings.track, car: this.host.settings.car }; }
  setDraft(p: Partial<Pick>) {
    this.draft = { ...this.draft, ...p };
    if (this.page === 'front') this.host.keepPick(this.draft);
    this.opened = false;                // (on a phone: back to the column, which now shows the choice)
    this.build();
  }

  private get inSettings() { return this.page === 'front' ? this.mode === 'settings' : this.pauseSettings; }
  private get searching() { return this.inSettings && !!this.query.trim(); }
  private room() { return this.page === 'pause' ? this.host.net.room() : null; }
  private key() { return this.page === 'front' ? this.mode : this.room() ? 'room' : 'pause'; }
  private openPane(p: Pane | null) {
    this.panes.set(this.key(), p); this.opened = p != null;
    this.build();
  }

  private adding: Region = 'col';
  add(item: MenuItem) { this.items.push({ ...item, region: this.adding }); }
  onUpdate(fn: () => void) { this.updates.push({ fn, region: this.adding }); }

  // Rebuild everything (another page or pane, a choice of circuit, bindings). Settings changes only update() the
  // elements there are, so a slider being dragged isn't replaced under the pointer.
  build() {
    const hadFocus = this.hasFocus(), region = this.region;
    const k = this.focus ? this.items.filter((x) => x.region === region && this.visible(x)).indexOf(this.focus) : -1;
    const pane = this.inSettings ? null : this.panes.get(this.key()) ?? null;
    const view = `${this.key()}/${this.inSettings ? `settings-${this.query || this.section}` : pane}`, scroll = view === this.built ? this.pane.scrollTop : 0;
    this.built = view;
    this.items = []; this.updates = []; this.primary = null; this.searchBox = null;
    this.menuEl.className = [this.page, this.inSettings || pane ? 'haspane' : '', this.opened ? 'opened' : '', this.inSettings ? 'settings' : '', this.searching ? 'searching' : ''].join(' ');
    this.overlay.classList.toggle('front', this.page === 'front');
    for (const el of [this.head, this.col, this.pane]) el.replaceChildren();
    this.adding = 'head'; this.buildHead();
    this.adding = 'col'; this.buildCol();
    this.adding = 'pane'; this.buildPane(pane);
    this.update();
    this.pane.scrollTop = scroll;
    if (k >= 0) {
      const same = this.items.filter((x) => x.region === region && this.visible(x));
      this.focus = same[clamp(k, 0, same.length - 1)] ?? this.items.find((x) => this.visible(x)) ?? null;
      if (hadFocus && this.focus) this.target(this.focus).focus({ preventScroll: true });
    } else this.focus = null;
  }

  update() { for (const it of this.items) it.update?.(); for (const u of this.updates) u.fn(); }

  private buildHead() {
    if (this.page !== 'front') return;
    this.head.append(h('span', 'wordmark', 'Fast Roads'));
    const tabs = h('div', 'modes'); tabs.setAttribute('role', 'tablist');
    for (const [id, label] of MODES) {
      const bt = button(id === this.mode ? 'on' : '', label), run = () => this.setMode(id);
      bt.setAttribute('role', 'tab'); bt.setAttribute('aria-selected', String(id === this.mode));
      bt.addEventListener('click', run);
      tabs.append(bt);
      this.add({ el: bt, run });
    }
    this.head.append(tabs);
    if (this.host.started()) this.action(this.head, 'Back to the track', () => this.showPause(null));
  }
  private setMode(mode: Mode) { if (mode !== this.mode) { this.mode = mode; this.query = ''; this.opened = false; this.armed = ''; this.capture = null; this.build(); } }

  // A plain button; the page's main one answers Enter before anything has the focus.
  action(parent: HTMLElement, label: string, run: () => void, primary = false) {
    const bt = button('btn' + (primary ? ' primary' : ''), label), item = { el: bt, run: () => { if (!bt.disabled) run(); } };
    bt.addEventListener('click', run);
    parent.append(bt);
    this.add(item);
    if (primary) this.primary = item;
    return bt;
  }

  confirmButton(parent: HTMLElement, o: Confirm) {
    const bt = button('link'), run = () => {
      clearTimeout(this.armTimer);
      if (this.armed === o.id) { this.armed = ''; o.run(); this.refresh(); return; }
      this.armed = o.id;
      this.armTimer = window.setTimeout(() => { this.armed = ''; this.refresh(); }, 3000);
      this.update();
    };
    bt.addEventListener('click', run);
    parent.append(bt);
    this.add({ el: bt, run, update: () => {
      const armed = this.armed === o.id;
      bt.textContent = armed ? o.confirm : o.label; bt.classList.toggle('armed', armed);
      bt.hidden = !armed && !!o.visible && !o.visible();
    } });
  }

  // A row of the column that opens its pane.
  navRow(parent: HTMLElement, pane: Pane, label: string, value: () => string) {
    const on = this.panes.get(this.key()) === pane && !this.inSettings;
    const bt = button('navrow' + (on ? ' active' : '')), val = h('span', 'val'), run = () => this.openPane(on && this.page === 'pause' && !this.opened ? null : pane);
    bt.append(h('span', '', label), val);
    if (on) bt.setAttribute('aria-current', 'true');
    bt.addEventListener('click', run);
    parent.append(bt);
    this.add({ el: bt, run, update: () => { val.textContent = value(); } });
  }
  settingsRow(parent: HTMLElement) {
    const bt = button('navrow'), run = () => { this.pauseSettings = true; this.query = ''; this.opened = false; this.build(); };
    bt.append(h('span', '', 'Settings'));
    bt.addEventListener('click', run);
    parent.append(bt);
    this.add({ el: bt, run });
  }

  private buildCol() {
    const c = this.col;
    if (this.inSettings) { this.buildSections(c); return; }
    const room = this.room();
    if (room) { buildRoomCol(this, c, room); return; }
    if (this.page === 'pause') this.buildPauseCol(c); else this.buildFrontCol(c);
  }

  private buildSections(c: HTMLElement) {
    if (this.page === 'pause') { const top = h('div', 'coltop'); top.append(h('h1', '', 'Settings')); c.append(top); }
    const box = textField(this, c, this.query, { placeholder: 'Search settings', 'aria-label': 'Search settings', enterkeyhint: 'search' }, () => this.go(this.entry('pane')));
    box.classList.add('search');
    box.addEventListener('input', () => this.search(box.value));
    this.searchBox = box;
    const nav = h('nav', 'navlist'); c.append(nav);
    for (const [id, label] of SECTIONS) {
      const bt = button('navrow'), run = () => { this.section = id; this.query = ''; this.opened = true; this.build(); };
      this.onUpdate(() => bt.classList.toggle('active', id === this.section && !this.searching));
      bt.append(h('span', '', label));
      bt.addEventListener('click', run);
      nav.append(bt);
      this.add({ el: bt, run });
    }
    if (this.page === 'pause') { const acts = h('div', 'actions'); c.append(acts); this.action(acts, 'Back', () => this.back()); }
  }

  // Only the pane is rebuilt, so the field being typed in stays.
  private search(text: string) {
    this.query = text; this.opened = false;
    this.menuEl.classList.toggle('searching', this.searching); this.menuEl.classList.remove('opened');
    this.items = this.items.filter((x) => x.region !== 'pane'); this.updates = this.updates.filter((x) => x.region !== 'pane');
    this.pane.replaceChildren(); this.pane.scrollTop = 0;
    this.adding = 'pane'; this.buildPane(null);
    this.update();
  }
  private openSearch() {
    if (!this.inSettings) { if (this.page === 'front') this.setMode('settings'); else { this.pauseSettings = true; this.query = ''; this.build(); } }
    if (this.opened) { this.opened = false; this.build(); }
    this.searchBox?.focus(); this.searchBox?.select();
  }

  private buildFrontCol(c: HTMLElement) {
    const { host } = this, info = circuitInfo(TRACKS[this.draft.track]);
    const hero = button('hero' + (this.panes.get(this.mode) === 'circuit' ? ' active' : '')), run = () => this.openPane('circuit');
    hero.innerHTML = circuitMap(info, 3.6);
    const text = h('span', 'herotext');
    text.append(h('b', '', info.name), h('span', '', `${info.place}, ${info.lengthKm.toFixed(2)} km`));
    hero.append(text, h('span', 'change', 'Change circuit'));
    hero.addEventListener('click', run);
    c.append(hero);
    this.add({ el: hero, run });

    const nav = h('nav', 'navlist'); c.append(nav);
    this.navRow(nav, 'car', 'Car', () => CAR_LIST[this.draft.car].name);
    if (this.mode === 'trial') this.navRow(nav, 'times', 'Times', () => { const t = host.bestLap(this.draft.track, this.draft.car); return t != null ? `Your best ${fmtTime(t)}` : 'No lap yet'; });
    if (this.mode === 'race') this.navRow(nav, 'race', 'Race', () => {
      const p = host.net.offline.prefs(), ai = `${p.opponents} AI, ${SKILLS.find((k) => k.id === p.skill)?.name.toLowerCase()}`;
      return this.kit ? `${raceLine(this.kit, this.raceSettings(this.kit))}, ${ai}` : ai;
    });
    if (this.mode === 'online') this.navRow(nav, 'join', 'Join with a code', () => '');

    this.netStatus(c);
    const acts = h('div', 'actions'); c.append(acts);
    const go = this.mode === 'trial' ? 'Drive' : this.mode === 'race' ? 'Start race' : 'Create a room';
    const kind = this.mode === 'trial' ? 'trial' : this.mode === 'race' ? 'ai' : 'create';
    const bt = this.action(acts, go, () => this.launch({ kind }), true);
    this.onUpdate(() => { bt.disabled = host.net.status().state === 'connecting'; });
  }

  private buildPauseCol(c: HTMLElement) {
    const { host } = this, at = this.current(), d = this.draft, moved = d.track !== at.track, changed = moved || d.car !== at.car;
    const top = h('div', 'coltop'); c.append(top);
    top.append(h('span', 'small', host.started() ? 'Paused' : 'Ready'), h('h1', '', TRACKS[at.track].name));
    const acts = h('div', 'actions'); c.append(acts);
    if (changed) {
      this.action(acts, moved ? `Drive ${TRACKS[d.track].name}` : `Drive the ${CAR_LIST[d.car].name}`, () => this.launch({ kind: 'trial' }), true);
      this.action(acts, 'Resume without changing', () => this.close());
    } else {
      this.action(acts, 'Resume', () => this.close(), true);
      this.action(acts, 'Restart lap', () => { host.restart(); this.close(); });
    }
    const nav = h('nav', 'navlist'); c.append(nav);
    this.navRow(nav, 'circuit', 'Circuit', () => TRACKS[d.track].name);
    this.navRow(nav, 'car', 'Car', () => CAR_LIST[d.car].name);
    this.navRow(nav, 'times', 'Times', () => { const t = host.bestLap(d.track, d.car); return t != null ? `Your best ${fmtTime(t)}` : 'No lap yet'; });
    this.settingsRow(nav);
    const foot = h('div', 'colfoot'); c.append(foot);
    const main = button('link', 'Main menu'), run = () => this.showFront('trial');
    main.addEventListener('click', run); foot.append(main);
    this.add({ el: main, run });
  }

  launch(l: Launch) { this.host.launch(l, { ...this.draft }); }

  // What happened to a room or a race (an error, joining, having left), with what to do about it.
  private netStatus(c: HTMLElement) {
    if (this.mode === 'trial') return;
    const { net } = this.host, box = h('div', 'status'), text = h('p', ''); box.setAttribute('role', 'status');
    box.append(text); c.append(box);
    this.onUpdate(() => { const s = net.status(); box.hidden = !s.text; text.textContent = s.text; box.classList.toggle('error', s.state === 'error'); });
    const offer = (label: () => string, show: (s: NetStatus) => boolean, run: () => void) => {
      const bt = this.action(box, '', run);
      this.onUpdate(() => { const s = net.status(); bt.hidden = s.state !== 'error' || !show(s); bt.textContent = label(); });
    };
    offer(() => 'Reload the page', (s) => s.offer === 'reload', () => location.reload());
    offer(() => `Open room ${net.status().room ?? ''}`, (s) => s.offer === 'create' && !!s.room, () => this.launch({ kind: 'create', room: net.status().room }));
    offer(() => 'Try again', (s) => s.offer === 'retry', () => net.retry());
  }

  private buildPane(pane: Pane | null) {
    const c = this.pane, room = this.room();
    if (!pane && !this.inSettings) return;
    const head = h('div', 'panehead'), back = button('link back', 'Back');
    back.addEventListener('click', () => this.back());
    head.append(h('h2', '', this.searching ? 'Search' : this.inSettings ? SECTIONS.find(([s]) => s === this.section)![1] : pane === 'times' && room ? 'Results' : PANE_TITLES[pane!]), back);
    c.append(head);
    this.add({ el: back, run: () => this.back() });
    if (this.searching) buildSearch(this, c, this.query);
    else if (this.inSettings) buildSettings(this, c, this.section);
    else if (pane === 'circuit') this.buildCircuits(c);
    else if (pane === 'car') this.buildCars(c, room);
    else if (pane === 'join') this.buildJoin(c);
    else if (room && pane === 'race') buildRoomRace(this, c, room);
    else if (room && pane === 'drivers') buildDrivers(this, c, room);
    else if (room && pane === 'times') buildRoomTimes(this, c, room);
    else if (pane === 'times') this.buildTimes(c);
    else if (pane === 'race') this.buildRace(c);
  }

  private buildCircuits(c: HTMLElement) {
    const grid = h('div', 'circuits'); c.append(grid);
    for (const info of allCircuits()) {
      const on = info.id === this.draft.track, bt = button('tile' + (on ? ' on' : '')), run = () => this.setDraft({ track: info.id });
      bt.innerHTML = circuitMap(info, 6);
      const t = this.host.bestLap(info.id, this.draft.car);
      bt.append(h('b', '', info.name), h('span', t != null ? 'num' : '', t != null ? fmtTime(t) : info.country));
      bt.setAttribute('aria-pressed', String(on));
      bt.addEventListener('click', run);
      grid.append(bt);
      this.add({ el: bt, run });
    }
  }

  private buildCars(c: HTMLElement, room: RoomView | null) {
    const { host } = this, grid = h('div', 'carlist'); c.append(grid);
    const cur = () => (room ? host.settings.car : this.draft.car);
    const lock = (id: CarId) => (room ? carLock(this, room, id) : null);
    const pick = (id: CarId) => {
      if (lock(id)) return;
      if (!room) this.setDraft({ car: id });
      else if (this.roomSettings(room).car && this.roomSettings(room).car !== id) this.setRoom(room, { car: id });   // (game.ts then switches to it)
      else host.setSetting('car', id);
    };
    for (const spec of Object.values(CAR_LIST)) {
      const bt = button('car'), best = h('span', 'best');
      const facts = h('span', 'facts');
      facts.innerHTML = `<b>${Math.round(spec.powerKw * 1.341).toLocaleString('en')}</b> hp <b>${Math.round(spec.kg).toLocaleString('en')}</b> kg`;
      bt.append(h('b', 'name', spec.name), h('span', '', spec.blurb), facts, best);
      bt.addEventListener('click', () => pick(spec.id));
      grid.append(bt);
      this.add({ el: bt, run: () => pick(spec.id), update: () => {
        const on = cur() === spec.id, t = host.bestLap(this.draft.track, spec.id);
        bt.classList.toggle('on', on); bt.setAttribute('aria-pressed', String(on)); bt.disabled = !on && !!lock(spec.id);
        best.textContent = t != null ? `Your best here ${fmtTime(t)}` : '';
      } });
    }
    if (!room) return;
    const why = h('p', 'note'); c.append(why);
    this.onUpdate(() => { why.textContent = Object.values(CAR_LIST).map((s) => (s.id === cur() ? null : lock(s.id))).find((x) => x) ?? ''; });
    const tyre = host.net.tyre, options = tyre?.options() ?? [];
    if (!tyre || options.length < 2) return;
    const rows = h('div', 'rows'); c.append(rows);
    choiceRow<string | null>(this, rows, { label: 'Starting tyres', hint: 'Automatic picks for the session and the weather',
      options: [[null, 'Automatic'] as const, ...options.map((o) => [o.id, o.name] as const)], get: () => tyre.get(), set: (v) => { tyre.set(v); this.update(); } });
  }

  private buildTimes(c: HTMLElement) {
    const { host } = this, pick = { ...this.draft }, body = h('div', 'times');
    c.append(h('p', 'note', `${CAR_LIST[pick.car].name} at ${TRACKS[pick.track].name}. Every valid lap you drive counts.`), body);
    host.board.refresh(pick, 30_000);
    let html = '';
    this.onUpdate(() => { const now = boardHtml(host.board.state(pick)); if (now !== html) body.innerHTML = html = now; });
    const foot = h('div', 'foot'); c.append(foot);
    this.confirmButton(foot, { id: 'best', label: 'Clear my best lap here', confirm: 'Press again to clear it', run: () => host.resetBestTimes(pick), visible: () => host.bestLap(pick.track, pick.car) != null });
  }

  // The next race's settings, from the saved choices.
  private raceSettings(kit: LobbyKit) { return kit.raceSettings(this.host.net.offline.prefs().settings, this.draft.track, this.draft.car); }

  // Setting up a race against the AI, before anything is loaded: lobby.ts is fetched the first time it is shown.
  private buildRace(c: HTMLElement) {
    const off = this.host.net.offline, kit = this.kit;
    if (!kit) {
      const note = h('p', 'note', 'Loading…'); c.append(note);
      if (!this.kitAsked) {
        this.kitAsked = true;
        void import('./lobby').then((k) => { this.kit = k; this.rebuild(); }, () => { this.kitAsked = false; note.textContent = 'The race options failed to load. Check your connection.'; });
      }
      return;
    }
    buildRaceEditor(this, c, { kit, get: () => this.raceSettings(kit),
      set: (s) => { off.setPrefs({ settings: kit.normaliseSettings({ ...this.raceSettings(kit), ...s }) }); this.update(); },
      ai: { opponents: () => off.prefs().opponents, setOpponents: (n) => off.setPrefs({ opponents: n }), skill: () => off.prefs().skill, setSkill: (skill) => off.setPrefs({ skill }) } });
  }

  private buildJoin(c: HTMLElement) {
    const { net } = this.host;
    const row = h('div', 'join'); c.append(row);
    const go = () => { const inv = parseInvite(code.value); if (inv && net.status().state !== 'connecting') this.launch({ kind: 'join', ...inv }); };
    const code = textField(this, row, this.joinText, { placeholder: 'Room code or link', 'aria-label': 'Room code or invite link', autocapitalize: 'characters', enterkeyhint: 'go' }, go);
    code.addEventListener('input', () => { this.joinText = code.value; });
    const join = this.action(row, 'Join', go);
    const hint = h('p', 'note bad'); c.append(hint);
    this.onUpdate(() => {
      const typed = code.value.trim(), ok = !!parseInvite(typed);
      join.disabled = !ok || net.status().state === 'connecting';
      hint.textContent = typed && !ok ? 'A room code is up to 8 letters and digits, like K7QX.' : '';
    });
    const rows = h('div', 'rows'); c.append(rows);
    nameRow(this, rows);
    c.append(h('h3', '', 'No code?'), h('p', 'note', 'Create a room at the circuit on the left and send your friends the link. You choose the race and when it starts.'));
  }

  private hasFocus() { const a = document.activeElement; return a instanceof HTMLElement && this.menuEl.contains(a); }
  private visible(it: MenuItem) { return it.el.getClientRects().length > 0 && !(it.el instanceof HTMLButtonElement && it.el.disabled); }
  private target(it: MenuItem): HTMLElement { return it.target?.() ?? it.el; }
  private go(it: NavItem | undefined) {
    if (!it) return;
    this.focus = it; this.region = it.region;
    const t = this.target(it); t.focus(); t.scrollIntoView({ block: 'nearest' });
  }

  // One step back: the pane, the settings, then the game.
  private back() {
    if (this.searching) { this.query = ''; this.region = 'col'; this.build(); this.searchBox?.focus(); return; }
    if (this.page === 'front') {
      if (this.opened) { this.opened = false; this.build(); }
      else if (this.region === 'pane') this.go(this.entry('col'));
      else if (this.host.started()) this.showPause(null);
    } else if (this.opened && this.inSettings && matchMedia(NARROW).matches) { this.opened = false; this.build(); }
    else if (this.pauseSettings) { this.pauseSettings = false; this.opened = false; this.region = 'col'; this.build(); }
    else if (this.panes.get(this.key())) { this.region = 'col'; this.openPane(null); }
    else if (this.host.started()) this.close();
  }

  // Where the focus lands on coming into a region: its current choice, else its first item.
  private entry(region: Region) {
    const its = this.items.filter((x) => x.region === region && this.visible(x) && !x.el.classList.contains('back'));
    return its.find((x) => x.el.matches('.on, .active')) ?? its[0];
  }

  // The nearest item that way: in the same region, else the next one over.
  private move(code: string) {
    const cur = this.focus;
    if (!cur || !this.hasFocus()) { this.go(this.items.find((x) => x.el === this.primary?.el && this.visible(x)) ?? this.entry('col') ?? this.entry('pane')); return; }
    if (code === 'ArrowDown' && cur.el === this.searchBox && this.searching) { this.go(this.entry('pane')); return; }
    const vert = code === 'ArrowUp' || code === 'ArrowDown', sign = code === 'ArrowUp' || code === 'ArrowLeft' ? -1 : 1, a = cur.el.getBoundingClientRect();
    let best: NavItem | undefined, bestScore = Infinity;
    for (const it of this.items) {
      if (it === cur || it.region !== cur.region || !this.visible(it)) continue;
      const b = it.el.getBoundingClientRect();
      const [a0, a1, b0, b1, c0, c1, d0, d1] = vert ? [a.top, a.bottom, b.top, b.bottom, a.left, a.right, b.left, b.right] : [a.left, a.right, b.left, b.right, a.top, a.bottom, b.top, b.bottom];
      const dist = sign > 0 ? b0 - a1 : a0 - b1;
      if (dist < -4) continue;
      const gap = Math.max(0, d0 - c1, c0 - d1);
      if (!vert && gap > 0) continue;
      const score = dist + 2 * gap + 0.05 * Math.abs(d0 + d1 - c0 - c1);
      if (score < bestScore) { best = it; bestScore = score; }
    }
    if (!best) {
      if (code === 'ArrowUp' && cur.region === 'pane' && this.searching) best = this.entry('col');
      else if (code === 'ArrowUp' && cur.region !== 'head') best = this.entry('head');
      else if (code === 'ArrowDown' && cur.region === 'head') best = this.entry('col') ?? this.entry('pane');
      else if (code === 'ArrowLeft' && cur.region === 'pane') best = this.entry('col');
      else if (code === 'ArrowRight' && cur.region === 'col') best = this.entry('pane');
    }
    this.go(best);
  }

  press(code: string) {
    if (!this.shown) return;
    if (code === 'TabPrev' || code === 'TabNext') {
      const dir = code === 'TabNext' ? 1 : -1;
      if (this.page === 'front') this.setMode(MODES[wrapI(MODES.findIndex(([m]) => m === this.mode) + dir, MODES.length)][0]);
      else if (this.pauseSettings) { this.section = SECTIONS[wrapI(SECTIONS.findIndex(([s]) => s === this.section) + dir, SECTIONS.length)][0]; this.query = ''; this.build(); }
      return;
    }
    if (this.capture) { if (code === 'Escape' || code === 'Back') { this.capture = null; this.build(); } return; }
    this.handle(code, false, true);
  }

  private onKey(e: KeyboardEvent) {
    if (!this.shown) return;
    if (this.capture) {
      e.preventDefault(); e.stopImmediatePropagation();
      if (e.repeat) return;
      const { action, slot } = this.capture;
      this.capture = null;
      if (e.code === MENU_KEY) this.build();
      else this.host.rebind(action, slot, e.code === 'Backspace' || e.code === 'Delete' ? null : e.code);
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const a = document.activeElement;
    if (e.key === '/' && !(a instanceof HTMLInputElement && a.type === 'text')) { e.preventDefault(); this.openSearch(); return; }
    if (this.handle(e.code, e.repeat)) e.preventDefault();
  }

  private handle(code: string, repeat: boolean, pad = false): boolean {
    const it = this.focus, active = document.activeElement, hasFocus = this.hasFocus();
    const typing = active instanceof HTMLInputElement && active.type === 'text';
    if (code === 'Back') { this.back(); return true; }
    // Esc (Start on a gamepad) goes straight back to driving, however deep in the pause menu; a search is cleared first.
    if (code === 'Escape') {
      if (repeat) return true;
      if (this.page === 'pause' && this.host.started() && !(active === this.searchBox && this.searching)) this.close(); else this.back();
      return true;
    }
    if (code === 'ArrowUp' || code === 'ArrowDown') { this.move(code); return true; }
    if (typing && !pad) return false;
    if (code === 'ArrowLeft' || code === 'ArrowRight') {
      if (hasFocus && it?.cycle) it.cycle(code === 'ArrowLeft' ? -1 : 1); else this.move(code);
      return true;
    }
    if (code === 'Enter' || code === 'Space') {
      if (repeat) return true;
      if (!hasFocus) { this.primary?.run?.(); return true; }
      // A focused button that isn't a row's current choice (reached with Tab) is pressed as usual.
      if (active instanceof HTMLButtonElement && (active === it?.el || !active.classList.contains('on'))) { if (pad) active.click(); return pad; }
      if (active === it?.el || it?.target) it?.run?.();
      else if (pad) (active as HTMLElement).click(); else return false;
      return true;
    }
    return false;
  }
}
