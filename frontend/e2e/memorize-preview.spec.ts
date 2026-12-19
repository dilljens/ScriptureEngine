import { expect, test } from '@playwright/test'

// Memorize preview masks: the same level always reveals the same COUNT of
// words, but WHICH words must differ across presentations.
test.use({ serviceWorkers: 'block' })

const TEXT = 'In the beginning God created the heaven and the earth'
const WORD_COUNT = TEXT.split(' ').length // 10 -> 25% reveals 2

test('the 25% level keeps its count while the revealed words change', async ({ page }) => {
  await page.route('**/api/v1/memorize/queue', route => route.fulfill({ json: {
    ok: true, data: { verses: [{ verse_id: 'gen.1.1', mastery: 0, attempts: 0 }] },
  } }))
  await page.route('**/api/v1/memorize/review?*', route => route.fulfill({ json: {
    ok: true, data: { reviews: [{
      queue_id: 1, verse_id: 'gen.1.1', text: TEXT, mastery: 0, attempts: 0,
      suggested_preview: 25,
    }] },
  } }))
  await page.goto('/')
  await page.getByRole('button', { name: 'Switch tabs', exact: true }).click()
  await page.getByRole('dialog', { name: 'Study tabs' }).getByRole('button', { name: 'Memorize', exact: true }).click()
  await page.getByRole('button', { name: /Start Review/ }).click()
  await expect(page.getByText('Recall this verse')).toBeVisible()
  await page.getByRole('button', { name: '1st letters', exact: true }).click()
  await page.getByRole('button', { name: '25%', exact: true }).click()

  const mask = () => page.locator('p.font-serif').first().innerText()
  const revealedCount = (s: string) => s.split(' ').filter(w => w !== '___').length

  const seen = new Set([await mask()])
  for (let i = 0; i < 10 && seen.size < 2; i++) {
    await page.getByRole('button', { name: 'New random hints' }).click()
    seen.add(await mask())
  }
  // Fresh subsets kept appearing (P(stuck) = (1/45)^10) and every draw
  // reveals exactly the level's count.
  expect(seen.size).toBeGreaterThan(1)
  for (const m of seen) {
    expect(revealedCount(m)).toBe(Math.floor(WORD_COUNT * 0.25))
  }
})
