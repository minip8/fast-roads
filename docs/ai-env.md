# RL environment and worker protocol

A reinforcement-learning environment over the game's own simulation, for training a time-trial driver: one car on
an empty circuit, any of the 24 circuits, cars `lcf1` (2026 F1, LibreCorsa engine), `lcgt3` (GT3, LibreCorsa engine)
and `drift` (rear-drive coupe, the game's own Rapier physics). This document is the reference for writing a trainer
against it; nothing else is needed.

- `src/ai/`: the environment, in the game's TypeScript (it changes with the physics, in the same commits).
  `env.ts` (`RaceEnv`: reset/step over the game's `Session`), `vec.ts` (`VecEnv`: N of them as a batch, with
  automatic resets), `observation.ts` (the observation, a pure function the browser can reuse), `control.ts` (an
  action's way to the car and what the observation reads besides it, shared with the game's policy driver),
  `config.ts` (every setting and its default), `walls.ts` (wall contact per engine), `rng.ts`, `protocol.ts` (the
  wire format); and for trained policies in the game, `policy.ts` and `policyDriver.ts` (below).
- `ai/worker.ts`: the worker process (stdin/stdout). `ai/client.mjs`: reference client.

Every circuit includes its real pit lane, as the game builds it (`src/pitLane.ts`, `src/circuit.ts`), with nothing of
the race weekends' rules (no limiter, no stops). What it means here: its pit wall and far wall are walls for both
engines (`wall_contact`, `wall_hit`, the `wall` end); beside the lane the track's barrier on that side is the pit
wall's face, which `wall_left` / `wall_right` read like any barrier (the lane's own walls are not in those two); its
road is asphalt and inside the track limits (`wheel_*_asphalt`, never `*_out` or `off_track` there); and a lap that
goes into it is invalid (`lap_valid` 0, the game's PIT LANE rule: `Timing.pitLaneInvalid` stays on). The rule is the
car's centre on the lane's road and off the track's (`inPitLane` in `src/track.ts`), which can happen without passing
any wall where the lane is open to the track: its entry before the pit wall's nose and its exit after the tail (40 to
310 m of each lap, on the lane's side; where the lane's road meets the track's edge it covers the kerb there too). So
the environment treats the lane as it treats leaving the track: the observation says where it is open (`pit_left`,
`pit_right`, `look{k}_pit`) and when the car is in it (`in_pit_lane`), ticks in it earn no progress and cost
`reward.pitLane`, and `info` reports the time in it (`pit_lane_time`). Progress is still the centreline's
`projectOnTrack` (not lane-aware), so where a lane cuts inside corners (Silverstone, Shanghai, Madrid) the jumps its
projection makes are capped as any jump is (behind the pit wall the car earns nothing anyway). Random starts are on the
track's road, the autopilot never turns into the lane.

## Build and launch

    npm install
    npm run build:env              # -> build/env/worker.mjs (+ .map), one self-contained file (~4 MB)
    node build/env/worker.mjs      # speaks the protocol on stdin/stdout; logs on stderr
    node ai/client.mjs 4 200       # reference client: 4 envs, 200 random steps
    node ai/bench.mjs              # throughput per car, reset cost, scaling with processes

`build/env/worker.mjs` needs only Node.js 22 or later (it bundles three.js, Rapier with its WebAssembly inline, and
every circuit's data); it can be copied anywhere. `build/` is git-ignored. Rebuild after every change to the game
(the worker reports the commit it was built from, and whether the tree had uncommitted changes then). Start about
one worker per physical CPU core, each hosting several environments (`numEnvs`): see Throughput.

## The environment

One episode is one car driving one circuit. Each **step** holds one action for `120 / actionHz` physics ticks
(default 20 Hz: 6 ticks of 1/120 s). Every tick is the game's own `stepPhysics` (car physics, Rapier world for the
drift car, lap timing), the same code the game loop and the pinned lap tests run; `Session.tick`'s automatic resets
(a stuck autopilot, a car on its roof) are not used: those situations end the episode instead (terminated), so the
car is never moved behind the learner's back.

### Action

Two float32 values in [-1, 1] (values outside are clipped; NaN means "the autopilot drives this step", below):

| index | name  | absolute mode (default)                                                     |
|-------|-------|-----------------------------------------------------------------------------|
| 0     | steer | steering command as a share of the car's full road-wheel lock, + = left     |
| 1     | pedal | + throttle (0..1), - brake (0..1); never both                               |

In `delta` mode (`actionMode: 'delta'`) each value is a change of that command per step: `target += action x
deltaScale[i]`, clamped to [-1, 1] (defaults `deltaScale` [0.25, 0.5]). Either way the command reaching the car is
slew-limited per tick: steering by `steerRate` full locks per second (default 3: centre to full lock in 0.33 s),
the pedal axis by `pedalRate` per second (default 0: none). Gears are automatic. Traction control is on by default
(`tc`); ABS is always on, on every car (neither engine has a way to turn it off).

**How steering reaches the car**: as a road-wheel angle, `command x lock`, through `DriveInput.steerAngle`, the path
the autopilot uses; the environment does the rate limiting itself. That path goes straight to the road wheels on
both engines (on the drift car the physics adds its own 6 rad/s limit, which the env's limit stays under), so all
three cars get the same, linear control: a share of full lock, with the same slew. Full lock is the car's physical
lock: lcf1 19.3 deg, lcgt3 25.4 deg, drift 51.6 deg (0.9 rad: its travel includes opposite lock). The game's
analog/keyboard paths were not used because they shape the input differently per engine (the drift car scales lock
down with speed, LibreCorsa's keyboard path has its own steering assist, its analog path ramps the pedals).
The useful range at speed is small (at 220 km/h the tyres peak at about 0.27 of the F1's lock), so a policy needs
fine control near 0. Pedals reach the engines as given (no pedal ramps) and the aids then act on them.

**Autopilot steps**: a NaN in either action value of an environment makes the game's autopilot (pure pursuit + speed
plan, exactly as in the game and the pinned lap tests) drive that step, at 120 Hz with its own steering. `info`
reports the equivalent absolute action (`autopilot_steer`, `autopilot_pedal`: its last tick's command), and the
observation's command fields follow it, so a policy can take over smoothly. Useful for demonstrations and to fill a
replay buffer; with only autopilot steps from the flying start, the lap time equals the pinned one.

### Observation

A flat float32 vector, 164 values with the default config (`16 look-ahead samples`; the size is
`68 + 6 x obs.lookahead`). Each element is `raw x scale` (after the transform where one is named), then clipped to
[-10, 10] (non-finite values become 0). Fixed constants only, no running statistics. The READY message carries the
full spec (`obsSpec`: name, index, scale, unit, transform, description for every element): use the names, never
hard-coded indices. Everything is track-relative or car-relative except the car one-hot.

Beyond the names: a slip of 1 is the tyre's grip peak whichever way it slips, `off_track` and `in_pit_lane` are the game's own
rules for deleting a lap, and look-ahead sample k is at R x ((k+1)/16)^1.5 along the centreline, where R is `look_reach`.

**Where the pit lane is open** (`pit_left`, `pit_right`, `look{k}_pit`; `src/ai/pitOpen.ts`): a per-sample flag for
each side, built once per circuit by asking the timing's own test. Sample i, side L / R is set if any of 35 points
round it (0, 0.5 and 1 m either way along the track, times 0.05, 0.5, 1, 1.5, 2, 2.5 and 3 m past that edge, all in
front of the track's barrier) is in the pit lane (`inPitLane`) on its open stretch (not between the pit wall's nose
and tail, where the lane is behind the wall and `wall_left` / `wall_right` read the wall's face), then grown by one
sample (about 2 m) each way, for the lane's road beginning between those points at a stretch's ends. Flagged per lap: 42 m (Monaco) to 308 m (Hungaroring, whose exit road runs beside the
track for 200 m), on the lane's side only; Melbourne 132 m, on the right (4762-4832 m and 86-148 m from the line).

The function is `observe()` in `src/ai/observation.ts`: it reads the car only through the game's `Vehicle`
interface and the track's arrays, so the browser can build the same vector for a trained policy. `OBS_VERSION`
(sent in HELLO and READY) changes whenever the layout, a scale or what an element measures changes.

### Reward

Per step, the sum of these terms (each also reported in `info`, so shaping can be analysed):

| term | default | definition |
|---|---|---|
| `reward_progress` | `progress` = 1 per m | centreline progress (m) during the step, from `projectOnTrack` every tick: the lap wrap is handled, each tick's progress is capped at 1.5 x the distance the car can have covered (+5 cm), so a projection that jumps to another part of the track earns nothing, and **ticks with all four wheels past the track limits earn nothing** (the game's track-limit rule from `src/timing.ts`), **nor do ticks in the pit lane** (its PIT LANE rule): cutting does not pay |
| `reward_wall` | `wallHit` = 1 per m/s, `wallContact` = 0.2 | -(wallHit x hardest impact speed into a wall during the step + wallContact if any wall contact) |
| `reward_off_track` | `offTrack` = 5 per s | -(offTrack x seconds of the step with all four wheels off) |
| `reward_pit_lane` | `pitLane` = 5 per s | -(pitLane x seconds of the step in the pit lane) |
| `reward_smooth` | `steerSmooth` = 0, `pedalSmooth` = 0 | -(steerSmooth x (steer - previous steer)^2 + pedalSmooth x (pedal - previous pedal)^2), on the actions as given |
| `reward_terminal` | `terminal` = 20 | -terminal on a termination (never on a truncation) |

Rewards are in metres of progress: about 3-4.5 per step at racing speed (20 Hz), a lap about its length (5.3 k at
Melbourne). Scale them in the trainer if needed. Impact speed is the contact point's velocity into the wall's normal
as the tick began: about 14 for a 30 m/s car meeting a wall at 30 deg, near 0 for a scrape along it.

### Episode ends

`terminated` (a true terminal: do not bootstrap) and `truncated` (time out: bootstrap from the final observation) are
separate. `info.end_reason` says why: 0 none, 1 flipped, 2 wrong_way, 3 stuck, 4 wall, 5 time_limit, 6 lap_done.
They are checked after every physics tick; an ending tick ends the step there (a shorter last step).

| reason | kind | rule (config `termination.*`, 0 turns a rule off) |
|---|---|---|
| flipped | terminated | the game's own reset test (`needsReset` in `src/sim.ts`): fell through the world, on its roof and slower than 2 m/s, on its side for 1.5 s, or (LibreCorsa) the engine state went non-finite |
| wrong_way | terminated | `wrongWayM` = 30: the car is 30 m of centreline behind the furthest point it reached this episode |
| stuck | terminated | `stuckSecs` = 3 at below `stuckSpeed` = 1 m/s (forward speed, either direction) |
| wall | terminated | `wallImpactMs` = 0 (off): a wall hit at least this fast (m/s) |
| time_limit | truncated | `episodeSecs` = 90 of sim time (`evalSecs` = 300 in evaluation) |
| lap_done | truncated | evaluation episodes only: the first timed lap is complete |

Laps are continuous: crossing the line does not end a training episode. The automatic restarts the game's `Session`
does are never used by the environment.

### Resets

Every environment runs the time trial's conditions (`TIME_TRIAL`: no tyre wear, a dry track, no hybrid
deployment, so the F1 runs on its engine alone, and the tyres' heat held at the optimum: every tread node, gas and rim
at the centre of the compound's window and the hot pressure at its optimum, after every engine step). Each reset builds a **fresh car** on the chosen circuit: a new engine instance for the LibreCorsa cars (full
battery and fuel, brake discs at their start temperature, the tyres at that optimum; no lap energy used), a new Rapier body for the drift
car; lap timing cleared (no best times either: the worker keeps none); every controller state (targets, slew
state, previous action, stuck timer, progress) zeroed. The physics world of a circuit (walls) is built once and kept
for the next episode there (`cacheSessions` = 2 circuits per environment, ~10 MB each). Episodes are independent of
what ran before (checked: an episode is bit-identical whether or not other episodes ran first).

- **Random start** (default): circuit and car drawn uniformly from `reset.tracks` / `reset.cars`; position s uniform
  over the lap; lateral offset uniform in `latFrac` x [-(right half-width - latMarginM), +(left half-width -
  latMarginM)] (defaults 0.6, 1.5 m); heading error uniform in +-`headingMax` (0.1 rad), rolling along the car's
  nose; speed = uniform(`speedFrac` = [0.3, 1]) x the autopilot's planned speed at that point (`buildSpeedProfile`).
  For the LibreCorsa cars the engine settles the car at that speed first (its rolling start): a few ms.
- **Flying start**: the game's own start (the start spot `TrackDef.startBack` metres before the line, on the
  straight before the last corners, rolling at the car's `TrackDef.flying` speed; the run-up to the line takes
  8–20 s), chosen with probability `flyingProb` (0.1), or always with `start: 'flying'`.
- **Evaluation** (`eval: true`): the flying start, and the episode ends (truncated, `lap_done`) when the first timed
  lap is complete; `info` then has the game's lap time, validity and sector times. The baselines are the autopilot's
  pinned laps (`test/laps.ts`, every circuit in its
  `CALENDAR`).

Random numbers come from a seeded generator per environment (sfc32); there is no `Math.random` in the environment
or the physics. The same seed and actions give bit-identical observations, rewards and info, in any process (tested
through the worker against an in-process run).

### Info

Per environment per step, `F` = 30 float64 values (the order is `infoFields` in HELLO/READY; fields added later go at
the end, so the indices of the older ones stay):

The names are in HELLO and READY (`infoFields`, `INFO` in `src/ai/env.ts`). `pit_lane_time` above 0 with a lap under way means
the lap is deleted in that step. Lap fields are NaN when no lap was completed.

## Wire protocol (version 1)

All integers and floats are **little-endian**. Both directions use the same framing:

    u32 length            bytes that follow (the payload)
    payload:
      u8  type
      u8  0, 0, 0
      u32 arg             JSON messages: the JSON's byte length; binary messages: N (number of environments)
      ... body            from payload offset 8

Offsets below are from the start of the payload. Every array starts at an offset that is a multiple of its element
size (float64 blocks at multiples of 8: `pad8(x) = (x + 7) & ~7`), so once a payload is in a buffer of its own its
arrays can be viewed in place (numpy `frombuffer(payload, dtype, count, offset)`). JSON bodies are UTF-8.

The worker writes HELLO as soon as it starts, then answers each request with exactly one message, in order. stdout
carries nothing else; logs go to stderr. A failed request gets ERROR instead of its reply and the worker carries on.
Closing the worker's stdin ends it too.

| type | name | direction | body |
|---|---|---|---|
| 0x01 | HELLO | worker -> client, on start | JSON (below) |
| 0x02 | INIT | client -> worker | JSON `{ "numEnvs": N, "seed": s, "config": {...} }` |
| 0x03 | READY | worker -> client | JSON (below) |
| 0x10 | RESET | client -> worker | JSON reset options (below); an empty body or `{}` resets all with the defaults |
| 0x11 | RESET_OK | worker -> client | binary (below) |
| 0x20 | STEP | client -> worker | arg N; body float32[N x 2] actions, env-major: steer0, pedal0, steer1, ... |
| 0x21 | STEP_OK | worker -> client | binary (below) |
| 0x7E | ERROR | worker -> client | JSON `{ "error": "message" }` |
| 0x7F | CLOSE | client -> worker | none; the worker exits (status 0) without replying |

**HELLO**: `{ protocol: 1, game: { commit, dirty, builtAt }, physicsHz: 120, tracks: [24 ids], cars: ["lcf1",
"lcgt3", "drift"], defaultConfig: {...}, infoFields: [...], endReasons: [...], obsVersion }`. Check `protocol` and
`game.commit`/`dirty` (the build the trainer trained against).

**INIT**: creates N environments (1 to 4096; send INIT again to replace them). `config` is a partial config merged
over the defaults (unknown keys are an error). Environment k draws its random numbers from seed `s + k`. Every
circuit in `config.reset.tracks` is built here (tens of ms each, once per process).

**READY**: `{ protocol, numEnvs, seed, config (the full effective config), obsSize, obsVersion, obsClip: 10,
obsSpec: [{ name, index, scale, unit, desc, transform? }], actionSize: 2, actionSpec: [{ name, index, low, high,
desc }], infoFields, endReasons }`.

**RESET** options: an object applies to every environment, an array of N objects (or nulls) to each in turn. Fields,
all optional: `seed` (reseed first; with one object for all, environment k gets `seed + k`), `track`, `car`
(instead of drawing), `start` (`"random"` / `"flying"`), `eval` (true / false), and for a random start the pose
`s` (m along the lap), `lat` (m, + = left), `heading` (rad, + = left), `speed` (m/s). `track`, `car`, `start` and
`eval` stay in force for every later automatic reset of that environment until a RESET changes them (so an
evaluation worker sends `{"eval": true, "car": "lcf1", "track": "melbourne"}` once); `seed` and the pose apply to
this reset only. A track outside `config.reset.tracks` is loaded on first use.

**RESET_OK** (arg N):

| offset | type | content |
|---|---|---|
| 8 | u32 x 4 | N, D (obsSize), F (info fields), 0 |
| 24 | float32[N x D] | first observation of each environment |
| pad8(24 + 4ND) | float64[N x F] | info of each (the reward terms 0, lap fields NaN) |

**STEP_OK** (arg N), with K = the number of environments whose episode ended in this step:

| offset | type | content |
|---|---|---|
| 8 | u32 x 4 | N, D, F, K |
| oObs = 24 | float32[N x D] | observation; for an environment whose episode ended, the **first observation of its new episode** |
| oRew = oObs + 4ND | float32[N] | reward of this step |
| oTerm = oRew + 4N | u8[N] | terminated (0/1) |
| oTrunc = oTerm + N | u8[N] | truncated (0/1) |
| oInfo = pad8(oTrunc + N) | float64[N x F] | info of this step (for an ended episode: of its last step) |
| oDone = oInfo + 8NF | u32[K] | indices of the environments whose episode ended, ascending |
| oFinal = pad8(oDone + 4K) | float32[K x D] | their final observations (the state the last step ended in), in the order of oDone |

The length is `oFinal + 4KD`. An environment whose episode ends is reset at once (automatic reset, with its sticky
options): as in Gymnasium's vector environments, store `(obs_before, action, reward, final_obs, terminated)` for it,
and continue from the new `obs`.

## Configuration

Every field and its default is in `src/ai/config.ts` (`DEFAULT_CONFIG`), and HELLO carries the defaults. Unknown keys are an
error.

## Throughput

Peaks at one worker process per physical core, each hosting several environments: about 600 steps a second per process for
the LibreCorsa cars and 280 for the drift car (Ryzen 5 5600G). A step costs far more than a message.

## Trained policies in the game

`?autopilot=rl` drives the player's car with a policy from `ai/rl/`, through the same `Controller` and `observe()` as the
environment, so from the same start both give bit-identical observations, actions and cars.

    cd ai/rl && .venv/bin/python export_web.py --run runs/<name> --out ../../public/ai/<file>.bin

`public/ai/policies.json` names the files per car: `{ "lcf1": { "default": "lcf1.bin", "tracks": { "melbourne": "x.bin" } } }`.
The circuit's file is used, else the default, else the built-in autopilot drives. The file layout is in `src/ai/policy.ts`,
which refuses a file whose `obsVersion` or `obs_dim` is not the game's.

It is `{}` now: the GT3 policies in `public/ai/` were trained before LibreCorsa's engine was re-vendored at e2430c3, and none
drives 500 m on the current one. List a policy only if it was evaluated on the current physics.

A policy can still drive differently than in training:

- torch, numpy, Node and Chromium differ in the last bits, and a lap is chaotic: lap times move by tenths, and a marginal
  lap can be valid in one and deleted in another.
- Traction control follows the game's setting. Race conditions and other cars were never in training. Pit stops are driven
  by the built-in autopilot.
