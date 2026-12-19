import { expect, test, type Page } from '@playwright/test'

// WebKit / iPhone-Safari emulation pass over the recent phone fixes.
// Runs only on the webkit + mobile-webkit projects (playwright.config.ts).
test.use({ serviceWorkers: 'block' })

test.beforeEach(({}, testInfo) => {
  test.skip(!testInfo.project.name.includes('webkit'), 'WebKit verification pass')
})

function watchErrors(page: Page) {
  const errors: string[] = []
  page.on('pageerror', err => errors.push(`pageerror: ${err.message}`))
  page.on('console', msg => {
    if (msg.type() !== 'error') return
    const text = msg.text()
    if (text.includes('interactive-widget')) return // WebKit dev warning, not app code
    // Optional media (word images, feed thumbnails) returns 404 and the app
    // degrades gracefully; tests that care assert the specific response URL.
    if (/Failed to load resource:.*404/.test(text)) return
    errors.push(`console: ${text}`)
  })
  return errors
}

async function checkViewport(page: Page, tag: string) {
  const report = await page.evaluate(() => {
    const vw = window.innerWidth
    const desc = (el: Element) => `${el.tagName.toLowerCase()}.${String(el.className.baseVal ?? el.className).split(' ')[0] || '-'}`
    const clippedByAncestor = (el: Element) => {
      for (let a = el.parentElement; a && a !== document.body && a !== document.documentElement; a = a.parentElement) {
        const cs = getComputedStyle(a)
        if (!/(auto|scroll|hidden|clip)/.test(cs.overflowX)) continue
        const ar = a.getBoundingClientRect()
        if (ar.left >= -1 && ar.right <= vw + 1) return true
      }
      return false
    }
    const offscreen = [...document.querySelectorAll('body *')]
      .filter(el => {
        const cs = getComputedStyle(el)
        if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return false
        if (el.closest('[aria-hidden="true"]')) return false
        if (el.closest('svg defs, svg symbol, template')) return false
        const r = el.getBoundingClientRect()
        if (r.width < 1 || r.height < 1) return false
        if (r.left >= -1 && r.right <= vw + 1) return false
        if (clippedByAncestor(el)) return false
        return true
      })
      .map(el => `${desc(el)} "${(el.textContent || '').trim().slice(0, 24)}"`)
    return { overflow: document.documentElement.scrollWidth - vw, offscreen }
  })
  expect(report.overflow, `${tag} scrolls sideways`).toBeLessThanOrEqual(0)
  expect(report.offscreen, `${tag} has elements outside the viewport`).toEqual([])
}

test('phone reader: no overflow, nav labels fit, top bar title fits, tab switcher clears the nav', async ({ page }) => {
  const errors = watchErrors(page)
  for (const [width, height] of [[320, 700], [390, 844]] as const) {
    await page.setViewportSize({ width, height })
    await page.goto('/')
    await expect(page.getByRole('combobox', { name: 'Display language' })).toBeVisible()
    await expect(page.locator('#main-content')).toContainText('In the year that king Uzziah died')
    await checkViewport(page, `reader@${width}`)

    const nav = page.getByRole('navigation', { name: 'Quick navigation' })
    await expect(nav).toBeVisible()
    const navReport = await nav.evaluate(el => {
      const labels = [...el.querySelectorAll('button > span:last-child')].map(s => ({
        text: (s.textContent || '').trim(),
        clipped: s.scrollWidth > s.clientWidth + 1,
      }))
      const r = el.getBoundingClientRect()
      return { labels, navTop: r.top }
    })
    expect(navReport.labels.map(l => l.text)).toEqual(['Read', 'Chat', 'Hebrew', 'Scroll', 'Memorize', 'More'])
    for (const label of navReport.labels) {
      expect(label.clipped, `nav label "${label.text}" is clipped at ${width}px`).toBe(false)
    }
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
    await page.waitForTimeout(100)
    const scrolled = await page.evaluate(() => {
      const nav = document.querySelector('nav[aria-label="Quick navigation"]')!.getBoundingClientRect()
      const main = document.querySelector('#main-content')!.getBoundingClientRect()
      return { navTop: nav.top, mainBottom: main.bottom }
    })
    expect(scrolled.mainBottom, `main content runs under the bottom nav at ${width}px`).toBeLessThanOrEqual(scrolled.navTop + 1)
    await page.evaluate(() => window.scrollTo(0, 0))

    // Memorize is the tightest label — verify the compact title fits at 320px.
    await nav.getByRole('button', { name: 'Memorize', exact: true }).click()
    const mobileTitle = page.locator('h1').last()
    await expect(mobileTitle).toHaveText('Memorize')
    const titleClipped = await mobileTitle.evaluate(el => {
      const s = el.querySelector('span') || el
      return s.scrollWidth > s.clientWidth + 1
    })
    expect(titleClipped, `active tab title clipped at ${width}px`).toBe(false)
    await checkViewport(page, `memorize@${width}`)

    // Tab switcher (bottom sheet): open, switch tab, close via ×.
    await page.getByRole('button', { name: 'Switch tabs', exact: true }).click()
    const tabs = page.getByRole('dialog', { name: 'Study tabs' })
    await expect(tabs).toBeVisible()
    const tabBox = await tabs.boundingBox()
    expect(tabBox!.x).toBeGreaterThanOrEqual(-1)
    expect(tabBox!.x + tabBox!.width).toBeLessThanOrEqual(width + 1)
    expect(tabBox!.y + tabBox!.height).toBeLessThanOrEqual(height + 1)
    await tabs.getByRole('button', { name: 'Chat', exact: true }).click()
    await expect(tabs).toBeHidden()
    await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Switch tabs', exact: true }).click()
    await expect(tabs).toBeVisible()
    await tabs.getByRole('button', { name: 'Dismiss tab switcher' }).click()
    await expect(tabs).toBeHidden()
    // Return to Reading so the next width starts from the reader, not Chat.
    await nav.getByRole('button', { name: 'Read', exact: true }).click()
    await expect(page.locator('#main-content')).toContainText('In the year that king Uzziah died')
  }
  expect(errors).toEqual([])
})

test('Layers popover: desktop Menu and phone More drawer, viewport fit, scroll, toggle, Escape/outside close', async ({ page }) => {
  const errors = watchErrors(page)

  // Desktop path: ☰ Menu ▾ → 🎨 Layers
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto('/')
  await page.getByRole('button', { name: /Menu/ }).click()
  await page.getByRole('button', { name: /Layers/ }).click()
  const footRow = page.getByRole('button', { name: 'Footnotes (LDS Notes)', exact: true })
  const footnotes = footRow.getByRole('switch')
  await expect(footnotes).toBeVisible()
  const desktopFit = await page.evaluate(() => {
    const row = document.querySelector('[role="button"][aria-label="Footnotes (LDS Notes)"]')
    let pop = row as Element | null
    while (pop && !pop.classList.contains('w-72')) pop = pop.parentElement
    if (!pop) return null
    const r = pop.getBoundingClientRect()
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, vw: innerWidth, vh: innerHeight }
  })
  expect(desktopFit).not.toBeNull()
  expect(desktopFit!.left).toBeGreaterThanOrEqual(0)
  expect(desktopFit!.right).toBeLessThanOrEqual(desktopFit!.vw)
  expect(desktopFit!.bottom).toBeLessThanOrEqual(desktopFit!.vh)

  const before = await footnotes.getAttribute('aria-checked')
  await footRow.click()
  await expect(footnotes).toHaveAttribute('aria-checked', before === 'true' ? 'false' : 'true')
  await page.keyboard.press('Escape')
  await expect(footRow).toHaveCount(0)

  // Phone path: More options → Layers at 320px
  await page.setViewportSize({ width: 320, height: 700 })
  await page.goto('/')
  await page.getByRole('button', { name: 'More options' }).click()
  await page.getByRole('dialog', { name: 'More options' }).getByRole('button', { name: /Layers/ }).click()
  const phoneRow = page.getByRole('button', { name: 'Footnotes (LDS Notes)', exact: true })
  const phoneSwitch = phoneRow.getByRole('switch')
  await expect(phoneSwitch).toBeVisible()
  const phoneFit = await page.evaluate(() => {
    const row = document.querySelector('[role="button"][aria-label="Footnotes (LDS Notes)"]')
    let pop = row as Element | null
    while (pop && !pop.classList.contains('w-72')) pop = pop.parentElement
    if (!pop) return null
    const r = pop.getBoundingClientRect()
    const scroller = pop.querySelector('.overflow-y-auto') as HTMLElement | null
    return {
      left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width,
      scrollerScrollable: scroller ? scroller.scrollHeight > scroller.clientHeight : false,
      scrollerMax: scroller ? getComputedStyle(scroller).maxHeight : null,
    }
  })
  expect(phoneFit).not.toBeNull()
  expect(phoneFit!.left).toBeGreaterThanOrEqual(-1)
  expect(phoneFit!.right).toBeLessThanOrEqual(320 + 1)
  expect(phoneFit!.bottom).toBeLessThanOrEqual(700 + 1)
  expect(phoneFit!.scrollerMax).toBe('360px')
  await checkViewport(page, 'layers@320')
  // Toggling a switch inside the phone popover works.
  const phoneBefore = await phoneSwitch.getAttribute('aria-checked')
  await phoneRow.click()
  await expect(phoneSwitch).toHaveAttribute('aria-checked', phoneBefore === 'true' ? 'false' : 'true')
  // Outside click closes (click backdrop at top-left, away from the popover).
  await page.mouse.click(10, 400)
  await expect(phoneRow).toHaveCount(0)

  // Reopen and close with Escape.
  await page.getByRole('button', { name: 'More options' }).click()
  await page.getByRole('dialog', { name: 'More options' }).getByRole('button', { name: /Layers/ }).click()
  await expect(phoneRow).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(phoneRow).toHaveCount(0)
  await checkViewport(page, 'reader-after-layers@320')
  expect(errors).toEqual([])
})

test('More drawer: every tile renders, destinations open cleanly, backdrop/Escape close', async ({ page }) => {
  const errors = watchErrors(page)
  await page.setViewportSize({ width: 320, height: 700 })
  await page.goto('/')
  const drawer = page.getByRole('dialog', { name: 'More options' })
  await page.getByRole('button', { name: 'More options' }).click()
  await expect(drawer).toBeVisible()
  for (const label of ['Placement', 'Paths', 'Articles', 'Wiki', 'Studies', 'Learn', 'Games', 'Layers', 'Structure', 'History', 'Dark', 'Settings']) {
    await expect(drawer.getByText(label, { exact: true }).first(), `More tile ${label}`).toBeVisible()
  }
  // Backdrop close
  await page.mouse.click(10, 40)
  await expect(drawer).toBeHidden()
  // Escape close
  await page.getByRole('button', { name: 'More options' }).click()
  await expect(drawer).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(drawer).toBeHidden()

  const destinations: [string, RegExp][] = [
    ['Placement', /Placement Test/],
    ['Paths', /Study Paths/],
    ['Articles', /Essays/],
    ['Wiki', /WikiBrowse/],
    ['Studies', /Published Studies/],
    ['Learn', /Learn Scripture/],
    ['History', /Conversation History/],
  ]
  for (const [label, expected] of destinations) {
    await page.getByRole('button', { name: 'More options' }).click()
    await drawer.getByRole('button', { name: new RegExp(label) }).click()
    await expect(page.locator('#main-content')).toContainText(expected, { timeout: 10000 })
    await expect(drawer).toBeHidden()
    await checkViewport(page, `${label}@320`)
  }
  // Games is a plain link from the drawer.
  await page.getByRole('button', { name: 'More options' }).click()
  await expect(drawer.getByRole('link', { name: /Games/ })).toHaveAttribute('href', '/games/')
  expect(errors).toEqual([])
})

test('Settings and Structure modals: fit above the bottom nav, scroll to last control, controls work, Escape closes', async ({ page }) => {
  const errors = watchErrors(page)
  await page.setViewportSize({ width: 320, height: 700 })
  await page.goto('/')
  const nav = page.getByRole('navigation', { name: 'Quick navigation' })
  const navTop = (await nav.boundingBox())!.y

  // Settings from More drawer
  await page.getByRole('button', { name: 'More options' }).click()
  await page.getByRole('dialog', { name: 'More options' }).getByRole('button', { name: /Settings/ }).click()
  const settings = page.getByRole('dialog', { name: 'Settings' })
  await expect(settings).toBeVisible()
  const settingsFit = await settings.evaluate(el => {
    const card = el.firstElementChild as HTMLElement
    const r = card.getBoundingClientRect()
    return {
      bottom: r.bottom, top: r.top, vh: innerHeight,
      scrollable: card.scrollHeight > card.clientHeight,
      maxH: getComputedStyle(card).maxHeight,
    }
  })
  expect(settingsFit.scrollable, 'settings card should scroll at 320×700').toBe(true)
  expect(settingsFit.bottom).toBeLessThanOrEqual(navTop + 1)
  expect(settingsFit.maxH).toBe('580px')
  // Scroll to bottom: last control must be reachable above the nav.
  const lastClose = settings.getByRole('button', { name: 'Close', exact: true })
  await lastClose.scrollIntoViewIfNeeded()
  const lastBox = await lastClose.boundingBox()
  expect(lastBox!.y + lastBox!.height).toBeLessThanOrEqual(navTop + 1)
  // Controls: font slider updates output, dark toggle flips its label.
  const slider = settings.locator('#study-font-size')
  const beforeSlider = await slider.inputValue()
  await slider.focus()
  await slider.press('ArrowRight')
  await expect(settings.locator('output[for="study-font-size"]')).not.toHaveText(`${beforeSlider}%`)
  const darkBtn = settings.getByRole('button', { name: /^(Off|On)$/ }).first()
  const darkBefore = await darkBtn.textContent()
  await darkBtn.click()
  await expect(darkBtn).not.toHaveText(darkBefore!)
  await darkBtn.click()
  await settings.getByRole('button', { name: 'Close settings' }).click()
  await expect(settings).toBeHidden()

  // Structure via More drawer; Escape closes; close button closes.
  await page.getByRole('button', { name: 'More options' }).click()
  await page.getByRole('dialog', { name: 'More options' }).getByRole('button', { name: /Structure/ }).click()
  const structure = page.getByRole('dialog', { name: 'Isaiah structure' })
  await expect(structure).toBeVisible()
  const structureFit = await structure.evaluate(el => {
    const card = el.firstElementChild as HTMLElement
    const r = card.getBoundingClientRect()
    return { bottom: r.bottom, vh: innerHeight, maxH: getComputedStyle(card).maxHeight }
  })
  expect(structureFit.bottom).toBeLessThanOrEqual(navTop + 1)
  expect(structureFit.maxH).toBe('580px')
  await page.keyboard.press('Escape')
  await expect(structure).toBeHidden()
  await page.getByRole('button', { name: 'More options' }).click()
  await page.getByRole('dialog', { name: 'More options' }).getByRole('button', { name: /Structure/ }).click()
  await expect(structure).toBeVisible()
  await structure.getByRole('button', { name: 'Close structure' }).click()
  await expect(structure).toBeHidden()
  expect(errors).toEqual([])
})

test('tabs: chat composer, scroll feed controls, Hebrew lesson, memorize review', async ({ page }) => {
  const errors = watchErrors(page)
  const bad: string[] = []
  page.on('response', res => { if (res.status() >= 400) bad.push(`${res.status()} ${res.url()}`) })
  await page.setViewportSize({ width: 320, height: 700 })
  await page.goto('/')
  const nav = page.getByRole('navigation', { name: 'Quick navigation' })

  // Chat composer: phone rows, input on its own row, Send reachable.
  await nav.getByRole('button', { name: 'Chat', exact: true }).click()
  const composer = page.getByRole('textbox', { name: 'Message', exact: true })
  await expect(composer).toBeVisible()
  await checkViewport(page, 'chat@320')
  const composerLayout = await page.evaluate(() => {
    const input = document.querySelector('.chat-composer') as HTMLElement
    const row = input.parentElement!
    const inputRect = input.getBoundingClientRect()
    const rects = [...row.children].map(c => c.getBoundingClientRect())
    return {
      basisFull: input.className.includes('basis-full'),
      inputWidth: inputRect.width,
      rowWidth: row.getBoundingClientRect().width,
      rowCount: new Set(rects.map(r => Math.round(r.top))).size,
      sendRight: Math.max(...rects.map(r => r.right)),
    }
  })
  expect(composerLayout.basisFull).toBe(true)
  expect(composerLayout.inputWidth).toBeGreaterThanOrEqual(composerLayout.rowWidth - 2)
  expect(composerLayout.rowCount).toBeGreaterThanOrEqual(2)
  const send = page.getByRole('button', { name: 'Send message' })
  await composer.fill('hello')
  await expect(send).toBeEnabled()

  // Scroll: feed loads, topic select + sort + Posts work.
  await nav.getByRole('button', { name: 'Scroll', exact: true }).click()
  await expect(page.locator('#main-content')).toContainText('Verses', { timeout: 5000 })
  await expect(page.locator('#main-content')).toContainText('Genesis', { timeout: 15000 })
  await checkViewport(page, 'scroll@320')
  const topic = page.getByRole('combobox', { name: 'Topic lane' })
  await expect(topic).toBeVisible()
  const topicLabels = await topic.locator('option').allTextContents()
  expect(topicLabels.length).toBeGreaterThan(5)
  await topic.selectOption({ index: 1 })
  await expect.poll(() => topic.inputValue()).not.toBe('')
  await page.locator('#main-content').getByRole('button', { name: 'Top', exact: true }).click()
  await page.locator('#main-content').getByRole('button', { name: 'Posts', exact: true }).click()
  await expect(page.locator('#main-content').getByPlaceholder(/Post title/)).toBeVisible({ timeout: 10000 })
  await checkViewport(page, 'scroll-posts@320')

  // Hebrew: filter chips wrap, Continue opens Aleph lesson, no glyph image 404s.
  await nav.getByRole('button', { name: 'Hebrew', exact: true }).click()
  await expect(page.locator('#main-content')).toContainText('Biblical Hebrew', { timeout: 15000 })
  await expect(page.locator('#main-content')).toContainText(/Continue Learning/i)
  await checkViewport(page, 'hebrew@320')
  const chipRow = page.locator('#main-content').locator('button', { hasText: /^All \(/ })
  await expect(chipRow).toBeVisible()
  const cont = page.getByRole('button', { name: 'Continue →' })
  await expect(cont).toBeVisible()
  await cont.click()
  await expect(page.locator('#main-content')).toContainText('Aleph', { timeout: 15000 })
  await expect(page.locator('#main-content')).toContainText('Start Quiz')
  await checkViewport(page, 'hebrew-lesson@320')
  expect(bad.filter(b => b.includes('/hebrew/image/'))).toEqual([])

  // Memorize: queue list, preview, Start Review.
  await nav.getByRole('button', { name: 'Memorize', exact: true }).click()
  await expect(page.locator('#main-content')).toContainText('Start Review', { timeout: 15000 })
  await checkViewport(page, 'memorize@320')
  const start = page.getByRole('button', { name: /Start Review/ })
  await expect(start).toBeVisible()
  await start.click()
  await expect(page.locator('body')).toContainText(/Recall this verse|Show Answer|Show answer/, { timeout: 10000 })
  await checkViewport(page, 'memorize-review@320')
  expect(errors).toEqual([])
})

test('command palette: reference jump and full-text results fit the phone viewport', async ({ page }) => {
  const errors = watchErrors(page)
  await page.setViewportSize({ width: 320, height: 700 })
  await page.goto('/')
  await expect(page.getByRole('combobox', { name: 'Display language' })).toBeVisible()

  await page.keyboard.press('/')
  const palette = page.getByRole('dialog', { name: 'Command palette' })
  const input = palette.getByPlaceholder('isa 55:6 · /search · /chat · /help')
  await expect(input).toBeVisible()
  await input.fill('gen 1:1')
  await expect(palette.getByRole('button').first()).toBeVisible()
  await page.keyboard.press('Enter')
  await expect(palette).toBeHidden()
  await expect(page.locator('#main-content')).toContainText(/beginning/, { timeout: 10000 })
  await checkViewport(page, 'command-jump@320')

  await page.keyboard.press('/')
  await expect(input).toBeVisible()
  await input.fill('temple')
  await expect(palette.getByText('Searching text…')).toBeVisible({ timeout: 3000 }).catch(() => {})
  await expect(palette).toContainText(/temple/i, { timeout: 10000 })
  const fit = await palette.evaluate(el => {
    const card = el.firstElementChild as HTMLElement
    const r = card.getBoundingClientRect()
    const scroller = card.querySelector('.overflow-y-auto') as HTMLElement | null
    return {
      left: r.left, right: r.right, top: r.top, bottom: r.bottom, vw: innerWidth, vh: innerHeight,
      scrollerOverflowY: scroller ? getComputedStyle(scroller).overflowY : null,
    }
  })
  expect(fit.left).toBeGreaterThanOrEqual(-1)
  expect(fit.right).toBeLessThanOrEqual(320 + 1)
  expect(fit.bottom).toBeLessThanOrEqual(700 + 1)
  expect(fit.scrollerOverflowY).toBe('auto')
  await checkViewport(page, 'command-search@320')
  await page.keyboard.press('Escape')
  await expect(palette).toBeHidden()
  expect(errors).toEqual([])
})

test('Hebrew display: Layers shows display/translit controls, tapping a scholar word opens exactly one popup', async ({ page }) => {
  const errors = watchErrors(page)
  const bad: string[] = []
  page.on('response', res => { if (res.status() >= 400) bad.push(`${res.status()} ${res.url()}`) })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  await expect(page.getByRole('combobox', { name: 'Display language' })).toBeVisible()
  await page.getByRole('combobox', { name: 'Display language' }).selectOption('hebrew')
  await expect(page.locator('#main-content')).toContainText('בִּשְׁנַת')

  // Layers popover now has the Hebrew display-mode/transliteration controls.
  await page.getByRole('button', { name: 'More options' }).click()
  await page.getByRole('dialog', { name: 'More options' }).getByRole('button', { name: /Layers/ }).click()
  await expect(page.getByRole('button', { name: /Scholar/ })).toBeVisible()
  await page.getByRole('button', { name: /Scholar/ }).click()
  await page.getByRole('button', { name: /SBL/ }).click()
  await page.keyboard.press('Escape')
  await expect(page.locator('.hebrew-scholar').first()).toBeVisible()
  await checkViewport(page, 'hebrew-scholar@390')

  await page.locator('.hebrew-scholar > span').first().click()
  const popup = page.getByRole('dialog', { name: /Hebrew word:/ })
  await expect(page.getByRole('dialog', { name: /Hebrew word:/ })).toHaveCount(1)
  await expect(popup).toBeVisible()
  const box = (await popup.boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(-1)
  expect(box.x + box.width).toBeLessThanOrEqual(390 + 1)
  expect(box.y).toBeGreaterThanOrEqual(-1)
  expect(box.y + box.height).toBeLessThanOrEqual(844 + 1)
  await page.keyboard.press('Escape')
  await expect(popup).toBeHidden()
  expect(bad.filter(u => u.includes('/read-along/undefined'))).toEqual([])
  // Missing optional word images log a generic 404 resource error; ignore those
  // resource-load lines but keep any script/page errors.
  expect(errors.filter(e => !e.includes('Failed to load resource'))).toEqual([])
})

test('trusted input fallback: Playwright WebKit wheel scroll, ctrl-wheel lock and touch tap in a touch context (isMobile off)', async ({ browser }, testInfo) => {
  // Playwright's WebKit refuses mouse.wheel when isMobile is on and has no
  // touch-drag/multitouch API. A 390px touch context with isMobile:false still
  // gets the phone CSS, and wheel/tap are real trusted inputs. This supplements
  // (does not replace) the mobile-webkit layout audit above.
  const baseURL = testInfo.project.use.baseURL || 'http://127.0.0.1:5176'
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: false, serviceWorkers: 'block',
  })
  const page = await context.newPage()
  const errors = watchErrors(page)
  try {
    await page.goto(`${baseURL}/`)
    const nav = page.getByRole('navigation', { name: 'Quick navigation' })
    await expect(nav).toBeVisible()
    await expect(page.locator('#main-content')).toContainText('In the year that king Uzziah died')

    await page.evaluate(() => {
      (window as any).__wheels = []
      document.addEventListener('wheel', (e: any) => (window as any).__wheels.push({ ctrl: e.ctrlKey, prevented: e.defaultPrevented }))
    })
    await page.mouse.wheel(0, 400)
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(100)
    const scrolled = await page.evaluate(() => (window as any).__wheels as { ctrl: boolean; prevented: boolean }[])
    expect(scrolled.at(-1)).toEqual({ ctrl: false, prevented: false })

    await page.evaluate(() => window.scrollTo(0, 0))
    await page.keyboard.down('Control')
    await page.mouse.wheel(0, -200)
    await page.keyboard.up('Control')
    await expect.poll(() => page.evaluate(() => ((window as any).__wheels as any[]).length)).toBeGreaterThan(1)
    const zoomWheel = await page.evaluate(() => (window as any).__wheels.at(-1))
    expect(zoomWheel).toEqual({ ctrl: true, prevented: true })
    expect(await page.evaluate(() => window.visualViewport?.scale ?? 1)).toBe(1)

    // Trusted touch tap switches the bottom-nav tab.
    const mem = nav.getByRole('button', { name: 'Memorize', exact: true })
    const box = (await mem.boundingBox())!
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
    await expect(page.locator('#main-content')).toContainText('Memorize', { timeout: 5000 })
    await expect(mem).toHaveAttribute('aria-current', 'page')

    // Same trusted scroll on the standalone games strip.
    await page.goto(`${baseURL}/games/`)
    await expect(page.getByRole('heading', { name: 'Orbital Junkyard' })).toBeVisible()
    await page.mouse.wheel(0, 500)
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(100)
    expect(errors.filter(e => !e.includes('Failed to load resource'))).toEqual([])
  } finally {
    await context.close()
  }
})
