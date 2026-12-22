import type { CircuitInfo } from './catalog';

// The menu's building blocks: elements, option rows and the circuit map.
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text) el.textContent = text;
  return el;
}
export function button(cls: string, text = '') { const b = h('button', cls, text); b.type = 'button'; return b; }
export const esc = (t: string) => t.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

// One stop for the arrow keys and the gamepad. head: the mode tabs; col: the left column; pane: what it opened.
export type Region = 'head' | 'col' | 'pane';
export interface MenuItem {
  el: HTMLElement;
  target?: () => HTMLElement;           // what takes the focus (default: el)
  run?: () => void;                     // Enter / A
  cycle?: (dir: number) => void;        // ← →
  update?: () => void;
}
// What the parts of the menu build with (Menu implements it).
export interface MenuBuilder {
  add(item: MenuItem): void;
  onUpdate(fn: () => void): void;
  update(): void;
}

export function labelled(label: string, hint = '') {
  const row = h('div', 'mrow'), lab = h('div', 'mlabel'), small = h('small', '', hint);
  row.tabIndex = -1;
  lab.append(h('span', '', label), small);
  row.append(lab);
  return { row, small };
}

export interface ChoiceRow<T> {
  label: string; hint?: string;
  options: readonly (readonly [T, string])[];
  get: () => T;
  set: (v: T) => void;
  cycle?: (dir: number) => void;        // default: round the options
  allowed?: (v: T) => boolean;
  dim?: () => boolean;
  hintNow?: () => string;
}

// A row of buttons, or a switch when the options are 'off' and 'on' (or false and true).
export function choiceRow<T>(m: MenuBuilder, parent: HTMLElement, o: ChoiceRow<T>) {
  const { row, small } = labelled(o.label, o.hint);
  const values = o.options.map(([v]) => v);
  const cycle = o.cycle ?? ((dir: number) => {
    const ok = values.filter((v) => !o.allowed || o.allowed(v)), k = ok.indexOf(o.get());
    o.set(ok[(k + dir + ok.length) % ok.length]);
  });
  const on = values.find((v) => v === 'on' || v === true), off = values.find((v) => v === 'off' || v === false);
  let target: () => HTMLElement, sync: () => void;
  if (values.length === 2 && on !== undefined && off !== undefined) {
    const sw = button('switch'); sw.setAttribute('role', 'switch'); sw.setAttribute('aria-label', o.label);
    sw.addEventListener('click', () => o.set(o.get() === on ? off : on));
    row.append(sw);
    target = () => sw;
    sync = () => sw.setAttribute('aria-checked', String(o.get() === on));
  } else {
    const seg = h('div', 'seg'); seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', o.label);
    const bts = o.options.map(([v, text]) => {
      const bt = button('', text);
      bt.addEventListener('click', () => o.set(v));
      seg.append(bt); return [v, bt] as const;
    });
    row.append(seg);
    target = () => bts.find(([v]) => v === o.get())?.[1] ?? bts[0][1];
    sync = () => {
      const cur = o.get();
      for (const [v, bt] of bts) { bt.classList.toggle('on', v === cur); bt.setAttribute('aria-pressed', String(v === cur)); bt.disabled = !!o.allowed && !o.allowed(v); }
    };
  }
  parent.append(row);
  m.add({ el: row, target, cycle, run: () => cycle(1), update: () => {
    sync();
    if (o.hintNow) small.textContent = o.hintNow();
    row.classList.toggle('dim', !!o.dim?.());
  } });
}

export interface StepRow { label: string; hint?: string; hintNow?: () => string; text: () => string; step: (dir: number) => void; can: (dir: number) => boolean; dim?: () => boolean }

export function stepRow(m: MenuBuilder, parent: HTMLElement, o: StepRow) {
  const { row, small } = labelled(o.label, o.hint);
  const wrap = h('div', 'stepper'), minus = button('', '−'), out = h('output', 'num'), plus = button('', '+');
  minus.setAttribute('aria-label', `Less: ${o.label}`); plus.setAttribute('aria-label', `More: ${o.label}`);
  minus.addEventListener('click', () => o.step(-1)); plus.addEventListener('click', () => o.step(1));
  wrap.append(minus, out, plus); row.append(wrap); parent.append(row);
  row.tabIndex = 0;
  m.add({ el: row, cycle: o.step, run: () => o.step(1), update: () => {
    out.textContent = o.text();
    minus.disabled = !o.can(-1); plus.disabled = !o.can(1);
    if (o.hintNow) small.textContent = o.hintNow();
    row.classList.toggle('dim', !!o.dim?.());
  } });
}

export function sliderRow(m: MenuBuilder, parent: HTMLElement, o: { label: string; hint?: string; count: number; index: () => number; set: (k: number) => void; text: () => string; step: (dir: number) => void }) {
  const { row } = labelled(o.label, o.hint);
  const wrap = h('div', 'slider'), input = h('input'), out = h('output', 'num');
  input.type = 'range'; input.min = '0'; input.max = String(o.count - 1); input.step = '1';
  input.setAttribute('aria-label', o.label);
  input.addEventListener('input', () => o.set(+input.value));
  wrap.append(input, out); row.append(wrap); parent.append(row);
  m.add({ el: row, target: () => input, cycle: o.step, run: () => {}, update: () => {
    const i = o.index();
    if (+input.value !== i) input.value = String(i);
    input.style.setProperty('--fill', (i / (o.count - 1)) * 100 + '%');
    out.textContent = o.text();
    input.setAttribute('aria-valuetext', o.text());
  } });
}

export function textField(m: MenuBuilder, parent: HTMLElement, value: string, attrs: Record<string, string>, enter?: () => void) {
  const input = h('input');
  input.type = 'text'; input.value = value; input.spellcheck = false; input.autocomplete = 'off';
  for (const [k, v] of Object.entries(attrs)) input.setAttribute(k, v);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); enter?.(); } });
  input.addEventListener('input', () => m.update());
  parent.append(input);
  m.add({ el: input, run: enter });
  return input;
}

// The circuit's outline, cropped to its own shape, with the start/finish line marked.
export function circuitMap(info: CircuitInfo, stroke: number): string {
  const n = (info.outline.match(/[\d.]+/g) ?? []).map(Number), xs = n.filter((_, k) => k % 2 === 0), ys = n.filter((_, k) => k % 2 === 1);
  const pad = stroke / 2 + 2, x0 = Math.min(...xs) - pad, y0 = Math.min(...ys) - pad;
  const box = [x0, y0, Math.max(...xs) + pad - x0, Math.max(...ys) + pad - y0].map((v) => v.toFixed(1)).join(' ');
  return `<svg class="cmap" viewBox="${box}" aria-hidden="true"><path d="${info.outline}" stroke-width="${stroke}"/><circle cx="${info.start[0]}" cy="${info.start[1]}" r="${stroke * 0.85}"/></svg>`;
}
