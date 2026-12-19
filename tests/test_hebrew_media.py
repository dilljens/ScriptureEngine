"""Hebrew learning media lookup regressions (audio/picture presentation)."""

import urllib.parse

import web.routes.hebrew as H


def _get(client, word):
    return client.get("/api/v1/hebrew/audio/" + urllib.parse.quote(word))


def test_letters_and_vowels_use_their_stored_recording(client):
    for glyph, suffix in [("א", "aleph"), ("ַ", "vowel_patah")]:
        res = _get(client, glyph)
        assert res.status_code == 200, res.text
        data = res.json()["data"]
        assert data["source"] == "letters"
        assert data["audio_url"] == f"/api/v1/audio/letter/{suffix}"


def test_phrase_and_root_headwords_resolve_stored_lesson_clips(client):
    phrase = _get(client, "בָּרוּךְ יְהוָה")
    assert phrase.status_code == 200
    assert phrase.json()["data"]["audio_url"] == "/api/v1/audio/word/phrase_blessed_be"
    assert phrase.json()["data"]["source"] == "words"

    root = _get(client, "כתב")
    assert root.status_code == 200
    assert root.json()["data"]["audio_url"] == "/api/v1/audio/word/root_%D7%9B%D7%AA%D7%91"


def test_alignment_lookup_is_exact_not_substring():
    exact = H._alignment_audio_match("בְּרֵאשִׁית")
    assert exact and exact["audio_url"].startswith("/api/v1/audio/play-raw/gen_1.wav?")
    # A substring of an aligned word must not borrow its audio slice.
    assert H._alignment_audio_match("ראש") is None


def test_unknown_word_returns_404_instead_of_wrong_slice(client):
    res = _get(client, "צצצצ")
    assert res.status_code == 404


def test_lesson_exposes_recording_examples_and_verse_audio(client):
    phrase = client.get("/api/v1/hebrew/lesson/phrase_blessed_be").json()["data"]
    assert phrase["audio_url"] == "/api/v1/audio/word/phrase_blessed_be"
    # Phrase header has its own recording; examples are for rule/reading lessons.
    assert phrase["audio_examples"] == []

    grammar = client.get("/api/v1/hebrew/lesson/begadkefat").json()["data"]
    assert grammar["audio_url"] is None
    assert grammar["audio_examples"], "grammar lesson should resolve hearable examples"
    assert all(item["audio_url"].startswith("/api/v1/audio/word/")
               for item in grammar["audio_examples"])

    reading = client.get("/api/v1/hebrew/lesson/maqqef_stress").json()["data"]
    example = reading["lesson"]["verse_examples"][0]
    assert example["hebrew"] == "אֶת־הָאוֹר"
    assert example["audio_url"] == "/api/v1/audio/play/gen.1.4"
    assert reading["verse_attestations"][0]["audio_url"] == "/api/v1/audio/play/gen.1.4"
