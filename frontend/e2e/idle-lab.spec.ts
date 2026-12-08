import { expect, test } from '@playwright/test'

test('Games is reachable from ScriptureEngine and has a link back', async ({ page }, testInfo) => {
  await page.goto('/')
  if (testInfo.project.name === 'mobile-chromium') {
    await page.getByRole('button', { name: 'More options' }).click()
  }
  await page.getByRole('link', { name: 'Games', exact: true }).click()
  await expect(page).toHaveURL(/\/games\/$/)
  await expect(page.getByRole('heading', { name: 'Orbital Junkyard' })).toBeVisible()
  await page.getByRole('link', { name: 'Back to ScriptureEngine' }).click()
  await expect(page).toHaveURL(url => url.pathname === '/')
})

test('all three games share Hebrew practice and restore the active game on reload', async ({ page }) => {
  await page.goto('/games/')
  await expect(page.getByRole('heading', { name: 'Orbital Junkyard' })).toBeVisible()
  await page.getByRole('link', { name: 'Hebrew practice' }).click()
  await page.getByRole('button', { name: 'And he said', exact: true }).click()
  await expect(page.getByText('1 practiced across games')).toBeVisible()

  const switcher = page.getByRole('navigation', { name: 'Switch game' })
  await switcher.getByRole('button', { name: 'Defense', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Mothlight' })).toBeVisible()
  await switcher.getByRole('button', { name: 'Stick Swarm', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Stick Swarm' })).toBeVisible()
  await page.reload()
  await expect(switcher.getByRole('button', { name: 'Stick Swarm', exact: true })).toHaveAttribute('aria-current', 'page')
  await expect(page.getByText('1 practiced across games')).toBeVisible()
  await page.getByRole('link', { name: 'Hebrew practice' }).click()
  await expect(page.getByRole('heading', { name: 'What did God see?' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'And he said', exact: true })).toHaveCount(0)
})

test('boards fit the viewport and their command controls still work', async ({ page }, testInfo) => {
  await page.goto('/games/?playtest')
  const switcher = page.getByRole('navigation', { name: 'Switch game' })
  const assertBoard = async (name: string, selector: string) => {
    const board = page.locator(selector)
    await expect(board).toBeVisible()
    await expect(board).toHaveCSS('background-image', /url\(/)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width)
    await page.screenshot({ path: testInfo.outputPath(`${name}.png`), fullPage: true })
  }

  await page.getByRole('button', { name: 'Test: +1 minute' }).click()
  await page.getByRole('button', { name: /Tug fleet, level 1/ }).click()
  await expect(page.getByRole('button', { name: /Tug fleet, level 2/ })).toBeVisible()
  await assertBoard('factory', '.ojf-viz')

  await switcher.getByRole('button', { name: 'Defense', exact: true }).click()
  await page.getByRole('button', { name: /^Push wave \d+$/ }).click()
  await expect(page.locator('.mtl-chip[data-mode]')).toHaveText('Push')
  await expect(page.getByRole('button', { name: 'Fall back to farm' })).toBeEnabled()
  await assertBoard('defense', '.mtl-map svg')

  await switcher.getByRole('button', { name: 'Stick Swarm', exact: true }).click()
  const lowerLane = page.getByRole('button', { name: 'Lower lane' })
  await lowerLane.click()
  await expect(lowerLane).toHaveAttribute('aria-pressed', 'true')
  await assertBoard('swarm', '.ss-scene')
})
