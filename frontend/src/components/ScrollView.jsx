import React, { useState, useEffect, useCallback, useRef } from 'react'
import { currentUserId, currentSessionToken } from '../api'

/**
 * ScrollView — verse-unit feed tab (replaces Learn in nav).
 *
 * Two feeds: Verses (ranked verse units, endless) and Posts (human posts
 * per community, endless). Verse cards carry comment threads; votes/saves
 * POST to /api/v1/feed/interact and become the future Hot/Wilson inputs.
 */

const SORTS = [
  { id: 'hot', label: 'Hot' },
  { id: 'top', label: 'Top' },
  { id: 'new', label: 'New' },
  { id: 'controversial', label: 'Controversial' },
  { id: 'best', label: 'Best' },
]

const POST_COMMUNITIES = ['general', 'faith', 'repentance', 'questions', 'insights']

function authBody(extra = {}) {
  return { ...extra, user_id: currentUserId(), session_token: currentSessionToken() }
}

function navigateToVerseId(verseId) {
  const p = String(verseId || '').split('.')
  if (p.length >= 2) {
    window.dispatchEvent(new CustomEvent('scripture-navigate', {
      detail: {
        book: p[0], chapter: parseInt(p[1]) || 1,
        verse: p.length >= 3 ? (parseInt(p[2]) || undefined) : undefined,
      },
    }))
  }
}

function timeAgo(iso) {
  if (!iso) return ''
  const s = Math.max(1, Math.floor((Date.now() - new Date(iso).getTime()) / 1000))
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m`
  if (s < 86400) return `${Math.floor(s / 3600)}h`
  return `${Math.floor(s / 86400)}d`
}

/* ── Comments ─────────────────────────────────────────── */

function Comments({ refType, refId, onCount }) {
  const [comments, setComments] = useState(null)
  const [draft, setDraft] = useState('')
  const [replyTo, setReplyTo] = useState(null)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    try {
      const r = await fetch(`/api/v1/feed/comments?ref_type=${refType}&ref_id=${encodeURIComponent(refId)}`)
      const d = await r.json()
      if (d.ok) {
        setComments(d.data.comments || [])
        onCount?.((d.data.comments || []).length)
      }
    } catch { /* offline */ }
  }, [refType, refId, onCount])

  useEffect(() => { load() }, [load])

  const send = async () => {
    const body = draft.trim()
    if (!body || sending) return
    setSending(true); setError('')
    try {
      const r = await fetch('/api/v1/feed/comments', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(authBody({ ref_type: refType, ref_id: refId, parent_id: replyTo, body })),
      })
      const d = await r.json()
      if (!d.ok && !d.data) throw new Error(d.error || d.detail || 'Could not post')
      setDraft(''); setReplyTo(null)
      await load()
      if (d.data?.held) setError('Held for review — visible after moderation.')
    } catch (e) { setError(e.message) }
    finally { setSending(false) }
  }

  const top = (comments || []).filter(c => !c.parent_id)
  const replies = (comments || []).filter(c => c.parent_id)
  const byId = Object.fromEntries((comments || []).map(c => [c.id, c]))

  if (comments === null) {
    return <p className="text-xs text-neutral-400 animate-pulse py-2">Loading comments…</p>
  }

  return (
    <div className="mt-2 pt-2 border-t border-neutral-100 dark:border-neutral-700/60">
      {top.length === 0 && (
        <p className="text-xs text-neutral-400 dark:text-neutral-500 py-1">No comments yet — start the discussion.</p>
      )}
      <div className="space-y-2">
        {top.map(c => (
          <div key={c.id}>
            <div className="text-xs leading-relaxed">
              <span className="font-medium text-neutral-700 dark:text-neutral-300">{c.author}</span>
              <span className="text-neutral-400 dark:text-neutral-500 ml-1.5">{timeAgo(c.created_at)}</span>
              <p className="text-neutral-700 dark:text-neutral-300 mt-0.5 whitespace-pre-wrap">{c.body}</p>
              <button onClick={() => setReplyTo(c.id)}
                className="text-[11px] text-neutral-400 hover:text-blue-600 dark:hover:text-blue-400 cursor-pointer mt-0.5">Reply</button>
            </div>
            {replies.filter(r => r.parent_id === c.id).map(r => (
              <div key={r.id} className="ml-4 mt-1.5 pl-2 border-l-2 border-neutral-200 dark:border-neutral-700 text-xs leading-relaxed">
                <span className="font-medium text-neutral-700 dark:text-neutral-300">{r.author}</span>
                <span className="text-neutral-400 dark:text-neutral-500 ml-1.5">
                  {timeAgo(r.created_at)}
                  {r.parent_id && byId[r.parent_id] && r.parent_id !== c.id && <span> · to {byId[r.parent_id].author}</span>}
                </span>
                <p className="text-neutral-700 dark:text-neutral-300 mt-0.5 whitespace-pre-wrap">{r.body}</p>
              </div>
            ))}
          </div>
        ))}
      </div>
      {replyTo && (
        <p className="text-[11px] text-neutral-500 mt-2">
          Replying to {(byId[replyTo] || {}).author || 'comment'}
          <button onClick={() => setReplyTo(null)} className="ml-2 text-blue-600 dark:text-blue-400 hover:underline cursor-pointer">cancel</button>
        </p>
      )}
      {error && <p className="text-[11px] text-amber-600 dark:text-amber-400 mt-1">{error}</p>}
      <div className="flex gap-2 mt-2">
        <input value={draft} onChange={e => setDraft(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send() } }}
          placeholder={replyTo ? 'Write a reply…' : 'Add a comment…'}
          maxLength={2000}
          className="flex-1 min-w-0 px-3 py-1.5 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-900 text-xs text-neutral-800 dark:text-neutral-200 outline-none focus:border-blue-400 placeholder-neutral-400" />
        <button onClick={send} disabled={sending || !draft.trim()}
          className="shrink-0 px-3 py-1.5 rounded-lg bg-neutral-900 dark:bg-neutral-100 text-white dark:text-neutral-900 text-xs font-medium cursor-pointer disabled:opacity-40">
          {sending ? '…' : 'Post'}
        </button>
      </div>
    </div>
  )
}

/* ── Verse card: Book + Chapter header above the verse(s) ── */

function VerseCard({ unit, onVote, voteState, activeTopicLabel }) {
  const [showComments, setShowComments] = useState(false)
  const [commentCount, setCommentCount] = useState(null)
  const verses = unit.verses || []
  const mine = voteState?.[unit.unit_id]

  return (
    <article className="rounded-2xl bg-white dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 shadow-sm overflow-hidden">
      {/* Book + chapter header — above the verse(s) */}
      <div className="px-5 pt-4 pb-1 flex items-baseline gap-2 flex-wrap">
        <button onClick={() => navigateToVerseId(verses[0]?.verse_id)}
          className="text-left cursor-pointer group">
          <span className="block text-[10px] font-semibold tracking-[0.14em] uppercase text-neutral-400 dark:text-neutral-500 group-hover:text-blue-600 dark:group-hover:text-blue-400 transition-colors">
            {unit.book_title || unit.book_id}
          </span>
          <span className="block text-lg font-bold text-neutral-900 dark:text-neutral-100 leading-tight">
            Chapter {unit.chapter}
            {unit.canon_status && unit.canon_status !== 'canon' && (
              <span className="ml-2 align-middle text-[9px] font-medium px-1.5 py-0.5 rounded-full bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800">
                {unit.canon_status}{unit.work && unit.work !== unit.canon_status ? ` · ${unit.work}` : ''}
              </span>
            )}
            {activeTopicLabel && (
              <span className="ml-2 align-middle text-[9px] font-medium px-1.5 py-0.5 rounded-full bg-indigo-100 dark:bg-indigo-900/30 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800">
                {activeTopicLabel}
              </span>
            )}
          </span>
        </button>
      </div>
      {/* Verse body */}
      <div className="px-5 py-2">
        {verses.map((v, i) => (
          <p key={v.verse_id || i}
            className={`font-serif text-neutral-900 dark:text-neutral-100 leading-[1.9] ${i > 0 ? 'mt-2' : ''}`}
            style={{ fontSize: '17px' }}>
            <sup className="mr-1.5 text-[11px] font-sans font-semibold text-neutral-400 dark:text-neutral-500">{v.verse_num}</sup>
            {v.text_english}
          </p>
        ))}
        {unit.unit_reason && unit.unit_reason !== 'complete_thought' && (
          <p className="mt-2 text-[11px] text-neutral-400 dark:text-neutral-500 italic">
            {verses.length} verses grouped — {unit.unit_reason.replace(/_/g, ' ')}
          </p>
        )}
      </div>
      {/* Actions */}
      <div className="px-4 pb-3 pt-1 flex items-center gap-1 text-xs text-neutral-500 dark:text-neutral-400">
        <button onClick={() => onVote(unit, 'up')} aria-label="Upvote"
          className={`w-7 h-7 grid place-items-center rounded transition-colors cursor-pointer ${mine?.value === 1 ? 'text-orange-500' : 'hover:text-orange-500 hover:bg-neutral-100 dark:hover:bg-neutral-700'}`}>▲</button>
        <span className="font-mono text-[11px] min-w-[1.5rem] text-center">{unit.score ?? ''}</span>
        <button onClick={() => onVote(unit, 'down')} aria-label="Downvote"
          className={`w-7 h-7 grid place-items-center rounded transition-colors cursor-pointer ${mine?.value === -1 ? 'text-indigo-500' : 'hover:text-indigo-500 hover:bg-neutral-100 dark:hover:bg-neutral-700'}`}>▼</button>
        <button onClick={() => setShowComments(s => !s)}
          className="ml-1 px-2 py-1 rounded hover:bg-neutral-100 dark:hover:bg-neutral-700 cursor-pointer transition-colors">
          💬 {commentCount ?? ''} {showComments ? '▴' : ''}
        </button>
        <button onClick={() => onVote(unit, mine?.saved ? 'unsave' : 'save')}
          className={`px-2 py-1 rounded cursor-pointer transition-colors ${mine?.saved ? 'text-amber-500' : 'hover:bg-neutral-100 dark:hover:bg-neutral-700'}`}>
          {mine?.saved ? '🔖 Saved' : '🔖 Save'}
        </button>
        <button onClick={() => onVote(unit, 'share')}
          className="px-2 py-1 rounded hover:bg-neutral-100 dark:hover:bg-neutral-700 cursor-pointer transition-colors">↗ Share</button>
      </div>
      {showComments && (
        <div className="px-5 pb-4">
          <Comments refType="verse" refId={unit.verse_id || unit.unit_id} onCount={setCommentCount} />
        </div>
      )}
    </article>
  )
}

/* ── Human post card ── */

function PostCard({ post }) {
  const [showComments, setShowComments] = useState(false)
  const [commentCount, setCommentCount] = useState(post.comment_count ?? null)
  return (
    <article className="p-4 rounded-2xl bg-white dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 shadow-sm">
      <div className="flex items-center gap-2 text-[11px] text-neutral-400 dark:text-neutral-500">
        <span className="px-1.5 py-0.5 rounded-full bg-neutral-100 dark:bg-neutral-700 font-medium">s/{post.community}</span>
        <span>{post.author}</span>
        <span>·</span>
        <span>{timeAgo(post.created_at)}</span>
      </div>
      <h3 className="mt-1.5 text-[15px] font-semibold text-neutral-900 dark:text-neutral-100 leading-snug">{post.title}</h3>
      {post.body && <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400 leading-relaxed whitespace-pre-wrap line-clamp-6">{post.body}</p>}
      {post.verse_ref && (
        <button onClick={() => navigateToVerseId(post.verse_ref)}
          className="mt-2 text-xs font-mono text-blue-600 dark:text-blue-400 hover:underline cursor-pointer">📖 {post.verse_ref}</button>
      )}
      <button onClick={() => setShowComments(s => !s)}
        className="mt-2 text-xs text-neutral-500 dark:text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200 cursor-pointer">
        💬 {commentCount ?? 0} comments {showComments ? '▴' : ''}
      </button>
      {showComments && (
        <Comments refType="post" refId={String(post.id)} onCount={setCommentCount} />
      )}
    </article>
  )
}

/* ── ScrollView ── */

export default function ScrollView() {
  const [feed, setFeed] = useState('verses') // verses | posts
  const [sort, setSort] = useState('hot')
  // topic_label echoes from the latest /api/v1/feed payload (lane name for
  // the active topic id); shown as the per-card badge while a lane is on.
  const [topicLabel, setTopicLabel] = useState('')
  const [units, setUnits] = useState([])
  const [posts, setPosts] = useState([])
  const [cursor, setCursor] = useState(null)
  const [postCursor, setPostCursor] = useState(null)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [votes, setVotes] = useState({})
  const [community, setCommunity] = useState('general')
  const [composer, setComposer] = useState({ title: '', body: '', verse_ref: '' })
  const [postError, setPostError] = useState('')
  // Topic lane: '' = whole corpus; otherwise a cluster/entity id from
  // /api/v1/feed/topics. Refetches from the head and resets the cursor.
  const [topic, setTopic] = useState('')
  const [topics, setTopics] = useState({ clusters: [], entities: [] })
  const sentinelRef = useRef(null)

  useEffect(() => {
    fetch('/api/v1/feed/topics')
      .then(r => r.json())
      .then(d => { if (d.ok && d.data) setTopics(d.data) })
      .catch(() => {})
  }, [])

  const loadVerses = useCallback(async (sortId, nextCursor, append, topicId) => {
    if (append) setLoadingMore(true); else setLoading(true)
    try {
      const url = `/api/v1/feed?limit=10&sort=${sortId}`
        + (nextCursor != null ? `&cursor=${nextCursor}` : '')
        + (topicId ? `&topic=${encodeURIComponent(topicId)}` : '')
      const r = await fetch(url)
      const d = await r.json()
      if (d.ok && Array.isArray(d.data?.units)) {
        setUnits(prev => append ? [...prev, ...d.data.units] : d.data.units)
        setCursor(d.data.next_cursor)
        if (!append) setTopicLabel(d.data.topic ? (d.data.topic_label || d.data.topic) : '')
        return
      }
      // Fallback until backend exists: verse-of-day single card.
      if (!append) {
        const r2 = await fetch('/api/v1/verse-of-day')
        const d2 = await r2.json()
        if (d2.ok && d2.data) {
          const v = d2.data
          const parts = String(v.verse_id || '').split('.')
          setUnits([{
            unit_id: v.verse_id, verse_id: v.verse_id,
            span_ref: v.reference || v.verse_id,
            book_title: v.book || parts[0], book_id: parts[0],
            chapter: parseInt(parts[1]) || 1,
            verses: [{ verse_id: v.verse_id, verse_num: parseInt(parts[2]) || 1, text_english: v.text_english }],
            unit_reason: 'complete_thought',
          }])
        }
        setCursor(null)
      }
    } catch { /* offline */ }
    finally { setLoading(false); setLoadingMore(false) }
  }, [])

  const loadPosts = useCallback(async (comm, nextCursor, append) => {
    if (append) setLoadingMore(true); else setLoading(true)
    try {
      const url = `/api/v1/feed/posts?limit=10&community=${encodeURIComponent(comm)}`
        + (nextCursor != null ? `&cursor=${nextCursor}` : '')
      const r = await fetch(url)
      const d = await r.json()
      if (d.ok && Array.isArray(d.data?.posts)) {
        setPosts(prev => append ? [...prev, ...d.data.posts] : d.data.posts)
        setPostCursor(d.data.next_cursor)
      }
    } catch { /* offline */ }
    finally { setLoading(false); setLoadingMore(false) }
  }, [])

  useEffect(() => {
    setCursor(null); setUnits([]); setPostCursor(null); setPosts([])
    if (feed === 'verses') loadVerses(sort, null, false, topic)
    else loadPosts(community, null, false)
  }, [feed, sort, community, topic, loadVerses, loadPosts])

  // Endless scroll: intersect sentinel → load next page.
  useEffect(() => {
    const el = sentinelRef.current
    if (!el) return
    const io = new IntersectionObserver(entries => {
      if (!entries[0].isIntersecting || loadingMore || loading) return
      if (feed === 'verses' && cursor != null) loadVerses(sort, cursor, true, topic)
      else if (feed === 'posts' && postCursor != null) loadPosts(community, postCursor, true)
    }, { rootMargin: '600px' })
    io.observe(el)
    return () => io.disconnect()
  }, [feed, cursor, postCursor, loading, loadingMore, sort, community, topic, loadVerses, loadPosts])

  const onVote = useCallback(async (unit, action) => {
    const id = unit.verse_id || unit.unit_id
    if (!id) return
    if (action === 'share') {
      const text = `${unit.span_ref || id}\n${unit.verses?.map(v => v.text_english).join(' ') || ''}`
      try {
        if (navigator.share) await navigator.share({ text })
        else await navigator.clipboard.writeText(text)
      } catch { /* dismissed */ }
      return
    }
    try {
      const r = await fetch('/api/v1/feed/interact', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(authBody({ item_id: id, action })),
      })
      const d = await r.json()
      if (d.ok) {
        setVotes(prev => ({ ...prev, [id]: d.data.mine }))
        setUnits(prev => prev.map(u =>
          (u.unit_id === id || u.verse_id === id) ? { ...u, score: d.data.score } : u))
      }
    } catch { /* endpoint not yet built — local only */ }
  }, [])

  const submitPost = async () => {
    setPostError('')
    const title = composer.title.trim()
    if (!title) { setPostError('A title is required.'); return }
    try {
      const r = await fetch('/api/v1/feed/posts', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(authBody({
          community, title, body: composer.body.trim(),
          verse_ref: composer.verse_ref.trim() || null,
        })),
      })
      const d = await r.json()
      if (!d.ok && !d.data) throw new Error(d.error || d.detail || 'Could not post')
      setComposer({ title: '', body: '', verse_ref: '' })
      await loadPosts(community, null, false)
      if (d.data?.held) setPostError('Held for review — visible after moderation.')
    } catch (e) { setPostError(e.message) }
  }

  const skeleton = (
    <div className="space-y-3">
      {[1, 2, 3].map(i => <div key={i} className="h-44 rounded-2xl bg-neutral-100 dark:bg-neutral-800 animate-pulse" />)}
    </div>
  )

  return (
    <div className="max-w-2xl mx-auto px-4 py-4">
      <div className="flex items-center gap-2 mb-3">
        <h2 className="text-base font-semibold text-neutral-800 dark:text-neutral-200">📜 Scroll</h2>
      </div>

      {/* Feed switcher: verses vs human posts */}
      <div className="flex gap-1.5 mb-3">
        {[['verses', 'Verses'], ['posts', 'Posts']].map(([id, label]) => (
          <button key={id} onClick={() => setFeed(id)}
            className={`flex-1 py-2 rounded-xl text-sm font-medium cursor-pointer transition-colors border ${
              feed === id
                ? 'bg-neutral-900 dark:bg-neutral-100 text-white dark:text-neutral-900 border-transparent'
                : 'bg-white dark:bg-neutral-800 text-neutral-500 dark:text-neutral-400 border-neutral-200 dark:border-neutral-700'
            }`}>
            {label}
          </button>
        ))}
      </div>

      {feed === 'verses' ? (
        <>
          <div className="flex flex-wrap gap-1.5 mb-4">
            {SORTS.map(s => (
              <button key={s.id} onClick={() => setSort(s.id)}
                className={`shrink-0 px-3 py-1.5 rounded-full text-xs font-medium cursor-pointer transition-colors border ${
                  sort === s.id
                    ? 'bg-neutral-900 dark:bg-neutral-100 text-white dark:text-neutral-900 border-transparent'
                    : 'bg-white dark:bg-neutral-800 text-neutral-500 dark:text-neutral-400 border-neutral-200 dark:border-neutral-700'
                }`}>
                {s.label}
              </button>
            ))}
          </div>
          {/* Topic lanes: curated clusters (multi-verse themes) + top
              entity tags. One active lane scopes the whole feed; All clears
              it back to the full corpus. Horizontal scroll, no extra chrome. */}
          {(topics.clusters.length > 0 || topics.entities.length > 0) && (() => {
            const lanes = [...topics.clusters.slice(0, 12), ...topics.entities.slice(0, 12)]
            return (
              <div className="mb-4">
                {/* On phones a select avoids a clipped chip rail; desktop keeps chips. */}
                <select aria-label="Topic lane" value={topic} onChange={e => setTopic(e.target.value)}
                  className="md:hidden w-full min-h-11 rounded-xl border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-800 px-3 text-sm text-neutral-700 dark:text-neutral-300">
                  <option value="">All topics</option>
                  {lanes.map(t => <option key={t.kind + ':' + t.id} value={t.id}>{t.label}</option>)}
                </select>
                <div className="hidden md:flex flex-wrap gap-1.5" role="group" aria-label="Topic lanes">
                  <button key="" onClick={() => setTopic('')}
                    className={`shrink-0 px-3 py-1.5 rounded-full text-xs font-medium cursor-pointer transition-colors border ${
                      !topic
                        ? 'bg-indigo-600 text-white border-transparent'
                        : 'bg-white dark:bg-neutral-800 text-neutral-500 dark:text-neutral-400 border-neutral-200 dark:border-neutral-700'
                    }`}>
                    All
                  </button>
                  {lanes.map(t => (
                    <button key={t.kind + ':' + t.id} onClick={() => setTopic(t.id)}
                      title={t.kind === 'cluster' ? `${t.description} · ${t.verses} verses` : `${t.verses} verses tagged`}
                      className={`shrink-0 px-3 py-1.5 rounded-full text-xs font-medium cursor-pointer transition-colors border ${
                        topic === t.id
                          ? 'bg-indigo-600 text-white border-transparent'
                          : 'bg-white dark:bg-neutral-800 text-neutral-500 dark:text-neutral-400 border-neutral-200 dark:border-neutral-700'
                      }`}>
                      {t.label}
                    </button>
                  ))}
                </div>
              </div>
            )
          })()}
          {loading ? skeleton : units.length === 0 ? (
            <p className="text-sm text-neutral-400 text-center py-10">Nothing here yet — check your connection.</p>
          ) : (
            <div className="space-y-4">
              {units.map((u, i) => <VerseCard key={`${u.unit_id || u.verse_id || 'unit'}-${i}`} unit={u} onVote={onVote} voteState={votes} activeTopicLabel={topicLabel} />)}
            </div>
          )}
        </>
      ) : (
        <>
          <div className="flex flex-wrap gap-1.5 mb-3">
            {POST_COMMUNITIES.map(c => (
              <button key={c} onClick={() => setCommunity(c)}
                className={`shrink-0 px-3 py-1.5 rounded-full text-xs font-medium cursor-pointer transition-colors border ${
                  community === c
                    ? 'bg-neutral-900 dark:bg-neutral-100 text-white dark:text-neutral-900 border-transparent'
                    : 'bg-white dark:bg-neutral-800 text-neutral-500 dark:text-neutral-400 border-neutral-200 dark:border-neutral-700'
                }`}>
                s/{c}
              </button>
            ))}
          </div>
          {/* Composer */}
          <div className="p-3 mb-4 rounded-2xl bg-white dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700">
            <input value={composer.title} onChange={e => setComposer(p => ({ ...p, title: e.target.value }))}
              placeholder="Post title…" maxLength={200}
              className="w-full px-2 py-1.5 text-sm font-medium bg-transparent outline-none placeholder-neutral-400 text-neutral-900 dark:text-neutral-100" />
            <textarea value={composer.body} onChange={e => setComposer(p => ({ ...p, body: e.target.value }))}
              placeholder="Share a thought, testimony, or question… (optional)" rows={2} maxLength={5000}
              className="w-full px-2 py-1.5 text-sm bg-transparent outline-none resize-y placeholder-neutral-400 text-neutral-700 dark:text-neutral-300" />
            <div className="flex gap-2 mt-1">
              <input value={composer.verse_ref} onChange={e => setComposer(p => ({ ...p, verse_ref: e.target.value }))}
                placeholder="verse ref (optional, e.g. john.3.16)"
                className="flex-1 min-w-0 px-2 py-1.5 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-900 text-xs font-mono outline-none focus:border-blue-400 text-neutral-700 dark:text-neutral-300 placeholder-neutral-400" />
              <button onClick={submitPost}
                className="shrink-0 px-4 py-1.5 rounded-lg bg-neutral-900 dark:bg-neutral-100 text-white dark:text-neutral-900 text-xs font-medium cursor-pointer">
                Post
              </button>
            </div>
            {postError && <p className="text-[11px] text-amber-600 dark:text-amber-400 mt-1.5 px-1">{postError}</p>}
          </div>
          {loading ? skeleton : posts.length === 0 ? (
            <p className="text-sm text-neutral-400 text-center py-10">No posts in s/{community} yet — be the first.</p>
          ) : (
            <div className="space-y-3">
              {posts.map(p => <PostCard key={p.id} post={p} />)}
            </div>
          )}
        </>
      )}

      {/* Endless-scroll sentinel + fallback button */}
      <div ref={sentinelRef} className="h-1" />
      {((feed === 'verses' && cursor != null) || (feed === 'posts' && postCursor != null)) && (
        <button
          onClick={() => feed === 'verses' ? loadVerses(sort, cursor, true) : loadPosts(community, postCursor, true)}
          disabled={loadingMore}
          className="w-full mt-3 py-2.5 rounded-xl bg-neutral-100 dark:bg-neutral-800 text-sm text-neutral-600 dark:text-neutral-300 hover:bg-neutral-200 dark:hover:bg-neutral-700 cursor-pointer transition-colors">
          {loadingMore ? 'Loading…' : 'More'}
        </button>
      )}
    </div>
  )
}
