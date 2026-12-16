"""Unit tests for the ranking math (counting-set model; no network)."""
from datetime import date

from wa_ranking.ranking import (
    insert_and_recompute, rank_position, ranking_score, resolve_window, select_counting,
)

EAC = "European Athletics Championships"


def p(score, d="2026-05-01", disc="1500", comp="Some Meet"):
    return {"performance_score": score, "date": d, "discipline_code": disc, "competition": comp}


# --- baseline: trust WA's returned counting set ---------------------------------------

def test_ranking_score_floors_mean_of_returned_set():
    perfs = [p(1400), p(1380), p(1360), p(1340), p(1301)]
    assert ranking_score(perfs, 5) == 1356            # 6781/5 = 1356.2 -> floor 1356


def test_ranking_score_none_with_fewer_than_n_results():
    # WA World Ranking Rules, Basics 2.7: too few Performance Scores -> no valid Ranking
    # Score (not an average over the results there are).
    assert ranking_score([p(1400), p(1300)], 5) is None
    assert ranking_score([p(1400), p(1300), p(1200), p(1100), p(1000)], 5) == 1200


def test_ranking_score_none_when_empty():
    assert ranking_score([], 5) is None


def test_ranking_score_adds_world_record_bonus_after_flooring():
    # WA: floor(mean) + bonus, e.g. Wanyonyi 7123/5 = 1424.6 -> 1424, + 10 (1000m WR) = 1434.
    perfs = [p(1531), p(1414), p(1401), p(1393), p(1384)]
    assert ranking_score(perfs, 5, bonus=10) == 1434
    assert ranking_score([], 5, bonus=10) is None


def test_insert_and_recompute_keeps_bonus_on_both_scores():
    perfs = [p(1400), p(1380), p(1360), p(1340), p(1300)]
    r = insert_and_recompute(perfs, p(1390, comp="(hypothetical)"), 5, bonus=10)
    assert r["old_score"] == 1366 and r["new_score"] == 1384 and r["delta"] == 18


# --- selection rules ------------------------------------------------------------------

def test_select_counting_takes_best_n():
    perfs = [p(1400), p(1380), p(1360), p(1340), p(1320), p(1300)]
    assert [x["performance_score"] for x in select_counting(perfs, 5)] == \
        [1400, 1380, 1360, 1340, 1320]


def test_protected_championship_is_window_exempt_but_displaceable():
    # The continental result is window-exempt (kept despite being out of window) but is
    # still displaced when there are enough better in-window results.
    perfs = [p(1400), p(1380), p(1360), p(1340), p(1320),
             p(1000, d="2024-06-12", comp=f"{EAC}, Roma")]
    sel = select_counting(perfs, 5, always_include_competitions=(EAC,))
    scores = [x["performance_score"] for x in sel]
    # Five better results fill the best-5, so the weak continental result drops out.
    assert 1000 not in scores and 1320 in scores and len(sel) == 5


def test_main_event_minimum_enforced():
    perfs = [p(1400, disc="MILE"), p(1390, disc="MILE"), p(1380, disc="MILE"),
             p(1370, disc="MILE"), p(1300), p(1290), p(1280)]
    sel = select_counting(perfs, 5, main_event_codes=("1500",), main_event_min=3)
    assert sum(1 for x in sel if x["discipline_code"] == "1500") == 3
    # Without the rule the best 5 would contain only one main event.
    free = select_counting(perfs, 5)
    assert sum(1 for x in free if x["discipline_code"] == "1500") == 1


def test_fixed_window_drops_out_of_range_but_keeps_protected():
    perfs = [p(1400, d="2026-03-01"),
             p(1390, d="2025-07-01"),                                  # before fixed start
             p(1000, d="2024-06-12", comp=EAC)]                        # protected
    sel = select_counting(perfs, 5, window_start=date(2025, 7, 27),
                          window_end=date(2026, 7, 26), always_include_competitions=(EAC,))
    scores = [x["performance_score"] for x in sel]
    assert 1400 in scores and 1390 not in scores and 1000 in scores


# --- inserting a hypothetical ---------------------------------------------------------

def test_insert_displaces_weakest():
    perfs = [p(1400), p(1380), p(1360), p(1340), p(1320)]
    r = insert_and_recompute(perfs, p(1390, comp="(hypothetical)"), 5)
    assert r["old_score"] == 1360
    assert r["new_score"] == 1374                     # 1400,1390,1380,1360,1340
    assert r["new_perf_counts"] is True
    assert r["delta"] == 14


def test_insert_too_weak_does_not_count():
    perfs = [p(1400), p(1380), p(1360), p(1340), p(1320)]
    r = insert_and_recompute(perfs, p(1000), 5)
    assert r["new_perf_counts"] is False
    assert r["new_score"] == r["old_score"]


def test_better_result_displaces_continental():
    # A stronger new result fills the best-5 and pushes the weak continental result out;
    # the continental result is window-exempt, not immune to a better score.
    perfs = [p(1400), p(1380), p(1360), p(1340), p(1000, d="2024-06-12", comp=EAC)]
    r = insert_and_recompute(perfs, p(1390), 5, always_include_competitions=(EAC,))
    scores = [x["performance_score"] for x in r["new_counting"]]
    assert 1390 in scores and 1000 not in scores      # weak continental result displaced
    assert r["new_perf_counts"] is True


def test_steeple_weak_hypothetical_does_not_count():
    # Regression (Daru): full best-3 set incl. a continental result, all main-event (3KSC).
    # A weaker main-event hypothetical must NOT be force-selected by the main-event minimum
    # — it should not count and the score must be unchanged.
    perfs = [p(1252, disc="3KSC"), p(1236, disc="3KSC"),
             p(1225, d="2024-06-10", disc="3KSC", comp=EAC)]
    r = insert_and_recompute(
        perfs, p(1206, disc="3KSC", comp="(hypothetical)"), 3,
        main_event_codes=("3KSC",), main_event_min=2, always_include_competitions=(EAC,),
    )
    assert r["new_perf_counts"] is False
    assert r["new_score"] == r["old_score"] == 1237


# --- misc -----------------------------------------------------------------------------

def test_rank_position():
    others = [1400, 1380, 1360, 1340, 1320]
    assert rank_position(others, 1370) == 3
    assert rank_position(others, 1500) == 1
    assert rank_position(others, 1000) == 6


def test_resolve_window_rolling_and_fixed():
    assert resolve_window(12, date(2026, 6, 16)) == (date(2025, 6, 16), date(2026, 6, 16))
    assert resolve_window(12, date(2026, 6, 16), window_start=date(2025, 7, 27),
                          window_end=date(2026, 7, 26)) == (date(2025, 7, 27), date(2026, 7, 26))


# --- WA rule: a valid set needs best_n results, main_event_min of them in the main event ---

MAIN = {"main_event_codes": ("1500",), "main_event_min": 3}


def test_similar_events_fill_at_most_the_non_main_slots():
    # 1 x 1500m + 4 x Mile: only 2 Miles may count (5 - 3), so the set stays short.
    perfs = [p(1200)] + [p(1250, disc="MILE") for _ in range(4)]
    counting = select_counting(perfs, 5, **MAIN)
    assert len(counting) == 3
    assert sum(1 for c in counting if c["discipline_code"] == "MILE") == 2
    assert ranking_score(perfs, 5, **MAIN) is None


def test_short_of_main_event_results_means_no_score():
    perfs = [p(1300), p(1290)] + [p(1250, disc="MILE") for _ in range(3)]
    assert ranking_score(perfs, 5, **MAIN) is None
    assert ranking_score(perfs + [p(1100)], 5, **MAIN) == (1300 + 1290 + 1250 + 1250 + 1100) // 5


def test_fixed_window_includes_its_first_and_last_day():
    perfs = [p(1300, d="2026-08-23"), p(1290, d="2027-08-22"), p(1280, d="2026-08-22"),
             p(1270, d="2027-08-23")]
    counting = select_counting(perfs, 5, window_start=date(2026, 8, 23),
                               window_end=date(2027, 8, 22))
    assert sorted(c["date"] for c in counting) == ["2026-08-23", "2027-08-22"]


def test_rank_position_is_none_without_a_score():
    assert rank_position([1300, 1200], None) is None


# --- WA tie-break: equal Ranking Scores split by best Performance Score, then the next ---

def test_outranks_uses_best_performance_then_the_next():
    from wa_ranking.ranking import outranks
    assert outranks(1177, [1218, 1163, 1150], 1177, [1213, 1173, 1145])
    assert not outranks(1177, [1213, 1173, 1145], 1177, [1218, 1163, 1150])
    assert outranks(1177, [1213, 1174, 1140], 1177, [1213, 1173, 1145])   # second best decides
    assert not outranks(1177, [1213, 1173], 1177, [1213, 1173])           # full tie: shared
    assert outranks(1178, [1000], 1177, [1400])                           # score first


def test_rank_position_applies_the_tie_break():
    scores, tbs = [1200, 1177, 1177], [[1250], [1220], [1200]]
    assert rank_position(scores, 1177, tiebreaks=tbs, new_tiebreak=[1210]) == 3
    assert rank_position(scores, 1177, tiebreaks=tbs, new_tiebreak=[1230]) == 2
    assert rank_position(scores, 1177, tiebreaks=tbs, new_tiebreak=[1220]) == 2  # full tie with #2: shares it
    assert rank_position(scores, 1177) == 2   # no tie-break data: shares the higher place
