# Games palette & tokens

The Idle Lab games are themed with CSS custom properties so shape markup stays
one source and the host can re-skin via tokens. Values here are the canonical
defaults; if you change a token, update this table and the relevant CSS file.

## Host / chrome (`frontend/game-ui/game-ui.css`)

| Token | Value | Role |
|---|---|---|
| `--bg` | `#15181a` | page background (default host skin) |
| `--surface` | `#202629` | panels, cards, bottom nav |
| `--line` | `#495659` | borders / dividers |
| `--fg` | `#f3ede3` | primary text |
| `--muted` | `#bdc1bc` | secondary text |
| `--accent` | `#eabc79` | active tabs, links, highlights |
| `--display` | `ui-monospace, Consolas, monospace` | game title font |
| defense `--bg/--surface/--accent` | `#151e18` / `#222d24` / `#efc780` | Mothlight skin |
| swarm `--bg/--surface/--accent` | `#211d19` / `#312a22` / `#efc078` | Stick Swarm skin |

Standalone upstream defaults live in `frontend/games/style.css`
(`--bg #0d151d`, `--surface #15232f`, `--line #324858`, `--fg #f2f6f7`,
`--muted #adbeca`, `--accent #87e4c8`; per-game accent overrides for defense
`#ffd884` and swarm `#b3c8ff`).

## Orbital Junkyard — factory (`frontend/games/factory/game.css`)

Upstream defaults: `--ojf-bg #0b1020`, `--ojf-panel #151c33`,
`--ojf-panel-2 #1b2442`, `--ojf-line #2a355c`, `--ojf-text #e8ecff`,
`--ojf-muted #9aa7cc`, `--ojf-teal #5eead4`, `--ojf-amber #ffc266`,
`--ojf-pink #ff7aa8`, `--ojf-blue #8fa8ff`.

Host skin overrides (`game-ui.css`): `--ojf-line #555a54`,
`--ojf-panel #282d2d`, `--ojf-panel-2 #343735`, `--ojf-text #f0eadb`,
`--ojf-muted #c1c5ba`, `--ojf-teal #a9caaa`, `--ojf-amber #eac081`,
`--ojf-blue #b9c9d7`, `--ojf-pink #dc9b76`; panel background `#232725`.
Stage accents map gather→teal, sort→amber, ship→pink.

## Mothlight — defense (`frontend/games/defense/game.css`)

Upstream defaults: `--mtl-ink #eef1ff`, `--mtl-muted #a9b1d6`,
`--mtl-night #0b1029`, `--mtl-panel rgba(24,33,66,.82)`,
`--mtl-amber #ffcf5c`, `--mtl-mint #6fe3c4`, `--mtl-rose #ff7ab8`,
`--mtl-line rgba(169,177,214,.22)`.
Host overrides: `--mtl-ink #fcf2d7`, `--mtl-muted #d0d9c7`,
`--mtl-line #686a51`, `--mtl-mint #b5d3ad`, `--mtl-rose #ecab8a`,
`--mtl-panel #293328`; root background `#222a21`.
Tower colors are data-driven in `game.mjs`: Lamp `#ffcf5c`, Beacon `#6fe3c4`,
Flare `#ff9a5c`; toll/buff chips use amber/mint/rose.

## Stick Swarm (`frontend/games/reverse-defense/game.css`)

Upstream defaults: `--ss-ink #233029`, `--ss-paper #f7f3e4`,
`--ss-line #b9cabd`, `--ss-accent #b5542e`, `--ss-moss #3d6248`;
sprite tokens: `--ss-head-fill #241c19`, `--ss-shield-fill #8fb0a0`,
`--ss-shield-opacity .55`, `--ss-cape-fill var(--ss-accent)`,
`--ss-blade-stroke var(--ss-ink)`.
Host overrides: `--ss-ink #f7ecd5`, `--ss-paper #302922`,
`--ss-accent #efba70`, `--ss-moss #d0b99d`; sprite colors `--ss-head-fill
#241c19`, `--ss-shield-fill #b56d46`, `--ss-shield-opacity 1`,
`--ss-blade-stroke #211b18`.

## Rules

- New color → add/update a token here and use `var(--token)`; avoid ad-hoc
  hex in `game.mjs` markup except data-driven entity colors (document those).
- Verify automated a11y (`e2e/idle-lab-a11y.spec.ts`, axe-core) after palette
  changes; keep tap-target and contrast checks green.
- Sprites live in `frontend/games/sprites.mjs`; theme via the `--ss-*` tokens
  above rather than editing `<use>` shadow markup.
