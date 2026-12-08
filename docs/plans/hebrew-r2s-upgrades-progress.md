# Progress: Hebrew R2S upgrades

## Session 2026-12-04
- Current track: Track A done (A1+A2 data+UI); next: Track B Phase B1 (why-grammar template) or Track C Phase C1 (daily-session composer)
- [x] Track A Phase A1: data seed done — 101 lessons with guide, primer node created
- [x] Track A Phase A2: UI done — lesson header + vocab card show [respelling] + mouth_hint; backend surfaces keys top-level
- [ ] Track B Phase B1, C1, C2, D1, D2, E1 (not started)
- [x] Track F Phase F1: reading-next recommender done; Phase F2: tap-to-mine loop done (encounter endpoint + popup Mine + persistent practice cards)
- [ ] Track G Phase G1: unified time-budgeted scheduler (next)
- Blockers: none
- Decisions made: additive JSON keys; transliteration fallback when no curated respelling (honest, no fake stress); pre-existing test failure `test_next_lesson_card_plus_two` confirmed on main, unrelated
- Tests: 193 passed (`-k hebrew` minus 1 pre-existing fail); guides=101, nodes=706

## Session 2026-12-05 — game presentation and lesson variety
- [x] Idle Lab: distinct original skins for Factory (Factorio), Defense (Kingdom Rush), and Stick Swarm (Stick War: Legacy). Kept game rules and device saves; `scripts/sync-idle-lab.sh` reproduces the host integration at the pinned revision.
- [x] Idle Lab practice now selects from its existing saved attempt counts instead of resetting to prompt one. Main staged lessons rotate opening pairs on revisit, preserve stage order, and end back at the curriculum.
- Tests: frontend build, 554 unit tests, 8 targeted desktop/mobile Playwright checks, and pinned sync comparison passed. No scheduler or FSRS changes in this pass.

## Release hardening
- Lookups are deduplicated separately from FSRS. Explicit mining uses the verse lemma when known, creates an unreviewed due card, and does not reset existing review state. Passage practice reports rating-save failures.
- The two-question quiz skips nodes without two distinct answers, including the reference-only sound primer. This fixes the previous empty-quiz regression on the seeded database. Primer-first scheduling and the unified time-budgeted scheduler are still open.
