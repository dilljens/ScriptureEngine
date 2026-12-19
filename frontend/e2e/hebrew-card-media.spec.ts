import { expect, test } from '@playwright/test'

test.use({ serviceWorkers: 'block' })

async function openHebrew(page: import('@playwright/test').Page) {
  await page.goto('/')
  await page.getByRole('button', { name: 'Switch tabs', exact: true }).click()
  await page.getByRole('dialog', { name: 'Study tabs' }).getByRole('button', { name: 'Hebrew', exact: true }).click()
}

const root = { id: 'root_כתב', title: 'Root כתב — write', level: 1, category: 'root', mastery: 0, unlocked: true }
const verb = { id: 'hiphil', title: 'Hiphil fixture', level: 1, category: 'verb', mastery: 0, unlocked: true }
const cue = { id: 1, question_type: 'multiple_choice', question_text: 'Choose the correct form', options_json: JSON.stringify(['First form', 'Second form']) }

for (const [node, label, caption] of [
  [root, 'Root family diagram', /Related words share consonants/],
  [verb, 'Form comparison', /the Hiphil adds a causer/],
] as const) {
  test(`${label} appears in the lesson explanation and stays after checking the answer`, async ({ page }) => {
    await page.route('**/api/v1/hebrew/bootstrap?*', route =>
      route.fulfill({ json: { ok: true, data: { curriculum: { nodes: [node], total: 1, mastered: 0 } } } }))
    const encodedId = encodeURIComponent(node.id)
    await page.route(`**/api/v1/hebrew/lesson/${encodedId}`, route => route.fulfill({ json: {
      ok: true,
      data: { ...node, lesson: { root: 'כתב', derived_words: [{ word: 'מִכְתָּב', gloss: 'letter' }] },
        kp_stages: [{ stage: 'recognition', items: [cue], count: 1 }] },
    } }))
    await page.route(`**/api/v1/hebrew/practice/${encodedId}`, route => route.fulfill({ json: { ok: true, data: { items: [cue] } } }))
    await page.route('**/api/v1/hebrew/progress', route => route.fulfill({ json: { ok: true, data: { is_correct: true } } }))
    await openHebrew(page)
    await page.getByRole('button', { name: new RegExp(node.title) }).click()
    await expect(page.getByText(cue.question_text)).toBeVisible()
    const picture = page.getByRole('figure', { name: label })
    await expect(picture).toHaveCount(1)
    await expect(picture).toContainText(caption)
    await page.getByRole('button', { name: /First form/ }).click()
    await page.getByRole('button', { name: 'Check answer' }).click()
    await expect(picture).toHaveCount(2)
    await expect(picture.last()).toContainText(caption)
  })
}

const horseRoot = { id: 'root_סוס', title: 'Root סוס — horse', level: 1, category: 'root', mastery: 0, unlocked: true }
const horseForms = [
  { word: 'סוּס', gloss: 'horse' },
  { word: 'סוּסָה', gloss: 'mare' },
]

test('root family shows reviewed catalog thumbnails beside forms', async ({ page }) => {
  await page.route('**/api/v1/hebrew/bootstrap?*', route =>
    route.fulfill({ json: { ok: true, data: { curriculum: { nodes: [horseRoot], total: 1, mastered: 0 } } } }))
  const encodedId = encodeURIComponent(horseRoot.id)
  await page.route(`**/api/v1/hebrew/lesson/${encodedId}`, route => route.fulfill({ json: {
    ok: true,
    data: { ...horseRoot, lesson: { root: 'סוס', derived_words: horseForms },
      kp_stages: [{ stage: 'recognition', items: [cue], count: 1 }] },
  } }))
  await page.route(`**/api/v1/hebrew/practice/${encodedId}`, route => route.fulfill({ json: { ok: true, data: { items: [cue] } } }))
  await page.route('**/api/v1/hebrew/progress', route => route.fulfill({ json: { ok: true, data: { is_correct: true } } }))
  await page.route('**/api/v1/hebrew/image/**', route => {
    const query = decodeURIComponent(new URL(route.request().url()).pathname.split('/').at(-1) ?? '')
    const plain = query.replace(/[\u0591-\u05C7]/g, '')
    if (plain === 'סוס') return route.fulfill({ json: { ok: true, data: {
      image_url: '/horse-fixture.svg', source: 'fixture', attribution: 'Horse fixture',
    } } })
    return route.fulfill({ status: 404, json: { ok: false } })
  })
  await page.route('**/horse-fixture.svg', route => route.fulfill({
    contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><circle cx="12" cy="12" r="8"/></svg>',
  }))
  await openHebrew(page)
  await page.getByRole('button', { name: new RegExp(horseRoot.title) }).click()
  await page.getByRole('button', { name: /First form/ }).click()
  await page.getByRole('button', { name: 'Check answer' }).click()
  const diagram = page.getByRole('figure', { name: 'Root family diagram' }).first()
  await expect(diagram).toContainText(/horse/)
  await expect(diagram.getByRole('img', { name: 'Illustration for horse' })).toBeVisible()
})

const fearNot = { id: 'phrase_fear_not', title: 'אַל־תִּירָא — Do Not Fear', level: 2, category: 'phrase', mastery: 0, unlocked: true }

test('bare phrase shows its scene diagram in the explanation and after checking the answer', async ({ page }) => {
  await page.route('**/api/v1/hebrew/bootstrap?*', route =>
    route.fulfill({ json: { ok: true, data: { curriculum: { nodes: [fearNot], total: 1, mastered: 0 } } } })
  )
  const encodedId = encodeURIComponent(fearNot.id)
  await page.route(`**/api/v1/hebrew/lesson/${encodedId}`, route => route.fulfill({ json: {
    ok: true,
    data: { ...fearNot, lesson: {}, kp_stages: [{ stage: 'recognition', items: [cue], count: 1 }] },
  } }))
  await page.route(`**/api/v1/hebrew/practice/${encodedId}`, route => route.fulfill({ json: { ok: true, data: { items: [cue] } } }))
  await page.route('**/api/v1/hebrew/progress', route => route.fulfill({ json: { ok: true, data: { is_correct: true } } }))
  await openHebrew(page)
  await page.getByRole('button', { name: /Do Not Fear/ }).click()
  await expect(page.getByText(cue.question_text)).toBeVisible()
  const illustration = page.getByRole('figure', { name: 'Meaning illustration' })
  await expect(illustration).toHaveCount(1)
  await expect(illustration).toContainText(/do not be afraid/)
  await page.getByRole('button', { name: /First form/ }).click()
  await page.getByRole('button', { name: 'Check answer' }).click()
  await expect(illustration).toHaveCount(2)
  await expect(illustration.last()).toContainText(/do not be afraid/)
})

test('Top Vocab shows an attributed catalog picture on the back, including pointed words', async ({ page }) => {
  const word = 'סוּס'
  const requests: string[] = []
  await page.route('**/api/v1/hebrew/bootstrap?*', route =>
    route.fulfill({ json: { ok: true, data: { curriculum: { nodes: [root], total: 1, mastered: 0 } } } }))
  await page.route('**/api/v1/vocabulary?*', route =>
    route.fulfill({ json: { ok: true, data: { words: [{ hebrew: word, gloss: 'horse' }] } } }))
  await page.route('**/api/v1/hebrew/audio/**', route => route.fulfill({ status: 404, json: { ok: false } }))
  await page.route('**/api/v1/hebrew/image/**', route => {
    const query = decodeURIComponent(new URL(route.request().url()).pathname.split('/').at(-1) ?? '')
    requests.push(query)
    if (query === 'סוס') return route.fulfill({ json: { ok: true, data: { image_url: '/horse-fixture.svg', attribution: 'Catalog credit' } } })
    return route.fulfill({ status: 404, json: { ok: false } })
  })
  await page.route('**/horse-fixture.svg', route => route.fulfill({
    contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><circle cx="12" cy="12" r="8"/></svg>',
  }))
  await openHebrew(page)
  await page.getByRole('button', { name: /Tools/ }).click()
  await page.getByRole('button', { name: /Top Vocab/ }).click()
  const front = page.getByRole('button', { name: /Flashcard. Activate to reveal/ })
  await expect(front).toBeVisible()
  await expect(page.getByRole('figure', { name: 'Word picture' })).toHaveCount(0)
  expect(requests).toEqual([])
  await front.press('Space')
  await expect(page.getByRole('img', { name: 'Illustration for horse' })).toBeVisible()
  await expect(page.getByText('Catalog credit')).toBeVisible()
  expect(requests).toEqual([word, 'סוס'])
})


test('unreviewed catalog matches are not requested or shown on a learner card', async ({ page }) => {
  const unreviewed = 'מִשְׁפָּט'
  const requests: string[] = []
  await page.route('**/api/v1/hebrew/bootstrap?*', route =>
    route.fulfill({ json: { ok: true, data: { curriculum: { nodes: [root], total: 1, mastered: 0 } } } }))
  await page.route('**/api/v1/vocabulary?*', route =>
    route.fulfill({ json: { ok: true, data: { words: [{ hebrew: unreviewed, gloss: 'judgment / justice / ordinance' }] } } }))
  await page.route('**/api/v1/hebrew/image/**', route => {
    requests.push(route.request().url())
    return route.fulfill({ status: 404, json: { ok: false } })
  })
  await openHebrew(page)
  await page.getByRole('button', { name: /Tools/ }).click()
  await page.getByRole('button', { name: /Top Vocab/ }).click()
  const front = page.getByRole('button', { name: /Flashcard. Activate to reveal/ })
  await expect(front).toBeVisible()
  await front.press('Space')
  await expect(page.getByRole('figure', { name: 'Word picture' })).toHaveCount(0)
  expect(requests).toEqual([])
})

test('lesson page shows its explanation visual, audio examples, and verse Hebrew/audio', async ({ page }) => {
  const hiphil = { id: 'hiphil', title: 'Hiphil fixture', level: 1, category: 'verb', mastery: 0, unlocked: true }
  const audioRequests: string[] = []
  await page.route('**/api/v1/hebrew/bootstrap?*', route =>
    route.fulfill({ json: { ok: true, data: { curriculum: { nodes: [hiphil], total: 1, mastered: 0 } } } }))
  await page.route('**/api/v1/hebrew/lesson/hiphil', route => route.fulfill({ json: {
    ok: true,
    data: {
      ...hiphil,
      lesson: {
        explanation: 'Hiphil is the causative stem.',
        verse_examples: [{ hebrew: 'הִכְתִּיב', verse_ref: 'gen.1.1', note: 'Caused to write.', audio_url: '/api/v1/audio/play/gen.1.1' }],
      },
      audio_url: '/api/v1/audio/word/hiphil',
      audio_examples: [{ hebrew: 'הִכְתִּיב', audio_url: '/api/v1/audio/word/hiphil-example' }],
      verse_attestations: [{ verse_id: 'gen.3.11', attestation_type: 'grammar', explanation: 'Hiphil form',
        text: 'Who told you?', text_hebrew: 'מִי הִגִּיד לָךְ', audio_url: '/api/v1/audio/play/gen.3.11' }],
      kp_stages: [{ stage: 'recognition', items: [cue], count: 1 }],
    },
  } }))
  await page.route('**/api/v1/hebrew/practice/hiphil', route => route.fulfill({ json: { ok: true, data: { items: [cue] } } }))
  await page.route('**/api/v1/hebrew/progress', route => route.fulfill({ json: { ok: true, data: { is_correct: true } } }))
  await page.route('**/api/v1/hebrew/audio/**', route => { audioRequests.push(route.request().url()); return route.fulfill({ status: 404, json: { ok: false } }) })
  await page.route('**/api/v1/audio/**', route => { audioRequests.push(route.request().url()); return route.fulfill({ status: 404 }) })
  await openHebrew(page)
  await page.getByRole('button', { name: /Hiphil fixture/ }).click()
  await expect(page.getByRole('figure', { name: 'Form comparison' })).toContainText('causer')
  await expect(page.getByRole('button', { name: /^🔈 Play$/ })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Hebrew audio examples' })).toContainText('הִכְתִּיב')
  await expect(page.getByText('Verse Examples')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Play example 1' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Play gen.3.11 audio' })).toBeVisible()
  await expect(page.getByText('מִי הִגִּיד לָךְ')).toBeVisible()
  await page.getByRole('button', { name: 'Play example 1' }).click()
  await expect.poll(() => audioRequests.length).toBeGreaterThan(0)
})
