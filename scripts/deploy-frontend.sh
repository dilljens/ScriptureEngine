#!/usr/bin/env bash
# Publish only the Vite frontend. No service reloads, API files, or data writes.
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."

host=ubuntu@40.160.241.74
remote=/var/www/scripture/frontend
origin=https://scriptureengine.org

NODE_OPTIONS="--max-old-space-size=8192${NODE_OPTIONS:+ $NODE_OPTIONS}" npm run build --prefix frontend
cd frontend/dist

backup=$(ssh -o BatchMode=yes "$host" "mktemp -d '$remote/rollback.XXXXXXXX'")
printf 'Rollback copies: %s:%s\n' "$host" "$backup"
sync=(rsync -az --checksum --backup "--backup-dir=$backup" -e 'ssh -o BatchMode=yes')

# Keep older hashed assets so sessions open during a rollout can lazy-load.
# Do not publish the app shell until the games page is reachable on its own.
"${sync[@]}" --exclude=/index.html --exclude=/games/index.html ./ "$host:$remote/dist/"
"${sync[@]}" --relative ./games/index.html "$host:$remote/dist/"
curl -fsS --compressed --max-time 20 "$origin/games/" | cmp -s games/index.html || {
    printf 'Games HTML was not served at /games/; the main app shell was not changed.\n' >&2
    exit 1
}
"${sync[@]}" ./index.html "$host:$remote/dist/index.html"
curl -fsS --compressed --max-time 20 "$origin/" | cmp -s index.html
printf 'Published %s and %s/games/\n' "$origin" "$origin"
