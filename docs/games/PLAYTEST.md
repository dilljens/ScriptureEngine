# Game cadence & playtest checklist

## Weekly (automated + manual)

Automated pass (needs local dev server or lets Playwright start it, and
neighbours `../idle-lab` for upstream unit tests):

```sh
npm run games:weekly
```

This runs:
1. `../idle-lab` `node --test` (if the clone exists)
2. `node scripts/sim-games.mjs --no-rl` (balance/bot advisory report — save/compare trends)
3. `npm run test:games` (sim contracts + Playwright idle-lab + axe-core a11y)
4. `node scripts/screenshot-games.mjs` when a dev server is running (desktop + iPhone shots into gitignored `frontend/test-results/game-screenshots/`)

Optional WebKit host checks:
- `npm run test:webkitgtk` (WebDriver wheel/tap smoke)
- `npm run test:webkitgtk:touch` (real XInput2 swipe/pinch via isolated Xorg)

**Manual real-iPhone playtest (15 min, cannot be emulated):**
- [ ] Audio unlock: first tap after load starts sound; toggle mute persists on reload.
- [ ] Touch feel: 44px targets easy to hit at 320/390; no accidental page zoom; one-finger scroll reaches footer above fixed nav.
- [ ] Safe areas: header/tabs/footer clear notch/home bar; landscape behavior sane.
- [ ] 120 Hz / low power: bob/shake/particles smooth, reduced-motion setting disables motion.
- [ ] Play all three games for ~5 min each: is the next target obvious? any confusing label/overflow/console error?
- [ ] Check `/games/?playtest` save migration from a previous save (old save still loads/playable).

## Monthly (review)

- [ ] Review `docs/games/ASSETS.md` + licenses; prune unused sprites/effects.
- [ ] Check `docs/plans/engine-decision-gate.md` triggers (entity count, fps, sprite/physics/tilemap plumbing). Adopt an engine only if a trigger is hit.
- [ ] Prune unused CSS tokens (`docs/games/PALETTE.md`) and refresh screenshots.
- [ ] Trim/adjust `game-making` skill references if workflow changed (axe-config).

Record surprises and regressions in `HANDOFF.md` or the relevant game plan/issue.
