export const isWelcome = m => m.role === 'assistant' && typeof m.content === 'string' && m.content.startsWith("I'm connected to the scripture engine")

function metadataOf(message) {
  try { return JSON.parse(message.metadata_json || '{}') || {} } catch { return {} }
}

// Older clients and background jobs wrote separate rows for the same answer.
// Hide only adjacent assistant rows with the two known writer IDs, identical
// content, and close save times. Don't collapse repeated answers across turns.
function isLegacyDoubleSave(a, b) {
  if (a?.role !== 'assistant' || b.role !== 'assistant' || a.content !== b.content) return false
  const am = metadataOf(a)
  const bm = metadataOf(b)
  const job = m => m.source === 'chat_job' && m.client_message_id?.startsWith('job-')
  const browser = m => m.client_message_id?.startsWith('pending-')
  return ((job(am) && browser(bm)) || (browser(am) && job(bm))) &&
    Math.abs(Date.parse(a.timestamp) - Date.parse(b.timestamp)) <= 120_000
}

export function mergeMessages(primary, secondary) {
  const seen = new Set()
  const out = []
  for (const m of [...primary, ...secondary]) {
    if (isWelcome(m)) continue
    const clientId = m.clientId || metadataOf(m).client_message_id
    const key = clientId ? JSON.stringify([m.role, clientId]) : JSON.stringify([m.role, m.timestamp, m.content])
    if (seen.has(key)) continue
    seen.add(key)
    if (isLegacyDoubleSave(out[out.length - 1], m)) {
      if (metadataOf(m).source === 'chat_job') out[out.length - 1] = m
    } else out.push(m)
  }
  return out
}
