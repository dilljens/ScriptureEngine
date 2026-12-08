# ScriptureEngine — Deployment

> Hosted on VPS (`40.160.241.74`) alongside Inklomancer.

## Reproduction from Git

To recreate this project from a fresh checkout, most things are in git or
recreatable. The one large thing that's NOT tracked is the database.

### Quick start (recommended)

```bash
git clone https://github.com/dilljens/ScriptureEngine.git
cd ScriptureEngine
bash scripts/setup.sh
```

This sets up the venv, installs deps, and fetches the database from
the latest GitHub Release (compressed 206MB, decompresses to 1.4GB).

### What's tracked vs not

| What | Size | Tracked? | How to get |
|------|------|----------|------------|
| Source code | — | ✅ In git | `git clone` |
| Audio alignments | 500K | ✅ In git | `git clone` |
| `data/processed/scripture.db` | 1.4 GB | ❌ **GitHub Release** | `bash scripts/setup.sh` or download from [releases](https://github.com/dilljens/ScriptureEngine/releases) |
| `data/audio/raw/*.mp3` | ~200 MB | ❌ Not tracked | Download from [Archive.org](https://archive.org/details/HebrewOldTestamentReadByAbrahamShmuelof) |
| `data/audio/verses/*.wav` | ~50 MB | ❌ Not tracked | Run `scripts/generate_audio.py` |
| `.env` | — | ❌ Secrets | Create with `DATABASE_PATH=data/processed/scripture.db` |

### Why the database isn't in git

The database is 1.4GB (1.35M connections, 392K gematria entries, 71K verses, 25K
lexicon entries, FTS indexes). Compressed it's 206MB — too large for regular git
(would permanently bloat every clone). Instead:

1. **Compressed release on GitHub Releases** — `db-v1.0.0` (206MB, free hosting)
2. **`scripts/setup.sh`** — downloads, decompresses, and places it
3. **`scripts/deploy.sh`** — syncs to production VPS

### Minimum to get the API running:
```bash
bash scripts/setup.sh                    # venv + deps + DB
.venv/bin/uvicorn web.server:app --reload --port 5174
# Open http://localhost:5174/docs
```

### Full frontend:
```bash
bash scripts/setup.sh
cd frontend && npm install && npx vite dev
# Open http://localhost:5175
```

## Architecture

### ScriptureEngine
```
https://scriptureengine.org
  └── nginx (:443)
      ├── /api/* → reverse proxy → uvicorn (:8000, 2 workers)
      ├── /docs, /openapi.json → proxy → uvicorn
      └── /* → /var/www/scripture/frontend/dist/index.html (SPA)
```

### Inklomancer
```
https://inklomancer.com
  └── nginx (:443)
      ├── / → static SPA files (/var/www/inklomancer/dist/)
      ├── /ws → WebSocket proxy → node (:3001)
      └── /* → index.html (SPA)
```

## Server Info

| Detail | Value |
|--------|-------|
| Host | OVHcloud US VPS-2 |
| IP | `40.160.241.74` |
| RAM | 8 GB |
| CPU | 4 vCore |
| OS | Ubuntu 26.04 LTS |
| Disk | 75 GB NVMe |

## One-Time Server Setup

```bash
# SSH into server
ssh root@40.160.241.74

# Install Python deps
apt install python3 python3-pip python3-venv

# Create app directories
mkdir -p /var/www/scripture
mkdir -p /var/www/inklomancer

# Copy env files
echo 'DEEPSEEK_API_KEY="sk-..."' > /var/www/scripture/.env
```

## Deploy

### ScriptureEngine
```bash
./scripts/deploy.sh
```
Builds the React frontend, rsyncs `frontend/dist/`, `web/`, `lib/`, and `data/` 
to the server, installs Python deps, copies nginx + systemd configs, and restarts.

**Note:** The deploy script now also syncs `scripts/nginx-scripture.conf` and 
`scripts/scripture-api.service` to the server automatically.

### ScriptureEngine API code only

When a release changes only existing Python sources and does not need package,
service, or corpus changes, run the relevant test gates and publish just the
committed files:

```bash
bash scripts/deploy-api-code.sh web/routes/example.py lib/api/example.py
```

This backs up overwritten sources, restarts the API, and checks public health.
It never rsyncs data or configuration. For a release with both API and frontend
changes, publish and verify the API first, then use the frontend command below.
To roll back, restore sources from the printed directory to `/var/www/scripture/`
and restart `scripture-api`.

### ScriptureEngine frontend only (including Idle Lab)

Run from the ScriptureEngine checkout after the targeted frontend tests pass:

```bash
npm run test --prefix frontend -- idle-lab.spec.ts
bash scripts/deploy-frontend.sh
PLAYWRIGHT_BASE_URL=https://scriptureengine.org npm run test --prefix frontend -- idle-lab.spec.ts
```

This uses the existing Caddy static root. It verifies `/games/` before uploading
the main app shell, retains old hashed assets for open sessions, and prints a
remote rollback directory for overwritten files. To roll back, restore those
files to `/var/www/scripture/frontend/dist/` with rsync (without `--delete`).
It does not touch the API, data, or services. On first setup, install and
validate `scripts/caddy-scriptureengine.conf` before hot-reloading Caddy so
`/games/` resolves to the game entry instead of the main SPA.

The game runtime is checked in at `frontend/games/`, pinned by
`UPSTREAM_REVISION`. To update it from the neighboring Idle Lab clone, run
`bash scripts/sync-idle-lab.sh ../idle-lab <commit>` and commit the resulting
snapshot. Builds need neither a clone nor credentials for Idle Lab. Game saves
stay in the browser; they do not use ScriptureEngine accounts.

### Inklomancer
```bash
cd /home/dillon/_code/inklomancer && ./scripts/deploy.sh
```
Builds the frontend, rsyncs `dist/` and `server/`, copies nginx + systemd configs.

### DNS Setup (Cloudflare)

| Domain | Type | Value |
|--------|------|-------|
| `scriptureengine.org` | A | `40.160.241.74` (DNS only) |
| `www.scriptureengine.org` | CNAME | `scriptureengine.org` |
| `inklomancer.com` | A | `40.160.241.74` (DNS only) |
| `www.inklomancer.com` | CNAME | `inklomancer.com` |

Set to **DNS only** (grey cloud) initially so Let's Encrypt can verify the domain.
After SSL certs are issued, you can switch to Proxied (orange cloud) for CDN benefits.

### SSL Certificates
```bash
# After DNS is pointing to the server:
ssh root@40.160.241.74
certbot --nginx -d scriptureengine.org -d www.scriptureengine.org
certbot --nginx -d inklomancer.com -d www.inklomancer.com
```

## Services

### ScriptureEngine — systemd: `scripture-api`
| Detail | Value |
|--------|-------|
| Port | 8000 (localhost only) |
| Workers | 2 (uvicorn --workers 2) |
| RAM cache | ~1GB per worker (both loaded at startup) |
| Env file | `/var/www/scripture/.env` (DEEPSEEK_API_KEY) |

### Inklomancer — systemd: `inklomancer-server`
| Detail | Value |
|--------|-------|
| Port | 3001 (localhost only) |
| Runtime | Node.js via `npx tsx` |
| Protocol | WebSocket (`wss://inklomancer.com/ws`) |

### nginx
| Domain | Config file | Site enabled |
|--------|------------|--------------|
| `scriptureengine.org` | `/etc/nginx/sites-available/scriptureengine` | Yes |
| `inklomancer.com` | `/etc/nginx/sites-available/inklomancer` | Yes |

## Configuration Files

| File | App | Purpose |
|------|-----|---------|
| `scripts/deploy.sh` | SE | Build + deploy |
| `scripts/scripture-api.service` | SE | systemd unit for FastAPI |
| `scripts/nginx-scripture.conf` | SE | nginx site config |
| `docs/deployment.md` | SE | This file |
| `scripts/nginx-inklomancer.conf` | Inkl | nginx site config |
| `scripts/inklomancer-server.service` | Inkl | systemd unit for game server |
| `scripts/deploy.sh` | Inkl | Build + deploy |

## Ports

| Port | Service | Access |
|------|---------|--------|
| 443 | nginx (HTTPS) | Public — both domains |
| 80 | nginx (HTTP) | Public — redirects to 443 |
| 8000 | uvicorn (SE) | Localhost only |
| 3001 | Node.js (Inkl) | Localhost only |
| 8443 | Daglock indexer | Localhost only |

## Resources on OVHcloud VPS-2 (8GB RAM)

| Process | RAM |
|---------|-----|
| 2× uvicorn workers (cached) | ~2GB |
| Inklomancer game server | ~300MB |
| nginx + OS | ~500MB |
| **Total** | ~2.8GB |
| **Headroom** | ~5.2GB |
