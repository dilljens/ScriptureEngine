import { describe, expect, it } from 'vitest'
import { gradePracticeAnswer } from '../components/HebrewLessonView'
import { getAuthoritativeCorrect } from '../components/HebrewQuiz'
import { stageAttempt } from '../lib/hebrew-practice-order'

describe('Hebrew staged practice order', () => {
  it('draws a fresh random pair without repeating inside the attempt', () => {
    const pool = [11, 12, 13, 14, 15]
    for (let i = 0; i < 50; i++) {
      const attempt = stageAttempt(pool)
      expect(attempt).toHaveLength(2)
      expect(new Set(attempt).size).toBe(2)
      for (const item of attempt) expect(pool).toContain(item)
    }
  })

  it('is deterministic for the same RNG and varies across seeds', () => {
    const pool = [11, 12, 13, 14, 15]
    expect(stageAttempt(pool, 2, () => 0)).toEqual(stageAttempt(pool, 2, () => 0))
    expect(stageAttempt(pool, 2, () => 0)).not.toEqual(stageAttempt(pool, 2, () => 0.9999))
  })

  it('covers every position over many draws (no fixed rotation)', () => {
    const pool = [11, 12, 13, 14, 15]
    const seen = new Set()
    for (let i = 0; i < 200; i++) {
      for (const item of stageAttempt(pool, 1)) seen.add(item)
    }
    expect(seen).toEqual(new Set(pool))
  })

  it('handles short and empty pools', () => {
    expect(stageAttempt([])).toEqual([])
    expect(stageAttempt([11])).toEqual([11])
    const pair = stageAttempt([11, 12])
    expect(pair.sort()).toEqual([11, 12])
  })
})

describe('Hebrew practice grading', () => {
  it('grades exact multiple-choice answers', () => {
    expect(gradePracticeAnswer('Consonant doubling', 'Consonant doubling')).toBe(true)
    expect(gradePracticeAnswer('A long vowel', 'Consonant doubling')).toBe(false)
  })

  it('preserves meaningful Hebrew points while ignoring cantillation', () => {
    expect(gradePracticeAnswer('בְּרֵאשִׁית', 'בְּרֵאשִׁ֖ית')).toBe(true)
    expect(gradePracticeAnswer('שׂ', 'שׁ')).toBe(false)
    expect(gradePracticeAnswer('ב', 'בּ')).toBe(false)
    expect(gradePracticeAnswer('ָ', 'ָ')).toBe(true)
  })

  it('ignores the OSHB morpheme separator slash in typed answers', () => {
    // Typed answers are stored as unpointed skeletons; slashes are ignored on both sides.
    expect(gradePracticeAnswer('דהוא', 'דהוא')).toBe(true)
    expect(gradePracticeAnswer('ד/הוא', 'דהוא')).toBe(true)
    expect(gradePracticeAnswer('מלכא', 'מלכא')).toBe(true)
  })

  it('preserves alternative free-text answers', () => {
    expect(gradePracticeAnswer('first', 'first or second')).toBe(true)
    expect(gradePracticeAnswer('second', 'first|second')).toBe(true)
  })

  it('does not treat confidence as an answer', () => {
    expect(gradePracticeAnswer('', 'א')).toBe(false)
  })

  it('uses a returned per-answer grading boolean without mistaking counters for it', () => {
    expect(getAuthoritativeCorrect({ ok: true, data: { is_correct: true, correct: 4 } })).toBe(true)
    expect(getAuthoritativeCorrect({ ok: true, data: { grading: { is_correct: false } } })).toBe(false)
    expect(getAuthoritativeCorrect({ ok: true, data: { correct: 4 } })).toBe(null)
  })
})
