# RL environment

`docs/ai-env.md` is the trainer's reference; `ai/rl/README.md` covers training (read it before starting a run).

- `RaceEnv` and the game's `PolicyDriver` share `Controller` and `observe()`, and must stay bit-identical: a policy drives
  the game exactly as it was trained.
- Change `observe()` and `observationSpec()` together and bump `OBS_VERSION`. That retires every trained policy and the
  fixtures (`ai/rl/tests/make_policy_fixture.py` rewrites them).
- Everything random comes from the seeded `rng.ts`.
- The worker's stdout carries protocol frames only; log to stderr.
- After an environment change run `npm run build:env`: the trainer runs the built worker.
- Nothing in `src/` outside this folder imports it statically.
- `public/ai/policies.json` lists the policies the game may use. It is `{}`: the GT3 files beside it predate the current
  physics engine and cannot drive on it.
