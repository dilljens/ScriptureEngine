#!/usr/bin/env python3
"""Give the five final-letter lessons their real Hebrew headwords.

kaf_final etc. store the ASCII catalog key 'final' in `glyph`, so the API
surfaces no Hebrew and flashcards/audio lookups for ך ם ן ף ץ have nothing
to attach to. Each lesson's own explanation names its letter, so this writes
that letter into `glyph`. Idempotent — safe to re-run.
"""
import json
import sqlite3
import sys
from pathlib import Path

MEM_DB = Path(__file__).resolve().parent.parent / "data" / "memorize.db"
FINAL_LETTERS = {
    "kaf_final": "ך",
    "mem_final": "ם",
    "nun_final": "ן",
    "pe_final": "ף",
    "tsade_final": "ץ",
}

def main() -> int:
    if not MEM_DB.exists():
        print(f"missing DB: {MEM_DB}", file=sys.stderr)
        return 2
    conn = sqlite3.connect(str(MEM_DB))
    updated = 0
    for node_id, letter in FINAL_LETTERS.items():
        row = conn.execute(
            "SELECT content_json FROM hebrew_lessons WHERE node_id = ?", (node_id,)
        ).fetchone()
        if not row:
            print(f"SKIP {node_id}: no lesson row")
            continue
        try:
            content = json.loads(row[0])
        except (TypeError, json.JSONDecodeError):
            print(f"SKIP {node_id}: bad JSON")
            continue
        if content.get("glyph") == letter:
            print(f"ok {node_id}: already {letter}")
            continue
        if letter not in json.dumps(content, ensure_ascii=False):
            print(f"REFUSE {node_id}: {letter} not named in lesson content")
            continue
        content["glyph"] = letter
        conn.execute(
            "UPDATE hebrew_lessons SET content_json = ? WHERE node_id = ?",
            (json.dumps(content, ensure_ascii=False), node_id),
        )
        print(f"patched {node_id}: glyph -> {letter}")
        updated += 1
    conn.commit()
    total = conn.execute(
        "SELECT COUNT(*) FROM hebrew_lessons WHERE node_id LIKE '%_final'"
    ).fetchone()[0]
    conn.close()
    print(f"updated={updated} final_lessons={total}")
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
