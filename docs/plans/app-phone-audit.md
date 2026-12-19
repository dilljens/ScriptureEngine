# App-wide phone audit (320–430 px)

Audited the main ScriptureEngine app (not just `/games/`) at 320×700 and
390×844 with Playwright: horizontal overflow, off-viewport elements,
clipped text, truncated labels, fixed bottom-nav overlap, modal scroll, and
menu/route smoke tests. Fixes:

- **Work view at 320 px** scrolled 3 px sideways: the `w-48` book filter
  input overflowed the row. The row now wraps and the input goes full-width
  on phones (still `w-48` from `sm:` up).
- **Bottom nav at 320 px** truncated "Memorize" to "Memor…". Tighter icon
  padding and 10 px label below 380 px; all six labels fit.
- **Mobile top bar** could truncate `🧠 Memorize` to `🧠 Mem…`; compact labels
  now strip the leading emoji so the word fits.
- **Hebrew curriculum**
  - Placement CTA title and Continue Learning title were `truncate`d; now wrap.
  - Node rows used single-line `truncate` for title/description/locked
    prerequisite; now wrap to 2 lines.
  - Category filter rail hid categories off the right edge on phones; now wraps.
- **Scroll feed**
  - Sort / community chips wrapped instead of clipping at 320 px.
  - Topic lane chips are a `<select>` on phones (no clipped rail) and wrap on
    desktop.
- **Chat composer at 320 px** left only ~120 px for the message input; on
  phones the input now takes a full row with the mode/response/Send controls
  below (single row from `sm:` up). Placeholder shortened so it fits.
- **Layers menu** (`Menu → Layers` / More drawer → Layers) set state but
  `LayersPopover` was never mounted — clicking did nothing. Mounted fixed
  below the top bars (z-70), click-outside and Escape close; toggles work.
- **Hebrew lesson console 404**: letters/vowels fetched
  `/api/v1/hebrew/image/<glyph>`; image lookup now only runs for `word`
  lessons.
- **Structure modal**: added Escape-to-close, 44 px labelled close button,
  and a viewport-aware max-height so it scrolls above the bottom nav.
- **Settings modal** max-height accounts for the bottom nav/safe area on
  short phones (`calc(100dvh-7.5rem)`), verified internal scroll reaches the
  last control above the nav.

Verified: 320/360/390/430 audits show no horizontal scroll, no off-viewport
elements, and no clipped menu labels; every More-drawer destination loads
without page errors or console errors; 39 targeted Playwright checks (chat,
tabs, Hebrew lesson order, memorize preview, no-pinch), 578 Vitest tests and
the Vite build pass. Pre-existing stale e2e specs (old "Review" tab label,
duplicate `h1` strict selectors, old search input placeholders) remain
out of scope for this app fix.
