# Hebrew media audit — 2026-12-19

This audit covers the local Hebrew curriculum (`data/memorize.db`), the
generated audio/letter clips, the `word_images` catalog
(`data/processed/scripture.db`), and how `HebrewLessonView`, `HebrewCardVisual`,
`WordPopup`, and the local media review page present that material.

## Summary

| Area | Result |
|---|---|
| Word/letter/vowel audio files | 895 word clips + 47 letter clips; all decode; no silent or short (<0.15 s) files |
| Lesson-node audio | Stored clip or resolved example for every grammar, verb, noun, syntax, syllable, and phrase node except a few text-only meta lessons; reading passages use verse recordings where locally available |
| Authored visuals | 110 word-category visuals (cues + 5 pattern/root cards), 21/21 grammar, 22/22 verbs, 17/17 roots, 4/4 nouns, 5/5 syntax, 6/8 phrases; 2 praise phrases intentionally visual-free |
| Catalog pictures | 454/454 have local files and attribution, but manual review rejected most auto-matches; 35 are reviewed and shown to learners, 390 are quarantined from learner surfaces |
| Presentation | Lesson pages now show the explanation visual, lesson recording, hearable example chips, verse examples, Hebrew attestation text, and verse audio before practice |

The 390 unreviewed catalog images are **not deleted** and remain visible in the
local media review page as catalog candidates for a reviewer to inspect and
approve.

## Findings and fixes

### 1. Lesson presentation hid the teaching material

- `HebrewLessonView` only fetched an image for `word` lessons and requested the
  exact pointed headword (`/api/v1/hebrew/image/בַּיִת`). The catalog is keyed by
  unpointed forms, so pointed words returned 404 even when an image existed.
- Authored scenes/comparisons/root trees only appeared on practice cards after
  the answer. Grammar, verb, noun, phrase, root, and syntax lessons had no
  visual in the explanation.
- Lesson audio buttons used the title before the em dash as the lookup target.
  Roots became `Root כתב` and phrases failed to resolve, so the button silently
  did nothing. Reading rules and many grammar lessons had no audio button at
  all.
- Verse attestations only rendered Hebrew for letter-recognition items; most
  verse witnesses were English-only despite carrying `text_hebrew`. Reading
  `verse_examples` were not rendered at all.

Fixed in `frontend/src/components/HebrewLessonView.jsx` and
`HebrewCardVisual.jsx`:

- Every lesson explanation now renders `HebrewCardVisual` (authored scene,
  comparison, root-family tree, or a reviewed catalog picture). Practice-card
  fronts still never show a picture, preserving the answer-side-only rule.
- The lesson header plays the stored node recording (`audio_url` from the
  lesson API). Grammar/reading lessons with no headword clip show navigable
  "Hear examples" chips whose clips were verified server-side.
- Reading `verse_examples` show Hebrew, note, reference link, and verse audio
  when a local recording exists. Verse attestations always show Hebrew and a
  play button when available.
- Authored comparison forms have a small pronunciation control (rendered on
  answer-side diagrams; no picture-prompt direction was added).

### 2. Audio lookup returned or missed the wrong clip

Found in `web/routes/hebrew.py`:

- The alignment fallback matched by substring (`word_clean in word or word in
  word_clean`), so short words could borrow a random verse slice. It also
  hardcoded `gen_1.wav` and ran before stored letter/word clips.
- Stored phrase/root clips existed by node ID in `data/audio/words/`, but the
  API could not resolve a phrase/root title to its node, so those clips were
  unreachable through `/api/v1/hebrew/audio/{word}`.
- Generation script output is gitignored, and 290 example forms in grammar/
  verb/syntax/noun/syllable lessons had no clip.

Fixes:

- Resolution order is now: Anki human clip → stored lesson/letter clip by
  normalized headword (with bare-letter preference for consonants/vowels) →
  direct generated file → exact normalized verse timestamp → exact normalized
  alignment match. Alignments are cached and no longer substring-match.
- `get_hebrew_lesson` exposes `audio_url` by node ID plus server-verified
  `audio_examples`, and attaches `audio_url` to verse examples/attestations
  when the local file exists.
- Added tracked wordlist `scripts/hebrew-lesson-audio-examples.json` (290
  pointed forms). Regenerate locally/deploy with:
  ```sh
  venv-align/bin/python scripts/generate_word_audio.py \
    --words-file scripts/hebrew-lesson-audio-examples.json --apply
  ```
  Output lives in gitignored `data/audio/words/` and is resolved by exact
  filename as above.
- `tests/test_hebrew_media.py` covers letter/vowel priority, phrase/root
  resolution, exact alignment matching, 404s, lesson examples, and verse audio.

### 3. Catalog pictures were mostly semantically wrong

All 454 catalog rows were reviewed as contact sheets with the word gloss.
Only 35 passed as a safe, literal illustration for the card sense. The rest
were wrong-sense automatic matches, including:

| Word | Gloss | Catalog match |
|---|---|---|
| `נתן` | to give | “Give me liberty, or give me death!” poster |
| `בנה` | to build | Build-engine software logo |
| `אברהם` | Abraham | Abraham Lincoln portrait |
| `רשע` | wicked | GreenWitch/Wicked logo |
| `עור` | skin | “Cecilia Rouse, CEA Chair” photo |
| `שרף` / `ויחר` | to burn | second-degree burn blister photo |
| `שפט` | to judge | Mike Judge photo |
| `אחד`/`עשר` | one/ten | unrelated numeral/scene mismatches |

The catalog is now **fail-closed for learners**:

- `frontend/src/lib/hebrew-card-media.js` exports
  `isReviewedCatalogImage(word, gloss)` — a sense-aware allowlist of the 35
  approved matches (word + gloss; homographs such as `שער` gate / `שֵׂעָר` hair
  cannot share a photo).
- `HebrewCardVisual`, `WordPopup`, and `FormThumb` only request catalog images
  when the allowlist passes. `WordPicture` and `AnkiReview` explicit images are
  unchanged for personal/imported media.
- Added authored cues for common semantic fields (family, people, city/road,
  body parts, nature, numerals, sword/altar, etc.), raising word authored
  coverage from 76 to 110. Added authored comparisons for 16 grammar topics,
  4 syntax topics, 6 syllable/noun/primer/transliteration topics; `direct_object`
  uses the object-marker scene. Grammar/verb/noun/syntax/root coverage is now
  complete in the audit table.
- The only missing authored visuals are `phrase_blessed_be` and
  `phrase_glory_to_god`; the curriculum deliberately keeps these praise
  formulas text/audio-only rather than inventing a misleading picture.

Run `node scripts/audit-hebrew-card-media.mjs` for current counts and
`--unverified` for the 390-image review queue.

### 4. Local media review page

`docs/hebrew-media-review.md` and the local-only page remain the review
surface. It still displays both the authored learner visual and the raw
catalog candidate, so a reviewer can hear/see each source and mark Pass,
Needs fix, or Not applicable. Nothing is written to study databases.

## Remaining work

- Curate/replace the 390 quarantined catalog candidates (or generate verified
  diagrams/illustrations for concrete nouns). Until then learners see authored
  diagrams for 145 word-category entries and no picture for the quarantined
  remainder — intentionally better than showing a misleading photo.
- Local verse recordings exist for only part of the reading corpus; the reading
  lessons without verse files are text/English-preview only unless audio
  capture is extended.
- `data/audio/words/` and `images/words/` are gitignored by policy; run the
  documented generator / asset sync during deployment, not by copying
  production databases.
