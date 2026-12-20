#!/usr/bin/env python3
"""Repair Hebrew vocabulary lesson identity, pointing, glosses, and transliteration.

The top-500 vocabulary seeder originally trusted a correlated `lemma_gloss`
table and inserted every surface form as if it were the lexeme. Later fix
scripts patched some nodes by ID without checking the aligned Strong's base,
producing lessons such as "חַלּוֹן — window" under base H1157 (בְּעַד), "Esau"
under H6213 (עָשָׂה), and descriptions copied from a different word.

This script:
  1. Repurposes four misaligned surface lessons to the intended lexeme using
     an exact OSHB occurrence (Esther, Esau, Sheol, Dod).
  2. Applies a reviewed identity/gloss/description fix table for lessons whose
     display form or teaching text contradicted their Strong's base.
  3. Points every remaining unpointed headword from its H{base} citation,
     aligned source row, or exact pointed occurrence.
  4. Replaces stale surface transliterations (e.g. אָב + "aviv") with the
     transliteration of the displayed headword.
  5. Rebuilds the affected practice bank and refreshes key points/examples.

Idempotent: running twice makes no further changes.

Usage:
    python3 scripts/repair_hebrew_vocabulary_identity.py --dry-run
    python3 scripts/repair_hebrew_vocabulary_identity.py --apply
"""
import argparse
import json
import re
import sqlite3
import unicodedata
from pathlib import Path

BASE = Path(__file__).resolve().parent.parent
MEM_DB = BASE / "data" / "memorize.db"
SCRIPTURE_DB = BASE / "data" / "processed" / "scripture.db"

SOURCE = {
    "source_id": "oshb",
    "source_version": "3d15126fb1ef74867fc1434be1942e837932691f",
    "source_license": "WLC text: public domain; OSHB morphology/lemmas: CC BY 4.0",
    "source_attribution": "Open Scriptures Hebrew Bible Project",
}

DESC_POINTS = {
    "vocab_אסתר_421": (
        "Esther — the Jewish heroine who became queen of Persia and risked her life to save her people. Root: סתר (to hide).",
        "אֶסְתֵּר", "ester", "Esther", "סתר"),
    "vocab_עשו_336": (
        "Esau — son of Isaac and Rebekah, twin brother of Jacob and ancestor of Edom. Root: עשו (hairy/rough).",
        "עֵשָׂו", "esav", "Esau", "עשו"),
    "vocab_שאלה_480": (
        "Sheol — the grave, underworld, and realm of the dead; the place of no return. Root: שאל.",
        "שְׁאוֹל", "sheol", "Sheol / grave / underworld", "שאל"),
    "vocab_דד_493": (
        "Beloved, loved one, or uncle — a term of affection and kinship. Root: דוד (to love).",
        "דּוֹד", "dod", "beloved / uncle", "דוד"),
    "vocab_מאת_64": (
        "Hundred — the cardinal number, also used for hundreds and as a fraction.",
        "מֵאָה", "meah", "hundred", "מאה"),
    "vocab_בעדו_348": (
        "Behind, beside, through, for — a preposition of position, agency, and protection. Root: בעד.",
        "בְּעַד", "bead", "behind / through / for", "בעד"),
    "vocab_יעיר_431": (
        "Skin, hide, or leather — the outer covering of a person or animal. Root: עור.",
        "עוֹר", "or", "skin / hide / leather", "עור"),
    "vocab_בקר_304": (
        "Ox, cattle, or herd — a bovine animal used for plowing, food, and sacrifice. Root: בקר.",
        "בָּקָר", "baqar", "ox / cattle / herd", "בקר"),
    "vocab_גד_388": (
        "Gad — a son of Jacob, the tribe descended from him, and a prophet. Root: גד (fortune).",
        "גָּד", "gad", "Gad", "גד"),
    "vocab_עשה_13": (
        "To do, make, accomplish, or perform — one of the broadest verbs in Biblical Hebrew. Root: עשה.",
        "עָשָׂה", "asah", "to make / to do", "עשה"),
    "vocab_שמנה_434": (
        "Eight — the cardinal number, and the base of the eighth-day/ordinal forms. Root: שמנה.",
        "שְׁמֹנֶה", "shemoneh", "eight", "שמנה"),
    "vocab_המון_470": (
        "Multitude, crowd, tumult, noise, or abundance. Root: המה (to make a noise).",
        "הָמוֹן", "hamon", "multitude / tumult / crowd", "המה"),
    "vocab_אשית_382": (
        "To put, set, place, or appoint — a poetic synonym of שׂוּם. Root: שית.",
        "שִׁית", "shith", "to put / set / place", "שית"),
    "vocab_אודה_364": (
        "To praise, give thanks, or confess. Root: ידה (to throw/extend the hands in praise).",
        "יָדָה", "yadah", "to praise / give thanks", "ידה"),
    "vocab_גרתה_488": (
        "To sojourn, live as a resident alien, or dwell temporarily. Root: גור.",
        "גּוּר", "gur", "to sojourn / dwell as a resident alien", "גור"),
    "vocab_יכרת_199": (
        "To cut off, destroy, or make a covenant (literally 'cut a covenant'). Root: כרת.",
        "כָּרַת", "karat", "to cut off / make a covenant", "כרת"),
    "vocab_מלאה_169": (
        "To be full, fill, fulfill, or complete. Root: מלא.",
        "מָלֵא", "male", "to be full / fill / fulfill", "מלא"),
    "vocab_בעלי_376": (
        "Owner, master, husband, or lord. Root: בעל (to marry/possess).",
        "בַּעַל", "baal", "owner / husband / lord", "בעל"),
    "vocab_מקצה_493": (
        "From the end, from the extremity or border. Root: קצה (end/edge).",
        "מִקְצֵה", "miqseh", "from the end / extremity", "קצה"),
    "vocab_עלת_197": (
        "Burnt offering — an offering wholly consumed by fire on the altar. Root: עלה (to go up).",
        "עֹלָה", "olah", "burnt offering", "עלה"),
    "vocab_איעצ_438": (
        "To advise, counsel, deliberate, or plan. Root: יעץ.",
        "יָעַץ", "yaats", "to advise / counsel", "יעץ"),
    "vocab_אתם_138": (
        "You (feminine plural) — second person plural pronoun. Root: אתן.",
        "אַתֵּנָה", "atenah", "you (f. pl.)", "אתן"),
    "vocab_שם_37": (
        "Name, reputation, fame, or memorial — a name expresses character and identity. Root: שם.",
        "שֵׁם", "shem", "name / reputation", "שם"),
    "vocab_חסדך_145": (
        "Steadfast love, covenant loyalty, mercy, and kindness — God's faithful covenant commitment. Root: חסד.",
        "חֶסֶד", "ḥesed", "steadfast love / kindness / covenant loyalty", "חסד"),
    "vocab_חללי_371": (
        "Slain, fatally wounded, or pierced — those killed in battle. Root: חלל.",
        "חָלָל", "ḥalal", "slain / fatally wounded", "חלל"),
    "vocab_עזים_467": (
        "Female goats / she-goats — plural of עֵז, used for flocks and sacrifice. Root: עזז.",
        "עִזִּים", "izim", "goats / female goats", "עזז"),
    "vocab_רץ_471": (
        "To run, rush, or move swiftly. Root: רוץ.",
        "רוּץ", "ruts", "to run", "רוץ"),
    "vocab_יום_34": (
        "Day, daylight, or a period of time — from a 24-hour day to 'the day of the LORD'. Root: יום.",
        "יוֹם", "yom", "day / time", "יום"),
    "vocab_חמה_424": (
        "Wall — a protective city or courtyard wall. Root: חומה.",
        "חוֹמָה", "chomah", "wall", "חומה"),
    "vocab_כלא_472": (
        "All, whole, every — Aramaic כֹּל, often with the emphatic suffix א. Root: כלל.",
        "כֹּל", "kol", "all / whole", "כלל"),
    "vocab_הטי_208": (
        "To incline, stretch out, turn aside, or pitch a tent. Root: נטה.",
        "נָטָה", "natah", "to incline / stretch out / turn aside", "נטה"),
    "vocab_חילם_172": (
        "Strength, army, wealth, or valor — force or resources. Root: חיל.",
        "חַיִל", "chayil", "strength / army / wealth", "חיל"),
    "vocab_עפר_444": (
        "Dust, dry earth, or soil — the ground from which man was formed. Root: עפר.",
        "עָפָר", "afar", "dust / earth", "עפר"),
    "vocab_ברוך_144": (
        "Blessed — the passive participle of ברך (to bless), used in blessings and praise. Root: ברך.",
        "בָּרוּךְ", "barukh", "blessed", "ברך"),
    "vocab_בתוך_96": (
        "In the midst of, among, between, or within — a preposition of position and inclusion. Root: תוך.",
        "בְּתוֹךְ", "betokh", "in the midst of / among / within", "תוך"),
    "vocab_והטה_499": (
        "To be clean, pure, or purified — physically, ceremonially, or morally. Root: טהר.",
        "טָהֵר", "tahar", "to be clean / pure / purify", "טהר"),
    "vocab_מעמו_365": (
        "From him / with him — preposition עִם (with) with מִן (from) and a 3ms suffix. Root: עם.",
        "מֵעִמּוֹ", "me'imo", "from him / with him", "עם"),
    "vocab_מלכת_450": (
        "Kingdom, reign, royalty, or royal dominion — the realm and authority of a king. Root: מלך.",
        "מַלְכוּת", "malkhut", "kingdom / reign / royalty", "מלך"),
    "vocab_אהל_166": (
        "Tent or tabernacle — the portable dwelling, especially the Tent of Meeting. Root: אהל.",
        "אֹהֶל", "ohel", "tent / tabernacle", "אהל"),
    "vocab_חמרו_495": (
        "Donkey — a male ass used for riding and carrying loads. Root: חמר.",
        "חֲמוֹר", "chamor", "donkey / ass", "חמר"),
    "vocab_כאשר_51": (
        "When, as, that, or because — a compound of כְּ (like/as) + אֲשֶׁר. Root: אשר.",
        "כַּאֲשֶׁר", "kaasher", "when / as / that / because", "אשר"),
    "vocab_העיר_78": (
        "City or town — a guarded, inhabited place. Root: עיר.",
        "עִיר", "ir", "city / town", "עיר"),
    "vocab_העם_29": (
        "People or nation — a congregated people, especially Israel. Root: עם.",
        "עַם", "am", "people / nation", "עם"),
    "vocab_הקטן_482": (
        "Small, young, insignificant, or least. Root: קטן.",
        "קָטָן", "qatan", "small / young / insignificant", "קטן"),
    "vocab_במדב_191": (
        "Wilderness, desert, or uninhabited pastureland. Root: דבר (to drive/speak).",
        "מִדְבָּר", "midbar", "wilderness / desert", "דבר"),
    "vocab_ולבנ_361": (
        "And the sons of — conjunction וְ + preposition ל + plural construct of בֵּן. Root: בן.",
        "וְלִבְנֵי", "velivne", "and the sons of", "בן"),
    "vocab_חית_451": (
        "Living creature, wild animal, or beast — from חיה (to live). Root: חיה.",
        "חַיַּת", "chayyat", "wild animal / beast", "חיה"),
    "vocab_נשיא_385": (
        "Chief, leader, prince, or exalted one. Root: נשא (to lift up).",
        "נָשִׂיא", "nasi", "chief / leader / prince", "נשא"),
    "vocab_צריך_475": (
        "Adversary, foe, enemy, or distress — from צַר (narrow/tight). Root: צרר.",
        "צַר", "tsar", "adversary / foe / enemy", "צרר"),
    "vocab_ראשי_77": (
        "Head, chief, top, or beginning. Root: ראש.",
        "רֹאשׁ", "rosh", "head / chief / beginning", "ראש"),
    "vocab_רבה_79": (
        "To be many, become great, increase, or multiply. Root: רבה.",
        "רָבָה", "ravah", "to be many / multiply / increase", "רבה"),
    "vocab_והלו_389": (
        "And the Levites — conjunction וְ + article הַ + plural of לֵוִיִּי (a Levite). Root: לוי.",
        "וְהַלְוִיִּם", "vehalviyim", "and the Levites", "לוי"),
    "vocab_וכפר_470": (
        "To cover, make atonement, appease, or forgive. Root: כפר.",
        "כָּפַר", "kaphar", "to cover / make atonement", "כפר"),
}

# Repurpose lessons whose surface ID collided with a homograph but whose content
# was intended for a different Strong's base. (node_id -> desired base)
REBASE = {
    "vocab_אסתר_421": "635",   # Esther (H635), not סָתַר hide (H5641)
    "vocab_עשו_336": "6215",   # Esau (H6215), not עשה do (H6213)
    "vocab_שאלה_480": "7585",  # Sheol (H7585), not Shaul/Saul (H7586)
    "vocab_דד_493": "1730",    # Dod beloved/uncle (H1730), not David (H1732)
    "vocab_חסדך_145": "2617",  # choose a clear covenant-love occurrence instead of Lev 20:17
}
REOCCUR = {
    "vocab_חסדך_145": ("exo.34.6", "חסד"),
}

FULL_FIXES = DESC_POINTS

# Inflected example-form transliterations left beside lemmatized headwords.
TRANSLIT_OVERRIDES = {
    "vocab_אביו_24": "av",
    "vocab_איבי_124": "oyev",
    "vocab_אפיך_135": "af",
    "vocab_בנות_82": "bat",
    "vocab_בנים_6": "ben",
    "vocab_בנימ_245": "binyamin",
    "vocab_גאלת_392": "gaal",
    "vocab_הארץ_23": "erets",
    "vocab_הביא_15": "bo",
    "vocab_הגוי_137": "goy",
    "vocab_החצר_440": "ḥatser",
    "vocab_המשכ_357": "mishkan",
    "vocab_הנבי_149": "navi",
    "vocab_הרימ_226": "rum",
    "vocab_השדה_213": "sadeh",
    "vocab_השמש_300": "shemesh",
    "vocab_ואקב_305": "qavar",
    "vocab_והקט_416": "qatar",
    "vocab_ויאמ_9": "amar",
    "vocab_ויגד_165": "nagad",
    "vocab_ויגש_425": "nagash",
    "vocab_ויהי_12": "hayah",
    "vocab_ויחן_278": "ḥanah",
    "vocab_ויכו_114": "nakah",
    "vocab_ויסע_277": "nasa",
    "vocab_ויען_154": "anah",
    "vocab_ויקב_417": "qabats",
    "vocab_ויקח_49": "laqach",
    "vocab_ויקר_81": "qara",
    "vocab_וישח_473": "shaḥat",
    "vocab_וישם_107": "sum",
    "vocab_וישת_239": "shaḥah",
    "vocab_ויתפ_484": "palal",
    "vocab_ויתר_418": "yeter",
    "vocab_ונלח_403": "laḥam",
    "vocab_ועתה_104": "attah",
    "vocab_ותבך_409": "bakah",
    "vocab_ותלך_57": "halak",
    "vocab_ותשל_362": "shalak",
    "vocab_זכרת_160": "zakar",
    "vocab_ינחמ_457": "naḥam",
    "vocab_יעזב_183": "azab",
    "vocab_ישכב_272": "shakab",
    "vocab_יתבש_292": "bush",
    "vocab_כסתה_326": "kasah",
    "vocab_לבבי_155": "lebab",
    "vocab_לבו_56": "leb",
    "vocab_לחדש_265": "ḥodesh",
    "vocab_מחוץ_429": "ḥuts",
    "vocab_מצות_240": "mitsvah",
    "vocab_מצרי_62": "mitsrayim",
    "vocab_משמר_445": "mishmeret",
    "vocab_משרת_494": "sharat",
    "vocab_מתהל_83": "halak",
    "vocab_מתנב_406": "naba",
    "vocab_נחשב_284": "ḥashab",
    "vocab_נפלא_497": "pala",
    "vocab_נפתח_288": "pataḥ",
    "vocab_נשחת_351": "shaḥat",
    "vocab_עיני_87": "ayin",
    "vocab_פעמי_319": "paam",
    "vocab_צוית_69": "tsavah",
    "vocab_שובך_52": "shuv",
    "vocab_שלמת_394": "shalam",
    "vocab_שמעת_27": "shama",
    "vocab_שנאי_260": "sane",
    "vocab_תבקש_201": "baqash",
    "vocab_תגעו_310": "naga",
    "vocab_תכלנ_250": "kalah",
    "vocab_תרעו_420": "raa",
    "vocab_תשבע_395": "saba",
    "vocab_תשרפ_379": "saraf",
}


def strip_cantillation(text):
    return re.sub(r"[\u0591-\u05AF\u05BD\u05BF\u05C0\u05C3\u05C6]", "", text or "")


def clean_hebrew(text):
    return strip_cantillation(text or "").replace("/", "").strip()


def plain(text):
    return re.sub(r"[\u0591-\u05C7]", "", text or "").replace("/", "").strip()


def unpointed(text):
    return re.sub(r"[\u0591-\u05C7]", "", text or "").replace("/", "").strip()


def normalize_final(text):
    return (text.replace("ך", "כ").replace("ם", "מ").replace("ן", "נ")
                .replace("ף", "פ").replace("ץ", "צ"))


def lemma_base(raw):
    lex = (raw or "").strip().split("/")[-1].strip()
    lex = re.sub(r"^[HG](?=\d)", "", lex)
    m = re.match(r"(\d+)", lex)
    return m.group(1) if m else lex


def friendly_translit(raw):
    """Turn Strong's ASCII transliteration into the app's simple style."""
    text = (raw or "").replace("ç", "s")
    text = unicodedata.normalize("NFKD", text)
    text = "".join(ch for ch in text if not unicodedata.combining(ch))
    for src, dst in (("ᵉ", "e"), ("ʻ", ""), ("ʼ", ""), ("ʾ", ""), ("ʿ", ""), ("’", ""), ("‘", ""), ("'", "")):
        text = text.replace(src, dst)
    text = text.replace("ch", "ḥ")
    text = text.replace("ph", "f")
    text = text.replace("th", "t")
    text = re.sub(r"ow", "o", text)
    text = re.sub(r"iy", "i", text)
    text = re.sub(r"uw", "u", text)
    text = text.lower()
    text = re.sub(r"[^a-zḥ]", "", text)
    return text


def flatten_tr(text):
    text = unicodedata.normalize("NFKD", text or "")
    text = "".join(ch for ch in text if not unicodedata.combining(ch))
    trans = str.maketrans({"ʼ": "", "ʾ": "", "ʻ": "", "ʿ": "", "’": "", "‘": "", "'": "",
                           "ḥ": "h", "ṣ": "s", "ṭ": "t", "š": "sh", "ḏ": "d", "ḇ": "v",
                           "ḵ": "kh", "ṯ": "t", "ç": "s", "ś": "s", "ć": "c"})
    return re.sub(r"[^a-z]", "", text.translate(trans).lower())


def verse_english(scripture, verse_id):
    row = scripture.execute("SELECT text_english FROM verses WHERE id=?", (verse_id,)).fetchone()
    return (row[0] if row else "") or ""


_OT_OCCURRENCES = None


def find_occurrence(scripture, base, language="hebrew", prefer_plain="", verse_hint=""):
    global _OT_OCCURRENCES
    if _OT_OCCURRENCES is None:
        _OT_OCCURRENCES = scripture.execute("""
            SELECT g.verse_id,g.word_index,g.word_hebrew,g.lemma,g.morph,
                   v.text_hebrew,v.text_english,b.position,v.chapter,v.verse
            FROM gematria g
            JOIN verses v ON v.id=g.verse_id
            JOIN books b ON b.id=v.book_id
            WHERE b.work_id='ot' AND (g.morph LIKE 'H%' OR g.morph LIKE 'A%')
        """).fetchall()
    want_prefix = "A" if language == "aramaic" else "H"
    candidates = [r for r in _OT_OCCURRENCES
                  if lemma_base(r[3]) == str(base) and str(r[4]).startswith(want_prefix)]
    if verse_hint:
        hinted = [r for r in candidates if r[0] == verse_hint]
        if hinted:
            candidates = hinted
    if not candidates:
        raise RuntimeError(f"no {language} OSHB occurrence for H{base}")
    pref = plain(prefer_plain)
    candidates.sort(key=lambda r: (
        0 if pref and plain(r[2]) == pref else 1,
        r[7], r[8], r[9], r[1],
    ))
    return candidates[0]


def rebuild_practice(conn, node_id, hebrew, gloss, transliteration, verse_text="", verse_id="", token_surface="", token_index=None):
    conn.execute("DELETE FROM hebrew_practice_items WHERE node_id=?", (node_id,))
    rows = [
        ("multiple_choice", f"What does '{hebrew}' mean?", json.dumps(
            [gloss] + [x for x in ("God", "king", "this", "LORD") if x.lower() != gloss.lower()][:3], ensure_ascii=False),
         gloss, 0.3, f"'{hebrew}' means '{gloss}'."),
        ("multiple_choice", f"Which Hebrew/Aramaic word means '{gloss}'?",
         json.dumps([hebrew, "יהוה", "אלהים", "ישראל"], ensure_ascii=False), hebrew, 0.4,
         f"'{gloss}' is '{hebrew}'."),
        ("recall", f"What is the Hebrew/Aramaic word for '{gloss}'?", "[]", unpointed(hebrew), 0.5,
         f"The word is '{hebrew}' ({gloss})."),
        ("typing", f"Type the Hebrew/Aramaic word: '{gloss}'", "[]", unpointed(hebrew), 0.7,
         f"Type '{hebrew}' ({gloss})."),
    ]
    if transliteration:
        rows.append(("transliteration", f"How do you pronounce '{hebrew}'? Type the transliteration.",
                     "[]", transliteration, 0.5, f"'{hebrew}' is pronounced '{transliteration}'."))
    if verse_id and verse_text and token_index is not None:
        words = verse_text.split()
        if 0 <= token_index < len(words):
            words[token_index] = "______"
            q = f"Complete the exact OT token in {verse_id}:\n\n{' '.join(words)}"
            rows.append(("cloze", q, "[]", unpointed(token_surface), 0.6,
                         f"OSHB token {verse_id}#{token_index} is {token_surface}."))
    rows.append(("dictation", "🔊 Listen and type the word you hear.", "[]",
                 normalize_final(unpointed(hebrew)), 0.8,
                 f"Dictation — spell {hebrew} from sound alone."))
    for qtype, q, opts, ans, diff, expl in rows:
        conn.execute(
            """INSERT OR IGNORE INTO hebrew_practice_items
               (node_id,question_type,question_text,options_json,correct_answer,difficulty,explanation)
               VALUES (?,?,?,?,?,?,?)""", (node_id, qtype, q, opts, ans, diff, expl))


def content_explanation(description, verse_id, eng):
    tail = f" In {verse_id}: “{eng[:240]}…”" if verse_id and eng else ""
    return (description or "") + tail


def refresh_key_points(lesson, hebrew, translit, gloss, strongs_id, root, description):
    lesson["key_points"] = [
        f"{hebrew} ({translit}) = {gloss}",
        f"Strong's {strongs_id}" if strongs_id else "Strong's label unavailable",
    ]
    if root:
        lesson["key_points"].append(f"Root: {root}")
    if description:
        lesson["key_points"].append(description[:180])
    if lesson.get("verse_example"):
        lesson["key_points"].append(f"Example: {lesson['verse_example']}")


def refresh_worked_example(lesson, hebrew, gloss, verse_id, eng):
    if not verse_id:
        return
    lesson["worked_examples"] = [{
        "question": f"What does {hebrew} mean in {verse_id}?",
        "steps": [
            f"Read {verse_id} in Hebrew and locate {hebrew}.",
            f"In this context {hebrew} means '{gloss}'.",
            f"English: {eng[:180]}…",
        ],
        "answer": gloss,
    }]


def refresh_content(conn, node_id, lesson, old, new, regen_desc=False):
    old_h, old_tr, old_g, old_root = old
    new_h, new_tr, new_g, new_root = new
    lesson["hebrew"] = new_h
    lesson["transliteration"] = new_tr
    lesson["gloss"] = new_g
    if new_root is not None:
        lesson["root"] = new_root
    if regen_desc and "description" in new:
        pass
    # Rewrite generated explanation / key points / worked examples without
    # touching verse_hebrew or canonical source verses.
    if regen_desc:
        desc = lesson.get("description", "")
        refresh_key_points(lesson, new_h, new_tr, new_g, lesson.get("strongs_id", ""),
                           lesson.get("root", ""), desc)
        refresh_worked_example(lesson, new_h, new_g, lesson.get("verse_example", ""),
                               verse_english(conn, lesson.get("verse_example", "")) if False else lesson.get("verse_english", ""))
    else:
        def rewrite(obj):
            if isinstance(obj, str):
                s = obj
                if old_h and old_h != new_h:
                    s = s.replace(old_h, new_h)
                if old_g and old_g != new_g:
                    s = s.replace(f"'{old_g}'", f"'{new_g}'")
                    s = s.replace(f'"{old_g}"', f'"{new_g}"')
                if old_tr and old_tr != new_tr:
                    s = s.replace(f"({old_tr})", f"({new_tr})")
                    s = s.replace(old_tr, new_tr)
                return s
            if isinstance(obj, list):
                return [rewrite(x) for x in obj]
            if isinstance(obj, dict):
                return {k: rewrite(v) for k, v in obj.items()}
            return obj
        for key in ("explanation", "key_points", "worked_examples"):
            if key in lesson:
                lesson[key] = rewrite(lesson.pop(key))
        # rewrite() replaced every occurrence of the old transliteration; keep
        # display fields exact.
        lesson["transliteration"] = new_tr


def update_practice_in_place(conn, node_id, old_h, old_tr, old_g, new_h, new_tr, new_g):
    rows = conn.execute("SELECT * FROM hebrew_practice_items WHERE node_id=?", (node_id,)).fetchall()
    old_typed = unpointed(old_h)
    new_typed = unpointed(new_h)
    for r in rows:
        q, a, opts, expl = r["question_text"], r["correct_answer"], r["options_json"], r["explanation"]

        def swap(s):
            if not isinstance(s, str):
                return s
            if old_h and old_h != new_h:
                s = s.replace(old_h, new_h)
            if old_g and old_g != new_g:
                s = s.replace(f"'{old_g}'", f"'{new_g}'")
                s = s.replace(f'"{old_g}"', f'"{new_g}"')
            return s

        q, expl = swap(q), swap(expl)
        if a == old_g and old_g != new_g:
            a = new_g
        if r["question_type"] == "transliteration" and a == old_tr and old_tr != new_tr:
            a = new_tr
        if a in (old_h, old_typed) and old_typed != new_typed:
            a = new_typed
        if opts and opts != "[]":
            try:
                parsed = json.loads(opts)
                parsed = [new_g if x == old_g else x for x in parsed]
                opts = json.dumps(parsed, ensure_ascii=False)
            except (json.JSONDecodeError, TypeError):
                pass
        if (q, a, opts, expl) != (r["question_text"], r["correct_answer"], r["options_json"], r["explanation"]):
            conn.execute("""UPDATE hebrew_practice_items
                            SET question_text=?, correct_answer=?, options_json=?, explanation=?
                            WHERE id=?""", (q, a, opts, expl, r["id"]))


def repurpose(conn, scripture, node_id, base):
    """Point a misaligned lesson at its intended Strong's base/occurrence."""
    h = scripture.execute("SELECT hebrew,transliteration,root_letters FROM lexicon WHERE lemma=?", (f"H{base}",)).fetchone()
    if not h:
        raise RuntimeError(f"missing H{base} lexicon row for {node_id}")
    hint, hint_plain = REOCCUR.get(node_id, ("", ""))
    occ = find_occurrence(scripture, base, "hebrew",
                          prefer_plain=clean_hebrew(h[0]) if not hint_plain else hint_plain,
                          verse_hint=hint)
    verse_id, word_index, word_hebrew, raw_lemma, morph, text_hebrew, text_english = occ[:7]
    row = conn.execute("SELECT content_json FROM hebrew_lessons WHERE node_id=?", (node_id,)).fetchone()
    if not row:
        return None
    lesson = json.loads(row[0])
    old = (lesson.get("hebrew", ""), lesson.get("transliteration", ""), lesson.get("gloss", ""), None)
    # cleanup fields from old identity
    lesson.update({
        "lemma": raw_lemma, "lemma_key": raw_lemma, "lemma_base": str(base),
        "strongs_id": f"H{base}", "language": "hebrew",
        "verse_example": verse_id, "verse_hebrew": text_hebrew, "verse_english": text_english,
        "example_token_surface": word_hebrew, "example_word_index": word_index,
        "example_token_morph": morph, "provenance": {**SOURCE, "alignment_method": "exact_lemma", "confidence": 1.0},
    })
    lesson.pop("example_status", None); lesson.pop("example_note", None)
    conn.execute("""INSERT INTO hebrew_vocabulary_alignment
        (node_id,lemma_key,lemma_base,strongs_id,language,example_verse_id,example_word_index,
         token_surface,token_lemma_raw,token_morph,source_id,source_version,source_license,alignment_method,confidence)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,'exact_lemma',1.0)
        ON CONFLICT(node_id) DO UPDATE SET lemma_key=excluded.lemma_key,lemma_base=excluded.lemma_base,
          strongs_id=excluded.strongs_id,language=excluded.language,example_verse_id=excluded.example_verse_id,
          example_word_index=excluded.example_word_index,token_surface=excluded.token_surface,
          token_lemma_raw=excluded.token_lemma_raw,token_morph=excluded.token_morph,
          source_id=excluded.source_id,source_version=excluded.source_version,source_license=excluded.source_license,
          alignment_method='exact_lemma',confidence=1.0,updated_at=datetime('now')""",
        (node_id, raw_lemma, str(base), f"H{base}", "hebrew", verse_id, word_index,
         word_hebrew, raw_lemma, morph, SOURCE["source_id"], SOURCE["source_version"], SOURCE["source_license"]))
    conn.execute("DELETE FROM hebrew_attestations WHERE node_id=? AND attestation_type='exact_lemma'", (node_id,))
    conn.execute("""INSERT OR IGNORE INTO hebrew_attestations (node_id,verse_id,attestation_type,explanation,difficulty)
                   VALUES (?,?,'exact_lemma',?,'beginner')""",
                 (node_id, verse_id, f"OSHB token {verse_id}#{word_index} is {word_hebrew} (lemma {raw_lemma})."))
    return lesson, old, occ


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--apply", action="store_true")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--db", type=Path, default=MEM_DB)
    ap.add_argument("--scripture-db", type=Path, default=SCRIPTURE_DB)
    args = ap.parse_args()
    conn = sqlite3.connect(str(args.db)); conn.row_factory = sqlite3.Row
    scripture = sqlite3.connect(f"file:{args.scripture_db}?mode=ro", uri=True)
    scripture.row_factory = sqlite3.Row
    nodes = conn.execute("""SELECT n.id,n.title,n.description,l.content_json
        FROM hebrew_nodes n JOIN hebrew_lessons l ON l.node_id=n.id
        WHERE n.category='word' AND n.id GLOB 'vocab_*' ORDER BY n.id""").fetchall()
    changed = []
    rebased = set()
    # 1) Repurpose misaligned homograph lessons.
    lessons = {}
    original_json = {}
    for r in nodes:
        lessons[r["id"]] = (r, json.loads(r["content_json"]))
        original_json[r["id"]] = r["content_json"]
    for node_id, base in REBASE.items():
        if node_id not in lessons:
            continue
        align_row = conn.execute(
            "SELECT lemma_base,example_verse_id FROM hebrew_vocabulary_alignment WHERE node_id=?",
            (node_id,)).fetchone()
        hint = REOCCUR.get(node_id, ("", ""))[0]
        aligned = (align_row is not None and align_row["lemma_base"] == base
                   and (not hint or align_row["example_verse_id"] == hint))
        if aligned:
            continue
        res = repurpose(conn, scripture, node_id, base)
        if res:
            lesson, _old, _occ = res
            lessons[node_id] = (lessons[node_id][0], lesson)
            rebased.add(node_id)
            changed.append((node_id, "rebase", base))
    # 2) Reviewed semantic/identity overrides.
    for node_id, spec in FULL_FIXES.items():
        if node_id not in lessons:
            continue
        r, lesson = lessons[node_id]
        desc, hebrew, translit, gloss, root = spec
        old = (lesson.get("hebrew", ""), lesson.get("transliteration", ""), lesson.get("gloss", ""), lesson.get("root", ""))
        before_fields = json.dumps(lesson, ensure_ascii=False, sort_keys=True)
        lesson["hebrew"] = hebrew; lesson["transliteration"] = translit; lesson["gloss"] = gloss
        lesson["description"] = desc; lesson["root"] = root
        lesson["explanation"] = content_explanation(desc, lesson.get("verse_example", ""), lesson.get("verse_english", ""))
        refresh_key_points(lesson, hebrew, translit, gloss, lesson.get("strongs_id", ""), root, desc)
        refresh_worked_example(lesson, hebrew, gloss, lesson.get("verse_example", ""), lesson.get("verse_english", ""))
        if json.dumps(lesson, ensure_ascii=False, sort_keys=True) != before_fields:
            changed.append((node_id, "fix", gloss))
    # 3) Point remaining unpointed headwords from authoritative rows.
    for r in nodes:
        node_id = r["id"]
        if node_id in FULL_FIXES or node_id in rebased:
            continue
        _, lesson = lessons[node_id]
        h = lesson.get("hebrew", "")
        if not h or re.search(r"[\u0591-\u05C7]", h):
            continue
        base = str(lesson.get("lemma_base") or "")
        key = lesson.get("lemma") or lesson.get("lemma_key") or ""
        candidates = []
        hrow = scripture.execute("SELECT hebrew,transliteration FROM lexicon WHERE lemma=?", (f"H{base}",)).fetchone()
        if hrow and plain(hrow["hebrew"]) == plain(h):
            candidates.append(clean_hebrew(hrow["hebrew"]))
        krow = scripture.execute("SELECT hebrew,transliteration FROM lexicon WHERE lemma=?", (key,)).fetchone()
        if krow and plain(krow["hebrew"]) == plain(h):
            candidates.append(clean_hebrew(krow["hebrew"]))
        ex = lesson.get("example_token_surface") or ""
        if plain(ex) == plain(h):
            candidates.append(clean_hebrew(ex))
        if not candidates:
            continue
        new_h = candidates[0]
        old = (h, lesson.get("transliteration", ""), lesson.get("gloss", ""), lesson.get("root", ""))
        refresh_content(conn, node_id, lesson, old, (new_h, old[1], old[2], old[3]))
        update_practice_in_place(conn, node_id, old[0], old[1], old[2], new_h, old[1], old[2])
        changed.append((node_id, "point", new_h))
    # 4) Replace stale surface transliterations when the lesson shows a
    #    canonical/citation headword but carries an inflected form's translit.
    for r in nodes:
        node_id = r["id"]
        if node_id in FULL_FIXES or node_id in rebased:
            continue
        _, lesson = lessons[node_id]
        h = lesson.get("hebrew", "")
        base = str(lesson.get("lemma_base") or "")
        key = lesson.get("lemma") or lesson.get("lemma_key") or ""
        hrow = scripture.execute("SELECT hebrew,transliteration FROM lexicon WHERE lemma=?", (f"H{base}",)).fetchone()
        krow = scripture.execute("SELECT hebrew,transliteration FROM lexicon WHERE lemma=?", (key,)).fetchone()
        if not hrow or not krow:
            continue
        cur_tr = lesson.get("transliteration", "")
        if not cur_tr:
            continue
        cur_f, key_f, h_f = flatten_tr(cur_tr), flatten_tr(krow["transliteration"]), flatten_tr(hrow["transliteration"])
        if (plain(hrow["hebrew"]) == plain(h) and plain(krow["hebrew"]) != plain(h)
                and cur_f == key_f and h_f != cur_f):
            new_tr = friendly_translit(hrow["transliteration"])
            if new_tr and new_tr != cur_tr:
                old = (h, cur_tr, lesson.get("gloss", ""), lesson.get("root", ""))
                refresh_content(conn, node_id, lesson, old, (h, new_tr, old[2], old[3]))
                update_practice_in_place(conn, node_id, h, cur_tr, old[2], h, new_tr, old[2])
                changed.append((node_id, "translit", cur_tr + " -> " + new_tr))
    # 4b) Explicit transliteration overrides for remaining inflected forms.
    for node_id, new_tr in TRANSLIT_OVERRIDES.items():
        if node_id not in lessons:
            continue
        _, lesson = lessons[node_id]
        h = lesson.get("hebrew", "")
        old_tr = lesson.get("transliteration", "")
        if old_tr != new_tr:
            old = (h, old_tr, lesson.get("gloss", ""), lesson.get("root", ""))
            refresh_content(conn, node_id, lesson, old, (h, new_tr, old[2], old[3]))
            update_practice_in_place(conn, node_id, h, old_tr, old[2], h, new_tr, old[2])
            changed.append((node_id, "translit", f"{old_tr} -> {new_tr}"))
    # 4c) Normalize root labels from the lesson's own description when valid.
    for node_id, (r, lesson) in lessons.items():
        if node_id in FULL_FIXES:
            continue
        desc = lesson.get("description") or ""
        m = re.search(r"Root:\s*([\u0590-\u05FF/]+)", desc)
        if not m:
            continue
        root = unpointed(clean_hebrew(m.group(1).split("/")[0])).strip()
        if len(root) < 2 or not re.fullmatch(r"[\u05D0-\u05EA]+", root):
            continue
        old_root = lesson.get("root", "")
        if root != old_root:
            lesson["root"] = root
            changed.append((node_id, "root", f"{old_root} -> {root}"))
    # 5) Persist all lessons/nodes and rebuild practice for rebased/full-fixed.
    changed_ids = set()
    for node_id, (r, lesson) in lessons.items():
        old_row = conn.execute("SELECT content_json FROM hebrew_lessons WHERE node_id=?", (node_id,)).fetchone()
        if not old_row:
            continue
        title = f"{lesson.get('hebrew', '')} — {lesson.get('gloss', '')}".strip(" —")
        if "—" in (r["title"] or ""):
            lesson["title"] = title
        encoded = json.dumps(lesson, ensure_ascii=False)
        if old_row[0] != encoded:
            changed_ids.add(node_id)
            conn.execute("UPDATE hebrew_lessons SET content_json=?,version=version+1,updated_at=datetime('now') WHERE node_id=?",
                         (encoded, node_id))
            desc = (lesson.get("description") or r["description"] or "")[:200]
            conn.execute("UPDATE hebrew_nodes SET title=?,description=? WHERE id=?", (title, desc, node_id))
    for node_id in (set(FULL_FIXES) | rebased) & changed_ids:
        if node_id not in lessons:
            continue
        lesson = lessons[node_id][1]
        rebuild_practice(conn, node_id, lesson["hebrew"], lesson["gloss"], lesson.get("transliteration", ""),
                         lesson.get("verse_hebrew", ""), lesson.get("verse_example", ""),
                         lesson.get("example_token_surface", ""), lesson.get("example_word_index"))
    # Final checks
    unresolved = []
    for r in conn.execute("""SELECT n.id,l.content_json FROM hebrew_nodes n JOIN hebrew_lessons l ON l.node_id=n.id
                             WHERE n.category='word' AND n.id GLOB 'vocab_*'"""):
        d = json.loads(r[1]); h = d.get("hebrew", "")
        if not h or not re.search(r"[\u0591-\u05C7]", h):
            unresolved.append((r[0], h))
    print(f"changes={len(changed)} rebased={len(rebased)} unresolved_unpointed={len(unresolved)}")
    from collections import Counter
    print("by_kind", dict(Counter(c[1] for c in changed)))
    for c in changed:
        if c[1] in ("fix", "rebase", "translit"):
            print(" ", c)
    if unresolved:
        print("UNRESOLVED", unresolved)
    if args.apply:
        conn.commit()
        print(f"applied to {args.db}")
    else:
        print("dry run — pass --apply to write")
    conn.close(); scripture.close()


if __name__ == "__main__":
    main()
