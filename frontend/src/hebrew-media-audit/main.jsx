import React, { useEffect, useMemo, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '../index.css'
import HebrewCardVisual from '../components/HebrewCardVisual'
import { findHebrewCardImage, getHebrewVisual, imageHeadword } from '../lib/hebrew-card-media'

const storageKey = 'hebrew-media-audit-v1'
const button = 'rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm font-medium text-neutral-800 hover:bg-teal-50 focus-visible:outline-2 focus-visible:outline-teal-700 disabled:opacity-40 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100 dark:hover:bg-teal-950'
const input = 'w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-900 focus-visible:outline-2 focus-visible:outline-teal-700 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100'
const panel = 'rounded-xl border border-neutral-200 bg-white p-4 dark:border-neutral-800 dark:bg-neutral-900'
const muted = 'text-sm text-neutral-600 dark:text-neutral-300'
const statusLabels = { pass: 'Pass', fix: 'Needs fix', na: 'Not applicable' }
const safeAsset = path => typeof path === 'string' && /^\/(?!\/)(?:api\/v1\/(?:audio|image)\/|images\/words\/)/.test(path)

function fromStorage(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback } catch { return fallback }
}

async function lookup(endpoint, signal) {
  const res = await fetch(endpoint, { signal, credentials: 'omit' })
  if (res.status === 404) return null
  if (!res.ok) throw new Error('The local media API is unavailable.')
  const data = await res.json()
  if (!data.ok) throw new Error('The local media API did not return a media record.')
  return data.data
}

function useAsset(load, dependency) {
  const [state, setState] = useState({ status: 'loading', dependency })
  useEffect(() => {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort('timeout'), 9000)
    load(controller.signal).then(asset => {
      if (!controller.signal.aborted) setState({ status: asset ? 'ready' : 'missing', asset, dependency })
    }).catch(() => {
      if (!controller.signal.aborted || controller.signal.reason === 'timeout') setState({ status: 'offline', dependency })
    }).finally(() => clearTimeout(timeout))
    return () => { clearTimeout(timeout); controller.abort() }
  }, [dependency]) // load is supplied by the panel; dependency identifies its lookup target
  return state.dependency === dependency ? state : { status: 'loading' }
}

function ReviewSelect({ label, value, onChange }) {
  return <label className="mt-4 block text-sm font-medium">{label} verdict
    <select className={`${input} mt-1`} value={value || ''} onChange={e => onChange(e.target.value)}>
      <option value="">Not reviewed</option>
      {Object.entries(statusLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
    </select>
  </label>
}

function AudioPanel({ item, visual, verdict, onReview }) {
  const comparison = visual?.kind === 'comparison' ? [visual.example[0], visual.example[2]] : []
  const targets = [...new Set([item.word, ...(item.variantWords || []), ...(visual?.forms || []).map(form => form.word), ...comparison].filter(Boolean))]
  const [target, setTarget] = useState(targets[0] || '')
  const [picked, setPicked] = useState('')
  const [failed, setFailed] = useState('')
  const current = useAsset(async signal => {
    if (!target) return null
    const record = await lookup(`/api/v1/hebrew/audio/${encodeURIComponent(target)}`, signal)
    return safeAsset(record?.audio_url) ? record : null
  }, target)
  // Default order: exact headword recording first, full verse second, the
  // sub-second verse slice last (it rounds to 0:00 in most players).
  const live = current.asset && { url: current.asset.audio_url,
    label: `Word slice · ${current.asset.source || 'source not labeled'} · under 1s` }
  const stored = item.clips.filter(clip => clip.url !== live?.url)
  const sources = [...stored, live].filter(Boolean)
  const source = sources.find(source => source.url === picked) || sources[0]
  return <section className={panel} aria-labelledby="audio-label">
    <h2 id="audio-label" className="text-lg font-semibold">Audio</h2>
    {targets.length > 1 && <label className="mt-3 block text-sm font-medium">Pronunciation target
      <select className={`${input} mt-1`} value={target} onChange={e => { setTarget(e.target.value); setPicked(''); setFailed('') }}>
        {targets.map(word => <option key={word} value={word} lang="he">{word}</option>)}
      </select>
    </label>}
    {current.status === 'loading' && <p role="status" className={`mt-3 ${muted}`}>Looking for the app’s audio…</p>}
    {current.status === 'offline' && <p className={`mt-3 ${muted}`}>The local media API did not respond. Check port 5174.</p>}
    {current.status === 'missing' && (target || !source) && <p className={`mt-3 ${muted}`}>
      {target ? 'No audio found for this target through the app lookup.' : 'No pronunciation target or stored clip for this lesson.'}
    </p>}
    {source && <>
      <label className="mt-3 block text-sm font-medium">Source
        <select className={`${input} mt-1`} value={source.url} onChange={e => { setPicked(e.target.value); setFailed('') }}>
          {sources.map(s => <option key={s.url} value={s.url}>{s.label}</option>)}
        </select>
      </label>
      <audio key={source.url} controls preload="metadata" aria-label="Play selected Hebrew audio" src={source.url}
        className="mt-3 block w-full" onError={() => setFailed(source.url)} />
      {failed === source.url && <p className="mt-2 text-sm text-red-700 dark:text-red-300" role="alert">The selected clip could not be played.</p>}
    </>}
    <ReviewSelect label="Audio" value={verdict} onChange={onReview} />
  </section>
}

function ImagePanel({ item, props, visual, verdict, onReview }) {
  const [failed, setFailed] = useState(false)
  const state = useAsset(signal => !item.word ? Promise.resolve(null) : findHebrewCardImage(item.word,
    word => lookup(`/api/v1/hebrew/image/${encodeURIComponent(word)}`, signal)), item.id)
  const image = safeAsset(state.asset?.image_url) ? state.asset : null
  return <section className={panel} aria-labelledby="image-label">
    <h2 id="image-label" className="text-lg font-semibold">Picture or diagram</h2>
    {visual && <>
      <p className={`mt-2 ${muted}`}>Built-in flashcard illustration (what learners see)</p>
      <HebrewCardVisual {...props} image={null} allowLookup={false} />
    </>}
    {state.status === 'loading' && !image && <p className={`mt-3 ${muted}`} role="status">Checking the image catalog…</p>}
    {state.status === 'offline' && !image && <p className={`mt-3 ${muted}`} role="status">The local image API did not respond. Check port 5174.</p>}
    {state.status !== 'loading' && state.status !== 'offline' && !image && !visual && <p className={`mt-3 ${muted}`} role="status">{
      state.asset ? 'There is a catalog entry, but the image is not stored locally.' : 'No picture or diagram found for this lesson.'
    }</p>}
    {state.status !== 'loading' && !image && visual && <p className={`mt-3 ${muted}`}>No catalog photo for this entry — for abstract words the diagram above is the intended visual; flag it if the caption misses the gloss sense.</p>}
    {image && <>
      <p className={`mt-2 ${muted}`}>Catalog candidate (not shown to learners until reviewed) · {image.source || 'source not labeled'}</p>
      <figure aria-label="Word picture" className="my-3 overflow-hidden rounded-lg border border-teal-200 bg-teal-50 dark:border-teal-900 dark:bg-teal-950/50">
        <img src={image.image_url} alt={`Catalog illustration for ${item.gloss || item.word}`} loading="lazy" decoding="async"
          className="h-32 w-full object-contain sm:h-40" onError={() => setFailed(true)} />
        {image.attribution && <figcaption className="border-t border-teal-200 px-3 py-2 text-center text-xs leading-relaxed dark:border-teal-900">{image.attribution}</figcaption>}
      </figure>
      {!failed && <a className="text-sm font-medium text-teal-700 underline dark:text-teal-300"
        href={image.image_url} target="_blank" rel="noreferrer">Open full-size image</a>}
    </>}
    {failed && <p className="mt-2 text-sm text-red-700 dark:text-red-300" role="alert">The catalog image is listed but could not be loaded.</p>}
    <ReviewSelect label="Image" value={verdict} onChange={onReview} />
  </section>
}

function Lesson({ item, review, onChange }) {
  const props = { word: item.word, gloss: item.gloss, nodeId: item.id, root: item.root, derivedWords: item.derivedWords }
  const visual = getHebrewVisual(props)
  return <article className="min-w-0 space-y-4">
    <header className={panel}>
      <div className="font-mono text-xs uppercase tracking-wide text-teal-700 dark:text-teal-300">{item.category} · Level {item.level}</div>
      <h2 className="mt-1 text-xl font-semibold sm:text-2xl" dir="auto">{item.title}</h2>
      {item.word && <p lang="he" dir="rtl" className="mt-3 text-left text-4xl">{item.word}</p>}
      {(item.gloss || item.transliteration) && <p className={`mt-2 ${muted}`}>{[item.gloss, item.transliteration].filter(Boolean).join(' · ')}</p>}
      {item.variantWords?.length > 1 && <p className={`mt-2 ${muted}`}>Same sense, one verdict — also covers: {item.variantWords.filter(word => word !== item.word).join(', ')}</p>}
      {item.respelling && <p className="mt-1 text-sm text-teal-800 dark:text-teal-300">Pronunciation guide: [{item.respelling}]</p>}
      {item.mouthHint && <p className={muted}>{item.mouthHint}</p>}
      {item.description && <p className={`mt-3 ${muted}`}>{item.description}</p>}
    </header>
    <div className="grid items-start gap-4 lg:grid-cols-2">
      <AudioPanel item={item} visual={visual} verdict={review.audio} onReview={audio => onChange({ audio })} />
      <ImagePanel item={item} props={props} visual={visual} verdict={review.image} onReview={image => onChange({ image })} />
    </div>
    {(item.verseHebrew || item.verseEnglish) && <details className={panel}>
      <summary className="cursor-pointer text-sm font-medium">Verse context {item.verse && `· ${item.verse}`}</summary>
      {item.verseHebrew && <p lang="he" dir="rtl" className="mt-2 text-xl leading-relaxed">{item.verseHebrew}</p>}
      {item.verseEnglish && <p className={`mt-2 ${muted}`}>{item.verseEnglish}</p>}
    </details>}
    <label className={`${panel} block text-sm font-medium`}>Quality notes
      <textarea className={`${input} mt-2 resize-y`} rows="3" value={review.note || ''}
        onChange={e => onChange({ note: e.target.value })} placeholder="Example: Audio cuts off the final consonant; picture shows the wrong sense." />
    </label>
  </article>
}

function Audit({ lessons }) {
  const [reviews, setReviews] = useState(() => fromStorage(storageKey, {}))
  const [itemId, setItemId] = useState(() => new URLSearchParams(location.search).get('lesson') || fromStorage(`${storageKey}-last`, ''))
  const [category, setCategory] = useState('')
  const [status, setStatus] = useState('')
  const [query, setQuery] = useState('')
  const [storageError, setStorageError] = useState(false)
  const categories = useMemo(() => [...new Set(lessons.map(item => item.category))].sort(), [lessons])
  const keyForSearch = value => imageHeadword(value).toLowerCase()
  const rows = lessons.filter(item => {
    const { audio, image } = reviews[item.id] || {}
    return (!category || item.category === category) && (status !== 'fix' || audio === 'fix' || image === 'fix') &&
      (status !== 'pending' || !audio || !image) &&
      (!query.trim() || keyForSearch([item.title, item.word, ...(item.variantWords || []), ...(item.variantIds || []), item.root, item.gloss, item.transliteration, item.id].join(' ')).includes(keyForSearch(query)))
  })
  const index = Math.max(0, rows.findIndex(item => item.id === itemId))
  const item = rows[index]
  const review = reviews[item?.id] || {}
  const reviewed = lessons.filter(({ id }) => reviews[id]?.audio && reviews[id]?.image).length
  const flagged = lessons.filter(({ id }) => reviews[id]?.audio === 'fix' || reviews[id]?.image === 'fix').length
  function move(offset) {
    const next = rows[index + offset]
    if (next) setItemId(next.id)
  }
  useEffect(() => {
    if (!item) return
    try { localStorage.setItem(`${storageKey}-last`, JSON.stringify(item.id)) } catch { /* in-memory selection still works */ }
    const url = new URL(location.href)
    url.searchParams.set('lesson', item.id)
    history.replaceState(null, '', url)
  }, [item?.id])
  useEffect(() => {
    function onKeyDown(event) {
      if (event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey ||
          event.target instanceof Element && event.target.closest('input, textarea, select, audio, [contenteditable]')) return
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
      event.preventDefault()
      move(event.key === 'ArrowLeft' ? -1 : 1)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  })
  function updateReview(change) {
    const record = { ...review, ...change }
    const next = { ...reviews }
    if (record.audio || record.image || record.note?.trim()) next[item.id] = { ...record, updatedAt: new Date().toISOString() }
    else delete next[item.id]
    setReviews(next)
    try { localStorage.setItem(storageKey, JSON.stringify(next)); setStorageError(false) } catch { setStorageError(true) }
  }
  function exportReviews() {
    const records = lessons.filter(({ id }) => reviews[id]).map(({ id, title, category, variantIds }) => ({ id, title, category, variantIds, ...reviews[id] }))
    const url = URL.createObjectURL(new Blob([JSON.stringify({ version: 1, records }, null, 2)], { type: 'application/json' }))
    const link = document.createElement('a')
    link.href = url
    link.download = `hebrew-media-review-${new Date().toISOString().slice(0, 10)}.json`
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  return <>
    <header className="mb-6 flex flex-wrap items-end justify-between gap-4 border-b border-neutral-200 pb-4 dark:border-neutral-800">
      <div>
        <p className="text-xs font-semibold uppercase tracking-widest text-teal-700 dark:text-teal-300">Local · no study progress</p>
        <h1 className="mt-1 text-3xl font-semibold tracking-tight">Hebrew Media Review</h1>
        <p className={`mt-1 ${muted}`}>{lessons.length} lessons · {reviewed} fully reviewed · {flagged} need fixes</p>
      </div>
      <button className={button} onClick={exportReviews} disabled={!Object.keys(reviews).length}>Export review notes</button>
    </header>
    <main className="grid items-start gap-4 md:grid-cols-[minmax(14rem,18rem)_minmax(0,1fr)]">
      <aside className={`${panel} space-y-3 md:sticky md:top-4`} aria-label="Choose material">
        <label className="block text-sm font-medium">Search lessons
          <input className={`${input} mt-1`} type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder="Hebrew, English, or lesson ID" />
        </label>
        <label className="block text-sm font-medium">Category
          <select className={`${input} mt-1`} value={category} onChange={e => setCategory(e.target.value)}>
            <option value="">All categories</option>
            {categories.map(cat => <option key={cat} value={cat}>{cat}</option>)}
          </select>
        </label>
        <label className="block text-sm font-medium">Review status
          <select className={`${input} mt-1`} value={status} onChange={e => setStatus(e.target.value)}>
            <option value="">All items</option><option value="pending">Not fully reviewed</option><option value="fix">Needs fix</option>
          </select>
        </label>
        <label className="block text-sm font-medium">Jump to lesson
          <select className={`${input} mt-1`} value={item?.id || ''} onChange={e => setItemId(e.target.value)} disabled={!item}>
            {!item && <option value="">No matches</option>}
            {rows.map(({ id, title }) => <option value={id} key={id}>{title}</option>)}
          </select>
        </label>
        <div className="flex items-center justify-between gap-2" aria-label="Browse results">
          <button className={button} disabled={index === 0 || !item} onClick={() => move(-1)}>← Previous</button>
          <span className="shrink-0 text-xs tabular-nums" aria-live="polite">{item ? index + 1 : 0} / {rows.length}</span>
          <button className={button} disabled={index + 1 >= rows.length} onClick={() => move(1)}>Next →</button>
        </div>
        <p className={muted}>Use ← / → to browse. Verdicts and notes stay in this browser.</p>
        {storageError && <p role="alert" className="text-sm text-red-700 dark:text-red-300">Browser storage is unavailable. Export before closing.</p>}
      </aside>
      {item ? <Lesson key={item.id} item={item} review={review} onChange={updateReview} /> : <p className={panel}>No lessons match these filters.</p>}
    </main>
  </>
}

function App() {
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  useEffect(() => {
    fetch('/audit/inventory.json', { credentials: 'omit' }).then(async res => {
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Could not load the inventory.')
      setData(data.lessons)
    }).catch(e => setError(e.message))
  }, [])
  return <div className="min-h-dvh bg-neutral-50 px-4 py-5 text-neutral-900 dark:bg-neutral-950 dark:text-neutral-100 sm:px-6">
    <div className="mx-auto max-w-7xl">
      {error ? <p className={panel} role="alert">{error}</p> : data ? <Audit lessons={data} /> : <p role="status">Loading the local Hebrew inventory…</p>}
    </div>
  </div>
}
document.documentElement.classList.toggle('dark', matchMedia('(prefers-color-scheme: dark)').matches)
createRoot(document.getElementById('root')).render(<App />)
