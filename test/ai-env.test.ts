import { describe, expect, it } from 'vitest';
import { type CarId } from '../src/cars';
import type { DeepPartial, EnvConfig } from '../src/ai/config';
import { END, getTrack, INFO, INFO_FIELDS, RaceEnv } from '../src/ai/env';
import { CAR_IDS, observationSpec, observe, steerLockOf } from '../src/ai/observation';
import { VecEnv } from '../src/ai/vec';
import { inPitLane, pointAt } from '../src/track';
import { TRACKS } from '../src/tracks';

// The RL environment (src/ai) over the game's own Session: specs, determinism, the autopilot's pinned lap through it,
// random starts, episode ends and automatic resets.

const ALL: CarId[] = ['lcf1', 'lcgt3', 'drift'];
const env = (config: DeepPartial<EnvConfig> = {}, seed = 1) => RaceEnv.create(config, seed);
const at = (e: RaceEnv, name: string) => e.obs[e.spec.findIndex((s) => s.name === name)];
const actions = (seed: number) => { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2 ** 31 - 1; }; };

describe('observation', () => {
  it('matches its spec: one entry per element, named values where they should be', async () => {
    const e = await env({ reset: { cars: ALL } });
    const spec = observationSpec(e.cfg.obs);
    expect(spec.map((s) => s.index)).toEqual(spec.map((_, i) => i));
    expect(new Set(spec.map((s) => s.name)).size).toBe(spec.length);
    expect(spec.length).toBe(68 + 6 * e.cfg.obs.lookahead);
    expect(spec.slice(15, 19).map((s) => s.name)).toEqual(['off_track', 'in_pit_lane', 'pit_left', 'pit_right']);
    expect(spec.filter((s) => s.name.startsWith('look0_')).map((s) => s.name.slice(6))).toEqual(['curv', 'wl', 'wr', 'sin', 'cos', 'pit']);
    expect(INFO_FIELDS.slice(-2)).toEqual(['pit_lane_time', 'reward_pit_lane']);
    expect(INFO.episode).toBe(27);
    for (const car of ALL) {
      e.reset({ car, start: 'flying' });
      expect(e.obs.length).toBe(spec.length);
      expect([...e.obs].every((v) => Number.isFinite(v) && Math.abs(v) <= 10)).toBe(true);
      const c = e.car;
      for (const id of CAR_IDS) expect(at(e, `car_${id}`)).toBe(id === car ? 1 : 0);
      expect(at(e, 'speed_fwd')).toBeCloseTo(c.speedF / 100, 5);
      expect(at(e, 'speed_fwd') * 100 * 3.6).toBeCloseTo(TRACKS.melbourne.flying[car], 0);
      expect(at(e, 'heading_cos')).toBeGreaterThan(0.999);
      expect(Math.abs(at(e, 'lat_norm'))).toBeLessThan(0.05);
      expect(at(e, 'wheel_fl_asphalt') + at(e, 'wheel_rr_asphalt')).toBe(2);
      expect(at(e, 'tyres_present')).toBe(car === 'drift' ? 0 : 1);
      expect(at(e, 'battery_present')).toBe(car === 'lcf1' ? 1 : 0);
      expect(at(e, 'flaps_fitted')).toBe(car === 'lcf1' ? 1 : 0);
      expect(at(e, 'gear')).toBeGreaterThan(0);
      expect(at(e, 'in_pit_lane')).toBe(0);
      const again = new Float32Array(spec.length);
      observe(again, c, e.track, e.proj, { steerLock: steerLockOf(c.spec), targetSteer: 0, targetPedal: 0, cmdSteer: 0, cmdPedal: 0, prevSteer: 0, prevPedal: 0, wallContact: false, wallHit: 0 }, e.cfg.obs);
      expect(again).toEqual(e.obs);
    }
  });
});

describe('determinism', () => {
  const run = async (seed: number) => {
    const v = await VecEnv.create(3, { episodeSecs: 3, reset: { tracks: ['melbourne', 'monaco'], cars: ALL } }, seed);
    await v.reset();
    const rnd = actions(9), out: number[] = [], a = new Float32Array(6);
    for (let s = 0; s < 80; s++) {
      for (let k = 0; k < 6; k++) a[k] = k % 2 ? 0.4 + 0.6 * rnd() : 0.3 * rnd();
      v.step(a);
      out.push(...v.obs, ...v.reward, ...v.terminated, ...v.truncated, ...v.info, ...v.done);
    }
    v.dispose();
    return out;
  };
  it('the same seed and actions give bit-identical observations, rewards and info', async () => {
    const a = await run(5), b = await run(5);
    expect(a.length).toBe(b.length);
    expect(a.every((x, i) => Object.is(x, b[i]))).toBe(true);
    const c = await run(6);
    expect(c.some((x, i) => !Object.is(x, a[i]))).toBe(true);
  });
});

describe('autopilot through the environment', () => {
  it('drives the pinned lcf1 lap at Melbourne in evaluation mode, timed by the game', async () => {
    const e = await env({ reset: { cars: ['lcf1'] } });
    e.reset({ eval: true });
    let progress = 0, other = 0;
    for (let n = 0; n < 4000; n++) {
      const r = e.step(NaN, NaN);
      progress += e.info[INFO.reward_progress];
      other += e.info[INFO.reward_wall] + e.info[INFO.reward_off_track] + e.info[INFO.reward_pit_lane] + e.info[INFO.pit_lane_time];
      expect(e.info[INFO.autopilot_steer]).toBeGreaterThanOrEqual(-1);
      if (r.terminated || r.truncated) {
        expect(r.truncated && !r.terminated).toBe(true);
        break;
      }
    }
    const i = e.info;
    expect(i[INFO.end_reason]).toBe(END.lapDone);
    expect(i[INFO.lap_time].toFixed(3)).toBe('120.659');
    expect(i[INFO.lap_valid]).toBe(1);
    expect(i[INFO.sector1] + i[INFO.sector2] + i[INFO.sector3]).toBeCloseTo(i[INFO.lap_time], 6);
    expect(progress).toBeGreaterThan(e.track.L + TRACKS.melbourne.startBack - 5);
    expect(progress).toBeLessThan(e.track.L + TRACKS.melbourne.startBack + 1);
    expect(other).toBe(0);
  });
});

describe('the pit lane', () => {
  it("is in the observation, earns no progress and costs its penalty, and the game's timing deletes the lap", async () => {
    // Melbourne's lane is on the right; its exit (open to the track from the pit wall's tail, 88 m after the line,
    // until it rejoins the road at 163 m) is after the line, so a lap is under way there.
    const e = await env({ reset: { cars: ['lcf1'] } }), tr = getTrack('melbourne');
    e.reset({ s: tr.L - 30, lat: -(tr.WR[pointAt(tr, tr.L - 30).i] - 2), heading: 0, speed: 25 });
    const lookPit = () => e.spec.filter((x) => /^look\d+_pit$/.test(x.name)).map((x) => e.obs[x.index]);
    expect(at(e, 'in_pit_lane')).toBe(0);
    expect(at(e, 'pit_right')).toBe(0);
    expect(lookPit()).toContain(-1);          // the exit's open stretch ahead, on the right
    expect(lookPit()).not.toContain(1);
    let sawSide = false, entered = -1, inside = 0;
    for (let n = 0; n < 120; n++) {
      const s = e.info[INFO.lap_s], lat = e.info[INFO.lat];
      const before = e.info[INFO.lap_valid_now];
      // straight on to 90 m past the line, then out to 4 m beyond the right edge
      const steer = s > 90 && s < 1000 ? Math.max(-0.15, Math.min(0.15, -0.08 * (lat + tr.WR[e.proj.i] + 4))) : 0;
      const r = e.step(steer, 0.3);
      const i = e.info;
      expect(r.terminated || r.truncated).toBe(false);
      expect(r.reward).toBeCloseTo(i[INFO.reward_progress] + i[INFO.reward_wall] + i[INFO.reward_off_track] + i[INFO.reward_smooth]
        + i[INFO.reward_terminal] + i[INFO.reward_pit_lane], 9);
      if (at(e, 'pit_right') && !at(e, 'in_pit_lane')) sawSide = true;
      expect(at(e, 'in_pit_lane')).toBe(inPitLane(tr, e.car.pos.x, e.car.pos.z, e.car.proj.i) ? 1 : 0);
      expect(i[INFO.reward_pit_lane]).toBeCloseTo(-e.cfg.reward.pitLane * i[INFO.pit_lane_time], 12);
      if (i[INFO.pit_lane_time] > 0 && entered < 0) {
        entered = n;
        expect(before).toBe(1);
        expect(i[INFO.lap_valid_now]).toBe(0);
        expect(e.session.timing.invalidReason).toBe('PIT LANE');
        expect(i[INFO.off_track_time]).toBe(0);       // (on asphalt, inside the track limits: nothing else says so)
      }
      if (i[INFO.pit_lane_time] === 0.05) {
        inside++;
        expect(at(e, 'in_pit_lane')).toBe(1);
        expect(i[INFO.progress_m]).toBeGreaterThan(0.5);
        expect(i[INFO.reward_progress]).toBe(0);
        expect(i[INFO.reward_pit_lane]).toBeCloseTo(-0.25, 12);
      }
      if (i[INFO.lap_valid_now] === 0 && e.info[INFO.lap_s] > 200) break;
    }
    expect(sawSide).toBe(true);
    expect(entered).toBeGreaterThan(0);
    expect(inside).toBeGreaterThan(0);
  });
});

describe('episode ends', () => {
  it('terminates driving the wrong way', async () => {
    const e = await env({ reset: { cars: ['lcgt3'] } });
    e.reset({ s: getTrack('melbourne').L - 40, heading: Math.PI, speed: 15 });
    for (let n = 0; n < 100 && !e.step(0, 0).terminated; n++);
    expect(e.info[INFO.end_reason]).toBe(END.wrongWay);
    expect(e.info[INFO.episode_progress_m]).toBeLessThan(-30);
    expect(e.info[INFO.reward_terminal]).toBe(-e.cfg.reward.terminal);
  });
});

describe('vector environment', () => {
  it('resets an environment whose episode ended, keeping its final observation and info', async () => {
    const cfg = { episodeSecs: 1, reset: { cars: ['lcgt3', 'drift'] as CarId[] } };
    const v = await VecEnv.create(2, cfg, 11);
    await v.reset({ start: 'flying' });
    const solo = await env(cfg, 12);
    solo.reset({ start: 'flying' });
    const nan = new Float32Array(4).fill(Number.NaN);
    for (let n = 1; n <= 20; n++) {
      v.step(nan);
      solo.step(NaN, NaN);
      expect(v.done.length).toBe(n === 20 ? 2 : 0);
    }
    expect([...v.truncated]).toEqual([1, 1]);
    const D = v.obsSize, F = INFO_FIELDS.length;
    expect(v.finalObs.subarray(D, 2 * D)).toEqual(solo.obs);   // the finished episode's last observation
    expect(v.info.subarray(F, 2 * F)).toEqual(solo.info);
    expect(v.info[F + INFO.episode]).toBe(1);
    expect(v.obs.subarray(D, 2 * D)).not.toEqual(solo.obs);    // the new episode's first observation
    expect(v.envs[1].simTime).toBe(0);
    v.step(nan);
    expect(v.info[F + INFO.episode]).toBe(2);
    expect(v.info[F + INFO.episode_time]).toBeCloseTo(0.05, 9);
    v.dispose();
  });
});
