#!/usr/bin/env python3
"""Scripture Knowledge Engine — HTTP API Server.

FastAPI app that wraps lib/ modules as HTTP endpoints.
Loads all connection data into RAM at startup for sub-ms responses.
Auto-generates OpenAPI docs at /docs.

Usage:
  cd web && uvicorn server:app --reload --port 5174
  # Open http://localhost:5174/docs for interactive API browser
"""

import json
import os
import re
import sqlite3
import sys
import time
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


from biblical_transliteration import HebrewOptions, HebrewScheme, HebrewTransliterator
from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from lib.api import TOOL_REGISTRY, call_tool
from lib.api.refs import format_reference, normalize_ref
from lib.connections.pardes import LEVELS as PARDES_LEVELS
from lib.connections.pardes import get_pardes_level
from lib.controls.calibration import (
    enrich_connection,
    rate_connection_row,
)
from lib.db import DEFAULT_DB_PATH, get_db, get_db_vec
from lib.api.query_cache import cached_search, invalidate_cache, get_cache_stats
from lib.gematria import compute_all, find_divine_name_matches
from lib.patterns.intra_verse import detect_intra_verse
from lib.sod import acrostic, gematria_advanced, hidden_names
from lib.sod import atbash as atb

_hebrew_trans = HebrewTransliterator(HebrewOptions(scheme=HebrewScheme.SIMPLE))
_hebrew_trans_sbl = HebrewTransliterator(HebrewOptions(scheme=HebrewScheme.SBL))
_hebrew_trans_phonetic = HebrewTransliterator(HebrewOptions(scheme=HebrewScheme.PHONETIC))

# Track server start time for uptime reporting
_start_time = time.time()

import contextlib

@contextlib.asynccontextmanager
async def lifespan(app):
    """Startup: create debug table, load caches. Shutdown: no-op."""
    # Initialize file logging
    if _init_file_logging():
        log.info("File logging initialized")

    _startup_debug()
    load_ram_cache()
    _build_lexicon_cache_index()
    # Hebrew schema (tables/columns/hot-path indexes) once at startup so no
    # request ever pays DDL. Safe no-op when the DB already has the indexes.
    try:
        from web.routes.hebrew import ensure_hebrew_schema_once as _ensure_hebrew
        _ensure_hebrew()
    except Exception as e:
        log.warning("Hebrew schema ensure failed", error=str(e))
    # Load wiki articles into RAM cache
    _wiki_conn = get_db()
    _wiki_rows = _wiki_conn.execute("SELECT * FROM wiki_articles").fetchall()
    for _r in _wiki_rows:
        WIKI_CACHE[_r["id"]] = dict(_r)
    _wiki_conn.close()
    if WIKI_CACHE:
        log.info("Cache loaded", cache="wiki_articles", count=len(WIKI_CACHE))

    # Chat background jobs: ensure table + recover stale runs + periodic sweep.
    # The DeepSeek run is decoupled from the client connection, so it survives
    # phone minimize / network drops (see docs/plans/chat-background-jobs.md).
    try:
        from web.lib import jobs as _chat_jobs
        _chat_jobs.manager.sweep()
        _chat_jobs.start_sweeper()
    except Exception as e:
        log.warning("Chat job manager init failed", error=str(e))

    yield

app = FastAPI(
    title="Scripture Knowledge Engine",
    description=(
        "API for the scripture connection graph — 1,356,667 connections across "
        "124 types in 11 layers, Hebrew + Greek + Vulgate, PaRDeS levels, hidden "
        "patterns, lexicon. "
        "NEW CLIENTS: call GET /api/v1/orient first — it is a short briefing "
        "(conventions, capability map, topic index) that prevents the common "
        "first-hour errors; depth topics live at /api/v1/orient/{topic}."
    ),
    version="1.0.0",
    docs_url="/docs",
    redoc_url="/redoc",
    lifespan=lifespan,
)

# CORS: restrict to configured origins (comma-separated in CORS_ORIGINS env var)
# Defaults to localhost dev origins; never "*" in production with credentials
_cors_origins = os.environ.get("CORS_ORIGINS", "http://localhost:5175,http://localhost:5174,http://localhost:3000")
_cors_origin_list = [o.strip() for o in _cors_origins.split(",") if o.strip()]
app.add_middleware(
    CORSMiddleware,
    allow_origins=_cors_origin_list,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", "Authorization", "X-Requested-With"],
)

app.add_middleware(GZipMiddleware, minimum_size=1000)


# ── Metrics (in-memory, exposed at /metrics) ─────────────────────────────

_METRICS = {
    "requests_total": 0,
    "requests_by_path": {},        # path → count
    "requests_by_status": {},      # status_code → count
    "latency_total_ms": 0,
    "latency_buckets": {50: 0, 100: 0, 200: 0, 500: 0, 1000: 0, 2000: 0, 5000: 0},
    "errors_total": 0,
    "db_queries_total": 0,
}


@app.middleware("http")
async def _metrics_middleware(request: Request, call_next):
    """Track request count, latency, and error rate."""
    import time as _time
    path = request.url.path
    _METRICS["requests_total"] += 1
    _METRICS["requests_by_path"][path] = _METRICS["requests_by_path"].get(path, 0) + 1

    start = _time.perf_counter()
    response = await call_next(request)
    latency_ms = int((_time.perf_counter() - start) * 1000)

    _METRICS["latency_total_ms"] += latency_ms
    for bucket in sorted(_METRICS["latency_buckets"].keys()):
        if latency_ms <= bucket:
            _METRICS["latency_buckets"][bucket] += 1
            break

    status_code = response.status_code
    status_group = f"{status_code // 100}xx"
    _METRICS["requests_by_status"][status_group] = _METRICS["requests_by_status"].get(status_group, 0) + 1
    if status_code >= 500:
        _METRICS["errors_total"] += 1

    # Add server timing header
    response.headers["X-Process-Time"] = str(latency_ms)
    return response


# ── Metrics endpoint ────────────────────────────────────────────────────

@app.get("/metrics")
def prometheus_metrics():
    """Expose in-memory metrics in Prometheus text format."""
    uptime = int(time.time() - _start_time)
    lines = [
        "# HELP scripture_requests_total Total HTTP requests",
        "# TYPE scripture_requests_total counter",
        f'scripture_requests_total {_METRICS["requests_total"]}',
        "",
        "# HELP scripture_requests_by_path Requests by URL path",
        "# TYPE scripture_requests_by_path counter",
    ]
    for path, count in sorted(_METRICS["requests_by_path"].items()):
        lines.append(f'scripture_requests_by_path{{path="{path}"}} {count}')

    lines += [
        "",
        "# HELP scripture_requests_by_status Requests by HTTP status group",
        "# TYPE scripture_requests_by_status counter",
    ]
    for group, count in sorted(_METRICS["requests_by_status"].items()):
        lines.append(f'scripture_requests_by_status{{status="{group}"}} {count}')

    lines += [
        "",
        "# HELP scripture_latency_ms Request latency in milliseconds",
        "# TYPE scripture_latency_ms histogram",
    ]
    for bucket, count in sorted(_METRICS["latency_buckets"].items()):
        lines.append(f'scripture_latency_ms_bucket{{le="{bucket}"}} {count}')

    avg_latency = _METRICS["latency_total_ms"] / max(_METRICS["requests_total"], 1)
    lines += [
        f'scripture_latency_ms_sum {_METRICS["latency_total_ms"]}',
        f'scripture_latency_ms_count {_METRICS["requests_total"]}',
        f'scripture_latency_avg_ms {avg_latency:.1f}',
        "",
        "# HELP scripture_errors_total Total HTTP 5xx errors",
        "# TYPE scripture_errors_total counter",
        f'scripture_errors_total {_METRICS["errors_total"]}',
        "",
        "# HELP scripture_uptime_seconds Server uptime",
        "# TYPE scripture_uptime_seconds gauge",
        f'scripture_uptime_seconds {uptime}',
    ]
    # P2-F plan counters — operator surface only (/metrics), deliberately
    # absent from the public /api/v1/health payload.
    from lib.monitoring import p2_counter_snapshot
    lines += ["", "# HELP scripture_p2 Plan track counters (tutor phase 2)"]
    lines.append("# TYPE scripture_p2 counter")
    for _name, _value in sorted(p2_counter_snapshot().items()):
        lines.append(f'scripture_p2{{counter="{_name}"}} {_value}')
    from fastapi.responses import PlainTextResponse
    return PlainTextResponse("\n".join(lines) + "\n")


# ── Structured logging to rotating files (lazy init in lifespan) ────────

_LOG_FILE_HANDLER = None


def _init_file_logging():
    """Set up rotating file logging. Called during startup."""
    global _LOG_FILE_HANDLER
    try:
        _log_dir = Path(__file__).resolve().parent.parent / "logs"
        _log_dir.mkdir(parents=True, exist_ok=True)
        from logging.handlers import RotatingFileHandler
        _LOG_FILE_HANDLER = RotatingFileHandler(
            str(_log_dir / "scripture.log"),
            maxBytes=50 * 1024 * 1024,
            backupCount=5,
        )
        _LOG_FILE_HANDLER.setLevel(logging.INFO)
        _LOG_FILE_HANDLER.setFormatter(logging.Formatter(
            '{"time":"%(asctime)s","level":"%(levelname)s","name":"%(name)s","message":"%(message)s"}',
            datefmt="%Y-%m-%dT%H:%M:%S",
        ))
        root_logger = logging.getLogger()
        root_logger.addHandler(_LOG_FILE_HANDLER)
        return True
    except Exception as e:
        print(f"[startup] File logging not available: {e}")
        return False


# ── Request validation middleware ────────────────────────────────────────

_MAX_BODY_SIZE = 10 * 1024 * 1024  # 10 MB


@app.middleware("http")
async def _validate_request(request: Request, call_next):
    """Validate Content-Type and body size on write requests."""
    if request.method in ("POST", "PUT", "PATCH"):
        content_type = request.headers.get("content-type", "").lower()
        cl = request.headers.get("content-length", "0")
        try:
            content_length = int(cl)
            if content_length > _MAX_BODY_SIZE:
                return JSONResponse(
                    status_code=413,
                    content={"ok": False, "error": f"Request too large: {content_length} > {_MAX_BODY_SIZE}"},
                )
        except (ValueError, TypeError):
            pass  # No content-length header — will be parsed by the endpoint

        # JSON endpoints must have JSON content-type
        path = str(request.url.path)
        if path.startswith("/api/v1/") and content_type and "multipart" not in content_type:
            if "json" not in content_type and "form" not in content_type:
                return JSONResponse(
                    status_code=415,
                    content={"ok": False, "error": f"Unsupported Content-Type: {content_type}. Use application/json."},
                )

    return await call_next(request)


# ── Security headers middleware ──────────────────────────────────────────

@app.middleware("http")
async def _security_headers(request: Request, call_next):
    """Add security headers to every browser-facing response."""
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["X-XSS-Protection"] = "1; mode=block"
    response.headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    response.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
    # Swagger/ReDoc load external assets, so preserve their functionality while
    # applying a strict policy to the SPA and API responses.
    if request.url.path not in {"/docs", "/redoc", "/openapi.json"}:
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; "
            "script-src 'self' 'unsafe-inline'; "
            "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
            "font-src 'self' https://fonts.gstatic.com data:; "
            "img-src 'self' data: blob: https:; "
            "connect-src 'self' ws: wss: https://*.googleapis.com https://oauth2.googleapis.com; "
            "object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'"
        )
    return response


# ── Global exception handler ─────────────────────────────────────────────

@app.exception_handler(Exception)
async def _global_exception_handler(request: Request, exc: Exception):
    """Catch unhandled exceptions and return structured JSON."""
    import traceback
    log.error("unhandled_exception", path=str(request.url), method=request.method,
              error=str(exc), traceback=traceback.format_exc())
    return JSONResponse(
        status_code=500,
        content={"ok": False, "error": "Internal server error. Please try again."},
    )

# Include route modules

from web.routes.admin import router as admin_router
from web.routes.assessment import router as assessment_router
from web.routes.audio import router as audio_router
from web.routes.auth import router as auth_router
from web.routes.chat import router as chat_router
from web.routes.cfm import router as cfm_router
from web.routes.conversations import router as conversations_router
from web.routes.forum import router as forum_router
from web.routes.graph import router as graph_router
from web.routes.hebrew import router as hebrew_router
from web.routes.orient import router as orient_router
from web.routes.js import router as js_router
from web.routes.lexicon import router as lexicon_router
from web.routes.learn import router as learn_router
from web.routes.passage import router as passage_router
from web.routes.memorize import router as memorize_router
from web.routes.sefirot import router as sefirot_router
from web.routes.studies import router as studies_router
from web.routes.tabs import router as tabs_router
from web.routes.feed import router as feed_router
from web.routes.wiki import router as wiki_router

app.include_router(hebrew_router)
app.include_router(orient_router)
app.include_router(sefirot_router)
app.include_router(forum_router)
app.include_router(feed_router)
app.include_router(passage_router)
app.include_router(wiki_router)
app.include_router(audio_router)
app.include_router(chat_router)
app.include_router(cfm_router)
app.include_router(studies_router)
app.include_router(conversations_router)
app.include_router(assessment_router)
app.include_router(auth_router)
app.include_router(admin_router)
app.include_router(js_router)
app.include_router(lexicon_router)
app.include_router(tabs_router)
app.include_router(graph_router)
app.include_router(memorize_router)
app.include_router(learn_router)


# ─── RAM Cache (loaded at startup, zero disk reads after) ───
from web.cache import GUIDE_CACHE, VERSE_CACHE, ENTITY_CACHE, LEXICON_CACHE, VEC_CACHE, BOOKS_CACHE, WIKI_CACHE

# /api/v1/info aggregates 1.35M connection rows (~11s cold) but the result is
# static per process and the client polls it — compute once, then serve from RAM.
INFO_CACHE = None
# ── Structured JSON Logger ──

class JSONLogger:
    """Simple JSON-structured logger. Replaces print() for server-side logging."""
    def _log(self, level, msg, **extra):
        record = {"level": level, "msg": msg, "timestamp": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
        record.update(extra)
        print(json.dumps(record), flush=True)

    def info(self, msg, **extra): self._log("info", msg, **extra)
    def warn(self, msg, **extra): self._log("warn", msg, **extra)
    def warning(self, msg, **extra): self._log("warn", msg, **extra)  # alias for API parity
    def error(self, msg, **extra): self._log("error", msg, **extra)

log = JSONLogger()

# ── Request Timing Middleware ──

@app.middleware("http")
async def log_requests(request: Request, call_next):
    start = time.time()
    response = await call_next(request)
    duration = time.time() - start
    if duration > 2.0:
        log.warn("slow_request", method=request.method, path=str(request.url.path),
                 duration=round(duration, 3), status=response.status_code)
    return response


def _startup_debug():
    """Create client_logs table for debug error reporting."""
    try:
        import sqlite3 as _s
        from pathlib import Path as _Path
        _c = _s.connect(str(_Path(__file__).parent.parent / "data" / "processed" / "scripture.db"))
        _c.execute(
            "CREATE TABLE IF NOT EXISTS client_logs ("
            "id INTEGER PRIMARY KEY AUTOINCREMENT, "
            "level TEXT DEFAULT 'error', "
            "message TEXT, "
            "stack TEXT DEFAULT '', "
            "url TEXT DEFAULT '', "
            "user_agent TEXT DEFAULT '', "
            "created_at TEXT DEFAULT (datetime('now'))"
            ")"
        )
        _c.commit()
        _c.close()
    except Exception:
        log.warning("silent_exception", exc_info=True)
        pass

def load_ram_cache():
    """Load all passage guides + verse data into RAM at startup.

    Eliminates disk reads for all verse and connection lookups.
    ~41K guides, ~42K verses, ~500MB total RAM.
    Automatically skips when running multi-worker (each worker loads its own).

    Set SCRIPTURE_WORKERS=1 to force RAM cache, SCRIPTURE_WORKERS=0 to skip.
    """
    import time as _time
    workers = int(os.environ.get("SCRIPTURE_WORKERS", "1"))
    if os.environ.get("SKIP_RAM_CACHE", "").lower() not in ("", "0", "false", "no"):
        workers = 0  # explicit alias: skip heavy caches (tests, low-RAM)
    _t0 = _time.time()

    log.info("Loading cache", phase="start")
    db_path = DEFAULT_DB_PATH
    if not os.path.exists(db_path):
        log.error("DB not found", path=str(db_path))
        return

    conn = sqlite3.connect(str(db_path))
    conn.row_factory = sqlite3.Row

    # Load books/work tree — always cache (tiny data, ~2KB)
    global BOOKS_CACHE
    _bt0 = _time.time()
    works_rows = conn.execute("SELECT id, title, subtitle FROM works ORDER BY position").fetchall()
    # Verse counts per book: the catalog must never disagree with the content
    # store (a listed book with zero verses misleads consumers into blaming
    # their own refs). `available: false` marks known gaps explicitly.
    counts = {}
    try:
        for row in conn.execute(
            "SELECT SUBSTR(id, 1, INSTR(id, '.') - 1) AS b, COUNT(*) AS n FROM verses GROUP BY b"
        ).fetchall():
            counts[row["b"]] = row["n"]
    except Exception:
        counts = {}
    books_result = []
    for w in works_rows:
        books = conn.execute(
            "SELECT id, title, subtitle FROM books WHERE work_id=? ORDER BY position",
            (w["id"],)
        ).fetchall()
        books_result.append({
            "id": w["id"],
            "title": w["title"],
            "subtitle": w["subtitle"],
            "books": [{
                "id": b["id"],
                "title": b["title"],
                "subtitle": b["subtitle"],
                "verses": counts.get(b["id"], 0),
                "available": counts.get(b["id"], 0) > 0,
            } for b in books],
        })
    BOOKS_CACHE = {"works": books_result, "total": len(books_result)}
    log.info("Cache loaded", cache="books", count=len(books_result), duration_ms=int((_time.time()-_bt0)*1000))

    # Multi-worker mode: skip heavy caches, books already loaded above
    if workers != 1:
        log.info("Skipping RAM cache (multi-worker)", workers=workers, mode="direct_sqlite")
        conn.close()
        total = len(books_result)
        log.info("Cache load complete", total_items=total, duration_ms=int((_time.time()-_t0)*1000))
        return

    # Load verses
    _bt0 = _time.time()
    rows = conn.execute("""
        SELECT v.*, b.title as book_title
        FROM verses v JOIN books b ON b.id = v.book_id
    """).fetchall()
    for r in rows:
        d = dict(r)
        VERSE_CACHE[d["id"]] = d
    log.info("Cache loaded", cache="verses", count=len(VERSE_CACHE), duration_ms=int((_time.time()-_bt0)*1000))

    # Load passage guides
    _bt0 = _time.time()
    rows = conn.execute("""
        SELECT verse_id, connections_json, gematria_json, quality_summary,
               layer_count, total_connections
        FROM passage_guides
    """).fetchall()
    for r in rows:
        d = dict(r)
        GUIDE_CACHE[d["verse_id"]] = d
    log.info("Cache loaded", cache="passage_guides", count=len(GUIDE_CACHE), duration_ms=int((_time.time()-_bt0)*1000))

    # Load entity links
    _bt0 = _time.time()
    rows = conn.execute("SELECT * FROM entity_links").fetchall()
    for r in rows:
        ENTITY_CACHE.append(dict(r))
    log.info("Cache loaded", cache="entity_links", count=len(ENTITY_CACHE), duration_ms=int((_time.time()-_bt0)*1000))

    # Load lexicon
    _bt0 = _time.time()
    lex_rows = conn.execute("SELECT * FROM lexicon").fetchall()
    for r in lex_rows:
        LEXICON_CACHE[r["lemma"]] = dict(r)
    log.info("Cache loaded", cache="lexicon", count=len(LEXICON_CACHE), duration_ms=int((_time.time()-_bt0)*1000))

    # Check vector availability — without loading vec0 module
    vec_table = conn.execute("""
        SELECT name FROM sqlite_master WHERE type='table' AND name='vec_verses'
    """).fetchone()
    if vec_table:
        VEC_CACHE["available"] = True
        VEC_CACHE["count"] = "check via vec queries"
        log.info("Vectors available", check="semantic_search")
    else:
        log.warn("Vectors not found", fix=".venv/bin/python3 scripts/embed_verses.py")

    conn.close()
    total = len(VERSE_CACHE) + len(GUIDE_CACHE) + len(ENTITY_CACHE) + len(books_result)
    log.info("Cache load complete", total_items=total, duration_ms=int((_time.time()-_t0)*1000))

CONNECTION_TYPE_MAP = {
    "linguistic": "Linguistic", "numerical": "Numerical",
    "structural": "Structural", "intertextual": "Intertextual",
    "textual": "Textual", "geographic": "Geographic",
    "chronological": "Chronological", "interpretive": "Interpretive",
    "frequency": "Frequency", "symbolic": "Symbolic",
}


# ─── Verse & Passage Guide ───

def _teaching_404(message: str, hint: str | None = None,
                  see: str | None = "/api/v1/orient") -> JSONResponse:
    """A 404 that teaches (inbox proposal, item 3).

    A caller who mis-forms a reference is by definition a caller who has not
    read the docs — so the error is the only place the instruction is
    guaranteed to be seen. Shape is additive over FastAPI's {detail}: adds
    ok/error/hint/see, keeps detail for existing clients.
    """
    body: dict = {"ok": False, "error": message, "detail": message}
    if hint:
        body["hint"] = hint
    if see:
        body["see"] = see
    return JSONResponse(status_code=404, content=body)


_REF_SHAPE_RE = re.compile(r"^[a-z0-9_]+\.\d+(\.\d+)?$", re.IGNORECASE)


def _ref_hint(ref: str) -> str:
    """The one sentence that unblocks the most common first-call failure."""
    if re.search(r"(?i)\bdc\b|d&c|doctrine", ref):
        return ("D&C sections are books (dc121): try dc121.121.7, or the short "
                "forms dc121.7 / dc.121.7. Book ids: /api/v1/books")
    if ":" in ref or " " in ref:
        fixed = ref.replace(":", ".").replace(" ", ".")
        return (f"Use dots between parts — try '{fixed}'. Book IDs are short "
                f"(gen, matt, psa), not full names — list: /api/v1/books")
    if "." not in ref:
        return ("Verse refs are dotted book IDs — try 'gen.1.1'. "
                "Book ids: /api/v1/books")
    if not _REF_SHAPE_RE.match(ref.strip()):
        return ("Expected book.chapter[.verse] — e.g. 'gen.1.1', 'psa.69.14'. "
                "Book ids: /api/v1/books")
    return ("No such book/chapter/verse in this corpus. "
            "Book ids: /api/v1/books")


@app.get("/api/v1/verses/{ref}")
def get_verse(ref: str, show_signals: bool | None = Query(False, description="Enrich connections with quality signal breakdown"), context: int | None = Query(0, description="Number of surrounding verses to include for context window (e.g. context=3 gives ±3 verses)")):
    """Get verse text with connections — served from RAM cache or SQLite."""
    original_ref = ref  # keep the caller's form — the hint should echo it
    ref = ref.replace(":", ".").replace(" ", ".")
    import re
    # D&C short forms (dc121.7, dc.121.7, D&C 121:7) expand to canonical ids.
    ref = normalize_ref(ref)

    # Try RAM cache first, fall back to SQLite for multi-worker mode
    r = VERSE_CACHE.get(ref) if VERSE_CACHE else None
    if not r:
        conn = get_db()
        # Try exact match first (preserves case for 1QS, 1QHa, etc.)
        row = conn.execute("SELECT v.*, b.title as book_title FROM verses v JOIN books b ON b.id=v.book_id WHERE v.id=?", (ref,)).fetchone()
        # Try case-insensitive (some clients lowercase the path)
        if not row:
            row = conn.execute("SELECT v.*, b.title as book_title FROM verses v JOIN books b ON b.id=v.book_id WHERE LOWER(v.id)=?", (ref.lower(),)).fetchone()
        # Try regex-parsed: book.chapter.verse
        if not row:
            m = re.match(r'([a-zA-Z0-9_]+)\.(\d+)\.(\d+)', ref)
            if m:
                book_str = m.group(1)
                ch = int(m.group(2))
                vs = int(m.group(3))
                # Try as-is
                row = conn.execute("""SELECT v.*, b.title as book_title FROM verses v
                    JOIN books b ON b.id=v.book_id WHERE v.id=?""", (f"{book_str}.{ch}.{vs}",)).fetchone()
                # Try DSS prefixed
                if not row:
                    row = conn.execute("""SELECT v.*, b.title as book_title FROM verses v
                        JOIN books b ON b.id=v.book_id WHERE v.id=?""", (f"dss.{book_str}.{ch}.{vs}",)).fetchone()
                # Try DSS no-chapter
                if not row:
                    row = conn.execute("""SELECT v.*, b.title as book_title FROM verses v
                        JOIN books b ON b.id=v.book_id WHERE v.id=?""", (f"dss.{book_str}.{vs}",)).fetchone()
        conn.close()
        if row:
            r = dict(row)  # Convert Row to dict for consistent access
    if not r:
        return _teaching_404(f"Verse not found: {original_ref}", hint=_ref_hint(original_ref))

    vid = r["id"]

    # Track hit — increment verse hit count in background
    try:
        conn2 = get_db()
        conn2.execute("UPDATE verses SET hit_count = COALESCE(hit_count, 0) + 1 WHERE id = ?", (vid,))
        # Also increment hit_count on related connections (first 500)
        conn2.execute("""
            UPDATE connections SET hit_count = COALESCE(hit_count, 0) + 1
            WHERE (source_verse = ? OR target_verse = ?) AND hit_count < 99999
        """, (vid, vid))
        conn2.commit()
        conn2.close()
    except Exception:
        log.warning("silent_exception", exc_info=True)
        pass  # Non-critical — don't fail the response if tracking fails

    # Guide from RAM cache or SQLite
    guide = GUIDE_CACHE.get(vid) if GUIDE_CACHE else None
    if not guide:
        conn = get_db()
        row = conn.execute("SELECT * FROM passage_guides WHERE verse_id=?", (vid,)).fetchone()
        conn.close()
        guide = dict(row) if row else None

    native_greek = r.get("text_greek") or None
    lxx_fallback = None
    if not native_greek:
        try:
            _conn = get_db()
            _lxx = _conn.execute(
                "SELECT text FROM text_resources WHERE verse_id = ? AND version = 'LXX'",
                (vid,)
            ).fetchone()
            if _lxx:
                lxx_fallback = _lxx["text"]
            _conn.close()
        except Exception:
            log.warning("silent_exception", exc_info=True)
            pass  # Non-critical
    resp = {
        "verse_id": vid,
        "reference": format_reference(
            r.get('book_title', ''), r.get('id', ''), r.get('chapter', ''), r.get('verse', '')),
        "text_english": r["text_english"],
        "text_hebrew": r.get("text_hebrew") or None,
        "text_greek": native_greek or lxx_fallback,
        "text_greek_source": "sbl" if native_greek else ("lxx" if lxx_fallback else None),
        "has_hebrew": bool(r.get("has_hebrew")),
        "has_greek": bool(native_greek or lxx_fallback),
        "cached": bool(VERSE_CACHE),
    }

    # JST text (if available)
    try:
        _jst = get_db()
        _jst_row = _jst.execute(
            "SELECT text FROM text_resources WHERE verse_id=? AND version='JST'",
            (vid,)
        ).fetchone()
        if _jst_row:
            resp["text_jst"] = _jst_row["text"]
            # Compute diff type by looking up the JST connection
            _diff = _jst.execute(
                "SELECT type FROM connections WHERE source_verse=? AND target_verse=? AND layer='textual' AND (type='jst_change' OR type='jst_addition')",
                (vid, vid)
            ).fetchone()
            if _diff:
                resp["jst_diff"] = _diff["type"]  # "jst_change" or "jst_addition"
        _jst.close()
    except Exception:
        log.warning("silent_exception", exc_info=True)
        pass

    if guide:
        resp["connections"] = json.loads(guide["connections_json"])
        resp["total_connections"] = guide["total_connections"]
        resp["layer_count"] = guide["layer_count"]

        # Enrich with signals if requested
        if show_signals:
            enriched = {}
            for layer, items in resp["connections"].items():
                enriched[layer] = [enrich_connection(item) for item in items]
            resp["connections"] = enriched
        if guide.get("gematria_json") and guide["gematria_json"] != "null":
            resp["gematria"] = json.loads(guide["gematria_json"])
        if guide.get("quality_summary"):
            resp["quality_summary"] = json.loads(guide["quality_summary"])
        # PaRDeS distribution from RAM
        pardes = {}
        for layer, items in resp.get("connections", {}).items():
            for item in items:
                lvl = get_pardes_level(layer, item["type"])
                pardes[lvl] = pardes.get(lvl, 0) + 1
        resp["pardes"] = pardes

        # Enrich connections with tradition + hermeneutic from DB (batch query)
        try:
            _conn_meta = get_db()
            _targets = []
            for _layer, _items in resp.get("connections", {}).items():
                for _item in _items:
                    _tgt = _item.get("target", "")
                    if _tgt:
                        _targets.append(_tgt)
            if _targets:
                _placeholders = ",".join("?" for _ in _targets)
                _meta_rows = _conn_meta.execute(
                    f"""SELECT source_verse, target_verse, tradition, hermeneutic
                        FROM connections WHERE source_verse=? AND target_verse IN ({_placeholders})""",
                    (vid, *_targets)
                ).fetchall()
                _meta_map = {}
                for _r in _meta_rows:
                    _key = f"{_r[0]}→{_r[1]}"
                    _meta_map[_key] = {"tradition": _r[2] or "none", "hermeneutic": _r[3] or "linguistic"}
                # Apply to connection items
                for _layer, _items in resp.get("connections", {}).items():
                    for _item in _items:
                        _tgt = _item.get("target", "")
                        if _tgt:
                            _key = f"{vid}→{_tgt}"
                            _meta = _meta_map.get(_key, {})
                            _item["tradition"] = _meta.get("tradition", "none")
                            _item["hermeneutic"] = _meta.get("hermeneutic", "linguistic")
            _conn_meta.close()
        except Exception:
            log.warning("silent_exception", exc_info=True)
            pass  # Non-critical — enrichment failure shouldn't break verse lookup

        # Interpretive disagreements — contradictory readings across traditions
        try:
            from lib.api.disagreements import get_disagreements
            _conn_dis = get_db()
            resp["disagreements"] = get_disagreements(_conn_dis, vid)
            _conn_dis.close()
        except Exception:
            resp["disagreements"] = {"verse": vid, "count": 0, "disagreements": []}

    # Versification disclosure (field notes + follow-up): English payloads are
    # KJV-numbered; the interlinear indexes MT text. The shift is per-psalm
    # (0-2 measured, e.g. Psalm 51 is +2) and per-chapter elsewhere (Jonah 1
    # is -1) — never a blanket rule. Measured numbers ship on the payload;
    # unmeasured psalms say so instead of guessing.
    _vparts = vid.split(".")
    if len(_vparts) >= 2:
        from lib.api.refs import versification_block
        _vblock = versification_block(_vparts[0], _vparts[1])
        if _vblock is not None:
            resp["versification"] = _vblock

    # Context window — surrounding verses for inline preview
    if context > 0:
        parts = vid.split(".")
        if len(parts) >= 3:
            try:
                bk = parts[0]
                ch = int(parts[1])
                vs = int(parts[2])
                start_vs = max(1, vs - context)
                end_vs = vs + context
                conn_ctx = get_db()
                ctx_rows = conn_ctx.execute("""
                    SELECT id, book_id, chapter, verse, text_english, text_hebrew
                    FROM verses WHERE book_id = ? AND chapter = ? AND verse BETWEEN ? AND ?
                    ORDER BY verse
                """, (bk, ch, start_vs, end_vs)).fetchall()
                conn_ctx.close()
                context_verses = []
                for row in ctx_rows:
                    d = dict(row)
                    d["is_target"] = (d["verse"] == vs)
                    context_verses.append(d)
                resp["context_verses"] = context_verses
            except (ValueError, IndexError):
                pass

    return {"ok": True, "data": resp}


@app.get("/api/v1/verses/{ref}/connections")
def get_verse_connections(ref: str, layer: str | None = None, min_quality: str | None = None, discovered_by: str | None = None, min_confidence: float | None = None, show_signals: bool | None = False):
    """Get filtered connections for a verse.

    Filters:
      layer: only show this layer
      min_quality: minimum quality tier (verified, strong, probable, suggested)
      discovered_by: only show connections found by this method (text, tsk, llm, algorithm)
      min_confidence: minimum overall confidence (0.0-1.0)
      show_signals: if true, enrich each connection with the full signal breakdown
    """
    resp = get_verse(ref, context=0, show_signals=False)
    if not resp["ok"]:
        return resp
    data = resp["data"]
    conns = data.get("connections", {})

    # Filter by layer
    if layer and layer in conns:
        conns = {layer: conns[layer]}
    elif layer:
        conns = {}

    # Filter by quality, discovered_by, and min_confidence
    if min_quality or discovered_by or min_confidence or show_signals:
        filtered = {}
        for lyr, items in conns.items():
            filtered_items = []
            for item in items:
                # Get signals
                sigs = rate_connection_row({
                    "discovered_by": item.get("discovered_by", "algorithm"),
                    "type": item.get("type", ""),
                    "confidence": item.get("confidence", 0.5),
                    "confirmation_count": item.get("confirmation_count", 0),
                    "metadata": item.get("metadata", "{}"),
                })

                # Apply filters
                if min_quality:
                    star_order = {"verified": 5, "strong": 4, "probable": 3, "suggested": 2, "pattern": 1}
                    if sigs["stars"] < star_order.get(min_quality, 1):
                        continue

                if discovered_by and sigs["signals"]["discovery_method"] != discovered_by:
                    continue

                if min_confidence is not None and sigs["overall_confidence"] < min_confidence:
                    continue

                if show_signals:
                    item["signals"] = sigs

                filtered_items.append(item)

            if filtered_items:
                filtered[lyr] = filtered_items

        conns = filtered

    return {"ok": True, "data": {"verse": ref, "layers": list(conns.keys()), "connections": conns}}


@app.get("/api/v1/verses/{ref}/disagreements")
def get_verse_disagreements(ref: str):
    """Get interpretive disagreements for a verse — contradictory readings across traditions."""
    conn = get_db()
    try:
        from lib.api.disagreements import get_disagreements
        result = get_disagreements(conn, ref)
        conn.close()
        return {"ok": True, "data": result}
    except Exception as e:
        conn.close()
        return {"ok": False, "error": str(e)}


# ─── Search ───

@app.get("/api/v1/search")
def search(
    q: str = Query(..., description="Search term"),
    lang: str = "all",
    limit: int = 20,
    offset: int = 0,
    book: str = "",
    _skip_cache: bool = False,
):
    """Search across English, Hebrew, and Greek simultaneously.

    Supports query syntax:
      "exact phrase"  — exact phrase match
      -word           — exclude verses containing word
      book:gen        — scope to a specific book ID
      work:ot         — scope to an entire work

    English uses FTS5 full-text search (50-100x faster than LIKE).
    Hebrew searches against niqqud-stripped words (hebrew_plain).

    Results are cached with TTL-based SQLite cache. Use `_skip_cache=True`
    to force a fresh search (e.g., after re-indexing).
    """
    conn = get_db()
    results = []

    # Check query cache (skip when _skip_cache is set, e.g., after re-index)
    if not _skip_cache:
        from lib.api.query_cache import _make_key, _check_cache, _set_cache, _get_cache_table
        try:
            _get_cache_table(conn)
            cache_key = _make_key("search", (q.strip(), lang, limit, offset, book), {})
            cached = _check_cache(conn, cache_key)
            if cached is not None:
                conn.close()
                return cached
        except Exception:
            log.warning("silent_exception", exc_info=True)
            pass

    # Parse query syntax: extract book/work filter, exclude terms, phrase terms
    filter_book = book  # explicit ?book= param
    exclude_terms = []
    phrase_terms = []
    fuzzy_terms = []
    for token in q.strip().split():
        if token.startswith("book:") or token.startswith("b:") or token.startswith("work:") or token.startswith("w:"):
            filter_book = token.split(":", 1)[1].lower()
        elif token.startswith("-"):
            exclude_terms.append(token[1:].lower())
        elif token.startswith('"') and token.endswith('"'):
            phrase_terms.append(token[1:-1])
        else:
            fuzzy_terms.append(token.lower())

    search_query = " ".join(fuzzy_terms) if fuzzy_terms else q.strip()
    limit_plus_one = limit + 1  # fetch one extra to detect has_more

    if not search_query and not phrase_terms:
        conn.close()
        return {"ok": True, "data": {"query": q, "total": 0, "results": [], "has_more": False}}

    if lang in ("all", "english") and search_query:
        # Try trigram FTS5 first (substring matching, BM25 ranked, cross-lingual)
        trigram_hits = _trigram_search(conn, search_query, limit_plus_one)
        if trigram_hits:
            for r in trigram_hits:
                results.append({
                    "verse": r["verse"],
                    "text": r["text"][:200],
                    "book": r.get("book") or r["reference"].split(" ")[0],
                    "language": "english",
                    "similarity": r.get("similarity", 0.5),
                })
        else:
            # Fallback to LIKE for typo tolerance and very short queries
            like_q = f"%{search_query}%"
            like_sql = "SELECT v.id, v.text_english, b.title FROM verses v JOIN books b ON b.id=v.book_id WHERE v.text_english LIKE ?"
            like_params = [like_q]
            if filter_book:
                like_sql += " AND (b.id = ? OR b.id LIKE ?)"
                like_params.extend([filter_book, f"{filter_book}%"])
            try:
                total_row = conn.execute(f"SELECT COUNT(*) as cnt {like_sql.replace('SELECT v.id, v.text_english, b.title', '')}", like_params).fetchone()
                total_row["cnt"] if total_row else 0
                rows = conn.execute(f"{like_sql} LIMIT ? OFFSET ?", like_params + [limit_plus_one, offset]).fetchall()
                for r in rows:
                    results.append({"verse": r["id"], "text": r["text_english"][:200], "book": r["title"], "language": "english"})
            except Exception:
                log.warning("silent_exception", exc_info=True)
                pass

    if lang in ("all", "hebrew") and search_query:
        hebrew_sql = """
            SELECT DISTINCT v.id, v.text_hebrew, v.text_english, b.title
            FROM gematria g
            JOIN verses v ON v.id=g.verse_id
            JOIN books b ON b.id=v.book_id
            WHERE (g.hebrew_plain LIKE ? OR g.word_hebrew LIKE ?)
        """
        hebrew_params = [f"%{search_query}%", f"%{search_query}%"]
        if filter_book:
            hebrew_sql += " AND (b.id = ? OR b.id LIKE ?)"
            hebrew_params.extend([filter_book, f"{filter_book}%"])
        rows = conn.execute(f"{hebrew_sql} LIMIT ? OFFSET ?", hebrew_params + [limit_plus_one, offset]).fetchall()
        seen = set()
        for r in rows:
            if r["id"] not in seen:
                seen.add(r["id"])
                results.append({"verse": r["id"], "text": (r["text_hebrew"] or "")[:120], "english": (r["text_english"] or "")[:60], "book": r["title"], "language": "hebrew"})

    if lang in ("all", "greek") and search_query:
        greek_sql = """
            SELECT DISTINCT v.id, v.text_greek, v.text_english, b.title
            FROM gematria_greek g
            JOIN verses v ON v.id=g.verse_id
            JOIN books b ON b.id=v.book_id
            WHERE g.word_greek LIKE ? OR g.lemma LIKE ?
        """
        greek_params = [f"%{search_query}%", f"%{search_query}%"]
        if filter_book:
            greek_sql += " AND (b.id = ? OR b.id LIKE ?)"
            greek_params.extend([filter_book, f"{filter_book}%"])
        rows = conn.execute(f"{greek_sql} LIMIT ? OFFSET ?", greek_params + [limit_plus_one, offset]).fetchall()
        seen = set()
        for r in rows:
            if r["id"] not in seen:
                seen.add(r["id"])
                results.append({"verse": r["id"], "text": (r["text_greek"] or "")[:120], "english": (r["text_english"] or "")[:60], "book": r["title"], "language": "greek"})

    has_more = len(results) > limit
    response = {
        "ok": True,
        "data": {
            "query": q,
            "total": len(results[:limit]),
            "results": results[:limit],
            "has_more": has_more,
            "total_estimate": len(results),
        },
    }

    # Store in query cache
    if not _skip_cache:
        try:
            from lib.api.query_cache import _make_key, _set_cache
            cache_key = _make_key("search", (q.strip(), lang, limit, offset, book), {})
            _set_cache(conn, cache_key, response)
        except Exception:
            log.warning("silent_exception", exc_info=True)
            pass

    conn.close()
    return response


# ─── Gematria ───

@app.get("/api/v1/gematria")
def gematria(word: str | None = None, value: int | None = None, system: str = "standard"):
    """Look up gematria values. Provide a Hebrew word or a numerical value."""
    conn = get_db()

    if word:
        vals = compute_all(word)
        matches = find_divine_name_matches(vals["standard"])
        conn.close()
        return {"ok": True, "data": {"word": word, "gematria": vals, "divine_name_matches": matches}}

    if value is not None:
        col = {"standard": "value_standard", "ordinal": "value_ordinal", "reduced": "value_reduced"}.get(system, "value_standard")
        rows = conn.execute(f"SELECT DISTINCT g.verse_id, g.word_hebrew, g.{col} FROM gematria g WHERE g.{col}=? LIMIT 30", (value,)).fetchall()
        matches = find_divine_name_matches(value)
        conn.close()
        return {"ok": True, "data": {"value": value, "system": system, "total": len(rows), "divine_name_matches": matches, "results": [{"verse": r["verse_id"], "word": r["word_hebrew"]} for r in rows]}}

    conn.close()
    return {"ok": False, "error": "Provide word or value"}


# ─── Hidden Patterns (Sod) ───

@app.get("/api/v1/sod")
def sod(verse: str | None = None, atbash_word: str | None = None, acrostic_book: str | None = None):
    """Explore hidden patterns — Atbash, acrostics, advanced gematria."""
    conn = get_db()
    result = {}

    if atbash_word:
        result["atbash"] = {"input": atbash_word, "decoded": atb.decode_atbash(atbash_word)}

    if acrostic_book:
        acro = acrostic.scan_book_for_acrostics(conn, acrostic_book)
        result["acrostic"] = acro if acro else {"note": "No acrostic found"}

    if verse:
        vid = verse
        row = conn.execute("SELECT v.text_hebrew, v.text_english FROM verses v WHERE v.id=?", (vid,)).fetchone()
        if row and row["text_hebrew"]:
            result["gematria"] = gematria_advanced.analyze_verse_gematria(row["text_hebrew"])
            result["hidden_names"] = hidden_names.find_divine_name_gematria_matches(conn, vid)

        # Notarikon
        if row and row["text_hebrew"]:
            from lib.sod.notarikon import first_letters, last_letters
            result["notarikon"] = {
                "first_letters": first_letters(row["text_hebrew"]),
                "last_letters": last_letters(row["text_hebrew"]),
            }

    conn.close()
    return {"ok": True, "data": result}


# ─── PaRDeS ───

@app.get("/api/v1/verses/{ref}/guide")
def get_passage_guide(ref: str, layer: str = Query("", description="Restrict to one connection layer (e.g. intertextual, sod). See orient/layers.")):
    """Instant passage guide from RAM cache — sub-ms, zero disk."""
    ref = ref.replace(":", ".").replace(" ", ".").lower()
    try:
        ref = normalize_ref(ref)
    except Exception:
        pass
    import re
    r = VERSE_CACHE.get(ref)
    if not r:
        m = re.match(r'([a-zA-Z0-9_]+)\.?(\d+)\.?(\d+)', ref)
        if m:
            vid = f"{m.group(1)}.{int(m.group(2))}.{int(m.group(3))}"
            r = VERSE_CACHE.get(vid)
    if not r:
        return _teaching_404(f"Verse not found: {ref}", hint=_ref_hint(ref))
    guide = GUIDE_CACHE.get(r["id"])
    if not guide:
        return {"ok": True, "data": {"verse": r["id"], "note": "No connections"}}
    connections = json.loads(guide["connections_json"])
    if layer:
        # Buckets are keyed by layer name (sod, intertextual, ...).
        match = next((k for k in connections if k.lower() == layer.lower()), None)
        if match is None:
            return JSONResponse(status_code=400, content={
                "ok": False,
                "error": f"Unknown layer: {layer}",
                "detail": f"Unknown layer: {layer}",
                "hint": f"Layers on this verse: {sorted(connections)}. See orient/layers.",
                "see": "/api/v1/orient",
            })
        connections = {match: connections[match]}
    total = sum(len(v) for v in connections.values()) if isinstance(connections, dict) else len(connections)
    return {
        "ok": True,
        "data": {
            "verse": r["id"],
            "connections": connections,
            "total_connections": total,
            "layer_count": len(connections) if isinstance(connections, dict) else 1,
            "gematria": json.loads(guide["gematria_json"]) if guide.get("gematria_json") and guide["gematria_json"] != "null" else None,
            "quality_summary": json.loads(guide["quality_summary"]) if guide.get("quality_summary") else None,
        }
    }

# ─── Lazy-loaded embedding model (loaded once, reused) ───
_EMBED_MODEL = None

def _get_embed_model():
    global _EMBED_MODEL
    if _EMBED_MODEL is None:
        try:
            from fastembed import TextEmbedding
            _EMBED_MODEL = TextEmbedding(
                model_name="sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2",
                max_length=512,
                cache_dir=str(Path.home() / ".cache" / "fastembed"),
            )
        except Exception as e:
            import logging
            logging.warning(f"Failed to load embedding model: {e}")
            return None
    return _EMBED_MODEL


@app.get("/api/v1/semantic-search")
def semantic_search(q: str = Query(..., description="Query text"), limit: int = 20, mode: str = "hybrid"):
    """Semantic search — find verses by meaning, not keywords.

    Uses transformer-based embeddings (paraphrase-multilingual-MiniLM-L12-v2)
    via sqlite-vec. Supports hybrid mode (vector + FTS5 BM25 fused with RRF).

    Query modes (auto-detected):
      - Verse refs (gen.1.1) → exact lookup
      - Hebrew/Greek words → gematria + embedding search
      - Natural language → hybrid vector + keyword
      - "exact phrase in quotes" → FTS5 exact match

    Args:
        q: Search query
        limit: Max results (default 20)
        mode: 'hybrid' (default, RRF fusion), 'vector' (pure semantic), 'keyword' (pure BM25)
    """
    conn = get_db_vec()

    # Check query cache
    from lib.api.query_cache import _make_key, _check_cache, _set_cache, _get_cache_table
    try:
        _get_cache_table(conn)
        cache_key = _make_key("semantic_search", (q.strip(), limit, mode), {})
        cached = _check_cache(conn, cache_key)
        if cached is not None:
            conn.close()
            return cached
    except Exception:
        log.warning("silent_exception", exc_info=True)
        pass

    # ── Query classifier ──
    qtype = _classify_query(q)
    results = []

    if qtype == "verse_ref":
        # Exact verse lookup: gen.1.1 or Genesis 1:1
        from lib.db import resolve_verse_id, parse_verse_id
        try:
            # Try dot format first
            parts = q.replace(":", ".").split()
            if len(parts) == 1 and parts[0].count(".") >= 2:
                b, ch, vs = parts[0].split(".")[:3]
                vid, _ = resolve_verse_id(conn, b, int(ch), int(vs))
                if vid:
                    v = conn.execute("""
                        SELECT v.id, v.text_english, v.text_hebrew, v.text_greek,
                               b.title as book_title, v.chapter, v.verse
                        FROM verses v JOIN books b ON b.id = v.book_id
                        WHERE v.id = ?
                    """, (vid,)).fetchone()
                    if v:
                        results.append(_format_verse_result(v, 1.0))
        except Exception:
            log.warning("silent_exception", exc_info=True)
            pass

    elif qtype == "hebrew_word":
        # Hebrew word: search gematria + embed
        heb_results = _search_hebrew(conn, q, limit)
        results.extend(heb_results)

    elif qtype == "greek_word":
        # Greek word: search gematria_greek + embed
        gr_results = _search_greek(conn, q, limit)
        results.extend(gr_results)

    if qtype in ("natural", "hebrew_word", "greek_word") or not results:
        # Run graph search as 3rd signal (uses entity + connection graph)
        graph_results = []
        try:
            from lib.api.graph_search import graph_search as _gs
            graph_results = _gs(conn, q, top_k=limit)
        except Exception:
            log.warning("silent_exception", exc_info=True)
            pass

        # Try vector search (requires pre-computed embeddings)
        model = _get_embed_model()
        if model is not None:
            try:
                vec_results = _vector_search(conn, model, q, limit, mode)
                results = _merge_results(results, vec_results, mode, list_c=graph_results, query=q)
            except Exception as e:
                import logging
                logging.warning(f"Vector search failed: {e}, falling back to keyword")
                kw_results = _keyword_search(conn, q, limit)
                results = _merge_results(results, kw_results, "keyword", list_c=graph_results, query=q)
        else:
            # Fallback to FTS5/keyword if vector search unavailable
            kw_results = _keyword_search(conn, q, limit)
            results = _merge_results(results, kw_results, "keyword", list_c=graph_results, query=q)

    # Optional cross-encoder reranking (graceful if unavailable)
    try:
        from lib.api.reranker import rerank_if_available
        reranked = rerank_if_available(q, results, top_k=limit)
        if reranked:
            results = reranked
    except Exception:
        log.warning("silent_exception", exc_info=True)
        pass

    response = {"ok": True, "data": {
        "query": q,
        "query_type": qtype,
        "mode": mode,
        "reranked": results != results[:limit],
        "total": len(results),
        "results": results[:limit],
    }}

    # Store in query cache
    try:
        cache_key = _make_key("semantic_search", (q.strip(), limit, mode), {})
        _set_cache(conn, cache_key, response)
    except Exception:
        log.warning("silent_exception", exc_info=True)
        pass

    conn.close()
    return response


def _classify_query(q):
    """Classify a search query to route to the best backend."""
    qs = q.strip()

    # Verse reference: gen.1.1, Genesis 1:1
    if re.match(r'^[a-z]{2,6}\.\d+\.\d+$', qs, re.IGNORECASE):
        return "verse_ref"
    if re.match(r'^[A-Za-z]+\s+\d+:\d+$', qs):
        return "verse_ref"

    # Hebrew word (contains Hebrew Unicode)
    if re.search(r'[\u0590-\u05FF]', qs):
        return "hebrew_word"

    # Greek word
    if re.search(r'[\u0370-\u03FF\u1F00-\u1FFF]', qs):
        return "greek_word"

    # Exact phrase query
    if qs.startswith('"') and qs.endswith('"'):
        return "exact_phrase"

    # Default: natural language
    return "natural"


def _vector_search(conn, model, query, limit, mode):
    """Search using transformer embeddings."""
    import struct
    import_array = "query"
    if mode in ("hybrid", "keyword"):
        batch_size_k = limit
    else:
        batch_size_k = limit

    # Embed query directly (paraphrase model doesn't need 'query:' prefix like E5)
    query_text = query
    query_vec = list(model.embed([query_text]))[0]
    vec_bytes = struct.pack(f'{len(query_vec)}f', *query_vec)

    rows = conn.execute("""
        SELECT verse_id, distance FROM vec_verses
        WHERE embedding MATCH ? AND k = ?
        ORDER BY distance
    """, (vec_bytes, batch_size_k * 2)).fetchall()

    results = []
    for r in rows:
        v = conn.execute("""
            SELECT v.id, v.text_english, v.text_hebrew, v.text_greek,
                   b.title as book_title, v.chapter, v.verse
            FROM verses v JOIN books b ON b.id = v.book_id
            WHERE v.id = ?
        """, (r["verse_id"],)).fetchone()
        if v:
            score = 1.0 - r["distance"]
            if score > 0.15:  # Relevance threshold
                r2 = _format_verse_result(v, round(score, 4))
                r2["_score_vec"] = score
                r2["_score_bm25"] = 0.0
                results.append(r2)

    return results


def _sanitize_fts_query(query):
    """Sanitize a query string for FTS5 trigram search.

    Trigrams handle substring matching natively, so we don't need
    the `*` prefix wildcards or special operators that the porter
    tokenizer required.

    FTS5 interprets these characters as operators or syntax:
      ? - / ( ) "  * ^ ~ + .
    Unicity benchmarks found 83% of BEIR queries crashed FTS5
    because of `?` at end of questions — strip them all.
    """
    query = query.replace('"', '""')
    # Strip FTS5 special characters that cause syntax errors
    for c in '?/()*^~+':
        query = query.replace(c, ' ')
    # Hyphen: FTS5 NOT operator — replace standalone hyphens with space
    query = query.replace(' - ', '   ')
    # Dot: FTS5 column reference separator
    query = query.replace('.', ' ')
    import re
    query = re.sub(r'\s+', ' ', query)
    return query.strip()


def _ngrams(text, n=3):
    """Generate n-gram tokens from text."""
    text = text.strip()
    if len(text) < n:
        return [text] if text else []
    return [text[i:i+n] for i in range(len(text) - n + 1)]


def _trigram_search(conn, query, limit):
    """Search using trigram FTS5 — substring matching, cross-lingual, typo-tolerant.

    Strategy:
      1. AND query — matches ALL trigrams (best ranking for exact substrings)
      2. OR query — matches ANY trigram (typo-tolerant fallback)
      3. Empty — caller falls back to LIKE

    The trigram tokenizer indexes every 3-char substring, so a typo like
    'genis' still shares some trigrams with 'genesis' ('gen'), and the
    BM25 rank pushes the best match to the top.
    """
    if len(query) < 2:
        return []

    sanitized = _sanitize_fts_query(query)

    # 1. Try AND query first (exact trigram overlap — best ranking)
    try:
        rows = conn.execute("""
            SELECT v.id, v.text_english, v.text_hebrew, v.text_greek,
                   b.title as book_title, v.chapter, v.verse
            FROM verses_fts_trigram f
            JOIN verses v ON v.id = f.verse_id
            JOIN books b ON b.id = v.book_id
            WHERE verses_fts_trigram MATCH ?
            ORDER BY rank
            LIMIT ?
        """, (sanitized, limit)).fetchall()
        if rows:
            return [_format_verse_result(v, 0.5) for v in rows]
    except Exception:
        log.warning("silent_exception", exc_info=True)
        pass

    # 2. Try OR query (typo-tolerant — match any trigram)
    ngrams = _ngrams(sanitized, 3)
    if len(ngrams) >= 2:
        try:
            or_query = " OR ".join(f'"{g}"' for g in ngrams if len(g) == 3)
            if or_query:
                rows = conn.execute("""
                    SELECT v.id, v.text_english, v.text_hebrew, v.text_greek,
                           b.title as book_title, v.chapter, v.verse
                    FROM verses_fts_trigram f
                    JOIN verses v ON v.id = f.verse_id
                    JOIN books b ON b.id = v.book_id
                    WHERE verses_fts_trigram MATCH ?
                    ORDER BY rank
                    LIMIT ?
                """, (or_query, limit)).fetchall()
                if rows:
                    return [_format_verse_result(v, 0.4) for v in rows]
        except Exception:
            log.warning("silent_exception", exc_info=True)
            pass

    return []


def _keyword_search(conn, query, limit):
    """Search using trigram FTS5 + LIKE fallback for typo tolerance."""
    # 1. Try trigram FTS5 first (substring matching, BM25 ranked)
    results = _trigram_search(conn, query, limit)
    if results:
        for r in results:
            r["_score_vec"] = 0.0
            r["_score_bm25"] = 0.5
        return results

    # 2. Fallback to LIKE for typo tolerance and very short queries
    try:
        rows = conn.execute("""
            SELECT v.id, v.text_english, v.text_hebrew, v.text_greek,
                   b.title as book_title, v.chapter, v.verse
            FROM verses v
            JOIN books b ON b.id = v.book_id
            WHERE v.text_english LIKE ?
            LIMIT ?
        """, (f"%{query}%", limit)).fetchall()
    except Exception:
        return []

    results = []
    for v in rows:
        r = _format_verse_result(v, 0.5)
        r["_score_vec"] = 0.0
        r["_score_bm25"] = 0.5
        results.append(r)
    return results


def _search_hebrew(conn, query, limit):
    """Search for a Hebrew word — trigram first, then gematria table for gematria data."""
    # 1. Try trigram FTS5 first (works for any Hebrew substring)
    trigram_hits = _trigram_search(conn, query, limit)
    if trigram_hits:
        return trigram_hits

    # 2. Fallback: search gematria table (niqqud-stripped matching, word-level)
    cons = "".join(c for c in query if '\u05D0' <= c <= '\u05EA' or '\u05EF' <= c <= '\u05F2')
    like = f"%{cons}%" if cons else f"%{query}%"

    rows = conn.execute("""
        SELECT DISTINCT v.id, v.text_english, v.text_hebrew, v.text_greek,
               b.title as book_title, v.chapter, v.verse,
               g.value_standard, g.word_hebrew
        FROM gematria g
        JOIN verses v ON v.id = g.verse_id
        JOIN books b ON b.id = v.book_id
        WHERE g.word_hebrew LIKE ?
        LIMIT ?
    """, (like, limit)).fetchall()

    results = []
    for v in rows:
        r = _format_verse_result(v, 0.8)
        r["gematria"] = v["value_standard"]
        r["word_hebrew"] = v["word_hebrew"]
        results.append(r)
    return results


def _search_greek(conn, query, limit):
    """Search for a Greek word — trigram first, then gematria_greek table."""
    # 1. Try trigram FTS5 first (works for any Greek substring)
    trigram_hits = _trigram_search(conn, query, limit)
    if trigram_hits:
        return trigram_hits

    # 2. Fallback: search gematria_greek table (word-level with gematria data)
    rows = conn.execute("""
        SELECT DISTINCT v.id, v.text_english, v.text_hebrew, v.text_greek,
               b.title as book_title, v.chapter, v.verse,
               g.value_standard as gematria, g.word_greek
        FROM gematria_greek g
        JOIN verses v ON v.id = g.verse_id
        JOIN books b ON b.id = v.book_id
        WHERE g.word_greek LIKE ?
        LIMIT ?
    """, (f"%{query}%", limit)).fetchall()

    results = []
    for v in rows:
        r = _format_verse_result(v, 0.8)
        r["gematria"] = v["gematria"]
        r["word_greek"] = v["word_greek"]
        results.append(r)
    return results


def _format_verse_result(v, score):
    """Format a verse result dict."""
    return {
        "verse": v["id"],
        "reference": format_reference(v["book_title"], v["id"], v["chapter"], v["verse"]),
        "book": v["book_title"],
        "text": (v["text_english"] or "")[:300],
        "text_hebrew": (v["text_hebrew"] or "")[:150],
        "text_greek": (v["text_greek"] or "")[:150],
        "similarity": score,
    }


def _get_dat_alphas(query: str, entity_ratio: float = 0.0) -> tuple[float, float, float]:
    """Compute query-adaptive 3D alpha weights for hybrid search fusion.

    Uses DAT (Dynamic Alpha Tuning, arXiv 2503.23013) heuristics:
    - Long queries → favor semantic (vector)
    - Question structure → favor semantic
    - Entity mentions → favor graph
    - Hebrew/Greek Unicode → favor exact BM25
    - Verse reference → favor BM25 + graph

    Returns (alpha_vec, alpha_bm25, alpha_graph) summing to 1.0.
    """
    alpha_vec, alpha_bm25, alpha_graph = 0.40, 0.45, 0.15
    q = query.strip()

    # Length signal: long queries are more semantic
    words = q.split()
    if len(words) > 5:
        alpha_vec += 0.10
        alpha_bm25 -= 0.05

    # Question signal
    if q.lower().startswith(("what", "how", "why", "when", "where", "which", "who", "is", "are", "can", "does", "did", "was")):
        alpha_vec += 0.10
        alpha_bm25 -= 0.05

    # Entity mention signal
    if entity_ratio > 0.3:
        alpha_graph += 0.10
        alpha_bm25 -= 0.05
    elif entity_ratio > 0.15:
        alpha_graph += 0.05
        alpha_bm25 -= 0.03

    # Hebrew/Greek Unicode → exact-match heavy
    if any(ord(c) > 0x05D0 for c in q):
        alpha_bm25 += 0.20
        alpha_vec -= 0.10

    # Verse reference pattern (book.chapter.verse or chapter:verse)
    if re.search(r'\b[a-z]{2,5}\.\d+\.\d+\b|\b\d+:\d+\b', q):
        alpha_bm25 += 0.15
        alpha_graph += 0.10
        alpha_vec -= 0.10

    # Short query (≤3 words) → favor BM25
    if len(words) <= 3:
        alpha_bm25 += 0.05
        alpha_graph -= 0.03

    # Normalize to sum = 1.0
    total = alpha_vec + alpha_bm25 + alpha_graph
    return (alpha_vec / total, alpha_bm25 / total, alpha_graph / total)


def _merge_results(list_a, list_b, mode, list_c=None, query=""):
    """Merge result lists using RRF (Reciprocal Rank Fusion).

    Supports 2-way (vector + BM25) and 3-way (vector + BM25 + graph)
    fusion. Uses DAT 3D alphas for query-adaptive weighting.

    Args:
        list_a: Primary results (BM25/keyword).
        list_b: Secondary results (vector/semantic).
        mode: 'vector', 'keyword', or 'hybrid'.
        list_c: Optional 3rd signal (graph-search results).
        query: Original search query (for DAT alphas).
    """
    if mode == "vector":
        return list_b
    if mode == "keyword":
        return list_a if list_a else list_b

    # Hybrid RRF merge
    K = 60

    # Compute DAT 3D alphas
    has_graph_data = list_c is not None and len(list_c) > 0
    entity_ratio = 0.0
    if has_graph_data:
        entity_count = sum(1 for r in list_c if r.get("entity_match", False))
        total_graph = len(list_c)
        entity_ratio = entity_count / max(total_graph, 1)

    alpha_vec, alpha_bm25, alpha_graph = _get_dat_alphas(query, entity_ratio)

    # Graph is only used when data exists
    if not has_graph_data:
        alpha_graph = 0.0
        # Redistribute graph weight to vec + bm25 proportionally
        total = alpha_vec + alpha_bm25
        alpha_vec /= total
        alpha_bm25 /= total

    seen = {}
    all_lists = [list_a, list_b]
    if has_graph_data:
        all_lists.append(list_c)
    alphas = [alpha_bm25, alpha_vec]
    if has_graph_data:
        alphas.append(alpha_graph)

    for lst, alpha in zip(all_lists, alphas):
        for rank, r in enumerate(lst):
            vid = r["verse"]
            if vid not in seen:
                seen[vid] = {**r, "_rrf_score": 0.0, "_ranks": []}
            seen[vid]["_rrf_score"] += alpha * (1.0 / (K + rank))
            seen[vid]["_ranks"].append(rank + 1)
            # Preserve graph explanation if present
            if "explanation" in r:
                seen[vid]["graph_explanation"] = r["explanation"]

    # Sort by RRF score descending
    sorted_results = sorted(seen.values(), key=lambda x: -x["_rrf_score"])
    # Clean up internal fields
    for r in sorted_results:
        r.pop("_ranks", None)
        r.pop("_score_vec", None)
        r.pop("_score_bm25", None)
        # Keep _rrf_score as similarity for sorting
        r["similarity"] = round(r.pop("_rrf_score", 0), 4)
    return sorted_results


@app.get("/api/v1/pardes/{ref:path}")
def get_pardes(ref: str, level: str | None = None):
    """Get connections grouped by PaRDeS interpretation level."""
    resp = get_verse(ref, context=0, show_signals=False)
    if not resp["ok"]:
        return resp
    data = resp["data"]
    conns = data.get("connections", {})

    by_level = {}
    for layer, items in conns.items():
        for item in items:
            lvl = get_pardes_level(layer, item["type"])
            if level and lvl != level:
                continue
            if lvl not in by_level:
                info = PARDES_LEVELS.get(lvl, {})
                by_level[lvl] = {"name": info.get("name", lvl), "hebrew": info.get("hebrew", ""), "color": info.get("color", "#999"), "connections": []}
            by_level[lvl]["connections"].append({**item, "layer": layer})

    return {"ok": True, "data": {"verse": ref, "levels": by_level}}


# ─── Info ───

@app.get("/api/v1/info")
def get_info():
    """Get database and system statistics.

    Cached after first call: the connection/quality aggregates scan 1.35M rows
    (~11s cold) and this endpoint is polled by the client on a timer. The data
    is static for the life of the process, so compute once and serve from RAM.
    """
    global INFO_CACHE
    if INFO_CACHE is not None:
        return INFO_CACHE
    conn = get_db()
    layers = conn.execute("SELECT layer, COUNT(*) as c FROM connections GROUP BY layer ORDER BY layer").fetchall()
    quality = conn.execute("SELECT quality_level, COUNT(*) as c FROM connections GROUP BY quality_level").fetchall()
    pg = conn.execute("SELECT COUNT(*) as c FROM passage_guides").fetchone()["c"]
    nv = conn.execute("SELECT COUNT(*) as c FROM verses").fetchone()["c"]
    conn.close()

    INFO_CACHE = {
        "ok": True,
        "data": {
            "total_connections": sum(r["c"] for r in layers),
            "total_verses": nv,
            "hebrew_gematria": 305507,
            "greek_isopsephy": 137536,
            "passage_guides": pg,
            "layers": {r["layer"]: r["c"] for r in layers},
            "quality": {r["quality_level"]: r["c"] for r in quality},
            "tools_available": len(TOOL_REGISTRY),
        }
    }
    return INFO_CACHE


@app.get("/api/v1/books")
def get_books():
    """Get all works and their books for navigation — served from RAM cache."""
    global BOOKS_CACHE
    if BOOKS_CACHE is not None:
        return {"ok": True, "data": BOOKS_CACHE}
    # Fall back to direct SQLite for multi-worker or cold start
    conn = get_db()
    works_rows = conn.execute("SELECT id, title, subtitle FROM works ORDER BY position").fetchall()
    counts = {}
    try:
        for row in conn.execute(
            "SELECT SUBSTR(id, 1, INSTR(id, '.') - 1) AS b, COUNT(*) AS n FROM verses GROUP BY b"
        ).fetchall():
            counts[row["b"]] = row["n"]
    except Exception:
        counts = {}
    result = []
    for w in works_rows:
        books = conn.execute(
            "SELECT id, title, subtitle FROM books WHERE work_id=? ORDER BY position",
            (w["id"],)
        ).fetchall()
        result.append({
            "id": w["id"],
            "title": w["title"],
            "subtitle": w["subtitle"],
            "books": [{
                "id": b["id"],
                "title": b["title"],
                "subtitle": b["subtitle"],
                "verses": counts.get(b["id"], 0),
                "available": counts.get(b["id"], 0) > 0,
            } for b in books],
        })
    conn.close()
    return {"ok": True, "data": {"works": result, "total": len(result)}}


# ─── Lexicon (Word Dictionary) ───

@app.get("/api/v1/grammar/{ref:path}")
def get_chapter_grammar(ref: str):
    """Get word-level grammar/gematria data for all verses in a chapter.

    /api/v1/grammar/isa.55  → Word data for all verses in Isaiah 55
    """
    ref_clean = ref.strip("/")
    parts = ref_clean.split(".")
    if len(parts) < 2:
        raise HTTPException(status_code=400, detail="Use format: book.chapter (e.g., isa.55)")
    book_id = parts[0]
    chapter_num = int(parts[1])

    conn = get_db()
    verse_prefix = f"{book_id}.{chapter_num}."

    # Check if Greek NT data is available
    nt_books = ['matt','mark','luke','john','acts','rom','1cor','2cor','gal','eph','phil','col','1thes','2thes','1tim','2tim','titus','philem','heb','james','1pet','2pet','1john','2john','3john','jude','rev']
    is_greek = book_id in nt_books

    if is_greek:
        rows = conn.execute("""
            SELECT g.verse_id, g.word_greek as word_hebrew, '' as word_english,
                   g.morph, g.lemma, g.word_index,
                   g.value_standard, g.value_ordinal, g.value_reduced,
                   COALESCE(l.definition, '') as gloss
            FROM gematria_greek g
            LEFT JOIN lexicon l ON l.hebrew = g.lemma
            WHERE g.verse_id LIKE ?
            ORDER BY g.verse_id, g.word_index
        """, (f"{verse_prefix}%",)).fetchall()
    else:
        # Fetch raw gematria data, then enrich with lexicon/gloss in Python
        # (SQL joins on compound lemmas like "b/7225" are unreliable)
        rows = conn.execute("""
            SELECT g.verse_id, g.word_hebrew, g.word_english, g.morph, g.lemma, g.word_index,
                   g.value_standard, g.value_ordinal, g.value_reduced
            FROM gematria g
            WHERE g.verse_id LIKE ?
            ORDER BY g.verse_id, g.word_index
        """, (f"{verse_prefix}%",)).fetchall()

        # Build lookup maps from lemma_gloss and lexicon
        gloss_map = {}
        for r in conn.execute("SELECT lemma, english_gloss FROM lemma_gloss"):
            gloss_map[r['lemma']] = r['english_gloss'] or ''
        lex_map = {}
        for r in conn.execute("SELECT lemma, definition, part_of_speech, root_letters FROM lexicon"):
            lex_map[r['lemma']] = dict(r)

        def extract_lemma_key(raw_lemma):
            """Extract the numeric key from a compound lemma like 'b/7225' -> '7225'."""
            if '/' in raw_lemma:
                return raw_lemma.split('/')[1]
            return raw_lemma

        def lookup_gloss(raw_lemma):
            """Try full lemma match first, then numeric extraction."""
            if raw_lemma in gloss_map:
                return gloss_map[raw_lemma]
            key = extract_lemma_key(raw_lemma)
            return gloss_map.get(key, '')

        def lookup_lexicon(raw_lemma):
            """Try full lemma match first, then numeric extraction."""
            if raw_lemma in lex_map:
                return lex_map[raw_lemma]
            key = extract_lemma_key(raw_lemma)
            return lex_map.get(key, {})

    # Group by verse
    verses = {}
    for w in rows:
        vid = w["verse_id"]
        if vid not in verses:
            verses[vid] = []
        morph = w["morph"] or ""
        morph[:2] if len(morph) >= 2 else ""
        color = "#cccccc"
        for pfx, c in MORPH_COLORS.items():
            if morph.startswith(pfx):
                color = c
                break
        word_raw = w["word_hebrew"] or ""
        # Clean Hebrew: remove / separators
        word_clean = word_raw.replace("/", "")
        # Transliterate using biblical-transliteration schemes
        try:
            translit = _hebrew_trans.transliterate_word(word_clean)
        except Exception:
            translit = ""
        try:
            translit_sbl = _hebrew_trans_sbl.transliterate_word(word_clean)
        except Exception:
            translit_sbl = translit
        try:
            translit_phonetic = _hebrew_trans_phonetic.transliterate_word(word_clean)
        except Exception:
            translit_phonetic = translit
        # Look up gloss and lexicon data in Python
        raw_lemma = w["lemma"] or ""
        gloss = lookup_gloss(raw_lemma)
        lex = lookup_lexicon(raw_lemma)
        verses[vid].append({
            "hebrew": word_raw,
            "hebrew_clean": word_clean,
            "transliteration": translit,
            "transliteration_sbl": translit_sbl,
            "transliteration_phonetic": translit_phonetic,
            "english": gloss or w["word_english"] or "",
            "definition": lex.get("definition", ""),
            "morph": morph,
            "pos": lex.get("part_of_speech", ""),
            "root_letters": lex.get("root_letters", ""),
            "lemma": raw_lemma,
            "word_index": w["word_index"],
            "color": color,
            "gematria": {"standard": w["value_standard"], "ordinal": w["value_ordinal"], "reduced": w["value_reduced"]},
        })

    conn.close()
    return {"ok": True, "data": {"ref": ref_clean, "total_verses": len(verses), "verses": verses}}


@app.get("/api/v1/connections/chapter/{ref:path}")
def get_chapter_connections(ref: str):
    """Get all non-structural connections for a chapter (intertextual, geographic, etc.).

    /api/v1/connections/chapter/isa.55
    """
    ref_clean = normalize_ref(ref.strip("/"), expect="chapter")
    parts = ref_clean.split(".")
    if len(parts) < 2:
        raise HTTPException(status_code=400, detail="Use format: book.chapter (e.g., isa.55)")
    book_id = parts[0]
    chapter_num = int(parts[1])
    prefix = f"{book_id}.{chapter_num}.%"

    conn = get_db()
    rows = conn.execute("""
        SELECT c.source_verse, c.target_verse, c.type, c.subtype, c.layer, c.confidence, c.metadata
        FROM connections c
        WHERE c.source_verse LIKE ?
        AND c.layer NOT IN ('structural', 'linguistic')
        ORDER BY c.source_verse, c.type
    """, (prefix,)).fetchall()

    by_verse = {}
    for r in rows:
        vnum = r["source_verse"].split(".")[-1]
        if vnum not in by_verse:
            by_verse[vnum] = []
        by_verse[vnum].append({
            "type": r["type"],
            "layer": r["layer"],
            "target": r["target_verse"],
            "subtype": r["subtype"],
            "confidence": r["confidence"],
        })

    conn.close()
    return {"ok": True, "data": {"ref": ref_clean, "verses": by_verse}}


# ─── Footnotes (from LDS Church API) ───


@app.get("/api/v1/footnotes/{ref:path}")
def get_footnotes(ref: str):
    """Get footnotes for a verse or chapter.

    /api/v1/footnotes/isa.55.6     → Footnotes for Isa 55:6
    /api/v1/footnotes/isa.55       → All footnotes in Isa 55
    """
    import json as _json
    ref_clean = ref.strip("/")
    conn = get_db()

    # Determine match pattern
    parts = ref_clean.split(".")
    if len(parts) >= 3:
        match = ref_clean  # exact verse match: isa.55.6
        where_clause = "verse_id = ?"
    else:
        match = f"{ref_clean}.%"  # chapter match: isa.55.%
        where_clause = "verse_id LIKE ?"

    rows = conn.execute(f"""
        SELECT id, verse_id, marker, word_index, context_word, category, body_html, reference_data
        FROM footnotes
        WHERE {where_clause}
        ORDER BY verse_id, word_index
    """, (match,)).fetchall()

    if not rows:
        conn.close()
        return {"ok": True, "data": {"ref": ref_clean, "footnotes": [], "total": 0}}

    footnotes = []
    for r in rows:
        ref_data = {}
        with contextlib.suppress(_json.JSONDecodeError, TypeError):
            ref_data = _json.loads(r["reference_data"]) if r["reference_data"] else {}
        fn = {
            "id": r["id"],
            "verse_id": r["verse_id"],
            "marker": r["marker"],
            "word_index": r["word_index"],
            "context_word": r["context_word"],
            "category": r["category"],
            "body_html": r["body_html"],
            "references": ref_data if isinstance(ref_data, list) else [],
        }
        footnotes.append(fn)

    conn.close()
    return {"ok": True, "data": {
        "ref": ref_clean,
        "footnotes": footnotes,
        "total": len(footnotes),
    }}


# ─── TSK Cross-References (Treasury of Scripture Knowledge) ───


@app.get("/api/v1/tsk-crossrefs/{ref:path}")
def get_tsk_crossrefs(ref: str):
    """Get Treasury of Scripture Knowledge cross-references for a verse or chapter.

    /api/v1/tsk-crossrefs/isa.55.6     → TSK refs for Isa 55:6
    /api/v1/tsk-crossrefs/isa.55       → All TSK refs in Isa 55
    """
    ref_clean = ref.strip("/")
    conn = get_db()

    if ref_clean.count(".") >= 2:
        # Verse-level: isa.55.6
        rows = conn.execute("""
            SELECT c.target_verse, c.type, c.confidence
            FROM connections c
            WHERE c.source_verse = ? AND c.discovered_by = 'tsk'
            ORDER BY c.confidence DESC
        """, (ref_clean,)).fetchall()
        refs = [{
            "source_verse": ref_clean,
            "target_verse": r["target_verse"],
            "type": r["type"],
            "confidence": r["confidence"],
        } for r in rows]
    else:
        # Chapter-level: isa.55
        prefix = f"{ref_clean}.%"
        rows = conn.execute("""
            SELECT c.source_verse, c.target_verse, c.type, c.confidence
            FROM connections c
            WHERE c.source_verse LIKE ? AND c.discovered_by = 'tsk'
            ORDER BY c.source_verse, c.confidence DESC
        """, (prefix,)).fetchall()
        refs = [{
            "source_verse": r["source_verse"],
            "target_verse": r["target_verse"],
            "type": r["type"],
            "confidence": r["confidence"],
        } for r in rows]

    conn.close()
    return {"ok": True, "data": {
        "ref": ref_clean,
        "cross_references": refs,
        "total": len(refs),
    }}


# ─── Genealogy ───

@app.get("/api/v1/genealogy/{person}")
def genealogy(person: str):
    """Get genealogical connections for a person entity."""
    conn = get_db()

    # Find verse IDs for this person
    verses = conn.execute("""
        SELECT ve.verse_id
        FROM verse_entities ve
        JOIN entity_links e ON e.entity_id = ve.entity_id
        WHERE e.english_name LIKE ? AND ve.relationship_type = 'mentions'
        ORDER BY ve.verse_id
    """, (f'%{person}%',)).fetchall()

    if not verses:
        # Try searching by entity_id directly
        verses = conn.execute("""
            SELECT ve.verse_id
            FROM verse_entities ve
            WHERE ve.entity_id LIKE ? AND ve.relationship_type = 'mentions'
            ORDER BY ve.verse_id
        """, (f'%{person}%',)).fetchall()

    verse_ids = [v[0] for v in verses]

    # Get connections between these verses
    connections = []
    if len(verse_ids) >= 2:
        for i in range(len(verse_ids)):
            for j in range(i + 1, len(verse_ids)):
                row = conn.execute("""
                    SELECT c.source_verse, c.target_verse, c.type, c.subtype
                    FROM connections c
                    WHERE c.source_verse=? AND c.target_verse=?
                       OR c.source_verse=? AND c.target_verse=?
                """, (verse_ids[i], verse_ids[j], verse_ids[j], verse_ids[i])).fetchall()
                for r in row:
                    connections.append(dict(r))

    conn.close()
    return {
        "ok": True,
        "data": {
            "person": person,
            "verses": verse_ids[:50],
            "connections": connections[:100],
            "total_verses": len(verse_ids),
        }
    }


# ─── OT-in-NT Catalog ───

@app.get("/api/v1/ot-in-nt")
def ot_in_nt(book: str = Query("", description="Filter by NT book (e.g., 'matt', 'rom')")):
    """Get all Old Testament quotations used in the New Testament.

    Aggregates direct_quotation, allusion, prophetic_fulfillment,
    and modified_quotation connections from OT→NT.
    """
    conn = get_db()

    query = """
        SELECT c.source_verse, c.target_verse, c.type, c.strength,
               c.confidence, c.subtype, vs.text_english as source_text,
               vt.text_english as target_text, vs.book_id as ot_book,
               vt.book_id as nt_book
        FROM connections c
        JOIN verses vs ON vs.id = c.source_verse
        JOIN verses vt ON vt.id = c.target_verse
        WHERE (c.type = 'direct_quotation' OR c.type = 'allusion'
            OR c.type = 'prophetic_fulfillment' OR c.type = 'modified_quotation')
          AND vs.has_hebrew = 1
          AND vs.has_hebrew IS NOT NULL
    """

    # OT books (those with Hebrew)
    ot_books_query = """
        AND vs.book_id IN ('gen','exo','lev','num','deu','josh','judg','ruth','1sam','2sam','1kgs','2kgs',
                           '1chr','2chr','ezra','neh','esth','job','psa','prov','eccl','song','isa',
                           'jer','lam','ezek','dan','hos','joel','amos','obad','jonah','mic','nah',
                           'hab','zeph','hag','zech','mal')
    """
    query += ot_books_query

    # Filter by NT book
    if book:
        query += " AND vt.book_id = ?"
        rows = conn.execute(query, (book,)).fetchall()
    else:
        rows = conn.execute(query).fetchall()

    # Group by NT book
    by_nt_book = {}
    for r in rows:
        nt = r['nt_book']
        if nt not in by_nt_book:
            by_nt_book[nt] = []
        by_nt_book[nt].append({
            'ot_verse': r['source_verse'],
            'nt_verse': r['target_verse'],
            'type': r['type'],
            'strength': r['strength'],
            'confidence': r['confidence'],
            'ot_text': (r['source_text'] or '')[:150],
            'nt_text': (r['target_text'] or '')[:150],
        })

    # Sort each NT book's entries by OT verse
    for nt in by_nt_book:
        by_nt_book[nt].sort(key=lambda x: x['ot_verse'])

    conn.close()
    return {
        "ok": True,
        "data": {
            "total": sum(len(v) for v in by_nt_book.values()),
            "by_nt_book": by_nt_book,
        }
    }


# ─── Connection Feedback ───

class ConnectionFeedback(BaseModel):
    connection_id: int | None = None
    source_verse: str | None = None
    target_verse: str | None = None
    action: str = "confirm"  # 'confirm', 'reject', 'unclear'

@app.post("/api/v1/connections/feedback")
def connection_feedback(fb: ConnectionFeedback):
    """Submit user feedback on a connection.

    Confirming a connection increments its confirmation_count.
    Users can confirm, reject, or mark a connection as unclear.
    This feedback improves the quality signal over time.
    """
    conn = get_db()

    if fb.connection_id:
        row = conn.execute("SELECT * FROM connections WHERE id = ?", (fb.connection_id,)).fetchone()
    elif fb.source_verse and fb.target_verse:
        row = conn.execute("""
            SELECT * FROM connections
            WHERE source_verse = ? AND target_verse = ?
            LIMIT 1
        """, (fb.source_verse, fb.target_verse)).fetchone()
    else:
        conn.close()
        return {"ok": False, "error": "Provide connection_id or source_verse+target_verse"}

    if not row:
        conn.close()
        return {"ok": False, "error": "Connection not found"}

    cid = row["id"]

    if fb.action == "confirm":
        conn.execute("UPDATE connections SET confirmation_count = COALESCE(confirmation_count, 0) + 1 WHERE id = ?", (cid,))
        msg = "Confirmed"
    elif fb.action == "reject":
        conn.execute("UPDATE connections SET deprecated = 1, deprecation_reason = 'user_reported', confirmation_count = COALESCE(confirmation_count, 0) - 1 WHERE id = ?", (cid,))
        msg = "Rejected"
    elif fb.action == "unclear":
        conn.execute("UPDATE connections SET quality_level = 'speculative', confirmation_count = COALESCE(confirmation_count, 0) - 1 WHERE id = ?", (cid,))
        msg = "Marked unclear"
    else:
        conn.close()
        return {"ok": False, "error": f"Unknown action: {fb.action}"}

    conn.commit()
    conn.close()
    return {"ok": True, "data": {"connection_id": cid, "action": fb.action, "message": msg}}


@app.get("/api/v1/connections/{connection_id}/status")
def get_connection_status(connection_id: int):
    """Get the current status and signals for a specific connection."""
    conn = get_db()
    row = conn.execute("SELECT * FROM connections WHERE id = ?", (connection_id,)).fetchone()
    conn.close()
    if not row:
        raise HTTPException(status_code=404, detail="Connection not found")

    result = dict(row)
    signals = rate_connection_row(result)
    result["signals"] = signals
    return {"ok": True, "data": result}


# ─── Generic Tool Endpoint (auto-generated from TOOL_REGISTRY) ───
# Every tool registered in lib/api/__init__.py is available here.
# GET for simple args, POST for complex args (body JSON).

_USER_SCOPED_TOOL_NAMES = frozenset({
    "scripture_quiz_progress",
    "scripture_hebrew_progress",
    "scripture_hebrew_placement",
    "scripture_assess_start",
    "scripture_assess_answer",
    "scripture_assess_progress",
    "scripture_diagnostic_start",
    "scripture_diagnostic_answer",
    "scripture_diagnostic_report",
})


def _bind_tool_user(tool_name: str, args: dict, request: Request, session_token: str = ""):
    """Bind user-scoped generic tools to a bearer/session owner."""
    if tool_name not in _USER_SCOPED_TOOL_NAMES:
        return
    authorization = request.headers.get("authorization", "")
    if authorization:
        scheme, _, value = authorization.partition(" ")
        if scheme.lower() != "bearer" or not value.strip():
            raise HTTPException(401, "Invalid authorization header")
        session_token = value.strip()
    if session_token:
        from web.routes.auth import _resolve_user_from_token
        user_id = _resolve_user_from_token(session_token)
        if not user_id:
            raise HTTPException(401, "Invalid or expired session token")
        args["user_id"] = user_id
        return
    requested = args.get("user_id", "default")
    from web.routes.auth import is_anon_device_id as _is_anon
    if requested not in ("", "default", "anonymous") and not _is_anon(requested):
        raise HTTPException(401, "session_token required for a user-scoped tool")
    args["user_id"] = requested if _is_anon(requested) else "default"

def _validate_tool_args(tool_name: str, schema: dict, args: dict):
    """422 (not 500) when required tool params are missing — the teaching-error
    treatment for /tools/{name}, naming the missing parameter. Returns a
    JSONResponse on failure, None when the call may dispatch."""
    required = schema.get("required", []) or []
    missing = [p for p in required if p not in args or args[p] is None]
    if not missing:
        return None
    names = ", ".join(f"'{p}'" for p in missing)
    return JSONResponse(
        status_code=422,
        content={
            "ok": False,
            "error": f"Missing required parameter(s) for {tool_name}: {names}",
            "detail": f"Missing required parameter(s) for {tool_name}: {names}",
            "hint": f"See the parameter schema at GET /api/v1/tools (entry '{tool_name}')",
            "see": "/api/v1/tools",
        },
    )


@app.get("/api/v1/tools/{tool_name:path}")
def call_tool_get(tool_name: str, request: Request):
    """Call any registered tool by name — auto-generated from the shared tool registry.

    Query params are passed as tool arguments. For complex tools, use POST.
    See /docs for schema-per-tool documentation (coming in next iteration).
    """
    # Strip leading/trailing slashes
    tool_name = tool_name.strip("/")
    if tool_name not in TOOL_REGISTRY:
        return _teaching_404(
            f"Unknown tool: {tool_name}",
            hint="List every callable tool and its schema at GET /api/v1/tools",
            see="/api/v1/tools",
        )

    fn, schema, desc = TOOL_REGISTRY[tool_name]
    args = dict(request.query_params)
    session_token = args.pop("session_token", "")

    # Parse types per schema
    props = schema.get("properties", {})
    typed_args = {}
    for key, val in args.items():
        if key in props:
            ptype = props[key].get("type", "string")
            try:
                if ptype == "integer":
                    typed_args[key] = int(val)
                elif ptype == "number":
                    typed_args[key] = float(val)
                elif ptype == "boolean":
                    typed_args[key] = val.lower() in ("true", "1", "yes")
                elif ptype == "array":
                    # Arrays can be passed as comma-separated or repeated params
                    if val.startswith("[") and val.endswith("]"):
                        typed_args[key] = json.loads(val)
                    else:
                        typed_args[key] = [
                            v.strip() for v in val.split(",") if v.strip()
                        ]
                else:
                    typed_args[key] = val
            except (ValueError, json.JSONDecodeError):
                typed_args[key] = val

    bad = _validate_tool_args(tool_name, schema, typed_args)
    if bad is not None:
        return bad
    _bind_tool_user(tool_name, typed_args, request, session_token)

    conn = get_db()
    try:
        result = call_tool(tool_name, conn, **typed_args)
        return {"ok": True, "data": result}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e)) from e
    finally:
        conn.close()


@app.post("/api/v1/tools/{tool_name:path}")
def call_tool_post(tool_name: str, body: dict, request: Request):
    """Call any registered tool by name with JSON body arguments."""
    tool_name = tool_name.strip("/")
    if tool_name not in TOOL_REGISTRY:
        return _teaching_404(
            f"Unknown tool: {tool_name}",
            hint="List every callable tool and its schema at GET /api/v1/tools",
            see="/api/v1/tools",
        )

    args = dict(body or {})
    session_token = args.pop("session_token", "")
    fn, schema, _desc = TOOL_REGISTRY[tool_name]
    bad = _validate_tool_args(tool_name, schema, args)
    if bad is not None:
        return bad
    _bind_tool_user(tool_name, args, request, session_token)
    conn = get_db()
    try:
        result = call_tool(tool_name, conn, **args)
        return {"ok": True, "data": result}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e)) from e
    finally:
        conn.close()



# ─── Hebrew + Vocabulary + Grammar Reference ───
# All moved to web/routes/hebrew.py
# The APIRouter is included at the top of this file.

@app.get("/api/v1/tools")
def list_api_tools():
    """List all available tools with their schemas."""
    from lib.api import list_tools as registry_list
    return {"ok": True, "data": {"tools": registry_list(), "total": len(TOOL_REGISTRY)}}


# ─── Lexicon Endpoints ───

LEXICON_CACHE_BY_HEBREW = {}  # hebrew text → lemma, filled at startup

def _build_lexicon_cache_index():
    """Build Hebrew-text lookup from RAM cache."""
    for lemma, entry in LEXICON_CACHE.items():
        heb = entry.get("hebrew", "")
        if heb:
            LEXICON_CACHE_BY_HEBREW[heb] = lemma


# ─── Assessment ↔ Wiki Bridges ───

@app.get("/api/v1/learn/{knowledge_item_id:path}")
def learn_about_knowledge_item(knowledge_item_id: str):
    """Get wiki articles related to a knowledge item — 'learn more' links.

    Given a knowledge_item_id, finds entities associated with both
    the source and target verses, then returns matching wiki articles.

    Used by the assessment system to show 'Learn more about [Entity]'
    when a user gets a question wrong.

    /api/v1/learn/12345  → wiki articles for entities in both verses
    """
    kid = knowledge_item_id.strip("/")
    conn = get_db()

    # Get the knowledge item
    item = conn.execute(
        "SELECT ki.verse_id, ki.target_verse, ki.connection_type, ki.layer "
        "FROM knowledge_items ki WHERE ki.id = ?", (int(kid) if kid.isdigit() else 0,)
    ).fetchone()

    if not item:
        conn.close()
        # Fallback: try looking up by verse pair
        parts = kid.split("__")
        if len(parts) == 2:
            item = conn.execute(
                "SELECT verse_id, target_verse, connection_type, layer FROM knowledge_items WHERE verse_id=? AND target_verse=? LIMIT 1",
                (parts[0], parts[1])
            ).fetchone()
    if not item:
        conn.close()
        raise HTTPException(status_code=404, detail=f"Knowledge item not found: {kid}")

    # Find entities for both verses
    [item["verse_id"], item["target_verse"]]
    entities = conn.execute(
        """
        SELECT DISTINCT el.entity_id, el.english_name, el.entity_type
        FROM verse_entities ve
        JOIN entity_links el ON el.entity_id = ve.entity_id
        WHERE ve.verse_id IN (?, ?) AND ve.confidence >= 0.3
        ORDER BY el.entity_type
    """,
        (item["verse_id"], item["target_verse"]),
    ).fetchall()

    # Match to wiki articles (WIKI_CACHE has article data)
    articles = []
    for e in entities:
        eid = e["entity_id"]
        # Try direct match
        slug = eid.lower().replace(" ", "_")
        article = WIKI_CACHE.get(slug) or WIKI_CACHE.get(eid)
        if article:
            articles.append({
                "entity_id": eid,
                "title": article["title"],
                "summary": (article.get("summary") or "")[:150],
                "article_type": article["article_type"],
            })
        else:
            # Entity exists but no wiki article
            articles.append({
                "entity_id": eid,
                "title": e["english_name"],
                "summary": "",
                "article_type": e["entity_type"],
                "has_article": False,
            })

    conn.close()
    return {"ok": True, "data": {
        "knowledge_item": {
            "id": kid,
            "verse_id": item["verse_id"],
            "target_verse": item["target_verse"],
            "connection_type": item["connection_type"],
            "layer": item["layer"],
        },
        "articles": articles,
        "total_articles": len(articles),
    }}


@app.get("/api/v1/assess/entity/{entity_id:path}")
def start_entity_assessment(entity_id: str):
    """Start an assessment filtered to a specific entity's verses.

    Returns assessment items where both the source and target verse
    mention the given entity. Links from wiki entity pages.

    /api/v1/assess/entity/covenant  → assessment on covenant connections
    """
    eid = entity_id.strip("/").lower()
    conn = get_db()

    # Verify entity exists
    entity = conn.execute(
        "SELECT * FROM entity_links WHERE entity_id = ?", (eid,)
    ).fetchone()
    if not entity:
        conn.close()
        raise HTTPException(status_code=404, detail=f"Entity not found: {eid}")

    # Count available items
    count = conn.execute(
        """
        SELECT COUNT(*) as c
        FROM knowledge_items ki
        JOIN verse_entities ve1 ON ve1.verse_id = ki.verse_id AND ve1.entity_id = ?
        JOIN verse_entities ve2 ON ve2.verse_id = ki.target_verse AND ve2.entity_id = ?
    """,
        (eid, eid),
    ).fetchone()["c"]

    # Get a random sample of items for review
    items = conn.execute(
        """
        SELECT ki.id, ki.verse_id, ki.target_verse, ki.connection_type,
               ki.star_rating, ki.difficulty, ki.pa_r_de_s_level, ki.bloom_level,
               v1.text_english as source_text, v2.text_english as target_text
        FROM knowledge_items ki
        JOIN verse_entities ve1 ON ve1.verse_id = ki.verse_id AND ve1.entity_id = ?
        JOIN verse_entities ve2 ON ve2.verse_id = ki.target_verse AND ve2.entity_id = ?
        JOIN verses v1 ON v1.id = ki.verse_id
        JOIN verses v2 ON v2.id = ki.target_verse
        ORDER BY ki.star_rating DESC, RANDOM()
        LIMIT 20
    """,
        (eid, eid),
    ).fetchall()

    conn.close()

    return {"ok": True, "data": {
        "entity": {
            "entity_id": eid,
            "english_name": entity["english_name"],
            "entity_type": entity["entity_type"],
        },
        "total_items": count,
        "star_distribution": {
            "5": count_where(items, "star_rating", 5),
            "4": count_where(items, "star_rating", 4),
            "3": count_where(items, "star_rating", 3),
            "2": count_where(items, "star_rating", 2),
            "1": count_where(items, "star_rating", 1),
        },
        "sample_items": [dict(r) for r in items[:10]],
    }}


def count_where(rows, field, value):
    """Count items in a list of Row objects where field == value."""
    return sum(1 for r in rows if r[field] == value)


# ─── Isaiah Parallel Reader ───

# Chapter mapping: Isaiah N -> 2 Nephi N+10 for chapters 2-14
# Also: Isaiah 48-49 -> 1 Nephi 20-21
#       Isaiah 53 -> Mosiah 14-15
ISAIAH_PARALLEL_MAP = {
    # 2 Nephi 12-24 = Isaiah 2-14  (offset of +10 chapters)
    **{str(i): f"2ne.{i+10}" for i in range(2, 15)},
    # Other cross-canon Isaiah parallels
    "48": "1ne.20",
    "49": "1ne.21",
    "50": "2ne.7",
    "51": "2ne.8",
    "52": "mosiah.12",
    "53": "mosiah.14",
    # Full chapters in 2 Ne
    "2": "2ne.12", "3": "2ne.13", "4": "2ne.14", "5": "2ne.15",
    "6": "2ne.16", "7": "2ne.17", "8": "2ne.18", "9": "2ne.19",
    "10": "2ne.20", "11": "2ne.21", "12": "2ne.22", "13": "2ne.23",
    "14": "2ne.24",
}


@app.get("/api/v1/parallel/isaiah/{chapter:path}")
def isaiah_parallel(chapter: str):
    """Get Isaiah side-by-side with its Book of Mormon parallel.

    Isaiah chapter N maps to:
      2-14 -> 2 Nephi N+10
      48-49 -> 1 Nephi 20-21
      50-53 -> Mosiah/2 Nephi parallels
    """
    chap = chapter.strip("/")
    parallel_book_chapter = ISAIAH_PARALLEL_MAP.get(chap)

    conn = get_db()

    # Get OT Isaiah verses
    ot_rows = conn.execute("""
        SELECT id, chapter, verse, text_english, text_hebrew
        FROM verses
        WHERE book_id = 'isa' AND chapter = ?
        ORDER BY verse
    """, (int(chap),)).fetchall()

    # Get parallel BoM verses
    bom_rows = []
    if parallel_book_chapter:
        parts = parallel_book_chapter.split(".")
        bom_book = parts[0]
        bom_ch = int(parts[1])
        bom_rows = conn.execute("""
            SELECT id, chapter, verse, text_english
            FROM verses
            WHERE book_id = ? AND chapter = ?
            ORDER BY verse
        """, (bom_book, bom_ch)).fetchall()

    # Build verse-by-verse alignment
    parallel_verses = []
    ot_by_verse = {}
    for r in ot_rows:
        ot_by_verse[r["verse"]] = {
            "reference": f"Isaiah {chap}:{r['verse']}",
            "text": r["text_english"],
            "hebrew": r["text_hebrew"],
        }

    bom_by_verse = {}
    for r in bom_rows:
        bom_by_verse[r["verse"]] = {
            "reference": f"{bom_book}.{bom_ch}:{r['verse']}",
            "text": r["text_english"],
        }

    # Align by verse number
    all_verses = sorted(set(list(ot_by_verse.keys()) + list(bom_by_verse.keys())))
    for v in all_verses:
        entry = {"verse": v, "ot": ot_by_verse.get(v), "bom": bom_by_verse.get(v)}
        parallel_verses.append(entry)

    conn.close()
    return {"ok": True, "data": {
        "chapter": int(chap),
        "parallel": parallel_book_chapter or "no_direct_parallel",
        "total_verses": len(parallel_verses),
        "verses": parallel_verses,
    }}


# ─── Isaiah Parallelism Visualization ───

# IMPORTANT: Specific routes MUST be registered before parameterized routes
# (structure before {chapter})


@app.get("/api/v1/parallelism/isaiah/structure")
def isaiah_structure_overview():
    """Get book-wide chiastic structure overview for Isaiah.

    Returns all known chiasms with their section ranges, labels,
    and scholar info, suitable for rendering a structure diagram.
    """
    import json as _json
    conn = get_db()

    kc_rows = conn.execute("""
        SELECT * FROM known_chiasms WHERE book_id = 'isa' ORDER BY confidence DESC
    """).fetchall()

    structures = []
    for r in kc_rows:
        kc = dict(r)
        sections = []
        layers_raw = kc.get("layers_json")
        if layers_raw:
            try:
                layers = _json.loads(layers_raw)
                for layer in layers:
                    sections.append({
                        "label": layer.get("letter", "?"),
                        "name": layer.get("label", ""),
                        "start": layer.get("start", ""),
                        "end": layer.get("end", ""),
                    })
            except (_json.JSONDecodeError, TypeError):
                pass

        structures.append({
            "id": kc["id"],
            "scholar": kc.get("scholar", ""),
            "chiasm_type": kc.get("chiasm_type", ""),
            "confidence": round(kc.get("confidence", 0.5), 2),
            "start_verse": kc.get("start_verse", ""),
            "end_verse": kc.get("end_verse", ""),
            "pivot_verse": kc.get("pivot_verse", ""),
            "notes": kc.get("notes", ""),
            "sections": sections,
        })

    conn.close()
    return {"ok": True, "data": {"structures": structures, "total": len(structures)}}


@app.get("/api/v1/parallelism/isaiah/{chapter}")
def isaiah_parallelism(chapter: str):
    """Get parallelism data for an Isaiah chapter.

    Returns verses with their parallelism relationships (synonymous, antithetic,
    synthetic, staircase chains) and chiastic structures for the chapter.
    """
    import json as _json

    chap = chapter.strip("/")
    conn = get_db()

    # 1. Get verses in the chapter
    verse_rows = conn.execute("""
        SELECT id, book_id, chapter, verse, text_english, text_hebrew
        FROM verses
        WHERE book_id = 'isa' AND chapter = ?
        ORDER BY verse
    """, (int(chap),)).fetchall()

    if not verse_rows:
        conn.close()
        raise HTTPException(status_code=404, detail=f"Chapter not found: Isaiah {chap}")

    verse_list = [dict(r) for r in verse_rows]
    verse_ids = [v["id"] for v in verse_list]
    verse_num_to_id = {v["verse"]: v["id"] for v in verse_list}
    id_to_verse_num = {v["id"]: v["verse"] for v in verse_list}
    id_to_ref = {v["id"]: f"isa.{chap}.{v['verse']}" for v in verse_list}

    # 2. Get parallelism connections for verses in this chapter
    placeholders = ",".join("?" for _ in verse_ids)
    conn_rows = conn.execute(f"""
        SELECT c.type, c.subtype, c.confidence, c.metadata,
               c.source_verse, c.target_verse
        FROM connections c
        WHERE c.layer = 'structural'
        AND (c.type LIKE 'parallel_%' OR c.type = 'chiastic')
        AND (c.source_verse IN ({placeholders}) OR c.target_verse IN ({placeholders}))
        ORDER BY c.source_verse
    """, verse_ids + verse_ids).fetchall()

    # Build parallelism map per verse
    verse_parallelisms = {v: [] for v in verse_ids}
    for r in conn_rows:
        src = r["source_verse"]
        tgt = r["target_verse"]

        # Add to source verse
        if src in verse_parallelisms:
            ptype = r["type"]
            # Skip chiastic in regular parallelism list
            if ptype != "chiastic":
                verse_parallelisms[src].append({
                    "type": ptype,
                    "paired_verse": id_to_verse_num.get(tgt, 0),
                    "paired_ref": id_to_ref.get(tgt, ""),
                    "role": "source",
                    "confidence": round(r["confidence"], 2),
                    "metadata": r["metadata"],
                })

        # Add to target verse
        if tgt in verse_parallelisms and r["type"] != "chiastic":
            verse_parallelisms[tgt].append({
                "type": r["type"],
                "paired_verse": id_to_verse_num.get(src, 0),
                "paired_ref": id_to_ref.get(src, ""),
                "role": "target",
                "confidence": round(r["confidence"], 2),
                "metadata": r["metadata"],
            })

    # 3. Get staircase chains overlapping this chapter
    staircase_chains = []
    chain_rows = conn.execute("""
        SELECT p.id, p.start_verse, p.end_verse, p.confidence, p.metadata
        FROM patterns p
        WHERE p.pattern_type = 'staircase_chain'
        AND p.book_id = 'isa'
    """).fetchall()

    for r in chain_rows:
        meta = _json.loads(r["metadata"]) if r["metadata"] else {}
        chain_refs = meta.get("verse_refs", [])
        # Check if any verse in the chain is in this chapter
        chapter_refs = [ref for ref in chain_refs if ref.startswith(f"isa.{chap}.")]
        if chapter_refs:
            verse_nums = []
            for ref in chapter_refs:
                parts = ref.split(".")
                if len(parts) == 3:
                    with contextlib.suppress(ValueError):
                        verse_nums.append(int(parts[2]))
            staircase_chains.append({
                "pattern_id": r["id"],
                "start_verse": r["start_verse"],
                "end_verse": r["end_verse"],
                "verses": verse_nums or meta.get("verse_numbers", []),
                "repeated_words": meta.get("repeated_words", []),
                "chain_length": meta.get("chain_length", 0),
                "confidence": round(r["confidence"], 2),
            })

    # 4. Get chiasms (known_chiasms) that overlap this chapter
    kc_rows = conn.execute("""
        SELECT kc.* FROM known_chiasms kc
        WHERE kc.book_id = 'isa'
    """).fetchall()

    chiasms = []
    for r in kc_rows:
        kc = dict(r)
        # Parse start/end verse to check chapter overlap
        start_ref = kc.get("start_verse", "")
        end_ref = kc.get("end_verse", "")
        start_ch = 1
        end_ch = 66
        for ref in [start_ref, end_ref]:
            if ref:
                parts = ref.split(".")
                if len(parts) >= 2:
                    try:
                        ch = int(parts[1])
                        if ref == start_ref:
                            start_ch = ch
                        if ref == end_ref:
                            end_ch = ch
                    except ValueError:
                        pass

        # Does this chiasm overlap our chapter?
        if int(chap) < start_ch or int(chap) > end_ch:
            continue

        # Parse layers_json for element labels (supporting range-based elements)
        elements = []
        chapter_section = None  # Which section this chapter falls into
        layers_raw = kc.get("layers_json")
        if layers_raw:
            try:
                layers = _json.loads(layers_raw)
                for layer in layers:
                    lv_start = layer.get("start", "") or layer.get("verse", "")
                    lv_end = layer.get("end", "") or lv_start
                    label = layer.get("letter", "?")
                    lv_info = layer.get("label", "")
                    if lv_start:
                        lv_parts = lv_start.split(".")
                        lv_end_parts = lv_end.split(".")
                        if len(lv_parts) >= 2:
                            try:
                                lch_start = int(lv_parts[1])
                                lch_end = int(lv_end_parts[1]) if len(lv_end_parts) >= 2 else lch_start
                                lvs_start = int(lv_parts[2]) if len(lv_parts) >= 3 else 1
                                lvs_end = int(lv_end_parts[2]) if len(lv_end_parts) >= 3 else 99

                                # Check if this range overlaps the current chapter
                                if lch_start <= int(chap) <= lch_end:
                                    chapter_section = {
                                        "label": label,
                                        "name": lv_info,
                                        "chapter_start": lch_start,
                                        "chapter_end": lch_end,
                                    }

                                # Add individual verse-level elements for this chapter
                                if lch_start == int(chap) == lch_end:
                                    # Single-chapter range — add as element
                                    elements.append({
                                        "label": label,
                                        "verse": lvs_start,
                                        "text_snippet": lv_info,
                                    })
                                elif lch_start == int(chap):
                                    # Start of range in this chapter
                                    elements.append({
                                        "label": label,
                                        "verse": lvs_start,
                                        "text_snippet": lv_info,
                                    })
                                elif lch_end == int(chap):
                                    # End of range in this chapter
                                    elements.append({
                                        "label": label,
                                        "verse": lvs_end,
                                        "text_snippet": lv_info,
                                    })
                                elif lch_start < int(chap) < lch_end:
                                    # Chapter is in the middle of a range
                                    elements.append({
                                        "label": label,
                                        "verse": 0,
                                        "text_snippet": lv_info or f"Section {label}",
                                    })
                            except ValueError:
                                pass
            except (_json.JSONDecodeError, TypeError):
                pass

        pivot_ref = kc.get("pivot_verse", "")
        pivot_ch = 0
        pivot_vs = 0
        if pivot_ref:
            p_parts = pivot_ref.split(".")
            if len(p_parts) >= 3:
                try:
                    pivot_ch = int(p_parts[1])
                    pivot_vs = int(p_parts[2])
                except ValueError:
                    pass
            elif len(p_parts) >= 2:
                with contextlib.suppress(ValueError):
                    pivot_ch = int(p_parts[1])

        chiasms.append({
            "chiasm_id": kc["id"],
            "scholar": kc.get("scholar", ""),
            "confidence": round(kc.get("confidence", 0.5), 2),
            "chiasm_type": kc.get("chiasm_type", ""),
            "notes": kc.get("notes", ""),
            "start_verse": start_ref,
            "end_verse": end_ref,
            "pivot_verse": pivot_ref,
            "pivot_in_chapter": pivot_ch == int(chap),
            "pivot_verse_num": pivot_vs if pivot_ch == int(chap) else None,
            "chapter_section": chapter_section,
            "elements": elements,
        })

    # 5. Build verse annotations (which chiasms each verse belongs to)
    verse_in_chiasms = {v: [] for v in verse_ids}
    for ch in chiasms:
        for el in ch["elements"]:
            vid = verse_num_to_id.get(el["verse"])
            if vid and vid in verse_in_chiasms:
                verse_in_chiasms[vid].append({
                    "chiasm_id": ch["chiasm_id"],
                    "scholar": ch["scholar"],
                    "label": el["label"],
                })

    # 6. Build response verses and unique statistics
    response_verses = []
    stats_by_type = {}
    seen_parallels = set()  # Track unique connection pairs to avoid double-counting

    for v in verse_list:
        vid = v["id"]
        parallels = verse_parallelisms.get(vid, [])
        chiasm_roles = verse_in_chiasms.get(vid, [])

        for p in parallels:
            # Deduplicate parallel pairs for statistics (type + pair key)
            pair_key = (p["type"], min(v["verse"], p["paired_verse"]),
                        max(v["verse"], p["paired_verse"]))
            if pair_key not in seen_parallels:
                seen_parallels.add(pair_key)
                stats_by_type[p["type"]] = stats_by_type.get(p["type"], 0) + 1

        # Detect intra-verse poetic lines and parallelism
        intra = detect_intra_verse(v["text_english"], v["text_hebrew"] or "")

        response_verses.append({
            "verse": v["verse"],
            "text_english": v["text_english"],
            "text_hebrew": v["text_hebrew"],
            "lines": intra["lines"],
            "intra_parallelisms": intra["parallelisms"],
            "parallelisms": parallels,
            "in_chiasms": chiasm_roles,
        })

    # Add chiasmus count to stats
    if chiasms:
        stats_by_type["chiastic"] = len(chiasms)

    total_parallels = sum(stats_by_type.values())

    conn.close()
    return {"ok": True, "data": {
        "book": "isa",
        "chapter": int(chap),
        "verses": response_verses,
        "staircase_chains": staircase_chains,
        "chiasms": chiasms,
        "statistics": {
            "total_verses": len(response_verses),
            "total_parallelisms": total_parallels,
            "total_chiasms": len(chiasms),
            "by_type": stats_by_type,
        },
    }}


# ─── Generic Chapter Connections (any book) ───


@app.get("/api/v1/chapter/{ref}")
def get_chapter(ref: str):
    """Get a full chapter with connections, lines, and intra-verse parallelism.

    /api/v1/chapter/isa.55      → All data for Isaiah 55
    /api/v1/chapter/matt.5      → All data for Matthew 5
    /api/v1/chapter/gen.1       → All data for Genesis 1
    """
    ref_clean = normalize_ref(ref.strip("/"), expect="chapter")
    parts = ref_clean.split(".")
    if len(parts) < 2:
        raise HTTPException(status_code=400, detail="Use format: book.chapter (e.g., isa.55)")
    book_id = parts[0]
    chapter_num = int(parts[1])

    from lib.patterns.intra_verse import detect_intra_verse
    conn = get_db()

    # 1. Get verses
    verse_rows = conn.execute("""
        SELECT id, book_id, chapter, verse, text_english, text_hebrew, text_greek
        FROM verses WHERE book_id = ? AND chapter = ?
        ORDER BY verse
    """, (book_id, chapter_num)).fetchall()

    if not verse_rows:
        conn.close()
        return _teaching_404(f"Chapter not found: {ref_clean}", hint=_ref_hint(ref_clean))

    verse_list = [dict(r) for r in verse_rows]
    verse_ids = [v["id"] for v in verse_list]
    id_to_verse_num = {v["id"]: v["verse"] for v in verse_list}
    id_to_ref = {v["id"]: f"{book_id}.{chapter_num}.{v['verse']}" for v in verse_list}
    {v["verse"]: v["id"] for v in verse_list}

    # 2. Get structural connections for verses in this chapter
    placeholders = ",".join("?" for _ in verse_ids)
    conn_rows = conn.execute(f"""
        SELECT c.type, c.subtype, c.confidence, c.metadata, c.source_verse, c.target_verse
        FROM connections c
        WHERE c.layer = 'structural'
        AND (c.type LIKE 'parallel_%' OR c.type = 'chiastic')
        AND (c.source_verse IN ({placeholders}) OR c.target_verse IN ({placeholders}))
        ORDER BY c.source_verse
    """, verse_ids + verse_ids).fetchall()

    # 3. Build parallelism map per verse
    verse_parallelisms = {v["id"]: [] for v in verse_list}
    for r in conn_rows:
        for vid in [r["source_verse"], r["target_verse"]]:
            if vid in verse_parallelisms and r["type"] != "chiastic":
                paired = r["target_verse"] if vid == r["source_verse"] else r["source_verse"]
                verse_parallelisms[vid].append({
                    "type": r["type"],
                    "paired_verse": id_to_verse_num.get(paired, 0),
                    "paired_ref": id_to_ref.get(paired, ""),
                    "role": "source" if vid == r["source_verse"] else "target",
                    "confidence": round(r["confidence"], 2),
                })

    # 4a. Batch fetch LXX Greek text for verses without native Greek
    missing_greek_ids = [v["id"] for v in verse_list if not v["text_greek"]]
    lxx_texts = {}
    if missing_greek_ids:
        gp = ",".join("?" for _ in missing_greek_ids)
        lxx_rows = conn.execute(f"""
            SELECT verse_id, text FROM text_resources
            WHERE verse_id IN ({gp}) AND version = 'LXX'
        """, missing_greek_ids).fetchall()
        for r in lxx_rows:
            lxx_texts[r["verse_id"]] = r["text"]

    # 4b. Build response verses with intra-verse lines + parallelism
    response_verses = []
    stats_by_type = {}
    seen_parallels = set()

    for v in verse_list:
        vid = v["id"]
        parallels = verse_parallelisms.get(vid, [])

        # Intra-verse detection
        intra = detect_intra_verse(v["text_english"], v["text_hebrew"] or "")

        for p in parallels:
            pair = (p["type"], min(v["verse"], p["paired_verse"]), max(v["verse"], p["paired_verse"]))
            if pair not in seen_parallels:
                seen_parallels.add(pair)
                stats_by_type[p["type"]] = stats_by_type.get(p["type"], 0) + 1

        # Fallback: serve LXX Greek translation when native Greek unavailable
        greek_text = v["text_greek"] or lxx_texts.get(v["id"]) or None
        greek_source = "sbl" if v["text_greek"] else ("lxx" if v["id"] in lxx_texts else None)
        response_verses.append({
            "verse": v["verse"],
            "text_english": v["text_english"],
            "text_hebrew": v["text_hebrew"],
            "text_greek": greek_text,
            "text_greek_source": greek_source,
            "lines": intra["lines"],
            "intra_parallelisms": intra["parallelisms"],
            "parallelisms": parallels,
            "in_chiasms": [],
        })

    # 5. Chiastic connections (count)
    chiastic_count = sum(1 for r in conn_rows if r["type"] == "chiastic")
    if chiastic_count:
        stats_by_type["chiastic"] = chiastic_count

    conn.close()
    return {"ok": True, "data": {
        "book": book_id,
        "chapter": chapter_num,
        "verses": response_verses,
        "staircase_chains": [],
        "chiasms": [],
        "statistics": {
            "total_verses": len(response_verses),
            "total_parallelisms": sum(stats_by_type.values()),
            "total_chiasms": chiastic_count,
            "by_type": stats_by_type,
        },
    }}


@app.get("/api/v1/chapter/{ref}/guides")
def get_chapter_guides(ref: str, layer: str = Query("", description="Restrict every guide to one connection layer. See orient/layers.")):
    """Per-verse connection guides for a whole chapter in one call.

    /api/v1/chapter/psa.110/guides → what /verses/{ref}/guide returns,
    for every verse in the chapter. Collapses a 441-request week to 19
    (inbox: batch the connections the way verses are already batched).
    """
    ref_clean = normalize_ref(ref.strip("/"), expect="chapter")
    parts = ref_clean.split(".")
    if len(parts) < 2:
        raise HTTPException(status_code=400, detail="Use format: book.chapter (e.g., isa.55)")
    book_id, chapter_num = parts[0], int(parts[1])
    conn = get_db()
    verse_rows = conn.execute(
        "SELECT id FROM verses WHERE book_id = ? AND chapter = ? ORDER BY verse",
        (book_id, chapter_num)).fetchall()
    conn.close()
    if not verse_rows:
        return _teaching_404(f"Chapter not found: {ref_clean}", hint=_ref_hint(ref_clean))
    guides = []
    for (vid,) in [tuple(r) for r in verse_rows]:
        guide = GUIDE_CACHE.get(vid) if GUIDE_CACHE else None
        if not guide:
            guides.append({"verse": vid, "note": "No connections"})
            continue
        connections = json.loads(guide["connections_json"])
        if layer:
            match = next((k for k in connections if k.lower() == layer.lower()), None)
            if match is None:
                return JSONResponse(status_code=400, content={
                    "ok": False,
                    "error": f"Unknown layer: {layer}",
                    "detail": f"Unknown layer: {layer}",
                    "hint": "See orient/layers for the layer table.",
                    "see": "/api/v1/orient",
                })
            connections = {match: connections[match]}
        total = sum(len(v) for v in connections.values()) if isinstance(connections, dict) else 0
        guides.append({"verse": vid, "connections": connections, "total_connections": total})
    return {"ok": True, "data": {"chapter": ref_clean, "guides": guides, "verses": len(guides)}}


@app.get("/api/v1/chapter/{ref}/entities")
def get_chapter_entities(ref: str):
    """Get all entities (people, places, concepts) for verses in a chapter.

    /api/v1/chapter/isa.55/entities   → Entities in Isaiah 55
    /api/v1/chapter/gen.1/entities    → Entities in Genesis 1
    """
    ref_clean = normalize_ref(ref.strip("/"), expect="chapter")
    parts = ref_clean.split(".")
    if len(parts) < 2:
        raise HTTPException(status_code=400, detail="Use format: book.chapter (e.g., isa.55)")
    book_id = parts[0]
    chapter_num = int(parts[1])

    conn = get_db()

    # Get all verse IDs for this chapter
    verse_rows = conn.execute(
        "SELECT id FROM verses WHERE book_id = ? AND chapter = ? ORDER BY verse",
        (book_id, chapter_num)
    ).fetchall()
    if not verse_rows:
        conn.close()
        return _teaching_404(f"Chapter not found: {ref_clean}", hint=_ref_hint(ref_clean))

    verse_ids = [r["id"] for r in verse_rows]
    placeholders = ",".join("?" for _ in verse_ids)

    # Get all entities for these verses
    entity_rows = conn.execute(f"""
        SELECT ve.verse_id, ve.entity_id, ve.relationship_type, ve.confidence,
               el.english_name, el.hebrew_name, el.greek_name, el.entity_type,
               el.notes
        FROM verse_entities ve
        JOIN entity_links el ON el.entity_id = ve.entity_id
        WHERE ve.verse_id IN ({placeholders})
          AND ve.confidence >= 0.3
        ORDER BY el.entity_type, el.english_name
    """, verse_ids).fetchall()

    conn.close()

    if not entity_rows:
        return {"ok": True, "data": {"chapter": ref_clean, "entities": [], "total": 0}}

    # Group by entity
    seen = {}
    for r in entity_rows:
        eid = r["entity_id"]
        if eid not in seen:
            seen[eid] = {
                "entity_id": eid,
                "english_name": r["english_name"],
                "hebrew_name": r["hebrew_name"],
                "greek_name": r["greek_name"],
                "entity_type": r["entity_type"],
                "notes": r["notes"],
                "verses": [],
                "total_mentions": 0,
            }
        # Extract verse number from verse_id (format: book.chapter.verse)
        vnum = r["verse_id"].split(".")[-1] if "." in r["verse_id"] else r["verse_id"]
        seen[eid]["verses"].append({
            "verse": vnum,
            "relationship": r["relationship_type"],
            "confidence": r["confidence"],
        })
        seen[eid]["total_mentions"] += 1

    return {"ok": True, "data": {
        "chapter": ref_clean,
        "total_entities": len(seen),
        "entities": list(seen.values()),
    }}



# ─── Study Guides moved to web/routes/studies.py ───

# ─── Verse Annotations (per-verse comments) ───

@app.get("/api/v1/verses/{ref}/annotations")
def get_verse_annotations(ref: str):
    """Get comments/annotations on a specific verse."""
    ref = ref.replace(":", ".").replace(" ", ".").lower()
    import re
    m = re.match(r'([a-zA-Z0-9_]+)\.?(\d+)\.?(\d+)', ref)
    vid = f"{m.group(1)}.{int(m.group(2))}.{int(m.group(3))}" if m else ref

    conn = get_db()
    rows = conn.execute("""
        SELECT * FROM verse_annotations
        WHERE verse_id = ? AND parent_id IS NULL
        ORDER BY created_at DESC
    """, (vid,)).fetchall()

    # Get replies
    result = []
    for r in rows:
        entry = dict(r)
        replies = conn.execute("""
            SELECT * FROM verse_annotations WHERE parent_id = ? ORDER BY created_at ASC
        """, (r["id"],)).fetchall()
        entry["replies"] = [dict(re) for re in replies]
        result.append(entry)

    conn.close()
    return {"ok": True, "data": {"verse": vid, "annotations": result, "total": len(result)}}


class AnnotationCreate(BaseModel):
    verse_id: str
    content: str
    user_id: str = "anonymous"
    parent_id: int | None = None

@app.post("/api/v1/verses/annotations")
def create_annotation(ann: AnnotationCreate):
    """Add a comment/annotation to a verse."""
    if not ann.content.strip():
        return {"ok": False, "error": "Content is required"}
    conn = get_db()
    conn.execute("""
        INSERT INTO verse_annotations (verse_id, user_id, content, parent_id)
        VALUES (?, ?, ?, ?)
    """, (ann.verse_id, ann.user_id, ann.content.strip(), ann.parent_id))
    conn.commit()
    ann_id = conn.execute("SELECT last_insert_rowid()").fetchone()[0]
    conn.close()
    return {"ok": True, "data": {"annotation_id": ann_id, "message": "Annotation created"}}



# ─── Health Check ───

# ntfy.sh push notification — fires on health degradation
_NTFY_TOPIC = os.environ.get("NTFY_TOPIC", "")
_NTFY_SERVER = os.environ.get("NTFY_SERVER", "https://ntfy.sh")


def _send_ntfy_alert(title: str, message: str, priority: int = 3):
    """Send a push notification via ntfy.sh. No-op if NTFY_TOPIC not set."""
    if not _NTFY_TOPIC:
        return False
    try:
        import urllib.request
        import json as _json
        data = _json.dumps({"topic": _NTFY_TOPIC, "title": title, "message": message,
                            "priority": priority, "tags": ["warning"]}).encode()
        req = urllib.request.Request(f"{_NTFY_SERVER}/{_NTFY_TOPIC}",
                                     data=data,
                                     headers={"Content-Type": "application/json"})
        urllib.request.urlopen(req, timeout=5)
        return True
    except Exception:
        return False


@app.get("/api/v1/health")
def health_check():
    """Health check with DB integrity, cache status, version, uptime, and sub-systems."""
    import time as _time
    uptime_seconds = int(_time.time() - _start_time)

    # Fast db check
    conn = get_db()
    verse_count = conn.execute("SELECT COUNT(*) FROM verses").fetchone()[0]
    conn_count = conn.execute("SELECT COUNT(*) FROM connections WHERE deprecated=0").fetchone()[0]
    quick_ok = conn.execute("SELECT COUNT(*) FROM sqlite_master").fetchone()[0] > 0
    
    # Check FTS index
    fts_ok = False
    try:
        fts_count = conn.execute("SELECT COUNT(*) as c FROM verses_fts_trigram").fetchone()["c"]
        fts_ok = fts_count > 0
    except Exception:
        fts_count = 0

    # Check generator_meta table exists
    gen_meta_ok = False
    try:
        gen_meta_ok = conn.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name='generator_meta'"
        ).fetchone() is not None
    except Exception:
        pass

    # DB schema version
    try:
        schema_version = conn.execute("PRAGMA user_version").fetchone()[0]
    except Exception:
        schema_version = 0

    conn.close()

    # Check Go SRS backend
    go_srs_ok = False
    try:
        import urllib.request
        go_resp = urllib.request.urlopen("http://localhost:8090/health", timeout=2)
        go_srs_ok = go_resp.status == 200
    except Exception:
        pass

    # Audio alignments count
    audio_count = 0
    align_dir = Path(__file__).resolve().parent.parent / "data" / "audio" / "alignments"
    if align_dir.exists():
        audio_count = len(list(align_dir.glob("*.json")))

    # Vector search availability
    vec_ok = VEC_CACHE.get("available", False)

    # Overall status
    all_ok = quick_ok and fts_ok
    status = "ok" if all_ok else "degraded"

    # Degraded capabilities with consequences (field note #6): a flag being
    # false is meaningless to a client; what it breaks is not.
    _CONSEQUENCES = {
        "database": "all verse/connection lookups unavailable",
        "fts_index": "text search returns nothing",
        "vector_search": "semantic search falls back to keyword-only",
        "go_srs": "/memorize/* scheduling may fail; Python review paths unaffected",
        "generator_meta": "generator provenance metadata missing",
    }
    degraded = [
        {"subsystem": name, "consequence": _CONSEQUENCES[name]}
        for name, ok in (
            ("database", quick_ok),
            ("fts_index", fts_ok),
            ("vector_search", vec_ok),
            ("go_srs", go_srs_ok),
            ("generator_meta", gen_meta_ok),
        )
        if not ok
    ]

    # Fire ntfy alert on degradation
    if not all_ok:
        _send_ntfy_alert(
            title="Scripture Engine — Health Degraded",
            message=f"DB={quick_ok} FTS={fts_ok} GoSRS={go_srs_ok} verses={verse_count} conns={conn_count}",
            priority=4,
        )

    return {"ok": True, "data": {
        "status": status,
        "version": "1.0.0",
        "uptime_seconds": uptime_seconds,
        "schema_version": schema_version,
        "subsystems": {
            "database": quick_ok,
            "fts_index": fts_ok,
            "vector_search": vec_ok,
            "go_srs": go_srs_ok,
            "generator_meta": gen_meta_ok,
        },
        "degraded": degraded,
        "verses": verse_count,
        "connections": conn_count,
        "audio_alignments": audio_count,
        "fts_verses_indexed": fts_count,
        "tools": len(TOOL_REGISTRY),
        "lexicon": len(LEXICON_CACHE),
        "cache_sizes": {
            "wiki_articles": len(WIKI_CACHE),
            "lexicon_entries": len(LEXICON_CACHE),
            "tool_registry": len(TOOL_REGISTRY),
            "verses": len(VERSE_CACHE),
            "passage_guides": len(GUIDE_CACHE),
        },
    }}


# ─── Conversation sessions moved to web/routes/conversations.py ───

# ─── LLM Chat Proxy moved to web/routes/chat.py ───

# ─── Joseph Smith Teachings Search ───

@app.get("/api/v1/verse-of-day")
def verse_of_day(user_id: str = "default"):
    """Get a random verse with word-by-word breakdown for daily study.

    Returns: random verse with Hebrew, English, Strong's, gematria,
    and connection count. Used by the DailyVerse component for
    maintenance-mode study.
    """
    conn = get_db()
    # Pick a random verse with Hebrew text
    row = conn.execute("""
        SELECT id, book_id, chapter, verse, text_english, text_hebrew
        FROM verses
        WHERE text_hebrew IS NOT NULL
        ORDER BY RANDOM() LIMIT 1
    """).fetchone()

    if not row:
        conn.close()
        return {"ok": False, "error": "No verses found"}

    vid = row["id"]
    result = {
        "verse_id": vid,
        "reference": f"{row['book_id']}.{row['chapter']}.{row['verse']}",
        "text_english": row["text_english"],
        "text_hebrew": row["text_hebrew"],
    }

    # Word count
    heb_words = [w for w in row["text_hebrew"].split() if w.strip()]
    result["word_count"] = len(heb_words)

    # Gematria if available
    gem = conn.execute(
        "SELECT COUNT(*) as c FROM gematria WHERE verse_id=? AND value_standard IS NOT NULL",
        (vid,)
    ).fetchone()
    result["has_gematria"] = (gem and gem["c"] > 0)

    # Connection count
    conns = conn.execute(
        "SELECT COUNT(*) as c FROM connections WHERE (source_verse=? OR target_verse=?) AND deprecated=0",
        (vid, vid)
    ).fetchone()
    result["connections_count"] = conns["c"] if conns else 0

    conn.close()
    return {"ok": True, "data": result}


# ─── Client-side error logging (for debugging) ───

FRONTEND_DIR = Path(__file__).resolve().parent.parent / "frontend" / "dist"

# Local Hebrew word images (ingested by scripts/ingest_word_images.py) — served
# from disk so the frontend's <img src> works without hotlinking external hosts.
WORDS_IMAGE_DIR = Path(__file__).resolve().parent.parent / "data" / "images" / "words"
if WORDS_IMAGE_DIR.is_dir():
    app.mount("/images/words", StaticFiles(directory=str(WORDS_IMAGE_DIR)), name="word_images")

if FRONTEND_DIR.is_dir():
    if (FRONTEND_DIR / "assets").is_dir():
        app.mount("/assets", StaticFiles(directory=str(FRONTEND_DIR / "assets")), name="frontend_assets")

    @app.get("/{full_path:path}", include_in_schema=False)
    async def serve_frontend(full_path: str):
        """Serve frontend SPA — try exact file, then index.html fallback.

        API paths are excluded (field note #2): an unknown /api/* route must
        return a real JSON 404, not the SPA shell — status-based probing used
        to silently lie, and JSON clients got parse errors instead of 404s.
        """
        if full_path.startswith("api/") or full_path == "api":
            return _teaching_404(f"Unknown API endpoint: /{full_path}")
        target = FRONTEND_DIR / full_path
        if target.is_file():
            return FileResponse(str(target))
        index = FRONTEND_DIR / "index.html"
        if index.is_file():
            return FileResponse(str(index))
        return _teaching_404(f"No frontend build at /{full_path} (dist incomplete)")
