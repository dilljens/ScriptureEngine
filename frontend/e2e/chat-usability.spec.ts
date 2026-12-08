import { test, expect } from '@playwright/test'

test.use({ serviceWorkers: 'block' })

const answer = 'A single answer from the background job.'
const sessionPath = /\/api\/v1\/conversations(?:\/test-session)?(?:\?.*)?$/

async function openChat(page) {
  await page.goto('/')
  await expect(page.getByRole('combobox', { name: 'Display language' })).toBeVisible()
  await page.keyboard.press('?')
  await expect(page.getByRole('textbox', { name: 'Message' })).toBeEnabled()
}

test('streamed answers stay single after reopening the chat', async ({ page }) => {
  const saved = []
  const addMessage = (role, content, metadata) => {
    const existing = saved.find(m => JSON.parse(m.metadata_json).client_message_id === metadata.client_message_id)
    if (existing) return existing
    const row = { id: saved.length + 1, role, content, metadata_json: JSON.stringify(metadata), timestamp: new Date().toISOString() }
    saved.push(row)
    return row
  }
  await page.route(sessionPath, route => route.fulfill({ json: { ok: true, data: { id: 'test-session', messages: saved } } }))
  await page.route(/\/api\/v1\/conversations\/test-session\/messages\?/, async route => {
    const { role, content, metadata } = route.request().postDataJSON()
    await route.fulfill({ json: { ok: true, data: addMessage(role, content, metadata) } })
  })
  await page.route(/\/api\/v1\/chat\/jobs(?:\/test-job\?.*)?$/, async route => {
    if (route.request().method() === 'POST') {
      return route.fulfill({ json: { ok: true, data: { job_id: 'test-job', seq: 0 } } })
    }
    addMessage('assistant', answer, { client_message_id: 'job-test-job', source: 'chat_job' })
    await route.fulfill({ json: { ok: true, data: { status: 'done', events: [{ seq: 1, type: 'done', final_content: answer }] } } })
  })
  await openChat(page)
  const input = page.getByRole('textbox', { name: 'Message' })
  await input.fill('Tell me about Isaiah')
  await input.press('Enter')
  await expect(page.getByText(answer, { exact: true })).toHaveCount(1)
  await expect(input).toBeEnabled()
  await page.reload()
  await expect(input).toBeEnabled()
  await expect(page.getByText(answer, { exact: true })).toHaveCount(1, { timeout: 3000 })
  expect(saved.filter(m => m.role === 'assistant')).toHaveLength(1)
})

test('New chat stays on screen while scrolling a long conversation on a short display', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 480 })
  await page.addInitScript(() => localStorage.setItem('current_chat_session', 'test-session'))
  const messages = Array.from({ length: 12 }, (_, i) => ({
    id: i + 1, role: i % 2 ? 'assistant' : 'user', content: `Message ${i}\n\n${'Long chat history. '.repeat(80)}`, timestamp: new Date(i * 1000).toISOString(),
  }))
  await page.route(sessionPath, route => route.fulfill({ json: { ok: true, data: { id: 'test-session', messages } } }))
  await openChat(page)
  const latest = page.getByText('Message 11', { exact: true })
  await expect(latest).toBeAttached()
  const messagesPane = page.getByRole('region', { name: 'Chat messages' })
  const scrolled = await messagesPane.evaluate(el => {
    el.scrollTop = Math.floor(el.scrollHeight / 2)
    return { top: el.scrollTop, remaining: el.scrollHeight - el.clientHeight - el.scrollTop }
  })
  expect(scrolled.top).toBeGreaterThan(100)
  expect(scrolled.remaining).toBeGreaterThan(100)
  const newChat = page.getByRole('button', { name: 'Start a new chat' })
  await expect(newChat).toBeInViewport({ ratio: 1 })
  await expect(page.getByRole('button', { name: 'Switch tabs' })).toBeInViewport({ ratio: 1 })
  await newChat.click()
  await expect(latest).toBeHidden()
})

test('font size changes scripture and chat text and is remembered', async ({ page }) => {
  await page.route(sessionPath, route => route.fulfill({ json: { ok: true, data: { id: 'test-session', messages: [
    { id: 1, role: 'assistant', content: answer },
  ] } } }))
  await page.addInitScript(() => localStorage.setItem('current_chat_session', 'test-session'))
  await page.goto('/')
  const verse = page.locator('[id="verse-isa.6.1"] p').first()
  await expect(verse).toBeVisible()
  const sizeOf = locator => locator.evaluate(el => parseFloat(getComputedStyle(el).fontSize))
  const startingSize = await sizeOf(verse)
  if (page.viewportSize()!.width < 640) {
    await page.getByRole('button', { name: 'More options' }).click()
    await page.getByRole('dialog', { name: 'More options' }).getByRole('button', { name: /Settings/ }).click()
  } else {
    await page.getByRole('button', { name: /^Settings/ }).click()
  }
  const settings = page.getByRole('dialog', { name: 'Settings' })
  await settings.getByRole('slider', { name: 'Font size' }).fill('150')
  await settings.getByRole('button', { name: 'Close settings' }).click()
  await expect.poll(() => sizeOf(verse)).toBeCloseTo(startingSize * 1.5)
  await page.keyboard.press('?')
  await expect(page.getByText(answer, { exact: true })).toHaveCSS('font-size', '21px')
  await page.reload()
  await expect(page.getByText(answer, { exact: true })).toHaveCSS('font-size', '21px')
})
