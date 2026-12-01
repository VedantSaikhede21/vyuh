# R1 — Takram test report

Date: 2026-12-01. Step R1 of `docs/plans/realism-plan.md`. Throwaway route `/dev/takram`, not wired into the player.

Packages (pre-approved, §7; licences confirmed at install and recorded in `docs/assets.md`): `@takram/three-atmosphere` 0.19.1, `@takram/three-clouds` 0.7.6, `@takram/three-geospatial` 0.9.1 (all MIT), `postprocessing` 6.39.6 (Zlib), `@react-three/postprocessing` 3.2.2 (MIT).

**Measuring machine:** Lenovo 82K2, AMD Radeon integrated + NVIDIA RTX 3050 Laptop, plugged in. Chrome draws on the AMD even when WebGL asks for `'high-performance'`, so every run forces the NVIDIA with `--force_high_performance_gpu` (`apps/web/scripts/gpu.ts`) and prints the WebGL renderer string it actually used. Free memory at the start of the frame-time runs: **739 MB**. No other dev server or Playwright run was active.

---

## How the test is built

Each drei `<View>` renders **its own scene through its own `EffectComposer`** into its own half-float target, then a clip-space quad inside the View shows that target, tone-mapped — the same shape as the player's EO view today. With Takram on, the chain is `RenderPass → EffectPass(CloudsEffect, AerialPerspectiveEffect, HazeSky)`; with Takram off it is `RenderPass → EffectPass(pass-through)`, so both paths have the same cost structure and the comparison is fair.

Scene lighting uses Takram's **forward lighting** (`SunDirectionalLight` + `SkyLightProbe`), not its post-process lighting, so our existing materials keep working. `AerialPerspectiveEffect` runs with `sunLight: false, skyLight: false` (Takram's own rule when forward lighting is used).

Takram's air is set to **clear air**: `mieScattering` and `mieExtinction` = 1e-9 (an exact 0 divides by zero inside Bruneton's Mie extrapolation). Our haze chunk stays on every material. This is the first of the two options in the brief; the alternative (subtracting Takram's full extinction from 3.912/V) would not have helped — see Q3.

Textures: the four cloud textures ship inside `@takram/three-clouds`; the blue-noise `stbn.bin` is only on Takram's GitHub, so it is fetched once at a pinned commit. Both are copied to `apps/web/public/dev-takram/` (git-ignored):

```
cp apps/web/node_modules/@takram/three-clouds/assets/{local_weather.png,shape.bin,shape_detail.bin,turbulence.png} apps/web/public/dev-takram/
curl -L -o apps/web/public/dev-takram/stbn.bin https://media.githubusercontent.com/media/takram-design-engineering/three-geospatial/9627216cc50057994c98a2118f3c4a23765d43b9/packages/core/assets/stbn.bin
```

The precomputed atmosphere tables are **generated on the GPU at start-up** (`PrecomputedTexturesGenerator`), so nothing is downloaded for them; the package also ships them as ~34 MB of `.bin`/`.exr` if a build would rather fetch than generate.

Run it: `pnpm --filter @vyuh/web dev`, then
`node apps/web/scripts/takram-check.ts "s=S15&takram=1&q=high&main=eo&exp=4" out.jpg [--measure] [--frames] [--debug]`.

---

## The five answers

### Q1. Two views — **pass**

Each view gets its own composer, its own `CloudsEffect` (so its own cloud and shadow frame history) and its own `AerialPerspectiveEffect`, and both render in the same frame with no cross-talk: `e2e/reference/r1/off-vs-on-marker.jpg` shows the EO view full-screen and the tactical view as the inset, each with its own sky, and all four stills below have both views live.

Two things that would bite when wiring this into the player:

- `EffectComposer.setSize()` resizes the **shared renderer**, so a per-view composer must resize its own `inputBuffer`, `outputBuffer`, depth target and passes directly (`resizePipeline` here).
- `EffectComposer.dispose()` disposes `Pass.fullscreenGeometry`, which is a **static shared** geometry — disposing one view's composer reaches into the other's passes.

Cost: the cloud ray-march runs once per view per frame. In the player the EO view renders at sensor resolution (1280 × 720) and the tactical view at window size, so it is roughly 1.5× a single full-screen pass, which the frame times below already include.

### Q2. Our materials — **pass, with a caveat**

Terrain, buildings, trees and contacts render unchanged under `SunLight` + `SkyLight`; no material was rewritten and no `MeshBasicMaterial` conversion was needed (that is only required for Takram's post-process lighting path). The S05 stills show our tree instancing, building boxes and terrain albedo lit by Takram and sitting correctly under its clouds.

Caveat: the scene is now lit in Takram's radiance units, so the display needs an exposure — 4 looks right on S15 (2 is too dark, 8 washes out; `e2e/reference/r1/exposure-pick.jpg`). That is a one-line change, but it means the EO display curve and `EO_DAY_EXPOSURE` would have to be re-tuned for every scenario type, and the required exposure already varies between presets.

### Q3. Our haze law — **fail**

S15 at V = 6,000 m, EO camera, black 30 m boards at 5.4 / 5.9 / 6.1 km, linear luminance read back from the render target (`--measure`). "Contrast" is (background − board) / background; Koschmieder with our 3.912 constant is the target.

| Range | Koschmieder | Our look today | Takram, our haze on geometry only | Takram + our haze on the sky too |
|---|---|---|---|---|
| 5,400 m | 2.96 % | **2.89 %** | 5.28 % | 2.33 % |
| 5,900 m | 2.13 % | **2.07 %** | 4.41 % | 1.40 % |
| 6,100 m | 1.87 % | **1.84 %** | 5.12 % | 1.10 % |

Today's look matches the law within 3 % relative — the physical fog from atmosphere step 2 is doing exactly what decision 178 says.

With Takram and haze on geometry only, contrast is 1.8–2.7× too high **and not monotonic** (4.41 % at 5.9 km, 5.12 % at 6.1 km): the sky Takram draws is not the colour our fog fades into, and its inscatter is added after ours, so a target and its background are hazed by two different models. Adding a pass that applies our haze to Takram's sky as well restores a monotonic falloff but overshoots: 21 / 34 / 41 % below the law.

Subtracting Takram's full extinction instead of zeroing the aerosol would not fix this. The mismatch is in the **inscatter and sky colour**, not the extinction coefficient: Takram's molecular β is 1.29 × 10⁻⁵ /m against our 6.5 × 10⁻⁴ /m at V = 6 km, i.e. 2 % of the total.

Worse for a trainer, the fit is scene-dependent. Our air colour had to be calibrated against Takram's sky per scene — scale 0.34 on S15, 0.05–0.07 on S05 — so "the picture agrees with the sensor" would hold only where it has been calibrated.

### Q4. Contacts — **pass**

Contacts keep our contact-fog rule (decision 181: 0.5 transmittance floor to 0.9 V, fading to 0 at V) and it survives the Takram pass unchanged. The contact-material boards read 46.0–49.97 % contrast at 0.9 V where a plain ground board reads 2.3–5.3 %, and fall back to the ground value past V, in all three configurations:

| Range | Our look today | Takram, no sky haze | Takram + sky haze |
|---|---|---|---|
| 5,400 m (0.9 V) | 49.97 % | 46.59 % | 45.95 % |
| 5,900 m | 3.63 % | 10.65 % | 12.98 % |
| 6,100 m (past V) | 1.83 % | 6.22 % | 1.01 % |

Birds are visible as dark specks in the S15 EO still, so real contacts read against Takram's sky as designed.

### Q5. Sun agreement — **pass**

`apps/web/test/takram-sun.test.ts` compares Takram's `getSunDirectionECEF` (astronomy-engine) with sim-core's suncalc over 2026 — every 9th day, every 20 minutes, sun above −2° — on both real presets, in each preset's own ECEF frame.

**Worst angle 0.216°** (PUNJAB_PLAINS 1,518 samples, JK_MOUNTAIN 1,520 samples), against the 0.5° limit. Worst case 2026‑09‑19 13:00 UTC: sim az 272.41° el −1.07°, Takram az 272.30° el −1.26° — almost all of it elevation, near the horizon.

---

## Frame time, download size, ghosting

**Frame time.** 1920 × 1080, S15, both views rendered, frame-rate limit and vsync off, median of three 10 s windows after a 5 s warm-up.

| | Our look today | Takram High | Takram Ultra |
|---|---|---|---|
| **NVIDIA RTX 3050 Laptop** | 1.44 ms · 694 fps | **5.89 ms · 170 fps** | 29.6 ms · 34 fps |
| AMD Radeon integrated | 11.2 ms · 89 fps | 39.1 ms · 26 fps | not run |

High = `qualityPreset: 'medium'`, `resolutionScale: 0.5`, temporal upscaling on. Ultra = `'ultra'`, full resolution.

On the NVIDIA, High costs **+4.5 ms a frame** and is far inside the 33 ms floor; even untuned Ultra clears 30 fps. On the AMD integrated High misses the floor at 26 fps, which only matters for the promise that Plain stays usable there.

One warning in the numbers: High's p95 is **1.8 ms** while its mean is 5.89 ms. Most frames are very fast and roughly every twentieth costs ~80 ms — the cloud shadow-map / BSM update. That is a visible stutter, not a throughput problem, and it would need attention before Takram went into the player.

**Download size.** JS ~308 KB gzipped (Takram's three packages 154 KB as an upper bound including chunks a bundler would drop, `postprocessing` 154 KB), plus 3.8 MB of cloud textures (`shape.bin` 2 MB, `stbn.bin` 1 MB, `local_weather.png` 663 KB, `turbulence.png` 48 KB, `shape_detail.bin` 32 KB). The atmosphere tables add nothing to the download because they are generated on the GPU. For scale, the whole landing page is 178 KB of JS today (Phase 6F) and a terrain preset is a few MB — so the textures are ordinary, the JS is not trivial but is player-only and code-split.

**Ghosting.** No smearing or trailing on a moving contact at 6° field of view against clear haze (`e2e/reference/r1/` run `ghost`). Ghosting through sparse clouds — which Takram documents as a known limitation of its temporal upscaling — was not reproduced, because none of the S15 or S05 framings put a contact behind cloud; it stays an open risk.

---

## Stills

`apps/web/e2e/reference/r1/` — all Takram on, High, exposure 4, our haze over the sky:

| File | What it shows |
|---|---|
| `s15-tactical.jpg` | Punjab plains under scattered cumulus; cloud shadows on the fields |
| `s15-eo.jpg` | EO at 20°, birds as specks against haze; village boxes fading at range |
| `s05-tactical.jpg` | J&K ridges with volumetric cloud sitting in the valleys — the strongest result of the test |
| `s05-eo.jpg` | EO along a forested slope, cloud below the ridge line |
| `off-vs-on-marker.jpg` | Our look today vs Takram, same frame (magenta box = a render check) |
| `q3-probes-takram-sky-haze.jpg` | The Q3 probe boards as measured |
| `exposure-pick.jpg` | Exposure 2 / 4 / 8 |

The S15 tactical still also shows the cost of the sky-haze pass: the upper sky flattens to the haze colour where it should stay blue, because our layer model is applied along the whole ray including the zenith. Fixable, but another thing to tune per scene.

---

## Decision

The plan's rule: *question 1, 3 and 4 all pass → path A; question 1 fails but the rest pass → path B; question 3 or 4 fails → path C.*

**Q3 fails, so the rule gives path C: keep our sky and haze, and add clouds a different way** (a cloud dome with scrolling noise and a matching shadow texture).

That is also the right call on the merits, even though Takram's clouds look better than anything a dome will produce. The deciding point is rule 2 of the realism plan: the sensors decide what is visible and the picture must agree. Today the picture matches Koschmieder within 3 %; with Takram it is 21–41 % off after a per-scene calibration, and the calibration constant varies by a factor of 7 between S15 and S05. Accepting that means the trainer can mark a contact missed that the screen effectively did not show — the exact failure decision 181 was written to avoid.

**One option worth your decision before I start R2.** A variant of path B is available that the rule does not cover: Takram in the **tactical view only**, where the picture is a map and no contrast law is scored, while the EO view — the only view whose contrast must match the sim — keeps our sky and haze. That buys the good-looking sky and volumetric clouds on the main map at ~4.5 ms, with no risk to scoring. The cost is two different skies in one screen, which may look wrong where the EO inset sits over the map.

My recommendation: **path C**, and treat the tactical-only variant as an optional extra after R2's own sky work, not as the plan.

---

## If path C is confirmed

`/dev/takram`, `apps/web/public/dev-takram/`, `apps/web/test/takram-sun.test.ts` and the five packages come out again in one commit. Kept from this step either way: `apps/web/scripts/gpu.ts` (the NVIDIA flags, now used by the FPS spec and the reference-shot script) and the measured fact that our physical fog matches Koschmieder within 3 %.
