# Findings: Hebrew upgrades from Read2Speak

## Requirements (discovery answers)
- Goal: borrow what's evidence-backed from Read2Speak without its marketing claims.
- Tracks: A pronunciation-first, B why-grammar, C 20-min Continue, D i+1 coverage+audio, E production enforcement. Independent by design (shared keys only).
- Pre-resolved: additive JSON keys, reuse review-queue/FSRS/coverage/audio pipeline. See plan frontmatter.
- Constraints: no schema drops, no new TTS vendor, no per-topic decks, no C1 promises.
- Acceptance: checkpoints per phase + `pytest -k hebrew`.
- Anti-scope: marketing copy, new SRS scheduler, non-Hebrew languages.

## Read2Speak methodology (verified 2026-12-04 via r.jina.ai + research_search)
- Product: Shopify ebooks, 18 languages, claims 26.9k learners / 4.7 Trustpilot / "1 book = 4 months classes" / "92% C1 <1yr". No independent trial — treat efficacy as unproven.
- How It Works page: 4 gaps (classes=schedule, apps=no explanations, textbooks=no speaking, native content=no explanations) → R2S = explained + anywhere + zero→C2 + native-talk-explained.
- 3 steps: Understand (vocab+grammar+why) → Speak (every word visual guide `[PAH-rah]`, day 1) → Use like native. "Most methods stop at step 1."
- 3 series: Main (vocab/why/speak) / Workbook (practice+solutions) / Real-Life (native touch). Levels A1-A2 / B1-B2 / C1-C2.
- 2026 guide: start with pronunciation (sound system first days, avoid re-learning wrong pathway); 20 min/d = 5 review + 10 new + 5 output (write 2 sentences, say aloud); one clear path kills decision fatigue; train all 6 skills in order.

## Adjacent research mapping
- Production effect (MacLeod 2010; Forrin & MacLeod 2018): aloud > silent for explicit memory. → say-aloud output coda, VerseDictation, read-along. Lab word-list caveat.
- Comprehensible input (Krashen 82/85; Kilo/Nora synth): necessary but not sufficient. Swain output hypothesis (immersion understood ~native, spoke with persistent errors); Long interaction; Schmidt noticing. → input most hours + production + correction + little explicit grammar.
- Coverage: Laufer 95% reasonable, Hu & Nation 98% comfortable. Below 95% decoding crowds out acquisition. → per-reading coverage % + pre-teach +1s. Existing `_chapter_coverage` + Gen1 95% milestone already the seed.
- Scaffolding/worked examples (Sweller; Skycak Math Academy Way): worked → fade → interleaved. → Rule→Why→minimal-pair→mnemonic template; por/para Look-back/Look-forward as exemplar.
- Already in repo (learning-review.md): Bjork desirable difficulties, Roediger/Karpicke testing, Rohrer/Taylor interleaving, Settles/Meeder half-life → FSRS-5, Habgood intrinsic integration, Mogavi gamification watch. New work must not regress these.

## Architecture notes (grounded in repo 2026-12-04)
- DB: `data/memorize.db` — `hebrew_nodes` (705: word 535, reading 39, consonant 28, vowel 21, grammar 21, verb 22, root 17, etc.), `hebrew_lessons.content_json` (flexible; has hebrew/gloss/root/frequency/verse_hebrew/transliteration/strongs — NO respelling/mouth_hint/why/mnemonic yet), `hebrew_practice_items` 4373 (recall 857, MC 832, cloze 767, typing 697, dictation 555, T/F 504, transliteration only 30 → bank is 54% production-ish, enforcement is ordering fix).
- Backend: `web/routes/hebrew.py` — `review-queue` (non-interference confusables ≥3 apart, i+1 swap ~L2389), FSRS `/fsrs/review`, `/hebrew/coverage` + `_chapter_coverage` (L5309-5403), `/hebrew/quiz`, audio routes. New `/hebrew/daily-session` composes these.
- Frontend: `HebrewLearnView.jsx` (Continue path L1233-1269, review-queue fetch L1012), `HebrewLessonView.jsx` (no pronunciation/respelling/mouth wiring today), `CardRenderer.jsx`/`AnkiReview.jsx` (card backs — respelling target), `HebrewQuizCard.jsx` (isProductionType already defined — reuse for E1).
- Audio: `scripts/align_hebrew_whisperx.py` + `web/routes/audio.py` + `data/audio/` static; proposal `docs/inbox/proposal-hebrew-learning-path.md` (implemented P1-P5) is the coverage plan — prioritize primer→top-100→Gen1.

## Open Questions → Resolved
- Q: New table for respelling? → A: No, JSON keys in content_json with transliteration fallback.
- Q: Where does coverage come from with no history? → A: frequency fallback; user-history refinement later.
- Q: Backend or client composer? → A: backend `/daily-session` preferred; client fallback allowed.
- Q: Do we promise timelines? → A: No. Measure retention/coverage, not C1 dates.
