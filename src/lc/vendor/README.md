# Vendored LibreCorsa car physics

The car physics engine of [LibreCorsa](https://github.com/KhazP/librecorsa) (`VehiclePhysics`) and the data of three
of its cars: the Mercedes-AMG GT3 Evo (`AMG_GT3_CONFIG`, `AMG_GT3_ELECTRONICS`), the 2026 F1 car "LC26" in its tuned
config (`LC26_TUNED_CONFIG`) and the 2025 F1 car "LC25 Prototype" (`LC25_CAR_CONFIG`, not yet one of the game's cars).
Only the car physics: none of their game (UI, AI, multiplayer, rendering, track loading, audio, their game adapter
`F12026CarSim.ts` or the `*Sim.ts` car profiles).

- Source: https://github.com/KhazP/librecorsa, commit `e2430c333ce34eb9ebe765a93811765e779df6e6` (30 Nov 2026).
- Licence: GNU Affero General Public License v3.0 or later (AGPL-3.0-or-later), which LibreCorsa's code has been
  under since 15 Nov 2026 (commit `59956f5f`); see `LICENSE` (copied unchanged from their repository root). Code they
  released before that date was MIT, and stays so (their `CREDITS.md`). The game as a whole is AGPL-3.0-or-later
  because of it (the root `LICENSE`, README **Licence**). Some of the data carries extra conditions, see
  *Data provenance* below.
- Only external dependency: `three` (they build against 0.187; it runs on our 0.185.1).

## Files

The layout mirrors theirs: `src/lib/X` there is `X` here, and `src/types/f1.ts` is `types/f1.ts`. The set is the
whole import closure (runtime and type-only) of `sim/f12026-car/VehiclePhysics.ts`, `sim/gt3/AmgGt3Config.ts`,
`sim/f12026-car/Lc26Tune.ts` and `sim/f12025-car/Lc25Config.ts`, with three edges cut (see *Edits*). `text.ts` is
not theirs (edit 2).

| File | Lines |
| :--- | ---: |
| `sim/ac-tyre.ts` | 975 |
| `sim/aero-wake.ts` | 196 |
| `sim/auto-gearbox.ts` | 163 |
| `sim/brake-physics.ts` | 251 |
| `sim/contact-box.ts` | 44 |
| `sim/f1-energy-circuits.ts` | 359 |
| `sim/f12025-car/Lc25Config.ts` | 1174 |
| `sim/f12026-car/ContactPatch.ts` | 139 |
| `sim/f12026-car/F12026CarConfig.ts` | 2196 |
| `sim/f12026-car/Lc26Config.ts` | 687 |
| `sim/f12026-car/Lc26Tune.ts` | 229 |
| `sim/f12026-car/TrackColliderQuery.ts` | 2230 |
| `sim/f12026-car/VehiclePhysics.ts` | 5522 |
| `sim/f12026-car/body-outline.ts` | 71 |
| `sim/f12026-car/brush-tyre.ts` | 145 |
| `sim/f12026-car/ers-2026.ts` | 465 |
| `sim/f12026-car/settle-memo.ts` | 354 |
| `sim/f12026-car/steering-torque.ts` | 211 |
| `sim/gt3/AmgGt3Config.ts` | 906 |
| `sim/kerb-hits.ts` | 109 |
| `sim/lc26-aero.ts` | 95 |
| `sim/lc26-data.ts` | 762 |
| `sim/lut.ts` | 65 |
| `sim/road-texture.ts` | 124 |
| `sim/sim-realism.ts` | 48 |
| `sim/stall-controller.ts` | 124 |
| `sim/straight-mode-zones.ts` | 188 |
| `sim/suspension-kinematics.ts` | 979 |
| `sim/track-evolution.ts` | 551 |
| `sim/track-surfaces.ts` | 134 |
| `sim/tyre-pressure.ts` | 34 |
| `sim/wet-tyres.ts` | 409 |
| `types/f1.ts` | 992 |
| `text.ts` (ours) | 4 |

## Edits

Every file is a verbatim copy except for the edits below. Edits 1-4 leave line numbers unchanged, so
`diff <their file> <this file>` shows exactly those lines; edit 5 shortens `sim/wet-tyres.ts`.

1. **`@/` alias imports rewritten to relative paths** (4 imports, all `import type`): `sim/f1-energy-circuits.ts`,
   `sim/lc26-aero.ts`, `sim/lc26-data.ts` and `sim/wet-tyres.ts` import `../types/f1` instead of `@/types/f1`.
2. **Their UI text cut** (2 imports): `sim/sim-realism.ts` and `sim/track-evolution.ts` import `text` from `../text`
   instead of `@/lib/text`. Theirs looks words up in their message catalogue (`src/i18n/`), for the labels of the
   realism and track grip levels, which the car physics never reads; `text.ts` here is a 4-line stand-in of ours that
   returns the key.
3. **Two type-only dependencies cut** (1 line each, the original kept in a comment on the same line):
   - in `types/f1.ts`, the telemetry field `overtakingRules?: import('@/lib/sim/overtaking-rules').OvertakingRules`
     is typed `unknown` (that file pulls in their track loader, `track-data.ts`, and through it their circuits);
   - in `sim/straight-mode-zones.ts`, `import type { BuiltTrackData } from '@/lib/track-data'` is replaced by the
     structural type of the two fields the file reads (`samples[].s`, `samples[].curvature`, `totalLengthM`).
4. **Unused declarations commented out for our `noUnusedLocals`** (3 lines, each marked
   `// vendored: unused ... (noUnusedLocals)`): the `evaluateRollAeroFactor` import and the `const aero` local in
   `reset()` in `sim/f12026-car/VehiclePhysics.ts`, and the `DEG2RAD` constant in `sim/suspension-kinematics.ts`.
5. **Third-party rain-tyre data removed** (`sim/wet-tyres.ts`; see *Data provenance*):
   - `F1_RAIN_TYRE_PACK` (Cxjovich, CC BY-NC-SA 4.0): its two temperature curves, peak temperatures and wear ratio are
     replaced by neutral placeholders (a flat curve, 70 degC, ratio 1), and its doc comment's figures are left out.
     Only the F1 cars' intermediate and wet compounds use them (`deriveRainCompound(..., true)`, `f1RainTraits`).
   - `NUZZI_RAIN_TYRE_DESIGN` (Nuzzi, used with permission given to LibreCorsa): its water clearing, tread depths and
     thermal and mechanical ratios are replaced by neutral placeholders (the generic `WET_TYRE_TRAITS` clearing and
     tread, every ratio 1), and its doc comment's figures are left out. Only the LC25's intermediate and wet use it
     (`Lc25Config.ts` passes it to `deriveRainCompound`).

   The placeholders keep the rain compounds constructible. The game does not fit them as they are: `src/cars.ts`
   (`withGenericRainTyres`) replaces a car's two rain compounds, in its own copy of the config, by the ones
   `deriveRainCompound` builds from the medium without the pack or a design, as it builds the GT3's (the engine's
   generic rain-tyre traits and the medium's own temperature curve moved down to the rain tyre's window). Dry running
   never reads either table, so the slicks and every dry number are unchanged.

No other change was needed for our compiler flags (`strict`, `noUnusedLocals`, `noFallthroughCasesInSwitch`).
No code was trimmed: the files still hold code our cars do not reach (the 2026 energy rules' circuits, DRS zones,
damage, plank wear, track evolution, ...).

To update from upstream: copy the same files from a newer commit, re-apply the edits, and check the import closure
has not grown (`npm run typecheck` fails on any missing file; the type-only edges do not, so list the closure's
imports again).

## Data provenance

From their `CREDITS.md` and `THIRD_PARTY_NOTICES.md` and the files' own headers, at the vendored commit:

- `CREDITS.md` licenses all of their source code (`src/`, `scripts/`) under AGPL-3.0-or-later since 15 Nov 2026 (MIT
  before). Its per-asset table lists physics data with third-party terms ("used with permission") for cars not
  vendored here (Suzuki Liana, MTRacing 496R, the classic Nissans, BMW M1 Procar, VW Scirocco, Porsche 934, Chaparral
  2D, F1 2007), and the two rain-tyre entries below. It has no entry for the GT3's, the LC26's or the LC25's physics
  data; `THIRD_PARTY_NOTICES.md` covers software dependencies only.
- **Mercedes-AMG GT3**: `AmgGt3Config.ts` says its values are "calibrated to FIA GT3 homologation parameters and
  reference GT3 telemetry" ([spec], [est], [derived], [motec]: fit to "reference GT3 Evo MoTeC telemetry logs (Valencia,
  ~24 min)", [ref]: "a second GT3 reference data set", [bop]: an endurance balance of performance), and
  `suspension-kinematics.ts` has its geometry "from unpacked reference data"; the sources of those logs and data sets
  are not named in `CREDITS.md`. Upstream treats the file as its own code. `CREDITS.md` credits only the GT3's 3D
  model (CC BY-NC-SA 4.0) and sound bank, neither of which is vendored.
- **LC26**: `lc26-data.ts` says "Source: the LC26 car data package (see CREDITS.md)", with values tagged [mod] ("Direct
  extraction from mod data files"), [setup], [derived] and [assumed]; `F12026CarConfig.ts`'s default car is tagged
  [ref_<file>] from "the mod's tables". `CREDITS.md` has no entry naming an LC26 data package or mod (its LC26 entries
  are for sounds). Unchanged since the MIT copy.
- **LC25**: `Lc25Config.ts` cites the 2025 FIA regulations, FIA / Pirelli event notes, OpenF1 telemetry, the model's
  measured geometry, Mercedes-AMG F1's published power unit figures, [est] and [ref] ("the project's own 2025 reference
  set"): upstream's own work under its licence. Its [nuzzi] tag is the rain-tyre data below.
- **Third-party data removed from this copy** (edit 5):
  - "F1 rain-tyre temperature / wear curves" by **Cxjovich**, from the "2026 Pirelli Tire Pack" for Assetto Corsa,
    **CC BY-NC-SA 4.0 (used with permission; non-commercial, share-alike)**: `F1_RAIN_TYRE_PACK` (the pack's
    `FR_Temp_Comp_6/7.lut` curves and the wear ratio from `F/R_Wear_Comp_6/7.lut`).
  - "LC25 rain-tyre water-clearing / thermal ratios" by **Nuzzi**, from an F1 tyre pack with wet physics on OverTake,
    **used with permission** (given to LibreCorsa; no licence that extends to us): `NUZZI_RAIN_TYRE_DESIGN`.
- Nothing else in the closure is marked as a third party's data under terms that stop us redistributing it: the other
  "mod" and "reference" tags above are upstream's own unexplained sources, as they were in the MIT copy.
