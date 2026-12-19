# Hebrew flashcard media vs other decks

How ScriptureEngine's pictures and audio compare to common Hebrew decks.
Based on web search Dec 2026 and the local `word_images` catalog
(447 wikimedia, 7 openverse).

## What other decks do

- **Ross Biblical Hebrew w/ audio (AnkiWeb):** human audio per word.
- **Hackett 950+ cards (Anki forums):** picture cards where available,
  audio if available. Coverage is partial, not every card.
- **Fluent Forever model deck:** learner picks their own image + sound per
  word. Personal images stick better than stock photos. Minimal-pair audio
  for pronunciation.
- **Memrise Hebrew:** short native-speaker video/audio + a visual memory
  trick attached to each word.
- **Quizlet / Flashcardo:** mostly Hebrew ↔ English text; images optional.
- **According to Their Kinds picture dictionary:** curated biblical-era
  drawings for concrete nouns, not auto-matched stock.

Common rule across all of them: picture/audio help recall, but they stay
off the graded prompt. An image on the front is a separate picture→word
direction; audio on the front of a meaning card leaks nothing, audio of
the answer on a listening card is the test.

## Where ScriptureEngine matches

- Pictures/diagrams are answer-side only. New visuals never create a
  picture-prompt direction and never change FSRS scheduling.
- Pronunciation guides + mouth hints + audio replay on the back, same as
  Anki Extra-field practice.
- Verse context under the card, like Hackett's example sentences.
- Local audit page reads the same lookup the app uses, so what you check
  is what learners get.

## Where we differ (quality risks to check)

1. **Auto-matched stock can miss the sense.** Example already found in
   review: נָתַן (to give) matches “Give me liberty, or give me death!”
   — English wordplay, not giving. Other decks avoid this by curating or
   letting the learner choose. Flag these as Needs fix.
2. **Verbs get diagrams, not photos.** This is intentional (a photo of
   “give” teaches nothing). Fluent Forever does the same with scenes.
   Check the caption matches the gloss sense, not just the root.
3. **Audio is mixed source.** The app now prefers the stored lesson/letter
   clip (one consistent voice per headword), falls back to exact verse
   word-timestamp/alignment slices, and never substring-matches an alignment.
   Anki-imported human audio still ranks first when present. Remaining clips
   can still differ in voice/tense; flag those in the review page.
4. **Roots show family trees, patterns show minimal pairs.** No major deck
   does this built-in; it is closer to a grammar chart than a flashcard.
   Check the two forms really contrast the pattern.

## What to flag in review

- Photo shows wrong sense, English pun, modern object for ancient word.
- Audio cuts off, wrong word, or markedly different voice from siblings.
- Diagram caption does not match the gloss on that card.
- Attribution missing (all catalog images must keep it).

Unreviewed catalog matches are not trusted. A full contact-sheet review
(2026-12-19, `docs/hebrew-media-audit.md`) found only 35 of 454 catalog files
were safe literal matches; those 35 are allowlisted and the other 390 fail
closed for learners while remaining visible in the review page. The audit
script now counts `unverifiedCatalog` separately from `authored` and
`reviewedCatalog`.
