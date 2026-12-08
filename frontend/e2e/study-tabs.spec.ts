import { test, expect } from '@playwright/test'

// Let the chat fixture intercept GETs as well as POSTs.
test.use({ serviceWorkers: 'block' })

test('Up marks and reveals the chapter, book, and work you left', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('combobox', { name: 'Display language' })).toBeVisible()
  const main = page.getByRole('main')
  const up = page.getByRole('button', { name: /^Up a level/ })
  const returned = main.locator('button[aria-current="location"]')

  await up.click()
  await expect(returned).toHaveText('6')
  await returned.click()
  await expect(page.getByRole('combobox', { name: 'Display language' })).toBeVisible()
  await up.click()
  await up.click()
  await expect(returned).toContainText('Isaiah')
  await expect(returned).toBeInViewport()
  await up.click()
  await expect(returned).toContainText('Old Testament')
  await up.click()
  const tabs = page.getByRole('dialog', { name: 'Study tabs' })
  await expect(tabs.locator('button[aria-current="page"]')).toContainText('Library')
  await page.keyboard.press('Escape')
  await expect(tabs).toBeHidden()
  await expect(up).toBeFocused()
})

test('switch between passages and chat, keep a draft, and restore tabs after reload', async ({ page, context }) => {
  await context.route(/\/api\/v1\/conversations(?:\/tab-test)?(?:\?.*)?$/, route => route.fulfill({
    json: { ok: true, data: { id: 'tab-test', messages: [] } },
  }))
  await page.goto('/')
  await expect(page.getByRole('combobox', { name: 'Display language' })).toBeVisible()
  const opener = page.getByRole('button', { name: 'Switch tabs', exact: true })
  const tabs = page.getByRole('dialog', { name: 'Study tabs' })
  await opener.click()
  await tabs.getByRole('button', { name: 'Reading', exact: true }).click()
  const chrome = page.getByRole('button', { name: /^(Next|Next chapter.*)$/ })
  await chrome.click()
  await opener.click()
  await expect(tabs.locator('button[aria-current="page"]')).toContainText('Isaiah 7')
  await tabs.getByRole('list').getByRole('button', { name: /^Isaiah 6 Reading/ }).click()
  await opener.click()
  await tabs.getByRole('button', { name: 'Chat', exact: true }).click()
  const message = page.getByRole('textbox', { name: 'Message', exact: true })
  await message.fill('What is happening in Isaiah 6?')
  const quickNav = page.getByRole('navigation', { name: 'Quick navigation' })
  if (await quickNav.isVisible()) {
    await quickNav.getByRole('button', { name: 'Read', exact: true }).click()
    await expect(page.getByRole('heading', { level: 1 })).toContainText('6')
  } else {
    await page.getByRole('navigation', { name: 'Study tabs' }).getByRole('button', { name: 'Isaiah 6', exact: true }).click()
  }
  await expect(message).toBeHidden()
  await opener.click()
  await expect(tabs.locator('button[aria-current="page"]')).toContainText('Isaiah 6')
  await tabs.getByRole('list').getByRole('button', { name: /^Chat Chat/ }).click()
  await expect(message).toHaveValue('What is happening in Isaiah 6?')

  await page.reload()
  await expect(message).toHaveValue('What is happening in Isaiah 6?')
  await opener.click()
  await tabs.getByRole('button', { name: 'Close Isaiah 7 tab' }).click()
  await expect(tabs.getByRole('button', { name: /^Isaiah 7 Reading/ })).toHaveCount(0)
  await expect(tabs.locator('button[aria-current="page"]')).toContainText('Chat')
})

test('returning to a subject restores its last tab; closing it returns to the previous one', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('scripture_tabs', JSON.stringify({
    workspaces: [
      { id: 'one', name: 'My Study', tabs: [
        { id: 'isa6', book: 'isa', chapter: 6, label: 'Isaiah 6', view: 'chapter' },
        { id: 'isa7', book: 'isa', chapter: 7, label: 'Isaiah 7', view: 'chapter' },
      ] },
      { id: 'two', name: 'Other subject', tabs: [] },
    ],
    activeWorkspace: 'one', activeTab: 'isa6',
  })))
  await page.goto('/')
  const opener = page.getByRole('button', { name: 'Switch tabs', exact: true })
  const tabs = page.getByRole('dialog', { name: 'Study tabs' })
  const selected = tabs.locator('button[aria-current="page"]')
  await opener.click()
  await tabs.getByRole('button', { name: /^Isaiah 7 Reading/ }).click()
  await opener.click()
  const subject = tabs.getByRole('combobox', { name: 'Subject', exact: true })
  await subject.selectOption('two')
  await expect(tabs.getByText('No tabs in this subject yet.')).toBeVisible()
  await subject.selectOption('one')
  await expect(selected).toContainText('Isaiah 7')
  await tabs.getByRole('button', { name: 'Close Isaiah 7 tab' }).click()
  await expect(selected).toContainText('Isaiah 6')
})

test('Up from D&C reveals the section directly in the work list', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('scripture_tabs', JSON.stringify({
    workspaces: [{ id: 's', name: 'My Study', tabs: [{ id: 'd', book: 'dc138', chapter: 138, label: 'D&C 138', view: 'chapter' }] }],
    activeWorkspace: 's', activeTab: 'd',
  })))
  await page.goto('/')
  await expect(page.getByRole('combobox', { name: 'Display language' })).toBeVisible()
  await page.getByRole('button', { name: /^Up a level/ }).click()
  const section = page.getByRole('main').locator('button[aria-current="location"]')
  await expect(section).toContainText('138')
  await expect(section).toBeInViewport()
  await section.click()
  await expect(page.getByRole('combobox', { name: 'Display language' })).toBeVisible()
})
