#!/usr/bin/env python3
"""Recompute reading-lesson chapter metadata from the OT verse corpus.

Finds reading lessons whose explanation/key points/practice verse count or
reference disagree with scripture.db (e.g. read_zec8 had 0 verses after a
bad book id, read_exo12 said 50 instead of 51 because the seeder capped
chapter reads at LIMIT 50). Updates explanation, key points, worked
examples, verse_preview, node description, and count/reference practice
answers in place. Idempotent.

Usage:
    python3 scripts/repair_hebrew_reading_metadata.py --dry-run
    python3 scripts/repair_hebrew_reading_metadata.py --apply
"""
import argparse
import json
import re
import sqlite3
from pathlib import Path

BASE = Path(__file__).resolve().parent.parent
MEM_DB = BASE / "data" / "memorize.db"
SCRIPTURE_DB = BASE / "data" / "processed" / "scripture.db"

BOOK_IDS = {
    "Genesis": "gen", "Exodus": "exo", "Leviticus": "lev", "Numbers": "num",
    "Deuteronomy": "deu", "Joshua": "josh", "Judges": "judg", "Ruth": "ruth",
    "1 Samuel": "1sam", "2 Samuel": "2sam", "1 Kings": "1kgs", "2 Kings": "2kgs",
    "Isaiah": "isa", "Jeremiah": "jer", "Ezekiel": "ezek", "Psalms": "psa",
    "Zechariah": "zech", "Malachi": "mal", "Ezra": "ezra", "Nehemiah": "neh",
    "Esther": "esth", "Job": "job", "Proverbs": "prov", "Ecclesiastes": "eccl",
    "Song of Songs": "song", "Lamentations": "lam", "Daniel": "dan",
    "Hosea": "hos", "Joel": "joel", "Amos": "amos", "Obadiah": "obad",
    "Jonah": "jonah", "Micah": "mic", "Nahum": "nah", "Habakkuk": "hab",
    "Zephaniah": "zeph", "Haggai": "hag",
}
TITLE_RE = re.compile(r"^((?:1 |2 |3 )?[A-Za-z]+(?: [A-Za-z]+)?)\s+(\d+)\s+—")
CHAPTER_RE = re.compile(r"Chapter:\s*([a-z0-9]+)\.(\d+)\s*\((\d+) verses\)")


def parse_book_chapter(title):
    m = TITLE_RE.match(title or "")
    if not m:
        return None
    book = BOOK_IDS.get(m.group(1).strip())
    if not book:
        # Multi-word names (Song of Songs) aren't in the current reading set.
        return None
    return book, int(m.group(2))


def patch_strings(value, repl):
    if isinstance(value, str):
        return repl(value)
    if isinstance(value, list):
        return [patch_strings(v, repl) for v in value]
    if isinstance(value, dict):
        return {k: patch_strings(v, repl) for k, v in value.items()}
    return value


def repair(conn, scripture, dry=False):
    changed = []
    for row in conn.execute("""SELECT n.id,n.title,n.description,l.content_json
            FROM hebrew_nodes n JOIN hebrew_lessons l ON l.node_id=n.id
            WHERE n.category='reading' AND n.id LIKE 'read_%' ORDER BY n.id"""):
        parsed = parse_book_chapter(row["title"])
        if not parsed:
            continue
        book, chapter = parsed
        verses = scripture.execute(
            "SELECT text_english FROM verses WHERE book_id=? AND chapter=? ORDER BY verse",
            (book, chapter)).fetchall()
        n_verses = len(verses)
        if n_verses == 0:
            continue
        ref = f"{book}.{chapter}.1"
        preview = " ".join(v[0] for v in verses if v[0])[:300]
        lesson = json.loads(row["content_json"])
        before = json.dumps(lesson, ensure_ascii=False, sort_keys=True)
        lesson["explanation"] = re.sub(
            r"This chapter has \d+ verses\.",
            f"This chapter has {n_verses} verses.",
            lesson.get("explanation") or "",
        )
        kps = lesson.get("key_points") or []
        if kps:
            kps[0] = f"Chapter: {book}.{chapter} ({n_verses} verses)"
        else:
            lesson["key_points"] = [f"Chapter: {book}.{chapter} ({n_verses} verses)"]
        lesson["verse_preview"] = preview
        pattern = re.compile(r"Chapter:\s*[a-z0-9]+\.\d+\s*\(\d+ verses\)")

        def repl(text):
            text = pattern.sub(f"Chapter: {book}.{chapter} ({n_verses} verses)", text)
            text = re.sub(r"This chapter has \d+ verses\.", f"This chapter has {n_verses} verses.", text)
            return text

        for key in ("key_points", "worked_examples"):
            if key in lesson:
                lesson[key] = patch_strings(lesson[key], repl)
        after = json.dumps(lesson, ensure_ascii=False, sort_keys=True)
        lesson_changed = before != after
        desc = f"Read {book}.{chapter} — {n_verses} verses"
        node_changed = (row["description"] or "") != desc
        practice_changes = []
        for p in conn.execute(
                """SELECT id,question_text,correct_answer FROM hebrew_practice_items
                   WHERE node_id=? ORDER BY id""", (row["id"],)).fetchall():
            q = p["question_text"] or ""
            new_answer = p["correct_answer"]
            if q.startswith("How many verses in "):
                new_answer = str(n_verses)
            elif q.startswith("What is the reference of this reading?"):
                new_answer = ref
            elif "chapter has" in q or "Chapter:" in q:
                # Practice prompts rarely quote metadata; update if present.
                new_q = repl(q)
                if new_q != q and not dry:
                    conn.execute("UPDATE hebrew_practice_items SET question_text=? WHERE id=?", (new_q, p["id"]))
            if new_answer != p["correct_answer"]:
                practice_changes.append((p["id"], p["correct_answer"], new_answer))
                if not dry:
                    conn.execute("UPDATE hebrew_practice_items SET correct_answer=? WHERE id=?",
                                 (new_answer, p["id"]))
        if lesson_changed or node_changed or practice_changes:
            changed.append((row["id"], n_verses, node_changed, lesson_changed, len(practice_changes)))
            if not dry:
                if lesson_changed:
                    conn.execute(
                        "UPDATE hebrew_lessons SET content_json=?,version=version+1,updated_at=datetime('now') WHERE node_id=?",
                        (json.dumps(lesson, ensure_ascii=False), row["id"]))
                if node_changed:
                    conn.execute("UPDATE hebrew_nodes SET description=? WHERE id=?", (desc, row["id"]))
    return changed


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--apply", action="store_true")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--db", type=Path, default=MEM_DB)
    ap.add_argument("--scripture-db", type=Path, default=SCRIPTURE_DB)
    args = ap.parse_args()
    dry = not args.apply
    conn = sqlite3.connect(str(args.db)); conn.row_factory = sqlite3.Row
    scripture = sqlite3.connect(f"file:{args.scripture_db}?mode=ro", uri=True)
    scratch = sqlite3.connect(":memory:"); scratch.row_factory = sqlite3.Row
    changed = repair(conn, scripture, dry)
    print(json.dumps({"reading_lessons_repaired": len(changed), "rows": changed[:20]}, ensure_ascii=False, indent=2))
    if not dry:
        conn.commit()
        print(f"applied to {args.db}")
    conn.close(); scripture.close()


if __name__ == "__main__":
    main()
