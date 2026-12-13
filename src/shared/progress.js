'use strict';

/**
 * PROGRESS (8.7): what one match did against the ones before it, counted.
 *
 * The review says how a match went. A player who comes back wants to know
 * whether they are getting better, and the answer is a count, never a model's
 * line: up or down on the last match and on the average, a best grade or a
 * first S or A, a run of B or better, a habit cleared for a few matches, and
 * whether last match's top mistake showed up again. One module counts it, so
 * the review, the library and Home say the same thing in the same words.
 *
 *   matchProgress(saved, id)
 *     { id, score, letter, provisional,
 *       vsLast:    { delta, score, letter, at, provisional } | null,
 *       vsAverage: { delta, average, matches, of, left, provisional } | null,
 *       best: { grade: { over, matches } | null,
 *               firstLetter: { letter, floor, over, matches } | null,
 *               categories: [{ key, label, score, previous, over, matches }] },
 *       run: { count, from: 70 } | null,   (one score, no letters: the run is
 *            "at 70 or better", never "at B or better", 9.1 item 16)
 *       cleared: [{ key, title, streak, before }],
 *       focus: { text, key, title, before, now, outcome, last } | null,
 *       lines: [{ kind, tone, text }] }
 *
 *   libraryProgress(saved)
 *     { marks: { [id]: [{ kind, text }] }, run, latest }
 *
 * A BEST NAMES ITS WINDOW. The library hands over the last LOOK_BACK reviews,
 * so a "best grade" is the best of those, never of all time, and every line
 * says how many matches it is over: "Best grade in your last 23 graded
 * matches." A best needs BEST_FLOOR graded matches before it, so the second
 * match a player ever records is not a record.
 *
 * A PROVISIONAL GRADE IS NO RECORD. One graded without Riot's record, or with
 * a category missing, can land ten points from the same match graded whole
 * (grade.js), so it never makes a best or a run, and a run stops at one. Its
 * delta on the last match is still given, and says it is provisional. Nor is
 * one that left rounds unjudged a best, the grade or that category (9.2.3,
 * grade.js unjudgedLine): after a teammate left, a match that gave back four
 * real leads was "Best Decisions in your last 4 matches: 92." and, 10 points
 * up for it, "Best grade in your last 4 graded matches." It can be in a run,
 * which says only the numbers shown.
 *
 * CLEARED AND THE FOCUS COUNT RECORDED MATCHES ONLY, by the stable keys
 * patterns.js counts (insights.countable): a match graded from Riot's record
 * alone has no list to count. An entry the coach's look judged and a `cause:`
 * key are skipped, because what they mean moves with the prompt variant
 * (patterns.js, "A CAUSE'S TREND IS ONE PROMPT'S"). So is a saved spot that is
 * an area, "Dying at Mid" (9.2.3, insights.areaSpot): no match counts one now,
 * so the next one without it was no better for it. Nor is the match that lists
 * one a match without a spot (couldCount).
 *
 * THE FOCUS IS CHECKED BY COUNT, NOT BY ITS WORDS. The model's FOCUS line is
 * free text and cannot be counted, so the check is on the previous recorded
 * review's top counted mistake: how many times then, how many now. Both
 * reviews must be Riot verified, so the two counts are of the same kind. Its
 * line names it as "last match's top mistake" and gives the two counts, never
 * that the focus was done.
 *
 * NO DASH IN ANY LINE, and a sign is a word ("Up 6", "Down 4"), so colour is
 * never the only signal and no line needs a minus. Every number in a line is
 * one of the fields beside it, which test:progress checks.
 *
 * League reviews get the grade parts (deltas, best, run). Their lists are not
 * counted here, so cleared is empty and focus null.
 *
 * Pure, no Electron and no DOM: main reads it (index.js getProgress, and
 * getPatterns' `progress`), the pages show its lines and do no arithmetic.
 */

const { WINDOW, MIN_MATCHES } = require('./patterns');
const { countable, repeatTitle, areaSpot, healthUnread } = require('./insights');
const { leadUnjudged } = require('./uneven');
const grade = require('./grade');
const { inSentence } = require('./display');

/** Graded matches a best needs before it. */
const BEST_FLOOR = 3;
/** The letters a run counts as B or better. A renderer never holds this table. */
const RUN_LETTERS = new Set(['S', 'A', 'B']);
const RUN_FLOOR = 'B';
/** The fewest matches in a row a run or a cleared habit needs. */
const STREAK_MIN = 2;
/** The letters a first is worth a line for, best first. */
const FIRSTS = ['S', 'A'];
const ORDER = ['S', 'A', 'B', 'C', 'D'];
/*
 * ONE SCORE, NO LETTERS (9.1, the owner's item 16): a letter is never shown.
 * A first S or A and a run of B or better are said by the number each band
 * starts at (grade.js letter()): "First 80 or better", "at 70 or better".
 */
const FLOOR = { S: 90, A: 80, B: 70, C: 60, D: 0 };
/** The most cleared habits one match lists. */
const MAX_CLEARED = 3;

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const plural = (n, one, many) => `${n} ${n === 1 ? one : (many || one + 's')}`;
/** A category as the card shows it: whole, and never above 100 (grade.js finish). */
const shown = (v) => (num(v) === null ? null : Math.max(0, Math.min(100, Math.round(v))));

function gradeOf(s) {
  const g = s && s.review && s.review.grade;
  const score = g ? num(g.score) : null;
  if (score === null) return null;
  // The band its SCORE falls in, never a letter the review saved (9.1, one
  // score, no letters): a first and a run are said by their numbers ("First
  // 80 or better", "at 70 or better"), so an 84 that kept an older B is an
  // 80 or better like any other 84, as it is coloured (grade-view.js gradeTone).
  const letter = grade.letter(score);
  return { id: s.id, at: num(s.at), score, letter, provisional: !!g.provisional,
    categories: Array.isArray(g.categories) ? g.categories : [] };
}

const isRecorded = (s) => !!(s && s.review && s.review.source !== 'riot');

/*
 * THE KEYS ONLY RIOT'S RECORD CAN COUNT. insights.js counts a first death and
 * an advantage given back on verified rounds only, and a trade is Riot's
 * (valorant-verify), so a recorded match the Riot link never reached holds
 * none of them whatever happened. Counted as a match "without" one, two such
 * matches said "2 recorded matches in a row without First to die". A cleared
 * streak stops at a match that could not count its key, as the focus needs
 * both reviews verified.
 */
const RIOT_KEYS = new Set(['first-death', 'lost-advantage', 'untraded', 'low-headshots']);
const riotReached = (review) => !!(review && (review.verified === true
  || (Array.isArray(review.rounds) && review.rounds.some((r) => r && r.verified === true))));
/*
 * A RECORDING TOO SHORT TO COUNT ANYTHING IS NO MATCH "WITHOUT" A MISTAKE
 * (9.1, the owner's Home): insights.js counts nothing under three rounds, and
 * two Haven recordings stopped after two rounds each, no grade and no list,
 * made Home say "5 recorded matches in a row without Dying in the first 30
 * seconds" over three real matches. A review whose rounds are fewer than
 * that could count no key, and a streak passes over it (clearedOf), as it
 * passes over a match graded from Riot's record alone. A review with no
 * rounds field at all says nothing either way and counts as before.
 */
const LIST_FLOOR = 3;
const listsCounted = (review) => !review || !Array.isArray(review.rounds)
  || review.rounds.filter((r) => r && typeof r === 'object').length >= LIST_FLOOR;
/*
 * A LEAD THE RECORD CANNOT COUNT IS NO MATCH "WITHOUT" GIVING ONE BACK (9.2.3,
 * the second review of the branch). In a round a side may have been short of
 * five in, a death that may have been with the team ahead is in no list
 * (uneven.js gaveBack null), so a match that holds one could not count an
 * advantage given back: after a match with 4, one that gave back four real
 * ones after a teammate left read "Gave back the advantage, last match's top
 * mistake: none this match, from 4.", and the next "2 recorded matches in a
 * row without gave back the advantage.", under a grade that says those rounds
 * were not judged. What it counted is a floor, so the focus compares neither.
 */
/*
 * NOR IS A MATCH THAT LISTS AN AREA AS ITS SPOT ONE WITHOUT A SPOT (9.2.3, the
 * reviewers of the branch). A list holds one 'same-spot' entry, so "Dying at
 * Mid" (insights.areaSpot) may stand where a real spot below it would: two such
 * matches, after a clear one and over three of "Dying at B Main", read "3
 * recorded matches in a row without dying at the same spot." It could not count
 * the key, as patterns.js comparable leaves it out of the trend: it ends a
 * streak, is in neither of Practice's windows and is compared by no focus.
 */
const couldCount = (review, key) => listsCounted(review) && (!RIOT_KEYS.has(key) || riotReached(review))
  && !(key === 'lost-advantage' && leadUnjudged(review))
  && !(key === 'same-spot' && countable(review).mistakes.some(areaSpot))
  // Fights on low health need the player's health read at two deaths at least
  // (insights.js healthUnread): no review saved before Dec 2026 has any.
  && !(key === 'low-health' && healthUnread(review));
const isValorant = (s) => !!(s && s.review && (s.review.kind === 'valorant' || s.game === 'valorant'));

/** The counted, unjudged mistakes of one review, by key: { key: { title, count } }. */
function counted(review) {
  const out = new Map();
  for (const e of countable(review).mistakes) {
    if (!e || typeof e.key !== 'string' || !e.key || e.judged || e.key.startsWith('cause:') || areaSpot(e)) continue;
    if (out.has(e.key)) continue;
    const count = num(e.count) !== null ? e.count : Array.isArray(e.rounds) ? e.rounds.length : null;
    out.set(e.key, { key: e.key, title: e.title || e.key, count });
  }
  return out;
}

function deltaLine(kind, delta, where, provisional) {
  const tail = provisional ? ' Provisional grade.' : '';
  if (delta > 0) return { kind, tone: 'good', text: `Up ${delta} on ${where}.${tail}` };
  if (delta < 0) return { kind, tone: 'bad', text: `Down ${-delta} on ${where}.${tail}` };
  return { kind, tone: 'even', text: `Level with ${where}.${tail}` };
}

/** Whether a category left rounds unjudged (grade.js unjudgedLine): its number is no record. */
const leftUnjudged = (c) => !!(c && Array.isArray(c.evidence) && c.evidence.some(grade.isUnjudged));

function bestOf(me, before) {
  const out = { grade: null, firstLetter: null, categories: [] };
  if (!me || me.provisional || before.length < BEST_FLOOR) return out;
  const over = before.length;
  const whole = !me.categories.some(leftUnjudged);
  if (whole && before.every((g) => me.score > g.score)) out.grade = { over, matches: over + 1 };
  // A first S, or a first A with neither an A nor an S before it in the window.
  if (whole && FIRSTS.includes(me.letter)
    && before.every((g) => ORDER.indexOf(g.letter) > ORDER.indexOf(me.letter))) {
    out.firstLetter = { letter: me.letter, floor: FLOOR[me.letter], over, matches: over + 1 };
  }
  for (const c of me.categories) {
    const score = shown(c && c.score);
    if (score === null || !c.key || leftUnjudged(c)) continue;
    const prior = before.map((g) => (g.categories.find((x) => x && x.key === c.key) || {}).score)
      .map(shown).filter((v) => v !== null);
    if (prior.length < BEST_FLOOR) continue;
    const previous = Math.max(...prior);
    if (score > previous) {
      out.categories.push({ key: c.key, label: c.label || c.key, score, previous, over: prior.length, matches: prior.length + 1 });
    }
  }
  return out;
}

/** B or better in a row, ending at this match; a provisional grade or a C ends it. */
function runOf(graded, at) {
  let count = 0;
  for (let i = at; i < graded.length; i++) {
    const g = graded[i];
    if (g.provisional || !RUN_LETTERS.has(g.letter)) break;
    count++;
  }
  // The run's floor as a number only: a letter here reached the Patterns key
  // as "3 in a row at B or better" (9.1, one score, no letters).
  return count >= STREAK_MIN ? { count, from: FLOOR[RUN_FLOOR] } : null;
}

/**
 * The habits this match is a streak without: a key seen in MIN_MATCHES or
 * more of the recorded matches older than the streak, and absent from every
 * one of the streak, which ends at this match. Over WINDOW recorded matches.
 */
function clearedOf(recorded, at) {
  // A recording that counted nothing clears nothing, and a streak passes over one (listsCounted).
  if (!recorded[at] || !listsCounted(recorded[at].review)) return [];
  const reviews = recorded.slice(at).map((s) => s.review).filter(listsCounted).slice(0, WINDOW);
  const span = reviews.map(counted);
  const keys = new Map();
  // A streak is without the KEY, so a key named from one match ("Reyna kept
  // winning", "Dying at B Main") goes by its general title, as a count across
  // matches does (insights.repeatTitle): the owner's library said "3 without
  // Reyna kept winning" of a key that had counted five different agents (9.1).
  const general = (key, title) => {
    try { return repeatTitle(key, 'mistakes', { title }, new Set(['a', 'b'])).title || title; } catch { return title; }
  };
  for (const m of span.slice(1)) for (const e of m.values()) if (!keys.has(e.key)) keys.set(e.key, general(e.key, e.title));
  const out = [];
  for (const [key, title] of keys) {
    // A match that could not have counted the key ends the streak (RIOT_KEYS).
    let streak = 0;
    while (streak < span.length && !span[streak].has(key) && couldCount(reviews[streak], key)) streak++;
    if (streak < STREAK_MIN) continue;
    const before = span.slice(streak).filter((m) => m.has(key)).length;
    if (before < MIN_MATCHES) continue;
    out.push({ key, title, streak, before });
  }
  return out.sort((a, b) => b.streak - a.streak || b.before - a.before).slice(0, MAX_CLEARED);
}

/** Last recorded match's top counted mistake, and how many times it came back. */
function focusOf(me, prev) {
  if (!me || !prev || !me.review.verified || !prev.review.verified) return null;
  // A recording too short to count a list has no "now" for the mistake (listsCounted).
  if (!listsCounted(me.review) || !listsCounted(prev.review)) return null;
  // Its top mistake as its page ranked it (review.js focusMistake): the one its
  // focusKey names where that was counted. A focusKey naming no counted
  // mistake (a retake, a judged cause) gives nothing, never another mistake
  // standing in for it: the page shows this under "Your last fix, checked".
  // With no focusKey (saved before it, or no fix), the first counted.
  const all = [...counted(prev.review).values()].filter((e) => num(e.count) !== null && e.count > 0);
  const fk = typeof prev.review.focusKey === 'string' && prev.review.focusKey ? prev.review.focusKey : null;
  const top = fk ? all.find((e) => e.key === fk) : all[0];
  if (!top) return null;
  // Neither count is whole where a match could not count the mistake (couldCount).
  if (!couldCount(me.review, top.key) || !couldCount(prev.review, top.key)) return null;
  const mine = counted(me.review).get(top.key);
  const now = mine && num(mine.count) !== null ? mine.count : 0;
  const before = top.count;
  const outcome = now === 0 ? 'gone' : now < before ? 'fewer' : now === before ? 'same' : 'more';
  const text = typeof prev.review.focus === 'string' && prev.review.focus.trim() ? prev.review.focus.trim() : null;
  return { text, key: top.key, title: top.title, before, now, outcome };
}

const FOCUS_TONE = { gone: 'good', fewer: 'good', same: 'even', more: 'bad' };

function linesOf(p) {
  const lines = [];
  const b = p.best;
  if (b.firstLetter) {
    lines.push({ kind: 'first', tone: 'good', text: `First ${b.firstLetter.floor} or better in your last ${b.firstLetter.matches} graded matches.` });
  } else if (b.grade) {
    lines.push({ kind: 'best', tone: 'good', text: `Best grade in your last ${b.grade.matches} graded matches.` });
  }
  if (p.run) lines.push({ kind: 'run', tone: 'good', text: `${p.run.count} matches in a row at ${p.run.from} or better.` });
  if (p.vsLast) lines.push(deltaLine('last', p.vsLast.delta, 'your last match', p.vsLast.provisional));
  if (p.vsAverage) {
    const a = p.vsAverage;
    const over = a.left
      ? `${a.matches} of your last ${a.of} graded matches, provisional grades left out`
      : `your last ${a.matches} graded matches`;
    lines.push(deltaLine('average', a.delta, `your average of ${a.average} over ${over}`, a.provisional));
  }
  for (const c of b.categories) {
    lines.push({ kind: 'category', tone: 'good', text: `Best ${c.label} in your last ${c.matches} matches: ${c.score}.` });
  }
  for (const c of p.cleared) {
    lines.push({ kind: 'cleared', tone: 'good', text: `${plural(c.streak, 'recorded match', 'recorded matches')} in a row without ${inSentence(c.title)}.` });
  }
  if (p.focus) {
    const f = p.focus;
    const was = f.last ? "last match's" : "last recorded match's";
    const how = {
      gone: `none this match, from ${f.before}`,
      fewer: `down to ${f.now} from ${f.before}`,
      same: `still ${f.now}, as before`,
      more: `up to ${f.now} from ${f.before}`,
    }[f.outcome];
    lines.push({ kind: 'focus', tone: FOCUS_TONE[f.outcome],
      text: `${f.title}, ${was} top mistake: ${how}.` });
  }
  return lines;
}

/**
 * @param saved  whole saved reviews ({ id, at, game, review }), newest first,
 *               as reviewStore.recent(game, LOOK_BACK) returns them
 * @param id     the review to read, one of them
 * @returns the progress above, or null when the id is not among them
 */
function matchProgress(saved, id) {
  const all = (Array.isArray(saved) ? saved : []).filter((s) => s && s.review);
  const at = all.findIndex((s) => s.id === id);
  if (at === -1) return null;
  const s = all[at];
  const me = gradeOf(s);
  const graded = all.map(gradeOf).filter(Boolean);
  const gAt = me ? graded.findIndex((g) => g.id === id) : -1;
  const before = gAt === -1 ? [] : graded.slice(gAt + 1);

  const out = {
    id, score: me ? me.score : null, letter: me ? me.letter : null, provisional: me ? me.provisional : false,
    vsLast: null, vsAverage: null, best: { grade: null, firstLetter: null, categories: [] },
    run: null, cleared: [], focus: null, lines: [],
  };
  if (me && before.length) {
    const last = before[0];
    out.vsLast = { delta: me.score - last.score, score: last.score, letter: last.letter, at: last.at,
      provisional: me.provisional || last.provisional };
  }
  const window = before.slice(0, WINDOW);
  if (me && window.length >= MIN_MATCHES) {
    // A provisional grade is left out of the average once MIN_MATCHES final
    // ones are in the window (breakdown.js gradeOf leaves it out too); below
    // that the average is of them all, and says it is provisional. A verified
    // 80 against two provisional 40s said "Up 40 on your average of 40" with
    // no mark.
    const finals = window.filter((g) => !g.provisional);
    const over = finals.length >= MIN_MATCHES ? finals : window;
    const average = Math.round(over.reduce((a, g) => a + g.score, 0) / over.length);
    out.vsAverage = { delta: me.score - average, average, matches: over.length, of: window.length,
      left: window.length - over.length, provisional: me.provisional || over.some((g) => g.provisional) };
  }
  out.best = bestOf(me, before);
  if (me && gAt !== -1) out.run = runOf(graded, gAt);

  if (isValorant(s) && isRecorded(s)) {
    const recorded = all.filter(isRecorded);
    const rAt = recorded.indexOf(s);
    out.cleared = clearedOf(recorded, rAt);
    // The recorded match before it that counted its lists: a recording stopped
    // after two rounds has no top mistake to follow (listsCounted).
    const prev = recorded.slice(rAt + 1).find((x) => listsCounted(x.review)) || null;
    out.focus = focusOf(s, prev);
    // "Last match's" only when it was the match just before; a match graded
    // from Riot's record alone in between makes it the last RECORDED one.
    if (out.focus) out.focus.last = all[at + 1] === prev;
  }
  out.lines = linesOf(out);
  return out;
}

/**
 * The library's badges: one row's best, first S or A, run and cleared habit,
 * a run and a streak marked on the newest match of it only. `run` is the
 * newest match's, `latest` its first line.
 *
 * @param saved  the same list matchProgress reads, newest first
 * @returns {{ marks: Object<string, Array<{kind, text}>>, run: object|null, latest: object|null }}
 */
function libraryProgress(saved) {
  const all = (Array.isArray(saved) ? saved : []).filter((s) => s && s.review && s.id);
  const each = all.map((s) => matchProgress(all, s.id));
  const marks = {};
  // The next newer match a run or a streak could go on in: graded for a run,
  // recorded for a streak.
  const newerOf = (i, keep) => { for (let j = i - 1; j >= 0; j--) if (keep(j)) return each[j]; return null; };
  each.forEach((p, i) => {
    const out = [];
    if (p.best.firstLetter) out.push({ kind: 'first', text: `First ${p.best.firstLetter.floor}+` });
    else if (p.best.grade) out.push({ kind: 'best', text: `Best in ${p.best.grade.matches}` });
    const nextGraded = newerOf(i, (j) => each[j].score !== null);
    if (p.run && !(nextGraded && nextGraded.run && nextGraded.run.count === p.run.count + 1)) {
      out.push({ kind: 'run', text: `${p.run.count} in a row` });
    }
    const nextRecorded = newerOf(i, (j) => isRecorded(all[j]));
    const c = p.cleared.find((x) => !(nextRecorded && nextRecorded.cleared.some((y) => y.key === x.key && y.streak === x.streak + 1)));
    if (c) out.push({ kind: 'cleared', text: `${c.streak} without ${inSentence(c.title)}` });
    if (out.length) marks[p.id] = out;
  });
  const newest = each[0] || null;
  return { marks, run: newest ? newest.run : null, latest: newest && newest.lines[0] ? newest.lines[0] : null };
}

// couldCount is read by practice.js too (the Practice page's "Is it working?"),
// so a match that could not count a Riot only key is never counted as clean there.
module.exports = { matchProgress, libraryProgress, couldCount, RUN_LETTERS, BEST_FLOOR, STREAK_MIN, FLOOR };
