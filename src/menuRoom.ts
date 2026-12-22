import { circuitInfo } from './catalog';
import type { Menu, RoomView } from './menu';
import { button, circuitMap, esc, h } from './menuUi';
import { buildRaceEditor, carLabel, raceLine, roomTimesHtml } from './menuRace';
import { SKILLS } from './offlinePrefs';
import { TRACKS, type TrackId } from './tracks';

const hostName = (r: RoomView) => r.net.players.get(r.net.host)?.name ?? 'the host';
export const roomEditable = (r: RoomView) => r.net.isHost && r.net.session.phase === 'lobby';

// Why this car cannot be chosen now (null: it can). A car change puts the car back at the start, which a race or
// one-shot qualifying's single lap does not allow; the host's choice in the lobby moves the room's car with it.
export function carLock(m: Menu, r: RoomView, id: string): string | null {
  const se = r.net.session, only = m.roomSettings(r).car;
  if (se.phase === 'race' && se.stage !== 'results') return 'Cars are locked during the race';
  if (se.phase === 'qualifying' && se.oneShot) return 'Cars are locked during one-shot qualifying';
  return only && only !== id && !roomEditable(r) ? `This room races the ${carLabel(only)}` : null;
}

// The left column in a room, or in a race against the AI: what is on, what to do now, and the way to everything else.
export function buildRoomCol(m: Menu, c: HTMLElement, r: RoomView) {
  const { host } = m, { net, kit } = r, lobby = net.session.phase === 'lobby', editable = roomEditable(r);
  const top = h('div', 'coltop'); c.append(top);
  if (r.offline) top.append(h('h1', '', 'Race against AI'));
  else {
    top.append(h('span', 'small', 'Room'), h('h1', 'roomcode', net.room));
    const copy = button('btn', 'Copy invite link');
    const run = () => {
      const say = (t: string) => { copy.textContent = t; setTimeout(() => { copy.textContent = 'Copy invite link'; }, 2000); };
      const byHand = () => { window.prompt('Send this link to your friends', r.invite); };
      if (navigator.clipboard?.writeText) navigator.clipboard.writeText(r.invite).then(() => say('Link copied'), byHand); else byHand();
    };
    copy.addEventListener('click', run);
    top.append(copy);
    m.add({ el: copy, run });
  }

  const sess = h('div', 'session'), title = h('b', ''), big = h('span', 'big num'), text = h('span', ''), next = h('small', '');
  sess.append(title, big, text, next); c.append(sess);
  m.onUpdate(() => {
    const se = net.session, s = m.roomSettings(r), st = kit.sessionState(se, s, net.serverTime(r.now()), net.standings[0]?.laps ?? 0);
    title.textContent = lobby ? (net.standingsFinal && net.standings.length ? 'Race finished' : 'In the lobby') : kit.sessionTitle(se, s);
    big.textContent = st.big ?? ''; big.hidden = !st.big;
    text.textContent = !lobby ? st.text : r.offline ? 'Race again, or change anything first.' : net.isHost ? 'Start when everyone is here.' : `Waiting for ${hostName(r)} to start the race.`;
    next.textContent = lobby ? '' : kit.nextSession(se, s);
  });

  const live = h('p', 'live', 'The race carries on while this is open.'); c.append(live);
  m.onUpdate(() => { live.hidden = !host.net.raceGoesOn(); });

  const acts = h('div', 'actions'); c.append(acts);
  const move = m.draft.track !== net.settings.circuit;
  if (editable && move) {
    const name = TRACKS[m.draft.track].name;
    m.action(acts, r.offline ? `Race at ${name}` : `Move everyone to ${name}`, () => m.setRoom(r, kit.withCircuit(m.roomSettings(r), m.draft.track)), true);
    m.action(acts, 'Keep this circuit', () => m.setDraft({ track: net.settings.circuit as TrackId }));
  } else {
    if (editable) {
      // (Race vs AI: once every AI driver is in, since the race's grid is who is in the room when it starts)
      const ready = () => !r.offline || r.offline.filled();
      const start = m.action(acts, 'Start race', () => { if (ready()) { net.startWeekend(); m.close(); } }, true);
      m.onUpdate(() => { start.disabled = !ready(); start.textContent = ready() ? 'Start race' : 'AI drivers are joining…'; });
    }
    const results = net.isHost && net.session.stage === 'results' && !lobby;
    if (results) m.action(acts, 'Set up the next race', () => net.skipSession(), true);
    m.action(acts, lobby ? 'Drive around' : 'Resume', () => m.close(), !editable && !results);
    if (host.started() && net.session.phase !== 'race') m.action(acts, 'Restart lap', () => { host.restart(); m.close(); });
  }

  const nav = h('nav', 'navlist'); c.append(nav);
  m.navRow(nav, 'times', 'Results', () => '');
  m.navRow(nav, 'race', 'Race', () => raceLine(kit, m.roomSettings(r)) + (r.offline ? `, ${r.offline.opponents()} AI` : ''));
  if (!r.offline) m.navRow(nav, 'drivers', 'Drivers', () => `${net.players.size} of ${net.maxPlayers}`);
  if (editable) m.navRow(nav, 'circuit', 'Circuit', () => TRACKS[m.draft.track].name);
  m.navRow(nav, 'car', host.net.tyre && host.net.tyre.options().length > 1 ? 'Car and tyres' : 'Car', () => carLabel(host.settings.car));
  m.settingsRow(nav);

  const foot = h('div', 'colfoot'); c.append(foot);
  if (!lobby && net.isHost) {
    if (net.session.stage !== 'results') m.confirmButton(foot, { id: 'skip', label: kit.skipLabel(net.session), confirm: 'Press again to confirm', run: () => net.skipSession() });
    if (net.session.stage !== 'results') m.confirmButton(foot, { id: 'abort', label: 'Abandon the race', confirm: 'Press again: no result', run: () => net.abortWeekend() });
  }
  m.confirmButton(foot, { id: 'leave', label: r.offline ? 'Leave to main menu' : 'Leave room', confirm: 'Press again to leave', run: () => host.net.leave() });
}

export function buildRoomRace(m: Menu, c: HTMLElement, r: RoomView) {
  if (roomEditable(r)) {
    buildRaceEditor(m, c, { kit: r.kit, get: () => m.roomSettings(r), set: (s) => m.setRoom(r, s), ai: r.offline });
    return;
  }
  const info = circuitInfo(TRACKS[m.host.loaded()!]), top = h('div', 'facttop');
  top.innerHTML = `${circuitMap(info, 5)}<div><b>${esc(info.name)}</b><span>${esc(info.place)}, ${info.lengthKm.toFixed(2)} km</span></div>`;
  const dl = h('dl', 'ref'); c.append(top, dl);
  let html = '';
  m.onUpdate(() => {
    const facts = r.kit.weekendFacts(m.roomSettings(r));
    if (r.offline) facts.push(['AI drivers', `${r.offline.opponents()}, ${SKILLS.find((k) => k.id === r.offline!.skill())?.name.toLowerCase()}`]);
    const now = facts.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('');
    if (now !== html) dl.innerHTML = html = now;
  });
}

export function buildRoomTimes(m: Menu, c: HTMLElement, r: RoomView) {
  const box = h('div', 'times'); c.append(box);
  let html = '';
  m.onUpdate(() => { const now = roomTimesHtml(r.net, r.kit, r.log); if (now !== html) box.innerHTML = html = now; });
}

export function buildDrivers(m: Menu, c: HTMLElement, r: RoomView) {
  const { net, kit } = r, list = h('ul', 'drivers'); c.append(list);
  let html = '';
  m.onUpdate(() => {
    const at = r.now(), race = net.session.phase === 'race';
    const now = [...net.players.values()].map((p) => {
      const st = kit.playerState(net, p.id, at), slot = race ? net.gridSlot(p.id) : null;
      const who = [p.id === net.selfId ? 'you' : '', p.id === net.host ? 'host' : ''].filter(Boolean).join(', ');
      return `<li class="st-${st}"><b>${esc(p.name)}${who ? ` <small>(${who})</small>` : ''}</b><span>${esc(carLabel(p.car))}</span>`
        + `<span>${[slot != null ? `starts P${slot + 1}` : '', st === 'you' ? '' : kit.PLAYER_STATE_TEXT[st]].filter(Boolean).join(', ')}</span></li>`;
    }).join('');
    if (now !== html) list.innerHTML = html = now;
  });
}
