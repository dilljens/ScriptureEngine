#!/usr/bin/env bash
# Vendor only the browser runtime from a committed Idle Lab revision.
# Usage: bash scripts/sync-idle-lab.sh [path-to-idle-lab] [revision]
set -euo pipefail
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
source_repo=${1:-"$root/../idle-lab"}
rev=$(git -C "$source_repo" rev-parse --verify "${2:-HEAD}^{commit}")
stage=$(mktemp -d)
trap 'rm -rf -- "$stage"' EXIT

git -C "$source_repo" archive "$rev" -- \
    index.html app.mjs lab.mjs biblical-hebrew.mjs style.css effects.mjs sprites.mjs \
    factory/game.{mjs,css} defense/game.{mjs,css} reverse-defense/game.{mjs,css} \
    | tar -xf - -C "$stage"

# Apply ScriptureEngine's host chrome, visual skin, and study ordering.
python3 - "$stage" <<'PY'
from pathlib import Path
import sys

stage = Path(sys.argv[1])


def apply(filename, replacements):
    path = stage / filename
    text = path.read_text(encoding="utf-8")
    for original, replacement in replacements:
        if text.count(original) != 1:
            raise SystemExit(f"Idle Lab {filename} changed; update the ScriptureEngine integration: {original}")
        text = text.replace(original, replacement, 1)
    path.write_text(text, encoding="utf-8")


apply("index.html", (
    ('initial-scale=1, viewport-fit=cover', 'initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover'),
    ("<title>Idle Lab</title>", "<title>Idle Lab · ScriptureEngine</title>"),
    ('<main class="lab">', '<main class="lab">\n    <p><a href="/">← Back to ScriptureEngine</a></p>'),
    ('  <link rel="stylesheet" href="reverse-defense/game.css">',
     '  <link rel="stylesheet" href="reverse-defense/game.css">\n  <link rel="stylesheet" href="../game-ui/game-ui.css">'),
    ('    <noscript>', '    <p class="lab-foot">Hebrew excerpts: public-domain WLC, with cantillation removed. Lemma data: '
     '<a href="https://github.com/openscriptures/morphhb">Open Scriptures Hebrew Bible</a> '
     '(<a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>).</p>\n    <noscript>'),
))
apply("app.mjs", (
    ("import { entries, opening, transfer } from './biblical-hebrew.mjs';",
     "import { entries, opening, transfer } from './biblical-hebrew.mjs';\n"
     "import { nextStudyPrompt } from '../game-ui/study-order.mjs';\n"
     "import { lockPageZoom } from '../src/lib/page-zoom.js';\n\nlockPageZoom();"),
    ('const cursor = { passages: 0, words: 0, check: 0 };\n', ''),
    ('  card = deck[cursor[mode] % deck.length];',
     '  card = nextStudyPrompt(deck, lab.data.study, answered ? card : null);'),
    ('  else { cursor[mode]++; drawQuestion(); }', '  else drawQuestion();'),
))
PY
printf '%s\n' "$rev" > "$stage/UPSTREAM_REVISION"
mkdir -p "$root/frontend/games"
cp -R "$stage/." "$root/frontend/games/"
