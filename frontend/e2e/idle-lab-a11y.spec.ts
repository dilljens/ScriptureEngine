import { expect, test } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'

// Automated a11y gate for the three Idle Lab games (WCAG 2.x rules from
// axe-core). Scans the scene + page chrome around each game; the app-level
// zoom-lock viewport meta is intentionally excluded from this page-level scan.
test('all three games pass an axe accessibility scan', async ({ page }) => {
  await page.goto('/games/?playtest')
  const switcher = page.getByRole('navigation', { name: 'Switch game' })
  const titles: [string, string][] = [
    ['Factory', 'Orbital Junkyard'],
    ['Defense', 'Mothlight'],
    ['Stick Swarm', 'Stick Swarm'],
  ]
  for (const [game, title] of titles) {
    await switcher.getByRole('button', { name: game, exact: true }).click()
    await expect(page.locator('#game-title')).toHaveText(title)
    for (const selector of ['.lab', '.lab-tabs']) {
      const results = await new AxeBuilder({ page }).include(selector).analyze()
      const summary = results.violations.map(v => ({
        id: v.id,
        impact: v.impact,
        nodes: v.nodes.slice(0, 3).map(n => ({ target: n.target, summary: n.failureSummary })),
      }))
      expect(summary, `${title} ${selector} a11y violations`).toEqual([])
    }
  }
})
