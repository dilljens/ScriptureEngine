import { expect, test } from '@playwright/test'

const node = { id: 'order-fixture', title: 'Practice order fixture', level: 1, category: 'consonant', mastery: 0, unlocked: true }
const items = [1, 2, 3, 4].map(id => ({
  id,
  question_type: 'multiple_choice',
  question_text: `Cue ${id}: identify the letter`,
  options_json: JSON.stringify(['Aleph', 'Bet']),
  difficulty: id / 5,
}))

test.use({ viewport: { width: 375, height: 667 }, hasTouch: true, isMobile: true, serviceWorkers: 'block' })

test('completing and revisiting a staged lesson starts with a different cue', async ({ page }) => {
  await page.route('**/api/v1/hebrew/bootstrap?*', route =>
    route.fulfill({ json: { ok: true, data: { curriculum: { nodes: [node], total: 1, mastered: 0 } } } }))
  await page.route(`**/api/v1/hebrew/lesson/${node.id}`, route => route.fulfill({ json: {
    ok: true,
    data: { ...node, kp_stages: [{ stage: 'recognition', items, count: items.length }] },
  } }))
  await page.route(`**/api/v1/hebrew/practice/${node.id}`, route => route.fulfill({ json: { ok: true, data: { items } } }))
  const grades: number[] = []
  await page.route('**/api/v1/hebrew/progress', route => {
    grades.push(route.request().postDataJSON().question_id)
    return route.fulfill({ json: { ok: true, data: { is_correct: true } } })
  })

  await page.goto('/')
  await page.getByRole('button', { name: 'Hebrew', exact: true }).click()
  const lesson = page.getByRole('button', { name: /Practice order fixture/ })
  await lesson.click()

  for (const [id, nextButton] of [[1, 'Next →'], [2, 'Continue →']] as const) {
    await expect(page.getByText(items[id - 1].question_text)).toBeVisible()
    await page.getByRole('button', { name: /Aleph/ }).click()
    await page.getByRole('button', { name: 'Check answer' }).click()
    await page.getByRole('button', { name: nextButton, exact: true }).click()
  }
  expect(grades).toEqual([1, 2])
  await expect(page.getByRole('heading', { name: 'Lesson Complete' })).toBeVisible()
  await page.getByRole('button', { name: 'Back to curriculum' }).click()
  await lesson.click()
  await expect(page.getByText(items[2].question_text)).toBeVisible()
  await expect(page.getByText(items[0].question_text)).toHaveCount(0)
})
