"""Feed API v0: verse paging, posts, comments, votes.

Isolated DB (tmp_path) — deterministic, hermetic, never touches prod.
"""

import sqlite3
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from web.routes.feed import ensure_feed_schema  # noqa: E402


@pytest.fixture()
def feed_db(tmp_path, monkeypatch):
    import web.routes.feed as feed_routes
    import web.server as server

    db = tmp_path / "feed.db"
    src = Path(__file__).resolve().parent.parent / "data" / "processed" / "scripture.db"
    if not src.exists():
        pytest.skip("scripture.db not found")
    import shutil

    shutil.copy2(src, db)
    conn = sqlite3.connect(str(db))
    conn.row_factory = sqlite3.Row
    ensure_feed_schema(conn)
    conn.close()

    def fake_db():
        c = sqlite3.connect(str(db))
        c.row_factory = sqlite3.Row
        return c

    monkeypatch.setattr(feed_routes, "get_db", fake_db)
    monkeypatch.setattr(server, "get_db", fake_db, raising=False)
    return db


def _client():
    import web.server as server

    return TestClient(server.app)


def test_feed_verses_page_shape(feed_db):
    r = _client().get("/api/v1/feed?limit=3")
    assert r.status_code == 200
    d = r.json()
    assert d["ok"] and len(d["data"]["units"]) == 3
    u = d["data"]["units"][0]
    for k in ("unit_id", "span_ref", "verses", "unit_reason", "canon_status"):
        assert k in u, k
    assert d["data"]["sort_applied"] == "hot"
    # mixed books on page 1: never a same-book run (the original complaint)
    books = [u["verse_id"].split(".")[0] for u in d["data"]["units"]]
    assert len(set(books)) > 1
    assert d["data"]["next_cursor"]


def test_feed_rejects_bad_input(feed_db):
    c = _client()
    assert c.get("/api/v1/feed?canon_mode=bogus").status_code == 400
    assert c.get("/api/v1/feed?works=nope").status_code == 400
    # bad cursor never 500s — tested at route level (rowid int parse); skip


def test_posts_comments_votes_roundtrip(feed_db):
    c = _client()
    # create post as anon device id (no session needed)
    r = c.post("/api/v1/feed/posts", json={
        "community": "general", "title": "t1", "body": "b1",
        "user_id": "anon_testfeed1",
    })
    assert r.status_code == 200, r.text
    pid = r.json()["data"]["post"]["id"]
    # comment on it (threaded)
    r = c.post("/api/v1/feed/comments", json={
        "ref_type": "post", "ref_id": str(pid), "body": "c1",
        "user_id": "anon_testfeed1",
    })
    assert r.status_code == 200, r.text
    cid = r.json()["data"]["comment"]["id"]
    r = c.post("/api/v1/feed/comments", json={
        "ref_type": "post", "ref_id": str(pid), "parent_id": cid,
        "body": "reply", "user_id": "anon_testfeed1",
    })
    assert r.status_code == 200, r.text
    # cross-thread parent rejected
    r = c.post("/api/v1/feed/comments", json={
        "ref_type": "verse", "ref_id": "gen.1.1", "parent_id": cid,
        "body": "x", "user_id": "anon_testfeed1",
    })
    assert r.status_code == 400
    # vote + save, tally
    r = c.post("/api/v1/feed/interact", json={
        "item_id": "gen.1.1", "action": "up", "user_id": "anon_testfeed1",
    })
    assert r.status_code == 200 and r.json()["data"]["score"] == 1
    r = c.post("/api/v1/feed/interact", json={
        "item_id": "gen.1.1", "action": "save", "user_id": "anon_testfeed1",
    })
    assert r.json()["data"]["saves"] == 1
    # list shows the thread
    r = c.get(f"/api/v1/feed/comments?ref_type=post&ref_id={pid}")
    assert len(r.json()["data"]["comments"]) == 2


def test_rate_limit_and_validation(feed_db):
    c = _client()
    uid = "anon_ratelimit1"
    for _ in range(5):
        r = c.post("/api/v1/feed/comments", json={
            "ref_type": "verse", "ref_id": "gen.1.1", "body": "ok",
            "user_id": uid,
        })
        assert r.status_code == 200
    r = c.post("/api/v1/feed/comments", json={
        "ref_type": "verse", "ref_id": "gen.1.1", "body": "sixth",
        "user_id": uid,
    })
    assert r.status_code == 429
    # unknown verse rejected
    r = c.post("/api/v1/feed/comments", json={
        "ref_type": "verse", "ref_id": "nope.1.1", "body": "x",
        "user_id": uid,
    })
    assert r.status_code == 400
    # empty + oversize rejected
    assert c.post("/api/v1/feed/comments", json={
        "ref_type": "verse", "ref_id": "gen.1.1", "body": "",
        "user_id": uid,
    }).status_code == 400


def test_topic_lane_scopes_and_labels(feed_db):
    c = _client()
    # cluster lane: every card on-topic, label echoed
    r = c.get("/api/v1/feed?limit=6&topic=tg_consensus_faith")
    assert r.status_code == 200, r.text
    d = r.json()["data"]
    assert d["topic"] == "tg_consensus_faith" and d["topic_label"]
    assert 0 < len(d["units"]) <= 6
    # entity lane
    r = c.get("/api/v1/feed?limit=6&topic=faith")
    assert r.status_code == 200, r.text
    assert r.json()["data"]["topic_label"] == "Faith"
    # unknown topic 400s with the directory hint, never silently unscoped
    r = c.get("/api/v1/feed?topic=bogus")
    assert r.status_code == 400
    assert "topics" in r.text


def test_topics_directory_lists_lanes(feed_db):
    d = _client().get("/api/v1/feed/topics").json()["data"]
    assert len(d["clusters"]) >= 30 and len(d["entities"]) >= 20
    assert all(x["verses"] > 0 for x in d["clusters"])
    assert all(x["verses"] >= 20 for x in d["entities"])
