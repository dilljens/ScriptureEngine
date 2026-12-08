#!/usr/bin/env bash
# Publish an explicit list of committed Python files without syncing databases,
# configs, dependencies, or unrelated production code.
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."

host=ubuntu@40.160.241.74
remote=/var/www/scripture
origin=https://scriptureengine.org
ssh_cmd=(ssh -o BatchMode=yes -o ConnectTimeout=10)

if (( $# == 0 )); then
    echo 'Usage: bash scripts/deploy-api-code.sh web/path.py [lib/path.py ...]' >&2
    exit 2
fi
for path; do
    if [[ ! "$path" =~ ^(web|lib)/[a-zA-Z0-9_/-]+\.py$ ]] || [[ ! -f "$path" ]] ||
        ! git ls-files --error-unmatch -- "$path" >/dev/null ||
        ! git diff --quiet HEAD -- "$path"; then
        echo "Not a committed Python source file: $path" >&2
        exit 2
    fi
done

backup=$("${ssh_cmd[@]}" "$host" "mktemp -d '$remote/rollback-api.XXXXXXXX'")
printf 'Rollback copies: %s:%s\n' "$host" "$backup"
rsync -az --relative --checksum --backup "--backup-dir=$backup" \
    -e 'ssh -o BatchMode=yes -o ConnectTimeout=10' -- "$@" "$host:$remote/"
"${ssh_cmd[@]}" "$host" 'sudo -n systemctl restart scripture-api'

for _ in {1..30}; do
    if curl -fsS --max-time 5 "$origin/api/v1/health"; then
        printf '\nAPI healthy.\n'
        exit 0
    fi
    sleep 2
done
echo "API did not become healthy. Rollback copies: $host:$backup" >&2
exit 1
