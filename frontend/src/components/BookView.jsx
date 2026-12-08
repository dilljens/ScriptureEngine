import React, { useState, useEffect, useRef } from 'react'
import { useTabs } from '../tabContext'
import { revealGridItem } from '../lib/reveal-grid-item'

const CHAPTER_COUNTS = {
  gen:50, exo:40, lev:27, num:36, deu:34, josh:24, judg:21, ruth:4,
  '1sam':31, '2sam':24, '1kgs':22, '2kgs':25, '1chr':29, '2chr':36,
  ezra:10, neh:13, esth:10, job:42, psa:150, prov:31, eccl:12, song:8,
  isa:66, jer:52, lam:5, ezek:48, dan:12, hos:14, joel:3, amos:9,
  obad:1, jonah:4, mic:7, nah:3, hab:3, zeph:3, hag:2, zech:14, mal:4,
  matt:28, mark:16, luke:24, john:21, acts:28, rom:16, '1cor':16,
  '2cor':13, gal:6, eph:6, phil:4, col:4, '1thes':5, '2thes':3,
  '1tim':6, '2tim':4, titus:3, philem:1, heb:13, james:5, '1pet':5,
  '2pet':3, '1john':5, '2john':1, '3john':1, jude:1, rev:22,
  '1ne':22, '2ne':33, jacob:7, enos:1, jarom:1, omni:1, wom:1,
  mosiah:29, alma:63, hel:16, '3ne':30, '4ne':1, morm:9, ether:15, moro:10,
  moses:8, abraham:5, jsm:1, jsh:1, aoff:1,
  // DSS
  '1QS':1, '1QSa':1, '1QSb':1, '1QM':1, '1QHa':1,
  '1QpHab':1, '11Q13':1, '11Q19':1, '11Q20':1, 'CD':1,
  '4Q400':20, '4Q401':1, '4Q402':1, '4Q403':1, '4Q404':1,
  '4Q405':1, '4Q406':1, '4Q407':1,
  '4Q174':1, '4Q246':1, '4Q521':1,
  '4Q266':1, '4Q267':1, '4Q268':1, '4Q269':1, '4Q270':1,
  '4Q271':1, '4Q272':1, '4Q273':1,
  '4Q394':1, '4Q395':1, '4Q396':1, '4Q397':1, '4Q398':1, '4Q399':1,
  '1Qisaa':1, '1Q20':1, bookgiants:1, visamram:1, tkohath:2,
  // Pseudepigrapha
  '1en':108, '2en':68, '3bar':17, '4bar':9,
  '1adae':79, '2adae':22, apabr:32, apelj:5,
  apsed:1, apjosh:24, ascis:11, asmos:12,
  azar:1, balin:2, jasher:91, jub:50,
  nathan:3, '5psdav':5, gad:23, grkest:16,
  rechab:22, janjam:1, josasen:29, ladjac:8,
  livprop:23, odessol:42, psssol:18,
  tabr:20, tisaac:13, tjacob:13, tjob:12,
  tsol:1, ahikar:7,
  treub:2, tsimeon:3, tlevi:5, tjudah:4,
  tdan:2, tnaph:2, tgad:2, tasher:1,
  tiss:2, tzeb:2, tjos:2, tbenj:2,
  // Expanded Canon
  '1her':4, '2her':12, '3her':9, apet:17, barn:21, gnic:23,
}

function getMaxChapter(bookId) {
  if (bookId?.startsWith('dc')) return 1
  return CHAPTER_COUNTS[bookId] || 1
}

export default function BookView({ bookId }) {
  const { goToChapter, currentTab } = useTabs()
  const [search, setSearch] = useState('')
  const inputRef = useRef(null)
  const returnChapter = currentTab?.returnTo
  let bookInfo = null

  // NOTE: no autofocus here on purpose. Stealing focus on mount eats the
  // next keyboard zoom (the app ignores arrows from inside inputs so typing
  // is never hijacked) — users arrive here via ArrowUp and expect another
  // ArrowUp to keep zooming. Digits route to the filter via the handler
  // below, and the box is one click away.

  // Also route any number key to the input when not focused
  useEffect(() => {
    const handler = (e) => {
      if (e.target === inputRef.current) return
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return
      if (e.key >= '0' && e.key <= '9') {
        e.preventDefault()
        inputRef.current?.focus()
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [])

  if (window.__bookData?.works) {
    for (const w of window.__bookData.works) {
      bookInfo = w.books.find(b => b.id === bookId)
      if (bookInfo) break
    }
  }
  const maxCh = getMaxChapter(bookId)
  const chapters = Array.from({ length: maxCh }, (_, i) => i + 1)
  const filtered = search ? chapters.filter(ch => String(ch).startsWith(search)) : chapters

  const go = (s) => {
    const n = parseInt(s, 10)
    if (n >= 1 && n <= maxCh) { goToChapter(currentTab?.id, bookId, n); setSearch('') }
  }

  return (
    <div className="max-w-6xl mx-auto px-6 py-6">
      <div className="flex items-center gap-3 mb-4">
        <h2 className="text-lg font-semibold text-neutral-800 dark:text-neutral-200">{bookInfo?.title || bookId}</h2>
        <input ref={inputRef} type="text" value={search}
          onChange={e => setSearch(e.target.value.replace(/[^0-9]/g, ''))}
          onKeyDown={e => {
            if (e.key === 'Enter' && search) { go(search) }
            if (e.key === 'Escape') { setSearch(''); inputRef.current?.blur() }
            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown') {
              inputRef.current?.blur()
            }
          }}
          className="w-24 px-2 py-0.5 rounded border border-neutral-300 dark:border-neutral-600 text-sm bg-white dark:bg-neutral-800 text-neutral-800 dark:text-neutral-200 outline-none focus:border-blue-400 focus:ring-1 focus:ring-blue-400"
          placeholder="chapter #" />
      </div>
      {search && <p className="text-sm text-blue-600 dark:text-blue-400 mb-3">Jump to chapter: <strong>{search}</strong> <kbd className="text-[10px] font-mono bg-blue-100 dark:bg-blue-900/50 px-1 rounded ml-1">Enter</kbd></p>}
      <div className="grid grid-cols-6 sm:grid-cols-10 md:grid-cols-12 gap-1.5">
        {filtered.map(ch => <button key={ch} onClick={() => goToChapter(currentTab?.id, bookId, ch)}
          ref={ch === returnChapter ? revealGridItem : undefined} aria-current={ch === returnChapter ? 'location' : undefined}
          className={`min-h-10 scroll-my-24 px-1 rounded-md border text-sm font-mono text-center cursor-pointer ${ch === returnChapter ? 'bg-blue-100 dark:bg-blue-950 border-blue-500 text-blue-900 dark:text-blue-200 font-bold ring-1 ring-blue-500' : 'text-neutral-700 dark:text-neutral-300 bg-white dark:bg-neutral-800 border-neutral-200 dark:border-neutral-700 hover:bg-blue-50 dark:hover:bg-blue-900/20 hover:border-blue-300'}`}>{ch}</button>)}
      </div>
    </div>
  )
}
