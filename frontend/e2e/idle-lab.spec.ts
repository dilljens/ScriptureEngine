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
})
