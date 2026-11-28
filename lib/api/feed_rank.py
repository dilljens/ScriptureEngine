"""Feed ranking: open-source algorithms mapped to scripture signals.

Ports (stdlib ``math`` only — unit-testable without a DB):
- Reddit Hot (Apache-licensed ``hot.py``): time-decayed engagement
- Wilson score lower bound (standard statistics): high-confidence quality
- HN gravity (public ``arc`` ranking): fallback / exploration comparator
- MMR diversity (Carbonell & Goldstein 1998, lambda=0.7): penalize
  same-book/entity runs so the feed never reads Genesis 1:1-10 in a row

Signals: votes come from ``feed_votes`` (ups = +1, downs = -1, saves).
Quality prior from the graph: log(1+connections), entity richness,
consensus. Personalization: explicit topic/book affinity (Laplace
smoothed) x implicit keyword overlap — no ML, no transformer.
"""

import math

# Reddit hot.py constants (cosmetic: epoch + divisor from the original)
HOT_EPOCH = 1134028003
HOT_DIVISOR = 45000.0
WILSON_Z = 1.96
HN_GRAVITY = 1.8
MMR_LAMBDA = 0.7
MMR_WINDOW = 20


def hot_score(ups: int, downs: int, epoch_sec: float) -> float:
    """Byte-faithful port of Reddit's open-source hot.py ranking."""
    s = ups - downs
    order = math.log10(max(abs(s), 1))
    sign = 1 if s > 0 else (-1 if s < 0 else 0)
    seconds = epoch_sec - HOT_EPOCH
    return round(sign * order + seconds / HOT_DIVISOR, 7)


def wilson_lower_bound(pos: int, n: int, z: float = WILSON_Z) -> float:
    """Wilson score lower bound — high-confidence quality ranking."""
    if n <= 0:
        return 0.0
    if pos <= 0:
        return 0.0
    phat = pos / n
    denom = 1 + z * z / n
    centre = phat + z * z / (2 * n)
    margin = z * math.sqrt(phat * (1 - phat) / n + z * z / (4 * n * n))
    return max(0.0, (centre - margin) / denom)


def hn_score(points: float, age_hours: float, gravity: float = HN_GRAVITY) -> float:
    """HN gravity ranking — comparator / exploration ranker."""
    return points / ((age_hours + 2) ** gravity)


def base_quality(connections: int, entities: int, consensus: float) -> float:
    """Graph prior: log-centrality + entity richness + consensus agreement."""
    return math.log1p(max(0, connections)) + 0.5 * math.log1p(max(0, entities)) + max(0.0, consensus)


def rank_score(hot: float, wilson: float, quality: float, affinity: float,
               hot_w: float = 1.0, wilson_w: float = 2.0,
               quality_w: float = 1.5, affinity_w: float = 1.0) -> float:
    """Combine signals into one ordering score (deterministic, no seed)."""
    return hot_w * hot + wilson_w * wilson + quality_w * quality + affinity_w * affinity


def mmr_order(candidates: list, key_book=None, key_entities=None,
              lam: float = MMR_LAMBDA, window: int = MMR_WINDOW) -> list:
    """Greedy MMR: at each step pick max lam*score - (1-lam)*max_similarity.

    Similarity is 1.0 for same-book or shared-entity within the trailing
    window, else 0.0. Stable: ties break by input order.
    """
    picked: list = []
    remaining = list(candidates)

    def book_of(c):
        return key_book(c) if key_book else c.get("book_id")

    def ents_of(c):
        if key_entities:
            return set(key_entities(c) or [])
        return set(c.get("entities") or [])

    while remaining:
        best, best_val = None, None
        for c in remaining:
            recent = picked[-window:] if window > 0 else []
            sim = 0.0
            cb, ce = book_of(c), ents_of(c)
            for p in recent:
                pb, pe = book_of(p), ents_of(p)
                if (cb is not None and cb == pb) or (ce and pe and (ce & pe)):
                    sim = 1.0
                    break
            val = lam * c.get("_rank", 0.0) - (1 - lam) * sim
            if best is None or val > best_val:
                best, best_val = c, val
        picked.append(best)
        remaining.remove(best)
    return picked
