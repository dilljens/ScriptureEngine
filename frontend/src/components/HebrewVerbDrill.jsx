import React, { useState, useEffect, useCallback, useRef } from 'react'
import { ScriptureMarkdown } from '../lib/scripture-markdown'
import HebrewCardVisual from './HebrewCardVisual'
import HebrewKeyboard from './HebrewKeyboard'
import { reportIdleAnswer } from './HebrewIdleBar'

/**
 * HebrewVerbDrill — interactive verb conjugation drills.
 *
 * Fetches drill questions from /api/v1/hebrew/verb-drill and presents
 * them as multiple-choice. Tracks correct/incorrect and shows explanations.
 */
const CATEGORIES = [
  { id: 'qal', label: 'Qal', icon: 'ק' },
  { id: 'niphal', label: 'Niphal', icon: 'נ' },
  { id: 'piel', label: 'Piel', icon: 'פ' },
  { id: 'hiphil', label: 'Hiphil', icon: 'ה' },
  { id: 'weak_verbs', label: 'Weak Verbs', icon: 'ח' },
  { id: 'all', label: 'All Binyanim', icon: 'כ' },
]

export default function HebrewVerbDrill({ onNavigate }) {
  const [drills, setDrills] = useState([])
  const [qIdx, setQIdx] = useState(0)
  const [selected, setSelected] = useState(null)
  const [submitted, setSubmitted] = useState(false)
  const [grade, setGrade] = useState(null) // {correct, correct_answer, explanation}
  const [grading, setGrading] = useState(false)
  const [score, setScore] = useState({ correct: 0, total: 0 })
  const [category, setCategory] = useState('all')
  const [loading, setLoading] = useState(false)
  const [done, setDone] = useState(false)
  const [showKeyboard, setShowKeyboard] = useState(false)
  const qStartRef = useRef(Date.now()) // question-shown time → honest responseMs for the idle answer bus

  const loadDrills = useCallback(async (cat) => {
    setLoading(true)
    setQIdx(0)
    setSelected(null)
    setSubmitted(false)
    setGrade(null)
    setDone(false)
    setScore({ correct: 0, total: 0 })
    try {
      const r = await fetch(`/api/v1/hebrew/verb-drill?category=${cat}&limit=8`)
      const d = await r.json()
      if (d.ok) setDrills(d.data.drills || [])
    } catch {}
    setLoading(false)
  }, [])

  useEffect(() => { loadDrills(category) }, [category, loadDrills])
  useEffect(() => { qStartRef.current = Date.now() }, [qIdx, drills])

  const current = drills[qIdx]

  const handleSelect = (opt) => {
    if (submitted) return
    setSelected(opt)
    // Multiple-choice submits on selection — no second tap. Open questions
    // still use the Submit button below.
    if (current?.type !== 'open' && current?.options) void handleSubmit(opt)
  }

  const handleSubmit = async (explicitAnswer) => {
    const ans = explicitAnswer !== undefined ? explicitAnswer : selected
    if (ans === null || submitted) return
    setSubmitted(true)
    setGrading(true)
    try {
      const r = await fetch('/api/v1/hebrew/verb-drill/grade', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          node_id: current.node_id, question: current.question, answer: ans,
        }),
      })
      const d = await r.json()
      if (d.ok) {
        setGrade(d.data)
        setScore(prev => ({ correct: prev.correct + (d.data.correct ? 1 : 0), total: prev.total + 1 }))
        // Feed the idle answer bus (tap Ohr + golden-prompt claims). Grading
        // stays server-side; this is economy only.
        if (typeof d.data.correct === 'boolean') {
          reportIdleAnswer(d.data.correct, Date.now() - qStartRef.current, {
            source: 'verb-drill', nodeId: current?.node_id,
          })
        }
      } else {
        setScore(prev => ({ correct: prev.correct, total: prev.total + 1 }))
      }
    } catch {
      setScore(prev => ({ correct: prev.correct, total: prev.total + 1 }))
    }
    setGrading(false)
  }

  const handleNext = () => {
    if (qIdx + 1 < drills.length) {
      setQIdx(p => p + 1)
      setSelected(null)
      setSubmitted(false)
      setGrade(null)
      setShowKeyboard(false)
    } else {
      setDone(true)
    }
  }

  const isOpen = current?.type === 'open' || !current?.options
  const pct = drills.length ? Math.round((score.total / drills.length) * 100) : 0

  // Score display
  if (done) {
    return (
      <div className="max-w-2xl mx-auto px-4 py-8 text-center">
        <span className="text-4xl block mb-4">📚</span>
        <h2 className="text-lg font-semibold text-neutral-800 dark:text-neutral-200 mb-2">Drill Complete</h2>
        <div className="text-3xl font-bold text-blue-600 dark:text-blue-400 mb-2">{score.correct}/{score.total}</div>
        <p className="text-sm text-neutral-500 dark:text-neutral-400 mb-6">correct — recorded for review</p>
        <div className="w-48 h-2 rounded-full bg-neutral-200 dark:bg-neutral-700 mx-auto overflow-hidden mb-6">
          <div className="h-full rounded-full bg-blue-500" style={{ width: `${pct}%` }} />
        </div>
        <div className="flex gap-2 justify-center">
          <button onClick={() => { loadDrills(category) }}
            className="px-4 py-2 rounded-lg bg-blue-600 text-white text-sm font-medium cursor-pointer hover:bg-blue-700 transition-colors">
            Try Again
          </button>
          <button onClick={() => setCategory(category === 'all' ? 'qal' : 'all')}
            className="px-4 py-2 rounded-lg bg-neutral-200 dark:bg-neutral-700 text-sm font-medium cursor-pointer hover:bg-neutral-300 dark:hover:bg-neutral-600 transition-colors">
            Switch Category
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="max-w-2xl mx-auto px-4 py-6">
      <h2 className="text-lg font-semibold text-neutral-800 dark:text-neutral-200 mb-1">Hebrew Verb Drills</h2>
      <p className="text-sm text-neutral-500 dark:text-neutral-400 mb-4">Practice binyan recognition and conjugation</p>

      {/* Category selector */}
      <div className="flex flex-wrap gap-1.5 mb-4">
        {CATEGORIES.map(c => (
          <button key={c.id} onClick={() => setCategory(c.id)}
            className={`px-2.5 py-1 rounded-lg text-[10px] font-medium transition-colors cursor-pointer ${
              category === c.id
                ? 'bg-indigo-600 text-white'
                : 'bg-neutral-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-400 hover:bg-neutral-200 dark:hover:bg-neutral-700'
            }`}>
            {c.icon} {c.label}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="animate-pulse p-8 text-center text-sm text-neutral-400">Loading drills…</div>
      ) : !current ? (
        <div className="p-8 text-center text-sm text-neutral-400">No drills available for this category.</div>
      ) : (
        <div className="p-5 rounded-xl border-2 border-indigo-200 dark:border-indigo-800 bg-white dark:bg-neutral-800">
          {/* Progress */}
          <div className="flex items-center justify-between mb-3">
            <span className="text-[10px] text-neutral-400 font-mono">
              {score.correct}/{score.total} correct
            </span>
            <span className="text-[10px] text-neutral-400 font-mono">{qIdx + 1}/{drills.length}</span>
          </div>
          <div className="w-full h-1.5 rounded-full bg-neutral-200 dark:bg-neutral-700 overflow-hidden mb-4">
            <div className="h-full rounded-full bg-indigo-500" style={{ width: `${(qIdx / drills.length) * 100}%` }} />
          </div>

          {/* Verb badge */}
          <div className="flex items-center gap-2 mb-3">
            <span className="text-base font-bold text-indigo-600 dark:text-indigo-400 font-hebrew">
              {current.node_id}
            </span>
            {current.type && (
              <span className="text-[9px] px-1.5 py-0.5 rounded bg-indigo-100 dark:bg-indigo-900/30 text-indigo-600 dark:text-indigo-400 font-medium uppercase">
                {current.type.replace('_', ' ')}
              </span>
            )}
          </div>

          {/* Question */}
          <div className="text-sm leading-relaxed text-neutral-800 dark:text-neutral-200 mb-4">
            <ScriptureMarkdown>{current.question || ''}</ScriptureMarkdown>
          </div>
          {/* The lesson's own inflected example — attached server-side only
              when the drill's answer is English, so it illustrates without
              leaking. Gives every verb drill card Hebrew. */}
          {current.hebrew_example && (
            <p lang="he" dir="rtl" className="mb-4 rounded-lg bg-teal-50 dark:bg-teal-950/40 border border-teal-200 dark:border-teal-900 px-3 py-2 text-right text-xl leading-relaxed font-hebrew-biblical">
              {current.hebrew_example}
            </p>
          )}

          {/* Options */}
          {!isOpen && (
            <div className="space-y-1.5">
              {(JSON.parse(current.options || '[]')).map((opt, i) => {
                const isSelected = selected === opt || selected === i
                const isCorrectOpt = submitted && grade && opt === grade.correct_answer
                const isWrongPick = submitted && grade && !grade.correct && isSelected
                let cls = 'w-full text-left px-3 py-2.5 rounded-lg text-sm border transition-all cursor-pointer '
                if (!submitted) {
                  cls += isSelected
                    ? 'border-indigo-400 bg-indigo-100 dark:bg-indigo-900/40 text-indigo-800 dark:text-indigo-200 font-medium'
                    : 'border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-800 text-neutral-700 dark:text-neutral-300 hover:border-indigo-300'
                } else if (isCorrectOpt) {
                  cls += 'border-green-500 bg-green-50 dark:bg-green-900/20 text-green-800 dark:text-green-200 font-medium'
                } else if (isWrongPick) {
                  cls += 'border-red-400 bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-300'
                } else {
                  cls += isSelected
                    ? 'border-indigo-400 bg-indigo-50 dark:bg-indigo-900/20 text-indigo-700 dark:text-indigo-300'
                    : 'border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-800/50 text-neutral-500'
                }
                return (
                  <button key={i} onClick={() => handleSelect(opt)} className={cls}>
                    <span className="font-medium mr-2 text-xs text-neutral-400">{String.fromCharCode(65 + i)}.</span>
                    {opt}
                  </button>
                )
              })}
            </div>
          )}

          {/* Open (typed) questions: text input + Hebrew keyboard (input was
              missing — Submit stayed disabled forever with no way to type).
              MC submits on tap. */}
          {!submitted && isOpen && (
            <div className="mt-4 space-y-2">
              <input value={typeof selected === 'string' ? selected : ''}
                onChange={(e) => setSelected(e.target.value)}
                onFocus={() => setShowKeyboard(true)}
                onKeyDown={(e) => { if (e.key === 'Enter') handleSubmit(e.target.value) }}
                placeholder="Type your answer in Hebrew…"
                dir="auto"
                autoFocus
                className="w-full px-3 py-2.5 rounded-lg text-sm border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-800 text-neutral-800 dark:text-neutral-200 outline-none focus:border-indigo-400 font-hebrew-biblical" />
              {showKeyboard && (
                <div>
                  <HebrewKeyboard onCharClick={(c) => setSelected(s => (typeof s === 'string' ? s : '') + c)}
                    onBackspace={() => setSelected(s => (typeof s === 'string' ? s : '').slice(0, -1))}
                    onClear={() => setSelected('')} value={typeof selected === 'string' ? selected : ''} />
                  <button onClick={() => setShowKeyboard(false)}
                    className="mt-1 text-xs text-neutral-400 hover:text-neutral-600 dark:hover:text-neutral-300 cursor-pointer">
                    Hide keyboard
                  </button>
                </div>
              )}
              <button onClick={() => handleSubmit(selected)} disabled={!String(selected ?? '').trim()}
                className="w-full py-2.5 rounded-lg text-sm font-medium bg-indigo-600 hover:bg-indigo-700 text-white cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed transition-colors">
                Submit
              </button>
            </div>
          )}

          {/* After submission: server grade + correct answer */}
          {submitted && (
            <div className="mt-3">
              {grading ? (
                <p className="text-xs text-center text-neutral-400 mb-2">Grading…</p>
              ) : grade ? (
                <p className={`text-sm text-center font-medium mb-2 ${grade.correct ? 'text-green-600 dark:text-green-400' : 'text-red-600 dark:text-red-400'}`}>
                  {grade.correct ? '✓ Correct' : `✗ Correct answer: ${grade.correct_answer}`}
                </p>
              ) : (
                <p className="text-xs text-center font-medium mb-2 text-neutral-600 dark:text-neutral-300">
                  Answer recorded — review the explanation below.
                </p>
              )}
              {current.explanation && (
                <div className="p-3 rounded-lg bg-indigo-50 dark:bg-indigo-900/20 border border-indigo-200 dark:border-indigo-800 text-xs text-neutral-700 dark:text-neutral-300 leading-relaxed">
                  <ScriptureMarkdown>{current.explanation}</ScriptureMarkdown>
                </div>
              )}
              {!grading && <HebrewCardVisual nodeId={current.node_id} allowLookup={false} />}
              <button onClick={handleNext}
                className="mt-3 w-full py-2.5 rounded-lg text-sm font-medium bg-indigo-600 hover:bg-indigo-700 text-white cursor-pointer transition-colors">
                {qIdx + 1 < drills.length ? 'Next Question →' : 'See Results'}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
