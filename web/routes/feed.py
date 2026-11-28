"""Verse feed, human posts, and verse-anchored comments.

v0: canonical-order verse paging (endless scroll), per-user votes/saves,
human posts per community, threaded comments. Ranking (Hot/Wilson/MMR)
lands in Track A and consumes the votes recorded here.

Auth rule (same as forum/conversations): the author is resolved server-side
from user_id/session_token/Authorization — a caller-supplied author in the
body is IGNORED.
"""

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

router = APIRouter()

CANON_WORKS = ["ot", "nt", "bom", "dc", "pgp"]
DEUTERO_EXTRA = ["apoc"]


def get_db():
    from lib.db import get_db as _get_db
    return _get_db()


def ensure_feed_schema(conn):
    conn.execute("""
        CREATE TABLE IF NOT EXISTS feed_comments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            ref_type TEXT NOT NULL DEFAULT 'verse',
            ref_id TEXT NOT NULL,
            parent_id INTEGER REFERENCES feed_comments(id),
            author TEXT DEFAULT 'anonymous',
            body TEXT NOT NULL,
            status TEXT DEFAULT 'visible',
            created_at TEXT DEFAULT (datetime('now'))
        )
    """)
    conn.execute("""
        CREATE INDEX IF NOT EXISTS idx_feed_comments_ref
        ON feed_comments(ref_type, ref_id)
    """)
    conn.execute("""
        CREATE TABLE IF NOT EXISTS feed_posts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            community TEXT DEFAULT 'general',
            title TEXT NOT NULL,
            body TEXT DEFAULT '',
            verse_ref TEXT DEFAULT NULL,
            author TEXT DEFAULT 'anonymous',
            status TEXT DEFAULT 'visible',
            created_at TEXT DEFAULT (datetime('now'))
        )
    """)
    conn.execute("""
        CREATE INDEX IF NOT EXISTS idx_feed_posts_community
        ON feed_posts(community, id)
    """)
    conn.execute("""
        CREATE TABLE IF NOT EXISTS feed_votes (
            author TEXT NOT NULL,
            item_id TEXT NOT NULL,
            value INTEGER DEFAULT 0,
            saved INTEGER DEFAULT 0,
            updated_at TEXT DEFAULT (datetime('now')),
            PRIMARY KEY (author, item_id)
        )
    """)
    conn.commit()


def _owner_id(user_id: str = "", session_token: str = "", authorization: str = ""):
    from web.routes.conversations import _owner_id as _resolve
    return _resolve(user_id, session_token, authorization)


def _valid_works(conn, works):
    rows = conn.execute("SELECT id FROM works").fetchall()
    known = {r["id"] for r in rows}
    return [w for w in works if w in known], known


def _resolve_works(conn, works_param, canon_mode):
    """Return the work allowlist for a feed query."""
    if works_param:
        wanted = [w.strip() for w in works_param.split(",") if w.strip()]
        valid, known = _valid_works(conn, wanted)
        unknown = [w for w in wanted if w not in known]
        if unknown:
            raise HTTPException(
                status_code=400,
                detail=f"Unknown works: {', '.join(unknown)}. See /api/v1/books for valid work ids.",
            )
        if not valid:
            raise HTTPException(status_code=400, detail="No valid works requested.")
        return valid
    if canon_mode in ("", "canon", None):
        return CANON_WORKS
    if canon_mode == "deutero":
        return CANON_WORKS + DEUTERO_EXTRA
    if canon_mode == "all":
        rows = conn.execute("SELECT id FROM works").fetchall()
        return [r["id"] for r in rows]
    raise HTTPException(
        status_code=400,
        detail="canon_mode must be canon, deutero, all, or omitted (use works= for custom).",
    )


def _moderate(body: str, recent_count: int):
    """Rules-based prefilter. Returns (ok, status, error).

    Layer 1 of moderation — deterministic, un-jailbreakable. An LLM judge
    (layer 2) and the human queue (layer 3) build on `status`, never on trust.
    """
    text = (body or "").strip()
    if not text:
        return False, "", "Comment body is empty."
    if len(text) > 2000:
        return False, "", "Body exceeds 2000 characters."
    if recent_count >= 5:
        return False, "", "Rate limit: max 5 posts per minute."
    links = text.count("http://") + text.count("https://") + text.count("www.")
    letters = [c for c in text if c.isalpha()]
    caps_ratio = (sum(1 for c in letters if c.isupper()) / len(letters)) if len(letters) > 20 else 0
    if links > 2 or caps_ratio > 0.7:
        return True, "held", ""
    return True, "visible", ""


class CommentCreate(BaseModel):
    ref_type: str = "verse"  # verse | post
    ref_id: str = ""
    parent_id: int | None = None
    body: str = ""


class PostCreate(BaseModel):
    community: str = "general"
    title: str = ""
    body: str = ""
    verse_ref: str | None = None


class InteractIn(BaseModel):
    item_id: str = ""
    action: str = ""  # up | down | clear | save | unsave


@router.get("/api/v1/feed", operation_id="feed_list_verses")
def feed_list_verses(
    limit: int = 10,
    cursor: int | None = None,
    sort: str = "hot",
    works: str = "",
    canon_mode: str = "canon",
    user_key: str = "",
    topic: str = "",
):
    """Endless verse feed — ranked (Hot/Wilson/MMR), not canonical order.

    Rank anchors (Track A): each page draws a candidate pool spread ACROSS
    the whole corpus (deterministic stride from the cursor), scores every
    candidate with hot + wilson + graph-quality + affinity, then MMR-orders
    so no two same-book / shared-entity verses sit adjacent. Cursor is the
    pool offset (opaque integer). `sort_applied` always reports the real
    ordering; votes/saves feed Hot+Wilson on the next request.

    `topic=` scopes the pool to one topic lane: a thematic cluster
    (creation_word …) or a top entity (faith, grace, …). Unknown topics 400
    with the valid list — never silently unscoped.
    """
    from lib.api.feed_rank import (
        base_quality, hot_score, mmr_order, rank_score, wilson_lower_bound,
    )
    import time as _time
    limit = max(1, min(limit, 25))
    sort = (sort or "hot").lower()
    conn = get_db()
    try:
        allow = _resolve_works(conn, works, canon_mode)
        placeholders = ",".join("?" for _ in allow)
        # Topic lane: cluster membership (curated multi-verse themes) or
        # top-entity tag (faith, grace, …). Both narrow the pool BEFORE the
        # stride draw, so every page of the lane is on-topic.
        topic_clause, topic_params, topic_label = "", [], ""
        topic = (topic or "").strip().lower()
        if topic:
            cl = conn.execute(
                "SELECT id, theme FROM thematic_clusters WHERE id = ?", (topic,)).fetchone()
            if cl:
                topic_clause = ("AND v.id IN (SELECT verse_id FROM "
                                "thematic_cluster_members WHERE cluster_id = ?)")
                topic_params = [topic]
                topic_label = cl["theme"]
            else:
                ent = conn.execute(
                    "SELECT entity_id FROM entity_links WHERE entity_id = ?", (topic,)).fetchone()
                if ent:
                    topic_clause = ("AND v.id IN (SELECT verse_id FROM "
                                    "verse_entities WHERE entity_id = ?)")
                    topic_params = [topic]
                    topic_label = topic.capitalize()
            if not topic_clause:
                raise HTTPException(status_code=400, detail={
                    "error": f"Unknown topic: {topic}",
                    "hint": "GET /api/v1/feed/topics for the valid list.",
                })
        total = conn.execute(
            f"""SELECT COUNT(*) AS c FROM verses v JOIN books b ON b.id = v.book_id
                WHERE b.work_id IN ({placeholders}) {topic_clause}
                  AND v.text_english IS NOT NULL AND v.text_english != ''""",
            list(allow) + topic_params,
        ).fetchone()["c"]
        if not total:
            return {"ok": True, "data": {
                "units": [], "next_cursor": None, "sort_applied": sort,
                "sort_requested": sort, "canon_mode": canon_mode or "canon",
                "works": allow, "topic": topic, "topic_label": topic_label,
            }}
        # Candidate pool spread across the corpus: deterministic stride +
        # page offset, so page 1 is already mixed (no Genesis 1:1-10 run)
        # and endless scroll never repeats within a full pass.
        POOL = 200
        start = (cursor or 0) % max(total, 1)
        stride = max(total // POOL, 1)
        offsets = sorted({(start + i * stride) % total for i in range(POOL)})
        rows = []
        for off in offsets:
            r = conn.execute(
                f"""SELECT v.rowid AS rid, v.id, v.book_id, v.chapter, v.verse,
                       v.text_english, b.title AS book_title, b.work_id
                FROM verses v JOIN books b ON b.id = v.book_id
                WHERE b.work_id IN ({placeholders}) {topic_clause}
                  AND v.text_english IS NOT NULL AND v.text_english != ''
                ORDER BY v.rowid LIMIT 1 OFFSET ?""",
                list(allow) + topic_params + [off],
            ).fetchone()
            if r:
                rows.append(r)
        vids = [r["id"] for r in rows]
        # Vote signals: ups/downs/saves per verse (empty until users vote —
        # cold start leans on the graph-quality prior, never on nothing).
        votes: dict = {}
        if vids:
            qmarks = ",".join("?" for _ in vids)
            for vr in conn.execute(
                f"""SELECT item_id,
                        SUM(CASE WHEN value > 0 THEN 1 ELSE 0 END) AS ups,
                        SUM(CASE WHEN value < 0 THEN 1 ELSE 0 END) AS downs,
                        SUM(saved) AS saves, COUNT(*) AS n
                    FROM feed_votes WHERE item_id IN ({qmarks}) GROUP BY item_id""",
                vids,
            ).fetchall():
                votes[vr["item_id"]] = {
                    "ups": vr["ups"] or 0, "downs": vr["downs"] or 0,
                    "saves": vr["saves"] or 0, "n": vr["n"] or 0,
                }
        # Graph-quality prior: connection degree + entity richness.
        quals: dict = {}
        if vids:
            qmarks = ",".join("?" for _ in vids)
            for cr in conn.execute(
                f"""SELECT verse_id, COUNT(*) AS c FROM (
                        SELECT source_verse AS verse_id FROM connections
                        WHERE source_verse IN ({qmarks})
                        UNION ALL
                        SELECT target_verse FROM connections
                        WHERE target_verse IN ({qmarks}))
                    GROUP BY verse_id""",
                vids + vids,
            ).fetchall():
                quals.setdefault(cr["verse_id"], {})["conns"] = cr["c"]
            for er in conn.execute(
                "SELECT verse_id, COUNT(DISTINCT entity_id) AS c "
                f"FROM verse_entities WHERE verse_id IN ({qmarks}) GROUP BY verse_id",
                vids,
            ).fetchall():
                quals.setdefault(er["verse_id"], {})["ents"] = er["c"]
        now = _time.time()
        scored = []
        for r in rows:
            vid = r["id"]
            v = votes.get(vid, {"ups": 0, "downs": 0, "saves": 0, "n": 0})
            q = quals.get(vid, {})
            hot = hot_score(v["ups"], v["downs"], now)
            wilson = wilson_lower_bound(
                min(v["ups"] + v["saves"], v["n"] + v["saves"]),
                v["n"] + v["saves"])
            quality = base_quality(q.get("conns", 0), q.get("ents", 0), 0.0)
            scored.append({
                "row": r, "_rank": rank_score(hot, wilson, quality, 0.0),
                "_hot": hot, "_wilson": wilson, "_quality": quality,
            })
        # Ordering per sort tab: hot/top/best rank by score (Wilson breaks
        # cold-start ties by quality prior); new walks recency (rowid desc
        # within the pool); controversial prefers high-vote ~50/50 splits.
        if sort == "new":
            scored.sort(key=lambda c: c["row"]["rid"], reverse=True)
            ordered = scored
        elif sort == "controversial":
            def _split(c):
                vid = c["row"]["id"]
                vv = votes.get(vid, {"ups": 0, "downs": 0})
                tot = vv["ups"] + vv["downs"]
                bal = 1 - abs(vv["ups"] - vv["downs"]) / tot if tot else 0
                return (tot, bal)
            scored.sort(key=_split, reverse=True)
            ordered = mmr_order(scored, key_book=lambda c: c["row"]["book_id"])
        else:  # hot / top / best
            scored.sort(key=lambda c: (c["_rank"], c["_quality"]), reverse=True)
            ordered = mmr_order(scored, key_book=lambda c: c["row"]["book_id"])
            if sort == "top":
                ordered = sorted(ordered, key=lambda c: c["_wilson"], reverse=True)
                ordered = mmr_order(ordered, key_book=lambda c: c["row"]["book_id"])
        page = ordered[:limit]
        units = []
        for c in page:
            r = c["row"]
            vid = r["id"]
            units.append({
                "unit_id": vid,
                "verse_id": vid,
                "span_ref": f"{r['book_title']} {r['chapter']}:{r['verse']}",
                "book_title": r["book_title"],
                "book_id": r["book_id"],
                "chapter": r["chapter"],
                "work": r["work_id"],
                "canon_status": "canon" if r["work_id"] in CANON_WORKS else r["work_id"],
                "verses": [{
                    "verse_id": vid,
                    "verse_num": r["verse"],
                    "text_english": r["text_english"],
                }],
                "unit_reason": "complete_thought",
            })
        return {"ok": True, "data": {
            "units": units,
            "next_cursor": (start + POOL) % max(total, 1) if total > POOL else None,
            "sort_applied": sort if sort in ("hot", "top", "new", "controversial", "best") else "hot",
            "sort_requested": sort,
            "canon_mode": canon_mode or "canon",
            "works": allow,
            "topic": topic,
            "topic_label": topic_label,
        }}
    finally:
        conn.close()


@router.get("/api/v1/feed/topics", operation_id="feed_list_topics")
def feed_list_topics():
    """Topic lanes for the feed: curated thematic clusters (multi-verse
    themes like Faith, Creation, Covenant) plus top entity tags by verse
    coverage. Each entry carries its verse count so the UI can show lane
    depth. No LLM, no request-time work — straight registry reads."""
    conn = get_db()
    try:
        clusters = []
        for r in conn.execute(
            """SELECT c.id, c.theme, c.description, COUNT(m.verse_id) AS n
                FROM thematic_clusters c
                LEFT JOIN thematic_cluster_members m ON m.cluster_id = c.id
                GROUP BY c.id HAVING n > 0 ORDER BY n DESC"""
        ).fetchall():
            clusters.append({
                "id": r["id"], "label": r["theme"],
                "description": (r["description"] or "")[:140],
                "verses": r["n"], "kind": "cluster",
            })
        entities = []
        for r in conn.execute(
            """SELECT ve.entity_id AS id, COUNT(DISTINCT ve.verse_id) AS n,
                       COALESCE(el.english_name, ve.entity_id) AS label
                FROM verse_entities ve
                LEFT JOIN entity_links el ON el.entity_id = ve.entity_id
                GROUP BY ve.entity_id HAVING n >= 20
                ORDER BY n DESC LIMIT 40"""
        ).fetchall():
            entities.append({
                "id": r["id"],
                "label": str(r["label"] or r["id"]).capitalize(),
                "description": "", "verses": r["n"], "kind": "entity",
            })
        return {"ok": True, "data": {"clusters": clusters, "entities": entities}}
    finally:
        conn.close()
@router.get("/api/v1/feed/posts", operation_id="feed_list_posts")
def feed_list_posts(community: str = "", limit: int = 10, cursor: int | None = None):
    """Human posts feed — newest first, endless via id cursor."""
    limit = max(1, min(limit, 25))
    conn = get_db()
    try:
        ensure_feed_schema(conn)
        clauses = ["status = 'visible'"]
        params: list = []
        if community:
            clauses.append("community = ?")
            params.append(community)
        if cursor is not None:
            clauses.append("id < ?")
            params.append(cursor)
        where = " AND ".join(clauses)
        rows = conn.execute(
            f"""
            SELECT p.*, (SELECT COUNT(*) FROM feed_comments c
                         WHERE c.ref_type = 'post' AND c.ref_id = CAST(p.id AS TEXT)
                           AND c.status = 'visible') AS comment_count
            FROM feed_posts p WHERE {where}
            ORDER BY p.id DESC LIMIT ?
            """,
            params + [limit + 1],
        ).fetchall()
        has_more = len(rows) > limit
        rows = rows[:limit]
        posts = [dict(r) for r in rows]
        return {"ok": True, "data": {
            "posts": posts,
            "next_cursor": rows[-1]["id"] if has_more and rows else None,
        }}
    finally:
        conn.close()


@router.post("/api/v1/feed/posts", operation_id="feed_create_post")
def feed_create_post(post: PostCreate, user_id: str = "", session_token: str = "",
                     authorization: str = ""):
    """Create a human post. Author resolved server-side, never from the body."""
    author = _owner_id(user_id, session_token, authorization)
    title = (post.title or "").strip()
    body = (post.body or "").strip()
    if not title:
        raise HTTPException(status_code=400, detail="Title is required.")
    if len(title) > 200 or len(body) > 5000:
        raise HTTPException(status_code=400, detail="Title (200) or body (5000) too long.")
    conn = get_db()
    try:
        ensure_feed_schema(conn)
        if post.verse_ref:
            v = conn.execute("SELECT id FROM verses WHERE id = ?", (post.verse_ref,)).fetchone()
            if not v:
                raise HTTPException(status_code=400, detail=f"Unknown verse_ref: {post.verse_ref}")
        recent = conn.execute(
            "SELECT COUNT(*) AS c FROM feed_posts WHERE author = ? AND created_at > datetime('now', '-1 minute')",
            (author,),
        ).fetchone()["c"]
        ok, status, err = _moderate(title + "\n" + body, recent)
        if not ok:
            raise HTTPException(status_code=400 if "Rate" not in err else 429, detail=err)
        cur = conn.execute(
            """INSERT INTO feed_posts (community, title, body, verse_ref, author, status)
               VALUES (?, ?, ?, ?, ?, ?)""",
            [(post.community or "general").strip()[:40] or "general",
             title, body, post.verse_ref, author, status],
        )
        conn.commit()
        row = conn.execute("SELECT * FROM feed_posts WHERE id = ?", (cur.lastrowid,)).fetchone()
        return {"ok": True, "data": {"post": dict(row), "held": status == "held"}}
    finally:
        conn.close()


@router.get("/api/v1/feed/comments", operation_id="feed_list_comments")
def feed_list_comments(ref_type: str = "verse", ref_id: str = ""):
    """Visible comments for a verse or post — oldest first."""
    if ref_type not in ("verse", "post") or not ref_id:
        raise HTTPException(status_code=400, detail="ref_type (verse|post) and ref_id required.")
    conn = get_db()
    try:
        ensure_feed_schema(conn)
        rows = conn.execute(
            """SELECT * FROM feed_comments
               WHERE ref_type = ? AND ref_id = ? AND status = 'visible'
               ORDER BY id ASC LIMIT 200""",
            (ref_type, ref_id),
        ).fetchall()
        return {"ok": True, "data": {"comments": [dict(r) for r in rows]}}
    finally:
        conn.close()


@router.post("/api/v1/feed/comments", operation_id="feed_create_comment")
def feed_create_comment(c: CommentCreate, user_id: str = "", session_token: str = "",
                       authorization: str = ""):
    """Comment on a verse or post (threaded via parent_id)."""
    author = _owner_id(user_id, session_token, authorization)
    if c.ref_type not in ("verse", "post") or not c.ref_id:
        raise HTTPException(status_code=400, detail="ref_type (verse|post) and ref_id required.")
    conn = get_db()
    try:
        ensure_feed_schema(conn)
        if c.ref_type == "verse":
            v = conn.execute("SELECT id FROM verses WHERE id = ?", (c.ref_id,)).fetchone()
            if not v:
                raise HTTPException(status_code=400, detail=f"Unknown verse: {c.ref_id}")
        else:
            p = conn.execute("SELECT id FROM feed_posts WHERE id = ?",
                             (int(c.ref_id) if str(c.ref_id).isdigit() else -1,)).fetchone()
            if not p:
                raise HTTPException(status_code=400, detail=f"Unknown post: {c.ref_id}")
        if c.parent_id is not None:
            par = conn.execute("SELECT ref_type, ref_id FROM feed_comments WHERE id = ?",
                               (c.parent_id,)).fetchone()
            if not par or par["ref_type"] != c.ref_type or par["ref_id"] != c.ref_id:
                raise HTTPException(status_code=400, detail="parent_id belongs to another thread.")
        recent = conn.execute(
            "SELECT COUNT(*) AS c FROM feed_comments WHERE author = ? AND created_at > datetime('now', '-1 minute')",
            (author,),
        ).fetchone()["c"]
        ok, status, err = _moderate(c.body, recent)
        if not ok:
            raise HTTPException(status_code=400 if "Rate" not in err else 429, detail=err)
        cur = conn.execute(
            """INSERT INTO feed_comments (ref_type, ref_id, parent_id, author, body, status)
               VALUES (?, ?, ?, ?, ?, ?)""",
            (c.ref_type, c.ref_id, c.parent_id, author, (c.body or "").strip(), status),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM feed_comments WHERE id = ?", (cur.lastrowid,)).fetchone()
        return {"ok": True, "data": {"comment": dict(row), "held": status == "held"}}
    finally:
        conn.close()


@router.post("/api/v1/feed/interact", operation_id="feed_interact")
def feed_interact(body: InteractIn, user_id: str = "", session_token: str = "",
                  authorization: str = ""):
    """Record a vote/save. One row per author+item (last-write-wins).

    These rows are the future Hot/Wilson inputs — the tally returned here is
    the simple sum until the ranking engine lands.
    """
    author = _owner_id(user_id, session_token, authorization)
    if not body.item_id or body.action not in ("up", "down", "clear", "save", "unsave"):
        raise HTTPException(status_code=400, detail="item_id and action (up|down|clear|save|unsave) required.")
    conn = get_db()
    try:
        ensure_feed_schema(conn)
        row = conn.execute("SELECT value, saved FROM feed_votes WHERE author = ? AND item_id = ?",
                           (author, body.item_id)).fetchone()
        value = row["value"] if row else 0
        saved = row["saved"] if row else 0
        if body.action == "up":
            value = 1
        elif body.action == "down":
            value = -1
        elif body.action == "clear":
            value = 0
        elif body.action == "save":
            saved = 1
        elif body.action == "unsave":
            saved = 0
        conn.execute(
            """INSERT INTO feed_votes (author, item_id, value, saved, updated_at)
               VALUES (?, ?, ?, ?, datetime('now'))
               ON CONFLICT(author, item_id) DO UPDATE
               SET value = excluded.value, saved = excluded.saved, updated_at = datetime('now')""",
            (author, body.item_id, value, saved),
        )
        conn.commit()
        tally = conn.execute(
            "SELECT COALESCE(SUM(value), 0) AS score, COALESCE(SUM(saved), 0) AS saves,"
            " COUNT(*) AS votes FROM feed_votes WHERE item_id = ?",
            (body.item_id,),
        ).fetchone()
        return {"ok": True, "data": {
            "item_id": body.item_id, "mine": {"value": value, "saved": saved},
            "score": tally["score"], "saves": tally["saves"], "votes": tally["votes"],
        }}
    finally:
        conn.close()
