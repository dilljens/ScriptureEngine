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
  test(`${label} appears only after checking the answer`, async ({ page }) => {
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
    await expect(picture).toHaveCount(0)
    await page.getByRole('button', { name: /First form/ }).click()
    await page.getByRole('button', { name: 'Check answer' }).click()
    await expect(picture).toContainText(caption)
  })
}

const royalty = { id: 'root_מלך', title: 'Root מלך — king', level: 1, category: 'root', mastery: 0, unlocked: true }
const royalForms = [
  { word: 'מֶלֶךְ', gloss: 'king' },
  { word: 'מַלְכָּה', gloss: 'queen' },
  { word: 'מַלְכוּת', gloss: 'kingdom' },
  { word: 'הִמְלִיךְ', gloss: 'he made king' },
]

test('royalty root shows family words with catalog thumbnails where available', async ({ page }) => {
  await page.route('**/api/v1/hebrew/bootstrap?*', route =>
    route.fulfill({ json: { ok: true, data: { curriculum: { nodes: [royalty], total: 1, mastered: 0 } } } }))
  const encodedId = encodeURIComponent(royalty.id)
  await page.route(`**/api/v1/hebrew/lesson/${encodedId}`, route => route.fulfill({ json: {
    ok: true,
    data: { ...royalty, lesson: { root: 'מלך', derived_words: royalForms },
      kp_stages: [{ stage: 'recognition', items: [cue], count: 1 }] },
  } }))
  await page.route(`**/api/v1/hebrew/practice/${encodedId}`, route => route.fulfill({ json: { ok: true, data: { items: [cue] } } }))
  await page.route('**/api/v1/hebrew/progress', route => route.fulfill({ json: { ok: true, data: { is_correct: true } } }))
  await page.route('**/api/v1/hebrew/image/**', route => {
    const query = decodeURIComponent(new URL(route.request().url()).pathname.split('/').at(-1) ?? '')
    const plain = query.replace(/[\u0591-\u05C7]/g, '')
    if (plain === 'מלך') return route.fulfill({ json: { ok: true, data: {
      image_url: '/king-fixture.svg', source: 'fixture', attribution: 'Crown fixture',
    } } })
    return route.fulfill({ status: 404, json: { ok: false } })
  })
  await page.route('**/king-fixture.svg', route => route.fulfill({
    contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><circle cx="12" cy="12" r="8"/></svg>',
  }))
  await openHebrew(page)
  await page.getByRole('button', { name: new RegExp(royalty.title) }).click()
  await page.getByRole('button', { name: /First form/ }).click()
  await page.getByRole('button', { name: 'Check answer' }).click()
  const diagram = page.getByRole('figure', { name: 'Root family diagram' })
  await expect(diagram).toContainText(/he made king/)
  await expect(diagram.getByRole('img', { name: 'Illustration for king' })).toBeVisible()
})

const fearNot = { id: 'phrase_fear_not', title: 'אַל־תִּירָא — Do Not Fear', level: 2, category: 'phrase', mastery: 0, unlocked: true }

test('bare phrase shows its scene diagram after checking the answer', async ({ page }) => {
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
  await expect(page.getByRole('figure', { name: 'Meaning illustration' })).toHaveCount(0)
  await page.getByRole('button', { name: /First form/ }).click()
  await page.getByRole('button', { name: 'Check answer' }).click()
  await expect(page.getByRole('figure', { name: 'Meaning illustration' })).toContainText(/do not be afraid/)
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
