# Realism plan R0–R3: what was actually done

Audit made 2026-12-07, after the user raised the bar: **maximum realism, file size no
object, slow is fine, every minute detail gets attention.** Earlier steps were built
under a tighter brief (hold ≥ 30 fps, keep the download small, do not add
dependencies), so several plan items were skipped, substituted or deferred. This file
records which, so the redo list is explicit rather than remembered.

Checked against the code, not against the status notes.

## R0 — ground rules, reference shots, asset pipeline

| Plan item | State |
|---|---|
| Decision logged; `CLAUDE.md` and SPEC §16 Rendering written | **done** |
| Reference-shot script; "before" set of eight | **done** (`apps/web/e2e/reference/r0-before/`) |
| Asset pipeline: `gltf-transform optimize --compress meshopt --texture-compress ktx2` | **done**, proven on one model (`quad-small`) |
| Loaders in `apps/web/lib/assets/` (KTX2Loader, MeshoptDecoder) | **done** |
| `docs/assets.md` register, one row per asset | **done** |
| Uncapped frame rate for measuring | **done** (`apps/web/scripts/gpu.ts`) |
| Big files kept out of git history: Git LFS or Supabase Storage | **not done.** `docs/assets.md` recommends Git LFS + Vercel; no `.gitattributes` LFS filter exists and nothing is in LFS. Everything committed so far is small enough that it has not bitten, but R4 and R5 will change that. |
| **Three settings: Plain / High / Ultra** | **not done.** SPEC §16 describes them, but `lib/gpu-tier.ts` still has only the old automatic tiers HIGH / MEDIUM / LOW, which SPEC calls "Plain's automatic levels". There is no Plain/High/Ultra switch and no Ultra anywhere, so every "Ultra only" item below has nowhere to live. |

## R1 — Takram test

**Done in full**: five questions answered, report at `docs/plans/realism-r1-report.md`,
decision rule gave path C, packages removed, `scripts/gpu.ts` kept.

## R2 — sky, sun, clouds, shadows

| Plan item | State |
|---|---|
| Clouds driven by scenario weather, seeded, drifting on the wind | **done** (R2a, decision 193) |
| Cloud shadows on the ground | **done** |
| Stars at night | **done** before this plan |
| Sun and sky light colours into the scene lights | **done** in atmosphere step 3 (decision 183) |
| **Moon from real moon phase, moonlight** | **not done** |
| **Light shafts on Ultra** | **not done** (and no Ultra) |
| **Real-time shadows for near trees and buildings: cascaded shadow maps, 3–4 splits** | **not done.** There are no real-time shadows anywhere in the app — `castShadow` and `receiveShadow` appear nowhere. The only shadow is the baked terrain sun-mask, which is terrain-on-terrain only. Nothing a tree or a building stands on knows it is there. |
| Night: blue-shifted dim look | partial; village lights belong to R5 |

## R3 — ground detail

| Plan item | State |
|---|---|
| Blend rule: imagery gives hue, detail gives the rest, fading by size on screen | **done** (decision 195) |
| No visible tiling | **done** (IQ two-sample) |
| Field season tint | **done** (decision 196) |
| Display exposure | **done**, and it was the step's real finding (decision 194) |
| **Check `cover.png` against ESA WorldCover; rebuild if ours is coarser** | **declined.** Ours is four continuous channels (water, vegetation density, bare, snow) with no cropland-versus-grassland and no built-up or tree-cover class. The slope was used as a stand-in. WorldCover's 10 m classes are a real improvement and would also place R4's trees. **Redo.** |
| **Per-class detail materials from Poly Haven / ambientCG: colour, normal, roughness, 2K, KTX2** | **substituted.** Generated height-only greyscale channels instead, on the argument that at 0.1–2 m per pixel a millimetre-scale soil photograph is invisible grain. That argument holds for *grain*, but it does not cover **colour and roughness variation**, which a real material has and ours does not. **Redo as a layer on top of the generated structure, not instead of it.** |
| Terrain normals from the heightmap at full resolution | **done**, but see the gap below |
| **Physically based terrain material** | **deferred by me to R6.** Under this brief it should be now: it is what makes low sun, wet ground and any material with a roughness read correctly. **Redo.** |

## A gap neither the plan nor the work has named

**The terrain geometry is 512 samples across 14 km — one height every 27 m.** Every
landform smaller than about 55 m across is simply not in the mesh, at any graphics
setting. The DEM behind it (Copernicus GLO-30) is 30 m, so this is the data's ceiling,
not a loading shortcut, and no amount of texture work puts a gully or a bund back into
the silhouette. Worth its own decision: either accept it, or synthesise sub-DEM relief
the way flight simulators do, driven by the land cover and the imagery.

## Redo list, in dependency order

1. **Land cover from ESA WorldCover** — feeds both ground materials and tree species.
2. **Physically based terrain material + real per-class materials** over the generated
   metre-scale structure.
3. **Trees from real models** (R4), which is what the user asked for.
4. **Real-time cascaded shadows**, so trees and houses stop floating.
5. **Plain / High / Ultra**, so the heavy options have somewhere to live.
6. **Moon, moonlight, light shafts.**
7. **Sub-DEM relief**, as a decision.
