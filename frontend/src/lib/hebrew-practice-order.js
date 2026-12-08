// Keep the recognition → recall → production scaffold, but don't open with
// the same cues each visit. Retries walk the pool a batch at a time.
export function stageAttempt(items, visit, retry) {
  const size = Math.min(2, items.length)
  const step = items.length > size ? size : 1
  const start = (visit % (items.length || 1)) * step + retry * size
  return Array.from({ length: size }, (_, i) => items[(start + i) % items.length])
}

export function takeLessonVisit(nodeId, storage) {
  try {
    storage ??= globalThis.localStorage
    const key = `hebrew.practiceVisit.${nodeId}`
    const stored = Number(storage.getItem(key))
    const visit = Number.isSafeInteger(stored) && stored >= 0 && stored < Number.MAX_SAFE_INTEGER ? stored : 0
    storage.setItem(key, String(visit + 1))
    return visit
  } catch {
    return 0
  }
}
