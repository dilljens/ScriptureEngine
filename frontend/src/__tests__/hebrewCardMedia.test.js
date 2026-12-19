import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import CardRenderer from '../components/CardRenderer'
import HebrewCardVisual from '../components/HebrewCardVisual'
import { getHebrewVisual, imageHeadword, fetchHebrewCardImage, isReviewedCatalogImage, toAnkiCards } from '../lib/hebrew-card-media'
import { containsHebrew, displayHebrew } from '../lib/hebrew-utils'
import { drillsToCards, hebrewToCards } from '../lib/card-factory'

afterEach(() => vi.unstubAllGlobals())

describe('Hebrew flashcard media', () => {
  it('maps bare phrases and grammar topics by node ID, never the answer', () => {
    expect(getHebrewVisual({ nodeId: 'phrase_hear_o_israel' })).toMatchObject({ kind: 'scene', scene: 'hear' })
    expect(getHebrewVisual({ nodeId: 'phrase_fear_not' }).caption).toMatch(/do not be afraid/)
    expect(getHebrewVisual({ nodeId: 'phrase_behold_i_am' })).toMatchObject({ kind: 'scene', scene: 'near' })
    expect(getHebrewVisual({ nodeId: 'phrase_thus_says' })).toMatchObject({ kind: 'scene', scene: 'speak' })
    expect(getHebrewVisual({ nodeId: 'phrase_word_of_lord' })).toMatchObject({ kind: 'scene', scene: 'writing' })
    expect(getHebrewVisual({ nodeId: 'phrase_in_that_day' })).toMatchObject({ kind: 'scene', scene: 'far' })
    expect(getHebrewVisual({ nodeId: 'direct_object_marker' })).toMatchObject({ kind: 'scene', scene: 'object' })
    expect(getHebrewVisual({ nodeId: 'relative_clause' })).toMatchObject({ kind: 'scene', scene: 'relative' })
    expect(getHebrewVisual({ nodeId: 'conditional_sentences' })).toMatchObject({ kind: 'scene', scene: 'if' })
    expect(getHebrewVisual({ nodeId: 'demonstratives' })).toMatchObject({ kind: 'comparison' })
    expect(getHebrewVisual({ nodeId: 'definite_article' })).toMatchObject({ kind: 'comparison' })
    expect(getHebrewVisual({ nodeId: 'phrase_blessed_be' })).toBeNull()
    expect(getHebrewVisual({ nodeId: 'phrase_glory_to_god' })).toBeNull()
  })

  it('ignores vowel marks but not prefixes or word boundaries when looking up art', () => {
    expect(imageHeadword('שָׁמַֽע')).toBe('שמע')
    expect(imageHeadword('וְאֵת')).toBe('ואת')
    expect(imageHeadword('בְּנֵי־יִשְׂרָאֵל')).toBe('בני־ישראל')
  })

  it('gives royalty words crown, coronation, and kingdom scenes', () => {
    expect(getHebrewVisual({ word: 'מָלַךְ', gloss: 'to reign / to become king' })).toMatchObject({ kind: 'scene', scene: 'coronation' })
    expect(getHebrewVisual({ word: 'מֶלֶךְ', gloss: 'king / ruler' })).toMatchObject({ kind: 'scene', scene: 'crown' })
    expect(getHebrewVisual({ word: 'מֶלֶךְ', gloss: 'king (Aramaic)' })).toMatchObject({ kind: 'scene', scene: 'crown' })
    expect(getHebrewVisual({ word: 'הִמְלִיךְ', gloss: 'he made king' })).toMatchObject({ kind: 'scene', scene: 'coronation' })
    expect(getHebrewVisual({ word: 'מַלְכָּה', gloss: 'queen' })).toMatchObject({ kind: 'scene', scene: 'crown' })
    expect(getHebrewVisual({ word: 'מַלְכוּת', gloss: 'kingdom' })).toMatchObject({ kind: 'scene', scene: 'kingdom' })
  })

  it('uses action and function diagrams only for the intended sense', () => {
    expect(getHebrewVisual({ word: 'אָֽמַר', gloss: 'to say' })).toMatchObject({ kind: 'scene', scene: 'speak' })
    expect(getHebrewVisual({ word: 'אֵת', gloss: 'direct object marker' })).toMatchObject({ kind: 'scene', scene: 'object' })
    expect(getHebrewVisual({ word: 'אֵת', gloss: 'plowshare' })).toBeNull()
    expect(getHebrewVisual({ word: 'אֵל', gloss: 'God' })).toBeNull()
    expect(getHebrewVisual({ word: 'אֶל', gloss: 'to / toward' })).toMatchObject({ kind: 'scene', scene: 'toward' })
  })

  it('builds root families from real derivatives, and compares forms by node', () => {
    const form = { word: 'מִכְתָּב', gloss: 'letter' }
    expect(getHebrewVisual({ root: 'כתב', derivedWords: [null, {}, form] })).toEqual({ kind: 'root', root: 'כתב', forms: [form] })
    expect(getHebrewVisual({ nodeId: 'hiphil' })).toMatchObject({ kind: 'comparison' })
    expect(getHebrewVisual({ nodeId: 'unknown' })).toBeNull()
  })

  it('covers rule topics, syllables, and common semantic fields with authored visuals', () => {
    for (const nodeId of ['begadkefat', 'dagesh_types', 'independent_prepositions', 'adjective_agreement',
      'construct_chain', 'interrogatives', 'nominal_clauses', 'prepositions_with_suffixes',
      'pronominal_suffixes_nouns', 'commands_jussive', 'infinitive_absolute', 'infinitive_construct',
      'numeral_agreement', 'object_suffixes_verbs', 'cognate_accusative', 'emphatic_structures',
      'vav_consecutive', 'weqatal_discourse', 'word_order', 'syllable_basics', 'syllable_open',
      'syllable_closed', 'syllable_division', 'syllable_stress', 'noun_gender']) {
      expect(getHebrewVisual({ nodeId })).toMatchObject({ kind: 'comparison' })
    }
    expect(getHebrewVisual({ nodeId: 'direct_object' })).toMatchObject({ kind: 'scene', scene: 'object' })
    expect(getHebrewVisual({ nodeId: 'primer_sound_system' })).toMatchObject({ kind: 'comparison' })
    expect(getHebrewVisual({ word: 'אָב', gloss: 'father' })).toMatchObject({ kind: 'scene', scene: 'family' })
    expect(getHebrewVisual({ word: 'יָד', gloss: 'hand / power' })).toMatchObject({ kind: 'scene', scene: 'hand' })
    expect(getHebrewVisual({ word: 'עִיר', gloss: 'city' })).toMatchObject({ kind: 'scene', scene: 'city' })
    expect(getHebrewVisual({ word: 'שְׁנַיִם', gloss: 'two' })).toMatchObject({ kind: 'scene', scene: 'number:2' })
  })

  it('only trusts catalog pictures reviewed against the card sense', () => {
    expect(isReviewedCatalogImage('אֵשׁ', 'fire')).toBe(true)
    expect(isReviewedCatalogImage('שַׁעַר', 'gate / door')).toBe(true)
    expect(isReviewedCatalogImage('שֵׂעָר', 'hair')).toBe(false) // homograph must not borrow the gate photo
    expect(isReviewedCatalogImage('אַבְרָהָם', 'Abraham')).toBe(false)
    expect(isReviewedCatalogImage('בָּנָה', 'to build')).toBe(false)
    expect(isReviewedCatalogImage('', 'fire')).toBe(false)
  })

  it('adds pronunciation controls to authored comparison forms', () => {
    const html = renderToStaticMarkup(createElement(HebrewCardVisual, { nodeId: 'hiphil', allowLookup: false }))
    expect(html).toContain('aria-label="Play יָצָא"')
    expect(html).toContain('aria-label="Play הוֹצִיא"')
  })

  it('renders no picture, and never crashes, on unsupported cards', () => {
    expect(renderToStaticMarkup(createElement(HebrewCardVisual, { allowLookup: false }))).toBe('')
  })

  it('shares lookups and remembers a known 404', async () => {
    const fetch = vi.fn().mockResolvedValue({ status: 404, ok: false })
    vi.stubGlobal('fetch', fetch)
    await expect(Promise.all([fetchHebrewCardImage('אֵזוֹב'), fetchHebrewCardImage('אֵזוֹב')])).resolves.toEqual([null, null])
    await expect(fetchHebrewCardImage('אֵזוֹב')).resolves.toBeNull()
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('does not permanently cache a transient media failure', async () => {
    const picture = { image_url: '/images/words/test.webp', attribution: 'Test credit' }
    const fetch = vi.fn().mockResolvedValueOnce({ status: 503, ok: false }).mockResolvedValueOnce({
      status: 200, ok: true, json: async () => ({ ok: true, data: picture }),
    })
    vi.stubGlobal('fetch', fetch)
    await expect(fetchHebrewCardImage('גֶּפֶן')).resolves.toBeNull()
    await expect(fetchHebrewCardImage('גֶּפֶן')).resolves.toEqual(picture)
  })

  it('accepts frequency-band entries as well as wrapped queue cards', () => {
    expect(toAnkiCards([
      { hebrew: 'סוּס', gloss: 'horse', modes: ['forward', 'reverse'] },
      { data: { node_id: 'lesson', hebrew: 'כָּתַב', definition: 'כָּתַב — to write' }, modes: ['hearing'] },
      { type: 'drill', data: { question: 'Test' } },
    ])).toEqual([
      { node_id: '', hebrew: 'סוּס', gloss: 'horse', transliteration: '', modes: ['forward', 'reverse'] },
      { node_id: 'lesson', hebrew: 'כָּתַב', gloss: 'to write', transliteration: '', modes: ['hearing'] },
    ])
  })
})

describe('every card carries Hebrew', () => {
  it('recognises real Hebrew and rejects ASCII catalog keys', () => {
    expect(containsHebrew('כָּתַב')).toBe(true)
    expect(containsHebrew('qal_pf')).toBe(false)
    expect(containsHebrew('final')).toBe(false)
    expect(containsHebrew('')).toBe(false)
    expect(containsHebrew(undefined)).toBe(false)
  })

  it('mounts lone vowel marks on a dotted circle so they render', () => {
    expect(displayHebrew('ַ')).toBe('◌ַ')
    expect(displayHebrew('כָּתַב')).toBe('כָּתַב')
    expect(displayHebrew('')).toBe('')
  })

  it('refuses vocab cards for ASCII-glyph grammar topics', () => {
    const cards = hebrewToCards([
      { id: 'qal_perfect', category: 'verb', title: 'Qal Perfect', lesson: { glyph: 'qal_pf' } },
      { id: 'noun_pattern_qatl', category: 'word', title: 'Qatl Pattern', lesson: { glyph: 'qatl' } },
      { id: 'kaf_final', category: 'consonant', title: 'Kaf', lesson: { glyph: 'ך' } },
      { id: 'vocab_x', category: 'word', title: 'king', hebrew: 'מֶלֶךְ', gloss: 'king' },
    ])
    expect(cards.map(c => c.data.node_id).sort()).toEqual(['kaf_final', 'vocab_x'])
    expect(cards.find(c => c.data.node_id === 'kaf_final').data.hebrew).toBe('ך')
  })

  it('carries verb drill examples through to cards', () => {
    const [card] = drillsToCards([{ node_id: 'hiphil', question: 'Which binyan?', options: ['a'], correct: 'Hiphil', hebrew_example: 'הוֹצִיא' }])
    expect(card.data.hebrew_example).toBe('הוֹצִיא')
  })

  it('shuffles drill answer order per presentation (stubbed RNG)', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0)
    const html = renderToStaticMarkup(createElement(CardRenderer, {
      card: { id: 'd1', type: 'drill', data: {
        question: 'Which binyan?', question_type: 'multiple_choice', options: ['a', 'b', 'c', 'd'], correct: 'a', explanation: '',
      } },
      showAnswer: false,
    }))
    const positions = ['a', 'b', 'c', 'd'].map(opt => html.indexOf(`</span>${opt}`))
    expect(positions.every(p => p >= 0)).toBe(true)
    // Fisher-Yates with rand()=0 on [a,b,c,d] yields [b,c,d,a].
    expect([...positions].sort((x, y) => x - y)).toEqual([positions[1], positions[2], positions[3], positions[0]])
  })
})
