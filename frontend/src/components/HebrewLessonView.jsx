import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import CardQueue from './CardQueue'
import CardRenderer from './CardRenderer'
import HebrewQuiz, { submitHebrewProgress } from './HebrewQuiz'
import HebrewCardVisual from './HebrewCardVisual'
import { reportIdleAnswer } from './HebrewIdleBar'
import { containsHebrew, stripMorphSeparators } from '../lib/hebrew-utils'
import { stageAttempt } from '../lib/hebrew-practice-order'
import {
  ANSWER_MODES,
  answerModeForQuestion,
  gradeQuizAnswer,
  normalizeQuizAnswer,
} from '../lib/quiz-grading'
import { currentSessionToken, hebrewSessionUser } from '../api'

/** Book ID → display name mapping for user-facing verse references */
const BOOK_NAMES = {
  gen: 'Genesis', exo: 'Exodus', lev: 'Leviticus', num: 'Numbers', deu: 'Deuteronomy',
  josh: 'Joshua', judg: 'Judges', ruth: 'Ruth', '1sam': '1 Samuel', '2sam': '2 Samuel',
  '1kgs': '1 Kings', '2kgs': '2 Kings', '1chr': '1 Chronicles', '2chr': '2 Chronicles',
  ezra: 'Ezra', neh: 'Nehemiah', esth: 'Esther', job: 'Job', psa: 'Psalms',
  prov: 'Proverbs', eccl: 'Ecclesiastes', song: 'Song of Solomon',
  isa: 'Isaiah', jer: 'Jeremiah', lam: 'Lamentations', ezek: 'Ezekiel',
  dan: 'Daniel', hos: 'Hosea', joel: 'Joel', amos: 'Amos', obad: 'Obadiah',
  jonah: 'Jonah', mic: 'Micah', nah: 'Nahum', hab: 'Habakkuk',
  zeph: 'Zephaniah', hag: 'Haggai', zech: 'Zechariah', mal: 'Malachi',
  matt: 'Matthew', mark: 'Mark', luke: 'Luke', john: 'John',
  acts: 'Acts', rom: 'Romans', '1cor': '1 Corinthians', '2cor': '2 Corinthians',
  gal: 'Galatians', eph: 'Ephesians', phil: 'Philippians', col: 'Colossians',
  '1thes': '1 Thessalonians', '2thes': '2 Thessalonians',
  '1tim': '1 Timothy', '2tim': '2 Timothy', titus: 'Titus', philem: 'Philemon',
  heb: 'Hebrews', james: 'James', '1pet': '1 Peter', '2pet': '2 Peter',
  '1john': '1 John', '2john': '2 John', '3john': '3 John', jude: 'Jude', rev: 'Revelation',
  '1ne': '1 Nephi', '2ne': '2 Nephi', jacob: 'Jacob', enos: 'Enos',
  jarom: 'Jarom', omni: 'Omni', wom: 'Words of Mormon',
  mosiah: 'Mosiah', alma: 'Alma', hel: 'Helaman', '3ne': '3 Nephi',
  '4ne': '4 Nephi', morm: 'Mormon', ether: 'Ether', moro: 'Moroni',
  dc: 'D&C', moses: 'Moses', abraham: 'Abraham', jsm: 'Joseph Smith—Matthew',
  jsh: 'Joseph Smith—History', aoff: 'Articles of Faith',
}

function formatRef(book, ch, vs) {
  const name = BOOK_NAMES[book.toLowerCase()] || book
  return vs ? `${name} ${ch}:${vs}` : `${name} ${ch}`
}

/** Split text on scripture references like gen.1.1, exo.3.14 or Gen 1:1, Exo 3:14 */
function renderTextWithRefs(text, onNavigate) {
  if (!text) return text
  const hebRe = /[\u0590-\u05FF\u05B0-\u05C7]+/g
  const dotRefRe = /\b([a-z]{2,6})\.(\d+)\.(\d+)\b/gi
  const colRefRe = /\b([A-Za-z][a-z]{2,6})\s+(\d+):(\d+)\b/g
  const tokens = []
  let remaining = text

  while (remaining.length > 0) {
    const dotMatch = dotRefRe.exec(remaining)
    const colMatch = colRefRe.exec(remaining)
    hebRe.lastIndex = 0
    const hebTest = hebRe.exec(remaining)
    const hebPos = hebTest ? hebTest.index : -1
    const candidates = []
    if (dotMatch) candidates.push({ type: 'ref_dot', match: dotMatch, pos: dotMatch.index })
    if (colMatch) candidates.push({ type: 'ref_col', match: colMatch, pos: colMatch.index })
    if (hebPos >= 0) candidates.push({ type: 'hebrew', match: hebTest, pos: hebPos })

    if (candidates.length === 0) {
      tokens.push({ type: 'text', value: remaining })
      break
    }
    candidates.sort((a, b) => a.pos - b.pos)
    const first = candidates[0]
    if (first.pos > 0) tokens.push({ type: 'text', value: remaining.slice(0, first.pos) })

    if (first.type === 'ref_dot' || first.type === 'ref_col') {
      const m = first.match
      tokens.push({ type: 'ref', book: m[1], ch: m[2], vs: m[3], raw: m[0] })
      remaining = remaining.slice(m.index + m[0].length)
    } else if (first.type === 'hebrew') {
      const m = first.match
      tokens.push({ type: 'hebrew', value: m[0] })
      remaining = remaining.slice(m.index + m[0].length)
    }
    dotRefRe.lastIndex = 0
    colRefRe.lastIndex = 0
  }

  return tokens.map((t, i) => {
    if (t.type === 'text') return <span key={i}>{t.value}</span>
    if (t.type === 'ref') return (
      <button key={i}
        onClick={() => window.dispatchEvent(new CustomEvent('scripture-navigate', {
          detail: { book: t.book.toLowerCase(), chapter: parseInt(t.ch), verse: parseInt(t.vs) }
        }))}
        className="text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer font-medium"
        title={`Open ${t.book}.${t.ch}.${t.vs}`}>
        {t.raw}
      </button>
    )
    if (t.type === 'hebrew') {
      const clean = t.value.replace(/[\u0591-\u05C7]/g, '').trim()
      return (
        <span key={i}
          onClick={(e) => {
            e.stopPropagation()
            window.dispatchEvent(new CustomEvent('word-click', {
              detail: { word: clean, wordIndex: 0, verseId: '', transliteration: '', english: '' }
            }))
          }}
          className="cursor-pointer hover:text-indigo-600 dark:hover:text-indigo-400 transition-colors font-hebrew-biblical"
          dir="rtl" lang="he"
          title={`Click to explore: ${clean}`}>
          {t.value}
        </span>
      )
    }
    return null
  })
}

export const normalizePracticeAnswer = normalizeQuizAnswer

export function gradePracticeAnswer(answer, expected) {
  return gradeQuizAnswer({
    answer,
    correctAnswer: expected,
    mode: ANSWER_MODES.FREE_TEXT,
  })
}

/**
 * StagedPractice — Math Academy-style 3-KP flow: recognition → recall → production.
 *
 * Each stage shows up to 2 practice items (cycling through the stage's pool on
 * retry). A stage passes only when every item in the attempt is answered
 * correctly; a failed stage surfaces the "review this stage" panel and retries
 * with a fresh pair. When all stages pass, the lesson is complete.
 *
 * The single-pass flashcard flow remains available as "quick" mode via the
 * toggle (passed as onSwitchMode).
 */
function StageItemCard({ card, onSubmitted, onContinue, isLast }) {
  const [submitted, setSubmitted] = useState(false)
  const [answer, setAnswer] = useState('')
  const [serverCorrect, setServerCorrect] = useState(null)
  const [grading, setGrading] = useState(false)

  const correct = serverCorrect
  const handleAnswer = (ans) => {
    setAnswer(ans)
    setSubmitted(true)
    setGrading(true)
    const resolution = onSubmitted?.(card, ans)
    if (resolution && typeof resolution.then === 'function') {
      resolution.then(authoritative => {
        if (typeof authoritative === 'boolean') setServerCorrect(authoritative)
      }).catch(() => {}).finally(() => setGrading(false))
    } else {
      setGrading(false)
    }
  }

  return (
    <div className="rounded-xl border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-800/60 p-4">
      <CardRenderer
        card={card}
        showAnswer={submitted}
        onAnswer={handleAnswer}
        answerState={{ [card.id]: { submitted, answer, correct } }}
      />
      {submitted && (
        <button onClick={onContinue} disabled={grading}
          className="touch-target mt-4 w-full px-4 py-2 min-h-[44px] rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 disabled:cursor-wait text-white text-sm font-medium cursor-pointer transition-colors">
          {grading ? 'Checking…' : isLast ? 'Continue →' : 'Next →'}
        </button>
      )}
    </div>
  )
}

function StagedPractice({ stages, toCards, onGrade, onSwitchMode, onFinish, title }) {
  const [stageIdx, setStageIdx] = useState(0)
  const [cycle, setCycle] = useState(0)          // retry cycle → fresh item pair
  const [pos, setPos] = useState(0)
  const [passedFlags, setPassedFlags] = useState([])
  const [showRetry, setShowRetry] = useState(false)
  const [done, setDone] = useState(false)

  const stage = stages[stageIdx]
  const stageName = stage?.stage || 'stage'
  const stageLabel = stageName.charAt(0).toUpperCase() + stageName.slice(1)
  const attemptItems = useMemo(() => stageAttempt(stage?.items || []), [stage, cycle])

  const cards = useMemo(() => toCards(attemptItems), [attemptItems, toCards])
  const current = cards[pos]

  // A stage with no practice items can never block the lesson — pass through.
  useEffect(() => {
    if (!done && attemptItems.length === 0 && stage) {
      if (stageIdx + 1 < stages.length) {
        setStageIdx(stageIdx + 1)
      } else {
        setDone(true)
      }
    }
  }, [attemptItems.length, stage, stageIdx, stages.length, done])

  const handleSubmitted = (card, _ans, correct) => {
    const cardIndex = cards.findIndex(item => item.id === card.id)
    const setPassedResult = value => {
      if (typeof value !== 'boolean' || cardIndex < 0) return value
      setPassedFlags(prev => {
        const next = [...prev]
        next[cardIndex] = value
        return next
      })
      return value
    }
    setPassedFlags(prev => {
      const next = [...prev]
      next[cardIndex >= 0 ? cardIndex : pos] = correct
      return next
    })
    const resolution = onGrade?.(card, _ans)
    if (resolution && typeof resolution.then === 'function') {
      return resolution.then(setPassedResult)
    }
    return setPassedResult(resolution)
  }

  const handleContinue = () => {
    if (pos + 1 < cards.length) {
      setPos(pos + 1)
      return
    }
    const allCorrect = cards.length > 0 && passedFlags.length === cards.length && passedFlags.every(Boolean)
    if (allCorrect) {
      if (stageIdx + 1 < stages.length) {
        setStageIdx(stageIdx + 1)
        setCycle(0)
        setPos(0)
        setPassedFlags([])
        setShowRetry(false)
      } else {
        setDone(true)
      }
    } else {
      setShowRetry(true)   // failed stage → review this stage's content
    }
  }

  const handleRetry = () => {
    setCycle(c => c + 1)
    setPos(0)
    setPassedFlags([])
    setShowRetry(false)
  }

  if (done) {
    return (
      <div className="p-6 rounded-xl bg-neutral-50 dark:bg-neutral-900/50 border border-neutral-200 dark:border-neutral-700 text-center">
        <span className="text-4xl block mb-3">🎉</span>
        <h3 className="text-base font-semibold text-neutral-800 dark:text-neutral-200 mb-1">Lesson Complete</h3>
        <p className="text-sm text-neutral-500 dark:text-neutral-400 mb-4">
          All {stages.length} stages passed — {title || 'practice'} complete.
        </p>
        <button onClick={() => onFinish?.()}
          className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-medium cursor-pointer transition-colors">
          Back to curriculum
        </button>
      </div>
    )
  }

  if (!stage) return null

  return (
    <div className="mb-6">
      {/* Stage progress segments */}
      <div className="flex items-center gap-1.5 mb-3">
        {stages.map((s, i) => (
          <div key={s.stage}
            className={`h-1.5 flex-1 rounded-full transition-colors ${
              i < stageIdx ? 'bg-green-500'
                : i === stageIdx ? 'bg-indigo-500'
                  : 'bg-neutral-200 dark:bg-neutral-700'}`} />
        ))}
      </div>

      <div className="flex items-center justify-between mb-4">
        <div>
          <span className="text-[10px] font-semibold uppercase tracking-wider text-indigo-500 dark:text-indigo-400">
            Stage {stageIdx + 1} of {stages.length} — {stageLabel}
          </span>
          <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
            {cards.length > 0 ? `${pos + 1} of ${cards.length} · answer all correctly to continue` : 'No practice items'}
          </p>
        </div>
        <button onClick={onSwitchMode}
          className="text-[10px] text-neutral-400 hover:text-neutral-600 dark:hover:text-neutral-300 cursor-pointer transition-colors"
          title="Switch to the single-pass flashcard flow">
          ⚡ Quick mode
        </button>
      </div>

      {showRetry ? (
        <div className="p-4 rounded-xl bg-amber-50 dark:bg-amber-900/10 border border-amber-200 dark:border-amber-700 mb-4">
          <p className="text-sm text-amber-800 dark:text-amber-200 font-medium mb-1">Review this stage</p>
          <p className="text-xs text-amber-700 dark:text-amber-300 mb-3">
            Review the material above, then retry the {stageLabel.toLowerCase()} practice.
          </p>
          <button onClick={handleRetry}
            className="px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-sm font-medium cursor-pointer transition-colors">
            Retry stage
          </button>
        </div>
      ) : (
        current && (
          <StageItemCard
            key={`${stage.stage}-${cycle}-${pos}`}
            card={current}
            onSubmitted={handleSubmitted}
            onContinue={handleContinue}
            isLast={pos === cards.length - 1}
          />
        )
      )}
    </div>
  )
}

/**
 * HebrewLessonView — Math Academy-style: compact intro → verse attestations → flashcard practice.
 *
 * The lesson explanation acts as a "worked example" — showing letter/word + essential info.
 * Practice items are sorted by difficulty (MC → recall → typing) following Math Academy's
 * micro-scaffolding principle: recognition first, open recall next, production last.
 * CardQueue provides SRS-style retrieval with Again/Hard/Good/Easy rating.
 */

export default function HebrewLessonView({ nodeId, onBack, onNavigate }) {
  const [node, setNode] = useState(null)
  const [practice, setPractice] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [audioPlaying, setAudioPlaying] = useState(null)
  const [practiceAnswers, setPracticeAnswers] = useState({})
  const [showQuiz, setShowQuiz] = useState(false)
  const [audioNote, setAudioNote] = useState('')
  const audioRef = useRef(null)
  const answerAtRef = useRef({}) // card.id → answer-submitted time, for honest idle-bus responseMs
  // Practice flow: 'staged' (recognition → recall → production with pass gates)
  // or 'quick' (single-pass flashcards). Choice persists per learner.
  const [practiceMode, setPracticeMode] = useState(() => {
    try { return localStorage.getItem('hebrew.practiceMode') || 'staged' } catch { return 'staged' }
  })

  // Load lesson data
  useEffect(() => {
    const abort = new AbortController()
    const { signal } = abort
    setLoading(true)
    setError(null)
    setPracticeAnswers({})
    Promise.all([
      fetch(`/api/v1/hebrew/lesson/${nodeId}`, { signal }).then(r => r.json()),
      fetch(`/api/v1/hebrew/practice/${nodeId}`, { signal }).then(r => r.json()),
    ])
      .then(([nodeRes, practiceRes]) => {
        if (signal.aborted) return
        if (!nodeRes.ok) throw new Error(nodeRes.detail || 'Failed to load')
        setNode(nodeRes.data)
        setPractice(practiceRes.data?.items || [])
      })
      .catch(e => { if (!signal.aborted) setError(e.message) })
      .finally(() => { if (!signal.aborted) setLoading(false) })
    return () => abort.abort()
  }, [nodeId])

  // Preserve the chosen stage order. Quick mode orders its own deck below.
  const practiceToCards = useCallback((items) => {
    // Only real Hebrew script may stand in as the card's headword — ASCII
    // catalog keys ('qal_pf') and bare English titles must never pose as
    // Hebrew or be sent to audio lookups. Roots and phrases put their Hebrew
    // in lesson.root / before the title em-dash.
    const titleHead = (node?.title?.split('—')[0] || '').trim().replace(/^Root\s+/i, '')
    const parenHead = node?.title?.match(/\(([^)]+)\)/)?.[1] || ''
    const rawHead = [node?.hebrew, node?.lesson?.root, titleHead, parenHead]
      .find(value => containsHebrew(value)) || ''
    const headWord = containsHebrew(rawHead) ? rawHead : ''
    return items.map(q => {
      const hebWord = headWord
      let opts = []
      try { opts = JSON.parse(q.options_json || '[]') } catch {}
      return {
        id: `heb-practice-${nodeId}-${q.id}`,
        type: 'drill',
        data: {
          question_id: q.id,
          question: q.question_text,
          options: opts,
          explanation: q.explanation || '',
          hebrew_word: hebWord,
          hebrew_context: q.hebrew_context || '',
          visual: {
            nodeId,
            word: node?.hebrew,
            gloss: node?.gloss || node?.lesson?.gloss,
            root: node?.category === 'root' ? node?.lesson?.root : undefined,
            derivedWords: node?.lesson?.derived_words,
            allowLookup: node?.category === 'word',
          },
          question_type: q.question_type,
          answer_mode: q.answer_mode || answerModeForQuestion({
            type: q.question_type,
            options: opts,
          }),
          node_id: nodeId,
        },
      }
    })
  }, [nodeId, node])

  const handlePracticeAnswer = useCallback((card, answer) => {
    setPracticeAnswers(previous => ({
      ...previous,
      [card.id]: {
        submitted: true,
        answer,
        correct: null,
      },
    }))
    answerAtRef.current[card.id] = Date.now()
  }, [])

  // Confidence follows objective grading; it does not determine correctness.
  const handleFlashcardRate = useCallback(async (card, _rating) => {
    const answerState = practiceAnswers[card.id] || {}
    if (card.data?.question_id === undefined || card.data?.question_id === null) return null

    const progress = {
      node_id: card.data?.node_id || nodeId,
      user_id: await hebrewSessionUser(),
      session_token: currentSessionToken(),
      question_id: card.data.question_id,
      answer: answerState.answer ?? '',
      answer_mode: card.data.answer_mode || answerModeForQuestion(card.data),
    }
    const authoritativeCorrect = await submitHebrewProgress(progress)
    if (typeof authoritativeCorrect === 'boolean') {
      setPracticeAnswers(previous => {
        const state = previous[card.id]
        if (!state) return previous
        return {
          ...previous,
          [card.id]: { ...state, correct: authoritativeCorrect, serverCorrect: authoritativeCorrect },
        }
      })
      // Feed the idle answer bus (tap Ohr + golden-prompt claims). Grading
      // stays server-side; this is economy only.
      const ms = Date.now() - (answerAtRef.current[card.id] || Date.now())
      reportIdleAnswer(authoritativeCorrect, ms, {
        source: 'lesson', nodeId: card.data?.node_id || nodeId,
      })
    }
    return authoritativeCorrect
  }, [nodeId, practiceAnswers])

  const playAudioUrl = useCallback(async (url, key) => {
    if (!url) return
    setAudioNote('')
    if (audioRef.current) { audioRef.current.pause(); audioRef.current = null }
    const audio = new Audio(url)
    audioRef.current = audio
    audio.onended = () => setAudioPlaying(null)
    audio.onerror = () => { setAudioPlaying(null); setAudioNote('That clip could not be played.') }
    try {
      await audio.play()
      setAudioPlaying(key)
    } catch {
      setAudioPlaying(null)
      setAudioNote('That clip could not be played.')
    }
  }, [])

  const playAudio = useCallback(async (word) => {
    if (!word) return
    try {
      const r = await fetch(`/api/v1/hebrew/audio/${encodeURIComponent(word)}`)
      const d = await r.json()
      if (d.ok && d.data?.audio_url) {
        await playAudioUrl(d.data.audio_url, word)
      } else {
        setAudioNote('No recording found for this word yet.')
      }
    } catch {
      setAudioNote('Audio lookup failed.')
    }
  }, [playAudioUrl])

  // Listen for play-hebrew-audio events from CardQueue
  useEffect(() => {
    const handler = (e) => playAudio(e.detail?.word)
    window.addEventListener('play-hebrew-audio', handler)
    return () => {
      window.removeEventListener('play-hebrew-audio', handler)
      if (audioRef.current) audioRef.current.pause()
    }
  }, [playAudio])

  const cards = useMemo(() => practiceToCards([...practice].sort((a, b) => (a.difficulty || 0) - (b.difficulty || 0))), [practice, practiceToCards])
  const titleHead = (node?.title?.split('—')[0] || '').trim().replace(/^Root\s+/i, '')
  const parenHead = node?.title?.match(/\(([^)]+)\)/)?.[1] || ''
  const hebrewWord = [node?.hebrew, node?.lesson?.root, titleHead, parenHead]
    .find(value => containsHebrew(value)) || ''
  const nodeAudioUrl = node?.audio_url || null
  const explanation = node?.lesson?.explanation || ''
  // Micro-scaffolding stage map from the lesson payload (server-derived).
  const stages = useMemo(() => node?.kp_stages || [], [node])
  const hasStages = stages.length > 0

  const togglePracticeMode = useCallback((mode) => {
    setPracticeMode(mode)
    try { localStorage.setItem('hebrew.practiceMode', mode) } catch {}
  }, [])

  // Staged-mode grading posts straight to /hebrew/progress (same SRS feed as
  // the flashcard flow).
  const handleStagedGrade = useCallback(async (card, answer) => {
    if (card.data?.question_id === undefined || card.data?.question_id === null) return null
    const res = await submitHebrewProgress({
      node_id: card.data?.node_id || nodeId,
      user_id: await hebrewSessionUser(),
      session_token: currentSessionToken(),
      question_id: card.data.question_id,
      answer: answer ?? '',
      answer_mode: card.data.answer_mode || answerModeForQuestion(card.data),
    })
    // Same idle-bus feed as flashcards, but only with a real answer timestamp
    // (never a fake 0ms — that would warp difficulty).
    if (typeof res === 'boolean') {
      const at = answerAtRef.current[card.id]
      if (at) {
        reportIdleAnswer(res, Date.now() - at, {
          source: 'lesson-staged', nodeId: card.data?.node_id || nodeId,
        })
        delete answerAtRef.current[card.id]
      }
    }
    return res
  }, [nodeId])

  if (loading) return (
    <div className="max-w-3xl mx-auto px-6 py-8 animate-pulse space-y-4">
      <div className="h-6 bg-neutral-200 dark:bg-neutral-700 rounded w-1/2" />
      <div className="h-32 bg-neutral-100 dark:bg-neutral-800 rounded-xl" />
    </div>
  )

  if (error) return (
    <div className="max-w-3xl mx-auto px-6 py-8">
      <button onClick={() => onBack?.()} className="text-sm text-indigo-600 dark:text-indigo-400 hover:underline mb-4 cursor-pointer">← Back</button>
      <div className="p-4 rounded-xl bg-red-50 dark:bg-red-900/20 border-red-200 dark:border-red-800 text-red-700 dark:text-red-300 text-sm">{error}</div>
    </div>
  )

  if (!node) return null

  // Quiz mode — full-screen per-lesson quiz (retrieval practice that feeds SRS)
  if (showQuiz) {
    return (
      <HebrewQuiz
        nodeId={nodeId}
        count={8}
        onBack={() => setShowQuiz(false)}
        onOpenLesson={(nid) => { setShowQuiz(false); onNavigate?.(nid) }}
      />
    )
  }

  return (
    <div className="max-w-3xl mx-auto px-6 py-8">
      {/* Header */}
      <div className="flex items-center justify-between mb-4">
        <button onClick={() => onBack?.()} className="text-sm text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer">← Back</button>
        <div className="flex items-center gap-2">
          {hasStages && cards.length > 0 && (
            <button onClick={() => togglePracticeMode(practiceMode === 'staged' ? 'quick' : 'staged')}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-neutral-100 dark:bg-neutral-800 text-neutral-700 dark:text-neutral-300 text-xs font-medium hover:bg-neutral-200 dark:hover:bg-neutral-700 cursor-pointer transition-colors"
              title={practiceMode === 'staged'
                ? 'Staged mode: recognition → recall → production with pass gates'
                : 'Quick mode: single-pass flashcards'}>
              <span>{practiceMode === 'staged' ? '⚡' : '📚'}</span>
              <span>{practiceMode === 'staged' ? 'Quick' : 'Staged'}</span>
            </button>
          )}
          {cards.length > 0 && (
            <button onClick={() => setShowQuiz(true)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-medium cursor-pointer transition-colors"
              title="Quiz yourself on this lesson — answers feed your spaced-repetition review">
              <span>📝</span>
              <span>Start Quiz</span>
            </button>
          )}
          {(nodeAudioUrl || hebrewWord) && (
            <button onClick={() => nodeAudioUrl ? playAudioUrl(nodeAudioUrl, 'node') : playAudio(hebrewWord)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-300 text-xs font-medium hover:bg-amber-200 dark:hover:bg-amber-900/50 cursor-pointer transition-colors"
              title={nodeAudioUrl ? 'Play this lesson’s Hebrew recording' : 'Play pronunciation'}>
              <span>{audioPlaying === 'node' || audioPlaying === hebrewWord ? '🔊' : '🔈'}</span>
              <span>{audioPlaying === 'node' || audioPlaying === hebrewWord ? 'Playing...' : 'Play'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Title + metadata */}
      <div className="mb-4">
        <div className="flex items-center gap-2 mb-1">
          <span className="text-[10px] font-mono text-neutral-400 dark:text-neutral-500">Level {node.level}</span>
          <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-neutral-100 dark:bg-neutral-800 text-neutral-500 dark:text-neutral-400">{node.category}</span>
        </div>
        <h2 className="text-lg font-semibold text-neutral-800 dark:text-neutral-200">{node.title}</h2>
        {(node.lesson?.pronunciation_respelling || node.pronunciation_respelling) && (
          <p className="text-sm font-medium text-emerald-700 dark:text-emerald-300 mt-1" title="Visual speaking guide — say it like this">
            [{node.lesson?.pronunciation_respelling || node.pronunciation_respelling}] 🔊
          </p>
        )}
        {(node.lesson?.mouth_hint || node.mouth_hint) && (
          <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-1">💡 {node.lesson?.mouth_hint || node.mouth_hint}</p>
        )}
        {node.description && <p className="text-sm text-neutral-500 dark:text-neutral-400 mt-1">{node.description}</p>}
      </div>

      {audioNote && (
        <p role="status" className="mb-3 text-xs text-amber-700 dark:text-amber-300">{audioNote}</p>
      )}

      {/* Lesson visual — authored scene / comparison / root family, or a
          reviewed catalog picture for concrete vocabulary. Never a hint on
          a quiz front: this is the explanation page, before practice. */}
      <HebrewCardVisual
        word={node.hebrew}
        gloss={node.gloss || node.lesson?.gloss}
        nodeId={nodeId}
        root={node.category === 'root' ? node.lesson?.root : undefined}
        derivedWords={node.lesson?.derived_words}
        allowLookup={node.category === 'word'}
      />

      {/* Hear the lesson's Hebrew examples (for grammar/reading lessons whose
          headword has no stored clip). */}
      {node.audio_examples?.length > 0 && (
        <section className="mb-6" aria-label="Hebrew audio examples">
          <div className="flex items-center gap-2 mb-2">
            <span className="text-sm" aria-hidden="true">🔊</span>
            <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400 dark:text-neutral-500">Hear examples</span>
          </div>
          <div className="flex flex-wrap gap-2">
            {node.audio_examples.map((example, i) => (
              <button key={`${i}-${example.hebrew}`} onClick={() => playAudioUrl(example.audio_url, example.hebrew)}
                className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-900/20 text-amber-800 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-900/40 cursor-pointer transition-colors"
                title={`Play ${example.hebrew}`}>
                <span lang="he" dir="rtl" className="font-hebrew-biblical text-lg">{example.hebrew}</span>
                <span aria-hidden="true">{audioPlaying === example.hebrew ? '🔊' : '🔈'}</span>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Prerequisites — quick cross-links */}
      {node?.prerequisites?.length > 0 && (
        <div className="mb-4">
          <span className="text-[9px] font-semibold uppercase tracking-wider text-neutral-400 dark:text-neutral-500 mb-1.5 block">Prerequisites</span>
          <div className="flex flex-wrap gap-1.5">
            {node.prerequisites.map((prereq, i) => (
              <button key={i} onClick={() => onNavigate?.(prereq.node_id || prereq.id)}
                className="text-[9px] px-2 py-1 rounded-full bg-indigo-50 dark:bg-indigo-900/20 text-indigo-600 dark:text-indigo-400 hover:bg-indigo-100 dark:hover:bg-indigo-900/40 border border-indigo-200 dark:border-indigo-700 cursor-pointer transition-colors"
                title={`Open prerequisite: ${prereq.title || ''}`}>
                {prereq.title || prereq.id}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Consolidated explanation — one compact block (Math Academy "worked example") */}
      {explanation && (
        <div className="mb-6 p-4 rounded-xl bg-neutral-50 dark:bg-neutral-900/50 border border-neutral-200 dark:border-neutral-700">
          <p className="text-sm leading-relaxed text-neutral-700 dark:text-neutral-300">
            {renderTextWithRefs(explanation, onNavigate)}
          </p>
        </div>
      )}

      {/* Key points — the essential takeaways (Math Academy "knowledge points") */}
      {node?.lesson?.key_points?.length > 0 && (
        <div className="mb-6">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400 dark:text-neutral-500 mb-2 block">Key Points</span>
          <ul className="space-y-1.5">
            {node.lesson.key_points.map((kp, i) => (
              <li key={i} className="flex items-start gap-2 text-sm text-neutral-700 dark:text-neutral-300">
                <span className="mt-1 h-1.5 w-1.5 rounded-full bg-indigo-400 dark:bg-indigo-500 shrink-0" />
                <span>{renderTextWithRefs(String(kp), onNavigate)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Worked examples — step-by-step demonstrations before practice (Math Academy KP structure) */}
      {node?.lesson?.worked_examples?.length > 0 && (
        <div className="mb-6">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400 dark:text-neutral-500 mb-2 block">Worked Example{node.lesson.worked_examples.length > 1 ? 's' : ''}</span>
          <div className="space-y-3">
            {node.lesson.worked_examples.map((we, i) => (
              <details key={i} open={i === 0} className="group rounded-xl border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-800/60 overflow-hidden">
                <summary className="flex items-center gap-2 px-4 py-2.5 text-sm font-medium text-neutral-800 dark:text-neutral-200 cursor-pointer select-none hover:bg-neutral-50 dark:hover:bg-neutral-800">
                  <span className="text-indigo-500 dark:text-indigo-400">{String(i + 1).padStart(2, '0')}</span>
                  <span className="flex-1">{renderTextWithRefs(String(we.question || 'Example'), onNavigate)}</span>
                  <span className="text-xs text-neutral-400 group-open:hidden">Show steps ▸</span>
                  <span className="text-xs text-neutral-400 hidden group-open:inline">Hide steps ▾</span>
                </summary>
                <div className="px-4 pb-4 pt-1 space-y-2">
                  {Array.isArray(we.steps) && we.steps.map((step, si) => (
                    <div key={si} className="flex items-start gap-2 text-sm text-neutral-600 dark:text-neutral-300">
                      <span className="mt-0.5 text-[10px] font-mono text-neutral-400 shrink-0">Step {si + 1}</span>
                      <span className="flex-1 leading-relaxed">{renderTextWithRefs(String(step), onNavigate)}</span>
                    </div>
                  ))}
                  {we.answer && (
                    <div className="mt-2 p-2.5 rounded-lg bg-emerald-50 dark:bg-emerald-900/20 border border-emerald-200 dark:border-emerald-800 text-sm text-emerald-700 dark:text-emerald-300">
                      <span className="font-semibold">Answer: </span>
                      <span className="inline">{renderTextWithRefs(String(we.answer), onNavigate)}</span>
                    </div>
                  )}
                </div>
              </details>
            ))}
          </div>
        </div>
      )}

      {/* Reading/lesson verse examples with Hebrew text + optional audio */}
      {node?.lesson?.verse_examples?.length > 0 && (
        <div className="mb-6">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400 dark:text-neutral-500 mb-2 block">Verse Examples</span>
          <div className="space-y-2">
            {node.lesson.verse_examples.map((ex, i) => (
              <div key={i} className="p-3 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-800/60">
                <div className="flex items-start justify-between gap-2">
                  <bdi lang="he" dir="rtl" className="font-hebrew-biblical text-xl leading-relaxed text-neutral-800 dark:text-neutral-200">
                    {ex.hebrew || ''}
                  </bdi>
                  {ex.audio_url && (
                    <button onClick={() => playAudioUrl(ex.audio_url, `verse:${i}`)}
                      className="shrink-0 px-2 py-1 rounded-lg bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-300 text-xs cursor-pointer"
                      title={`Play ${ex.verse_ref || 'verse audio'}`} aria-label={`Play example ${i + 1}`}>
                      {audioPlaying === `verse:${i}` ? '🔊' : '🔈'}
                    </button>
                  )}
                </div>
                {ex.note && <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-1 leading-relaxed">{ex.note}</p>}
                {ex.verse_ref && (
                  <button onClick={() => onNavigate?.(ex.verse_ref)}
                    className="mt-1 text-[10px] font-mono text-green-700 dark:text-green-300 hover:underline cursor-pointer">
                    {formatRef(...(ex.verse_ref.split('.') || []))}
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Verse attestations — real scripture examples */}
      {node?.verse_attestations?.length > 0 && (
        <div className="mb-6 p-4 rounded-xl bg-green-50 dark:bg-green-900/10 border border-green-200 dark:border-green-800">
          <div className="flex items-center gap-2 mb-3">
            <span className="text-sm">📖</span>
            <span className="text-[10px] font-semibold uppercase tracking-wider text-green-600 dark:text-green-400">
              In Scripture — {node.verse_attestations.length} witnesses
            </span>
          </div>
          <div className="space-y-2">
            {node.verse_attestations.map((att, i) => {
              const isLetterRecog = att.attestation_type === 'letter_recognition'
              const hebText = stripMorphSeparators(att.text_hebrew || '')
              let highlightedHebrew = null
              if (isLetterRecog && hebText && hebText.length > 0) {
                const hebChar = node?.title?.match(/\(([^)]+)\)/)?.[1] || ''
                if (hebChar) {
                  const parts = []
                  let remaining = hebText
                  let idx = 0
                  while (remaining.length > 0) {
                    const ci = remaining.indexOf(hebChar)
                    if (ci < 0) { parts.push({ t: remaining, hl: false }); break }
                    if (ci > 0) parts.push({ t: remaining.slice(0, ci), hl: false })
                    parts.push({ t: remaining.slice(ci, ci + hebChar.length), hl: true })
                    remaining = remaining.slice(ci + hebChar.length)
                    idx++
                    if (idx > 20) break
                  }
                  if (parts.length > 0) highlightedHebrew = parts
                }
              }
              return (
                <div key={i} className="p-2.5 rounded-lg bg-white dark:bg-neutral-800 border border-green-200 dark:border-green-700">
                  <div className="flex items-center gap-1.5 mb-1">
                    <button onClick={() => onNavigate?.(att.verse_id)}
                      className="text-[10px] font-mono font-medium text-green-700 dark:text-green-300 hover:text-indigo-600 dark:hover:text-indigo-400 cursor-pointer hover:underline transition-colors"
                      title={`Open ${att.verse_id}`}>
                      {formatRef(...(att.verse_id?.split('.') || []))}
                    </button>
                    {att.attestation_type && (
                      <span className="text-[8px] px-1 py-0.5 rounded bg-green-100 dark:bg-green-900/30 text-green-600 dark:text-green-400">
                        {att.attestation_type.replace(/_/g, ' ')}
                      </span>
                    )}
                    {att.audio_url && (
                      <button onClick={() => playAudioUrl(att.audio_url, `att:${i}`)}
                        className="ml-auto px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-300 text-[10px] cursor-pointer"
                        aria-label={`Play ${att.verse_id || 'verse'} audio`}
                        title="Play verse audio">
                        {audioPlaying === `att:${i}` ? '🔊' : '🔈'}
                      </button>
                    )}
                  </div>
                  {highlightedHebrew && (
                    <div className="mb-1 text-right" dir="rtl">
                      <span className="text-xl leading-relaxed font-hebrew-biblical">
                        {highlightedHebrew.map((p, pi) =>
                          p.hl
                            ? <mark key={pi} className="bg-yellow-300 dark:bg-yellow-600/50 text-neutral-900 dark:text-neutral-100 px-0.5 rounded">{p.t}</mark>
                            : <span key={pi}>{p.t}</span>
                        )}
                      </span>
                    </div>
                  )}
                  {!highlightedHebrew && hebText && (
                    <div className="mb-1 text-right" dir="rtl">
                      <span lang="he" className="text-lg leading-relaxed font-hebrew-biblical">{hebText}</span>
                    </div>
                  )}
                  {att.text && (
                    <p className="text-[11px] text-neutral-700 dark:text-neutral-300 italic leading-relaxed">
                      “{att.text}”
                    </p>
                  )}
                  {att.explanation && (
                    <p className="text-[9px] text-neutral-500 dark:text-neutral-400 mt-0.5">{renderTextWithRefs(att.explanation, onNavigate)}</p>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      )}

      {/* Practice — staged 3-KP flow (default) or single-pass quick mode */}
      {cards.length > 0 ? (
        practiceMode === 'staged' && hasStages ? (
          <StagedPractice
            key={nodeId}
            stages={stages}
            toCards={practiceToCards}
            onGrade={handleStagedGrade}
            onSwitchMode={() => togglePracticeMode('quick')}
            onFinish={onBack}
            title={node?.title || 'Practice'}
          />
        ) : (
          <div className="mb-6">
            <CardQueue
              cards={cards}
              onAnswer={handlePracticeAnswer}
              answerState={practiceAnswers}
              onRate={handleFlashcardRate}
              onComplete={() => {}}
              title={node?.title || 'Practice'}
              emptyMessage="All done! Start another lesson or come back later."
            />
          </div>
        )
      ) : (
        <div className="p-6 rounded-xl bg-neutral-50 dark:bg-neutral-900/50 border border-neutral-200 dark:border-neutral-700 text-center">
          <p className="text-sm text-neutral-500 dark:text-neutral-400 mb-4">No practice items for this lesson.</p>
          <button onClick={() => onBack?.()}
            className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-medium cursor-pointer transition-colors">
            ← Back
          </button>
        </div>
      )}

      <audio ref={audioRef} />
    </div>
  )
}
