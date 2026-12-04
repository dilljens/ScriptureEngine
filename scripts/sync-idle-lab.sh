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
    index.html app.mjs lab.mjs biblical-hebrew.mjs style.css \
    factory/game.{mjs,css} defense/game.{mjs,css} reverse-defense/game.{mjs,css} \
    | tar -xf - -C "$stage"

# Apply the host title, return link, and visible text attribution.
python3 - "$stage/index.html" <<'PY'
from pathlib import Path
import sys

page = Path(sys.argv[1])
html = page.read_text(encoding="utf-8")
for original, replacement in (
    ("<title>Idle Lab</title>", "<title>Idle Lab · ScriptureEngine</title>"),
    ('<main class="lab">', '<main class="lab">\n    <p><a href="/">← Back to ScriptureEngine</a></p>'),
    ('    <noscript>', '    <p class="lab-foot">Hebrew excerpts: public-domain WLC, with cantillation removed. Lemma data: '
     '<a href="https://github.com/openscriptures/morphhb">Open Scriptures Hebrew Bible</a> '
     '(<a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>).</p>\n    <noscript>'),
):
    if html.count(original) != 1:
        raise SystemExit(f"Idle Lab markup changed; update the ScriptureEngine integration: {original}")
    html = html.replace(original, replacement, 1)
page.write_text(html, encoding="utf-8")
PY
printf '%s\n' "$rev" > "$stage/UPSTREAM_REVISION"
mkdir -p "$root/frontend/games"
cp -R "$stage/." "$root/frontend/games/"
