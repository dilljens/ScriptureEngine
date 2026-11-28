#!/usr/bin/env python3
"""Seed starter posts for s/ communities — scripture-anchored discussion seeds.

Each starter is one great passage on the community topic (Alma 32 in s/faith,
Enos in s/repentance, …) quoting the anchor verse + a one-line prompt.
Idempotent: skips posts whose (community, title) already exists.

Usage:
  .venv/bin/python3 scripts/seed_feed_posts.py              # seed missing only
  .venv/bin/python3 scripts/seed_feed_posts.py --reset      # delete seeded + reseed
"""

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent))
from lib.db import get_db
from web.routes.feed import ensure_feed_schema

AUTHOR = "scriptureengine"

STARTERS = [
    # ── s/faith ──
    {
        "community": "faith",
        "title": "Alma 32:27–28 — Experiment upon the word",
        "verse_ref": "alma.32.27",
        "prompt": "What is one small experiment on the word you could try this week?",
    },
    {
        "community": "faith",
        "title": "Hebrews 11:1 — The definition",
        "verse_ref": "heb.11.1",
        "prompt": "How have you seen evidence of things not seen?",
    },
    {
        "community": "faith",
        "title": "Ether 12:6 — Dispute not because ye see not",
        "verse_ref": "ether.12.6",
        "prompt": "When has faith come before the miracle for you?",
    },
    # ── s/repentance ──
    {
        "community": "repentance",
        "title": "Enos 1:4 — My soul hungered",
        "verse_ref": "enos.1.4",
        "prompt": "What does hungering for forgiveness feel like in your own words?",
    },
    {
        "community": "repentance",
        "title": "Mosiah 4:2 — View themselves in their carnal state",
        "verse_ref": "mosiah.4.2",
        "prompt": "Why does seeing ourselves clearly come before joy?",
    },
    {
        "community": "repentance",
        "title": "Isaiah 1:18 — Though your sins be as scarlet",
        "verse_ref": "isa.1.18",
        "prompt": "What does 'white as snow' mean to someone starting over today?",
    },
]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--reset", action="store_true",
                    help="Delete seed-authored posts, then reseed.")
    args = ap.parse_args()

    conn = get_db()
    ensure_feed_schema(conn)
    if args.reset:
        conn.execute("DELETE FROM feed_comments WHERE ref_type = 'post' AND ref_id IN "
                     "(SELECT CAST(id AS TEXT) FROM feed_posts WHERE author = ?)", (AUTHOR,))
        conn.execute("DELETE FROM feed_posts WHERE author = ?", (AUTHOR,))
        conn.commit()
        print("Cleared seed posts.")

    created, skipped = 0, 0
    for s in STARTERS:
        exists = conn.execute(
            "SELECT id FROM feed_posts WHERE community = ? AND title = ?",
            (s["community"], s["title"]),
        ).fetchone()
        if exists:
            skipped += 1
            continue
        verse = conn.execute(
            "SELECT v.text_english, b.title AS book, v.chapter, v.verse "
            "FROM verses v JOIN books b ON b.id = v.book_id WHERE v.id = ?",
            (s["verse_ref"],),
        ).fetchone()
        if not verse:
            print(f"SKIP (no verse): {s['verse_ref']}")
            skipped += 1
            continue
        ref_label = f"{verse['book']} {verse['chapter']}:{verse['verse']}"
        body = f"\"{verse['text_english']}\"\n— {ref_label}\n\n{s['prompt']}"
        conn.execute(
            """INSERT INTO feed_posts (community, title, body, verse_ref, author, status)
               VALUES (?, ?, ?, ?, ?, 'visible')""",
            (s["community"], s["title"], body, s["verse_ref"], AUTHOR),
        )
        created += 1
        print(f"+ s/{s['community']}: {s['title']}")
    conn.commit()
    conn.close()
    print(f"Done: {created} created, {skipped} skipped.")


if __name__ == "__main__":
    main()
