// Port of wa_ranking/ranking.py — best-N selection, hypothetical insertion, rank position.
// Dates are ISO strings throughout (lexicographic compare == date compare).
// The WA-returned set is already the counting set; baseline score = floor(mean). See the
// Python module docstring for why we never re-window the baseline.

function toDate(value) {
  if (value == null) return null;
  const s = String(value).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

const score = (p) => p.performance_score || 0;

// Window-exempt (e.g. previous continental championship) — but still displaceable on score.
function isProtected(perf, patterns) {
  const comp = (perf.competition || "").toLowerCase();
  return patterns.some((pat) => comp.includes(pat));
}

// relativedelta(months=n) subtraction with end-of-month clamping.
function subMonths(iso, months) {
  const [y, m, d] = iso.split("-").map(Number);
  const total = y * 12 + (m - 1) - months;
  const ny = Math.floor(total / 12);
  const nm = ((total % 12) + 12) % 12; // 0-11
  const last = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();
  const pad = (n) => String(n).padStart(2, "0");
  return `${String(ny).padStart(4, "0")}-${pad(nm + 1)}-${pad(Math.min(d, last))}`;
}

export function resolveWindow(windowMonths, asOf, { windowStart = null, windowEnd = null } = {}) {
  const end = windowEnd || asOf;
  const start = windowStart || subMonths(end, windowMonths);
  return [start, end];
}

export function selectCounting(candidates, bestN, {
  mainEventCodes = [],
  mainEventMin = 0,
  alwaysIncludeCompetitions = [],
  windowStart = null,
  windowEnd = null,
} = {}) {
  const patterns = alwaysIncludeCompetitions.map((s) => s.toLowerCase());
  const mainCodes = new Set(mainEventCodes);

  // 1. Optional fixed-window filter (protected performances survive regardless of date).
  const pool = [];
  for (const p of candidates) {
    if (isProtected(p, patterns)) {
      pool.push(p);
    } else if (windowStart === null && windowEnd === null) {
      pool.push(p);
    } else {
      const d = toDate(p.date);
      const start = windowStart || "0001-01-01";
      const end = windowEnd || "9999-12-31";
      if (d !== null && start <= d && d <= end) pool.push(p); // both ends inclusive
    }
  }
  pool.sort((a, b) => score(b) - score(a)); // stable, like Python list.sort

  // 2. Satisfy the main-event minimum with the best available main events.
  let selected = [];
  if (mainCodes.size && mainEventMin > 0) {
    const mains = pool.filter((p) => mainCodes.has(p.discipline_code));
    selected = mains.slice(0, Math.min(mainEventMin, bestN));
  }

  // 3. Fill remaining slots by score (best of the rest; may add further main events).
  //    Similar events only ever hold the bestN - mainEventMin non-main slots.
  const selIds = new Set(selected);
  const nonMainCap = (mainCodes.size && mainEventMin > 0) ? bestN - mainEventMin : bestN;
  let nonMain = selected.filter((p) => !mainCodes.has(p.discipline_code)).length;
  for (const p of pool) {
    if (selected.length >= bestN) break;
    if (selIds.has(p)) continue;
    if (!mainCodes.has(p.discipline_code)) {
      if (nonMain >= nonMainCap) continue;
      nonMain += 1;
    }
    selected.push(p);
  }

  selected.sort((a, b) => score(b) - score(a));
  return selected.slice(0, bestN);
}

// WA World Ranking Rules (Basics 2.7): bestN Performance Scores, at least mainEventMin of
// them in the Main Event — otherwise no valid Ranking Score at all. (ranking.is_valid_set)
export function isValidSet(counting, bestN, { mainEventCodes = [], mainEventMin = 0 } = {}) {
  if (counting.length < bestN) return false;
  if (mainEventCodes.length && mainEventMin > 0) {
    const codes = new Set(mainEventCodes);
    return counting.filter((p) => codes.has(p.discipline_code)).length >= mainEventMin;
  }
  return true;
}

const floored = (rows, bestN, bonus, sel) =>
  rows.length && isValidSet(rows, bestN, sel)
    ? Math.floor(rows.reduce((s, p) => s + score(p), 0) / rows.length) + bonus : null;

// Floored mean of the counting performances plus the world-record bonus; null when the
// counting set isn't a valid one.
export function rankingScore(perfs, bestN, sel = {}, bonus = 0) {
  return floored(selectCounting(perfs, bestN, sel), bestN, bonus, sel);
}

// The world-record bonus sits on top of both scores (it doesn't depend on the counting set).
export function insertAndRecompute(perfs, newPerf, bestN, sel = {}, bonus = 0) {
  const oldCounting = selectCounting(perfs, bestN, sel);
  const newCounting = selectCounting(perfs.concat([newPerf]), bestN, sel);
  const oldScore = floored(oldCounting, bestN, bonus, sel);
  const newScore = floored(newCounting, bestN, bonus, sel);
  return {
    old_score: oldScore,
    new_score: newScore,
    delta: oldScore === null || newScore === null ? null : newScore - oldScore,
    old_counting: oldCounting,
    new_counting: newCounting,
    new_perf_counts: newCounting.some((p) => p === newPerf),
  };
}

// Performance scores, best first — WA's tie-break order for equal Ranking Scores.
export function tiebreakKey(perfs) {
  return perfs.map(score).sort((a, b) => b - a);
}

// Is A strictly ahead of B? Equal Ranking Scores are split by the best Performance Score,
// then the second best, ...; a full tie shares the position. (ranking.outranks)
export function outranks(scoreA, tbA, scoreB, tbB) {
  if (scoreA === null || scoreA === undefined) return false;
  if (scoreB === null || scoreB === undefined) return true;
  if (scoreA !== scoreB) return scoreA > scoreB;
  const n = Math.min(tbA.length, tbB.length);
  for (let i = 0; i < n; i++) if (tbA[i] !== tbB[i]) return tbA[i] > tbB[i];
  return false;
}

// 1-based position among allScores; null without a valid score. With tiebreaks (one per
// score) and newTiebreak, equal scores are split by WA's tie-break; otherwise, and on a
// full tie, the athlete shares the higher position.
export function rankPosition(allScores, newScore, { tiebreaks = null, newTiebreak = null } = {}) {
  if (newScore === null || newScore === undefined) return null;
  if (tiebreaks === null || newTiebreak === null) {
    return 1 + allScores.filter((s) => s !== null && s !== undefined && s > newScore).length;
  }
  let ahead = 0;
  allScores.forEach((s, i) => {
    if (s !== null && s !== undefined && outranks(s, tiebreaks[i], newScore, newTiebreak)) ahead += 1;
  });
  return 1 + ahead;
}
