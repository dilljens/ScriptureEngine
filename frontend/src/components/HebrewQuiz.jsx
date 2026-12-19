import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import HebrewKeyboard from './HebrewKeyboard'
import HebrewPrompt from './HebrewPrompt'
import { containsHebrew } from '../lib/hebrew-utils'
import { reportIdleAnswer } from './HebrewIdleBar'
import {
  ANSWER_MODES,
  answerModeForQuestion,
  shuffled,
} from '../lib/quiz-grading'
import { currentSessionToken, hebrewSessionUser } from '../api'
/**
 * HebrewQuiz — cumulative interleaved quiz from recently studied material.
 *
 * Fetches mixed-category questions from /api/v1/hebrew/quiz (or a per-lesson
 * quiz from /api/v1/hebrew/lesson/{nodeId}/quiz when nodeId is provided),
 * presents them one at a time with timers, shows results at the end.
 */
const TYPE_COLORS = {
  multiple_choice: 'border-indigo-200 dark:border-indigo-800 bg-indigo-50 dark:bg-indigo-900/20',
  cloze: 'border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-900/20',
  transliteration: 'border-cyan-200 dark:border-cyan-800 bg-cyan-50 dark:bg-cyan-900/20',
  true_false: 'border-purple-200 dark:border-purple-800 bg-purple-50 dark:bg-purple-900/20',
  recall: 'border-teal-200 dark:border-teal-800 bg-teal-50 dark:bg-teal-900/20',
  typing: 'border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-900/20',
  contrast: 'border-orange-200 dark:border-orange-800 bg-orange-50 dark:bg-orange-900/20',
  discourse_function: 'border-teal-200 dark:border-teal-800 bg-teal-50 dark:bg-teal-900/20',
  syntax_parse: 'border-sky-200 dark:border-sky-800 bg-sky-50 dark:bg-sky-900/20',
  parse: 'border-lime-200 dark:border-lime-800 bg-lime-50 dark:bg-lime-900/20',
  dictation: 'border-yellow-200 dark:border-yellow-800 bg-yellow-50 dark:bg-yellow-900/20',
}

const CATEGORY_BADGES = {
  word: { bg: 'bg-green-100 dark:bg-green-900/30', text: 'text-green-700 dark:text-green-300', label: 'Vocab' },
  grammar: { bg: 'bg-rose-100 dark:bg-rose-900/30', text: 'text-rose-700 dark:text-rose-300', label: 'Grammar' },
  verb: { bg: 'bg-purple-100 dark:bg-purple-900/30', text: 'text-purple-700 dark:text-purple-300', label: 'Verb' },
  phrase: { bg: 'bg-yellow-100 dark:bg-yellow-900/30', text: 'text-yellow-700 dark:text-yellow-300', label: 'Phrase' },
}

function getTimeLimit(q) {
  if (!q) return 15
  const wordCount = (q.question || '').split(/\s+/).filter(Boolean).length
  let base = { multiple_choice: 8, true_false: 6, transliteration: 15, cloze: 20, parse: 20, dictation: 20, discourse_function: 25, syntax_parse: 25 }[q.type] || 12
  const wordBonus = Math.max(0, Math.floor((wordCount - 10) / 5)) * 2
  return Math.round(base + wordBonus)
}

/**
 * Read only a per-answer boolean from the progress response. The progress
 * endpoint also returns cumulative counters, so numeric `correct` values are
 * deliberately ignored here.
 */
export function getAuthoritativeCorrect(payload) {
  const envelope = payload && typeof payload === 'object' ? payload : {}
  const data = envelope.data && typeof envelope.data === 'object' ? envelope.data : envelope
  const candidates = [
    data.is_correct,
    data.isCorrect,
    data.correct,
    data.grading,
    data.grading?.is_correct,
    data.grading?.isCorrect,
    data.grading?.correct,
    data.grading?.result?.is_correct,
    data.grading?.result?.isCorrect,
    data.grading?.result?.correct,
    data.result?.is_correct,
    data.result?.isCorrect,
    data.result?.correct,
    envelope.is_correct,
    envelope.isCorrect,
    envelope.grading?.is_correct,
    envelope.grading?.isCorrect,
    envelope.grading?.correct,
  ]
  return candidates.find(value => typeof value === 'boolean') ?? null
}

/** Submit an issued answer and return a server result when one is provided. */
export async function submitHebrewProgress(progress) {
  try {
    const response = await fetch('/api/v1/hebrew/progress', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(currentSessionToken() ? { Authorization: `Bearer ${currentSessionToken()}` } : {}),
      },
      body: JSON.stringify(progress),
    })
    if (response?.ok === false) return null
    return getAuthoritativeCorrect(await response.json())
  } catch {
    return null
  }
}

/**
 * Submit an answer and also return corrective feedback (correct answer +
 * explanation). Grading is still server-authoritative; the feedback fields are
 * only sent after grading, so they cannot leak into a production question.
 */
export async function submitHebrewProgressDetailed(progress) {
  try {
    const response = await fetch('/api/v1/hebrew/progress', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(currentSessionToken() ? { Authorization: `Bearer ${currentSessionToken()}` } : {}),
      },
      body: JSON.stringify(progress),
    })
    if (response?.ok === false) return null
    const payload = await response.json()
    const correct = getAuthoritativeCorrect(payload)
    const data = payload?.data && typeof payload.data === 'object' ? payload.data : payload
    return {
      correct,
      correctAnswer: data?.correct_answer ?? '',
      explanation: data?.explanation ?? '',
    }
  } catch {
    return null
  }
}

export default function HebrewQuiz({ count = 8, onComplete, onBack, onOpenLesson, nodeId, mode = 'mc' }) {
  const isMental = mode === 'mental'
  // Two quiz options (general entry only): General Review follows the FSRS
  // schedule; Next Lesson teaches one card then asks 2 different questions.
  const [quizKind, setQuizKind] = useState('general')
  const [card, setCard] = useState(null)
  const [questions, setQuestions] = useState([])
  const [idx, setIdx] = useState(0)
  const [answers, setAnswers] = useState({})
  const [submitted, setSubmitted] = useState({})
  const [results, setResults] = useState({ correct: 0, total: 0 })
  const [done, setDone] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [showKeyboard, setShowKeyboard] = useState(false)
  const [timeLeft, setTimeLeft] = useState(null)
  const [missedItems, setMissedItems] = useState([])
  const [submissionError, setSubmissionError] = useState('')
  const [feedback, setFeedback] = useState({}) // idx -> {correct, correctAnswer, explanation}
  // Mental mode: think the answer, reveal, self-assess. The client is the
  // grader here, so "I knew it" submits the correct answer (server confirms
  // and advances FSRS) and "I missed it" submits a miss.
  const [revealedMental, setRevealedMental] = useState({})
  const timerRef = useRef(null)
  const startRef = useRef(null)
  const questionStartRef = useRef(Date.now())
  const answersRef = useRef(answers)
  const submittedRef = useRef(submitted)
  // Missed items are re-asked once before the session ends: capitalises on the
  // finding that unsuccessful retrieval attempts enhance later learning, and
  // closes the correction loop immediately instead of days later via FSRS.
  const retryRef = useRef([])
  const retriedRef = useRef(false)

  useEffect(() => { answersRef.current = answers }, [answers])
  useEffect(() => { submittedRef.current = submitted }, [submitted])

  const quizUrl = nodeId
    ? `/api/v1/hebrew/lesson/${encodeURIComponent(nodeId)}/quiz?count=${count}&mode=${mode}`
    : quizKind === 'next'
      ? '/api/v1/hebrew/next-lesson'
      : `/api/v1/hebrew/quiz?count=${count}&mode=review`

  useEffect(() => {
    let cancelled = false
    const loadQuiz = async () => {
      await hebrewSessionUser()
      if (cancelled) return
      try {
        const token = currentSessionToken()
        const response = await fetch(quizUrl, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        })
        const d = await response.json()
        if (cancelled) return
        if (d.ok && d.data?.questions?.length > 0) {
          setQuestions(d.data.questions)
          setCard(d.data.card || null)
          startRef.current = Date.now()
        } else {
          setError('No questions available. Study some lessons first!')
        }
      } catch {
        if (!cancelled) setError('Failed to load quiz')
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    loadQuiz()
    return () => { cancelled = true }
  }, [quizUrl])

  const current = questions[idx]
  // Shuffle answer order per question so position can't be memorized.
  // Stored answers stay indexes into THIS array; the server receives the
  // chosen label text (see submitAnswer), so grading is order-independent.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const displayOptions = useMemo(() => shuffled(current?.options ?? []), [current])

  const submitAnswer = useCallback(async (timedOut = false) => {
    if (submittedRef.current[idx] !== undefined) return
    const questionIndex = idx
    const question = current
    const ans = answersRef.current[questionIndex]
    const answerMode = answerModeForQuestion(question || {})
    setSubmissionError('')
    submittedRef.current = { ...submittedRef.current, [questionIndex]: null }
    // Report progress — /hebrew/progress feeds the FSRS review state, so every
    // quiz answer is retrieval practice that schedules the next review.
    let authoritativeCorrect = null
    if (question?.node_id && question.question_id !== undefined && question.question_id !== null) {
      const token = currentSessionToken()
      // The server shuffles MC options per request, so a submitted INDEX is
      // meaningless to it — post the chosen label TEXT (order-independent).
      // The index stays in answers[] for local UI (highlight/display).
      const postAnswer = answerMode === ANSWER_MODES.CHOICE_INDEX && typeof ans === 'number'
        ? (displayOptions?.[ans] ?? ans ?? '')
        : (ans ?? '')
      const progress = {
        node_id: question.node_id,
        user_id: await hebrewSessionUser(),
        session_token: token,
        question_id: question.question_id,
        answer: postAnswer,
        answer_mode: answerMode,
      }
      const res = await submitHebrewProgressDetailed(progress)
      authoritativeCorrect = res ? res.correct : null
      if (res) setFeedback(prev => ({ ...prev, [questionIndex]: res }))
    }
    if (authoritativeCorrect === null) {
      const pending = { ...submittedRef.current }
      delete pending[questionIndex]
      submittedRef.current = pending
      setSubmitted(previous => {
        const next = { ...previous }
        delete next[questionIndex]
        return next
      })
      setSubmissionError('Could not verify this answer. Please try again.')
      return
    }
    const correct = typeof authoritativeCorrect === 'boolean' ? authoritativeCorrect : null
    submittedRef.current = { ...submittedRef.current, [questionIndex]: correct }
    setSubmitted(prev => ({ ...prev, [questionIndex]: correct }))
    setResults(prev => ({ correct: prev.correct + (correct ? 1 : 0), total: prev.total + 1 }))
    // Feed the Aleph-to-Revelation adaptive loop (tap Ohr + tune difficulty).
    // Grading stays server-authoritative; this is economy only.
    if (correct !== null) reportIdleAnswer(correct, Date.now() - questionStartRef.current, {
      source: 'quiz', qtype: question?.type, nodeId: question?.node_id,
    })
    if (correct !== true) {
      setMissedItems(prev => [...prev, { ...question, quizIndex: questionIndex, yourAnswer: ans || '(timed out)' }])
      // Queue for one in-session retry (deduped by question id).
      if (question && !retryRef.current.some(q => q.question_id === question.question_id)) {
        retryRef.current.push(question)
      }
    }
  }, [idx, current])

  // Per-question timer (1s tick, not 200ms — avoids re-render while typing).
  // If the user has typed something, never force-submit: show overtime and let
  // them submit manually so a slow type doesn't wipe their answer.
  // Also stamps per-question start time for the idle game's adaptive loop.
  useEffect(() => {
    questionStartRef.current = Date.now()
    if (!current || done || submitted[idx] !== undefined) return
    const limit = getTimeLimit(current)
    setTimeLeft(limit)
    if (timerRef.current) clearInterval(timerRef.current)
    const start = Date.now()
    timerRef.current = setInterval(() => {
      const elapsed = (Date.now() - start) / 1000
      const remaining = Math.max(0, Math.ceil(limit - elapsed))
      setTimeLeft(remaining)
      if (remaining <= 0) {
        clearInterval(timerRef.current)
        const typed = answersRef.current[idx]
        if (typed !== undefined && typed !== '' && typed !== null) return
        submitAnswer(true)
      }
    }, 1000)
    return () => { if (timerRef.current) clearInterval(timerRef.current) }
  }, [idx, done, current, submitted, submitAnswer])

  const nextQuestion = () => {
    if (submitted[idx] === null) return
    if (idx < questions.length - 1) {
      setIdx(prev => prev + 1)
      setTimeLeft(null)
      return
    }
    // End of round: re-ask everything missed, exactly once.
    if (!retriedRef.current && retryRef.current.length > 0) {
      retriedRef.current = true
      const retries = retryRef.current.slice()
      retryRef.current = []
      setQuestions(q => [...q, ...retries])
      setIdx(prev => prev + 1)
      setTimeLeft(null)
      return
    }
    setDone(true)
    onComplete?.(results)
  }

  const submitMental = (value) => {
    answersRef.current = { ...answersRef.current, [idx]: value }
    setAnswers(prev => ({ ...prev, [idx]: value }))
    submitAnswer()
  }

  const setAnswer = (value) => {
    setAnswers(prev => ({ ...prev, [idx]: value }))
  }

  // Multiple-choice submits on selection — one tap, no Submit button.
  // Text input and mental-recall keep their explicit submit paths.
  const chooseAndSubmit = (i) => {
    if (submittedRef.current[idx] !== undefined) return
    answersRef.current = { ...answersRef.current, [idx]: i }
    setAnswers(prev => ({ ...prev, [idx]: i }))
    submitAnswer()
  }

  if (loading) return (
    <div className="max-w-2xl mx-auto px-6 py-12 text-center">
      <div className="animate-pulse space-y-4">
        <div className="h-6 bg-neutral-200 dark:bg-neutral-700 rounded w-1/3 mx-auto" />
        <div className="h-32 bg-neutral-100 dark:bg-neutral-800 rounded-xl" />
      </div>
    </div>
  )

  if (error) return (
    <div className="max-w-2xl mx-auto px-6 py-12 text-center">
      <p className="text-sm text-neutral-500 dark:text-neutral-400 mb-4">{error}</p>
      <button onClick={onBack} className="text-sm text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer">← Back</button>
    </div>
  )

  if (done) {
    const pct = Math.round((results.correct / Math.max(results.total, 1)) * 100)
    return (
      <div className="max-w-2xl mx-auto px-6 py-8">
        <div className="p-8 rounded-xl bg-white dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 text-center">
          <div className="text-4xl mb-4">{pct >= 80 ? '🎉' : pct >= 50 ? '💪' : '📚'}</div>
          <h2 className="text-xl font-semibold text-neutral-800 dark:text-neutral-200 mb-2">Quiz Complete!</h2>
          <p className="text-sm text-neutral-500 dark:text-neutral-400 mb-6">
            {results.correct} / {results.total} correct ({pct}%)
          </p>
          <div className="h-2 rounded-full bg-neutral-200 dark:bg-neutral-700 overflow-hidden mb-6 max-w-xs mx-auto">
            <div className={`h-full rounded-full transition-all ${pct >= 80 ? 'bg-green-500' : pct >= 50 ? 'bg-amber-500' : 'bg-red-500'}`}
              style={{ width: `${pct}%` }} />
          </div>

          {missedItems.length > 0 && (
            <div className="mb-6 text-left">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400 mb-3">
                Review Missed Items ({missedItems.length})
              </h3>
              <div className="space-y-2">
                {missedItems.map((m, i) => (
                  <div key={i} className="p-3 rounded-lg bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800">
                    <div className="flex items-center justify-between">
                      <span className="text-xs text-neutral-700 dark:text-neutral-300">{m.question}</span>
                      <div className="flex items-center gap-2">
                        <span className="text-[9px] px-1.5 py-0.5 rounded bg-neutral-100 dark:bg-neutral-700 text-neutral-500">
                          {CATEGORY_BADGES[m.category]?.label || m.category}
                        </span>
                        {m.node_id && (
                          <button onClick={() => onOpenLesson?.(m.node_id)}
                            className="text-[10px] text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer">
                            Study
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="text-[10px] text-neutral-500 dark:text-neutral-400 mt-1">
                       Server grading marked this answer incorrect.
                      {m.yourAnswer && <span> · Your answer: <span className="text-red-500">{m.yourAnswer}</span></span>}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="flex gap-3 justify-center">
            <button onClick={onBack}
              className="px-6 py-2.5 rounded-xl bg-neutral-100 dark:bg-neutral-700 text-neutral-700 dark:text-neutral-300 text-sm font-medium cursor-pointer hover:bg-neutral-200 dark:hover:bg-neutral-600 transition-colors">
              {nodeId ? '← Back to Lesson' : '← Back to Lessons'}
            </button>
             <button onClick={() => { setDone(false); setIdx(0); setAnswers({}); answersRef.current = {}; setSubmitted({}); submittedRef.current = {}; setResults({ correct: 0, total: 0 }); setMissedItems([]); setSubmissionError(''); setLoading(true); setError(null); fetch(quizUrl, { headers: currentSessionToken() ? { Authorization: `Bearer ${currentSessionToken()}` } : {} }).then(r => r.json()).then(d => { if (d.ok) setQuestions(d.data.questions); setLoading(false) }).catch(() => setError('Failed')) }}
              className="px-6 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-medium cursor-pointer transition-colors">
              🔄 New Quiz
            </button>
          </div>
        </div>
      </div>
    )
  }

  if (!current) return null

  const currentAnswerMode = answerModeForQuestion(current)
  const currentIsTextInput = currentAnswerMode === ANSWER_MODES.FREE_TEXT
  const answered = typeof answers[idx] === 'string'
    ? answers[idx].trim().length > 0
    : answers[idx] !== undefined && answers[idx] !== null
  const showResult = submitted[idx] !== undefined
  const displayedAnswer = currentAnswerMode === ANSWER_MODES.CHOICE_INDEX
    ? displayOptions?.[answers[idx]]
    : answers[idx]

  return (
    <div className="max-w-2xl mx-auto px-6 py-8">
      {/* Quiz mode: General Review follows FSRS; Next Lesson teaches one card. */}
      {!nodeId && (
        <div className="flex gap-1.5 mb-4" role="group" aria-label="Quiz mode">
          {([['general', '🔁 General Review', 'Whatever FSRS says is due next'],
             ['next', '➡️ Next Lesson', 'One new card, then 2 questions']]).map(([m, label, hint]) => (
            <button key={m} title={hint} aria-pressed={quizKind === m}
              onClick={() => {
                if (quizKind === m || loading && questions.length === 0) return
                setQuizKind(m); setCard(null); setQuestions([]); setIdx(0)
                setAnswers({}); answersRef.current = {}; setSubmitted({}); submittedRef.current = {}
                setResults({ correct: 0, total: 0 }); setDone(false); setMissedItems([])
                setFeedback({}); setError(null); setLoading(true)
              }}
              className={`flex-1 min-h-[44px] px-3 rounded-lg text-xs font-medium cursor-pointer ${quizKind === m ? 'bg-indigo-600 text-white' : 'border border-neutral-200 dark:border-neutral-700 text-neutral-500'}`}>
              {label}
            </button>
          ))}
        </div>
      )}
      {/* Next-lesson card: one card's worth of info before its 2 questions. */}
      {card && (
        <div className="mb-4 p-4 rounded-xl border border-indigo-200 dark:border-indigo-800 bg-indigo-50 dark:bg-indigo-900/20">
          <div className="text-[10px] uppercase tracking-wider text-indigo-500 dark:text-indigo-400 font-semibold mb-1">
            New card · {card.category}
          </div>
          <div className="text-base font-bold text-neutral-800 dark:text-neutral-100">{card.title}</div>
          {card.description && (
            <p className="text-sm text-neutral-600 dark:text-neutral-300 mt-1 leading-relaxed">{card.description}</p>
          )}
        </div>
      )}
      {/* Header */}
      <div className="flex items-center justify-between mb-4">
        <button onClick={onBack} className="text-sm text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer">← Back</button>
        <div className="flex items-center gap-3">
          <span className="text-[10px] font-mono text-neutral-400">{idx + 1}/{questions.length}</span>
          {CATEGORY_BADGES[current.category] && (
            <span className={`text-[9px] px-1.5 py-0.5 rounded-full font-medium ${CATEGORY_BADGES[current.category].bg} ${CATEGORY_BADGES[current.category].text}`}>
              {CATEGORY_BADGES[current.category].label}
            </span>
          )}
          <span className={`text-[10px] font-mono ${timeLeft <= 3 ? 'text-red-500' : 'text-neutral-400'}`}>
            ⏱ {Math.ceil(timeLeft || 0)}s
          </span>
          <span className="text-[10px] text-neutral-400">{results.correct}/{results.total}</span>
        </div>
      </div>

      {/* Progress bar */}
      <div className="h-1.5 rounded-full bg-neutral-200 dark:bg-neutral-700 overflow-hidden mb-6">
        <div className="h-full rounded-full bg-indigo-500 transition-all" style={{ width: `${((idx + 1) / questions.length) * 100}%` }} />
      </div>

      {/* Question card */}
      <div className={`p-6 rounded-xl border-2 ${TYPE_COLORS[current.type] || 'border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-800'}`}>
        {/* Type badge */}
        <span className="text-[9px] px-1.5 py-0.5 rounded bg-white dark:bg-neutral-700 text-neutral-500 dark:text-neutral-400 uppercase tracking-wider">
          {current.type.replace(/_/g, ' ')}
        </span>

        {/* Dictation audio (R3) — the prompt is sound, not text */}
        {current.audio_url && !showResult && (
          <div className="mt-3 mb-1">
            <audio key={current.question_id || idx} controls autoPlay
              src={current.audio_url} className="w-full h-9"
              onError={(e) => { e.target.style.display = 'none' }} />
          </div>
        )}

        {/* Question text — Hebrew symbols promoted to large chips (same as
            placement): bare vowel points are invisible at body size. */}
        <HebrewPrompt text={current.question} />
        {/* Scripture context for English-prompt questions. The API attaches
            it only when prompt and answer are Hebrew-free, so it cannot
            leak — it is the verse the question is about. */}
        {current.hebrew_context && !showResult && !containsHebrew(current.question) &&
          !(displayOptions || []).some(containsHebrew) && (
          <p lang="he" dir="rtl" className="mt-3 rounded-lg bg-teal-50 dark:bg-teal-950/40 border border-teal-200 dark:border-teal-900 px-3 py-2 text-right text-xl leading-relaxed font-hebrew-biblical">
            {current.hebrew_context}
          </p>
        )}

        {/* Answer area */}
        {!showResult ? (
          <>
            {isMental && (
              <div className="space-y-3">
                {!revealedMental[idx] ? (
                  <button onClick={() => setRevealedMental(p => ({ ...p, [idx]: true }))}
                    className="w-full py-4 rounded-xl border-2 border-dashed border-indigo-300 dark:border-indigo-700 text-indigo-600 dark:text-indigo-300 text-sm font-medium cursor-pointer">
                    🧠 Think the answer in your head, then tap to reveal
                  </button>
                ) : (
                  <>
                    <div className="p-3 rounded-lg bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 text-center">
                      <div className="text-[10px] uppercase tracking-wider text-green-600 dark:text-green-400 mb-1">Answer</div>
                      <div className="text-lg font-semibold text-neutral-800 dark:text-neutral-100">{current.answer}</div>
                    </div>
                    <div className="flex gap-2">
                      <button onClick={() => submitMental(current.answer)}
                        className="flex-1 py-3 rounded-xl bg-green-600 hover:bg-green-700 text-white text-sm font-medium cursor-pointer">✓ I knew it</button>
                      <button onClick={() => submitMental('')}
                        className="flex-1 py-3 rounded-xl bg-red-500 hover:bg-red-600 text-white text-sm font-medium cursor-pointer">✗ I missed it</button>
                    </div>
                  </>
                )}
              </div>
            )}
            {!isMental && currentAnswerMode === ANSWER_MODES.CHOICE_INDEX && displayOptions?.length > 0 && (
              <div className={current.type === 'true_false' ? 'flex gap-3' : 'space-y-2'}>
                {displayOptions.map((opt, i) => (
                  <button key={i} onClick={() => chooseAndSubmit(i)}
                    aria-label={`Answer: ${opt}`}
                    className={`${current.type === 'true_false' ? 'flex-1' : 'w-full text-left'} quiz-option px-4 py-3 min-h-[44px] rounded-lg text-sm border transition-all cursor-pointer ${
                      answers[idx] === i
                        ? 'border-indigo-400 dark:border-indigo-500 bg-indigo-50 dark:bg-indigo-900/20 text-indigo-700 dark:text-indigo-300'
                        : 'border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-800 text-neutral-700 dark:text-neutral-300 hover:border-indigo-300 dark:hover:border-indigo-600'
                    }`}>
                    {opt}
                  </button>
                ))}
              </div>
            )}
            {!isMental && currentIsTextInput && (
              <div>
                <input type="text" value={answers[idx] || ''}
                  onChange={e => setAnswer(e.target.value)}
                  onFocus={() => setShowKeyboard(true)}
                  aria-label="Type your answer"
                  enterKeyHint="done"
                  placeholder={current.type === 'typing' || current.type === 'letter_name'
                    ? 'Type Hebrew characters...'
                    : 'Type your answer...'}
                  className="w-full px-4 py-3 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-800 text-neutral-800 dark:text-neutral-200 text-sm outline-none focus:border-indigo-400 dark:focus:border-indigo-500 font-hebrew-biblical"
                  dir="auto"
                  autoFocus
                />
              </div>
            )}
          </>
        ) : (
          /* Result display */
           <div role="status" aria-live="polite" className={`p-4 rounded-lg ${submitted[idx] === true
             ? 'bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800'
             : submitted[idx] === false
               ? 'bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800'
               : 'bg-neutral-50 dark:bg-neutral-900/20 border border-neutral-200 dark:border-neutral-800'}`}>
             <p className="text-sm font-medium mb-1">
               {submitted[idx] === true ? '✓ Correct!' : submitted[idx] === false ? '✗ Incorrect' : 'Unable to verify'}
             </p>
              {submitted[idx] === false && displayedAnswer && (
              <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
                Your answer: <span className="text-red-500">{displayedAnswer}</span>
              </p>
            )}
             {/* Corrective feedback: the single highest-value learning signal.
                 Shown AFTER grading, always (right or wrong) — a correct guess
                 still benefits from the explanation. */}
             {feedback[idx] && (feedback[idx].correctAnswer || feedback[idx].explanation) && (
               <div className="mt-2 pt-2 border-t border-black/5 dark:border-white/10">
                 {feedback[idx].correctAnswer && (
                   <p className="text-xs text-neutral-600 dark:text-neutral-300">
                     Correct answer: <span className="font-semibold text-green-700 dark:text-green-400">{feedback[idx].correctAnswer}</span>
                   </p>
                 )}
                 {feedback[idx].explanation && (
                   <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-1">{feedback[idx].explanation}</p>
                 )}
               </div>
             )}
           </div>
        )}
      </div>

      {/* Action buttons */}
      {submissionError && <p role="alert" className="text-center text-sm text-red-600 dark:text-red-400 mt-4">{submissionError}</p>}
      <div className="flex gap-3 mt-4">
        {showResult ? (
          <button onClick={nextQuestion} disabled={submitted[idx] === null}
            className="flex-1 py-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 disabled:cursor-wait text-white text-sm font-medium cursor-pointer transition-colors">
            {submitted[idx] === null ? 'Checking…' : idx < questions.length - 1 ? 'Next Question →' : 'See Results'}
          </button>
        ) : !isMental && currentAnswerMode !== ANSWER_MODES.CHOICE_INDEX ? (
          <button onClick={submitAnswer} disabled={!answered}
            className={`flex-1 py-3 rounded-xl text-sm font-medium cursor-pointer transition-colors ${
              answered
                ? 'bg-indigo-600 hover:bg-indigo-700 text-white'
                : 'bg-neutral-100 dark:bg-neutral-800 text-neutral-400 cursor-not-allowed'
            }`}>
            Submit Answer
          </button>
        ) : null}
      </div>

      {/* Hebrew keyboard */}
      {showKeyboard && currentIsTextInput && (
        <div className="mt-4">
          <HebrewKeyboard onCharClick={(c) => setAnswer((answers[idx] || '') + c)}
            onBackspace={() => setAnswer((answers[idx] || '').slice(0, -1))}
            onClear={() => setAnswer('')} value={answers[idx] || ''} />
          <button onClick={() => setShowKeyboard(false)}
            className="mt-2 text-xs text-neutral-400 hover:text-neutral-600 dark:hover:text-neutral-300 cursor-pointer">
            Hide keyboard
          </button>
        </div>
      )}
    </div>
  )
}
