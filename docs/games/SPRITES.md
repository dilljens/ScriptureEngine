# Sprite & animation conventions

The games are asset-light: hand-written SVG symbols + CSS custom properties +
WebAudio. No external image/sheet files at runtime. See `PALETTE.md` for tokens
and `ASSETS.md` for the licensing log.

## Symbol sheet rules

- Character/entity shapes live once in `frontend/games/sprites.mjs` inside a
  hidden `<svg class="lab-sprites"><defs><g id="lab-...">` block and are
  instantiated with `<use href="#id">`.
- Keep animated wrappers (`<g class="ss-body">`) in light DOM around `<use>`;
  CSS animations/opacity/transforms apply to that wrapper. Inside `<use>` only
  presentation attributes and CSS custom properties are reliable (no outer
  document descendant selectors across the shadow boundary).
- Theme with tokens (`--ss-head-fill`, `--ss-shield-fill`, `--ss-cape-fill`,
  `--ss-blade-stroke`, etc.) on the wrapper/root; change tokens in
  `PALETTE.md`, not shape markup.
- Use transforms/opacity for motion (translate/scale/rotate), never layout
  properties. Stagger phase with `nth-child` delays; keep bobbing subtle and
  disable all animation/transition under `prefers-reduced-motion: reduce`.
- New unit variants extend an existing symbol or add a new `<g id>`; keep
  `STICK_SPRITE` names in sync.

## Scene art ownership

- One CSS background layer per scene (`background: url('./*.svg')` in host
  `game-ui.css`, with an upstream gradient/grid fallback in `game.css`).
  Never keep hidden inline background art that the host CSS hides.
- Map entities (forts, towers, moths) are small SVG groups created/diffed by
  the game's `mount`/render; style via game CSS classes/tokens.

## Performance / escalation

At current scale (≤180 units + a few towers/moths/effects, a single idle
board) SVG/DOM is comfortably within budget and keeps accessibility/debugging
simple. Escalate to Canvas/WebGL or a real engine only at the decision gate in
`docs/plans/engine-decision-gate.md` (e.g. >~300 lines of sprite/physics/
tilemap plumbing, hundreds of animated sprites, or sustained <60fps on phone).
