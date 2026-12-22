import { CARS, hasAssist } from './cars';
import { ACTION_KEYS, ACTIONS, keyLabel, keysFor, MENU_KEY, type Action } from './keys';
import type { Menu } from './menu';
import { button, choiceRow, h, sliderRow, textField, type ChoiceRow } from './menuUi';
import { defaultServer, validServer } from './netPrefs';
import { optionText, SECTIONS, SETTING_DEFS, SETTING_KEYS, type SettingKey, type SettingSection } from './settings';
import { clamp } from './util';

export function buildSettings(m: Menu, c: HTMLElement, section: SettingSection) {
  const rows = h('div', 'rows'); c.append(rows);
  if (section === 'general') nameRow(m, rows);
  for (const key of SETTING_KEYS) if (SETTING_DEFS[key].section === section) settingRow(m, rows, key);
  if (section === 'general') general(m, c);
  if (section === 'controls') keyBindings(m, c);
}

const MOUSE_REF: [string, string][] = [['Move left or right', 'Steer'], ['Left button', 'Throttle'], ['Right button', 'Brake'], ['Wheel', 'Shift']];
const PAD_REF: [string, string][] = [['Left stick', 'Steer'], ['RT and LT', 'Throttle and brake'], ['RB and LB', 'Shift up and down'], ['Y', 'Change view'],
  ['Right stick click', 'Look behind'], ['X or Back', 'Restart the lap'], ['D-pad up', 'Next pit stop tyres'], ['D-pad down', 'Pit request'], ['Start', 'Pause']];

const wordsOf = (t: string) => t.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
// Every word typed begins a word of the text.
export function matches(query: string, text: string): boolean {
  const words = wordsOf(text);
  return wordsOf(query).every((q) => words.some((w) => w.startsWith(q)));
}

// Everything in Settings that matches, under its section's name.
export function buildSearch(m: Menu, c: HTMLElement, query: string) {
  const { host } = m;
  let found = false;
  const group = (title: string, cls = 'rows') => { found = true; const box = h('div', cls); c.append(h('h3', '', title), box); return box; };
  for (const [section, title] of SECTIONS) {
    const hit = (text: string) => matches(query, `${title} ${text}`);
    const keys = SETTING_KEYS.filter((k) => {
      const d = SETTING_DEFS[k];
      return d.section === section && hit([d.label, d.hint?.replace(/\{\w+\}/g, ''), d.words, ...d.options.map(([, t]) => (d.slider ? '' : t))].join(' '));
    });
    const name = section === 'general' && hit('Your name driver nickname player leaderboard online');
    const server = section === 'general' && hit('Multiplayer server address relay online');
    if (!keys.length && !name && !server) continue;
    const rows = group(title);
    if (name) nameRow(m, rows);
    for (const k of keys) settingRow(m, rows, k, true);
    if (server) serverRow(m, rows, 'Multiplayer server');
  }
  const actions = ACTION_KEYS.filter((a) => matches(query, `controls keys keyboard bindings hotkey rebind ${ACTIONS[a]} ${keysFor(host.bindings(), a).map(keyLabel).join(' ')}`));
  if (actions.length) { const rows = group('Keys', 'rows keys'); for (const a of actions) keyRow(m, rows, a); }
  for (const [title, words, ref] of [['Mouse', 'controls', MOUSE_REF], ['Gamepad', 'controls controller joystick xbox playstation buttons', PAD_REF]] as const) {
    const hits = ref.filter((r) => matches(query, `${title} ${words} ${r.join(' ')}`));
    if (hits.length) group(title, 'refs').append(refList(hits));
  }
  if (matches(query, 'reset all settings defaults')) resetSettings(m, group('Reset', 'foot'));
  if (matches(query, 'reset keys controls bindings defaults')) resetKeys(m, group('Reset keys', 'foot'));
  if (!found) c.append(h('p', 'note', `Nothing in Settings matches “${query.trim()}”. Try one word, like “camera” or “sound”.`));
}

const resetSettings = (m: Menu, c: HTMLElement) => m.confirmButton(c, { id: 'settings', label: 'Reset all settings', confirm: 'Press again to reset', run: () => m.host.resetSettings() });
const resetKeys = (m: Menu, c: HTMLElement) => m.confirmButton(c, { id: 'keys', label: 'Reset keys', confirm: 'Press again to reset', run: () => m.host.resetBindings() });

export function nameRow(m: Menu, parent: HTMLElement) {
  const row = h('label', 'mrow'), lab = h('div', 'mlabel');
  lab.append(h('span', '', 'Your name'), h('small', '', 'On the leaderboard and in online rooms'));
  row.append(lab); parent.append(row);
  const name = textField(m, row, m.host.net.prefs().name, { maxlength: '16', placeholder: 'Driver', 'aria-label': 'Your name', autocomplete: 'nickname' });
  name.addEventListener('input', () => m.host.net.setPrefs({ name: name.value.trim() }));
}

// found: listed by a search, so shown even while it does nothing.
function settingRow<K extends SettingKey>(m: Menu, parent: HTMLElement, key: K, found = false) {
  const { host } = m, d = SETTING_DEFS[key];
  const hint = d.hint?.replace(/\{(\w+)\}/g, (_, a: string) => host.bindings()[a as Action].filter((c) => c != null).map((c) => keyLabel(c)).join(' or ') || '(no key)');
  const cycle = (dir: number) => host.cycleSetting(key, dir);
  if (d.slider) {
    sliderRow(m, parent, { label: d.label, hint, count: d.options.length, step: cycle,
      index: () => d.options.findIndex(([v]) => v === host.settings[key]), set: (k) => host.setSetting(key, d.options[k][0]),
      text: () => optionText(key, host.settings[key]) });
  } else {
    const row: ChoiceRow<typeof host.settings[K]> = { label: d.label, hint, options: d.options, cycle, get: () => host.settings[key], set: (v) => host.setSetting(key, v),
      dim: () => (key === 'assist' && !hasAssist(CARS[host.settings.car])) || (key === 'halo' && !CARS[host.settings.car].halo) };
    choiceRow(m, parent, row);
  }
  if (d.mouse) {
    const el = parent.lastElementChild as HTMLElement;
    const off = () => host.settings.steering !== 'mouse';
    if (!found) m.onUpdate(() => { el.hidden = off(); });
    else { const note = h('small', '', 'Works when you steer with the mouse'); el.querySelector('.mlabel')!.append(note); m.onUpdate(() => { note.hidden = !off(); }); }
  }
}

function general(m: Menu, c: HTMLElement) {
  const { host } = m, box = h('details', 'more'), rows = h('div', 'rows');
  const sum = h('summary', '', 'Multiplayer server');
  box.append(sum, rows); c.append(box);
  box.open = !!host.net.prefs().server;
  m.add({ el: sum, run: () => { box.open = !box.open; } });
  serverRow(m, rows, 'Address');
  const foot = h('div', 'foot'); c.append(foot);
  resetSettings(m, foot);
  const src = h('a', 'link', 'Source code (AGPL-3.0)');
  src.href = 'https://github.com/minip8/fast-roads'; src.target = '_blank'; src.rel = 'noopener';
  foot.append(src);
  m.add({ el: src, run: () => src.click() });
}

function serverRow(m: Menu, rows: HTMLElement, label: string) {
  const { host } = m, row = h('label', 'mrow'), lab = h('div', 'mlabel'), hint = h('small', '');
  lab.append(h('span', '', label), hint); row.append(lab); rows.append(row);
  const relay = textField(m, row, host.net.prefs().server, { placeholder: defaultServer(), 'aria-label': 'Multiplayer server address', inputmode: 'url' });
  relay.addEventListener('input', () => {
    const v = relay.value.trim();
    if (!v || validServer(v)) host.net.setPrefs({ server: v === defaultServer() ? '' : v });
  });
  m.onUpdate(() => {
    const bad = !!relay.value.trim() && !validServer(relay.value);
    hint.textContent = bad ? 'Needs to start with ws:// or wss://' : 'Leave empty for the usual one';
    hint.classList.toggle('bad', bad);
  });
}

function keyBindings(m: Menu, c: HTMLElement) {
  c.append(h('h3', '', 'Keys'), h('p', 'note', 'Pick a key, then press the new one. Backspace clears it.'));
  const rows = h('div', 'rows keys'); c.append(rows);
  for (const a of ACTION_KEYS) keyRow(m, rows, a);
  const foot = h('div', 'foot'); c.append(foot);
  resetKeys(m, foot);
  c.append(h('h3', '', 'Mouse'), refList(MOUSE_REF), h('h3', '', 'Gamepad'), refList(PAD_REF));
}

function keyRow(m: Menu, rows: HTMLElement, a: Action) {
  const b = m.host.bindings(), row = h('div', 'mrow'), lab = h('div', 'mlabel'), caps = h('div', 'keycaps');
  lab.append(h('span', '', ACTIONS[a]));
  if (a === 'menu') caps.append(h('kbd', 'keycap fixed', keyLabel(MENU_KEY)));
  const slots = ([0, 1] as const).map((slot) => {
    const code = b[a][slot], capturing = m.capture?.action === a && m.capture.slot === slot;
    const bt = button('keycap' + (code ? '' : ' empty') + (capturing ? ' capturing' : ''), capturing ? 'Press a key' : code ? keyLabel(code) : '+');
    bt.setAttribute('aria-label', `${ACTIONS[a]}: ${code ? keyLabel(code) : 'add a key'}`);
    bt.addEventListener('click', () => { m.capture = capturing ? null : { action: a, slot }; m.build(); });
    caps.append(bt); return bt;
  });
  row.append(lab, caps); rows.append(row);
  let side = m.capture?.action === a ? m.capture.slot : 0;
  m.add({ el: row, target: () => slots[side], cycle: (dir) => { side = clamp(side + dir, 0, 1) as 0 | 1; slots[side].focus(); } });
}

function refList(rows: [string, string][]) {
  const dl = h('dl', 'ref');
  for (const [k, v] of rows) dl.append(h('dt', '', k), h('dd', '', v));
  return dl;
}
