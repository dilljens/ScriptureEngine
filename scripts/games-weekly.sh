#!/usr/bin/env bash
# Weekly game cadence automation: upstream sim tests, balance report, browser
# gates (idle-lab + axe a11y), and optional screenshots when a dev server is up.
# Human iPhone checklist lives in docs/games/PLAYTEST.md.
set -euo pipefail

ROOT=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
cd "$ROOT"

if [[ -d "$ROOT/../idle-lab/.git" ]]; then
  echo "── upstream idle-lab: node --test"
  (cd "$ROOT/../idle-lab" && node --test)
else
  echo "── upstream idle-lab clone not found; skipping upstream node --test"
fi

echo "── balance report (advisory): scripts/sim-games.mjs --no-rl"
node scripts/sim-games.mjs --no-rl

echo "── host gates: npm run test:games (sim contracts + Playwright idle-lab + axe a11y)"
npm run test:games

if curl -fsS -o /dev/null --max-time 2 "http://127.0.0.1:5176/"; then
  echo "── screenshots: desktop + iPhone into frontend/test-results/game-screenshots/"
  node scripts/screenshot-games.mjs
else
  echo "── dev server not running on :5176; skipping screenshots"
fi

echo "Done. Complete the real-iPhone checklist in docs/games/PLAYTEST.md (manual)."
