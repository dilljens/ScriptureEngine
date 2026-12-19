/**
 * LLM Chat Panel — triggered by Ctrl+P.
 *
 * Auto-saves every message to the server for persistence and review.
 * Uses react-markdown for content rendering with clickable VerseChips.
 */

import React, { useState, useEffect, useRef, useCallback } from 'react'
import QuizCard from './QuizCard'
import HebrewQuizCard from './HebrewQuizCard'
import VersePreviewCard from './VersePreviewCard'
import VersePopup from './VersePopup'
import { useToggles } from './ToggleProvider'
import { conversationCreate, conversationAddMessage, conversationGet, conversationList, conversationShare, chat, chatStream, getChatInstructions, currentUserId, currentSessionToken } from '../api'
import { preprocess as preprocessScripture, createComponents, ScriptureMarkdown, findVerseRefs } from '../lib/scripture-markdown'
import { escapeHtml, safeUrlTransform } from '../lib/sanitize'
import { copyText } from '../lib/clipboard'
import { prefetchChapter, bookChapterOf } from '../lib/chapterCache'
import { parseStandardRef, resolveBook } from '../refParser'
import { canonicalBookId } from '../bookNames'
import { isWelcome, mergeMessages } from '../lib/chat-messages'

// ── Cross-instance message delivery ──
// The inline chat tab unmounts when the user navigates away mid-stream. The
// in-flight fetch keeps running, so the old instance still finalizes and saves
// — but the freshly mounted instance would restore before that save lands.
// This tiny pub/sub lets a finished instance push its final message list to
// any other live instance of the same session.
const restoreListeners = new Set()
function publishRestore(sessionId, messages) {
  for (const fn of restoreListeners) fn(sessionId, messages)
}
function subscribeRestore(fn) {
  restoreListeners.add(fn)
  return () => restoreListeners.delete(fn)
}

// Stable id for a message (server-restored messages have none and fall back
// to their array index for React keys).
function mkMsg(role, content, extra = {}) {
  return {
    id: `m-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
    role,
    content,
    timestamp: new Date().toISOString(),
    ...extra,
  }
}

// ── Verse ref detection ──

const VERSE_REF_RE = /([a-z0-9_]+)\.(\d+)\.(\d+)/gi

// Map full book names to their IDs — matches the LLM's 📖 output format
const BOOK_NAME_MAP = {
  // Apocrypha
  tobit: 'tob', judith: 'jdt',
  wisdom: 'wis', 'wisdom of solomon': 'wis', sirach: 'sir',
  'ecclesiasticus': 'sir', baruch: 'bar', 'prayer of manasses': 'man',
  '1 maccabees': '1ma', '2 maccabees': '2ma',
  '1 esdras': '1esd', '2 esdras': '2esd',
  'additions to esther': 'esga', 'song of three': 's3y',
  susanna: 'sus', 'bel and the dragon': 'bel', 'psalm 151': 'psa151',

  genesis: 'gen', exodus: 'exo', leviticus: 'lev', numbers: 'num', deuteronomy: 'deu',
  joshua: 'josh', judges: 'judg', ruth: 'ruth',
  '1 samuel': '1sam', '2 samuel': '2sam', '1 kings': '1kgs', '2 kings': '2kgs',
  '1 chronicles': '1chr', '2 chronicles': '2chr', ezra: 'ezra', nehemiah: 'neh',
  esther: 'esth', job: 'job', psalm: 'psa', psalms: 'psa', proverbs: 'prov',
  ecclesiastes: 'eccl', 'song of solomon': 'song', isaiah: 'isa', jeremiah: 'jer',
  lamentations: 'lam', ezekiel: 'ezek', daniel: 'dan', hosea: 'hos', joel: 'joel',
  amos: 'amos', obadiah: 'obad', jonah: 'jonah', micah: 'mic', nahum: 'nah',
  habakkuk: 'hab', zephaniah: 'zeph', haggai: 'hag', zechariah: 'zech', malachi: 'mal',
  matthew: 'matt', mark: 'mark', luke: 'luke', john: 'john', acts: 'acts',
  romans: 'rom', '1 corinthians': '1cor', '2 corinthians': '2cor', galatians: 'gal',
  ephesians: 'eph', philippians: 'phil', colossians: 'col',
  '1 thessalonians': '1thes', '2 thessalonians': '2thes',
  '1 timothy': '1tim', '2 timothy': '2tim', titus: 'titus', philemon: 'philem',
  hebrews: 'heb', james: 'james', '1 peter': '1pet', '2 peter': '2pet',
  '1 john': '1john', '2 john': '2john', '3 john': '3john', jude: 'jude',
  revelation: 'rev',
  '1 nephi': '1ne', '2 nephi': '2ne', jacob: 'jacob', enos: 'enos',
  jarom: 'jarom', omni: 'omni', 'words of mormon': 'wom', mosiah: 'mosiah',
  alma: 'alma', helaman: 'hel', '3 nephi': '3ne', '4 nephi': '4ne',
  mormon: 'morm', ether: 'ether', moroni: 'moro',
  moses: 'moses', abraham: 'abraham', 'joseph smith—matthew': 'jsm',
  'joseph smith—history': 'jsh', 'articles of faith': 'aoff',
  'doctrine and covenants': 'dc',
  // Common abbreviations the LLM might use
  ezr: 'ezra', est: 'esth', eccl: 'eccl',
  jon: 'jonah',
  mrk: 'mark', lk: 'luke', jn: 'john',
  '1 cor': '1cor', '2 cor': '2cor',
  '1 thes': '1thes', '2 thes': '2thes', '1 tim': '1tim', '2 tim': '2tim',
  tit: 'titus', heb: 'heb', jam: 'james',
  '1 pet': '1pet', '2 pet': '2pet', '1 jn': '1john', '2 jn': '2john', '3 jn': '3john',
  rev: 'rev',
  '1 ne': '1ne', '2 ne': '2ne', wom: 'wom',
  hel: 'hel', '3 ne': '3ne', '4 ne': '4ne',
  abr: 'abraham', 'd&c': 'dc', dc: 'dc',
  // Additional standard abbreviations used by the LLM
  exod: 'exo', deut: 'deu',
  '1 sam': '1sam', '2 sam': '2sam', '1 kgs': '1kgs', '2 kgs': '2kgs',
  '1 chr': '1chr', '2 chr': '2chr',
  ps: 'psa',
  mt: 'matt', mk: 'mark',
  jas: 'james',
  'joseph smith-matthew': 'jsm', 'joseph smith-history': 'jsh',
  // DSS
  'community rule': '1QS', 'serek hayahad': '1QS', 'serek': '1QS',
  'war scroll': '1QM', 'milhamah': '1QM',
  'hodayot': '1QHa', 'thanksgiving hymns': '1QHa', 'thanksgiving scroll': '1QHa',
  'pesher habakkuk': '1QpHab',
  'melchizedek scroll': '11Q13', '11q13': '11Q13',
  'temple scroll': '11Q19', '11q19': '11Q19',
  'damascus document': 'CD', 'cd': 'CD',
  'songs of sabbath sacrifice': '4Q400', 'sabbath sacrifice': '4Q400',
  'genesis apocryphon': '1Q20',
  'book of giants': 'bookgiants',
  // Pseudepigrapha
  '1 enoch': '1en', 'ethiopic enoch': '1en',
  '2 enoch': '2en', 'slavonic enoch': '2en',
  'jubilees': 'jub', 'book of jubilees': 'jub',
  'ascension of isaiah': 'ascis',
  'assumption of moses': 'asmos',
  'testament of abraham': 'tabr',
  'testament of job': 'tjob',
  'testament of solomon': 'tsol',
  'life of adam and eve': '1adae',
  'apocalypse of abraham': 'apabr',
  'apocalypse of elijah': 'apelj',
  'apocryphon of joshua': 'apjosh',
  'psalms of solomon': 'psssol',
  'odes of solomon': 'odessol',
  'joseph and asenath': 'josasen',
  'book of jasher': 'jasher', 'jasher': 'jasher',
  'ladder of jacob': 'ladjac',
  'prayer of azariah': 'azar',
  // Expanded Canon
  'shepherd of hermas': '1her', 'hermas': '1her',
  'apocalypse of peter': 'apet',
  'epistle of barnabas': 'barn', 'barnabas': 'barn',
  'gospel of nicodemus': 'gnic', 'nicodemus': 'gnic',
}

function resolveBookName(name) {
  // Use the comprehensive alias table from refParser first (covers all OT/NT/BoM/PGP books)
  const bookId = resolveBook(name)
  if (bookId) return bookId
  // Fallback: check BOOK_NAME_MAP (has some DSS/Pseudepigrapha aliases not in BOOK_ALIASES)
  const key = name.trim().toLowerCase().replace(/[—–]/g, '—')
  if (BOOK_NAME_MAP[key]) return BOOK_NAME_MAP[key]
  const firstWord = key.split(/\s/)[0]
  if (BOOK_NAME_MAP[firstWord]) return BOOK_NAME_MAP[firstWord]
  return null
}

/** Pre-process markdown to detect verse references in 📖 format + gen.1.1 */
export function preprocessVerses(markdown) {
  if (!markdown) return ''
  let result = markdown

  // Strip Bible version annotations like (WEB), (KJV) so they don't interfere with ref matching
  result = result.replace(/\(WEB\)|\(KJV\)|\(LEB\)|\(BSB\)|\(YLT\)/gi, '')

  // Match criteria: must be a known book name from BOOK_NAME_MAP
  function tryReplaceBookRef(match, bookName, chapter, verseStr) {
    const bookId = resolveBookName(bookName)
    if (!bookId) return match // not a known book, leave as-is
    const firstVerse = verseStr ? verseStr.split(/[-,]/)[0] : '1'
    return `:verse[${bookId}.${chapter}.${firstVerse}]`
  }

  // 1. Match "Book Name ch:vs" or "Book Name ch.vs" with optional leading ** or 📖
  // Handles: Genesis 1:1, Isaiah 2:3-4, **📖 Genesis 1:1**, 📖Genesis 1.1, etc.
  // Also matches number-prefixed books: "1 Nephi 3:7", "2 Corinthians 5:17",
  // and chapter-only refs: "1 John 3", "Psalm 23" (linked at verse 1).
  // The book span may swallow preceding prose ("we see in 1 John 3") — retry
  // with leading words stripped until a known book resolves, and keep the
  // stripped prose in the output (never delete the user's words).
  result = result.replace(
    /\*{0,2}(?:📖)?\s*(?:(?:[1-5]\s+)?[A-Za-z][A-Za-z\s—–&.-]+?)\s*(\d+)(?!\d)(?!\s+[A-Z][A-Za-z ]{0,24}?\s+\d+)(?:\s*([:.])\s*(\d+(?!\d)(?:\s*(?:[-–—]\s*\d+(?!\d)(?!\s*:\s*\d+)|[,;]\s*\d+))*))?(?!\s*:\s*\d+)(?!\s*[-–—]\s*\d+(?!\d)\s*:\s*\d+)\s*\*{0,2}/g,
    (match, chapter, _sep, verseStr) => {
      // Extract the book name: strip leading ** and 📖, take everything before the chapter number
      let clean = match.replace(/^\*{0,2}(?:📖)?\s*/, '').replace(/\s*\d+(?:\s*[:.]\s*\d+(?:\s*(?:[-–—]\s*\d+|[,;]\s*\d+))*)?\s*\*{0,2}$/, '').trim()
      // Strip leading > blockquote markers for resolution (they stay in the
      // output — they sit outside the match). Do NOT strip noise words here:
      // the drop-loop below preserves them as prefix text instead of eating them.
      clean = clean.replace(/^[>|]+\s*/i, '')
      // Strip trailing punctuation that might stick to book name: .,;:!?()[]"'—
      clean = clean.replace(/[.,;:!?()\[\]""'—–-]+$/g, '').trim()
      // The match's leading whitespace (eaten by the pattern's \s*) is
      // re-emitted so words never glue to the chip ("Read:verse[...]" bug).
      const lead = (match.match(/^\s*/) || [''])[0]
      const words = clean.split(/\s+/).filter(Boolean)
      for (let drop = 0; drop < words.length; drop++) {
        const bookId = resolveBookName(words.slice(drop).join(' '))
        if (!bookId) continue
        const prefix = words.slice(0, drop).join(' ')
        const versePart = verseStr ? verseStr.replace(/\s+/g, '').replace(/[–—]/g, '-').replace(/;/g, ',') : '1'
        return `${lead}${prefix ? `${prefix} ` : ''}:verse[${bookId}.${chapter}.${versePart}]`
      }
      return match
    }
  )

  // 2. Replace gen.1.1 or gen:1:1 format (book.chapter.verse)
  // Also captures ranges like gen.1.1-12 or exo.25.18-22
  result = result.replace(
    /:verse\[[^\]]+\]|([a-z0-9_]+)[.:](\d+)[.:](\d+)(?:\s*[-–—]\s*(\d+))?/gi,
    (match, book, ch, vs, vsEnd) => {
      if (book) {
        const versePart = vsEnd ? `${vs}-${vsEnd}` : vs
        return `:verse[${canonicalBookId(book)}.${ch}.${versePart}]`
      }
      return match // already a marker
    }
  )

  // 3. Replace book.chapter format (gen.3, isa.55) — 2-part refs (skip existing markers)
  // Must have at least one letter to be a valid book ID (avoids matching "26.1" or "1.2")
  result = result.replace(
    /:verse\[[^\]]+\]|([a-z0-9_]*[a-z][a-z0-9_]*)\.(\d+)\b(?!\.\d+)/gi,
    (match, book, ch) => {
      if (book) return `:verse[${canonicalBookId(book)}.${ch}.1]`
      return match // already a marker
    }
  )

  // 4. Catch-all: remaining "Book ch:vs" or "Book ch.vs" patterns missed by passes 1-3
  // Handles edge cases like "Gen. 1:1", "(see Isa 55:6)", "Ex 20:1-5", etc.
  // Same prose-tolerant retry as pass 1: strip leading words until a known
  // book resolves, preserving the stripped prose.
  result = result.replace(
    /:verse\[[^\]]+\]|([a-zA-Z][a-zA-Z\s]*?)\.?\s*(\d+)(?!\d)\s*[.:]\s*(\d+)(?!\d)(?:\s*[-–—]\s*(\d+)(?!\d)(?!\s*:\s*\d+))?(?!\s*:\s*\d+)(?!\s*[-–—]\s*\d+(?!\d)\s*:\s*\d+)/g,
    (match, book, ch, vs, vsEnd) => {
      if (!book) return match // already a :verse[...] marker
      let clean = book.trim().replace(/[.,;:!?)\]}>"']+$/, '').trim()
      if (!clean) return match
      const words = clean.split(/\s+/).filter(Boolean)
      for (let drop = 0; drop < words.length; drop++) {
        const bookId = resolveBookName(words.slice(drop).join(' '))
        if (!bookId) continue
        const prefix = words.slice(0, drop).join(' ')
        const versePart = vsEnd ? `${vs}-${vsEnd}` : vs
        return `${prefix ? `${prefix} ` : ''}:verse[${bookId}.${ch}.${versePart}]`
      }
      return match
    }
  )

  // Post-process: convert D&C refs from "dc.N.V" to "dcN.N.V"
  // D&C uses section numbers as book IDs, e.g. dc76.76.22 not dc.76.22
  result = result.replace(
    /:verse\[dc\.(\d+)\.(\d+(?:-\d+)?)\]/g,
    (match, ch, vs) => `:verse[dc${ch}.${ch}.${vs}]`
  )

  return result
}

/** Check if a line looks like a standalone verse reference (not inside a code block or heading) */
function isStandaloneVerse(line) {
  return VERSE_REF_RE.test(line)
}


// ── System Prompt ──

const SYSTEM_PROMPT = `You are a scripture study assistant for the Scripture Engine. The server provides a detailed system prompt with available tools — refer to those tool definitions for exact call syntax.

## Formatting — USE THESE MARKERS
- Use :verse[book.chapter.verse] for verse references (e.g., :verse[gen.1.1], :verse[dc76.76.22])
- Use :entity[Name] for entities (e.g., :entity[Abraham])
- Use :gematria[word=value] for gematria (e.g., :gematria[Messiah=358])
- Use :strong[H430] for Strong's numbers
- Use :conn[verseA↔verseB] for connection links

## Study Approach
1. Start with what the text actually says — quote the actual words
2. Distinguish linguistic connections from interpretive traditions
3. All scripture testifies of Christ — show the connection when the text supports it
4. Report confidence as percentage from tool results
5. Use full book names: "Genesis 1:1", "D&C 76:22", "1 Nephi 3:7"
6. Never mention tools, searches, queries, or your process (no 'I searched…', no tool names, no methods section). Findings and citations only.

Be concise, accurate, and cite verse references.`

const CHAT_MODE_LABELS = { chat: 'General', hebrew: 'Hebrew Tutor' }
const normalizeChatMode = (mode) => mode === 'hebrew' ? 'hebrew' : 'chat'


// ── Chat Panel Component ──

export default function ChatPanel({ open, onClose, onNavigate, onOpenTab, initialMessage, onInitialConsumed, mode: initialMode = 'chat', variant = 'overlay' }) {
  const { searchWorks, searchLayers, searchLang, bibleVersion, enabledTools, searchScopes } = useToggles?.() || {}
  const userId = useRef(currentUserId())
  const [chatMode, setChatMode] = useState(() => normalizeChatMode(initialMode))
  const [chatModel, setChatModel] = useState(null)
  const [messages, setMessages] = useState([])
  // Perf (Track D2): window the history — only the latest bubbles run the
  // markdown pipeline per render/stream token. Indices stay absolute so
  // edit/copy/share/verse-expansion are unaffected.
  const HIST_WINDOW = 30
  const [historyShown, setHistoryShown] = useState(HIST_WINDOW)
  const [input, setInput] = useState('')
  const [waiting, setWaiting] = useState(false)
  const [sessionId, setSessionId] = useState(null)
  const [truncatedRun, setTruncatedRun] = useState(null)  // {placeholderId, allMessages} when finish_reason=length
  const [regenerating, setRegenerating] = useState(false) // server auto-regenerating with more budget
  const [resumedNotice, setResumedNotice] = useState(false) // "resumed in background" chip
  const truncatedRunRef = useRef(null)
  const waitingRef = useRef(false)
  const pendingPollRef = useRef(null)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState(false)
  const [showRecent, setShowRecent] = useState(false)
  const [recentSessions, setRecentSessions] = useState([])
  const [loadingRecent, setLoadingRecent] = useState(false)
  const [restoring, setRestoring] = useState(open)
  const [activeVerse, setActiveVerse] = useState(null) // {ref} — open in the VersePopup drawer
  const [editingIdx, setEditingIdx] = useState(null)   // index of user message being edited, or null
  const [editText, setEditText] = useState('')          // text while editing
  const [copiedIdx, setCopiedIdx] = useState(null)      // index of just-copied message for feedback
  const [visitedRefs, setVisitedRefs] = useState(() => {
    // Refs the user already opened turn green. Persisted globally (capped)
    // so visited state survives reloads and new sessions.
    try {
      const raw = JSON.parse(localStorage.getItem('chat_visited_refs') || '[]')
      return new Set(Array.isArray(raw) ? raw.slice(-500) : [])
    } catch { return new Set() }
  })
  // Mark a ref visited (green) + warm the chapter cache so the drawer
  // opens instantly, then open the right-side VersePopup drawer.
  const openVerseDrawer = useCallback((ref) => {
    if (!ref) return
    setVisitedRefs(prev => {
      if (prev.has(ref)) return prev
      const next = new Set(prev)
      next.add(ref)
      try {
        const arr = [...next].slice(-500)
        localStorage.setItem('chat_visited_refs', JSON.stringify(arr))
      } catch {}
      return next
    })
    const loc = bookChapterOf(ref)
    if (loc) prefetchChapter(loc.book, loc.chapter)
    setActiveVerse({ ref })
  }, [])
  // Hover intent: prefetch the chapter before the tap lands.
  const prefetchVerse = useCallback((ref) => {
    const loc = bookChapterOf(ref)
    if (loc) prefetchChapter(loc.book, loc.chapter)
  }, [])
  const [previewRef, setPreviewRef] = useState(null) // { ref: "gen.1.1", label: "Genesis 1:1" }
  const [responseMode, setResponseMode] = useState('auto') // 'auto', 'short', 'medium', 'deep'
  const [showModeMenu, setShowModeMenu] = useState(false)
  const [showChatModeMenu, setShowChatModeMenu] = useState(false)
  const [toolProgress, setToolProgress] = useState([]) // tool names called in current request
  const [streamingContent, setStreamingContent] = useState('')  // live text being streamed
  const [streamingThinking, setStreamingThinking] = useState('')  // live thinking being streamed
  const streamingContentRef = useRef('')  // ref accumulator for onDone closure freshness
  const streamingThinkingRef = useRef('')  // ref accumulator for onDone closure freshness
  const requestSeqRef = useRef(0)       // monotonically increasing per request — stale callbacks bail
  const messagesRef = useRef([])        // latest messages for save/restore callbacks
  const messagesScrollRef = useRef(null)
  const inputRef = useRef(null)
  const sessionRef = useRef(null)
  const abortRef = useRef(null)
  const titleSet = useRef(false)
  const nearBottomRef = useRef(true)    // autoscroll only when the user is near the bottom
  // Save on edit so switching tabs immediately after typing keeps the draft.
  // Prefer the state id as a fallback: WebKit can deliver the input event
  // before the sessionRef sync effect runs after a fresh session is created,
  // which would otherwise drop the very first change event's draft.
  const saveDraft = useCallback((text) => {
    const sid = sessionRef.current || sessionId
    if (!sid) return
    try {
      if (text) localStorage.setItem(DRAFT_PREFIX + sid, text)
      else localStorage.removeItem(DRAFT_PREFIX + sid)
    } catch {}
  }, [sessionId])
  useEffect(() => () => { clearTimeout(shareFlagTimer.current) }, [])

  const switchChatMode = useCallback((nextMode) => {
    const normalized = normalizeChatMode(nextMode)
    if (normalized === chatMode) return
    abortRef.current?.abort()
    requestSeqRef.current += 1
    setWaiting(false)
    setChatMode(normalized)
    setMessages([])
    setSessionId(null)
    sessionRef.current = null
    messagesRef.current = []
    setStreamingContent('')
    setStreamingThinking('')
    setToolProgress([])
    setActiveVerse(null)
    setTruncatedRun(null)
  }, [chatMode])

  // Resolve the provider-selected model instead of pinning the browser to
  // one vendor. If this lookup is unavailable, omitting model lets the
  // server apply its configured default.
  useEffect(() => {
    if (variant === 'overlay' && !open) return undefined
    let active = true
    setChatModel(null)
    getChatInstructions(chatMode)
      .then(res => {
        const model = res?.data?.model
        if (active && typeof model === 'string' && model.trim()) setChatModel(model)
      })
      .catch(() => {})
    return () => { active = false }
  }, [chatMode, open, variant])

  useEffect(() => {
    const normalized = normalizeChatMode(initialMode)
    if (normalized !== chatMode) switchChatMode(normalized)
  }, [initialMode, chatMode, switchChatMode])

  useEffect(() => { messagesRef.current = messages }, [messages])
  // Idle sweep: prefetch chapters for every verse ref visible in the
  // conversation, so tapping one opens the drawer with text ready.
  // Dedupes by book.chapter, caps the sweep, and yields to the browser.
  useEffect(() => {
    if (!messages?.length) return
    let cancelled = false
    const run = () => {
      if (cancelled) return
      const seen = new Set()
      for (const m of messages) {
        if (typeof m?.content !== 'string' || !m.content.includes('.')) continue
        for (const hit of findVerseRefs(m.content)) {
          const loc = bookChapterOf(hit.ref)
          if (!loc) continue
          const key = `${loc.book}.${loc.chapter}`
          if (seen.has(key)) continue
          seen.add(key)
          if (seen.size > 12) break
        }
        if (seen.size > 12) break
      }
      for (const key of seen) {
        const [book, ch] = key.split('.')
        prefetchChapter(book, parseInt(ch))
      }
    }
    const schedule = typeof requestIdleCallback === 'function'
      ? requestIdleCallback(run, { timeout: 3000 })
      : setTimeout(run, 800)
    return () => {
      cancelled = true
      if (typeof cancelIdleCallback === 'function' && typeof schedule === 'number') {
        try { cancelIdleCallback(schedule) } catch {}
      } else clearTimeout(schedule)
    }
  }, [messages])
  useEffect(() => { sessionRef.current = sessionId }, [sessionId])
  useEffect(() => { waitingRef.current = waiting }, [waiting])
  // Clear any pending-marker recovery poll on unmount
  useEffect(() => () => { if (pendingPollRef.current) clearTimeout(pendingPollRef.current) }, [])

  // Foreground notice: when the app was backgrounded mid-run and the user
  // returns, the job kept running server-side — show a brief "caught up" chip.
  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState === 'visible' && waitingRef.current) {
        setResumedNotice(true)
        setTimeout(() => setResumedNotice(false), 2500)
      }
    }
    document.addEventListener('visibilitychange', onVis)
    return () => document.removeEventListener('visibilitychange', onVis)
  }, [])

  // Estimate response length based on question content for auto mode
  const estimateTokens = useCallback((text) => {
    if (responseMode !== 'auto') {
      const modeMap = { short: 4096, medium: 32000, deep: 128000 }
      return modeMap[responseMode] || 128000
    }
    // Auto-detect: examine message length and keywords
    const len = text.length
    const hasDeepKeywords = /explain|compare|contrast|trace|analyze|walk through|break down|describe in detail|comprehensive|thorough|deep/i.test(text)
    const hasManyQuestions = (text.match(/\?/g) || []).length > 2
    const isLongQuery = len > 200

    if (hasDeepKeywords || (isLongQuery && hasManyQuestions)) return 128000 // deep
    if (isLongQuery || hasManyQuestions) return 32000 // medium
    return 4096 // short
  }, [responseMode])

  useEffect(() => { sessionRef.current = sessionId }, [sessionId])

  // ── Verse preview detection in input ──
  useEffect(() => {
    const trimmed = input.trim()
    if (!trimmed) { setPreviewRef(null); return }
    // Try parsing as a verse reference using the same parser as SearchBar
    const parsed = parseStandardRef(trimmed)
    if (parsed) {
      // Build refs: for a range, create array of verse refs; for chapter, just the book.chapter
      const refs = parsed.verses?.length > 0
        ? parsed.verses.map(v => `${parsed.book}.${parsed.chapter}.${v}`)
        : `${parsed.book}.${parsed.chapter}`
      const label = parsed.verse
        ? `${parsed.book} ${parsed.chapter}:${parsed.verse}${parsed.verses?.length > 1 ? `-${parsed.verses[parsed.verses.length-1]}` : ''}`
        : `${parsed.book} ${parsed.chapter}`
      setPreviewRef({ ref: refs, label, book: parsed.book, chapter: parsed.chapter })
    } else {
      // Check if it looks like a natural language verse reference
      const verseMatch = trimmed.match(/^([\w\s]+?)\s*(\d+)(?::(\d+(?:[-,]\d+)*))?$/)
      if (verseMatch) {
        const bookId = resolveBook(verseMatch[1].trim())
        if (bookId) {
          const ch = parseInt(verseMatch[2])
          const vs = verseMatch[3]
          const refs = vs ? `${bookId}.${ch}.${vs.split(/[-,]/)[0]}` : `${bookId}.${ch}`
          setPreviewRef({ ref: refs, label: trimmed, book: bookId, chapter: ch })
        } else {
          setPreviewRef(null)
        }
      } else {
        setPreviewRef(null)
      }
    }
  }, [input])

  // ── Initialize session on mount ──
  useEffect(() => {
    if (!open) return
    let disposed = false

    // A finished instance of the same session may push its final message list
    // after we've already restored (e.g. tab switch mid-stream). Merge it in.
    const unsub = subscribeRestore((sid, incoming) => {
      if (sid !== sessionRef.current) return
      setMessages(prev => {
        const merged = [...prev.filter(isWelcome), ...mergeMessages(prev, incoming)]
        messagesRef.current = merged
        return merged
      })
    })

    const init = async () => {
      setRestoring(true)
      const storedId = loadSessionId()
      if (storedId) {
        try {
          const res = await conversationGet(storedId)
          if (disposed) return
          if (res.ok && res.data) {
            const s = res.data
            setSessionId(storedId)
            // Merge server messages with any local snapshot (covers the race
            // where an in-flight response finished after the server restore).
            // The greeting is prepended OUTSIDE mergeMessages: the merge
            // strips welcome content (it must never be sent to the LLM or
            // saved twice), so merging it would delete the opening message
            // on every restore. Exactly one fresh greeting anchors the top.
            const local = loadSnapshot(storedId) || []
            const merged = [
              mkMsg('assistant', welcomeMessage()),
              ...mergeMessages(s.messages, local),
            ]
            setMessages(merged)
            messagesRef.current = merged
            titleSet.current = s.messages.length > 0
            const pending = local.filter(m => m?.pending && m.clientId)
            if (pending.length) {
              // Replay unacknowledged messages in order. The backend uses the
              // client id as an idempotency key, so a lost acknowledgement
              // cannot create a duplicate.
              void (async () => {
                for (const message of pending) {
                  try {
                    const result = await conversationAddMessage(storedId, message.role, message.content, {
                      ...message.metadata, client_message_id: message.clientId,
                    })
                    if (!result?.ok) throw new Error(result?.error || 'Message replay failed')
                    removeSnapshotMessage(storedId, message)
                  } catch { /* retry on the next restore */ }
                }
              })()
            }
            setRestoring(false)
            recoverPendingChat(storedId)
            // Restore any half-typed question from before a tab switch/reload.
            setInput(loadDraft(storedId))
            // One-shot question handed off from a shared-conversation fork
            // (see SharedView / MainContentView). Cleared before sending so a
            // remount can never resend it. initialMessage is App state (not
            // self-clearing), so report it consumed the moment we schedule it.
            const pendingQuestion = takePendingQuestion()
            const firstMessage = pendingQuestion || initialMessage
            if (firstMessage) {
              if (!pendingQuestion && initialMessage) onInitialConsumed?.()
              setTimeout(() => sendMessage(firstMessage), 300)
            }
            return
          }
        } catch {}
        if (disposed) return
        clearSessionId()
      }

      try {
        const res = await conversationCreate({ title: 'Chat Session', created_by: userId.current })
        if (disposed) return
        if (res.ok && res.data) {
          setSessionId(res.data.id)
          saveSessionId(res.data.id)
        }
      } catch {}
      if (disposed) return

      const welcome = mkMsg('assistant', welcomeMessage())
      setMessages([welcome])
      messagesRef.current = [welcome]
      titleSet.current = false
      setRestoring(false)
      if (initialMessage) {
        onInitialConsumed?.()
        setTimeout(() => sendMessage(initialMessage), 300)
      }
    }
    // Let the effect's development-mode cleanup run before starting a request.
    queueMicrotask(() => { if (!disposed) void init() })
    return () => { disposed = true; unsub() }
  }, [open])

  const TIPS = [
    "Gematria assigns numerical values to Hebrew letters. gen.1.1 totals 2701 (37x73), a famous palindromic prime pair — numbers that echo creation's mathematical design.",
    "PaRDeS is a four-level Jewish hermeneutic: P'shat (literal), Remez (hinted), Drash (comparative), Sod (hidden/temple). Connections are tagged by level.",
    "The 'sod' (hidden) layer contains temple theology — angelic mediation, the two Yahwehs tradition, cosmic mountain, and the throne vision.",
    "Intertextual connections are quotations and allusions between verses. Linguistic connections share Hebrew or Greek roots across different passages.",
    "A chiasm is an A-B-C-B'-A' literary structure. The center is the pivot point — often the theological key. Many temple texts use chiastic framing.",
    "The connection graph tracks over 1 million typed connections across 11 layers. Click the graph icon in the toolbar to visualize paths between verses.",
    "The Septuagint (LXX) is the Greek translation of the Hebrew Bible used by the NT writers. The Masoretic Text (MT) is the Hebrew tradition.",
    "YHWH is the tetragrammaton — the four-letter divine name. The LSV uses YHWH directly. Its gematria value is 26, the same as the number of generations in Matthew's genealogy.",
    "11 connection layers: linguistic, numerical, structural, intertextual, textual, geographic, chronological, interpretive, frequency, symbolic, and sod.",
    "The engine spans 9 works: OT, NT, Book of Mormon, Doctrine & Covenants, Pearl of Great Price, Dead Sea Scrolls, Apocrypha, Pseudepigrapha, and Expanded Canon.",
    "Switch between English, Hebrew, and Greek display in the Layers popover. Hebrew mode shows word-by-word transliteration with English glosses.",
    "Every connection has a confidence score from 0 to 1. Scores above 0.8 are high-confidence — reported as percentages in chat.",
    "The temple thread runs through all scripture: Eden is the first temple, the Tabernacle is a mobile Eden, the Temple is a permanent one, and Christ is the final temple.",
    "The atonement in the OT temple: the lamb is slain, the priest carries the blood into the Holy of Holies, and sprinkles it on the mercy seat — a direct type of Christ's sacrifice (heb.9.11-14).",
    "Yom Kippur (Day of Atonement) is the only day the High Priest enters the Holy of Holies. Christ enters the heavenly sanctuary once for all — the anti-type of the entire ritual.",
    "The scapegoat on Yom Kippur (lev.16) carries Israel's sins into the wilderness. Christ is both the sacrifice and the scapegoat — he bears our sins outside the camp (heb.13.11-13).",
    "Enoch walks with God and is taken (gen.5.24) — the first human to ascend. The Enochic tradition deeply influenced NT Christology and temple mysticism.",
    "The Melchizedek priesthood (gen.14.18, psalm.110.4, heb.7) connects bread and wine, kingship, and eternal priesthood — a central temple-Christ typology.",
    "The Tabernacle of Moses is a microcosm of creation: 7-branch menorah (7 days), veil (firmament), laver (waters below). Building it mirrors creation week.",
    "The Angel of YHWH appears throughout the OT as YHWH's visible form — seen by Hagar, Abraham, Moses, Joshua, Gideon, and Manoah. Identified with the pre-incarnate Christ by early Christians.",
    "The Mercy Seat (kapporet) on the Ark is where YHWH dwells between the cherubim. Paul calls Christ our kapporet (hilasterion) in rom.3.25 — the place of atonement.",
    "The divine council (psa.82, 1kgs.22, job.1-2) depicts YHWH ruling among the heavenly host — a template for understanding the Son of Man's enthronement.",
    "The Book of Revelation is saturated with temple imagery: 7 lampstands (menorah), sea of glass (laver), altar, incense, ark of the covenant, and the Lamb as temple.",
  ]

  const SUGGESTIONS = [
    'Trace the Angel of YHWH from Genesis to the NT',
    'Show me the temple connections in the Tabernacle chapters',
    'Walk through the chiasm of Isaiah 6',
    'How does Yom Kippur point to Christ\'s atonement?',
    'Find the path from Melchizedek to Christ in the connection graph',
    'Explain the gematria of YHWH and Adam',
    'Compare the creation accounts in Genesis and the Old Testament Temple',
  ]

  // ── Pre-generated responses for suggestions (no LLM call needed) ──
  const PREBUILT_RESPONSES = {
    'Trace the Angel of YHWH from Genesis to the NT': `The **Angel of YHWH** (Malakh YHWH / \u05de\u05b7\u05dc\u05b0\u05d0\u05b7\u05da\u05b0 \u05d9\u05b0\u05d4\u05d5\u05b8\u05d4) is a unique figure in the Hebrew Bible who appears as YHWH himself while being distinct from him — a visible, embodied form of God.

**Key appearances (in order):**

**1. Hagar** (gen.16.7-13) — The first appearance. The Angel finds Hagar in the wilderness, promises descendants, and she names the place "El Roi" — the God who sees me. She identifies the Angel as God himself.

**2. Abraham at Moriah** (gen.22.11-18) — The Angel of YHWH calls from heaven to stop the sacrifice of Isaac, then swears by himself: "I will bless you." The Angel speaks as YHWH, using first-person divine authority.

**3. The Burning Bush** (exo.3.2-6) — The Angel of YHWH appears in the flame. The text immediately says "YHWH saw" and "God called to him out of the bush." The Angel \u2192 YHWH identification is seamless.

**4. Balaam** (num.22.22-35) — The Angel of YHWH stands as an adversary with a drawn sword. Balaam bows and the Angel delivers a message from YHWH.

**5. Joshua** (josh.5.13-15) — The "commander of YHWH's army" appears to Joshua with a drawn sword. Joshua worships him. The ground is declared holy — the same command Moses received at the burning bush (exo.3.5).

**6. Gideon** (judg.6.11-24) — The Angel of YHWH sits under the oak and commissions Gideon. Gideon builds an altar and calls it "YHWH is Peace." The Angel is identified as YHWH.

**7. Manoah** (judg.13.3-22) — The Angel appears to announce Samson's birth. Manoah says "We have seen God" and fears death. The Angel's name is "wonderful" (pele) — the same root as isa.9.6's "Wonderful Counselor."

**8. Elijah** (1kgs.19.5-7) — The Angel touches Elijah and provides food for the journey to Horeb.

**Connection to Christ:**
Early Christian writers (Justin Martyr, Irenaeus, Tertullian) identified the Angel of YHWH as the **pre-incarnate Christ** — the Logos before his incarnation. The logic:
- The Angel speaks as YHWH ("I am the God of Abraham")
- The Angel is seen by human eyes (unlike the Father, whom no one has seen, john.1.18)
- The Angel is sent by YHWH yet speaks with divine authority — a distinction-in-unity pattern

The **sod** layer in this engine connects these as \`angel_of_yhwh\` appearances: a thread of theophanic Christophanies running through the OT, culminating in john.1.14 — "the Word became flesh."`,

    'Show me the temple connections in the Tabernacle chapters': `The **Tabernacle** (exo.25-40) is not just a tent — it is a **microcosm of creation** and a **type of the heavenly sanctuary**. Every element maps to creation, Eden, and Christ.

**Creation-Tabernacle Parallel:**

| Creation (gen.1) | Tabernacle (exo.25-40) |
|---|---|
| 7 days | 7 speeches of instruction (exo.25.1-30.10) |
| Light (day 1) | Golden lampstand / menorah (exo.25.31-40) — 7 branches |
| Waters gathered (day 3) | Bronze laver / sea (exo.30.17-21) |
| Sun & moon (day 4) | Incense altar — daily offerings mark time |
| Adam placed in garden | High Priest enters the Holy of Holies |
| God rests on day 7 | Tabernacle completed — YHWH's glory fills it (exo.40.34) |

**Eden-Tabernacle Typology:**
- Eden is planted by God \u2192 Tabernacle is built by God's pattern
- Adam guards/keeps (\u05e9\u05c1\u05b8\u05de\u05b7\u05e8) the garden \u2192 Priests guard/keep (\u05e9\u05c1\u05b8\u05de\u05b7\u05e8) the sanctuary (num.3.7-8)
- Cherubim guard Eden's entrance (gen.3.24) \u2192 Cherubim woven on the veil + overshadow the ark (exo.26.1, 25.18-20)
- Tree of Life in the garden \u2192 Golden menorah as the Tree of Life (symbolic)
- Rivers flow from Eden \u2192 Water from the rock / laver

**The 7-branch Menorah:**
The menorah's 7 branches mirror the 7 days of creation. It is the only light source inside the Holy Place — just as light was created on day 1. The almond-blossom design (exo.25.33-34) connects to Aaron's rod that budded (num.17.8), linking priesthood to resurrection life.

**Tabernacle \u2192 Temple \u2192 Christ \u2192 Us:**
- Tabernacle (mobile) \u2192 Solomon's Temple (permanent) \u2192 Christ's body (john.2.19-21) \u2192 believers as living stones (1pet.2.5)
- The veil \u2192 Christ's flesh (heb.10.20)
- The High Priest \u2192 Christ as eternal High Priest (heb.7.23-28)
- The sacrifices \u2192 Christ's once-for-all sacrifice (heb.9.11-14)

**Christ as the True Tabernacle:**
John 1:14 says "the Word became flesh and **tabernacled** (\u1f10\u03c3\u03ba\u03ae\u03bd\u03c9\u03c3\u03b5\u03bd) among us." The Greek verb \u03c3\u03ba\u03b7\u03bd\u03cc\u03c9 (skenoo) means "to pitch a tent" — a direct allusion to the Tabernacle. Christ is the true dwelling place of God among humanity.

The **sod** and **symbolic** layers in the engine tag these connections: \`temple_creation\`, \`cosmic_mountain\`, \`mercy_seat_typology\`, and \`menorah_creation\`.`,

    'Walk through the chiasm of Isaiah 6': `**Isaiah 6:1-13** is a tightly structured chiasm centered on the throne vision and the prophet's commissioning.

**The Chiastic Structure:**

> A — The Throne Vision (v.1-4)
> > B — The Prophet's Awe (v.5)
> > > C — The Seraph's Atonement (v.6-7)
> > B' — The Prophet's Response (v.8)
> A' — The Commissioning (v.9-13)

**A — The Throne Vision (v.1-4)**
"In the year that king Uzziah died, I saw the Lord sitting on a throne, high and lifted up..." The hem of his robe fills the temple. Seraphim cry "Holy, holy, holy is YHWH of hosts." The doorposts shake, the house fills with smoke.

This echoes the Sinai theophany (exo.19.16-19) — shaking mountain, smoke, divine presence. It is also a temple vision: the "train" of the robe is the \u05e9\u05c1\u05bb\u05dc\u05b0\u05db\u05bc\u05b8\u0591\u05d4 (shulkah), a term used in exo.28.33-34 for the high priest's hem with bells and pomegranates.

**B — The Prophet's Awe (v.5)**
"Woe is me, for I am undone..." Isaiah's response is not casual reverence but existential crisis — he sees the King and realizes his own uncleanness and his people's. The word "undone" (\u05e0\u05b4\u05d3\u05b0\u05de\u05b5\u05bc\u05ea\u05b4\u05d9) means "silenced/destroyed."

**C — The Seraph's Atonement (v.6-7) — THE CENTER / PIVOT**
A seraph flies to Isaiah with a live coal from the altar. He touches Isaiah's mouth and says: "Your iniquity is taken away, and your sin purged." This is the theological center of the chiasm — **atonement is applied before the commission**.

The altar here is the incense altar (golden altar) inside the Holy Place — the altar of intercession. The live coal carries fire from YHWH's presence. The mouth is cleansed because Isaiah will be a prophet — a mouthpiece for God. Compare with jer.1.9 (YHWH touches Jeremiah's mouth).

**B' — The Prophet's Response (v.8)**
"Here am I. Send me." The atonement produces willing service. Isaiah's response mirrors Moses' and Jeremiah's calls but without hesitation — the coal has already purified.

**A' — The Commissioning (v.9-13)**
The commission is paradoxical: "Go and tell this people: keep on hearing but do not understand." The hardening is judicial — a judgment on a people who have already rejected YHWH. Yet the ending holds hope: "a holy seed is the stump" (v.13).

**Connections across the canon:**
- **john.12.37-41** — John explicitly connects Isaiah's vision to Jesus: "Isaiah said these things because he saw his glory and spoke of him." John identifies the King Isaiah saw as Christ.
- **acts.28.25-27** — Paul uses the same passage to explain Jewish rejection of the gospel.
- **rev.4.2-8** — John's throne vision directly echoes Isaiah 6: the throne, the seraphim, the threefold "holy."

**The chiasm structure** is tagged in the \`structural\` layer as \`chiastic\` type — the engine detects this pattern algorithmically and connects it to other temple-throne visions (ezek.1, 1kgs.22, rev.4).`,

    'How does Yom Kippur point to Christ\'s atonement?': `**Yom Kippur** (the Day of Atonement, lev.16) is the most detailed ritual type of Christ's sacrifice in the Hebrew Bible. Every element maps directly to the events of the crucifixion and Christ's heavenly ministry.

**The Ritual (lev.16):**

**1. The High Priest's Preparation**
Aaron takes off his ordinary priestly garments, bathes, and puts on **linen garments** — not his golden high priestly robes, but simple white linen. He brings a bull for a sin offering and a ram for a burnt offering.
- Christ put off his glory and took on humble human flesh (phil.2.5-8)
- The linen symbolizes righteousness (rev.19.8)

**2. The Two Goats — The Crucial Type**
Two goats are presented before YHWH. Lots are cast:
- **Goat 1 (for YHWH)** — sacrificed as a sin offering, its blood carried into the Holy of Holies
- **Goat 2 (the scapegoat / Azazel)** — the high priest lays both hands on its head, confesses Israel's sins over it, and sends it away into the wilderness

This is one of the deepest types of Christ in the OT:
- Christ is **both goats** — he dies (goat 1) AND he bears our sins away (goat 2)
- The scapegoat carries sins "to a solitary land" — Christ was crucified outside the camp (heb.13.11-13)
- The laying on of hands transfers sin — our iniquity was laid on Christ (isa.53.6)

**3. The Blood in the Holy of Holies**
The high priest takes the bull's blood and the goat's blood behind the veil. He sprinkles it **seven times** on the mercy seat (\u05d4\u05b7\u05db\u05bc\u05b7\u05e4\u05bc\u05b9\u05e8\u05b6\u05ea / kapporet) and before it.
- Christ entered the heavenly Holy of Holies **once for all** with his own blood (heb.9.11-12)
- The mercy seat is where YHWH dwells between the cherubim — Paul calls Christ our \u1f31\u03bb\u03b1\u03c3\u03c4\u03ae\u03c1\u03b9\u03bf\u03bd (hilasterion / mercy seat) in rom.3.25
- Seven = perfection/completion — Christ's sacrifice is sufficient forever

**4. The Scapegoat Released**
"A fit man" leads the scapegoat into the wilderness. The goat bears their iniquities "to a land not inhabited."
- Christ "bore our sins in his body on the tree" (1pet.2.24)
- As far as the east is from the west, so far has he removed our transgressions (psa.103.12)

**5. The Burnt Offerings**
After the atonement ritual, the high priest offers burnt offerings for himself and the people — symbolizing complete dedication.

**The Fulfillment in Christ:**

| Yom Kippur Element | Christ's Fulfillment | Reference |
|---|---|---|
| High Priest enters Holy of Holies | Christ enters heaven itself | heb.9.24 |
| Blood of bulls and goats | Christ's own blood (once for all) | heb.9.12-14 |
| Incense cloud covers the ark | Christ's intercession precedes judgment | heb.7.25 |
| Hands on scapegoat + confession | Christ bore our sins | isa.53.6 |
| Scapegoat sent away | Christ crucified outside the gate | heb.13.12 |
| Atonement made once per year | Christ's once-for-all sacrifice | heb.10.10-14 |

The **intertextual** layer connects lev.16 to heb.9-10 as \`type_antitype\` connections, and the **sod** layer tags the temple-atomement theme across both testaments.`,

    'Find the path from Melchizedek to Christ in the connection graph': `**Melchizedek to Christ** is one of the richest typological threads in scripture, spanning gen.14, psa.110, and heb.5-7. Here is the path, traced through the connection graph:

**Node 1: Melchizedek Appears — gen.14.18-20**
After Abram rescues Lot, Melchizedek — king of Salem and **priest of God Most High** (\u05d0\u05b5\u05dc \u05e2\u05b6\u05dc\u05b0\u05d9\u05d5\u05b9\u05df) — brings out bread and wine and blesses Abram. Abram gives him a tenth of everything.

Key features:
- He is both **king** and **priest** (a rare combination in Israel — kings and priests were separate offices)
- He brings **bread and wine** (Eucharistic type)
- He blesses Abram (the greater blesses the lesser — heb.7.7)
- No genealogy, no birth, no death — "without father, without mother, without descent" (heb.7.3)

**Node 2: The Royal Psalm — psa.110.4**
David writes: "YHWH has sworn and will not change his mind: **You are a priest forever after the order of Melchizedek**." This verse is the most quoted OT verse in the NT.

The connection: an eternal priesthood that is NOT Aaronic (Levitical), but royal — a priesthood of the order of Melchizedek.

**Node 3: Christ Identified as Melchizedek's Heir — heb.5.5-10**
The author of Hebrews makes the explicit connection: Christ did not take the honor of high priesthood upon himself, but was appointed by God as "a priest forever after the order of Melchizedek."

**Node 4: The Full Argument — heb.7.1-28**
This is the theological center of the Melchizedek typology:
- Abraham, the patriarch, tithed to Melchizedek — meaning Levi (Abraham's descendant) was still "in Abraham's loins" when this happened (heb.7.9-10)
- The Levitical priesthood was therefore inferior to Melchizedek's
- If perfection came through Levi, why would another priest arise after Melchizedek's order? (heb.7.11)
- "The former commandment is set aside because of its weakness... a better hope is introduced" (heb.7.18-19)
- Christ is **guarantee of a better covenant** (heb.7.22)

**Node 5: The Last Supper — matt.26.26-28**
Melchizedek brought bread and wine to Abram. At the Last Supper, Christ takes bread and wine and says "This is my body... this is my blood of the covenant." The Melchizedekian bread-and-wine ministry becomes the Eucharistic institution.

**The Graph Path:**

gen.14.18 (Abram meets Melchizedek)
  \u2192 \u2191 \u2014\u2014 linguistic: \`same_name\` ("king of righteousness" = Adonizedek)
  \u2192 \u2193 \u2014\u2014 intertextual: \`quotation\` "after the order of Melchizedek"
psa.110.4 (Davidic oracle)
  \u2192 \u2193 \u2014\u2014 intertextual: \`direct_quotation\` (most-cited OT verse in NT)
heb.5.6 (applied to Christ)
  \u2192 \u2193 \u2014\u2014 intertextual: \`exposition\` (heb.7 unpacking)
heb.6.20 \u2192 heb.7.1-28 (full Melchizedek theology)
  \u2192 \u2193 \u2014\u2014 intertextual: \`type_antitype\`
matt.26.26-28 (Last Supper \u2192 fulfillment of bread/wine type)

The connection graph also links to related nodes like:
- Jesus as King of Kings (rev.19.16) — linking to "king of Salem" (king of peace)
- Jesus as High Priest (heb.4.14-16) — linking to the priestly aspect
- The Eucharist (1cor.11.23-26) — linking the bread and wine type to the sacrament`,

    'Explain the gematria of YHWH and Adam': `**Gematria** is the Hebrew practice of assigning numerical values to letters. The gematria of names reveals patterns of meaning that the biblical authors embedded in the text.

**The Gematria of YHWH (\u05d9\u05d4\u05d5\u05d4):**

| Letter | Name | Value |
|---|---|---|
| \u05d9 | Yod | 10 |
| \u05d4 | He | 5 |
| \u05d5 | Vav | 6 |
| \u05d4 | He | 5 |
| **Total** | | **26** |

26 is the number of YHWH. This number appears throughout scripture:
- There are **26 generations** from Adam to Moses in Matthew's genealogy (matt.1.1-17) — Matthew is showing that Christ sums up the generations of YHWH's covenant people
- The word "glory" (\u05db\u05bc\u05b8\u05d1\u05d5\u05b9\u05d3 / kavod) also equals 26 when counting by ordinal value (kaf=11, bet=2, vav=6, dalet=4 = 23... different calculation systems exist)
- The sum of YHWH + Elohim (26 + 86) = 112 = "YHWH Most High"

**The Gematria of Adam (\u05d0\u05d3\u05dd):**

| Letter | Name | Value |
|---|---|---|
| \u05d0 | Aleph | 1 |
| \u05d3 | Dalet | 4 |
| \u05dd | Mem (final) | 40 |
| **Total** | | **45** |

But there is a deeper pattern: the **ordinal** (positional) value of Adam:
- Aleph = 1 (first letter)
- Dalet = 4 (fourth letter)
- Mem = 13 (thirteenth letter)
- **Ordinal total: 1 + 4 + 13 = 18**

**18 = Life** (\u05d7\u05b7\u05d9 / chai) — the same gematria as \u05d7\u05d9 (chet=8, yod=10). "Adam" = "life" in ordinal gematria.

**The Creation connection (gen.1.1):**
The first verse of the Bible has a total gematria of **2701**, which is 37 \u00d7 73 — a palindromic prime pair (37 and 73 are both prime, and their product reverses to 1072). This is also the sum of all 7 words in gen.1.1.

The first word of gen.1.1 — \u05d1\u05bc\u05b0\u05e8\u05b5\u05d0\u05e9\u05c1\u05b4\u05d9\u05ea (bereshit / "in the beginning") — has a gematria of **913**, which is the sum of:
- 26 (YHWH) + 86 (Elohim) + 45 (Adam) + 405 (the full 5-word phrase for "the heavens and the earth") + 351 (...complex kabbalistic breakdown)

**The Deep Pattern:**
The gematria of Adam (45) connects to YHWH (26) through the creation:
- Adam is made in the **image** / \u05e6\u05b6\u05dc\u05b6\u05dd (tzelem) of Elohim — \u05e6\u05dc\u05dd = 90 + 30 + 40 = **160**
- The word "image" links man to God structurally
- Paul calls Christ the "last Adam" (1cor.15.45) — the \u03c0\u03bd\u03b5\u1fe6\u03bc\u03b1 \u03b6\u1ff3\u03bf\u03c0\u03bf\u03b9\u03bf\u1fe6\u03bd (life-giving spirit)

The gematria for YHWH (26) appears in the center of gen.1.1 as \u05d0\u05b5\u05ea (\u05d0=1, \u05ea=400 = 401) — the untranslated marker of the definite direct object — framed by "God" (86) on one side and "the heavens and the earth" on the other. This is a numerical chiasm: YHWH's name (26) is structurally central in creation.

**Explore in the engine:**
Use the gematria tool (\`scripture_gematria\`) to see values for any Hebrew word. The engine also supports ordinal and reduced gematria, Mispar Gadol (large), and Milui (filling) values.`,

    'Compare the creation accounts in Genesis and the Old Testament Temple': `The **creation account** (gen.1-2) and the **Tabernacle/Temple construction** are deliberately parallel in structure. The Bible presents the Temple as a microcosm — a miniature universe where heaven and earth meet.

**The 7-Day Structure:**

| Day | Genesis Creation | Tabernacle Construction (exo.25-31, 35-40) |
|---|---|---|
| 1 | Light created | Menorah (lampstand) — 7 branches = 7 days |
| 2 | Firmament separates waters | Veil separates Holy Place from Holy of Holies |
| 3 | Dry ground + vegetation | Bronze altar + laver + showbread |
| 4 | Sun, moon, stars | Incense altar + lamps (timekeeping) |
| 5 | Fish + birds | Priestly garments — colors of sea and sky |
| 6 | Man + woman | High Priest enters the sanctuary |
| 7 | God rests (\u05e9\u05c1\u05b8\u05d1\u05b7\u05ea) | YHWH's glory fills the Tabernacle (exo.40.34) |

**The 7 Speeches Pattern:**
In exo.25.1-30.10, there are **7 speeches** of YHWH to Moses on the mountain, matching the 7 days of creation. The 7th speech completes the pattern just as the 7th day completes creation. The phrase "as YHWH commanded Moses" is repeated 7 times in the construction account (exo.39-40).

**Eden as the First Temple:**
The connections between Eden and the Temple are extensive and intentional:

| Eden | Temple |
|---|---|
| Garden planted by God | Sanctuary built by divine pattern |
| \u05e2\u05b5\u05d3\u05b6\u05df (\u00b5eden) = "delight" | \u05e7\u05b9\u05d3\u05b6\u05e9\u05c1 (qodesh) = "holy" |
| Cherubim guard the way (gen.3.24) | Cherubim guard the ark + woven on veil (exo.25.18-22, 26.1) |
| Tree of Life | Menorah (symbolic Tree of Life) |
| Rivers flow from Eden | Water from the rock / laver |
| Adam works/guards (\u05e2\u05b8\u05d1\u05b7\u05d3 \u05d5\u05b0\u05e9\u05c1\u05b8\u05de\u05b7\u05e8) | Priests serve/guard the sanctuary (same verbs, num.3.7-8) |
| God walks in the garden (\u05de\u05b4\u05ea\u05b0\u05d4\u05b7\u05dc\u05bc\u05b5\u05da\u05b0) | YHWH dwells\/walks in the Tabernacle (lev.26.11-12) |

**The Cosmic Mountain:**
Eden is described as being on a mountain (ezek.28.13-14) — the "garden of God" on "the holy mountain of God." Zion\/Temple is also a mountain (psa.48.1-2, isa.2.2-3). The Temple on Mount Moriah is the cosmic mountain where heaven and earth meet — the same place where Abraham offered Isaac (gen.22.2, 2chr.3.1).

**New Testament Fulfillment:**

Christ identifies himself as the true Temple (john.2.19-21). Paul calls the church the "temple of the living God" (2cor.6.16). In Revelation, the New Jerusalem has no temple "for the Lord God Almighty and the Lamb are its temple" (rev.21.22) — creation and temple finally reunite.

The **sod** layer tags these connections as \`cosmic_mountain\`, \`eden_temple\`, and \`creation_tabernacle\`. The \`interpretive\` layer includes the Margaret Barker strand connecting temple theology to creation theology throughout scripture.`
  }

  function handleSuggestion(text) {
    const prebuilt = PREBUILT_RESPONSES[text]
    if (prebuilt) {
      // Add user message + prebuilt response (bypasses LLM call — pre-generated)
      const userMsg = mkMsg('user', text)
      const assistantMsg = mkMsg('assistant', prebuilt)
      setMessages(prev => {
        const next = [...prev, userMsg, assistantMsg]
        messagesRef.current = next
        return next
      })
      setInput('')
    clearDraftFor(sessionRef.current)
      autoTitle(text)
      saveMessage('user', text)
      saveMessage('assistant', prebuilt)
    } else {
      sendMessage(text)
    }
  }

  function welcomeMessage() {
    const tip = TIPS[Math.floor(Math.random() * TIPS.length)]
    const suggestionsMarkup = SUGGESTIONS.map((s, i) => `%%%SUGGEST:${i}%%%`).join('\n')
    return `I'm connected to the scripture engine to explore the canon.

Try asking:
${suggestionsMarkup}

──────────
${tip}
──────────

Verse references like gen.1.1 are clickable — tap one to view the verse.`
  }

  // ── Scroll on new messages (only when the user is near the bottom) ──
  useEffect(() => {
    const scroller = messagesScrollRef.current
    if (scroller && nearBottomRef.current) scroller.scrollTop = scroller.scrollHeight
  }, [messages, streamingContent, streamingThinking])

  const handleMessagesScroll = (e) => {
    const el = e.currentTarget
    nearBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 100
  }

  // ── Auto-title ──
  const autoTitle = useCallback(async (text) => {
    if (titleSet.current || !sessionRef.current) return
    titleSet.current = true
    const title = text.length > 60 ? text.slice(0, 57) + '...' : text
    try {
      const params = `user_id=${encodeURIComponent(userId.current)}`
      await fetch(`/api/v1/conversations/${sessionRef.current}?${params}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          ...(currentSessionToken() ? { Authorization: `Bearer ${currentSessionToken()}` } : {}),
        },
        body: JSON.stringify({ title }),
      })
    } catch {}
  }, [])

  // ── Save message (durable: server + localStorage snapshot) ──
  const saveMessage = useCallback(async (role, content, metadata, targetSessionId = sessionRef.current) => {
    const sid = targetSessionId
    if (!sid) return
    setSaving(true)
    // Keep only unacknowledged messages locally. This covers a reload during a
    // save without duplicating every server-confirmed message on restore.
    const snapshotMessage = {
      role,
      content,
      timestamp: new Date().toISOString(),
      pending: true,
      metadata,
      clientId: metadata?.client_message_id || `pending-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    }
    const persistedMetadata = {
      ...(metadata || {}),
      client_message_id: snapshotMessage.clientId,
    }
    writeSnapshot(sid, mergeMessages(loadSnapshot(sid) || [], [snapshotMessage]))
    try {
      const result = await conversationAddMessage(sid, role, content, persistedMetadata)
      if (!result?.ok) throw new Error(result.error || 'Message save failed')
      attachServerId(role, content, result.data?.id, metadata?.client_message_id)
      setSaveError(false)
      removeSnapshotMessage(sid, snapshotMessage)
      return result.data?.id
    } catch {
      setSaveError(true)
      // One retry — transient network blips are common with long streams.
      try {
        const retryResult = await conversationAddMessage(sid, role, content, persistedMetadata)
        if (!retryResult?.ok) throw new Error(retryResult.error || 'Message retry failed')
        attachServerId(role, content, retryResult.data?.id, metadata?.client_message_id)
        setSaveError(false)
        removeSnapshotMessage(sid, snapshotMessage)
        return retryResult.data?.id
      } catch { /* surfaced via saveError banner */ }
    } finally {
      setSaving(false)
    }
  }, [])

  // Stamp the server row id onto the matching local message so per-message
  // actions (share) can reference the persisted record.
  const attachServerId = useCallback((role, content, serverId, clientId) => {
    if (!serverId) return
    setMessages(prev => {
      const next = [...prev]
      for (let k = next.length - 1; k >= 0; k--) {
        if (next[k].role === role && (clientId ? next[k].clientId === clientId : next[k].content === content) && !next[k].serverId) {
          next[k] = { ...next[k], serverId }
          break
        }
      }
      messagesRef.current = next
      return next
    })
  }, [])

  // ── Clipboard helpers ──
  const copyToClipboard = async (text, idx) => {
    await copyText(text)
    setCopiedIdx(idx)
    setTimeout(() => setCopiedIdx(null), 1500)
  }

  // ── Share (per-message snapshot → unlisted link) ──
  const [sharedIdx, setSharedIdx] = useState(null)
  const [shareFlag, setShareFlag] = useState(null) // {idx, kind:'saving'|'failed'} — transient inline feedback
  const [shareLink, setShareLink] = useState(null) // {idx, url, copied} — visible link bar, survives clipboard denial
  const shareFlagTimer = useRef(null)
  const flashShareFlag = (idx, kind) => {
    clearTimeout(shareFlagTimer.current)
    setShareFlag({ idx, kind })
    shareFlagTimer.current = setTimeout(() => setShareFlag(null), 2200)
  }
  const handleShare = async (msg, idx) => {
    const sid = sessionRef.current
    if (!sid) return
    const serverMsgId =
      typeof msg.serverId === 'number' ? msg.serverId
      : typeof msg.id === 'number' ? msg.id
      : null
    // Never silently share the WHOLE conversation when the tap meant one
    // response: the server id lands after the save POST returns. If it isn't
    // here yet, say so and let the user retry instead of sharing wrong scope.
    if (msg.role === 'assistant' && serverMsgId == null) {
      flashShareFlag(idx, 'saving')
      return
    }
    try {
      const res = await conversationShare(sid, serverMsgId)
      if (res.ok && res.data?.url) {
        const url = `${window.location.origin}${res.data.url}`
        const copied = await copyText(url)
        // Always show the link bar: auto-copy is denied on some mobile
        // browsers, and a ✓ alone leaves the user with nothing to paste.
        setShareLink({ idx, url, copied })
        if (copied) {
          setSharedIdx(idx)
          setTimeout(() => setSharedIdx(null), 1500)
        }
      } else {
        flashShareFlag(idx, 'failed')
      }
    } catch {
      flashShareFlag(idx, 'failed')
    }
  }

  const formatConversation = () => {
    return messages
      .filter(m => m.role !== 'system')
      .map(m => `**${m.role === 'user' ? 'You' : 'Assistant'}:** ${m.content}`)
      .join('\n\n---\n\n')
  }

  const copyAllMessages = () => copyToClipboard(formatConversation(), -1)

  // ── Edit helpers ──
  const startEditing = (idx, content) => {
    setEditingIdx(idx)
    setEditText(content)
  }

  const cancelEditing = () => {
    setEditingIdx(null)
    setEditText('')
  }

  // Map tool categories to actual tool names
  const TOOL_CATEGORY_MAP = {
    lookup: ['scripture_verse', 'scripture_passage_guide', 'scripture_interlinear', 'scripture_verse_text', 'scripture_study_verse', 'scripture_versions'],
    search: ['scripture_search', 'scripture_search_xlingual', 'scripture_semantic_search', 'scripture_similar_verses'],
    connections: ['scripture_connections', 'scripture_intertext', 'scripture_pardes', 'scripture_sod', 'scripture_sources', 'scripture_sources_by_scholar', 'scripture_sources_list', 'scripture_consensus', 'scripture_disagreements', 'scripture_compare', 'scripture_research'],
    graph: ['scripture_graph_path', 'scripture_graph_reachable', 'scripture_graph_entities', 'scripture_graph_shared_entities', 'scripture_graph_entity_network', 'scripture_graph_hubs', 'scripture_graph_centrality', 'scripture_graph_stats', 'scripture_graph_context', 'scripture_entity_deep', 'scripture_entity_cooccurrence'],
    gematria: ['scripture_gematria', 'scripture_strongs'],
    study: ['scripture_study_suggest', 'scripture_study_list', 'scripture_study_get', 'scripture_study_create', 'scripture_study_add_step', 'scripture_study_remove_step', 'scripture_study_bulk_update', 'scripture_study_update', 'scripture_study_publish', 'scripture_study_get_published', 'scripture_study_list_published', 'scripture_study_fork', 'scripture_study_import_json', 'scripture_study_export_json', 'scripture_study_export_html'],
    staging: ['scripture_stage_connection', 'scripture_stage_study'],
    learning: ['scripture_hebrew_lessons', 'scripture_hebrew_lesson', 'scripture_hebrew_quiz', 'scripture_assess_start', 'scripture_assess_answer', 'scripture_assess_progress'],
  }

  const performChat = async (allMessages, maxTokensOverride = null) => {
    // Cancel any previous in-flight request
    if (abortRef.current) abortRef.current.abort()
    const controller = new AbortController()
    abortRef.current = controller
    const requestId = ++requestSeqRef.current
    let finalized = false

    setWaiting(true)
    setToolProgress([])
    setStreamingContent('')
    setStreamingThinking('')
    setRegenerating(false)
    setTruncatedRun(null)
    truncatedRunRef.current = null

    // Build disabled tools list
    let disabledTools = []
    if (enabledTools) {
      for (const [cat, enabled] of Object.entries(enabledTools)) {
        if (!enabled && TOOL_CATEGORY_MAP[cat]) {
          disabledTools = disabledTools.concat(TOOL_CATEGORY_MAP[cat])
        }
      }
    }

    // Opt-in study corpora scopes (server-enforced in web/routes/chat.py)
    const scopes = []
    if (searchScopes?.cfm) scopes.push('cfm')
    if (searchScopes?.conference) scopes.push('conference')

    const maxTokens = maxTokensOverride || estimateTokens(allMessages[allMessages.length - 1]?.content || '')

    // Add a placeholder assistant message immediately so the user sees something.
    // Finalization targets this stable id, never a mutable array index.
    const placeholderMsg = mkMsg('assistant', '', { reasoning_content: '', streaming: true })
    const requestSessionId = sessionRef.current

    // Background-run marker: if the app is killed mid-run, the job keeps going
    // server-side and saves the completed answer to the session — this marker
    // lets a reload pick that up when it lands (see recoverPendingChat).
    if (requestSessionId) writePendingMarker(requestSessionId, messagesRef.current.length)
    setMessages(prev => {
      const next = [...prev, placeholderMsg]
      messagesRef.current = next
      return next
    })

    // Replace the placeholder with a finalized message (by id, idempotent).
    const finalizePlaceholder = (fields) => {
      if (finalized) return
      finalized = true
      setMessages(prev => {
        const next = prev.map(m => m.id === placeholderMsg.id ? { ...m, streaming: false, ...fields } : m)
        messagesRef.current = next
        return next
      })
      streamingContentRef.current = ''
      streamingThinkingRef.current = ''
      setStreamingContent('')
      setStreamingThinking('')
    }

    try {
      await chatStream(allMessages, {
        ...(chatModel ? { model: chatModel } : {}),
        max_tokens: maxTokens,
        disabled_tools: disabledTools,
        scopes,
        mode: chatMode,
        user_id: userId.current,
        session_id: requestSessionId,
        client_message_id: `chat-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        signal: controller.signal,
        onTruncated: () => {
          if (requestId !== requestSeqRef.current) return
          // The server hit the output limit and is regenerating with a bigger
          // budget — clear the partial so the fresh answer replaces it.
          setRegenerating(true)
          streamingContentRef.current = ''
          setStreamingContent('')
        },
        onThinking: (chunk) => {
          if (requestId !== requestSeqRef.current) return
          streamingThinkingRef.current += chunk
          setStreamingThinking(streamingThinkingRef.current)
        },
        onText: (chunk) => {
          if (requestId !== requestSeqRef.current) return
          streamingContentRef.current += chunk
          setStreamingContent(streamingContentRef.current)
        },
        onToolProgress: (tools) => {
          if (requestId === requestSeqRef.current) setToolProgress(tools.map(t => t.name))
        },
        onDone: (event) => {
          if (requestId !== requestSeqRef.current) return
          setRegenerating(false)
          if (requestSessionId) clearPendingMarker(requestSessionId)
          // If even the server's auto-retry hit the output limit, offer a
          // "continue with more room" rerun (finish_reason="length").
          if (event.finish_reason === 'length') {
            truncatedRunRef.current = { placeholderId: placeholderMsg.id, allMessages }
            setTruncatedRun({ placeholderId: placeholderMsg.id, allMessages })
          }
          // Read accumulated content from refs (avoid stale closure on state);
          // fall back to the backend's final_content for lost/truncated chunks.
          const finalContent = event.final_content
            || streamingContentRef.current
            || (event.tool_results?.length > 0 ? '_Let me look that up for you..._' : '')
          const finalThinking = streamingThinkingRef.current || event.final_reasoning || ''
          // Both writers use the same durable job ID, including on replay.
          const finalMessage = {
            id: placeholderMsg.id, role: 'assistant', content: finalContent,
            clientId: `job-${event.job_id}`, timestamp: new Date().toISOString(),
            reasoning_content: finalThinking, usage: event.usage, cost: event.cost,
            model: event.model, toolResults: event.tool_results,
          }
          finalizePlaceholder(finalMessage)
          // Persist unconditionally — even if this instance unmounted mid-stream
          // (tab switch), the finished response must survive.
          saveMessage('assistant', finalContent, {
            client_message_id: finalMessage.clientId,
            reasoning_content: finalThinking,
            usage: event.usage,
            cost: event.cost,
            model: event.model,
            tool_results: event.tool_results,
          }, requestSessionId).then(serverId => publishRestore(requestSessionId, [{ ...finalMessage, serverId }]))
        },
        onError: (message) => {
          if (requestId !== requestSeqRef.current) return
          setRegenerating(false)
          if (requestSessionId) clearPendingMarker(requestSessionId)
          finalizePlaceholder({
            content: `**LLM unavailable**: ${message}\n\nI can still search local scriptures. Try:\n• \`find scriptures about faith\`\n• \`show me isaiah 55:6\``,
            timestamp: new Date().toISOString(),
          })
        },
      })
    } catch (err) {
      if (requestId !== requestSeqRef.current) return
      if (err.name === 'AbortError') {
        // User canceled — drop the placeholder entirely, keep the user message.
        if (requestSessionId) clearPendingMarker(requestSessionId)
        setMessages(prev => {
          const next = prev.filter(m => m.id !== placeholderMsg.id)
          messagesRef.current = next
          return next
        })
      } else {
        finalizePlaceholder({
          content: `**Connection error**: ${err.message}\n\nMake sure the API server is running and try again.`,
          timestamp: new Date().toISOString(),
        })
      }
    } finally {
      if (requestId === requestSeqRef.current) {
        setWaiting(false)
        abortRef.current = null
      }
    }
  }

  // ── Truncated response: re-run the same question with the full output budget ──
  const continueTruncated = () => {
    const run = truncatedRunRef.current
    if (!run) return
    setTruncatedRun(null)
    setRegenerating(false)
    truncatedRunRef.current = null
    // Drop the truncated assistant message so the rerun is clean
    setMessages(prev => {
      const next = prev.filter(m => m.id !== run.placeholderId)
      messagesRef.current = next
      return next
    })
    performChat(run.allMessages, 128000)
  }

  // ── Send message (append to end) ──
  const sendMessage = async (text) => {
    if (!text.trim()) return
    const userMsg = mkMsg('user', text)
    setMessages(prev => {
      const next = [...prev, userMsg]
      messagesRef.current = next
      return next
    })
    setInput('')
    clearDraftFor(sessionRef.current)
    autoTitle(text)
    saveMessage('user', text)

    // Build scope instructions from search filters
    let scopeInstr = ''
    if (searchWorks) {
      const disabled = Object.entries(searchWorks).filter(([, v]) => !v).map(([k]) => k.toUpperCase())
      if (disabled.length > 0) scopeInstr += `Only search within these works: ALL EXCEPT ${disabled.join(', ')}.`
    }
    if (searchLayers) {
      const disabled = Object.entries(searchLayers).filter(([, v]) => !v).map(([k]) => k)
      if (disabled.length > 0) scopeInstr += ` Exclude these connection layers: ${disabled.join(', ')}.`
    }
    if (searchLang && searchLang !== 'all') {
      scopeInstr += ` Use ${searchLang} language for scripture searches.`
    }
    if (bibleVersion && bibleVersion !== 'KJV') {
      scopeInstr += ` Prefer the ${bibleVersion} version when citing verses.`
    }
    if (enabledTools) {
      const disabled = Object.entries(enabledTools).filter(([, v]) => !v).map(([k]) => k)
      if (disabled.length > 0) scopeInstr += ` Do not use these tool categories: ${disabled.join(', ')}.`
    }
    // Opt-in study corpora — only in scope when the user checked them
    if (searchScopes?.cfm) {
      scopeInstr += ` The Come Follow Me corpus is in scope: use scripture_cfm_lesson / scripture_cfm_search to study weekly lessons, and tie lesson content to actual scripture verses with scripture_verse.`
    }
    if (searchScopes?.conference) {
      scopeInstr += ` General Conference talks are in scope: use scripture_conference_talk / scripture_cfm_search to quote talks, and tie talk content to actual scripture verses with scripture_verse.`
    }
    if (searchScopes && !searchScopes.cfm && !searchScopes.conference) {
      scopeInstr += ` The Come Follow Me and General Conference corpora are NOT in scope — do not reference them or use their tools.`
    }

    const allMessages = [
      { role: 'system', content: SYSTEM_PROMPT },
      ...(scopeInstr ? [{ role: 'system', content: `[Scope: ${scopeInstr}]` }] : []),
      ...messages.filter(m => m.role !== 'system' && !isWelcome(m)).map(m => {
        const base = { role: m.role, content: m.content }
        if (m.reasoning_content) base.reasoning_content = m.reasoning_content
        return base
      }),
      { role: 'user', content: text },
    ]
    await performChat(allMessages)
  }

  // ── Edit + resend (replace from a given index) ──
  const handleResendEdit = async (idx, newText) => {
    if (!newText.trim()) return
    const userMsg = mkMsg('user', newText)

    // Build message list from before the edited message
    const priorMessages = messages.slice(0, idx).filter(m => m.role !== 'system' && !isWelcome(m)).map(m => {
      const base = { role: m.role, content: m.content }
      if (m.reasoning_content) base.reasoning_content = m.reasoning_content
      return base
    })
    const allMessages = [...priorMessages, { role: 'user', content: newText }]

    // Update state: truncate to before the edited message, then add new user message
    setMessages(prev => {
      const next = [...prev.slice(0, idx), userMsg]
      messagesRef.current = next
      return next
    })
    setEditingIdx(null)
    setInput('')
    clearDraftFor(sessionRef.current)
    saveMessage('user', newText)

    await performChat(allMessages)
  }

  // ── Load recent sessions ──
  const loadRecent = async () => {
    setLoadingRecent(true)
    try {
      const res = await conversationList(1, 20)
      if (res.ok && res.data) setRecentSessions(res.data.sessions || [])
    } catch {}
    setLoadingRecent(false)
    setShowRecent(true)
  }

  // ── Restore session ──
  const restoreSession = async (sid) => {
    requestSeqRef.current += 1
    if (abortRef.current) abortRef.current.abort()
    abortRef.current = null
    try {
      const res = await conversationGet(sid)
      if (res.ok && res.data) {
        const s = res.data
        setSessionId(sid)
        saveSessionId(sid)
        titleSet.current = s.messages.length > 0
        const local = loadSnapshot(sid) || []
        const merged = mergeMessages(
          [mkMsg('assistant', `_Restored: **${s.title || 'Untitled'}**_`)],
          mergeMessages(s.messages, local),
        )
        setMessages(merged)
        messagesRef.current = merged
      }
    } catch {}
    setShowRecent(false)
  }

  // ── Recover a chat that was still running when the app was killed ──
  // The background job saves the completed answer to the session server-side;
  // poll until the message count grows past where the user message left off,
  // then refresh the view.
  const recoverPendingChat = (sid) => {
    const marker = loadPendingMarker(sid)
    if (!marker) return
    const baseline = marker.msgCount || 0
    const deadline = Date.now() + 10 * 60 * 1000
    // Perf (Track D2): exponential backoff 3s→8s→20s→60s instead of fixed
    // 3s — recovery usually lands on the first polls; long outages stop
    // hammering the server (deadline still 10min).
    let backoffMs = 3000
    const schedulePoll = () => {
      pendingPollRef.current = setTimeout(async () => {
        try {
          const now = Date.now()
          if (!loadPendingMarker(sid) || now > deadline) {
            pendingPollRef.current = null
            clearPendingMarker(sid)
            return
          }
          const res = await conversationGet(sid)
          const msgs = res?.data?.messages || []
          if (msgs.length > baseline) {
            pendingPollRef.current = null
            clearPendingMarker(sid)
            // Same welcome-outside-merge rule as the main restore path.
            const merged = [
              mkMsg('assistant', welcomeMessage()),
              ...mergeMessages(msgs, loadSnapshot(sid) || []),
            ]
            setMessages(merged)
            messagesRef.current = merged
            return
          }
        } catch { /* keep polling */ }
        backoffMs = Math.min(60000, backoffMs === 3000 ? 8000 : backoffMs * 2.5)
        schedulePoll()
      }, backoffMs)
    }
    schedulePoll()
  }

  // ── Start a fresh chat: new session + cleared state (so saves work immediately) ──
  const startNewChat = async () => {
    requestSeqRef.current += 1
    if (abortRef.current) abortRef.current.abort()
    abortRef.current = null
    streamingContentRef.current = ''
    streamingThinkingRef.current = ''
    setStreamingContent('')
    setStreamingThinking('')
    setToolProgress([])
    setWaiting(false)
    setRestoring(true)
    setInput('')
    setEditingIdx(null)
    setTruncatedRun(null)
    truncatedRunRef.current = null
    setRegenerating(false)
    clearTimeout(pendingPollRef.current)
    nearBottomRef.current = true
    clearSessionId()
    setSessionId(null)
    titleSet.current = false
    const welcome = mkMsg('assistant', welcomeMessage())
    setMessages([welcome])
    messagesRef.current = [welcome]
    setHistoryShown(HIST_WINDOW)
    try {
      const res = await conversationCreate({ title: 'Chat Session', created_by: userId.current })
      if (res.ok && res.data) {
        setSessionId(res.data.id)
        saveSessionId(res.data.id)
      }
    } catch {} finally {
      setRestoring(false)
    }
  }

  // Closing the overlay must NOT destroy the session — reopening restores it.
  const handleClose = () => { onClose() }

  if (variant === 'overlay' && !open) return null

  // ── Markdown components with scripture integration ──
  // Uses the shared scripture-markdown module for :verse[], :entity[], :gematria[], etc.
  // Tapping a verse chip opens a Gospel-Library-style drawer (VersePopup):
  // a right-anchored scrollable chapter panel dismissed by click-out / Esc / ✕.
  const chatMarkdownOverrides = {
      // Chat-specific overrides for standard elements
      p: ({ children }) => (
        <p className="my-0.5 text-[15px] sm:text-sm leading-relaxed break-words">{children}</p>
      ),
      strong: ({ children }) => (
        <strong className="font-semibold text-neutral-900 dark:text-neutral-100">{children}</strong>
      ),
      em: ({ children }) => (
        <em className="italic text-neutral-700 dark:text-neutral-300">{children}</em>
      ),
      code: ({ className, children, ...props }) => {
        const isInline = !className
        return isInline ? (
          <code className="bg-neutral-100 dark:bg-neutral-800 px-1 rounded text-[10px] font-mono text-neutral-700 dark:text-neutral-300 border border-neutral-200 dark:border-neutral-700" {...props}>
            {children}
          </code>
        ) : (
          <pre className="bg-neutral-100 dark:bg-neutral-800 rounded-lg p-3 my-1.5 overflow-x-auto text-[11px] font-mono text-neutral-700 dark:text-neutral-300 border border-neutral-200 dark:border-neutral-700">
            <code className={className} {...props}>{children}</code>
          </pre>
        )
      },
      blockquote: ({ children }) => (
        <blockquote className="rounded-lg bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-100 dark:border-indigo-900/60 px-3 py-2 my-2 text-[15px] sm:text-sm leading-relaxed text-neutral-700 dark:text-neutral-300">
          {children}
        </blockquote>
      ),
      a: ({ href, children }) => (
        <a href={href} target="_blank" rel="noopener noreferrer"
          className="text-blue-600 dark:text-blue-400 hover:text-blue-800 dark:hover:text-blue-300 underline hover:decoration-dotted">
          {children}
        </a>
      ),
      h3: ({ children }) => (
        <h3 className="font-semibold text-neutral-800 dark:text-neutral-200 mt-3 mb-1 first:mt-0 text-sm">{children}</h3>
      ),
      ul: ({ children }) => (
        <ul className="list-disc list-inside space-y-0.5 my-1.5 text-sm text-neutral-700 dark:text-neutral-300">{children}</ul>
      ),
      ol: ({ children }) => (
        <ol className="list-decimal list-inside space-y-0.5 my-1.5 text-sm text-neutral-700 dark:text-neutral-300">{children}</ol>
      ),
      hr: () => <hr className="my-2 border-neutral-200 dark:border-neutral-700" />,
      table: ({ children }) => (
        <div className="overflow-x-auto my-3">
          <table className="w-full text-xs sm:text-sm border-collapse border border-neutral-300 dark:border-neutral-700 rounded-lg overflow-hidden">
            {children}
          </table>
        </div>
      ),
      thead: ({ children }) => (
        <thead className="bg-neutral-100 dark:bg-neutral-800 border-b-2 border-neutral-300 dark:border-neutral-700">
          {children}
        </thead>
      ),
      tbody: ({ children }) => (
        <tbody className="divide-y divide-neutral-200 dark:divide-neutral-700">
          {children}
        </tbody>
      ),
      tr: ({ children }) => (
        <tr className="hover:bg-neutral-50 dark:hover:bg-neutral-800/50">{children}</tr>
      ),
      th: ({ children }) => (
        <th className="px-3 py-2 text-left font-semibold text-neutral-700 dark:text-neutral-300 text-[11px] uppercase tracking-wider">{children}</th>
      ),
      td: ({ children }) => (
        <td className="px-3 py-2 text-neutral-600 dark:text-neutral-400 align-top leading-relaxed">{children}</td>
      ),
  };

  // ── Split text into segments at %% markers (inline, html-safe) ──
  // Returns an array of plain text and React elements.
  // Note: verse references are now handled by the :verse[] syntax and scripture-markdown module

  // ── Record chat quiz answers so the LLM can see them later ──
  // The chat LLM asks MC questions via %%%QUIZ / %%%HEBREW_QUIZ cards; when
  // the user submits, POST the results to /quiz/record so scripture_quiz_progress
  // can surface them to the LLM on a later turn.
  function recordQuizAnswers(questions, results) {
    // QuizCard's onAnswer gives an array of booleans (correct per question),
    // not the selected option text — record correctness so the LLM can see
    // what the user got right/wrong.
    const answers = (questions || []).map((q, idx) => ({
      question: q.question || q.question_text || `Question ${idx + 1}`,
      user_answer: '',
      correct_answer: String(q.correctAnswer !== undefined ? q.correctAnswer : (q.correct ?? '')),
      correct: results[idx] === true,
    }))
    if (!answers.length) return
    const token = currentSessionToken()
    fetch('/api/v1/quiz/record', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({
        user_id: token ? userId.current : 'default',
        session_token: token,
        answers,
        source: 'chat',
      }),
    }).catch(() => {})  // fire-and-forget — never break chat on a record failure
  }

  async function recordHebrewQuizAnswer(quizData, _correct, answer, answerMode) {
    // Only questions issued by scripture_hebrew_quiz carry a practice item id
    // that the server can grade. Hand-authored cards are display-only.
    if (!quizData || !quizData.question || quizData.question_id == null || quizData.node_id == null) return null
    try {
      const token = currentSessionToken()
      const response = await fetch('/api/v1/hebrew/progress', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({
          user_id: token ? userId.current : 'default',
          session_token: token,
          node_id: quizData.node_id,
          question_id: quizData.question_id,
          answer: answer ?? '',
          answer_mode: answerMode || quizData.answer_mode,
        }),
      })
      if (!response.ok) return null
      const payload = await response.json()
      const data = payload?.data || payload
      return typeof data?.is_correct === 'boolean' ? data.is_correct : null
    } catch {
      return null
    }
  }

  function renderWithMarkers(text) {
    if (!text) return text
    if (chatMode === 'chat') {
      text = text.replace(/%%%(?:QUIZ|HEBREW_QUIZ):[\s\S]*?%%%/g, '[Interactive quizzes are available in the Hebrew/Learn section.]')
    }
    const parts = text.split(/(%%%(?:CLICK|QUIZ|HEBREW|HEBREW_QUIZ):(?:\[[^%]*\]|{[^%]*}|[^%]+)%%%)/g)
    if (parts.length === 1) return text  // no markers, return as-is

    const elements = parts.map((part, i) => {
      const cm = part.match(/%%%CLICK:([^%]+)%%%/)
      if (cm) {
        return (
          <button key={`c${i}`} onClick={() => handleSuggestion(cm[1])}
            className="inline-flex items-center gap-1 px-3 py-1.5 my-0.5 mx-0.5 rounded-lg bg-blue-50 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300 text-xs font-medium hover:bg-blue-100 dark:hover:bg-blue-900/50 border border-blue-200 dark:border-blue-700 transition-colors cursor-pointer">
            {cm[1]}
          </button>
        )
      }
      const qm = part.match(/%%%QUIZ:((?:\[[^%]*\]|{[^%]*}))%%%/)
      if (qm) {
        try {
          const quizData = JSON.parse(qm[1])
          // Handle both single question and array of questions
          const questions = Array.isArray(quizData) ? quizData : [quizData]
          return <QuizCard key={`q${i}`} questions={questions} onAnswer={(results) => recordQuizAnswers(questions, results)} />
        } catch { return <span className="text-red-500 text-xs">[invalid quiz]</span> }
      }
      const hqm = part.match(/%%%HEBREW_QUIZ:({[^%]+})%%%/)
      if (hqm) {
        try {
          const quizData = JSON.parse(hqm[1])
          return <HebrewQuizCard key={`hq${i}`} quizData={quizData} onComplete={(correct, answer, answerMode) => recordHebrewQuizAnswer(quizData, correct, answer, answerMode)} />
        } catch { return <span className="text-red-500 text-xs">[invalid hebrew quiz]</span> }
      }
      const hm = part.match(/%%%HEBREW:({[^%]+})%%%/)
      if (hm) {
        try {
          const hd = JSON.parse(hm[1])
          return (
            <span key={`h${i}`} className="inline-flex flex-col items-center mx-1 px-3 py-1.5 rounded-lg bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-700/50" dir="rtl">
              <span className="text-lg font-serif leading-relaxed">{hd.hebrew}</span>
              {hd.translit && <span className="text-[10px] text-neutral-500 dark:text-neutral-400 mt-0.5">{hd.translit}</span>}
              {hd.gloss && <span className="text-[9px] text-blue-600 dark:text-blue-400 mt-0.5">{hd.gloss}</span>}
            </span>
          )
        } catch { return <span className="text-red-500 text-xs">[invalid hebrew]</span> }
      }
      return part  // plain text
    })

    // Merge adjacent plain-text segments and wrap in a container
    const merged = []
    for (const el of elements) {
      if (typeof el === 'string' && typeof merged[merged.length - 1] === 'string') {
        merged[merged.length - 1] += el
      } else {
        merged.push(el)
      }
    }
    return merged
  }

  // ── Pre-process content: replace refs + suggestions, then render ──
  // Instead of a remark plugin (which breaks), we pre-process the content
  // string, then pass it through react-markdown which handles all markdown
  // structure (tables, blockquotes). The markers in the text are preserved
  // through markdown and caught by the markdownComponents.
  //
  // Strategy: convert markers to zero-width HTML comments that pass through
  // react-markdown's HTML handling, then post-process rendered elements.
  // ACTUALLY: the simplest approach — render the full text as markdown first
  // to get correct structure (tables, blockquotes), then replace markers
  // inline in the output.

  function renderContent(content, msgIndex) {
    if (!content) return null
    const modeSafeContent = chatMode === 'chat'
      ? content.replace(/%%%(?:QUIZ|HEBREW_QUIZ):[\s\S]*?%%%/g, '[Interactive quizzes are available in the Hebrew/Learn section.]')
      : content

    // Per-message components: verse chip taps open the right-side
    // VersePopup drawer (scrollable chapter, verse highlighted) — never a
    // small hover popup. Opened refs turn green; hover warms the cache.
    const comps = createComponents({
      onOpenVerse: openVerseDrawer,
      onHoverVerse: prefetchVerse,
      visited: visitedRefs,
      customComponents: chatMarkdownOverrides,
    })

    // Step 1: Pre-process: replace natural-language refs with :verse[book.ch.vs] syntax
    let processed = preprocessVerses(modeSafeContent)
    // Convert %%SUGGEST:N%% → %%%CLICK:text%%%
    processed = processed.replace(/%%%SUGGEST:(\d+)%%%/g, (m, idx) => {
      const text = SUGGESTIONS[parseInt(idx)]
      return text ? `%%%CLICK:${text}%%%` : m
    })

    // Check for action markers first (their JSON payloads must NOT be HTML-escaped)
    const hasActionMarkers = /%%%(?:CLICK|QUIZ|HEBREW|HEBREW_QUIZ):[^%]+%%%/g.test(processed)

    // Escape ONLY the markdown segments: neutralize any raw HTML the LLM wrote
    // (script, onerror, iframe...), then let preprocessScripture re-inject its
    // trusted spans (values already escaped) for rehype-raw to parse. Scripture
    // markers and %%%CLICK/QUIZ%%% contain no HTML special chars, so escaping
    // never touches them; marker payloads are handled by renderWithMarkers.
    const safeMarkdown = (text) => preprocessScripture(escapeHtml(text))

    if (!hasActionMarkers) {
      return (
        <ScriptureMarkdown raw components={comps} urlTransform={safeUrlTransform}>
          {safeMarkdown(processed)}
        </ScriptureMarkdown>
      )
    }

    // For content with action markers, split at marker boundaries
    const parts = processed.split(/(%%%(?:CLICK|QUIZ|HEBREW|HEBREW_QUIZ):[^%]+%%%)/g)
    const segments = parts.map((part, i) => {
      if (part.startsWith('%%%')) {
        return renderWithMarkers(part)
      }
      // Regular markdown text (with <span> tags from scripture) — render with Markdown component
      if (part.trim()) {
        return (
          <ScriptureMarkdown raw key={i} components={comps} urlTransform={safeUrlTransform}>
            {safeMarkdown(part)}
          </ScriptureMarkdown>
        )
      }
      return null
    })

    return <>{segments}</>
  }

  // ── Shared chat body (messages + input) ──
  const chatBody = (
    <>
      {/* Messages — the inner list is the ONLY scroller (min-h-0 lets flex
          shrink it): page chrome never hides because of chat, so the app
          top bar and this header stay pinned without scrolling to the top. */}
      <div ref={messagesScrollRef} role="region" aria-label="Chat messages"
        className="flex-1 overflow-y-auto overscroll-contain px-4 py-3 space-y-3 min-h-0" onScroll={handleMessagesScroll}>
        {/* The opening message (session greeting) always renders as a
            session anchor, even when the history window below would hide
            it behind "Show earlier". New users see the greeting +
            suggestions on every open, not just on empty sessions. */}
        {messages.length > historyShown && messages.length - historyShown > 1 && (
          <button onClick={() => setHistoryShown(m => m + 50)}
            className="w-full py-1.5 rounded-lg text-[11px] text-neutral-500 dark:text-neutral-400 hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer transition-colors">
            ↑ Show earlier ({messages.length - historyShown - 1} more)
          </button>
        )}
        {messages.map((msg, i) => {
          if (i > 0 && i < messages.length - historyShown) return null
          return (
          <div key={msg.id || i} className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'}`}>
            {/* Edit mode: textarea for user messages */}
            {msg.role === 'user' && editingIdx === i ? (
              <div className="w-full max-w-[85%] flex flex-col gap-1.5">
                <textarea
                  value={editText}
                  onChange={e => setEditText(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Escape') { e.preventDefault(); cancelEditing(); return }
                    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); handleResendEdit(i, editText); return }
                  }}
                  className="w-full px-3 py-2 rounded-lg border border-blue-400 dark:border-blue-500 text-sm bg-white dark:bg-neutral-800 text-neutral-800 dark:text-neutral-200 outline-none focus:ring-2 focus:ring-blue-400 resize-none"
                  rows={3}
                  autoFocus
                />
                <div className="flex items-center gap-2 text-[10px]">
                  <button onClick={() => handleResendEdit(i, editText)}
                    className="px-2.5 py-1 rounded bg-blue-600 text-white font-medium hover:bg-blue-700 cursor-pointer transition-colors">
                    Resend
                  </button>
                  <button onClick={cancelEditing}
                    className="px-2.5 py-1 rounded text-neutral-500 dark:text-neutral-400 hover:bg-neutral-100 dark:hover:bg-neutral-700 cursor-pointer transition-colors">
                    Cancel
                  </button>
                  <span className="text-neutral-500 dark:text-neutral-400 italic">Ctrl+Enter to resend · Esc to cancel</span>
                </div>
              </div>
            ) : (
              <>
              <div className={`chat-message group relative max-w-[92%] sm:max-w-[85%] w-fit px-4 py-2.5 text-sm leading-relaxed shadow-sm break-words
                ${msg.role === 'user'
                  ? 'bg-blue-600 text-white rounded-2xl rounded-br-md'
                  : 'bg-neutral-100 dark:bg-neutral-800 text-neutral-900 dark:text-neutral-100 rounded-2xl rounded-bl-md'
                }`}>
                {/* Message actions live in the inline row at the bottom of the bubble. */}

                {/* Reasoning — stream as one line; never expands into a box */}
                {(msg.streaming ? streamingThinking : msg.reasoning_content) ? (
                  <div className="mb-2 flex items-center gap-1.5 min-w-0">
                    <span className="text-[10px] text-neutral-500 dark:text-neutral-400 italic font-medium font-mono shrink-0">thinking</span>
                    <span
                      className="truncate text-[10px] text-neutral-500 dark:text-neutral-400 font-mono"
                      title={(msg.streaming ? streamingThinking : msg.reasoning_content) || undefined}
                    >
                      {msg.streaming ? streamingThinking : msg.reasoning_content}
                    </span>
                  </div>
                ) : null}

                {/* Streaming message: show live content from state */}
                {msg.streaming ? (
                  <div role="status" aria-live="polite">
                    {streamingContent && renderContent(streamingContent, i)}
                    {!streamingContent && !streamingThinking && (
                      <span className="flex items-center gap-2">
                        <span className="flex gap-1">
                          <span className="w-1.5 h-1.5 bg-neutral-400 dark:bg-neutral-500 rounded-full animate-bounce" style={{ animationDelay: '0ms' }} />
                          <span className="w-1.5 h-1.5 bg-neutral-400 dark:bg-neutral-500 rounded-full animate-bounce" style={{ animationDelay: '150ms' }} />
                          <span className="w-1.5 h-1.5 bg-neutral-400 dark:bg-neutral-500 rounded-full animate-bounce" style={{ animationDelay: '300ms' }} />
                        </span>
                        <span className="italic text-neutral-500 dark:text-neutral-400">Thinking</span>
                        <button onClick={() => { if (abortRef.current) abortRef.current.abort() }}
                          aria-label="Cancel request"
                          className="ml-1 px-2 py-0.5 rounded text-[10px] font-medium text-red-500 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/20 cursor-pointer transition-colors border border-red-200 dark:border-red-800"
                          title="Cancel this request">
                          Cancel
                        </button>
                      </span>
                    )}
                    {toolProgress.length > 0 && (
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        {toolProgress.map(name => (
                          <span key={name} className="px-1.5 py-0.5 rounded bg-indigo-50 dark:bg-indigo-900/30 text-indigo-600 dark:text-indigo-400 text-[9px] font-mono border border-indigo-200 dark:border-indigo-800">
                            {name.replace('scripture_', '')}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                ) : (
                  renderContent(msg.content, i)
                )}

                {/* Token display */}
                {msg.usage && (() => {
                  const total = msg.usage.total_tokens || 1
                  const promptPct = Math.round(msg.usage.prompt_tokens / total * 100)
                  const compPct = Math.round(msg.usage.completion_tokens / total * 100)
                  return (
                    <div className="hidden sm:flex items-center gap-2 mt-1.5 text-[9px] text-neutral-500 dark:text-neutral-400 font-mono">
                      <div className="flex-1 h-1 rounded-full bg-neutral-200 dark:bg-neutral-700 overflow-hidden max-w-[60px]">
                        <div className="h-full flex">
                          <div className="bg-blue-400 dark:bg-blue-500 h-full" style={{ width: `${promptPct}%` }} />
                          <div className="bg-green-400 dark:bg-green-500 h-full" style={{ width: `${compPct}%` }} />
                        </div>
                      </div>
                      <span>{msg.usage.prompt_tokens} in</span>
                      <span>{msg.usage.completion_tokens} out</span>
                      {msg.cost?.total !== undefined && (
                        <span className="text-amber-600 dark:text-amber-400">${Number(msg.cost.total).toFixed(5)}</span>
                      )}
                      {msg.model && (
                        <span className="text-[8px] text-neutral-300 dark:text-neutral-600 truncate max-w-[80px]">{msg.model.replace('deepseek-', '')}</span>
                      )}
                    </div>
                  )
                })()}

                {/* Edit lives in the inline action row below (absolute buttons clip on mobile) */}

                {/* Message actions — labeled inline row inside the bubble so
                    nothing clips off-screen. Always visible on touch,
                    hover-reveal on desktop. */}
                {!msg.streaming && (
                  <div className="flex items-center gap-1 mt-1.5 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100 focus-within:opacity-100 transition-opacity">
                    {msg.role === 'assistant' && (
                      <>
                        <button onClick={() => copyToClipboard(msg.content, i)}
                          aria-label="Copy message"
                          title="Copy message"
                          className="flex items-center gap-1 px-2 h-8 rounded-lg text-[11px] font-medium text-neutral-500 dark:text-neutral-400 hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer transition-colors">
                          <span>{copiedIdx === i ? '✓' : '📋'}</span>
                          <span>{copiedIdx === i ? 'Copied' : 'Copy'}</span>
                        </button>
                        <button onClick={() => handleShare(msg, i)}
                          aria-label="Share this response as an unlisted link"
                          title="Share this response — copies an unlisted link"
                          className="flex items-center gap-1 px-2 h-8 rounded-lg text-[11px] font-medium text-neutral-500 dark:text-neutral-400 hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer transition-colors">
                          {sharedIdx === i ? (
                            <><span>✓</span><span>Link copied</span></>
                          ) : shareFlag?.idx === i ? (
                            <><span>{shareFlag.kind === 'failed' ? '⚠️' : '⏳'}</span><span>{shareFlag.kind === 'failed' ? 'Failed — retry' : 'Saving…'}</span></>
                          ) : (
                            <><span>🔗</span><span>Share</span></>
                          )}
                        </button>
                      </>
                    )}
                    {msg.role === 'user' && !waiting && (
                      <button onClick={() => startEditing(i, msg.content)}
                        aria-label="Edit message"
                        title="Edit message"
                        className="flex items-center gap-1 px-2 h-8 rounded-lg text-[11px] font-medium text-neutral-500 dark:text-neutral-400 hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer transition-colors">
                        <span>✏️</span>
                        <span>Edit</span>
                      </button>
                    )}
                  </div>
                )}
                {/* Share link bar — always shown on success so the link itself
                    is visible and copyable even when auto-copy was denied. */}
                {shareLink?.idx === i && (
                  <div className="mt-1.5 p-2 rounded-lg bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800">
                    <div className="text-[10px] font-medium text-blue-700 dark:text-blue-300 mb-1">
                      {shareLink.copied ? '✓ Link copied — anyone with it can read & continue' : 'Share link ready — copy it below'}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <input readOnly value={shareLink.url} onFocus={e => e.target.select()}
                        aria-label="Share link"
                        className="flex-1 min-w-0 px-2 py-1.5 rounded-md border border-blue-200 dark:border-blue-800 bg-white dark:bg-neutral-900 text-[11px] font-mono text-neutral-700 dark:text-neutral-300 outline-none" />
                      <button onClick={async () => {
                          const ok = await copyText(shareLink.url)
                          if (ok) setShareLink({ ...shareLink, copied: true })
                        }}
                        aria-label="Copy share link"
                        className="pressable px-2.5 h-8 rounded-md bg-blue-600 text-white text-[11px] font-medium hover:bg-blue-700 cursor-pointer transition-colors shrink-0">
                        Copy
                      </button>
                      <button onClick={() => setShareLink(null)}
                        aria-label="Dismiss share link"
                        className="w-8 h-8 rounded-md text-neutral-400 hover:text-neutral-600 dark:hover:text-neutral-300 hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer transition-colors shrink-0">
                        ✕
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Inline verse expansion lives in the VersePopup drawer now
                  (rendered once at the panel root below) — nothing per-message. */}
              </>
            )}
          </div>
          )
        })}
      </div>

      {/* Input */}
      <div className="px-4 py-3 border-t border-neutral-200 dark:border-neutral-700 shrink-0">
        {/* Verse preview inline */}
        {previewRef && (
          <div className="mb-3">
            <VersePreviewCard refs={previewRef.ref} onNavigate={(b, c, verses) => { onNavigate(b, c, verses); handleClose() }} maxHeight="10rem" compact />
            <div className="flex items-center gap-2 mt-1.5">
              <button onClick={() => {
                const refs = Array.isArray(previewRef.ref) ? previewRef.ref : [previewRef.ref]
                const msg = refs.map(r => `:verse[${r}]`).join(', ')
                sendMessage(msg)
                setPreviewRef(null)
              }}
                className="px-2.5 py-1 rounded-lg bg-blue-600 text-white text-[10px] font-medium hover:bg-blue-700 cursor-pointer transition-colors"
                title="Send this verse as context">
                + Add as context
              </button>
              <button onClick={() => setPreviewRef(null)}
                className="text-[10px] text-neutral-500 dark:text-neutral-400 hover:text-neutral-600 dark:hover:text-neutral-300 cursor-pointer">
                Dismiss
              </button>
              <span className="text-[9px] text-neutral-500 dark:text-neutral-400 ml-auto">{previewRef.label}</span>
            </div>
          </div>
        )}
        {/* Background-run notices: resumed after minimize, auto-regenerating, or cut off */}
        {(resumedNotice || regenerating) && (
          <div className="mb-1.5 flex items-center gap-1.5 text-[10px] text-neutral-500 dark:text-neutral-400">
            {resumedNotice && <span>↻ resumed in background — caught up</span>}
            {regenerating && <span>… answer hit the output limit, regenerating with more room</span>}
          </div>
        )}
        {truncatedRun && (
          <div className="mb-1.5 flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-700 text-[11px] text-amber-800 dark:text-amber-200">
            <span>Answer was cut off (hit the output limit).</span>
            <button onClick={continueTruncated}
              className="px-2 py-0.5 rounded bg-amber-600 text-white text-[10px] font-medium hover:bg-amber-700 cursor-pointer transition-colors shrink-0">
              Continue with more room
            </button>
          </div>
        )}
        <div className="flex flex-wrap gap-1.5 items-stretch">
          <input
            ref={inputRef}
            type="text"
            enterKeyHint="send"
            value={input}
            onChange={e => { setInput(e.target.value); saveDraft(e.target.value) }}
            onKeyDown={e => {
              if (e.key === 'Escape' && variant === 'overlay') { handleClose(); return }
              if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMessage(input); return }
            }}
            placeholder="Ask about scriptures… (verse refs preview)"
            aria-label="Message"
            className="chat-composer flex-1 basis-full sm:basis-0 min-w-0 px-3 py-2 rounded-lg border border-neutral-300 dark:border-neutral-600 text-base sm:text-sm bg-white dark:bg-neutral-800 text-neutral-800 dark:text-neutral-200 outline-none focus:border-indigo-400 focus:ring-1 focus:ring-indigo-400 placeholder-neutral-400 dark:placeholder-neutral-500"
            disabled={waiting || restoring}
          />

          {/* Chat mode selector — General remains the default */}
          <div className="relative shrink-0">
            <button onClick={() => setShowChatModeMenu(p => !p)}
              aria-label={`Chat mode: ${CHAT_MODE_LABELS[chatMode]}`}
              aria-expanded={showChatModeMenu}
              className={`h-full px-2 py-2 rounded-lg text-[10px] font-medium border transition-colors cursor-pointer ${
                chatMode === 'hebrew'
                  ? 'bg-amber-50 dark:bg-amber-900/30 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-700'
                  : 'bg-neutral-100 dark:bg-neutral-700 text-neutral-600 dark:text-neutral-300 border-neutral-300 dark:border-neutral-600'
              }`}
              title={`Chat mode: ${CHAT_MODE_LABELS[chatMode]}`}>
              {chatMode === 'hebrew' ? 'Hebrew' : 'General'}
            </button>
            {showChatModeMenu && (
              <div className="absolute bottom-full right-0 mb-1 bg-white dark:bg-neutral-900 rounded-lg shadow-xl border border-neutral-200 dark:border-neutral-700 z-50 py-1 min-w-[130px] max-w-[calc(100vw-2rem)]"
                onMouseLeave={() => setShowChatModeMenu(false)}>
                {Object.entries(CHAT_MODE_LABELS).map(([id, label]) => (
                  <button key={id}
                    onClick={() => { switchChatMode(id); setShowChatModeMenu(false) }}
                    className={`w-full text-left px-3 py-1.5 text-xs cursor-pointer transition-colors hover:bg-neutral-100 dark:hover:bg-neutral-800 ${
                      chatMode === id ? 'text-indigo-600 dark:text-indigo-400 font-medium' : 'text-neutral-700 dark:text-neutral-300'
                    }`}>
                    {label}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Response mode selector */}
          <div className="relative shrink-0">
            <button onClick={() => setShowModeMenu(p => !p)}
              aria-label={`Response mode: ${responseMode}`}
              aria-expanded={showModeMenu}
              className={`h-full px-2 py-2 rounded-lg text-[10px] font-mono font-medium border transition-colors cursor-pointer ${
                responseMode === 'auto'
                  ? 'bg-indigo-50 dark:bg-indigo-900/30 text-indigo-600 dark:text-indigo-400 border-indigo-200 dark:border-indigo-700'
                  : responseMode === 'deep'
                  ? 'bg-purple-50 dark:bg-purple-900/30 text-purple-600 dark:text-purple-400 border-purple-200 dark:border-purple-700'
                  : responseMode === 'medium'
                  ? 'bg-blue-50 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400 border-blue-200 dark:border-blue-700'
                  : 'bg-neutral-100 dark:bg-neutral-700 text-neutral-500 dark:text-neutral-400 border-neutral-300 dark:border-neutral-600'
              }`}
              title={`Response: ${responseMode}`}>
              {responseMode === 'auto' ? 'Auto' : responseMode === 'short' ? 'S' : responseMode === 'medium' ? 'M' : 'D'}
            </button>
            {showModeMenu && (
              <div className="absolute bottom-full right-0 mb-1 bg-white dark:bg-neutral-900 rounded-lg shadow-xl border border-neutral-200 dark:border-neutral-700 z-50 py-1 min-w-[130px] max-w-[calc(100vw-2rem)]"
                onMouseLeave={() => setShowModeMenu(false)}>
                {[
                  { id: 'auto', label: 'Auto', desc: 'Estimates based on question' },
                  { id: 'short', label: 'Short', desc: 'Concise answer' },
                  { id: 'medium', label: 'Medium', desc: 'Balanced response' },
                  { id: 'deep', label: 'Deep', desc: 'Detailed analysis' },
                ].map(mode => (
                  <button key={mode.id}
                    onClick={() => { setResponseMode(mode.id); setShowModeMenu(false) }}
                    className={`w-full text-left px-3 py-1.5 text-xs flex items-center gap-2 cursor-pointer transition-colors hover:bg-neutral-100 dark:hover:bg-neutral-800 ${
                      responseMode === mode.id ? 'text-indigo-600 dark:text-indigo-400 font-medium' : 'text-neutral-700 dark:text-neutral-300'
                    }`}>
                    <span className={`w-1.5 h-1.5 rounded-full ${
                      mode.id === 'auto' ? 'bg-indigo-400' :
                      mode.id === 'short' ? 'bg-neutral-400' :
                      mode.id === 'medium' ? 'bg-blue-400' :
                      'bg-purple-400'
                    }`} />
                    <span>{mode.label}</span>
                    <span className="text-[9px] text-neutral-400 dark:text-neutral-500 ml-auto">{mode.desc}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <button onClick={() => sendMessage(input)} disabled={waiting || restoring || !input.trim()}
            aria-label="Send message"
            className="pressable ml-auto sm:ml-0 px-4 min-h-[44px] rounded-lg bg-indigo-600 text-white text-xs font-medium
              hover:bg-indigo-700 disabled:bg-neutral-300 dark:disabled:bg-neutral-700 disabled:cursor-not-allowed cursor-pointer transition-colors shrink-0">
            Send
          </button>
        </div>
      </div>
    </>
  )

  // ── Shared overlays (Verse popup + Recent sessions) ──
  const overlays = (
    <>
      {activeVerse && (
        <VersePopup
          verseRef={activeVerse.ref}
          onClose={() => setActiveVerse(null)}
          onNavigate={(b, c, verses) => {
            setActiveVerse(null)
            if (onNavigate) onNavigate(b, c, verses)
            if (variant === 'overlay') handleClose()
          }}
        />
      )}
      {showRecent && (
        <div className="fixed inset-0 z-[60] flex items-start justify-center pt-[10vh]"
          onClick={() => setShowRecent(false)}>
          <div className="bg-white dark:bg-neutral-900 rounded-xl shadow-2xl border border-neutral-200 dark:border-neutral-700 w-full max-w-md mx-4 max-h-[50vh] overflow-y-auto"
            onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between px-4 py-3 border-b border-neutral-200 dark:border-neutral-700">
              <h3 className="text-sm font-semibold text-neutral-800 dark:text-neutral-200">Recent Conversations</h3>
              <button onClick={() => setShowRecent(false)}
                className="text-neutral-400 hover:text-neutral-600 dark:hover:text-neutral-300 cursor-pointer text-sm px-2 py-0.5 rounded hover:bg-neutral-100 dark:hover:bg-neutral-800">Close</button>
            </div>
            {loadingRecent && <div className="px-4 py-8 text-center text-sm text-neutral-400 italic">Loading...</div>}
            {!loadingRecent && recentSessions.length === 0 && <div className="px-4 py-8 text-center text-sm text-neutral-400">No conversations yet</div>}
            {!loadingRecent && recentSessions.map(s => (
              <button key={s.id} onClick={() => restoreSession(s.id)}
                className="w-full text-left px-4 py-3 border-b border-neutral-100 dark:border-neutral-700 hover:bg-neutral-50 dark:hover:bg-neutral-800 cursor-pointer transition-colors">
                <div className="text-sm font-medium text-neutral-800 dark:text-neutral-200 truncate">{s.title || 'Untitled'}</div>
                <div className="text-[10px] text-neutral-400 dark:text-neutral-500 mt-0.5">
                  {s.message_count || 0} messages · {s.created_at?.slice(0, 10) || ''}
                  {s.is_starred ? ' · ⭐' : ''}
                </div>
              </button>
            ))}
          </div>
        </div>
      )}
    </>
  )

  // ── Tab variant: inline in main content ──
  if (variant === 'tab') {
    return (
      <div className="flex flex-col h-full min-h-0 bg-white dark:bg-neutral-900 sm:border-x border-neutral-200 dark:border-neutral-700 max-w-5xl mx-auto w-full">
        <header className="bg-white dark:bg-neutral-900 flex items-center justify-between gap-2 px-3 sm:px-4 border-b border-neutral-200 dark:border-neutral-700 shrink-0">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold text-neutral-800 dark:text-neutral-200">Chat</h2>
            {saving && <span className="text-[10px] text-neutral-400 dark:text-neutral-500 italic">saving...</span>}
            {restoring && <span className="text-[10px] text-neutral-400 dark:text-neutral-500 italic">restoring...</span>}
            {saveError && (
              <span className="text-[10px] text-red-500 dark:text-red-400 italic" role="status">save failed — will retry</span>
            )}
          </div>
          <div className="flex items-center gap-1">
            {messages.length > 0 && (
              <button onClick={copyAllMessages}
                className="text-[11px] text-neutral-500 dark:text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200 cursor-pointer px-2 py-0.5 rounded hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors"
                title="Copy all messages">
                {copiedIdx === -1 ? '✓ Copied' : 'Copy all'}
              </button>
            )}
            <button onClick={startNewChat}
              disabled={restoring}
              aria-label="Start a new chat"
              className="min-h-11 whitespace-nowrap text-xs text-blue-700 dark:text-blue-300 cursor-pointer px-2 rounded hover:bg-blue-50 dark:hover:bg-blue-900/20 disabled:opacity-50 font-semibold">
              + New chat
            </button>
            <button onClick={loadRecent}
              className="text-[11px] text-indigo-600 dark:text-indigo-400 hover:text-indigo-800 dark:hover:text-indigo-300 cursor-pointer px-2 py-0.5 rounded hover:bg-indigo-50 dark:hover:bg-indigo-900/20 transition-colors">
              Recent
            </button>
          </div>
        </header>
        {chatBody}
        {overlays}
      </div>
    )
  }

  // ── Overlay variant: fixed position popup ──
  return (
    <>
      <div className="fixed inset-0 z-50 flex items-end justify-center pb-4 pointer-events-none">
        <div className="w-full max-w-3xl mx-4 bg-white dark:bg-neutral-900 rounded-xl shadow-2xl border border-neutral-200 dark:border-neutral-700 pointer-events-auto flex flex-col max-h-[80vh] max-h-[80dvh]"
          onClick={e => e.stopPropagation()}>

          {/* Header */}
          <div className="sticky top-0 z-10 bg-white dark:bg-neutral-900 rounded-t-xl flex items-center justify-between px-4 py-3 border-b border-neutral-200 dark:border-neutral-700 shrink-0">
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-semibold text-neutral-800 dark:text-neutral-200">Scripture Chat</h2>
              {saving && <span className="text-[10px] text-neutral-400 dark:text-neutral-500 italic">saving...</span>}
              {restoring && <span className="text-[10px] text-neutral-400 dark:text-neutral-500 italic">restoring...</span>}
              {saveError && (
                <span className="text-[10px] text-red-500 dark:text-red-400 italic" role="status">save failed — will retry</span>
              )}
            </div>
            <div className="flex items-center gap-1">
              {messages.length > 0 && (
                <button onClick={copyAllMessages}
                  className="text-[11px] text-neutral-500 dark:text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200 cursor-pointer px-2 py-0.5 rounded hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors"
                  title="Copy all messages">
                  {copiedIdx === -1 ? '✓ Copied' : 'Copy all'}
                </button>
              )}
              <button onClick={startNewChat}
                className="text-[11px] text-blue-600 dark:text-blue-400 hover:text-blue-800 dark:hover:text-blue-300 cursor-pointer px-2 py-0.5 rounded hover:bg-blue-50 dark:hover:bg-blue-900/20 transition-colors font-medium"
                title="Start a new chat">
                + New
              </button>
              <button onClick={loadRecent}
                className="text-[11px] text-indigo-600 dark:text-indigo-400 hover:text-indigo-800 dark:hover:text-indigo-300 cursor-pointer px-2 py-0.5 rounded hover:bg-indigo-50 dark:hover:bg-indigo-900/20 transition-colors">
                Recent
              </button>
              <button onClick={handleClose}
                className="text-neutral-400 hover:text-neutral-600 dark:hover:text-neutral-300 cursor-pointer text-sm px-2 py-0.5 rounded hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors">
                ESC close
              </button>
            </div>
          </div>

          {chatBody}
        </div>
      </div>
      {overlays}
    </>
  )
}

// ── Persistence helpers ──

const STORAGE_KEY = 'current_chat_session'
const SNAPSHOT_PREFIX = 'chat_snapshot_'
const PENDING_PREFIX = 'chat_pending_'
const PENDING_QUESTION_KEY = 'chat_pending_question'
const DRAFT_PREFIX = 'chat_draft_'
function loadSessionId() { try { return localStorage.getItem(STORAGE_KEY) } catch { return null } }
function saveSessionId(id) { try { localStorage.setItem(STORAGE_KEY, id) } catch {} }
function clearSessionId() { try { localStorage.removeItem(STORAGE_KEY) } catch {} }

// One-shot follow-up question handed off from a shared-conversation fork.
// Read-and-clear: the question is consumed exactly once, on the mount that
// restores the forked session. Expires after 10 minutes so a crashed handoff
// can never fire a stale question on a much later visit.
function takePendingQuestion() {
  try {
    const raw = localStorage.getItem(PENDING_QUESTION_KEY)
    if (!raw) return null
    localStorage.removeItem(PENDING_QUESTION_KEY)
    const parsed = JSON.parse(raw)
    if (parsed?.ts && Date.now() - parsed.ts > 10 * 60 * 1000) return null
    const text = typeof parsed?.text === 'string' ? parsed.text.trim() : ''
    return text || null
  } catch { return null }
}

// Background-run marker — written when a chat job starts, cleared when it
// finishes. Lets a reload pick up the completed answer that the job saved
// server-side (see recoverPendingChat).
function writePendingMarker(sessionId, msgCount = 0) {
  try { localStorage.setItem(PENDING_PREFIX + sessionId, JSON.stringify({ ts: new Date().toISOString(), msgCount })) } catch {}
}
function loadPendingMarker(sessionId) {
  if (!sessionId) return null
  try { const raw = localStorage.getItem(PENDING_PREFIX + sessionId); return raw ? JSON.parse(raw) : null } catch { return null }
}
function clearPendingMarker(sessionId) {
  try { localStorage.removeItem(PENDING_PREFIX + sessionId) } catch {}
}

// Local message snapshot per session — covers the reload race where an
// in-flight response finished after the server restore started.
function loadSnapshot(sessionId) {
  if (!sessionId) return null
  try {
    const raw = localStorage.getItem(SNAPSHOT_PREFIX + sessionId)
    return raw ? JSON.parse(raw) : null
  } catch { return null }
}
function writeSnapshot(sessionId, messages) {
  if (!sessionId) return
  try {
    const pending = messages.filter(m => m?.pending)
    if (pending.length) {
      localStorage.setItem(SNAPSHOT_PREFIX + sessionId, JSON.stringify(pending))
    } else {
      localStorage.removeItem(SNAPSHOT_PREFIX + sessionId)
    }
  } catch {}
}
function removeSnapshotMessage(sessionId, message) {
  const pending = loadSnapshot(sessionId) || []
  writeSnapshot(sessionId, pending.filter(m => m.clientId !== message.clientId))
}

// Unsent input draft per session — survives tab switches and reloads,
// cleared the moment the message is sent.
function loadDraft(sessionId) {
  if (!sessionId) return ''
  try { return localStorage.getItem(DRAFT_PREFIX + sessionId) || '' } catch { return '' }
}
function clearDraftFor(sessionId) {
  if (!sessionId) return
  try { localStorage.removeItem(DRAFT_PREFIX + sessionId) } catch {}
}
