# Realism R4 (trees) — handoff

Written for: the next Claude Code session on VYUH, starting cold.

Everything below is on `main` and pushed. Read `docs/plans/realism-plan.md` for
the whole R0–R9 direction; this file is only the state of R4 and the traps found
on the way.

---

## 1. Where the work stands

The governing brief, still in force, from the user:

> Find and take the models that you need. We just have to make it realism as much
> as possible, even if it is slow process. Don't worry about how big the file
> gets. Every minute detail will get a lot of attention, and see if the previous
> realism check also had the same steps done. If not, we will just redo them also.

Standing instructions that go with it:

- **All UI work is parked** until the realism plan is complete — the landing-page
  artifact and the front-end rebuild both wait.
- **Ask the user before any real decision**, and explain it in plain words they
  can read once. They answered the R4b occlusion question this way (§4).

| Step | State |
|---|---|
| R0 asset pipeline, graphics tiers, before-stills | done |
| R1 Takram test, path C chosen | done |
| R2a clouds and cloud shadows | done |
| R2b shadow maps, light shafts, the night half | **open** |
| R3a display exposure, generated ground detail | done |
| R3b field season tint | done |
| R4a tree models and placement | done |
| R4b tree rendering | **done 2026-12-09, this file** |
| R5 houses onward | not started |

R4b commits, in order: `d03bcf9` the renderer, `d01970d` cleared ground and the
zoom fix, `0b69c06` forest density and draw distance. Decisions **204, 205, 206**
in `docs/decisions.md`.

---

## 2. How the trees work now

**Build time.** `node scripts/trees/build.mjs` runs EZ-Tree (MIT) headless and
writes nine species × three variants, two detail levels each, as geometry-only
GLBs. `scripts/trees/species.mjs` is the single source for species and their
per-preset weights; it also writes `scripts/terrain/species.json` so the Python
side cannot drift. The build passes `--keep-attributes` and `--no-join` to
`scripts/assets/optimize.mjs` — **both matter**, see §5.

**Placement.** `scripts/terrain/place_trees.py`, run through
`build_display.py --name <PRESET> --trees --no-imagery --no-worldcover`. Niches
are derived from data the presets already hold (land-cover tree class and
elevation bands in J&K; field boundaries, canal banks and building rings in
Punjab and the town). Output is `vegetation.bin`, 6 bytes a tree, record layout 2,
flagged by `meta.vegetationVersion`.

**Runtime**, all under `apps/web/lib/trees/` plus one component:

| File | What it is |
|---|---|
| `tree-field.ts` | Pure: decodes `vegetation.bin`, the clearing rule, and the detail-distance maths. Unit-tested in `apps/web/test/trees.test.ts` (20 tests). |
| `tree-geometry.ts` | Turns a loaded GLB into instancing geometry: dequantise, bake the node transform, merge bark+leaf into one geometry with two draw groups, build the far proxy. |
| `tree-shader.ts` | Wind sway and leaf translucency injected into the stock materials. |
| `tree-models.ts` | Species index, material creation, imperative GLB loading. |
| `instanced-mesh.ts` | **Import `InstancedMesh2` from here, never from the package.** Repairs a library bug, §5. |
| `components/sim/vegetation-mesh.tsx` | Builds the meshes and adds them to the scene. Mounted in three places: `components/sim/tactical-view.tsx`, `components/hud/eo-view.tsx` (portal into the EO scene), `components/scene/mission-scene.tsx`. |

One `InstancedMesh2` per species **and** variant — twelve on Punjab, eighteen on
J&K — each with four levels: full mesh, reduced mesh, a few-dozen-triangle proxy,
and one zero-area triangle standing in for "beyond the draw distance" (the library
has no other way to say that). A BVH built once over the static instances does
per-instance frustum culling.

**Thresholds are not fixed metres.** They come from how tall the tree would be on
screen *in the camera that is drawing it*: the reduced mesh below ~150 px, the
proxy below ~34 px, clamped to `TREE_LOD1_RANGE_M` and `TREE_PROXY_RANGE_M`.
Whichever level renders first in a frame refreshes them, because only three.js
knows the camera and the size of the target being drawn into.

**Display only.** The sim's line of sight reads the heightmap and the building
footprints and never a tree (`packages/sim-core/src/world.ts`). Nothing in R4 can
move a detection, a track or a score.

**Dev switches** (`apps/web/lib/sim/atmosphere-switch.ts`, same family as
`?atmos=0`, `?clouds=0`, `?gdbg=N`):

- `?trees=0` — the identical build with no trees, for a straight A/B.
- `?trees=dbg` — logs the mesh list and puts the objects on `window.__trees`.
- `?treelod=0|1|2` — pin every tree to one level, to judge that level alone.

---

## 3. Numbers as measured

Dev server, 1920×1080, **NVIDIA RTX 3050 forced** (`apps/web/scripts/gpu.ts` —
Chrome draws on the AMD integrated GPU otherwise, and every FPS number in this
repo older than 2026-12-01 was on the AMD). Map view and EO inset together.

| Case | fps |
|---|---|
| S15 Punjab, trees off | 323 |
| S15 Punjab, map view | 74 |
| S15 camera on the village at ×5 | 79 |
| S05 J&K, map view | 65 |
| S05 camera up the slope | 47 |

The floor is 30 fps at 1920×1080 on High. **A production build and a real FPS run
are still owed** — method in `CLAUDE.md` §14.

Tree counts after R4b: JK_MOUNTAIN 263,842 (was 101,917), PUNJAB_PLAINS 124,369,
URBAN_GENERIC 50,238. Presets 4.6 / 4.6 / 6.0 MB against the 10 MB budget. Only
J&K's `vegetation.bin` and `displayHash` changed — Punjab and the town are
byte-identical, because neither uses the forest niches.

Reference stills: `apps/web/e2e/reference/r4-trees/` (eight shots + `shots.json`).
Render them with `pnpm --filter @vyuh/web render:reference r4-trees [01 03 …]`
while the dev server runs.

---

## 4. The one decision the user made here

**Trees were blocking the EO camera while the sim said the target was clear.** The
EO/IR head sits 8 m up and the trees are 20–30 m, so on the flat presets the
camera stood *inside* a canopy: a branch crossed the frame at ×20 zoom and a
village at 2 km was a wall of leaves. The sim's sensor model reads the heightmap
and the buildings and never a tree, so it reported the contact clear. The realism
plan's own last Do bullet says to **report** such a mismatch rather than fix it in
the sim.

Four options were put to the user: clear the ground around the post, trees on the
map only, leave it, or teach the sim about trees (new `SIM_VERSION`, re-record the
42 demo logs, API fixtures and e2e baselines). **They chose: clear the ground
around the post.**

Implemented as no trees within 400 m of a sensor, thinning back to full density by
900 m. The ramp is the point — a hard edge draws a circle on the map, a thinning
one reads as the larger open fields a post would sit in. Sensors only, **not** the
defended assets: the camera stands at the sensor, and clearing around the asset
stripped the village's tree ring for no gain. Survival is a hash of each tree's
own position, so replays, stills and e2e baselines repeat exactly.

Teaching the sim about trees remains available as a later step if the user ever
wants it. It is a big one.

---

## 5. Traps — all of these cost real time

**The instancing library rewrites three.js's shader chunks globally**, for every
material in the app. One rewrite replaces `gl_InstanceID` with its own
`instanceIndex` in `morphinstance_vertex`, which broke **every plain
`InstancedMesh` with morph targets** — the birds' wingbeat and the rotor discs
stopped compiling and drew nothing, with only a shader-compile error in the
console. The library's own source carries a `// TODO FIX don't override like this`
on that line. `apps/web/lib/trees/instanced-mesh.ts` restores both forms behind
`#ifdef USE_INSTANCING_INDIRECT`. **Always import `InstancedMesh2` from there.**

**`useMemo` + effect cleanup is wrong for objects that own GPU resources.** The
meshes were created in a `useMemo` and disposed in an effect's cleanup. React's
development double-mount runs the cleanup *without* re-running the memo, so the
scene held disposed, detached meshes: nothing drew at all, while the frame still
paid ~2 billion vertices for it. They are created in the effect now and added to
the scene by hand, which also gives the EO view's portal its own copy.

**The EO camera zooms with `camera.zoom`, not `camera.fov`.** `fov` stays at the
sensor's widest. Any code that reasons about the field of view actually being
drawn must divide. This put a village at 2 km on the crudest proxy.

**`gltf-transform optimize` welds detail levels together.** Its `join` step merges
every primitive sharing a material across nodes, so a GLB holding `bark_lod0`,
`leaf_lod0`, `bark_lod1`, `leaf_lod1` comes out as one mesh with both levels drawn
at once. Hence `--no-join`. Its `prune-attributes` also strips the UVs of a GLB
nothing samples yet, which makes the foliage vanish — hence `--keep-attributes`.

**FPS measured before ~30 s on the dev server is meaningless.** Terrain tiles,
normals and shaders are still streaming; a profile at 6 s shows 57 % of CPU in
`getProgramInfoLog` whether trees are on or off. The first "trees cost 12 fps"
reading was entirely startup noise; the honest number was 77.

**Never `git add -A docs` or `git add docs`.** It sweeps in another session's
untracked `docs/mockups/` and `docs/plans/frontend-rebuild-*`. Stage named paths.
`docs/mockups/` also breaks `pnpm lint` (undeclared `document` in its loose JS);
move it to a temp folder, lint, move it back.

---

## 6. What is owed

**Of R4 itself:**

- The **octahedral impostor** as the farthest level. No WebGL-capable package
  exists — `three-impostor`, `@drawcall/lod` and `@margoengine/lod` are all
  WebGPU-only and `agargaro/octahedral-impostor` is not on npm — so this is ours
  to write. It would let the draw distance go further for less.
- **Tree shadows.** They wait on R2b's cascaded shadow maps; nothing in the scene
  casts a real shadow today, so trees are consistent with buildings for now.

**Carried from earlier steps, still not done:**

- **API pytest** — needs Docker Desktop, which needs ~3 GB free. The machine had
  0.7 GB of 7.4 GB free at the end of this session.
- **`pnpm e2e`** — visual baselines have now moved for four separate reasons
  (clear-day weather, clouds, the exposure change, and trees). Expect to accept a
  lot of new baselines, and review them rather than rubber-stamping.
- **Production FPS run** — method in `CLAUDE.md` §14 under "Next
  (training-experience work)": a `git worktree`, `next build`, `next start -p
  3100`, add that origin to the API's `CORS_ORIGINS`, then `e2e:fps`.
- **Git LFS** for the big assets, per `docs/assets.md`.
- `public/renders` stills are stale.
- A `cross-spawn` dev-only audit finding.

**Next realism steps, in plan order:** R2b (cascaded shadow maps, light shafts on
Ultra, moon phase and moonlight), then R5 houses, then R6 wet ground and the PBR
terrain material.

---

## 7. Running it

```
pnpm dev                      # web :3000 and api :8000 together
pnpm --filter @vyuh/web dev   # web only — enough for every /dev/* route
```

The API needs Postgres in Docker; without it the `/dev/*` routes and the landing
page still work, and they are what the realism work is judged on.

Useful URLs on the dev server:

| | |
|---|---|
| Punjab, map + camera inset | `/dev/hero?s=S15&t=70&defend=0` |
| Camera on the village at ×5 | `/dev/hero?s=S15&t=70&defend=0&aim=165,-0.4&fov=6&main=camera` |
| J&K map view | `/dev/hero?s=S05&t=70` |
| Camera up the forested slope | `/dev/hero?s=S05&t=70&aim=95,5&fov=30&main=camera` |
| Town at dusk | `/dev/hero?s=S06&t=70&hour=17:20` |
| The nine species side by side | `/dev/trees` |

Hero-route switches: `pause=1` freeze, `t=` seconds in, `main=camera`, `aim=az,el`,
`fov=`, `ir=1`, `hour=HH:MM`, `date=`, plus the realism switches in §2 and
`?atmos=0`, `?clouds=0`, `?mats=0`, `?tm=`.

Checks to run before calling tree work done:

```
cd apps/web && npx vitest run test/trees.test.ts     # 20
pnpm test                                            # shared 48, sim-core 389, web 371 (+3 skipped)
cd scripts/terrain && .venv/Scripts/python -m pytest tests -q   # 54
pnpm lint                                            # move docs/mockups aside first
pnpm --filter @vyuh/web render:reference r4-trees
```
