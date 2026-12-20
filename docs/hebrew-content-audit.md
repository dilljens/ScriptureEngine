# Hebrew content audit — 2026-12-19 (vocabulary + practice)

This pass audited the 517 `vocab_*` lessons, their practice bank, and the
content validator against the live local corpus (`data/memorize.db`).

## Before → after

| Check | Before | After |
|---|---:|---:|
| `validate_hebrew_learning_content.py` issues | 547 | **0** |
| True/false practice rows | 504 | **0** |
| Verb `parse` prompts that printed the answer as an example | 42 | **0** |
| Duplicate typing question groups with conflicting answers | 3 | **0** |
| Vocabulary headwords missing niqqud | 265 | **0** |
| Vocabulary lessons missing gloss/transliteration | 0 | 0 |
| Vocabulary root labels conflicting with their descriptions | 38 | **0** |
| Practice items total | 4373 | 4223 |

## 1. Vocabulary identity and form repair

`scripts/repair_hebrew_vocabulary_identity.py` (dry-run/apply, idempotent)
reconciles each vocabulary lesson with its aligned Strong's base and OSHB
occurrence:

- **Repurposed homograph-collision lessons** using exact OSHB occurrences:
  - `vocab_אסתר_421` → Esther (H635), not סָתַר "hide" (H5641)
  - `vocab_עשו_336` → Esau (H6215), not עָשָׂה "do" (H6213)
  - `vocab_שאלה_480` → Sheol (H7585), not Saul (H7586)
  - `vocab_דד_493` → דּוֹד "beloved/uncle" (H1730), not David (H1732)
  - `vocab_חסדך_145` → חֶסֶד "steadfast love" (H2617) with Exo 34:6 example
    (the old Lev 20:17 occurrence was the homonym "shameful thing")
- **53 reviewed lesson fixes** replacing mismatched identity, gloss,
  description, transliteration, root, explanation, key points, and worked
  examples. Examples of corrected contradictions:
  | Lesson | Was | Now |
  |---|---|---|
  | `vocab_בתוך_96` | `בתוך — Pare` | `בְּתוֹךְ — in the midst of / among / within` |
  | `vocab_והטה_499` | `והטהרו — Neighings` | `טָהֵר — to be clean / pure / purify` |
  | `vocab_מעמו_365` | `מעמו — 5973 b` | `מֵעִמּוֹ — from him / with him` |
  | `vocab_מאת_64` | `מֵאֵת — from …` under H3967 (hundred) | `מֵאָה — hundred` |
  | `vocab_בעדו_348` | `חַלּוֹן — window` under H1157 (behind/for) | `בְּעַד — behind / through / for` |
  | `vocab_בקר_304` | description copied from "ear" | ox / cattle / herd (H1241) |
  | `vocab_גד_388` | description copied from "El" | Gad (H1410) |
  | `vocab_עשה_13` | description copied from "bara/create" | to make / do (H6213) |
  | `vocab_שמנה_434` | description copied from "Shalom" | eight (H8083) |
  | `vocab_יעיר_431` | "to rouse" under H5785 (skin) | `עוֹר — skin / hide / leather` |
  | `vocab_ברוך_144` | `בָּרַךְ` glossed "blessed" | `בָּרוּךְ — blessed` (passive participle) |
  | `vocab_אתם_138` | masculine plural gloss on a 2fp occurrence | `אַתֵּנָה — you (f. pl.)` |
  | `vocab_יום_34`, `vocab_כאשר_51` | `Days`, `834 d` | `יוֹם — day / time`, `כַּאֲשֶׁר — when / as / that / because` |
- **Pointing:** every remaining unpointed headword was pointed from its
  `H{base}` citation, aligned source row, or exact pointed occurrence.
- **Transliteration:** 72 stale inflected-example transliterations (e.g.
  `אָב` + `aviv`, `אֹזֶן` + `ozno`, `בֵּן` + `vanim`, `עַיִן` + `enekhem`,
  `שָׁמַע` + `shamati`) were replaced with the displayed headword's form.
- **Roots:** root labels were reconciled from lesson descriptions; 0 mismatches
  remain.
- **Audio:** the 53 changed node recordings were regenerated locally from their
  new pointed headwords via the tracked list
  `scripts/hebrew-vocabulary-audio-repair.json`:
  ```sh
  venv-align/bin/python scripts/generate_word_audio.py \
    --words-file scripts/hebrew-vocabulary-audio-repair.json --apply --force
  ```
- **Practice:** affected lessons were rebuilt/updated so no stale prompt,
  option, or answer remains (e.g. `Pare`, `Endureth`, `aviv`).

## 2. Legacy practice-bank cleanup

`scripts/repair_hebrew_practice_quality.py` (dry-run/apply, idempotent):

- **492 verse-presence true/false items** (226 remaining paired nodes after
  vocabulary repair) were converted to 4-option multiple choice
  `"Which of these words appears in Genesis 1:1?"`. Correct option is the
  aligned token; three foils are corpus-verified absent from the verse. Then
  `seed_comprehension.py --apply` restored the same MC format for 30 vocabulary
  nodes whose old T/F happened to be rebuilt with new identity. Total
  presence MC items: 256.
- **10 hand-verified Genesis 1 meaning claims** were converted into 6
  four-option MC items `"Which statement is true of Genesis 1:1?"`, keeping the
  true claim plus verified-false distractor claims and the `[hand-verified]`
  provenance marker.
- **2 rule T/F items** (`transliteration_guide`, `wayyiqtol_recognition`)
  became 4-option MC questions.
- **41 verb-parse prompts** with `(e.g. 'Hiphil')` examples were rewritten to
  remove the answer leak; the prompt now asks only for binyan/form/person
  without printing an example answer.
- **3 duplicate typing groups** (`weak_doubly`, `weak_final_aleph`,
  `weak_initial_aleph`) were split into unambiguous prompts for perfect 3ms and
  imperfect 3ms forms.
- One gloss-rotation leak (`vocab_קדוש_295` prompt quoting "holy One") was
  rewritten.

Future seeding no longer reintroduces these classes:
`seed_comprehension.py` now emits 4-option MC, `seed_hebrew_learning_gaps.py`
uses MC rule questions and the non-leaking קדוש prompt, `seed_verb_parse.py`
omits the answer example, and `seed_production.py` de-duplicates repeated
question texts. `seed_hebrew_all.sh` runs both repair scripts before validation.

## 3. Reading-lesson metadata

A follow-up reading audit compared all 30 `read_*` lessons with
`scripture.db`:

- `read_zec8` was still seeded under the invalid book id `zec` (corpus uses
  `zech`), leaving its explanation/key points at **0 verses** and an empty
  preview even after the earlier one-off practice fix. It now reports 23 verses,
  `zech.8`, a real verse preview, and matching practice references.
- `read_exo12` reported **50** verses because the reading seeder capped chapter
  reads with `LIMIT 50`; Exodus 12 has **51**. Removed the cap from
  `seed_hebrew_reading.py` (and the same cap in `generate_sentence_cloze.py`),
  and repaired the lesson/practice to 51.
- `scripts/repair_hebrew_reading_metadata.py` (dry-run/apply) recomputes reading
  explanation counts, key points, worked examples, previews, node descriptions,
  and count/reference practice answers from the verse corpus. All 26 `read_*`
  chapter lessons now agree; second run reports 0 repairs.
- `seed_hebrew_reading.py` fixed (`zech` entry/book map, uncapped chapter read)
  and the repair is wired into `seed_hebrew_all.sh` before validation.

## Verification

- `python3 scripts/validate_hebrew_learning_content.py` → passes.
- `python3 -m pytest -q` → **599 passed, 1 skipped, 24 deselected**.
- `npm run test:unit --prefix frontend` → **581 passed** (no frontend changes
  in this content pass).
- New regression tests: `tests/test_hebrew_practice_quality.py` checks live
  validator cleanliness, no true/false rows, no parse prompt leaks, pointed
  vocab headwords, non-empty gloss/transliteration, root/description agreement,
  and reading lesson counts against the verse corpus.
- Seed scripts recompiled; `seed_hebrew_learning_gaps.py` reapplied to a copy
  validates cleanly; `repair_hebrew_vocabulary_identity.py` second apply makes
  no content/practice changes.

## Remaining

- Vocabulary descriptions sourced from Strong's remain terse/technical in
  places; the 53 repaired lessons and swapped lessons now read as learner-facing
  prose, but a future editorial pass can rewrite the remaining raw-Strong's
  descriptions without changing identity.
- Verse-presence MC foils are corpus-verified absent from the verse, but their
  glosses are not shown in the choice (options are Hebrew words); review the
  local audit page if a specific item needs a friendlier context frame.
