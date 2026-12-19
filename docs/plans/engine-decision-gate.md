---
status: decided
kind: evaluation
area: idle-lab / games
author: dillon
created: 2026-12-19
---

# Engine decision gate — evaluated (stay vanilla)

Question: should Idle Lab switch from vanilla ES modules + SVG/DOM to Phaser
(+ TypeScript) or another engine? Source criteria:
`docs/plans/llm-game-dev-practices.md` (Phase 3).

## Triggers for a spike

Any one of these would justify a time-boxed (~0.5 day) Phaser/TS spike in a
scratch folder:

- game needs >~300 lines of DOM/SVG plumbing for sprites, animation, physics or
  tilemaps;
- >~200 concurrently animated entities or sustained <60 fps on a phone;
- sprite-frame animation/atlas management becomes central to a game (not just
  two frame variants of a stick figure);
- a new game concept cannot be expressed cleanly with deterministic pure state
  + one SVG scene.

## Current measurements (2026-12-19)

- Simulation modules: factory ~510 lines, defense ~630, swarm ~500 incl.
  presentation; pure state/actions/tests are small and fully covered by
  `node --test` (52 tests).
- Entities per scene: ≤180 stick figures (pooled by id), up to ~45 moths +
  towers (2 sockets), factory diagram static; one CSS backdrop + small symbol
  sheet (`sprites.mjs`, 3 `<g>` templates).
- Web bundle: game runtime is a ~55 KB JS chunk (~20 KB gzip), zero external
  art/audio files; build stays under budget and offline.
- Tests: 9 sim + 12 Playwright per host gate, axe a11y clean, WebKit/real-touch
  smoke passes.

## Decision

No trigger is hit. **Stay vanilla ES2022 modules + SVG/DOM + CSS tokens +
WebAudio** for Idle Lab. Phaser/Pixi/Godot spike is deliberately not run now:
it would add build/engine coupling and shrink LLM editability/offline contract
without solving a current problem.

Revisit only when a concrete game proposal hits a trigger above; then use the
time-boxed spike protocol in `llm-game-dev-practices.md` Phase 3 and record the
result here before adopting anything.
