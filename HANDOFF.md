# Handoff: WebKit / Safari verification pass

Repo: `/home/dillon/_code/scriptureengine` (branch `main`, last committed `3c36da4`).

Read this before changing anything. Most of this session's work is **uncommitted**
(69 modified/untracked paths). Do not `git checkout`/reset them. Do **not** touch
`docs/wiki/wiki-metadata.json` — it is an unrelated pre-existing modification.

The WebKit / iPhone-Safari verification pass described below is **complete**
(see "WebKit verification — DONE" at the top). This doc is kept as the record
of what was checked; the remaining open items are under "After WebKit
verification".

## WebKit verification — DONE (this pass)

- WebKit projects added to `frontend/playwright.config.ts`: `webkit` (1280×800)
  and `mobile-webkit` (390×844, `isMobile`, `hasTouch`). The config prepends the
  local WPE dependency libs (`~/.cache/ms-playwright/webkit-deps/usr/lib` and
  `.../x86_64-linux-gnu`) to `LD_LIBRARY_PATH` when present — required on this
  Arch/CachyOS host because system ICU is 78 while WebKit expects ICU 74.
- New durable audit spec `frontend/e2e/app-webkit-audit.spec.ts` (runs only on
  webkit/mobile-webkit): reader + bottom-nav labels + top-bar title + tab
  switcher at 320/390; Layers popover desktop Menu and phone More drawer
  (viewport fit, 360px internal scroll, toggle, Escape/outside close); More
  drawer tiles + every destination; Settings/Structure modal heights, scroll,
  slider/dark mode, Escape/close; chat composer, Scroll feed topic/sort/Posts,
  Hebrew lesson + no glyph-image 404s, Memorize review; command palette
  reference jump + full-text results fit; Hebrew scholar word popup; trusted
  WebKit input fallback (isMobile:false touch context: real `mouse.wheel`
  scroll, trusted ctrl-wheel prevented by the zoom lock, `touchscreen.tap`).
- Fixes found by the WebKit pass:
  - `ChatPanel.jsx`: first draft edit after creating a fresh chat could be
    dropped when WebKit delivered `input` before the `sessionRef` sync effect.
    `saveDraft` now falls back to the state `sessionId`.
  - `src/lib/page-zoom.js`: a **real WebKitGTK touchscreen pinch zoomed the
    app** despite `user-scalable=no`, meta `maximum-scale=1`, CSS
    `touch-action: pan-x pan-y`, and synthetic `gesturestart` checks. Added
    non-passive document `touchstart`/`touchmove` listeners that
    `preventDefault()` only when `touches.length > 1`; single-finger native
    scrolling/taps stay untouched. Verified with real XInput2 touch injection
    (see `scripts/webkitgtk-smoke.py --real-touch`): `/` and `/games/` swipe
    scroll (`scrollY≈451`), both refuse pinch zoom (`visualViewport.scale`
    stays 1), while a control page without the lock zooms to `2.556`.
  - `ToggleProvider.jsx`: `LayersPopover` was missing `translitScheme` and
    `hebrewDisplayMode` from its `useToggles()` destructure (opening Layers with
    a non-English display language crashed the popover), and outside-click close
    was gated on the optional `buttonRef` being attached (never was) so clicking
    away never closed it. Both fixed.
  - `VerseBlock.jsx` / `ChapterView.jsx`: chapter verse objects have no `id`, so
    `word-click` matched every verse block (13 duplicate popups + 13
    `/api/v1/read-along/undefined` 404s per tap) and Scholar mode dispatched
    `word-click` without rendering `WordPopup`. VerseBlock now receives
    `verseId={book.chapter.verse}` and Scholar renders the popup.
  - `ScrollView.jsx`: failed limitless-feed pages could merge duplicate units and
    trigger React duplicate-key console errors; verse keys now include the list
    index (removes the flaky warning during the WebKit audit).
  - Test-only: `idle-lab.spec.ts` detects any `mobile*` project and waits for
    the Defense push button to become enabled (wave 1 clears after ~13s);
    `mobile-no-pinch.spec.ts` runs its mobile assertions on `mobile-webkit`
    (gesture-lock fallback + Chromium-only CDP pinch test, plus a WebKit-safe
    gesture/zoom-wheel test).
- Results after fixes: `frontend` 578 Vitest pass, `vite build` pass; 164
  targeted Playwright checks passed across all four projects (before adding the
  trusted-input test); `app-webkit-audit.spec.ts` now passes 8/8 on both
  WebKit projects (16 passed); `npm run test:games` passes (9 node tests + 10
  idle-lab Chromium checks). WebKit caveat: Playwright WebKit has no CDP
  session, cannot construct `Touch`, and rejects mouse wheel when `isMobile` is
  on, so native two-finger pinch and a real touch drag could not be driven.
  Covered instead: Safari gesture lock/viewport meta + `visualViewport.scale ===
  1`, trusted wheel scroll + tap + ctrl-wheel lock in an `isMobile:false` touch
  context (audit test above), and scrollability. Also added an optional
  system-WebKit smoke: `scripts/webkitgtk-smoke.py` (`npm run test:webkitgtk`)
  launches Xvfb + `WebKitWebDriver` (WebKitGTK 2.54.2), loads the app at a
  390px window, verifies no overflow, trusted wheel scroll on `/` and `/games/`,
  and a trusted pointer tap on the Memorize nav (passes; skips if tools absent).
  Real touch is now automated too: `--real-touch`
  (`npm run test:webkitgtk:touch`) starts an isolated Xorg with the `dummy`
  video driver + `inputtest` touch driver and injects real XInput2 one-finger
  swipes, taps and two-finger pinches. It requires Xorg + `inputtest_drv.so`
  (xorg-server) and a compatible `dummy_drv.so` (xf86-video-dummy; on this
  Arch host `--download-dummy` caches ABI-25 0.4.1-3 under
  `~/.cache/scriptureengine/xorg-dummy`). Passing result: reader/games swipe
  scroll, pinch stays scale 1 on both, unlocked control page pinches to 2.556.
  WebKitGTK WebDriver's own `pointerType:"touch"` is still aliased to mouse
  (`ENABLE(WEBDRIVER_MOUSE_INTERACTIONS)`), hence the inputtest route.

## Environment

- Dev servers may already be running: API `http://127.0.0.1:5174`, Vite
  `http://127.0.0.1:5176` (root user `dillon`). If not:
  - `python3 -m uvicorn web.server:app --port 5174 --host 127.0.0.1`
  - `cd frontend && npx vite --port 5176 --host 127.0.0.1`
- Playwright is `@playwright/test` 1.61 in `frontend/`. Browser cache currently
  contains `chromium-*` and `webkit-2311` under `~/.cache/ms-playwright`.
  Install/check: `cd frontend && npx playwright install webkit` (and
  `npx playwright install-deps webkit` if system libs are missing).
- Existing npm test scripts set `PLAYWRIGHT_CHROMIUM_HEADLESS_MODE=1`; keep
  using that prefix or the npm scripts.
- `frontend/playwright.config.ts` now defines `chromium`, `mobile-chromium`,
  `webkit` (1280×800) and `mobile-webkit` (390×844, `isMobile`, `hasTouch`).
- `frontend/games/` is vendored from `/home/dillon/_code/idle-lab`
  (unrelated repo). Host pin: `frontend/games/UPSTREAM_REVISION` =
  `120bc62631bdc32261f6fcde791d722e60e643b9`. That commit exists only in the
  local `../idle-lab` clone (not pushed). Re-vendor with
  `bash scripts/sync-idle-lab.sh ../idle-lab <commit>` — the script now
  includes `effects.mjs`. Do not edit `frontend/games/` directly for logic.

## What to verify in WebKit

### Main app (`/`, responsive)
Test at **390×844** and **320×700** (and desktop 1280×900 for menus/dialogs).
Check: no horizontal overflow, no elements off the right edge, no obviously
clipped text, fixed bottom nav never covers the last controls, and no page or
console errors.

1. **Reader:** chapter (Isaiah 6) header, sticky bars, content reading, scroll,
   display-language select, bottom nav (Read/Chat/Hebrew/Scroll/Memorize/More).
2. **Bottom nav at 320 px:** labels must all fit — recent change shrunk icon
   padding/font at <380px so `Memorize` isn't `Memor…`.
3. **Mobile top bar:** active tab title (especially `Memorize`) fits at 320px;
   leading emoji is stripped from compact labels (`App.jsx`).
4. **Tabs switcher / Study tabs dialog:** open via `Switch tabs`, switch tabs,
   check the dialog is not clipped by the bottom nav, close via ×.
5. **Layers popover** (recently fixed — it was not mounted before):
   - desktop: `☰ Menu ▾ → 🎨 Layers`; phone: `More options → Layers`.
   - It renders fixed below the top bars (wrapper in `App.jsx`:
     `fixed top-12 sm:top-20 right-2 sm:right-4 z-[70]`), max height 360px,
     internal scroll. Check positioning, scroll, Escape/outside-click close,
     and that toggling a switch (e.g. `Footnotes (LDS Notes)`) works.
   - `LayersPopover` lives in `frontend/src/components/ToggleProvider.jsx`.
6. **Settings modal** (`More → Settings` or desktop gear): reduced max-height
   `calc(100dvh-7.5rem)` / `sm:max-h-[85vh]`; verify internal scroll reaches
   the last control and the bottom sits above the fixed bottom nav. Check
   font-size slider and dark-mode toggle.
7. **Structure modal** (`More → Structure`): newly added Escape close,
   `Close structure` button, viewport-aware `calc(100dvh-7.5rem)` max height.
8. **More drawer** (`More options`): all tiles render, items open: Placement,
   Paths, Articles, Wiki, Studies, Learn, Games, Layers, Structure, History,
   Settings, Dark; backdrop/Escape close.
9. **Chat tab:** composer layout changed — input is `basis-full` on <sm with
   mode / response / Send on a second row; Send pushed right. Verify no
   overflow, placeholder fits, and existing chat tests still pass.
10. **Scroll tab:** sort chips now wrap, topic lanes are a `<select>` below
    `md:` and wrapped chips on desktop. Verify feed load (~2s), select topic,
    sort, Posts switch.
11. **Hebrew tab:** filter chips now wrap instead of horizontally scrolling;
    placement CTA / Continue Learning titles wrap; lesson rows use 2-line
    clamp. Open `Continue →` (Aleph) and verify lesson view loads and no
    `/api/v1/hebrew/image/א` 404 (image lookup now only runs for
    `node.category === 'word'`).
12. **Memorize tab:** list, preview card line-clamp, `Start Review`.
13. **Command palette / search** (`/` key or search button): type `gen 1:1`
    + Enter, and a full-text query; check results panel sizing in WebKit.
14. **No-pinch / zoom lock:** existing spec `mobile-no-pinch.spec.ts` should
    still hold in a touch context; check one-finger scroll.
15. Optional smoke: word popup (switch display language to Hebrew, tap a word),
    Wiki view, Studies/Paths/Articles views.

### Idle Lab (`/games/`, `/games/?playtest`)
All three games at 320/390 and desktop; recent pass added depth + FX:
- **Factory (Orbital Junkyard):** delivery contract card, 4 upgrade buttons
  (Tug fleet, Sorting rig, Furnace line, Cargo bays), doctrine choices; at
  ≤359px stage cards are single-column; labels must not split mid-word.
- **Defense (Mothlight):** Push/Farm, 3 tower buttons per socket (Lamp,
  Beacon, Flare), upgrade, next-wave preview, sound toggle; check layout and
  click flow.
- **Stick Swarm:** route buttons, **Rally!** button, upgrades; at ≤420px the
  upgrade grid is 2 columns so names don't wrap mid-word. Check unit scale and
  base labels at 320.
- **Shared phone checks** (existing Playwright test `idle-lab.spec.ts` checks
  these on Chromium): no sideways scroll, all visible buttons ≥ 44×44 px,
  no off-viewport elements, footer clears fixed `.lab-tabs`.
- **WebKit-specific:** WebAudio unlock (SFX only created/resumed on user
  gesture in `effects.mjs`; sound toggle in header), **SVG WAAPI FX**
  (`floatText`/`burst` animate `<g>`/`text` CSS transforms; shake class) —
  make sure nothing throws or leaves stuck text in WebKit; check
  `prefers-reduced-motion` disables motion; CSS `color-mix()`, `dvh`,
  `overflow-x: clip`.
- `/games/?playtest` exposes `Test: +1 minute` and uses a separate save key.

## Useful commands

```sh
# Chromium baseline (already passing)
cd frontend && npm run test:unit
cd frontend && npm run build
npm run test --prefix frontend -- --project=chromium --project=mobile-chromium \
  study-tabs.spec.ts chat-usability.spec.ts chat-streaming.spec.ts \
  memorize-preview.spec.ts mobile-no-pinch.spec.ts hebrew-lesson-order.spec.ts idle-lab.spec.ts

# WebKit (projects are in playwright.config.ts now)
cd frontend && npx playwright test --project=mobile-webkit e2e/idle-lab.spec.ts --reporter=list
cd frontend && PLAYWRIGHT_CHROMIUM_HEADLESS_MODE=1 npx playwright test \
  --project=webkit --project=mobile-webkit e2e/app-webkit-audit.spec.ts

# Optional system-WebKitGTK trusted-input smoke (needs WebKitWebDriver + Xvfb)
npm run test:webkitgtk

# Optional real XInput2 touchscreen smoke (Xorg dummy + inputtest driver;
# add --download-dummy once on Arch if xf86-video-dummy isn't installed)
npm run test:webkitgtk:touch
```

Existing specs to reuse: `frontend/e2e/idle-lab.spec.ts` (includes phone layout
at 320 & 390), `study-tabs.spec.ts`, `chat-usability.spec.ts`,
`chat-streaming.spec.ts`, `memorize-preview.spec.ts`,
`mobile-no-pinch.spec.ts`, `hebrew-lesson-order.spec.ts`,
`hebrew-card-media.spec.ts`, `e2e/hebrew-question-types.spec.ts`.

`frontend/playwright.config.ts` `webServer` starts API + Vite automatically if
not already running (`reuseExistingServer: !CI`). Mobile-chromium project is
375×667, iPhone-ish checks may set `page.setViewportSize` explicitly.

## Known pre-existing failures — do not chase in this pass

Many older Chromium e2e specs fail because they predate recent UI refactors
(not because of the phone fixes):
- `settings.spec.ts`, `toggles.spec.ts`, `connections.spec.ts`, `tsk.spec.ts`,
  `search.spec.ts`, `footnotes.spec.ts`, `navigation.spec.ts`, `dc.spec.ts`,
  `wiki.spec.ts`, `mobile.spec.ts`, `hebrew-learn.spec.ts` — stale selectors:
  `locator('h1')` strict violation (two in-DOM h1s: desktop header + hidden
  mobile header), old "Review" tab label (now Memorize), old "Learn" view
  (now Scroll), old search input placeholder, old menu patterns.
- `hebrew-question-types.spec.ts` expects `p[lang="he"]`; current
  `HebrewPrompt` renders `span[lang="he"]`.
- `emet-play.spec.ts`, `iphone-fit.spec.ts` are slow/outdated flows.
Do not spend this pass fixing those unless a WebKit failure reveals a genuine
app bug.

## Current verification already done (Chromium)

- `frontend`: **578 Vitest pass**, `vite build` passes.
- 39 targeted Playwright checks pass (chat-usability, chat-streaming,
  study-tabs, memorize-preview, mobile-no-pinch, hebrew-lesson-order) across
  chromium + mobile-chromium.
- `idle-lab.spec.ts`: 10 checks pass across both Chromium projects (including
  320 & 390 phone layout: 44px targets, no overflow, no mid-word labels, footer
  clears tab bar).
- App-wide Chromium audit at 320/360/390/430: no horizontal overflow, no
  off-viewport elements (outside intentional scroll containers), menu
  destinations load with no console errors; settings/structure scroll above
  nav; Layers toggles work; Hebrew lesson image 404 gone.
- Backend (earlier this session, no backend edits since): full non-slow suite
  `590 passed, 1 skipped, 25 deselected` (excluding
  `tests/test_api.py::TestHebrewRoutes::test_hebrew_fsrs_review`); targeted
  `tests/test_hebrew_reading.py tests/test_hebrew_quiz_modes.py
  tests/test_openapi_snapshot.py tests/chat_background_jobs_test.py` pass.
- `../idle-lab`: `node --test` **43 pass**.
- Game simulator: `npm run test:games` (root) passes; `node scripts/sim-games.mjs`
  works (~19s all bots; `--no-rl` for heuristics only).

## What is in the uncommitted batch (for context)

1. **Hebrew learning / cards / media**
   - `web/routes/hebrew.py`, `web/lib/jobs.py`, tests: lookup dedup without
     FSRS grading, word mining with verse lemma, Hebrew-script validation,
     drill/quiz context, reading recommendations (`/hebrew/reading-next`),
     final-letter glyph patch. Frontend: `HebrewCardVisual.jsx`,
     `src/lib/hebrew-card-media.js`, `HebrewLearnView.jsx`,
     `HebrewLessonView.jsx`, `CardRenderer.jsx`, `AnkiReview.jsx`,
     `HebrewQuiz.jsx`, `QuizCard.jsx`, `HebrewVerbDrill.jsx`,
     `WordTilesView.jsx`, `card-factory.js`, `hebrew-utils.js`.
   - Local review tool: `frontend/hebrew-media-audit.html`,
     `frontend/src/hebrew-media-audit/`, `frontend/vite.media-audit.config.mjs`,
     `frontend/audit-tests/`, `scripts/hebrew-media-inventory.mjs`,
     `scripts/audit-hebrew-card-media.mjs`, docs `docs/hebrew-media-review.md`,
     `docs/hebrew-deck-comparison.md`.
   - Data scripts: `scripts/seed_pronunciation_guides.py` (101 guides seeded in
     local `data/memorize.db`; DB is gitignored),
     `scripts/patch_final_letter_glyphs.py` (patch needed on prod DB at deploy).
2. **Randomized study presentation**
   - `frontend/src/lib/previewMask.js` (random subset, same count; dice reshuffle),
     `quiz-grading.js` (`shuffled`), option shuffles in CardRenderer/HebrewQuiz/
     QuizCard/HebrewQuizCard, `hebrew-practice-order.js` (random staged pair),
     `WordTilesView.jsx` tie shuffle; tests updated in `__tests__`.
3. **Idle Lab quality pass** (vendored from `../idle-lab` `120bc62`)
   - `frontend/games/*` re-synced (contracts + cargo bays; Flare tower, endless
     nights, wave preview; Rally + War banner/captains; `effects.mjs` WebAudio
     SFX + SVG floaters/bursts/shake/pop; sound toggle).
   - Host skin/layout: `frontend/game-ui/game-ui.css` (phone grids, 44px
     buttons, mid-word wrap fixes, defense desktop layout, scroll padding).
   - `scripts/sync-idle-lab.sh` updated to archive `effects.mjs`.
4. **Game bots / RL / workflow**
   - `scripts/games/{envs,bots,run,rl,sim.test}.mjs`,
     `scripts/sim-games.mjs`, `scripts/screenshot-games.mjs`; root
     `package.json` scripts (`sim:games`, `test:games`, `screenshots:games`).
   - Docs: `docs/games/{GAME-BRIEF,ASSETS,AGENTS}.md`,
     `docs/plans/llm-game-dev-practices.md`, `docs/plans/idle-lab-quality.md`.
   - Bots: idle/random/one-trick/greedy/spender/rate/balanced/turtle/smart/
     value/human/planner + RL `rl-q` (tabular Q-learning), `rl-reinforce`,
     `rl-cem` (best overall).
5. **App-wide phone audit fixes**
   - `App.jsx` (LayersPopover mounted; compact label strips emoji),
     `MobileBottomNav.jsx` (320 labels), `WorkView.jsx` (input wraps at 320),
     `HebrewLearnView.jsx` (wrap chips/titles/rows),
     `HebrewLessonView.jsx` (image only for word lessons),
     `ScrollView.jsx` (wrap sort/community chips, mobile topic select),
     `ChatPanel.jsx` (mobile composer rows + shorter placeholder),
     `StructureModal.jsx` (Escape + close button + max-height),
     `SettingsPanel.jsx` (max-height above nav),
     `docs/plans/app-phone-audit.md`.

## After WebKit verification

1. ~~Fix any WebKit-specific regressions; re-run tests.~~ Done — see the top section.
2. ~~Report exact commands/results and caveats.~~ Done — see the top section.
3. Do not commit or deploy unless asked. When committing later: stage only the
   session files; leave `docs/wiki/wiki-metadata.json` untouched. If deploying
   later, read `docs/deployment.md`: API files via `scripts/deploy-api-code.sh ...`,
   frontend via `scripts/deploy-frontend.sh`, **never rsync `data/`**; prod DB
   seed/patch scripts may be needed (`seed_pronunciation_guides.py`,
   `patch_final_letter_glyphs.py`). `../idle-lab` commit `120bc62` is local only
   (push it if the vendored pin needs to reproduce from GitHub).
4. Larger open items (not part of WebKit pass): unified daily-session scheduler
   (Hebrew Track G), reading recommendation UI/completion checks, grammar
   pilots/audio coverage, games Phase 2+ depth iterations and optional engine
   gate, game a11y axe check + palette tokens.


## Follow-up pass: game depth, sprite sheet, game-making skill (2026-12-19)

- Upstream `/home/dillon/_code/idle-lab` commit `3962f169c13d3379c4f8dda2bcd71a9ac358d54c`
  synced to `frontend/games` (`UPSTREAM_REVISION` updated): factory bins/doctrine
  depth, defense endless modifiers (Swift/Armored/Dense with armor counters),
  swarm alternating guard lanes/shared fort damage pool/steeper upgrade curves,
  shared `sprites.mjs` SVG symbol sheet, single-owner CSS backdrops.
- Host: `scripts/game-ui/game-ui.css` token overrides for sprite vars; updated
  `scripts/games/envs.mjs` / `bots.mjs` (new costs/rates, lane-guard route picking);
  `scripts/sync-idle-lab.sh` now archives `sprites.mjs`; docs/brief/asset log
  updated; `frontend/e2e/idle-lab.spec.ts` remains green.
- New axe-config skill: `skills/game-making/` (SKILL.md + 6 references), enabled
  in `axe.json`, listed in axe-config README. Validation passes skill integrity
  (pre-existing unrelated axe-config tests/warnings remain).
- Verification: `../idle-lab` `node --test` 47 pass; host `npm run test:games`
  9 node + 10 Playwright pass; idle-lab WebKit + mobile-WebKit 10 pass;
  `npm run test:unit` 578 pass; `npm run build` pass; `npm run sim:games --no-rl`
  shows value bot top on Swarm and fewer saturated upgrades; sprite `<use>`
  renders in browser (bbox non-zero). No commits made in scriptureengine.

## Second follow-up: Phase 1/2 close-out (2026-12-19)

- Upstream `idle-lab` pushed: `c23c6a3` depth/sprite pass, then `8bc6090c38d793be0d620422cf811e602302b0cf`
  (factory recycling blueprints, defense First/Strong tower targeting, compact
  route-duty labels, accessible-name cleanup); `UPSTREAM_REVISION` is `8bc6090`.
- Host: factory balance env now models blueprints/run-shipped contracts, defense
  env models targeting actions; `docs/games/PALETTE.md` added; `test:games`
  includes the new axe-core spec (`frontend/e2e/idle-lab-a11y.spec.ts`);
  `@axe-core/playwright` added to frontend devDependencies.
- `axe-config` skill commit `e0bb5558` added `skills/game-making/**` + README/axe.json;
  skill was also copied into the live `~/.config/opencode/skills/game-making`,
  `~/.pi/agent/skills/game-making`, and `~/.jcode/skills/game-making` dirs.
  Unrelated axe-config working changes (herdr/deploy/pi-policy) were left
  untouched and remain unpushed.
- Verified: upstream `node --test` 50 pass; `npm run test:games` 9 node + 12
  Playwright (10 idle-lab + 2 axe a11y) pass; idle-lab WebKit/mobile-WebKit
  12 pass (including axe); host Vitest 578 pass; Vite build pass; screenshot
  review desktop+phone after blueprints/targeting/route duties.
- Remaining: Phase 3 engine gate optional; Phase 4 sprite animation convention /
  music loop optional; Phase 5 weekly real-iPhone playtest + cadence; Swarm
  formation stances and defense splitter enemy deferred; long-standing
  Hebrew Track B/C/D/E + Track G scheduler, recommendation UI, grammar/audio
  coverage, and stale legacy e2e specs.


## Third follow-up: Splitting nights & formation orders (2026-12-19)

- Upstream `idle-lab` pushed `ea16f4b63d57a6118b5e8713a5ccb831b8d9a31b`
  (after `8bc6090`): Mothlight Splitting night modifier + splitling enemies;
  Stick Swarm Swarm/Shieldwall/Vanguard formation orders; README updated.
  `UPSTREAM_REVISION=ea16f4b`; host env/actions, sim tests, briefs and plan
  checkboxes updated.
- Verified: upstream node tests 52 pass; host `scripts/games/sim.test.mjs`
  9 pass; full game gates re-run after sync. Skill live copies unchanged.


## Fourth follow-up: Phase 3/4/5 close-out (2026-12-19)

- Engine gate evaluated in `docs/plans/engine-decision-gate.md`: no trigger hit,
  stay vanilla ES modules + SVG/DOM; Phaser/TS spike deferred.
- Phase 4: `docs/games/SPRITES.md`, `docs/games/SFX.md` (recipe bank + victory
  cue + explicit no-music-loop decision), `PALETTE.md`/`ASSETS.md` current.
- Phase 5: `docs/games/PLAYTEST.md` weekly/monthly checklist +
  `scripts/games-weekly.sh` (`npm run games:weekly`); human iPhone playtest
  remains manual.
- Upstream `idle-lab` pushed `3659b325c4ab191656e6bc525c18e48cf2888e4a`
  (victory SFX recipe); synced (`UPSTREAM_REVISION=3659b32`).
- Host/scripts/docs committed and pushed; remaining real work: manual iPhone
  playtest, monthly cadence, larger Hebrew Track B/C/D/E/G app roadmap,
  production deploy.
