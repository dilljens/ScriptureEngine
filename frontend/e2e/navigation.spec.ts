import { test, expect } from '@playwright/test'

test.describe('Navigation — chapter, book, work levels', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => localStorage.clear())
    await page.goto('/')
    await expect(page.locator('h1').first()).toContainText('Isaiah', { timeout: 20000 })
  })

  test('keyboard ArrowRight navigates to next chapter', async ({ page }) => {
    const titleBefore = await page.locator('h1').first().textContent()
    await page.keyboard.press('ArrowRight')
    await expect(async () => {
      await expect(page.locator('h1').first()).not.toHaveText(titleBefore!)
    }).toPass({ timeout: 10000 })
  })

  test('toolbar right arrow button navigates to next chapter', async ({ page }) => {
    const titleBefore = await page.locator('h1').first().textContent()
    const rightArrow = page.locator('h1').first().locator('..').locator('button').last()
    await rightArrow.click()
    await expect(async () => {
      await expect(page.locator('h1').first()).not.toHaveText(titleBefore!)
    }).toPass({ timeout: 10000 })
  })

  test('toolbar up arrow zooms out to book view', async ({ page }) => {
    const upArrow = page.locator('header button[title*="Up a level"]')
    await expect(upArrow).toBeVisible()
    await upArrow.click()
    await expect(page.getByRole('button', { name: '1', exact: true }).first()).toBeVisible({ timeout: 5000 })
  })

  test('zoom out to book view and back with down arrow', async ({ page }) => {
    await page.keyboard.press('ArrowUp')
    await expect(page.getByRole('button', { name: '1', exact: true }).first()).toBeVisible({ timeout: 5000 })
    await page.keyboard.press('ArrowDown')
    await expect(page.locator('h1').first()).toContainText('Isaiah', { timeout: 5000 })
  })

  test('zoom out twice to work view', async ({ page }) => {
    await page.keyboard.press('ArrowUp')
    await expect(page.getByRole('button', { name: '1', exact: true }).first()).toBeVisible({ timeout: 5000 })
    await page.keyboard.press('ArrowUp')
    await expect(page.getByRole('heading', { name: 'Old Testament', exact: true })).toBeVisible({ timeout: 5000 })
    await expect(page.getByText('Genesis').first()).toBeVisible()
    await expect(page.getByText('Exodus').first()).toBeVisible()
  })

  test('create a subject and open a reading tab from the desktop tab strip', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === 'mobile-chromium', 'Mobile uses the tab switcher')
    const strip = page.getByRole('navigation', { name: 'Study tabs' })
    await strip.getByRole('button', { name: 'New workspace' }).click()
    await expect(strip.getByRole('combobox').locator('option:checked')).toHaveText('New Workspace')
    await strip.getByRole('button', { name: 'New tab' }).click()
    await page.getByRole('dialog', { name: 'New tab' }).getByRole('button', { name: 'Reading', exact: true }).click()
    await expect(strip.getByRole('button', { name: 'Library', exact: true })).toHaveAttribute('aria-current', 'page')
  })
})

test.describe('Navigation — work search via search bar', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => localStorage.clear())
    await page.goto('/')
    await expect(page.locator('h1').first()).toContainText('Isaiah', { timeout: 20000 })
  })

  test('search "ot" navigates to Old Testament work view via dropdown', async ({ page }) => {
    const searchInput = page.locator('input[placeholder*="Search"]')
    await expect(searchInput).toBeVisible()
    await searchInput.fill('ot')

    // Should see navigate results in dropdown — find a result with OT/Genesis text
    const otResult = page.locator('button').filter({ hasText: /(Go to|OT|Old Testament|Navigate)/i }).first()
    // The navigate result might show: "Old Testament → Genesis" or similar
    await expect(otResult).toBeVisible({ timeout: 5000 })

    await searchInput.press('Enter')
    // Should navigate to a book — the breadcrumb should reflect the choice
    await expect(page.locator('h1').first()).toBeVisible({ timeout: 5000 })
  })

  test('search "old testament" in search bar shows navigate results', async ({ page }) => {
    const searchInput = page.locator('input[placeholder*="Search"]')
    await searchInput.fill('old testament')
    // Should show navigate results with OT books
    const navResult = page.locator('button').filter({ hasText: /Navigate|Old/ }).first()
    await expect(navResult).toBeVisible({ timeout: 5000 })
  })

  test('search "nt" shows New Testament books as navigate results', async ({ page }) => {
    const searchInput = page.locator('input[placeholder*="Search"]')
    await searchInput.fill('nt')
    const navResult = page.locator('button').filter({ hasText: /(Navigate|NT|New Testament)/i }).first()
    await expect(navResult).toBeVisible({ timeout: 5000 })
  })

  test('full-text search shows FTS results when no book matches', async ({ page }) => {
    const searchInput = page.locator('input[placeholder*="Search"]')
    await searchInput.fill('mercy')
    await expect(page.locator('.text-xs.text-neutral-600').first()).toBeVisible({ timeout: 10000 })
    await expect(page.getByText('Go to ')).not.toBeVisible()
  })
})

test.describe('Navigation — D&C sections', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => localStorage.clear())
    await page.goto('/')
    await expect(page.locator('h1').first()).toContainText('Isaiah', { timeout: 20000 })
  })

  test('navigate to D&C section via command palette', async ({ page }) => {
    // Open command palette — it's a modal overlay with a unique placeholder.
    // Two buttons open it (toolbar icon + text button for small screens),
    // so click whichever is visible at this viewport.
    await page.locator('button[title*="Go to"]:visible').click()
    const cmdInput = page.getByPlaceholder('isa 55:6 · /search · /chat · /help')
    await expect(cmdInput).toBeVisible({ timeout: 5000 })
    await cmdInput.fill('/dc/138')
    // Press ArrowDown then Enter to select and execute the result
    await cmdInput.press('ArrowDown')
    await cmdInput.press('Enter')
    // After navigation, breadcrumb should show D&C content
    const h1 = page.locator('h1').first()
    await expect(h1).toContainText(/D.C|Doctrine|dc138/, { timeout: 15000 })
  })

  test('navigate to D&C section with dcN format via search bar', async ({ page }) => {
    const searchInput = page.getByPlaceholder('Search, navigate, /commands...')
    await expect(searchInput).toBeVisible()
    await searchInput.fill('dc138')
    // ArrowDown to skip the ref header, then Enter to navigate
    await searchInput.press('ArrowDown')
    await searchInput.press('Enter')
    // Should navigate
    const h1 = page.locator('h1').first()
    await expect(h1).toContainText(/D.C|Doctrine|dc138/, { timeout: 15000 })
  })
})

test.describe('Navigation — library and work views', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => localStorage.clear())
    await page.goto('/')
    await expect(page.locator('h1').first()).toContainText('Isaiah', { timeout: 20000 })
  })

  test('zoom out to work view then navigate to a book then to a chapter', async ({ page }) => {
    // Zoom out twice to work view
    await page.keyboard.press('ArrowUp')
    await expect(page.getByRole('button', { name: '1', exact: true }).first()).toBeVisible({ timeout: 5000 })
    await page.keyboard.press('ArrowUp')
    await expect(page.getByRole('heading', { name: 'Old Testament', exact: true })).toBeVisible({ timeout: 5000 })

    // Click a book (e.g., Genesis)
    const genesisBtn = page.getByText('Genesis').first()
    await expect(genesisBtn).toBeVisible()
    await genesisBtn.click()

    // Should now be in book view — chapter grid
    await expect(page.getByRole('button', { name: '1', exact: true }).first()).toBeVisible({ timeout: 5000 })

    // Click chapter 1 to go to chapter view
    const ch1Btn = page.getByRole('button', { name: '1', exact: true }).first()
    await ch1Btn.click()

    // Should show Genesis chapter 1
    await expect(page.locator('h1').first()).toContainText('Genesis', { timeout: 5000 })
    await expect(page.locator('h1').first()).toContainText('ch. 1')
  })

  test('library view shows all works', async ({ page }) => {
    const main = page.getByRole('main')
    await page.keyboard.press('ArrowUp') // chapter → book
    await expect(main.getByRole('button', { name: '6', exact: true })).toBeVisible()
    await page.keyboard.press('ArrowUp') // book → work
    await expect(main.getByRole('heading', { name: 'Old Testament', exact: true })).toBeVisible()
    await page.keyboard.press('ArrowUp') // work → library

    for (const name of ['Old Testament', 'New Testament', 'Book of Mormon']) {
      await expect(main.getByRole('heading', { name, exact: true })).toBeVisible()
    }
  })
})
