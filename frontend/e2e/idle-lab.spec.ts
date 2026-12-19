import { expect, test } from '@playwright/test'

test('Games is reachable from ScriptureEngine and has a link back', async ({ page }, testInfo) => {
  await page.goto('/')
  if (testInfo.project.name.startsWith('mobile')) {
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
  testInfo.setTimeout(90_000)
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
  await page.getByRole('button', { name: /Tug fleet.*Lv 1/ }).click()
  await expect(page.getByRole('button', { name: /Tug fleet.*Lv 2/ })).toBeVisible()
  await assertBoard('factory', '.ojf-viz')

  await switcher.getByRole('button', { name: 'Defense', exact: true }).click()
  // Wave 1 starts in push mode and its button stays disabled until it clears
  // (~13s of live simulation). Wait for the transition to settle before clicking
  // so WebKit never dispatches into a still-disabled button.
  const pushButton = page.getByRole('button', { name: /^Push wave \d+$/ })
  await expect(pushButton).toBeEnabled({ timeout: 30_000 })
  await page.waitForTimeout(250)
  await pushButton.click()
  await expect(page.locator('.mtl-chip[data-mode]')).toHaveText('Push')
  await expect(page.getByRole('button', { name: 'Fall back to farm' })).toBeEnabled()
  await assertBoard('defense', '.mtl-map svg')

  await switcher.getByRole('button', { name: 'Stick Swarm', exact: true }).click()
  const lowerLane = page.getByRole('button', { name: /^Lower/ })
  await lowerLane.click()
  await expect(lowerLane).toHaveAttribute('aria-pressed', 'true')
  await assertBoard('swarm', '.ss-scene')
})

test('depth and feedback: contracts, cargo bays, wave preview, Flare, Rally and sound toggle', async ({ page }) => {
  await page.goto('/games/?playtest')
  const sound = page.getByRole('button', { name: 'Sound on', exact: true })
  await expect(sound).toHaveAttribute('aria-pressed', 'true')
  await sound.click()
  await expect(page.getByRole('button', { name: 'Muted', exact: true })).toHaveAttribute('aria-pressed', 'false')
  await page.getByRole('button', { name: 'Muted', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Sound on', exact: true })).toHaveAttribute('aria-pressed', 'true')

  const advance = page.getByRole('button', { name: 'Test: +1 minute' })
  await expect(page.locator('.ojf-contract-name')).toHaveText(/Contract 1 · deliver 20.0 parts/)
  await advance.click()
  await advance.click()
  await expect(page.locator('.ojf-contract-name')).toHaveText(/Contract 2/)
  await expect(page.locator('.ojf-status')).toContainText(/Contract delivered/)
  const bays = page.getByRole('button', { name: /Cargo bays.*Lv 1/ })
  await expect(bays).toBeEnabled()
  await bays.click()
  await expect(page.getByRole('button', { name: /Cargo bays.*Lv 2/ })).toBeVisible()
  // Blueprint recycling UI exists and stays locked before Contract 5.
  const foundry = page.getByRole('button', { name: /Foundry Charter/ })
  await expect(foundry).toBeVisible()
  await expect(foundry).toBeDisabled()

  const switcher = page.getByRole('navigation', { name: 'Switch game' })
  await switcher.getByRole('button', { name: 'Defense', exact: true }).click()
  await expect(page.locator('[data-preview]')).toContainText(/Next wave 1: 10 moths/)
  await expect(page.getByRole('button', { name: 'Flare 28' }).first()).toBeVisible()
  const target = page.getByRole('button', { name: 'Target: First' }).first()
  await expect(target).toBeEnabled()
  await target.click()
  await expect(page.getByRole('button', { name: 'Target: Strong' }).first()).toBeVisible()

  await switcher.getByRole('button', { name: 'Stick Swarm', exact: true }).click()
  await expect(page.getByRole('button', { name: /War banner/ })).toBeVisible()
  // Each fort shows its light/heavy guard markers; the safe lane alternates.
  await expect(page.locator('.ss-guard')).toHaveCount(10)
  const guardTexts = await page.locator('.ss-base[data-base="1"] .ss-guard').allTextContents()
  expect(guardTexts).toEqual(['×0.4', '×4'])
  const shieldwall = page.getByRole('button', { name: 'Shieldwall', exact: true })
  await expect(shieldwall).toBeVisible()
  await shieldwall.click()
  await expect(shieldwall).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.ss-order')).toContainText(/Shieldwall/)
  const rally = page.getByRole('button', { name: 'Rally!', exact: true })
  await rally.click()
  await expect(page.locator('[data-rally]')).toHaveText(/Rally active/)
  await expect(page.locator('[data-rally]')).toBeDisabled()
})

test('phone layout: 320 & 390 wide — 44px targets, no sideways scroll, nothing offscreen/wrapped mid-word, footer clear of the fixed tab bar', async ({ page }) => {
  for (const [width, height] of [[320, 700], [390, 844]] as const) {
    await page.setViewportSize({ width, height })
    await page.goto('/games/?playtest')
    const switcher = page.getByRole('navigation', { name: 'Switch game' })
    for (const game of ['Factory', 'Defense', 'Stick Swarm']) {
      if (game !== 'Factory') await switcher.getByRole('button', { name: game, exact: true }).click()
      await expect(page.locator('#game-title')).toBeVisible()
      const report = await page.evaluate(() => {
        const vw = window.innerWidth
        const small = [...document.querySelectorAll('button')]
          .filter(b => b.offsetParent !== null)
          .map(b => { const r = b.getBoundingClientRect(); return { label: b.textContent.trim().slice(0, 24), w: Math.round(r.width), h: Math.round(r.height) } })
          .filter(({ w, h }) => w < 44 || h < 44)
        const offscreen = [...document.querySelectorAll('body *')]
          .filter(el => el.offsetParent !== null)
          .filter(el => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.right > vw + 1 || r.left < -1) })
          .map(el => `${el.tagName.toLowerCase()}.${String(el.className.baseVal ?? el.className).split(' ')[0]}`)
        // Headings / upgrade names must wrap at spaces, never split inside a word.
        const midword = [...document.querySelectorAll('.ojf-stage-title, .ss-upname')]
          .filter(el => el.getClientRects().length > 1)
          .map(el => el.textContent.trim())
        return { small, offscreen, midword, overflow: document.documentElement.scrollWidth - vw }
      })
      expect(report.small, `${game}@${width} has sub-44px tap targets`).toEqual([])
      expect(report.offscreen, `${game}@${width} has elements outside the viewport`).toEqual([])
      expect(report.midword, `${game}@${width} splits a label inside a word`).toEqual([])
      expect(report.overflow, `${game}@${width} scrolls sideways`).toBeLessThanOrEqual(0)
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
      await page.waitForTimeout(60)
      const clearance = await page.evaluate(() => {
        const foot = [...document.querySelectorAll('.lab-foot')].at(-1)?.getBoundingClientRect()
        const nav = document.querySelector('.lab-tabs')?.getBoundingClientRect()
        return { footBottom: foot?.bottom ?? 0, navTop: nav?.top ?? 0 }
      })
      expect(clearance.footBottom, `${game}@${width} footer hidden behind tab bar`).toBeLessThanOrEqual(clearance.navTop + 1)
    }
  }
})
