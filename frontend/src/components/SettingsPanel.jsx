import React, { useState, useEffect } from 'react'

const HOTKEY_LIST = [
  { action: 'search', label: 'Search scriptures' },
  { action: 'command', label: 'Command palette' },
  { action: 'chat', label: 'Chat panel' },
  { action: 'historyBack', label: 'History back' },
  { action: 'historyForward', label: 'History forward' },
  { action: 'darkMode', label: 'Toggle dark mode' },
  { action: 'fontUp', label: 'Increase font size' },
  { action: 'fontDown', label: 'Decrease font size' },
  { action: 'newTab', label: 'New tab' },
  { action: 'goUp', label: 'Up a level (chapter→book→work)' },
  { action: 'prevChapter', label: 'Previous chapter' },
  { action: 'nextChapter', label: 'Next chapter' },
  { action: 'toggleSynonymous', label: 'Toggle: Synonymous' },
  { action: 'toggleAntithetic', label: 'Toggle: Antithetic' },
  { action: 'toggleSynthetic', label: 'Toggle: Synthetic' },
  { action: 'toggleStaircase', label: 'Toggle: Staircase' },
  { action: 'toggleChiasmus', label: 'Toggle: Chiasmus' },
  { action: 'toggleFootnotes', label: 'Toggle: LDS Notes' },
  { action: 'toggleGematria', label: 'Toggle: Gematria' },
  { action: 'toggleLemma', label: 'Toggle: Lexicon' },
  { action: 'toggleTsk', label: 'Toggle: TSK cross-refs' },
  { action: 'toggleDirect', label: 'Toggle: Direct Quotes' },
  { action: 'toggleAllusion', label: 'Toggle: Allusions' },
  { action: 'toggleEcho', label: 'Toggle: Echoes' },
  { action: 'toggleTimes', label: 'Toggle: Times' },
  { action: 'togglePlaces', label: 'Toggle: Places' },
  { action: 'toggleIsaiah', label: 'Toggle: Isaiah patterns' },
  { action: 'structureModal', label: 'Isaiah structure' },
  { action: 'settingsPanel', label: 'Settings panel' },
]

export default function SettingsPanel({ onClose, hotkeys, getHotkey, setHotkey, resetHotkeys, DEFAULT_HOTKEYS, fontSize, setFontSize, darkMode, toggleDarkMode, showQuickAsk, onToggleQuickAsk, hebrewOnly, onToggleHebrewOnly, sessionToken, setSessionToken, syncStatus }) {
  const [editing, setEditing] = useState(null)
  const [tempKey, setTempKey] = useState('')
  const [recoveryKey, setRecoveryKey] = useState('')
  const [claimInput, setClaimInput] = useState('')
  const [syncMsg, setSyncMsg] = useState(null)
  const [generatedKey, setGeneratedKey] = useState('')

  // Key capture for rebinding
  useEffect(() => {
    if (!editing) return
    const handler = (e) => {
      e.preventDefault()
      e.stopPropagation()
      const parts = []
      if (e.ctrlKey || e.metaKey) parts.push(e.metaKey ? 'Cmd' : 'Ctrl')
      if (e.altKey) parts.push('Alt')
      if (e.shiftKey) parts.push('Shift')
      if (['Control', 'Alt', 'Shift', 'Meta'].includes(e.key)) return
      parts.push(e.key.length === 1 ? e.key.toUpperCase() : e.key)
      const combo = parts.join('+')
      setTempKey(combo)
      setEditing(null)
      setHotkey(editing, combo)
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [editing, setHotkey])

  return (
    <div role="dialog" aria-modal="true" aria-label="Settings" className="fixed inset-0 z-50 flex items-start justify-center pt-12 pb-8 bg-black/30 dark:bg-black/50" onClick={onClose}>
      <div className="bg-white dark:bg-neutral-800 rounded-xl shadow-2xl border border-neutral-200 dark:border-neutral-700 w-full max-w-lg mx-4 max-h-[calc(100dvh-7.5rem)] sm:max-h-[85vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-6 py-4 border-b border-neutral-200 dark:border-neutral-700">
          <h2 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">Settings</h2>
          <button onClick={onClose} aria-label="Close settings" className="grid size-10 place-items-center rounded-lg text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-700 cursor-pointer text-lg">&times;</button>
        </div>

        {/* Quick settings */}
        <div className="px-6 py-4 border-b border-neutral-100 dark:border-neutral-700 space-y-3">
          <h3 className="text-xs font-semibold text-neutral-500 dark:text-neutral-400 uppercase tracking-wider">Display</h3>
          <div className="flex items-center justify-between">
            <span className="text-sm text-neutral-700 dark:text-neutral-300">Dark mode</span>
            <button onClick={toggleDarkMode} className={`px-3 py-1 rounded-lg text-xs font-medium cursor-pointer transition-colors ${darkMode ? 'bg-blue-100 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300' : 'bg-neutral-100 dark:bg-neutral-700 text-neutral-600 dark:text-neutral-300'}`}>
              {darkMode ? 'On' : 'Off'}
            </button>
          </div>
          <div>
            <div className="flex items-center justify-between gap-3">
              <label htmlFor="study-font-size" className="text-sm font-medium text-neutral-700 dark:text-neutral-300">Font size</label>
              <output htmlFor="study-font-size" className="text-sm font-medium tabular-nums">{fontSize}%</output>
            </div>
            <input id="study-font-size" type="range" min={60} max={200} value={fontSize}
              aria-valuetext={`${fontSize} percent`} onChange={e => setFontSize(e.target.valueAsNumber)}
              className="h-10 w-full cursor-pointer accent-blue-600" />
            <div className="flex items-center justify-between gap-3">
              <p className="text-xs text-neutral-600 dark:text-neutral-300">Changes scripture and chat text.</p>
              <button onClick={() => setFontSize(100)} className="min-h-9 text-sm font-medium text-blue-700 dark:text-blue-300 hover:underline cursor-pointer">Reset</button>
            </div>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-sm text-neutral-700 dark:text-neutral-300">Hebrew-only vocab mode</span>
            <button onClick={onToggleHebrewOnly}
              className={`px-3 py-1 rounded-lg text-xs font-medium cursor-pointer transition-colors ${hebrewOnly ? 'bg-blue-100 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300' : 'bg-neutral-100 dark:bg-neutral-700 text-neutral-600 dark:text-neutral-300'}`}>
              {hebrewOnly ? 'On' : 'Off'}
            </button>
          </div>
          <p className="text-[10px] text-neutral-400 dark:text-neutral-500">When on, vocab cards show only Hebrew text (no English) until revealed. Useful for recall practice.</p>
        </div>

        {/* LLM settings */}
        <div className="px-6 py-4 border-b border-neutral-100 dark:border-neutral-700 space-y-3">
          <h3 className="text-xs font-semibold text-neutral-500 dark:text-neutral-400 uppercase tracking-wider">LLM</h3>
          <div className="flex items-center justify-between">
            <span className="text-sm text-neutral-700 dark:text-neutral-300">Show Quick Ask in studies</span>
            <button onClick={onToggleQuickAsk}
              className={`px-3 py-1 rounded-lg text-xs font-medium cursor-pointer transition-colors ${showQuickAsk ? 'bg-blue-100 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300' : 'bg-neutral-100 dark:bg-neutral-700 text-neutral-600 dark:text-neutral-300'}`}>
              {showQuickAsk ? 'On' : 'Off'}
            </button>
          </div>
          <p className="text-[10px] text-neutral-400 dark:text-neutral-500">When on, a compact LLM chat bar appears at the bottom of study tabs for quick questions.</p>
        </div>

        {/* Cross-Device Sync */}
        <div className="px-6 py-4 border-b border-neutral-100 dark:border-neutral-700 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold text-neutral-500 dark:text-neutral-400 uppercase tracking-wider">
              Cross-Device Sync
              {syncStatus === 'synced' && <span className="ml-2 text-[9px] text-green-500 font-normal normal-case">✓ Synced</span>}
              {syncStatus === 'syncing' && <span className="ml-2 text-[9px] text-amber-500 font-normal normal-case">⟳ Syncing...</span>}
              {syncStatus === 'offline' && <span className="ml-2 text-[9px] text-neutral-400 font-normal normal-case">○ Offline</span>}
            </h3>
          </div>

          {sessionToken ? (
            <div>
              <p className="text-[10px] text-neutral-500 dark:text-neutral-400 mb-2">Your settings and progress are synced across devices.</p>
              <button onClick={() => {
                setGeneratedKey('')
                const anonId = localStorage.getItem('anonymous_user_id') || 'anon_default'
                fetch('/api/v1/auth/recovery-key', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ session_token: sessionToken, anonymous_id: anonId }),
                }).then(r => r.json()).then(d => {
                  if (d.ok) setGeneratedKey(d.data.recovery_key)
                  else setSyncMsg({ type: 'error', text: d.error || 'Failed' })
                }).catch(() => setSyncMsg({ type: 'error', text: 'Network error' }))
              }} className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[10px] font-medium cursor-pointer transition-colors">
                🔑 Show Recovery Key
              </button>
              <button onClick={() => {
                setSessionToken('')
                setSyncMsg({ type: 'info', text: 'Signed out from sync. Data stays on this device.' })
              }} className="ml-2 px-3 py-1.5 rounded-lg bg-neutral-200 dark:bg-neutral-700 hover:bg-neutral-300 dark:hover:bg-neutral-600 text-neutral-700 dark:text-neutral-300 text-[10px] font-medium cursor-pointer transition-colors">
                Sign Out
              </button>
              {generatedKey && (
                <div className="mt-2 p-3 rounded-lg bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-700">
                  <p className="text-[9px] text-amber-700 dark:text-amber-300 font-medium mb-1">Your recovery key (one-time use):</p>
                  <p className="text-sm font-mono font-bold text-amber-800 dark:text-amber-200 tracking-wider select-all">{generatedKey}</p>
                  <p className="text-[9px] text-amber-600 dark:text-amber-400 mt-1">Enter this on your other device. Treat it like a password.</p>
                </div>
              )}
            </div>
          ) : (
            <div>
              <p className="text-[10px] text-neutral-500 dark:text-neutral-400 mb-2">
                Sync your settings and progress across devices.
              </p>
              <div className="flex items-center gap-2">
                <input type="text" value={claimInput} onChange={e => setClaimInput(e.target.value.toUpperCase())}
                  placeholder="Enter recovery key: ABCD-EFGH-IJKL-MNOP"
                  className="flex-1 px-2 py-1.5 rounded-lg text-xs border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-800 text-neutral-800 dark:text-neutral-200 outline-none focus:border-blue-400 font-mono" />
                <button onClick={async () => {
                  if (!claimInput) return
                  const anonId = localStorage.getItem('anonymous_user_id') || 'anon_default'
                  try {
                    const r = await fetch('/api/v1/auth/claim-key', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ recovery_key: claimInput, anonymous_id: anonId }),
                    })
                    const d = await r.json()
                    if (d.ok) {
                      setSessionToken(d.data.session_token)
                      setClaimInput('')
                      setSyncMsg({ type: 'success', text: 'Devices linked! Settings synced.' })
                    } else {
                      setSyncMsg({ type: 'error', text: d.error || 'Invalid key' })
                    }
                  } catch { setSyncMsg({ type: 'error', text: 'Network error' }) }
                }} className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-[10px] font-medium cursor-pointer transition-colors shrink-0">
                  Link
                </button>
              </div>
            </div>
          )}

          {syncMsg && (
            <p className={`text-[9px] ${syncMsg.type === 'error' ? 'text-red-600' : syncMsg.type === 'success' ? 'text-green-600' : 'text-blue-600'}`}>
              {syncMsg.text}
            </p>
          )}
        </div>

        {/* Hotkeys */}
        <div className="px-6 py-4 space-y-1">
          <div className="flex items-center justify-between mb-2">
            <h3 className="text-xs font-semibold text-neutral-500 dark:text-neutral-400 uppercase tracking-wider">Hotkeys</h3>
            <button onClick={resetHotkeys} className="text-[10px] text-blue-600 dark:text-blue-400 hover:underline cursor-pointer">Reset defaults</button>
          </div>
          {HOTKEY_LIST.map(({ action, label }) => {
            const current = getHotkey(action)
            const isDefault = DEFAULT_HOTKEYS[action] === current
            const isEditing = editing === action
            return (
              <div key={action} className="flex items-center justify-between py-1.5 group">
                <span className="text-xs text-neutral-700 dark:text-neutral-300">{label}</span>
                <button
                  onClick={() => { setEditing(action); setTempKey('') }}
                  className={`px-2.5 py-1 rounded text-[10px] font-mono cursor-pointer transition-all border
                    ${isEditing ? 'bg-yellow-50 dark:bg-yellow-900/20 border-yellow-400 text-yellow-700 dark:text-yellow-300 animate-pulse' :
                      'bg-neutral-100 dark:bg-neutral-700 border-neutral-200 dark:border-neutral-600 text-neutral-600 dark:text-neutral-300 hover:bg-neutral-200 dark:hover:bg-neutral-600'}`}>
                  {isEditing ? 'Press keys...' : current || '—'}
                </button>
              </div>
            )
          })}
        </div>

        <div className="px-6 py-4 border-t border-neutral-100 dark:border-neutral-700 flex justify-between text-[10px] text-neutral-400">
          <span>Click a hotkey to rebind</span>
          <button onClick={onClose} className="text-blue-600 dark:text-blue-400 hover:underline cursor-pointer">Close</button>
        </div>
      </div>
    </div>
  )
}
