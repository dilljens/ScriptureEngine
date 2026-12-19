# Hebrew media review (local only)

Use this to check the curriculum's audio and pictures without opening a lesson,
answering questions, or scheduling reviews. It lists one entry per dictionary word in the local
`data/memorize.db`, including locked material. Nothing is written to the study
databases.

From the repository root, with Node 22.13 or later and the frontend dependencies
installed:

```sh
# Only if the local API isn't already running (run in a separate terminal).
python3 -m uvicorn web.server:app --host 127.0.0.1 --port 5174

npm run audit:hebrew --prefix frontend
```

Open `http://127.0.0.1:5199/`. This is a separate loopback-only dev server; it is
not part of the deployed site. It reads curriculum data directly from SQLite
in read-only mode and forwards only GET/HEAD requests for media to the local
API, without credentials. Stop it with Ctrl+C if you launched it in a terminal.

- Search by Hebrew (vowel points optional), gloss, variant form, or lesson ID, or filter by
  category. Use **Previous / Next** or **← / →** to step through the results.
- The **Audio** panel shows the app's pronunciation lookup, stored lesson
  clips, and locally available verse clips as separate sources. Where a root or
  comparison shows multiple forms, choose the one to check. A missing clip or
  playback failure is shown instead of synthesized on demand.
- **Picture or diagram** uses the same authored illustration or local image
  lookup as the answer side of a flashcard, and also shows the raw catalog
  candidate separately. Learner surfaces only show catalog photos that pass
  the sense-aware allowlist (`isReviewedCatalogImage` in
  `frontend/src/lib/hebrew-card-media.js`); unreviewed candidates are visible
  here for review but fail closed for students. It reports unavailable or
  broken media; it doesn't contact external image sites.
- Mark each medium **Pass**, **Needs fix**, or **Not applicable**. Notes,
  verdicts, and the last selected lesson are saved in this browser, not synced.
  Use **Needs fix** to revisit flagged lessons and **Export review notes** to
  download a JSON copy before clearing browser storage or changing machines.

### Open it from another device on your tailnet

`127.0.0.1` only works on the machine running the app. For a private Tailscale
link, build and serve only the audit bundle, not the Vite development server:

```sh
npm run build:audit:hebrew --prefix frontend
export HEBREW_AUDIT_HOST=$(tailscale status --json | jq -r '.Self.DNSName | rtrimstr(".")')
npm run preview:audit:hebrew --prefix frontend
```

In another terminal, run `tailscale serve --bg --https=8443 5200` and use the
HTTPS URL it prints from a device on the same tailnet. Disable this route with
`tailscale serve --https=8443 off`. The browser stores verdicts per origin, so
notes on the localhost URL do not automatically appear on the Tailscale URL.

Checks: `npm run test:audit:hebrew --prefix frontend` tests browsing, persistence,
export, and the read-only boundary. `node scripts/audit-hebrew-card-media.mjs`
reports authored/reviewed-catalog/unverified-catalog/missing coverage without a
browser; add `--missing` or `--unverified` for the review lists. See
`docs/hebrew-media-audit.md` for the 2026-12-19 audit findings and audio
example generation command.
