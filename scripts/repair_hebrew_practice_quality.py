#!/usr/bin/env python3
"""Repair Hebrew practice items that fail the content validator.

The live bank carried three legacy classes:
  * true/false binary items (492 verse-presence pairs, 10 hand-verified
    Genesis 1 meaning claims, 2 rule checks) despite the Math Academy Way ban;
  * 42 verb-parse prompts whose "(e.g. 'Hiphil')" example printed the answer;
  * 3 typing groups that reused one generic question for multiple distinct
    surface forms.

Conversions preserve the learning target at a 4-option multiple-choice floor:
  * verse-presence pairs become "Which of these words appears in <verse>?"
    with the target plus three corpus-verified absent words;
  * Genesis 1 meaning claims become "Which statement is true of <verse>?"
    with the hand-verified true claim plus three verified-false statements;
  * the two rule checks become 4-option rule questions.

Idempotent: once no offending rows remain, --apply makes no changes.
Usage:
    python3 scripts/repair_hebrew_practice_quality.py --dry-run
    python3 scripts/repair_hebrew_practice_quality.py --apply
"""
import argparse
import json
import re
import sqlite3
from collections import defaultdict
from pathlib import Path

BASE = Path(__file__).resolve().parent.parent
MEM_DB = BASE / "data" / "memorize.db"
SCRIPTURE_DB = BASE / "data" / "processed" / "scripture.db"

BOOK_NAMES = {
    "gen": "Genesis", "exo": "Exodus", "lev": "Leviticus", "num": "Numbers",
    "deu": "Deuteronomy", "josh": "Joshua", "judg": "Judges", "ruth": "Ruth",
    "1sam": "1 Samuel", "2sam": "2 Samuel", "1kgs": "1 Kings", "2kgs": "2 Kings",
    "1chr": "1 Chronicles", "2chr": "2 Chronicles", "ezra": "Ezra", "neh": "Nehemiah",
    "esth": "Esther", "job": "Job", "psa": "Psalms", "prov": "Proverbs",
    "eccl": "Ecclesiastes", "song": "Song of Songs", "isa": "Isaiah", "jer": "Jeremiah",
    "lam": "Lamentations", "ezek": "Ezekiel", "dan": "Daniel", "hos": "Hosea",
    "joel": "Joel", "amos": "Amos", "obad": "Obadiah", "jonah": "Jonah",
    "mic": "Micah", "nah": "Nahum", "hab": "Habakkuk", "zeph": "Zephaniah",
    "hag": "Haggai", "zech": "Zechariah", "mal": "Malachi",
}

PRESENCE_RE = re.compile(r"^The word (.+?) \('(.+?)'\) appears in ([a-z0-9]+\.\d+\.\d+)\.$")
MEANING_RE = re.compile(r"Meaning claim on ([a-z0-9]+\.\d+\.\d+)")
CLEAN_HEB = re.compile(r"[\u0591-\u05AF\u05BD\u05BF\u05C0\u05C3\u05C6]")


def clean_hebrew(text):
    return CLEAN_HEB.sub("", text or "").replace("/", "").strip()


def fold_token(text):
    text = re.sub(r"[\u0591-\u05C7]", "", text or "").replace("/", "")
    return (text.replace("ך", "כ").replace("ם", "מ").replace("ן", "נ")
                .replace("ף", "פ").replace("ץ", "צ"))


def format_ref(ref):
    parts = (ref or "").split(".")
    if len(parts) != 3:
        return ref
    return f"{BOOK_NAMES.get(parts[0], parts[0])} {int(parts[1])}:{int(parts[2])}"


def verse_tokens(scripture, verse_id):
    row = scripture.execute("SELECT text_hebrew FROM verses WHERE id=?", (verse_id,)).fetchone()
    return {fold_token(tok) for tok in (row[0] if row else "").split()} - {""}


def migrate_presence(conn, scripture, dry):
    rows = conn.execute("""SELECT id,node_id,question_text,correct_answer,explanation
        FROM hebrew_practice_items
        WHERE question_type='true_false' AND question_text LIKE '%appears in%'
        ORDER BY id""").fetchall()
    if not rows:
        return 0
    vocabulary = []
    for r in conn.execute("""SELECT n.id,n.title,l.content_json FROM hebrew_nodes n
        JOIN hebrew_lessons l ON l.node_id=n.id WHERE n.category='word'"""):
        try:
            data = json.loads(r[2])
        except (TypeError, json.JSONDecodeError):
            continue
        surface = clean_hebrew(data.get("hebrew", ""))
        if not surface:
            continue
        vocabulary.append((r[0], surface, data.get("gloss", ""), data.get("ot_token_frequency") or 0))
    vocabulary.sort(key=lambda item: -item[3])
    by_node = defaultdict(list)
    for row in rows:
        m = PRESENCE_RE.match(row["question_text"])
        if m:
            by_node[row["node_id"]].append((row, m))
    created = 0
    delete_ids = []
    for node_id, pairs in by_node.items():
        true_pair = next(((row, m) for row, m in pairs if row["correct_answer"] == "True"), None)
        if not true_pair:
            continue
        row, m = true_pair
        target_surface = clean_hebrew(m.group(1))
        gloss = m.group(2)
        verse_id = m.group(3)
        vtoks = verse_tokens(scripture, verse_id)
        target_fold = fold_token(target_surface)
        if target_fold not in vtoks:
            continue
        foils = []
        seen = {target_fold}
        for _, surface, foil_gloss, _freq in vocabulary:
            folded = fold_token(surface)
            if folded in seen or folded in vtoks:
                continue
            seen.add(folded)
            foils.append(surface)
            if len(foils) == 3:
                break
        if len(foils) < 3:
            continue
        options = [target_surface] + foils
        q = f"Which of these words appears in {format_ref(verse_id)}?"
        expl = f"{target_surface} ('{gloss}') appears in {verse_id}; the other options do not."
        for old_row, _ in pairs:
            delete_ids.append(old_row["id"])
        if dry:
            created += 1
            continue
        conn.execute("DELETE FROM hebrew_practice_items WHERE node_id=? AND question_type='true_false' AND question_text LIKE '%appears in%'", (node_id,))
        conn.execute("""INSERT INTO hebrew_practice_items
            (node_id,question_type,question_text,options_json,correct_answer,difficulty,explanation)
            VALUES (?,?,?,?,?,?,?)""",
            (node_id, "multiple_choice", q, json.dumps(options, ensure_ascii=False),
             target_surface, 0.55, expl))
        created += 1
    if dry:
        return created
    if delete_ids:
        # Remove any leftover presence true/false rows that did not convert safely.
        conn.execute("""DELETE FROM hebrew_practice_items
            WHERE question_type='true_false' AND question_text LIKE '%appears in%'""")
    return created


def migrate_meaning(conn, dry):
    rows = conn.execute("""SELECT id,node_id,question_text,correct_answer,explanation
        FROM hebrew_practice_items
        WHERE question_type='true_false' AND explanation LIKE '[hand-verified]%'
        ORDER BY id""").fetchall()
    if not rows:
        return 0
    groups = defaultdict(list)
    false_pool = []
    for row in rows:
        m = MEANING_RE.search(row["explanation"] or "")
        if not m:
            continue
        groups[m.group(1)].append(row)
        if row["correct_answer"] == "False":
            false_pool.append(row["question_text"])
    created = 0
    for verse_id, claims in groups.items():
        true_claims = [r for r in claims if r["correct_answer"] == "True"]
        if not true_claims:
            continue
        for row in true_claims:
            true_text = row["question_text"]
            foils = [text for text in false_pool if text != true_text][:3]
            if len(foils) < 3:
                continue
            options = [true_text] + foils
            q = f"Which statement is true of {format_ref(verse_id)}?"
            expl = (row["explanation"] or "") + " The true claim matches the verse; the others do not."
            if not dry:
                conn.execute("DELETE FROM hebrew_practice_items WHERE id=?", (row["id"],))
                conn.execute("""INSERT INTO hebrew_practice_items
                    (node_id,question_type,question_text,options_json,correct_answer,difficulty,explanation)
                    VALUES (?,?,?,?,?,?,?)""",
                    (row["node_id"], "multiple_choice", q,
                     json.dumps(options, ensure_ascii=False), true_text, 0.55, expl))
            created += 1
    if not dry:
        # Drop the consumed false statements (all hand-verified T/F).
        conn.execute("""DELETE FROM hebrew_practice_items
            WHERE question_type='true_false' AND explanation LIKE '[hand-verified]%'""")
    return created


RULE_CONVERSIONS = {
    "transliteration_guide": {
        "match": "plain 'a' (no macron) is a short vowel",
        "question": "In this pronunciation scheme, what does plain 'a' (no macron) mark?",
        "options": ["A short vowel", "A long vowel", "A silent letter", "A doubled consonant"],
        "answer": "A short vowel",
        "explanation": "Macrons mark long vowels; plain a marks a short vowel in this scheme.",
    },
    "wayyiqtol_recognition": {
        "match": "wayyiqtol",
        "question": "What does wayyiqtol (e.g. וַיֹּאמֶר) normally mark in narrative?",
        "options": ["Past-tense storyline advance", "Present instruction", "A question", "A noun"],
        "answer": "Past-tense storyline advance",
        "explanation": "Wayyiqtol chains past-tense narrative events ('and he said'); recognition is enough at first.",
    },
}


def migrate_explicit(conn, dry):
    rows = conn.execute("""SELECT id,node_id,question_text FROM hebrew_practice_items
        WHERE question_type='true_false' ORDER BY id""").fetchall()
    changed = 0
    for row in rows:
        spec = RULE_CONVERSIONS.get(row["node_id"])
        if not spec or spec["match"] not in row["question_text"]:
            continue
        changed += 1
        if dry:
            continue
        conn.execute("DELETE FROM hebrew_practice_items WHERE id=?", (row["id"],))
        conn.execute("""INSERT INTO hebrew_practice_items
            (node_id,question_type,question_text,options_json,correct_answer,difficulty,explanation)
            VALUES (?,?,?,?,?,?,?)""",
            (row["node_id"], "multiple_choice", spec["question"],
             json.dumps(spec["options"], ensure_ascii=False), spec["answer"],
             0.5, spec["explanation"]))
    return changed


def fix_parse_leaks(conn, dry):
    rows = conn.execute("""SELECT id,question_text FROM hebrew_practice_items
        WHERE question_type='parse'""").fetchall()
    changed = 0
    for row in rows:
        q = re.sub(r"\s*\(e\.g\. '[^']*'\)", "", row["question_text"] or "")
        if q != row["question_text"]:
            changed += 1
            if not dry:
                conn.execute("UPDATE hebrew_practice_items SET question_text=? WHERE id=?", (q, row["id"]))
    return changed


TYPING_FIXES = {
    "weak_doubly": [
        ("Write the Qal perfect 3ms of the doubly-weak root בוא.", "בָּא"),
        ("Write the Qal imperfect 3ms of the doubly-weak root בוא.", "יָבוֹא"),
    ],
    "weak_final_aleph": [
        ("Write the Qal perfect 3ms of the III-Aleph root מצא.", "מָצָא"),
        ("Write the Qal imperfect 3ms of the III-Aleph root מצא.", "יִמְצָא"),
    ],
    "weak_initial_aleph": [
        ("Write the Qal perfect 3ms of the I-Aleph root אמר.", "אָמַר"),
        ("Write the Qal imperfect 3ms of the I-Aleph root אמר.", "יֹאמַר"),
    ],
}


def fix_typing_duplicates(conn, dry):
    changed = 0
    for node_id, prompts in TYPING_FIXES.items():
        rows = conn.execute("""SELECT id,question_text,correct_answer FROM hebrew_practice_items
            WHERE node_id=? AND question_type='typing' AND question_text LIKE 'Write the Qal %'
            ORDER BY id""", (node_id,)).fetchall()
        # Only rebuild when multiple distinct answers share one question or the
        # old ambiguous prompt is present.
        by_question = defaultdict(set)
        for row in rows:
            by_question[row["question_text"]].add(row["correct_answer"])
        ambiguous = any(len(answers) > 1 for answers in by_question.values())
        if not ambiguous:
            continue
        changed += 1
        if dry:
            continue
        conn.execute("""DELETE FROM hebrew_practice_items
            WHERE node_id=? AND question_type='typing' AND question_text LIKE 'Write the Qal %'""", (node_id,))
        for question, answer in prompts:
            conn.execute("""INSERT INTO hebrew_practice_items
                (node_id,question_type,question_text,options_json,correct_answer,difficulty,explanation)
                VALUES (?,?,?,?,?,?,?)""",
                (node_id, "typing", question, "[]", answer, 0.75,
                 "Production drill — generate the exact form from the root and specification."))
    return changed


def fix_gloss_rotation_leak(conn, dry):
    """Remove the gloss answer that the rotation prompt quoted in parentheses."""
    old = "קָדוֹשׁ for God himself (qadosh = holy One) — which gloss fits THIS context?"
    new = "קָדוֹשׁ predicated of God himself — which gloss fits THIS context?"
    rows = conn.execute("SELECT id FROM hebrew_practice_items WHERE node_id='vocab_קדוש_295' AND question_text=?", (old,)).fetchall()
    if not rows:
        return 0
    if not dry:
        conn.execute("UPDATE hebrew_practice_items SET question_text=? WHERE node_id='vocab_קדוש_295' AND question_text=?", (new, old))
    return len(rows)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--apply", action="store_true")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--db", type=Path, default=MEM_DB)
    ap.add_argument("--scripture-db", type=Path, default=SCRIPTURE_DB)
    args = ap.parse_args()
    dry = not args.apply
    conn = sqlite3.connect(str(args.db))
    conn.row_factory = sqlite3.Row
    scripture = sqlite3.connect(f"file:{args.scripture_db}?mode=ro", uri=True)
    scripture.row_factory = sqlite3.Row
    c_presence = migrate_presence(conn, scripture, dry)
    c_meaning = migrate_meaning(conn, dry)
    c_explicit = migrate_explicit(conn, dry)
    c_parse = fix_parse_leaks(conn, dry)
    c_typing = fix_typing_duplicates(conn, dry)
    c_gloss = fix_gloss_rotation_leak(conn, dry)
    left = conn.execute("SELECT COUNT(*) FROM hebrew_practice_items WHERE question_type='true_false'").fetchone()[0]
    print(json.dumps({
        "presence_to_mc": c_presence, "meaning_to_mc": c_meaning,
        "explicit_to_mc": c_explicit, "parse_prompts_fixed": c_parse,
        "typing_groups_fixed": c_typing, "gloss_leaks_fixed": c_gloss,
        "true_false_remaining": left if not dry else "dry-run",
    }, indent=2))
    if not dry:
        conn.commit()
        print("saved")
    conn.close(); scripture.close()


if __name__ == "__main__":
    raise SystemExit(main())
