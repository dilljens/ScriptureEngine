import { describe, it, expect } from 'vitest'
import { mergeMessages } from '../lib/chat-messages'

const welcome = { role: 'assistant', content: "I'm connected to the scripture engine", timestamp: '2026-01-01T00:00:00Z' }
const user = { role: 'user', content: 'What is the covenant?', timestamp: '2026-01-01T00:00:01Z' }
const answer = { role: 'assistant', content: 'The covenant thread runs...', timestamp: '2026-01-01T00:00:02Z' }

describe('mergeMessages', () => {
  it('dedups identical messages by role+timestamp+content', () => {
    const out = mergeMessages([welcome, user], [user, welcome])
    expect(out).toHaveLength(1) // welcome dropped, user deduped
    expect(out[0]).toEqual(user)
  })

  it('appends messages only present in the secondary list (save race window)', () => {
    // Server has user; local snapshot has user + finished assistant answer.
    const out = mergeMessages([welcome, user], [user, answer])
    expect(out).toHaveLength(2)
    expect(out[1]).toEqual(answer)
  })

  it('drops welcome messages entirely (each instance re-adds its own)', () => {
    const out = mergeMessages([welcome, user, answer], [])
    expect(out).toHaveLength(2)
    expect(out[0]).toEqual(user)
  })

  it('preserves primary order and keeps distinct identical-content messages with different timestamps', () => {
    const a1 = { role: 'user', content: 'again', timestamp: '2026-01-01T00:00:01Z' }
    const a2 = { role: 'user', content: 'again', timestamp: '2026-01-01T00:00:05Z' }
    const out = mergeMessages([a1], [a2])
    expect(out).toHaveLength(2)
  })

  it('merges a saved job and its live completion even when timestamps differ', () => {
    const saved = { ...answer, id: 5, metadata_json: '{"client_message_id":"job-123","source":"chat_job"}' }
    const live = { ...answer, clientId: 'job-123', timestamp: '2026-01-01T00:00:05Z' }
    expect(mergeMessages([user, saved], [live])).toEqual([user, saved])
  })

  it('hides a legacy double save but preserves the same answer to a later question', () => {
    const saved = { ...answer, id: 5, metadata_json: '{"client_message_id":"job-123","source":"chat_job"}' }
    const dupe = { ...answer, id: 6, metadata_json: '{"client_message_id":"pending-123"}', timestamp: '2026-01-01T00:00:04Z' }
    const again = { ...user, timestamp: '2026-01-01T00:00:10Z' }
    const later = { ...answer, id: 7, metadata_json: '{"client_message_id":"job-456","source":"chat_job"}', timestamp: '2026-01-01T00:00:12Z' }
    expect(mergeMessages([user, saved, dupe, again, later], [])).toEqual([user, saved, again, later])
    expect(mergeMessages([user, dupe, saved], [])).toEqual([user, saved])
  })

  it('keeps different jobs even when their answer text and timestamps match', () => {
    const one = { ...answer, clientId: 'job-123' }
    const two = { ...answer, clientId: 'job-456' }
    expect(mergeMessages([one], [two])).toEqual([one, two])
  })

  it('is idempotent — merging the result into itself changes nothing', () => {
    const base = [user, answer]
    const once = mergeMessages(base, [answer])
    const twice = mergeMessages(once, [answer])
    expect(twice).toEqual(once)
  })
})
