'use strict';

/**
 * OCCLARA COACHING, the app's shared model (docs/claude/coaching.md).
 *
 * Pure: no Electron, no network, no file system, so test:coaching drives it.
 * Main (src/main/services/coaching-service.js) builds what goes up with it,
 * and builds what the Coaching page and Home's "From your coach" card paint
 * with it: every string here is finished, so a renderer counts nothing.
 *
 * ── THE RULES ──────────────────────────────────────────────────────────────
 *   COACH            the numbers of the contract, between COACH RULES START
 *                    and END. The server keeps its own copy
 *                    (server/services/coaching.js, src/ never requires
 *                    server/); a test holds the two blocks equal, as Duos does.
 *   MISTAKE_KEYS     the closed list a focus note's key comes from: every
 *                    Valorant mistake and miss key insights.js counts, the
 *                    look's causes as `cause:<cause>`
 *   STRENGTH_KEYS    every Valorant strength key
 *   codeOf, codeShown   a roster code read and shown, Duos' alphabet (duos.js)
 *
 * ── WHAT GOES UP ───────────────────────────────────────────────────────────
 *   summaryOf(saved, { hasClip }) -> SUMMARY | null
 *     saved: a library entry { id, at, review } or a review with its id.
 *     hasClip(name) -> bool: the clip file is on this PC (default: none is).
 *     null for League, a locked review, a review with no agent the game data
 *     knows, or no review id of the shape valorant-<ms>-<rand>.
 *
 *     SUMMARY = {
 *       v: 1,
 *       rid:   'valorant-1763500000000-ab12cd'   the local review id
 *       day:   'YYYY-MM-DD'                      on this PC's clock
 *       at:    ms, rounded to the minute
 *       agent: 'Jett', map: 'Ascent' | null, mode: 'Competitive' | null (duos.js MODES)
 *       result: 'W' | 'L' | 'D' | null, score: { us, them } | null
 *       source: 'watched' | 'riot' | 'import', provisional: bool
 *       grade: { score: 0..100 | null, cats: { survival, impact, teamplay, decisions: 0..100 | null } } | null
 *       line:  { k, d, a, acs: n | null, adr: n | null, hs: 0..100 | null } | null
 *       rating: { value: 0..10 (one decimal), place: { n, of } | null } | null
 *       mistakes:  [{ key, count, rounds: [n] }]   keys of MISTAKE_KEYS
 *       strengths: [{ key, count }]                keys of STRENGTH_KEYS
 *       missed:    [{ key, count, rounds: [n] }]   no `cause:` entry (look text)
 *       focusKey:  a MISTAKE_KEYS key | null       the review's own focus
 *       rounds: the Duos sheet's rounds, verbatim shape (duos.js sheetOf)
 *         [{ n, side 'atk'|'def'|null, won bool|null, died, kills [sec], fk,
 *            sec?, place?, killer?, weapon?, fd?, traded?, alive? { mates, enemies },
 *            cause? (duos.js CAUSE_KEYS), clutch? { vs, won }, plant? { site, sec }, killPlaces? [] }]
 *       deaths: [{ n, replay: bool }]   every round died in; replay true when
 *                                       trainer-replay.js replayOf(review, n) is a replay
 *       clips:  [{ name 'r4-clip.mkv', round, kind 'r'|'d'|'h',
 *                  marks: { death ms|null, kills [ms], cuts [{ at, skipped }], anchor { clip, round } | null } }]
 *     }
 *     No model text, no name, no Riot ID. At most COACH.SUMMARY_MAX_BYTES.
 *
 *   cleanSummary(x) -> SUMMARY | null     the whitelist above, field by field,
 *                                         every number in range; what summaryOf
 *                                         ends with, and what a summary read
 *                                         back from the server goes through
 *
 * ── THE COACH'S WORDS ──────────────────────────────────────────────────────
 *   cleanWords(s) -> string    newlines to spaces, no dashes, no semicolons,
 *                              a Riot ID shape ("name#tag") to "a player", a
 *                              label ("SUMMARY:", "R12:") broken to "SUMMARY,",
 *                              spaces collapsed. Never cut: the validators
 *                              refuse a text too long
 *   validFocus(list)  -> { ok: true, value: [{ text, key | null }] } | { ok: false, error: 'focus' }
 *   validPin(p)       -> { ok: true, value: { ms, text } } | { ok: false, error: 'ms' | 'text' }
 *   validLabel(s)     -> { ok: true, value } | { ok: false, error: 'label' }
 *   validAssignment(a, catalog)
 *     a: { kind, targetRef (or target_ref), target, note }
 *     -> { ok: true, value: { kind, targetRef, target, note } }
 *      | { ok: false, error: 'kind' | 'target-ref' | 'target' | 'note' }
 *       drill:   targetRef a drill id of catalog.drills,          target { times: 1..3 }
 *       trainer: targetRef a scenario id of catalog.scenarios,    target { score: 1..10000000 } or { runs: 1..20 }
 *       replay:  targetRef '<rid>:<round>' (and of catalog.replays when given), target { wins: 1..5 }
 *
 * ── ASSIGNMENTS ────────────────────────────────────────────────────────────
 *   ASSIGNMENT (the server's) = { ref, kind, target_ref, target, note, created_at (ISO or ms),
 *                                 state 'open'|'done'|'removed', done_at, value }
 *   catalogOf(drillLibrary, scenarios) -> CATALOG
 *     CATALOG = { drills: [{ id, title, minutes, cause, group }],
 *                 scenarios: [{ id, title, kind }],          never calibration, never a replay
 *                 replays?: [{ ref, title }] }               replayChoices adds these
 *   replayChoices(summaries) -> [{ ref '<rid>:<round>', title 'Ascent, round 4', day }]
 *   progressOf(assignment, practiceState, trainerState) -> { ref, value, done, doneAt } | null
 *     practiceState: practice.js's stored state ({ log: [{ drill, at }] });
 *     trainerState: trainer-math.js's ({ runs: [{ scenario, at, score, pick, wins }] }).
 *     Only records after created_at count.
 *       drill:   value = marks of that drill,  done when value >= times
 *       trainer: score target: value = best score since (0 with none), done when >= score
 *                runs target:  value = runs since,                    done when >= runs
 *       replay:  value = most wins of one run with pick 'replay:<target_ref>', done when >= wins
 *     null for a removed assignment or one of no known kind.
 *   assignmentView(a, progress, catalog) -> {
 *       ref, kind, title, note | null, target (line), progress (line), done,
 *       open: { page: 'practice' | 'trainer', id }, openLabel }
 *     progress may be null: the server's value and state are used (the coach's view).
 *
 * ── PROGRESS (the coach's view of a player) ────────────────────────────────
 *   trendOf(summaries, key) -> { key, title, points: [{ rid, day, count }], then, now,
 *                                way: 'better' | 'worse' | 'same' | null, line }
 *   progressView(summaries, focus, assignments, { catalog, now }) -> {
 *       empty: string | null, count (line),
 *       chart: { points: [{ rid, day, value, x 0..1, y 0..1 | null, label }] }   oldest first, last 20
 *       cats: [{ key, label, value: '72' | '' }],
 *       trends: [ trendOf(...) + { text } ]   one per focus note with a key
 *       done: [{ ref, title, when }],          assignments done in the last 30 days
 *       rows: [ matchRow(...) ] }              newest first
 *
 * ── VIEWS ──────────────────────────────────────────────────────────────────
 *   matchRow(summary, now) -> { rid, day, when, title, agent, mode, result 'Win'|'Loss'|'Draw'|null,
 *       grade '74' | '', gradeLine, rating '83' | '', ratingLine, cats: [{ key, label, value }],
 *       mistakes: [{ key, title }], source: string | null, provisional }
 *   matchView(summary, { clips, pins, now }) -> {
 *       ...matchRow, line 'K / D / A' | null, stats: [{ label, value }], place: '1st of 10' | null,
 *       mistakes: [{ key, title, count, rounds, fix }], strengths: [{ key, title, count }],
 *       missed: [{ key, title, count, rounds, fix }], focus: title | null,
 *       rounds: [{ n, side, result, line, killLine, chips, cause: title | null, killer, weapon, place,
 *                  replay: bool, clips: [CLIPVIEW] }],
 *       namesNote }
 *     clips: the server's [{ name, round, kind, status 'stored'|'wanted'|'none' }]
 *            (the summary's own, status 'none', when not given)
 *     pins:  the server's [{ ref, rid, name, ms, text }]
 *     CLIPVIEW = { name, kind, kindLabel, status, statusLine | null,
 *                  action: 'watch' | 'want' | null, actionLabel | null,
 *                  pins: [{ ref, ms, at 'm:ss', text }] }
 *   homeModel(link, progressByRef, catalog) -> null | {
 *       title 'From your coach', coach, items: [assignmentView] (up to 3 open),
 *       more: string | null, focusLine: string | null }
 *     link: GET /me's link; progressByRef: { [ref]: progressOf(...) } or a Map.
 *     The newest focus note is the one with the latest `at` when the notes
 *     carry one, else the first.
 *
 * ── THE WORDS ──────────────────────────────────────────────────────────────
 *   linkLine(reason, { coachName }) for every link answer: linked, bad-code,
 *     guesses, has-coach, own-code, seats-full, account-ended,
 *     sign-in-required, not-live (and coaching-not-live), offline, busy
 *   bonusLine(bonus) for POST /link's bonus: granted, 'shared' (given on this
 *     PC already), 'given' (this account had it), else null
 *   SAID, LINK_BONUS, SHARE, NAMES_NOTE, CLIP_WORDS, CAT_LABELS
 */

const duos = require('./duos');
const Display = require('./display');
const { replayOf } = require('./trainer-replay');
const { CAUSES, causeTitle } = require('./death-causes');
const { TITLES } = require('./mistake-titles');
const { CAUSE_FIX, ADVANTAGE_FIX, roundList } = require('./insights');

// ── COACH RULES START (word for word the same in server/services/coaching.js) ──
const COACH = Object.freeze({
  BONUS_GAMES: 5,                            // games for an account's first coach, once for life
  SEATS: 50,                                 // live players a coach may have, by default
  CODE_LEN: 10,                              // a roster code: 10 of Duos' 32 letters
  CODE_DAYS: 30,                             // a roster code lasts this long, reusable
  GUESSES_PER_DAY: 10,                       // wrong codes an account may paste in a rolling day
  FOCUS_MAX: 3,                              // focus notes per player
  FOCUS_CHARS: 200,
  PIN_CHARS: 280,
  PINS_PER_CLIP: 20,
  OPEN_ASSIGNMENTS_MAX: 10,
  NOTE_CHARS: 200,                           // an assignment's note
  LABEL_CHARS: 32,                           // the coach's label for a player
  BACKFILL: 10,                              // the newest matches shared at link
  SUMMARY_MAX_BYTES: 32768,
  CLIP_MAX_BYTES: 83886080,                  // 80 MB, the bucket's own limit
  KEEP_DAYS: 30,                             // a clip, from its upload
  UPLOAD_BYTES: 2 * 1024 * 1024 * 1024,      // up per player in QUOTA_DAYS
  QUOTA_DAYS: 30,
  DOWNLOAD_BYTES_DAY: 2 * 1024 * 1024 * 1024, // down per coach in a rolling day
  DOWNLOAD_URL_SEC: 10,
  TIMES_MAX: 3,                              // a drill assignment's times
  WINS_MAX: 5,                               // a replay assignment's wins
  RUNS_MAX: 20,                              // a trainer assignment's runs
  SCORE_MAX: 10000000,                       // a trainer assignment's score
  ROUNDS_MAX: 50,
  PROGRESS_MATCHES: 20,                      // the grade line's matches
  DONE_DAYS: 30,                             // assignments done shown this long
  CLIPS_FROM: Object.freeze([9, 3, 0]),      // the first app given a coach's clip
});
// ── COACH RULES END ────────────────────────────────────────────────────────

const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
const fin = (x) => typeof x === 'number' && Number.isFinite(x);
const int = (x, lo, hi) => (Number.isInteger(x) && x >= lo && x <= hi ? x : null);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many || `${one}s`}`;
const fmt = (n) => (fin(n) ? Math.round(n).toLocaleString('en-US') : '');

const RID_RE = /^valorant-\d{10,16}-[a-z0-9]{4,12}$/;
// A replay assignment's target: '<rid>:<round>', what trainer-replay.js names a replay's id.
const REPLAY_REF_RE = /^(valorant-\d{10,16}-[a-z0-9]{4,12}):(\d{1,3})$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const MINUTE = 60000;

// ── The keys and their titles ──────────────────────────────────────────────

const CAUSE_KEYS = Object.freeze(Object.keys(CAUSES).filter((c) => c !== 'unclear').map((c) => `cause:${c}`));
/*
 * EVERY KEY'S TITLE AND FIX, by key alone. A review writes its own title and
 * fix from the match ("Reyna kept winning"); a summary carries only the key,
 * so the coach's app draws the title that is true of any match: insights.js's
 * own where it is fixed, its repeated form (repeatTitle) where it names a
 * place or an agent, the look's causes by death-causes.js, today's words by
 * mistake-titles.js. A fix that insights.js writes in one of several forms is
 * its general form; test:coaching holds every line here to insights.js's text.
 */
const MISTAKE_TITLES = Object.freeze({
  'first-death': { title: 'First to die', fix: 'Let a teammate or your utility make first contact. Take the second fight, the one you can trade.' },
  'lost-advantage': { title: 'Gave back the advantage', fix: ADVANTAGE_FIX.mixed },
  untraded: { title: TITLES.untraded, fix: 'Before you take a fight, glance at the minimap for your nearest teammate, and if nobody is within a few steps, move toward them first.' },
  'low-health': { title: 'Fights taken on low health', fix: 'When you are hurt, give the angle up: fall back to a teammate and play for the trade or the clock, and never open a new fight until you have healed or the round needs you.' },
  early: { title: 'Dying in the first 30 seconds', fix: 'In the first 30 seconds, take only fights the enemy walks into: hold a covered spot or use one ability for information until your team has contact.' },
  'same-spot': { title: 'Dying at the same spot', fix: 'Change your position each round, or play one step off where they expect you.' },
  'same-killer': { title: 'One enemy agent kept winning', fix: 'Track where their strongest player plays, then fight them with a teammate or with utility, never alone.' },
  'low-headshots': { title: 'Shots landing below the head', fix: 'Move with your crosshair at head height on the edge of the next corner you will clear, so the first bullet lands without a drag up.' },
});
const MISSED_TITLES = Object.freeze({
  'ult-held': { title: 'Died holding your ultimate', fix: 'Check your ultimate at every buy phase and plan the round it goes in.' },
  'lost-advantage': { title: 'An advantage given back', fix: ADVANTAGE_FIX.mixed },
  'one-v-one': { title: 'One against one, lost', fix: 'When the round comes down to you and one enemy, check the spike and the clock first: with time on your side hold a covered angle '
    + 'and make them come, without it find them by sound before you peek.' },
  'postplant-lost': { title: 'Post plants that slipped', fix: 'After the plant, watch the spike from cover on a different line from your teammates, and peek only when you hear the defuse start.' },
});
const STRENGTH_TITLES = Object.freeze({
  'first-kill': 'Opened rounds', 'multi-kill': 'Multi kill rounds', trades: 'Traded your teammates', clutch: 'Won as the last one standing',
  postplant: 'Closed out post plants', retake: 'Won retakes', survived: 'Stayed alive', scoreline: 'Strong scoreline',
});
const MISTAKE_KEYS = Object.freeze([...new Set([...Object.keys(MISTAKE_TITLES), ...Object.keys(MISSED_TITLES), ...CAUSE_KEYS])]);
const STRENGTH_KEYS = Object.freeze(Object.keys(STRENGTH_TITLES));
const MISSED_KEYS = Object.freeze(Object.keys(MISSED_TITLES));
const BODY_KEYS = Object.freeze([...new Set([...Object.keys(MISTAKE_TITLES), ...CAUSE_KEYS])]);

/** A mistake or miss key's title, for any match; null for a key the list does not know. */
function titleOf(key, list) {
  if (typeof key !== 'string') return null;
  if (key.startsWith('cause:')) return causeTitle(key.slice(6), 2);
  if (list === 'missed' && MISSED_TITLES[key]) return MISSED_TITLES[key].title;
  if (list === 'strengths') return STRENGTH_TITLES[key] || null;
  return (MISTAKE_TITLES[key] || MISSED_TITLES[key] || {}).title || (STRENGTH_TITLES[key] || null);
}
/** A key's general fix, or null. */
function fixOf(key, list) {
  if (typeof key !== 'string') return null;
  if (key.startsWith('cause:')) return CAUSE_FIX[key.slice(6)] || null;
  if (list === 'missed' && MISSED_TITLES[key]) return MISSED_TITLES[key].fix;
  return (MISTAKE_TITLES[key] || MISSED_TITLES[key] || {}).fix || null;
}

// ── The roster code (Duos' alphabet and reading) ───────────────────────────
const codeOf = duos.codeOf;
const codeShown = duos.codeShown;

// ── What goes up ───────────────────────────────────────────────────────────

const CATS = Object.freeze(['survival', 'impact', 'teamplay', 'decisions']);
const CAT_LABELS = Object.freeze({ survival: 'Survival', impact: 'Impact', teamplay: 'Teamplay', decisions: 'Decisions' });
const SOURCES = Object.freeze(['watched', 'riot', 'import']);
const RESULTS = Object.freeze(['W', 'L', 'D']);
const KIND_OF = Object.freeze({ death: 'r', flag: 'd', highlight: 'h' });
const CLIPS_MAX = duos.DUO.CLIPS_PER_MATCH;
const MS_MAX = 10 * 60 * 1000;

/** A day 'YYYY-MM-DD' on this PC's clock. */
function dayOf(at) {
  const d = new Date(at);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

const score100 = (x) => (fin(x) ? Math.max(0, Math.min(100, Math.round(x))) : null);

/**
 * The summary of one saved Valorant review (the contract's shape, above), or
 * null. Built from the Duos sheet, the review's counted lists and the clips
 * on this PC; no sentence of the review is read.
 */
function summaryOf(saved, opts) {
  const o = opts || {};
  const r = saved && isObj(saved.review) ? saved.review : saved;
  if (!isObj(r) || r.kind !== 'valorant' || r.locked === true) return null;
  const rid = [saved && saved.id, r.id].find((x) => typeof x === 'string' && RID_RE.test(x)) || null;
  if (!rid) return null;
  const at0 = [r.at, saved && saved.at].find((x) => fin(x) && x > 0);
  if (!at0) return null;
  const sheet = duos.sheetOf(r);
  if (!sheet || !sheet.agent) return null;
  const at = Math.round(at0 / MINUTE) * MINUTE;

  const g = isObj(r.grade) ? r.grade : null;
  let grade = null;
  if (g) {
    const cats = {};
    const list = Array.isArray(g.categories) ? g.categories : [];
    for (const k of CATS) {
      const c = list.find((x) => isObj(x) && x.key === k);
      cats[k] = c ? score100(c.score) : null;
    }
    grade = { score: score100(g.score), cats };
  }
  const sl = isObj(r.scoreline) ? r.scoreline : null;
  const line = sl && Number.isInteger(sl.kills) && Number.isInteger(sl.deaths) ? {
    k: sl.kills, d: sl.deaths, a: Number.isInteger(sl.assists) ? sl.assists : 0,
    acs: fin(sl.acs) ? Math.round(sl.acs) : null,
    adr: fin(sl.adr) ? Math.round(sl.adr) : null,
    hs: fin(sl.headshotPct) ? Math.round(sl.headshotPct) : fin(sl.hs) ? Math.round(sl.hs) : null,
  } : null;
  const rt = isObj(r.rating) && fin(r.rating.value) ? r.rating : null;
  const rating = rt ? { value: Math.round(rt.value * 10) / 10, place: isObj(rt.place) ? { n: rt.place.n, of: rt.place.of } : null } : null;

  // A match graded from Riot's record alone counts nothing as a habit
  // (insights.countable): even one saved before 8.2 with three lists sends none.
  const ins = r.source === 'riot' ? {} : isObj(r.insights) ? r.insights : {};
  const entries = (list, keep) => (Array.isArray(list) ? list : []).filter((e) => isObj(e) && typeof e.key === 'string' && keep(e.key))
    .map((e) => ({ key: e.key, count: Number.isInteger(e.count) ? e.count : Array.isArray(e.rounds) ? e.rounds.length : 0,
      rounds: Array.isArray(e.rounds) ? e.rounds : [] }));
  const mistakes = entries(ins.mistakes, (k) => BODY_KEYS.includes(k));
  const missed = entries(ins.missed, (k) => !k.startsWith('cause:') && MISSED_KEYS.includes(k));
  const strengths = entries(ins.strengths, (k) => STRENGTH_KEYS.includes(k)).map((e) => ({ key: e.key, count: e.count }));

  // Fight it again is possible on a death when trainer-replay makes it a replay.
  const withId = { ...r, id: rid };
  const deaths = sheet.rounds.filter((x) => x.died).map((x) => {
    let rep = null;
    try { rep = replayOf(withId, x.n); } catch { rep = null; }
    return { n: x.n, replay: rep !== null };
  });
  const has = typeof o.hasClip === 'function' ? o.hasClip : () => false;
  const clips = duos.clipsOf(r, has).map((c) => ({ name: c.name, round: c.round, kind: KIND_OF[c.kind], marks: c.marks }));

  const raw = {
    v: 1, rid, day: dayOf(at), at,
    agent: sheet.agent, map: sheet.map, mode: sheet.mode, result: sheet.result, score: sheet.score,
    source: r.imported === true ? 'import' : r.source === 'riot' ? 'riot' : 'watched',
    provisional: !!(g && g.provisional === true),
    grade, line, rating, mistakes, strengths, missed,
    focusKey: typeof r.focusKey === 'string' && MISTAKE_KEYS.includes(r.focusKey) ? r.focusKey : null,
    rounds: sheet.rounds, deaths, clips,
  };
  return fitSummary(raw);
}

const size = (x) => Buffer.byteLength(JSON.stringify(x), 'utf8');
/** Cleaned, then under the size cap: where the kills fell first, then the clips' marks, then rounds from the end. */
function fitSummary(raw) {
  let s = cleanSummary(raw, { noSize: true });
  if (!s) return null;
  if (size(s) > COACH.SUMMARY_MAX_BYTES) s = { ...s, rounds: s.rounds.map((x) => { const y = { ...x }; delete y.killPlaces; return y; }) };
  if (size(s) > COACH.SUMMARY_MAX_BYTES) s = { ...s, clips: s.clips.map((c) => ({ ...c, marks: { death: c.marks.death, kills: [], cuts: [], anchor: c.marks.anchor } })) };
  while (size(s) > COACH.SUMMARY_MAX_BYTES && s.rounds.length) {
    const last = s.rounds[s.rounds.length - 1].n;
    s = { ...s, rounds: s.rounds.slice(0, -1), deaths: s.deaths.filter((d) => d.n !== last), clips: s.clips.filter((c) => c.round !== last) };
  }
  return size(s) > COACH.SUMMARY_MAX_BYTES ? null : s;
}

const str = (x, max) => (typeof x === 'string' && x.length >= 1 && x.length <= max ? x : null);
function cleanRoundList(xs) {
  const out = [...new Set((Array.isArray(xs) ? xs : []).filter((n) => int(n, 1, COACH.ROUNDS_MAX) !== null))].sort((a, b) => a - b);
  return out.slice(0, COACH.ROUNDS_MAX);
}
function cleanEntries(list, keys, withRounds) {
  const out = [];
  for (const e of Array.isArray(list) ? list.slice(0, 40) : []) {
    if (!isObj(e) || !keys.includes(e.key) || out.some((x) => x.key === e.key)) continue;
    const count = int(e.count, 1, 100);
    if (count === null) continue;
    out.push(withRounds ? { key: e.key, count, rounds: cleanRoundList(e.rounds) } : { key: e.key, count });
  }
  return out;
}
const SIDES = ['atk', 'def'];
function cleanRound(x) {
  if (!isObj(x) || int(x.n, 1, COACH.ROUNDS_MAX) === null) return null;
  const died = x.died === true;
  const kills = (Array.isArray(x.kills) ? x.kills : []).filter((k) => int(k, 0, 200) !== null).slice(0, 5);
  const row = {
    n: x.n, side: SIDES.includes(x.side) ? x.side : null, won: typeof x.won === 'boolean' ? x.won : null,
    died, kills, fk: x.fk === true,
  };
  if (died) {
    if (int(x.sec, 0, 200) !== null) row.sec = x.sec;
    const place = str(x.place, 40);
    if (place) row.place = place;
    const killer = duos.agentOf(x.killer);
    if (killer) row.killer = killer;
    const weapon = str(x.weapon, 32);
    if (weapon) row.weapon = weapon;
    row.fd = x.fd === true;
    if (typeof x.traded === 'boolean') row.traded = x.traded;
    if (isObj(x.alive) && int(x.alive.mates, 0, 4) !== null && int(x.alive.enemies, 0, 5) !== null) row.alive = { mates: x.alive.mates, enemies: x.alive.enemies };
    if (typeof x.cause === 'string' && duos.CAUSE_KEYS.includes(x.cause)) row.cause = x.cause;
  }
  if (isObj(x.clutch) && int(x.clutch.vs, 1, 5) !== null) row.clutch = { vs: x.clutch.vs, won: typeof x.clutch.won === 'boolean' ? x.clutch.won : null };
  if (isObj(x.plant) && ['A', 'B', 'C'].includes(x.plant.site)) row.plant = { site: x.plant.site, sec: int(x.plant.sec, 0, 200) };
  if (Array.isArray(x.killPlaces)) {
    const kp = x.killPlaces.map((p) => str(p, 40)).filter(Boolean).slice(0, 5);
    if (kp.length) row.killPlaces = kp;
  }
  return row;
}
const ms = (x) => int(x, 0, MS_MAX);
function cleanClip(c) {
  if (!isObj(c) || typeof c.name !== 'string' || !duos.CLIP_NAME.test(c.name)) return null;
  if (!['r', 'd', 'h'].includes(c.kind) || c.name[0] !== c.kind || int(c.round, 1, COACH.ROUNDS_MAX) === null) return null;
  const m = isObj(c.marks) ? c.marks : {};
  const a = isObj(m.anchor) && ms(m.anchor.clip) !== null && ms(m.anchor.round) !== null ? { clip: m.anchor.clip, round: m.anchor.round } : null;
  return {
    name: c.name, round: c.round, kind: c.kind,
    marks: {
      death: ms(m.death),
      kills: (Array.isArray(m.kills) ? m.kills : []).filter((k) => ms(k) !== null).slice(0, 10),
      cuts: (Array.isArray(m.cuts) ? m.cuts : []).filter((k) => isObj(k) && ms(k.at) !== null && ms(k.skipped) !== null).slice(0, 10).map((k) => ({ at: k.at, skipped: k.skipped })),
      anchor: a,
    },
  };
}

/**
 * A summary through the contract's whitelist, field by field (the server's
 * cleanSummary reads the same): what is not on the list goes, a number out of
 * range is null, and the whole is null when it is no summary (no rid, no
 * agent, no time) or over the size cap.
 */
function cleanSummary(x, opts) {
  if (!isObj(x) || x.v !== 1) return null;
  if (typeof x.rid !== 'string' || !RID_RE.test(x.rid)) return null;
  if (!Number.isInteger(x.at) || x.at <= 0 || x.at % MINUTE !== 0) return null;
  if (typeof x.day !== 'string' || !DAY_RE.test(x.day)) return null;
  const agent = duos.agentOf(x.agent);
  if (!agent) return null;
  const score = isObj(x.score) && int(x.score.us, 0, COACH.ROUNDS_MAX) !== null && int(x.score.them, 0, COACH.ROUNDS_MAX) !== null
    ? { us: x.score.us, them: x.score.them } : null;
  let grade = null;
  if (isObj(x.grade)) {
    const cats = {};
    for (const k of CATS) cats[k] = isObj(x.grade.cats) ? int(x.grade.cats[k], 0, 100) : null;
    grade = { score: int(x.grade.score, 0, 100), cats };
  }
  const l = isObj(x.line) ? x.line : null;
  const line = l && int(l.k, 0, 200) !== null && int(l.d, 0, 200) !== null && int(l.a, 0, 200) !== null
    ? { k: l.k, d: l.d, a: l.a, acs: int(l.acs, 0, 1500), adr: int(l.adr, 0, 1000), hs: int(l.hs, 0, 100) } : null;
  let rating = null;
  if (isObj(x.rating) && fin(x.rating.value) && x.rating.value >= 0 && x.rating.value <= 10) {
    const p = x.rating.place;
    const place = isObj(p) && int(p.of, 2, 10) !== null && int(p.n, 1, p.of) !== null ? { n: p.n, of: p.of } : null;
    rating = { value: Math.round(x.rating.value * 10) / 10, place };
  }
  const rounds = [];
  for (const r of Array.isArray(x.rounds) ? x.rounds.slice(0, COACH.ROUNDS_MAX * 2) : []) {
    const c = cleanRound(r);
    if (c && !rounds.some((y) => y.n === c.n)) rounds.push(c);
  }
  rounds.sort((a, b) => a.n - b.n);
  const deaths = [];
  for (const d of Array.isArray(x.deaths) ? x.deaths.slice(0, COACH.ROUNDS_MAX * 2) : []) {
    if (isObj(d) && int(d.n, 1, COACH.ROUNDS_MAX) !== null && !deaths.some((y) => y.n === d.n)) deaths.push({ n: d.n, replay: d.replay === true });
  }
  deaths.sort((a, b) => a.n - b.n);
  const clips = [];
  for (const c of Array.isArray(x.clips) ? x.clips.slice(0, CLIPS_MAX * 2) : []) {
    const k = cleanClip(c);
    if (k && !clips.some((y) => y.name === k.name) && clips.length < CLIPS_MAX) clips.push(k);
  }
  const out = {
    v: 1, rid: x.rid, day: x.day, at: x.at, agent,
    map: duos.mapOf(x.map), mode: duos.MODES.includes(x.mode) ? x.mode : null,
    result: RESULTS.includes(x.result) ? x.result : null, score,
    source: SOURCES.includes(x.source) ? x.source : 'watched', provisional: x.provisional === true,
    grade, line, rating,
    mistakes: cleanEntries(x.mistakes, BODY_KEYS, true),
    strengths: cleanEntries(x.strengths, STRENGTH_KEYS, false),
    missed: cleanEntries(x.missed, MISSED_KEYS, true),
    focusKey: typeof x.focusKey === 'string' && MISTAKE_KEYS.includes(x.focusKey) ? x.focusKey : null,
    rounds, deaths, clips,
  };
  if (!(opts && opts.noSize) && size(out) > COACH.SUMMARY_MAX_BYTES) return null;
  return out;
}

// ── The coach's words ──────────────────────────────────────────────────────

// Every dash but the hyphen inside a word: en, em, figure, the minus, the bars.
const DASHES = /[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]/g;
// A Riot ID's shape: a name, a hash, a tag of 2 to 5 letters or digits.
const RIOT_ID = /[^\s#,]{1,16}\s?#\s?[A-Za-z0-9]{2,5}\b/g;
// A word and a colon read as a label the prompts use ("SUMMARY:", "R12:", "Focus:").
const LABEL = /(^|[^A-Za-z0-9_])([A-Za-z][A-Za-z0-9_]{0,23})\s*:/g;

/** A coach's text made plain (see the head of the file). Never cut. */
function cleanWords(s) {
  if (typeof s !== 'string') return '';
  let t = s.replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' ');
  t = t.replace(DASHES, ', ').replace(/\s-{1,3}\s/g, ', ').replace(/;/g, ',');
  t = t.replace(RIOT_ID, 'a player');
  t = t.replace(LABEL, (m, pre, word) => `${pre}${word},`);
  t = t.replace(/\s+/g, ' ').replace(/\s+,/g, ',').replace(/,(\s*,)+/g, ',').trim();
  return t.replace(/^,\s*/, '').replace(/,$/, '').trim();
}
const chars = (s) => Array.from(s).length;

/** Focus notes as the coach wrote them: up to 3, each 1 to 200 characters, a key of MISTAKE_KEYS or none. */
function validFocus(list) {
  if (!Array.isArray(list) || list.length > COACH.FOCUS_MAX) return { ok: false, error: 'focus' };
  const value = [];
  for (const f of list) {
    if (!isObj(f)) return { ok: false, error: 'focus' };
    const text = cleanWords(f.text);
    if (!text || chars(text) > COACH.FOCUS_CHARS) return { ok: false, error: 'focus' };
    if (f.key != null && f.key !== '' && !MISTAKE_KEYS.includes(f.key)) return { ok: false, error: 'focus' };
    value.push({ text, key: f.key ? f.key : null });
  }
  return { ok: true, value };
}

/** A pin: a moment of the clip in ms and 1 to 280 characters of text. */
function validPin(p) {
  if (!isObj(p) || ms(p.ms) === null) return { ok: false, error: 'ms' };
  const text = cleanWords(p.text);
  if (!text || chars(text) > COACH.PIN_CHARS) return { ok: false, error: 'text' };
  return { ok: true, value: { ms: p.ms, text } };
}

/** The coach's label for a player: 1 to 32 characters. */
function validLabel(s) {
  const t = cleanWords(s);
  return t && chars(t) <= COACH.LABEL_CHARS ? { ok: true, value: t } : { ok: false, error: 'label' };
}

/** '<rid>:<round>' as { rid, round }, or null. */
function replayRefOf(s) {
  const m = typeof s === 'string' ? REPLAY_REF_RE.exec(s) : null;
  if (!m) return null;
  const round = Number(m[2]);
  return round >= 1 && round <= COACH.ROUNDS_MAX ? { rid: m[1], round } : null;
}

const KINDS = Object.freeze(['drill', 'trainer', 'replay']);
/** An assignment as a coach sends it, checked against the catalog (see the head of the file). */
function validAssignment(a, catalog) {
  if (!isObj(a) || !KINDS.includes(a.kind)) return { ok: false, error: 'kind' };
  const cat = isObj(catalog) ? catalog : {};
  const ref = typeof a.targetRef === 'string' ? a.targetRef : typeof a.target_ref === 'string' ? a.target_ref : null;
  const t = isObj(a.target) ? a.target : null;
  let target = null;
  if (a.kind === 'drill') {
    if (!ref || !(cat.drills || []).some((d) => d.id === ref)) return { ok: false, error: 'target-ref' };
    if (!t || Object.keys(t).length !== 1 || int(t.times, 1, COACH.TIMES_MAX) === null) return { ok: false, error: 'target' };
    target = { times: t.times };
  } else if (a.kind === 'trainer') {
    if (!ref || !(cat.scenarios || []).some((s) => s.id === ref)) return { ok: false, error: 'target-ref' };
    if (t && Object.keys(t).length === 1 && int(t.score, 1, COACH.SCORE_MAX) !== null) target = { score: t.score };
    else if (t && Object.keys(t).length === 1 && int(t.runs, 1, COACH.RUNS_MAX) !== null) target = { runs: t.runs };
    else return { ok: false, error: 'target' };
  } else {
    if (!replayRefOf(ref)) return { ok: false, error: 'target-ref' };
    if (Array.isArray(cat.replays) && !cat.replays.some((x) => (isObj(x) ? x.ref : x) === ref)) return { ok: false, error: 'target-ref' };
    if (!t || Object.keys(t).length !== 1 || int(t.wins, 1, COACH.WINS_MAX) === null) return { ok: false, error: 'target' };
    target = { wins: t.wins };
  }
  let note = null;
  if (a.note != null && a.note !== '') {
    note = cleanWords(a.note);
    if (chars(note) > COACH.NOTE_CHARS) return { ok: false, error: 'note' };
    if (!note) note = null;
  }
  return { ok: true, value: { kind: a.kind, targetRef: ref, target, note } };
}

// ── Assignments ────────────────────────────────────────────────────────────

/** The drills and scenarios a coach may assign: never calibration, never a replay (those come from shared matches). */
function catalogOf(drillLibrary, scenarios) {
  const P = require('./practice');
  const lib = P.normaliseLibrary(drillLibrary);
  const drills = lib ? lib.drills.map((d) => ({ id: d.id, title: d.title, minutes: d.minutes || null, cause: d.cause || null, group: d.group || null })) : [];
  const list = Array.isArray(scenarios) ? scenarios : isObj(scenarios) && Array.isArray(scenarios.scenarios) ? scenarios.scenarios : [];
  const LEVEL = { easy: 'easy', hard: 'hard' };
  const out = [];
  for (const s of list) {
    if (!isObj(s) || typeof s.id !== 'string' || !/^[a-z0-9-]{1,48}$/.test(s.id) || s.id === 'replay') continue;
    if (s.kind === 'calibration' || s.kind === 'replay' || out.some((x) => x.id === s.id)) continue;
    const title = typeof s.title === 'string' && s.title ? s.title : s.id;
    out.push({ id: s.id, title: LEVEL[s.level] ? `${title}, ${LEVEL[s.level]}` : title, kind: typeof s.kind === 'string' ? s.kind : null });
  }
  return { drills, scenarios: out };
}

/** The deaths of shared matches a coach may assign as Fight it again: newest match first. */
function replayChoices(summaries) {
  const out = [];
  const list = (Array.isArray(summaries) ? summaries : []).filter((s) => isObj(s) && typeof s.rid === 'string').sort((a, b) => (b.at || 0) - (a.at || 0));
  for (const s of list) {
    for (const d of Array.isArray(s.deaths) ? s.deaths : []) {
      if (!d || d.replay !== true) continue;
      out.push({ ref: `${s.rid}:${d.n}`, title: `${s.map || 'A match'}, round ${d.n}`, day: Display.matchDay(s.at) });
    }
  }
  return out;
}

const timeOf = (v) => (fin(v) ? v : typeof v === 'string' ? Date.parse(v) : NaN);
const refOf = (a) => (typeof a.target_ref === 'string' ? a.target_ref : typeof a.targetRef === 'string' ? a.targetRef : null);

/**
 * How far the player is with one assignment, from records made after it
 * (see the head of the file): numbers only, which is all that is sent.
 */
/** A day on this PC's clock, as practice.js dayKey counts its once a day. */
function localDay(at) {
  const d = new Date(at);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

function progressOf(assignment, practiceState, trainerState) {
  const a = isObj(assignment) ? assignment : null;
  if (!a || a.state === 'removed' || !KINDS.includes(a.kind)) return null;
  const since = timeOf(a.created_at != null ? a.created_at : a.createdAt);
  const after = (at) => fin(at) && (!Number.isFinite(since) || at > since);
  const ref = refOf(a);
  const t = isObj(a.target) ? a.target : {};
  const out = (value, doneAt) => ({ ref: a.ref || null, value, done: doneAt !== null, doneAt });
  if (a.kind === 'drill') {
    // Practice marks a drill once a day (practice.js mark), so each time is a
    // day, and a mark made earlier on the day the assignment was set counts:
    // the player cannot mark that drill again until tomorrow.
    const times = int(t.times, 1, COACH.TIMES_MAX) || 1;
    const sameDay = (at) => fin(at) && Number.isFinite(since) && localDay(at) === localDay(since);
    const log = (practiceState && Array.isArray(practiceState.log) ? practiceState.log : [])
      .filter((e) => isObj(e) && e.drill === ref && (after(e.at) || sameDay(e.at))).sort((x, y) => x.at - y.at);
    return out(log.length, log.length >= times ? log[times - 1].at : null);
  }
  const runs = (trainerState && Array.isArray(trainerState.runs) ? trainerState.runs : []).filter((r) => isObj(r) && after(r.at)).sort((x, y) => x.at - y.at);
  if (a.kind === 'trainer') {
    const mine = runs.filter((r) => r.scenario === ref);
    if (int(t.runs, 1, COACH.RUNS_MAX) !== null) return out(mine.length, mine.length >= t.runs ? mine[t.runs - 1].at : null);
    const goal = int(t.score, 1, COACH.SCORE_MAX) || Infinity;
    let best = 0;
    let doneAt = null;
    for (const r of mine) {
      const s = Number.isInteger(r.score) ? r.score : 0;
      if (s > best) best = s;
      if (doneAt === null && s >= goal) doneAt = r.at;
    }
    return out(best, doneAt);
  }
  const pick = `replay:${ref}`;
  const goal = int(t.wins, 1, COACH.WINS_MAX) || Infinity;
  let best = 0;
  let doneAt = null;
  for (const r of runs) {
    if (r.scenario !== 'replay' || r.pick !== pick || !Number.isInteger(r.wins)) continue;
    if (r.wins > best) best = r.wins;
    if (doneAt === null && r.wins >= goal) doneAt = r.at;
  }
  return out(best, doneAt);
}

/** One assignment as the page and Home draw it (see the head of the file). */
function assignmentView(a, progress, catalog) {
  if (!isObj(a) || !KINDS.includes(a.kind)) return null;
  const cat = isObj(catalog) ? catalog : {};
  const ref = refOf(a);
  const t = isObj(a.target) ? a.target : {};
  const p = isObj(progress) ? progress : null;
  const value = p ? p.value : (fin(a.value) ? a.value : 0);
  const done = p ? p.done === true : a.state === 'done';
  const note = typeof a.note === 'string' && a.note ? a.note : null;
  if (a.kind === 'drill') {
    const d = (cat.drills || []).find((x) => x.id === ref);
    const times = int(t.times, 1, COACH.TIMES_MAX) || 1;
    return {
      ref: a.ref || null, kind: 'drill', title: d ? d.title : 'A drill', note,
      // Once a day at most (practice.js), so said in days.
      target: times === 1 ? 'Mark it practiced once' : `Mark it practiced on ${times} days`,
      progress: done ? (times === 1 ? 'Marked practiced' : `Marked practiced on ${times} days`)
        : value > 0 ? `Marked practiced on ${value} of ${times} days` : 'Not marked practiced yet',
      done, open: { page: 'practice', id: ref }, openLabel: 'Open in Practice',
    };
  }
  if (a.kind === 'trainer') {
    const s = (cat.scenarios || []).find((x) => x.id === ref);
    const runs = int(t.runs, 1, COACH.RUNS_MAX);
    const goal = int(t.score, 1, COACH.SCORE_MAX);
    let line;
    if (runs !== null) line = value > 0 || done ? `Done ${Math.min(value, runs)} of ${runs}` : 'Not played yet';
    else line = done ? `Done, best ${fmt(value)}` : value > 0 ? `Best ${fmt(value)} of ${fmt(goal)}` : 'Not played yet';
    return {
      ref: a.ref || null, kind: 'trainer', title: s ? s.title : 'A Trainer scenario', note,
      target: runs !== null ? (runs === 1 ? 'Play it once' : `Play it ${runs} times`) : `Score ${fmt(goal)} or more`,
      progress: line, done, open: { page: 'trainer', id: ref }, openLabel: 'Open in the Trainer',
    };
  }
  const rr = replayRefOf(ref);
  const named = (cat.replays || []).find((x) => isObj(x) && x.ref === ref);
  const wins = int(t.wins, 1, COACH.WINS_MAX) || 1;
  return {
    ref: a.ref || null, kind: 'replay', title: named ? `Fight it again, ${named.title}` : rr ? `Fight it again, round ${rr.round}` : 'Fight it again', note,
    target: wins === 1 ? 'Win 1 fight in a run' : `Win ${wins} fights in a run`,
    progress: done ? `Done, ${plural(value, 'fight')} won` : value > 0 ? `Best ${value} of ${wins} wins` : 'Not fought yet',
    done, open: { page: 'trainer', id: `replay:${ref}` }, openLabel: 'Fight it again',
  };
}

// ── Progress ───────────────────────────────────────────────────────────────

const byTime = (list) => (Array.isArray(list) ? list : []).filter((s) => isObj(s) && fin(s.at)).slice().sort((a, b) => a.at - b.at);
const countIn = (s, key) => {
  const e = [...(s.mistakes || []), ...(s.missed || [])].find((x) => x && x.key === key);
  return e && Number.isInteger(e.count) ? e.count : 0;
};
const oneDp = (n) => Math.round(n * 10) / 10;
const avg = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

/**
 * One mistake's count per match, then and now: the older matches against the
 * newer (up to 5 each, the halves of what there is), so a rising count is a
 * habit getting worse (the patterns' rule). Two matches at least.
 */
function trendOf(summaries, key) {
  // Only matches Occlara watched: one graded from Riot's record alone has no
  // mistakes by design, and is never counted as a zero (patterns.js the same).
  const list = byTime(summaries).filter((s) => !(isObj(s) && s.source === 'riot'));
  const points = list.map((s) => ({ rid: s.rid, day: Display.matchDay(s.at), count: countIn(s, key) }));
  const title = titleOf(key) || 'This mistake';
  if (points.length < 2) return { key, title, points, then: null, now: null, way: null, line: 'Needs two shared matches to show a trend.' };
  const k = Math.min(5, Math.floor(points.length / 2));
  const then = oneDp(avg(points.slice(0, k).map((p) => p.count)));
  const now = oneDp(avg(points.slice(-k).map((p) => p.count)));
  const way = now > then ? 'worse' : now < then ? 'better' : 'same';
  const n = (x) => String(x);
  const line = way === 'same' ? `Steady at ${n(now)} a match` : `${way === 'better' ? 'Down' : 'Up'} from ${n(then)} to ${n(now)} a match`;
  return { key, title, points, then, now, way, line };
}

/** The coach's Progress view of one player (see the head of the file). */
function progressView(summaries, focus, assignments, opts) {
  const o = opts || {};
  const now = fin(o.now) ? o.now : Date.now();
  const all = byTime(summaries);
  const last = all.slice(-COACH.PROGRESS_MATCHES);
  const n = last.length;
  const points = last.map((s, i) => {
    const v = s.grade && Number.isInteger(s.grade.score) ? s.grade.score : null;
    return { rid: s.rid, day: Display.matchDay(s.at, now), value: v, x: n > 1 ? i / (n - 1) : 0.5, y: v === null ? null : v / 100,
      label: v === null ? `${Display.matchDay(s.at, now)}, no grade` : `${Display.matchDay(s.at, now)}, ${Display.gradeWords({ score: v })}` };
  });
  const cats = CATS.map((k) => {
    const vals = last.map((s) => (s.grade && s.grade.cats ? s.grade.cats[k] : null)).filter((v) => Number.isInteger(v));
    return { key: k, label: CAT_LABELS[k], value: vals.length ? String(Math.round(avg(vals))) : '' };
  });
  const trends = (Array.isArray(focus) ? focus : []).filter((f) => isObj(f) && typeof f.key === 'string' && MISTAKE_KEYS.includes(f.key))
    .map((f) => ({ ...trendOf(last, f.key), text: typeof f.text === 'string' ? f.text : '' }));
  const cutoff = now - COACH.DONE_DAYS * 86400000;
  const done = (Array.isArray(assignments) ? assignments : []).filter((a) => isObj(a) && a.state === 'done' && timeOf(a.done_at) >= cutoff)
    .sort((a, b) => timeOf(b.done_at) - timeOf(a.done_at))
    .map((a) => { const v = assignmentView(a, null, o.catalog); return { ref: a.ref || null, title: v ? v.title : 'An assignment', when: Display.matchDay(timeOf(a.done_at), now) }; });
  return {
    empty: all.length ? null : 'No shared match yet. Matches show here after the player plays them.',
    count: all.length ? `${plural(all.length, 'shared match', 'shared matches')}${all.length > n ? `, the last ${n} drawn` : ''}` : '',
    chart: { points },
    cats,
    trends,
    done,
    rows: all.slice().reverse().map((s) => matchRow(s, now)),
  };
}

// ── The views ──────────────────────────────────────────────────────────────

const RESULT_WORD = { W: 'Win', L: 'Loss', D: 'Draw' };
const SOURCE_WORD = { riot: "Graded from Riot's record", import: 'Imported recording' };
const ORD = (n) => (n % 100 >= 11 && n % 100 <= 13 ? `${n}th` : `${n}${['th', 'st', 'nd', 'rd'][n % 10] || 'th'}`);

/** One shared match as a row of the list. */
function matchRow(s, now) {
  if (!isObj(s)) return null;
  const at = fin(now) ? now : Date.now();
  const g = s.grade && Number.isInteger(s.grade.score) ? s.grade.score : null;
  const score = s.score ? `${s.score.us}-${s.score.them}` : null;
  const top = (s.mistakes || []).slice().sort((a, b) => b.count - a.count).slice(0, 3);
  return {
    rid: s.rid, day: Display.matchDay(s.at, at), when: Display.matchWhen(s.at, at),
    title: [s.map || 'A match', score].filter(Boolean).join(', '),
    agent: s.agent, mode: s.mode || null, result: RESULT_WORD[s.result] || null,
    grade: Display.grade(g), gradeLine: g === null ? (s.provisional ? 'Grade not in yet' : 'No grade') : Display.gradeWords({ score: g, provisional: s.provisional }),
    rating: s.rating ? Display.rating(s.rating.value) : '', ratingLine: s.rating ? Display.ratingWords(s.rating.value) : '',
    cats: CATS.map((k) => ({ key: k, label: CAT_LABELS[k], value: s.grade && s.grade.cats && Number.isInteger(s.grade.cats[k]) ? String(s.grade.cats[k]) : '' })),
    mistakes: top.map((m) => ({ key: m.key, title: titleOf(m.key) || m.key })),
    source: SOURCE_WORD[s.source] || null,
    provisional: s.provisional === true,
  };
}

const CLIP_WORDS = Object.freeze({
  r: 'Death', d: 'Flagged death', h: 'Highlight',
  stored: 'Ready to watch', wanted: 'Asked, waiting for the player\'s PC', notUp: 'Not uploaded yet',
  watch: 'Watch', want: 'Ask for this clip',
});
const STATUSES = ['stored', 'wanted', 'none'];

/**
 * A clip in words for the player's page, never its file name: "Round 4,
 * Flagged death" when the summary knows its round, else the kind alone.
 */
function clipTitle(name, summary) {
  const n = String(name || '');
  const k = /^([rdh])\d+-clip\.mkv$/.exec(n);
  const label = k ? CLIP_WORDS[k[1]] : 'Clip';
  const c = isObj(summary) && Array.isArray(summary.clips) ? summary.clips.find((x) => isObj(x) && x.name === n) : null;
  return c && Number.isInteger(c.round) && c.round > 0 ? `Round ${c.round}, ${label}` : label;
}

function clipView(c, pins) {
  const status = STATUSES.includes(c.status) ? c.status : 'none';
  let statusLine = null;
  let action = null;
  if (status === 'stored') { statusLine = CLIP_WORDS.stored; action = 'watch'; }
  else if (status === 'wanted') statusLine = CLIP_WORDS.wanted;
  else if (c.kind === 'd') statusLine = CLIP_WORDS.notUp;
  else action = 'want';
  return {
    name: c.name, kind: c.kind, kindLabel: CLIP_WORDS[c.kind] || 'Clip', status, statusLine,
    action, actionLabel: action ? CLIP_WORDS[action] : null,
    pins: pins.filter((p) => p.name === c.name).sort((a, b) => a.ms - b.ms)
      .map((p) => ({ ref: p.ref, ms: p.ms, at: duos.clockText(p.ms / 1000), text: p.text })),
  };
}

const roundsLine = (ns) => { const t = roundList(ns || []); return t ? t[0].toUpperCase() + t.slice(1) : ''; };

/** One shared match, whole, as the coach's page and the player's notes draw it. */
function matchView(s, opts) {
  if (!isObj(s)) return null;
  const o = opts || {};
  const row = matchRow(s, o.now);
  const pins = (Array.isArray(o.pins) ? o.pins : []).filter((p) => isObj(p) && (p.rid == null || p.rid === s.rid) && fin(p.ms) && typeof p.text === 'string');
  const clipsAll = Array.isArray(o.clips)
    ? o.clips.filter((c) => isObj(c) && typeof c.name === 'string' && duos.CLIP_NAME.test(c.name))
    : (s.clips || []).map((c) => ({ name: c.name, round: c.round, kind: c.kind, status: 'none' }));
  const deaths = new Map((s.deaths || []).map((d) => [d.n, d.replay === true]));
  const l = s.line;
  const stats = [];
  if (l && Number.isInteger(l.acs)) stats.push({ label: 'ACS', value: String(l.acs) });
  if (l && Number.isInteger(l.adr)) stats.push({ label: 'ADR', value: String(l.adr) });
  if (l && Number.isInteger(l.hs)) stats.push({ label: 'Headshots', value: `${l.hs}%` });
  const listOf = (list, which) => (list || []).map((m) => ({
    key: m.key, title: titleOf(m.key, which) || m.key,
    count: which === 'strengths' ? plural(m.count, 'time') : m.rounds && m.rounds.length ? plural(m.rounds.length, 'round') : plural(m.count, 'time'),
    ...(which === 'strengths' ? {} : { rounds: roundsLine(m.rounds), fix: fixOf(m.key, which) }),
  }));
  const rounds = (s.rounds || []).map((r) => {
    const side = duos.sideOf({ ...r, sec: Number.isInteger(r.sec) ? r.sec : null });
    return {
      n: r.n, side: r.side === 'atk' ? 'Attack' : r.side === 'def' ? 'Defence' : null,
      result: r.won === true ? 'Won' : r.won === false ? 'Lost' : null,
      line: side.line, killLine: side.killLine, chips: side.chips,
      cause: r.cause && CAUSES[r.cause] ? CAUSES[r.cause].one : null,
      killer: r.killer || null, weapon: r.weapon || null, place: r.place || null,
      replay: deaths.get(r.n) === true,
      clips: clipsAll.filter((c) => c.round === r.n).map((c) => clipView(c, pins)),
    };
  });
  return {
    ...row,
    line: l ? `${l.k} / ${l.d} / ${l.a}` : null,
    stats,
    place: s.rating && s.rating.place ? `${ORD(s.rating.place.n)} of ${s.rating.place.of}` : null,
    mistakes: listOf(s.mistakes, 'mistakes'),
    strengths: listOf(s.strengths, 'strengths'),
    missed: listOf(s.missed, 'missed'),
    focus: s.focusKey ? titleOf(s.focusKey) : null,
    rounds,
    namesNote: NAMES_NOTE,
  };
}

/** Home's "From your coach" card, or null with no link. */
function homeModel(link, progressByRef, catalog) {
  if (!isObj(link)) return null;
  const prog = (ref) => (progressByRef instanceof Map ? progressByRef.get(ref) : isObj(progressByRef) ? progressByRef[ref] : null) || null;
  const open = (Array.isArray(link.assignments) ? link.assignments : []).filter((a) => isObj(a) && a.state === 'open')
    .sort((a, b) => timeOf(b.created_at) - timeOf(a.created_at))
    .map((a) => assignmentView(a, prog(a.ref), catalog)).filter((v) => v && !v.done);
  const notes = (Array.isArray(link.focus) ? link.focus : []).filter((f) => isObj(f) && typeof f.text === 'string' && f.text);
  const newest = notes.some((f) => Number.isFinite(timeOf(f.at)))
    ? notes.slice().sort((a, b) => (timeOf(b.at) || 0) - (timeOf(a.at) || 0))[0] : notes[0];
  if (!open.length && !newest) return null;
  return {
    title: 'From your coach',
    coach: typeof link.coachName === 'string' && link.coachName ? link.coachName : 'Your coach',
    items: open.slice(0, 3),
    more: open.length > 3 ? `${open.length - 3} more on the Coaching page` : null,
    focusLine: newest ? newest.text : null,
  };
}

// ── The words ──────────────────────────────────────────────────────────────

const SAID = Object.freeze({
  offline: duos.SAID.offline,
  failed: duos.SAID.failed,
  busy: duos.SAID.busy,
  'signed-out': 'Sign in to your Occlara account to add a coach.',
  'not-live': 'Coaching is not open yet.',
  loading: 'Loading coaching',
  'no-coach': 'You have no coach yet. Paste the code your coach sent you to link them.',
  unlinked: 'You are no longer linked to your coach. What you shared with them was deleted.',
});
const LINK_BONUS = `The first time you link a coach you get ${COACH.BONUS_GAMES} games, once per account.`;
const SHARE = Object.freeze({
  matches: 'Share my matches',
  matchesHint: 'Your coach sees a summary of each Valorant match you play from now on: your grade, rounds, mistakes and numbers. Never your Riot ID or anyone\'s name.',
  backfill: `Share my last ${COACH.BACKFILL} matches`,
  clips: 'Share my clips',
  clipsHint: 'Deaths you flag upload after the match by themselves. Any other clip only when your coach asks for it. Clips are deleted after 30 days.',
  off: 'Turning a switch off deletes what it shared.',
});
const NAMES_NOTE = 'A clip is the player\'s own screen recording, so it shows the game as it was, names in the kill feed and scoreboard included. Everything else here is numbers, agents and places.';

/** A link answer as one line. */
function linkLine(reason, o = {}) {
  switch (reason) {
    case 'linked': return o.coachName ? `You are linked to ${o.coachName}.` : 'You are linked to your coach.';
    case 'bad-code': return 'That code does not work. It may be mistyped or expired.';
    case 'guesses': return 'Too many codes that did not work today. Try again tomorrow.';
    case 'has-coach': return 'You already have a coach. Unlink them first to add another.';
    case 'own-code': return 'That is your own code. Send it to your players.';
    case 'seats-full': return 'That coach has no room for another player right now.';
    case 'account-ended': return 'Your Occlara account is not active, so it cannot add a coach.';
    case 'sign-in-required': return 'Sign in to your Occlara account to add a coach. A licence key alone is not enough.';
    case 'not-live': case 'coaching-not-live': return SAID['not-live'];
    case 'offline': return SAID.offline;
    case 'busy': return SAID.busy;
    default: return SAID.failed;
  }
}

/** POST /link's bonus as one line, or null when there is nothing to say. */
function bonusLine(bonus) {
  if (!isObj(bonus)) return null;
  const games = int(bonus.games, 1, 100) || COACH.BONUS_GAMES;
  if (bonus.granted === true) return `You got ${games} games for linking your coach.`;
  if (bonus.reason === 'shared') return `The ${COACH.BONUS_GAMES} games for a first coach were already given on this PC.`;
  if (bonus.reason === 'given') return `This account already got its ${COACH.BONUS_GAMES} games for a first coach.`;
  return null;
}

module.exports = {
  COACH, MISTAKE_KEYS, STRENGTH_KEYS, MISSED_KEYS, CAUSE_KEYS, MISTAKE_TITLES, MISSED_TITLES, STRENGTH_TITLES, CATS, CAT_LABELS,
  RID_RE, REPLAY_REF_RE, KINDS,
  codeOf, codeShown, titleOf, fixOf, dayOf,
  summaryOf, cleanSummary, cleanWords, validFocus, validPin, validLabel, validAssignment, replayRefOf,
  catalogOf, replayChoices, progressOf, assignmentView, trendOf, progressView,
  matchRow, matchView, homeModel,
  SAID, LINK_BONUS, SHARE, NAMES_NOTE, CLIP_WORDS, clipTitle, linkLine, bonusLine,
};
