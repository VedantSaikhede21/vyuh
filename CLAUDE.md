# CLAUDE.md — VYUH: AI-Enabled Drone & Counter-Drone Threat Simulation Trainer

> Working name "VYUH" — rename freely. SIH 2026, Problem Statement **26247**, Ministry of Defence (Defence Services Staff College), theme Robotics & Drones, category Software.
> This file is loaded every session. It holds the rules, architecture and conventions. The full detailed spec lives in **`docs/SPEC.md`** — read the relevant section before working on any feature.

---

## 1. What we are building (one paragraph)

A browser-based 3D simulator that trains military personnel to **detect, track, identify, decide and respond** to drone and drone-swarm threats under realistic conditions (real terrain elevation, real sun position and weather, degraded sensors, birds and civilian/friendly drones as false contacts). Scenarios are **scripted or procedurally generated from a seed** with adjustable difficulty, so trainees cannot memorise them. Every trainee action is logged as an event, **scored on the server with an editable decision tree**, and shown in an **After-Action Review (AAR) dashboard** for individuals and units. An AI layer adds adaptive difficulty, LLM-written debriefs, text-to-scenario authoring, and a deliberately imperfect AI-assist panel that measures over-trust. Must run on ordinary unit-level PCs with no special hardware; VR (WebXR) is an optional final add-on.

### PS requirements → where they are met
| PS requirement | Our feature |
|---|---|
| Recognise, classify, respond to drone/swarm threats | Kill-chain gameplay loop (Detect → Track → Identify → Decide → Respond → Assess) |
| Day/night, degraded sensors, urban/rural, single & swarm | Real-DEM terrain presets, suncalc lighting, weather, sensor degradation, boids swarms |
| Desktop or VR-capable, scripted + procedural scenarios | Next.js + React Three Fiber (WebXR later); scenario JSON from scripts or seeded generator |
| Decision-tree scoring on detection time, classification, engagement | Server-side scoring engine with JSON decision tree |
| AAR dashboard, individual/unit performance over sessions | AAR replay + trends + unit view |
| Adjustable difficulty, randomisation against rote learning | Difficulty params + seed randomisation + Elo-based adaptive difficulty |
| Usable at unit level with minimal hardware | Runs in a browser on integrated graphics; offline Docker build |

### What wins (keep this in mind for every decision)
1. The core loop works flawlessly end-to-end in the demo.
2. Realism that an Army officer recognises (identification ambiguity, line-of-sight, night, silent drones, ROE) — **plausible and cited**, not precise.
3. AAR that proves learning happens.
4. Self-explanatory hosted demo (guest mode + guided tour) — judges may only get a link.

---

## 2. Golden rules for Claude Code

1. **Investigate before acting.** Read the relevant code and `docs/SPEC.md` section first. For any new feature or multi-file change, produce a plan (files to touch, approach, risks) and wait for approval before editing.
2. **Iterate, don't rewrite.** Small, focused diffs. Never rewrite a working module wholesale unless asked.
3. **Explain decisions in plain language** — one or two sentences on *why*, especially for tech choices and trade-offs.
4. **Shared schemas are the single source of truth.** All scenario, event, score and API shapes are defined in `packages/shared` (zod) and generated for Python. Never hand-write a duplicate type in `apps/api` or `apps/web`.
5. **Determinism is sacred.** The simulation must give identical results for the same scenario JSON + seed. No `Math.random()`, no `Date.now()` inside `packages/sim-core` — use the seeded RNG and sim clock.
6. **Sim logic stays pure.** `packages/sim-core` has no React, no Three.js, no DOM. Rendering reads sim state; it never mutates it.
7. **Scoring happens on the server.** The client sends events; the API computes scores. Never trust a client-computed score.
8. **No real military system specs, no classified data, no real bases as targets.** Use public commercial-drone specs and textbook physics, label everything "representative", and record every source in `docs/realism-sources.md`.
9. **Engagement responses stay abstract** (monitor / report / EW jam / EW spoof / intercept) with simple effectiveness rules. This is a decision-making trainer, not a weapons simulator.
10. **Ask before adding a dependency.** State what it does and why the existing stack can't do it. Exception: the rendering packages listed in `docs/plans/realism-plan.md` §7 are pre-approved; confirm each licence at install and record it in `docs/assets.md`.
11. **Keep tests green.** Run lint + tests for the packages you touched before saying a task is done. Add tests for every scoring rule and generator change.
12. **Update §14 "Current status"** of this file at the end of every phase or significant feature.
13. **Never silently diverge from the spec.** If the spec looks wrong or a better approach exists, say so, propose the change, and after approval update `docs/SPEC.md` and log it in `docs/decisions.md`.
14. **No unrequested scope.** No extra features or refactors beyond the task; park ideas under "Open ideas" in §14.
15. **UX is a requirement, not polish.** Read `docs/DESIGN.md` before any UI work, follow it exactly, and pass its §13 checklist. No generic AI-looking UI (gradients, glassmorphism, glow, emoji icons, card walls, marketing copy, unstyled shadcn defaults).

---

## 3. Tech stack

| Layer | Choice | Notes |
|---|---|---|
| Monorepo | pnpm workspaces | `apps/*`, `packages/*` |
| Frontend | Next.js (latest stable, App Router), TypeScript strict | |
| 3D | React Three Fiber + drei, Three.js | Instanced meshes for drones/birds |
| UI | Tailwind + shadcn/ui | Tactical console look per `docs/DESIGN.md`, dark default. **No glassmorphism.** |
| Client state | zustand | One store for HUD/UI; sim state owned by sim-core |
| Schemas | zod → JSON Schema → Pydantic (datamodel-code-generator) | `pnpm gen:schemas` |
| Sim core | Pure TypeScript package, vitest | Fixed 20 Hz tick |
| Charts | Recharts | AAR dashboard |
| Backend | FastAPI, Python 3.12, uv, Pydantic v2 | |
| DB | PostgreSQL (Supabase hosted; local Postgres in Docker) | SQLAlchemy 2 + Alembic |
| Auth | Supabase Auth (JWT verified in FastAPI); `AUTH_MODE=local` fallback for offline | Roles: trainee, instructor, admin |
| AI | Gemini Flash via OpenRouter (env-configurable model) | Structured JSON output, validated with Pydantic |
| Realism tooling | Python: rasterio, numpy, scipy, osmnx (offline scripts); JS: suncalc | Open-Meteo for weather (cached fallback) |
| Testing | vitest (TS), pytest (Py), Playwright (E2E) | |
| Lint/format | ESLint + Prettier (TS), ruff (Py) | |
| Deploy | Vercel (web), Render/Railway (api), Supabase (db/auth), Docker Compose (offline) | |

---

## 4. Repository structure

```
/
├─ CLAUDE.md
├─ docs/
│  ├─ SPEC.md                 # full detailed spec — read before each feature
│  ├─ DESIGN.md               # UX & visual design guide — binding for all UI work
│  ├─ realism-sources.md      # every data source / model / incident inspiration, cited
│  ├─ decisions.md            # short ADR log: date, decision, why
│  └─ plans/                  # approved per-phase / per-part plans
├─ apps/
│  ├─ web/                    # Next.js
│  │  ├─ app/
│  │  │  ├─ (public)/         # landing, login, guest demo, guided tour
│  │  │  ├─ train/            # scenario select, sim player, result screen
│  │  │  ├─ aar/              # session replay, trends
│  │  │  ├─ instructor/       # unit dashboard, scenario builder, assignments
│  │  │  └─ admin/
│  │  ├─ components/
│  │  │  ├─ sim/              # R3F scene: Terrain, Contacts, Sky, Weather, Camera rigs
│  │  │  ├─ hud/              # RadarScope, EoIrView, RfPanel, Spectrogram, ContactList, ActionBar, ReportForm, AiAssist
│  │  │  ├─ aar/              # Timeline, KillChainBreakdown, TrendCharts
│  │  │  └─ ui/               # shadcn components
│  │  ├─ lib/                 # api client, auth, event batcher, hooks
│  │  └─ public/
│  │     ├─ terrain/<preset>/ # heightmap.png, meta.json, buildings.geojson, textures
│  │     ├─ models/           # low-poly glTF (licence noted in docs/realism-sources.md)
│  │     └─ signatures/       # spectrogram templates
│  └─ api/                    # FastAPI
│     ├─ app/
│     │  ├─ main.py
│     │  ├─ core/             # config, db, auth, logging
│     │  ├─ models/           # SQLAlchemy ORM
│     │  ├─ schemas/          # GENERATED Pydantic models (do not edit) + thin wrappers
│     │  ├─ routers/          # auth, scenarios, sessions, aar, ai, units, threats
│     │  ├─ services/
│     │  │  ├─ generator/     # procedural scenario generator
│     │  │  ├─ scoring/       # decision-tree engine + trees/*.json
│     │  │  ├─ analytics/     # AAR aggregates, Elo
│     │  │  └─ ai/            # LLM client, prompts, debrief, text_to_scenario
│     │  └─ seed/             # threat library, scripted scenarios, demo users
│     ├─ alembic/
│     └─ tests/
├─ packages/
│  ├─ shared/                 # zod schemas + enums + constants; exports JSON Schema
│  └─ sim-core/               # deterministic sim: rng, clock, entities, behaviours, sensors, LOS, events
├─ scripts/
│  ├─ terrain/                # build_preset.py (DEM + OSM → heightmap + meta + buildings)
│  └─ signatures/             # gen_spectrograms.py
├─ docker-compose.yml         # offline: postgres + api + web
└─ .github/workflows/ci.yml   # lint + test on PR
```

---

## 5. Architecture (summary — details in SPEC §3)

```
Browser (Next.js)
 ├─ sim-core (20 Hz deterministic tick)  ← scenario JSON (from API)
 │    ├─ contacts: kinematics, behaviours, boids swarms
 │    ├─ sensors: radar / EO-IR / RF / micro-Doppler models + LOS on heightmap
 │    └─ emits SimEvents ─┐
 ├─ R3F renderer (reads sim state, interpolates at 60 fps)
 ├─ HUD (trainee actions → TraineeEvents) ─┤
 └─ Event batcher ─────────────────────────┴─► POST /sessions/{id}/events (every 2 s + on end)

FastAPI
 ├─ generator  → scenario JSON (seeded, difficulty-scaled) → DB
 ├─ scoring    → on session complete: ground truth + event log → decision tree → score breakdown
 ├─ analytics  → AAR aggregates, trends, unit stats, Elo update
 └─ ai         → debrief text, text→scenario, (AI-assist confidence model is client-side, params from scenario)
PostgreSQL ← all of the above
```

**Key data flows**
1. Start session: client requests scenario (scripted id, or generate with difficulty/seed) → API stores scenario + creates session → client loads scenario JSON and terrain preset → sim starts.
2. During session: sim-core and HUD append events to an in-memory log; batcher flushes to API. Client never scores.
3. End session: client posts `complete` → API validates event log (plausibility checks), scores with decision tree, updates Elo, stores score → client shows result screen → optional LLM debrief.
4. AAR: replay = scenario JSON + event log re-run in sim-core (deterministic) with a timeline scrubber.

---

## 6. Conventions

- **Units:** SI everywhere internally — metres, seconds, m/s, degrees only at UI boundaries. Sim time is **ms since session start** (integer).
- **Coordinates:** local ENU metres relative to terrain preset origin. In Three.js: `x = east`, `y = up`, `z = -north` (handled in one helper — `packages/sim-core/src/coords.ts`).
- **IDs:** UUIDv4 strings for DB rows; contact ids inside a scenario are short strings (`c01`, `c02`…).
- **Enums** live only in `packages/shared/src/enums.ts` (UPPER_SNAKE values).
- **TS:** strict mode, no `any`, named exports, functional components, hooks prefixed `use`.
- **Python:** type hints everywhere, ruff clean, routers thin → logic in `services/`.
- **API:** REST, JSON, `/api/v1` prefix, errors as `{error: {code, message}}`.
- **Env:** `.env.example` in each app is the contract; never commit secrets.
- **Commits:** conventional commits (`feat(sim): add radar clutter model`).
- **Decisions:** any non-obvious choice → one entry in `docs/decisions.md`.

---

## 7. Commands (fill in as Phase 0 creates them)

```
pnpm install
pnpm dev                 # web + api concurrently
pnpm gen:schemas         # zod → JSON Schema → Pydantic
pnpm seed                # demo data; ENV=dev re-seeds at API startup when seed files change
pnpm seed:reset-demo     # list non-demo sessions on @demo accounts; --yes deletes them
node packages/sim-core/scripts/export-demo-sessions.ts   # re-record the 42 demo logs after a sim change
pnpm test                # vitest: packages + apps/web unit tests
pnpm lint
cd apps/api && uv run pytest
cd apps/api && uv run alembic upgrade head
pnpm e2e                 # Playwright
pnpm --filter @vyuh/web gen:tokens     # lib/theme/tokens.ts → app/tokens.generated.css (CI checks it)
pnpm --filter @vyuh/web render:stills  # stills of every library scenario into public/renders (dev server running)
cd scripts/terrain && .venv/Scripts/python build_display.py --name JK_MOUNTAIN --season 08-10 --trees  # display-only terrain files
cd scripts/fonts && uv run python subset.py   # subset woff2 into apps/web/app/fonts
node scripts/models/build.mjs [id…]   # raw Sketchfab downloads in scripts/models/raw → apps/web/public/models/*.glb (gltf-transform via npx)
pnpm study:enrol N       # user-study participants P001…
pnpm sweep:generator     # generate 50 scenarios per difficulty + sim-core validator (≤ 2 % fail)
cd scripts/signatures && uv run python gen_spectrograms.py   # micro-Doppler templates → apps/web/public/signatures
pnpm --filter @vyuh/sim-core validate <file|dir> [--max-fail-pct N] [--json]
docker compose up --build   # offline full stack (Docker needs ≥ 3 GB; `up -d postgres` for development)
```

---

## 8. Phases (summary — full tasks and done-criteria in SPEC §12)

| # | Phase | Outcome |
|---|---|---|
| 0 | Foundations | Monorepo, shared schemas + codegen, API skeleton, DB + migrations, auth, CI |
| 1 | MVP loop | One terrain, one drone type, radar + camera view, detect/classify/respond, events, server score, result screen |
| 2 | Realism core | Real-DEM preset, line-of-sight, suncalc day/night + thermal, sensor models, false contacts, threat library |
| 3 | Generator & scenarios | Seeded generator, behaviour profiles, boids swarms, ROE zones, weather, scripted scenario library |
| 4 | AAR & instructor | Replay, kill-chain breakdown, trends, unit dashboard, assignments |
| 5 | AI layer | Elo adaptive difficulty, LLM debrief, text→scenario, AI-assist + over-trust metric, spectrogram view |
| 6 | Polish & deploy | Perf, guest demo + guided tour, deploy, offline Docker, WebXR (optional), user study, sources doc |

**Rule:** do not start a phase until the previous phase's done-criteria pass.

---

## 9. How a Claude Code session should run

1. **Orient:** read this file, then only the SPEC sections the task needs (see §13 index). Inspect the existing code in the affected folders before proposing anything.
2. **Plan** (required for anything touching more than one file): files to create/change, approach, tests to add, risks, any new dependency with a one-line reason. Wait for explicit approval.
3. **Build in small steps.** After each step, run lint + tests for the touched package. Fix failures before moving on.
4. **When unsure, ask** — don't guess requirements. One focused question beats a wrong implementation.
5. **Close out:** plain-language summary (what changed, how to verify it, follow-ups), update §14 if status changed, add decisions to `docs/decisions.md`.
6. **End of a phase:** check every done-criterion in SPEC §12 with evidence (test name or command output), list tech debt, and stop — do not start the next phase without approval.

---

## 10. Definition of done (every task)

- [ ] Behaviour matches the SPEC section (or the approved divergence is logged).
- [ ] Types come from `packages/shared`; `pnpm gen:schemas` produces no diff.
- [ ] Tests added/updated; `pnpm lint`, `pnpm test`, `uv run pytest` pass.
- [ ] sim-core still deterministic (determinism test passes).
- [ ] No secrets, no real military data, no new unapproved dependency.
- [ ] UI works at 1366×768, if UI was touched. If 3D was touched: ≥ 30 fps at 1920×1080 on the High setting on the dev machine (NVIDIA RTX 3050, plugged in), and the Plain setting no slower than before (SPEC §16 Rendering).
- [ ] Everything still works with `LLM_ENABLED=false`, if AI code was touched.
- [ ] UI work passes `docs/DESIGN.md` §13 with screenshots at 1366×768 and 1920×1080 reviewed.
- [ ] Short plain-language summary given.

---

## 11. Environment variables (`.env.example` is the contract)

**apps/web**
| Var | Purpose |
|---|---|
| `NEXT_PUBLIC_API_URL` | FastAPI base URL incl. `/api/v1` |
| `NEXT_PUBLIC_AUTH_MODE` | `supabase` or `local` |
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Supabase Auth (client-side login only) |
| `NEXT_PUBLIC_GUEST_MODE` | `true` shows "Try demo" |

**apps/api**
| Var | Purpose |
|---|---|
| `ENV` | `dev` / `prod` / `offline` |
| `DATABASE_URL` | Postgres connection string |
| `AUTH_MODE` | `supabase` (JWKS verify) or `local` (HS256 with `LOCAL_JWT_SECRET`) |
| `SUPABASE_URL`, `SUPABASE_JWKS_URL`, `SUPABASE_JWT_AUDIENCE` | JWT verification |
| `LOCAL_JWT_SECRET` | Offline auth only |
| `CORS_ORIGINS` | Comma-separated web origins |
| `LLM_ENABLED` | `false` disables all LLM calls (templates used) |
| `LLM_PROVIDER`, `LLM_MODEL`, `LLM_API_KEY` | LLM config: `openrouter` / `google` / `openai` picks the provider-specific request fields (decision 138); `OPENROUTER_API_KEY` is the older key name, still read |
| `LLM_BASE_URL` | OpenAI-compatible chat API root (default OpenRouter; a local server works offline) |
| `LLM_TIMEOUT_S`, `LLM_RATE_LIMIT_PER_MIN` | LLM safety limits |
| `OPEN_METEO_ENABLED` | Live weather toggle (cached; off in offline) |
| `GUEST_MODE_ENABLED`, `GUEST_TTL_HOURS` | Demo guests and cleanup window |
| `LOG_LEVEL` | `INFO` default |
| `GENERATE_RATE_LIMIT_PER_MIN` | `POST /scenarios/generate` calls per user per minute (default 10) |
| `TERRAIN_DIR` | Terrain presets for the generator (default: repo `apps/web/public/terrain`; Docker image `/app/terrain`) |

---

## 12. Files, git & ownership rules

- **Generated — never hand-edit:** `apps/api/app/schemas/generated/` (every file starts with a `GENERATED FILE — DO NOT EDIT` header) `packages/shared/schema/vyuh.schema.json` and `apps/api/app/seed/generated/class_profiles.json` (from `CLASS_PROFILES`) and `record_v1.json` (from `RECORD_V1`). Change zod in `packages/shared`, then `pnpm gen:schemas` (zod → JSON Schema via `packages/shared/scripts/export-jsonschema.ts` → Pydantic via `apps/api/scripts/gen_pydantic.py`, pinned datamodel-code-generator, no timestamp). CI fails if regenerating produces a diff. Cross-field rules (`superRefine` in zod) are not in JSON Schema and must be re-checked in Python services.
- **Migrations:** a merged Alembic migration is never edited; add a new one.
- **Scoring trees:** a tree version that has scored sessions is immutable; changes create `default_v2` etc. Scores store `tree_version`.
- **Scenario schema:** bump `schema_version` on breaking changes and keep a loader that upgrades old scenario JSON.
- **Raw data:** `scripts/terrain/raw/` is git-ignored. Built presets in `apps/web/public/terrain/` are committed. No size limit on terrain or rendering assets: big files load in stages and are kept out of git history as `docs/assets.md` says.
- **Never commit:** `.env*` (except `.env.example`), API keys, raw DEM tiles, user data.
- **Branches (solo, decision 153):** commit straight to `main`; push to `origin/main` after each completed group of commits (at minimum after every progress-file update); CI must stay green — fix a red run before continuing. Never squash: every commit lands on `main` individually.
- **Team reality:** one developer builds VYUH; the stream split in SPEC §18 describes ownership areas, not separate people.
- **Ownership:** `packages/shared` has one owner (stream C, SPEC §18). Schema PRs merge first; dependent PRs rebase after.
- **Parallel sessions:** each teammate's Claude Code session stays inside its stream's folders unless the task says otherwise.

---

## 13. SPEC index — where to look

| Working on… | Read |
|---|---|
| Overall scope / priorities | §1, §2 |
| Client sim loop, trust boundary, determinism | §3 |
| Any schema, event, report, scenario JSON | §4 |
| sim-core internals | §5 |
| Radar / EO-IR / RF / spectrogram | §6 |
| Threats, behaviours, difficulty, scripted scenarios | §7 |
| Responses, ROE | §8 |
| Scoring, Elo, over-trust | §9 |
| DB tables | §10 |
| API routes, payloads, errors | §11 |
| Phase tasks + done-criteria | §12 |
| LLM features | §13 |
| Terrain / sun / weather / signatures pipeline | §14 |
| Screens, HUD layout, shortcuts | §15 |
| Any UI, visual design, copy, states | `docs/DESIGN.md` |
| Performance, testing, security | §16 |
| Deployment, costs | §17 |
| Team split | §18 |
| Risks | §19 |
| Judge demo flow | §20 |
| Glossary | §21 |
| Seed & demo data | §22 |
| Open questions | §23 |

---

## 14. Current status (update this)

**Phases**
- [x] 0 Foundations
- [x] 1 MVP loop
- [x] 2 Realism core
- [x] 3 Generator & scenarios (Parts 3.0, 3a and 3b)
- [x] 4 AAR & instructor (Parts 4a, 4b)
- [x] 5 AI layer (on `feat/phase5`)
- [ ] 6 Polish & deploy

- Current phase: **6 — Polish & deploy.** **2026-11-13: the user rejected the 6R look; a front-end rebuild starts from `docs/plans/frontend-rebuild-brief.md`** (the "clean and minimal" rule is being dropped; DESIGN.md to be rewritten). Other open items: `docs/plans/phase6r-progress.md`. Part 6R redesign (direction B, DESIGN.md §0, decisions 164–172), 6F fonts, 6G hardening and 6I study kit are built on `main` (2026-10-31), with their captures not yet shown to the user. FPS on the new terrain (worst case S06 57 fps at 1920×1080, 100 at 1366×768), `pnpm e2e` 25 / 25 and new baselines verified 2026-10-31. `docker compose up --build` proven end to end the same day (needs `memory=3GB` in `.wslconfig`). Ending a session early no longer scores (decision 173, split by mode, 2026-10-31). Next: the rest of that file's list, then hosted deploy (`docs/DEPLOY.md`, needs the user's accounts), then 6H. Intel integrated-GPU FPS **skipped by the user** (decision 162).
- **2026-11-16: hosted demo live** (decision 174, `docs/DEPLOY.md`): web https://vyuh-seven.vercel.app, API https://vyuh-api-sg3r.onrender.com (Render free, Singapore), Supabase in Singapore (ECC JWT keys, publishable key, sign-ups off), a 5-minute uptime monitor on `/api/v1/status`, LLM off. Live guest path checked in Chrome at 1366×768 (landing → Try the demo → S15 briefing → player → result → replay): player on screen 17.7 s after opening the URL, first radar track at 28 s, no console errors or failed requests.
- **2026-11-16: training-experience work, step 1 — downloaded contact models** (decision 175): seven CC BY 4.0 models replace the box shapes in the EO/IR view (spinning rotors, propeller blur discs, baked bird wingbeat, large birds glide); `/dev/models` checks orientation. `apps/web/test/contact-models.test.ts` 11; web vitest 299; lint clean. Dev-server FPS (machine at 0.9 GB free memory): S01 56; 60-bird stress 15 with models vs 18 with the old shapes, both below budget on this run, so **re-measure on a production build**. Next steps of the approved plan: cue frames the target (radar bearing error is wider than the picture at ×20), sharper and larger picture (needs a decision: the sim's sensor is 640 × 360), plain camera verdict.
- **2026-11-16: step 2 — HD camera, cue framing, camera verdict, `SIM_VERSION` 7** (decision 176): day cameras 1280 × 720 in every scripted and generated scenario, picture rendered at sensor resolution; tracker acquires in the central 85 %, jitter 0.6 %, `camera.targetLevel`; cue opens wide then zooms in on lock; verdict line on the picture. Seeder may update a used scenario's camera until a v7 session runs on it. Demo sessions and fixture logs re-recorded. sim-core 345, web vitest 309 (+9 `cue-zoom.test.ts`), API pytest all pass (+1 seeder test), lint clean (untracked `docs/mockups` excepted). Browser (dev hero route, camera as main view): S01 quad at ~1.6 km TRK "Shape visible", ~670 m TRK "Clear enough to identify", S14 large bird at ~2.6 km TRK. Dev FPS at 0.9 GB free memory: S01 camera view 60; S14 23 camera / 26 map. `pnpm e2e` 27 / 27 after accepting 6 player baselines (the tracker now locks at 0:16, not 0:47, which moves the console-states moments). Then contact models drawn darker by day (decision 177). CI `lint:ts` was red from 6421d5b to bf0194b (four files not Prettier-formatted, mine and `render.yaml`); green again at dd97f47.
- **2026-11-17: EO haze, `SIM_VERSION` 8** (plan `docs/plans/eo-haze-plan.md`, approved with changes C1–C5; decisions 185–189): the day camera grades contacts by apparent contrast through the render's haze layer (Koschmieder against the sky, Duntley's sky-to-ground ratio against terrain with a far background hazed by the gap, per-camera skyline), Johnson cycles scaled by a closed-form TTP ratio, DAY cap at V kept, so no range is longer than on v7 (golden table in `test/eo-haze.test.ts`); IR unchanged. Cue opens at the widest step that detects a ground-backed quad at the radar range, else the narrowest (S15 quad locks 0.6 s, S06 drones 4 / 7, S05 FPV 25 s; `test/cue-lock.test.ts`, `CUE_LOCK_REPORT=1`). S04 / S07 / S15 at 10 km (Punjab haze); seeder may change a used scenario's visibility until a v8 session; API refuses a newer `simVersion` (generated `seed/generated/sim.json`). Demo sessions, API fixtures, e2e seeds re-recorded. Tick max ~1 ms with 60 contacts (JK, URBAN). Next for the atmosphere session: import the layer from sim-core and retire the 0.5 contact floor (plan §6). Not yet run: `pnpm e2e`, generator sweep, production FPS.
- **2026-12-07: atmosphere step 3 landed, R1 closed on path C, and the washed-out picture fixed** (decisions 183, 184, 191, 192). **Step 3** (sky, sunlight, tone mapping) was built but never committed; it is in now: sun colour and strength from the sun's path through the air (Kasten-Young air mass, per-channel Rayleigh, Angstrom haze from the derived turbidity), sky dome on the fog's own air colour with a turbidity-widened horizon band and an HDR sun disc, and the air blended **in linear light before tone mapping**. Tone curve: three's **Neutral**, picked by the user from a four-up of old look / none / Neutral / AgX (`apps/web/e2e/reference/tone/`, rendered with `REF_EXTRA=tm=… pnpm --filter @vyuh/web render:reference`; `?tm=` and `?atmos=0` keep the alternatives). **R1 closed on path C** (user 2026-12-07): our sky and haze stay, clouds get built in-house in R2; `/dev/takram`, its script, its test, `public/dev-takram/` and all five packages are removed, `scripts/gpu.ts` kept. **The picture had gone beige** — the user's verdict on the step-3 stills — from two separate causes, both fixed: the plains and urban air rows were warm khaki and the widened horizon band filled low-angle frames (now near-neutral, colour only, so nothing the sensor grades moves), and S15 at 10 km with S05 and S06 on the 6 km HAZE preset cost half the contrast at 2 km (all three are now clear days at **20 km**, patched in their sources and rebuilt; S06's briefing already said "clear", S15's and S05's now do too). Haze and fog stay the lesson where they are the lesson. Before / after stills: `apps/web/e2e/reference/clear-day/cmp-*.jpg`. Evidence: sim-core 389, web vitest 339, `build_scripted.py --check` clean, demo logs re-recorded with **no change**, lint and typecheck clean. **Not re-run: the API pytest suite (Docker was not running) and `pnpm e2e`, whose S15 and S06 visual baselines have moved.** `public/renders` re-rendered for the four showcase scenarios. **Landing page rebuilt as a Claude artifact** in the approved black / Phosphor look (user 2026-12-07): https://claude.ai/artifact/DsCXEu4QWVjHEqy53yu7cd — one fluid page artboard, real stills from the current build, not yet ported into `apps/web`. **Next:** R2 (clouds as a dome of scrolling noise with matching ground shadows, driven by weather, wind and seed), then R3 ground detail; on the UI side, the user's verdict on the landing artifact, then porting it.

- **2026-12-07: realism R2a — clouds and cloud shadows** (decision 193, plan `docs/plans/realism-plan.md` R2). One four-octave noise field read twice: the sky dome meets it along each pixel's ray, the terrain meets it again along the **sun's** ray, so a shadow falls where its cloud is. Shape from one extra sample towards the sun; sunlit cloud near-white above 1.0 before the tone curve, then hazed by the same Koschmieder transmittance as the terrain. Weather drives cover, base and cloud size (CLEAR 0.16 / 1,800 m / 1.3 km … RAIN 0.92 / 900 m / 4.2 km, mixed half-and-half with the scenario's `cloudPct`); drift is 1.6× the scenario wind, downwind, on the **sim** clock, and the field's offset is a hash of the scenario date and time — so replays, stills and e2e baselines repeat exactly and a paused run holds still. **Shadows are render-only:** the sensor model grades contrast statistically and never samples the screen, so no detection or identification range moves. The IR view has no cloud layer. `?clouds=0` and `FPS_CLOUDS=0` draw the same build without it; cost measured that way at 1920×1080 on the RTX 3050 (dev server) is inside run-to-run noise (±10 %, both signs across S15 map, S15 camera, S06 map) — **production FPS still owed**. Evidence: web vitest 347 (+2), lint and typecheck clean, eight reference shots in `apps/web/e2e/reference/r2-clouds/` with `cmp-*` against `r2-noclouds/`. **Not re-run: API pytest (Docker down) and `pnpm e2e`, whose sky baselines have now moved for a second reason.** Still open in R2 (R2b): cascaded shadow maps for near trees and buildings (needs R4 / R5), light shafts on Ultra, and the night half (moon phase, moonlight). **Next:** R3 ground detail; on the UI side, the user's verdict on the landing artifact, then porting it.

- **2026-12-07: realism R3a — display exposure and ground detail** (decisions 194, 195; plan R3). **Measuring first changed the step.** A mid-grey surface in full Punjab midday sun rendered at **linear 0.03, sRGB 54** — two and a half stops under, because three's lights carry irradiance while the sky colours are radiance and the two were never put on one scale. No ground work was visible until that was fixed. The user chose a **fixed exposure**: a calibrated gain of **4.6 on the sun and hemisphere lights** (not `toneMappingExposure`, which would also scale the user-approved sky), the value at which the mid-grey probe lands at sRGB 124. Applied to physical sunlight only, so the night IR shot is pixel-identical and dusk barely moves; no clipping (0.00–0.01 % at 255, unchanged), ground-dominated shots' mean 33–71 → 92–112. **The sim is untouched** — the EO model never reads the screen. **Ground detail** is generated, not downloaded: at 0.1–2 m per pixel a CC0 soil photo is invisible grain, so `scripts/terrain/gen_ground.py` makes one seamless 512² RGBA tile over 32 m (R cropland furrows and bunds, G grass clumps, B scree, A fine grain; 817 KB, no licence, FFT-periodic so it wraps exactly). Class comes from cover.png **plus the slope** (flat + green = worked field, steep + green = rough grass, bare = scree), untiled with IQ's two-sample method, and steep ground mixes in the facing vertical plane. Detail arrives mostly as shape the sun lights (normal 1.15) rather than paint (brightness 0.42). Evidence: web vitest 347, terrain pytest 39 (+7 new in `tests/test_gen_ground.py`), lint and typecheck clean, FPS inside dev-server noise, eight shots in `apps/web/e2e/reference/r3/` with `cmp-*` against `r2-clouds/` and close-ups in `r3-ground/`. **R3b field season tint** also in (decision 196): worked flat fields shift colour by month, measured from the imagery's own February–March composite, sliding between month centres, deliberately small; `?date=` on the dev hero route renders any month (`apps/web/e2e/reference/r3-season/`). The PBR terrain material is deliberately left to R6, where wet ground justifies it. Web vitest 351. **Still not re-run: API pytest (Docker down) and `pnpm e2e`, whose baselines have now moved for a third reason.**

- **2026-12-08: realism R4a — trees** (decisions 201–203, plan R4). Trees are **generated at build time, not downloaded**: `node scripts/trees/build.mjs` runs EZ-Tree (MIT) headless behind a fifteen-line DOM shim and writes nine species × three seeded variants, two detail levels each (34.6 MB raw → 8.2 MB after meshopt; per-tree 3.1k–42.2k triangles at level 0, 0.4k–5.0k at level 1). GLBs are **geometry only** and `apps/web/lib/trees/tree-models.ts` binds one shared bark and leaf material a species, so a sharper bark set is one file swap — at the cost of `scripts/assets/optimize.mjs --keep-attributes`, because the optimizer prunes the UVs of a GLB nothing samples and the foliage vanishes. `/dev/trees` compares species and levels. **Placement** (`scripts/terrain/place_trees.py`, record layout 2, `meta.vegetationVersion`) is derived niche by niche from data the presets already hold: in J&K elevation bands keyed on the land-cover **tree class, not greenness** (valley floor < 2,850 m, closed forest < 3,100 m, birch treeline < 3,650 m); in Punjab and the town the boundary between two worked fields, a canal bank, and a ring about 26 m around the OSM footprints at village or street spacing. Each niche has its own spacing and keep fraction; species come from the weights in `scripts/trees/species.mjs`, which also writes `scripts/terrain/species.json` so the two sides cannot drift. All three presets rebuilt: JK 101,917 trees, PUNJAB 124,369, URBAN 50,238 (presets 3.5 / 4.4 / 5.8 MB against the 10 MB budget). **Display only** — the sim's line of sight reads the heightmap and buildings and never a tree, so nothing here moves a detection or a score. Evidence: terrain pytest 54 (+18 in `tests/test_place_trees.py`), sim-core 389, web vitest 351, lint and typecheck clean, `pnpm gen:schemas` regenerated for the new `vegetationVersion` field. **Next: R4b** — the renderer still draws two cones per tree (`components/sim/vegetation-mesh.tsx`), so species-aware instancing with per-instance LOD, wind sway and impostors is owed, and with it the first real FPS measurement of this step.

- **2026-12-09: realism R4b — the trees are on screen** (decisions 204–206; **start a new session from `docs/plans/realism-r4-handoff.md`**). One `InstancedMesh2` (`@three.ez/instanced-mesh`, MIT; `bvh.js` MIT) a species *and* variant, four levels chosen **per instance** by how tall the tree is on screen **in the camera that is drawing**, so the EO view keeps detail about four times further out than the map view; wind sway and leaf translucency injected into the stock materials off the **sim** clock, so a paused run holds still and a replay repeats exactly. Three bugs found and fixed on the way: the library rewrites three's `morphinstance_vertex` globally and broke every morph-target instanced mesh in the app (the birds' wingbeat, the rotor discs) — repaired in `lib/trees/instanced-mesh.ts`, which is where `InstancedMesh2` must be imported from; the meshes were built in a `useMemo` and destroyed in an effect's cleanup, so React's development double-mount left the scene holding disposed meshes and **nothing drew at all** while still paying for the geometry; and the detail thresholds read `camera.fov` while the EO zooms with `camera.zoom`, so a village at 2 km came out as faceted proxies. **A post now stands on cleared ground** (decision 205, the user's call): no trees within 400 m of a sensor, thinning back to full density by 900 m, because the EO head sits 8 m up and the trees are 20–30 m, so the camera stood inside a canopy while the sim's sensor model — which never reads a tree — reported the contact clear. Forest spacing 9 → 5.5 m and `TREE_CAP` 180k → 300k, so J&K ships 263,842 trees (was 101,917); High draws trees to 9 km (was 4.2). **Display only** throughout: the sim's line of sight still reads the heightmap and the buildings, never a tree. Evidence: web vitest 371 + 3 skipped (trees.test.ts 20), terrain pytest 54, lint and typecheck clean, eight reference shots in `apps/web/e2e/reference/r4-trees/`. Dev-server FPS at 1920×1080 on the RTX 3050 (map view and EO inset together): S15 map 74, S15 camera on the village at ×5 79, S05 map 65, S05 camera up the slope 47; 323 with trees off. `?trees=0`, `?trees=dbg`, `?treelod=0|1|2`. **Still open in R4:** the octahedral impostor as the farthest level (no WebGL-capable package exists — ours to write) and tree shadows, which wait on R2b. **Owed:** a production build and a real FPS run, API pytest, `pnpm e2e` (baselines have now moved for a fourth reason).
- **2026-12-01: realism direction, steps R0 and R1** (plan `docs/plans/realism-plan.md`, decision 190). **R0:** rendering-only maximum realism; Plain / High / Ultra (SPEC §16 Rendering); the FPS floor is now ≥ 30 fps at 1920×1080 on **High** on the dev machine, and **Chrome draws on the AMD integrated GPU unless forced**, so every measurement and still forces the NVIDIA RTX 3050 with `--force_high_performance_gpu` (`apps/web/scripts/gpu.ts`, used by `e2e/fps.spec.ts`) and logs the renderer string — every earlier FPS number in this file was on the AMD. Asset pipeline: `node scripts/assets/optimize.mjs` (gltf-transform meshopt + KTX2; needs Khronos KTX-Software, installed 4.4.2), loaders in `apps/web/lib/assets/gltf.ts`, Basis transcoder copied before dev / build, proven on `quad-small` (16.3 MB raw → 91 KB, shipped WebP 158 KB; `test/asset-pipeline.test.ts`, `/dev/models?pipeline=1`). `docs/assets.md`: asset register, pipeline, and the big-file recommendation (**Git LFS for the files, Vercel static hosting to serve them** — Supabase Storage's free egress is ~a tenth of Vercel's and caps files at 50 MB). Eight before stills at 1920×1080 in `apps/web/e2e/reference/r0-before/` (`pnpm --filter @vyuh/web render:reference <step>`), captured with the atmosphere step 3 work still uncommitted in the tree (recorded in `shots.json`; unchanged since 2026-11-16). **R1 (Takram test, `docs/plans/realism-r1-report.md`):** two views **pass**, our materials **pass** (forward lighting, needs a display exposure), haze law **fails**, contacts **pass**, sun agrees to **0.216°** over a year on both presets. Frame time at 1920×1080 on the RTX 3050: 1.44 ms today, **5.89 ms Takram High**, 29.6 ms Ultra (AMD integrated 11.2 / 39.1); ~308 KB JS gz + 3.8 MB textures. **The decision rule gives path C** (keep our sky and haze, add clouds another way); a tactical-view-only variant is offered in the report and needs the user's decision. The throwaway `/dev/takram` route and the five packages come out again if path C is confirmed.
- **Next (training-experience work): production FPS** — blocked 2026-11-16 by memory (281 MB free while a parallel session ran). Method: `git worktree add ../vyuh-fps HEAD`, `pnpm install --offline`, copy `apps/web/.env.local`, `next build` + `next start -p 3100`, add `http://localhost:3100` to the API's `CORS_ORIGINS`, then `E2E_BASE_URL=http://localhost:3100 FPS_MODES=fixed FPS_MAIN=camera pnpm --filter @vyuh/web e2e:fps -g "S14|S06"` and the same without `FPS_MAIN`. Budget ≥ 30 fps; earlier S14 77, S06 61–71 at 1920×1080.
- Phase 6F evidence (2026-10-28, production build, AMD integrated): live FPS at 1920×1080 S06 61–71, URBAN D5 seed 2 52–64, S14 77, PUNJAB D5 60-entity cap 70 (1366×768 all ≥ 108; 150 % scaling S06 48, URBAN D5 41); S06 replay 42 / 55 (1920 / 1366); sim tick max ≤ 0.78 ms on JK / URBAN / PUNJAB (60 contacts). Landing on Slow 4G + 4× CPU (`e2e/landing-perf.spec.ts`, `@fps-lcp`): LCP 13.7 → 3.5 s, page JS 304 → 178 KB gzipped, other bytes 3.85 MB → 618 KB; static media cached a day. `pnpm lint` clean, web vitest 250, **`pnpm e2e` 23 / 23** (4.9 min, no baseline changed).
- Tech debt (Phase 6F): landing LCP 3.5 s against the 2.5 s budget — the six Plex fonts (~360 KB) are most of the gap (subsetting needs `fonttools`, user decision); replay playback costs ~4 ms / frame over paused (React at 20 Hz), above budget so unchanged; the reduced FPS set was run, not all 36 cases (6H runs the full set); `THREE.Clock` warning (R3F internals) and the per-request trends kill-chain recompute left as logged.
- Last completed: **Phase 6 Part 6E — guest demo, guided tour, onboarding** (2026-10-27, `main`, plan `docs/plans/phase6e-plan.md`, progress `docs/plans/phase6e-progress.md`, decisions 160–161). Instructors see their own unit only, admins every unit (`services/access.py`); `GUEST` role (migration 0008, `units.is_demo`), `POST /auth/guest` behind `GUEST_MODE_ENABLED` (HS256 `vyuh-guest` token in both auth modes, limits, lazy cleanup and `pnpm guests:cleanup`); guests see S01 / S02 / S06 / S15 and the read-only demo unit view; guest text-to-scenario on one preset text (TEMPLATE stored reading with the LLM off); role-based nav, guest training page, demo path strip; in-house guided tours (player 7, result 3, replay 4 steps; hold the Practice clock, keys, resumable); first-run welcome on Home. Demo users seeded in every auth mode.
- Phase 6E evidence (2026-10-27): Checkpoint E `checkpoint-6e.spec.ts` 2 / 2 (one worker, dev server, guest flags on) — judge path at 1366×768 with video: first radar track 48 s from opening the URL, whole path 80 s (run fast-forwarded after the first track); every tour step captured at 1366×768 and the player tour at 1920×1080; approved by the user. Fixes from the captures: `/demo` outline matches the strip's steps (own test id), path-complete message no longer overlaps step 06, guest empty state points to From text. **`pnpm e2e` 23 / 23** (2.7 min, Turbopack dev server; no baseline changed — 6E only changes guest views and new pages); web vitest 238; API pytest all pass at E9; `pnpm gen:schemas` no diff at E2.
- Tech debt (Phase 6E): the webpack dev server (`next dev --webpack`) failed to serve `app/layout.js` (ChunkLoadError) to the trainee keyboard test twice on this machine — run e2e on Turbopack; two Playwright workers at once crashed a Next compile under memory pressure (checkpoints run with one worker); each guest checkpoint run uses one of the 5 guests per hour per address (raise `GUEST_CREATE_PER_HOUR` locally); PPI track labels overlap where tracks are close.
- Completed before: **Phase 6 Part 6C — new and public pages** (2026-10-26, `main`, plan `docs/plans/phase6c-plan.md`, progress `docs/plans/phase6c-progress.md`, break-ui `docs/plans/phase6c-break-ui.md`, decisions 153–158). Threat library (`/library`, `/library/[cls]`, player `L` dialog, AAR links); notices with unread count; `/help` (shortcuts, how scoring works from `/scoring/summary`, glossary); `/settings` (reduced motion); public `/status` (decision 156); AAR Remarks; service record `/record` with representative levels, Review due, endorsements, sign-off and a print stylesheet (SPEC §9.7, `record_v1`, decision 155, migration 0007); operator home `/home`; unit readiness and live sessions; role landing after sign-in; public landing in six sheets with an interactive kill chain and recorded sim media, sources as ruled tables, login rework, `/demo` guest entry behind `NEXT_PUBLIC_GUEST_MODE` (decision 157); landing recorder fixes (decision 158).
- Phase 6C evidence (2026-10-26): Checkpoint C captures in `apps/web/e2e/checkpoint/6c/` (`checkpoint-6c.spec.ts` 20 / 20 — 18 on a production build with the guest flag on, the player library dialog on the dev server; public pages also at 390×844 with no horizontal scroll), approved by the user; `break-ui-6c.spec.ts` 30 / 30; visual baselines regenerated and reviewed; **`pnpm e2e` 23 / 23** (2.9 min, confirmed on a second run; changed baselines: landing ×2, login, AAR replay with the Remarks tab); `pnpm lint` clean; `pnpm test` 48 / 345 / 226; `uv run pytest` 473; `pnpm gen:schemas` no diff; `next build --webpack` (no `/dev/*` routes).
- Tech debt (Phase 6C): the landing Respond crop is scaled up ~2× against the page text and the Detect crop leaves empty space under the scope at 1366 px; the night-IR drone is a few pixels at landing size; Windows Smart App Control blocked uv's Python and Next's native SWC for a few hours on 2026-10-25 (worked around with the API Docker image and `next dev --webpack`; cleared by the next morning) — if it returns, see `docs/plans/phase6c-progress.md`.
- Completed before: **Phase 6 Part 6B — core training screens** (2026-10-25, `feat/phase6-a`, plan `docs/plans/phase6b-plan.md`, progress `docs/plans/phase6b-progress.md`, decisions 149–152). One rounding rule for every score (API `display`, half up); result screen: rating basis, primary action by score, story order (score → debrief → penalties → per contact), "scaled to 100" note, one-line empty penalties, template debrief groups a stopped chain and repeated penalties, staff-only `POST /aar/sessions/{id}/debrief/regenerate`; player: Practice next-step line, 3D view frames the selected track and DOM track labels (FPS regression found and fixed), AI chip names the class, single-line Comms (8 lines at 768), grey-blue EO day sky (half-float target, no drei Sky), `?` holds the Practice clock, spectrogram labelled an aid; AAR: opens at the first track, Ground truth switch, marker legend, MISS in `--warn` with a symbol, kill chain one tab stop with arrow keys; trends: definitions, even ticks, difficulty step readout; unit: rows open the AAR, overdue chip, `AUT-` codes in every list; builder: map tool hint, Esc, inline field errors; briefing: labels clear of zones, zone names in the legend, procedural-hills thumbnails; plain-language instructor copy; 6A Tabs / SegmentedControl / ErrorState / PageHeader applied, one primary per screen; break-ui pass (report `docs/plans/phase6b-break-ui.md`, all fixes applied); keyboard pass.
- Phase 6B evidence (2026-10-25): Checkpoint B captures at 1366×768 and 1920×1080 in `apps/web/e2e/checkpoint/6b/` (`checkpoint-6b.spec.ts` 10 / 10, `capture-all` signed-in + S15 player 4 / 4, `break-ui.spec.ts` 20 / 20 with no horizontal scroll in demo / worst / empty / one / many, `keyboard-6b.spec.ts`), approved by the user; visual baselines regenerated and reviewed (result, player states, AAR); **`pnpm e2e` 23 / 23 (4.9 min)**; `pnpm lint` clean; web vitest 211, shared 48, sim-core 345 (in isolation — the known 5 s timeout under load), `uv run pytest` 460; `pnpm gen:schemas` no diff. FPS (production build, FPS_SELECT=1, fixed DPR, AMD integrated): S06 65 fps at 1920×1080 / 113 at 1366×768, URBAN D5 seed 2 56 / 80 (same-machine baseline before P0-6: 53 / 46 at 1920).
- Completed before: **Phase 6 Part 6A — design system and shared shell** (2026-10-25, `feat/phase6-a`, plan `docs/plans/phase6a-plan.md`, decisions 141–148). DESIGN.md amendments 1–5 plus rhythm, ruled-grid, page-header, shell and control-state rules; `--text-body`; `--text-3` non-text only (units, hints, PPI / briefing ring labels, chart ticks → `--text-2`); disabled without opacity and Intercept red only when armed; new in-house primitives (Tabs, SegmentedControl, Table, Menu, native Dialog, PageHeader, FactStrip, Breadcrumbs, SheetFrame, TelemetryStrip, StageStrip, QualificationChip, ClassSilhouette, EmptyState / ErrorState with one API-error copy map, SkeletonRows, LargerScreenNotice); signed-in shell (role nav with hidden 6C items, role chip, local time, user menu with Help & controls / Scoring weights / Sign out, skip link, 1280 px container, breadcrumbs, Form · From text sub-nav), not-found / error / global-error / route loading, og meta; `/dev/ui` shows all of it. e2e: global setup resets the @demo accounts and warms routes; `X-Vyuh-Test-Debrief: template` (dev-login gated) keeps runs off the LLM; replay specs use the current `SIM_VERSION`.
- Phase 6A evidence (2026-10-25): Checkpoint A captures at 1366×768 and 1920×1080 in `apps/web/e2e/checkpoint/6a/` (`checkpoint-6a.spec.ts`, `@cp6a`: gallery, dialog, training, trends, user menu, unit, from text, 404), approved by the user; visual baselines regenerated and reviewed for the 6A screens (training, briefing, result incl. template debrief, landing, login); **`pnpm e2e` 21 / 21 from a cold dev server (3.1 min)**; `pnpm lint` clean; `pnpm test` 48 / 345 / 185 (web +11: nav rules, error copy, roving keys, silhouettes); `uv run pytest` 449 (API, +2 for the test-debrief header); `pnpm gen:schemas` no diff. sim-core vitest can time out (5 s) while dev servers and Playwright share this 6 GB machine — passes in isolation. Terrain and signature pytest not re-run (untouched).
- Last completed: Phase 5 (2026-10-24), decisions 129–139. **Elo** (SPEC §9.3): rating on Assessment completion only, `rating_history`, `ELO_V1` recommendation, rating on the result screen and in trends. **LLM debrief** (§13.1): OpenRouter client (stdlib HTTP, 20 s, one retry, per-user limit, prompts as files, `LLM_BASE_URL`), input = score + per-contact metrics + kill-chain issues + 10 key events (no PII), output validated incl. "every mistake time is in the input", template fallback ranked by cost, cached in `debriefs`, labelled LLM / TEMPLATE on the result screen and an AAR tab. **AI assist** (§13.3, §9.4): `SIM_VERSION` 6 (`AI_SUGGESTION_SHOWN` on first selection, validated accept / reject), chip "AI SUGGESTS · QDS · 74%" with Y / X, over- / under-trust in the AAR and trends (insight only); S15 bird c06 carries a wrong suggestion; `GENERATOR_VERSION` stays 3 (suggestions baked since 3a). **Text-to-scenario** (§13.2): `/instructor/text`, LLM → clamped parameters only, confirm, generate, briefing; generator gained optional `approachBearingDeg` and `decoys`. **Spectrogram** (§6.4): `scripts/signatures/gen_spectrograms.py` (numpy), Spectrogram tab at SNR ≥ 8 dB with render-only noise. Before that: Phase 4 Part 4b (2026-10-23, decisions 120–127).
- Phase 5 evidence (2026-10-24): **debrief references actual mistakes with timestamps** — `tests/test_debrief.py` (template mistakes carry sim times; an LLM answer whose time is not in the input is rejected and the template used; timeout then retry; cache; no names / e-mail in the prompt; RBAC); **text produces a matching scenario** — `tests/test_from_text.py::test_night_swarm_of_8_from_the_north_with_2_decoys_hard` (mocked LLM → D4, NIGHT, swarm 8, 2 decoys, axis 000°; the generator then builds 8 swarm members spawning within 35° of north, 2 decoys, night, D4); **AI-assist metrics in the AAR** — `tests/test_ai_trust.py`, `test_aar.py` (`aiTrust`), `packages/sim-core/test/ai-assist.test.ts` (shown once, refusals, exact replay). Elo: `tests/test_elo.py`, `test_recommendation.py`. Seeder: `test_scenarios.py::test_seed_updates_ai_suggestions_only_before_sim_version_6`. Spectrogram: `scripts/signatures/tests` (3), `apps/web/test/phase5.test.ts`. Checks: `pnpm lint` clean; `pnpm test` 48 / 345 / 168; `uv run pytest` 446 (API) + 19 (terrain) + 3 (signatures); `pnpm gen:schemas` no diff. `LLM_ENABLED=false` end to end in the browser: template debrief with reason, Elo, text-to-scenario disabled with reason, trends, AI chip and spectrogram. Captures at 1366×768 in `apps/web/e2e/checkpoint/5-1366x768-*` (`checkpoint-5.spec.ts`, `@cp5-off` / `@cp5-on`): result + template debrief + Elo, from-text disabled, result + LLM debrief and parsed parameters (real `google/gemini-3.8-flash`, decision 137), AI chip pending / accepted, spectrogram bird / quad, AAR AI-trust tab, trends rating and trust. Not run (user): `pnpm e2e`, FPS, sweeps, `next build`, 1920×1080 captures.
- Last completed: Phase 4 Part 4b (2026-10-23). Assignments (`POST /assignments`, `GET /assignments/mine`, `GET /units`; completed by an Assessment run started after the assignment; training-list badge and Assigned filter); trainee trends `/aar/trends` and unit dashboard `/instructor` over Assessment sessions only (score, components as small multiples, latency, exact classification, kill-chain stage rates, recurring mistakes in plain words, recommended difficulty; every chart a question with a one-line answer; Recharts in token colours; drill-down to trends and any AAR; assign form); scenario builder `/instructor/builder` (form over the generator request, asset and NO_KINETIC zones drawn on the 3b briefing map, live preview with server static checks, saved as AUTHORED `AUT-…`, assignable); scoring weight editor `/instructor/scoring` (weights only, each save an immutable `scoring_trees` row `<base>_w<n>`, migration 0006) and explicit re-score (`POST /sessions/{id}/rescore`, new score row; every read uses the latest row); demo history (42 replayable Assessment sessions from a skill-scaled trainee policy, server-scored, `is_demo`, "Demo data" badge on trends, unit dashboard and demo AARs) and `pnpm seed:reset-demo`. SPEC §10, §11, §12, §22 updated; decisions 120–127 (127: `e2e@demo` moved to its own "E2E Test Unit"). Instructors see all units — a demo shortcut (decision 123). Before that: Phase 4 Part 4a (2026-10-21), per `docs/plans/phase4a-plan.md`; decisions 100–119.
- Phase 4b evidence (2026-10-23 close-out): **done-criterion (SPEC §12 Phase 4) — an instructor assigns a scenario, 3 trainees play it, the unit dashboard compares them and names the weakest stage**: `tests/test_phase4b.py::test_unit_dashboard_leaderboard_weakest_stage_and_completion` (assignment 3 / 3 complete, leaderboard ordered, weakest stage = lowest OK rate); replay exactness is the 4a evidence. Other tests: assignments RBAC, mine and the Assessment-only completion rule; trends Assessment-only and RBAC; weight scaling (`test_reweighted_tree_scales_component_leaves`), versions, re-score writes a new row, reads and trends use it, the original is kept; builder preview, static checks (edge, crossing edges, tiny zone, zone over the asset), save, idempotent id, assignable; builder without overrides equals the generator; demo history real, scored, idempotent, 5 of 6 trainees improving; reset-demo deletes only non-demo @demo sessions; `packages/sim-core/test/demo-sessions.test.ts` (committed demo logs up to date); `apps/web/test/phase4b.test.ts` (answers, badges, Assigned filter). Checks: `pnpm lint` clean; `pnpm test` 48 / 343 / 158; `uv run pytest` 418 (API) + 19 (terrain); `pnpm gen:schemas` no diff. Not run (user, 2026-10-23): `pnpm e2e`, FPS, `pnpm sweep:generator`, `next build`. DESIGN §13 captures at 1366×768 only (user scope) in `apps/web/e2e/checkpoint/` (`checkpoint-4b.spec.ts`): trends (trainee1, after `pnpm seed:reset-demo --yes`), unit dashboard (Alpha), builder (checks passed, and a zone over the asset failing), training list with Assigned badges, scoring weights; reviewed fixes: clipped chart axis, blank builder map, badge overflow at 1366 px, failing zone hidden.
- Phase 4a evidence (2026-10-21 close-out, on the final code): **replay matches the original session exactly** — `packages/sim-core/test/replay.test.ts` (S01–S15 and a generated PUNJAB D5 seed 6: replayed log identical, every keyframe restore equals the straight run, a used sim restored backwards); in Chrome, `e2e/replay.spec.ts` replays Node-recorded S04 and S06 logs with the log check passing (decision 111). **Kill-chain breakdown** — `tests/test_aar.py` (9). **Contact report** — `tests/test_scoring_v4.py` (every sub-score and band, best report per threat, non-threat-only reports, swarm count, timeliness from the mark or first detectable; 18 pinned v1–v3 goldens re-score byte-identical), S04 guard (`library-scenarios.test.ts`, `test_library_sources.py`: reporting log ≥ 6 / 10, silent log 0), e2e R → 1 → Enter in 3 keys, Comms ack 54 ms. **ROE in Assessment** — `hud-derive.test.ts` per mode, `test_sessions.py::test_s06_assessment_roe_attempts_are_scored_once_per_contact` (real S06 log, 10 attempts). Checks: `pnpm lint` clean; `pnpm test` 48 / 339 / 150; `uv run pytest` all pass (API) + 19 (terrain); `pnpm gen:schemas` no diff; `pnpm sweep:generator` **0 / 250** on `GENERATOR_VERSION` 3 (D4 pop-down 15.8 %, D5 28.1 %), CI sweep **0 / 100** (15.4 % / 27.5 %); production `next build` (no `/dev/*` routes); `pnpm e2e` **21 / 21** (3.6 min). Sim tick before / after the dmath port (best of 5, 60 contacts): peaks ≤ 0.33 ms on URBAN, PUNJAB, JK, S06, S10 (decision 111). Production build (AMD Radeon integrated, decision 118): S06 replay 1920×1080 29 / 55 / 46 fps over three runs (first straight after the build), 1366×768 101 fps; JS heap ~62–70 MB for replay and live play alike; Chrome process 700–850 MB (GPU and renderer, not the replay). DESIGN §13 captures at 1366×768 and 1920×1080 in `apps/web/e2e/checkpoint/` (`pnpm --filter @vyuh/web e2e:checkpoint`, `checkpoint-4a.spec.ts`, 12 tests): S01 replay with scrubber and kill chain, S06 ground truth on / off, kill-chain stage, non-threats unfolded, help, fallback, report form, report sent, result penalty links, result with replay unavailable.
- Phase 3b evidence (2026-10-18 close-out, on the final code): **done-criteria (SPEC §12 Phase 3)** — same request + seed ⇒ byte-identical scenario: `test_generator.py::test_same_request_is_byte_identical` (PUNJAB_PLAINS, JK_MOUNTAIN, URBAN_GENERIC × D1–D5); 50 seeds per difficulty valid and playable: `pnpm sweep:generator` **0 / 250 failed** (85 PUNJAB, 85 JK, 80 URBAN; schema, geometry, night flag, detectability, minimum warning, D1–D2 first track, defender wins at D1–D3), CI sweep `--per-difficulty 20` **0 / 100**; pop-down share CI D4 15.4 % / D5 27.5 %, local D4 15.8 % / D5 28.1 %; scripted library of 11 (S01–S10, S15) with guard tests (`library-scenarios.test.ts`, `test_library_sources.py`); briefing screen with map, zones, ROE, assets, weather. Checks: `pnpm lint` clean; `pnpm test` 45 / 267 / 91; `uv run pytest` 299 (API) + 19 (terrain); `pnpm gen:schemas` no diff; production `next build` (`/dev/*` 404); `pnpm e2e` **14 / 14** (2.2 min; visual baselines updated for the training list, briefing and console and matched on a second run; new a11y check that Begin and the mode toggle stay in view while the S06 mission card scrolls). LOS: equivalence with the Phase 2 algorithm on 12,000 rays per preset, exported fixtures byte-identical; URBAN 60-contact tick peak (per-tick best of 5) 0.85 → 0.35 ms, p99 0.56 → 0.20 ms (decision 97). FPS (production build, fixed pixel ratio, headless Chrome, ANGLE D3D11, AMD Radeon integrated / Ryzen 7 5800H, 2026-10-18; fps · p95 ms · draws · k vertices/frame · entities): 1920×1080 — S13 88 · 16.8 · 26 · 385; S14 77 · 16.8 · 50 · 841; **S06 66 · 24.9 · 44 · 1,648**; JK D4 seed 37 55 · 33.7 · 41 · 360 · 26; PUNJAB D5 seed 6 63 · 25.2 · 89 · 873 · 43; JK D5 seed 6 67 · 25.1 · 59 · 378 · 43; PUNJAB D5 at cap 57 · 33.8 · 81 · 872 · 60; JK D5 at cap 60 · 33.2 · 69 · 398 · 60; URBAN D5 seed 2 52 · 25.4 · 103 · 1,413 · 36. 1366×768 — S13 118, S14 107, S06 88, JK D4 117, PUNJAB D5 114, JK D5 114, PUNJAB cap 115, JK cap 119, URBAN D5 111 (p95 8.5–24.5 ms, ≤ 103 draws). All 18 above 30 fps; the 60-bird stress case is dev-only (skipped on production). DESIGN §13 captures at 1366×768 and 1920×1080 in `apps/web/e2e/checkpoint/` (`pnpm --filter @vyuh/web e2e:checkpoint`, 11 tests): training list (plain, filtered), Generate panel (idle, loading, error, rate-limited), briefing S04 / S06 / S05 at 15 m, S06 player (grouped labels, track near a zone, hovered town label), S06 PPI before / after the label-priority change.
- Phase 3a evidence (2026-10-16 close-out, on 45bad8d): same request + seed ⇒ byte-identical JSON — `test_generator.py::test_same_request_is_byte_identical` (both presets × D1–D5), `test_failing_group_is_regenerated_deterministically`; sweeps `node scripts/generator/sweep.ts --per-difficulty 20` **0 / 100 failed** and `pnpm sweep:generator` **0 / 250 failed** (limit 2 %; schema, geometry, night flag, detectability, minimum warning, D1–D2 first track, defender wins at D1–D3); pop-down clutter entry on final approach CI D4 17 / 117 (14.5 %), D5 80 / 280 (28.6 %), local D4 43 / 285 (15.1 %), D5 189 / 680 (27.8 %) — `test_popdown_share_floor_and_shape`, `test_fast_classes_stay_above_clutter_unless_popping_down`. FPS (production build, headless Chrome, ANGLE D3D11, AMD Radeon integrated, 1920×1080, rerun 2026-10-16): S13 103, S14 88, generated JK D4 seed 37 75 (p95 24.8 ms, 44 draws, 26 entities, 14 tracks), PUNJAB D5 seed 6 83 (66 draws, 43 entities, 30 tracks); the full 16-case matrix (both 60-entity-cap cases, 1366×768) was run at Step 12 (45bad8d) — reported by the user as passing; the close-out rerun was stopped after 4 cases. All measured cases are above the 30 fps budget. `pnpm lint`, `pnpm test` (42/234/69), `uv run pytest` (273), `pnpm gen:schemas` no diff, `next build`; `pnpm e2e` 13 / 13 passed (1.6 min) on the close-out code, run by the user 2026-10-16 (a11y, smoke, visual at 1366×768 and 1920×1080).
- Phase 3.0 evidence: `pnpm e2e` 13/13 — `visual.spec.ts` (11 baselines per viewport at 1366×768 and 1920×1080, stable on re-run), `a11y.spec.ts` (no horizontal scroll on 6 screens at 1366×768; all three effectors visible in the action bar with no scroll at 1366×768 and 1920×1080 — compact effector strip; keyboard-only core actions; Comms ack 3–8 ms measured against 100 ms; deuteranopia / protanopia captures reviewed — affiliation reads by frame shape + letter). FPS (`e2e:fps`, headless Chrome, ANGLE D3D11, AMD Radeon integrated / Ryzen 7 5800H): production build S13 96 / S14 99 fps at 1920×1080, 119 / 119 at 1366×768; dev server 60-bird stress 45 fps at 1920×1080 (was 27 before the stalk fix) and 63 at 1366×768. Production build: no `/dev/*` routes (404), `__vyuhE2E` / `__vyuhHero` in no client or server chunk (only the original source text inside a server source map) and absent from `window` in a production session. API: `test_recommendation.py`, trainee list hides S11–S14 (`test_scenarios.py`), golden v1 re-score ignores only `trueClass` / `recommendedDifficulty` / `recommendationBasis`. `pnpm lint`, `pnpm test` (40/182/58), `uv run pytest` (185), `pnpm gen:schemas` no diff, `next build`.
- Completed before: Phase 2 Part B (2026-10-14, merged), per `docs/plans/phase2b-plan.md` plus step 4b. Display-only seeder rule; `ScenarioListItem` gains preset/date/time and the list computes `isNight`; `SIM_VERSION` (2) stored in `sessions.sim_version`; generated `class_profiles.json` → `threat_types` seed; radar clutter + rain (SNR loss) and a 2D α-β track filter with per-tick prediction; EO video auto-track (MANUAL / CUE / TRACK); RF detector (strobes + track badge, offset from radar ticks); contact control modes, link-loss reactions and boids bird flocks; EW_JAM / EW_SPOOF (±10° sector, collateral list, not ROE-gated); per-class instanced meshes; APP-6 frames; RF tab, PPI strobes, Jam/Spoof (J/S); `default_v2` scoring tree (EW leaves, UNAVOIDABLE decision-only, FRIENDLY_JAMMED −15, CIVILIAN_JAMMED −5, per-component denominators); S13 Silent Ridge / S14 Mixed Sky test scenarios; EW on a bird listed with 0 points. Decisions 46–57.
- Phase 2B evidence (done-criteria, SPEC §12): **FPV invisible to RF + birds create radar tracks at night** — `packages/sim-core/test/phase2b-scenarios.test.ts` (S13: computed night, FPV `FIBRE_OPTIC` never strobed, ≥ 3 bird tracks, FPV first tracked > 120 s after spawn and < 1.6 km out, ≥ 45 s warning); **engaging the friendly is penalised** — `apps/api/tests/test_sessions.py::test_s14_engaging_the_friendly_is_penalised` (real S14 logs through the API: jam → `FRIENDLY_JAMMED` −15, intercept → `FRATRICIDE` −40, `default_v2`), plus `test_scoring.py` v2 leaf cases; **v1 unchanged** — `test_v1_golden_cases_rescore_identically` and a local-DB re-score of all 3 stored `default_v1` scores (28.8 / 60 / 100, full JSON equal); **sources logged** — `docs/realism-sources.md`. Other tests: `radar-filter.test.ts`, `eo-track.test.ts` (TRACK keeps the target in a 1.5° frame on 100 % of TRACK ticks in S11/S12/S01), `rf.test.ts`, `behaviours.test.ts`, `ew.test.ts`, `scripted-scenarios.test.ts` (all 7 scenarios pass the guard). Browser (headless Chrome, ANGLE D3D11 on AMD Radeon integrated / Ryzen 7 5800H): FPS 1920×1000 S13 94–117, S14 78–91, 60-bird stress 54–66 (111 draw calls max; S14 49); 1366×768 S14 100–115 with layout usable. Sim tick: bench (60 contacts, JK) mean 0.03 ms, max 0.39 ms; 60 flocking birds + RF on PUNJAB_PLAINS mean 0.09 ms, p99 0.88 ms, max 1.7 ms (quiet machine). `pnpm lint`, `pnpm test` (40/175/21), `uv run pytest` (174), `pnpm gen:schemas` no diff, `next build`.
- Completed before: Phase 2 Part A (2026-10-14). `scripts/terrain/build_preset.py` (own uv project + CI job) → PUNJAB_PLAINS and JK_MOUNTAIN presets from Copernicus GLO-30 (`heightmap.u16` + meta + OSM buildings); sim-core `World` (buildings grid, LOS, MSL waypoints), radar LOS masking with `LOS` lost-reason, suncalc sun/`isNight`, EO/IR Johnson model + `EO_IDENTIFIABLE` + camera lock/mode as sim state; web lazy preset loading, chunked LOD terrain, merged buildings, sun/night/fog environment, single canvas with EO/IR render target + white-hot shader, `T` shortcut; S11 Ridge Line / S12 Night Watch test scenarios; API `identifiableWhenClassified` keyed on EO sensor.
- Phase 2A evidence: `packages/sim-core/test/phase2a-scenarios.test.ts` (S11 track lost with reason LOS then re-acquired; S12 day camera never identifies, IR does; exact replay over JK terrain); `terrain-los.test.ts` (sampling, u16 decode, LOS open/hill/building, radar masking draws, committed presets valid); `sun-eo.test.ts` (Johnson thresholds at known ranges, visibility cap, night/IR, frustum, hysteresis, lock follow, replay with lock + IR); `scripts/terrain` pytest (16). Browser (headless Chrome, AMD Radeon integrated / Ryzen 7 5800H, 1920×1000): S11 T001 lost behind the spur at 0:48 and re-acquired as T002 at 1.7 km; FPS S01 89, S11 81 tactical / 86–89 with EO zoomed and IR, S12 76–91. Sim tick bench (60 contacts, JK): mean 0.03 ms, p99 0.17 ms, max 0.5 ms. `pnpm lint`, `pnpm test` (37/106/19), `uv run pytest` (122, last run at f5585a5 — no API change since), `pnpm gen:schemas` no diff, `next build`.
- Known issues: the old pre-move container `sih-2026-postgres-1` (from the OneDrive copy) holds port 5432, so `docker compose up` from this repo fails until it is stopped. It has the same DBs and credentials, and is in use for now. Web auth guard is client-side only (tech debt, decision 9).
- Tech debt (Phase 2A): the S12 close-range IR view was not re-checked in the browser after the night-map change. (Closed 2026-10-15: JK_MOUNTAIN now has its 36 OSM buildings, decision 78. Fixed in 2B: EO lock now hands over to an EO tracker; the scenario list computes `isNight`. Closed: the "S01 mis-encoded dash" was a Windows console display artefact, not a data bug — decision 46.)
- Real LLM (decision 137): `google/gemini-3.8-flash` debrief valid first time in 3 of 3 runs after the request fixes (11–15 s, every mistake time real); text-to-scenario 3 of 3 (6–16 s). Before the fixes the template fallback covered HTTP 400 (bad default model id), 402 (no `max_tokens`) and truncated output.
- Google AI Studio (decision 138): request format verified, but the free tier timed out on the debrief, returned 503s and then hit its quota; only OpenRouter + `google/gemini-3.8-flash` is verified end to end.
- Tech debt (Phase 6B): the procedural-hills briefing map is exaggerated ×2 with a stretched shade (readability, not true relief); the result-screen "Next" still opens a briefing rather than starting; unit recent sessions are two tab stops per row; the `Table` primitive is not yet swapped into the existing tables; the briefing legend still needs ≥ 150 px of spare height, so it rarely shows at 1920×1080; existing weight-version trees keep the unscaled "/10" report wording (immutable).
- Tech debt (Phase 5): LLM debriefs vary run to run (one run left out the missing report; the time check cannot catch omissions); OpenRouter credit is low on the current key (~10 k tokens per request affordable); LLM rate limit is in-memory (single process); a debrief cached for INVALID_OUTPUT is kept (regenerate by deleting the row); the template debrief can list several near-identical ROE-attempt lines; small birds rarely reach the 8 dB spectrogram floor (realistic, but the S15 judge flow should use the large birds); no 1920×1080 captures or Playwright e2e for the Phase 5 screens; the demo logs must be re-recorded after any sim or scripted-scenario change.
- Tech debt (Phase 4b): instructor scope was all units (decision 123 — closed in 6E, decision 160); trends and the unit dashboard recompute every session's kill chain per request (fine for ~50 sessions, cache or store it before large units); re-scored feedback strings keep the built-in "/10" wording; the builder's Instructor note and zone names are not shown on the briefing map legend; no 1920×1080 captures or Playwright e2e for the 4b screens yet; the demo logs must be re-recorded after any sim or scripted-scenario change (the sim-core test fails until then).
- Tech debt (Phase 4a): **S06 replay at 1920×1080 ran near the 30 fps budget** (29–55 fps on AMD integrated against 59 live, decision 118); follow-up 2026-10-21 made track rows, the marker strip and the kill chain re-render only on change and the EO pointing update only when the camera moves — **not re-measured yet** (run `@fps-aar` on a production build); the per-frame DOM truth labels are unchanged; the no-kinetic violation feedback names the zone only when the scenario has one (the logged outcome does not say which); seed data changes need `pnpm seed` outside `ENV=dev` (dev re-seeds at startup, decision 119); `next build` spends ~10 min in TypeScript on this machine; Assessment sessions on scenarios still on v1–v3 trees now allow ROE-violating attempts without a penalty (the sim still blocks them).
- Tech debt (Phase 3b): **reduce per-tick allocations if lab-PC CPUs show tick overruns** (single-run tick maxima of 0.6–1.3 ms on URBAN are V8 scavenges of 0.3–1.5 ms, not LOS — decision 97); on the S05 briefing map the interceptor ring label touches zone Z2; CI does not run the generator sweep on all three presets at 50 per difficulty (local only).
- Tech debt (Phase 3a): the generate rate limit is in-memory (single API process); D5 lowest threats usually fly at 11–15 m outside pop-downs (decision 81); the D4 pop-down floor (10 m) is below the table's 15 m (decision 83); FPS on a production build runs on the wall clock, so each case takes ~80 s. (Closed in 3b: the JK D4 seed 37 slowdown was GPU headroom — decision 85.)
- Tech debt (Phase 3.0): **CI does not run the visual diffs** (baselines are Windows-rendered, local-only — `apps/web/e2e/README.md`); drei `<Html>` track labels may log "synchronously unmount a root" errors in dev (zone labels moved to plain DOM, decision 84; none seen in the 2026-10-16 probe); Comms shows only ~6 lines at 768 px height; uvicorn `--reload` does not pick up changes on Windows (restart the API by hand); the 60-bird stress FPS case runs only on the dev hero route, so its numbers are dev-mode (worst case); three.js logs a `THREE.Clock` deprecation warning (R3F internals).
- Tech debt (Phase 2B): on PUNJAB_PLAINS (buildings) a 60-contact radar scan tick costs ~0.9 ms (budget 2 ms — watch it as presets grow); the scripted guard player engages every in-range track, non-threats included (test helper only); RF and EW are not yet in the procedural generator (Phase 3); RF-only contacts are unactionable by design (decision 53).
- Tech debt (Phase 1): unsent event batches are kept in memory only (no `sessionStorage` yet); a reloaded mid-run session cannot be resumed; Elo update deferred to Phase 5 (decision 28).
- Open decisions:
- Open ideas (parked, not approved):
  - Live weather via Open-Meteo behind `OPEN_METEO_ENABLED` (cached, preset fallback) — Phase 6; skipped in 3a (no `httpx` runtime dependency).
  - Act on RF strobes (jam along a bearing) and EO-initiated tracks — RF-only contacts are currently unactionable by design (Phase 2B plan, rule 2).
  - Sun glare in the EO view (S09 puts one swarm axis on the sun's bearing; glare is not modelled).

---

## 15. UX & visual design (summary — full guide in docs/DESIGN.md, §0 overrides the rest)

- **Intent (v2):** a modern mission system: real terrain always present, deep layered surfaces, large calm type, colour on data, motion that shows what changed. The HUD stays a dense console via `data-ui="hud"`.
- **Banned patterns:** see DESIGN.md §2. If one appears, it is a bug.
- **Colour is information.** Monochrome chrome; colour only for affiliation, status and the single cue accent. Tokens only (CSS variables mapped into Tailwind); no raw hex in components.
- **Type:** Archivo (all words), IBM Plex Mono (HUD numbers, ids, seeds). Sentence case outside the HUD. Sizes only from the DESIGN.md scale.
- **Shape:** tone-stepped surfaces, radius 6 / 8 / 12 (2 in the HUD), hairlines only in tables and the HUD, shadows only on floating layers, no glow. Text never on raw imagery.
- **Feedback:** every trainee action acknowledged within 100 ms in the Comms log; disabled controls explain why; labelled loading; worded empty and error states.
- **Copy:** military brevity, consistent vocabulary (contact vs track, bearing, range, ROE, effector); no marketing language, no exclamation marks.
- **Access:** works at 1366×768 without horizontal scroll; full keyboard control; affiliation readable without colour (shape + letter).
- **Proof:** Playwright screenshots at 1366×768 and 1920×1080 for every changed screen, reviewed against DESIGN.md §13; the `/dev/ui` gallery shows every primitive and state.
