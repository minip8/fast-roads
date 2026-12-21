# Tests

Vitest projects: `unit` (`npm test`) and `laps` (`npm run test:laps`, the pinned laps at the 22 other circuits). Tests run
the real simulation headless through `session()` in `harness.ts`; `drive(seconds, driver?, until?)` ticks it as the game
loop does.

- `laps.ts` pins autopilot laps to the millisecond, so any physics or tuning change shows up there. It also checks for
  resets, wall clearance and that the car passes the start spot at its `TrackDef.flying` speed. Spa in the drift car is
  pinned although not clean.
- Those laps are also the game's autopilot ghosts (`public/ghosts/`); `GHOSTS=write` rewrites the files.
- `session(car)` starts at rest on the start straight; `{ flying: true }` starts as the game does. The straight is walled:
  pass `walls: false` for manoeuvres that need room.
- `ourCar(car)` / `ourSpec(spec)` narrow to our own physics and fail for a car on the other engine.
- `lc-gt3-reference.ts` must match upstream's numbers to four decimals: it catches accidental edits to `src/lc/vendor/`.
- Multi-client tests run in-process over `LoopbackNet`; race weekends use `weekendRoom.ts` with shortened durations.
- `flying.test.ts` is a tool, skipped unless `FLYING` is set.
