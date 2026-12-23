# Fast Roads

Browser racing game: Vite + strict TypeScript, no framework, three.js, LibreCorsa's physics engine. `README.md` has the
commands. Subsystem notes are in `src/lc/`, `src/net/`, `src/ai/` and `test/` (a `CLAUDE.md` in each); read the
one for the area you are changing.

## Workflow

- Commit after each change: short imperative subject, brief body with what and why.
- Ship each feature or fix through a pull request: branch from `main`, push, open the PR, and merge it once the checks
  below pass. You have standing permission to push and merge. Merging deploys the site: Cloudflare builds `main`.
- Before committing: `npm run typecheck` and `npm test`. Also `npm run test:laps` after a change to physics, tuning, the
  autopilot or track building (`src/track.ts`, `tracks/`).
- Keep `README.md` in sync when controls, cars or commands change.
- No comments by default. Write one only for why something exists or is done that way, when reading the code would not
  tell you (a unit or sign convention the code cannot show also counts). Never say what the code does: no narration, doc
  comments that repeat a signature, section labels or file banners.
- Keep documentation minimal, because it drifts: do not write down what the code already shows, or restate it in a second
  place. When a change makes a comment or doc stale, fix or delete it in the same commit.
- Do not add tests for wording, looks or tuning numbers.
- Judge menu, HUD and scenery changes by screenshots at a desktop and a phone width.

## Conventions

- Axes: x left, y up, z forward; + steer, + yaw rate, + curvature and + lateral offset are left. Track data is x east,
  y north, so data y becomes world -z.
- Most code works in track coordinates `(s, lat)`: `projectOnTrack` / `pointAt`; `locate` also knows the pit lane.
- Physics ticks at a fixed 120 Hz (`DT`) and is deterministic: no `Math.random`, wall clock or frame time in anything
  that reaches it. Rendering interpolates between ticks.
- Code outside `lc/` uses `Vehicle` / `CarInfo`, never `LcCar` / `LcSpec`.
- `session.car` is replaced when the player switches car, and mesh parts are swapped when a 3D model loads. Read them at
  use, never keep them.

## Map

- `boot.ts` imports `main.ts`, the menu's page: it must open at once, so it imports no physics or 3D code
  (`test/menuBundle.test.ts`). On a launch it imports `game.ts`, which builds the circuit, wires everything and owns game
  state. `carList.ts` and `bestTimes.ts` are the parts of the cars and timing that the menu needs.
- `menu.ts` is the menu's shell, navigation and setup pages; `menuSettings.ts`, `menuRace.ts` and `menuRoom.ts` fill its
  panes from `menuUi.ts`'s rows. Choosing a circuit or car there only changes `Menu.draft`: `game.ts` builds the game when
  something is launched, once per page, so another circuit leaves its launch in sessionStorage and reloads.
- `sim.ts` `Session` is the simulation (cars, timing) shared by the game, the tests and the RL environment.
  `restart` puts the car at the circuit's flying start; with extra cars or proxies, `tick` switches to `stepAll`.
- `cars.ts` holds every per-car number (its menu entry is in `carList.ts`). `lc/` runs them on LibreCorsa's engine.
- `tracks.ts` lists circuits, `track.ts` builds them, `pitLane.ts` adds the real pit lane, `circuit.ts` does both.
- `conditions.ts`: tyre wear, water, tyre heat, hybrid. `TIME_TRIAL` must stay bit-identical to no conditions at all.
- `stage.ts` owns the scene; `timeOfDay.ts` the light; `weather.ts` layers on it and must restore every value it changed.
- `multiplayer.ts` / `weekend.ts` (rooms, races), `offline.ts` (Race vs AI, the page's side) / `aiField.ts` (its relay and AI
  drivers, in a worker) / `racer.ts`, `leaderboard.ts`.
- `window.__game` (`GameHook` in `game.ts`) drives the page from a browser: `simulate(seconds, driver)`, `setSetting`...
  It exists once a session is launched (`?autopilot` launches one at once).

## Bundle boundaries

- `src/net/` is also bundled into the relay: no DOM, Node or game imports.
- A single-player page must not download multiplayer, `src/ai/` or the relay: `netGame.ts`, `offline.ts` and
  `ai/policyDriver.ts` are only ever imported dynamically (`lobby.ts` too: Race AI's options fetch it).
- `aiField.ts` runs in a worker (`aiWorker.ts`): nothing it imports may need the page, and AI cars have no `mesh`.

## Recipes

- **Setting**: the `Settings` type, `SETTING_DEFS` and `DEFAULT_SETTINGS` in `settings.ts`, and `applySetting` in
  `game.ts`. The compiler flags any you miss.
- **Circuit**: a CSV in `tracks/` (first row on the line, in racing direction; check both against a real map, the sources
  are often wrong), a pit lane in `tracks/pits/`, a `TRACKS` entry, `NET_CIRCUITS`. Then `npm run tracks:outlines`, and
  `FLYING=<id> npm run tracks:flying` for its `startBack` and `flying` speeds.
- **Car**: an entry in `carList.ts`, a spec in `cars.ts`, `NET_CARS`, and `flying` speeds at every circuit.
- **Physics change that moves lap times on purpose**: check the handling, update the pins (`test/laps.ts`,
  `test/ai-env.test.ts`), rewrite the ghost laps (`GHOSTS=write npm test && GHOSTS=write npm run test:laps`), and bump the
  car's `storeKey` so old best times and leaderboards do not mix with new ones.
- Never reuse a removed car's id: `loadSettings` maps the old ones to their replacements.
- Placing scenery: always go through `clearOf`, which keeps it off every stretch and the pit lane.

## Archive

The drift car and our own Rapier physics are at the git tag `archive/drift-car`: `src/car.ts`, its tuning notes in this
file.
