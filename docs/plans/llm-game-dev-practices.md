---
status: active
kind: plan
area: idle-lab / games
author: dillon
created: 2026-12-19
---

# Plan: LLM-native game development (practices, tools, languages)

Goal: keep shipping deeper, prettier Idle Lab + ScriptureEngine games by
following proven practices for LLM-assisted game development, and settle which
tools and languages we should use (and deliberately not use).

## Constraints (what is true about this project)

- Games run in the browser inside a static Vite build (`/games/`), work
  offline, and must stay cheap on iPhone Safari + Chrome. No accounts, no
  external asset hosts.
- `frontend/games/` is vendored from the neighboring `idle-lab` repo via
  `scripts/sync-idle-lab.sh` at a pinned `UPSTREAM_REVISION`. Upstream code
  must stay runnable from a plain static file server with no build step.
- The host already provides React 19 + Vite 6 + Playwright 1.61 + Vitest 4
  (frontend) and Python/FastAPI (API). Node 24 is available.
- Saves are local JSON; schedules (Hebrew FSRS) never depend on game visuals
  or sound. Games are polished side-content, not the core study loop.

## Research: what works when LLM agents build games

1. **Simulation first, presentation second.** Agents are reliable at pure
   deterministic logic when it has a small API and tests; they are weak at
   verifying "feels good" from code alone. Keep a pure `game.mjs` model
   (`create`, `advance`, `snapshot`, `rewardStudy`, plus actions) with
   `node --test` invariants, and a thin mount/render layer. Visual changes then
   cannot corrupt saves or balance.
2. **Playable vertical slice, then feel.** Start from the smallest fun loop;
   add juice only after it is playable. Fix "game feel" in order: instant
   input response → readable simulated space → polish (particles, shake,
   easing, sound). *Juice It or Lose It* and *The Art of Screenshake* are the
   shared vocabulary; scale shake to event importance and respect reduced
   motion (`egmatic`, `Game Feel`).
3. **Idle depth comes from layered goals, not more currency sinks.** Visible
   next targets (contracts, endless ladder, next base), meaningful trade-offs
   (throughput vs storage, active cooldown vs passive), and a meta layer when
   the loop warrants it (prestige — *The Math of Idle Games, Part III*).
4. **Total information + let the player focus.** Show wave previews, exact
   damage/HP, tower ranges, enemy counters; one screen, no scrolling
   (*Defender's Quest* design rules). Factory bottlenecks are legible when
   buffers show starved/backed-up.
5. **Web + AI-legible stack wins.** Phaser explicitly states major frontier
   LLMs were trained on it and ships agent skills; three.js/PixiJS are
   heavily represented in training data; the browser is where iteration and
   screenshot checks are fastest (`ax0x: The Best Game Engine for AI Is the
   One It Can Read`). Indie 2026 workflows wire code agents to a run + visual
   review loop rather than one-shot generation (`altheragames`).
6. **Agent skills exist for this domain.** `awesome-gamedev-agent-skills`
   (Apache-2.0) provides a `router` skill across 82 skills / 12 engines
   (Godot, Unity, Unreal, Bevy, Phaser, three.js, …), including a playtest
   loop ("Game Loop"). Claude Code / Codex / Cursor all read it. For this repo
   we should write a thin repo-local brief and optionally install the router
   for engine-specific questions.
7. **Do not outsource taste or checks.** AI lowers production cost, not the
   cost of good taste. Keep automated gates (determinism, old-save migration,
   iPhone layout, screenshots) and a human/agent critic pass for feel, clarity,
   and licensing.

## Tools and languages: recommendation

| Job | Use now | Add when needed | Avoid |
|---|---|---|---|
| Game logic + UI (Idle Lab) | **Vanilla ES2022 modules + JSDoc types** (current), SVG/DOM + CSS, WebAudio synth (`effects.mjs`) | — | Framework churn in a vendored zero-build package |
| Game logic + UI (new rich 2D action game) | — | **Phaser (3.x/4.x)** (or PixiJS 8 if we only need the renderer) with **TypeScript** + Vite | Unity/Unreal in this repo; cloud "text-to-game" builders |
| 3D | — | **Three.js** | Three.js for 2D work |
| Larger standalone project | — | **Godot 4** (GDScript, CLI/headless test runs; web export must pass iPhone Safari) | Mixing Godot into the static Idle Lab site |
| Language | **JavaScript + JSDoc** in `idle-lab`; existing JS/JSX in host | **TypeScript** for new/growing modules, especially any Phaser game | Adding a second backend language |
| Unit/sim tests | **`node --test`** in `idle-lab`; **Vitest** in host | — | Solver/property libs |
| Browser tests | **Playwright** (desktop + mobile-chromium, screenshots, 44 px / overflow checks) | `@axe-core/playwright` when doing an a11y pass | Snapshotting whole pages without a tolerance |
| Art (vector/UI) | Hand-written SVG + CSS tokens (already done) | **Aseprite** (sprite sheets + frame tags, Lua export), Piskel (free) | Raster art for what CSS/SVG renders crisply |
| Tiles/levels | — | **Tiled** or **LDtk** exports | Custom binary formats |
| Sprite generation | — | Any sprite generator only as *reference*, then redraw/lock to our palette; check licenses (prefer Apache/MIT/CC0: Kenney, OpenGameArt) | Unverified AI outputs or ripped assets |
| SFX | **WebAudio synth in `effects.mjs`** (current), **jsfxr/sfxr** recipes for new blips | **Howler.js** if music/crossfade is needed; Tone.js for tempo-locked loops | Large audio files that break offline/size budget |
| Agent skills | Repo brief (`docs/games/GAME-BRIEF.md`); optionally `npx skills add gamedev-skills/awesome-gamedev-agent-skills -y` and load `router` first | Engine-specific skills when adopting Phaser/Godot | Installing 80 skills into every session (context bloat) |

Why not switch Idle Lab to TypeScript/Phaser now: the three games are idle/UI
driven with < 600 lines of logic each, deterministic tests pass, and the
zero-dependency vendoring contract is a feature. Introduce Phaser + TypeScript
only at an "engine decision gate" (see Phase 4) when a game needs sprite
animation, physics/collision, or tilemaps that DOM/SVG would make painful.

## Repo conventions to adopt (the LLM game-making loop)

1. **Game brief first** (`docs/games/GAME-BRIEF.md`): one screen — loop,
   fantasy, core verbs, win/lose, economy, depth layers, art/motion tokens,
   audio cues, mobile rules. Agents regenerate from the brief instead of
   guessing.
2. **Sim before UI:** every new mechanic lands in pure `game.mjs` functions
   with tests: determinism across chunk splits, offline cap, JSON round-trip,
   old-save defaults, first-session pacing, and the new mechanic's invariants.
3. **Render-side juice only:** effects diff previous vs current render state
   and never mutate the simulation; all API use is guarded so Node tests and
   `prefers-reduced-motion` no-op safely.
4. **Playtest loop after every visual change:** run the game on iPhone
   390×844 and desktop; capture screenshots; verify no console errors, no
   sideways scroll, all tap targets ≥ 44 px, and footer clears the fixed tab
   bar. Keep these as committed Playwright assertions, not one-off eyeballing.
5. **Balance simulator:** a script drives `game.mjs` with simple bot policies
   (cheapest affordable upgrade, etc.) and prints time-to-first-upgrade,
   time-to-wave-5, time-to-300 s clears, currency curve. Treat as a report, not
   a test (except targeted regressions).
6. **Critic pass:** after functional work, one pass asking "does this look
   like a real game; what is unclear, ugly, noisy, or shallow?" Fix the top
   three items, re-screenshot.
7. **Licensing & assets:** every third-party asset needs source + license in
   `docs/games/ASSETS.md`; prefer procedural SVG/CSS/WebAudio (current path) or
   CC0 packs; no external runtime fetches.
8. **Save compatibility is sacred:** additive fields only with defaults
   (`??`) for old saves; new fields covered by a migration test.

## Bot taxonomy and RL (implemented in Phase 1)

Run `node scripts/sim-games.mjs` (or `npm run sim:games`). Bots live in
`scripts/games/`:

| Family | Bots | What it answers |
|---|---|---|
| Baselines | `idle`, `random` | Does the game play itself? Is random noise beating design? |
| Naive personas | `greedy` (cheapest), `spender` (priciest/save), `onetrick` (single upgrade) | Cheap walls and degenerate dominant strategies |
| Smart personas | `rate`/`balanced` (marginal Δrate/credit), `smart` (Δdps/mote composition), `value` (estimated dps/salvage), `turtle` (over-build) | Intended play pacing and composition balance |
| Human-ish | `human` (2–4.5 s delay, 25% noisy) | Realistic delay penalty; UX pacing floor |
| Lookahead | `planner` (clone state, try each affordable action + 8–10 s, take best earnings delta) | Near-oracle ceiling for the sim; what bots should approach |
| RL value-based | `rl-q` (tabular Q-learning, ε-greedy, discretized state) | Easy on tiny state (factory, swarm); needs abstraction for large continuous states |
| RL policy gradient | `rl-reinforce` (linear softmax, mean baseline, best-checkpoint) | Learns continuous feature policies end-to-end; hyperparameter-sensitive |
| RL policy search | `rl-cem` (cross-entropy method over linear softmax) | Most reliable RL here; generalises across motes/HP/levels |

Measured at default budgets (5 min factory, 6 min defense, 10 min swarm; 2
seeds for stochastic bots):

- **Factory** (5 min): idle 305, random 1101, greedy 847, big-spender 1293,
  human ~1736, planner 1732, **rl-reinforce 1553, rl-cem 1663, rl-q 1259**,
  rate/balanced 1881. Rate engine and CEM converge near the planner; greedy
  under-invests in sorter/furnace.
- **Defense** (6 min): idle 803 (farms wave 1), rusher 733 (clears 3),
  greedy 1768 (4 waves, lamp-only fails boss), human ~3339, turtle 3511,
  smart 3526 (9 waves). **rl-cem 2902 (9 waves), rl-reinforce 2772 (8 waves),
  rl-q 803** (tabular Q needs more shaping/abstraction — the honest limit).
- **Swarm** (10 min): idle 737, one-trick 772, planner 32693 (5/5 but low
  economy), human ~40875, value 41654, random ~42786, **rl-q 42136,
  rl-cem 45143 (5/5 victory)**, rl-reinforce 34718 (5/5). All competent bots
  clear base 5; the score separates efficient economies (CEM best).

Recommendations:
- Treat bot runs as **balance/a11y for design**, not pass/fail or learner
  predictions. Compare against `idle` floor and `planner` ceiling.
- Default RL when you need it: **CEM policy search** for tuning; **tabular
  Q-learning** only when the state is naturally tiny; **REINFORCE** as a
  continuous-policy learner; add DQN only when features grow past linear.
- Never ship an RL bot inside the game bundle or use bot scores to gate
  learner progression. Run them offline in `scripts/sim-games.mjs` at natural
  balance checkpoints; add a new bot whenever a balance change makes an old
  bot degenerate.
- `node scripts/sim-games.mjs --json` gives machine-readable scores for CI
  trend logs; `--no-rl` skips training for quick persona diffs.

## Phased plan

- [x] **Phase 0 — Foundations (0.5 day)**
  - [x] Add `docs/games/GAME-BRIEF.md` template + current briefs.
  - [x] Add `docs/games/ASSETS.md` licensing log.
  - [x] Add `docs/games/AGENTS.md` (the game-dev rules; avoids editing
        generated AGENTS.md sources).
  - [x] Add `npm run test:games` (root): sim contract tests + Idle Lab
        Playwright desktop/mobile spec; `sim:games` and `screenshots:games`
        scripts too.
- [x] **Phase 1 — Workflow harness (1 day)**
  - [x] `scripts/sim-games.mjs`: seeded heuristic personas, planner, and RL
        bots (Q-learning, REINFORCE, CEM) with balance tables; helpers in
        `scripts/games/{envs,bots,run,rl}.mjs`.
  - [x] `scripts/screenshot-games.mjs`: desktop 1280×900 + iPhone 390×844
        screenshots into `frontend/test-results/game-screenshots/`.
  - [x] `scripts/games/sim.test.mjs` (node:test): env/action cost contracts,
        deterministic episodes, seeded RL reproducibility.
  - [x] Add `@axe-core/playwright` check to the Idle Lab spec for the games
        page (landmarks, names, contrast) — `e2e/idle-lab-a11y.spec.ts`,
        included in `test:games`.
  - [x] Extract repeated colors into documented palette tokens in
        `game-ui.css` / `style.css` (`docs/games/PALETTE.md`).
- [x] **Phase 2 — Depth iterations (ongoing, per game)**
  - [x] Factory: **blueprints / prestige layer** — Contract 5 unlocks
        "Recycle the line" for Foundry (+12% value/level) or Logistics (+20%
        extraction/level); resets shop/credits/doctrine/run contracts, keeps
        lifetime totals; only own-run contracts track `runShipped`.
  - [x] Defense: **enemy modifiers** for endless nights (Swift/Armored/Dense/
        Splitting; splitlings from downed moths; counters to Lamp/Beacon/Flare)
        + per-socket targeting mode (`First`/`Strong`, Beacons still
        boss-priority) with total-info labels/tooltips; campaign balance and
        endless sim verified.
  - [x] Swarm: **lane + formation tactics** — alternating light/heavy guard
        lanes with shared fort damage pool, slower upgrade saturation, and
        Swarm/Shieldwall/Vanguard formation orders (route duty shown on
        controls + map markers).
  - [x] Every change: sim tests → Playwright → screenshots → critic pass.
- [x] **Phase 3 — Engine decision gate (timebox: 0.5 day spike when needed)**
  - [x] Evaluate triggers and record decision: **no trigger hit — stay vanilla
        ES modules + SVG/DOM** (`docs/plans/engine-decision-gate.md`; measured
        entity counts, bundle, tests).
  - [ ] Trigger: a game idea needs sprites/animation/physics/tilemaps that
        would cost > 300 lines of DOM/SVG handling. (not hit; revisit then)
  - [ ] Spike **Phaser (latest) + TypeScript** in a scratch folder: one 2D scene with
        touch input, sprite sheet, audio, 390×844 viewport; measure bundle
        size, Safari quirks, build integration with Vite multi-page input.
        (deferred — no trigger)
  - [ ] Decision criteria: build size (< ~1.2 MB gzip initial), 60 fps on
        mobile, LLM editability (tests + screenshots), no forced external
        runtime, save-state export/import still ours.
  - [ ] Only if it wins: add the new game as a separate Vite entry (not
        vendored into `frontend/games/`), e.g. `frontend/games-next/` or a
        lazy-loaded React route. (not needed now)
- [x] **Phase 4 — Asset pipeline (when art needs grow beyond CSS/SVG)**
  - [x] Lock a palette file (`docs/games/PALETTE.md`) and sprite/animation
        conventions (`docs/games/SPRITES.md`; Aseprite tags only if raster
        frames are ever adopted).
  - [x] SFX bank recipes documented in `docs/games/SFX.md`; added `victory`
        cue; **no music loop** shipped by explicit decision (revisit only for
        a rhythm/tempo-locked game or <100 KB offline asset).
  - [x] Asset licensing log in `docs/games/ASSETS.md`.
- [ ] **Phase 5 — Cadence**
  - [x] Weekly automation: `npm run games:weekly` runs upstream node tests,
        sim report, `test:games` (Playwright + axe) and screenshots when a dev
        server is running; checklist in `docs/games/PLAYTEST.md`.
  - [ ] Weekly human: one playtest on a real iPhone (emulation cannot verify
        Safari audio unlock, touch feel, safe-area, and 120 Hz).
  - [x] Monthly checklist documented in `docs/games/PLAYTEST.md` (engine
        decision gate, asset/token pruning); actual cadence remains manual.

## Definition of done for any game change

- Sim tests green (`node --test`), host unit/build green.
- Old saves load and migrate without resetting progress.
- Idle Lab Playwright spec green on desktop + mobile (tap ≥ 44 px, no
  sideways scroll, footer clear, fixed tab bar ok).
- Screenshots reviewed at 390×844 and 1280×900; no console errors; FX no-op
  under reduced motion; sound toggle persists.
- Balance sim shows no accidental wall before the intended beat; no external
  network requests added.

## Sources

- Egmatic — *How to Make Your Game Feel Good: Game Feel and Juice*:
  https://egmatic.com/blog/how-to-make-your-game-feel-good
- Jan Willem Nijman (Vlambeer) — *The Art of Screenshake* (GDC 2013) and
  Jonasson/Purho — *Juice It or Lose It* (2012) (referenced in the above)
- Anthony Pecorella — *The Math of Idle Games, Part III* (Game Developer):
  https://www.gamedeveloper.com/design/the-math-of-idle-games-part-iii
- Fortress of Doors — *Optimizing Tower Defense for FOCUS and THINKING*:
  https://www.fortressofdoors.com/optimizing-tower-defense-for-focus-and-thinking-defenders-quest/
- ax0x — *The Best Game Engine for AI Is the One It Can Read*:
  https://blog.ax0x.ai/best-game-engine-for-ai
- awesome-gamedev-agent-skills (Apache-2.0, 82 skills / 12 engines):
  https://github.com/gamedev-skills/awesome-gamedev-agent-skills
- Althera Games — *AI Game Development 2026: Tools, Agents & Workflows*:
  https://altheragames.com/en/blog/ai-game-development-2026
- Summer Engine — *Best AI Game Maker for Game Jams in 2026*:
  https://www.summerengine.com/blog/best-ai-game-maker-for-game-jams
- LogRocket — *Best JavaScript and HTML5 game engines (2025)*:
  https://blog.logrocket.com/best-javascript-html5-game-engines-2025/
