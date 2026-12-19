#!/usr/bin/env node
// Capture desktop + iPhone review screenshots of every Idle Lab game.
// Needs a running dev/preview server (default http://127.0.0.1:5176/games/?playtest).
//   node scripts/screenshot-games.mjs [baseUrl] [outDir]
// Uses the Playwright install from frontend/node_modules; output defaults to
// frontend/test-results/game-screenshots (gitignored).

import { createRequire } from 'node:module'
import path from 'node:path'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(path.join(root, 'frontend', 'package.json'))
const { chromium } = require('@playwright/test')

const base = process.argv[2] || process.env.GAME_URL || 'http://127.0.0.1:5176/games/?playtest'
const outDir = path.resolve(process.argv[3] || path.join(root, 'frontend', 'test-results', 'game-screenshots'))
fs.mkdirSync(outDir, { recursive: true })
const games = ['factory', 'defense', 'swarm']
const profiles = [
  { name: 'desktop', viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
  { name: 'iphone', viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
]

const browser = await chromium.launch()
try {
  for (const profile of profiles) {
    for (const game of games) {
      const ctx = await browser.newContext({ ...profile })
      const page = await ctx.newPage()
      await page.addInitScript((active) => {
        localStorage.setItem('idle-lab.v1.playtest', JSON.stringify({ version: 1, active, games: {}, study: {} }))
      }, game)
      await page.goto(base)
      await page.waitForTimeout(900)
      const file = path.join(outDir, `${game}-${profile.name}.png`)
      await page.screenshot({ path: file, fullPage: true })
      console.log(file)
      await ctx.close()
    }
  }
} finally {
  await browser.close()
}
