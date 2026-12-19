// A fresh random pair every attempt: sampling without replacement inside
// the attempt keeps the two cues distinct, while randomness across attempts
// means no fixed rotation to memorize. Pass a stub `rand` in tests.
export function stageAttempt(items, size = 2, rand = Math.random) {
  if (!items?.length) return []
  const count = Math.max(1, Math.min(size, items.length))
  const idx = Array.from({ length: items.length }, (_, i) => i)
  for (let i = idx.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    ;[idx[i], idx[j]] = [idx[j], idx[i]]
  }
  return idx.slice(0, count).map(i => items[i])
}
