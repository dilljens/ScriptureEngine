"""Every flashcard and drill card must carry real Hebrew — never an ASCII
catalog key ('qal_pf', 'qatl', 'final') posing as a headword, and never a
blank Hebrew face where the lesson owns Hebrew.

English-only reading-comprehension checks are the one documented exception.
"""
import json
import re
import sqlite3

from web.routes import hebrew
from web.routes.hebrew import _hebrew_headword, _is_hebrew_script, _first_hebrew_run

READING_NODES = ("read_gen1", "read_gen2")


def _memdb():
    conn = sqlite3.connect(str(hebrew.MEM_DB))
    conn.row_factory = sqlite3.Row
    return conn


def test_no_ascii_junk_surfaced_as_hebrew(client):
    """Simulate the API headword surfacing for all 706 lessons.

    ASCII catalog keys ('qal_pf', 'qatl', 'final', 'begadkefat', ...) must
    filter to ""; anything carrying Hebrew script must pass through intact.
    """
    with _memdb() as conn:
        rows = conn.execute(
            "SELECT node_id, content_json FROM hebrew_lessons").fetchall()
    assert len(rows) > 700
    surfaced_junk, lost_hebrew = [], []
    for row in rows:
        try:
            content = json.loads(row["content_json"])
        except (TypeError, json.JSONDecodeError):
            continue
        raw = content.get("hebrew") or content.get("glyph") or ""
        surfaced = _hebrew_headword(raw)
        if surfaced and not _is_hebrew_script(surfaced):
            surfaced_junk.append((row["node_id"], surfaced))
        if _is_hebrew_script(raw) and surfaced != raw:
            lost_hebrew.append((row["node_id"], raw))
    assert surfaced_junk == [], f"fake Hebrew still surfaced: {surfaced_junk[:10]}"
    assert lost_hebrew == [], f"real Hebrew dropped by filter: {lost_hebrew[:10]}"


def test_final_letters_surface_real_hebrew(client):
    for node_id, letter in {"kaf_final": "ך", "mem_final": "ם", "nun_final": "ן",
                            "pe_final": "ף", "tsade_final": "ץ"}.items():
        response = client.get(f"/api/v1/hebrew/lesson/{node_id}")
        assert response.status_code == 200, response.text
        assert response.json()["data"]["hebrew"] == letter


def test_ascii_catalog_key_lessons_surface_empty_hebrew(client):
    for node_id in ("qal_perfect", "noun_pattern_qatl", "preposition_independent",
                    "root_concept", "binyan_intro"):
        response = client.get(f"/api/v1/hebrew/lesson/{node_id}")
        assert response.status_code == 200, response.text
        assert response.json()["data"]["hebrew"] == "", node_id


def test_verb_drills_all_carry_a_hebrew_example(client):
    response = client.get("/api/v1/hebrew/verb-drill", params={"limit": 500})
    assert response.status_code == 200, response.text
    drills = response.json()["data"]["drills"]
    assert len(drills) >= 10
    missing = [d["question"][:60] for d in drills if not _is_hebrew_script(d.get("hebrew_example"))]
    assert missing == [], f"verb drills without a Hebrew example: {missing[:5]}"


def _prompt_blob(question):
    options = question.get("options") or []
    return (question.get("question") or "") + " " + " ".join(str(o) for o in options)


def test_practice_items_have_hebrew_or_context(client):
    """Staged-lesson cards: Hebrew in the prompt, a vetted context line,
    or Hebrew on the answer side (production cards like 'type the letter').
    Only English reading-comprehension checks and lessons with no Hebrew
    content at all may carry none.
    """
    with _memdb() as conn:
        node_ids = [r[0] for r in conn.execute(
            "SELECT DISTINCT node_id FROM hebrew_practice_items").fetchall()]
        assert len(node_ids) > 50
        lesson_texts = {}
        for (nid, content_json) in conn.execute(
                "SELECT node_id, content_json FROM hebrew_lessons"):
            try:
                content = json.loads(content_json) or {}
            except (TypeError, json.JSONDecodeError):
                content = {}
            parts = [content.get("explanation") or ""]
            parts.extend(content.get("key_points") or [])
            worked = content.get("worked_examples") or []
            if isinstance(worked, list):
                parts.extend(json.dumps(w, ensure_ascii=False) for w in worked)
            lesson_texts[nid] = "\n".join(str(p) for p in parts)
    bad = []
    for node_id in node_ids:
        items = client.get(f"/api/v1/hebrew/practice/{node_id}").json()["data"]["items"]
        for item in items:
            blob = (item["question_text"] or "") + " " + str(item.get("options_json") or "")
            if _is_hebrew_script(blob) or _is_hebrew_script(item.get("hebrew_context")):
                continue
            if item.get("hebrew_word"):
                continue  # audio-backed headword: Hebrew arrives as sound
            with _memdb() as conn2:
                correct = conn2.execute(
                    "SELECT correct_answer FROM hebrew_practice_items WHERE id=?",
                    (item["id"],)).fetchone()[0]
            if _is_hebrew_script(correct):
                continue  # production card: Hebrew lives in the answer
            if node_id.startswith("read_"):
                continue  # English reading-comprehension checks
            # The code attaches the lesson's own Hebrew example whenever the
            # prompt and answer are Hebrew-free. If the lesson text yields
            # one and it is missing, that is a real gap. (Pure verse-witness
            # fallback needs the full scripture DB; covered separately.)
            if _first_hebrew_run(lesson_texts.get(node_id)):
                bad.append((node_id, (item["question_text"] or "")[:70]))
            continue
    assert bad == [], f"drill cards with no Hebrew anywhere: {bad[:10]}"


def test_no_english_only_cards_with_full_db(client, monkeypatch):
    """The whole deck: every card carries Hebrew when the full DB is present.

    Reading questions resolve to their verse, 'match the English word'
    cards to the grounded Hebrew form, transliteration questions to the
    cited paradigm word or named letters. Skipped where the scripture DB
    is a small fixture without verses.
    """
    import sqlite3 as _sqlite
    import web.routes.hebrew as hebrew_routes
    from pathlib import Path
    prod = Path("data/processed/scripture.db")
    if not prod.exists():
        raise unittest.SkipTest("full scripture DB not present")
    probe = _sqlite.connect(str(prod))
    try:
        if probe.execute("select count(*) from verses").fetchone()[0] < 1000:
            raise unittest.SkipTest("scripture DB has no verses")
    finally:
        probe.close()
    monkeypatch.setattr(hebrew_routes, "get_db",
                          lambda: _sqlite.connect(str(prod)))
    with _memdb() as conn:
        node_ids = [r[0] for r in conn.execute(
            "SELECT DISTINCT node_id FROM hebrew_practice_items").fetchall()]
    bad = []
    for node_id in node_ids:
        items = client.get(f"/api/v1/hebrew/practice/{node_id}").json()["data"]["items"]
        with _memdb() as conn2:
            corrects = {r[0]: r[1] for r in conn2.execute(
                "SELECT id, correct_answer FROM hebrew_practice_items WHERE node_id=?", (node_id,))}
        for item in items:
            blob = (item["question_text"] or "") + " " + str(item.get("options_json") or "")
            if _is_hebrew_script(blob) or _is_hebrew_script(item.get("hebrew_context")):
                continue
            if item.get("hebrew_word"):
                continue
            if _is_hebrew_script(corrects.get(item["id"])):
                continue
            bad.append((node_id, (item["question_text"] or "")[:70]))
    assert bad == [], f"English-only cards remain: {bad[:10]}"


def test_context_falls_back_to_verse_witness(client, monkeypatch):
    """Lessons with no Hebrew in their own text still get a verse witness."""
    import unittest
    from pathlib import Path
    import web.routes.hebrew as hebrew_routes
    prod = Path("data/processed/scripture.db")
    if not prod.exists():
        raise unittest.SkipTest("full scripture DB not present")
    import sqlite3 as _sqlite
    monkeypatch.setattr(hebrew_routes, "get_db",
                          lambda: _sqlite.connect(str(prod)))
    with _memdb() as conn:
        ctx = hebrew_routes._node_hebrew_context(conn, "binyan_intro", {})
    assert _is_hebrew_script(ctx), "binyan_intro should resolve a verse witness"


def test_lesson_quiz_context_never_leaks_an_answer(client):
    for node_id in ("qal_perfect", "noun_number", "aleph", "root_כתב"):
        payload = client.get(f"/api/v1/hebrew/lesson/{node_id}/quiz").json()["data"]
        for question in payload["questions"]:
            context = question.get("hebrew_context") or ""
            if not context:
                continue
            assert not _is_hebrew_script(question.get("question")), question
            assert not any(_is_hebrew_script(o) for o in (question.get("options") or [])), question
            for key in ("answer", "correct_answer", "correct"):
                assert context not in str(question.get(key) or ""), question
