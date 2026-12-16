// Pure, framework-free helpers for the what-if console: time parsing, athlete matching,
// best-performance selection, and the natural-language query parser. Unit-tested in parse.test.mjs.

export const norm = (s) => (s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

// Find a race time (m:ss, m:ss.xx or m:ss,xx) inside free text, e.g. "if Kerr ran 3:29.5".
// Bounded on both sides, so "3:3150" or "3:31:50" is not read as a shorter time.
export function parseTime(t) {
  // (No lookbehind: older Safari can't parse it, which would break the whole bundle.)
  const m = String(t).match(/(?:^|[^\d:.,])(\d{1,2}):([0-5]\d)(?:[.,](\d{1,2}))?(?![\d:]|[.,]\d)/);
  if (!m) return null;
  return +m[1] * 60 + +m[2] + (m[3] ? +("0." + m[3]) : 0);
}

// Read the console's time field leniently: any separator works, or none at all.
//   "3:31.50", "3.31.50", "3 31 50", "3'31\"50", "3:31,5"  -> 3:31.50
//   "3:31", "3.31"                                       -> 3:31.00
//   "331" / "2730" (minutes + seconds)                   -> 3:31.00 / 27:30.00
//   "33150" / "273010" (+ hundredths)                    -> 3:31.50 / 27:30.10
//   "331.50" (no colon before the seconds)               -> 3:31.50
// Returns seconds, or null when it can't be read as one time (letters, seconds >= 60, a
// lone digit after a separator such as "3.5"). The UI shows how it read the input.
export function readTime(input) {
  const s = String(input ?? "").trim();
  if (!s || /[^\d\s:.,'"’”′″]/.test(s)) return null;
  const g = s.split(/[^\d]+/).filter(Boolean);
  let m, ss, ff = "";
  if (g.length === 1) {
    const d = g[0];
    if (d.length === 3 || d.length === 4) { m = d.slice(0, -2); ss = d.slice(-2); }
    else if (d.length === 5 || d.length === 6) { m = d.slice(0, -4); ss = d.slice(-4, -2); ff = d.slice(-2); }
    else return null;
  } else if (g.length === 2) {
    const [a, b] = g;
    if (a.length <= 2 && b.length === 2) { m = a; ss = b; }                       // 3:31
    else if ((a.length === 3 || a.length === 4) && b.length <= 2) {             // 331.50
      m = a.slice(0, -2); ss = a.slice(-2); ff = b;
    } else return null;
  } else if (g.length === 3) {
    [m, ss, ff] = g;
    if (m.length > 2 || ss.length !== 2 || ff.length > 2) return null;
  } else return null;
  if (+ss >= 60) return null;
  const secs = +m * 60 + +ss + +(ff.padEnd(2, "0")) / 100;
  return secs > 0 ? secs : null;
}

export function fmtTime(sec) {
  if (sec == null) return "—";
  const m = Math.floor(sec / 60), s = sec - m * 60;
  return m + ":" + s.toFixed(2).padStart(5, "0");
}

// Main discipline code for an event key, e.g. "1500m_men" -> "1500", "3000mSC_women" -> "3000SC".
export const mainCode = (eventKey) => eventKey.replace(/_(men|women)$/, "").replace(/mSC$/, "SC").replace(/m$/, "");
export const genderOf = (eventKey) => (/_women$/.test(eventKey) ? "women" : "men");
export const surnameOf = (name) => {
  const up = name.split(" ").filter((w) => w === w.toUpperCase() && w.length > 1);
  return up.length ? up[up.length - 1] : name.split(" ").pop();
};

// Extract the WA athlete slug from a pasted profile URL (or accept a bare slug).
// e.g. "https://worldathletics.org/athletes/great-britain/jake-heyward-14597392?x=1" -> "jake-heyward-14597392"
export function extractSlug(input) {
  let s = (input || "").trim();
  if (!s) return "";
  s = s.split(/[?#]/)[0].replace(/\/+$/, "");          // drop query/hash + trailing slash
  if (s.includes("/")) s = s.slice(s.lastIndexOf("/") + 1);
  return s;
}

// Does this athlete-field text look like a World Athletics profile (URL or bare slug)
// rather than a name? Used to route the single console input to the unranked path.
export function looksLikeProfile(s) {
  const t = (s || "").trim();
  if (!t) return false;
  if (/^https?:\/\//i.test(t) || /worldathletics\.org|\/athletes\//i.test(t)) return true;
  if (!/\s/.test(t) && /-\d{4,}$/.test(t)) return true;   // bare slug, e.g. jake-heyward-14597392
  return false;
}

// Turn a slug into a readable name: "jake-heyward-14597392" -> "Jake Heyward".
export function deriveName(slug) {
  const s = (slug || "").replace(/-\d+$/, "");          // strip the trailing numeric id
  return s.split("-").filter(Boolean).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
}

// Pick an athlete's best performance for this event (fastest main-event run), to seed the console.
export function bestPerf(athlete, eventKey) {
  const perfs = athlete && athlete.performances;
  if (!perfs || !perfs.length) return null;
  const code = mainCode(eventKey);
  const mains = perfs.filter((p) => p.discipline_code === code);
  const pool = mains.length ? mains : perfs;
  const best = pool.reduce((a, b) => (b.result_score > a.result_score ? b : a));
  return { time: best.mark, place: String(best.place), category: best.category };
}

// Find the best-matching athlete name in a ranking list for free-typed text.
export function matchAthlete(text, list) {
  const nq = norm(text);
  if (!nq || !list.length) return null;
  for (const a of list) if (nq.includes(norm(a.name))) return a.name;          // full name present
  for (const a of list) {                                                      // surname (uppercase token)
    const surn = norm(a.name.split(" ").filter((w) => w === w.toUpperCase() && w.length > 1).join(" "));
    if (surn && nq.includes(surn)) return a.name;
  }
  for (const a of list) {                                                      // any name token >= 4 chars
    for (const tok of a.name.split(/\s+/)) {
      const t = norm(tok);
      if (t.length >= 4 && nq.includes(t)) return a.name;
    }
  }
  return null;
}

// Pull a likely athlete name out of a natural-language what-if, for the unranked WA search:
// strip a leading framing phrase ("what if …") and any "women's 5000m:" prefix, then keep the
// words before the first scenario verb, preposition, or number. Best-effort — if it comes back
// empty or wrong, the search simply finds nothing and the UI falls back to the profile-link hint.
export function extractName(query) {
  let s = (query || "").trim();
  s = s.replace(/^\s*(what if|how would|how does|how do|what about|how about|will|can|could|if)\b[:,]?\s*/i, "");
  // strip a leading "women's 5000m:" style event prefix — only if the part before the first
  // colon actually names an event/gender (so a time like "3:34" doesn't trigger it).
  const ci = s.indexOf(":");
  if (ci > 0 && ci < 40 &&
      /\b(men|women|ladies|mixed)\b|steeple|\bmile\b|metre|\b\d{3,}\s?m(sc)?\b|road to|\bworld\b|\beuro|birmingham|ultimate|budapest|beijing/i.test(s.slice(0, ci)))
    s = s.slice(ci + 1).trim();
  const cut = s.search(/\b(wins?|winning|won|finish\w*|runs?|running|ran|places?|placing|placed|scores?|gets?|clocks?|goes?|going|looks?|with|at|in|on|to)\b|\d/i);
  if (cut > 0) s = s.slice(0, cut);
  return s.trim().replace(/[?.,;:]+$/, "");
}

// Parse a natural-language what-if into structured hints (all optional).
export function parseQuery(query, currentEvent) {
  const nq = norm(query);
  const out = { athlete: query };

  // championship. Specific names first ("World Athletics Ultimate" / "World Championships"
  // both contain "world"); a generic qualifying phrase means the live Road to (Beijing 27).
  // Archived keys (ultimate, birmingham) still parse — App ignores a key that isn't offered.
  if (/ultimate|budapest/.test(nq)) out.championship = "road_to_ultimate";
  else if (/beijing|world champ|\bworlds\b|\bwch\b/.test(nq)) out.championship = "road_to_beijing";
  else if (/\bworld\b|globally|world rank|world list/.test(nq)) out.championship = "world";
  else if (/birmingham|european|\beuros?\b/.test(nq)) out.championship = "road_to_birmingham";
  else if (/road to|qualif|make the team|\bthe team\b/.test(nq)) out.championship = "road_to_beijing";

  // event (distance + gender); distance alone keeps the current event's gender
  // trailing (?!\d) instead of \b so "5000m"/"1500m" (digit followed by "m") still match
  let dist = null;
  if (/steeple|3000\s?m?\s?sc\b|3,?000\s?steeple/.test(nq)) dist = "3000mSC";
  else if (/\b10[,.]?000(?!\d)|\b10k\b/.test(nq)) dist = "10000m";
  else if (/\b5[,.]?000(?!\d)|\b5k\b/.test(nq)) dist = "5000m";
  else if (/\b1[,.]?500(?!\d)/.test(nq)) dist = "1500m";
  else if (/\b800(?!\d)/.test(nq)) dist = "800m";
  if (dist) {
    const g = /\bwomen'?s?\b|\bwoman\b|\bfemale\b|\bladies\b/.test(nq) ? "women"
      : /\bmen'?s?\b|\bmale\b/.test(nq) ? "men" : genderOf(currentEvent);
    out.eventKey = dist + "_" + g;
  }

  // finish place
  if (/\bwin(s|ning)?\b|\b1st\b|\bfirst\b|\bgold\b|\bchampion\b|\bvictor/.test(nq)) out.place = 1;
  else if (/\b2nd\b|\bsecond\b|runner.?up|\bsilver\b/.test(nq)) out.place = 2;
  else if (/\b3rd\b|\bthird\b|\bbronze\b/.test(nq)) out.place = 3;
  else { const pm = nq.match(/\b(\d+)(?:st|nd|rd|th)\b|\bplace\s+(\d+)|\bfinish(?:es|ing)?\s+(\d+)/); if (pm) out.place = +(pm[1] || pm[2] || pm[3]); }

  // meet category
  if (/olympic|world champ|worlds|\bwch\b/.test(nq)) out.category = "OW";
  else if (/(dl|diamond league)\s*final|diamond\s*final/.test(nq)) out.category = "DF";
  else if (/diamond league|\bdl\b|grand prix|prefontaine|weltklasse|bowerman|continental tour gold/.test(nq)) out.category = "GW";
  else if (/european champ|euro champ|area champ|continental champ/.test(nq)) out.category = "GL";
  else if (/national\s*champ|\bnationals\b/.test(nq)) out.category = "B";   // National Championships
  else if (/national\s*meet|\bdomestic\b/.test(nq)) out.category = "C";     // ordinary national-level meet
  else if (/\bfinal\b/.test(nq)) out.category = "DF";

  // time
  const t = parseTime(query);
  if (t) out.time = fmtTime(t);

  return out;
}
