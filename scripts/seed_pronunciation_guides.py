#!/usr/bin/env python3
"""Backfill visual speaking guides (Track A Phase A1).

Adds `pronunciation_respelling` + `mouth_hint` to hebrew_lessons.content_json
for the top-100 word nodes by ot_token_frequency, plus a `primer_sound_system`
node placed first for new learners. Idempotent — merges keys, never drops.

Fallback: respelling auto-derived from transliteration (as-is, no fake stress).
Curated overrides for the most common words live in CURATED below.

Usage:
    python3 scripts/seed_pronunciation_guides.py [--db data/memorize.db] [--limit 100]
"""
import argparse
import json
import sqlite3
from pathlib import Path

BASE = Path(__file__).parent.parent
MEM_DB = BASE / "data" / "memorize.db"

# Curated visual guides: R2S-style [shah-LOME] caps = stressed syllable.
CURATED = {
    "שָׁלוֹם": ("shah-LOME", "Lips round for O; stress the end."),
    "אֱלֹהִים": ("eh-loh-HEEM", "Guttural heh is breathy, not silent."),
    "בְּרֵאשִׁית": ("beh-reh-SHEET", "Sheva under bet is a quick 'beh'."),
    "יוֹם": ("yome", "One syllable; long O as in 'lome'."),
    "אֶרֶץ": ("EH-rets", "Tse-re under alef = 'eh'; final tsade = 'ts'."),
    "שָׁמַיִם": ("shah-MAH-yeem", "Stress MAH; final -yeem glides."),
    "מֶלֶךְ": ("MEH-lekh", "Final khaf = breathy Scottish 'loch'."),
    "בַּיִת": ("BAH-yeet", "Patah-yod = 'ah-ee' glide."),
    "דָּבָר": ("dah-VAHR", "Qamats = 'ah'; resh is a soft tap."),
    "תוֹרָה": ("toh-RAH", "Holam = long O; stress RAH."),
}

GUTTURAL_HINTS = [
    ("ח", "Chet = breathy 'kh' from the throat (as in 'loch')."),
    ("ע", "Ayin = voiced throat sound; don't skip it — constrict gently."),
    ("ה", "Heh = light 'h' breath, never silent mid-word."),
    ("א", "Alef = silent seat; the vowel underneath carries the sound."),
    ("צ", "Tsade = 'ts' as in 'cats'."),
    ("שׁ", "Shin dot right = 'sh'."),
    ("שׂ", "Sin dot left = 's'."),
    ("ק", "Qof = deep 'k' from back of throat."),
    ("ט", "Tet = crisp 't', tongue on ridge."),
    ("תּ", "Tav with dagesh = 't'."),
]

PRIMER = {
    "node_id": "primer_sound_system",
    "title": "Sound system first — how Hebrew sounds",
    "category": "primer",
    "description": "Pronunciation-first onboarding: gutturals, begadkefat, sheva, qamats qatan. Learn this before memorizing words so every word is learned correctly the first time.",
    "hebrew": "א ב ג",
    "gloss": "sound system primer",
    "transliteration": "alef bet gimel",
    "pronunciation_respelling": "AH-lef bet GHEE-mel",
    "mouth_hint": "Alef is silent; bet without dagesh = 'v'; gimel = hard 'g'.",
    "sections": [
        {"h": "Gutturals (throat letters)", "body": "א ה ח ע + resh ר. They resist dagesh and color nearby vowels (patah furtive). Chet = loch-kh; ayin = voiced squeeze; heh = breath."},
        {"h": "Begadkefat (b g d k p t)", "body": "With dagesh = hard (b/g/d/k/p/t); without = soft (v/gh/dh/kh/f/th in Tiberian; in Modern: b/v, k/kh, p/f). Check the dot."},
        {"h": "Sheva (ְ)", "body": "Vocal sheva at word start = quick 'eh' (בְּ = beh). Silent sheva mid-word closes the syllable. When in doubt: start of word = say it."},
        {"h": "Qamats qatan vs gadol", "body": "Most qamats = 'ah' (gadol). In closed unstressed syllables it shortens to 'o' (qatan, e.g. חָכְמָה khokh-MAH). Lesson tags call it out."},
        {"h": "Shin vs sin", "body": "Dot right שׁ = sh; dot left שׂ = s. Same letter, different sound — always check the dot."},
    ],
    "language": "hebrew",
    "provenance": "r2s-track-A",
}


def guess_hint(hebrew: str) -> str:
    for ch, hint in GUTTURAL_HINTS:
        if ch in (hebrew or ""):
            return hint
    return ""


def respelling_for(hebrew: str, translit: str) -> str:
    if hebrew in CURATED:
        return CURATED[hebrew][0]
    # Fallback: transliteration as-is (honest, no invented stress)
    return (translit or "").strip()


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", default=str(MEM_DB))
    ap.add_argument("--limit", type=int, default=100)
    args = ap.parse_args()

    conn = sqlite3.connect(args.db)
    conn.row_factory = sqlite3.Row

    # 1. Primer node + lesson (idempotent)
    conn.execute(
        "INSERT OR IGNORE INTO hebrew_nodes (id, title, level, category, description) VALUES (?,?,?,?,?)",
        ("primer_sound_system", PRIMER["title"], 1, "primer", PRIMER["description"]),
    )
    row = conn.execute(
        "SELECT content_json FROM hebrew_lessons WHERE node_id='primer_sound_system'"
    ).fetchone()
    if row is None:
        conn.execute(
            "INSERT INTO hebrew_lessons (node_id, content_json) VALUES (?,?)",
            ("primer_sound_system", json.dumps(PRIMER, ensure_ascii=False)),
        )
        print("primer: created")
    else:
        existing = json.loads(row[0] or "{}")
        existing.update({k: v for k, v in PRIMER.items() if k not in existing})
        conn.execute(
            "UPDATE hebrew_lessons SET content_json=? WHERE node_id='primer_sound_system'",
            (json.dumps(existing, ensure_ascii=False),),
        )
        print("primer: merged")

    # 2. Top-N word lessons by frequency
    rows = conn.execute(
        """SELECT l.node_id, l.content_json
           FROM hebrew_lessons l JOIN hebrew_nodes n ON n.id = l.node_id
           WHERE n.category='word' ORDER BY n.id"""
    ).fetchall()
    scored = []
    for r in rows:
        try:
            d = json.loads(r["content_json"] or "{}")
        except Exception:
            continue
        scored.append((int(d.get("ot_token_frequency") or d.get("frequency") or 0), r["node_id"], d))
    scored.sort(reverse=True)
    targets = scored[: args.limit]

    updated = 0
    for _, node_id, d in targets:
        if d.get("pronunciation_respelling"):
            continue
        heb, tr = d.get("hebrew", ""), d.get("transliteration", "")
        d["pronunciation_respelling"] = respelling_for(heb, tr)
        if not d.get("mouth_hint"):
            hint = ""
            if heb in CURATED:
                hint = CURATED[heb][1]
            else:
                hint = guess_hint(d.get("verse_hebrew", "") + heb)
            if hint:
                d["mouth_hint"] = hint
        conn.execute(
            "UPDATE hebrew_lessons SET content_json=? WHERE node_id=?",
            (json.dumps(d, ensure_ascii=False), node_id),
        )
        updated += 1

    conn.commit()
    total = conn.execute(
        "SELECT COUNT(*) FROM hebrew_lessons WHERE content_json LIKE '%pronunciation_respelling%'"
    ).fetchone()[0]
    print(f"updated={updated} total_with_guide={total}")
    conn.close()


if __name__ == "__main__":
    main()
