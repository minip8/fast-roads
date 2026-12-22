import { CAR_LIST, type CarId } from './carList';
import type { BoardState } from './leaderboard';
import type { ResultRow, RoomField, RoomLog, RoomValue } from './lobby';
import type { Menu } from './menu';
import { button, choiceRow, esc, h, stepRow } from './menuUi';
import type { NetClient, RoomSettings } from './net';
import { MAX_OPPONENTS, SKILLS, type Skill } from './offlinePrefs';
import { fmtTime } from './util';

export type LobbyKit = typeof import('./lobby');
export interface AiChoices { opponents(): number; setOpponents(n: number): void; skill(): Skill; setSkill(s: Skill): void }
// A race weekend being set up: a room's (through the relay) or the next Race vs AI's (saved choices).
export interface RaceModel { kit: LobbyKit; get(): RoomSettings; set(s: Partial<RoomSettings>): void; ai: AiChoices | null }

export const carLabel = (id: string) => (id in CAR_LIST ? CAR_LIST[id as CarId].name : id);

export function buildRaceEditor(m: Menu, c: HTMLElement, r: RaceModel) {
  const { kit } = r;
  const grid = h('div', 'formats'); c.append(grid);
  for (const p of kit.PRESETS) {
    const bt = button('format'), sum = h('span', 'fsum');
    bt.append(h('b', '', p.name), h('span', '', p.blurb), sum);
    const apply = () => r.set(kit.withPreset(r.get(), p));
    bt.addEventListener('click', apply);
    grid.append(bt);
    m.add({ el: bt, run: apply, update: () => {
      const s = r.get(), on = kit.presetOf(s) === p;
      bt.classList.toggle('on', on); bt.setAttribute('aria-pressed', String(on));
      sum.textContent = `${p.settings.raceLaps} laps${p.settings.pitStops ? `, ${p.settings.pitStops} pit stop${p.settings.pitStops > 1 ? 's' : ''}` : ''}`;
    } });
  }
  const rows = h('div', 'rows'); c.append(rows);
  if (r.ai) aiRows(m, rows, r.ai);
  // (against the AI everyone drives the player's car: no choice to make)
  const fields = kit.ROOM_FIELDS.filter((f) => !(r.ai && f.key === 'car'));
  for (const f of fields) if (f.group === 'main') fieldRow(m, rows, r, f);
  const more = h('details', 'more'), sum = h('summary', '', 'More race options');
  more.append(sum); c.append(more);
  more.open = m.moreOpen;
  more.addEventListener('toggle', () => { m.moreOpen = more.open; });
  m.add({ el: sum, run: () => { more.open = !more.open; } });
  for (const [g, label] of kit.FIELD_GROUPS) {
    if (g === 'main') continue;
    const box = h('div', 'rows'); more.append(h('h3', '', label), box);
    for (const f of fields) if (f.group === g) fieldRow(m, box, r, f);
  }
}

function aiRows(m: Menu, parent: HTMLElement, ai: AiChoices) {
  stepRow(m, parent, { label: 'AI drivers', hint: 'Each is a full simulation: fewer runs faster', text: () => String(ai.opponents()),
    step: (dir) => { ai.setOpponents(Math.max(1, Math.min(MAX_OPPONENTS, ai.opponents() + dir))); m.update(); },
    can: (dir) => (dir < 0 ? ai.opponents() > 1 : ai.opponents() < MAX_OPPONENTS) });
  choiceRow<Skill>(m, parent, { label: 'Difficulty', options: SKILLS.map((k) => [k.id, k.name] as const), get: () => ai.skill(), set: (k) => { ai.setSkill(k); m.update(); },
    hintNow: () => SKILLS.find((k) => k.id === ai.skill())?.hint ?? '' });
}

function fieldRow(m: Menu, parent: HTMLElement, r: RaceModel, f: RoomField) {
  const { kit } = r, cur = () => r.get()[f.key];
  const set = (v: RoomValue) => { if (v !== cur()) r.set({ [f.key]: v } as Partial<RoomSettings>); };
  const next = (dir: number) => kit.stepOption(f, cur(), dir, r.get(), f.kind === 'choice');
  const hintNow = () => (f.detail ? `${f.hint} ${f.detail(r.get())}` : f.hint), dim = () => !!f.applies && !f.applies(r.get());
  if (f.kind === 'choice') choiceRow<RoomValue>(m, parent, { label: f.label, options: f.options, get: cur, set, cycle: (dir) => set(next(dir)), allowed: (v) => !f.allowed || f.allowed(v, r.get()), hintNow, dim });
  else stepRow(m, parent, { label: f.label, hintNow, dim, step: (dir) => set(next(dir)), can: (dir) => next(dir) !== cur(), text: () => (f.shown ? f.shown(r.get()) : kit.optionLabel(f, cur())) });
}

export const raceLine = (kit: LobbyKit, s: RoomSettings) => `${kit.presetOf(s)?.name ?? 'Custom race'}, ${s.raceLaps} ${s.raceLaps === 1 ? 'lap' : 'laps'}`;

const BOARD_ROWS = 10;   // the leaderboard's rows shown (the relay sends 20)

export function boardHtml(st: BoardState | null): string {
  const v = st?.view;
  if (!v) return `<p class="note">${!st || st.status === 'loading' ? 'Loading times…' : 'Can’t reach the leaderboard right now. Your best lap goes up when it’s back.'}</p>`;
  if (!v.top.length) return '<p class="note">Nobody has set a time here yet.</p>';
  const lead = v.top[0].time;
  const row = (r: (typeof v.top)[number]) => {
    const day = new Date(r.at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
    return `<tr class="${r.you ? 'self' : ''}"><td class="p">${r.rank}</td><td class="d"><b>${esc(r.name)}</b></td>`
      + `<td class="t">${fmtTime(r.time)}</td><td>${r.rank === 1 ? '' : `+${(r.time - lead).toFixed(3)}`}</td><td class="w">${esc(day)}</td></tr>`;
  };
  const top = v.top.slice(0, BOARD_ROWS);
  const you = v.you && !top.some((r) => r.you) ? row(v.you) : '';
  const stale = st.status === 'offline' ? '<p class="note">You’re offline: these are the times as last loaded.</p>' : '';
  return `<table class="rtable"><thead><tr><th class="p"></th><th>Driver</th><th>Time</th><th>Gap</th><th class="w">Set on</th></tr></thead><tbody>${top.map(row).join('')}${you}</tbody></table>${stale}`;
}

// A results table (lobby.ts rows): a race's (laps, time or gap, best, stops, penalty) or a board's (best, gap, laps).
function resultsTable(title: string, rows: ResultRow[], kind: 'race' | 'board', self: number): string {
  const head = kind === 'race'
    ? '<th class="p"></th><th>Driver</th><th>Laps</th><th>Time</th><th class="w">Best</th><th class="w">Stops</th><th class="w">Penalty</th>'
    : '<th class="p"></th><th>Driver</th><th>Best</th><th>Gap</th><th class="w">Laps</th>';
  const body = rows.map((r) => {
    // (on a phone the columns marked w are hidden: the best lap, stops and penalty go under the name instead)
    const mob = kind === 'race' ? [r.best !== fmtTime(null) ? `best ${r.best}` : '', r.pits !== '0' ? `${r.pits} ${r.pits === '1' ? 'stop' : 'stops'}` : '', r.penalty]
      .filter(Boolean).map((t) => `, ${esc(t)}`).join('') : '';
    const who = `<td class="d"><b>${esc(r.name)}</b><small>${esc(r.car)}${mob ? `<span class="mob">${mob}</span>` : ''}</small></td>`;
    const cls = (r.player && r.player === self ? 'self' : '') + (r.out ? ' out' : '');
    return `<tr class="${cls}"><td class="p">${r.pos}</td>${who}` + (kind === 'race'
      ? `<td>${r.laps}</td><td class="t">${r.time}</td><td class="w">${r.best}</td><td class="w">${r.pits}</td><td class="w">${r.penalty}</td>`
      : `<td class="t">${r.best}</td><td>${r.pos === '1' ? '' : r.time}</td><td class="w">${r.laps}</td>`) + '</tr>';
  }).join('');
  return `<h3>${esc(title)}</h3><table class="rtable"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

// The room's tables: the race (order or result), the last qualifying, the session's board.
export function roomTimesHtml(net: NetClient, kit: LobbyKit, log: RoomLog): string {
  const se = net.session, out: string[] = [];
  const race = (title: string) => net.standings.length && out.push(resultsTable(title, kit.raceRows(net.standings), 'race', net.selfId));
  const quali = () => log.qualifying?.length && out.push(resultsTable('Qualifying', kit.boardRows(log.qualifying), 'board', net.selfId));
  const board = (title: string) => net.board.length && out.push(resultsTable(title, kit.boardRows(net.board), 'board', net.selfId));
  if (se.phase === 'race') { race(se.stage === 'results' ? 'Result' : 'Race order'); quali(); }
  else if (se.phase === 'qualifying') board('Qualifying');
  else if (se.phase === 'practice') board('Practice');
  else {
    if (net.standingsFinal) race('Last race');
    quali();
    board('Best laps in the lobby');
  }
  return out.join('') || '<p class="note">No times yet.</p>';
}
