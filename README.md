# Fast Roads

A browser time-trial racer on the 24 circuits of the 2026 Formula 1 calendar as published, with three cars, the 2026 and
2025 F1 cars and a GT3, on [LibreCorsa](https://github.com/KhazP/librecorsa)'s physics engine. Race weekends run against the AI offline, or against other people online.

## Run

Needs Node.js 22.12 or later.

    npm install
    npm run dev            # dev server
    npm run build          # typecheck + static build in dist/, works from any path (npm run preview serves it)
    npm run typecheck
    npm test               # headless physics, networking and circuit data
    npm run test:laps      # pinned autopilot laps at the other 22 circuits (minutes)
    npm run server         # multiplayer relay and leaderboard on ws://*:8787
    npm run relay:cf       # the same relay as a Cloudflare Worker, run locally
    npm run build:env      # RL environment worker (docs/ai-env.md)

One file, or one test by name: `npx vitest run test/racer.test.ts -t alongside`.

The relay reads `PORT`, `HOST`, `MAX_PLAYERS`, `BATCH_MS`, `MIN_LAP_SECS`, `WEEKEND_SCALE` and `LEADERBOARD_FILE` from the
environment. `docs/net.md` covers deploying the relay and the site to Cloudflare.

Remaking assets (each script's header explains its sources):

    node scripts/cars/convert.mjs lcf1 <source.glb>
    node scripts/tracks/convert.mjs <racetrack-database> <f1-circuits> [id ...]
    npm run tracks:outlines                      # menu outlines, after changing a circuit CSV
    FLYING=monza npm run tracks:flying           # a circuit's start spot and flying speeds

### URL flags

| Flag | |
| --- | --- |
| `?autopilot`, `?autopilot=rl` | skip the menu and let the built-in driver, or a trained policy, lap |
| `?opponents=2`, `?opponents=lcgt3,lcf1` | autopilot cars on track |
| `?race=ai` | open the menu at Race AI |
| `?room=CODE` | join a multiplayer room |
| `?wear=3&wet=0.6&rain=0.5&compound=medium` | race conditions: wear rate, track wetness, rain, tyres |
| `?airc=18&trackc=24&ers=1&heat=optimal` | temperatures, the F1's hybrid, tyre heat held at its optimum |
| `?time=night` | time of day |

## How it plays

- **Menu.** Pick a circuit, a car and a way to race; nothing loads until you press the red button. Esc pauses into a
  column over the game, where settings show their effect as you change them.
  Settings has a search (`/` opens it from anywhere in the menu) over every option and key.
- **Time trial.** Every lap is a flying lap: you start before the last corners at racing speed, after a short
  autopilot-driven lead-in under start lights. Putting all four wheels off, or going through the pit lane, deletes the
  lap; doing it in the run-up to the line deletes the next lap too. Your best lap, or the autopilot's, drives as a ghost.
  Tyres stay at their optimum and the F1s run without their hybrid.
- **Race weekends.** Practice, qualifying and a race from a grid, with tyre wear, live tyre heat, weather, the hybrid
  and pit stops. The game never brakes for you in the pits: it limits speed between the limit lines and shows when to
  brake. In a race, R is a recovery held for 5 s, not a restart.
- **Race vs AI** pauses with the menu. An online race does not.
- **Leaderboard.** One entry per browser for each circuit and car. Times are reported by players' own games and only
  checked for plausibility.

## Controls

The default keys (all but Esc can be changed in Settings, Controls):

| Key | Action |
| --- | --- |
| W / ↑ | Throttle |
| S / ↓ | Brake (automatic gears: hold when stopped to reverse, up to ~40 km/h; W then brakes, and selects first once stopped) |
| A D / ← → | Steer |
| R / Enter | Restart the lap: back before the last corners at flying-lap speed, after the start lights' lead-in (in a multiplayer race: a recovery, held 5 s) |
| L | Race weekends: pit request, "box this lap" (also the d-pad down) |
| N | Race weekends: the tyres the next pit stop fits (also the d-pad up) |
| V | Mouse steering on/off (also in the menu) |
| C | Cycle camera (onboard / driver / chase / far) |
| Shift (either) | Look behind (hold) |
| G | F1, race weekends: ERS deployment off / on (the time trial has no hybrid power) |
| M | Automatic / manual gears (also in the menu) |
| E / Q | Shift up / down (manual): reverse, neutral, first... A downshift that would over-rev is refused, and reverse is selected only at a standstill. In R the throttle drives backwards and the brake brakes |
| T | Traction control on/off |
| Esc / P | Open the menu (pauses, except a multiplayer race you are in); Esc again resumes, with whatever you are holding still held |
| B / H | Mute / show or hide the key help |

Gamepad: RT throttle, LT brake, left stick steer, RB/LB shift up/down, Y camera, right stick click (hold) look behind,
X or Back restart, d-pad down the pit request and d-pad up the next pit stop's tyres (race weekends), Start menu.

Mouse: the cursor's distance from the screen centre sets the wheel; left click is throttle, right click is brake, scroll
shifts in manual.

## Licence

The game's code is free software under the [GNU Affero General Public License](LICENSE), version 3 or (at your
option) any later version (AGPL-3.0-or-later), copyright (c) 2026 Matthew Yang. It has to be: it contains
LibreCorsa's physics engine, which is AGPL-3.0-or-later. The multiplayer relay (`server/`, which bundles `src/net/`)
is under the same licence. The AGPL's section 13 asks that people who play the game over a network can get its
source: the menu links to it (Settings, General), github.com/minip8/fast-roads. Anyone serving a changed copy
must offer their own source the same way.

The assets keep their own licences (Credits, below): track data, pit lanes, the car models. The GT3's model is
CC BY-NC-SA 4.0, so **the game as distributed is non-commercial**, whatever the code's licence allows.

## Credits

- **GT3 body**: "Mercedes-AMG GT3 Red Bull Racing" by VTX
  ([Sketchfab](https://sketchfab.com/3d-models/mercedes-amg-gt3-red-bull-racing-035f061cb6624effbc483d5f9b5ecaba)),
  based on "Mercedes-Benz AMG GT3 Red Bull" by toddeppe
  ([Sketchfab](https://sketchfab.com/3d-models/mercedes-benz-amg-gt3-red-bull-83c34fe5c0d64d838bc3c5e0f2d7f56a)),
  itself derived from "Mercedes-AMG GT3 | www.vecarz.com" by [Vecarz](https://www.vecarz.com)
  ([Sketchfab](https://sketchfab.com/3d-models/mercedes-amg-gt3-wwwvecarzcom-6a3f7e3455064721b74b7f0b66427a07)).

All three are licensed [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/); the converted
file (`public/cars/lcgt3/model.glb`) is an adaptation under the same licence, which is not the code's: the
`LICENSE.md` beside it lists the changes made. Because of it **the game as distributed is non-commercial**
(remove the model, and the GT3 falls back to its built body). The Red Bull livery's names and logos, and
the Mercedes-AMG and Mercedes-Benz names and star, are trademarks of their owners; the model is unofficial and
the game is not affiliated with or endorsed by Mercedes-AMG, Mercedes-Benz or Red Bull.

- **F1 2026 and F1 2025 body**: LibreCorsa's F1 2026 model
  ([github.com/KhazP/librecorsa](https://github.com/KhazP/librecorsa), `public/cars/f12026/model/f12026.glb`):
  "F1 2026 concept (polygon model)" by [Qvist Designs](https://qvistdesigns.framer.website/)
  ([Sketchfab](https://sketchfab.com/3d-models/f1-2026-concept-polygon-model-ea3bde709b1e4dc9b0ec8557d106ed42)),
  [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), as LibreCorsa adapted it, with the steering wheel
  (and its shift lights and display) of "AM26" by DeX
  ([Sketchfab](https://sketchfab.com/3d-models/am26-f1-25f1-2026-dlc-cbb8d4752e6d42b98b5a3eb23e4831a4)), which
  Sketchfab labels CC BY 4.0 but whose description there says it was taken from the game F1 25.

The converted file (`public/cars/lcf1/model.glb`, its changes in the `LICENSE.md` beside it) is an adaptation
under CC BY 4.0, which allows commercial use with credit (the steering wheel's origin, above, aside): the F1 is
not what makes the game non-commercial, the GT3 is. Its navy and red livery (and the F1 2025's scarlet one) is the
game's own. Remove the file and both F1s fall back to their built bodies.

- **Barlow** (`src/fonts/`): the menu's typeface, by Jeremy Tribby and the Barlow Project Authors, SIL Open Font License 1.1
  (`OFL.txt` beside it).
- **LibreCorsa** (github.com/KhazP/librecorsa, AGPL-3.0-or-later; code released before 15 Nov 2026 was MIT): the
  physics engine and car data in `src/lc/vendor/` (licence
  and provenance in its README), the ports of its driver aids in `src/lc/`, and for the AI drivers its measured grip
  limits (`src/cars.ts`), and its steering and racecraft rules, reworked (`src/racer.ts`). Its terms ask for the
  "Powered by LibreCorsa" notice in the menu (Settings, General).
- **Keyboard steering assist** (`src/lc/steering.ts`): ported from LibreCorsa's, which is adapted from
  [AC-Advanced-Gamepad-Assist](https://github.com/adam10603/AC-Advanced-Gamepad-Assist) v1.5.5 by Adam D.
  (@adam10603), under the MIT licence:

  > Copyright (c) 2023 Adam D.
  >
  > Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
  > documentation files (the "Software"), to deal in the Software without restriction, including without limitation
  > the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and
  > to permit persons to whom the Software is furnished to do so, subject to the following conditions:
  >
  > The above copyright notice and this permission notice shall be included in all copies or substantial portions
  > of the Software.
  >
  > THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO
  > THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
  > AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF
  > CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS
  > IN THE SOFTWARE.

### Data

Track data: [TUMFTM/racetrack-database](https://github.com/TUMFTM/racetrack-database) (LGPL-3.0): Melbourne,
Shanghai, Suzuka, Montreal, Spielberg, Silverstone, Spa, Budapest, Monza, Austin, Mexico City, São Paulo and Sakhir,
and the widths at Barcelona, Zandvoort and Yas Marina. [bacinger/f1-circuits](https://github.com/bacinger/f1-circuits)
(MIT): the centrelines of Miami, Monaco, Barcelona, Zandvoort, Madrid, Baku, Singapore, Las Vegas, Lusail, Yas Marina
and Jeddah, converted by `scripts/tracks/convert.mjs` (each CSV's header names its source file), under this licence:

> Copyright (c) 2019-2025 Tomislav Bacinger
>
> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
> documentation files (the "Software"), to deal in the Software without restriction, including without limitation
> the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and
> to permit persons to whom the Software is furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or substantial portions
> of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO
> THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
> AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF
> CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS
> IN THE SOFTWARE.

Pit lane data (`tracks/pits/`, made by `scripts/tracks/pits.mjs`; the game's pit lanes, `src/pitLane.ts`): the real pit lanes'
centrelines from [OpenStreetMap](https://www.openstreetmap.org/copyright), © OpenStreetMap contributors, available
under the Open Database License (ODbL 1.0), fitted to the circuits above. Each file names the OSM ways it comes from;
`tracks/pits/index.json` marks any lane drawn by hand where OpenStreetMap has none (`"quality": "approx"`).

Circuit names are used to say which real circuit a layout follows; the game is not affiliated with Formula 1 or the
circuits.
The physics engine and the F1 2026 and GT3 car data:
[KhazP/librecorsa](https://github.com/KhazP/librecorsa) (AGPL-3.0-or-later; see `src/lc/vendor/README.md`).

## Not yet

Elevation (every circuit is flat, so Suzuka's crossover is a level crossing), Yas Marina's pit exit tunnel, fuel, damage, a
safety car, AI drivers in online rooms, a slipstream.
