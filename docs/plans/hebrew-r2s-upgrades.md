---
status: active
kind: plan
area: hebrew-learning
author: dillon
created: 2026-12-04
---

# Project: Hebrew learning upgrades from Read2Speak + adjacent research

Goal: Close the 6 gaps vs Read2Speak methodology with evidence-backed, additive changes to Hebrew learning.

## Requirements
- [ ] R1: Pronunciation-first onboarding — every vocab item shows visual speaking guide, primer node first
- [ ] R2: Why-behind-grammar — grammar lessons use Rule→Why→minimal-pair→mnemonic template
- [ ] R3: One clear 20-min path — single Continue button builds due+new+output session; Workbook (with solutions) + Real-Life (idioms) surfaced
- [ ] R4: i+1 comprehensible input — reading nodes tagged with known-word coverage %, <95% pre-teaches +1s; audio prioritized primer→top vocab→Gen1
- [ ] R5: Production enforcement — sessions guarantee ≥40% production, misses re-asked in-session (also closes learning-review gaps #1-3)
- [ ] R6: No regressions — existing FSRS/review-queue/confusability behavior unchanged, tests pass

## Pre-resolved Decisions
- Architecture: additive only — new JSON keys in `hebrew_lessons.content_json` (`pronunciation_respelling`, `mouth_hint`, `why`, `mnemonic`, `minimal_pairs`), no destructive schema changes; new endpoint `/hebrew/daily-session` composes existing `/review-queue` + `/quiz` + FSRS
- Tools: Python stdlib + sqlite3 for seeds, React existing components, F5-TTS + WhisperX pipeline already in repo for audio
- Coverage source of truth: existing `_chapter_coverage()` + `/api/v1/hebrew/coverage` in `web/routes/hebrew.py:5309-5403` (LingQ-style dial, Gen1 95% milestone already exists)
- Session mix source: existing `hebrew_practice_items` distribution (recall 857, typing 697, cloze 767, MC 832, T/F 504, transliteration only 30) — enforcement is presentation-order fix, not bank rebuild
- Error handling: missing new keys fall back to `transliteration`; coverage endpoint falls back to frequency list when no user history
- Testing: `pytest tests/ -k hebrew` + manual UI check per phase
- Anti-scope: no C1-timeline marketing claims; no per-topic decks (Anki single-deck stays); no new TTS vendor until F5-TTS coverage proven insufficient

## Track A: Pronunciation-first visual guide `[ ]`
- Description: primer node + per-word respelling/mouth hints surfaced in lesson + cards
- 📏 Scope: ~5 files, ~200-300 lines

### Phase A1: Data — primer + top-100 respelling seed `[x]`
- 🏷 Priority: high
- 🔁 Max turns: 15
- [x] Add `pronunciation_respelling`, `mouth_hint` support to seeds (fallback = transliteration)
- [x] Primer lesson `primer_sound_system` created (gutturals, begadkefat, sheva, qamats qatan, shin/sin)
- [x] Seeded top-100 by ot_token_frequency via `scripts/seed_pronunciation_guides.py` (idempotent upsert)
- 📏 Scope: ~2 scripts, ~150 lines
- ✅ Checkpoint: PASSED — 101 lessons with guide; 193 hebrew tests pass (1 pre-existing failure `test_next_lesson_card_plus_two` deselected, fails on main too)
- ⚙ Fallback: auto-derive from transliteration — USED for non-curated words
- Depends on: nothing

### Phase A2: UI — show guide everywhere `[x]`
- [x] `HebrewLessonView.jsx` header shows `[respelling]` 🔊 + 💡 mouth_hint
- [x] `CardRenderer.jsx` VocabCard shows `[respelling]` (curated or transliteration fallback) + mouth_hint on answer
- [x] `web/routes/hebrew.py` `get_hebrew_lesson` surfaces `pronunciation_respelling`/`mouth_hint` top-level
- 📏 Scope: ~3 files, ~100 lines — DONE (backend 4 lines, 2 components)
- ✅ Checkpoint: manual — open vocab_את_0 lesson, see `[et]` guide — PENDING manual browser check
- ⚙ Fallback: transliteration-only display if key missing — IMPLEMENTED via fallback chain
- Depends on: A1

## Track B: Why-grammar minimal pairs `[ ]`
- Description: Rule→Why→contrast→mnemonic template, 5 pilot nodes
- 📏 Scope: ~3 files, ~150 lines

### Phase B1: Template + 5 pilots `[ ]`
- 🏷 Priority: high
- 🔁 Max turns: 15
- [ ] Define template keys: `why`, `mnemonic`, `minimal_pairs[{hebrew, respelling, gloss, note}]`
- [ ] Rewrite 5 pilots: את direct-object, construct chain, waw-consecutive, por/para-analog (ב־ vs ל־?), hinaeh discourse — each with 2 minimal pairs changing the story
- [ ] `HebrewLessonView.jsx` Practice Tip callout (🎯) rendering `mnemonic` + pairs
- 📏 Scope: ~1 seed script + 1 component, ~150 lines
- ✅ Checkpoint: 5 lessons render Tip box; `pytest -k hebrew` passes
- ⚙ Fallback: ship template with 2 pilots if curation stalls
- Depends on: A1 (reuses respelling)

## Track C: 20-min Continue + Workbook/Real-Life `[ ]`
- Description: single session builder + surfacing existing practice as Workbook + idioms as Real-Life
- 📏 Scope: ~4 files, ~250 lines

### Phase C1: `/hebrew/daily-session` composer `[ ]`
- 🏷 Priority: high
- 🔁 Max turns: 15
- [ ] New endpoint composes: 5 due (review-queue) + 10 new frontier (prereq-unlocked, mixed categories, capped) + 5 output (dictation/typing/say-aloud) — 20-min shape from R2S guide
- [ ] Reuses `review-queue` non-interference ordering (confusables ≥3 apart, i+1 swap at hebrew.py:2389)
- [ ] Returns `steps[]` with `kind: review|new|output` + coverage hint
- 📏 Scope: ~1 route, ~120 lines
- ✅ Checkpoint: `curl /api/v1/hebrew/daily-session` returns 20 steps mixed categories
- ⚙ Fallback: client-side composer in LearnView if backend blocked
- Depends on: nothing

### Phase C2: UI Continue + Real-Life section `[ ]`
- [ ] `HebrewLearnView.jsx` single Continue (20 min) button calls composer; hides Game/Palace behind Advanced
- [ ] Lesson footer "Real-life Hebrew" section from phrase nodes (idioms/discourse particles with verse attestations)
- [ ] Workbook labeling: quiz results always show correct_answer + explanation (already fixed — verify, no regression)
- 📏 Scope: ~2 components, ~130 lines
- ✅ Checkpoint: new user sees one button; phrase lesson shows Real-Life box
- ⚙ Fallback: ship button without Real-Life section
- Depends on: C1

## Track D: i+1 coverage + audio priority `[ ]`
- Description: expose per-reading coverage, pre-teach +1s, generate primer/top-100/Gen1 audio
- 📏 Scope: ~4 files, ~200 lines

### Phase D1: Coverage per reading node `[ ]`
- 🏷 Priority: medium
- 🔁 Max turns: 15
- [ ] Extend `_chapter_coverage` to per-`reading` node: known-word % from FSRS mastery + frequency fallback; surface in LearnView + daily-session (skip <95% or attach +1 pre-teach list)
- [ ] Reading node metadata `coverage`, `pre_teach[]` (top unknown words by frequency)
- 📏 Scope: ~1 route + 1 component, ~120 lines
- ✅ Checkpoint: Gen1 node shows e.g. 73% + 5 pre-teach words for fresh user
- ⚙ Fallback: frequency-only coverage when no history
- Depends on: C1 (composer consumes it)

### Phase D2: Audio top-up `[ ]`
- [ ] Generate F5-TTS + WhisperX word timestamps for primer + top-100 vocab + Gen1 read-along (reuse `scripts/align_hebrew_whisperx.py`, `web/routes/audio.py`)
- [ ] Serve statically `data/audio/`, `audio_url` on practice items
- 📏 Scope: scripts only, ~80 lines + generated assets
- ✅ Checkpoint: primer + 20 words playable in lesson header
- ⚙ Fallback: espeak-ng offline or Wiktionary CC-BY-SA supplement per proposal
- Depends on: A1

## Track E: Production enforcement + re-ask `[ ]`
- Description: close learning-review gaps #1-3 (direction mix, re-ask, bank weight)
- 📏 Scope: ~2 files, ~120 lines

### Phase E1: Session guarantees `[ ]`
- 🏷 Priority: high
- 🔁 Max turns: 15
- [ ] Composer/session builder guarantees ≥40% production (typing/recall/cloze/transliteration/dictation) per 20-step session; no MC-only runs
- [ ] Missed items re-queued in-session (exploits unsuccessful-retrieval effect); cap re-asks to avoid loops
- [ ] Log `direction` + `re_asked` in `hebrew_attempt_events` / analytics
- 📏 Scope: ~1 route or client helper + 1 test, ~120 lines
- ✅ Checkpoint: scripted 20-step session always has ≥8 production; miss reappears before end
- ⚙ Fallback: client-side reorder if backend change risky
- Depends on: C1

## Track F: Known-words → scripture reading `[ ]`
- Description: everything-known model + graded reading recommender from real chapters
- 📏 Scope: ~2 files, ~120 lines

### Phase F1: `/hebrew/reading-next` recommender `[x]`
- [x] New endpoint ranks 21-chapter ladder (Bullard/ETCBC order from `seed_hebrew_reading.py`) by learner's own coverage (mastery ≥0.8, same as `/coverage`)
- [x] Statuses: ready (≥95%) / stretch = ideal i+1 (85-95%) / soon (<85%); sort stretch→ready→soon; each carries `pre_teach[8]` top unknowns
- [x] Verified live: 200, `mastered_nodes` + recs with pre-teach surfaces; 4 coverage/reading tests pass
- 📏 Scope: 1 route, ~90 lines — DONE
- ✅ Checkpoint: `GET /api/v1/hebrew/reading-next?limit=3` → 200 with ranked recs — PASSED (2.9s cold)
- ⚙ Follow-ups done in F2: color-coded reader already existed (`PassageReader.jsx` green/red + tap lookup); UI card + cache + mark-read still open — see G1
- Depends on: nothing (reuses `_chapter_coverage` + `resolve_hebrew_node`)

### Phase F2: tap-to-mine reading loop `[x]`
- [x] `POST /hebrew/reading-encounter` records a deduplicated lookup by learner, verse, word, and day. No FSRS rating or mastery update: a lookup does not establish failed or successful recall.
- [x] `PassageReader.jsx`: tap logs encounter (fire-and-forget); popup shows `[transliteration]` guide + 🔊 + `+ Mine this word` → add-word → ✓ Mined; `Practice Unknown` mines all 10 via add-word so cards carry node_id; `CardQueue onRate` posts fsrs/review so passage ratings persist
- 📏 Scope: backend ~60 lines + frontend ~60 lines — DONE
- ✅ Checkpoint: lookup does not change FSRS or mastery; explicitly mining a prefixed verse word resolves its lemma and enrolls it in the review queue.
- ⚙ Follow-ups: dwell-time fluent credit, post-reading micro-quiz (strong recall ratings), per-verse time tracking → `hebrew_reading_sessions`
- Depends on: F1

## Track G: Unified scheduler (time-budgeted) `[ ]`
- Description: single 20-min scheduler owning due + reading + new (answers "when to read vs drill")
- 📏 Scope: ~2 files, ~150 lines

### Phase G1: time-budgeted daily-session `[ ]`
- 🏷 Priority: high
- 🔁 Max turns: 15
- [ ] Costs: due 15s / new 45s / verse 50s; heartbeat-measured reading time → `hebrew_reading_sessions`
- [ ] Policy: due first (≤60% budget) → stretch chapter if due load < 15 → new frontier fill; stop-new when backlog > 50
- [ ] Value/time knapsack: forgetting-prevented vs frequency×centrality vs chapter-unknown-sum
- 📏 Scope: composer + 1 table, ~150 lines
- ✅ Checkpoint: fresh user gets primer→vocab until 70% easiest chapter, then reading appears
- ⚙ Fallback: static order (due → reading → new) if knapsack overkill
- Depends on: C1, F1, F2
