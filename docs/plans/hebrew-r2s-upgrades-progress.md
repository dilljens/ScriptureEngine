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

## Flashcard pictures and diagrams
- Answer faces use attributed catalog pictures, original scenes for actions/relationships, root-family trees built from lesson data, and form comparisons for verb and noun patterns. The new diagrams do not add a picture-prompt direction or affect FSRS. A missing picture doesn't hide the written answer.
- `node scripts/audit-hebrew-card-media.mjs --missing` checks authored mappings and local image-file availability. On the current local corpus it accounts for all 535 vocabulary-category lessons (462 matching catalog assets and 73 authored visuals), all 17 root families, and all 22 verb-pattern lessons. This verifies asset matches, not the editorial quality of every existing catalog picture. Separate phrase and syntax lessons and user-mined words remain best-effort.
- Royalty (מלך family) gets crown, coronation, and kingdom scenes instead of bare text: מֶלֶךְ/מַלְכָּה get a crowned-figure diagram, מַלְכוּת a walled-city diagram, מָלַךְ/הִמְלִיךְ a coronation diagram. Root-family diagrams show per-form catalog thumbnails where one exists (מֶלֶךְ shows its painting).
- Bare phrases and grammar topics map by lesson ID to honest scenes: hear/fear-not/behold/thus-says/word-of-lord/in-that-day, the object marker, relative clauses, conditionals, plus this/that and the definite article as form comparisons. Praise phrases (blessed_be, glory_to_god) and abstract rule topics stay intentionally visual-free — a diagram that doesn't teach would be decoration, not help.
- Every flashcard and drill card now carries real Hebrew: ASCII catalog keys ('qal_pf', 'qatl', 'final', bare English titles) can no longer surface as headwords or audio targets; the five final-letter lessons were patched to ך ם ן ף ץ; lone vowel marks render on a dotted circle. Drill questions with no Hebrew get the lesson's own example or verse witness as context (never the answer — attached only when prompt and correct answer are both Hebrew-free). Verb drills ship a Hebrew example (כָּתַב, הִכְתִּיב…). Reading questions resolve to their verse (explicit refs, grounded 'match the word' forms, else passage first verse); the scheme lesson cites its paradigm words and named letters. Zero English-only cards with the full DB.
- Memorization previews reshuffle WHICH 25% is shown per presentation (same count, so the FSRS cap is unchanged), with a 🎲 button for fresh hints.
- All memorize choice order is now random per presentation: drill/lesson/quiz/chat options shuffle display order (grading resolves the chosen text, so order can't leak into scores), staged lesson pairs draw fresh each visit instead of rotating, and Word Tiles shuffles within equal-priority bands. Deliberately NOT randomized: review urgency order (most-forgotten first is the scheduler's job), the recognition→recall→production scaffold, and FSRS intervals themselves.
- Verification: 578 unit + 590 backend + 36 targeted browser green. Full-suite failures (dc/connections/wiki/mobile/settings/emet/hebrew-learn-chromium/question-types) reproduce on the clean tree or reference pre-change markup — pre-existing spec drift, untouched by this change.
