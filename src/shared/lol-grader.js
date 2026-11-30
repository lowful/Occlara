'use strict';

/**
 * Grade a finished League game against the twelve skills.
 *
 * IN src/shared/ AND NOT IN server/, for the same reason lol-champions.js is:
 * only server/ deploys to Railway and check:server enforces that it never
 * reaches outside itself. Nothing on the backend grades a match. This runs in
 * the main process on data the client already has, which is also why it works
 * with no network.
 *
 * WHAT IT REFUSES TO DO. Every number here is compared against the player's own
 * recent baseline first, and a band target is only ever a stretch on top of
 * that. See lol-targets.js: most of these metrics have no defensible outside
 * benchmark, and inventing one would be worse than having none, because a
 * player will chase whatever number you put on the screen.
 *
 * THE SCHEMA IS NOT VERIFIED. The Live Client Data API on 127.0.0.1:2999 was
 * not reachable while this was written (no client running), so the exact field
 * names for this patch are unconfirmed. Everything is read through num() and
 * arr(), which tolerate absence. A missing field must produce "not measured",
 * never a zero that grades as a failure. Check the real schema at
 * /swagger/v3/openapi.json on a running client before trusting any of this.
 */

const lessons = require('./lol-lessons');
const targets = require('./lol-targets');
const names = require('./lol-names');
const Display = require('./display');

/** Seconds either side of an ally death that count as the same fight. */
const FIGHT_WINDOW_S = 20;

// Defensive readers. A field that is absent is UNKNOWN, not zero. Grading a
// missing number as a failure is the specific way this kind of code lies.
const num = (v) => (typeof v === 'number' && isFinite(v) ? v : null);
const arr = (v) => (Array.isArray(v) ? v : []);
const str = (v) => (typeof v === 'string' ? v : '');
/**
 * Event entries, with anything that is not an object dropped.
 *
 * arr() guards the LIST and num()/str() guard the FIELDS, and between those two
 * sat a gap: a null entry in the array reached a property read and threw. The
 * schema is unverified against this patch, so a malformed entry is exactly the
 * thing to expect, and a grader that throws on one bad event loses the whole
 * game's grading rather than one line of it.
 */
const evts = (v) => arr(v).filter((e) => e && typeof e === 'object');

/**
 * METRIC 11, and the reason it was built first.
 *
 * ChampionKill events carry a timestamp, a victim and a killer, and that alone
 * separates the two ways games are actually lost at these ranks:
 *
 *   joinedLost   died within 20s AFTER an ally died. Walked into a fight that
 *                was already down a body.
 *   caughtAlone  died with no ally death anywhere near it. Nobody was fighting.
 *
 * Neither needs a model, a position, or anything but timestamps. Everything
 * else in this file is easier than this one and less useful.
 *
 * A victim is named as the event list names a player, by the game name alone,
 * and is matched with the tag and without it (lol-names.js sides), never by
 * another player's name: `enemies` lets a name one of them shares be no one's.
 *
 * WHAT CANNOT BE TOLD APART IS NOT COUNTED (9.2.3). A name players on
 * different sides share is no one's, and may still be the player's or an
 * ally's (sides `could`). A death that may be the player's leaves the
 * player's deaths unknown, so every count of them is null, not a measured 0
 * (an enemy who shares the player's game name made all five deaths of a game
 * no one's: "0 into a fight already lost, 0 alone"). A death that may be an
 * ally's, in the window of one of the player's, leaves that one neither a
 * lost fight joined nor caught alone for sure, so the split is null, and it is
 * never marked as caught alone. BOTH COUNTS OR NEITHER: with one of the two
 * known, "They are not split into fights here." stood over the mistake "2 of
 * your 3 deaths came after an ally had already died there."
 *
 * NOR IS A LIST THAT WAS NOT READ (lol-names.js killsOf): with names nobody
 * in the game has and a scoreboard (`deaths`) that counts more deaths than
 * the list has of the player's, nothing is counted off it, and a name nobody
 * has beside one of the player's deaths may be an ally's. `why` says which,
 * for the review's words (lol-review.js deathStory): 'unread' a name that
 * could not be matched, 'shared' a game name several players have.
 */
function analyseDeaths(events, me, allies, enemies, deaths, others) {
  const read = names.killsOf(events, me, allies, enemies, deaths, others);
  const unknown = (why) => ({ deaths: null, joinedLost: null, caughtAlone: null, marks: [], why });
  if (read.unread) return unknown('unread');
  if (read.kills.some((k) => k.maybeMe)) return unknown('shared');

  const kills = read.kills.filter((k) => k.t !== null).sort((a, b) => a.t - b.t);
  const myDeaths = kills.filter((k) => k.victim === 'me');
  const allyDeaths = kills.filter((k) => k.victim === 'ally');
  const maybeAlly = kills.filter((k) => k.maybeAlly);
  const before = (list, d) => list.some((a) => a.t <= d.t && d.t - a.t <= FIGHT_WINDOW_S);
  const after = (list, d) => list.some((a) => a.t > d.t && a.t - d.t <= FIGHT_WINDOW_S);

  let joinedLost = 0;
  let caughtAlone = 0;
  let unsure = false;
  const marks = [];

  for (const d of myDeaths) {
    // An ally who died BEFORE me, inside the window: the fight was already
    // going badly when I arrived. An ally dying after me is not evidence of
    // anything, since I may have been the one who started it.
    const priorAlly = before(allyDeaths, d);
    const nearAlly = priorAlly || after(allyDeaths, d);

    if (priorAlly) joinedLost += 1;
    else if (before(maybeAlly, d)) unsure = true;
    if (!nearAlly) {
      if (before(maybeAlly, d) || after(maybeAlly, d)) { unsure = true; continue; }
      caughtAlone += 1;
      // Skill 4 anchors here: no ally died near this, so nobody was fighting
      // and the minimap would have shown it.
      marks.push({ skill: 'f-map', at: d.t, why: 'No ally died near this, so nobody was fighting.' });
    }
  }

  // Why the split is unknown: a name nobody in the game has near one of the
  // player's deaths, else a game name an ally shares with an enemy.
  const near = (k) => myDeaths.some((d) => Math.abs(d.t - k.t) <= FIGHT_WINDOW_S);
  const why = !unsure ? null : maybeAlly.some((k) => k.stranger && near(k)) ? 'unread' : 'shared';
  return {
    deaths: myDeaths.length,
    joinedLost: unsure ? null : joinedLost,
    caughtAlone: unsure ? null : caughtAlone,
    marks,
    ...(why ? { why } : {}),
  };
}

/**
 * Turret takedowns the player was credited on, the killer or an assister by
 * its game name too (analyseDeaths), or null when one may be the player's but
 * cannot be told apart (a game name shared across the sides).
 */
function turretsHelped(events, me, allies, enemies) {
  const who = names.sides(me, allies, enemies);
  let n = 0;
  let unknown = false;
  for (const e of evts(events)) {
    if (str(e.EventName) !== 'TurretKilled') continue;
    const credited = [e.KillerName, ...arr(e.Assisters)];
    if (credited.some((a) => who(a) === 'me')) n += 1;
    else if (credited.some((a) => who.could(a, 'me'))) unknown = true;
  }
  return unknown ? null : n;
}

/**
 * Alive into the objective spawns, as a proxy for having set them up.
 *
 * Being dead when a dragon or baron lands is the clearest evidence available
 * that the ninety seconds before it went somewhere else. It is a proxy and the
 * class on the skill says so.
 *
 * `maybeTimes` are deaths that may be the player's and cannot be told apart
 * (analyseDeaths): one in the ninety seconds before a spawn otherwise set up
 * leaves it unknown, and the whole count is null, not measured.
 */
function objectiveSetup(events, me, deathTimes, maybeTimes) {
  const spawns = evts(events).filter((e) => {
    const n = str(e.EventName);
    return n === 'DragonKill' || n === 'BaronKill' || n === 'HeraldKill';
  }).map((e) => num(e.EventTime)).filter((t) => t !== null);

  if (!spawns.length) return null;   // nothing happened, so nothing to grade

  const into = (times, t) => arr(times).some((d) => d <= t && t - d <= 90);
  let ready = 0;
  for (const t of spawns) {
    if (into(deathTimes, t)) continue;
    if (into(maybeTimes, t)) return null;
    ready += 1;
  }
  return { of: spawns.length, ready };
}

/*
 * THE GAMES KEPT BEFORE 9.2.3 ARE NO BASELINE AT ALL. Until then an event's
 * name never matched the player's (lol-names.js sides), so a game in the
 * history from before kept a 0 for every number counted off the event list:
 * deaths by 15, deaths in lost fights, turrets helped, and every objective as
 * set up. Nor are its scoreboard numbers sound: each poll of the end screen
 * kept the game again (lol-recorder.js, the end screen), its CS at 10 the
 * final CS, a recording started late kept the CS of whenever it began as CS
 * at 10, and a copy's vision only repeats its game's. Old history of two
 * games at 70 and their eight end screen copies at 205 and 210 put the CS
 * at 10 baseline at 180, and nine games back in a row at 72 all failed it.
 * So a game kept since carries `names: NAMES_MATCHED` (index.js
 * finishLolGameNow), and one without it is no baseline for anything: the
 * history a baseline, a review's count and Learn are drawn from leaves it out
 * (trusted), and a player coming back is learnt again from three new games.
 */
const NAMES_MATCHED = 1;

/** The games of a history a baseline may be drawn from: those kept since 9.2.3 (NAMES_MATCHED), in order. */
function trusted(history) {
  return arr(history).filter((h) => h && typeof h === 'object' && num(h.names) !== null && h.names >= NAMES_MATCHED);
}

/*
 * ONE MODE AT A TIME (9.2.3). The recorder keeps the API's gameMode: the Rift
 * is 'CLASSIC', and ARAM, Arena ('CHERRY'), Swiftplay and URF are other maps
 * or other clocks. A baseline over all of them averaged a Rift game's CS at
 * 10 with an Arena game's 0 and a warm up's, so a Rift game passed against a
 * number about nothing (the breakdown's own rule, breakdown.js lolMode). So
 * a game is judged against the games of its own mode, a mode not recorded is
 * the Rift, and what a mode has none of is not measured in it: ARAM has no
 * wards to place, and Arena no minions, wards or turrets.
 *
 * BY THE MAP AS WELL AS THE MODE. ARAM is one mode id of several on the
 * Howling Abyss (Map12: Legend of the Poro King, the augment ARAM), and one
 * the list does not name was graded Vision 40 on a ward score of 0 all the
 * same. No wards can be placed on that map, so every mode on it has none, and
 * Arena's own map (Map30) is Arena whatever the mode's id. The map comes as
 * the recorder keeps it ('Map12') or by its name (display.js lolMap).
 */
const modeOf = (v) => str(v).trim().toUpperCase() || 'CLASSIC';
const onMap = (map, n) => Display.lolMap(str(map)) === Display.LOL_MAPS[n];
/** Arena ('CHERRY', or on its map): no minions, wards, turrets or objectives. */
const isArena = (mode, map) => modeOf(mode) === 'CHERRY' || onMap(map, 30);
/** No wards to place: ARAM, any mode on the Howling Abyss, and Arena. */
const noWards = (mode, map) => isArena(mode, map) || modeOf(mode) === 'ARAM' || onMap(map, 12);
const ARENA_NONE = ['csAt10', 'visionPerMin', 'turretsHelped', 'objectiveSetup'];
/** The metrics a game of this mode on this map has none of, so never a 0 that grades. */
function unmeasuredIn(mode, map) {
  if (isArena(mode, map)) return ARENA_NONE;
  return noWards(mode, map) ? ['visionPerMin'] : [];
}

/** The games a baseline of this mode is drawn from: its own, kept since 9.2.3 (trusted), the last BASELINE_GAMES of them. */
function historyOf(history, mode) {
  const m = modeOf(mode);
  return trusted(history).filter((h) => modeOf(h.mode) === m).slice(-targets.BASELINE_GAMES);
}

/*
 * THE HISTORY KEPT (index.js finishLolGameNow): the last BASELINE_GAMES of
 * each mode, so a mode played less keeps its own baseline beside one played
 * more, and HISTORY_MAX in all, the oldest going first, so the list inside
 * the config file stays small. With three modes or fewer each keeps its last
 * ten. With more, the thirty newest are kept, ten a mode at most: modes played
 * in turn keep seven or eight each, and one not among them has none left. A
 * game kept before 9.2.3 (no NAMES_MATCHED) still takes room until newer ones
 * push it out, the oldest first, and is read by nothing (trusted).
 */
const HISTORY_MAX = targets.BASELINE_GAMES * 3;
function keepHistory(history, entry) {
  const all = [...arr(history), entry].filter((h) => h && typeof h === 'object');
  const per = new Map();
  const kept = [];
  for (let i = all.length - 1; i >= 0 && kept.length < HISTORY_MAX; i--) {
    const m = modeOf(all[i].mode);
    const n = per.get(m) || 0;
    if (n >= targets.BASELINE_GAMES) continue;
    per.set(m, n + 1);
    kept.push(all[i]);
  }
  return kept.reverse();
}

/**
 * Mean of the last games of the mode for one metric, or null when there is
 * not enough.
 *
 * Null is not a failure. It routes the caller to "still learning you", which is
 * an honest thing to show and a delta computed from two games is not.
 */
function baseline(metricId, history, mode) {
  const vals = historyOf(history, mode)
    .map((h) => num((h.measured || {})[metricId]))
    .filter((v) => v !== null);
  if (vals.length < targets.MIN_BASELINE_GAMES) return null;
  return Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 100) / 100;
}

/**
 * The outside numbers a metric has in a game of this mode: the band's target,
 * and the stretch where nothing sourced exists. BOTH ARE THE RIFT'S
 * (lol-targets.js: CS at 10 and deaths before 15:00 on Summoner's Rift), so a
 * game of another mode has neither, and is judged and shown against its own
 * games alone: the Rift's 65 CS at 10 stood beside an ARAM average of 20, as
 * a sourced number (9.2.3).
 */
function targetsIn(metricId, bandN, role, mode) {
  const rift = modeOf(mode) === 'CLASSIC';
  return {
    target: rift ? targets.bandTarget(metricId, bandN, role) : null,
    stretch: rift ? targets.stretchTarget(metricId, bandN) : null,
    sourced: rift && !!(targets.targetFor(metricId) || {}).sourced,
  };
}

/**
 * Pass or fail one skill.
 *
 * Order matters and is the point of the whole file: the personal baseline is
 * the judgement, and a sourced band target is only ever consulted as a stretch
 * on top of it, in a game of the Rift alone (targetsIn).
 */
function judge(skill, value, bandN, role, history, mode) {
  const m = lessons.metric(skill.metric);
  const lowerIsBetter = !!(m && m.better === 'lower');
  const base = baseline(skill.metric, history, mode);

  const out = {
    skill: skill.id,
    metric: skill.metric,
    measured: value,
    baseline: base,
    ...targetsIn(skill.metric, bandN, role, mode),
  };

  if (base === null) { out.verdict = 'learning'; return out; }

  out.delta = Math.round((value - base) * 100) / 100;
  out.verdict = (lowerIsBetter ? value <= base : value >= base) ? 'pass' : 'fail';
  return out;
}

/**
 * Grade one finished game, against the games of its own mode.
 *
 * @param {object} game   { me, allies, enemies, others, role, band, mode, map, stats, final, events }
 * @param {object[]} history previous per-game records, newest last
 * @returns { results, fights, marks, measured, unread }: `unread`, the event
 *          list's names were not this game's players' (lol-names.js killsOf),
 *          so nothing counted off it is measured
 */
function gradeGame(game, history) {
  const g = game || {};
  const stats = g.stats || {};
  const events = arr(g.events);
  const role = str(g.role);
  const bandN = num(g.band) || targets.DEFAULT_BAND;

  // The player's deaths by the game's clock, and the ones that may be theirs
  // but cannot be told apart (lol-names.js killsOf), so the objective setup
  // they could change is not measured rather than counted as set up. A list
  // whose names were not read counts nothing: every 0 off it would be a name
  // that matched no one.
  const deaths = num((g.final || {}).deaths);
  const read = names.killsOf(events, g.me, g.allies, g.enemies, deaths, g.others);
  const timesOf = (list) => list.map((k) => k.t).filter((t) => t !== null);
  const deathTimes = timesOf(read.kills.filter((k) => k.victim === 'me'));
  const maybeTimes = timesOf(read.kills.filter((k) => k.maybeMe));

  const fights = analyseDeaths(events, g.me, g.allies, g.enemies, deaths, g.others);
  const minutes = (num(stats.gameTimeSec) || 0) / 60;
  const obj = read.unread ? null : objectiveSetup(events, g.me, deathTimes, maybeTimes);

  const measured = {
    csAt10:             num(stats.csAt10),
    deathsBy15:         read.unread ? null : num(stats.deathsBy15),
    visionPerMin:       minutes > 0 && num(stats.wardScore) !== null
      ? Math.round((stats.wardScore / minutes) * 100) / 100 : null,
    turretsHelped:      read.unread ? null : turretsHelped(events, g.me, g.allies, g.enemies),
    deathsAhead:        num(stats.deathsAhead),
    goldHeld:           num(stats.goldHeldSec),
    objectiveSetup:     obj ? obj.ready : null,
    deathsInLostFights: fights.joinedLost,
  };
  // What the mode, or its map, has none of is not measured in it
  // (unmeasuredIn), never a 0 that grades, and never a "Vision 0 against your
  // average of 0" strength.
  for (const k of unmeasuredIn(g.mode, g.map)) measured[k] = null;

  const results = [];
  for (const skill of lessons.forRole(role)) {
    if (skill.klass === 'replay' || !skill.metric) continue;
    const value = measured[skill.metric];
    if (value === null || value === undefined) {
      // NOT MEASURED is a real outcome and says so. It is never a fail.
      results.push({ skill: skill.id, metric: skill.metric, measured: null, verdict: 'unmeasured' });
      continue;
    }
    results.push(judge(skill, value, bandN, role, history, g.mode));
  }

  return {
    results,
    fights: { deaths: fights.deaths, joinedLost: fights.joinedLost, caughtAlone: fights.caughtAlone, ...(fights.why ? { why: fights.why } : {}) },
    marks: fights.marks,
    measured,
    unread: read.unread,
  };
}

/**
 * Which skill to assign next: the one the player is worst at relative to their
 * own baseline.
 *
 * The coach chooses, and that is not UI taste. Given twelve free choices players
 * pick the interesting ones and skip warding, which is the one that would have
 * moved them two divisions.
 *
 * ONLY A SKILL THE GAME MEASURED (9.2.3). With nothing failed and nothing
 * still being learnt it is the first that was measured, and none when none
 * was. It was the first of the list whatever its verdict, which is CS: an
 * Arena game whose measured skills all passed was told "Gold comes from
 * minions, not kills", in a mode with no minions.
 */
function recommend(results) {
  const list = arr(results);
  const graded = list.filter((r) => r.verdict === 'fail' && typeof r.delta === 'number');
  if (!graded.length) {
    const pick = list.find((r) => r.verdict === 'learning') || list.find((r) => r.verdict !== 'unmeasured');
    return (pick && pick.skill) || null;
  }
  // Worst RELATIVE miss, so a metric counted in deaths cannot outrank one
  // counted in CS purely because its numbers are bigger.
  const score = (r) => {
    const m = lessons.metric(r.metric);
    const dir = (m && m.better === 'lower') ? 1 : -1;
    const denom = Math.abs(r.baseline) || 1;
    return (r.delta * dir) / denom;
  };
  return graded.slice().sort((a, b) => score(b) - score(a))[0].skill;
}

module.exports = {
  FIGHT_WINDOW_S, NAMES_MATCHED, HISTORY_MAX, gradeGame, analyseDeaths, turretsHelped, objectiveSetup,
  baseline, judge, targetsIn, recommend, modeOf, isArena, noWards, unmeasuredIn, trusted, historyOf, keepHistory,
};
