import { LIGHTS, type LeadIn } from './leadIn';

// ============================================================================
// The time trial's start lights (#leadLights, the race's lights' look: raceHud.ts): five lamps at the top of the
// screen that come on through the lead-in (leadIn.ts) and all go out as the player takes over, shown out for a
// moment. Written only when something changes.
// ============================================================================
const OUT_SECS = 1.2;   // s the lights stay shown, all out, after the handover (sim time: a pause holds them)

export class StartLights {
  private readonly el: HTMLElement;
  private readonly lamps: HTMLElement[] = [];
  private shown = { lit: -1, out: false, hidden: true };

  constructor(hud: HTMLElement) {
    this.el = document.createElement('div');
    this.el.id = 'leadLights'; this.el.className = 'panel'; this.el.hidden = true;
    for (let k = 0; k < LIGHTS; k++) { const l = document.createElement('i'); this.lamps.push(l); this.el.append(l); }
    hud.append(this.el);
  }

  update(lead: LeadIn, simTime: number) {
    const out = !lead.active && lead.outAt != null && simTime - lead.outAt < OUT_SECS;
    const hidden = !lead.active && !out, lit = lead.active ? lead.lit : 0, s = this.shown;
    if (hidden !== s.hidden) this.el.hidden = s.hidden = hidden;
    if (out !== s.out) this.el.classList.toggle('out', s.out = out);
    if (lit !== s.lit) { s.lit = lit; this.lamps.forEach((l, k) => l.classList.toggle('on', k < lit)); }
  }
}
