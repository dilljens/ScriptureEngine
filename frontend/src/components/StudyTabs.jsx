import React, { useEffect, useRef } from 'react'
import { useTabs } from '../tabContext'
import { BookIcon, ChatIcon, GridIcon, LibraryIcon, MemorizeIcon, PlusIcon } from '../icons'

const types = {
  chapter: ['Reading', BookIcon], book: ['Reading', BookIcon], work: ['Reading', LibraryIcon], library: ['Library', LibraryIcon],
  chat: ['Chat', ChatIcon], hebrew: ['Hebrew'], scroll: ['Scroll', BookIcon], memorize: ['Memorize', MemorizeIcon],
  wiki: ['Wiki', LibraryIcon], articles: ['Essays', BookIcon], study: ['Study', BookIcon], studies: ['Studies', BookIcon],
  tiles: ['Subjects', GridIcon], history: ['History', ChatIcon], shared: ['Shared chat', ChatIcon],
}

function tabName(tab, titleForBook) {
  if (tab.view === 'book' || tab.view === 'chapter') {
    const title = titleForBook(tab.book)
    if (title !== tab.book) return tab.view === 'chapter' && !/^dc\d+$/.test(tab.book) ? `${title} ${tab.chapter}` : title
  }
  return (tab.label || '').replace(/^[^\p{L}\p{N}]+/u, '') || types[tab.view]?.[0] || 'Study'
}

function TabIcon({ view }) {
  const Icon = types[view]?.[1] || BookIcon
  return view === 'hebrew' ? <span aria-hidden="true" className="text-base leading-none">א</span>
    : <span aria-hidden="true" className="shrink-0"><Icon /></span>
}

export function OpenTabsButton({ onClick }) {
  const { currentWorkspace } = useTabs()
  return (
    <button type="button" onClick={onClick} aria-haspopup="dialog" aria-label="Switch tabs"
      className="flex h-9 items-center justify-center gap-1.5 rounded-lg px-2 text-sm font-semibold text-neutral-700 hover:bg-neutral-200 dark:text-neutral-200 dark:hover:bg-neutral-800 shrink-0 cursor-pointer">
      Tabs <span className="rounded-md bg-neutral-200/70 px-1.5 text-xs tabular-nums dark:bg-neutral-700">{currentWorkspace?.tabs.length || 0}</span>
    </button>
  )
}

export function StudyTabStrip({ onOpen, onAdd, titleForBook }) {
  const { workspaces, activeWorkspace, currentWorkspace, activeTab, selectWorkspace, selectTab, closeTab, newWorkspace } = useTabs()
  const rail = useRef(null)
  const active = useRef(null)
  const add = useRef(null)
  useEffect(() => {
    if (!active.current || !rail.current) return
    const item = active.current.getBoundingClientRect()
    const bounds = rail.current.getBoundingClientRect()
    if (item.right > bounds.right) rail.current.scrollLeft += item.right - bounds.right
    else if (item.left < bounds.left) rail.current.scrollLeft += item.left - bounds.left
  }, [activeTab])

  return (
    <nav aria-label="Study tabs" className="hidden sm:flex shrink-0 sticky top-9 z-30 items-center gap-2 border-b border-neutral-200 bg-neutral-50 dark:border-neutral-800 dark:bg-neutral-900 px-2 py-1">
      <div className="flex items-center gap-1 shrink-0 border-r border-neutral-200 dark:border-neutral-700 pr-2">
        <select aria-label="Study subject" value={activeWorkspace || ''} onChange={e => selectWorkspace(e.target.value)}
          className="max-w-36 h-9 rounded-md bg-transparent px-1 text-sm font-medium text-neutral-700 dark:text-neutral-300 cursor-pointer">
          {workspaces.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
        </select>
        <button type="button" title="New workspace" aria-label="New workspace" onClick={() => newWorkspace()}
          className="grid size-9 place-items-center rounded-lg hover:bg-neutral-200 dark:hover:bg-neutral-800 cursor-pointer"><PlusIcon /></button>
      </div>
      <div ref={rail} className="tab-scroll flex min-w-0 flex-1 gap-1 overflow-x-auto py-0.5">
        {currentWorkspace?.tabs.map(tab => {
          const isActive = tab.id === activeTab
          const name = tabName(tab, titleForBook)
          const close = (e) => {
            if (e.type === 'auxclick' && e.button !== 1) return
            e.preventDefault()
            if (e.currentTarget.parentElement.contains(document.activeElement)) {
              const next = e.currentTarget.parentElement.nextElementSibling || e.currentTarget.parentElement.previousElementSibling
              const target = next?.querySelector('button') || add.current
              target?.focus({ preventScroll: true })
            }
            closeTab(tab.id)
          }
          return (
            <div key={tab.id} ref={isActive ? active : undefined}
              className={`flex shrink-0 items-center rounded-lg border ${isActive ? 'border-blue-200 bg-blue-50 text-blue-950 dark:border-blue-800 dark:bg-blue-950 dark:text-blue-100' : 'border-transparent text-neutral-600 hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-neutral-800'}`}>
              <button type="button" title={name} onClick={() => selectTab(tab.id)} onAuxClick={close} aria-current={isActive ? 'page' : undefined}
                className="flex h-8 items-center gap-2 rounded-md pl-2.5 pr-1 text-sm cursor-pointer">
                <TabIcon view={tab.view} /><span className={`max-w-48 truncate ${isActive ? 'font-semibold' : ''}`}>{name}</span>
              </button>
              <button type="button" aria-label={`Close ${name} tab`} onClick={close}
                className="grid size-8 place-items-center rounded-md hover:bg-black/10 dark:hover:bg-white/10 cursor-pointer">×</button>
            </div>
          )
        })}
      </div>
      <button ref={add} type="button" onClick={onAdd} aria-label="New tab" aria-haspopup="dialog" title="New tab"
        className="grid size-9 shrink-0 place-items-center rounded-lg hover:bg-neutral-200 dark:hover:bg-neutral-800 cursor-pointer"><PlusIcon /></button>
      <OpenTabsButton onClick={onOpen} />
    </nav>
  )
}

export function StudyTabSwitcher({ mode, onClose, onReading, onChat, onSubjects, titleForBook }) {
  const { workspaces, activeWorkspace, currentWorkspace, activeTab, selectWorkspace, selectTab, closeTab, newWorkspace, openHebrewTab, openScrollTab, openMemorizeTab } = useTabs()
  const dialog = useRef(null)
  const newReading = useRef(null)
  useEffect(() => {
    const el = dialog.current
    if (!mode) { if (el.open) el.close(); return }
    if (!el.open) el.showModal()
    if (mode === 'new') newReading.current?.focus()
  }, [mode])

  const choose = action => { action(); onClose() }
  const shortcuts = [
    ['Reading', 'chapter', onReading], ['Chat', 'chat', onChat],
    ['Hebrew', 'hebrew', () => {
      const existing = currentWorkspace?.tabs.find(t => t.view === 'hebrew')
      if (existing) selectTab(existing.id)
      else openHebrewTab()
    }], ['Scroll', 'scroll', () => openScrollTab()], ['Memorize', 'memorize', () => openMemorizeTab()],
  ]

  return (
    <dialog ref={dialog} aria-labelledby="study-tabs-title" onClose={onClose}
      className="fixed inset-x-0 bottom-0 top-auto m-0 w-full max-w-none max-h-[85dvh] overflow-y-auto rounded-t-2xl border border-neutral-200 bg-white text-neutral-900 shadow-2xl backdrop:bg-neutral-950/50 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100 sm:inset-0 sm:m-auto sm:h-fit sm:w-[min(30rem,95vw)] sm:rounded-2xl">
      <div className="sticky top-0 z-10 flex items-center justify-between border-b border-neutral-200 bg-white px-4 py-2 dark:border-neutral-700 dark:bg-neutral-900">
        <h2 id="study-tabs-title" className="text-base font-semibold">{mode === 'new' ? 'New tab' : 'Study tabs'}</h2>
        <button type="button" onClick={onClose} aria-label="Dismiss tab switcher" className="grid size-11 place-items-center rounded-lg text-xl hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer">×</button>
      </div>
      <div className="px-4 pt-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
        <label className="flex items-center gap-3 text-sm font-medium">
          Subject
          <select value={activeWorkspace || ''} onChange={e => selectWorkspace(e.target.value)}
            className="min-h-11 min-w-0 flex-1 rounded-lg border border-neutral-200 bg-neutral-50 px-2 text-sm dark:border-neutral-700 dark:bg-neutral-800">
            {workspaces.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
          </select>
        </label>
        <h3 className="mt-4 mb-2 text-sm font-semibold">Open a tab</h3>
        <div className="flex flex-wrap gap-2">
          {shortcuts.map(([name, view, open], i) => (
            <button key={view} type="button" ref={i === 0 ? newReading : undefined} onClick={() => choose(open)}
              className="flex min-h-11 items-center gap-2 rounded-lg border border-neutral-200 px-2.5 text-sm font-medium hover:border-blue-300 hover:bg-blue-50 dark:border-neutral-700 dark:hover:bg-blue-950 cursor-pointer"><TabIcon view={view} />{name}</button>
          ))}
        </div>
        <h3 className="mt-5 mb-2 text-sm font-semibold">Open tabs</h3>
        {!currentWorkspace?.tabs.length && <p className="mb-2 rounded-lg bg-neutral-50 p-3 text-sm text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300">No tabs in this subject yet.</p>}
        <ul className="space-y-1.5">
          {currentWorkspace?.tabs.map(tab => {
            const isActive = tab.id === activeTab
            const name = tabName(tab, titleForBook)
            return (
              <li key={tab.id} className={`flex items-center gap-1 rounded-xl border ${isActive ? 'border-blue-200 bg-blue-50 dark:border-blue-800 dark:bg-blue-950' : 'border-neutral-200 dark:border-neutral-700'}`}>
                <button type="button" aria-current={isActive ? 'page' : undefined} onClick={() => choose(() => selectTab(tab.id))}
                  className="flex min-h-12 min-w-0 flex-1 items-center gap-3 rounded-lg px-3 text-left hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer">
                  <TabIcon view={tab.view} />
                  <span className="min-w-0 flex-1 py-1.5">
                    <span className="block truncate text-sm font-semibold">{name}</span>
                    <span className="block text-xs text-neutral-600 dark:text-neutral-300">{types[tab.view]?.[0] || 'Study'}</span>
                  </span>
                  {isActive && <span aria-hidden="true" className="text-xs font-medium text-blue-700 dark:text-blue-300">Current</span>}
                </button>
                <button type="button" aria-label={`Close ${name} tab`} onClick={e => {
                  const row = e.currentTarget.closest('li')
                  const target = (row.nextElementSibling || row.previousElementSibling)?.querySelector('button') || newReading.current
                  target?.focus()
                  closeTab(tab.id)
                }} className="grid size-11 shrink-0 place-items-center rounded-lg hover:bg-black/10 dark:hover:bg-white/10 cursor-pointer">×</button>
              </li>
            )
          })}
        </ul>
        <div className="mt-3 flex flex-wrap justify-between gap-x-4 border-t border-neutral-200 dark:border-neutral-700">
          <button type="button" onClick={() => newWorkspace()} className="min-h-11 text-sm font-medium text-blue-700 hover:underline dark:text-blue-300 cursor-pointer">New subject</button>
          {currentWorkspace && <button type="button" onClick={() => choose(onSubjects)} className="min-h-11 text-sm font-medium text-blue-700 hover:underline dark:text-blue-300 cursor-pointer">Manage subjects</button>}
        </div>
      </div>
    </dialog>
  )
}
