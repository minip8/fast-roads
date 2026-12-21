# Cars on LibreCorsa's engine

`vendor/` is copied nearly verbatim from github.com/KhazP/librecorsa (AGPL-3.0-or-later). Do not edit it except to
re-vendor: `vendor/README.md` lists the commit, files and edits. Keep its third-party rain-tyre data out (CC BY-NC-SA);
`withGenericRainTyres` in `cars.ts` rebuilds those tyres without it.

- The engine runs 2 ms steps, so a 120 Hz tick is 4 or 5 of them (25 per 6 ticks, counted in integers so it never drifts).
- It has its own rigid body and wall response, and no ABS, TC, pedal ramps or gearbox logic. `driver.ts`, `aids.ts` and
  `steering.ts` are our port of upstream's game adapter, run every engine step: the aid filters are tuned for 500 Hz.
- Its steering input is + = right, the opposite of ours. It has no usable neutral: ours holds the clutch open.
- `antiStall` exists because the clutch otherwise drags the engine through 0 rpm after a spin and the car never runs again.
- Mouse and stick are the rack position, not scaled by speed. The owner asked for speed-sensitive lock to be removed.
- Ground lookups must be stateless (no search hint): the engine memoises its settle.
- `placeAt` at the start spot, or with `fresh`, builds a new engine instance. Anywhere else it is a teleport that keeps
  battery and lap energy.
- With wear off, a placement gives fresh tyres at the heat of a lap (`warmTyres`). With wear on it keeps the tyres; only
  `fitTyres` changes them.
- Time trial: tyre heat held at its optimum after every engine step, no wear, no hybrid. All are live in a race weekend.
- The hybrid's off state is the engine's unused LIC slot, redefined in `cars.ts`. CHR is not a substitute: it also
  harvests at part throttle.
- Fuel burn and track evolution are deliberately unused.
