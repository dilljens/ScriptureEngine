"""Hebrew learning + grammar reference routes."""
import contextlib
import datetime
import hashlib
import json
import logging
import os
import math
import random
import re
import secrets
import sqlite3
import time
import unicodedata
import urllib.parse
from pathlib import Path

from fastapi import APIRouter, Header, HTTPException

from lib.api.fsrs import (
    FSRS_W,
    days_since,
    initial_difficulty as fsrs_initial_difficulty,
    initial_fast_stability as fsrs_initial_fast_stability,
    initial_stability as fsrs_initial_stability,
    next_difficulty as fsrs_next_difficulty,
    next_interval as fsrs_next_interval,
    retrievability as fsrs_retrievability,
    schedule as fsrs_schedule,
    stability_after_failure as fsrs_stability_after_failure,
    stability_after_success as fsrs_stability_after_success,
    humanize_interval as fsrs_humanize_interval,
)

router = APIRouter()
log = logging.getLogger(__name__)

HEBREW_CHOICE_TYPES = frozenset({
    "multiple_choice", "true_false", "letter_name", "letter_recognition", "classification",
    "discourse_function", "syntax_parse",
})
ANSWER_MODE_CHOICE_INDEX = "choice_index"
ANSWER_MODE_FREE_TEXT = "free_text"


def _public_options(options):
    return [option.get("label", "") if isinstance(option, dict) else option for option in (options or [])]


def _public_options_json(raw_options):
    try:
        return json.dumps(_public_options(json.loads(raw_options) if raw_options else []), ensure_ascii=False)
    except (TypeError, json.JSONDecodeError):
        return "[]"

# ── Persisted adaptive review scheduler ──
# FSRS core lives in lib/api/fsrs.py — one canonical implementation shared
# with the scripture-memorize scheduler (imported above). Legacy helper
# names are kept as aliases for compatibility.
# This is project-specific, persisted scheduling and is not represented
# as an FSRS implementation.


# ── Word mastery, Anki-style ─────────────────────────────────────────────
# Compared against Anki 26.08.1 (installed locally at /usr/bin/anki,
# https://apps.ankiweb.net/). Anki has no binary "mastered" flag — mastery IS
# time-until-next-review: each card stores interval/due, and cards with
# interval >= 21 days count as "mature" in Anki stats. FSRS (default since
# Anki 23.10) schedules interval = stability at the desired retention
# (default 0.90). We mirror that: a word is mastered when its FSRS interval
# reaches 21+ days. The float `mastery` column stays for backward compat.
WORD_MATURE_INTERVAL_DAYS = 21

# Anki-standard leech threshold: 8 lapses flags a card for attention.
LEECH_LAPSE_THRESHOLD = 8
# Default desired retention (Anki 23.10+ default 0.90).
DEFAULT_DESIRED_RETENTION = 0.9
# L1 intraday learning (Anki parity: 10m relearn step, 20m learn-ahead).
# Again reschedules inside the same session instead of tomorrow; the queue
# serves cards due within the learn-ahead window flagged is_learning.
RELEARN_DELAY_MIN = 10
LEARN_AHEAD_MIN = 20
# Two intraday steps (Anki learning steps 1m -> 10m): new-card Again lands
# on step 1 (+1m); an established-card lapse jumps to step 2 (+10m, Anki's
# relearn default); Good advances a step, Easy (or Good on step 2)
# graduates to the normal schedule.
LEARN_STEPS_MIN = (1, 10)


def _new_card_schedule(rating: int, retention: float):
    """Full v7 schedule for a card with no state (mirrors NextStates nth=0).

    Returns (stability, difficulty, interval_days, fast_stability) with the
    upstream init convention (fast = 0.8 * slow). Shared by preview, review
    submit, and the lesson-loop feed so new cards schedule identically."""
    new_s = fsrs_initial_stability(rating)
    new_d = fsrs_initial_difficulty(rating)
    new_sf = fsrs_initial_fast_stability(rating)
    interval = fsrs_next_interval(new_s, retention, s_fast=new_sf, difficulty=new_d)
    return new_s, new_d, interval, new_sf


def _learn_step_after(current_step: int, rating: int, has_state: bool):
    """Next intraday position + return delay.

    Returns (next_learn_step, minutes_or_None). None minutes graduates to
    the normal day-scale schedule. Shared by review submit and the Again
    preview label so the button always shows what tapping it schedules.
    """
    if rating == 1:
        if not has_state or current_step > 0:
            return 1, LEARN_STEPS_MIN[0]
        return 2, LEARN_STEPS_MIN[1]
    if current_step == 1:
        return 2, LEARN_STEPS_MIN[1]
    return 0, None


# ── Student-Topic Learning Speeds (Math Academy Ch. 29) ──
# learning_speed = speedup_due_to_ability / slowdown_due_to_difficulty
# ability = user's weighted accuracy across all topics
# difficulty = 1 - average accuracy of all users on this topic

# Interval-multiplier caps: a learner's speed modulates review interval by at
# most 0.25× (slowest) .. 4× (fastest), per the plan.
LEARNING_SPEED_MIN = 0.25
LEARNING_SPEED_MAX = 4.0


def clamp_learning_speed(speed):
    """Clamp a learning speed to [LEARNING_SPEED_MIN, LEARNING_SPEED_MAX]."""
    return max(LEARNING_SPEED_MIN, min(LEARNING_SPEED_MAX, speed))


def _get_all_user_accuracy(user_id="default"):
    """Get all accuracy data for a specific user across all Hebrew nodes."""
    if not MEM_DB.exists(): return {}, 0, 0
    conn = sqlite3.connect(str(MEM_DB))
    rows = conn.execute(
        "SELECT node_id, attempts, correct FROM hebrew_progress WHERE user_id=?",
        (user_id,)).fetchall()
    conn.close()
    total_attempts = sum(r[1] for r in rows)
    total_correct = sum(r[2] for r in rows)
    user_acc = {r[0]: r[2] / max(r[1], 1) for r in rows if r[1] > 0}
    return user_acc, total_attempts, total_correct


def _get_user_category_accuracy(user_id="default"):
    """Per-user per-topic (category-level) accuracy rollup.

    Aggregates the user's hebrew_progress attempts/correct up to the topic
    cluster level (node category). Returns {category: accuracy} for categories
    the user has practiced. This is the Phase 7 "per-user per-topic accuracy"
    signal — it lets a learner's speed differ between, say, alphabet vs verbs
    instead of a single global ability.
    """
    if not MEM_DB.exists():
        return {}
    conn = sqlite3.connect(str(MEM_DB))
    rows = conn.execute("""
        SELECT n.category, SUM(p.attempts) AS attempts, SUM(p.correct) AS correct
        FROM hebrew_progress p JOIN hebrew_nodes n ON n.id = p.node_id
        WHERE p.user_id=? AND p.attempts > 0
        GROUP BY n.category
    """, (user_id,)).fetchall()
    conn.close()
    rollup = {}
    for category, attempts, correct in rows:
        if attempts and attempts > 0:
            rollup[category] = round(correct / attempts, 4)
    return rollup


def _get_topic_difficulty():
    """Compute difficulty for each topic: 1 - avg accuracy across all users."""
    if not MEM_DB.exists(): return {}
    conn = sqlite3.connect(str(MEM_DB))
    rows = conn.execute(
        "SELECT node_id, AVG(CAST(correct AS FLOAT) / CAST(MAX(attempts, 1) AS FLOAT)) as avg_acc "
        "FROM hebrew_progress WHERE attempts > 0 GROUP BY node_id"
    ).fetchall()
    conn.close()
    return {r[0]: 1.0 - r[1] for r in rows}


def compute_learning_speed(user_id="default"):
    """Compute ability/difficulty ratio for each topic.

    Returns: {node_id: learning_speed, ...}
    Also returns overall_ability and topic_difficulties for transparency.

    ability is per-topic when the user has category-level data (see
    `_get_user_category_accuracy`), falling back to the user's overall
    accuracy otherwise. Higher speed = learner is faster on this topic →
    longer review intervals (applied with caps in the review scheduler).

    Perf: memoized per user for 60s (3-4 full scans otherwise, on every
    read AND write). A review landing mid-window shifts the next interval
    by a few percent at most — Anki recomputes its parameters far more
    rarely than that.
    """
    global _SPEED_CACHE
    try:
        hit = _SPEED_CACHE.get(user_id)
        if hit and hit[0] > time.monotonic():
            return hit[1]
    except Exception:
        pass
    user_acc, total_attempts, total_correct = _get_all_user_accuracy(user_id)
    topic_diff = _get_topic_difficulty()

    # User ability = overall accuracy (weighted toward recent via exponential decay is ideal,
    # but simple ratio works well for now — Math Academy uses weighted recent accuracy)
    overall_ability = total_correct / max(total_attempts, 1) if total_attempts > 0 else 0.5
    cat_accuracy = _get_user_category_accuracy(user_id)

    # Category per node, so the per-topic ability can be applied per node.
    node_categories = {}
    if cat_accuracy and topic_diff:
        conn = sqlite3.connect(str(MEM_DB))
        node_categories = dict(conn.execute(
            "SELECT id, category FROM hebrew_nodes").fetchall())
        conn.close()

    speeds = {}
    for node_id in topic_diff:
        diff = topic_diff[node_id]
        # Avoid division by zero: minimum difficulty of 0.1
        diff = max(0.1, diff)
        category = node_categories.get(node_id, "")
        ability = cat_accuracy.get(category, overall_ability)
        speed = ability / diff
        speeds[node_id] = round(speed, 3)

    result = (speeds, round(overall_ability, 3), {k: round(v, 3) for k, v in topic_diff.items()})
    try:
        _SPEED_CACHE[user_id] = (time.monotonic() + _SPEED_TTL, result)
    except Exception:
        pass
    return result


_SPEED_CACHE: dict = {}
_SPEED_TTL = 60.0


# ── FIRe (Fractional Implicit Repetition) ──

def fire_process(graph, node_id, correct, weight=0.3, _depth=0, _seen=None):
    """Process FIRe: implicit repetition credit flows through the knowledge graph.

    When a node is practiced, connected prerequisite nodes get partial credit.
    This implements repetition compression (Math Academy Ch. 18, 29).

    Perf: iterative depth cap (6) + weight floor (0.01) + visited set — the
    old unbounded recursion re-walked shared descendants exponentially on
    diamond/cyclic graphs. Direct edge credits are unchanged; only repeated
    deep re-credit of the same descendant is collapsed.
    """
    if not graph:
        return {}
    if _seen is None:
        _seen = set()
    if node_id in _seen or _depth > 6 or weight < 0.01:
        return {}
    _seen.add(node_id)
    results = {}
    # Get prerequisites (nodes that this node depends on)
    prereqs = graph.get(node_id, [])
    for prereq_id in prereqs:
        # Credit = weight * correctness
        credit = weight * (1.0 if correct else 0.0)
        results[prereq_id] = results.get(prereq_id, 0) + credit
        # Recursive: propagate to prerequisites of prerequisites
        sub_results = fire_process(graph, prereq_id, correct, weight * 0.5, _depth + 1, _seen)
        for k, v in sub_results.items():
            results[k] = results.get(k, 0) + v
    return results

BASE_DIR = Path(__file__).parent.parent.parent
MEM_DB = Path(os.environ["MEMORIZE_DB_PATH"]) if os.environ.get("MEMORIZE_DB_PATH") else BASE_DIR / "data" / "memorize.db"

# ── Track C2: append-only attempt evidence ──────────────────────────────────
# Derived learner state (hebrew_progress, FSRS) must stay traceable to
# immutable events. Every graded answer appends one row BEFORE the derived
# upsert, in the same transaction.

HEBREW_GRADER_VERSION = "hebrew-grader-v1"

_ATTEMPT_EVENTS_DDL = """
CREATE TABLE IF NOT EXISTS hebrew_attempt_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL,
    node_id TEXT NOT NULL,
    question_id TEXT,
    mode TEXT DEFAULT 'hebrew',
    raw_response TEXT DEFAULT '',
    correct INTEGER NOT NULL,
    hints INTEGER DEFAULT 0,
    content_version TEXT DEFAULT '',
    evaluator_version TEXT DEFAULT '',
    event_hash TEXT NOT NULL UNIQUE,
    created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_attempt_events_user_node
    ON hebrew_attempt_events(user_id, node_id, id);
"""


def _ensure_attempt_events_schema(conn):
    conn.executescript(_ATTEMPT_EVENTS_DDL)


def _record_attempt_event(conn, user_id, node_id, question_id, raw_response,
                          correct, mode="hebrew", hints=0, content_version="",
                          evaluator_version=HEBREW_GRADER_VERSION) -> bool:
    """Append one immutable attempt event; True if newly recorded.

    Idempotent against duplicate submissions of the SAME attempt: an
    identical (user, node, question, normalized answer) inside the same UTC
    minute collapses via event_hash UNIQUE + INSERT OR IGNORE. A retry after
    that is legitimately a new attempt and is appended.
    """
    _ensure_attempt_events_schema(conn)
    raw = "" if raw_response is None else str(raw_response)
    minute = datetime.datetime.now(datetime.UTC).strftime("%Y%m%d%H%M")
    basis = "|".join([
        user_id or "", node_id or "", str(question_id or ""),
        " ".join(raw.strip().casefold().split()), minute,
    ])
    event_hash = hashlib.sha256(basis.encode("utf-8")).hexdigest()
    cur = conn.execute(
        """INSERT OR IGNORE INTO hebrew_attempt_events
           (user_id, node_id, question_id, mode, raw_response, correct,
            hints, content_version, evaluator_version, event_hash)
           VALUES (?,?,?,?,?,?,?,?,?,?)""",
        (user_id, node_id, str(question_id) if question_id is not None else None,
         mode, raw[:2000], 1 if correct else 0, hints, content_version,
         evaluator_version, event_hash),
    )
    return cur.rowcount > 0
SCRIPTURE_DB = Path(os.environ.get("SCRIPTURE_DB_PATH", "")) if os.environ.get("SCRIPTURE_DB_PATH") else BASE_DIR / "data" / "processed" / "scripture.db"


def get_db():
    """Get scripture database connection."""
    import sys
    sys.path.insert(0, str(BASE_DIR))
    from lib.db import get_db as _get_db
    return _get_db()


# ── Hebrew Knowledge Graph (for FIRe) ──

def _build_hebrew_graph():
    if not MEM_DB.exists(): return {}
    conn = sqlite3.connect(str(MEM_DB))
    edges = conn.execute("SELECT source_id, target_id FROM hebrew_edges").fetchall()
    conn.close()
    graph = {}
    for src, tgt in edges:
        if tgt not in graph: graph[tgt] = []
        graph[tgt].append(src)
    return graph


_HEBREW_GRAPH_CACHE = None

def get_hebrew_graph():
    """Lazy-load and cache the Hebrew knowledge graph."""
    global _HEBREW_GRAPH_CACHE
    if _HEBREW_GRAPH_CACHE is None:
        _HEBREW_GRAPH_CACHE = _build_hebrew_graph()
    return _HEBREW_GRAPH_CACHE


# ── Targeted Remediation ──

REMEDIATION_DRILLS = {
    "can't_start": {
        "title": "Starting Cue Drill",
        "description": "Focus on the first word or phrase — use the reference as your trigger.",
        "exercises": [
            "Cover the verse and try to recall just the first word from the reference.",
            "Say the reference out loud, then immediately say the first word.",
            "Practice the transition: Reference → First word, repeatedly.",
        ]
    },
    "mid_verse_loss": {
        "title": "Transition Drill",
        "description": "Practice the middle transition — where your recall breaks down.",
        "exercises": [
            "Split the verse into parts. Practice just the transition between part 1 and part 2.",
            "Say part 1 aloud, pause, then say part 2. Repeat 3 times.",
            "Write out the verse and circle the transition point. Practice that spot specifically.",
        ]
    },
    "ending_loss": {
        "title": "Ending Focus Drill",
        "description": "Strengthen the ending — the most commonly forgotten part.",
        "exercises": [
            "Practice the last few words in isolation: start from the middle and go to the end.",
            "Say the whole verse but emphasize (shout) the last word.",
            "Write the verse without the ending, then fill in the ending from memory.",
        ]
    },
    "confusion": {
        "title": "Discrimination Drill",
        "description": "This item is often confused with similar concepts. Practice telling them apart.",
        "exercises": [
            "Compare this item with its similar counterpart side by side.",
            "Quiz yourself: 'Which one is [A] and which is [B]?'",
            "Create a mnemonic that highlights the difference between them.",
        ]
    },
}


def _get_remediation_for_pattern(node_id, pattern, conn=None):
    """Get targeted remediation content for a failure pattern."""
    drill = REMEDIATION_DRILLS.get(pattern, REMEDIATION_DRILLS["confusion"])

    # Get node info for personalized drill
    node_title = node_id
    node_desc = ""
    if conn:
        row = conn.execute(
            "SELECT title, description FROM hebrew_nodes WHERE id=?", (node_id,)).fetchone()
        if row:
            node_title = row['title']
            node_desc = row['description'] or ""

    return {
        "pattern": pattern,
        "node_id": node_id,
        "node_title": node_title,
        "drill_title": drill["title"],
        "description": drill["description"],
        "exercises": drill["exercises"],
        "node_description": node_desc,
    }


@router.get("/api/v1/hebrew/remediate/{node_id}")
def get_hebrew_remediation(node_id: str, pattern: str = "confusion", user_id: str = "default"):
    """Get targeted remediation drill for a specific failure pattern.

    Patterns: can't_start, mid_verse_loss, ending_loss, confusion
    Returns exercises and explanations tailored to the failure point.
    """
    if pattern not in REMEDIATION_DRILLS:
        pattern = "confusion"

    if not MEM_DB.exists():
        return {"ok": True, "data": _get_remediation_for_pattern(node_id, pattern)}

    conn = sqlite3.connect(str(MEM_DB))
    conn.row_factory = sqlite3.Row
    remediation = _get_remediation_for_pattern(node_id, pattern, conn)
    conn.close()

    return {"ok": True, "data": remediation}


def _ensure_hebrew_review_state(conn):
    # Per-card-direction scheduling (Anki parity): hearing / reverse / forward
    # reps of one node are independent FSRS rows. card_mode='' is the legacy
    # general row (lesson/quiz practice). Migrates old PK(user,node) tables.
    # learn_step: intraday position (0 = scheduled normally, 1 = +1m,
    # 2 = +10m). stability_fast: FSRS-7 fast stability (0.8 * slow backfill).
    cols = [r[1] for r in conn.execute("PRAGMA table_info(hebrew_review_state)").fetchall()]
    if not cols:
        conn.execute("""
            CREATE TABLE hebrew_review_state (
                user_id TEXT NOT NULL,
                node_id TEXT NOT NULL REFERENCES hebrew_nodes(id),
                card_mode TEXT NOT NULL DEFAULT '',
                stability REAL NOT NULL DEFAULT 0.0,
                difficulty REAL NOT NULL DEFAULT 5.0,
                due TEXT NOT NULL DEFAULT (datetime('now')),
                last_review TEXT,
                last_rating INTEGER,
                reps INTEGER NOT NULL DEFAULT 0,
                lapses INTEGER NOT NULL DEFAULT 0,
                learn_step INTEGER NOT NULL DEFAULT 0,
                stability_fast REAL,
                PRIMARY KEY(user_id,node_id,card_mode)
            )
        """)
        return
    if "learn_step" not in cols:
        conn.execute("ALTER TABLE hebrew_review_state ADD COLUMN learn_step INTEGER NOT NULL DEFAULT 0")
    if "stability_fast" not in cols:
        conn.execute("ALTER TABLE hebrew_review_state ADD COLUMN stability_fast REAL")
        conn.execute("UPDATE hebrew_review_state SET stability_fast = 0.8 * stability WHERE stability_fast IS NULL")
    if "card_mode" not in cols:
        conn.execute("""
            CREATE TABLE hebrew_review_state_new (
                user_id TEXT NOT NULL,
                node_id TEXT NOT NULL REFERENCES hebrew_nodes(id),
                card_mode TEXT NOT NULL DEFAULT '',
                stability REAL NOT NULL DEFAULT 0.0,
                difficulty REAL NOT NULL DEFAULT 5.0,
                due TEXT NOT NULL DEFAULT (datetime('now')),
                last_review TEXT,
                last_rating INTEGER,
                reps INTEGER NOT NULL DEFAULT 0,
                lapses INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY(user_id,node_id,card_mode)
            )
        """)
        conn.execute("""
            INSERT INTO hebrew_review_state_new
                (user_id,node_id,card_mode,stability,difficulty,due,last_review,last_rating,reps,lapses)
            SELECT user_id,node_id,'',stability,difficulty,due,last_review,last_rating,reps,lapses
            FROM hebrew_review_state
        """)
        conn.execute("DROP TABLE hebrew_review_state")
        conn.execute("ALTER TABLE hebrew_review_state_new RENAME TO hebrew_review_state")


CARD_MODES = ("hearing", "reverse", "forward", "visual_only")


GOAL_CHOICES = ("read", "vocab", "parse", "fluency")

# Question types that count as production (generate, don't recognize) for
# the per-session and 30d production ratios (review doc gap #1: >=40%).
PRODUCTION_QUESTION_TYPES = frozenset({
    "typing", "parse", "cloze", "dictation", "recall", "transliteration",
})


def _ensure_hebrew_prefs(conn):
    """Anki-style deck options per user: daily new-card and review caps."""
    conn.execute("""
        CREATE TABLE IF NOT EXISTS hebrew_prefs (
            user_id TEXT PRIMARY KEY,
            new_cards_per_day INTEGER NOT NULL DEFAULT 10,
            max_reviews_per_day INTEGER NOT NULL DEFAULT 100,
            desired_retention REAL NOT NULL DEFAULT 0.9,
            goal TEXT NOT NULL DEFAULT ''
        )
    """)
    with contextlib.suppress(Exception):
        conn.execute("ALTER TABLE hebrew_prefs ADD COLUMN desired_retention REAL NOT NULL DEFAULT 0.9")
    with contextlib.suppress(Exception):
        conn.execute("ALTER TABLE hebrew_prefs ADD COLUMN goal TEXT NOT NULL DEFAULT ''")


def _ensure_hebrew_progress_source(conn):
    """Provenance for derived mastery: 'practice' (real attempts), 'placement'
    (    diagnostic test-out credit — demonstrated, not practiced), 'fire'
    (implicit FIRe credit). Lets the UI tell 'mastered' apart from 'tested out'
    so learners never see mastery for nodes they never tried."""
    with contextlib.suppress(Exception):
        conn.execute("ALTER TABLE hebrew_progress ADD COLUMN source TEXT DEFAULT 'practice'")


# ── Schema ensure-once (perf Track A1) ─────────────────────────────────────
# The _ensure_* helpers above are idempotent but were called per-request:
# PRAGMA + a failing ALTER on every call, and _ensure_gamification_table()
# opened/closed its own connection 4-6x per review. This consolidates them
# into one call that short-circuits on a single sqlite_master lookup once
# the hot-path indexes exist. Always correct (fresh/test DBs lack the
# indexes, so the full ensure runs), and CREATEs are all IF NOT EXISTS.
_SCHEMA_INDEXES = (
    "idx_hebrew_progress_user_practiced",
    "idx_review_state_user_due",
    "idx_review_state_user_node",
    "idx_lessons_node",
    "idx_suspended_user",
)


def _ensure_review_history(conn):
    """Append-only per-review log (the fitting/ADR substrate).

    Every real FSRS rating appends one row with the full before/after
    state: card sequences of (rating, delta_t) are exactly what an FSRS
    optimizer/ADR policy trains on. Lesson/quiz answers already land in
    hebrew_attempt_events; placement seeds are deliberately EXCLUDED
    (synthetic stability, not a recall — would poison fitting). Undo
    deletes the matching row (the rating un-happened, mirroring the
    state restore)."""
    conn.execute("""
        CREATE TABLE IF NOT EXISTS hebrew_review_history (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id TEXT NOT NULL,
            node_id TEXT NOT NULL,
            card_mode TEXT NOT NULL DEFAULT '',
            reviewed_at TEXT NOT NULL DEFAULT (datetime('now')),
            rating INTEGER NOT NULL,
            delta_t REAL,
            s_before REAL, s_after REAL,
            sf_before REAL, sf_after REAL,
            d_before REAL, d_after REAL,
            retrievability REAL,
            interval_days REAL,
            due TEXT,
            desired_retention REAL
        )
    """)
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_review_history_user_node"
        " ON hebrew_review_history(user_id, node_id, card_mode, id)")


def _record_review_history(conn, user_id, node_id, card_mode, rating,
                           delta_t, s_b, s_a, sf_b, sf_a, d_b, d_a,
                           r, ivl, due, retention, reviewed_at: str = ""):
    """Append one immutable review event. Caller owns the transaction.

    reviewed_at is passed explicitly (the review's own timestamp) — never
    the SQLite UTC default, which can disagree with the app clock by hours
    and break every same-day comparison."""
    _ensure_review_history(conn)
    if not reviewed_at:
        reviewed_at = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    conn.execute("""
        INSERT INTO hebrew_review_history
            (user_id, node_id, card_mode, reviewed_at, rating, delta_t,
             s_before, s_after, sf_before, sf_after, d_before, d_after,
             retrievability, interval_days, due, desired_retention)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    """, (user_id, node_id, card_mode or "", reviewed_at, rating, delta_t,
            s_b, s_a, sf_b, sf_a, d_b, d_a, r, ivl, due, retention))


def _ensure_hebrew_undo_suspend(conn):
    """B2: single-step undo snapshot + manual suspend list."""
    conn.execute("""
        CREATE TABLE IF NOT EXISTS hebrew_review_undo (
            user_id TEXT NOT NULL,
            node_id TEXT NOT NULL,
            card_mode TEXT NOT NULL DEFAULT '',
            prev_stability REAL,
            prev_difficulty REAL,
            prev_due TEXT,
            prev_last_review TEXT,
            prev_last_rating INTEGER,
            prev_reps INTEGER,
            prev_lapses INTEGER,
            prev_learn_step INTEGER,
            prev_stability_fast REAL,
            prev_mastery REAL,
            prev_attempts INTEGER,
            prev_correct INTEGER,
            prev_last_practiced TEXT,
            prev_source TEXT,
            had_state INTEGER NOT NULL DEFAULT 0,
            had_progress INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            PRIMARY KEY(user_id,node_id,card_mode)
        )
    """)
    ucols = [r[1] for r in conn.execute("PRAGMA table_info(hebrew_review_undo)").fetchall()]
    if "prev_learn_step" not in ucols:
        conn.execute("ALTER TABLE hebrew_review_undo ADD COLUMN prev_learn_step INTEGER")
    if "prev_stability_fast" not in ucols:
        conn.execute("ALTER TABLE hebrew_review_undo ADD COLUMN prev_stability_fast REAL")
    conn.execute("""
        CREATE TABLE IF NOT EXISTS hebrew_suspended (
            user_id TEXT NOT NULL,
            node_id TEXT NOT NULL,
            card_mode TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            PRIMARY KEY(user_id,node_id,card_mode)
        )
    """)
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_suspended_user"
        " ON hebrew_suspended(user_id,node_id)")


# First-words (student-eye fix): frequency order puts את — an untranslatable
# grammatical particle — first. Beginners need concrete, imageable words
# (Nation: meaning before function). These Genesis-core nouns + key verbs
# all carry items + audio; the frontier serves them before frequency order.
STARTER_NODE_IDS = (
    "vocab_אלהי_11", "vocab_אור_400", "vocab_השמי_118", "vocab_הארץ_23",
    "vocab_יום_34", "vocab_מים_90", "vocab_אדם_86", "vocab_איש_14",
    "vocab_אשה_67", "vocab_עץ_143", "vocab_לחם_126", "vocab_ביתך_18",
    "vocab_מלך_22", "vocab_טוב_106", "vocab_גדול_88", "vocab_שמעת_27",
    "vocab_ויאמ_9", "vocab_דבר_26",
)


def _starter_order_sql() -> str:
    cases = " ".join(f"WHEN '{nid}' THEN {i}"
                       for i, nid in enumerate(STARTER_NODE_IDS))
    return f"CASE n.id {cases} ELSE 999 END"


def _max_frontier_level(conn, user_id: str) -> int:
    """Level-gate for the unpracticed frontier (content arrangement).

    Level L+1 opens once the learner's practiced-average mastery on L
    reaches 0.5 — the curriculum spine (letters → vowels → … → roots)
    actually gates instead of merely suggesting. Never locks below the
    deepest level the learner already touches (legacy progress is
    grandfathered). L1 is always open. No migration: pure query-time rule.
    """
    try:
        rows = conn.execute("""
            SELECT n.level, AVG(p.mastery), COUNT(*)
            FROM hebrew_progress p JOIN hebrew_nodes n ON n.id=p.node_id
            WHERE p.user_id=? AND n.level IS NOT NULL
            GROUP BY n.level
        """, (user_id,)).fetchall()
    except Exception:
        return 7
    avgs = {r[0]: (r[1] or 0.0, r[2]) for r in rows}
    allowed = 1
    for level in range(1, 7):
        avg, count = avgs.get(level, (0.0, 0))
        if count > 0 and avg >= 0.5:
            allowed = level + 1
        else:
            break
    try:
        touched = conn.execute(
            "SELECT MAX(n.level) FROM hebrew_progress p"
            " JOIN hebrew_nodes n ON n.id=p.node_id WHERE p.user_id=?",
            (user_id,)).fetchone()[0]
    except Exception:
        touched = None
    return max(allowed, touched or 1)


def _today_counts(conn, user_id: str, today: str = "") -> dict:
    """Cards finished today: reviewed (had prior state) vs introduced (new).

    Distinct (node, mode) pairs from the append-only review history —
    Anki's per-card studied counts. Undo deletes the row, so these are net.
    Missing table (pre-migration DBs) yields zeros, never an error.
    Day boundary uses the app clock (Python), matching the writer — never
    SQLite localtime, whose TZ can disagree with the app server's clock."""
    import datetime as _dt
    today = today or _dt.date.today().isoformat()
    try:
        rows = conn.execute("""
            SELECT node_id, card_mode, s_before FROM hebrew_review_history
            WHERE user_id=? AND substr(reviewed_at, 1, 10) = ?
            ORDER BY id
        """, (user_id, today)).fetchall()
    except Exception:
        return {"reviews_done_today": 0, "new_introduced_today": 0}
    # Distinct cards; a card counts once even if re-rated (Again → Good).
    # First row of the day decides: no prior state = introduced today
    # (Anki counts new-answered against the new budget the same way).
    cards: dict = {}
    for nid, _cm, s_before in rows:
        if nid not in cards:
            cards[nid] = s_before is not None
    reviewed_cards = sum(1 for had in cards.values() if had)
    new_cards = sum(1 for had in cards.values() if not had)
    return {"reviews_done_today": reviewed_cards,
            "new_introduced_today": new_cards}


def _suspended_sets(conn, user_id: str):
    """Return (suspended_nodes, suspended_modes) for queue filtering.

    suspended_nodes: node_ids with card_mode='' (whole node hidden).
    suspended_modes: set of (node_id, card_mode) for per-direction hides.
    """
    try:
        rows = conn.execute(
            "SELECT node_id, card_mode FROM hebrew_suspended WHERE user_id=?",
            (user_id,)).fetchall()
    except Exception:
        return set(), set()
    nodes, modes = set(), set()
    for r in rows:
        nid, cm = r[0], (r[1] or "")
        if not cm:
            nodes.add(nid)
        else:
            modes.add((nid, cm))
    return nodes, modes


def _ensure_all_hebrew_tables(conn):
    """Run every Hebrew CREATE/ALTER on the given connection (no new ones)."""
    _ensure_hebrew_review_state(conn)
    _ensure_hebrew_progress_source(conn)
    _ensure_hebrew_prefs(conn)
    _ensure_attempt_events_schema(conn)
    _ensure_analytics_table(conn)
    _ensure_hebrew_undo_suspend(conn)
    _ensure_review_history(conn)
    conn.execute("""
        CREATE TABLE IF NOT EXISTS hebrew_gamification (
            user_id TEXT NOT NULL DEFAULT 'default',
            xp INTEGER DEFAULT 0,
            streak_count INTEGER DEFAULT 0,
            last_review_date TEXT,
            best_streak INTEGER DEFAULT 0,
            insight_xp INTEGER DEFAULT 0,
            PRIMARY KEY (user_id)
        )
    """)
    conn.execute("""
        CREATE TABLE IF NOT EXISTS hebrew_badges (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id TEXT NOT NULL DEFAULT 'default',
            badge_id TEXT NOT NULL,
            earned_at TEXT NOT NULL DEFAULT (datetime('now')),
            UNIQUE(user_id, badge_id)
        )
    """)
    conn.execute("""
        CREATE TABLE IF NOT EXISTS hebrew_seen_connections (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id TEXT NOT NULL DEFAULT 'default',
            connection_key TEXT NOT NULL,
            seen_at TEXT NOT NULL DEFAULT (datetime('now')),
            UNIQUE(user_id, connection_key)
        )
    """)
    conn.execute("""
        CREATE TABLE IF NOT EXISTS hebrew_idle_state (
            user_id TEXT PRIMARY KEY,
            state_json TEXT NOT NULL DEFAULT '{}',
            updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )
    """)


def _ensure_hot_indexes(conn):
    """Hot-path secondary indexes (guarded: minimal DBs may lack the tables)."""
    tables = {
        r[0] for r in conn.execute(
            "SELECT name FROM sqlite_master WHERE type='table'"
        ).fetchall()
    }
    if "hebrew_progress" in tables:
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_hebrew_progress_user_practiced"
            " ON hebrew_progress(user_id,last_practiced)"
        )
    if "hebrew_review_state" in tables:
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_review_state_user_due"
            " ON hebrew_review_state(user_id,due)"
        )
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_review_state_user_node"
            " ON hebrew_review_state(user_id,node_id)"
        )
    if "hebrew_lessons" in tables:
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_lessons_node ON hebrew_lessons(node_id)"
        )


def ensure_hebrew_schema_once(conn=None):
    """Create Hebrew tables/columns/indexes once; near-free afterwards.

    Pass the caller's connection when one is open (request paths, tests with
    tmp DBs): ensures run on it with no new connections. Without a conn,
    opens MEM_DB but short-circuits on a single sqlite_master lookup once
    the hot-path indexes exist.
    """
    if conn is not None:
        _ensure_all_hebrew_tables(conn)
        return
    if not MEM_DB.exists():
        return
    owned = sqlite3.connect(str(MEM_DB))
    try:
        placeholders = ",".join("?" for _ in _SCHEMA_INDEXES)
        have = {
            r[0] for r in owned.execute(
                f"SELECT name FROM sqlite_master WHERE type='index' AND name IN ({placeholders})",
                _SCHEMA_INDEXES,
            ).fetchall()
        }
        # Index presence alone can't detect later column migrations (the
        # learn_step/stability_fast trap: indexes complete, columns missing),
        # so also check the evolving columns before short-circuiting.
        if len(have) == len(_SCHEMA_INDEXES):
            try:
                rcols = {r[1] for r in owned.execute(
                    "PRAGMA table_info(hebrew_review_state)").fetchall()}
                ucols = {r[1] for r in owned.execute(
                    "PRAGMA table_info(hebrew_review_undo)").fetchall()}
            except Exception:
                rcols, ucols = set(), set()
            if {"learn_step", "stability_fast"} <= rcols and \
                    {"prev_learn_step", "prev_stability_fast"} <= ucols:
                try:
                    has_hist = owned.execute(
                        "SELECT 1 FROM sqlite_master WHERE type='table'"
                        " AND name='hebrew_review_history'").fetchone()
                except Exception:
                    has_hist = None
                if has_hist:
                    return
        _ensure_all_hebrew_tables(owned)
        _ensure_hot_indexes(owned)
        owned.commit()
    finally:
        owned.close()


def read_hebrew_prefs(conn, user_id: str) -> dict:
    ensure_hebrew_schema_once(conn)
    row = conn.execute(
        "SELECT new_cards_per_day, max_reviews_per_day, desired_retention, goal"
        " FROM hebrew_prefs WHERE user_id=?",
        (user_id,)).fetchone()
    if row:
        try:
            retention = float(row[2] if len(row) > 2 else DEFAULT_DESIRED_RETENTION)
        except (TypeError, ValueError):
            retention = DEFAULT_DESIRED_RETENTION
        retention = min(0.99, max(0.7, retention or DEFAULT_DESIRED_RETENTION))
        goal = row[3] if len(row) > 3 and row[3] in GOAL_CHOICES else ""
        return {"new_cards_per_day": max(0, row[0]), "max_reviews_per_day": max(0, row[1]),
                "desired_retention": round(retention, 2), "goal": goal}
    return {"new_cards_per_day": 10, "max_reviews_per_day": 100,
            "desired_retention": DEFAULT_DESIRED_RETENTION, "goal": ""}


def resolve_pacing(new_param: int = -1, max_param: int = -1, prefs: dict = None) -> tuple:
    """Merge explicit params with stored prefs (-1 = use pref)."""
    prefs = prefs or {}
    new_cards = prefs.get("new_cards_per_day", 10) if new_param < 0 else max(0, new_param)
    max_reviews = prefs.get("max_reviews_per_day", 100) if max_param < 0 else max(0, max_param)
    return new_cards, max_reviews


def _resolve_hebrew_user(user_id: str, session_token: str = "") -> str:
    """Return the authenticated user when a session token is provided.

    Internal callers may still pass an explicit user id for isolated calculations;
    HTTP entry points use ``_require_hebrew_user`` for authorization.
    """
    if session_token:
        try:
            from web.routes.auth import _resolve_user_from_token
            resolved = _resolve_user_from_token(session_token)
            if resolved:
                return resolved
            raise HTTPException(401, "Invalid or expired session token")
        except HTTPException:
            raise
        except Exception as exc:
            log.warning("silent_exception", exc_info=True)
            raise HTTPException(401, "Invalid or expired session token") from exc
    return user_id or "default"


def _require_hebrew_user(user_id: str = "default", session_token: str = "") -> str:
    """Bind an HTTP operation to a session, a per-device anon id, or the shared anonymous profile."""
    if session_token:
        return _resolve_hebrew_user(user_id, session_token)
    if user_id and user_id not in ("default", "anonymous"):
        from web.routes.auth import is_anon_device_id as _is_anon
        if not _is_anon(user_id):
            raise HTTPException(401, "session_token required for a user-scoped operation")
        return user_id
    return "default"


def _session_token_from_header(authorization: str = "") -> str:
    if not authorization:
        return ""
    scheme, _, value = authorization.partition(" ")
    if scheme.lower() != "bearer" or not value.strip():
        raise HTTPException(401, "Invalid authorization header")
    return value.strip()


def _resolve_hebrew_read_user(
    user_id: str = "default",
    session_token: str = "",
    authorization: str = "",
) -> str:
    """Resolve user-scoped GETs without accepting arbitrary victim ids.

    Authenticated reads use the bearer/session token. Anonymous reads may use
    the shared default profile or a per-device ``anon_`` id; any other custom
    user id must prove ownership instead of arriving as an unauthenticated
    query parameter.
    """
    if authorization:
        scheme, _, value = authorization.partition(" ")
        if scheme.lower() != "bearer" or not value.strip():
            raise HTTPException(401, "Invalid authorization header")
        session_token = value.strip()
    return _require_hebrew_user(user_id, session_token)


@router.get("/api/v1/hebrew/fsrs/intervals")
def hebrew_fsrs_intervals(
    node_id: str = "", card_mode: str = "", hebrew: str = "",
    lemma: str = "",
    user_id: str = "default", session_token: str = "",
    authorization: str = Header(""),
):
    """Preview the next-review interval behind each rating (1-4) for a card.

    Uses the exact computation post_hebrew_review applies (shared canonical
    FSRS core + per-node learning speed), so the labels on Again/Hard/Good/
    Easy match what tapping each rating will schedule. Accepts either a
    node_id or a Hebrew word (audio-review path resolves it the same way
    the review submit does).
    """
    session_token = _session_token_from_header(authorization) or session_token
    user_id = _require_hebrew_user(user_id, session_token)
    if card_mode not in ("", "hearing", "reverse", "forward", "picture", "drill", "visual_only"):
        card_mode = ""
    if not MEM_DB.exists():
        raise HTTPException(404, "Hebrew DB not found")

    conn = sqlite3.connect(str(MEM_DB))
    if not node_id and hebrew:
        node_id = resolve_hebrew_node(conn, hebrew, lemma)
    if not conn.execute("SELECT 1 FROM hebrew_nodes WHERE id=?", (node_id,)).fetchone():
        conn.close()
        raise HTTPException(400, "Unknown Hebrew node")

    speeds, _, _ = compute_learning_speed(user_id)
    learning_speed = clamp_learning_speed(speeds.get(node_id, 1.0))
    retention = read_hebrew_prefs(conn, user_id).get("desired_retention", DEFAULT_DESIRED_RETENTION)

    state = conn.execute("""
        SELECT stability,difficulty,last_review,learn_step,stability_fast FROM hebrew_review_state
        WHERE user_id=? AND node_id=? AND card_mode=?
    """, (user_id, node_id, card_mode)).fetchone()
    conn.close()

    out = {}
    for rating in (1, 2, 3, 4):
        if rating == 1:
            # Intraday step shared with review submit: new/learning cards
            # return in 1m, established lapses in 10m.
            _, mins = _learn_step_after(state[3] if state else 0, 1, state is not None)
            out["1"] = {"days": 0, "label": f"<{mins}m"}
            continue
        if state:
            days_elapsed = days_since(state[2])
            sf = state[4] if len(state) > 4 and state[4] else None
            new_s, _, interval, _ = fsrs_schedule(max(state[0], 0.25), state[1], rating, days_elapsed,
                                                  retention, sf)
        else:
            new_s, _, interval, _ = _new_card_schedule(rating, retention)
        adjusted = max(1, round(interval * learning_speed))
        out[str(rating)] = {"days": adjusted, "label": fsrs_humanize_interval(adjusted)}
    return {"ok": True, "data": {"node_id": node_id, "card_mode": card_mode, "intervals": out}}


@router.post("/api/v1/hebrew/fsrs/review")
def post_hebrew_review(body: dict, authorization: str = Header("")):
    session_token = _session_token_from_header(authorization) or body.get("session_token", "")
    user_id = _require_hebrew_user(body.get("user_id", "default"), session_token)
    return process_hebrew_review(
        node_id=body.get("node_id", ""), rating=int(body.get("rating", 3)),
        user_id=user_id,
        hint_level=int(body.get("hint_level", 0)),
        failure_location=body.get("failure_location", ""),
        card_mode=body.get("card_mode", "") or "",
        hebrew=body.get("hebrew", "") or "",
        lemma=body.get("lemma", "") or "",
    )


_HEBREW_NODE_MAP: dict = {"count": -1, "map": {}, "folded": {}}

# Common affixes for the last-resort strip fallback in resolve_hebrew_node.
# Only consulted on exact/folded miss; first folded-map hit wins.
# IMPERFECT_PREFIXES handles narrative/imperfect surfaces (וישמע → שמע):
# outer prefix (conjunction/preposition) + inner tense letter + root.
_HEBREW_PREFIXES = ("מת", "ו", "ה", "ב", "ל", "כ", "מ", "ש")
_HEBREW_IMPERFECT_PREFIXES = ("י", "ת", "נ")
_HEBREW_SUFFIXES = ("תיך", "יך", "ך", "נו", "הם", "הן", "יה", "יו", "תי", "י", "ה", "ו", "ת", "ם")


def hebrew_node_map(conn):
    """Hebrew surface/glyph/bare -> node_id, rebuilt only when the lesson
    count changes (perf: replaces up to 500 unindexable LIKE scans per
    top-words page with one straight SELECT + dict lookups). Progress
    writes don't change the lesson count, so the map stays valid."""
    try:
        count = conn.execute("SELECT COUNT(*) FROM hebrew_lessons").fetchone()[0]
    except Exception:
        return {}
    if count != _HEBREW_NODE_MAP["count"]:
        m = {}
        f = {}
        try:
            rows = conn.execute("SELECT node_id, content_json FROM hebrew_lessons").fetchall()
        except Exception:
            rows = []
        for node_id, content_json in rows:
            try:
                c = json.loads(content_json or "{}")
            except (TypeError, json.JSONDecodeError):
                continue
            for key in (c.get("hebrew"), c.get("glyph"), c.get("bare"), c.get("root")):
                if key and key not in m:
                    m[key] = node_id
                fk = _anki_fold(key) if key else ""
                if fk and fk not in f:
                    f[fk] = node_id
        _HEBREW_NODE_MAP.update(count=count, map=m, folded=f)
    return _HEBREW_NODE_MAP["map"]


def _hebrew_folded_map(conn):
    """Folded (niqqud-stripped, finals-folded) surface -> node_id."""
    hebrew_node_map(conn)  # ensure built
    return _HEBREW_NODE_MAP["folded"]


def resolve_hebrew_node(conn, hebrew: str, lemma: str = "") -> str:
    """Resolve a Hebrew word to a node id via lesson content (audio-review path).

    Layers: exact surface/glyph/bare map hit → folded (niqqud-stripped,
    finals-folded) hit → common-affix strip on the folded form (inflected
    vocab surfaces like שמעתי → שמע; narrative/imperfect like וישמע → שמע
    via outer prefix + tense letter) → Strong's lemma match (inflected
    surfaces whose root spelling shifts, e.g. ראיתי → H7200) → LIKE
    fallback only on miss.
    """
    word = (hebrew or "").strip()
    if not word:
        return ""
    hit = hebrew_node_map(conn).get(word)
    if hit:
        return hit
    fmap = _hebrew_folded_map(conn)
    folded = _anki_fold(word)
    hit = fmap.get(folded)
    if hit:
        return hit
    for pre in ("",) + _HEBREW_PREFIXES:
        if pre and not folded.startswith(pre):
            continue
        stem = folded[len(pre):] if pre else folded
        for inner in ("",) + _HEBREW_IMPERFECT_PREFIXES:
            if inner:
                if not stem.startswith(inner) or len(stem) < 4:
                    continue
                stem2 = stem[1:]
            else:
                stem2 = stem
            for suf in ("",) + _HEBREW_SUFFIXES:
                if not suf:
                    cand = stem2
                elif not stem2.endswith(suf) or len(stem2) <= len(suf) + 1:
                    continue
                else:
                    cand = stem2[: -len(suf)]
                hit = fmap.get(cand)
                if hit:
                    return hit
    if lemma and str(lemma).strip().isdigit():
        num = str(lemma).strip()
        for (nid, cj) in conn.execute(
            "SELECT node_id, content_json FROM hebrew_lessons WHERE content_json LIKE ?",
            (f'%"lemma": "{num}"%',),
        ).fetchall():
            try:
                c = json.loads(cj or "{}")
            except (TypeError, json.JSONDecodeError):
                continue
            if c.get("lemma") == num or c.get("lemma_key") == num:
                return nid
    row = conn.execute("""
        SELECT n.id FROM hebrew_nodes n
        JOIN hebrew_lessons l ON l.node_id=n.id
        WHERE l.content_json LIKE ? LIMIT 1
    """, (f'%"{word}"%',)).fetchone()
    return row[0] if row else ""


def process_hebrew_review(node_id: str, rating: int = 3, user_id: str = "default",
                          session_token: str = "", hint_level: int = 0,
                          failure_location: str = "", card_mode: str = "",
                          hebrew: str = "", lemma: str = ""):
    """Process a persisted adaptive review with FIRe and failure tracking.

    Rating: 1=Again, 2=Hard, 3=Good, 4=Easy.
    hint_level: which hint level was used (0=no hint, 1=first letters, 2=image, etc.)
    failure_location: 'start', 'middle', 'end', 'confusion', or '' for no failure.
    card_mode: Anki-style card direction — 'hearing', 'reverse', 'forward',
      'picture', 'visual_only', 'drill', or '' (general). Each (node, mode) has its own FSRS schedule;
      node-level mastery stays aggregated across modes.
    hebrew: optional Hebrew word used instead of node_id (audio review);
      resolved to a node via lesson content.
    lemma: optional Strong's number refining hebrew resolution for inflected
      surfaces (e.g. ראיתי → H7200).
    Learning speed adjusts the interval: faster learners → longer intervals.
    If learning_speed < 0.5, FIRe credit is skipped (force explicit reviews).
    """
    if not MEM_DB.exists():
        raise HTTPException(404, "Hebrew DB not found")
    if card_mode not in ("", "hearing", "reverse", "forward", "picture", "drill", "visual_only"):
        card_mode = ""
    user_id = _resolve_hebrew_user(user_id, session_token)
    rating = max(1, min(4, rating))

    # Pre-compute read-only inputs before taking the write lock, because the
    # learning-speed helpers and graph cache open their own connections.
    speeds, ability, diffs = compute_learning_speed(user_id)
    learning_speed = clamp_learning_speed(speeds.get(node_id, 1.0))
    graph = get_hebrew_graph()

    conn = sqlite3.connect(str(MEM_DB))
    ensure_hebrew_schema_once()
    if not node_id and hebrew:
        node_id = resolve_hebrew_node(conn, hebrew, lemma)
    conn.execute("BEGIN IMMEDIATE")
    if not conn.execute("SELECT 1 FROM hebrew_nodes WHERE id=?", (node_id,)).fetchone():
        conn.rollback()
        conn.close()
        raise HTTPException(400, "Unknown Hebrew node")
    row = conn.execute(
        "SELECT mastery, attempts, correct, last_practiced, source FROM hebrew_progress WHERE user_id=? AND node_id=?",
        (user_id, node_id)).fetchone()
    a, c, m = (row[1], row[2], row[0]) if row else (0, 0, 0.0)
    prev_progress = ({"mastery": row[0], "attempts": row[1], "correct": row[2],
                      "last_practiced": row[3], "source": row[4] if len(row) > 4 else "practice"}
                     if row else None)
    state = conn.execute("""
        SELECT stability,difficulty,due,last_review,last_rating,reps,lapses,learn_step,stability_fast
        FROM hebrew_review_state WHERE user_id=? AND node_id=? AND card_mode=?
    """, (user_id, node_id, card_mode)).fetchone()
    stability, difficulty = (state[0], state[1]) if state else (0.0, 5.0)
    retention = read_hebrew_prefs(conn, user_id).get("desired_retention", DEFAULT_DESIRED_RETENTION)

    was_reviewed = bool(state and state[3])
    if was_reviewed:
        days_elapsed = days_since(state[3])
        s_fast = state[8] if len(state) > 8 and state[8] else None
        new_s, new_d, interval, new_sf = fsrs_schedule(max(stability, 0.25), difficulty, rating, days_elapsed,
                                                       retention, s_fast)
    else:
        days_elapsed = None
        new_s, new_d, interval, new_sf = _new_card_schedule(rating, retention)
    reviewed_at = datetime.datetime.now()
    cur_step = state[7] if state else 0
    next_step, relearn_min = _learn_step_after(cur_step, rating, was_reviewed)
    if relearn_min is not None:
        # Intraday learning step: the card returns this session (1m/10m),
        # with stability still updated through the normal FSRS path.
        adjusted_interval = 0
        due_at = reviewed_at + datetime.timedelta(minutes=relearn_min)
    else:
        adjusted_interval = max(1, round(interval * learning_speed))
        due_at = reviewed_at + datetime.timedelta(days=adjusted_interval)
    reps = (state[5] if state else 0) + 1
    lapses = (state[6] if state else 0) + (1 if rating == 1 else 0)

    # B2: snapshot prior rows for single-step undo (consumed on undo).
    conn.execute("""
        INSERT OR REPLACE INTO hebrew_review_undo
            (user_id,node_id,card_mode,prev_stability,prev_difficulty,prev_due,
             prev_last_review,prev_last_rating,prev_reps,prev_lapses,
             prev_learn_step,prev_stability_fast,
             prev_mastery,prev_attempts,prev_correct,prev_last_practiced,prev_source,
             had_state,had_progress)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?, ?,?)
    """, (
        user_id, node_id, card_mode,
        state[0] if state else None, state[1] if state else None,
        state[2] if state else None, state[3] if state else None,
        state[4] if state else None, state[5] if state else None,
        state[6] if state else None, state[7] if state else None,
        state[8] if state and len(state) > 8 else None,
        prev_progress["mastery"] if prev_progress else None,
        prev_progress["attempts"] if prev_progress else None,
        prev_progress["correct"] if prev_progress else None,
        prev_progress["last_practiced"] if prev_progress else None,
        (prev_progress.get("source") or "practice") if prev_progress else None,
        1 if state else 0, 1 if prev_progress else 0,
    ))

    a += 1
    c += 1 if rating >= 2 else 0
    m = min(1.0, c / max(a, 1))
    conn.execute(
        "INSERT OR REPLACE INTO hebrew_progress (user_id,node_id,mastery,attempts,correct,last_practiced,source) VALUES (?,?,?,?,?,datetime('now'),COALESCE((SELECT source FROM hebrew_progress WHERE user_id=? AND node_id=?), 'practice'))",
        (user_id, node_id, m, a, c, user_id, node_id))
    conn.execute("""
        INSERT INTO hebrew_review_state
            (user_id,node_id,card_mode,stability,difficulty,due,last_review,last_rating,reps,lapses,learn_step,stability_fast)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(user_id,node_id,card_mode) DO UPDATE SET
            stability=excluded.stability,difficulty=excluded.difficulty,due=excluded.due,
            last_review=excluded.last_review,last_rating=excluded.last_rating,
            reps=excluded.reps,lapses=excluded.lapses,
            learn_step=excluded.learn_step,
            stability_fast=excluded.stability_fast
    """, (
        user_id, node_id, card_mode, new_s, new_d,
        due_at.strftime("%Y-%m-%d %H:%M:%S"), reviewed_at.strftime("%Y-%m-%d %H:%M:%S"),
        rating, reps, lapses, next_step, new_sf,
    ))

    # Fitting substrate: one immutable row per real rating (undo deletes it;
    # placement seeds never reach here).
    _r = (fsrs_retrievability(max(stability, 0.25), days_elapsed or 0.0,
                              state[8] if state and len(state) > 8 else None,
                              difficulty)
          if state and days_elapsed is not None else None)
    _record_review_history(conn, user_id, node_id, card_mode, rating,
                           days_elapsed,
                           state[0] if state else None, new_s,
                           state[8] if state and len(state) > 8 else None, new_sf,
                           state[1] if state else None, new_d,
                           _r, float(adjusted_interval) if adjusted_interval else 0.0,
                           due_at.strftime("%Y-%m-%d %H:%M:%S"), retention,
                           reviewed_at.strftime("%Y-%m-%d %H:%M:%S"))

    # Track failure pattern for targeted remediation
    failure_pattern = None
    if rating == 1 and hint_level > 0:
        # Infer failure pattern from hint level and location
        if failure_location:
            failure_pattern = failure_location
        elif hint_level >= 4:
            failure_pattern = "can't_start"
        elif hint_level >= 2:
            failure_pattern = "mid_verse_loss"
        else:
            failure_pattern = "confusion"

        # Store failure pattern for remediation
        remediation_hint = _get_remediation_for_pattern(node_id, failure_pattern, conn)
    else:
        remediation_hint = None

    # FIRe: only if learning speed >= 0.5
    fire_results = {}
    if learning_speed >= 0.5:
        fire_results = fire_process(graph, node_id, rating >= 2, weight=0.3)
        # Perf: one SELECT IN + one executemany instead of SELECT+UPDATE per prereq.
        credits = {k: v for k, v in fire_results.items() if v > 0}
        if credits:
            ids = sorted(credits)
            placeholders = ",".join("?" for _ in ids)
            updates = []
            for nid, mastery, attempts in conn.execute(
                f"SELECT node_id, mastery, attempts FROM hebrew_progress WHERE user_id=? AND node_id IN ({placeholders})",
                (user_id, *ids),
            ).fetchall():
                bumped = (mastery or 0.0) + credits[nid] * 0.05
                if not (attempts or 0):
                    # Implicit credit alone must never "master" an untried node.
                    bumped = min(bumped, 0.79)
                updates.append((min(1.0, bumped), user_id, nid))
            if updates:
                conn.executemany(
                    "UPDATE hebrew_progress SET mastery=?,source='fire',last_practiced=datetime('now') WHERE user_id=? AND node_id=?",
                    updates)

        # Unified cross-domain FIRe: Hebrew concept review → credit to verses using this concept
        try:
            from lib.api.fire_unified import compute_fire_credit as fire_unified
            fire_unified(conn, "hebrew_concept", node_id, rating, user_id)
        except Exception:
            log.warning("silent_exception", exc_info=True)
            pass

    # Release the review write lock before helpers open their own connections.
    conn.commit()

    # ── Gamification: XP + Streak + Badge check ──
    streak_count = _update_streak(user_id)
    # Base XP: 10 per review, bonus if streak > 0
    xp_base = 10
    streak_multiplier = min(3.0, 1.0 + streak_count * 0.05)  # up to 3x for 40 day streak
    xp_earned = round(xp_base * streak_multiplier)
    new_xp, new_badges = _award_xp(user_id, xp_earned, f"Review: {node_id}", check_badges=False)

    # Insight XP: discover connections through the graph.
    # Exactly one badge check per review: the XP award above skips its own,
    # insight runs it on the pass path, and the fail path checks here.
    badges_checked = False
    insight_amount = 0
    insight_new_connections = 0
    if rating >= 2:
        ins_result = _award_insight_xp(user_id, node_id, amount=3)
        ins_amount, ins_badges, ins_new = ins_result if len(ins_result) == 3 else (ins_result[0], ins_result[1], 0)
        insight_amount = ins_amount
        insight_new_connections = ins_new
        if ins_badges:
            new_badges.extend(ins_badges)
        badges_checked = True
    if not badges_checked:
        new_badges = _check_badges(user_id)

    conn.commit()
    conn.close()
    return {"ok": True, "data": {
        "node_id": node_id, "card_mode": card_mode, "stability": round(new_s, 2), "difficulty": round(new_d, 2),
        "interval": adjusted_interval, "mastery": round(m, 3), "attempts": a, "correct": c,
        "due": due_at.strftime("%Y-%m-%d %H:%M:%S"), "scheduler": "adaptive-v1",
        "is_relearn": relearn_min is not None, "relearn_in_min": relearn_min or 0,
        "retrievability": 1.0, "reps": reps, "lapses": lapses,
        "is_leech": lapses >= LEECH_LAPSE_THRESHOLD,
        "learning_speed": round(learning_speed, 3),
        "user_ability": ability,
        "failure_pattern": failure_pattern,
        "remediation": remediation_hint,
        "xp_earned": xp_earned,
        "total_xp": new_xp,
        "streak": streak_count,
        "insight_xp": insight_amount,
        "new_connections": insight_new_connections,
        "new_badges": new_badges,
        "fire_credits": {k: round(v, 3) for k, v in sorted(fire_results.items(), key=lambda x: -x[1])[:10]},
    }}


@router.get("/api/v1/hebrew/learning-speeds")
def get_hebrew_learning_speeds(
    user_id: str = "default", session_token: str = "", authorization: str = Header("")
):
    """Get student-topic learning speeds for all practiced nodes.

    Returns ability, difficulty per topic, and the ratio (learning speed).
    Higher speed = learner is faster on this topic → longer intervals.
    """
    user_id = _resolve_hebrew_read_user(user_id, session_token, authorization)
    speeds, ability, diffs = compute_learning_speed(user_id)
    # Sort by speed ascending (slowest first — needs most review)
    sorted_speeds = sorted(speeds.items(), key=lambda x: x[1])
    return {"ok": True, "data": {
        "user_ability": ability,
        "learning_speeds": {k: v for k, v in sorted_speeds},
        "topic_difficulties": diffs,
        "slowest": [{"node_id": k, "speed": v} for k, v in sorted_speeds[:10]],
        "fastest": [{"node_id": k, "speed": v} for k, v in sorted_speeds[-10:]],
    }}


# ── Vocabulary ──

@router.get("/api/v1/vocabulary")
def get_vocabulary(top: int = 100, cutoff: int = 47, by_root: bool = False,
                   schedulable: bool = False):
    conn = get_db()
    rows = conn.execute("""
        SELECT DISTINCT
            l.lemma, l.hebrew_plain as hebrew_word, l.transliteration,
            l.part_of_speech, l.root_letters as root, l.definition,
            l.morphology, l.frequency as lex_freq,
            lg.english_gloss, lg.frequency as gloss_freq,
            COALESCE(lg.english_gloss, l.lemma, '') as gloss
        FROM lexicon l
        LEFT JOIN lemma_gloss lg ON l.lemma = lg.lemma
        WHERE l.lemma NOT IN ('b','c','d','H','G','l','m','k')
          AND l.frequency > ? AND l.hebrew_plain IS NOT NULL AND l.hebrew_plain != ''
          AND instr(l.lemma, '/') = 0
        ORDER BY l.frequency DESC LIMIT ?
    """, (cutoff, top * 3)).fetchall()
    conn.close()
    words = []
    rank = 0
    for r in rows:
        freq = r['lex_freq'] or 0
        gloss = (r['gloss'] or '').strip()
        word = (r['hebrew_word'] or '').strip()
        if not word or not gloss or len(word) <= 1 or gloss.replace(' ', '').isdigit():
            continue
        rank += 1
        language = "aramaic" if (r['morphology'] or '').startswith('A') else "hebrew"
        words.append({
            'rank': rank, 'hebrew': word, 'lemma': r['lemma'], 'language': language,
            'transliteration': (r['transliteration'] or '').strip(),
            'gloss': gloss, 'root': (r['root'] or '').strip(),
            'pos': (r['part_of_speech'] or '').strip(),
            'frequency': freq, 'definition': (r['definition'] or '').strip()[:200],
        })
        if rank >= top:
            break
    if schedulable and MEM_DB.exists():
        # Keep only words that resolve to a lesson node, so every card's
        # ratings persist into the FSRS schedule (see hebrew-card-rules.md).
        mconn = sqlite3.connect(str(MEM_DB))
        words = [w for w in words
                 if resolve_hebrew_node(mconn, w["hebrew"], str(w.get("lemma", "")))]
        mconn.close()
    if by_root:
        from collections import defaultdict
        groups = defaultdict(list)
        for w in words:
            rk = w.get('root') or 'UNKNOWN'
            groups[rk].append(w)
        result = [{'root': r, 'total_frequency': sum(w['frequency'] for w in g), 'words': g}
                  for r, g in sorted(groups.items(), key=lambda x: -sum(w['frequency'] for w in x[1]))]
        return {"ok": True, "data": {"total": len(words), "groups": result}}
    return {"ok": True, "data": {"total": len(words), "words": words, "cutoff": cutoff, "coverage": "~90% of OT text"}}


# ── Hebrew Lessons ──

@router.get("/api/v1/hebrew/lessons")
def list_hebrew_lessons(category: str = ""):
    if not MEM_DB.exists():
        return {"ok": True, "data": {"lessons": [], "total": 0}}
    conn = sqlite3.connect(str(MEM_DB))
    conn.row_factory = sqlite3.Row
    if category:
        rows = conn.execute(
            "SELECT n.id, n.title, n.category, n.level, n.description, COUNT(e.source_id) as prereq_count "
            "FROM hebrew_nodes n LEFT JOIN hebrew_edges e ON e.target_id=n.id "
            "WHERE n.category=? GROUP BY n.id ORDER BY n.level", (category,)).fetchall()
    else:
        rows = conn.execute(
            "SELECT n.id, n.title, n.category, n.level, n.description, COUNT(e.source_id) as prereq_count "
            "FROM hebrew_nodes n LEFT JOIN hebrew_edges e ON e.target_id=n.id "
            "GROUP BY n.id ORDER BY n.level").fetchall()
    conn.close()
    lessons = [dict(r) for r in rows]
    return {"ok": True, "data": {"lessons": lessons, "total": len(lessons),
                                  "categories": ["letter", "vowel", "word", "grammar", "phrase", "reading", "root_concept"]}}


@router.get("/api/v1/hebrew/diagnostic")
def get_hebrew_diagnostic(
    user_id: str = "default", count_per_category: int = 2,
    session_token: str = "", authorization: str = Header("")
):
    """Generate a diagnostic pre-assessment covering all categories.

    Returns 2-3 sample questions per category to determine what
    the learner already knows. Results can skip mastered categories.
    """
    user_id = _resolve_hebrew_read_user(user_id, session_token, authorization)
    if not MEM_DB.exists():
        return {"ok": True, "data": {"questions": [], "categories": []}}

    conn = sqlite3.connect(str(MEM_DB))
    conn.row_factory = sqlite3.Row
    random.seed()

    # Get all categories
    cats = conn.execute("SELECT DISTINCT category FROM hebrew_nodes ORDER BY category").fetchall()
    categories = [c['category'] for c in cats if c['category'] not in ('root_concept',)]

    # Check if user already has progress
    existing_progress = conn.execute(
        "SELECT COUNT(*) FROM hebrew_progress WHERE user_id=?", (user_id,)).fetchone()[0]
    has_progress = existing_progress > 0

    questions = []
    cat_info = []

    for cat in categories:
        # Get nodes in this category
        nodes = conn.execute(
            "SELECT n.id, n.title FROM hebrew_nodes n WHERE n.category=? ORDER BY RANDOM() LIMIT ?",
            (cat, count_per_category)).fetchall()

        if not nodes:
            continue

        cat_questions = []
        for n in nodes:
            # Get a practice item for this node
            item = conn.execute(
                "SELECT * FROM hebrew_practice_items WHERE node_id=? AND question_type IN ('multiple_choice') LIMIT 1",
                (n['id'],)).fetchone()
            if not item:
                continue

            opts = _public_options(json.loads(item['options_json']) if item['options_json'] else [])
            cat_questions.append({
                "question_id": item['id'],
                "node_id": n['id'],
                "node_title": n['title'],
                "question": item['question_text'],
                "options": opts,
                "question_type": item['question_type'],
            })

        if cat_questions:
            questions.extend(cat_questions)
            cat_info.append({
                "category": cat,
                "count": len(cat_questions),
                "nodes": len(nodes),
                "node_ids": [n['id'] for n in nodes],
            })

    batch_id = secrets.token_urlsafe(24)
    conn.execute("""
        CREATE TABLE IF NOT EXISTS hebrew_diagnostic_batches (
            batch_id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            question_ids_json TEXT NOT NULL,
            expires_at TEXT NOT NULL,
            used_at TEXT
        )
    """)
    conn.execute(
        "INSERT INTO hebrew_diagnostic_batches VALUES (?,?,?,datetime('now','+30 minutes'),NULL)",
        (batch_id, user_id, json.dumps([question["question_id"] for question in questions])),
    )
    conn.commit()

    conn.close()

    return {"ok": True, "data": {
        "questions": questions,
        "batch_id": batch_id,
        "total": len(questions),
        "categories": cat_info,
        "has_progress": has_progress,
        "message": "Answer these questions to estimate your starting skills. "
                   "Only skills directly demonstrated here receive placement credit."
    }}


def _normalize_hebrew_answer(value):
    text = re.sub(r"\s+", " ", str(value if value is not None else "").strip().casefold())
    if re.search(r"[\u0590-\u05ff]", text):
        # Strip all Hebrew marks (niqqud, cantillation, dagesh, shin/sin
        # dots — the old range stopped at \u05af and missed vowel points).
        # Grading spec (test_hebrew_grading): pointed vs unpointed forms of
        # the same word must match, so marks never fail grading here.
        text = re.sub(r"[\u0591-\u05C7]", "", text)
        text = text.replace("/", "")
    # Fold final (sofit) letters: typing mem instead of mem-sofit (or the
    # reverse) must not fail grading. Applied to both sides equally.
    text = (text.replace("ך", "כ").replace("ם", "מ").replace("ן", "נ")
                 .replace("ף", "פ").replace("ץ", "צ"))
    return text


def _normalize_hebrew_strict(value):
    """Like _normalize_hebrew_answer but keeps dagesh (U+05BC) and shin/sin
    dots (U+05C1/U+05C2): ב vs בּ and שׂ vs שׁ are real distinctions.
    If stripping leaves nothing (a lone vowel point), keep the original so
    identical mark-only answers still match each other."""
    text = re.sub(r"\s+", " ", str(value if value is not None else "").strip().casefold())
    if re.search(r"[\u0590-\u05ff]", text):
        stripped = re.sub(r"[\u0591-\u05BB\u05BD-\u05C0\u05C3-\u05C7]", "", text)
        text = stripped if stripped else text
        text = text.replace("/", "")
    text = (text.replace("ך", "כ").replace("ם", "מ").replace("ן", "נ")
                 .replace("ף", "פ").replace("ץ", "צ"))
    return text


def _diagnostic_answer_matches(answer, expected):
    actual = _normalize_hebrew_strict(answer)
    return bool(actual) and actual == _normalize_hebrew_strict(expected)


def _hebrew_free_text_matches(answer, expected):
    actual = _normalize_hebrew_answer(answer)
    if not actual:
        return False
    expected_text = str(expected if expected is not None else "")
    candidates = [expected_text, *re.split(r"\s+or\s+|[|/]", expected_text, flags=re.IGNORECASE)]
    return any(actual == _normalize_hebrew_answer(candidate) for candidate in candidates)


def _choice_index(value, options):
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        index = value
    elif isinstance(value, str) and re.fullmatch(r"\d+", value.strip()):
        index = int(value.strip())
    else:
        index = None
    if index is not None:
        return index if 0 <= index < len(options) else None

    normalized = _normalize_hebrew_answer(value)
    if not normalized:
        return None
    for index, option in enumerate(options):
        if _normalize_hebrew_answer(option) == normalized:
            return index
    return None


# C3: verb-parse grading. Expected answers look like "Qal perfect 3ms",
# "Niphal", or "Qal III-he". Every token must be named: binyan + form
# (+ person). Codes and long forms both pass (3ms ≡ third masculine
# singular; perfect ≡ qatal; imperfect ≡ yiqtol).
_PARSE_FORM_ALIASES = {
    "perfect": ("perfect", "qatal"),
    "imperfect": ("imperfect", "yiqtol"),
    "imperative": ("imperative", "command"),
    "infinitive": ("infinitive",),
    "participle": ("participle",),
}
_PARSE_NUM = {"1": ("1", "1st", "first"), "2": ("2", "2nd", "second"),
               "3": ("3", "3rd", "third")}
_PARSE_GEN = {"m": ("m", "masc", "masculine"), "f": ("f", "fem", "feminine"),
               "c": ("c", "common")}
_PARSE_NUM2 = {"s": ("s", "sg", "singular"), "p": ("p", "pl", "plural")}


def _parse_person_matches(answer: str, code: str) -> bool:
    code = code.lower()
    if code in answer:
        return True
    m = re.fullmatch(r"([123])([mfc])([sp])", code)
    if not m:
        return False
    n, g, s = m.groups()
    return (any(w in answer for w in _PARSE_NUM[n])
            and any(w in answer for w in _PARSE_GEN[g])
            and any(w in answer for w in _PARSE_NUM2[s]))


def _parse_matches(answer, expected) -> bool:
    a = str(answer or "").lower()
    if not a.strip():
        return False
    for tok in str(expected or "").lower().split():
        if re.fullmatch(r"[123][mfc][sp]", tok):
            if not _parse_person_matches(a, tok):
                return False
        elif tok in _PARSE_FORM_ALIASES:
            if not any(alias in a for alias in _PARSE_FORM_ALIASES[tok]):
                return False
        elif tok not in a:
            return False
    return True


def _hebrew_cloze_variants(word):
    """Surface forms a learner may legitimately produce for a verse blank.

    The folded form plus proclitic-stripped forms (conjunction /
    preposition / article / relative — the same _HEBREW_PREFIXES the node
    resolver strips), so ולחנה ≡ חנה: knowing the word counts even when
    the verse prints it with prefixes. Deliberately narrower than node
    resolution: suffixes (person/number/gender) and tense letters are NOT
    stripped — getting those wrong is a real error, not a spelling variant.
    Remainder must stay >= 2 chars so short words never strip to nothing."""
    base = _normalize_hebrew_answer(word)
    out = {base}
    if not re.search(r"[\u0590-\u05ff]", str(word or "")):
        return out
    pres = sorted(_HEBREW_PREFIXES, key=len, reverse=True)
    frontier = {base}
    for _ in range(3):
        nxt = set()
        for form in frontier:
            for pre in pres:
                if pre and form.startswith(pre) and len(form) - len(pre) >= 2:
                    cand = form[len(pre):]
                    if cand not in out:
                        out.add(cand)
                        nxt.add(cand)
        frontier = nxt
        if not frontier:
            break
    return out


def _hebrew_cloze_matches(answer, expected):
    """Verse-blank grading: exact free-text match, or a shared surface
    variant (proclitic tolerance). חנה for ולחנה passes; שמעו for שמע
    still fails (suffixes are never stripped)."""
    if _hebrew_free_text_matches(answer, expected):
        return True
    actual = _normalize_hebrew_answer(answer)
    if not actual:
        return False
    expected_text = str(expected if expected is not None else "")
    exp_vars = set()
    for alt in [expected_text, *re.split(r"\s+or\s+|[|/]", expected_text, flags=re.IGNORECASE)]:
        exp_vars |= _hebrew_cloze_variants(alt)
    return bool(_hebrew_cloze_variants(answer) & exp_vars)


def _hebrew_quiz_answer_matches(answer, expected, question_type, options=None, answer_mode=None):
    if question_type == "parse":
        return _parse_matches(answer, expected)
    if question_type == "cloze":
        return _hebrew_cloze_matches(answer, expected)
    options = options or []
    mode = answer_mode or (
        ANSWER_MODE_CHOICE_INDEX
        if question_type in HEBREW_CHOICE_TYPES and options
        else ANSWER_MODE_FREE_TEXT
    )
    if mode == ANSWER_MODE_CHOICE_INDEX and options:
        answer_index = _choice_index(answer, options)
        expected_index = _choice_index(expected, options)
        return answer_index is not None and answer_index == expected_index
    return _hebrew_free_text_matches(answer, expected)


# ── Adaptive placement test (P4) ──
# Per-skill 1-up-3-down staircase over curriculum level: after 3 consecutive
# correct answers move up one level (harder), after 1 incorrect move down one
# (easier) — converges to ~79% correct, the classic psychophysics rule. Needs
# no calibrated item bank (difficulty = curriculum level). Each skill gets its
# own estimate → per-skill placement + SRS seeding + test-out credit.
#
# Difficulty axis: hebrew_nodes.level (1-7). A question at level L is a random
# practice item from a random node in that skill's categories at level L.
# Start levels match the real level distribution per category (see the
# hebrew_nodes table): vocab (word/noun/verb) starts at 4, alphabet at 2, etc.

PLACEMENT_SKILLS = [
    ("alphabet", ["consonant", "vowel"], 1, 3, 2),       # start L2
    ("vocab", ["word", "noun", "verb"], 4, 7, 4),        # start L4
    ("grammar", ["grammar", "syntax"], 3, 7, 4),         # start L4
    ("reading", ["reading", "phrase"], 3, 7, 4),         # start L4
]

PLACEMENT_MIN_ITEMS = 6
PLACEMENT_MAX_ITEMS = 15


def _placement_session_table(conn):
    conn.execute("""
        CREATE TABLE IF NOT EXISTS hebrew_placement_sessions (
            session_id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            skill_idx INTEGER NOT NULL DEFAULT 0,
            state_json TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            expires_at TEXT NOT NULL,
            used_at TEXT,
            issued_question_id INTEGER,
            issued_node_id TEXT,
            issued_nonce TEXT
        )
    """)
    columns = {row[1] for row in conn.execute("PRAGMA table_info(hebrew_placement_sessions)")}
    if "issued_question_id" not in columns:
        conn.execute("ALTER TABLE hebrew_placement_sessions ADD COLUMN issued_question_id INTEGER")
    if "issued_node_id" not in columns:
        conn.execute("ALTER TABLE hebrew_placement_sessions ADD COLUMN issued_node_id TEXT")
    if "issued_nonce" not in columns:
        conn.execute("ALTER TABLE hebrew_placement_sessions ADD COLUMN issued_nonce TEXT")


def _placement_pick_question(conn, skill_idx, level):
    """Pick a random practice item from a random node in the skill's categories
    at the given curriculum level. Returns dict or None if none exist."""
    cats = PLACEMENT_SKILLS[skill_idx][1]
    placeholders = ",".join("?" for _ in cats)
    # Prefer multiple_choice at low levels, mixed production higher up
    if level <= 2:
        qtypes = "('multiple_choice','letter_recognition','classification')"
    elif level <= 4:
        qtypes = "('multiple_choice','transliteration','cloze','recall','syntax_parse')"
    else:
        qtypes = "('multiple_choice','recall','typing','cloze','contrast','parse','discourse_function','syntax_parse')"
    rows = conn.execute(f"""
        SELECT n.id as node_id, n.title, n.level, n.category, p.id as qid,
               p.question_type, p.question_text, p.options_json, p.correct_answer
        FROM hebrew_practice_items p JOIN hebrew_nodes n ON n.id=p.node_id
        WHERE n.category IN ({placeholders}) AND n.level=?
          AND p.question_type IN {qtypes}
        ORDER BY RANDOM() LIMIT 1
    """, (*cats, level)).fetchone()
    if not rows:
        # Level has no matching items — fall back to the nearest level in range
        lo, hi = PLACEMENT_SKILLS[skill_idx][2], PLACEMENT_SKILLS[skill_idx][3]
        rows = conn.execute(f"""
            SELECT n.id as node_id, n.title, n.level, n.category, p.id as qid,
                   p.question_type, p.question_text, p.options_json, p.correct_answer
            FROM hebrew_practice_items p JOIN hebrew_nodes n ON n.id=p.node_id
            WHERE n.category IN ({placeholders}) AND n.level BETWEEN ? AND ?
              AND p.question_type IN {qtypes}
            ORDER BY ABS(n.level - ?), RANDOM() LIMIT 1
        """, (*cats, lo, hi, level)).fetchone()
    if not rows:
        return None
    try:
        opts = _public_options(json.loads(rows["options_json"]) if rows["options_json"] else [])
    except (TypeError, json.JSONDecodeError):
        opts = []
    return {
        "node_id": rows["node_id"], "node_title": rows["title"],
        "level": rows["level"], "category": rows["category"],
        "question_id": rows["qid"], "type": rows["question_type"],
        "question": rows["question_text"], "options": opts,
    }


def _placement_public_question(question, nonce):
    """Return an adaptive item without answer or curriculum lookup handles."""
    return {
        key: value for key, value in question.items()
        if key not in {"node_id", "correct_answer"}
    } | {"question_nonce": nonce}


def _placement_initial_state():
    """Staircase state per skill: current level, consecutive-correct streak,
    question log, and converged flag."""
    states = {}
    for name, cats, lo, hi, start in PLACEMENT_SKILLS:
        states[name] = {"level": start, "streak": 0, "count": 0, "correct": 0,
                        "reversals": 0, "level_history": [], "log": [], "converged": False}
    return states


def _placement_staircase_update(state, correct, level_range):
    """1-up-3-down: 3 consecutive correct → +1 level; 1 incorrect → -1 level.
    Tracks reversals (direction changes) to detect convergence."""
    lo, hi = level_range
    prev_level = state["level"]
    if correct:
        state["streak"] += 1
        state["correct"] += 1
        if state["streak"] >= 3 and state["level"] < hi:
            state["level"] += 1
            state["streak"] = 0
    else:
        state["streak"] = 0
        if state["level"] > lo:
            state["level"] -= 1
    state["count"] += 1
    state["level_history"].append(prev_level)
    if len(state["level_history"]) >= 2 and state["level_history"][-1] != state["level_history"][-2]:
        state["reversals"] += 1
    # Converged: hit min items AND (saw enough reversals that the estimate is
    # stable, OR pinned at the top level with a perfect streak — a learner who
    # knows the material never reverses because they stay at the ceiling).
    if state["count"] >= PLACEMENT_MIN_ITEMS and (
            state["reversals"] >= 2 or (state["level"] == hi and state["streak"] >= 3)):
        state["converged"] = True
    if state["count"] >= PLACEMENT_MAX_ITEMS:
        state["converged"] = True


def _placement_estimate(state, level_range):
    """EAP-style ability estimate for a skill: mean of the last ~5 staircase
    levels (the staircase oscillates around the learner's threshold), blended
    with the correct-rate prior. Returns (estimated_level, confidence) clamped
    to the skill's curriculum range."""
    lo, hi = level_range
    hist = state["level_history"][-5:]
    if not hist:
        return state["level"], 0.0
    mean_level = sum(hist) / len(hist)
    accuracy = state["correct"] / max(state["count"], 1)
    # Blend: staircase level (primary) + accuracy pull toward the middle
    est = 0.6 * mean_level + 0.4 * (2 + accuracy * 4)
    est = max(lo, min(hi, round(est)))
    # Confidence: more items + more reversals → more stable estimate
    confidence = min(1.0, state["count"] / PLACEMENT_MAX_ITEMS) * (0.6 + 0.4 * min(1.0, state["reversals"] / 3))
    return est, round(confidence, 2)


def _placement_apply_results(conn, user_id, results):
    """Apply placement results: test-out credit (mastery for known skills),
    SRS seeding (correct → mature interval, missed → review soon), and
    per-skill 'start at lesson N' mapping. Test-out rows are marked
    source='placement' so the UI can show 'tested out' instead of 'mastered'."""
    ensure_hebrew_schema_once(conn)
    retention = read_hebrew_prefs(conn, user_id).get("desired_retention", DEFAULT_DESIRED_RETENTION)
    applied = {"nodes_tested_out": 0, "srs_seeded": 0, "skills": {}}
    for skill, cats, lo, hi, _start in PLACEMENT_SKILLS:
        est, conf = _placement_estimate(results[skill], (lo, hi))
        applied["skills"][skill] = {"estimated_level": est, "confidence": conf,
                                    "items_asked": results[skill]["count"],
                                    "correct": results[skill]["correct"]}
        placeholders = ",".join("?" for _ in cats)
        # Test-out: nodes comfortably below the estimate (>=2 levels margin) get
        # mastery credit so they unlock but don't burden the review queue.
        mastered_nodes = conn.execute(
            f"SELECT id FROM hebrew_nodes WHERE category IN ({placeholders}) AND level <= ?",
            (*cats, max(1, est - 1))).fetchall()
        for r in mastered_nodes:
            conn.execute("""
                INSERT INTO hebrew_progress (user_id, node_id, mastery, attempts, correct, last_practiced, source)
                VALUES (?,?,0.8,1,1,datetime('now'),'placement')
                ON CONFLICT(user_id,node_id) DO UPDATE SET
                    mastery=MAX(hebrew_progress.mastery,excluded.mastery),
                    attempts=hebrew_progress.attempts+1,
                    correct=hebrew_progress.correct+1,
                    source='placement',
                    last_practiced=datetime('now')
            """, (user_id, r["id"]))
            applied["nodes_tested_out"] += 1
        # SRS seeding from individual answers
        for item in results[skill]["log"]:
            node_id = item["node_id"]
            if item["correct"]:
                # Correct → mature-ish: high initial stability, long interval
                new_s = max(8.0, fsrs_initial_stability(4) * 2.0)
                rating = 4
                mastery = 0.8
            else:
                new_s = max(0.5, fsrs_initial_stability(1))
                rating = 1
                mastery = 0.2
            new_d = fsrs_next_difficulty(5.0, rating)
            interval = fsrs_next_interval(new_s, retention, s_fast=0.8 * new_s, difficulty=new_d)
            due = datetime.datetime.now() + datetime.timedelta(days=max(1, round(interval)))
            ensure_hebrew_schema_once()
            conn.execute("""
                INSERT INTO hebrew_review_state
                    (user_id,node_id,card_mode,stability,difficulty,due,last_review,last_rating,reps,lapses,learn_step,stability_fast)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
                ON CONFLICT(user_id,node_id,card_mode) DO UPDATE SET
                    stability=excluded.stability,difficulty=excluded.difficulty,due=excluded.due,
                    last_review=excluded.last_review,last_rating=excluded.last_rating,
                    reps=excluded.reps,lapses=excluded.lapses,
                    stability_fast=excluded.stability_fast
            """, (user_id, node_id, "", round(new_s, 2), round(new_d, 2),
                  due.strftime("%Y-%m-%d %H:%M:%S"),
                  datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
                  rating, 1, 0, 0, round(0.8 * new_s, 2)))
            conn.execute("""
                INSERT INTO hebrew_progress (user_id,node_id,mastery,attempts,correct,last_practiced,source)
                VALUES (?,?,?,?,?,datetime('now'),'placement')
                ON CONFLICT(user_id,node_id) DO UPDATE SET
                    mastery=MAX(hebrew_progress.mastery,excluded.mastery),
                    attempts=hebrew_progress.attempts+1,
                    correct=hebrew_progress.correct+excluded.correct,
                    last_practiced=datetime('now')
            """, (user_id, node_id, mastery, 1, 1 if item["correct"] else 0))
            applied["srs_seeded"] += 1
    return applied


@router.post("/api/v1/hebrew/diagnostic/adaptive/start")
def start_adaptive_diagnostic(
    body: dict = None, user_id: str = "default", session_token: str = "",
    authorization: str = Header("")
):
    """Start an adaptive placement test: per-skill 1-up-3-down staircase.

    Returns the first question plus a session_id. Each answer is submitted to
    /answer which returns the next question (or results when done).
    """
    body = body or {}
    if authorization:
        scheme, _, value = authorization.partition(" ")
        if scheme.lower() != "bearer" or not value.strip():
            raise HTTPException(401, "Invalid authorization header")
        session_token = value.strip()
    user_id = _require_hebrew_user(
        body.get("user_id", user_id), body.get("session_token", session_token)
    )
    if not MEM_DB.exists():
        raise HTTPException(404, "Hebrew DB not found")
    conn = sqlite3.connect(str(MEM_DB))
    conn.row_factory = sqlite3.Row
    _placement_session_table(conn)
    session_id = secrets.token_urlsafe(16)
    state = _placement_initial_state()
    q = _placement_pick_question(conn, 0, state["alphabet"]["level"])
    if not q:
        conn.close()
        raise HTTPException(404, "No practice items available for placement")
    question_nonce = secrets.token_urlsafe(16)
    conn.execute(
        "INSERT INTO hebrew_placement_sessions "
        "(session_id,user_id,skill_idx,state_json,expires_at,issued_question_id,issued_node_id,issued_nonce) "
        "VALUES (?,?,0,?,datetime('now','+1 hour'),?,?,?)",
        (session_id, user_id, json.dumps(state), q["question_id"], q["node_id"], question_nonce))
    conn.commit()
    conn.close()
    return {"ok": True, "data": {
        "session_id": session_id,
        "skill": PLACEMENT_SKILLS[0][0],
        "skill_index": 0,
        "total_skills": len(PLACEMENT_SKILLS),
        "question": _placement_public_question(q, question_nonce),
        "skill_progress": {"current": 1, "total": len(PLACEMENT_SKILLS)},
    }}


@router.post("/api/v1/hebrew/diagnostic/adaptive/answer")
def answer_adaptive_diagnostic(body: dict, authorization: str = Header("")):
    """Submit an answer to the adaptive placement test.

    Body: {session_id, question_id, node_id, answer}
    Returns the next question, or {done: true, results} when all skills finish.
    """
    body = body or {}
    if not MEM_DB.exists():
        raise HTTPException(404, "Hebrew DB not found")
    session_id = body.get("session_id", "")
    answer = body.get("answer", "")
    qid = body.get("question_id")
    question_nonce = body.get("question_nonce", "")
    node_id = body.get("node_id", "")
    if not session_id or not qid or not question_nonce:
        raise HTTPException(400, "session_id, question_id, and question_nonce required")

    conn = sqlite3.connect(str(MEM_DB))
    conn.row_factory = sqlite3.Row
    _placement_session_table(conn)
    conn.row_factory = sqlite3.Row
    conn.execute("BEGIN IMMEDIATE")
    sess = conn.execute(
        "SELECT * FROM hebrew_placement_sessions WHERE session_id=? AND used_at IS NULL AND expires_at>datetime('now')",
        (session_id,)).fetchone()
    if not sess:
        conn.rollback(); conn.close()
        raise HTTPException(400, "Invalid or expired placement session")
    session_token = body.get("session_token", "")
    if authorization:
        scheme, _, value = authorization.partition(" ")
        if scheme.lower() != "bearer" or not value.strip():
            conn.rollback(); conn.close()
            raise HTTPException(401, "Invalid authorization header")
        session_token = value.strip()
    try:
        request_user = _require_hebrew_user(body.get("user_id", "default"), session_token)
    except HTTPException:
        conn.rollback(); conn.close()
        raise
    if request_user != sess["user_id"]:
        conn.rollback(); conn.close()
        raise HTTPException(403, "Placement session belongs to another user")
    if str(sess["issued_question_id"]) != str(qid):
        conn.rollback(); conn.close()
        raise HTTPException(400, "Question was not issued for this placement session")
    if sess["issued_nonce"] != question_nonce:
        conn.rollback(); conn.close()
        raise HTTPException(400, "Question was already answered or is no longer current")
    issued_node_id = sess["issued_node_id"]
    if node_id and node_id != issued_node_id:
        conn.rollback(); conn.close()
        raise HTTPException(400, "Question was not issued for this placement session")
    node_id = issued_node_id
    state = json.loads(sess["state_json"])
    skill_idx = sess["skill_idx"]
    skill_name = PLACEMENT_SKILLS[skill_idx][0]
    level_range = (PLACEMENT_SKILLS[skill_idx][2], PLACEMENT_SKILLS[skill_idx][3])

    item = conn.execute("""
        SELECT p.correct_answer, p.explanation, p.question_type, n.category FROM hebrew_practice_items p
        JOIN hebrew_nodes n ON n.id=p.node_id
        WHERE p.id=? AND p.node_id=?
    """, (qid, node_id)).fetchone()
    if not item:
        conn.rollback(); conn.close()
        raise HTTPException(400, "Question does not match its issued skill")
    # Parse items name a binyan/form/person — grade keywords, not keystrokes
    # (same matcher as lesson quizzes; strict Hebrew matching would flunk
    # correct parses on case/spacing).
    if (item["question_type"] or "") == "parse":
        correct = _parse_matches(answer, item["correct_answer"])
    else:
        correct = _diagnostic_answer_matches(answer, item["correct_answer"])

    skill_state = state[skill_name]
    skill_state["log"].append({"node_id": node_id, "correct": correct,
                               "level": skill_state["level"]})
    _placement_staircase_update(skill_state, correct, level_range)

    # Next question in this skill, or advance to next skill / finish
    if not skill_state["converged"]:
        q = _placement_pick_question(conn, skill_idx, skill_state["level"])
        if not q:
            skill_state["converged"] = True
    else:
        q = None
    if not q:
        if skill_idx + 1 < len(PLACEMENT_SKILLS):
            skill_idx += 1
            next_name = PLACEMENT_SKILLS[skill_idx][0]
            q = _placement_pick_question(conn, skill_idx, state[next_name]["level"])
        else:
            q = None

    if q:
        question_nonce = secrets.token_urlsafe(16)
        conn.execute(
            "UPDATE hebrew_placement_sessions SET skill_idx=?, state_json=?, "
            "issued_question_id=?, issued_node_id=?, issued_nonce=? WHERE session_id=?",
            (skill_idx, json.dumps(state), q["question_id"], q["node_id"], question_nonce, session_id))
        conn.commit(); conn.close()
        return {"ok": True, "data": {
            "correct": correct,
            "correct_answer": item["correct_answer"],
            "explanation": item["explanation"],
            "question": _placement_public_question(q, question_nonce),
            "skill": PLACEMENT_SKILLS[skill_idx][0],
            "skill_index": skill_idx,
            "total_skills": len(PLACEMENT_SKILLS),
            "skill_progress": {"current": skill_idx + 1, "total": len(PLACEMENT_SKILLS)},
            "last_correct": correct,
        }}

    # All skills complete → apply results
    results = {name: state[name] for name, _, _, _, _ in PLACEMENT_SKILLS}
    applied = _placement_apply_results(conn, sess["user_id"], results)
    conn.execute("UPDATE hebrew_placement_sessions SET used_at=datetime('now') WHERE session_id=?",
                 (session_id,))
    conn.commit(); conn.close()
    return {"ok": True, "data": {
        "done": True,
        "results": {
            "skills": applied["skills"],
            "nodes_tested_out": applied["nodes_tested_out"],
            "srs_seeded": applied["srs_seeded"],
            "message": "Placement applied: tested-out skills unlocked, known words scheduled for light review.",
        }
    }}


@router.post("/api/v1/hebrew/diagnostic/apply")
def apply_diagnostic_results(body: dict, authorization: str = Header("")):
    """Grade diagnostic answers server-side and credit only tested skills.

    Body: {
        "user_id": "default",
        "answers": [{"question_id": 1, "node_id": "aleph", "answer": "א"}]
    }
    """
    if not MEM_DB.exists():
        raise HTTPException(404, "Hebrew DB not found")

    session_token = _session_token_from_header(authorization) or body.get("session_token", "")
    user_id = _require_hebrew_user(body.get("user_id", "default"), session_token)
    answers = body.get("answers", [])
    batch_id = body.get("batch_id")
    if not isinstance(answers, list):
        raise HTTPException(400, "answers must be a list")
    if not batch_id:
        raise HTTPException(400, "batch_id is required")

    conn = sqlite3.connect(str(MEM_DB))
    conn.row_factory = sqlite3.Row
    conn.execute("BEGIN IMMEDIATE")
    batch = conn.execute("""
        SELECT question_ids_json FROM hebrew_diagnostic_batches
        WHERE batch_id=? AND user_id=? AND used_at IS NULL AND expires_at>datetime('now')
    """, (batch_id, user_id)).fetchone()
    submitted_ids = [answer.get("question_id") for answer in answers]
    if not batch or submitted_ids != json.loads(batch["question_ids_json"]):
        conn.rollback()
        conn.close()
        raise HTTPException(400, "Invalid, expired, incomplete, or already used diagnostic batch")
    claimed = conn.execute("""
        UPDATE hebrew_diagnostic_batches SET used_at=datetime('now')
        WHERE batch_id=? AND used_at IS NULL AND expires_at>datetime('now')
    """, (batch_id,)).rowcount
    if claimed != 1:
        conn.rollback()
        conn.close()
        raise HTTPException(400, "Diagnostic batch already used")
    results = {}
    total_correct = 0

    resolved = []
    for submitted in answers:
        item = conn.execute("""
            SELECT p.correct_answer,p.question_type,n.category
            FROM hebrew_practice_items p
            JOIN hebrew_nodes n ON n.id=p.node_id
            WHERE p.id=? AND p.node_id=? AND p.question_type IN ('multiple_choice')
        """, (submitted.get("question_id"), submitted.get("node_id"))).fetchone()
        if not item:
            conn.rollback()
            conn.close()
            raise HTTPException(400, "Diagnostic question does not match its issued skill")
        resolved.append((submitted, item))

    for submitted, item in resolved:
        node_id = submitted.get("node_id")
        correct = _diagnostic_answer_matches(submitted.get("answer"), item["correct_answer"])
        category = item["category"]
        stats = results.setdefault(category, {"correct": 0, "total": 0})
        stats["total"] += 1
        stats["correct"] += int(correct)
        total_correct += int(correct)
        ensure_hebrew_schema_once()
        conn.execute("""
            INSERT INTO hebrew_progress
                (user_id,node_id,mastery,attempts,correct,last_practiced,source)
            VALUES (?,?,?,?,?,datetime('now'),'placement')
            ON CONFLICT(user_id,node_id) DO UPDATE SET
                mastery=MAX(hebrew_progress.mastery,excluded.mastery),
                attempts=hebrew_progress.attempts+1,
                correct=hebrew_progress.correct+excluded.correct,
                last_practiced=datetime('now')
        """, (user_id, node_id, 0.8 if correct else 0.0, 1, int(correct)))

    conn.commit()
    conn.close()

    return {"ok": True, "data": {
        "results": results,
        "correct": total_correct,
        "total": sum(stats["total"] for stats in results.values()),
        "message": "Diagnostic applied to the specific skills tested.",
    }}


@router.get("/api/v1/hebrew/curriculum")
def get_hebrew_curriculum(
    user_id: str = "default", session_token: str = "", authorization: str = Header("")
):
    user_id = _resolve_hebrew_read_user(user_id, session_token, authorization)
    if not MEM_DB.exists():
        return {"ok": True, "data": {"nodes": [], "total": 0}}
    conn = sqlite3.connect(str(MEM_DB))
    conn.row_factory = sqlite3.Row
    ensure_hebrew_schema_once()
    nodes = conn.execute("""
        SELECT n.*, COUNT(DISTINCT e.source_id) as prereq_count,
                COUNT(DISTINCT e2.source_id) as dependent_count,
                COALESCE(p.mastery,0) as mastery, COALESCE(p.attempts,0) as attempts,
                COALESCE(p.correct,0) as correct,
                COALESCE(p.source,'practice') as source,
                COALESCE(l.content_json,'') as has_content
        FROM hebrew_nodes n
        LEFT JOIN hebrew_edges e ON e.target_id=n.id
        LEFT JOIN hebrew_edges e2 ON e2.source_id=n.id
        LEFT JOIN hebrew_progress p ON p.node_id=n.id AND p.user_id=?
        LEFT JOIN hebrew_lessons l ON l.node_id=n.id
        GROUP BY n.id ORDER BY n.level, n.id
    """, (user_id,)).fetchall()
    # Perf: one batched prereq query instead of N+1 (was ~697 queries/req).
    prereqs_by: dict = {}
    for e in conn.execute("""
        SELECT e.target_id, e.source_id, n.title, n.level, COALESCE(p.mastery,0) as mastery
        FROM hebrew_edges e JOIN hebrew_nodes n ON n.id=e.source_id
        LEFT JOIN hebrew_progress p ON p.node_id=e.source_id AND p.user_id=?
    """, (user_id,)).fetchall():
        prereqs_by.setdefault(e["target_id"], []).append(dict(e))
    result_nodes = []
    for n in nodes:
        try:
            lesson = json.loads(n['has_content']) if n['has_content'] else {}
        except (TypeError, json.JSONDecodeError):
            lesson = {}
        prereq_list = prereqs_by.get(n['id'], [])
        all_mastered = all(r['mastery'] >= 0.8 for r in prereq_list) if prereq_list else True
        result_nodes.append({
            "id": n['id'], "title": n['title'], "category": n['category'],
            "level": n['level'], "description": n['description'],
            "mastery": n['mastery'], "attempts": n['attempts'], "correct": n['correct'],
            "source": n['source'],
            "prerequisite_count": n['prereq_count'], "dependent_count": n['dependent_count'],
            "prerequisites": prereq_list, "unlocked": all_mastered, "has_content": bool(n['has_content']),
            "hebrew": _hebrew_headword(lesson.get("hebrew") or lesson.get("glyph") or ""),
            "transliteration": lesson.get("transliteration") or "",
            "gloss": lesson.get("gloss") or "",
            "language": lesson.get("language") or "hebrew",
        })

    # ── Add per-node learning speeds from student-topic calibration ──
    try:
        speeds, overall_ability, _ = compute_learning_speed(user_id)
    except Exception:
        speeds, overall_ability = {}, 0.5

    for n in result_nodes:
        n['learning_speed'] = round(speeds.get(n['id'], 1.0), 3)

    # ── Non-Interference: reorder to separate confusable pairs ──
    # Load confusability pairs on the already-open connection.
    try:
        confusable = conn.execute(
            "SELECT node_a, node_b FROM hebrew_confusability").fetchall()
    except Exception:
        confusable = []
    conn.close()

    if confusable:
        # Build a set of confusable pairs for O(1) lookup
        conf_set = set()
        for a, b in confusable:
            conf_set.add((a, b))
            conf_set.add((b, a))

        # Reorder: scan through nodes, if adjacent pair is confusable,
        # swap the second node with the next non-confusable node
        ordered = list(result_nodes)
        i = 0
        max_attempts = len(ordered) * 3  # prevent infinite loops
        attempts = 0
        while i < len(ordered) - 1 and attempts < max_attempts:
            attempts += 1
            current_id = ordered[i]['id']
            next_id = ordered[i + 1]['id']
            if (current_id, next_id) in conf_set:
                # Swap i+1 with the first non-confusable node later in the list
                swapped = False
                for j in range(i + 2, len(ordered)):
                    candidate_id = ordered[j]['id']
                    if (current_id, candidate_id) not in conf_set:
                        ordered[i + 1], ordered[j] = ordered[j], ordered[i + 1]
                        swapped = True
                        break
                if not swapped:
                    # Can't avoid — confusable pair is unavoidable
                    pass
            i += 1
        result_nodes = ordered

    total = len(result_nodes)
    # 'Tested out' (diagnostic credit) unlocks like mastery but is tallied
    # separately — it must never masquerade as practiced mastery.
    tested_out = sum(1 for n in result_nodes if n['mastery'] >= 0.8 and n['source'] == 'placement')
    mastered = sum(1 for n in result_nodes if n['mastery'] >= 0.8 and n['source'] != 'placement')
    in_progress = sum(1 for n in result_nodes if 0 < n['mastery'] < 0.8)
    locked = sum(1 for n in result_nodes if not n['unlocked'])
    # Compute speed distribution for summary
    if speeds:
        speed_values = [speeds.get(n['id'], 1.0) for n in result_nodes if n['id'] in speeds]
        avg_speed = round(sum(speed_values) / len(speed_values), 3) if speed_values else 1.0
    else:
        avg_speed = 1.0

    return {"ok": True, "data": {
        "nodes": result_nodes, "total": total, "mastered": mastered,
        "tested_out": tested_out,
        "in_progress": in_progress, "locked": locked,
        "overall_ability": overall_ability,
        "avg_learning_speed": avg_speed,
        "categories": ["consonant","vowel","syllable","word","verb","noun","grammar","syntax","reading","root","phrase"],
    }}


@router.get("/api/v1/hebrew/attempts")
def list_hebrew_attempts(node_id: str = "", user_id: str = "default",
                         limit: int = 50, authorization: str = Header("")):
    """Immutable attempt evidence behind the learner's level (Track C2).

    Scoped to the resolved user — one user can never read another's events.
    Bounded and newest-first so a UI can answer "why this is my level".
    """
    if not MEM_DB.exists():
        raise HTTPException(404, "Hebrew DB not found")
    session_token = _session_token_from_header(authorization)
    resolved = _resolve_hebrew_read_user(user_id, session_token)
    limit = max(1, min(int(limit), 200))
    conn = sqlite3.connect(str(MEM_DB))
    conn.row_factory = sqlite3.Row
    try:
        ensure_hebrew_schema_once()
        if node_id:
            rows = conn.execute(
                "SELECT id, node_id, question_id, correct, hints, created_at, "
                "evaluator_version FROM hebrew_attempt_events "
                "WHERE user_id=? AND node_id=? ORDER BY id DESC LIMIT ?",
                (resolved, node_id, limit)).fetchall()
        else:
            rows = conn.execute(
                "SELECT id, node_id, question_id, correct, hints, created_at, "
                "evaluator_version FROM hebrew_attempt_events "
                "WHERE user_id=? ORDER BY id DESC LIMIT ?",
                (resolved, limit)).fetchall()
        return {"ok": True, "data": {"attempts": [dict(r) for r in rows]}}
    finally:
        conn.close()


@router.post("/api/v1/hebrew/progress")
def update_hebrew_progress(body: dict, authorization: str = Header("")):
    if not MEM_DB.exists():
        raise HTTPException(404, "Hebrew DB not found")
    session_token = _session_token_from_header(authorization) or body.get("session_token", "")
    user_id = _require_hebrew_user(body.get("user_id", "default"), session_token)
    node_id = body.get("node_id", "")
    if not node_id:
        raise HTTPException(400, "node_id required")
    conn = sqlite3.connect(str(MEM_DB))

    # A question id plus the submitted answer is authoritative. A client-side
    # boolean cannot be verified and therefore must not mutate learner state.
    question_id = body.get("question_id")
    if question_id is not None:
        item = conn.execute("""
            SELECT question_type, options_json, correct_answer, explanation
            FROM hebrew_practice_items
            WHERE id=? AND node_id=?
        """, (question_id, node_id)).fetchone()
        if not item:
            conn.close()
            raise HTTPException(400, "question_id does not match node_id")
        try:
            options = json.loads(item[1]) if item[1] else []
        except (TypeError, json.JSONDecodeError):
            options = []
        if "answer" not in body:
            conn.close()
            raise HTTPException(400, "answer required when question_id is provided")
        correct = _hebrew_quiz_answer_matches(
            body.get("answer"), item[2], item[0], options, None
        )
    elif "correct" in body:
        conn.close()
        raise HTTPException(
            400,
            "question_id and answer are required; client correctness is not accepted",
        )
    else:
        conn.close()
        raise HTTPException(400, "correct or question_id and answer required")

    # Track C2: immutable evidence lands before derived state mutates; both
    # share this transaction, so no progress delta exists without its event.
    _record_attempt_event(conn, user_id, node_id, question_id,
                          body.get("answer"), correct)

    row = conn.execute(
        "SELECT mastery, attempts, correct FROM hebrew_progress WHERE user_id=? AND node_id=?",
        (user_id, node_id)).fetchone()
    if row:
        attempts = row[1] + 1
        correct_count = row[2] + (1 if correct else 0)
        mastery = min(1.0, correct_count / max(attempts, 1) * (1 - 1 / (attempts + 2)))
        conn.execute(
            "UPDATE hebrew_progress SET mastery=?, attempts=?, correct=?, last_practiced=datetime('now') WHERE user_id=? AND node_id=?",
            (round(mastery, 3), attempts, correct_count, user_id, node_id))
    else:
        attempts = 1
        correct_count = 1 if correct else 0
        mastery = 0.8 if correct else 0.0
        conn.execute(
            "INSERT INTO hebrew_progress (user_id, node_id, mastery, attempts, correct, last_practiced) VALUES (?,?,?,?,?, datetime('now'))",
            (user_id, node_id, round(mastery, 3), attempts, correct_count))
    conn.commit()

    # ── Feed the FSRS scheduler from the main lesson/quiz loop ──
    # Math Academy Way: lesson practice and quizzes are themselves retrieval
    # practice, so every graded answer should schedule a spaced review. The
    # review queue reads hebrew_review_state; previously only the AnkiReview
    # dropdown wrote it, leaving the main learning loop decoupled from SRS.
    try:
        ensure_hebrew_schema_once()
        retention = read_hebrew_prefs(conn, user_id).get("desired_retention", DEFAULT_DESIRED_RETENTION)
        rating = 3 if correct else 1  # correct → Good, incorrect → Again
        state = conn.execute(
            "SELECT stability,difficulty,reps,lapses,last_review,stability_fast FROM hebrew_review_state WHERE user_id=? AND node_id=?",
            (user_id, node_id)).fetchone()
        if state:
            s_fast = state[5] if len(state) > 5 and state[5] else None
            new_s, new_d, interval, new_sf = fsrs_schedule(max(state[0], 0.25), state[1], rating,
                                                           days_since(state[4]), retention, s_fast)
            reps = state[2] + 1
            lapses = state[3] + (1 if rating == 1 else 0)
        else:
            new_s, new_d, interval, new_sf = _new_card_schedule(rating, retention)
            reps, lapses = 1, (1 if rating == 1 else 0)
        _reviewed = datetime.datetime.now()
        _due = _reviewed + datetime.timedelta(days=max(1, round(interval)))
        conn.execute("""
            INSERT INTO hebrew_review_state
                (user_id,node_id,card_mode,stability,difficulty,due,last_review,last_rating,reps,lapses,learn_step,stability_fast)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(user_id,node_id,card_mode) DO UPDATE SET
                stability=excluded.stability,difficulty=excluded.difficulty,due=excluded.due,
                last_review=excluded.last_review,last_rating=excluded.last_rating,
                reps=excluded.reps,lapses=excluded.lapses,
                stability_fast=excluded.stability_fast
        """, (user_id, node_id, "", new_s, new_d,
              _due.strftime("%Y-%m-%d %H:%M:%S"), _reviewed.strftime("%Y-%m-%d %H:%M:%S"),
              rating, reps, lapses, 0, new_sf))
        # Same fitting substrate as direct reviews (lesson answers are real
        # recalls; placement seeds stay excluded).
        _dt = days_since(state[4]) if state else None
        _r = (fsrs_retrievability(max(state[0], 0.25), _dt or 0.0,
                                  state[5] if state and len(state) > 5 else None,
                                  state[1])
              if state and _dt is not None else None)
        _record_review_history(conn, user_id, node_id, "", rating, _dt,
                               state[0] if state else None, new_s,
                               state[5] if state and len(state) > 5 else None, new_sf,
                               state[1] if state else None, new_d,
                               _r, float(max(1, round(interval))),
                               _due.strftime("%Y-%m-%d %H:%M:%S"), retention,
                               _reviewed.strftime("%Y-%m-%d %H:%M:%S"))
        conn.commit()
    except Exception:
        log.warning("silent_exception", exc_info=True)
        pass

    # Phase 4.1: If this is a verb lesson that just reached mastery, auto-queue verb drill items
    if mastery >= 0.3 and correct:
        cat = conn.execute("SELECT category FROM hebrew_nodes WHERE id=?", (node_id,)).fetchone()
        if cat and cat[0] == 'verb':
            try:
                # Direct builder call on the same connection — previously a
                # self-HTTP GET to /verb-drill (localhost round-trip + 5s
                # timeout inside the write path). Same drills, no network.
                vcat = node_id.split('_')[0] if '_' in node_id else node_id
                vdrills = _build_verb_drills(_query_verb_lessons(conn, vcat))
                random.shuffle(vdrills)
                for drill in vdrills[:3]:
                    # Log a progress entry for each drill (as a 'seen' marker)
                    drill_nid = drill.get("node_id", f"{node_id}_drill")
                    conn.execute(
                        "INSERT OR IGNORE INTO hebrew_progress (user_id, node_id, mastery, attempts, correct, last_practiced) VALUES (?,?,0.1,1,1,datetime('now'))",
                        (user_id, f"{drill_nid}_drill"))
            except Exception:
                pass  # silent — verb drill auto-queue is optional

    conn.close()
    return {"ok": True, "data": {"node_id": node_id, "mastery": round(mastery, 3),
                                  "attempts": attempts, "correct": correct_count,
                                  "is_correct": bool(correct),
                                  # Corrective feedback (returned only AFTER grading,
                                  # so it can never leak into a production question).
                                  "correct_answer": item[2] if item else "",
                                  "explanation": (item[3] or "") if item else ""}}


@router.get("/api/v1/hebrew/practice/{node_id}")
def get_hebrew_practice(node_id: str):
    if not MEM_DB.exists():
        return {"ok": True, "data": {"items": [], "total": 0}}
    conn = sqlite3.connect(str(MEM_DB))
    conn.row_factory = sqlite3.Row
    items = conn.execute(
        "SELECT * FROM hebrew_practice_items WHERE node_id=? ORDER BY RANDOM()", (node_id,)).fetchall()
    # Hebrew stimulus for the node — used for word-audio playback on practice cards
    node_hebrew = conn.execute("SELECT id FROM hebrew_nodes WHERE id=?", (node_id,)).fetchone()
    lesson = conn.execute("SELECT content_json FROM hebrew_lessons WHERE node_id=?", (node_id,)).fetchone()
    heb_word = ""
    if lesson:
        try:
            c = json.loads(lesson["content_json"])
            heb_word = _hebrew_headword(c.get("hebrew") or c.get("glyph") or "")
        except (TypeError, json.JSONDecodeError):
            heb_word = ""
    result = []
    ctx_cache: dict = {}
    for item in items:
        try:
            item_options = json.loads(item['options_json']) if item['options_json'] else []
        except (TypeError, json.JSONDecodeError):
            item_options = []
        blob = (item['question_text'] or '') + ' ' + ' '.join(
            str(o) for o in (item_options if isinstance(item_options, list) else []))
        hebrew_context = ""
        if not _is_hebrew_script(blob) and not _is_hebrew_script(item['correct_answer']):
            if node_id == "transliteration_guide":
                hebrew_context = _transliteration_cited_hebrew(item['question_text'], blob)
            elif node_id.startswith("read_"):
                hebrew_context = _reading_verse_context(conn, node_id, item['question_text'])
            else:
                hebrew_context = _node_hebrew_context(conn, node_id, ctx_cache)
        result.append({
            "id": item['id'], "question_type": item['question_type'],
            "question_text": item['question_text'], "options_json": _public_options_json(item['options_json']),
            "explanation": item['explanation'] or '',
            "difficulty": item['difficulty'],
            "hebrew_context": hebrew_context,
            "answer_mode": ANSWER_MODE_CHOICE_INDEX
            if item['question_type'] in HEBREW_CHOICE_TYPES and item_options
            else ANSWER_MODE_FREE_TEXT,
            # Pre-built word audio URL (nil if none available) so the frontend
            # doesn't need to look it up per word.
            "audio_url": f"/api/v1/hebrew/audio/{urllib.parse.quote(heb_word)}" if heb_word else None,
            "hebrew_word": heb_word or None,
        })
    random.shuffle(result)
    conn.close()
    return {"ok": True, "data": {"items": result, "total": len(result)}}


def _practice_to_quiz_question(item, node, conn=None, ctx_cache=None):
    """Convert a hebrew_practice_items row to the /hebrew/quiz question shape."""
    try:
        opts = _public_options(json.loads(item["options_json"]) if item["options_json"] else [])
    except (TypeError, json.JSONDecodeError):
        opts = []
    q = {
        "node_id": node["id"],
        "question_id": item["id"],
        "type": item["question_type"],
        "question": item["question_text"],
        "options": opts,
        "answer_mode": ANSWER_MODE_CHOICE_INDEX
        if item["question_type"] in HEBREW_CHOICE_TYPES and opts
        else ANSWER_MODE_FREE_TEXT,
        "category": node["category"],
        "difficulty": item["difficulty"] or 0.5,
        "node_title": node["title"],
        "hebrew_context": "",
    }
    if item["question_type"] == "dictation":
        # Verse dictation (gloss-cued, question carries the verse ref):
        # the player gets full-verse audio, not the isolated word.
        # Word dictation keeps the node-id URL (surface never leaks).
        # (item is a sqlite3.Row here, so index access, not .get().)
        import re as _re
        try:
            qtext = item["question_text"] or ""
        except (IndexError, KeyError, TypeError):
            qtext = item.get("question_text", "") if hasattr(item, "get") else ""
        m = _re.match(r"[^\(]*\(([a-z0-9]+\.\d+\.\d+)\)", qtext or "")
        if m:
            q["audio_url"] = f"/api/v1/audio/play/{m.group(1)}"
        else:
            q["audio_url"] = f"/api/v1/audio/word/{node['id']}"
    if conn is not None and not _is_hebrew_script(
            (q.get("question") or "") + " " + " ".join(q.get("options") or [])) \
            and not _is_hebrew_script(item["correct_answer"]):
        try:
            if node["id"] == "transliteration_guide":
                q["hebrew_context"] = _transliteration_cited_hebrew(
                    q.get("question") or "", " ".join(q.get("options") or []))
            elif node["id"].startswith("read_"):
                q["hebrew_context"] = _reading_verse_context(conn, node["id"], q.get("question") or "")
            else:
                q["hebrew_context"] = _node_hebrew_context(conn, node["id"], ctx_cache)
        except (IndexError, KeyError, TypeError):
            pass
    return q


# Answer types that make sense as multiple choice (recognition/identification).
MC_ANSWERABLE_TYPES = frozenset({
    "multiple_choice", "letter_name", "letter_recognition", "classification",
    "transliteration", "recall", "contrast",
    # C2/C3/R2/R3: cloze (incl. sentence-context), typing, parse, and
    # dictation convert to 5-option MC in 'mc' lesson quizzes via the
    # sibling distractor pool (same-script filter keeps Hebrew and Latin
    # answers apart; verb-parse distractors are sibling nodes' parses —
    # genuinely discriminating). Dictation keeps its audio_url through the
    # conversion, so mc mode is hear-and-pick (easier rung, same item).
    # discourse_function / syntax_parse are choice-format analytic items —
    # they convert exactly like classification (options ship as-is).
    # Unconvertible items (<5 distinct distractors) are dropped, never
    # shipped degenerate — the _to_mc_question None contract.
    "cloze", "typing", "parse", "dictation",
    "discourse_function", "syntax_parse",
})

# Five options as the default (was four): one more distractor is a cheap
# difficulty increase that curbs guessing.
MC_OPTION_COUNT = 5


def _distractor_pool(conn, node_id, correct, limit=12, want_hebrew=None):
    """Plausible wrong answers: correct answers of sibling nodes in the same
    category (letters vs letters, glosses vs glosses). Realistic distractors
    make the choice informative instead of obviously wrong.

    The script filter runs BEFORE the shuffle+truncate so convertibility is
    a stable property of the bank (enough same-script distractors exist or
    not), not a per-process coin flip that flaps the deploy gate."""
    row = conn.execute("SELECT category FROM hebrew_nodes WHERE id=?", (node_id,)).fetchone()
    if not row:
        return []
    rows = conn.execute("""
        SELECT DISTINCT p.correct_answer
        FROM hebrew_practice_items p
        JOIN hebrew_nodes n ON n.id = p.node_id
        WHERE n.category = ? AND p.node_id <> ? AND p.correct_answer IS NOT NULL AND p.correct_answer <> ''
    """, (row[0], node_id)).fetchall()
    pool = [r[0] for r in rows
            if r[0] and r[0] != correct
            and (want_hebrew is None or _is_hebrew_script(r[0]) == want_hebrew)]
    random.shuffle(pool)
    return pool[:limit]


def _is_hebrew_script(s):
    """True when the answer is Hebrew-script (glyph options stay glyph-only)."""
    return bool(s) and bool(re.search(r"[\u0590-\u05FF]", str(s)))


def _hebrew_headword(value):
    """Lesson headword, but only when it is real Hebrew script.

    Several lessons store ASCII catalog keys in `glyph` ('qal_pf',
    'prep_ind', 'final', 'CV', ...). Surfacing those as `hebrew` puts fake
    Hebrew on cards and audio lookups, so they are filtered to "".
    """
    return value if _is_hebrew_script(value) else ""


_HEBREW_RUN_RE = re.compile(r"[\u0590-\u05FF][\u0590-\u05FF \u200d\u200c/\-]{0,80}")


def _first_hebrew_run(text, limit=120):
    """First meaningful Hebrew-script run in free text (a lesson's own example).

    Skips lone marks and single-letter fragments ('ה־' from '(has ה־)') in
    favour of the first run with a real Hebrew letter in it.
    """
    if not text:
        return ""
    for m in _HEBREW_RUN_RE.finditer(text):
        run = m.group(0).strip()
        # A run ending in maqaf/slash is a severed prefix ('ה־' from
        # '(has ה־)') — not a usable example. Suffix fragments ('־ִים')
        # and whole words are fine.
        if (len(run) >= 2 and re.search(r"[\u05D0-\u05EA]", run)
                and run[-1] not in "\u05BE/-"):
            return run[:limit]
    return ""


_READ_NODE_RE = re.compile(r"^read_([a-z0-9]+?)(\d+)$")
_BOOK_ALIASES = {
    "genesis": "gen", "gen": "gen", "exodus": "exo", "exo": "exo",
    "leviticus": "lev", "lev": "lev", "numbers": "num", "num": "num",
    "deuteronomy": "deu", "deut": "deu", "joshua": "josh", "josh": "josh",
    "judges": "judg", "judg": "judg", "ruth": "ruth",
    "samuel": None, "kings": None, "chronicles": None,
    "ezra": "ezra", "nehemiah": "neh", "neh": "neh",
    "esther": "esth", "job": "job", "psalm": "psa", "psalms": "psa",
    "psa": "psa", "proverbs": "prov", "prov": "prov",
    "ecclesiastes": "eccl", "eccl": "eccl", "song": "song",
    "isaiah": "isa", "isa": "isa", "jeremiah": "jer", "jer": "jer",
    "lamentations": "lam", "ezekiel": "ezek", "ezek": "ezek",
    "daniel": "dan", "dan": "dan", "hosea": "hos", "hos": "hos",
    "joel": "joel", "amos": "amos", "obadiah": "obad",
    "jonah": "jonah", "micah": "micah", "nahum": "nahum",
    "habakkuk": "hab", "hab": "hab", "zephaniah": "zeph",
    "haggai": "hag", "hag": "hag", "zechariah": "zech",
    "malachi": "mal",
}

# The transliteration scheme lesson cites Latin forms of two paradigm words;
# pairing each with its Hebrew lets the card show both sides of the scheme.
_CITED_LATIN_HEBREW = {
    "katav": "כָּתַב",
    "breshit": "בְּרֵאשִׁית", "bereshit": "בְּרֵאשִׁית",
}

# Letter names → the letter itself. Only used for transliteration_scheme
# questions that discuss letters by name: showing כ ק alongside
# "kaf (k) vs qof (q)" illustrates without picking the right pair.
_LETTER_NAMES = {
    "aleph": "א", "bet": "ב", "vet": "ב", "gimel": "ג",
    "dalet": "ד", "he": "ה", "vav": "ו", "zayin": "ז",
    "het": "ח", "tet": "ט", "yod": "י", "kaf": "כ",
    "lamed": "ל", "mem": "מ", "nun": "נ", "samekh": "ס",
    "ayin": "ע", "pe": "פ", "tsade": "צ", "qof": "ק",
    "resh": "ר", "shin": "שׁ", "sin": "שׂ", "tav": "ת",
}


def _fold_latin(text):
    folded = unicodedata.normalize("NFKD", text or "").encode("ascii", "ignore").decode()
    return folded.lower().replace("\u02bc", "'").replace("\u2019", "'")


def _fold_hebrew(text):
    return re.sub(r"[\u0591-\u05AF]", "", unicodedata.normalize("NFC", text or ""))


def _resolve_book(word, node_book):
    word = (word or "").lower()
    if word in ("samuel", "kings", "chronicles"):
        return node_book if node_book in ("1sam", "2sam", "1kgs", "2kgs", "1chr", "2chr") else ""
    return _BOOK_ALIASES.get(word, "")


def _reading_verse_context(conn, node_id, question):
    """Hebrew verse context for reading-comprehension questions.

    Explicit verse refs resolve to that verse; 'match this English word'
    cards resolve the cited word through the lexicon and ground it in the
    passage (the candidate must actually occur there); everything else gets
    the passage's first verse as orientation. Never leaks: reading answers
    are English (counts, refs, True/False, English words).
    """
    try:
        m = _READ_NODE_RE.match(node_id or "")
        if not m:
            return ""
        book, ch = m.group(1), int(m.group(2))
        # Lesson node ids predate the verse id scheme in two books.
        book = {"deut": "deu", "zec": "zech"}.get(book, book)
        sconn = get_db()
        try:
            return _reading_verse_context_inner(sconn, book, ch, question or "")
        finally:
            sconn.close()
    except Exception:
        return ""


def _reading_verse_context_inner(sconn, book, ch, question):
    def verse_hebrew(vid):
        try:
            row = sconn.execute("SELECT text_hebrew FROM verses WHERE id=?", (vid,)).fetchone()
            return _first_hebrew_run(row[0] if row else "")
        except Exception:
            return ""

    # 1. Explicit refs: dotted, 'Book ch:v', or bare 'ch:v'.
    m = re.search(r"\b([a-z0-9]+)\.(\d+)\.(\d+)\b", question, re.IGNORECASE)
    if m and (m.group(1).lower() == book or _resolve_book(m.group(1), book) == book):
        hit = verse_hebrew(f"{book}.{m.group(2)}.{m.group(3)}")
        if hit:
            return hit
    m = re.search(r"\b([A-Za-z]+)\s+(\d+)\s*:\s*(\d+)\b", question)
    if m:
        resolved = _resolve_book(m.group(1), book)
        if resolved:
            hit = verse_hebrew(f"{resolved}.{int(m.group(2))}.{int(m.group(3))}")
            if hit:
                return hit
    m = re.search(r"(?<![\d.])(\d+)\s*:\s*(\d+)(?![\d.])", question)
    if m and int(m.group(1)) == ch:
        hit = verse_hebrew(f"{book}.{ch}.{int(m.group(2))}")
        if hit:
            return hit
    # 2. 'match this English word you'll see: X' — lexicon gloss grounded
    # in the passage chapter (the candidate must occur in the text).
    m = re.search(r"you'll see:\s*'([^']+)'", question, re.IGNORECASE)
    if m:
        word = m.group(1).strip().lower()
        try:
            cands = sconn.execute("""
                SELECT l.hebrew FROM lemma_gloss g JOIN lexicon l ON l.lemma = g.lemma
                WHERE lower(g.english_gloss) = lower(?)
                   OR lower(g.english_gloss) LIKE lower(?)
                ORDER BY (lower(g.english_gloss) = lower(?)) DESC, g.frequency DESC
                LIMIT 8
            """, (word, f"%{word}%", word)).fetchall()
            chapter_texts = sconn.execute(
                "SELECT text_hebrew FROM verses WHERE book_id=? AND chapter=? ORDER BY verse",
                (book, ch)).fetchall()
            folded_verses = [(_fold_hebrew(v[0]), v[0]) for v in chapter_texts if v and v[0]]
            for (heb,) in cands:
                if not heb:
                    continue
                folded = _fold_hebrew(heb)
                if folded and any(folded in fv for fv, _ in folded_verses):
                    return _first_hebrew_run(heb)
        except Exception:
            pass
    # 3. Passage orientation: its first verse.
    try:
        row = sconn.execute(
            "SELECT text_hebrew FROM verses WHERE book_id=? AND chapter=? ORDER BY verse LIMIT 1",
            (book, ch)).fetchone()
        if row and row[0]:
            return _first_hebrew_run(row[0])
    except Exception:
        pass
    return ""


def _transliteration_cited_hebrew(question, options_text=""):
    folded = _fold_latin(f"{question or ''} {options_text or ''}")
    for latin, hebrew in _CITED_LATIN_HEBREW.items():
        if latin in folded:
            return hebrew
    # kātav is the lesson's canonical illustration of the macron rule, so
    # macron/length questions get the paradigm word itself.
    if "macron" in folded or ("long" in folded and "vowel" in folded):
        return "כָּתַב"
    seen = []
    for name, letter in _LETTER_NAMES.items():
        if re.search(rf"\b{name}\b", folded) and letter not in seen:
            seen.append(letter)
            if len(seen) >= 4:
                break
    return " ".join(seen)


def _node_hebrew_context(conn, node_id, _cache=None):
    """A lesson's own Hebrew example for questions that carry none.

    Callers attach it only when the question, options, AND correct answer
    are all Hebrew-free (English concept checks), so it can never leak an
    answer — it is context, like the verse witnesses lessons already show.
    """
    if _cache is not None and node_id in _cache:
        return _cache[node_id]
    ctx = ""
    try:
        lesson = conn.execute(
            "SELECT content_json FROM hebrew_lessons WHERE node_id=?", (node_id,)).fetchone()
        if lesson:
            try:
                content = json.loads(lesson["content_json"]) or {}
            except (TypeError, json.JSONDecodeError):
                content = {}
            expl = content.get("explanation") or ""
            ctx = _first_hebrew_run(expl)
            if not ctx:
                extras = list(content.get("key_points") or [])
                worked = content.get("worked_examples") or []
                if isinstance(worked, list):
                    extras.extend(json.dumps(w, ensure_ascii=False) for w in worked)
                ctx = _first_hebrew_run("\n".join(str(e) for e in extras))
        if not ctx:
            att = conn.execute(
                "SELECT verse_id FROM hebrew_attestations WHERE node_id=? "
                "ORDER BY attestation_type, id LIMIT 1", (node_id,)).fetchone()
            if att:
                sconn = get_db()
                try:
                    v = sconn.execute("SELECT text_hebrew FROM verses WHERE id=?",
                                      (att["verse_id"],)).fetchone()
                    if v and v[0]:
                        ctx = _first_hebrew_run(v[0])
                finally:
                    sconn.close()
    except Exception:
        ctx = ""
    if _cache is not None:
        _cache[node_id] = ctx
    return ctx


def _to_mc_question(conn, q, node, n_options=MC_OPTION_COUNT):
    """Rewrite a question as N-option multiple choice. Returns None when there
    aren't enough distinct distractors, so the caller can drop it rather than
    ship a degenerate 2-option question. Distractors are filtered to the
    correct answer's script — Hebrew and transliteration never mix."""
    correct = q.pop("_correct", None)
    if correct is None or correct == "":
        return None
    want_hebrew = _is_hebrew_script(correct)
    opts = [o for o in (q.get("options") or []) if o and o != correct
            and _is_hebrew_script(o) == want_hebrew]
    if correct not in opts:
        opts.insert(0, correct)
    for d in _distractor_pool(conn, node["id"], correct, n_options * 3, want_hebrew):
        if len(opts) >= n_options:
            break
        if d and d not in opts and _is_hebrew_script(d) == want_hebrew:
            opts.append(d)
    if len(opts) < n_options:
        return None
    random.shuffle(opts)
    q["options"] = opts
    q["answer_mode"] = ANSWER_MODE_CHOICE_INDEX
    return q


def _to_mental_question(q):
    """Mental-recall form: no options. The learner thinks the answer, reveals,
    then self-assesses. The answer travels with the question because the client
    is the grader in this mode (self-check), not the server."""
    correct = q.pop("_correct", None)
    q["options"] = []
    q["answer_mode"] = ANSWER_MODE_FREE_TEXT
    q["answer"] = correct or ""
    return q


def _type_weakness(conn, user_id, node_ids):
    """Per-(node, question_type) accuracy from recent attempt events.

    The adaptive signal behind quiz selection: returns {(node_id, qtype):
    accuracy 0..1}. Absent = unseen (treat as highest priority). Empty dict
    when the table is missing or the learner has no history — callers fall
    back to difficulty order, never crash.
    """
    if not node_ids:
        return {}
    try:
        qmarks = ",".join("?" for _ in node_ids)
        rows = conn.execute(f"""
            SELECT e.node_id, pi.question_type,
                   SUM(e.correct) AS c, COUNT(*) AS n
            FROM (SELECT node_id, question_id, correct
                  FROM hebrew_attempt_events
                  WHERE user_id = ? ORDER BY id DESC LIMIT 2000) e
            JOIN hebrew_practice_items pi ON pi.id = e.question_id
            WHERE e.node_id IN ({qmarks})
            GROUP BY e.node_id, pi.question_type
        """, (user_id, *node_ids)).fetchall()
        return {(r["node_id"], r["question_type"]): (r["c"] / r["n"] if r["n"] else 1.0)
                for r in rows}
    except Exception:
        log.warning("silent_exception", exc_info=True)
        return {}

@router.get("/api/v1/hebrew/lesson/{node_id}/quiz")
def get_hebrew_lesson_quiz(node_id: str, count: int = 8, user_id: str = "default", mode: str = "mc"):
    """Per-lesson quiz: this lesson's practice items interleaved by difficulty,
    plus up to 2 confusable distractor items for discrimination practice.

    Returns questions in the same shape as /api/v1/hebrew/quiz so the quiz UI
    renders them identically. Every answer is posted to /hebrew/progress (which
    feeds the FSRS review state), so the quiz is retrieval practice, not just a
    test — per the Math Academy Way: quizzes are themselves review.
    """
    if not MEM_DB.exists():
        return {"ok": True, "data": {"questions": [], "node_id": node_id, "total": 0}}
    conn = sqlite3.connect(str(MEM_DB))
    conn.row_factory = sqlite3.Row
    node = conn.execute("SELECT id, title, category FROM hebrew_nodes WHERE id=?", (node_id,)).fetchone()
    if not node:
        conn.close()
        raise HTTPException(404, f"Lesson not found: {node_id}")

    questions = []
    items = conn.execute("""
        SELECT id, question_type, question_text, options_json, correct_answer, difficulty
        FROM hebrew_practice_items
        WHERE node_id=?
        ORDER BY id
    """, (node_id,)).fetchall()
    # One question per (answer, retrieval mode): a node must never quiz the
    # same answer twice IN THE SAME WAY (letter nodes historically seeded
    # 4+ same-answer variants). But a typed 'את', a heard 'את', and a
    # multiple-choice 'את' test different traces (generation vs recognition)
    # — deduping across modes silently deleted every production card from
    # every lesson quiz, leaving lessons recognition-only by construction.
    # Recognition keeps the easiest per answer (H→EN + EN→HE pairs survive).
    # Production ROTATES per day (stable within the day, different retrieval
    # cues across days — spaced variety without same-answer bloat in one
    # session).
    import hashlib as _hl
    _day = datetime.datetime.now().date().isoformat()
    seen_recognize = set()
    prod_buckets: dict = {}
    _ctx_cache: dict = {}
    for item in sorted(items, key=lambda r: (r["difficulty"] or 0.5, r["id"])):
        ca = (item["correct_answer"] or "").strip()
        if (item["question_type"] or "") in PRODUCTION_QUESTION_TYPES:
            prod_buckets.setdefault(ca or f"#{item['id']}", []).append(item)
            continue
        if ca and ca in seen_recognize:
            continue
        if ca:
            seen_recognize.add(ca)
        q = _practice_to_quiz_question(item, node, conn, _ctx_cache)
        q["_correct"] = item["correct_answer"]
        questions.append(q)
    for ca, bucket in prod_buckets.items():
        pick = bucket[int(_hl.sha256(f"{_day}:{node_id}:{ca}".encode()).hexdigest(), 16) % len(bucket)]
        q = _practice_to_quiz_question(pick, node, conn, _ctx_cache)
        q["_correct"] = pick["correct_answer"]
        questions.append(q)

    # Confusable distractors: pull 1 item from each node confused with this one,
    # so the quiz trains discrimination, not just recall (non-interference practice).
    try:
        conf_rows = conn.execute("""
            SELECT node_a, node_b FROM hebrew_confusability
            WHERE node_a=? OR node_b=?
        """, (node_id, node_id)).fetchall()
        distractor_ids = []
        for r in conf_rows:
            other = r["node_b"] if r["node_a"] == node_id else r["node_a"]
            if other not in distractor_ids:
                distractor_ids.append(other)
        for other_id in distractor_ids[:2]:
            other_node = conn.execute("SELECT id,title,category FROM hebrew_nodes WHERE id=?",
                                      (other_id,)).fetchone()
            if not other_node:
                continue
            ditem = conn.execute("""
                SELECT id, question_type, question_text, options_json, correct_answer, difficulty
                FROM hebrew_practice_items
                WHERE node_id=? AND question_type IN ('multiple_choice','cloze','transliteration')
                ORDER BY difficulty LIMIT 1
            """, (other_id,)).fetchone()
            if ditem:
                q = _practice_to_quiz_question(ditem, other_node, conn, _ctx_cache)
                q["_correct"] = ditem["correct_answer"]
                q["is_distractor"] = True
                questions.append(q)
    except Exception:
        log.warning("silent_exception", exc_info=True)
        pass

    # Micro-scaffolding order: recognition (MC) first, production (typing) last.
    # Distractors go last so the learner's own skill is assessed first.
    # Within a scaffold group the algorithm orders by type weakness — unseen
    # types first (exposure), then lowest accuracy from attempt history.
    order = {"multiple_choice": 0, "true_false": 0, "letter_recognition": 0, "classification": 0,
             "transliteration": 1, "contrast": 1, "cloze": 2, "recall": 2,
             "letter_name": 2, "parse": 2, "dictation": 2, "typing": 3,
             "discourse_function": 2, "syntax_parse": 2}
    _weak = _type_weakness(conn, user_id, [node_id])
    _wkey = lambda q: -1.0 if (node_id, q["type"]) not in _weak else _weak[(node_id, q["type"])]
    questions.sort(key=lambda q: (q.get("is_distractor", False), order.get(q["type"], 2), _wkey(q), q["difficulty"]))

    # Guarantee bidirectional production practice. A session that is all
    # multiple-choice trains option-elimination (recognition), not recall —
    # reserve at least 40% of the slots for types the learner must produce
    # (R5: the review doc's gap #1, enforced not hoped-for).
    PRODUCTION_TYPES = set(PRODUCTION_QUESTION_TYPES) | {"contrast"}
    want = max(1, math.ceil(count * 0.4))
    own = [q for q in questions if not q.get("is_distractor")]
    distractors = [q for q in questions if q.get("is_distractor")]
    if sum(1 for q in own[:count] if q["type"] in PRODUCTION_TYPES) < want:
        produced = [q for q in own if q["type"] in PRODUCTION_TYPES]
        recognised = [q for q in own if q["type"] not in PRODUCTION_TYPES]
        # keep the scaffolding order: the first `want` items come from the
        # production pool, the rest from recognition, then fill from whatever's left
        reserve = produced[:want]
        reserve_ids = {q["question_id"] for q in reserve}
        fill = [q for q in (recognised + produced) if q["question_id"] not in reserve_ids]
        selected = (fill[:max(0, count - len(reserve))] + reserve + distractors)[:count]
        selected.sort(key=lambda q: (q.get("is_distractor", False), order.get(q["type"], 2), _wkey(q), q["difficulty"]))
    else:
        selected = questions[:count]
    # Mode transform. 'mc' = easier (N-option multiple choice, server-graded);
    # 'mental' = recall in your head, then reveal and self-assess.
    if mode == "mental":
        selected = [_to_mental_question(q) for q in selected]
    else:
        mc = []
        for q in selected:
            if q.get("is_distractor"):
                # confusable items already carry options; pad them too
                converted = _to_mc_question(conn, q, node)
            elif q["type"] == "true_false":
                # Judgment stays binary: padding True/False to 5 options
                # would make a nonsense question. Already carries exactly
                # ["True", "False"] with CHOICE_INDEX grading.
                converted = q
            elif q["type"] in MC_ANSWERABLE_TYPES:
                converted = _to_mc_question(conn, q, node)
            else:
                converted = None
            if converted is not None:
                mc.append(converted)
        selected = mc[:count]
    # Structural guarantee: a lesson quiz never goes out recognition-only
    # when production items exist (the student-eye regression). Conversion
    # can drop a pick (too few same-script distractors); fall back to one
    # production item as typed free-text rather than shipping zero production.
    if selected and not any(q.get("type") in PRODUCTION_TYPES for q in selected):
        for q in questions:
            if q.get("type") in PRODUCTION_TYPES and q.get("question_id") not in \
                    {x.get("question_id") for x in selected}:
                fq = dict(q)
                fq.pop("_correct", None)
                fq["options"] = []
                fq["answer_mode"] = ANSWER_MODE_FREE_TEXT
                selected = (selected + [fq])[:count + 1]
                break
    # Never leak the internal answer key to the client.
    for q in selected:
        q.pop("_correct", None)

    conn.close()

    _prod_n = sum(1 for q in selected if q["type"] in PRODUCTION_TYPES)
    return {"ok": True, "data": {
        "questions": selected,
        "node_id": node_id,
        "node_title": node["title"],
        "category": node["category"],
        "total": len(questions),
        "mix": {"production": _prod_n, "total": len(selected),
                 "rate": round(_prod_n / len(selected), 2) if selected else 0.0},
    }}


@router.get("/api/v1/hebrew/next-lesson")
def get_hebrew_next_lesson(user_id: str = "default", session_token: str = "",
                           authorization: str = Header("")):
    """Next-lesson quiz: one card's worth of new material, then 2 questions.

    Picks the lowest-level node the learner hasn't mastered (mastery < 0.8
    or never practiced). Returns the card (title/category/description) plus
    exactly 2 multiple-choice questions with DIFFERENT answers in DIFFERENT
    scripts where the node allows it — HE→EN plus EN→HE. Grammar nodes get
    two different items (rule vs example) instead. Options are always
    single-script (Hebrew and transliteration never mix).
    """
    user_id = _resolve_hebrew_read_user(user_id, session_token, authorization)
    if not MEM_DB.exists():
        return {"ok": True, "data": {"card": None, "questions": []}}
    conn = sqlite3.connect(str(MEM_DB))
    conn.row_factory = sqlite3.Row
    node = conn.execute("""
        SELECT n.id, n.title, n.level, n.category, n.description,
               p.mastery
        FROM hebrew_nodes n
        LEFT JOIN hebrew_progress p
          ON p.node_id = n.id AND p.user_id = ?
        WHERE (p.mastery IS NULL OR p.mastery < 0.8)
          AND (
              SELECT COUNT(DISTINCT trim(i.correct_answer))
              FROM hebrew_practice_items i WHERE i.node_id = n.id
                AND trim(i.correct_answer) != ''
          ) >= 2
        ORDER BY n.level ASC, p.mastery ASC NULLS FIRST, n.id ASC
        LIMIT 1
    """, (user_id,)).fetchone()
    if not node:
        conn.close()
        return {"ok": True, "data": {"card": None, "questions": []}}
    node = dict(node)
    items = conn.execute("""
        SELECT id, question_type, question_text, options_json, correct_answer, difficulty
        FROM hebrew_practice_items
        WHERE node_id = ?
    """, (node["id"],)).fetchall()
    # Partition by answer script: one Hebrew-answered + one Latin-answered
    # question when possible (bidirectional by construction).
    heb_items, lat_items, other = [], [], []
    for it in items:
        ca = (it["correct_answer"] or "").strip()
        if not ca:
            continue
        (heb_items if _is_hebrew_script(ca) else lat_items).append(it)
    picks = []
    if heb_items and lat_items:
        picks = [sorted(heb_items, key=lambda r: r["difficulty"] or 0.5)[0],
                 sorted(lat_items, key=lambda r: r["difficulty"] or 0.5)[0]]
    else:
        # Grammar or single-script nodes: two items, different answers,
        # different types preferred.
        seen_answers, seen_types = set(), set()
        for it in sorted(items, key=lambda r: r["difficulty"] or 0.5):
            ca = (it["correct_answer"] or "").strip()
            if not ca or ca in seen_answers or it["question_type"] in seen_types:
                continue
            seen_answers.add(ca)
            seen_types.add(it["question_type"])
            picks.append(it)
            if len(picks) == 2:
                break
        if len(picks) < 2:
            for it in sorted(items, key=lambda r: r["difficulty"] or 0.5):
                ca = (it["correct_answer"] or "").strip()
                if ca and ca not in seen_answers:
                    picks.append(it)
                    break
    questions = []
    _ctx2: dict = {}
    for it in picks[:2]:
        q = _practice_to_quiz_question(it, node, conn, _ctx2)
        q["_correct"] = it["correct_answer"]
        converted = _to_mc_question(conn, q, node)
        if converted is not None:
            converted.pop("_correct", None)
            questions.append(converted)
    conn.close()
    return {"ok": True, "data": {
        "card": {"node_id": node["id"], "title": node["title"],
                 "category": node["category"], "description": node["description"] or ""},
        "questions": questions,
    }}


_ANKI_MANIFEST_CACHE: dict = {}
_ANKI_MANIFEST_MTIME: float = 0.0


def _load_anki_manifest() -> dict:
    """Cached manifest of Anki-imported word audio (headword -> [files])."""
    global _ANKI_MANIFEST_CACHE, _ANKI_MANIFEST_MTIME
    path = BASE_DIR / "data" / "audio" / "anki" / "manifest.json"
    try:
        mtime = path.stat().st_mtime
    except OSError:
        return {}
    if mtime != _ANKI_MANIFEST_MTIME:
        try:
            _ANKI_MANIFEST_CACHE = json.loads(path.read_text(encoding="utf-8"))
        except (json.JSONDecodeError, OSError):
            _ANKI_MANIFEST_CACHE = {}
        _ANKI_MANIFEST_MTIME = mtime
    return _ANKI_MANIFEST_CACHE


def _anki_fold(word: str) -> str:
    """Strip niqqud/cantillation and fold final letters for manifest matching."""
    w = re.sub(r"[\u0591-\u05C7]", "", unicodedata.normalize("NFC", word or "").strip())
    return (w.replace("ך", "כ").replace("ם", "מ").replace("ן", "נ")
             .replace("ף", "פ").replace("ץ", "צ"))


def _match_anki_audio(word_clean: str) -> str:
    """Find an Anki clip for a word: exact headword, else folded match."""
    manifest = _load_anki_manifest()
    if not manifest:
        return ""
    key = unicodedata.normalize("NFC", word_clean)
    if manifest.get(key):
        return manifest[key][0]
    folded = _anki_fold(word_clean)
    for headword, files in manifest.items():
        if files and _anki_fold(headword) == folded:
            return files[0]
    return ""


_ANKI_PACK_CACHE: dict = {}
_ANKI_PACK_MTIME: float = 0.0


def _load_anki_pack() -> dict:
    """Cached pack entries {hebrew: {gloss, audio, images}} with stored filenames."""
    global _ANKI_PACK_CACHE, _ANKI_PACK_MTIME
    path = BASE_DIR / "data" / "audio" / "anki" / "pack.json"
    try:
        mtime = path.stat().st_mtime
    except OSError:
        return {}
    if mtime != _ANKI_PACK_MTIME:
        try:
            doc = json.loads(path.read_text(encoding="utf-8"))
            _ANKI_PACK_CACHE = {e["hebrew"]: e for e in doc.get("entries", [])
                                if e.get("hebrew")}
        except (json.JSONDecodeError, OSError, AttributeError):
            _ANKI_PACK_CACHE = {}
        _ANKI_PACK_MTIME = mtime
    return _ANKI_PACK_CACHE


def _match_anki_image(word_clean: str) -> str:
    """Find an Anki picture for a word: exact headword, else folded match."""
    pack = _load_anki_pack()
    if not pack:
        return ""
    key = unicodedata.normalize("NFC", word_clean)
    if pack.get(key, {}).get("images"):
        return pack[key]["images"][0]
    folded = _anki_fold(word_clean)
    for headword, entry in pack.items():
        if entry.get("images") and _anki_fold(headword) == folded:
            return entry["images"][0]
    return ""


def _lesson_headwords(content, title=""):
    """Real Hebrew headwords a lesson teaches, for audio lookup."""
    words = []
    if isinstance(content, dict):
        for key in ("hebrew", "glyph", "root"):
            value = content.get(key)
            if isinstance(value, str) and _is_hebrew_script(value):
                words.append(unicodedata.normalize("NFC", value.strip()))
        for key in ("verse_example",):
            value = content.get(key)
            if isinstance(value, str) and _is_hebrew_script(value):
                words.append(unicodedata.normalize("NFC", value.strip()))
    if isinstance(title, str):
        if "—" in title:
            head = re.sub(r"^Root\s+", "", title.split("—", 1)[0].strip(), flags=re.IGNORECASE)
            if _is_hebrew_script(head):
                words.append(unicodedata.normalize("NFC", head))
        for part in reversed(re.findall(r"\(([^)]+)\)", title)):
            if _is_hebrew_script(part):
                words.append(unicodedata.normalize("NFC", part.strip()))
    return list(dict.fromkeys(w for w in words if w))


_AUDIO_INDEX_CACHE = {"key": None, "exact": {}, "folded": {}}


def _hebrew_audio_fold(value):
    """Strip niqqud/cantillation, maqaf and final-letter differences."""
    text = re.sub(r"[\u0591-\u05C7]", "", unicodedata.normalize("NFC", str(value or "")))
    text = text.replace("/", "").replace("־", "").replace("-", "").strip()
    return (text.replace("ך", "כ").replace("ם", "מ").replace("ן", "נ")
                .replace("ף", "פ").replace("ץ", "צ"))


def _audio_headword_index():
    """Cached headword -> lesson nodes map (rebuilt when memorize.db changes)."""
    try:
        stamp = (str(MEM_DB), MEM_DB.stat().st_mtime_ns)
    except OSError:
        return {"exact": {}, "folded": {}}
    if _AUDIO_INDEX_CACHE["key"] == stamp:
        return _AUDIO_INDEX_CACHE
    exact, folded = {}, {}
    try:
        conn = sqlite3.connect(str(MEM_DB))
        conn.row_factory = sqlite3.Row
        rows = conn.execute("""
            SELECT n.id, n.title, n.category, l.content_json
            FROM hebrew_nodes n JOIN hebrew_lessons l ON l.node_id = n.id
            ORDER BY n.category, n.id
        """).fetchall()
        conn.close()
    except sqlite3.Error:
        rows = []
    for row in rows:
        try:
            content = json.loads(row["content_json"]) if row["content_json"] else {}
        except (TypeError, json.JSONDecodeError):
            content = {}
        for head in _lesson_headwords(content, row["title"]):
            entry = {"id": row["id"], "category": row["category"]}
            exact.setdefault(head, []).append(entry)
            folded.setdefault(_hebrew_audio_fold(head), []).append(entry)
    _AUDIO_INDEX_CACHE.update({"key": stamp, "exact": exact, "folded": folded})
    return _AUDIO_INDEX_CACHE


def _stored_audio_for_word(word_clean):
    """Resolve a pre-generated lesson/letter clip for a Hebrew headword."""
    key = unicodedata.normalize("NFC", (word_clean or "").strip())
    if not key:
        return None
    index = _audio_headword_index()
    candidates = index["exact"].get(key) or []
    folded = _hebrew_audio_fold(key)
    if (len(folded) == 1
            and not any(c["category"] in ("consonant", "vowel") for c in candidates)):
        # A bare consonant glyph (ב) is the letter sound even when the stored
        # glyph carries dagesh (בּ) and an unrelated prefix lesson shares the
        # bare form. Exact pointed glyphs (בּ, שׁ, שׂ) still win above.
        letter_candidates = [c for c in index["folded"].get(folded, [])
                             if c["category"] in ("consonant", "vowel")]
        if letter_candidates:
            candidates = letter_candidates[:1]
    if not candidates:
        folded_candidates = index["folded"].get(folded) or []
        # Unpointed homographs (שער gate / hair, שנים years / two) must not
        # borrow each other's clip; accept the folded route only when unique.
        unique = {(c["id"], c["category"]) for c in folded_candidates}
        if len(unique) == 1:
            candidates = folded_candidates[:1]
    for entry in candidates:
        words_file = BASE_DIR / "data" / "audio" / "words" / f"{entry['id']}.wav"
        letters_file = BASE_DIR / "data" / "audio" / "letters" / f"{entry['id']}.wav"
        if entry["category"] in ("consonant", "vowel") and letters_file.exists():
            return {"audio_url": f"/api/v1/audio/letter/{urllib.parse.quote(entry['id'])}",
                    "source": "letters", "word": word_clean, "start": 0, "end": 0}
        if words_file.exists():
            return {"audio_url": f"/api/v1/audio/word/{urllib.parse.quote(entry['id'])}",
                    "source": "words", "word": word_clean, "start": 0, "end": 0}
    return None


def _direct_audio_for_word(word_clean):
    """Generated file named exactly by the pointed Hebrew word/phrase."""
    if not word_clean or any(ch in word_clean for ch in "/\\"):
        return None
    for folder, route_kind, source in (("letters", "letter", "letters"), ("words", "word", "words")):
        direct = BASE_DIR / "data" / "audio" / folder / f"{word_clean}.wav"
        if direct.exists():
            return {"audio_url": f"/api/v1/audio/{route_kind}/{urllib.parse.quote(word_clean)}",
                    "word": word_clean, "source": source, "start": 0, "end": 0}
    return None


def _verse_audio_url(verse_id):
    """Expose a built-in verse recording only when the local file exists."""
    vid = (verse_id or "").strip()
    if not vid:
        return None
    for suffix in ("", "_shmuelof", "_cloned"):
        if (BASE_DIR / "data" / "audio" / "verses" / f"{vid}{suffix}.wav").exists():
            return f"/api/v1/audio/play/{vid}"
    return None


def _verse_audio_match(word_clean):
    """Exact normalized word match in verse word-timestamp tables."""
    target = _hebrew_audio_fold(word_clean)
    if not target:
        return None
    try:
        conn = get_db()
        rows = conn.execute(
            "SELECT verse_id, word_timestamps, source_file FROM audio_timestamps WHERE word_timestamps LIKE ? LIMIT 20",
            (f"%{word_clean}%",)).fetchall()
        conn.close()
    except Exception:
        return None
    for row in rows:
        try:
            words = json.loads(row["word_timestamps"] or "[]")
        except (TypeError, json.JSONDecodeError):
            continue
        for wt in words:
            if _hebrew_audio_fold(wt.get("word", "")) != target:
                continue
            return {"audio_url": f"/api/v1/audio/play-raw/{urllib.parse.quote(row['source_file'])}?start={wt['start']}&end={wt['end']}",
                    "word": word_clean, "source": row["source_file"], "start": wt["start"], "end": wt["end"]}
    return None


_ALIGNMENT_AUDIO_CACHE = {"key": None, "entries": []}


def _alignment_audio_match(word_clean):
    """Exact normalized match in chapter alignment files (not substring)."""
    align_dir = BASE_DIR / "data" / "audio" / "alignments"
    if not align_dir.exists():
        return None
    target = _hebrew_audio_fold(word_clean)
    if not target:
        return None
    try:
        names = sorted(align_dir.glob("*.json"))
        key = (str(align_dir), tuple((f.name, f.stat().st_mtime_ns) for f in names))
    except OSError:
        return None
    if _ALIGNMENT_AUDIO_CACHE["key"] != key:
        entries = []
        for af in names:
            try:
                data = json.loads(af.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError):
                continue
            if isinstance(data, list):
                words = data
                ref = af.name
            elif isinstance(data, dict):
                words = data.get("words") or []
                ref = data.get("ref") or af.name
            else:
                continue
            parts = str(ref).split(".")
            source_file = f"{parts[0]}_{parts[1]}.wav" if len(parts) >= 2 else "gen_1.wav"
            if not (BASE_DIR / "data" / "audio" / "raw" / source_file).exists():
                source_file = "gen_1.wav"
            if not (BASE_DIR / "data" / "audio" / "raw" / source_file).exists():
                continue
            for wt in words:
                if not isinstance(wt, dict) or "word" not in wt:
                    continue
                entries.append((_hebrew_audio_fold(wt.get("word", "")), wt, source_file))
        _ALIGNMENT_AUDIO_CACHE.update({"key": key, "entries": entries})
    for folded, wt, source_file in _ALIGNMENT_AUDIO_CACHE["entries"]:
        if folded == target:
            return {"audio_url": f"/api/v1/audio/play-raw/{urllib.parse.quote(source_file)}?start={wt['start']}&end={wt['end']}",
                    "word": word_clean, "source": source_file, "start": wt["start"], "end": wt["end"]}
    return None


def _lesson_audio_examples(content, limit=4, min_len=2):
    """Resolvable Hebrew examples from a lesson's explanation/exercises."""
    if not isinstance(content, dict):
        return []
    texts = [str(content.get("explanation") or ""), str(content.get("hebrew") or "")]
    texts.extend(str(k) for k in (content.get("key_points") or []))
    for example in content.get("worked_examples") or []:
        if isinstance(example, dict):
            texts.append(str(example.get("question") or ""))
            texts.extend(str(step) for step in (example.get("steps") or []))
            texts.append(str(example.get("answer") or ""))
    for item in content.get("verse_examples") or []:
        if isinstance(item, dict):
            texts.append(str(item.get("hebrew") or ""))
    blob = "\n".join(texts)
    tokens = re.findall(r"[\u0590-\u05FF]+(?:[\u05BE\u05F3\u05F4][\u0590-\u05FF]+)*", blob)
    examples, seen = [], set()
    for token in tokens:
        token = unicodedata.normalize("NFC", token.strip())
        if len(_hebrew_audio_fold(token)) < min_len or token in seen:
            continue
        seen.add(token)
        audio = _stored_audio_for_word(token) or _direct_audio_for_word(token)
        if not audio:
            continue
        examples.append({"hebrew": token, "audio_url": audio["audio_url"], "source": audio["source"]})
        if len(examples) >= limit:
            break
    return examples


@router.get("/api/v1/hebrew/audio/{word:path}")
def get_hebrew_audio(word: str):
    word_clean = word.strip()
    if not word_clean:
        raise HTTPException(400, "Word required")
    # Tier 0: Anki-imported human word audio (data/audio/anki/manifest.json)
    anki_file = _match_anki_audio(word_clean)
    if anki_file:
        return {"ok": True, "data": {
            "audio_url": f"/api/v1/audio/anki/{urllib.parse.quote(anki_file)}",
            "word": word_clean, "source": "anki",
            "start": 0, "end": 0,
        }}
    # Tier 1: pre-generated word/phrase/root/letter lesson clip. This comes
    # before verse fragments so every lesson hears one consistent voice and
    # letters get their own recording instead of a random verse slice.
    stored = _stored_audio_for_word(word_clean)
    if stored:
        return {"ok": True, "data": stored}
    # Tier 1b: exact filename in the generated word/letter folders.
    direct = _direct_audio_for_word(word_clean)
    if direct:
        return {"ok": True, "data": direct}
    # Tier 2: exact verse word timestamp slice.
    verse_match = _verse_audio_match(word_clean)
    if verse_match:
        return {"ok": True, "data": verse_match}
    # Tier 3: exact normalized match in chapter alignment files.
    alignment_match = _alignment_audio_match(word_clean)
    if alignment_match:
        return {"ok": True, "data": alignment_match}
    raise HTTPException(404, f"No audio found for: {word_clean}")


@router.get("/api/v1/hebrew/image/{word:path}")
def get_hebrew_image(word: str):
    """Get an image associated with a Hebrew word.

    Tier 0 is Anki-imported deck pictures (data/audio/anki/pack.json);
    then LOCAL images (downloaded by scripts/ingest_word_images.py and served
    from /images/words/), falling back to remote FreeBibleImages URLs.
    """
    word_clean = word.strip()
    if not word_clean:
        raise HTTPException(400, "Word required")
    # Tier 0: Anki-imported deck picture (WHV pngs, personal-study only)
    anki_image = _match_anki_image(word_clean)
    if anki_image:
        return {"ok": True, "data": {
            "image_url": f"/api/v1/image/anki/{urllib.parse.quote(anki_image)}",
            "source": "anki", "attribution": "WHV shared deck (personal study)",
            "width": None, "height": None, "prompt": "",
        }}
    conn = get_db()
    # Local images first: source != 'freebible' (ingested, self-hosted).
    row = conn.execute(
        "SELECT image_url, source, attribution, width, height, prompt "
        "FROM word_images WHERE word_hebrew = ? AND source != 'freebible' "
        "ORDER BY width DESC LIMIT 1",
        (word_clean,)
    ).fetchone()
    if row and str(row["image_url"]).startswith("/"):
        # Confirm the local file exists so we never serve a broken src
        fname = Path(str(row["image_url"])).name
        if (BASE_DIR / "data" / "images" / "words" / fname).exists():
            conn.close()
            return {"ok": True, "data": dict(row)}
    # Fallback: remote FreeBibleImages entry
    row = conn.execute(
        "SELECT image_url, source, attribution, width, height, prompt "
        "FROM word_images WHERE word_hebrew = ? ORDER BY source LIMIT 1",
        (word_clean,)
    ).fetchone()
    conn.close()
    if row:
        return {"ok": True, "data": dict(row)}
    raise HTTPException(404, f"No image found for: {word_clean}")


@router.get("/api/v1/hebrew/images") 
def get_hebrew_images(limit: int = 50, offset: int = 0, source: str = ""):
    """List all available word images, paginated."""
    conn = get_db()
    if source:
        rows = conn.execute(
            "SELECT word_hebrew, image_url, source, attribution FROM word_images WHERE source = ? ORDER BY word_hebrew LIMIT ? OFFSET ?",
            (source, limit, offset)
        ).fetchall()
        total = conn.execute("SELECT COUNT(*) as c FROM word_images WHERE source = ?", (source,)).fetchone()["c"]
    else:
        rows = conn.execute(
            "SELECT word_hebrew, image_url, source, attribution FROM word_images ORDER BY word_hebrew LIMIT ? OFFSET ?",
            (limit, offset)
        ).fetchall()
        total = conn.execute("SELECT COUNT(*) as c FROM word_images").fetchone()["c"]
    conn.close()
    return {"ok": True, "data": [dict(r) for r in rows], "total": total}


@router.post("/api/v1/hebrew/add-word")
def add_hebrew_word_to_learning(
    word: str, user_id: str = "default", session_token: str = "",
    authorization: str = Header(""), lemma: str = "",
):
    """Add any Hebrew word to the user's FSRS learning queue.

    Creates a dynamic vocabulary node if no existing lesson exists.
    Returns the node_id for tracking.
    """
    if authorization:
        scheme, _, value = authorization.partition(" ")
        if scheme.lower() != "bearer" or not value.strip():
            raise HTTPException(401, "Invalid authorization header")
        session_token = value.strip()
    user_id = _require_hebrew_user(user_id, session_token)
    word_clean = word.strip()
    if not word_clean:
        raise HTTPException(400, "Word required")

    if not MEM_DB.exists():
        raise HTTPException(503, "Memorize database not available")

    conn = sqlite3.connect(str(MEM_DB))
    conn.row_factory = sqlite3.Row
    ensure_hebrew_schema_once(conn)
    # OSHB encodes the prefixes as e.g. d/776 or b/7225.
    lemma = lemma.rsplit("/", 1)[-1].strip()
    if lemma and not re.fullmatch(r"\d{1,5}(?: [a-z])?", lemma):
        conn.close()
        raise HTTPException(400, "Invalid lexical lemma")

    # Strip niqqud for matching
    def strip_niqqud(t):
        return re.sub(r'[\u0591-\u05C7]', '', t).strip()

    word_norm = strip_niqqud(word_clean)
    if not word_norm:
        conn.close()
        raise HTTPException(400, "Word required (non-niqqud)")

    # 1. Check if a vocab lesson already exists for this word
    existing = None
    for lesson_row in conn.execute("""
        SELECT l.node_id, l.content_json
        FROM hebrew_lessons l JOIN hebrew_nodes n ON n.id = l.node_id
        WHERE n.category = 'word' ORDER BY l.node_id LIKE 'vocab_%' DESC, l.node_id
    """).fetchall():
        try:
            lesson_data = json.loads(lesson_row["content_json"])
            h = lesson_data.get("hebrew", "")
            matches = (lemma in (str(lesson_data.get("lemma")), str(lesson_data.get("lemma_key")))
                       if lemma else h and strip_niqqud(h) == word_norm)
            if matches:
                existing = lesson_row
                break
        except (json.JSONDecodeError, TypeError):
            continue

    if existing:
        node_id = existing["node_id"]
        content = lesson_data
    else:
        # 2. Look up the word in the lexicon/scripture DB using hebrew_plain (niqqud-stripped)
        scrip = get_db()
        column, value = ("lemma", lemma) if lemma else ("hebrew_plain", word_norm)
        lex_row = scrip.execute(
            f"SELECT lemma, hebrew, hebrew_plain, transliteration, definition, frequency, part_of_speech, root_letters "
            f"FROM lexicon WHERE {column} = ? ORDER BY frequency DESC, lemma LIMIT 1",
            (value,)
        ).fetchone()

        # Try lemma_gloss for English gloss
        gloss_row = None
        if lex_row:
            gloss_row = scrip.execute(
                "SELECT english_gloss FROM lemma_gloss WHERE lemma = ? LIMIT 1",
                (lex_row["lemma"],)
            ).fetchone()
        scrip.close()

        if not lex_row:
            conn.close()
            raise HTTPException(404, f"Word '{word_clean}' not found in lexicon")

        # 3. Create a dynamic node ID
        import hashlib
        word_clean = lex_row["hebrew"] or word_clean
        safe_word = word_clean[:20]
        hash_suffix = hashlib.sha256(lex_row["lemma"].encode()).hexdigest()[:8]
        node_id = f"custom_{safe_word}_{hash_suffix}"

        # 4. Create node
        definition = lex_row["definition"] or ""
        gloss = (gloss_row["english_gloss"] if gloss_row else "") or definition[:80]
        title = f"{word_clean} — {gloss}"
        conn.execute(
            "INSERT OR IGNORE INTO hebrew_nodes (id, title, level, category, description) VALUES (?, ?, 4, 'word', ?)",
            (node_id, title, f"Custom word: {word_clean}")
        )

        # 5. Create lesson content
        content = {
            "node_id": node_id,
            "title": title,
            "category": "word",
            "level": 4,
            "hebrew": word_clean,
            "lemma": lex_row["lemma"],
            "gloss": gloss,
            "transliteration": lex_row["transliteration"] or "",
            "root": lex_row["root_letters"] or "",
            "definition": lex_row["definition"] or "",
            "frequency": lex_row["frequency"] or 0,
            "part_of_speech": lex_row["part_of_speech"] or "",
        }
        conn.execute(
            "INSERT OR IGNORE INTO hebrew_lessons (node_id, content_json, version) VALUES (?, ?, 1)",
            (node_id, json.dumps(content, ensure_ascii=False))
        )

        # 6. Create practice items (recognition → recall → production)
        items_data = [
            ("multiple_choice", f"What does '{word_clean}' mean?",
             json.dumps([gloss, "—", "—", "—"], ensure_ascii=False), gloss, 0.3,
             f"'{word_clean}' means '{gloss}'"),
            ("recall", f"What is the Hebrew word for '{gloss}'?", "[]", word_clean, 0.5,
             f"The Hebrew word is '{word_clean}'"),
            ("typing", f"Type the Hebrew word: '{gloss}'", "[]", word_clean, 0.7,
             f"Type '{word_clean}' in Hebrew"),
        ]
        for qtype, qtext, opts, answer, difficulty, explanation in items_data:
            conn.execute(
                "INSERT OR IGNORE INTO hebrew_practice_items (node_id, question_type, question_text, options_json, correct_answer, difficulty, explanation) VALUES (?, ?, ?, ?, ?, ?, ?)",
                (node_id, qtype, qtext, opts, answer, difficulty, explanation)
            )

    # 7. Initialize progress for this user
    conn.execute(
        "INSERT OR IGNORE INTO hebrew_progress (user_id, node_id, mastery, attempts, correct) VALUES (?, ?, 0.0, 0, 0)",
        (user_id, node_id)
    )

    # Explicitly enroll an unreviewed word without pretending the user rated it.
    # Do not reset existing schedules, including any directional review state.
    conn.execute("""
        INSERT OR IGNORE INTO hebrew_review_state (user_id, node_id, due)
        SELECT ?, ?, datetime('now', 'localtime')
        WHERE NOT EXISTS (
            SELECT 1 FROM hebrew_review_state WHERE user_id = ? AND node_id = ?
        ) AND EXISTS (
            SELECT 1 FROM hebrew_progress WHERE user_id = ? AND node_id = ? AND attempts = 0
        )
    """, (user_id, node_id, user_id, node_id, user_id, node_id))
    conn.commit()
    conn.close()

    return {"ok": True, "data": {
        "node_id": node_id,
        "added_to_queue": True,
        "vocabulary": {
            "headword": content.get("hebrew") or word_clean,
            "definition": content.get("definition") or content.get("gloss") or "",
            "transliteration": content.get("transliteration") or "",
            "lemma": content.get("lemma_key") or content.get("lemma") or "",
            "pronunciation_respelling": content.get("pronunciation_respelling") or "",
            "mouth_hint": content.get("mouth_hint") or "",
        },
    }}


def _interleave_due_items(by_cat, confusable_pairs):
    """Round-robin category interleaving with strict non-interference.

    `by_cat`: {category: [item dicts with 'node_id', 'retrievability', ...]}
    `confusable_pairs`: set of (a, b) pairs (both directions expected).

    Confusable pairs are kept >=3 items apart (checked against the last 3
    emitted node ids). Pure function so the non-interference contract is unit
    testable without a live DB. Returns the interleaved item list.
    """
    if not by_cat:
        return []

    # 1. Sort categories by their lowest retrievability (most urgent first)
    cat_priority = sorted(
        by_cat.keys(),
        key=lambda c: min(i['retrievability'] for i in by_cat[c]))

    # Perf: sort each category ONCE and track taken ids in a set (was:
    # re-sorted per iteration + `item not in interleaved` list scans = O(n²)
    # on dict equality). Identical selection order: items are unique per
    # node_id within the pool (due rows have progress, new cards don't).
    cat_sorted = {
        c: sorted(by_cat[c], key=lambda x: x['retrievability'])
        for c in cat_priority
    }
    taken = set()

    def first_untaken(c):
        for it in cat_sorted[c]:
            if it['node_id'] not in taken:
                return it
        return None

    interleaved = []
    remaining = {c: len(by_cat[c]) for c in cat_priority}
    cat_cycle = list(cat_priority)  # mutable copy for cycling
    total = sum(len(v) for v in by_cat.values())

    last_cat = None
    # Non-interference buffer: track recent node_ids to enforce ≥3 spacing
    # for confusable pairs.
    recent_nodes = []  # last 3 node_ids added

    # Most-constrained-first + protected gap. Greedy round-robin alone can
    # strand a confusable pair at the drain with <3 buffers left (any
    # ordering then violates the gap). So: mate map + bans. When a
    # both-untaken pair exists and <=3 non-pending buffers remain, force-emit
    # its most urgent member now (while buffers still exist); every emitted
    # member bans its untaken mates for the next 3 picks. When no valid
    # ordering exists (pool too small), the fallbacks still emit everything
    # — best effort, documented.
    mates: dict = {}
    for _a, _b in confusable_pairs:
        mates.setdefault(_a, set()).add(_b)
    node_item = {}
    for _c_items in by_cat.values():
        for _it in _c_items:
            node_item.setdefault(_it['node_id'], _it)
    untaken = set(node_item)
    ban_until: dict = {}

    def _untaken_mates(nid):
        return {m for m in mates.get(nid, ()) if m in untaken and m != nid}

    def _interferes(nid):
        return bool(recent_nodes) and any(
            (nid, recent_nid) in confusable_pairs
            for recent_nid in recent_nodes[-3:]
        )

    def _banned(nid):
        return ban_until.get(nid, -1) > len(interleaved)

    for _ in range(total):
        chosen_cat = None
        item = None

        # Force-emit: a stranded pair (both untaken, buffers almost gone).
        pending = [n for n in untaken if _untaken_mates(n)]
        buffers = len(untaken) - len(pending)
        if pending and buffers <= 3:
            # Deterministic tie-break (node_id): set iteration order varies
            # per process (hash randomization) and must never decide order.
            pending.sort(key=lambda n: (node_item[n]['retrievability'], n))
            for cand in pending:
                if _banned(cand):
                    continue
                for c in cat_priority:
                    if remaining.get(c, 0) > 0 and any(
                        it['node_id'] == cand and it['node_id'] not in taken
                        for it in cat_sorted[c]
                    ):
                        chosen_cat, item = c, node_item[cand]
                        break
                if item is not None:
                    break

        if item is None:
            # Try categories in round-robin order, skipping last_cat,
            # banned heads, and categories whose next item would interfere.
            for c in cat_cycle:
                if remaining.get(c, 0) == 0:
                    continue
                if c == last_cat:
                    continue
                candidate = first_untaken(c)
                if candidate is None or _banned(candidate['node_id']):
                    # Banned or empty head: look past it within the category.
                    candidate = next(
                        (it for it in cat_sorted[c]
                         if it['node_id'] not in taken and not _banned(it['node_id'])),
                        None)
                    if candidate is None:
                        continue
                if _interferes(candidate['node_id']):
                    continue
                chosen_cat, item = c, candidate
                break

        if item is None:
            # Fallback 1: any remaining category, bans honored, no interference.
            for c in cat_cycle:
                if remaining.get(c, 0) == 0:
                    continue
                candidate = next(
                    (it for it in cat_sorted[c]
                     if it['node_id'] not in taken and not _banned(it['node_id'])
                     and not _interferes(it['node_id'])),
                    None)
                if candidate is not None:
                    chosen_cat, item = c, candidate
                    break

        if item is None:
            # Fallback 2: emit everything left regardless (pool too small
            # for the gap — best effort, documented).
            for c in cat_cycle:
                if remaining.get(c, 0) > 0:
                    chosen_cat = c
                    break

        if chosen_cat is None:
            break

        # Pick the most urgent item from this category.
        if item is None:
            item = first_untaken(chosen_cat)

        if item is None:
            remaining[chosen_cat] = 0
            continue

        # If this item would be confusable with the recent window, try a
        # non-confusable, unbanned alternative from the same category.
        if _interferes(item['node_id']):
            for alternative in cat_sorted[chosen_cat]:
                if alternative['node_id'] not in taken and alternative['node_id'] != item['node_id'] \
                        and not _banned(alternative['node_id']) and not _interferes(alternative['node_id']):
                    item = alternative
                    break

        pos = len(interleaved)
        for _mate in _untaken_mates(item['node_id']):
            ban_until[_mate] = pos + 4
        interleaved.append(item)
        taken.add(item['node_id'])
        untaken.discard(item['node_id'])
        remaining[chosen_cat] -= 1
        last_cat = chosen_cat
        recent_nodes.append(item['node_id'])
        if len(recent_nodes) > 6:
            recent_nodes.pop(0)

        # Rotate cat_cycle for true round-robin.
        cat_cycle = cat_cycle[1:] + cat_cycle[:1]

    return interleaved


@router.get("/api/v1/hebrew/review-queue")
def get_hebrew_review_queue(user_id: str = "default", limit: int = 10,
                            new_cards_per_day: int = -1, max_reviews_per_day: int = -1,
                            include_new: bool = True,
                            session_token: str = "", authorization: str = Header("")):
    user_id = _resolve_hebrew_read_user(user_id, session_token, authorization)
    if not MEM_DB.exists():
        return {"ok": True, "data": {"reviews": [], "due_count": 0}}
    conn = sqlite3.connect(str(MEM_DB))
    conn.row_factory = sqlite3.Row
    ensure_hebrew_schema_once()
    prefs = read_hebrew_prefs(conn, user_id)
    new_cards_per_day, max_reviews_per_day = resolve_pacing(
        new_cards_per_day, max_reviews_per_day, prefs)
    retention = prefs.get("desired_retention", DEFAULT_DESIRED_RETENTION)
    now = datetime.datetime.now()
    suspended_nodes, suspended_modes = _suspended_sets(conn, user_id)
    rows = conn.execute("""
        SELECT p.node_id, n.title, n.level, n.category, n.description,
                p.mastery, p.attempts, p.correct, p.last_practiced,
                l.content_json
        FROM hebrew_progress p JOIN hebrew_nodes n ON n.id=p.node_id
        LEFT JOIN hebrew_lessons l ON l.node_id=p.node_id
        WHERE p.user_id=? ORDER BY p.last_practiced DESC
    """, (user_id,)).fetchall()
    # Per-direction FSRS rows: a node is due in the modes whose row is due.
    # Legacy '' rows (pre-direction) count as due in every direction once.
    # L1 learn-ahead: rows due within the next LEARN_AHEAD_MIN minutes ride
    # along (flagged is_learning) so Again cards resurface this session.
    # Perf: not-yet-due modes filtered in SQL (idx_review_state_user_due);
    # the Python strptime check below stays as a safety net.
    state_rows = conn.execute(f"""
        SELECT node_id, card_mode, stability, difficulty, due, last_review, last_rating, learn_step, stability_fast
        FROM hebrew_review_state WHERE user_id=? AND due <= datetime('now','localtime','+{LEARN_AHEAD_MIN} minutes')
    """, (user_id,)).fetchall()
    learn_ahead_cutoff = now + datetime.timedelta(minutes=LEARN_AHEAD_MIN)
    by_node_modes = {}
    for s in state_rows:
        by_node_modes.setdefault(s["node_id"], []).append(s)
    try:
        speeds, _, _ = compute_learning_speed(user_id)
    except Exception:
        speeds = {}
    due = []
    for r in rows:
        if r['node_id'] in suspended_nodes:
            continue
        modes = by_node_modes.get(r['node_id'], [])
        if modes:
            # Scheduled rows: collect the modes actually due, most urgent first.
            # L1: future-due rows inside the learn-ahead window join too,
            # flagged learning so the UI can show the red counter.
            due_modes = []
            worst_ret, worst_stab, worst_due, worst_days = 1.0, None, None, 0.0
            is_learning = False
            for s in modes:
                try:
                    due_time = datetime.datetime.strptime(s["due"], "%Y-%m-%d %H:%M:%S")
                except (ValueError, TypeError):
                    due_time = now
                if due_time > learn_ahead_cutoff:
                    continue
                if due_time > now or (s["learn_step"] or 0) > 0:
                    is_learning = True
                stab = max(0.25, s["stability"] or 0.25)
                try:
                    last_time = datetime.datetime.strptime(s["last_review"], "%Y-%m-%d %H:%M:%S")
                    days = (now - last_time).total_seconds() / 86400.0
                except (ValueError, TypeError):
                    days = 0.0
                s_fast = s["stability_fast"] if "stability_fast" in s.keys() and s["stability_fast"] else None
                ret = fsrs_retrievability(stab, days, s_fast, s["difficulty"] or 5.0)
                if ret < worst_ret:
                    worst_ret, worst_stab, worst_due, worst_days = ret, stab, s["due"], days
                due_modes.extend(list(CARD_MODES) if not s["card_mode"] else [s["card_mode"]])
            # B2: per-direction suspend hides only those modes.
            nid = r['node_id']
            due_modes = [mm for mm in due_modes if (nid, mm) not in suspended_modes]
            if not due_modes:
                continue
            last_str = r['last_practiced']
            try:
                language = json.loads(r['content_json'] or "{}").get("language", "hebrew")
            except (TypeError, json.JSONDecodeError):
                language = "hebrew"
            lr = speeds.get(r['node_id'], 1.0)
            due.append({
                "node_id": r['node_id'], "title": r['title'], "level": r['level'],
                "category": r['category'], "description": r['description'],
                "language": language,
                "mastery": r['mastery'], "attempts": r['attempts'], "correct": r['correct'],
                "days_since": round(worst_days, 1), "stability": round(worst_stab or 1.0, 1),
                "retrievability": round(worst_ret, 3), "learning_speed": round(lr, 3),
                "last_practiced": last_str, "due": worst_due,
                "scheduler": "adaptive-v1",
                "due_modes": sorted(set(due_modes)),
                "is_learning": is_learning,
            })
            continue
        last_str = r['last_practiced']
        if not last_str: continue
        try:
            last_time = datetime.datetime.strptime(last_str, "%Y-%m-%d %H:%M:%S")
        except (ValueError, TypeError):
            continue
        days = (now - last_time).total_seconds() / 86400.0
        m = r['mastery']
        a = r['attempts']
        c = r['correct']

        # No FSRS rows yet: legacy estimate until the first review.
        if a > 0 and c > 0:
            stability = max(1.0, a * m * 7.0)
            ret = fsrs_retrievability(stability, days)
            due_now = ret < retention
        else:
            stability = 1.0
            ret = math.exp(-days / stability) if stability > 0 else 0
            due_now = ret < retention

        if due_now:
            _nid = r['node_id']
            _modes = [mm for mm in CARD_MODES if (_nid, mm) not in suspended_modes]
            if not _modes:
                continue
            lr = speeds.get(_nid, 1.0)
            try:
                language = json.loads(r['content_json'] or "{}").get("language", "hebrew")
            except (TypeError, json.JSONDecodeError):
                language = "hebrew"
            due.append({
                "node_id": _nid, "title": r['title'], "level": r['level'],
                "category": r['category'], "description": r['description'],
                "language": language,
                "mastery": m, "attempts": a, "correct": c,
                "days_since": round(days, 1), "stability": round(stability, 1),
                "retrievability": round(ret, 3), "learning_speed": round(lr, 3),
                "last_practiced": last_str, "due": None,
                "scheduler": "legacy-estimate",
                "due_modes": _modes,
            })

    # ── New-card introduction (Anki-style daily cap + backlog guardrail) ──
    # New cards = unlocked nodes the learner has NOT practiced yet (the
    # "frontier"). Capped at new_cards_per_day; suppressed entirely when the
    # review backlog is large so the learner catches up first (Anki manual:
    # "Continuing to introduce new cards when you're already behind can make
    # the backlog worse").
    new_cards = []
    new_cards_available = 0
    if include_new and limit > 0:
        backlog = len(due)
        new_budget = 0 if backlog > new_cards_per_day * 3 else max(0, new_cards_per_day - backlog // 3)
        if new_budget > 0:
            # How many new cards were already introduced today (distinct nodes
            # with a first rep today — one node may hold several card modes).
            introduced_today = conn.execute("""
                SELECT COUNT(DISTINCT node_id) FROM hebrew_review_state
                WHERE user_id=? AND reps=1 AND last_review >= date('now')
            """, (user_id,)).fetchone()[0]
            remaining = max(0, new_budget - introduced_today)
            if remaining > 0:
                max_level = _max_frontier_level(conn, user_id)
                frontier = conn.execute("""
                    SELECT n.id, n.title, n.level, n.category, n.description
                    FROM hebrew_nodes n
                    WHERE n.level <= ?
                    AND NOT EXISTS (
                        SELECT 1 FROM hebrew_progress p WHERE p.node_id=n.id AND p.user_id=?
                    )
                    AND NOT EXISTS (
                        SELECT 1 FROM hebrew_edges e
                        LEFT JOIN hebrew_progress p2 ON p2.node_id=e.source_id AND p2.user_id=?
                        WHERE e.target_id=n.id AND (p2.node_id IS NULL OR p2.mastery < 0.8)
                    )
                    AND NOT EXISTS (
                        SELECT 1 FROM hebrew_suspended s
                        WHERE s.user_id=? AND s.node_id=n.id AND s.card_mode=''
                    )
                    ORDER BY """ + _starter_order_sql() + """, n.level, n.id LIMIT ?
                """, (max_level, user_id, user_id, user_id, remaining * 3)).fetchall()
                for f in frontier[:remaining]:
                    if f["id"] in suspended_nodes:
                        continue
                    new_cards.append({
                        "node_id": f["id"], "title": f["title"], "level": f["level"],
                        "category": f["category"], "description": f["description"],
                        "language": "hebrew",
                        "mastery": 0.0, "attempts": 0, "correct": 0,
                        "days_since": 0, "stability": 0, "retrievability": 1.0,
                        "learning_speed": 1.0, "last_practiced": None, "due": None,
                        "scheduler": "new",
                        "is_new": True,
                    })
                new_cards_available = len(new_cards)
    # ── Systematic Interleaving + Non-Interference ──
    # 1. Group by category. New cards join the same pool (mixed with reviews —
    #    one broad deck, per Anki guidance) but are never adjacent to each other.
    from collections import defaultdict
    by_cat = defaultdict(list)
    for item in due:
        by_cat[item['category']].append(item)
    new_by_cat = defaultdict(list)
    for item in new_cards:
        new_by_cat[item['category']].append(item)
    for c, items in new_by_cat.items():
        by_cat[c].extend(items)

    # 2. Load confusability pairs for non-interference enforcement
    confusable_pairs = set()
    try:
        conf_rows = conn.execute(
            "SELECT node_a, node_b FROM hebrew_confusability").fetchall()
        for a, b in conf_rows:
            confusable_pairs.add((a, b))
            confusable_pairs.add((b, a))
    except Exception:
        log.warning("silent_exception", exc_info=True)
        pass

    # 3. Round-robin interleave with strict non-interference
    # (confusable pairs kept ≥3 items apart) — pure, unit-tested helper.
    interleaved = _interleave_due_items(by_cat, confusable_pairs)

    # Leech count: distinct due nodes at/over the lapse threshold (v1 = flag
    # only, no auto-suspend; the Grammar Focus panel lists them).
    # B2: whole-node suspensions are excluded from the due count.
    # L1: same learn-ahead window as the queue so the counts reconcile.
    try:
        leech_rows = conn.execute(f"""
            SELECT node_id FROM hebrew_review_state
            WHERE user_id=? AND due <= datetime('now','localtime','+{LEARN_AHEAD_MIN} minutes')
            GROUP BY node_id HAVING SUM(lapses) >= ?
        """, (user_id, LEECH_LAPSE_THRESHOLD)).fetchall()
        leech_due = sum(1 for r in leech_rows if r[0] not in suspended_nodes)
    except Exception:
        leech_due = 0

    # Computed before conn.close() below (closed connections can't query).
    today_counts = _today_counts(conn, user_id)
    conn.close()

    # Add confusability_warning to items that have confusable counterparts in the queue.
    # Perf: reverse index (was O(L²) nested scan over the queue slice).
    queued_ids = set(it['node_id'] for it in interleaved[:limit])
    conf_by: dict = {}
    for a, b in confusable_pairs:
        if a in queued_ids and b in queued_ids and a != b:
            conf_by.setdefault(a, []).append(b)
    for item in interleaved[:limit]:
        item['confusability_warning'] = sorted(conf_by.get(item['node_id'], []))

    # ── Repetition Compression ──
    # Scan for items where one encompasses another (via the knowledge graph)
    compressed = []
    used_in_compression = set()

    for i, item in enumerate(interleaved[:limit]):
        if item['node_id'] in used_in_compression:
            continue

        # Check if any LATER items in the queue are encompassed by this one
        # (encompassing = this item's mastery would give implicit credit to the simpler item)
        compressed_group = [item]

        # Get this item's prerequisites from the graph
        prereqs_of_current = get_hebrew_graph().get(item['node_id'], [])

        for j in range(i + 1, min(i + 5, len(interleaved))):
            later_item = interleaved[j]
            if later_item['node_id'] in used_in_compression:
                continue
            # If the later item is a prerequisite (simpler skill), it's encompassed
            if later_item['node_id'] in prereqs_of_current:
                compressed_group.append(later_item)
                used_in_compression.add(later_item['node_id'])
            # Also check if they share the same category and are from the same level family
            # (e.g., qal_perfect + qal_imperfect both in verb category)
            elif (later_item['category'] == item['category']
                  and later_item['level'] == item['level']
                  and len(compressed_group) < 3):
                # Same category+level = likely similar topic, compress
                compressed_group.append(later_item)
                used_in_compression.add(later_item['node_id'])

        if len(compressed_group) > 1:
            compressed.append({
                "type": "compressed",
                "title": f"{compressed_group[0]['category'].title()} Review",
                "items": compressed_group,
                "count": len(compressed_group),
                "primary_node_id": compressed_group[0]['node_id'],
                "language": compressed_group[0].get("language") or "hebrew",
                "question": f"Review {compressed_group[0]['category']}: " +
                           ", ".join(it['title'] for it in compressed_group),
            })
        else:
            compressed.append(item)

    # ── Daily review cap (Anki "Maximum reviews/day") ──
    # The queue is fully computed (due_count stays exact) but only the first
    # N cards are handed out per day; the rest wait for tomorrow.
    effective_limit = limit if max_reviews_per_day <= 0 else min(limit, max_reviews_per_day)
    capped_reviews = compressed[:effective_limit]
    capped = len(compressed) > len(capped_reviews)

    return {"ok": True, "data": {
        "reviews": capped_reviews,
        "due_count": len(due),
        "total_practiced": len(rows),
        "compression_savings": len(interleaved[:limit]) - len(compressed),
        "new_cards": new_cards_available,
        "new_cards_per_day": new_cards_per_day,
        "new_cards_available_today": max(0, new_cards_per_day - new_cards_available) if include_new else 0,
        "max_reviews_per_day": max_reviews_per_day,
        "desired_retention": retention,
        "reviews_capped": capped,
        "reviews_remaining": max(0, len(compressed) - len(capped_reviews)),
        "leech_due": leech_due,
        "suspended_count": len(suspended_nodes) + len(suspended_modes),
        "learning_count": sum(1 for d in due if d.get("is_learning") and d["node_id"] not in suspended_nodes),
        # Today's finished work (Anki's studied-counts): distinct cards
        # reviewed vs introduced, from the append-only history. Undo deletes
        # the row, so these are net counts — the session's real progress.
        **today_counts,
    }}


FOCUS_CATEGORIES = ("grammar", "verb", "syntax")


@router.get("/api/v1/hebrew/grammar-focus")
def get_hebrew_grammar_focus(user_id: str = "default", limit: int = 8,
                             session_token: str = "", authorization: str = Header("")):
    """Weakest-first grammar study list (Phase 1 of grammar tracking).

    Practiced grammar/verb/syntax nodes ordered weakest-first (lowest
    mastery, most lapses), followed by prereq-gated frontier nodes in
    curriculum order — same unlock rule as the review queue (all
    prerequisites at mastery >= 0.8). No new scheduler: Study opens the
    lesson, Drill reuses the verb-drill/grade FSRS path.
    """
    user_id = _resolve_hebrew_read_user(user_id, session_token, authorization)
    if not MEM_DB.exists():
        return {"ok": True, "data": {"topics": []}}
    conn = sqlite3.connect(str(MEM_DB))
    conn.row_factory = sqlite3.Row
    ensure_hebrew_schema_once()
    topics, blocked_by = _grammar_focus_topics(conn, user_id, limit)
    conn.close()
    return {"ok": True, "data": {"topics": topics, "blocked_by": blocked_by}}


def _grammar_focus_topics(conn, user_id: str, limit: int = 8):
    """Weakest-first grammar topics + unlock blockers (shared by the focus
    endpoint and guided-lesson topic selection). Returns (topics, blocked_by).
    Caller owns the connection."""
    suspended_nodes, _ = _suspended_sets(conn, user_id)
    max_level = _max_frontier_level(conn, user_id)
    placeholders = ",".join("?" for _ in FOCUS_CATEGORIES)

    practiced = conn.execute(f"""
        SELECT p.node_id, n.title, n.level, n.category, n.description,
               p.mastery, p.attempts, p.correct,
               COALESCE(s.lapses, 0) AS lapses,
               COALESCE(s.modes_done, 0) AS modes_done,
               COALESCE(d.drills, 0) AS drill_count
        FROM hebrew_progress p
        JOIN hebrew_nodes n ON n.id=p.node_id
        LEFT JOIN (
            SELECT node_id, SUM(lapses) AS lapses,
                   COUNT(DISTINCT card_mode) AS modes_done
            FROM hebrew_review_state WHERE user_id=? GROUP BY node_id
        ) s ON s.node_id=p.node_id
        LEFT JOIN (
            SELECT node_id, COUNT(*) AS drills FROM hebrew_practice_items
            GROUP BY node_id
        ) d ON d.node_id=p.node_id
        WHERE p.user_id=? AND n.category IN ({placeholders}) AND p.attempts > 0
    """, (user_id, user_id, *FOCUS_CATEGORIES)).fetchall()

    import math
    topics = []
    for r in practiced:
        m = r["mastery"] or 0.0
        lapses = r["lapses"] or 0
        weakness = round((1.0 - m) * (1.0 + math.log1p(lapses)), 3)
        topics.append({
            "node_id": r["node_id"], "title": r["title"], "level": r["level"],
            "category": r["category"], "description": r["description"] or "",
            "mastery": m, "attempts": r["attempts"], "lapses": lapses,
            "modes_done": r["modes_done"], "drill_count": r["drill_count"],
            "weakness": weakness, "is_new": False,
            "is_leech": lapses >= LEECH_LAPSE_THRESHOLD,
        })
    if suspended_nodes:
        topics = [t for t in topics if t["node_id"] not in suspended_nodes]
    topics.sort(key=lambda t: (-t["weakness"], t["level"]))

    if len(topics) < limit:
        frontier = conn.execute(f"""
            SELECT n.id, n.title, n.level, n.category, n.description,
                   COALESCE(d.drills, 0) AS drill_count
            FROM hebrew_nodes n
            LEFT JOIN (
                SELECT node_id, COUNT(*) AS drills FROM hebrew_practice_items
                GROUP BY node_id
            ) d ON d.node_id=n.id
            WHERE n.category IN ({placeholders})
            AND NOT EXISTS (
                SELECT 1 FROM hebrew_progress p
                WHERE p.node_id=n.id AND p.user_id=?
            )
            AND NOT EXISTS (
                SELECT 1 FROM hebrew_edges e
                LEFT JOIN hebrew_progress p2 ON p2.node_id=e.source_id AND p2.user_id=?
                WHERE e.target_id=n.id AND (p2.node_id IS NULL OR p2.mastery < 0.8)
            )
            AND n.level <= ?
            ORDER BY n.level, n.id LIMIT ?
        """, (*FOCUS_CATEGORIES, user_id, user_id, max_level, limit - len(topics))).fetchall()
        for f in frontier:
            if f["id"] in suspended_nodes:
                continue
            topics.append({
                "node_id": f["id"], "title": f["title"], "level": f["level"],
                "category": f["category"], "description": f["description"] or "",
                "mastery": 0.0, "attempts": 0, "lapses": 0,
                "modes_done": 0, "drill_count": f["drill_count"],
                "weakness": 1.0, "is_new": True, "is_leech": False,
            })
    blocked_by = []
    if not topics:
        # Nothing unlocked yet: show the nearest prerequisites so the learner
        # knows what unlocks grammar (closest to 0.8 mastery first).
        blocked_by = [{
            "node_id": b["node_id"], "title": b["title"],
            "category": b["category"], "mastery": b["mastery"] or 0.0,
        } for b in conn.execute(f"""
            SELECT DISTINCT e.source_id AS node_id, n.title, n.category,
                   COALESCE(p.mastery, 0) AS mastery
            FROM hebrew_edges e
            JOIN hebrew_nodes g ON g.id = e.target_id AND g.category IN ({placeholders})
            JOIN hebrew_nodes n ON n.id = e.source_id
            LEFT JOIN hebrew_progress p ON p.node_id = e.source_id AND p.user_id = ?
            WHERE NOT EXISTS (
                SELECT 1 FROM hebrew_progress p2
                WHERE p2.node_id = g.id AND p2.user_id = ?
            )
            AND (p.node_id IS NULL OR p.mastery < 0.8)
            ORDER BY mastery DESC LIMIT 5
        """, (*FOCUS_CATEGORIES, user_id, user_id)).fetchall()]
    return topics[:limit], blocked_by


@router.post("/api/v1/hebrew/guided-lesson")
async def post_hebrew_guided_lesson(body: dict, authorization: str = Header("")):
    """Generate a focused grammar lesson for the weakest unlocked topic.

    Context comes from the learner's knowledge state (mastered words for
    examples, confusion pairs for warnings, FSRS lapses for emphasis), not
    from a script. Tries the LLM once; any failure falls back to assembled
    curriculum content (lesson explanation + reference + practice items),
    so the endpoint never 500s. Drills grade through POST /hebrew/progress.
    """
    session_token = _session_token_from_header(authorization) or body.get("session_token", "")
    user_id = _require_hebrew_user(body.get("user_id", "default"), session_token)
    if not MEM_DB.exists():
        raise HTTPException(404, "Hebrew DB not found")
    conn = sqlite3.connect(str(MEM_DB))
    conn.row_factory = sqlite3.Row
    ensure_hebrew_schema_once()

    node_id = (body.get("node_id") or "").strip()
    if not node_id:
        topics, blocked = _grammar_focus_topics(conn, user_id, 1)
        if not topics:
            conn.close()
            return {"ok": True, "data": {"topic": None, "blocked_by": blocked}}
        node_id = topics[0]["node_id"]
    node = conn.execute(
        "SELECT id, title, category, level, description FROM hebrew_nodes WHERE id=?",
        (node_id,)).fetchone()
    if not node:
        conn.close()
        raise HTTPException(400, "Unknown Hebrew node")
    lesson = conn.execute(
        "SELECT content_json FROM hebrew_lessons WHERE node_id=?", (node_id,)).fetchone()
    try:
        content = json.loads(lesson["content_json"]) if lesson else {}
    except (TypeError, json.JSONDecodeError):
        content = {}

    # Known words for grounding examples (mastered vocab, most-practiced first).
    known = []
    try:
        for r in conn.execute("""
            SELECT n.id, l.content_json FROM hebrew_progress p
            JOIN hebrew_nodes n ON n.id=p.node_id
            JOIN hebrew_lessons l ON l.node_id=n.id
            WHERE p.user_id=? AND n.category='word' AND p.mastery >= 0.8
            ORDER BY p.attempts DESC LIMIT 12
        """, (user_id,)).fetchall():
            try:
                c = json.loads(r["content_json"] or "{}")
            except (TypeError, json.JSONDecodeError):
                continue
            if c.get("hebrew") and c.get("gloss"):
                known.append({"hebrew": c["hebrew"], "gloss": c["gloss"]})
    except Exception:
        pass

    # Confusion counterparts as explicit warnings.
    confused = []
    try:
        for r in conn.execute("""
            SELECT n.id, n.title FROM hebrew_confusability c
            JOIN hebrew_nodes n ON n.id = CASE WHEN c.node_a=? THEN c.node_b ELSE c.node_a END
            WHERE c.node_a=? OR c.node_b=?
        """, (node_id, node_id, node_id)).fetchall():
            confused.append({"node_id": r["id"], "title": r["title"]})
    except Exception:
        pass

    # One grammar-reference paragraph for grounding.
    reference = ""
    try:
        words = [w for w in re.sub(r"[^A-Za-z ]", " ", node["title"]).split() if len(w) > 3][:4]
        if words:
            like = "%" + "%".join(words[:2]) + "%"
            r = conn.execute(
                "SELECT summary FROM grammar_reference WHERE summary LIKE ? LIMIT 1",
                (like,)).fetchone()
            reference = (r["summary"] or "")[:800] if r else ""
    except Exception:
        pass

    topic = {"node_id": node["id"], "title": node["title"], "category": node["category"],
             "level": node["level"], "description": node["description"] or ""}

    # Curriculum fallback drills (answers stay server-side; grade via /progress).
    fallback_drills = []
    try:
        for r in conn.execute("""
            SELECT id, question_type, question_text, options_json
            FROM hebrew_practice_items WHERE node_id=? ORDER BY id ASC LIMIT 5
        """, (node_id,)).fetchall():
            try:
                options = json.loads(r["options_json"]) if r["options_json"] else []
            except (TypeError, json.JSONDecodeError):
                options = []
            fallback_drills.append({
                "id": r["id"], "node_id": node_id, "question_type": r["question_type"],
                "question_text": r["question_text"], "options": options or [],
            })
    except Exception:
        pass
    conn.close()

    explanation = (content.get("explanation") or "").strip() or topic["description"]
    key_points = content.get("key_points") or []
    worked = content.get("worked_examples") or []
    examples = [{"hebrew": w.get("hebrew", ""), "gloss": w.get("gloss", ""),
                 "note": w.get("answer", "")} for w in worked[:3]
                if isinstance(w, dict)] or \
               [{"hebrew": k["hebrew"], "gloss": k["gloss"], "note": "known word"} for k in known[:3]]

    # One LLM attempt; anything wrong → curriculum fallback.
    source = "curriculum"
    llm_drills = []
    try:
        from web.lib.llm_provider import ProviderRouter
        router = ProviderRouter()
        prompt = (
            f"Teach this Biblical Hebrew topic: {topic['title']} ({topic['category']}).\n"
            f"Reference: {(reference or explanation)[:600]}\n"
            f"Key points: {'; '.join(key_points[:4])}\n"
            f"Learner already knows: {', '.join(k['hebrew'] + ' (' + k['gloss'] + ')' for k in known[:8]) or 'nothing yet'}.\n"
            + (f"Warn: easily confused with {', '.join(c['title'] for c in confused[:2])}.\n" if confused else "")
            + "Return ONLY JSON: {\"explanation\": str (<=120 words, use the known words), "
              "\"key_points\": [str x3], "
              "\"examples\": [{\"hebrew\": str, \"gloss\": str, \"note\": str} x3], "
              "\"check\": [{\"question\": str, \"options\": [str x4], \"answer_index\": int, \"why\": str} x3]}."
        )
        resp = await router.complete({
            "model": router.default_model, "temperature": 0.3, "max_tokens": 900,
            "messages": [
                {"role": "system", "content": "You are a Biblical Hebrew tutor. Return only valid JSON."},
                {"role": "user", "content": prompt},
            ],
        })
        text = (resp.get("choices", [{}])[0].get("message", {}).get("content") or "").strip()
        text = re.sub(r"^```(?:json)?|```$", "", text.strip()).strip()
        lesson_json = json.loads(text)
        if (isinstance(lesson_json.get("explanation"), str)
                and isinstance(lesson_json.get("check"), list) and lesson_json["check"]):
            valid = True
            for q in lesson_json["check"]:
                opts = q.get("options") or []
                ai = q.get("answer_index")
                if not (isinstance(q.get("question"), str) and len(opts) == 4
                        and isinstance(ai, int) and 0 <= ai < 4):
                    valid = False
                    break
            if valid and isinstance(lesson_json.get("examples"), list):
                explanation = lesson_json["explanation"][:1200]
                key_points = [str(k)[:200] for k in lesson_json.get("key_points", [])[:3]]
                examples = lesson_json["examples"][:3]
                llm_drills = [{
                    "id": None, "node_id": node_id, "question_type": "multiple_choice",
                    "question_text": q["question"], "options": q["options"],
                    "answer_index": q["answer_index"], "why": q.get("why", ""),
                } for q in lesson_json["check"][:3]]
                source = "llm"
    except Exception:
        pass

    return {"ok": True, "data": {
        "topic": topic, "source": source, "explanation": explanation,
        "key_points": key_points[:4], "examples": examples[:3],
        "drills": llm_drills or fallback_drills,
        "knowledge_used": {"known_words": len(known), "confused_with": confused},
    }}


@router.post("/api/v1/hebrew/session-summary")
def post_hebrew_session_summary(body: dict, authorization: str = Header("")):
    """Persist an LLM-readable knowledge-state snapshot after a study session.

    Rolls current mastery/due/weakness into tutor_memory
    (key hebrew_knowledge_state) so guided lessons start with context.
    Fire-and-forget from the client on review completion.
    """
    from web.lib.hebrew_session_summary import (
        summarize_hebrew_session, write_session_summary)
    session_token = _session_token_from_header(authorization) or body.get("session_token", "")
    user_id = _require_hebrew_user(body.get("user_id", "default"), session_token)
    if not MEM_DB.exists():
        raise HTTPException(404, "Hebrew DB not found")
    conn = sqlite3.connect(str(MEM_DB))
    try:
        summary = summarize_hebrew_session(conn, user_id)
        result = write_session_summary(conn, user_id, summary)
    finally:
        conn.close()
    return {"ok": True, "data": {"summary": summary, **result}}


# ── Directed practice queues (P2-B modes) ─────────────────────────────
# Queue sources for cloze / two-way translation / visual-only. Every item
# rates through an existing FSRS path (progress for cloze answers,
# fsrs/review for directed card modes) — no second scheduler.

CLOZE_BLANK = "______"


def _due_mode_rows(conn, user_id: str, modes: tuple, limit: int):
    """Due hebrew_review_state rows restricted to the given card modes.
    L1: same learn-ahead window as the main queue so relearn cards
    resurface in directed modes this session."""
    placeholders = ",".join("?" for _ in modes)
    return conn.execute(f"""
        SELECT s.node_id, s.card_mode, s.stability, s.difficulty, s.due,
               n.title, n.level, n.category
        FROM hebrew_review_state s
        JOIN hebrew_nodes n ON n.id=s.node_id
        WHERE s.user_id=? AND s.card_mode IN ({placeholders})
          AND s.due <= datetime('now','localtime','+{LEARN_AHEAD_MIN} minutes')
        ORDER BY s.due ASC LIMIT ?
    """, (user_id, *modes, limit)).fetchall()


def _new_practice_nodes(conn, user_id: str, limit: int, exclude=(),
                        cloze_only: bool = False, qtype: str = ""):
    """Least-practiced nodes as fresh cards (a new mode has no rows yet)."""
    want = qtype or ("cloze" if cloze_only else "")
    if want == "verse_dictation":
        cloze_filter = ("AND EXISTS (SELECT 1 FROM hebrew_practice_items p"
                        " WHERE p.node_id=n.id AND p.question_type='dictation'"
                        " AND p.question_text LIKE '🎧 Verse dictation%')")
    else:
        cloze_filter = ("AND EXISTS (SELECT 1 FROM hebrew_practice_items p"
                        f" WHERE p.node_id=n.id AND p.question_type='{want}')"
                        if want else "")
    rows = conn.execute(f"""
        SELECT n.id, n.title, n.level, n.category,
               COALESCE(p.attempts, 0) as attempts
        FROM hebrew_nodes n
        LEFT JOIN hebrew_progress p
          ON p.user_id=? AND p.node_id=n.id
        WHERE 1=1 {cloze_filter}
        ORDER BY attempts ASC, n.id ASC LIMIT ?
    """, (user_id, max(limit * 3, limit))).fetchall()
    excluded = set(exclude or ())
    return [r for r in rows if r["id"] not in excluded][:limit]


def _cloze_items_for_node(conn, node_id: str):
    return conn.execute("""
        SELECT id, question_text,
               COALESCE(correct_answer, '') as correct_answer
        FROM hebrew_practice_items
        WHERE node_id=? AND question_type='cloze' ORDER BY id ASC
    """, (node_id,)).fetchall()


def _parse_cloze_item(question_text: str):
    """Locate the blank in a cloze prompt.

    The answer itself stays server-side (correct_answer column, graded via
    /hebrew/progress); the client gets prompt + blank geometry for
    explicit reveal.
    """
    prompt = question_text or ""
    start = prompt.find(CLOZE_BLANK)
    return {
        "prompt": prompt,
        "blank_start": start,
        "blank_length": len(CLOZE_BLANK) if start >= 0 else 0,
    }


@router.get("/api/v1/hebrew/cloze/next")
def get_cloze_next(user_id: str = "default", limit: int = 10, day: str = "",
                   session_token: str = "", authorization: str = Header("")):
    """Due-node cloze deletion cards with deterministic target metadata.

    Same calendar day + same node → same question (stable target word,
    stable blank). Answer stays server-side; rate via
    POST /api/v1/hebrew/progress {node_id, question_id, answer}.
    """
    user_id = _require_hebrew_user(user_id, session_token)
    try:
        day_str = datetime.date.fromisoformat(day).isoformat() if day else None
    except ValueError:
        day_str = None
    day_str = day_str or datetime.datetime.now(datetime.timezone.utc).date().isoformat()
    conn = sqlite3.connect(str(MEM_DB))
    conn.row_factory = sqlite3.Row
    try:
        ensure_hebrew_schema_once()
        # Cloze answers rate through /hebrew/progress, which schedules the
        # general ('') FSRS row — so cloze due-ness keys off '' rows.
        due_nodes = [r["node_id"] for r in _due_mode_rows(
            conn, user_id, ("",), max(1, min(limit, 50)) * 2)]
        if not due_nodes:
            due_nodes = [r["id"] for r in _new_practice_nodes(
                conn, user_id, max(1, min(limit, 50)), cloze_only=True)]
        cards = []
        seen_nodes = set()
        for node_id in due_nodes:
            items = _cloze_items_for_node(conn, node_id)
            if not items:
                continue
            digest = hashlib.sha256(f"{day_str}:{node_id}".encode()).hexdigest()
            item = items[int(digest, 16) % len(items)]
            meta = _parse_cloze_item(item["question_text"])
            if meta["blank_start"] < 0 or not item["correct_answer"].strip():
                continue
            seen_nodes.add(node_id)
            cards.append({
                "node_id": node_id, "question_id": item["id"],
                "date": day_str, **meta,
            })
            if len(cards) >= max(1, min(limit, 50)):
                break
        # Due nodes without cloze items (or none due): top up from
        # least-practiced nodes that actually have cloze cards.
        if len(cards) < max(1, min(limit, 50)):
            for n in _new_practice_nodes(conn, user_id,
                                         max(1, min(limit, 50)) - len(cards),
                                         exclude=seen_nodes, cloze_only=True):
                items = _cloze_items_for_node(conn, n["id"])
                if not items:
                    continue
                digest = hashlib.sha256(
                    f"{day_str}:{n['id']}".encode()).hexdigest()
                item = items[int(digest, 16) % len(items)]
                meta = _parse_cloze_item(item["question_text"])
                if meta["blank_start"] < 0 or not item["correct_answer"].strip():
                    continue
                cards.append({
                    "node_id": n["id"], "question_id": item["id"],
                    "date": day_str, **meta,
                })
    finally:
        conn.close()
    return {"ok": True, "data": {"date": day_str, "cards": cards,
                                 "count": len(cards)}}


@router.get("/api/v1/hebrew/translation/next")
def get_translation_next(user_id: str = "default", limit: int = 10,
                         session_token: str = "", authorization: str = Header("")):
    """Two-way translation queue: forward + reverse card modes scheduled as
    distinct FSRS rows. Rate via POST /api/v1/hebrew/fsrs/review
    {node_id, rating, card_mode: 'forward'|'reverse'}."""
    user_id = _require_hebrew_user(user_id, session_token)
    conn = sqlite3.connect(str(MEM_DB))
    conn.row_factory = sqlite3.Row
    try:
        ensure_hebrew_schema_once()
        rows = _due_mode_rows(conn, user_id, ("forward", "reverse"),
                              max(1, min(limit, 50)))
        cards = [{
            "node_id": r["node_id"], "title": r["title"],
            "level": r["level"], "category": r["category"],
            "direction": r["card_mode"], "is_new": False,
            "stability": r["stability"], "due": r["due"],
        } for r in rows]
        if len(cards) < max(1, min(limit, 50)):
            seen = {r["node_id"] for r in rows}
            for n in _new_practice_nodes(conn, user_id,
                                         max(1, min(limit, 50)) - len(cards),
                                         exclude=seen):
                cards.append({
                    "node_id": n["id"], "title": n["title"],
                    "level": n["level"], "category": n["category"],
                    "direction": "forward", "is_new": True,
                    "stability": None, "due": None,
                })
    finally:
        conn.close()
    return {"ok": True, "data": {"cards": cards, "count": len(cards)}}


@router.get("/api/v1/hebrew/visual/next")
def get_visual_next(user_id: str = "default", limit: int = 10,
                    session_token: str = "", authorization: str = Header("")):
    """Hebrew-only visual queue: distinct 'visual_only' FSRS rows (no
    transliteration, no audio cue — explicit client-side reveal; screen
    readers use the node title as the accessible name). Rate via
    POST /api/v1/hebrew/fsrs/review {node_id, rating,
    card_mode: 'visual_only'}."""
    user_id = _require_hebrew_user(user_id, session_token)
    conn = sqlite3.connect(str(MEM_DB))
    conn.row_factory = sqlite3.Row
    try:
        ensure_hebrew_schema_once()
        rows = _due_mode_rows(conn, user_id, ("visual_only",),
                              max(1, min(limit, 50)))
        cards = [{
            "node_id": r["node_id"], "title": r["title"],
            "level": r["level"], "category": r["category"],
            "is_new": False, "stability": r["stability"], "due": r["due"],
            "a11y_name": r["title"],
        } for r in rows]
        if len(cards) < max(1, min(limit, 50)):
            seen = {r["node_id"] for r in rows}
            for n in _new_practice_nodes(conn, user_id,
                                         max(1, min(limit, 50)) - len(cards),
                                         exclude=seen):
                cards.append({
                    "node_id": n["id"], "title": n["title"],
                    "level": n["level"], "category": n["category"],
                    "is_new": True, "stability": None, "due": None,
                    "a11y_name": n["title"],
                })
    finally:
        conn.close()
    return {"ok": True, "data": {"cards": cards, "count": len(cards)}}


@router.get("/api/v1/hebrew/daily-session")
def get_hebrew_daily_session(user_id: str = "default", limit: int = 20,
                             session_token: str = "", authorization: str = Header("")):
    """One study session, composed (R4b: the Room's backend).

    Due reviews interleaved across all modes (the existing queue, with its
    learn-ahead, suspend, and level-gate filters) + new cards to the daily
    cap + one authentic verse block: the verse most represented among the
    due items, with text and read-along audio. The client renders the verse
    block, runs due + new practice through existing quiz surfaces, and
    closes with the session summary — one room instead of twelve doors.
    Mix enforcement (R5) lands here once measured.
    """
    user_id = _resolve_hebrew_read_user(user_id, session_token, authorization)
    q = get_hebrew_review_queue(user_id=user_id, limit=max(1, min(limit, 50)),
                                session_token=session_token,
                                authorization=authorization if isinstance(authorization, str) else "")
    data = q.get("data", {}) if isinstance(q, dict) else {}
    node_ids: list = []
    for r in data.get("reviews", []):
        if r.get("type") == "compressed":
            node_ids += [i.get("node_id") for i in (r.get("items") or []) if i.get("node_id")]
        elif r.get("node_id"):
            node_ids.append(r["node_id"])
    verse_block = None
    if node_ids and MEM_DB.exists():
        conn = sqlite3.connect(str(MEM_DB))
        conn.row_factory = sqlite3.Row
        try:
            from collections import Counter
            counts: Counter = Counter()
            titles: dict = {}
            for (nid, cj) in conn.execute(
                    f"SELECT node_id, content_json FROM hebrew_lessons WHERE node_id IN "
                    f"({','.join('?' for _ in set(node_ids))})",
                    tuple(set(node_ids))).fetchall():
                try:
                    v = (json.loads(cj or "{}")).get("verse_example")
                except (TypeError, json.JSONDecodeError):
                    v = None
                if v:
                    counts[v] += 1
                    titles.setdefault(v, []).append(nid)
            if counts:
                ref, _ = counts.most_common(1)[0]
                try:
                    scrip = get_db()
                    book, ch, vn = ref.split(".")
                    row = scrip.execute(
                        "SELECT text_hebrew, text_english FROM verses"
                        " WHERE book_id=? AND chapter=? AND verse=?",
                        (book, int(ch), int(vn))).fetchone()
                    scrip.close()
                    if row and (row[0] or "").strip():
                        verse_block = {"verse_ref": ref, "node_ids": titles[ref][:8],
                                       "text_hebrew": row[0], "text_english": row[1],
                                       "audio_url": f"/api/v1/audio/play/{ref}"}
                except Exception:
                    pass
        finally:
            conn.close()
    new_cards = [r for r in data.get("reviews", [])
                 if r.get("scheduler") == "new" or r.get("is_new")]
    return {"ok": True, "data": {
        "reviews": data.get("reviews", []),
        "due_count": data.get("due_count", 0),
        "new_cards_available": data.get("new_cards", 0),
        "verse_block": verse_block,
        "desired_retention": data.get("desired_retention"),
    }}


@router.get("/api/v1/hebrew/dictation/next")
def get_dictation_next(user_id: str = "default", limit: int = 10,
                       session_token: str = "", authorization: str = Header("")):
    """Word-level dictation queue: hear the word, type the form (R3).

    The prompt carries NO text answer — only an audio_url (node-id based,
    so the surface never leaks in the URL) plus question_id. Rate via
    POST /api/v1/hebrew/progress {node_id, question_id, answer}, which
    grades the skeleton server-side and writes the '' FSRS row, so
    dictation due-ness keys off '' rows like cloze. Verse-level dictation
    (gloss-cued target in verse audio) waits for word-level retention.
    """
    user_id = _require_hebrew_user(user_id, session_token)
    conn = sqlite3.connect(str(MEM_DB))
    conn.row_factory = sqlite3.Row
    try:
        ensure_hebrew_schema_once()
        due_nodes = [r["node_id"] for r in _due_mode_rows(
            conn, user_id, ("",), max(1, min(limit, 50)) * 2)]
        if not due_nodes:
            due_nodes = [r["id"] for r in _new_practice_nodes(
                conn, user_id, max(1, min(limit, 50)), qtype="dictation")]
        cards = []
        seen_nodes = set()
        for node_id in due_nodes:
            item = conn.execute("""
                SELECT id FROM hebrew_practice_items
                WHERE node_id=? AND question_type='dictation' ORDER BY id LIMIT 1
            """, (node_id,)).fetchone()
            if not item:
                continue
            seen_nodes.add(node_id)
            cards.append({
                "node_id": node_id, "question_id": item["id"],
                "audio_url": f"/api/v1/audio/word/{node_id}",
                "is_new": False,
            })
            if len(cards) >= max(1, min(limit, 50)):
                break
        if len(cards) < max(1, min(limit, 50)):
            for n in _new_practice_nodes(conn, user_id,
                                         max(1, min(limit, 50)) - len(cards),
                                         exclude=seen_nodes, qtype="dictation"):
                item = conn.execute("""
                    SELECT id FROM hebrew_practice_items
                    WHERE node_id=? AND question_type='dictation' ORDER BY id LIMIT 1
                """, (n["id"],)).fetchone()
                if not item:
                    continue
                cards.append({
                    "node_id": n["id"], "question_id": item["id"],
                    "audio_url": f"/api/v1/audio/word/{n['id']}",
                    "is_new": True,
                })
    finally:
        conn.close()
    return {"ok": True, "data": {"cards": cards, "count": len(cards)}}


def _word_dictation_retention(conn, user_id: str):
    """Last-30d accuracy over word-level dictation attempts (None = no data)."""
    try:
        row = conn.execute("""
            SELECT SUM(e.correct), COUNT(*) FROM hebrew_attempt_events e
            JOIN hebrew_practice_items pi ON pi.id = e.question_id
            WHERE e.user_id=? AND pi.question_type='dictation'
              AND pi.question_text NOT LIKE '🎧 Verse dictation%'
              AND e.created_at >= datetime('now','-30 days')
        """, (user_id,)).fetchone()
        if not row or not row[1]:
            return None
        return row[0] / row[1]
    except Exception:
        return None


@router.get("/api/v1/hebrew/verse-dictation/next")
def get_verse_dictation_next(user_id: str = "default", limit: int = 10,
                             unlock: int = 0,
                             session_token: str = "", authorization: str = Header("")):
    """Verse-level dictation queue (R3-verse, opt-in or retention-gated).

    Cards: gloss cue + FULL-VERSE audio (`/api/v1/audio/play/{ref}`);
    the learner segments the target word out of continuous speech.
    Answer is the same skeleton as the word card, graded identically.
    Serving rule (kept, not invented): word-level retention >= 80%, OR
    explicit `unlock=1` (learner opt-in from the UI). The response always
    reports `word_retention` and `gated` so the UI can explain, not hide.
    """
    user_id = _require_hebrew_user(user_id, session_token)
    conn = sqlite3.connect(str(MEM_DB))
    conn.row_factory = sqlite3.Row
    try:
        ensure_hebrew_schema_once()
        retention = _word_dictation_retention(conn, user_id)
        gated = (retention is not None and retention < 0.8) and not unlock
        cards: list = []
        if not gated:
            # Verse-specific pool: only nodes that actually have a verse
            # dictation card (38 Genesis-1 nodes with real audio), not any
            # node with a word card. The generic qtype fallback would serve
            # nodes whose verse card doesn't exist.
            _all_verse_nodes = [r[0] for r in conn.execute(
                "SELECT DISTINCT node_id FROM hebrew_practice_items"
                " WHERE question_type='dictation' AND question_text LIKE '🎧 Verse dictation%'").fetchall()]
            due_nodes = [r["node_id"] for r in _due_mode_rows(
                conn, user_id, ("",), max(1, min(limit, 50)) * 2)
                if r["node_id"] in set(_all_verse_nodes)]
            import re as _re2
            vpat = r"\(([a-z0-9]+\.\d+\.\d+)\)"
            def _gloss_for(node_id: str) -> str:
                try:
                    cj = conn.execute(
                        "SELECT content_json FROM hebrew_lessons WHERE node_id=?",
                        (node_id,)).fetchone()
                    import json as _json
                    return (_json.loads(cj[0] or "{}").get("gloss") or "").strip()
                except Exception:
                    return ""
            seen: set = set()
            for node_id in due_nodes:
                item = conn.execute("""
                    SELECT id, question_text FROM hebrew_practice_items
                    WHERE node_id=? AND question_type='dictation'
                      AND question_text LIKE '🎧 Verse dictation%'
                    ORDER BY id LIMIT 1
                """, (node_id,)).fetchone()
                if not item:
                    continue
                seen.add(node_id)
                vm = _re2.search(vpat, item["question_text"] or "")
                vref = vm.group(1) if vm else None
                cards.append({
                    "node_id": node_id, "question_id": item["id"],
                    "verse_ref": vref, "gloss": _gloss_for(node_id),
                    "audio_url": f"/api/v1/audio/play/{vref}" if vref else None,
                    "is_new": False,
                })
                if len(cards) >= max(1, min(limit, 50)):
                    break
            if len(cards) < max(1, min(limit, 50)):
                for n in _new_practice_nodes(conn, user_id,
                                             max(1, min(limit, 50)) - len(cards),
                                             exclude=seen,
                                             qtype="verse_dictation"):
                    item = conn.execute("""
                        SELECT id, question_text FROM hebrew_practice_items
                        WHERE node_id=? AND question_type='dictation'
                          AND question_text LIKE '🎧 Verse dictation%'
                        ORDER BY id LIMIT 1
                    """, (n["id"],)).fetchone()
                    if not item:
                        continue
                    vm2 = _re2.search(vpat, item["question_text"] or "")
                    vref2 = vm2.group(1) if vm2 else None
                    cards.append({
                        "node_id": n["id"], "question_id": item["id"],
                        "verse_ref": vref2, "gloss": _gloss_for(n["id"]),
                        "audio_url": f"/api/v1/audio/play/{vref2}" if vref2 else None,
                        "is_new": True,
                    })
        return {"ok": True, "data": {"cards": cards,
                                         "count": len(cards),
                                         "word_retention": retention,
                                         "gated": gated}}
    finally:
        conn.close()


# ── Tutor memory surfaces (P2-A) ─────────────────────────────────────
# Thin routes over lib/api/tutor_memory.py: durable learner state with
# staged writes + conflict resolution, session summaries, transcripts,
# and the 'Forget this' surface. Reads/writes use this module's MEM_DB
# (same file lib.config resolves for the chat hydration hook).

def _tutor_conn():
    from lib.api import tutor_memory as _tm
    conn = sqlite3.connect(str(MEM_DB))
    conn.row_factory = sqlite3.Row
    _tm.ensure_tutor_schema(conn)
    return conn


@router.get("/api/v1/hebrew/tutor/memory")
def get_tutor_memory(user_id: str = "default", session_token: str = "",
                     authorization: str = Header("")):
    """Durable tutor memory rows (structured, for UI + audit)."""
    user_id = _require_hebrew_user(user_id, session_token)
    conn = _tutor_conn()
    try:
        rows = conn.execute("""
            SELECT key, value, source, evidence, updated_at FROM tutor_memory
            WHERE user_id=? ORDER BY updated_at DESC
        """, (user_id,)).fetchall()
        staged = conn.execute(
            "SELECT COUNT(*) FROM tutor_memory_staging"
            " WHERE user_id=? AND status='staged'", (user_id,)).fetchone()[0]
    finally:
        conn.close()
    return {"ok": True, "data": {
        "memory": [dict(r) for r in rows], "staged_pending": staged}}


@router.post("/api/v1/hebrew/tutor/stage")
def post_tutor_stage(body: dict, authorization: str = Header("")):
    """Stage a candidate memory. source='learner' (explicit correction)
    auto-promotes; tutor inferences wait for /promote."""
    from lib.api import tutor_memory as _tm
    body = body or {}
    session_token = _session_token_from_header(authorization) or body.get("session_token", "")
    user_id = _require_hebrew_user(body.get("user_id", "default"), session_token)
    try:
        conn = _tutor_conn()
        try:
            out = _tm.stage_note(
                conn, user_id, body.get("key", ""), body.get("value", ""),
                source=body.get("source", "tutor"),
                evidence=body.get("evidence", ""))
        finally:
            conn.close()
    except ValueError as e:
        raise HTTPException(400, str(e))
    return {"ok": True, "data": out}


@router.get("/api/v1/hebrew/tutor/staged")
def get_tutor_staged(user_id: str = "default", session_token: str = "",
                     authorization: str = Header("")):
    """Staged notes awaiting promote/reject (review surface)."""
    user_id = _require_hebrew_user(user_id, session_token)
    conn = _tutor_conn()
    try:
        rows = conn.execute("""
            SELECT id, key, value, source, evidence, status, reason, created_at
            FROM tutor_memory_staging WHERE user_id=?
            ORDER BY id DESC LIMIT 50
        """, (user_id,)).fetchall()
    finally:
        conn.close()
    return {"ok": True, "data": {"staged": [dict(r) for r in rows]}}


@router.post("/api/v1/hebrew/tutor/promote")
def post_tutor_promote(body: dict, authorization: str = Header("")):
    """Conflict-resolve one staged note into durable memory."""
    from lib.api import tutor_memory as _tm
    body = body or {}
    session_token = _session_token_from_header(authorization) or body.get("session_token", "")
    _require_hebrew_user(body.get("user_id", "default"), session_token)
    try:
        staging_id = int(body.get("staging_id", 0))
    except (TypeError, ValueError):
        raise HTTPException(400, "staging_id required")
    conn = _tutor_conn()
    try:
        out = _tm.promote_note(conn, staging_id, reviewer="api")
    finally:
        conn.close()
    return {"ok": True, "data": out}


@router.post("/api/v1/hebrew/tutor/forget")
def post_tutor_forget(body: dict, authorization: str = Header("")):
    """'Forget this' surface: scope = a memory key, or 'all' (durable +
    staging + summaries + transcripts)."""
    from lib.api import tutor_memory as _tm
    body = body or {}
    session_token = _session_token_from_header(authorization) or body.get("session_token", "")
    user_id = _require_hebrew_user(body.get("user_id", "default"), session_token)
    conn = _tutor_conn()
    try:
        out = _tm.forget(conn, user_id, scope=body.get("scope", "all"))
    finally:
        conn.close()
    return {"ok": True, "data": out}


@router.post("/api/v1/hebrew/tutor/summary")
def post_tutor_summary(body: dict, authorization: str = Header("")):
    """Write (or refresh) a session summary rollup."""
    from lib.api import tutor_memory as _tm
    body = body or {}
    session_token = _session_token_from_header(authorization) or body.get("session_token", "")
    user_id = _require_hebrew_user(body.get("user_id", "default"), session_token)
    session_key = (body.get("session_key") or "").strip()
    if not session_key:
        raise HTTPException(400, "session_key required")
    conn = _tutor_conn()
    try:
        _tm.write_summary(conn, session_key, user_id,
                          body.get("summary", ""),
                          int(body.get("turn_count", 0) or 0))
        out = _tm.get_summary(conn, session_key)
    finally:
        conn.close()
    return {"ok": True, "data": out}


@router.get("/api/v1/hebrew/tutor/transcript")
def get_tutor_transcript(session_key: str = "", user_id: str = "default",
                         limit: int = 20, session_token: str = "",
                         authorization: str = Header("")):
    """Raw archived turns for a session (multi-session resume)."""
    from lib.api import tutor_memory as _tm
    user_id = _require_hebrew_user(user_id, session_token)
    if not session_key.strip():
        raise HTTPException(400, "session_key required")
    conn = _tutor_conn()
    try:
        turns = _tm.recent_turns(conn, session_key.strip(),
                                 max(1, min(limit, 100)))
        summary = _tm.get_summary(conn, session_key.strip())
    finally:
        conn.close()
    return {"ok": True, "data": {"session_key": session_key.strip(),
                                 "turns": turns, "summary": summary}}


@router.get("/api/v1/hebrew/prefs")
def get_hebrew_prefs(user_id: str = "default", session_token: str = "",
                     authorization: str = Header("")):
    """Anki-style deck options: daily new-card and review caps."""
    user_id = _resolve_hebrew_read_user(user_id, session_token, authorization)
    if not MEM_DB.exists():
        return {"ok": True, "data": {"new_cards_per_day": 10, "max_reviews_per_day": 100,
                                     "desired_retention": DEFAULT_DESIRED_RETENTION, "goal": ""}}
    conn = sqlite3.connect(str(MEM_DB))
    prefs = read_hebrew_prefs(conn, user_id)
    conn.close()
    return {"ok": True, "data": prefs}


@router.get("/api/v1/hebrew/bootstrap")
def get_hebrew_bootstrap(user_id: str = "default", session_token: str = "",
                         authorization: str = Header(""), queue_limit: int = 1):
    """One-call dashboard bootstrap (perf Track D2): curriculum +
    gamification + prefs + review-queue in a single round trip instead of
    three sequential fetch effects on mount."""
    _resolve_hebrew_read_user(user_id, session_token, authorization)
    auth = authorization if isinstance(authorization, str) else ""
    cur = get_hebrew_curriculum(user_id=user_id, session_token=session_token, authorization=auth)
    gam = get_hebrew_gamification(user_id=user_id, session_token=session_token, authorization=auth)
    prf = get_hebrew_prefs(user_id=user_id, session_token=session_token, authorization=auth)
    que = get_hebrew_review_queue(user_id=user_id, limit=queue_limit,
                                  include_new=False, session_token=session_token,
                                  authorization=auth)
    return {"ok": True, "data": {
        "curriculum": cur["data"] if cur.get("ok") else None,
        "gamification": gam["data"] if gam.get("ok") else None,
        "prefs": prf["data"] if prf.get("ok") else None,
        "queue": que["data"] if que.get("ok") else None,
    }}


# ── Idle-game cross-device sync ──────────────────────────────────────────
# The idle workshop (Ohr, golems, Kavod, upgrades, minigames) lives in
# browser localStorage; mastery/FSRS already sync via user_id. These two
# endpoints make localStorage roam: last-write-wins by server updated_at.
# Pull on mount adopts the server copy only when strictly newer than the
# local lastSeen; pushes stamp server time. Two devices racing: last push
# wins (documented v1, no merge).

IDLE_STATE_MAX_BYTES = 500 * 1024


@router.get("/api/v1/hebrew/idle-state")
def get_hebrew_idle_state(user_id: str = "default", session_token: str = "",
                          authorization: str = Header("")):
    """Fetch this user's synced idle workshop (or {state: null})."""
    user_id = _require_hebrew_user(user_id, session_token or _session_token_from_header(authorization))
    if not MEM_DB.exists():
        return {"ok": True, "data": {"state": None, "updated_at": None}}
    conn = sqlite3.connect(str(MEM_DB))
    ensure_hebrew_schema_once(conn)
    row = conn.execute(
        "SELECT state_json, updated_at FROM hebrew_idle_state WHERE user_id=?",
        (user_id,)).fetchone()
    conn.close()
    if not row:
        return {"ok": True, "data": {"state": None, "updated_at": None}}
    try:
        state = json.loads(row[0])
    except (TypeError, json.JSONDecodeError):
        state = None
    return {"ok": True, "data": {"state": state, "updated_at": row[1]}}


@router.post("/api/v1/hebrew/idle-state")
def post_hebrew_idle_state(body: dict, authorization: str = Header("")):
    """Store this user's idle workshop (last-write-wins)."""
    session_token = _session_token_from_header(authorization) or (body or {}).get("session_token", "")
    user_id = _require_hebrew_user((body or {}).get("user_id", "default"), session_token)
    state = (body or {}).get("state")
    if not isinstance(state, dict):
        raise HTTPException(400, "state must be an object")
    raw = json.dumps(state, ensure_ascii=False)
    if len(raw.encode("utf-8")) > IDLE_STATE_MAX_BYTES:
        raise HTTPException(413, "idle state too large")
    if not MEM_DB.exists():
        raise HTTPException(404, "Hebrew DB not found")
    conn = sqlite3.connect(str(MEM_DB))
    ensure_hebrew_schema_once(conn)
    conn.execute(
        """INSERT INTO hebrew_idle_state (user_id, state_json, updated_at)
           VALUES (?, ?, datetime('now'))
           ON CONFLICT(user_id) DO UPDATE SET
             state_json=excluded.state_json, updated_at=datetime('now')""",
        (user_id, raw))
    conn.commit()
    row = conn.execute(
        "SELECT updated_at FROM hebrew_idle_state WHERE user_id=?", (user_id,)).fetchone()
    conn.close()
    return {"ok": True, "data": {"updated_at": row[0] if row else None}}


def _ensure_analytics_table(conn):
    """Create the analytics table + indexes. Idempotent; safe to call per batch."""
    conn.execute(
        """CREATE TABLE IF NOT EXISTS hebrew_analytics_events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            t INTEGER NOT NULL,
            session TEXT,
            mode TEXT,
            game TEXT,
            type TEXT,
            data TEXT
        )"""
    )
    conn.execute("CREATE INDEX IF NOT EXISTS idx_hebrew_analytics_type ON hebrew_analytics_events(type)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_hebrew_analytics_t ON hebrew_analytics_events(t)")


def _safe_epoch(value) -> int:
    """Client-supplied timestamp → a finite int, else 0. Never raises."""
    try:
        f = float(value)
    except (TypeError, ValueError):
        return 0
    if f != f or f in (float("inf"), float("-inf")) or abs(f) > 1e15:
        return 0
    return int(f)


@router.post("/api/v1/hebrew/analytics")
def post_hebrew_analytics(body: dict):
    """Append client-side game/learning events for balancing analysis.

    Dual-write: JSONL at logs/hebrew-analytics.jsonl (never-fail fallback) plus
    the queryable hebrew_analytics_events table in memorize.db. Fire-and-forget
    from the client; never blocks gameplay and never fails on a bad batch.
    """
    events = (body or {}).get("events") or []
    if not isinstance(events, list) or not events:
        return {"ok": True, "stored": 0, "stored_db": 0}
    batch = [ev for ev in events[:500] if isinstance(ev, dict)]
    path = BASE_DIR / "logs" / "hebrew-analytics.jsonl"
    stored = 0
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        with open(path, "a", encoding="utf-8") as f:
            for ev in batch:
                f.write(json.dumps(ev, ensure_ascii=False) + "\n")
                stored += 1
    except OSError as exc:  # never let telemetry break the app
        log.warning("analytics append failed: %s", exc)

    stored_db = 0
    if batch and MEM_DB.exists():
        conn = None
        try:
            conn = sqlite3.connect(str(MEM_DB))
            ensure_hebrew_schema_once()
            conn.executemany(
                "INSERT INTO hebrew_analytics_events (t, session, mode, game, type, data) VALUES (?,?,?,?,?,?)",
                [
                    (
                        _safe_epoch(ev.get("t")),
                        str(ev.get("session") or ""),
                        str(ev.get("mode") or ""),
                        str(ev.get("game") or ""),
                        str(ev.get("type") or ""),
                        json.dumps(ev.get("data") or {}, ensure_ascii=False),
                    )
                    for ev in batch
                ],
            )
            conn.commit()
            stored_db = len(batch)
        except Exception as exc:  # telemetry must never break the request
            log.warning("analytics db insert failed: %s", exc)
        finally:
            if conn is not None:
                try:
                    conn.close()
                except Exception:
                    pass
    return {"ok": True, "stored": stored, "stored_db": stored_db}


@router.post("/api/v1/hebrew/prefs")
def set_hebrew_prefs(body: dict, authorization: str = Header("")):
    """Save Anki-style deck options (0 = no new cards / unlimited reviews)."""
    session_token = _session_token_from_header(authorization) or (body or {}).get("session_token", "")
    user_id = _require_hebrew_user((body or {}).get("user_id", "default"), session_token)
    try:
        new_cards = max(0, int((body or {}).get("new_cards_per_day", 10)))
        max_reviews = max(0, int((body or {}).get("max_reviews_per_day", 100)))
    except (TypeError, ValueError):
        raise HTTPException(400, "new_cards_per_day and max_reviews_per_day must be integers")
    if not MEM_DB.exists():
        raise HTTPException(404, "Hebrew DB not found")
    conn = sqlite3.connect(str(MEM_DB))
    ensure_hebrew_schema_once()
    if "desired_retention" in (body or {}):
        try:
            retention = float(body["desired_retention"])
        except (TypeError, ValueError):
            conn.close()
            raise HTTPException(400, "desired_retention must be a number 0.70-0.99")
        if not 0.7 <= retention <= 0.99:
            conn.close()
            raise HTTPException(400, "desired_retention must be a number 0.70-0.99")
    else:
        # Absent = keep the stored value (old clients must not reset it).
        retention = read_hebrew_prefs(conn, user_id)["desired_retention"]
    goal = (body or {}).get("goal", None)
    if goal is None:
        goal = read_hebrew_prefs(conn, user_id).get("goal", "")
    elif goal not in ("", *GOAL_CHOICES):
        conn.close()
        raise HTTPException(400, f"goal must be one of {', '.join(GOAL_CHOICES)} or empty")
    conn.execute("""
        INSERT INTO hebrew_prefs (user_id, new_cards_per_day, max_reviews_per_day, desired_retention, goal)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET
            new_cards_per_day=excluded.new_cards_per_day,
            max_reviews_per_day=excluded.max_reviews_per_day,
            desired_retention=excluded.desired_retention,
            goal=excluded.goal
    """, (user_id, new_cards, max_reviews, retention, goal))
    conn.commit()
    conn.close()
    return {"ok": True, "data": {"new_cards_per_day": new_cards, "max_reviews_per_day": max_reviews,
                                 "desired_retention": round(retention, 2), "goal": goal}}


# ── B2: undo-last-review + suspend ─────────────────────────────────────────
# Single-step undo restores the exact prior hebrew_review_state + hebrew_progress
# rows for one (user, node, card_mode). Suspend hides a card (or whole node
# when card_mode='') from the review queue, frontier, and focus lists.
# XP/streak/badges/FIRe credit and append-only attempt events are NOT rewound
# (they audit what happened); only the schedule + mastery counters restore.


def _undo_row_to_response(u) -> dict:
    return {
        "node_id": u["node_id"], "card_mode": u["card_mode"],
        "had_state": bool(u["had_state"]), "had_progress": bool(u["had_progress"]),
    }


@router.post("/api/v1/hebrew/fsrs/undo")
def undo_hebrew_review(body: dict, authorization: str = Header("")):
    """Restore the prior schedule+mastery snapshot for one card (single step)."""
    body = body or {}
    session_token = _session_token_from_header(authorization) or body.get("session_token", "")
    user_id = _require_hebrew_user(body.get("user_id", "default"), session_token)
    node_id = (body.get("node_id", "") or "").strip()
    card_mode = body.get("card_mode", "") or ""
    hebrew = (body.get("hebrew", "") or "").strip()
    lemma = str(body.get("lemma", "") or "").strip()
    if card_mode not in ("", "hearing", "reverse", "forward", "picture", "visual_only", "drill"):
        card_mode = ""
    if not MEM_DB.exists():
        raise HTTPException(404, "Hebrew DB not found")
    conn = sqlite3.connect(str(MEM_DB))
    conn.row_factory = sqlite3.Row
    ensure_hebrew_schema_once(conn)
    if not node_id and hebrew:
        node_id = resolve_hebrew_node(conn, hebrew, lemma)
    if not node_id:
        conn.close()
        raise HTTPException(400, "node_id (or resolvable hebrew) required")
    u = conn.execute(
        "SELECT * FROM hebrew_review_undo WHERE user_id=? AND node_id=? AND card_mode=?",
        (user_id, node_id, card_mode)).fetchone()
    if not u:
        conn.close()
        raise HTTPException(404, "nothing to undo for this card")
    conn.execute("BEGIN IMMEDIATE")
    try:
        if u["had_state"]:
            conn.execute("""
                INSERT INTO hebrew_review_state
                    (user_id,node_id,card_mode,stability,difficulty,due,last_review,last_rating,reps,lapses,learn_step,stability_fast)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
                ON CONFLICT(user_id,node_id,card_mode) DO UPDATE SET
                    stability=excluded.stability,difficulty=excluded.difficulty,due=excluded.due,
                    last_review=excluded.last_review,last_rating=excluded.last_rating,
                    reps=excluded.reps,lapses=excluded.lapses,
                    learn_step=excluded.learn_step,stability_fast=excluded.stability_fast
            """, (user_id, node_id, card_mode, u["prev_stability"], u["prev_difficulty"],
                    u["prev_due"], u["prev_last_review"], u["prev_last_rating"],
                    u["prev_reps"], u["prev_lapses"],
                    u["prev_learn_step"] if "prev_learn_step" in u.keys() else 0,
                    u["prev_stability_fast"] if "prev_stability_fast" in u.keys() else None))
        else:
            conn.execute(
                "DELETE FROM hebrew_review_state WHERE user_id=? AND node_id=? AND card_mode=?",
                (user_id, node_id, card_mode))
        if u["had_progress"]:
            conn.execute("""
                INSERT INTO hebrew_progress
                    (user_id,node_id,mastery,attempts,correct,last_practiced,source)
                VALUES (?,?,?,?,?,?,?)
                ON CONFLICT(user_id,node_id) DO UPDATE SET
                    mastery=excluded.mastery,attempts=excluded.attempts,correct=excluded.correct,
                    last_practiced=excluded.last_practiced,source=excluded.source
            """, (user_id, node_id, u["prev_mastery"], u["prev_attempts"], u["prev_correct"],
                    u["prev_last_practiced"], u["prev_source"] or "practice"))
        else:
            conn.execute(
                "DELETE FROM hebrew_progress WHERE user_id=? AND node_id=?",
                (user_id, node_id))
        conn.execute(
            "DELETE FROM hebrew_review_undo WHERE user_id=? AND node_id=? AND card_mode=?",
            (user_id, node_id, card_mode))
        # The rating un-happened: drop its history row so a future optimizer
        # sees exactly the sequence the scheduler state reflects (Anki parity:
        # undone reviews leave no revlog).
        conn.execute("""
            DELETE FROM hebrew_review_history WHERE id = (
                SELECT id FROM hebrew_review_history
                WHERE user_id=? AND node_id=? AND card_mode=?
                ORDER BY id DESC LIMIT 1)
        """, (user_id, node_id, card_mode))
        conn.commit()
    except Exception:
        conn.rollback()
        conn.close()
        raise
    state = conn.execute(
        "SELECT stability,difficulty,due,last_review,last_rating,reps,lapses FROM hebrew_review_state WHERE user_id=? AND node_id=? AND card_mode=?",
        (user_id, node_id, card_mode)).fetchone()
    prog = conn.execute(
        "SELECT mastery,attempts,correct FROM hebrew_progress WHERE user_id=? AND node_id=?",
        (user_id, node_id)).fetchone()
    conn.close()
    return {"ok": True, "data": {
        "node_id": node_id, "card_mode": card_mode,
        "restored_new_card": state is None,
        "stability": state[0] if state else None, "difficulty": state[1] if state else None,
        "due": state[2] if state else None, "reps": state[5] if state else 0,
        "lapses": state[6] if state else 0,
        "mastery": prog[0] if prog else 0.0, "attempts": prog[1] if prog else 0,
        "correct": prog[2] if prog else 0,
    }}


@router.post("/api/v1/hebrew/suspend")
def suspend_hebrew_card(body: dict, authorization: str = Header("")):
    """Hide one card direction — or the whole node when card_mode='' — from queues."""
    body = body or {}
    session_token = _session_token_from_header(authorization) or body.get("session_token", "")
    user_id = _require_hebrew_user(body.get("user_id", "default"), session_token)
    node_id = (body.get("node_id", "") or "").strip()
    card_mode = body.get("card_mode", "") or ""
    hebrew = (body.get("hebrew", "") or "").strip()
    lemma = str(body.get("lemma", "") or "").strip()
    if not MEM_DB.exists():
        raise HTTPException(404, "Hebrew DB not found")
    conn = sqlite3.connect(str(MEM_DB))
    ensure_hebrew_schema_once(conn)
    if not node_id and hebrew:
        node_id = resolve_hebrew_node(conn, hebrew, lemma)
    if not node_id:
        conn.close()
        raise HTTPException(400, "node_id (or resolvable hebrew) required")
    if not conn.execute("SELECT 1 FROM hebrew_nodes WHERE id=?", (node_id,)).fetchone():
        conn.close()
        raise HTTPException(400, "Unknown Hebrew node")
    conn.execute(
        "INSERT OR REPLACE INTO hebrew_suspended (user_id,node_id,card_mode) VALUES (?,?,?)",
        (user_id, node_id, card_mode))
    conn.commit()
    conn.close()
    return {"ok": True, "data": {"node_id": node_id, "card_mode": card_mode, "suspended": True}}


@router.post("/api/v1/hebrew/unsuspend")
def unsuspend_hebrew_card(body: dict, authorization: str = Header("")):
    """Restore a suspended card (or whole node) to queues."""
    body = body or {}
    session_token = _session_token_from_header(authorization) or body.get("session_token", "")
    user_id = _require_hebrew_user(body.get("user_id", "default"), session_token)
    node_id = (body.get("node_id", "") or "").strip()
    card_mode = body.get("card_mode", "") or ""
    hebrew = (body.get("hebrew", "") or "").strip()
    lemma = str(body.get("lemma", "") or "").strip()
    if not MEM_DB.exists():
        raise HTTPException(404, "Hebrew DB not found")
    conn = sqlite3.connect(str(MEM_DB))
    ensure_hebrew_schema_once(conn)
    if not node_id and hebrew:
        node_id = resolve_hebrew_node(conn, hebrew, lemma)
    if not node_id:
        conn.close()
        raise HTTPException(400, "node_id (or resolvable hebrew) required")
    conn.execute(
        "DELETE FROM hebrew_suspended WHERE user_id=? AND node_id=? AND card_mode=?",
        (user_id, node_id, card_mode))
    conn.commit()
    conn.close()
    return {"ok": True, "data": {"node_id": node_id, "card_mode": card_mode, "suspended": False}}


@router.get("/api/v1/hebrew/history")
def get_hebrew_history(user_id: str = "default", node_id: str = "",
                       card_mode: str = "", limit: int = 100,
                       session_token: str = "", authorization: str = Header("")):
    """Inspect the append-only per-review log (fitting/ADR substrate).

    Newest first; optionally filtered to one card. Powers future optimizer
    runs and debugging of the schedule — not used by the learner UI."""
    user_id = _resolve_hebrew_read_user(user_id, session_token, authorization)
    if not MEM_DB.exists():
        return {"ok": True, "data": {"history": []}}
    conn = sqlite3.connect(str(MEM_DB))
    conn.row_factory = sqlite3.Row
    ensure_hebrew_schema_once(conn)
    try:
        q = ("SELECT * FROM hebrew_review_history WHERE user_id=?"
             + (" AND node_id=?" if node_id else "")
             + (" AND card_mode=?" if card_mode else "")
             + " ORDER BY id DESC LIMIT ?")
        args: list = [user_id]
        if node_id:
            args.append(node_id)
        if card_mode:
            args.append(card_mode)
        args.append(max(1, min(limit, 1000)))
        rows = conn.execute(q, args).fetchall()
    except Exception:
        rows = []
    conn.close()
    return {"ok": True, "data": {"history": [dict(r) for r in rows]}}


@router.get("/api/v1/hebrew/coverage")
def get_hebrew_coverage(book: str = "", chapter: int = 0,
                        user_id: str = "default", session_token: str = "",
                        authorization: str = Header("")):
    """Known-word coverage for a chapter (LingQ-style readability dial).

    Tokenizes the chapter's pointed OSHB text, resolves each token through
    the same layers as audio review (exact → folded → affix-strip →
    lemma), and reports the share of running tokens whose node is mastered
    (mastery >= 0.8, the unlock threshold). Unknown types come back most-
    frequent first with resolvable node_ids, so the reader can mine them
    one tap at a time through the existing add-word endpoint.
    """
    user_id = _resolve_hebrew_read_user(user_id, session_token, authorization)
    book = (book or "").strip().lower()
    if not book or not chapter:
        raise HTTPException(400, "book and chapter required (e.g. book=gen&chapter=1)")
    if not MEM_DB.exists():
        raise HTTPException(404, "Hebrew DB not found")
    conn = sqlite3.connect(str(MEM_DB))
    conn.row_factory = sqlite3.Row
    ensure_hebrew_schema_once(conn)
    try:
        scrip = get_db()
    except Exception:
        conn.close()
        raise HTTPException(503, "Scripture corpus unavailable")
    data = _chapter_coverage(conn, scrip, user_id, book, int(chapter))
    conn.close()
    if data is None:
        raise HTTPException(404, f"No verses for {book}.{chapter}")
    return {"ok": True, "data": {
        "book": book, "chapter": int(chapter),
        **data,
    }}


# Graded reading ladder (Bullard/ETCBC difficulty, easiest first).
# (node_id, book, chapter, level, title) — mirrors scripts/seed_hebrew_reading.py.
READING_LADDER = [
    ("read_exo11", "exo", 11, 4, "Exodus 11 — The Final Plague"),
    ("read_exo14", "exo", 14, 4, "Exodus 14 — The Red Sea Crossing"),
    ("read_exo24", "exo", 24, 4, "Exodus 24 — The Covenant Ceremony"),
    ("read_num36", "num", 36, 4, "Numbers 36 — Inheritance of Daughters"),
    ("read_deut5", "deu", 5, 4, "Deuteronomy 5 — The Ten Commandments"),
    ("read_deut6", "deu", 6, 4, "Deuteronomy 6 — The Great Commandment"),
    ("read_deut12", "deu", 12, 4, "Deuteronomy 12 — One Place of Worship"),
    ("read_josh4", "josh", 4, 4, "Joshua 4 — The Twelve Stones"),
    ("read_gen47", "gen", 47, 5, "Genesis 47 — Jacob Before Pharaoh"),
    ("read_gen48", "gen", 48, 5, "Genesis 48 — Jacob Blesses Ephraim & Manasseh"),
    ("read_gen1", "gen", 1, 5, "Genesis 1 — The Creation"),
    ("read_gen2", "gen", 2, 5, "Genesis 2 — The Garden of Eden"),
    ("read_gen3", "gen", 3, 5, "Genesis 3 — The Fall"),
    ("read_gen12", "gen", 12, 5, "Genesis 12 — The Call of Abram"),
    ("read_gen22", "gen", 22, 5, "Genesis 22 — The Binding of Isaac"),
    ("read_exo3", "exo", 3, 5, "Exodus 3 — The Burning Bush"),
    ("read_exo12", "exo", 12, 5, "Exodus 12 — The Passover"),
    ("read_exo19", "exo", 19, 5, "Exodus 19 — At Mount Sinai"),
    ("read_exo20", "exo", 20, 5, "Exodus 20 — The Ten Commandments"),
    ("read_1sam1", "1sam", 1, 5, "1 Samuel 1 — Hannah's Prayer"),
    ("read_1sam3", "1sam", 3, 5, "1 Samuel 3 — The Call of Samuel"),
]


@router.get("/api/v1/hebrew/reading-next")
def get_hebrew_reading_next(user_id: str = "default", session_token: str = "",
                             limit: int = 5, authorization: str = Header("")):
    """What you know → what to read next.

    Ranks the graded reading ladder by the learner's own known-word coverage
    (mastery >= 0.8, same threshold as /coverage): ready (>=95%), stretch
    (85-95%, ideal i+1), soon (<85%). Each entry carries its top unknown
    words so the lesson can pre-teach them before reading.
    """
    user_id = _resolve_hebrew_read_user(user_id, session_token, authorization)
    if not MEM_DB.exists():
        raise HTTPException(404, "Hebrew DB not found")
    conn = sqlite3.connect(str(MEM_DB))
    conn.row_factory = sqlite3.Row
    ensure_hebrew_schema_once(conn)
    try:
        mastered = conn.execute(
            "SELECT COUNT(*) FROM hebrew_progress WHERE user_id=? AND mastery>=0.8",
            (user_id,)).fetchone()[0]
    except Exception:
        mastered = 0
    ranked = []
    for node_id, book, chapter, level, title in READING_LADDER:
        try:
            scrip = get_db()
        except Exception:
            break
        try:
            cov = _chapter_coverage(conn, scrip, user_id, book, int(chapter))
        except Exception:
            continue
        if not cov:
            continue
        c = cov.get("coverage", 0.0) or 0.0
        status = "ready" if c >= 0.95 else ("stretch" if c >= 0.85 else "soon")
        unknowns = cov.get("unknown") or []
        ranked.append({
            "node_id": node_id, "book": book, "chapter": int(chapter),
            "level": level, "title": title, "coverage": c,
            "tokens_known": cov.get("tokens_known", 0),
            "tokens_total": cov.get("tokens_total", 0),
            "status": status,
            "pre_teach": [
                {"surface": u.get("surface"), "count": u.get("count"),
                 "node_id": u.get("node_id")} for u in unknowns[:8]
            ],
        })
    conn.close()
    # Sweet spot first: stretch (ideal i+1), then ready, then soon — each by coverage desc.
    order = {"stretch": 0, "ready": 1, "soon": 2}
    ranked.sort(key=lambda r: (order.get(r["status"], 3), -r["coverage"]))
    return {"ok": True, "data": {
        "mastered_nodes": mastered,
        "recommendations": ranked[:max(1, min(limit, 21))],
    }}


@router.post("/api/v1/hebrew/reading-encounter")
def post_hebrew_reading_encounter(body: dict, authorization: str = Header("")):
    """Record a lookup as reading activity, never as an FSRS rating."""
    token = _session_token_from_header(authorization) or body.get("session_token", "")
    user_id = _require_hebrew_user(body.get("user_id", "default"), token)
    surface = body.get("surface")
    verse_id = body.get("verse_id", "")
    action = body.get("action", "tapped")
    if action != "tapped" or not isinstance(surface, str) or not isinstance(verse_id, str):
        raise HTTPException(400, "Expected a tapped word and verse")
    surface = surface.strip()
    if not (re.fullmatch(r"[\u0590-\u05ff]{1,96}", surface) and
            re.fullmatch(r"[a-zA-Z0-9_]{1,16}\.\d{1,3}\.\d{1,3}", verse_id)):
        raise HTTPException(400, "Invalid Hebrew word or verse reference")
    if not MEM_DB.exists():
        raise HTTPException(404, "Hebrew DB not found")
    with contextlib.closing(sqlite3.connect(str(MEM_DB))) as conn, conn:
        conn.row_factory = sqlite3.Row
        node_id = resolve_hebrew_node(conn, surface)
        conn.execute("""
            CREATE TABLE IF NOT EXISTS hebrew_reading_lookups (
                user_id TEXT NOT NULL, verse_id TEXT NOT NULL, word TEXT NOT NULL,
                day TEXT NOT NULL, node_id TEXT,
                PRIMARY KEY (user_id, verse_id, word, day)
            )
        """)
        conn.execute("""
            INSERT OR IGNORE INTO hebrew_reading_lookups (user_id, verse_id, word, day, node_id)
            VALUES (?, ?, ?, date('now'), ?)
        """, (user_id, verse_id, _anki_fold(surface), node_id or None))
    return {"ok": True, "data": {"node_id": node_id, "verse_id": verse_id, "action": action}}


def _chapter_coverage(conn, scrip, user_id: str, book: str, chapter: int):
    """Known-word coverage for one chapter (shared by the dial + milestones).

    Returns None when the chapter has no verses. Caller owns both
    connections (scripture conn is closed here after reading)."""
    try:
        rows = scrip.execute(
            "SELECT text_hebrew FROM verses WHERE book_id=? AND chapter=? ORDER BY verse",
            (book, int(chapter))).fetchall()
    except Exception:
        rows = []
    try:
        scrip.close()
    except Exception:
        pass
    if not rows:
        return None
    # Tokenize like the cloze seeder (drop / morpheme separators in-word).
    counts: dict = {}
    first_seen: dict = {}
    for (heb,) in rows:
        for chunk in (heb or "").split():
            tok = chunk.replace("/", "").strip()
            if not tok:
                continue
            folded = _anki_fold(tok)
            if not folded:
                continue
            counts[folded] = counts.get(folded, 0) + 1
            first_seen.setdefault(folded, tok)
    resolved: dict = {}
    for folded in counts:
        nid = resolve_hebrew_node(conn, first_seen[folded])
        resolved[folded] = nid or ""
    mastery_by: dict = {}
    nids = sorted({n for n in resolved.values() if n})
    if nids:
        placeholders = ",".join("?" for _ in nids)
        for nid, m in conn.execute(
            f"SELECT node_id, mastery FROM hebrew_progress WHERE user_id=? AND node_id IN ({placeholders})",
            (user_id, *nids)).fetchall():
            mastery_by[nid] = m or 0.0
    total = sum(counts.values())
    known = 0
    unknown: list = []
    for folded, n in sorted(counts.items(), key=lambda kv: -kv[1]):
        nid = resolved.get(folded, "")
        if nid and mastery_by.get(nid, 0.0) >= 0.8:
            known += n
        else:
            unknown.append({"surface": first_seen[folded], "folded": folded,
                            "count": n, "node_id": nid or None})
    known_folded = sorted(f for f in counts
                          if (resolved.get(f, "") and
                              mastery_by.get(resolved[f], 0.0) >= 0.8))
    return {
        "tokens_total": total, "tokens_known": known,
        "coverage": round(known / total, 3) if total else 0.0,
        "types_total": len(counts),
        "types_known": len(counts) - len(unknown),
        "unknown": unknown[:25],
        # Full known-type list so readers can color tokens from the same
        # mastery state the scheduler uses (one "known", not two).
        "known_folded": known_folded,
    }


@router.get("/api/v1/hebrew/profile")
def get_hebrew_profile(user_id: str = "default", session_token: str = "",
                        authorization: str = Header("")):
    """The learner, at a glance (P1 of the language-system plan).

    Per-skill practiced/mastered mass, frontier level, 30d production
    ratio + retention, pacing prefs + goal. Computed from existing tables;
    nothing new is stored except the goal (in hebrew_prefs). Frontends
    render this instead of re-deriving it per surface.
    """
    user_id = _resolve_hebrew_read_user(user_id, session_token, authorization)
    if not MEM_DB.exists():
        return {"ok": True, "data": {"skills": []}}
    conn = sqlite3.connect(str(MEM_DB))
    conn.row_factory = sqlite3.Row
    ensure_hebrew_schema_once(conn)
    prefs = read_hebrew_prefs(conn, user_id)
    skills = []
    try:
        for r in conn.execute("""
            SELECT n.category AS category, COUNT(*) AS practiced,
                   ROUND(AVG(p.mastery), 3) AS avg_mastery,
                   SUM(CASE WHEN p.mastery >= 0.8 THEN 1 ELSE 0 END) AS mastered
            FROM hebrew_progress p JOIN hebrew_nodes n ON n.id=p.node_id
            WHERE p.user_id=? GROUP BY n.category ORDER BY practiced DESC
        """, (user_id,)).fetchall():
            skills.append({"category": r["category"], "practiced": r["practiced"],
                           "avg_mastery": r["avg_mastery"] or 0.0,
                           "mastered": r["mastered"] or 0})
    except Exception:
        pass
    try:
        due_by_cat = {r[0]: r[1] for r in conn.execute("""
            SELECT n.category, COUNT(DISTINCT s.node_id)
            FROM hebrew_review_state s JOIN hebrew_nodes n ON n.id=s.node_id
            WHERE s.user_id=? AND s.due <= datetime('now','localtime')
            GROUP BY n.category""", (user_id,)).fetchall()}
    except Exception:
        due_by_cat = {}
    for sk in skills:
        sk["due"] = due_by_cat.get(sk["category"], 0)
    prod = {"production": 0, "total": 0, "rate": None}
    ret = {"attempts": 0, "correct": 0, "rate": None}
    try:
        for _mode, qtype, n, c in conn.execute("""
            SELECT e.mode, pi.question_type, COUNT(*), SUM(e.correct)
            FROM hebrew_attempt_events e
            LEFT JOIN hebrew_practice_items pi ON pi.id=e.question_id
            WHERE e.user_id=? AND e.created_at >= datetime('now','-30 days')
            GROUP BY e.mode, pi.question_type""", (user_id,)).fetchall():
            ret["attempts"] += n or 0
            ret["correct"] += c or 0
            prod["total"] += n or 0
            if (qtype or "") in PRODUCTION_QUESTION_TYPES:
                prod["production"] += n or 0
        if ret["attempts"]:
            ret["rate"] = round(ret["correct"] / ret["attempts"], 3)
        if prod["total"]:
            prod["rate"] = round(prod["production"] / prod["total"], 3)
    except Exception:
        pass
    try:
        frontier_level = _max_frontier_level(conn, user_id)
    except Exception:
        frontier_level = 1
    milestones = _learner_milestones(conn, user_id)
    conn.close()
    return {"ok": True, "data": {
        "skills": skills,
        "frontier_level": frontier_level,
        "production_ratio_30d": prod,
        "retention_30d": ret,
        "pacing": {"new_cards_per_day": prefs["new_cards_per_day"],
                     "max_reviews_per_day": prefs["max_reviews_per_day"],
                     "desired_retention": prefs["desired_retention"]},
        "goal": prefs.get("goal", ""),
        "goal_choices": list(GOAL_CHOICES),
        "milestones": milestones,
    }}


def _learner_milestones(conn, user_id: str) -> list:
    """Curriculum-grounded achievements (M2 of the language-system plan).

    Pure predicates over stored tables — no new state. Each milestone is
    {id, title, desc, done, progress (0..1), count, total}."""
    out = []

    def mastered_where(where: str, args=(), total_nodes_sql=None, total_args=()):
        try:
            m = conn.execute(
                "SELECT COUNT(*) FROM hebrew_progress p JOIN hebrew_nodes n"
                f" ON n.id=p.node_id WHERE p.user_id=? AND p.mastery >= 0.8 AND {where}",
                (user_id, *args)).fetchone()[0]
            t = conn.execute(total_nodes_sql, total_args).fetchone()[0] if total_nodes_sql else 0
        except Exception:
            return 0, 0
        return m or 0, t or 0

    try:
        practiced = conn.execute(
            "SELECT COUNT(*) FROM hebrew_progress WHERE user_id=? AND attempts > 0",
            (user_id,)).fetchone()[0] or 0
    except Exception:
        practiced = 0
    out.append({"id": "first-steps", "title": "First steps",
                "desc": "Complete your first review.",
                "done": practiced > 0, "progress": 1.0 if practiced else 0.0,
                "count": min(practiced, 1), "total": 1})
    m, t = mastered_where("n.level = 1", (),
                           "SELECT COUNT(*) FROM hebrew_nodes WHERE level = 1", ())
    out.append({"id": "alphabet", "title": "Alphabet conquered",
                "desc": "Master every Level 1 letter.",
                "done": t > 0 and m >= t, "progress": round(m / t, 3) if t else 0.0,
                "count": m, "total": t})
    m, _ = mastered_where("n.category = 'word'", ())
    out.append({"id": "words-100", "title": "100 words strong",
                "desc": "Master 100 vocabulary words.",
                "done": m >= 100, "progress": round(min(m, 100) / 100, 3),
                "count": m, "total": 100})
    m, _ = mastered_where("n.category = 'root'", ())
    out.append({"id": "roots-10", "title": "Root collector",
                "desc": "Master 10 word roots — each unlocks a word family.",
                "done": m >= 10, "progress": round(min(m, 10) / 10, 3),
                "count": m, "total": 10})
    # Genesis 1 readability (LingQ 98% line): computed, corpus-grounded.
    try:
        scrip = get_db()
        cov = _chapter_coverage(conn, scrip, user_id, "gen", 1)
        cov = (cov or {}).get("coverage", 0.0) or 0.0
    except Exception:
        cov = 0.0
    out.append({"id": "genesis-1", "title": "Read Genesis 1",
                "desc": "Know 95% of Genesis 1 running words.",
                "done": cov >= 0.95, "progress": round(min(cov, 0.95) / 0.95, 3),
                "count": round(cov * 100, 1), "total": 95})
    # Graded production reps (parse / dictate), all-time.
    try:
        rows = conn.execute("""
            SELECT pi.question_type, COUNT(*) FROM hebrew_attempt_events e
            JOIN hebrew_practice_items pi ON pi.id = e.question_id
            WHERE e.user_id=? AND e.correct=1 AND pi.question_type IN ('parse','dictation')
            GROUP BY pi.question_type""", (user_id,)).fetchall()
        prod_counts = {r[0]: r[1] for r in rows}
    except Exception:
        prod_counts = {}
    for mid, title, desc in (("parse-10", "Working grammarian",
                              "Parse 10 verb forms correctly."),
                             ("dictation-10", "Sharp ears",
                              "Spell 10 words correctly by ear.")):
        qtype = mid.split("-")[0]
        n = prod_counts.get(qtype, 0)
        out.append({"id": mid, "title": title, "desc": desc,
                    "done": n >= 10, "progress": round(min(n, 10) / 10, 3),
                    "count": n, "total": 10})
    # Distinct study days (append-only review log).
    try:
        days = conn.execute(
            "SELECT COUNT(DISTINCT substr(reviewed_at, 1, 10))"
            " FROM hebrew_review_history WHERE user_id=?",
            (user_id,)).fetchone()[0] or 0
    except Exception:
        days = 0
    out.append({"id": "week-warrior", "title": "Seven-day streak",
                "desc": "Review on 7 different days.",
                "done": days >= 7, "progress": round(min(days, 7) / 7, 3),
                "count": days, "total": 7})
    return out


# ── T1: grounded Socratic tutor (docs/plans/hebrew-tutor-t1-grounded.md) ───
# Every tutor turn is one of ask/correct/explain/done, validated server-side.
# Rules: production before explanation; every factual claim cites a node_id
# and/or verse_ref that exists; corrections write attempt events (same path
# as quizzes, so FSRS sees them); no uncited lecturing — a misbehaving
# model degrades to silence, never to hallucinated teaching.
TUTOR_TURN_KINDS = ("ask", "correct", "explain", "done")


def _tutor_item_for_node(conn, node_id: str):
    """One production item for a node, preferred for tutor asks.

    Production-first (typing/parse/dictation/recall), hardest first — the
    tutor always asks the learner to generate before it explains."""
    row = conn.execute("""
        SELECT id, node_id, question_type, question_text, options_json,
               correct_answer, difficulty
        FROM hebrew_practice_items
        WHERE node_id=? AND question_type IN
            ('typing','parse','dictation','recall','cloze','syntax_parse','discourse_function')
        ORDER BY difficulty DESC LIMIT 1
    """, (node_id,)).fetchone()
    return dict(row) if row else None


def _tutor_pick_node(conn, user_id: str, exclude=()) -> dict | None:
    """Weakest-first node for a tutor production round.

    Order: leeches (8+ lapses) → overdue FSRS rows → weakest mastery with
    production items available. Same signals the Room composer uses, so the
    tutor and the queue never disagree about what needs work."""
    excl = set(exclude or [])
    placeholders = """, """.join("?" for _ in excl) if excl else "''"
    args: list = [user_id, *sorted(excl)]
    # 1. Leeches with a production item available.
    try:
        row = conn.execute(f"""
            SELECT s.node_id FROM hebrew_review_state s
            JOIN hebrew_nodes n ON n.id = s.node_id
            WHERE s.user_id=? AND s.node_id NOT IN ({placeholders})
            GROUP BY s.node_id HAVING SUM(s.lapses) >= ?
            ORDER BY SUM(s.lapses) DESC LIMIT 5
        """, (*args, LEECH_LAPSE_THRESHOLD)).fetchall()
        import random as _r
        cands = [r[0] for r in row if _tutor_item_for_node(conn, r[0])]
        if cands:
            return {"node_id": _r.choice(cands), "reason": "leech"}
    except Exception:
        pass
    # 2. Most overdue FSRS row with a production item.
    try:
        rows = conn.execute(f"""
            SELECT s.node_id, MIN(s.due) FROM hebrew_review_state s
            WHERE s.user_id=? AND s.due <= datetime('now','localtime')
              AND s.node_id NOT IN ({placeholders})
            GROUP BY s.node_id ORDER BY MIN(s.due) LIMIT 10
        """, tuple(args)).fetchall()
        for r in rows:
            if _tutor_item_for_node(conn, r[0]):
                return {"node_id": r[0], "reason": "due"}
    except Exception:
        pass
    # 3. Weakest practiced mastery with a production item.
    try:
        rows = conn.execute(f"""
            SELECT p.node_id FROM hebrew_progress p
            WHERE p.user_id=? AND p.attempts > 0 AND p.mastery < 0.8
              AND p.node_id NOT IN ({placeholders})
            ORDER BY p.mastery ASC LIMIT 10
        """, tuple(args)).fetchall()
        for r in rows:
            if _tutor_item_for_node(conn, r[0]):
                return {"node_id": r[0], "reason": "weakest"}
    except Exception:
        pass
    return None


def _validate_tutor_turn(turn: dict) -> tuple[bool, str]:
    """Server-side template check: unknown shapes are rejected.

    ask: needs a question + node_id (answer stays server-side).
    correct: needs recast + rule + at least one citation.
    explain: every claim needs a citation; uncited text must be phrased
      as a question (ends with '?'). Long uncited declaratives fail.
    done: needs a summary string."""
    if not isinstance(turn, dict):
        return False, "turn must be an object"
    kind = turn.get("kind")
    if kind not in TUTOR_TURN_KINDS:
        return False, f"unknown tutor turn kind: {kind!r}"
    if kind == "ask":
        q = turn.get("question") or ""
        if not isinstance(q, str) or len(q.strip()) < 8:
            return False, "ask turns need a real question"
        if not turn.get("node_id"):
            return False, "ask turns must cite their node_id"
        return True, ""
    if kind == "correct":
        if not (turn.get("recast") or "").strip():
            return False, "correct turns need a recast"
        if not (turn.get("rule") or "").strip():
            return False, "correct turns need a one-line rule"
        cites = turn.get("citations") or []
        if not isinstance(cites, list) or not any(
                (c.get("node_id") or c.get("verse_ref")) for c in cites if isinstance(c, dict)):
            return False, "correct turns need at least one node_id or verse_ref citation"
        return True, ""
    if kind == "explain":
        text = turn.get("text") or ""
        if not isinstance(text, str) or len(text.split()) > 150:
            return False, "explain turns are <=150 words"
        cites = turn.get("citations") or []
        has_cite = isinstance(cites, list) and any(
            (c.get("node_id") or c.get("verse_ref")) for c in cites if isinstance(c, dict))
        # Uncited text may only ask, never assert: split into sentences;
        # any declarative sentence longer than a short prompt fails.
        import re as _re
        sentences = [s.strip() for s in _re.split(r"(?<=[.!?])\s+", text.strip()) if s.strip()]
        long_asserts = [s for s in sentences
                        if not s.endswith("?") and len(s.split()) > 12]
        if long_asserts and not has_cite:
            return False, "explain turns need citations for assertions"
        return True, ""
    # done
    if not (turn.get("summary") or "").strip():
        return False, "done turns need a summary"
    return True, ""


@router.post("/api/v1/hebrew/tutor/turn")
async def post_hebrew_tutor_turn(body: dict, authorization: str = Header("")):
    """One grounded Socratic tutor turn (T1).

    Body: {mode: 'ask'|'correct'|'explain'|'done', node_id?, verse_ref?,
           answer?, question_id?, session_key?}.
    - ask: server picks the weakest node with a production item, returns
      the question WITHOUT the answer (same no-leak guarantee as quiz
      endpoints). Production-first: the learner generates before any
      explanation.
    - correct: grades `answer` with the same graders as quiz paths,
      writes an attempt event (FSRS sees it), returns recast + one-line
      rule + citations. Falls back to curriculum data when the LLM is
      unreachable.
    - explain: an LLM explanation constrained to cited content, validated
      by the cite-or-question rule; curriculum fallback on failure.
    - done: session summary + what the scheduler says is due next.
    """
    body = body or {}
    session_token = _session_token_from_header(authorization) or body.get("session_token", "")
    user_id = _require_hebrew_user(body.get("user_id", "default"), session_token)
    mode = (body.get("mode") or "ask").strip()
    if mode not in TUTOR_TURN_KINDS:
        raise HTTPException(400, f"mode must be one of {', '.join(TUTOR_TURN_KINDS)}")
    if not MEM_DB.exists():
        raise HTTPException(404, "Hebrew DB not found")
    conn = sqlite3.connect(str(MEM_DB))
    conn.row_factory = sqlite3.Row
    ensure_hebrew_schema_once(conn)
    try:
        if mode == "ask":
            return _tutor_ask(conn, user_id, body)
        if mode == "correct":
            return _tutor_correct(conn, user_id, body, session_token)
        if mode == "explain":
            return await _tutor_explain(conn, user_id, body)
        return _tutor_done(conn, user_id, body)
    finally:
        conn.close()


def _tutor_node_lesson(conn, node_id: str) -> dict:
    """Lesson content_json for citations (title, explanation slice)."""
    try:
        row = conn.execute(
            "SELECT content_json FROM hebrew_lessons WHERE node_id=?", (node_id,)).fetchone()
        import json as _json
        return _json.loads(row[0] or "{}") if row else {}
    except Exception:
        return {}


def _tutor_ask(conn, user_id: str, body: dict):
    node_id = (body.get("node_id") or "").strip()
    if node_id:
        if not conn.execute("SELECT 1 FROM hebrew_nodes WHERE id=?", (node_id,)).fetchone():
            raise HTTPException(400, "Unknown Hebrew node")
        item = _tutor_item_for_node(conn, node_id)
        if not item:
            raise HTTPException(409, "node has no production item to ask")
        reason = "requested"
    else:
        pick = _tutor_pick_node(conn, user_id, (body.get("exclude") or []))
        if not pick:
            return {"ok": True, "data": {"kind": "done",
                                             "summary": "Nothing due — review queue is clear."}}
        node_id = pick["node_id"]
        reason = pick["reason"]
        item = _tutor_item_for_node(conn, node_id)
    lesson = _tutor_node_lesson(conn, node_id)
    verse_ref = lesson.get("verse_example") or None
    turn = {"kind": "ask",
            "question": item["question_text"],
            "question_id": item["id"],
            "question_type": item["question_type"],
            "options": [],
            "node_id": node_id,
            "verse_ref": verse_ref,
            "prompt": f"Your turn — answer from memory, then I'll correct. ({reason} review.)"}
    ok, why = _validate_tutor_turn(turn)
    if not ok:  # pragma: no cover - constructor bug guard
        raise HTTPException(500, f"internal turn failed validation: {why}")
    return {"ok": True, "data": turn}


def _tutor_correct(conn, user_id: str, body: dict, session_token: str = ""):
    node_id = (body.get("node_id") or "").strip()
    question_id = body.get("question_id")
    answer = body.get("answer", "")
    if not node_id or question_id is None:
        raise HTTPException(400, "node_id and question_id required")
    row = conn.execute("""
        SELECT question_type, options_json, correct_answer, explanation
        FROM hebrew_practice_items WHERE id=? AND node_id=?
    """, (question_id, node_id)).fetchone()
    if not row:
        raise HTTPException(400, "question_id does not match node_id")
    try:
        options = json.loads(row[0]["options_json"] or "[]") if False else None
    except Exception:
        options = None
    try:
        options = json.loads(row["options_json"] or "[]") if row["options_json"] else []
    except (TypeError, json.JSONDecodeError):
        options = []
    qtype, expected = row["question_type"], row["correct_answer"]
    if qtype == "parse":
        correct = _parse_matches(answer, expected)
    else:
        correct = _hebrew_quiz_answer_matches(answer, expected, qtype, options)
    # The attempt event: FSRS sees tutor corrections exactly like quiz answers.
    _record_attempt_event(conn, user_id, node_id, question_id, answer, correct,
                          mode="tutor", evaluator_version=HEBREW_GRADER_VERSION + "+tutor")
    # Lesson-loop FSRS feed, same path as quiz answers ('' general row).
    rating = 3 if correct else 1
    retention = read_hebrew_prefs(conn, user_id).get("desired_retention", DEFAULT_DESIRED_RETENTION)
    state = conn.execute(
        "SELECT stability, difficulty, reps, lapses, last_review, stability_fast FROM hebrew_review_state"
        " WHERE user_id=? AND node_id=? AND card_mode=''",
        (user_id, node_id)).fetchone()
    import datetime as _dt
    if state:
        s_fast = state[5] if len(state) > 5 and state[5] else None
        new_s, new_d, interval, new_sf = fsrs_schedule(max(state[0], 0.25), state[1], rating,
                                                         days_since(state[4]), retention, s_fast)
        reps, lapses = state[2] + 1, state[3] + (1 if rating == 1 else 0)
    else:
        new_s, new_d, interval, new_sf = _new_card_schedule(rating, retention)
        reps, lapses = 1, (1 if rating == 1 else 0)
    reviewed = _dt.datetime.now()
    due = reviewed + _dt.timedelta(days=max(1, round(interval)))
    conn.execute("""
        INSERT INTO hebrew_review_state
            (user_id,node_id,card_mode,stability,difficulty,due,last_review,last_rating,reps,lapses,learn_step,stability_fast)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(user_id,node_id,card_mode) DO UPDATE SET
            stability=excluded.stability,difficulty=excluded.difficulty,due=excluded.due,
            last_review=excluded.last_review,last_rating=excluded.last_rating,
            reps=excluded.reps,lapses=excluded.lapses,
            stability_fast=excluded.stability_fast
    """, (user_id, node_id, "", new_s, new_d,
            due.strftime("%Y-%m-%d %H:%M:%S"), reviewed.strftime("%Y-%m-%d %H:%M:%S"),
            rating, reps, lapses, 0, new_sf))
    conn.commit()
    lesson = _tutor_node_lesson(conn, node_id)
    verse_ref = lesson.get("verse_example") or None
    correct_answer = expected if correct is False else None
    # Recast-first correction: natural mirror, then one rule line + citation.
    # Server-composed (no LLM needed) so corrections work offline/fallback.
    if correct:
        recast, rule = f"Right — {expected}.", "Locked in; FSRS scheduled the next review."
    else:
        recast = f"Not quite — the form is {expected}."
        rule = (lesson.get("explanation") or "").strip().split(".")[0][:160] or "Review the lesson card."
        if not rule.endswith("."):
            rule += "."
    turn = {"kind": "correct", "was_correct": correct,
            "recast": recast, "rule": rule,
            "correct_answer": correct_answer,
            "explanation": lesson.get("explanation", "")[:300] if not correct else "",
            "citations": [{"node_id": node_id, **({"verse_ref": verse_ref} if verse_ref else {})}],
            "node_id": node_id, "question_id": question_id}
    ok, why = _validate_tutor_turn(turn)
    if not ok:  # pragma: no cover - constructor bug guard
        raise HTTPException(500, f"internal turn failed validation: {why}")
    return {"ok": True, "data": turn}


async def _tutor_llm_text(conn, user_id: str, node_id: str, instruction: str, max_tokens: int = 400):
    """One bounded LLM call with curriculum context. Returns text or ''.

    Same ProviderRouter + fallback discipline as guided lessons: anything
    wrong (timeout, bad shape, empty) yields '' and the caller falls back
    to assembled curriculum content — the endpoint never 500s on models."""
    try:
        from web.lib.llm_provider import ProviderRouter
        lesson = _tutor_node_lesson(conn, node_id)
        router = ProviderRouter()
        resp = await router.complete({
            "model": router.default_model, "temperature": 0.3, "max_tokens": max_tokens,
            "messages": [
                {"role": "system",
                 "content": ("You are a Biblical Hebrew tutor. Output plain prose, no JSON. "
                               "Use ONLY the lesson content and verse below; never invent Hebrew forms, "
                               "glosses, or verses. If unsure, ask the learner instead of stating.")},
                {"role": "user",
                 "content": (f"Lesson: {lesson.get('title', node_id)}.\n"
                               f"Content: {(lesson.get('explanation') or '')[:600]}\n"
                               f"Instruction: {instruction}")},
            ],
        })
        text = (resp.get("choices", [{}])[0].get("message", {}).get("content") or "").strip()
        text = __import__("re").sub(r"^```(?:\w+)?\s*|\s*```$", "", text).strip()
        return text
    except Exception:
        return ""


async def _tutor_explain(conn, user_id: str, body: dict):
    node_id = (body.get("node_id") or "").strip()
    if not node_id or not conn.execute(
            "SELECT 1 FROM hebrew_nodes WHERE id=?", (node_id,)).fetchone():
        raise HTTPException(400, "Unknown Hebrew node")
    lesson = _tutor_node_lesson(conn, node_id)
    verse_ref = lesson.get("verse_example") or None
    text = await _tutor_llm_text(
        conn, user_id, node_id,
        "Explain this in <=120 words for a learner who just tried to answer. "
        "Lead with the correction if they were wrong.", 400)
    if not text:
        text = (lesson.get("explanation") or "Review the lesson card.")[:600]
    turn = {"kind": "explain", "text": text,
            "citations": [{"node_id": node_id, **({"verse_ref": verse_ref} if verse_ref else {})}],
            "node_id": node_id}
    ok, why = _validate_tutor_turn(turn)
    if not ok:
        # Curriculum fallback always validates (short + cited).
        text = (lesson.get("explanation") or "Review the lesson card.")[:300]
        turn = {"kind": "explain", "text": text,
                "citations": [{"node_id": node_id}], "node_id": node_id}
        ok, why = _validate_tutor_turn(turn)
        if not ok:  # pragma: no cover - defensive
            raise HTTPException(500, f"internal turn failed validation: {why}")
    return {"ok": True, "data": turn}


def _tutor_done(conn, user_id: str):
    return {"ok": True, "data": {"kind": "done", "summary": "done"}}


def _tutor_done(conn, user_id: str, body: dict):
    try:
        prefs = read_hebrew_prefs(conn, user_id)
    except Exception:
        prefs = {}
    due = 0
    try:
        due = conn.execute(
            "SELECT COUNT(*) FROM hebrew_review_state"
            " WHERE user_id=? AND due <= datetime('now','localtime')",
            (user_id,)).fetchone()[0] or 0
    except Exception:
        pass
    try:
        counts = conn.execute(
            "SELECT COUNT(*) FROM hebrew_attempt_events WHERE user_id=?"
            " AND substr(created_at,1,10) = date('now','localtime')",
            (user_id,)).fetchone()[0]
    except Exception:
        counts = {"attempts_today": 0, "correct_today": 0}
    return {"ok": True, "data": {"kind": "done", "citations": [],
                                     "goal": prefs.get("goal", "") if isinstance(prefs, dict) else "",
                                     "due_now": due,
                                     "summary": "Session complete — see the Room for what's due next."}}


@router.get("/api/v1/hebrew/suspended")
def list_hebrew_suspended(user_id: str = "default", session_token: str = "",
                           authorization: str = Header("")):
    """List suspended cards for the user."""
    user_id = _resolve_hebrew_read_user(user_id, session_token, authorization)
    if not MEM_DB.exists():
        return {"ok": True, "data": {"suspended": []}}
    conn = sqlite3.connect(str(MEM_DB))
    conn.row_factory = sqlite3.Row
    ensure_hebrew_schema_once(conn)
    try:
        rows = conn.execute(
            "SELECT node_id, card_mode, created_at FROM hebrew_suspended WHERE user_id=? ORDER BY created_at DESC",
            (user_id,)).fetchall()
    except Exception:
        rows = []
    conn.close()
    return {"ok": True, "data": {"suspended": [dict(r) for r in rows]}}


@router.get("/api/v1/hebrew/stats")
def get_hebrew_stats(user_id: str = "default", session_token: str = "",
                       authorization: str = Header("")):
    """B3: retention + due forecast + activity heatmap (Anki stats parity).

    - retention: last-30d lesson/quiz accuracy by mode (attempt events) +
      lifetime FSRS accuracy by card_mode (1 - lapses/reps).
    - forecast: scheduled reviews due per day, today → +30d, from
      hebrew_review_state due dates (suspended cards excluded). Day-0 is
      the count of scheduled rows due now or within the learn-ahead
      window (L1), so it reconciles with a direct due-count query under
      the same window; the review queue's due_count may be larger because
      it also serves legacy-estimate cards and new cards.
    - heatmap: reviews per day for the last 30d (review_state last_review
      dates + attempt-event dates).
    No new tables: reuses hebrew_review_state + hebrew_attempt_events.
    """
    user_id = _resolve_hebrew_read_user(user_id, session_token, authorization)
    if not MEM_DB.exists():
        return {"ok": True, "data": {"retention": {}, "forecast": [], "heatmap": []}}
    conn = sqlite3.connect(str(MEM_DB))
    conn.row_factory = sqlite3.Row
    ensure_hebrew_schema_once(conn)
    suspended_nodes, suspended_modes = _suspended_sets(conn, user_id)
    import datetime as _dt
    today = _dt.date.today()

    # Retention from graded lesson/quiz attempts (last 30d), by mode.
    by_mode: dict = {}
    overall_n = overall_c = 0
    try:
        for r in conn.execute("""
            SELECT mode, COUNT(*) AS n, SUM(correct) AS c
            FROM hebrew_attempt_events
            WHERE user_id=? AND created_at >= datetime('now','-30 days')
            GROUP BY mode
        """, (user_id,)).fetchall():
            n, c = r["n"] or 0, r["c"] or 0
            by_mode[r["mode"] or "hebrew"] = {
                "attempts": n, "correct": c,
                "rate": round(c / n, 3) if n else None}
            overall_n += n
            overall_c += c
    except Exception:
        pass
    # Lifetime FSRS accuracy per card direction (reps/lapses are cumulative).
    fsrs_by_mode: dict = {}
    try:
        for r in conn.execute("""
            SELECT card_mode, SUM(reps) AS reps, SUM(lapses) AS lapses
            FROM hebrew_review_state WHERE user_id=? GROUP BY card_mode
        """, (user_id,)).fetchall():
            reps, lapses = r["reps"] or 0, r["lapses"] or 0
            fsrs_by_mode[r["card_mode"] or "general"] = {
                "reps": reps, "lapses": lapses,
                "rate": round(1 - lapses / reps, 3) if reps else None}
    except Exception:
        pass

    # Forecast buckets from scheduled due dates (suspended excluded).
    buckets = [(today + _dt.timedelta(days=d)).isoformat() for d in range(31)]
    forecast = {b: 0 for b in buckets}
    try:
        for r in conn.execute(
            "SELECT node_id, card_mode, due FROM hebrew_review_state WHERE user_id=?",
            (user_id,)).fetchall():
            nid, cm, due = r[0], r[1] or "", r[2]
            if nid in suspended_nodes or (nid, cm) in suspended_modes:
                continue
            try:
                d = _dt.datetime.strptime(due, "%Y-%m-%d %H:%M:%S").date()
            except (ValueError, TypeError):
                d = today
            key = d.isoformat() if d >= today else today.isoformat()
            if key in forecast:
                forecast[key] += 1
    except Exception:
        pass

    # Heatmap: scheduled reviews + graded attempts per day, last 30d.
    heat: dict = {}
    for i in range(30):
        heat[(today - _dt.timedelta(days=i)).isoformat()] = 0
    try:
        for r in conn.execute("""
            SELECT substr(last_review,1,10) AS d, COUNT(*) AS n
            FROM hebrew_review_state
            WHERE user_id=? AND last_review >= datetime('now','-30 days')
            GROUP BY d
        """, (user_id,)).fetchall():
            if r["d"] in heat:
                heat[r["d"]] += r["n"]
    except Exception:
        pass
    try:
        for r in conn.execute("""
            SELECT substr(created_at,1,10) AS d, COUNT(*) AS n
            FROM hebrew_attempt_events
            WHERE user_id=? AND created_at >= datetime('now','-30 days')
            GROUP BY d
        """, (user_id,)).fetchall():
            if r["d"] in heat:
                heat[r["d"]] += r["n"]
    except Exception:
        pass
    conn.close()
    return {"ok": True, "data": {
        "retention": {
            "by_mode_30d": by_mode,
            "overall_30d": {"attempts": overall_n, "correct": overall_c,
                              "rate": round(overall_c / overall_n, 3) if overall_n else None},
            "fsrs_lifetime_by_mode": fsrs_by_mode,
        },
        "forecast": [{"date": b, "due": forecast[b]} for b in buckets],
        "heatmap": [{"date": d, "reviews": heat[d]} for d in sorted(heat)],
        "suspended_count": len(suspended_nodes) + len(suspended_modes),
    }}


def _query_verb_lessons(conn, category: str = ""):
    """Fetch verb lesson rows for a drill category."""
    verb_sql = "SELECT n.id, n.title, l.content_json FROM hebrew_nodes n " \
               "JOIN hebrew_lessons l ON l.node_id=n.id WHERE n.category='verb'"
    verb_params: list = []
    if category and category != 'all':
        if category == 'qal':
            verb_sql += " AND (n.id LIKE 'qal%' OR n.id LIKE 'weak_%')"
        elif category == 'niphal':
            verb_sql += " AND n.id LIKE 'niphal%'"
        elif category == 'piel':
            verb_sql += " AND (n.id = 'piel' OR n.id = 'pual')"
        elif category == 'hiphil':
            verb_sql += " AND (n.id = 'hiphil' OR n.id = 'hophal')"
        elif category == 'weak_verbs':
            verb_sql += " AND n.id LIKE 'weak_%'"
        elif category == 'all_binyanim':
            pass  # same as all
        else:
            verb_sql += " AND n.id LIKE ?"
            verb_params.append(f'{category}%')
    return conn.execute(verb_sql, verb_params).fetchall()


def _build_verb_drills(verb_lessons) -> list:
    """Build verb drills WITH correct answers (stripped for public GET)."""
    drills = []
    for lesson in verb_lessons:
        try:
            content = json.loads(lesson['content_json'])
        except (json.JSONDecodeError, ValueError):
            continue
        title = lesson['title']
        nid = lesson['id']
        expl = content.get('explanation', '')
        if 'perfect' in nid or 'imperfect' in nid:
            tense = 'perfect' if 'perfect' in nid else 'imperfect'
            drills.append({
                "node_id": nid,
                "question": f"What does the {title} verb form express?",
                "type": "multiple_choice",
                "options": json.dumps(["Completed action","Incomplete/future action","Command","Emphasis"]),
                "correct": "Completed action" if tense == 'perfect' else "Incomplete/future action",
                "explanation": expl.split('.')[0][:100] if expl else '',
            })
            drills.append({
                "node_id": nid, "question": f"What is the 3ms form of the {title}?",
                "type": "recall", "options": "", "correct": f"3ms {title}",
                "explanation": f"The 3ms is the base form of {title}.",
            })
        if 'qal' in nid:
            drills.append({"node_id":nid,"question":"Which binyan is the simple active stem?","type":"multiple_choice",
                "options":json.dumps(["Qal","Niphal","Piel","Hiphil"]),"correct":"Qal",
                "explanation":"Qal is the simple active stem (he killed)."})
        if 'niphal' in nid:
            drills.append({"node_id":nid,"question":"Which binyan is the simple passive stem?","type":"multiple_choice",
                "options":json.dumps(["Qal","Niphal","Pual","Hophal"]),"correct":"Niphal",
                "explanation":"Niphal is the simple passive (he was killed)."})
        if 'piel' in nid:
            drills.append({"node_id":nid,"question":"Which binyan is the intensive active stem?","type":"multiple_choice",
                "options":json.dumps(["Qal","Piel","Hiphil","Hithpael"]),"correct":"Piel",
                "explanation":"Piel is the intensive active (he slaughtered)."})
        if 'hiphil' in nid:
            drills.append({"node_id":nid,"question":"Which binyan is the causative active stem?","type":"multiple_choice",
                "options":json.dumps(["Piel","Hiphil","Hophal","Hithpael"]),"correct":"Hiphil",
                "explanation":"Hiphil is the causative active (he caused to kill)."})
    if not drills:
        drills.append({"node_id":"qal_perfect","question":"What is the function of the Qal binyan?","type":"multiple_choice",
            "options":json.dumps(["Simple active","Simple passive","Intensive","Causative"]),"correct":"Simple active",
            "explanation":"Qal is the simple active stem, the most common binyan."})
    for drill in drills:
        example = _first_hebrew_run(drill.get("explanation") or "")
        if not example:
            try:
                lesson_row = next(l for l in verb_lessons if l["id"] == drill.get("node_id"))
                example = _first_hebrew_run((json.loads(lesson_row["content_json"]) or {}).get("explanation", ""))
            except (StopIteration, TypeError, json.JSONDecodeError, ValueError, KeyError):
                example = ""
        drill["hebrew_example"] = example if not _is_hebrew_script(drill.get("correct")) else ""
    return drills


def _grade_verb_answer(drill: dict, answer) -> bool:
    """Server-side check: option text (or A/B/C/D letter / index) vs correct.

    Free-text paths compare sofit-insensitively (mem ≡ mem-sofit)."""
    correct = str(drill.get("correct", "") or "").strip()
    if not correct:
        return False
    given = str(answer if answer is not None else "").strip()
    if given.lower() == correct.lower():
        return True
    if _normalize_hebrew_answer(given) == _normalize_hebrew_answer(correct):
        return True
    try:
        options = json.loads(drill.get("options") or "[]")
    except (json.JSONDecodeError, ValueError, TypeError):
        options = []
    # Letter (A/B/C/…) or 0-based index pointing at the correct option
    letters = [chr(ord("A") + i) for i in range(len(options))]
    if given.upper() in letters:
        picked = str(options[letters.index(given.upper())]).strip()
        return picked.lower() == correct.lower() or _normalize_hebrew_answer(picked) == _normalize_hebrew_answer(correct)
    if given.isdigit() and options:
        idx = int(given)
        idx = idx - 1 if 1 <= idx <= len(options) else idx
        if 0 <= idx < len(options):
            picked = str(options[idx]).strip()
            return picked.lower() == correct.lower() or _normalize_hebrew_answer(picked) == _normalize_hebrew_answer(correct)
    return False


@router.get("/api/v1/hebrew/verb-drill")
def get_hebrew_verb_drill(count: int = 5, limit: int = 0, category: str = "", user_id: str = "default"):
    if not MEM_DB.exists():
        return {"ok": True, "data": {"drills": []}}
    conn = sqlite3.connect(str(MEM_DB))
    conn.row_factory = sqlite3.Row
    drills = _build_verb_drills(_query_verb_lessons(conn, category))
    random.shuffle(drills)
    conn.close()
    take = limit or count
    public_drills = []
    for drill in drills[:take]:
        public_drills.append({key: value for key, value in drill.items() if key != "correct"})
    return {"ok": True, "data": {"drills": public_drills, "total": len(drills)}}


@router.post("/api/v1/hebrew/verb-drill/grade")
def grade_hebrew_verb_drill(body: dict, authorization: str = Header("")):
    """Grade a verb-drill answer server-side and record FSRS credit.

    Body: { node_id, question, answer, session_token? }.
    Correct → Good (3), wrong → Again (1), scheduled as card_mode='drill'.
    """
    session_token = _session_token_from_header(authorization) or (body or {}).get("session_token", "")
    user_id = _require_hebrew_user((body or {}).get("user_id", "default"), session_token)
    node_id = (body or {}).get("node_id", "")
    question = (body or {}).get("question", "")
    if not node_id or not question:
        raise HTTPException(400, "node_id and question required")
    if not MEM_DB.exists():
        raise HTTPException(404, "Hebrew DB not found")
    conn = sqlite3.connect(str(MEM_DB))
    conn.row_factory = sqlite3.Row
    drill = next((d for d in _build_verb_drills(_query_verb_lessons(conn, ""))
                  if d["node_id"] == node_id and d["question"] == question), None)
    conn.close()
    if not drill:
        raise HTTPException(404, "Drill not found")
    correct = _grade_verb_answer(drill, (body or {}).get("answer"))
    review = process_hebrew_review(node_id, 3 if correct else 1, user_id,
                                   card_mode="drill")
    return {"ok": True, "data": {
        "correct": correct, "correct_answer": drill["correct"],
        "explanation": drill.get("explanation", ""),
        "mastery": review["data"]["mastery"],
        "due": review["data"]["due"],
    }}


@router.get("/api/v1/hebrew/quiz")
def get_hebrew_quiz(
    count: int = 8, user_id: str = "default", session_token: str = "",
    authorization: str = Header(""), mode: str = "recent",
):
    """Generate a cumulative interleaved quiz from recently studied material.

    Selects practice items from the most recently studied nodes across
    multiple categories, no two consecutive questions from the same category.
    mode=review sources nodes from the FSRS schedule instead (due first,
    most overdue first) — the General Review path.
    """
    user_id = _resolve_hebrew_read_user(user_id, session_token, authorization)
    if not MEM_DB.exists():
        return {"ok": True, "data": {"questions": []}}

    conn = sqlite3.connect(str(MEM_DB))
    conn.row_factory = sqlite3.Row

    if mode == "review":
        # FSRS-driven: nodes with any due review row first (most overdue
        # first), then new/unseen nodes, then the rest by recency.
        recent = conn.execute("""
            SELECT p.node_id, p.mastery, p.last_practiced
            FROM hebrew_progress p
            JOIN hebrew_nodes n ON n.id = p.node_id
            LEFT JOIN (
                SELECT node_id, MIN(due) AS mindue
                FROM hebrew_review_state WHERE user_id = ? GROUP BY node_id
            ) s ON s.node_id = p.node_id
            WHERE p.user_id = ? AND (n.category = 'word' OR n.category = 'grammar'
                  OR n.category = 'verb' OR n.category = 'phrase'
                  OR n.category = 'letter' OR n.category = 'consonant'
                  OR n.category = 'root')
            ORDER BY CASE WHEN s.mindue IS NULL OR s.mindue <= datetime('now')
                          THEN 0 ELSE 1 END,
                     s.mindue ASC, p.last_practiced DESC
            LIMIT 20
        """, (user_id, user_id)).fetchall()
    else:
        # Get recently practiced nodes (up to 20) with some history
        recent = conn.execute("""
            SELECT p.node_id, p.mastery, p.last_practiced
            FROM hebrew_progress p
            JOIN hebrew_nodes n ON n.id = p.node_id
            WHERE p.user_id = ? AND p.last_practiced IS NOT NULL
              AND (n.category = 'word' OR n.category = 'grammar'
                   OR n.category = 'verb' OR n.category = 'phrase')
            ORDER BY p.last_practiced DESC
            LIMIT 20
        """, (user_id,)).fetchall()

    # Fallback: if not enough practiced nodes, include unlocked nodes
    if len(recent) < 4:
        unlocked = conn.execute("""
            SELECT n.id as node_id, 0.0 as mastery, NULL as last_practiced
            FROM hebrew_nodes n
            WHERE n.category IN ('word','grammar','verb','phrase')
              AND n.id NOT IN (SELECT node_id FROM hebrew_progress WHERE user_id=?)
            LIMIT 20
        """, (user_id,)).fetchall()
        recent.extend(unlocked)

    # Adaptive item pick: per-(node, question_type) accuracy from the
    # learner's own attempt history. Unseen types first (exposure), then
    # weakest accuracy (Math Academy weakest-first), then easiest. The
    # algorithm — not RANDOM() — decides what the learner is given.
    weak = _type_weakness(conn, user_id,
                          [r["node_id"] for r in recent[:15] if r["node_id"]])

    # Collect practice items from these nodes
    all_questions = []
    node_categories = {}
    _ctx_cache: dict = {}

    for node_row in recent[:15]:  # limit to 15 source nodes
        nid = node_row['node_id']
        # Get category
        cat = conn.execute("SELECT category FROM hebrew_nodes WHERE id=?", (nid,)).fetchone()
        if not cat:
            continue
        node_categories[nid] = cat['category']

        # All eligible items, adaptively ranked — weakest type first.
        items = conn.execute("""
            SELECT id, question_type, question_text, options_json, correct_answer, difficulty
            FROM hebrew_practice_items
            WHERE node_id = ? AND question_type IN ('multiple_choice','transliteration','cloze','parse','typing','dictation','true_false','discourse_function','syntax_parse')
        """, (nid,)).fetchall()
        items.sort(key=lambda it: (
            0 if (nid, it["question_type"]) not in weak
            else 1 + weak[(nid, it["question_type"])],
            it["difficulty"] or 0.5,
        ))

        for item in items[:2]:
            options = _public_options(json.loads(item['options_json']) if item['options_json'] else [])
            blob = (item['question_text'] or '') + ' ' + ' '.join(str(o) for o in (options or []))
            hebrew_context = ""
            if not _is_hebrew_script(blob) and not _is_hebrew_script(item['correct_answer']):
                if nid == "transliteration_guide":
                    hebrew_context = _transliteration_cited_hebrew(item['question_text'], blob)
                elif nid.startswith("read_"):
                    hebrew_context = _reading_verse_context(conn, nid, item['question_text'])
                else:
                    hebrew_context = _node_hebrew_context(conn, nid, _ctx_cache)
            all_questions.append({
                "node_id": nid,
                "question_id": item['id'],
                "type": item['question_type'],
                "question": item['question_text'],
                "options": options,
                "hebrew_context": hebrew_context,
                "answer_mode": ANSWER_MODE_CHOICE_INDEX
                if item['question_type'] in HEBREW_CHOICE_TYPES and options
                else ANSWER_MODE_FREE_TEXT,
                "category": cat['category'],
                "difficulty": item['difficulty'],
            })

    # Interleave: no two consecutive same-category. R5 production floor:
    # fill 40% of slots from production types FIRST (category-alternating),
    # then the rest — the mix is enforced, not left to the shuffle.
    random.shuffle(all_questions)  # initial shuffle for randomness
    interleaved = []
    last_cat = None
    prod_pool = [q for q in all_questions
                 if q['type'] in PRODUCTION_QUESTION_TYPES]
    rec_pool = [q for q in all_questions
                if q['type'] not in PRODUCTION_QUESTION_TYPES]
    want_prod = max(1, math.ceil(count * 0.4)) if all_questions else 0
    remaining = list(prod_pool)
    for _ in range(min(want_prod, len(remaining))):
        best_idx = -1
        for i, q in enumerate(remaining):
            if q['category'] != last_cat:
                best_idx = i
                break
        if best_idx < 0:
            best_idx = 0
        chosen = remaining.pop(best_idx)
        interleaved.append(chosen)
        last_cat = chosen['category']
    # Sort by difficulty first, then ensure no consecutive same cat
    remaining = [q for q in rec_pool] + remaining

    while remaining and len(interleaved) < count:
        best_idx = -1
        for i, q in enumerate(remaining):
            if q['category'] != last_cat:
                best_idx = i
                break
        if best_idx < 0:
            # All remaining are same category — pick one anyway
            best_idx = 0
        chosen = remaining.pop(best_idx)
        interleaved.append(chosen)
        last_cat = chosen['category']

    conn.close()
    _sel = interleaved[:count]
    _prod_n = sum(1 for q in _sel if q["type"] in PRODUCTION_QUESTION_TYPES)
    return {"ok": True, "data": {"questions": _sel, "total_available": len(all_questions),
                                     "mix": {"production": _prod_n, "total": len(_sel),
                                              "rate": round(_prod_n / len(_sel), 2) if _sel else 0.0}}}


# ── Micro-scaffolding: KP stage map (Phase 4) ──
# Cognitive-stage classification of practice item types:
#   recognition = choose / recognize (MC, TF, letter recognition, classify)
#   recall      = retrieve from cues (cloze, transliteration, discrimination)
#   production  = generate from scratch (typing, sentence)
KP_STAGE_RECOGNITION = {"multiple_choice", "true_false", "letter_recognition", "classification"}
KP_STAGE_RECALL = {"cloze", "transliteration", "contrast", "recall", "parse", "dictation", "discourse_function", "syntax_parse"}
KP_STAGE_PRODUCTION = {"typing", "sentence"}
KP_STAGE_ORDER = ["recognition", "recall", "production"]

KP_STAGE_BY_TYPE = {}
for _stage, _types in (("recognition", KP_STAGE_RECOGNITION),
                       ("recall", KP_STAGE_RECALL),
                       ("production", KP_STAGE_PRODUCTION)):
    for _t in _types:
        KP_STAGE_BY_TYPE[_t] = _stage


def practice_stage(question_type):
    """Map a practice item's question_type to its KP stage.

    Returns 'recognition' | 'recall' | 'production' or None for unknown types
    (unknown types are skipped rather than mis-classified).
    """
    return KP_STAGE_BY_TYPE.get(question_type)


def build_kp_stages(practice_items):
    """Deterministic KP stage grouping of practice items (recognition → recall → production).

    Each returned stage dict is {stage, items, count} where items are the
    practice-item dicts (annotated with their `kp_stage`) sorted by
    (difficulty, id). Stages with no items are omitted so a lesson with only
    MC items still completes — KP2/KP3 simply skip (never block).
    """
    stages = []
    for stage in KP_STAGE_ORDER:
        items = []
        for it in practice_items:
            qtype = it["question_type"]
            if practice_stage(qtype) == stage:
                d = dict(it)
                d["kp_stage"] = stage
                items.append(d)
        if not items:
            continue
        items.sort(key=lambda x: (x.get("difficulty") or 0.0, x.get("id") or 0))
        stages.append({"stage": stage, "items": items, "count": len(items)})
    return stages


@router.get("/api/v1/hebrew/lesson/{node_id}")
def get_hebrew_lesson(node_id: str):
    if not MEM_DB.exists():
        raise HTTPException(404, "Hebrew lesson DB not found")
    conn = sqlite3.connect(str(MEM_DB))
    conn.row_factory = sqlite3.Row
    node = conn.execute("SELECT * FROM hebrew_nodes WHERE id=?", (node_id,)).fetchone()
    if not node:
        conn.close()
        raise HTTPException(404, f"Lesson not found: {node_id}")
    lesson = conn.execute("SELECT * FROM hebrew_lessons WHERE node_id=?", (node_id,)).fetchone()
    practices = conn.execute("SELECT * FROM hebrew_practice_items WHERE node_id=?", (node_id,)).fetchall()
    prereqs = conn.execute(
        "SELECT n.id,n.title,n.category,n.level FROM hebrew_edges e JOIN hebrew_nodes n ON n.id=e.source_id WHERE e.target_id=?",
        (node_id,)).fetchall()

    # Get verse attestations (multiple witnesses)
    try:
        scr_conn = get_db()
        # Already has row_factory from get_db()
        att_rows = conn.execute("""
            SELECT a.verse_id, a.explanation, a.attestation_type
            FROM hebrew_attestations a
            WHERE a.node_id=?
            ORDER BY a.attestation_type, a.id
            LIMIT 15
        """, (node_id,)).fetchall()

        # Fetch verse text in batch
        att_list = []
        for a in att_rows:
            vid = a['verse_id']
            txt = scr_conn.execute("SELECT text_english, text_hebrew FROM verses WHERE id=?", (vid,)).fetchone()
            att_entry = {
                "verse_id": vid,
                "explanation": a['explanation'] or '',
                "attestation_type": a['attestation_type'] or '',
                "text": txt[0][:200] if txt and txt[0] else '',
                "text_hebrew": txt[1] if txt and txt[1] else '',
            }
            att_audio = _verse_audio_url(vid)
            if att_audio:
                att_entry["audio_url"] = att_audio
            att_list.append(att_entry)
        scr_conn.close()
    except Exception:
        att_list = []

    conn.close()

    result = dict(node)
    if lesson:
        try:
            c = lesson['content_json']
            parsed = json.loads(c) if c.startswith("{") else c
        except (json.JSONDecodeError, ValueError):
            parsed = lesson['content_json']
        result["lesson"] = parsed
    # Surface the Hebrew stimulus + gloss at top level (mirrors /curriculum) so
    # the lesson view can look up word audio/images without parsing content_json
    _l = result.get("lesson") if isinstance(result.get("lesson"), dict) else {}
    result["hebrew"] = _hebrew_headword(_l.get("hebrew") or _l.get("glyph") or "")
    result["gloss"] = _l.get("gloss") or ""
    result["transliteration"] = _l.get("transliteration") or ""
    # Track A: visual speaking guide surfaces top-level like transliteration
    result["pronunciation_respelling"] = _l.get("pronunciation_respelling") or ""
    result["mouth_hint"] = _l.get("mouth_hint") or ""
    # Stored lesson recording (same clip the lesson audio pipeline generated).
    node_clip = BASE_DIR / "data" / "audio" / "words" / f"{node_id}.wav"
    result["audio_url"] = (f"/api/v1/audio/word/{urllib.parse.quote(node_id)}"
                           if node_clip.exists() else None)
    # Audio examples for rule/reading lessons whose headword has no clip.
    result["audio_examples"] = (_lesson_audio_examples(_l, min_len=1 if node["category"] == "primer" else 2)
        if node["category"] in ("grammar", "verb", "noun", "syntax", "syllable", "reading", "primer")
        else [])
    if isinstance(result.get("lesson"), dict):
        for example in result["lesson"].get("verse_examples") or []:
            if isinstance(example, dict):
                example_audio = _verse_audio_url(example.get("verse_ref"))
                if example_audio:
                    example["audio_url"] = example_audio
    practice_items = [
        {key: value for key, value in dict(p).items() if key != "correct_answer"}
        for p in practices
    ]
    for it in practice_items:
        if "options_json" in it:
            it["options_json"] = _public_options_json(it["options_json"])
        it["kp_stage"] = practice_stage(it.get("question_type"))
    result["practice_items"] = practice_items
    # Deterministic micro-scaffolding stage map: recognition → recall → production.
    result["kp_stages"] = build_kp_stages(practice_items)
    result["prerequisites"] = [dict(p) for p in prereqs]
    result["verse_attestations"] = att_list

    return {"ok": True, "data": result}


# ── Gamification: XP, Streaks, Badges, Connection Discovery ──

def _ensure_gamification_table():
    """Create gamification tables if they don't exist.

    Delegates to ensure_hebrew_schema_once(): same coverage, and near-free
    once the hot-path indexes exist (previously opened/closed its own
    connection on every call — 4-6x per review).
    """
    ensure_hebrew_schema_once()


def _get_gamification(user_id="default"):
    """Get current gamification state for a user."""
    _ensure_gamification_table()
    if not MEM_DB.exists():
        return {"xp": 0, "streak": 0, "best_streak": 0, "insight_xp": 0}
    conn = sqlite3.connect(str(MEM_DB))
    row = conn.execute(
        "SELECT xp, streak_count, last_review_date, best_streak, insight_xp "
        "FROM hebrew_gamification WHERE user_id=?", (user_id,)).fetchone()
    conn.close()
    if row:
        return {
            "xp": row[0], "streak": row[1],
            "last_review_date": row[2], "best_streak": row[3], "insight_xp": row[4],
        }
    return {"xp": 0, "streak": 0, "best_streak": 0, "insight_xp": 0}


def _update_streak(user_id="default"):
    """Update streak counter based on consecutive days."""
    _ensure_gamification_table()
    if not MEM_DB.exists():
        return 0
    conn = sqlite3.connect(str(MEM_DB))
    row = conn.execute(
        "SELECT streak_count, best_streak, last_review_date FROM hebrew_gamification WHERE user_id=?",
        (user_id,)).fetchone()

    today = datetime.date.today().isoformat()
    yesterday = (datetime.date.today() - datetime.timedelta(days=1)).isoformat()

    if row:
        _, best, last_date = row
        if last_date == today:
            # Already practiced today — keep streak
            streak = _
            conn.close()
            return streak
        elif last_date == yesterday:
            # Consecutive day — increment
            streak = _ + 1
            best = max(best, streak)
            conn.execute(
                "UPDATE hebrew_gamification SET streak_count=?, best_streak=?, last_review_date=? WHERE user_id=?",
                (streak, best, today, user_id))
        else:
            # Streak broken
            streak = 1
            conn.execute(
                "UPDATE hebrew_gamification SET streak_count=?, last_review_date=? WHERE user_id=?",
                (1, today, user_id))
    else:
        # First review ever
        streak = 1
        conn.execute(
            "INSERT INTO hebrew_gamification (user_id, xp, streak_count, last_review_date, best_streak) VALUES (?, 0, 1, ?, 1)",
            (user_id, today))

    conn.commit()
    conn.close()
    return streak


def _award_xp(user_id="default", amount=10, reason="", check_badges=True):
    """Award XP to a user and return new total."""
    _ensure_gamification_table()
    if not MEM_DB.exists():
        return 0
    conn = sqlite3.connect(str(MEM_DB))
    row = conn.execute(
        "SELECT xp FROM hebrew_gamification WHERE user_id=?", (user_id,)).fetchone()
    if row:
        new_xp = row[0] + amount
        conn.execute("UPDATE hebrew_gamification SET xp=? WHERE user_id=?", (new_xp, user_id))
    else:
        new_xp = amount
        conn.execute(
            "INSERT INTO hebrew_gamification (user_id, xp, streak_count, last_review_date, best_streak) VALUES (?, ?, 0, '', 0)",
            (user_id, new_xp))
    conn.commit()
    conn.close()

    # Check for new badges (skippable: process_hebrew_review batches one
    # trailing check instead of one per award helper).
    new_badges = _check_badges(user_id) if check_badges else []

    return new_xp, new_badges


def _check_badges(user_id="default"):
    """Check and award any newly earned badges. Returns list of new badges."""
    _ensure_gamification_table()
    if not MEM_DB.exists():
        return []

    conn = sqlite3.connect(str(MEM_DB))
    conn.row_factory = sqlite3.Row

    # Get user state
    gam = _get_gamification(user_id)

    # Get progress stats (badges count practiced mastery only — diagnostic
    # test-out credit unlocks lessons but doesn't earn mastery badges)
    ensure_hebrew_schema_once()
    total_mastered = conn.execute(
        "SELECT COUNT(*) FROM hebrew_progress WHERE user_id=? AND mastery>=0.8 AND source!='placement'",
        (user_id,)).fetchone()[0]
    level1_mastered = conn.execute(
        "SELECT COUNT(*) FROM hebrew_progress p JOIN hebrew_nodes n ON n.id=p.node_id WHERE p.user_id=? AND n.level=1 AND p.mastery>=0.8 AND p.source!='placement'",
        (user_id,)).fetchone()[0]
    level2_mastered = conn.execute(
        "SELECT COUNT(*) FROM hebrew_progress p JOIN hebrew_nodes n ON n.id=p.node_id WHERE p.user_id=? AND n.level=2 AND p.mastery>=0.8 AND p.source!='placement'",
        (user_id,)).fetchone()[0]
    verb_count = conn.execute(
        "SELECT COUNT(*) FROM hebrew_progress p JOIN hebrew_nodes n ON n.id=p.node_id WHERE p.user_id=? AND n.category='verb' AND p.mastery>=0.8 AND p.source!='placement'",
        (user_id,)).fetchone()[0]
    total_items = conn.execute(
        "SELECT COUNT(*) FROM hebrew_practice_items WHERE node_id IN (SELECT node_id FROM hebrew_progress WHERE user_id=? AND attempts>0)",
        (user_id,)).fetchone()[0]
    # Define badge criteria
    badge_defs = {
        "first_review": {"name": "First Steps", "icon": "👣", "check": lambda: gam['xp'] >= 10},
        "aleph_champion": {"name": "Aleph Champion", "icon": "א", "check": lambda: level1_mastered >= 27},
        "vowel_master": {"name": "Vowel Master", "icon": "ַ", "check": lambda: level2_mastered >= 19},
        "binyan_explorer": {"name": "Binyan Explorer", "icon": "ע", "check": lambda: verb_count >= 5},
        "centurion": {"name": "Centurion", "icon": "💯", "check": lambda: total_items >= 100},
        "week_warrior": {"name": "Weekly Warrior", "icon": "📅", "check": lambda: gam['best_streak'] >= 7},
        "iron_will": {"name": "Iron Will", "icon": "⚔️", "check": lambda: gam['best_streak'] >= 30},
        "quarter_mastery": {"name": "Quarter Master", "icon": "📊", "check": lambda: total_mastered >= 25},
        "half_century": {"name": "Half Century", "icon": "🏛️", "check": lambda: total_mastered >= 50},
        "insight_seeker": {"name": "Insight Seeker", "icon": "🔍", "check": lambda: gam['insight_xp'] >= 50},
    }

    # Check each badge
    earned_ids = set(r['badge_id'] for r in conn.execute(
        "SELECT badge_id FROM hebrew_badges WHERE user_id=?", (user_id,)).fetchall())

    new_badges = []
    for bid, bdef in badge_defs.items():
        if bid not in earned_ids and bdef["check"]():
            conn.execute(
                "INSERT OR IGNORE INTO hebrew_badges (user_id, badge_id) VALUES (?, ?)",
                (user_id, bid))
            new_badges.append({"badge_id": bid, "name": bdef["name"], "icon": bdef["icon"]})

    conn.commit()
    conn.close()

    return new_badges


def _award_insight_xp(user_id, node_id, amount=5):
    """Award Insight XP for discovering a new connection through the graph."""
    _ensure_gamification_table()
    if not MEM_DB.exists():
        return 0, []

    conn = sqlite3.connect(str(MEM_DB))

    # Get connections for this node from the scripture connection graph
    connections = []
    try:
        scripture_conn = get_db()
        rows = scripture_conn.execute(
            "SELECT DISTINCT connection_type, target_verse FROM knowledge_items WHERE verse_id=? AND star_rating >= 3 LIMIT 20",
            (f"{node_id}",)).fetchall()
        scripture_conn.close()
        connections = [{"type": r[0], "target": r[1]} for r in rows]
    except Exception:
        log.warning("silent_exception", exc_info=True)
        pass

    # Count how many are new to this user
    new_connections = 0
    for conn_data in connections:
        key = f"{node_id}:{conn_data['type']}:{conn_data['target']}"
        existing = conn.execute(
            "SELECT 1 FROM hebrew_seen_connections WHERE user_id=? AND connection_key=?",
            (user_id, key)).fetchone()
        if not existing:
            conn.execute(
                "INSERT INTO hebrew_seen_connections (user_id, connection_key) VALUES (?, ?)",
                (user_id, key))
            new_connections += 1

    if new_connections == 0:
        conn.close()
        return 0, []

    # Award insight XP
    insight_amount = amount * new_connections
    row = conn.execute(
        "SELECT xp, insight_xp FROM hebrew_gamification WHERE user_id=?", (user_id,)).fetchone()
    if row:
        conn.execute(
            "UPDATE hebrew_gamification SET xp=xp+?, insight_xp=insight_xp+? WHERE user_id=?",
            (insight_amount, insight_amount, user_id))
    else:
        conn.execute(
            "INSERT INTO hebrew_gamification (user_id, xp, insight_xp) VALUES (?, ?, ?)",
            (user_id, insight_amount, insight_amount))

    conn.commit()
    conn.close()

    new_badges = _check_badges(user_id)
    return insight_amount, new_badges, new_connections


@router.get("/api/v1/hebrew/gamification")
def get_hebrew_gamification(
    user_id: str = "default", session_token: str = "", authorization: str = Header("")
):
    """Get gamification state: XP, streak, badges, and next achievements."""
    user_id = _resolve_hebrew_read_user(user_id, session_token, authorization)
    _ensure_gamification_table()
    gam = _get_gamification(user_id)

    # Get earned badges
    badges = []
    if MEM_DB.exists():
        conn = sqlite3.connect(str(MEM_DB))
        rows = conn.execute(
            "SELECT badge_id, earned_at FROM hebrew_badges WHERE user_id=? ORDER BY earned_at",
            (user_id,)).fetchall()
        conn.close()
        for r in rows:
            badges.append({"badge_id": r[0], "earned_at": r[1]})

    # List all possible badges with earned status
    badge_catalog = [
        {"id": "first_review", "name": "First Steps", "icon": "👣", "desc": "Earn your first 10 XP"},
        {"id": "aleph_champion", "name": "Aleph Champion", "icon": "א", "desc": "Master all Level 1 (Aleph-Bet) topics"},
        {"id": "vowel_master", "name": "Vowel Master", "icon": "ַ", "desc": "Master all Level 2 (Vowels)"},
        {"id": "binyan_explorer", "name": "Binyan Explorer", "icon": "ע", "desc": "Master 5+ verb binyanim"},
        {"id": "centurion", "name": "Centurion", "icon": "💯", "desc": "Complete 100 practice items"},
        {"id": "week_warrior", "name": "Weekly Warrior", "icon": "📅", "desc": "Maintain a 7-day streak"},
        {"id": "iron_will", "name": "Iron Will", "icon": "⚔️", "desc": "Maintain a 30-day streak"},
        {"id": "quarter_mastery", "name": "Quarter Master", "icon": "📊", "desc": "Master 25 topics"},
        {"id": "half_century", "name": "Half Century", "icon": "🏛️", "desc": "Master 50 topics"},
        {"id": "insight_seeker", "name": "Insight Seeker", "icon": "🔍", "desc": "Discover 50 connections"},
    ]

    earned_ids = set(b['badge_id'] for b in badges)
    for b in badge_catalog:
        b['earned'] = b['id'] in earned_ids

    return {"ok": True, "data": {
        "xp": gam['xp'],
        "streak": gam['streak'],
        "best_streak": gam['best_streak'],
        "insight_xp": gam['insight_xp'],
        "badges": badges,
        "badge_catalog": badge_catalog,
        "badge_count": len(badges),
        "next_badges": [b for b in badge_catalog if not b['earned']][:3],
    }}


@router.get("/api/v1/hebrew/insight/{node_id}")
def get_hebrew_insight(
    node_id: str, user_id: str = "default", session_token: str = "",
    authorization: str = Header("")
):
    """Discover connections for a node through the scripture graph and earn Insight XP."""
    user_id = _resolve_hebrew_read_user(user_id, session_token, authorization)
    result = _award_insight_xp(user_id, node_id)
    amount, new_badges, new_connections = result if len(result) == 3 else (result[0], result[1], 0)

    # Also return the connections that were found
    connections = []
    try:
        scripture_conn = get_db()
        rows = scripture_conn.execute(
            "SELECT connection_type, target_verse, star_rating FROM knowledge_items WHERE verse_id=? AND star_rating >= 3 ORDER BY star_rating DESC LIMIT 10",
            (f"{node_id}",)).fetchall()
        scripture_conn.close()
        connections = [{"type": r[0], "target": r[1], "quality": r[2]} for r in rows]
    except Exception:
        log.warning("silent_exception", exc_info=True)
        pass

    return {"ok": True, "data": {
        "node_id": node_id,
        "insight_xp_awarded": amount,
        "new_connections": new_connections,
        "total_connections": len(connections),
        "connections": connections,
        "new_badges": new_badges,
    }}


# ── Grammar Reference ──

@router.get("/api/v1/grammar-reference")
def search_grammar_reference(q: str = "", section: str = "", paragraph_id: int = 0, limit: int = 10):
    if not MEM_DB.exists():
        raise HTTPException(404, "Grammar reference DB not found")
    conn = sqlite3.connect(str(MEM_DB))
    conn.row_factory = sqlite3.Row
    if paragraph_id > 0:
        row = conn.execute("SELECT * FROM grammar_reference WHERE paragraph_id=?", (paragraph_id,)).fetchone()
        conn.close()
        if not row:
            raise HTTPException(404, f"Paragraph {paragraph_id} not found")
        return {"ok": True, "data": dict(row)}
    query = "SELECT paragraph_id, section, subsection, summary, hebrew_examples FROM grammar_reference WHERE 1=1"
    params = []
    if q:
        query += " AND (summary LIKE ? OR subsection LIKE ?)"
        params.extend([f'%{q}%', f'%{q}%'])
    if section:
        query += " AND section = ?"
        params.append(section)
    query += " ORDER BY paragraph_id LIMIT ?"
    params.append(limit)
    rows = conn.execute(query, params).fetchall()
    conn.close()
    return {"ok": True, "data": {"results": [dict(r) for r in rows], "total": len(rows),
                                  "sections": ["Écriture", "Morphologie", "Syntaxe", "Introduction"]}}


# ── Top-500 words/roots (built by scripts/build_top500.py) ──────────────────
_TOP500 = None


def _top500():
    global _TOP500
    if _TOP500 is None:
        path = BASE_DIR / "data" / "top500.json"
        try:
            _TOP500 = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            _TOP500 = {"words": [], "roots": [], "meta": {}}
    return _TOP500


def _attach_srs_status(conn, user_id: str, items: list, node_ids: list, now=None):
    """Attach Anki-style SRS status to top-words/top-roots page items.

    Two batched queries (progress + review state) for the whole page, then
    per-item interval math. mastered = interval >= WORD_MATURE_INTERVAL_DAYS.
    """
    now = now or datetime.datetime.now()
    mastery_by: dict = {}
    states_by: dict = {}
    uniq = sorted({n for n in node_ids if n})
    if uniq:
        placeholders = ",".join("?" for _ in uniq)
        for nid, mastery in conn.execute(
            f"SELECT node_id, mastery FROM hebrew_progress WHERE user_id=? AND node_id IN ({placeholders})",
            (user_id, *uniq),
        ).fetchall():
            mastery_by[nid] = mastery or 0.0
        for s in conn.execute(
            f"SELECT node_id, stability, difficulty, due, last_review, stability_fast FROM hebrew_review_state WHERE user_id=? AND node_id IN ({placeholders})",
            (user_id, *uniq),
        ).fetchall():
            states_by.setdefault(s["node_id"], []).append(s)
    out = []
    for w, node_id in zip(items, node_ids):
        mastery, interval_days, due, due_in_days, ret, mastered = 0.0, 0, None, 0.0, 1.0, False
        if node_id:
            mastery = mastery_by.get(node_id, 0.0)
            states = states_by.get(node_id, [])
            if states:
                best = 0
                for s in states:
                    try:
                        due_dt = datetime.datetime.strptime(s["due"], "%Y-%m-%d %H:%M:%S")
                    except (ValueError, TypeError):
                        continue
                    try:
                        last_dt = datetime.datetime.strptime(s["last_review"], "%Y-%m-%d %H:%M:%S")
                    except (ValueError, TypeError):
                        last_dt = due_dt
                    iv = max(0, (due_dt - last_dt).days)
                    if iv > best:
                        best = iv
                        due = s["due"]
                        due_in_days = round((due_dt - now).total_seconds() / 86400.0, 1)
                        stab = max(0.25, s["stability"] or 0.25)
                        days = max(0.0, (now - last_dt).total_seconds() / 86400.0)
                        s_fast = s["stability_fast"] if "stability_fast" in s.keys() and s["stability_fast"] else None
                        ret = round(fsrs_retrievability(stab, days, s_fast, s["difficulty"] or 5.0), 3)
                interval_days = best
                mastered = interval_days >= WORD_MATURE_INTERVAL_DAYS
        out.append({**w, "node_id": node_id, "mastery": mastery,
                    "interval_days": interval_days, "due": due,
                    "due_in_days": due_in_days, "retrievability": ret,
                    "mastered": mastered})
    return out


@router.get("/api/v1/hebrew/top-words")
def get_hebrew_top_words(limit: int = 50, offset: int = 0, min_frequency: int = 0,
                          with_status: bool = False, user_id: str = "default",
                          session_token: str = "", authorization: str = Header("")):
    """500 most common Hebrew words by corpus frequency (gloss + root + SBL translit).

    with_status=1 joins per-word Anki-style SRS status (see WORD_MATURE_INTERVAL_DAYS):
    node_id, mastery, interval_days, due, due_in_days, retrievability, mastered
    (mastered = interval >= 21d, i.e. Anki "mature"). Unstudied words report
    interval 0 / mastered False. Powers the 50-at-once Word Tiles screen.
    """
    words = [w for w in _top500().get("words", []) if w.get("frequency", 0) >= min_frequency]
    total = len(words)
    page = words[offset:offset + limit]
    if not with_status:
        return {"ok": True, "data": {"words": page, "total": total}}
    if not MEM_DB.exists():
        return {"ok": True, "data": {
            "words": [{**w, "node_id": "", "mastery": 0.0, "interval_days": 0,
                       "due": None, "due_in_days": 0.0, "retrievability": 1.0,
                       "mastered": False} for w in page], "total": total}}
    user_id = _resolve_hebrew_read_user(user_id, session_token, authorization)
    conn = sqlite3.connect(str(MEM_DB))
    conn.row_factory = sqlite3.Row
    ensure_hebrew_schema_once()
    # Perf: resolve all node_ids through the cached hebrew map (no per-word
    # LIKE scans); status itself is one shared batched helper.
    node_map = hebrew_node_map(conn)
    node_ids = []
    for w in page:
        nid = ""
        for key in (w.get("hebrew"), w.get("bare")):
            if key and key in node_map:
                nid = node_map[key]
                break
        if not nid:
            hebrew = w.get("hebrew") or w.get("bare") or ""
            nid = resolve_hebrew_node(conn, hebrew) if hebrew else ""
        node_ids.append(nid)
    out = _attach_srs_status(conn, user_id, page, node_ids)
    conn.close()
    return {"ok": True, "data": {"words": out, "total": total,
                                 "mature_interval_days": WORD_MATURE_INTERVAL_DAYS}}


@router.get("/api/v1/hebrew/top-roots")
def get_hebrew_top_roots(limit: int = 50, offset: int = 0,
                          with_status: bool = False, user_id: str = "default",
                          session_token: str = "", authorization: str = Header("")):
    """500 most common Hebrew roots by summed lemma frequency, with examples.

    with_status=1 joins the same Anki-style SRS status as top-words, resolved
    through `root_<root>` nodes (hand-written + top-100 gap-fill seeds).
    Roots without nodes report interval 0 / mastered False.
    """
    roots = _top500().get("roots", [])
    page = roots[offset:offset + limit]
    if not with_status:
        return {"ok": True, "data": {"roots": page, "total": len(roots)}}
    if not MEM_DB.exists():
        return {"ok": True, "data": {
            "roots": [{**r, "node_id": "", "mastery": 0.0, "interval_days": 0,
                       "due": None, "due_in_days": 0.0, "retrievability": 1.0,
                       "mastered": False} for r in page], "total": len(roots)}}
    user_id = _resolve_hebrew_read_user(user_id, session_token, authorization)
    conn = sqlite3.connect(str(MEM_DB))
    conn.row_factory = sqlite3.Row
    ensure_hebrew_schema_once()
    # Root ids are deterministic (`root_<root>`): one exact PK lookup for the
    # page, no LIKE scans at all.
    want = [f"root_{(r.get('root') or '').strip()}" for r in page]
    have = {row[0] for row in conn.execute(
        f"SELECT id FROM hebrew_nodes WHERE id IN ({','.join('?' for _ in want)})",
        want).fetchall()} if want else set()
    node_ids = [w if w in have else "" for w in want]
    out = _attach_srs_status(conn, user_id, page, node_ids)
    conn.close()
    return {"ok": True, "data": {"roots": out, "total": len(roots),
                                 "mature_interval_days": WORD_MATURE_INTERVAL_DAYS}}
