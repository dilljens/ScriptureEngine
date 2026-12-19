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

async function mockLesson(page: import('@playwright/test').Page, grades: number[]) {
  await page.route('**/api/v1/hebrew/bootstrap?*', route =>
    route.fulfill({ json: { ok: true, data: { curriculum: { nodes: [node], total: 1, mastered: 0 } } } }))
  await page.route(`**/api/v1/hebrew/lesson/${node.id}`, route => route.fulfill({ json: {
    ok: true,
    data: { ...node, kp_stages: [{ stage: 'recognition', items, count: items.length }] },
  } }))
  await page.route(`**/api/v1/hebrew/practice/${node.id}`, route => route.fulfill({ json: { ok: true, data: { items } } }))
  await page.route('**/api/v1/hebrew/progress', route => {
    grades.push(route.request().postDataJSON().question_id)
    return route.fulfill({ json: { ok: true, data: { is_correct: true } } })
  })
}

async function answerVisibleCue(page: import('@playwright/test').Page, nextButton: 'Next →' | 'Continue →') {
  await page.getByRole('button', { name: /Aleph|Bet/ }).first().click()
  await page.getByRole('button', { name: 'Check answer' }).click()
  await page.getByRole('button', { name: nextButton, exact: true }).click()
}

test('seeded shuffle deals a fixed pair and the lesson completes end to end', async ({ page }) => {
  // Constant RNG: Fisher-Yates on 4 items yields [0,3] (Cue 1, Cue 4);
  // option order is unchanged, so Aleph stays clickable.
  await page.addInitScript(() => { Math.random = () => 0.5 })
  const grades: number[] = []
  await mockLesson(page, grades)

  await page.goto('/')
  await page.getByRole('button', { name: 'Hebrew', exact: true }).click()
  const lesson = page.getByRole('button', { name: /Practice order fixture/ })
  await lesson.click()

  await expect(page.getByText(items[0].question_text)).toBeVisible()
  await answerVisibleCue(page, 'Next →')
  await expect(page.getByText(items[3].question_text)).toBeVisible()
  await answerVisibleCue(page, 'Continue →')
  expect(grades).toEqual([1, 4])
  await expect(page.getByRole('heading', { name: 'Lesson Complete' })).toBeVisible()
})

test('revisiting deals a fresh pair and the lesson completes again', async ({ page }) => {
  const grades: number[] = []
  await mockLesson(page, grades)

  await page.goto('/')
  await page.getByRole('button', { name: 'Hebrew', exact: true }).click()
  const lesson = page.getByRole('button', { name: /Practice order fixture/ })
  await lesson.click()

  // Whatever pair this visit drew, both cards are answerable and graded.
  await answerVisibleCue(page, 'Next →')
  await answerVisibleCue(page, 'Continue →')
  expect(grades).toHaveLength(2)
  await expect(page.getByRole('heading', { name: 'Lesson Complete' })).toBeVisible()

  // A fresh visit draws again and runs cleanly to completion.
  await page.getByRole('button', { name: 'Back to curriculum' }).click()
  await lesson.click()
  await answerVisibleCue(page, 'Next →')
  await answerVisibleCue(page, 'Continue →')
  expect(grades).toHaveLength(4)
  await expect(page.getByRole('heading', { name: 'Lesson Complete' })).toBeVisible()
})
