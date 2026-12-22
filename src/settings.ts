import { CAR_LIST, type CarId } from './carList';
import type { MouseDeadzone, MouseSensitivity, PadDeadzone } from './input';
import type { MirrorMode } from './mirror';
import { TRACKS, type TrackId } from './tracks';
import type { SceneryDetail } from './stage';
import type { TimeChoice } from './timeOfDay';
import { clamp, wrapI } from './util';
import type { WeatherQuality } from './weather';

type OnOff = 'on' | 'off';
type GhostChoice = 'best' | 'auto' | 'off';   // whose lap the ghost car drives: yours, the autopilot's, none

export interface Settings {
  // what to drive next: loaded when a session starts, not when chosen
  track: TrackId; car: CarId;
  gearbox: 'auto' | 'manual'; tc: OnOff; assist: OnOff; ghost: GhostChoice; leadIn: OnOff;
  steering: 'keyboard' | 'mouse'; mouseSens: MouseSensitivity; mouseDeadzone: MouseDeadzone; padDeadzone: PadDeadzone;
  camera: CamMode; fov: number; speedFov: OnOff; shake: OnOff; hands: OnOff; halo: OnOff;
  units: 'kmh' | 'mph'; timingPanel: 'full' | 'compact' | 'off'; delta: OnOff; minimap: 'off' | 'small' | 'medium' | 'large';
  tyres: OnOff; mirror: MirrorMode; mouseBar: OnOff; help:'auto' | 'always' | 'off'; fps: OnOff; hudScale: number; hudOpacity: number;
  resolution: number; shadows: 'off' | 'low' | 'high'; brightness: number; weather: WeatherQuality; time: TimeChoice; scenery: SceneryDetail;
  sound: OnOff; volume: number;
}
export type SettingKey = keyof Settings;

export type SettingSection = 'general' | 'driving' | 'controls' | 'camera' | 'hud' | 'graphics';
export const SECTIONS: [SettingSection, string][] = [
  ['general', 'General'], ['driving', 'Driving'], ['controls', 'Controls'], ['camera', 'Camera'], ['hud', 'On screen'], ['graphics', 'Graphics'],
];

interface SettingDef<K extends SettingKey> {
  label: string;
  section: SettingSection | 'setup';            // setup: chosen on the way into a session, not a Settings row
  words?: string;                               // what else a player might search for it by
  mouse?: true;                                 // only listed while steering with the mouse
  hint?: string;                                // one line under the label; {action} is replaced by that action's keys
  options: [value: Settings[K], text: string][];
  slider?: boolean;                             // a slider over the options (in order) instead of buttons; ← → stop at the ends
}

const CAM_MODES = ['onboard', 'driver', 'chase', 'far'] as const;   // C cycles in this order
export type CamMode = (typeof CAM_MODES)[number];
const CAM_LABELS: Record<CamMode, string> = { onboard: 'Onboard', driver: 'Driver', chase: 'Chase', far: 'Far' };
const onOff = (): [OnOff, string][] => [['off', 'Off'], ['on', 'On']];
const steps = (from: number, to: number, step: number, text: (v: number) => string): [number, string][] => {
  const out: [number, string][] = [];
  for (let v = from; v <= to + 1e-9; v += step) out.push([v, text(v)]);
  return out;
};
const pct = (v: number) => v + '%';

// Menu rows, in display order within each section.
export const SETTING_DEFS: { [K in SettingKey]: SettingDef<K> } = {
  track: { label: 'Circuit', section: 'setup', options: Object.values(TRACKS).map((t) => [t.id, t.name]) },
  car: { label: 'Car', section: 'setup', options: Object.values(CAR_LIST).map((c) => [c.id, c.name]) },

  units: { label: 'Speed units', section: 'general', words: 'speedometer kmh kph miles', options: [['kmh', 'km/h'], ['mph', 'mph']] },
  sound: { label: 'Sound', section: 'general', words: 'audio mute', hint: '{mute} toggles it while driving', options: onOff() },
  volume: { label: 'Volume', section: 'general', words: 'audio sound loud', slider: true, options: steps(0, 100, 10, pct) },

  gearbox: { label: 'Gears', section: 'driving', words: 'gearbox transmission shifting', hint: 'Manual: {shiftUp} up, {shiftDown} down', options: [['auto', 'Automatic'], ['manual', 'Manual']] },
  tc: { label: 'Traction control', section: 'driving', words: 'tcs assist wheelspin', hint: 'Limits wheelspin on the throttle', options: onOff() },
  assist: { label: 'Countersteer assist', section: 'driving', words: 'drift slide spin', hint: 'Catches slides for you. Drift car only', options: onOff() },
  ghost: { label: 'Ghost car', section: 'driving', words: 'replay', hint: 'The lap you chase in time trial', options: [['best', 'My best lap'], ['auto', 'Autopilot'], ['off', 'None']] },
  leadIn: { label: 'Start lights', section: 'driving', words: 'countdown lead in', hint: 'The autopilot rolls you up to speed, and you take over when the lights go out', options: onOff() },

  steering: { label: 'Steer with', section: 'controls', words: 'input wheel', hint: 'A gamepad always works', options: [['keyboard', 'Keyboard'], ['mouse', 'Mouse']] },
  mouseSens: { label: 'Mouse sensitivity', section: 'controls', words: 'speed', mouse: true, options: [['low', 'Low'], ['medium', 'Medium'], ['high', 'High']] },
  mouseDeadzone: { label: 'Mouse deadzone', section: 'controls', mouse: true, hint: 'Space round the centre that does nothing', options: [['off', 'Off'], ['small', 'Small'], ['medium', 'Medium'], ['large', 'Large']] },
  mouseBar: { label: 'Steering bar', section: 'controls', words: 'indicator', mouse: true, hint: 'Shows where the mouse holds the wheel', options: onOff() },
  padDeadzone: { label: 'Gamepad deadzone', section: 'controls', words: 'controller joystick stick xbox playstation', hint: 'Stick travel that does nothing', options: [['small', 'Small'], ['medium', 'Medium'], ['large', 'Large']] },

  camera: { label: 'View', section: 'camera', words: 'camera angle cockpit first third person', hint: '{camera} changes it while driving', options: CAM_MODES.map((m) => [m, CAM_LABELS[m]]) },
  fov: { label: 'Field of view', section: 'camera', words: 'fov zoom', slider: true, options: steps(-15, 20, 5, (v) => (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v) + '°') },
  mirror: { label: 'Rear-view mirror', section: 'camera', words: 'mirrors behind', hint: 'Hold {lookBack} to look behind', options: [['off', 'Off'], ['cockpit', 'In the car'], ['on', 'Every view']] },
  speedFov: { label: 'Widen with speed', section: 'camera', words: 'fov motion', options: onOff() },
  shake: { label: 'Camera shake', section: 'camera', words: 'vibration motion', hint: 'On kerbs, grass and gravel', options: onOff() },
  hands: { label: 'Show hands', section: 'camera', words: 'driver gloves wheel', hint: 'In the Driver view', options: onOff() },
  halo: { label: 'Show the halo', section: 'camera', words: 'bar cockpit', hint: 'The hoop over an F1 cockpit', options: onOff() },

  timingPanel: { label: 'Lap times', section: 'hud', words: 'hud timer timing sectors', options: [['full', 'Full'], ['compact', 'Compact'], ['off', 'Off']] },
  delta: { label: 'Live gap to the ghost', section: 'hud', words: 'delta difference hud', options: onOff() },
  minimap: { label: 'Track map', section: 'hud', words: 'minimap hud', options: [['off', 'Off'], ['small', 'Small'], ['medium', 'Medium'], ['large', 'Large']] },
  tyres: { label: 'Tyre temperatures', section: 'hud', words: 'tires tyre tire heat hud', hint: 'F1 and GT3', options: onOff() },
  help: { label: 'Key help', section: 'hud', words: 'hud hints tutorial', hint: '{help} shows it any time', options: [['auto', 'At the start'], ['always', 'Always'], ['off', 'Off']] },
  fps: { label: 'Frame rate', section: 'hud', words: 'fps performance counter hud', options: onOff() },
  hudScale: { label: 'Size', section: 'hud', words: 'hud scale ui bigger smaller', slider: true, options: steps(70, 150, 10, pct) },
  hudOpacity: { label: 'Panel darkness', section: 'hud', words: 'hud opacity transparency background', slider: true, options: steps(0, 100, 10, pct) },

  time: { label: 'Time of day', section: 'graphics', words: 'light lighting', hint: 'As raced: when the Grand Prix is held there', options: [['circuit', 'As raced'], ['day', 'Day'], ['dusk', 'Dusk'], ['night', 'Night']] },
  brightness: { label: 'Brightness', section: 'graphics', words: 'gamma exposure dark', slider: true, options: steps(70, 130, 10, pct) },
  resolution: { label: 'Resolution', section: 'graphics', words: 'performance lag quality fps scale blurry', hint: 'Lower this first if the game stutters', slider: true, options: steps(50, 100, 10, pct) },
  shadows: { label: 'Shadows', section: 'graphics', words: 'performance quality lag', options: [['off', 'Off'], ['low', 'Low'], ['high', 'High']] },
  scenery: { label: 'Trees', section: 'graphics', words: 'scenery detail performance quality lag', options: [['low', 'Fewer'], ['high', 'All']] },
  weather: { label: 'Rain and spray', section: 'graphics', words: 'weather effects performance quality lag', options: [['off', 'Off'], ['reduced', 'Reduced'], ['full', 'Full']] },
};
export const SETTING_KEYS = Object.keys(SETTING_DEFS) as SettingKey[];
export const DEFAULT_SETTINGS: Settings = {
  track: 'melbourne', car: 'lcf1',
  gearbox: 'auto', tc: 'on', assist: 'off', ghost: 'best', leadIn: 'on',
  steering: 'keyboard', mouseSens: 'medium', mouseDeadzone: 'small', padDeadzone: 'medium',
  camera: 'onboard', fov: 0, speedFov: 'on', shake: 'on', hands: 'off', halo: 'on',
  units: 'kmh', timingPanel: 'full', delta: 'on', minimap: 'medium', tyres: 'on', mirror: 'on', mouseBar: 'on', help: 'auto', fps: 'off', hudScale: 100, hudOpacity: 70,
  resolution: 100, shadows: 'high', brightness: 100, weather: 'full', time: 'circuit', scenery: 'high',
  sound: 'on', volume: 100,
};

const SETTINGS_KEY = 'fastroads.settings';

export function loadSettings(): Settings {
  const settings: Settings = { ...DEFAULT_SETTINGS };
  try {
    const g = localStorage.getItem('fastroads.gearbox'), st = localStorage.getItem('fastroads.steering');
    if (g) settings.gearbox = g as Settings['gearbox'];
    if (st) settings.steering = st as Settings['steering'];
    const saved: unknown = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
    if (saved && typeof saved === 'object') {
      for (const k of SETTING_KEYS) if (k in saved) (settings as Record<SettingKey, unknown>)[k] = (saved as Record<string, unknown>)[k];
    }
    // cars since removed: their twins on LibreCorsa's engine take their place
    const car: unknown = settings.car;
    if (car === 'f1' || car === 'gt3') settings.car = car === 'f1' ? 'lcf1' : 'lcgt3';
    // the ghost car was shown or hidden before it had a choice of laps
    if ((settings.ghost as string) === 'on') settings.ghost = 'best';
  } catch { /* storage unavailable or corrupt */ }
  const validate = <K extends SettingKey>(k: K) => {
    if (!SETTING_DEFS[k].options.some(([v]) => v === settings[k])) settings[k] = DEFAULT_SETTINGS[k];
  };
  SETTING_KEYS.forEach(validate);
  return settings;
}

export function saveSettings(settings: Settings) {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch { /* storage unavailable */ }
}

// The option after (dir 1) or before (dir -1) the current one: wrapping round, or stopping at the ends of a slider.
export function nextOption<K extends SettingKey>(key: K, current: Settings[K], dir = 1): Settings[K] {
  const d = SETTING_DEFS[key], opts = d.options, i = opts.findIndex(([v]) => v === current);
  return opts[d.slider ? clamp(i + dir, 0, opts.length - 1) : wrapI(i + dir, opts.length)][0];
}

// The text shown for a setting's current value.
export function optionText<K extends SettingKey>(key: K, value: Settings[K]): string {
  return SETTING_DEFS[key].options.find(([v]) => v === value)?.[1] ?? String(value);
}
