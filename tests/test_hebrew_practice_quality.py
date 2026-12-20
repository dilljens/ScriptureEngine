"""Live Hebrew practice bank stays free of legacy unsafe item classes."""
import sqlite3
from pathlib import Path

import pytest

from scripts.validate_hebrew_learning_content import validate

ROOT = Path(__file__).resolve().parent.parent
MEM_DB = ROOT / "data" / "memorize.db"


def _db():
    if not MEM_DB.exists():
        pytest.skip("local memorize.db not present")
    return sqlite3.connect(f"file:{MEM_DB}?mode=ro", uri=True)


def test_live_hebrew_content_passes_validator():
    _db().close()
    assert validate(MEM_DB) == []


def test_no_true_false_or_answer_leaking_parse_prompts():
    conn = _db()
    assert conn.execute(
        "SELECT COUNT(*) FROM hebrew_practice_items WHERE question_type='true_false'"
    ).fetchone()[0] == 0
    for qid, qtext in conn.execute(
        "SELECT id, question_text FROM hebrew_practice_items WHERE question_type='parse'"
    ):
        assert "(e.g. '" not in (qtext or ""), qid
    conn.close()


def test_vocabulary_identity_is_pointed_and_root_consistent():
    conn = _db()
    conn.row_factory = sqlite3.Row
    import json
    import re
    rows = conn.execute(
        "SELECT n.id, n.description, l.content_json FROM hebrew_nodes n "
        "JOIN hebrew_lessons l ON l.node_id=n.id "
        "WHERE n.category='word' AND n.id GLOB 'vocab_*'"
    ).fetchall()
    assert len(rows) >= 500
    for row in rows:
        data = json.loads(row["content_json"])
        assert re.search(r"[\u0591-\u05C7]", data["hebrew"]), row["id"]
        assert data["gloss"] and data["transliteration"], row["id"]
        root_match = re.search(r"Root:\s*([\u0590-\u05FF/]+)", row["description"] or "")
        if root_match and data.get("root"):
            expected = re.sub(r"[\u0591-\u05C7]", "",
                              root_match.group(1).split("/")[0])
            assert data["root"] == expected, row["id"]
    conn.close()


def test_reading_lesson_metadata_matches_verse_corpus():
    conn = _db()
    conn.row_factory = sqlite3.Row
    scrip_path = ROOT / "data" / "processed" / "scripture.db"
    if not scrip_path.exists():
        pytest.skip("local scripture.db not present")
    scripture = sqlite3.connect(f"file:{scrip_path}?mode=ro", uri=True)
    import json
    import re
    book_ids = {
        "Genesis": "gen", "Exodus": "exo", "Leviticus": "lev", "Numbers": "num",
        "Deuteronomy": "deu", "Joshua": "josh", "Judges": "judg", "Ruth": "ruth",
        "1 Samuel": "1sam", "2 Samuel": "2sam", "1 Kings": "1kgs", "2 Kings": "2kgs",
        "Isaiah": "isa", "Jeremiah": "jer", "Ezekiel": "ezek", "Psalms": "psa",
        "Zechariah": "zech",
    }
    checked = 0
    for row in conn.execute(
            """SELECT n.title,l.content_json FROM hebrew_nodes n
               JOIN hebrew_lessons l ON l.node_id=n.id
               WHERE n.category='reading' AND n.id LIKE 'read_%'"""):
        m = re.match(r"^((?:1 |2 |3 )?[A-Za-z]+)\s+(\d+)\s+—", row["title"] or "")
        if not m or m.group(1) not in book_ids:
            continue
        book, chapter = book_ids[m.group(1)], int(m.group(2))
        actual = scripture.execute(
            "SELECT COUNT(*) FROM verses WHERE book_id=? AND chapter=?",
            (book, chapter)).fetchone()[0]
        lesson = json.loads(row["content_json"])
        assert actual > 0, (row["title"], book, chapter)
        assert f"This chapter has {actual} verses." in lesson["explanation"], row["title"]
        assert lesson["key_points"][0] == f"Chapter: {book}.{chapter} ({actual} verses)", row["title"]
        checked += 1
    assert checked >= 25
    conn.close(); scripture.close()
