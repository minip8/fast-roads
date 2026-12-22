import { CARS, hasAssist } from './cars';
import { ACTION_KEYS, ACTIONS, keyLabel, MENU_KEY, type Action } from './keys';
import type { Menu } from './menu';
import { button, choiceRow, h, sliderRow, textField, type ChoiceRow } from './menuUi';
import { defaultServer, validServer } from './netPrefs';
import { optionText, SETTING_DEFS, SETTING_KEYS, type SettingKey, type SettingSection } from './settings';
import { clamp } from './util';

export function buildSettings(m: Menu, c: HTMLElement, section: SettingSection) {
  const rows = h('div', 'rows'); c.append(rows);
  if (section === 'general') nameRow(m, rows);
  for (const key of SETTING_KEYS) if (SETTING_DEFS[key].section === section) settingRow(m, rows, key);
  if (section === 'general') general(m, c);
  if (section === 'controls') keyBindings(m, c);
}

export function nameRow(m: Menu, parent: HTMLElement) {
  const row = h('label', 'mrow'), lab = h('div', 'mlabel');
  lab.append(h('span', '', 'Your name'), h('small', '', 'On the leaderboard and in online rooms'));
  row.append(lab); parent.append(row);
  const name = textField(m, row, m.host.net.prefs().name, { maxlength: '16', placeholder: 'Driver', 'aria-label': 'Your name', autocomplete: 'nickname' });
  name.addEventListener('input', () => m.host.net.setPrefs({ name: name.value.trim() }));
}

function settingRow<K extends SettingKey>(m: Menu, parent: HTMLElement, key: K) {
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
    m.onUpdate(() => { el.hidden = host.settings.steering !== 'mouse'; });
  }
}

function general(m: Menu, c: HTMLElement) {
  const { host } = m, box = h('details', 'more'), rows = h('div', 'rows');
  const sum = h('summary', '', 'Multiplayer server');
  box.append(sum, rows); c.append(box);
  box.open = !!host.net.prefs().server;
  m.add({ el: sum, run: () => { box.open = !box.open; } });
  const row = h('label', 'mrow'), lab = h('div', 'mlabel'), hint = h('small', '');
  lab.append(h('span', '', 'Address'), hint); row.append(lab); rows.append(row);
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
  const foot = h('div', 'foot'); c.append(foot);
  m.confirmButton(foot, { id: 'settings', label: 'Reset all settings', confirm: 'Press again to reset', run: () => host.resetSettings() });
  const src = h('a', 'link', 'Source code (AGPL-3.0)');
  src.href = 'https://github.com/minip8/fast-roads'; src.target = '_blank'; src.rel = 'noopener';
  foot.append(src);
  m.add({ el: src, run: () => src.click() });
}

function keyBindings(m: Menu, c: HTMLElement) {
  const { host } = m, b = host.bindings();
  c.append(h('h3', '', 'Keys'), h('p', 'note', 'Pick a key, then press the new one. Backspace clears it.'));
  const rows = h('div', 'rows keys'); c.append(rows);
  for (const a of ACTION_KEYS) {
    const row = h('div', 'mrow'), lab = h('div', 'mlabel'), caps = h('div', 'keycaps');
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
  const foot = h('div', 'foot'); c.append(foot);
  m.confirmButton(foot, { id: 'keys', label: 'Reset keys', confirm: 'Press again to reset', run: () => host.resetBindings() });

  c.append(h('h3', '', 'Mouse'), refList([['Move left or right', 'Steer'], ['Left button', 'Throttle'], ['Right button', 'Brake'], ['Wheel', 'Shift']]));
  c.append(h('h3', '', 'Gamepad'), refList([['Left stick', 'Steer'], ['RT and LT', 'Throttle and brake'], ['RB and LB', 'Shift up and down'], ['Y', 'Change view'],
    ['Right stick click', 'Look behind'], ['X or Back', 'Restart the lap'], ['D-pad up', 'Next pit stop tyres'], ['D-pad down', 'Pit request'], ['Start', 'Pause']]));
}

function refList(rows: [string, string][]) {
  const dl = h('dl', 'ref');
  for (const [k, v] of rows) dl.append(h('dt', '', k), h('dd', '', v));
  return dl;
}
