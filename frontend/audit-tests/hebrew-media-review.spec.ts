import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'

const give = { id: 'give-fixture', title: 'נָתַן — to give', word: 'נָתַן', gloss: 'to give', category: 'word', level: 1,
  clips: [{ label: 'Stored lesson clip', url: '/api/v1/audio/word/give-fixture' }] }
const root = { id: 'root-fixture', title: 'Root כתב — write', root: 'כתב', category: 'root', level: 2,
  derivedWords: [{ word: 'מִכְתָּב', gloss: 'letter' }], clips: [] }
const word = { id: 'horse-fixture', title: 'סוּס — horse', word: 'סוּס', gloss: 'horse', category: 'word', level: 1, clips: [] }

test('browse picture and sound, leave a verdict, and resume without calling a study API', async ({ page }) => {
  const changes: string[] = []
  page.on('request', request => { if (!['GET', 'HEAD'].includes(request.method())) changes.push(request.url()) })
  await page.route('**/audit/inventory.json', route => route.fulfill({ json: { lessons: [give, root, word] } }))
  await page.route('**/api/v1/hebrew/audio/**', route => route.fulfill({ json: { ok: true, data: {
    audio_url: '/api/v1/audio/anki/give.mp3', source: 'anki',
  } } }))
  await page.route('**/api/v1/hebrew/image/**', route => route.fulfill({ json: { ok: true, data: {
    image_url: '/images/words/horse.svg', source: 'fixture', attribution: 'Catalog credit',
  } } }))
  await page.route('**/images/words/horse.svg', route => route.fulfill({ contentType: 'image/svg+xml', body:
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><circle cx="8" cy="8" r="6" /></svg>' }))
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Hebrew Media Review' })).toBeVisible()
  await expect(page.getByRole('figure', { name: 'Meaning illustration' })).toContainText('giver to the recipient')
  const audio = page.locator('audio')
  await expect(audio).toHaveAttribute('src', '/api/v1/audio/word/give-fixture')
  await page.getByRole('combobox', { name: 'Source', exact: true }).selectOption('Word slice · anki · under 1s')
  await expect(audio).toHaveAttribute('src', '/api/v1/audio/anki/give.mp3')
  await page.getByLabel('Audio verdict').selectOption('fix')
  await page.getByLabel('Image verdict').selectOption('pass')
  await page.getByLabel('Quality notes').fill('Check timing on the last syllable.')
  await page.reload()
  await expect(page.getByLabel('Quality notes')).toHaveValue('Check timing on the last syllable.')
  await expect(page.getByLabel('Audio verdict')).toHaveValue('fix')
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Export review notes' }).click()
  const exported = await download
  expect(exported.suggestedFilename()).toMatch(/^hebrew-media-review-.*\.json$/)
  expect(JSON.parse(await readFile(await exported.path(), 'utf8')).records).toMatchObject([
    { id: give.id, audio: 'fix', image: 'pass', note: 'Check timing on the last syllable.' },
  ])
  await page.getByRole('button', { name: /Next/ }).click()
  await expect(page.getByRole('figure', { name: 'Root family diagram' })).toContainText('letter')
  await page.getByRole('searchbox', { name: 'Search lessons' }).fill('סוס')
  await expect(page.getByRole('figure', { name: 'Word picture' })).toContainText('Catalog credit')
  await page.getByRole('searchbox', { name: 'Search lessons' }).fill('')
  await page.getByLabel('Review status').selectOption('fix')
  await expect(page.getByRole('heading', { name: give.title })).toBeVisible()
  expect(changes).toEqual([])
})

test('the audit origin rejects writes and does not expose the study queue', async ({ request }) => {
  expect((await request.post('/audit/inventory.json')).status()).toBe(405)
  expect((await request.get('/api/v1/hebrew/review-queue')).status()).toBe(404)
})
