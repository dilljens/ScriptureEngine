"""Feed ranking: golden values + ordering properties (hermetic, no DB)."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from lib.api.feed_rank import (  # noqa: E402
    base_quality, hn_score, hot_score, mmr_order, rank_score,
    wilson_lower_bound,
)


def test_hot_golden():
    # Reddit hot.py reference shape: sign*log10|s| + t/45000, epoch 1134028003
    import math
    s, t = 10, 1134028003 + 45000
    assert hot_score(10, 0, t) == round(math.log10(10) + 1, 7)
    assert hot_score(0, 10, t) == round(-math.log10(10) + 1, 7)
    assert hot_score(0, 0, t) == round(0 + 1, 7)


def test_wilson_edges():
    assert wilson_lower_bound(0, 0) == 0.0
    assert wilson_lower_bound(0, 10) == 0.0
    w_many = wilson_lower_bound(90, 100)
    w_few = wilson_lower_bound(9, 10)
    assert w_many > w_few > 0  # same ratio, more evidence wins
    assert 0 < wilson_lower_bound(1, 2) < 1


def test_hn_gravity():
    assert hn_score(100, 0) == 100 / (2 ** 1.8)
    assert hn_score(100, 0) > hn_score(100, 10)


def test_quality_prior_monotone():
    assert base_quality(100, 10, 0.5) > base_quality(0, 0, 0.0)


def test_vote_moves_rank():
    import time
    now = time.time()
    cold = rank_score(hot_score(0, 0, now), wilson_lower_bound(0, 0),
                      base_quality(5, 3, 0.0), 0.0)
    voted = rank_score(hot_score(1, 0, now), wilson_lower_bound(1, 1),
                       base_quality(5, 3, 0.0), 0.0)
    assert voted > cold


def test_mmr_separates_same_book():
    # MMR is a tiebreak-scale nudge (max penalty 1-lambda=0.3): close scores
    # get diversified, large gaps still win — matches the live feed where
    # cold-start scores cluster within ~0.1 of each other.
    cs = [
        {"id": "a", "book_id": "gen", "_rank": 10.0},
        {"id": "b", "book_id": "gen", "_rank": 9.95},
        {"id": "c", "book_id": "exo", "_rank": 9.9},
        {"id": "d", "book_id": "gen", "_rank": 9.85},
    ]
    out = [c["id"] for c in mmr_order(cs)]
    assert out[0] == "a"
    assert out[1] == "c"  # different book jumps the queue
    # Large gaps are NOT overridden by diversity.
    cs2 = [
        {"id": "a", "book_id": "gen", "_rank": 10.0},
        {"id": "b", "book_id": "gen", "_rank": 9.0},
    ]
    assert [c["id"] for c in mmr_order(cs2)] == ["a", "b"]
