# Games assets & licenses log

Every third-party asset (art, audio, font, data) used by `/games/` must be
listed here with its source and license. Prefer procedural assets; the
current Idle Lab games use no third-party files.

| Asset | Where | Source / attribution | License | Notes |
|---|---|---|---|---|
| Biblical Hebrew excerpt data (`biblical-hebrew.mjs`) | `frontend/games/biblical-hebrew.mjs` | Westminster Leningrad Codex (public domain) via Open Scriptures Hebrew Bible; glosses/exercises original; OSHB lemma/morphology | WLC public domain; OSHB CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/) | Cantillation removed for playtest pack. Attribution printed in the games footer. |
| Salvage yard / Mothlight forest / Siege valley backdrops | `frontend/game-ui/*.svg` | Original hand-written SVG for ScriptureEngine | Project-owned | No external icon packs. |
| Factory/Mothlight/Swarm vector art & JS-drawn figures | `frontend/games/**/game.mjs`, `*.css`, `frontend/game-ui/game-ui.css` | Original code | Project-owned | Shapes/SVG inline, no raster assets. |
| Stick-swarm character sprite sheet | `frontend/games/sprites.mjs` | Original hand-authored SVG `<defs>` symbols (runner/shield/captain) | Project-owned | Instantiated with `<use>`; themed via CSS custom properties. |
| Scene backdrops (one owner each) | `frontend/game-ui/{salvage-yard,mothlight-forest,siege-valley}.svg` via CSS background | Original hand-written SVG | Project-owned | Inline duplicate background layers removed; games keep a CSS fallback when standalone. |
| Sound effects | `frontend/games/effects.mjs` | Synthesized at runtime with WebAudio oscillators/noise | Project-owned | No audio files; no network fetch. |
| Fonts | system / project fonts in `frontend/public/fonts` | Project font pipeline | See project font license notes | Games use system stack + existing Hebrew font. |

Rules:
- No runtime requests to external asset hosts (games must work offline).
- Any new file (sprite sheet, music loop, font, tilemap) needs a row above
  before it merges; keep license text next to the file when required.
- If AI image generators are ever used for reference, redraw and record
  inspiration only; never ship generated outputs whose training/license
  terms are unclear.
