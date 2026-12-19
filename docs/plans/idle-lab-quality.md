# Idle Lab — depth, polish and iPhone pass

Three vendored browser games (Orbital Junkyard → automation, Mothlight →
tower defense, Stick Swarm → reverse tower defense) living at `/games/`.
This note covers the research behind the pass, what changed in the upstream
`idle-lab` repo, and the iPhone-first checklist.

## Research: what makes small games feel "real"

### Game feel / juice
- Feel is three layers in order: **instant control**, **readable simulated
  space**, then **polish** (squash/stretch, particles, screen shake, sound).
  Polishing a laggy or unreadable game is paint on a broken machine
  ([Egmatic: Game Feel and Juice](https://egmatic.com/blog/how-to-make-your-game-feel-good)).
- Canonical vocabulary: *Juice It or Lose It* (Jonasson/Purho, 2012) and
  *The Art of Screenshake* (Nijman/Vlambeer, 2013): short, event-scaled
  shake; particles for impact; hit flash; free-floating numbers; generous
  easing; sound on every meaningful action. Restraint matters — shake is a
  punctuation mark, never a constant hum.
- Tests should protect **feel** too: DOM/SVG control identity, button
  hitboxes, deterministic sim, and screenshot checks.

### Idle depth
- *The Math of Idle Games, Part III* (Pecorella, Game Developer): the
  prestige layer is what gives idle games a reason to keep going; before
  that, **layered goals** ("keep moving the goalposts") do the same job.
  Lifetime totals + scaling rewards beat one linear shop.
- Idle play needs a **next target** visible at all times (contract, next
  wave, next base) and meaningful choices between throughput lanes or
  active cooldowns — not just waiting.
- Clarity beats complexity: one readable loop, then an extra layer
  (contract chain, endless ladder, active ability) that reuses the same
  verbs.

### Tower-defense / factory principles
- Defender's Quest's two rules: **let the player focus** (no scrolling, one
  screen) and **test thinking** (total information: show counters, next
  wave composition, exact damage numbers, ranges)
  ([Fortress of Doors](https://www.fortressofdoors.com/optimizing-tower-defense-for-focus-and-thinking-defenders-quest/)).
  Every tower and enemy should have a role.
- Factory games are about **bottleneck clarity**: buffers show where the
  line is starved/backed up; upgrades compete for the same wallet. Adding
  storage (cargo bays) and delivery contracts turns a single linear line
  into small build decisions.

### How people use LLMs to make games
- The web stack (Phaser / Three.js / PixiJS, vanilla ES modules + Canvas /
  SVG) is the most LLM-friendly path: Phaser states that major frontier
  models were trained on it and ships agent skills; Three.js usage keeps
  growing; web games ship to Steam/mobile through Electron/Capacitor
  ([ax0x: The Best Game Engine for AI Is the One It Can Read](https://blog.ax0x.ai/best-game-engine-for-ai)).
- Working pattern: keep a **pure deterministic simulation module** and a
  thin **presentation layer** (mount + render), lock the simulation with
  `node --test`, iterate visuals with screenshots/Playwright, and write
  FX by diffing view state against the last render so juice never perturbs
  the simulation or saves.
- Asset-light approach: procedural SVG/CSS art, WebAudio-synthesised SFX
  (no files), and a shared `effects.mjs` helper. No new dependencies, no
  external asset hosts, works offline like the rest of Idle Lab.

## What changed

### Shared (`effects.mjs`, upstream `idle-lab`)
- WebAudio SFX bank (`tap`, `buy`, `upgrade`, `coin`, `hit`, `hurt`,
  `clear`, `fail`, `rally`, `boss`, `contract`) with a persisted
  **Sound on / Muted** toggle in the header (`localStorage` key
  `idle-lab.sound`).
- SVG/DOM juice: `floatText`, `burst`, `shake`, `pop`, all no-ops under
  `prefers-reduced-motion` or in Node tests.

### Orbital Junkyard (Factory)
- **Cargo bays** upgrade (+4 scrap and +4 parts storage per level) — a real
  choice against throughput when buffers back up.
- **Delivery contracts**: cumulative shipped-part goals (20 → 75 → 220 →
  600 → 1600, then x2.6 forever) that pay credit bonuses and show a
  progress bar. Contracts are deterministic inside the sim step.
- FX: contract-complete burst + floater, purchase floaters, sounds.

### Mothlight (Defense)
- **Flare tower** (splash damage) joins Lamp (fast single) and Beacon
  (heavy anti-boss); tower **max level rises to 5**.
- **Endless nights** after campaign wave 5: scaling counts / HP / speed,
  boss every fifth night; push button becomes "Push endless N".
- **Next-wave preview** (total information) and updated boss hint.
- FX: damage numbers, kill bursts + bounty floaters, leak shake/hurt,
  clear burst/chime, boss sting.

### Stick Swarm
- **Rally!** active ability: 5 s speed + damage boost on a 24 s cooldown.
- **War banner** upgrade: stronger/longer Rally and a **Captain** every
  seventh spawn (tougher, higher damage, attacks first).
- FX: hit numbers, death puffs, base-break burst + shake, victory burst,
  bigger stick figures (1.3×) so they read on phones.

### iPhone-first layout & touch
- All interactive buttons ≥ 44 × 44 CSS px (verified in Playwright).
- No horizontal overflow (`overflow-x: clip`, viewport meta with
  `viewport-fit=cover`, `env(safe-area-inset-*)` padding for notch/home
  bar, bottom nav clears content via 6.5 rem + safe-area padding).
- Compact mobile headers; sound toggle and practice link wrap cleanly;
  defense tower buttons become a 2×2 grid on small screens (bigger targets,
  shorter scroll); factory upgrades 2×2; defense desktop keeps the map and
  next-move panel side by side with sockets spanning below (no dead
  space).
- `touch-action: manipulation` on controls, pinch zoom already locked by
  `page-zoom.js`.

## Sync & revision
The game code lives in `../idle-lab` and is vendored with
`bash scripts/sync-idle-lab.sh ../idle-lab <commit>`; `UPSTREAM_REVISION` is
`120bc62631bdc32261f6fcde791d722e60e643b9`. The sync script now archives
`effects.mjs` too, and still applies the host chrome/zoom/study-order
patches. Host-only visual skin stays in `frontend/game-ui/game-ui.css`.

## Verification
- `node --test` in `../idle-lab`: 43 pass (new tests for cargo bays,
  contracts, old-save migration, Flare/max level, endless nights, Rally,
  captains).
- Host: `vite build` and 578 unit tests pass; `frontend/e2e/idle-lab.spec.ts`
  passes 10 checks across desktop and mobile projects, including phone
  layout at 390×844 (all buttons ≥ 44 px, zero sideways scroll, footer
  clears the fixed tab bar) and the new contracts/cargo bays/Flare/Rally/
  sound controls.
- Manual 390×844 + 1280×900 screenshot pass: zero console errors, no
  broken assets, boards fit.


## Depth + sprite pass (2026-12-19 follow-up)

- **Factory:** Cargo bays now add +6% sorting yield per level (plus the +4/+4
  hold); Haul (+60% extraction, -10% value) vs Assay (+30% value, -30% furnace
  speed) is situational — tested both gather-limited and furnace-limited.
- **Mothlight:** endless nights rotate Swift / Armored / Dense modifiers with
  preview text and deterministic counters (Beacons ignore moth armor).
- **Stick Swarm:** rear forts alternate light/heavy guard lanes (×0.4 / ×4
  markers, safe lane switches each fort); bases share one damage pool across
  occupied lanes; upgrade growth raised (2.0–2.35) so runs don't max the shop
  by 10 minutes — best bot `value` 43.1k vs `random` 41.8k, `onetrick` 2.7k.
- **Art:** shared `sprites.mjs` SVG symbol sheet (`<use>` + CSS vars) for
  stick figures; inline duplicate backgrounds removed so each backdrop is
  owned by one CSS layer. Host skin updated to token overrides.
- **Verified:** upstream `../idle-lab` 47 node tests pass; host `test:games`
  (9 sim + 10 Chromium/mobile Playwright), 10 WebKit/mobile-WebKit idle-lab
  checks, 578 Vitest, Vite build; balance sims in `npm run sim:games` show
  no random dominance and fewer saturated upgrades.


## Blueprint, targeting, palette & a11y pass (2026-12-19)

- **Factory:** Contract 5 unlocks Recycling: pick Foundry Charter (+12% value
  per level) or Logistics Charter (+20% extraction per level); resets shop,
  credits, doctrine and run contracts, keeps lifetime totals and blueprints.
  Contracts now count `runShipped` (old saves seed it from `totals.shipped`).
- **Defense:** per-socket `Target: First/Strong` toggle (Beacons still prefer
  bosses); target buttons updated with card labels/tooltips.
- **Axe-core:** added `@axe-core/playwright` + `e2e/idle-lab-a11y.spec.ts`,
  wired into `npm run test:games`. Fixed visible-text/accessible-name
  mismatches by dropping redundant aria-labels (button text carries the name).
- **Palette/art:** `docs/games/PALETTE.md` documents upstream + host tokens;
  backdrop ownership stays one CSS layer per scene; `ASSETS.md` updated.
- **Tests:** upstream `../idle-lab` node tests pass; `npm run test:games`
  (sim + idle-lab + a11y Playwright) pass; full unit/build/WebKit checks.


## Splitting nights & formation orders (2026-12-19)

- **Mothlight:** fourth endless modifier Splitting night — downed moths spawn
  two frail `splitling` enemies (distinct smaller render); Flare splash is the
  answer; cycle is now Swift/Armored/Dense/Splitting every four nights.
- **Stick Swarm:** Swarm/Shieldwall/Vanguard formation orders with HP/speed/
  damage trade-offs for newly spawned units, order note + pressed state; host
  bot/environment actions added. Value bot picks Vanguard early then Shieldwall;
  fixed-order sims: Shieldwall/Vanguard clear ~236–239s vs Swarm 245s.


## Cadence & asset conventions (2026-12-19)

- Added `docs/games/SPRITES.md` (SVG symbol sheet/animation conventions and
  escalation thresholds), `docs/games/SFX.md` (WebAudio recipe bank + victory
  cue + no-music-loop decision), `docs/games/PLAYTEST.md` (weekly/monthly
  checklist) and `docs/plans/engine-decision-gate.md` (evaluated: stay vanilla).
- Added `scripts/games-weekly.sh` / `npm run games:weekly` for the automated
  weekly pass; real-iPhone and monthly review remain manual.
- Upstream `idle-lab` added the `victory` SFX recipe and uses it when Stick
  Swarm wins.
