/**
 * Preview masking for verse memorization review.
 *
 * Learning stages, most help → least:
 *   full_text     — the whole verse
 *   fade_words    — N% of words in FULL, the rest as first letters
 *                   (levels 25/50/75/100): the graduated middle stage
 *   first_letters — first letter of N% of words (levels 25/50/75/100)
 *   none          — reference only, pure recall
 * (mirrors web/routes/memorize.py)
 *
 * Which words are revealed is RANDOM per presentation (same count every
 * time, so the hint level — and therefore the FSRS rating cap — is
 * unchanged). Pass a stub `rand` in tests for deterministic output.
 *
 * Hidden words render as ___ so positions are preserved.
 * Revealed words show just their first letter (classic first-letter drill).
 */

export const PREVIEW_LEVELS = [0, 25, 50, 75, 100]

export function autoPreviewLevel(mastery = 0, attempts = 0) {
  if (!attempts) return 100
  if (mastery < 0.3) return 100
  if (mastery < 0.5) return 75
  if (mastery < 0.7) return 50
  if (mastery < 0.9) return 25
  return 0
}

function firstLetterOf(word) {
  const m = (word || '').match(/[A-Za-z\u00C0-\u024F\u0370-\u03FF\u0590-\u05FF]/)
  return m ? m[0] : (word || '')[0] || ''
}

/** Fisher-Yates: pick k distinct indices out of n using rand. */
export function pickIndices(n, k, rand = Math.random) {
  const count = Math.max(0, Math.min(n, k))
  const idx = Array.from({ length: n }, (_, i) => i)
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    ;[idx[i], idx[j]] = [idx[j], idx[i]]
  }
  return new Set(idx.slice(0, count))
}

/** Random reveal of pct% of words (same count as the old even spread). */
export function firstLetterMask(text, pct, rand = Math.random) {
  if (!text) return ''
  const words = text.split(/\s+/).filter(Boolean)
  if (pct >= 100) return words.map(firstLetterOf).join(' ')
  if (pct <= 0) return ''
  const shown = pickIndices(words.length, Math.floor(words.length * pct / 100), rand)
  return words.map((w, i) => (shown.has(i) ? firstLetterOf(w) : '___')).join(' ')
}

/** Fade mask: pct% of words shown in FULL (random subset, same count as the
 *  old evenly-spread pattern), the rest as first letters.
 *  100 ≈ full text, 0 ≈ first-letters-only. */
export function fadeMask(text, pct, rand = Math.random) {
  if (!text) return ''
  const words = text.split(/\s+/).filter(Boolean)
  if (pct >= 100) return text
  if (pct <= 0) return words.map(firstLetterOf).join(' ')
  const full = pickIndices(words.length, Math.floor(words.length * pct / 100), rand)
  return words.map((w, i) => (full.has(i) ? w : firstLetterOf(w))).join(' ')
}

/** Human-readable note about how the current preview caps the rating. */
export function previewCapNote(mode, level) {
  if (mode === 'full_text') return 'Full text shown — counts at most as Hard'
  if (mode === 'fade_words' && (level || 0) >= 100) return 'Nearly full text — counts at most as Hard'
  if (mode === 'fade_words') return `Fading at ${level}% — Easy counts as Good`
  if (mode === 'first_letters' && (level || 0) >= 75) return `Hints at ${level}% — Easy counts as Good`
  return null
}
