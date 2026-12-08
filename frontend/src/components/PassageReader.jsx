import React, { useState, useEffect, useMemo, useRef } from 'react'
import CardQueue from './CardQueue'
import { currentSessionToken, hebrewDeviceId } from '../api'
import { fetchAudioUrl } from '../lib/audio-pool'

/**
 * PassageReader — LingQ-style passage study mode.
 *
 * Reads a biblical passage, color-codes each Hebrew word by known status,
 * lets users click words for definitions, and generates vocabulary cards.
 *
 * Props:
 *   passageId: string (e.g., "gen.22.1-19" or "gen.22" for chapter)
 *   userId: string
 *   onNavigate: (book, chapter) => void
 */
export default function PassageReader({ passageId, userId = 'default', onNavigate }) {
  const [verses, setVerses] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [knownWords, setKnownWords] = useState(new Set())
  const [serverKnown, setServerKnown] = useState(new Set())
  const [selectedWord, setSelectedWord] = useState(null)

  // Same fold as the server (_anki_fold): strip niqqud/cantillation, fold finals.
  const foldHebrew = (s) => (s || '')
    .replace(/[\u0591-\u05C7]/g, '')
    .replace(/ך/g, 'כ').replace(/ם/g, 'מ').replace(/ן/g, 'נ')
    .replace(/ף/g, 'פ').replace(/ץ/g, 'צ')
  const [showCards, setShowCards] = useState(false)
  const [practiceCards, setPracticeCards] = useState([])
  const [audioData, setAudioData] = useState({})
  const audioRef = useRef(null)
  const [playingVerse, setPlayingVerse] = useState(null)
  const [coverage, setCoverage] = useState(null)  // server known-word %
  const [minedWords, setMinedWords] = useState(new Set())  // surfaces mined into SRS this session
  const [mining, setMining] = useState(false)
  const [practiceError, setPracticeError] = useState('')
  const wordKey = (surface, lemma) => lemma || surface

  // Lookups are reading activity, not recall attempts.
  // Fire-and-forget: reading must never block on the scheduler.
  const postEncounter = (surface, verseId) => {
    if (!verseId) return
    try {
      const token = currentSessionToken()
      const owner = token ? userId : hebrewDeviceId()
      fetch('/api/v1/hebrew/reading-encounter', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ surface, verse_id: verseId || '', action: 'tapped', user_id: owner }),
      }).catch(() => {})
    } catch {}
  }

  const addWord = async (surface, lemma = '') => {
    const token = currentSessionToken()
    const query = new URLSearchParams({ word: surface, lemma, user_id: token ? userId : hebrewDeviceId() })
    const r = await fetch(`/api/v1/hebrew/add-word?${query}`, {
      method: 'POST',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    })
    const d = await r.json()
    if (!r.ok || !d.ok) throw new Error(d.detail || 'Could not add this word to review.')
    return d.data
  }

  const mineWord = async ({ word, lemma }) => {
    if (!word || mining) return
    setMining(true)
    setPracticeError('')
    try {
      await addWord(word, lemma)
      setMinedWords(prev => new Set(prev).add(wordKey(word, lemma)))
    } catch (e) {
      setPracticeError(e.message)
    } finally {
      setMining(false)
    }
  }

  // Fetch audio data for all verses in passage
  useEffect(() => {
    if (!verses.length) return
    const fetchAudio = async () => {
      const ad = {}
      // Only fetch audio for first 3 verses initially to be efficient
      for (const v of verses.slice(0, 3)) {
        try {
          const r = await fetch(`/api/v1/read-along/${v.id}`)
          const d = await r.json()
          if (d.ok && d.data?.audio_url) ad[v.id] = d.data
        } catch {}
      }
      setAudioData(ad)
    }
    fetchAudio()
  }, [verses])

  const playVerse = (verseId) => {
    const info = audioData[verseId]
    if (info?.audio_url && info.audio_source === 'schmueloff') {
      if (playingVerse === verseId && audioRef.current) {
        audioRef.current.pause()
        setPlayingVerse(null)
        return
      }
      const audio = new Audio(info.audio_url)
      audioRef.current = audio
      audio.onended = () => setPlayingVerse(null)
      setPlayingVerse(verseId)
      audio.play().catch(() => {})
    }
  }
  const passageInfo = useMemo(() => {
    if (!passageId) return null
    const parts = passageId.split('.')
    const book = parts[0]
    const ch = parseInt(parts[1])
    let startVerse = 1
    let endVerse = null
    if (parts[2]?.includes('-')) {
      const vr = parts[2].split('-')
      startVerse = parseInt(vr[0])
      endVerse = parseInt(vr[1])
    } else if (parts[2]) {
      startVerse = parseInt(parts[2])
      endVerse = parts[3] ? parseInt(parts[3]) : startVerse
    }
    return { book, chapter: ch, startVerse, endVerse }
  }, [passageId])

  useEffect(() => {
    if (!passageInfo) return
    setLoading(true)
    setError(null)

    const { book, chapter, startVerse, endVerse } = passageInfo
    const limit = endVerse ? endVerse - startVerse + 1 : 50

    fetch(`/api/v1/chapter/${book}.${chapter}?limit=${limit}`)
      .then(r => r.json())
      .then(d => {
        if (d.ok) {
          const vs = (d.data?.verses || d.data?.verse_list || []).filter(v => {
            const vn = parseInt(v.verse || v.verse_num)
            return vn >= startVerse && (!endVerse || vn <= endVerse)
          }).map(v => ({
            id: v.id || `${book}.${chapter}.${v.verse || v.verse_num}`,
            text_english: v.text_english || v.text || '',
            text_hebrew: v.text_hebrew || '',
            verse: parseInt(v.verse || v.verse_num),
          }))
          setVerses(vs)
        } else {
          setError(d.detail || 'Failed to load passage')
        }
      })
      .catch(e => setError(e.message))
      .finally(() => setLoading(false))
  }, [passageInfo])

  // Server known-word coverage (LingQ-style readability dial, FSRS-backed).
  useEffect(() => {
    const { book, chapter } = passageInfo
    if (!book || !chapter) return
    const token = currentSessionToken()
    const owner = token ? userId : hebrewDeviceId()
    setCoverage(null)
    fetch(`/api/v1/hebrew/coverage?book=${encodeURIComponent(book)}&chapter=${chapter}&user_id=${encodeURIComponent(owner)}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    })
      .then(r => r.json())
      .then(d => {
        if (d.ok) {
          setCoverage(d.data)
          if (Array.isArray(d.data.known_folded)) setServerKnown(new Set(d.data.known_folded))
        }
      })
      .catch(() => {})
  }, [passageInfo.book, passageInfo.chapter, userId])

  // Load known words from user's learning progress
  useEffect(() => {
    if (!userId) return
    const token = currentSessionToken()
    const owner = token ? userId : hebrewDeviceId()
    fetch(`/api/v1/learn/modules?user_id=${encodeURIComponent(owner)}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    })
      .then(r => r.json())
      .then(d => {
        if (d.ok) {
          // Collect mastered vocabulary
          const known = new Set()
          for (const m of (d.data?.modules || [])) {
            if (m.status === 'mastered') known.add(m.title.toLowerCase())
          }
          setKnownWords(known)
        }
      })
      .catch(() => {})
  }, [userId])

  // Tokenize Hebrew text into word tokens. Known = server FSRS mastery
  // first (one "known" everywhere), local marks as fallback.
  const tokens = useMemo(() => {
    if (!verses.length) return []
    const result = []
    for (const v of verses) {
      if (!v.text_hebrew) continue
      // Split Hebrew into individual word tokens
      const words = v.text_hebrew.split(/\s+/).filter(w => w.length > 0)
      for (const w of words) {
        const cleaned = w.replace(/[^\u0590-\u05fe]/g, '')
        result.push({
          word: w,
          cleaned,
          verse_id: v.id,
          known: serverKnown.has(foldHebrew(cleaned)) || knownWords.has(w) || knownWords.has(cleaned),
        })
      }
    }
    return result
  }, [verses, knownWords, serverKnown])

  // Look up a word's definition + morphology (POS, prefixes) from its verse
  const lookupWord = async (word, verseId) => {
    setPracticeError('')
    const cleaned = word.replace(/[^\u0590-\u05fe]/g, '')
    if (cleaned) postEncounter(cleaned, verseId)
    const base = {
      word: cleaned,
      verse_id: verseId || null,
      definition: 'Word not found',
      lemma: '', root: '', transliteration: '', frequency: '',
      pos: '', morph: '', prefix: null,
    }
    try {
      // 1. Morphology from the verse's grammar data (OSHB morph codes)
      if (verseId) {
        const g = await fetch(`/api/v1/verses/${verseId}/grammar`)
        const gd = await g.json()
        if (gd.ok) {
          // find the word by normalized match (strip / and niqqud)
          const norm = (s) => (s || '').replace(/[\u0591-\u05c7]/g, '').replace(/\//g, '')
          const ntarget = norm(cleaned)
          const gram = (gd.data?.words || []).find(w => norm(w.hebrew) === ntarget)
          if (gram) {
            base.pos = gram.pos || ''
            base.morph = gram.morph || ''
            base.lemma = gram.lemma || ''
            // prefix: the surface form is "prefix/root" — split on '/'
            const parts = (gram.hebrew || '').split('/')
            if (parts.length > 1) {
              base.prefix = parts.slice(0, -1).join('/')
            }
            if (gram.english) base.definition = gram.english
          }
        }
      }
      // 2. Lexicon definition
      const r = await fetch(`/api/v1/lexicon/search?q=${encodeURIComponent(cleaned)}&limit=1`)
      const d = await r.json()
      if (d.ok && d.data?.results?.length > 0) {
        const verseLemma = String(base.lemma).split('/').at(-1).trim()
        const entry = d.data.results.find(entry => !verseLemma || String(entry.lemma) === verseLemma)
        if (entry) {
          base.definition = entry.definition || base.definition
          base.lemma = base.lemma || entry.lemma || ''
          base.root = entry.root_letters || base.root
          base.transliteration = entry.transliteration || base.transliteration
          base.frequency = entry.frequency || base.frequency
        }
      } else {
        // No /api/v1/strongs route exists — the lexicon miss above is the
        // final word; leave the grammar-derived definition as-is.
      }
    } catch {
      base.definition = base.definition || 'Lookup failed'
    }
    setSelectedWord(base)
  }

  // Play the clicked word: real audio slice from its verse, else TTS word audio
  const playWord = async (word, verseId) => {
    const cleaned = word.replace(/[^\u0590-\u05fe]/g, '')
    if (audioRef.current) { audioRef.current.pause(); audioRef.current = null }
    try {
      // 1. Try the real Shmuelof slice from the aligned verse (authentic)
      if (verseId) {
        const r = await fetch(`/api/v1/hebrew/word-audio/${verseId}?word=${encodeURIComponent(cleaned)}`)
        if (r.ok) {
          const url = r.url
          const a = new Audio(url)
          audioRef.current = a
          a.play().catch(() => {})
          return
        }
      }
      // 2. Fallback: TTS word audio (kokoro) — served from lesson words by node?
      //    The passage reader has no node_id, so try the plain-hebrew route.
      //    URL lookup pooled (deduped cache); playback keeps its own element
      //    so tapping another word cuts the current one.
      const fallbackUrl = await fetchAudioUrl(cleaned)
      if (fallbackUrl) {
        const a = new Audio(fallbackUrl)
        audioRef.current = a
        a.play().catch(() => {})
      }
    } catch {}
  }

  // Add unknown words to practice queue — mined via add-word so every
  // card carries a node_id and ratings persist into FSRS (schedulable).
  const generatePractice = async () => {
    const unknown = tokens.filter(t => !t.known && t.cleaned.length > 1)
      .slice(0, 10)
    setPracticeError('')
    const cards = []
    const seen = new Set()
    for (let i = 0; i < unknown.length; i++) {
      const t = unknown[i]
      let added
      try { added = await addWord(t.cleaned) } catch { continue }
      const nodeId = added.node_id
      if (!nodeId || seen.has(nodeId)) continue
      seen.add(nodeId)
      cards.push({
        id: `passage-vocab-${i}`,
        type: 'vocab',
        node_id: nodeId,
        data: {
          ...added.vocabulary,
          word: t.word,
          language: 'hebrew',
          verse_ref: t.verse_id,
          node_id: nodeId,
        },
      })
    }
    setPracticeCards(cards)
    if (cards.length) setShowCards(true)
    else setPracticeError('No review cards could be prepared for these words.')
  }

  if (loading) return <div className="p-8 text-center text-sm text-neutral-400 animate-pulse">Loading passage…</div>
  if (error) return <div className="p-4 text-red-500 text-sm">{error}</div>
  if (!verses.length) return <div className="p-8 text-center text-sm text-neutral-400">No verses found.</div>

  if (showCards) {
    return (
      <div>
        <div className="max-w-3xl mx-auto px-4 pt-2">
          <button onClick={() => { setShowCards(false); setPracticeCards([]) }}
            className="text-sm text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer">
            ← Back to Passage
          </button>
        </div>
        <CardQueue
          cards={practiceCards}
          title="Passage Vocabulary"
          emptyMessage="No new words to learn!"
          onRate={async (card, val) => {
            const nodeId = card?.node_id || card?.data?.node_id || ''
            if (!nodeId) return undefined
            try {
              const token = currentSessionToken()
              const owner = token ? userId : hebrewDeviceId()
              const response = await fetch('/api/v1/hebrew/fsrs/review', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
                body: JSON.stringify({ node_id: nodeId, rating: val, user_id: owner, card_mode: '' }),
              })
              if (!response.ok || !(await response.json()).ok) return null
            } catch { return null }
            return undefined
          }}
        />
      </div>
    )
  }

  return (
    <div className="max-w-3xl mx-auto px-4 py-6">
      {/* Header */}
      <div className="flex items-center justify-between mb-4">
        <div>
          <h2 className="text-lg font-semibold text-neutral-800 dark:text-neutral-200">
            <button onClick={() => window.dispatchEvent(new CustomEvent('scripture-navigate', {detail: {book: passageInfo.book, chapter: passageInfo.chapter}}))}
              className="hover:text-blue-600 dark:hover:text-blue-400 cursor-pointer transition-colors">{passageInfo.book}.{passageInfo.chapter}</button>
            {passageInfo.startVerse}{passageInfo.endVerse ? `-${passageInfo.endVerse}` : ''}
          </h2>
          <p className="text-xs text-neutral-500">{tokens.length} words · {verses.length} verses</p>
          {coverage && (
            <p className="text-xs mt-1" title={`${coverage.tokens_known}/${coverage.tokens_total} tokens known · ${coverage.types_known}/${coverage.types_total} word forms · tap highlighted words to mine them`}>
              <span className={`font-semibold ${coverage.coverage >= 0.95 ? 'text-green-600 dark:text-green-400' : coverage.coverage >= 0.8 ? 'text-amber-600 dark:text-amber-400' : 'text-rose-600 dark:text-rose-400'}`}>
                📖 {Math.round(coverage.coverage * 100)}% known
              </span>
              <span className="text-neutral-400"> · {coverage.unknown?.length ? `${coverage.unknown.length}+ forms to mine — tap a word` : 'nothing left to mine here'}</span>
            </p>
          )}
        </div>
        <button onClick={generatePractice}
          className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-medium cursor-pointer transition-colors">
          Practice Unknown ({tokens.filter(t => !t.known && t.cleaned.length > 1).length})
        </button>
      </div>

      {/* Legend */}
      <div className="flex items-center gap-3 mb-4 text-[10px] text-neutral-500">
        <span className="flex items-center gap-1">
          <span className="w-2.5 h-2.5 rounded-full bg-green-500" /> Known
        </span>
        <span className="flex items-center gap-1">
          <span className="w-2.5 h-2.5 rounded-full bg-amber-500" /> Learning
        </span>
        <span className="flex items-center gap-1">
          <span className="w-2.5 h-2.5 rounded-full bg-red-500" /> Unknown
        </span>
      </div>

      {/* Passage text — Hebrew with color-coded words */}
      <div className="p-5 rounded-xl bg-white dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 shadow-sm">
        <div className="text-xl font-serif leading-loose text-right"
          style={{ fontFamily: "'SBL_Hebrew','Ezra_SIL','Times_New_Roman',serif" }}
          dir="rtl">
          {tokens.map((t, i) => (
            <span key={i}
              onClick={() => lookupWord(t.cleaned, t.verse_id)}
              className={`cursor-pointer transition-colors rounded px-0.5 ${
                t.known
                  ? 'text-green-600 dark:text-green-400'
                  : t.cleaned.length > 1
                    ? 'text-red-500 dark:text-red-300 hover:bg-red-100 dark:hover:bg-red-900/30'
                    : 'text-neutral-400'
              }`}
              title={t.cleaned}>
              {t.word}{' '}
            </span>
          ))}
        </div>
      </div>

      {/* English side-by-side with audio */}
      <details className="mt-3">
        <summary className="text-xs text-neutral-400 cursor-pointer hover:text-neutral-600">Show English</summary>
        <div className="mt-2 p-3 rounded-lg bg-neutral-50 dark:bg-neutral-900/50 text-sm text-neutral-600 dark:text-neutral-400 leading-relaxed">
          {verses.map((v, i) => (
            <p key={i} className="mb-1 flex items-start gap-2">
              <span className="flex-1">{v.text_english}</span>
              {audioData[v.id] && (
                <button onClick={() => playVerse(v.id)}
                  className={`shrink-0 mt-0.5 text-[10px] px-1.5 py-0.5 rounded cursor-pointer transition-colors ${
                    playingVerse === v.id
                      ? 'bg-red-100 dark:bg-red-900/30 text-red-600 dark:text-red-400'
                      : 'bg-neutral-200 dark:bg-neutral-700 text-neutral-500 hover:text-neutral-700'
                  }`}
                  title={playingVerse === v.id ? 'Stop' : `Play ${v.text_hebrew ? 'Hebrew audio' : ''}`}>
                  {playingVerse === v.id ? '⏹' : '🔊'}
                </button>
              )}
            </p>
          ))}
        </div>
      </details>

      {/* Word definition popup — with morphology + audio */}
      {selectedWord && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30" onClick={() => setSelectedWord(null)}>
          <div className="bg-white dark:bg-neutral-800 rounded-xl shadow-xl border border-neutral-200 dark:border-neutral-700 p-5 max-w-sm w-full mx-4" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-3">
              <div className="text-right">
                <p className="text-2xl font-serif text-neutral-800 dark:text-neutral-200"
                  style={{ fontFamily: "'SBL_Hebrew','Ezra_SIL','Times_New_Roman',serif" }}>
                  {selectedWord.word || ''}
                </p>
                {/* Parts of speech + prefix breakdown */}
                <div className="flex flex-wrap gap-1.5 mt-1.5">
                  {selectedWord.pos && (
                    <span className="text-[9px] px-1.5 py-0.5 rounded bg-indigo-100 dark:bg-indigo-900/40 text-indigo-600 dark:text-indigo-400 font-medium uppercase tracking-wide">
                      {selectedWord.pos}
                    </span>
                  )}
                  {selectedWord.prefix && (
                    <span className="text-[9px] px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-300 font-mono"
                      title={`Prefix: ${selectedWord.prefix}`}>
                      prefix {selectedWord.prefix}
                    </span>
                  )}
                  {selectedWord.morph && (
                    <span className="text-[9px] px-1.5 py-0.5 rounded bg-neutral-100 dark:bg-neutral-800 text-neutral-500 dark:text-neutral-400 font-mono"
                      title={`OSHB morphology: ${selectedWord.morph}`}>
                      {selectedWord.morph}
                    </span>
                  )}
                </div>
              </div>
              {/* Play button — real slice or TTS */}
              <button onClick={() => playWord(selectedWord.word, selectedWord.verse_id)}
                className="shrink-0 w-11 h-11 rounded-full bg-blue-600 hover:bg-blue-700 text-white text-lg flex items-center justify-center cursor-pointer transition-colors shadow-md"
                title="Play word in Hebrew">
                🔊
              </button>
            </div>
            <p className="text-sm text-neutral-700 dark:text-neutral-300">{selectedWord.definition}</p>
            {selectedWord.transliteration && (
              <p className="text-xs font-medium text-emerald-600 dark:text-emerald-400 mt-1" title="Visual speaking guide — say it like this">
                [{selectedWord.transliteration}] 🔊
              </p>
            )}
            <div className="flex flex-wrap gap-2 mt-2 text-[10px] text-neutral-400">
              {selectedWord.lemma && <span>Strong's: {selectedWord.lemma}</span>}
              {selectedWord.root && <span>Root: {selectedWord.root}</span>}
              {selectedWord.transliteration && <span>{selectedWord.transliteration}</span>}
              {selectedWord.frequency && <span>Occurrences: {selectedWord.frequency}</span>}
            </div>
            {practiceError && <p role="alert" className="mt-2 text-sm text-red-700 dark:text-red-300">{practiceError}</p>}
            {minedWords.has(wordKey(selectedWord.word, selectedWord.lemma)) ? (
              <p className="mt-3 w-full py-1.5 rounded-lg text-xs font-medium text-center bg-green-100 dark:bg-green-900/30 text-green-700 dark:text-green-300">
                ✓ Mined — in your review queue
              </p>
            ) : (
            <button onClick={() => {
              mineWord(selectedWord)
            }}
              disabled={mining}
              className="mt-3 w-full py-1.5 rounded-lg text-xs font-medium bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50 cursor-pointer transition-colors">
              {mining ? 'Mining…' : '+ Mine this word (adds to reviews)'}
            </button>
            )}
            <button onClick={() => {
              // Add this word to practice cards
              setSelectedWord(null)
            }}
              className="mt-2 w-full py-1.5 rounded-lg text-xs font-medium bg-neutral-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300 hover:bg-neutral-200 dark:hover:bg-neutral-700 cursor-pointer transition-colors">
              Keep reading →
            </button>
          </div>
        </div>
      )}

      {!selectedWord && practiceError && <p role="alert" className="mt-2 text-sm text-red-700 dark:text-red-300">{practiceError}</p>}
      {/* Stats */}
      <div className="mt-4 flex items-center gap-4 text-[10px] text-neutral-400">
        <span>Known: {tokens.filter(t => t.known).length}/{tokens.length}</span>
        <span>Unknown: {tokens.filter(t => !t.known && t.cleaned.length > 1).length}</span>
        <span>{Math.round((tokens.filter(t => t.known).length / tokens.length) * 100)}% complete</span>
      </div>
    </div>
  )
}
