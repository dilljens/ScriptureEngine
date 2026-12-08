/**
 * Two-layer tab system: Workspaces (top) → Tabs (bottom)
 * Persisted in localStorage.
 *
 * Structure:
 *   workspaces: [{ id, name, tabs: [{ id, book, chapter, label }] }]
 *   activeWorkspace: id
 *   activeTab: id
 */

import React, { createContext, useContext, useReducer, useEffect, useCallback } from 'react'

const STORAGE_KEY = 'scripture_tabs'
let nextId = 100

function genId() {
  return `tab_${nextId++}_${Date.now()}`
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw)
      if (parsed.workspaces?.length > 0) return parsed
    }
  } catch {}
  // Default: one workspace with Isaiah 6
  return {
    workspaces: [{
      id: genId(),
      name: 'My Study',
      tabs: [{
        id: genId(),
        book: 'isa',
        chapter: 6,
        label: 'Isaiah 6',
        view: 'chapter',
        viewRef: null,
        highlights: [],
        companion: null,
      }],
    }],
    activeWorkspace: null,
    activeTab: null,
  }
}

function saveState(state) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      workspaces: state.workspaces,
      activeWorkspace: state.activeWorkspace,
      activeTab: state.activeTab,
      recentTabIds: state.recentTabIds,
    }))
  } catch {}
}

const READING_VIEWS = new Set(['chapter', 'book', 'work', 'library'])

function recentTab(tabs, recentIds = []) {
  return recentIds.map(id => tabs.find(tab => tab.id === id)).find(Boolean) || tabs[0]
}

function reducer(state, action) {
  const next = reduceTabs(state, action)
  if (next === state) return state
  const openIds = new Set(next.workspaces.flatMap(w => w.tabs.map(t => t.id)))
  next.recentTabIds = [...new Set([next.activeTab, ...(next.recentTabIds || [])])].filter(id => openIds.has(id))
  saveState(next)
  return next
}

function updateWorkspace(state, id, update) {
  return { ...state, workspaces: state.workspaces.map(w => w.id === id ? update(w) : w) }
}

function updateTabInWorkspace(state, id, update) {
  return updateWorkspace(state, state.activeWorkspace, w => ({
    ...w, tabs: w.tabs.map(t => t.id === id ? update(t) : t),
  }))
}

function reduceTabs(state, action) {
  switch (action.type) {
    case 'INIT': {
      const loaded = loadState()
      // Migrate legacy tabs (add view/viewRef defaults)
      for (const w of loaded.workspaces) {
        for (const t of w.tabs) {
          if (!t.view) t.view = 'chapter'
          if (!t.viewRef) t.viewRef = null
          if (!t.highlights) t.highlights = []
          if (!t.companion) t.companion = null
          // Dashboard is home: never boot straight into a persisted Hebrew
          // lesson — the last session's viewRef would auto-open it even
          // though the user exited. Lesson progress itself is server-side
          // and unaffected; resume is one tap from the curriculum list.
          if (t.view === 'hebrew' && t.viewRef) {
            t.viewRef = null
            t.label = 'Hebrew'
          }
        }
      }
      if (!loaded.workspaces.find(w => w.id === loaded.activeWorkspace)) {
        loaded.activeWorkspace = loaded.workspaces[0]?.id || null
      }
      const ws = loaded.workspaces.find(w => w.id === loaded.activeWorkspace)
      if (ws && !ws.tabs.find(t => t.id === loaded.activeTab)) {
        loaded.activeTab = ws.tabs[0]?.id || null
      }
      return loaded
    }

    case 'NEW_WORKSPACE': {
      const workspace = { id: genId(), name: action.name || 'New Workspace', tabs: [] }
      return { ...state, workspaces: [...state.workspaces, workspace], activeWorkspace: workspace.id, activeTab: null }
    }

    case 'RENAME_WORKSPACE':
      return updateWorkspace(state, action.id, w => ({ ...w, name: action.name }))

    case 'DELETE_WORKSPACE': {
      const workspaces = state.workspaces.filter(w => w.id !== action.id)
      if (state.activeWorkspace !== action.id) return { ...state, workspaces }
      const ws = workspaces[0]
      return {
        ...state, workspaces, activeWorkspace: ws?.id || null,
        activeTab: recentTab(ws?.tabs || [], state.recentTabIds)?.id || null,
      }
    }

    case 'SELECT_WORKSPACE': {
      const ws = state.workspaces.find(w => w.id === action.id)
      if (!ws || ws.id === state.activeWorkspace) return state
      return { ...state, activeWorkspace: ws.id, activeTab: recentTab(ws.tabs, state.recentTabIds)?.id || null }
    }

    case 'NEW_TAB': {
      const ws = state.workspaces.find(w => w.id === state.activeWorkspace)
      if (!ws) return state
      // Enforce singleton opens here too: two rapid opens may see stale state.
      const singletons = ['hebrew', 'learn', 'scroll', 'chat', 'memorize', 'tiles']
      const existing = singletons.includes(action.view) && ws.tabs.find(t =>
        t.view === action.view && (t.viewRef || null) === (action.viewRef || null))
      if (existing) return { ...state, activeTab: existing.id }
      const tab = {
        id: genId(),
        book: action.book || 'isa',
        chapter: action.chapter || 1,
        label: action.label || `${action.book || 'isa'} ${action.chapter || 1}`,
        view: action.view || 'chapter',
        viewRef: action.viewRef || null,
        highlights: action.highlights || [],
        companion: null,
      }
      return { ...updateWorkspace(state, ws.id, w => ({ ...w, tabs: [...w.tabs, tab] })), activeTab: tab.id }
    }

    case 'CLOSE_TAB': {
      const ws = state.workspaces.find(w => w.tabs.some(t => t.id === action.id))
      if (!ws) return state
      const tabs = ws.tabs.filter(t => t.id !== action.id)
      return {
        ...updateWorkspace(state, ws.id, w => ({ ...w, tabs })),
        activeTab: state.activeTab === action.id ? recentTab(tabs, state.recentTabIds)?.id || null : state.activeTab,
      }
    }

    case 'MOVE_TAB': {
      const from = state.workspaces.find(w => w.id === action.fromWorkspaceId)
      const to = state.workspaces.find(w => w.id === action.toWorkspaceId)
      const tab = from?.tabs.find(t => t.id === action.tabId)
      if (!tab || !to || from.id === to.id) return state
      const next = updateWorkspace(state, from.id, w => ({ ...w, tabs: w.tabs.filter(t => t.id !== tab.id) }))
      return {
        ...updateWorkspace(next, to.id, w => ({ ...w, tabs: [...w.tabs, tab] })),
        activeWorkspace: state.activeTab === tab.id ? to.id : state.activeWorkspace,
      }
    }

    case 'SELECT_TAB': {
      const ws = state.workspaces.find(w => w.tabs.some(t => t.id === action.id))
      return ws ? { ...state, activeWorkspace: ws.id, activeTab: action.id } : state
    }

    case 'UPDATE_TAB':
      return updateTabInWorkspace(state, action.id, tab => {
        const { updates } = action
        const moved = ['view', 'viewRef', 'book', 'chapter'].some(k => k in updates && updates[k] !== tab[k])
        const leftLibrary = 'view' in updates && tab.view === 'library' && updates.view !== 'library'
        return { ...tab, ...(moved ? { returnTo: null } : {}), ...(leftLibrary ? { collection: null, studyWeek: null } : {}), ...updates }
      })

    case 'SPLIT_VIEW':
      return updateTabInWorkspace(state, action.tabId, t => ({ ...t, companion: action.companionId || null }))

    default:
      return state
  }
}

const TabCtx = createContext()

export function TabProvider({ children }) {
  const [state, dispatch] = useReducer(reducer, null)

  // Load initial state
  useEffect(() => {
    if (!state) {
      dispatch({ type: 'INIT' })
    }
  }, [state])

  // Convenience actions
  const actions = {
    newWorkspace: useCallback(name => dispatch({ type: 'NEW_WORKSPACE', name }), []),
    renameWorkspace: useCallback((id, name) => dispatch({ type: 'RENAME_WORKSPACE', id, name }), []),
    deleteWorkspace: useCallback(id => dispatch({ type: 'DELETE_WORKSPACE', id }), []),
    selectWorkspace: useCallback(id => dispatch({ type: 'SELECT_WORKSPACE', id }), []),

    openTab: useCallback((book, chapter, opts = {}) => {
      dispatch({
        type: 'NEW_TAB',
        book,
        chapter,
        label: opts.label || `${book}.${chapter}`,
        view: opts.view || 'chapter',
        viewRef: opts.viewRef || null,
        highlights: opts.highlights || [],
      })
    }, []),

    closeTab: useCallback(id => dispatch({ type: 'CLOSE_TAB', id }), []),
    moveTab: useCallback((tabId, fromWorkspaceId, toWorkspaceId) =>
      dispatch({ type: 'MOVE_TAB', tabId, fromWorkspaceId, toWorkspaceId }), []),
    selectTab: useCallback(id => dispatch({ type: 'SELECT_TAB', id }), []),

    updateTab: useCallback((id, updates) => dispatch({ type: 'UPDATE_TAB', id, updates }), []),
    splitView: useCallback((tabId, companionId) =>
      dispatch({ type: 'SPLIT_VIEW', tabId, companionId }), []),

    // Navigate within the CURRENT tab (updates in place, no new tab)
    navigateTo: useCallback((tabId, updates) => {
      dispatch({ type: 'UPDATE_TAB', id: tabId, updates })
    }, []),

    // Convenience: navigate to chapter view
    goToChapter: useCallback((tabId, book, chapter, label, highlights = []) => {
      dispatch({ type: 'UPDATE_TAB', id: tabId, updates: {
        book, chapter, view: 'chapter', viewRef: null,
        highlights: Array.isArray(highlights) ? highlights : [],
        label: label || `${book} ${chapter}`,
      }})
    }, []),

    // Navigate to a specific verse: opens the chapter and highlights/scrolls
    // to the verse. Verse is optional — chapter-only navigation when omitted.
    goToVerse: useCallback((tabId, book, chapter, verse, label) => {
      dispatch({ type: 'UPDATE_TAB', id: tabId, updates: {
        book, chapter, view: 'chapter', viewRef: null,
        highlights: verse ? [verse] : [],
        label: label || `${book} ${chapter}${verse ? `:${verse}` : ''}`,
      }})
    }, []),

    // Convenience: navigate to book view (shows chapter list)
    goToBook: useCallback((tabId, bookId, bookLabel) => {
      dispatch({ type: 'UPDATE_TAB', id: tabId, updates: {
        book: bookId, chapter: 1, view: 'book', viewRef: bookId,
        label: bookLabel || bookId,
      }})
    }, []),

    // Convenience: navigate to work view (shows book list)
  goToWork: useCallback((tabId, workId, workLabel, firstBookId) => {
    dispatch({ type: 'UPDATE_TAB', id: tabId, updates: {
        book: firstBookId || 'gen', chapter: 1, view: 'work', viewRef: workId,
        label: workLabel || workId,
    }})
  }, []),

    // Open verses from chat results as a new tab with highlights
    openVersesAsTab: useCallback((book, chapter, verses) => {
      dispatch({
        type: 'NEW_TAB',
        book,
        chapter,
        label: `${book}.${chapter} — ${verses.length} highlighted verses`,
        highlights: verses,
      })
    }, []),

    // Open (or focus) a memorize tab — creates view: 'memorize'
    openWikiTab: useCallback((entityId, label) => {
      const ws = state?.workspaces.find(w => w.id === state?.activeWorkspace)
      const existing = ws?.tabs.find(t => t.view === 'wiki')
      if (existing) {
        dispatch({ type: 'SELECT_TAB', id: existing.id })
        if (entityId) {
          dispatch({ type: 'UPDATE_TAB', id: existing.id, updates: { viewRef: entityId, label: label || `📖 Wiki: ${entityId}` } })
        }
      } else {
        dispatch({
          type: 'NEW_TAB',
          book: 'gen',
          chapter: 1,
          label: label || (entityId ? `📖 Wiki: ${entityId}` : '📖 Wiki'),
          view: 'wiki',
          viewRef: entityId || null,
        })
      }
    }, [state]),

    openMemorizeTab: useCallback((label) => {
      const ws = state?.workspaces.find(w => w.id === state?.activeWorkspace)
      const existing = ws?.tabs.find(t => t.view === 'memorize')
      if (existing) {
        dispatch({ type: 'SELECT_TAB', id: existing.id })
      } else {
        dispatch({
          type: 'NEW_TAB',
          book: 'gen',
          chapter: 1,
          label: label || '🧠 Memorize',
          view: 'memorize',
        })
      }
    }, [state]),

    // Open (or focus) a chat tab — creates view: 'chat'
    openChatTab: useCallback((label) => {
      // Check if a chat tab already exists in the active workspace
      const ws = state?.workspaces.find(w => w.id === state?.activeWorkspace)
      const existing = ws?.tabs.find(t => t.view === 'chat')
      if (existing) {
        dispatch({ type: 'SELECT_TAB', id: existing.id })
      } else {
        dispatch({
          type: 'NEW_TAB',
          book: 'gen',
          chapter: 1,
          label: label || '💬 Chat',
          view: 'chat',
        })
      }
    }, [state]),

    openHebrewTab: useCallback((lessonId, label) => {
      const ws = state?.workspaces.find(w => w.id === state?.activeWorkspace)
      const existing = ws?.tabs.find(t => t.view === 'hebrew')
      if (existing) {
        // Dashboard is home: entering Hebrew without a lesson target drops
        // any stale lesson viewRef (persisted from the last session or left
        // over mid-study) instead of auto-opening it. Explicit lesson opens
        // still set the viewRef below.
        if (lessonId) {
          dispatch({ type: 'UPDATE_TAB', id: existing.id, updates: { viewRef: lessonId, label: label || `Hebrew: ${lessonId}` } })
        } else {
          dispatch({ type: 'UPDATE_TAB', id: existing.id, updates: { viewRef: null, label: 'Hebrew' } })
        }
        dispatch({ type: 'SELECT_TAB', id: existing.id })
      } else {
        dispatch({
          type: 'NEW_TAB',
          book: 'gen',
          chapter: 1,
          label: label || (lessonId ? `Hebrew: ${lessonId}` : 'Hebrew'),
          view: 'hebrew',
          viewRef: lessonId || null,
        })
      }
    }, [state]),

    // Open (or focus) a history tab — conversation history as a tab, not an overlay
    openHistoryTab: useCallback(() => {
      const ws = state?.workspaces.find(w => w.id === state?.activeWorkspace)
      const existing = ws?.tabs.find(t => t.view === 'history')
      if (existing) {
        dispatch({ type: 'SELECT_TAB', id: existing.id })
      } else {
        dispatch({
          type: 'NEW_TAB',
          book: 'gen',
          chapter: 1,
          label: '🕐 History',
          view: 'history',
        })
      }
    }, [state]),

    openKnowledgeTab: useCallback((label) => {
      const ws = state?.workspaces.find(w => w.id === state?.activeWorkspace)
      const existing = ws?.tabs.find(t => t.view === 'learn')
      if (existing) {
        dispatch({ type: 'SELECT_TAB', id: existing.id })
      } else {
        dispatch({
          type: 'NEW_TAB',
          book: 'gen',
          chapter: 1,
          label: label || '📚 Learn',
          view: 'learn',
        })
      }
    }, [state]),

    openLearnTab: useCallback((label) => {
      const ws = state?.workspaces.find(w => w.id === state?.activeWorkspace)
      const existing = ws?.tabs.find(t => t.view === 'learn')
      if (existing) {
        dispatch({ type: 'SELECT_TAB', id: existing.id })
      } else {
        dispatch({
          type: 'NEW_TAB',
          book: 'gen',
          chapter: 1,
          label: label || '📚 Learn',
          view: 'learn',
        })
      }
    }, [state]),

    openScrollTab: useCallback((label) => {
      const ws = state?.workspaces.find(w => w.id === state?.activeWorkspace)
      const existing = ws?.tabs.find(t => t.view === 'scroll')
      if (existing) {
        dispatch({ type: 'SELECT_TAB', id: existing.id })
      } else {
        dispatch({
          type: 'NEW_TAB',
          book: 'gen',
          chapter: 1,
          label: label || '📜 Scroll',
          view: 'scroll',
        })
      }
    }, [state]),

    openArticlesTab: useCallback((label) => {
      const ws = state?.workspaces.find(w => w.id === state?.activeWorkspace)
      const existing = ws?.tabs.find(t => t.view === 'articles')
      if (existing) {
        dispatch({ type: 'SELECT_TAB', id: existing.id })
      } else {
        dispatch({
          type: 'NEW_TAB',
          book: 'gen',
          chapter: 1,
          label: label || '📜 Essays',
          view: 'articles',
        })
      }
    }, [state]),

    openStudiesTab: useCallback((label) => {      const ws = state?.workspaces.find(w => w.id === state?.activeWorkspace)
      const existing = ws?.tabs.find(t => t.view === 'studies')
      if (existing) {
        dispatch({ type: 'SELECT_TAB', id: existing.id })
      } else {
        dispatch({
          type: 'NEW_TAB',
          book: 'gen',
          chapter: 1,
          label: label || '📖 Studies',
          view: 'studies',
        })
      }
    }, [state]),

    openHubNoteTab: useCallback((hubId) => {
      const ws = state?.workspaces.find(w => w.id === state?.activeWorkspace)
      const existing = ws?.tabs.find(t => t.view === 'hubnote')
      if (existing) {
        dispatch({ type: 'SELECT_TAB', id: existing.id })
        if (hubId) {
          dispatch({ type: 'UPDATE_TAB', id: existing.id, updates: { viewRef: hubId, label: `Study: ${hubId}` } })
        }
      } else {
        dispatch({
          type: 'NEW_TAB',
          book: 'gen',
          chapter: 1,
          label: hubId ? `Study: ${hubId}` : 'Study Paths',
          view: 'hubnote',
          viewRef: hubId || null,
        })
      }
    }, [state]),
  }

  const currentWorkspace = state
    ? state.workspaces.find(w => w.id === state.activeWorkspace) || state.workspaces[0]
    : null
  const currentTab = currentWorkspace
    ? currentWorkspace.tabs.find(t => t.id === state.activeTab) || currentWorkspace.tabs[0]
    : null

  const recentReadingTab = recentTab(currentWorkspace?.tabs.filter(t => READING_VIEWS.has(t.view)) || [], state?.recentTabIds)

  // Current view level — reading + essays + studies + solo views all ladder to tiles
  const viewLevel = currentTab?.view || 'chapter'
  const viewUp = viewLevel === 'chapter' ? 'book' : viewLevel === 'book' ? 'work' : viewLevel === 'work' ? 'library' : viewLevel === 'library' ? 'tiles' : viewLevel === 'wiki' ? 'articles' : viewLevel === 'articles' ? 'tiles' : viewLevel === 'study' ? 'studies' : viewLevel === 'studies' ? 'tiles' : (viewLevel === 'hebrew' && currentTab?.viewRef) ? 'hebrew' : ['hebrew', 'learn', 'scroll', 'memorize', 'chat', 'hubnote', 'shared', 'passage-study', 'history'].includes(viewLevel) ? 'tiles' : null
  const isLibraryView = viewLevel === 'library'

  // Is the current view a chapter (showing verses)?
  const isChapterView = viewLevel === 'chapter'

  return (
    <TabCtx.Provider value={{
      workspaces: state?.workspaces || [],
      activeWorkspace: state?.activeWorkspace || null,
      activeTab: state?.activeTab || null,
      currentWorkspace,
      currentTab,
      recentReadingTab,
      viewLevel,
      viewRef: currentTab?.viewRef || null,
      viewUp,
      isChapterView,
      isLibraryView,
      ...actions,
    }}>
      {children}
    </TabCtx.Provider>
  )
}

export function useTabs() {
  const ctx = useContext(TabCtx)
  if (!ctx) throw new Error('useTabs must be used within TabProvider')
  return ctx
}
