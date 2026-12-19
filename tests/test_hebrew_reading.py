"""Reading lookup and explicit word enrollment keep FSRS evidence separate."""
import contextlib
import json
import sqlite3

from web.routes import hebrew


def test_hebrew_lookup_is_idempotent_and_does_not_grade_a_word(client):
    payload = {"surface": "אֵת", "verse_id": "gen.1.1", "user_id": "anon_readingtest"}
    for _ in range(2):
        assert client.post("/api/v1/hebrew/reading-encounter", json=payload).status_code == 200
    assert client.post("/api/v1/hebrew/reading-encounter", json={**payload, "action": "graded"}).status_code == 400
    with contextlib.closing(sqlite3.connect(hebrew.MEM_DB)) as conn:
        assert conn.execute("SELECT count(*) FROM hebrew_reading_lookups WHERE user_id=?", (payload["user_id"],)).fetchone()[0] == 1
        assert conn.execute("SELECT count(*) FROM hebrew_review_state WHERE user_id=?", (payload["user_id"],)).fetchone()[0] == 0
        assert conn.execute("SELECT count(*) FROM hebrew_progress WHERE user_id=?", (payload["user_id"],)).fetchone()[0] == 0


def test_hebrew_mining_uses_the_verse_lemma_and_schedules_unreviewed_word(client):
    user = "anon_miningtest"
    node = "vocab_reading_mining_fixture"
    with contextlib.closing(sqlite3.connect(hebrew.MEM_DB)) as conn, conn:
        conn.execute("INSERT INTO hebrew_nodes (id, title, level, category) VALUES (?, 'Test lemma', 4, 'word')", (node,))
        conn.execute("INSERT INTO hebrew_lessons (node_id, content_json) VALUES (?, ?)", (
            node, json.dumps({"hebrew": "אֵת", "lemma": "99999"}),
        ))
    for _ in range(2):
        response = client.post("/api/v1/hebrew/add-word", params={
            "word": "וְאֵת", "lemma": "c/99999", "user_id": user,
        })
        assert response.status_code == 200, response.text
        data = response.json()["data"]
        assert data["node_id"] == node
        assert data["vocabulary"]["headword"] == "אֵת"
    with contextlib.closing(sqlite3.connect(hebrew.MEM_DB)) as conn:
        states = conn.execute(
            "SELECT reps, last_review FROM hebrew_review_state WHERE user_id=? AND node_id=?",
            (user, node),
        ).fetchall()
        assert states == [(0, None)]
    queue = client.get("/api/v1/hebrew/review-queue", params={"user_id": user, "include_new": False}).json()["data"]
    assert node in {item["node_id"] for item in queue["reviews"]}
