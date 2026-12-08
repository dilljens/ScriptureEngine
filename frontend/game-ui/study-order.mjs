// Idle Lab already persists attempts in its device save. Start with
// unattempted prompts; later spread reviews across the least-seen prompts,
// preferring weaker ones on a tie. Don't reuse the current prompt if possible.
export function nextStudyPrompt(deck, study, previous) {
  let next = null
  let fewestAttempts = Infinity
  let fewestCorrect = Infinity
  for (const item of deck) {
    if (deck.length > 1 && item.id === previous?.id) continue
    const { attempts = 0, correct = 0 } = study[item.id] ?? {}
    if (attempts < fewestAttempts || (attempts === fewestAttempts && correct < fewestCorrect)) {
      next = item
      fewestAttempts = attempts
      fewestCorrect = correct
    }
  }
  return next ?? deck[0]
}
