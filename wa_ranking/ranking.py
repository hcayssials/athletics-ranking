"""Ranking math: best-N selection, insertion of a hypothetical, and rank position.

Key fact about the data source: the World Athletics RankingScoreCalculation endpoint returns
*exactly the counting performances* — WA has already applied every selection rule (12-month
window, similar events, the >=3-of-5 main-event minimum, and the rule that a previous
continental-championship result stays eligible even when it falls outside that window).
Verified: `floor(mean(returned performances)) + wr_bonus == official` for every athlete on
the list, where `wr_bonus` is WA's world-record bonus (0 for all but a handful of record
holders; see fetch.wr_bonus).

So the **baseline** ranking score is simply the floored mean of the returned set; we do *not*
re-window it (doing so wrongly drops kept championship results). Selection logic is needed
only to (a) decide what a *hypothetical* new performance displaces, and (b) optionally apply
a *fixed* qualification window that differs from WA's rolling one.
"""
from __future__ import annotations

import math
from datetime import date
from dateutil.relativedelta import relativedelta


def _to_date(value) -> date | None:
    if value is None:
        return None
    if isinstance(value, date):
        return value
    try:
        return date.fromisoformat(str(value)[:10])
    except ValueError:
        return None


def _score(p: dict) -> int:
    return p.get("performance_score") or 0


def _is_protected(perf: dict, patterns: list[str]) -> bool:
    """A performance that bypasses the date window (e.g. the previous continental
    championship). It stays eligible regardless of date, but a better result can still
    displace it from the counting set."""
    comp = (perf.get("competition") or "").lower()
    return any(pat in comp for pat in patterns)


def resolve_window(window_months: int, as_of: date, *,
                   window_start: date | None = None,
                   window_end: date | None = None) -> tuple[date, date]:
    """Return the (start, end) date bounds for a window. Rolling by default; explicit
    start/end give a fixed window (e.g. the Road-to qualification period)."""
    end = window_end or as_of
    start = window_start or (end - relativedelta(months=window_months))
    return start, end


def select_counting(candidates: list[dict], best_n: int, *,
                    main_event_codes: tuple[str, ...] = (),
                    main_event_min: int = 0,
                    always_include_competitions: tuple[str, ...] = (),
                    window_start: date | None = None,
                    window_end: date | None = None) -> list[dict]:
    """Select the counting performances (<= best_n) that maximise the mean, subject to:

    - **protected** performances (matching `always_include_competitions`) are *window-exempt*
      — they stay eligible regardless of date — but compete on score like any other result,
      so a better result still displaces them;
    - at least `main_event_min` of the selection are in `main_event_codes`;
    - if a fixed window (`window_start`/`window_end`) is given, non-protected performances
      outside it are dropped first. With no window bounds, all candidates are kept (the
      returned set is already WA's rolling selection).
    """
    patterns = [s.lower() for s in always_include_competitions]
    main_codes = set(main_event_codes)

    # 1. Optional fixed-window filter (protected performances survive regardless of date).
    pool = []
    for p in candidates:
        if _is_protected(p, patterns):
            pool.append(p)
        elif window_start is None and window_end is None:
            pool.append(p)
        else:
            d = _to_date(p.get("date"))
            start = window_start or date.min
            end = window_end or date.max
            if d is not None and start <= d <= end:   # both ends inclusive (WA's window dates)
                pool.append(p)
    pool.sort(key=_score, reverse=True)

    # 2. Satisfy the main-event minimum with the best available main events. (Protected
    #    results are window-exempt via step 1 but compete on score like any other result —
    #    a better result still displaces them.)
    selected = []
    if main_codes and main_event_min > 0:
        mains = [p for p in pool if p.get("discipline_code") in main_codes]
        selected = mains[: min(main_event_min, best_n)]

    # 3. Fill remaining slots by score (best of the rest; may add further main events).
    #    Similar events can only ever hold the best_n - main_event_min non-main slots: an
    #    athlete short of main-event results is left with a short (invalid) set rather than
    #    one padded out with similar events.
    sel_ids = {id(p) for p in selected}
    non_main_cap = (best_n - main_event_min) if (main_codes and main_event_min > 0) else best_n
    non_main = sum(1 for p in selected if p.get("discipline_code") not in main_codes)
    for p in pool:
        if len(selected) >= best_n:
            break
        if id(p) in sel_ids:
            continue
        if p.get("discipline_code") not in main_codes:
            if non_main >= non_main_cap:
                continue
            non_main += 1
        selected.append(p)

    selected.sort(key=_score, reverse=True)
    return selected[:best_n]


def is_valid_set(counting: list[dict], best_n: int, *, main_event_codes: tuple[str, ...] = (),
                 main_event_min: int = 0, **_ignored) -> bool:
    """WA World Ranking Rules (Basics 2.7): to be ranked an athlete needs `best_n` Performance
    Scores, at least `main_event_min` of them in the Main Event; otherwise there is no valid
    Ranking Score at all (not an average over fewer results)."""
    if len(counting) < best_n:
        return False
    if main_event_codes and main_event_min > 0:
        mains = sum(1 for p in counting if p.get("discipline_code") in set(main_event_codes))
        return mains >= main_event_min
    return True


def _floored(rows: list[dict], best_n: int, bonus: int, sel: dict) -> int | None:
    if not rows or not is_valid_set(rows, best_n, **sel):
        return None
    return math.floor(sum(_score(p) for p in rows) / len(rows)) + bonus


def ranking_score(perfs: list[dict], best_n: int, *, bonus: int = 0, **sel) -> int | None:
    """Floored mean of the counting performances plus the world-record `bonus`; None when
    the counting set isn't a valid one (see is_valid_set).

    With no selection kwargs this is the baseline: floor(mean(perfs)) + bonus — matching WA
    exactly, since `perfs` is already WA's counting set. `sel` accepts the `select_counting`
    keywords.
    """
    return _floored(select_counting(perfs, best_n, **sel), best_n, bonus, sel)


def insert_and_recompute(perfs: list[dict], new_perf: dict, best_n: int, *,
                         bonus: int = 0, **sel) -> dict:
    """Insert a hypothetical performance and recompute. Returns old/new score, delta, the
    old and new counting sets, and whether the new performance actually counts. The
    world-record `bonus` sits on top of both scores (it doesn't depend on the counting set)."""
    old_counting = select_counting(perfs, best_n, **sel)
    new_counting = select_counting(perfs + [new_perf], best_n, **sel)

    old_score = _floored(old_counting, best_n, bonus, sel)
    new_score = _floored(new_counting, best_n, bonus, sel)
    return {
        "old_score": old_score,
        "new_score": new_score,
        "delta": (None if old_score is None or new_score is None else new_score - old_score),
        "old_counting": old_counting,
        "new_counting": new_counting,
        "new_perf_counts": any(p is new_perf for p in new_counting),
    }


def tiebreak_key(perfs: list[dict]) -> list[int]:
    """Performance scores, best first — WA's tie-break order for equal Ranking Scores."""
    return sorted((_score(p) for p in perfs), reverse=True)


def outranks(score_a, tb_a: list[int], score_b, tb_b: list[int]) -> bool:
    """Is A ranked strictly ahead of B? WA World Ranking Rules (Basics, 'Tie break'): equal
    Ranking Scores are split by the best Performance Score, then the second best, and so on;
    if all are equal the athletes share the position (neither outranks the other)."""
    if score_a is None:
        return False
    if score_b is None:
        return True
    if score_a != score_b:
        return score_a > score_b
    for x, y in zip(tb_a, tb_b):
        if x != y:
            return x > y
    return False


def rank_position(all_scores: list[float], new_score: float, *,
                  tiebreaks: list[list[int]] | None = None,
                  new_tiebreak: list[int] | None = None) -> int | None:
    """1-based position of `new_score` among `all_scores`; None when there is no valid score
    to rank. With `tiebreaks` (one per score) and `new_tiebreak`, equal scores are split by
    WA's tie-break; otherwise, and on a full tie, the athlete shares the higher position."""
    if new_score is None:
        return None
    if tiebreaks is None or new_tiebreak is None:
        return 1 + sum(1 for s in all_scores if s is not None and s > new_score)
    return 1 + sum(1 for s, tb in zip(all_scores, tiebreaks)
                   if s is not None and outranks(s, tb, new_score, new_tiebreak))
