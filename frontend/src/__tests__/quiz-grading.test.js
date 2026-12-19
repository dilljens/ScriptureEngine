import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import CardRenderer from '../components/CardRenderer'
import {
  ANSWER_MODES,
  answerModeForQuestion,
  getChoiceFeedback,
  gradeQuizAnswer,
  shuffled,
} from '../lib/quiz-grading'

describe('canonical quiz grading', () => {
  const options = ['Aleph', 'Bet', 'Gimel']

  it('resolves a stored choice label when the submitted answer is an index', () => {
    expect(gradeQuizAnswer({
      answer: 1,
      correctAnswer: 'Bet',
      options,
      mode: ANSWER_MODES.CHOICE_INDEX,
    })).toBe(true)
  })

  it('does not treat a choice index as free text', () => {
    expect(gradeQuizAnswer({
      answer: 1,
      correctAnswer: 'Bet',
      options,
      mode: ANSWER_MODES.FREE_TEXT,
    })).toBe(false)
  })

  it('honors explicit free-text mode even when options are present', () => {
    const question = {
      type: 'multiple_choice',
      options,
      answer_mode: ANSWER_MODES.FREE_TEXT,
    }

    expect(answerModeForQuestion(question)).toBe(ANSWER_MODES.FREE_TEXT)
    expect(gradeQuizAnswer({
      answer: 'write in answer',
      correctAnswer: 'write in answer',
      options,
      mode: answerModeForQuestion(question),
    })).toBe(true)
    expect(gradeQuizAnswer({
      answer: 0,
      correctAnswer: 'write in answer',
      options,
      mode: answerModeForQuestion(question),
    })).toBe(false)
  })

  it('renders a text input instead of option-index controls for explicit free text', () => {
    const html = renderToStaticMarkup(React.createElement(CardRenderer, {
      card: {
        id: 'free-text-with-options',
        type: 'drill',
        data: {
          question: 'Explain the answer in your own words',
          options,
          correct: 'A written answer',
          answer_mode: ANSWER_MODES.FREE_TEXT,
        },
      },
      showAnswer: false,
    }))

    expect(html).toContain('<input')
    expect(html).not.toContain('Aleph')
    expect(html).not.toContain('Bet')
  })

  it('keeps correct choice feedback mutually exclusive from incorrect feedback', () => {
    const feedback = getChoiceFeedback({
      answer: 1,
      optionIndex: 1,
      correctAnswer: 'Bet',
      options,
    })

    expect(feedback.isAnswerCorrect).toBe(true)
    expect(feedback.isCorrectOption).toBe(true)
    expect(feedback.isIncorrectSelection).toBe(false)
  })

  it('marks only a wrong selected option red', () => {
    const feedback = getChoiceFeedback({
      answer: 0,
      optionIndex: 0,
      correctAnswer: 'Bet',
      options,
    })

    expect(feedback.isAnswerCorrect).toBe(false)
    expect(feedback.isCorrectOption).toBe(false)
    expect(feedback.isIncorrectSelection).toBe(true)
  })
})

describe('cloze proclitic tolerance (verse blanks)', () => {
  it('accepts the bare word for a prefixed verse form', () => {
    expect(gradeQuizAnswer({
      answer: 'חנה', correctAnswer: 'ולחנה', questionType: 'cloze',
    })).toBe(true)
    expect(gradeQuizAnswer({
      answer: 'ולחנה', correctAnswer: 'חנה', questionType: 'cloze',
    })).toBe(true)
  })

  it('still rejects suffix/person errors and unrelated words', () => {
    expect(gradeQuizAnswer({
      answer: 'שמעו', correctAnswer: 'שמע', questionType: 'cloze',
    })).toBe(false)
    expect(gradeQuizAnswer({
      answer: 'מלך', correctAnswer: 'שלום', questionType: 'cloze',
    })).toBe(false)
  })

  it('does not leak leniency into typing/recall', () => {
    expect(gradeQuizAnswer({
      answer: 'חנה', correctAnswer: 'ולחנה', questionType: 'typing',
    })).toBe(false)
    expect(gradeQuizAnswer({
      answer: 'חנה', correctAnswer: 'ולחנה',
    })).toBe(false)
  })
})

describe('shuffled presentation order', () => {
  it('keeps every option exactly once', () => {
    const options = ['Aleph', 'Bet', 'Gimel', 'Dalet']
    for (let i = 0; i < 20; i++) {
      expect([...shuffled(options)].sort()).toEqual([...options].sort())
    }
  })

  it('is deterministic for the same stub and varies across seeds', () => {
    const options = ['a', 'b', 'c', 'd']
    expect(shuffled(options, () => 0)).toEqual(shuffled(options, () => 0))
    expect(shuffled(options, () => 0)).not.toEqual(shuffled(options, () => 0.9999))
  })

  it('does not mutate its input', () => {
    const options = Object.freeze(['a', 'b', 'c'])
    expect(() => shuffled(options)).not.toThrow()
    expect(options).toEqual(['a', 'b', 'c'])
  })
})
