# Game development rules (Idle Lab + ScriptureEngine /games/)

Read this before changing a game in `frontend/games/` or adding a new game.

1. **The brief is the spec.** `docs/games/GAME-BRIEF.md` holds each game's
   loop, economy, depth layers, art/audio tokens and mobile rules. Update the
   brief in the same change as the mechanic.
2. **Simulation first.** Pure logic lives in `frontend/games/<game>/game.mjs`
   (`create`, `advance`, `snapshot`, `rewardStudy`, actions). It is
   deterministic, JSON-serializable, dependency-free and runnable from Node.
   Presentation (`mount`) only reads it and attaches DOM handlers. Never
   import DOM/browser APIs into the pure functions.
3. **Simulation changes go upstream.** `frontend/games/` is vendored from
   `../idle-lab` with `bash scripts/sync-idle-lab.sh ../idle-lab <commit>`.
   Edit `../idle-lab`, run `node --test` there, commit, then sync and update
   `UPSTREAM_REVISION`. Host-only visuals belong in `frontend/game-ui/`.
4. **Juice never touches the simulation.** FX/sound helpers live in
   `effects.mjs`. Rendering computes differences from the previous frame to
   emit floaters/bursts/shake; no RNG or timers inside `step`/`advance` other
   than what is already part of game state.
5. **Additive saves only.** New state fields default via `??` / `Number.isFinite`
   for old saves; add a migration test. No offline wave clears; offline
   progress stays capped and deterministic.
6. **iPhone is a first-class target.** Check 390×844 and 1280×900: all tap
   targets ≥ 44×44 px, no sideways scroll, fixed bottom tab bar never hides
   the footer, safe-area insets respected, `prefers-reduced-motion` disables
   animation/shake, sound toggle works and persists.
7. **Test gates:**
   - `node --test` in `../idle-lab` (sim invariants per game)
   - `node --test scripts/games/sim.test.mjs` (env/action contracts + bot/RL determinism)
   - `npm run test:games` (root): sim tests + Idle Lab Playwright desktop/phone + axe-core a11y scan (`e2e/idle-lab-a11y.spec.ts`)
   - `npm run build --prefix frontend`
   - `node scripts/sim-games.mjs` for a balance report (advisory, not pass/fail)
8. **Bots & RL are offline balance tools, not shipped code.** Use
   `scripts/sim-games.mjs` to compare heuristic personas, planners and RL
   agents (`rl-q`, `rl-reinforce`, `rl-cem`). Treat bot times as optimistic
   floors; a real learner is slower. Never gate learner progression on bot
   scores; use them to spot walls and degenerate strategies.
9. **Assets & licenses:** log every asset in `docs/games/ASSETS.md`. Prefer
   hand-written SVG/CSS and synthesized WebAudio. No runtime external fetches.
10. **Critic pass:** after a visual change, screenshot desktop + phone, ask
    what looks like a real game and what is unclear/noisy/shallow, fix the top
    three things, re-check. Keep the repo-local loop; engine tools (Phaser,
    Godot) only enter at the decision gate in
    `docs/plans/llm-game-dev-practices.md`.
11. **Art ownership:** reusable character/entity shapes live once in the
    upstream SVG symbol sheet (`sprites.mjs`, `<defs>` + `<use>`) and are themed
    with CSS custom properties; each scene backdrop has one CSS owner (host
    `game-ui/*.svg` or standalone fallback), never hidden duplicate inline art.
12. **Skills:** load the `game-making` skill before adding/changing game
    mechanics, balance, assets, or playtests.
