'use strict';

/**
 * The grade: 0 to 100, a letter, and four categories, each with the facts it
 * came from.
 *
 * WHY EVERY CATEGORY CARRIES ITS EVIDENCE. A bare number invites exactly one
 * response, "that's wrong", and nothing to check it against. Each category
 * here says what it counted, so a player who disagrees can see which fact they
 * disagree with, and a player who agrees knows what to change.
 *
 * WHY IT IS ARITHMETIC. Same reason as every review in this app: the model
 * never writes a number the player is judged by. The one model judgement that
 * reaches a grade is the death cause label from death-forensics, and it moves
 * only the Decisions category, never more than its weight.
 *
 * A CATEGORY WITH NOTHING TO MEASURE IS LEFT OUT, not scored as zero or as
 * average. The overall is the weighted mean of the categories that spoke, and
 * the grade says `provisional` when Riot's record was not linked or a category
 * is missing, because the same match graded from the screen alone and from
 * Riot's record can land ten points apart.
 *
 * THE LESSON FROM grade-blend.js SURVIVES: a real scoreboard outranks a count
 * of mistakes. A 31 kill match MVP graded from their deaths alone read as a
 * struggling player. Impact carries the most weight for that reason.
 *
 * Every curve below is a set of anchor points, interpolated, so each can be
 * read as a table: "0.75 deaths a round is 64". They were set against real
 * matches in scripts/fixtures and are asserted in npm run test:grade.
 *
 * Pure, no Electron.
 */

const { gaveBack } = require('./uneven');
const { isAvoidable } = require('./death-causes');
const { satOut, satOutNote } = require('./sat-out');
// What a League mode, or the map it is played on, has none of.
const lolGrader = require('./lol-grader');

// "1 deaths", "traded a teammate 1 times" and "of the 1 deaths" all reached the
// evidence lines, which are the sentences a player checks the grade against.
const plural = (n, one, many) => `${n} ${n === 1 ? one : (many || one + 's')}`;
const times = (n) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`);

const clamp = (v, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, v));
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const round1 = (v) => Math.round(v * 10) / 10;

/** Piecewise linear over [[x, y], ...], flat beyond the ends. */
function curve(x, pts) {
  if (x <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    if (x <= x1) {
      const [x0, y0] = pts[i - 1];
      return y0 + ((x - x0) / (x1 - x0)) * (y1 - y0);
    }
  }
  return pts[pts.length - 1][1];
}

/** S 90+, A 80+, B 70+, C 60+, D below. */
function letter(score) {
  if (score === null || score === undefined) return null;
  return score >= 90 ? 'S' : score >= 80 ? 'A' : score >= 70 ? 'B' : score >= 60 ? 'C' : 'D';
}

/** The weighted mean of the categories that have a score. */
function combine(categories) {
  const scored = categories.filter((c) => c.score !== null);
  if (!scored.length) return null;
  const w = scored.reduce((a, c) => a + c.weight, 0);
  // Each category as the card SHOWS it, capped at 100. Averaging the raw ones
  // let an Impact of 109 lift the overall above what the four numbers under it
  // could make, so a player checking the grade against them could not.
  return Math.round(scored.reduce((a, c) => a + clamp(c.score) * c.weight, 0) / w);
}

/**
 * ONE CATEGORY IS NOT A GRADE. The screen alone can count deaths and nothing
 * else, and a match graded on deaths alone put a 13 to 11 win at 45. So an
 * overall needs at least two categories carrying half the weight between them,
 * and below that the categories that did speak are shown without a letter.
 */
const MIN_CATEGORIES = 2;
const MIN_WEIGHT_SHARE = 0.5;

function finish(categories, provisional, notes = []) {
  const spoke = categories.filter((c) => c.score !== null);
  const weight = spoke.reduce((a, c) => a + c.weight, 0);
  const all = categories.reduce((a, c) => a + c.weight, 0);
  const enough = spoke.length >= MIN_CATEGORIES && weight >= all * MIN_WEIGHT_SHARE;
  const score = enough ? combine(categories) : null;
  return {
    score,
    letter: letter(score),
    provisional: !!provisional || categories.some((c) => c.score === null),
    categories: categories.map((c) => ({ ...c, score: c.score === null ? null : Math.round(clamp(c.score)) })),
    notes,
  };
}

const perRound = (n, rounds) => (rounds ? n / rounds : null);

// ── Valorant ────────────────────────────────────────────────────────────────

/**
 * ACS against the player's own recent matches in the same role, when there are
 * three. A row at 0 or below (an AFK or a remake) is no match to compare with:
 * three of them made the mean 0, acs / 0 was NaN, curve() gave its top value
 * and a 0 ACS match scored Impact 97.
 */
function roleBaseline(history, role, key) {
  const pool = (history || []).filter((h) => h && (!role || h.role === role)).slice(-10)
    .map((h) => num(h[key])).filter((v) => v !== null && v > 0);
  if (pool.length < 3) return null;
  return { mean: pool.reduce((a, b) => a + b, 0) / pool.length, games: pool.length };
}

/*
 * WHAT DECISIONS SAYS WHEN IT FLAGGED NOTHING. A recorded match had its
 * ultimate read and the coach's look behind the count, so "no avoidable death"
 * is what the count found. Graded from Riot's record alone it counted only the
 * deaths with the team ahead in a lost round, and calling the rest not
 * avoidable was a judgement nobody made, so it says what it counted.
 */
const NONE_AVOIDABLE = 'no avoidable death on record';
const NONE_COUNTED = 'no death with your team ahead in a lost round';

/*
 * WHAT DECISIONS LEAVES UNJUDGED (9.2.3, the deep hunt, riot-record.md "A
 * side short of five"). An untraded death in a lost round whose five a side
 * standing Riot's record proves wrong or cannot rule out (`uneven`) is
 * neither a flag nor a clean round where the team may have been ahead: the
 * count holds a player too many on one side, so the lead may be real or none
 * at all. Counted clean, the leaver match of test:riotrecord said "no
 * avoidable death on record" at 91, though its round 8 stood 4 against 3
 * (five a side 5 against 3), a real advantage given back that grades 78
 * alone; the five a side flags gave 66. So such a round leaves the rounds
 * Decisions is judged over, and the evidence says how many, in place of the
 * line that says nothing was found (88 there).
 *
 * BY WHICH SIDE MAY BE SHORT (uneven.js gaveBack, the second review of the
 * branch). Ours, and a counted lead is the one in doubt. Theirs alone, and a
 * counted lead is a real one and a flag, as it always was, while a level
 * count may hide a lead: the enemy leaver's seven deaths that really stood 5
 * against 4 and 4 against 3 read level, were counted clean and gave 96 with
 * "no death with your team ahead in a lost round".
 *
 * It never says a team was short: in a queue of smaller teams every round is
 * uneven by its roster, though the teams were whole, so it says what the
 * record cannot. A round flagged by anything else stays flagged. A five a
 * side match has none, byte for byte.
 */
const UNJUDGED = 'not judged in ';
const unjudgedLine = (n) => `${UNJUDGED}${plural(n, 'round')} where Riot's record cannot say how many were alive`;
/** Whether a category's evidence line is that one: a category that left rounds unjudged is never a best (progress.js). */
const isUnjudged = (line) => typeof line === 'string' && line.startsWith(UNJUDGED);

/*
 * A SHORT MATCH IS JUDGED OVER TWELVE ROUNDS (8.5.0, the player's choice).
 * Decisions is a curve over the share of rounds a death was flagged in, so in
 * a six round Swiftplay one flag is a sixth of the match: one label moved the
 * player's Fracture and Pearl swiftplays 21 to 25 points in Decisions and 5 to
 * 6 overall, and six flawless rounds scored 96 on six rounds of evidence. A
 * match under twelve rounds is filled up to twelve at the typical share,
 * (flags + 0.12 x (12 - rounds)) / 12, where 0.12 is the share the curve
 * gives about 79 for, the median of the player's twelve saved Decisions
 * grades, a first guess like the curve's other anchors. One label's swing in
 * six rounds is about halved, both ways, twelve rounds or more are judged as
 * they always were, and the evidence says it was judged so. A grade already
 * saved is never graded again: a review is shown with the grade it was saved
 * with.
 */
const SHORT_MATCH_ROUNDS = 12;
const TYPICAL_SHARE = 0.12;
const SHORT_MATCH_LINE = 'judged as a short match, over 12 rounds';

/** The share of rounds Decisions is judged on: flags over rounds, a short match filled up to twelve. */
function decisionsShare(flags, rounds) {
  if (!(rounds > 0)) return null;
  if (rounds >= SHORT_MATCH_ROUNDS) return flags / rounds;
  return (flags + TYPICAL_SHARE * (SHORT_MATCH_ROUNDS - rounds)) / SHORT_MATCH_ROUNDS;
}
// The curve Decisions reads that share on.
const DECISIONS_CURVE = [[0, 96], [0.08, 85], [0.16, 72], [0.25, 60], [0.4, 42]];

/**
 * @param input.rounds     reconciled rounds (valorant-verify) or ledger rows
 * @param input.scoreline  { kills, deaths, assists, acs } from Riot or the tracker, or null
 * @param input.role       the agent's role
 * @param input.history    valorantHistory rows
 * @param input.totalRounds the match's round count when known (from the score)
 * @param input.riotOnly   graded from Riot's record alone, with no recording
 */
function valorant(input) {
  const all = Array.isArray(input.rounds) ? input.rounds : [];
  // A ROUND RIOT SAYS THE PLAYER SAT OUT IS NOT GRADED (8.8): its AFK or its
  // stayed in spawn flag (sat-out.js). Every count below is of the rounds
  // played, and a note names the rounds left out. One AFK round on the real
  // Split graded 81 where the rounds played grade 82.
  const rows = all.filter((r) => !satOut(r));
  const satOutCount = all.length - rows.length;
  const verified = rows.filter((r) => r.verified);
  const isVerified = verified.length > 0;
  const role = input.role || null;
  const sl = input.scoreline || null;
  // THE SCORE'S ROUND COUNT GOES WITH THE SCOREBOARD'S DEATHS (9.2.3, the
  // deep hunt), both the whole match's. From the screen alone the deaths are
  // the rounds the coach watched, and so is what they are over: a session
  // started in round 15 of a 13 to 9 holds rounds 15 to 22, and Survival read
  // its 5 deaths over the score's 22 rounds, 97 and "5 deaths in 22 rounds"
  // above 8 round cards (the real Abyss match watched from round 15: 97 and
  // "9 deaths in 24 rounds", where its 10 rounds grade 58).
  const scoreboard = !!(sl && num(sl.deaths) !== null);
  const total = isVerified ? verified.length
    : (scoreboard && num(input.totalRounds) ? Math.max(0, num(input.totalRounds) - satOutCount) : rows.length);
  const deaths = isVerified ? verified.filter((r) => r.died).length
    : (scoreboard ? sl.deaths : rows.filter((r) => r.died).length);
  const notes = [];
  // LINKED, AND EVERY VERIFIED ROUND SAT OUT (8.8 review). The link is read on
  // every round, not the rounds played: a whole match AFK left no verified row
  // after the filter, so the grade said "firms up once Riot's round record
  // links" of a linked match and graded Impact from a scoreline full of the
  // AFK rounds. There is nothing of the player's to grade, so no grade.
  const linked = all.some((r) => r && r.verified);
  if (linked && !isVerified) {
    const empty = [['survival', 'Survival', 25], ['impact', 'Impact', 30], ['teamplay', 'Teamplay', 20], ['decisions', 'Decisions', 25]]
      .map(([key, label, weight]) => ({ key, label, weight, score: null, evidence: [] }));
    return finish(empty, false, [satOutNote(all), "Riot's record has you sitting out every round it verified, so there is nothing to grade."].filter(Boolean));
  }
  if (!isVerified && !sl) {
    notes.push(input.linkMissing === 'imported'
      ? "A full grade needs Riot's record of the match, and this recording was not matched to it."
      : input.linkMissing === 'taken'
      ? "A full grade needs Riot's record of the match, and it is on another review of this match in your library."
      : input.linkMissing === 'later'
      ? "A full grade needs Riot's record of the match, which was not found yet: the match may have gone on after the coach ended it. It grades itself when a later check finds it."
      : input.linkMissing
      ? "A full grade needs Riot's record of the match, and it was not found yet. It is checked again at a later launch with your Riot ID connected; a match played on another account than the Riot ID in Settings never links."
      : input.riotIdSet
        ? "A full grade needs Riot's record of the match. It grades itself once Riot publishes it, a few minutes after the match."
        : "A full grade needs Riot's record of the match. Add your Riot ID in Settings and it grades itself a few minutes after the match.");
  }
  else if (!isVerified) notes.push('Graded from the scoreboard. It firms up once Riot\'s round record links.');
  const leftOut = satOutNote(all);
  if (leftOut) notes.push(leftOut);

  // Survival: deaths a round, and being the first to die more than the role explains.
  const survival = { key: 'survival', label: 'Survival', weight: 25, score: null, evidence: [] };
  if (total >= 3) {
    const dpr = deaths / total;
    // A Duelist's job is to take the first fight, so the same death rate means
    // less for one. Measured on the real Abyss match: a 31 kill Jett at 0.875
    // deaths a round graded 49 on the shared curve, which read as a player who
    // could not stay alive rather than an entry doing entry work.
    const DPR = role === 'Duelist'
      ? [[0.5, 97], [0.65, 86], [0.8, 70], [0.95, 52], [1.1, 36]]
      : [[0.4, 97], [0.55, 86], [0.7, 70], [0.85, 52], [1.0, 36]];
    let s = curve(dpr, DPR);
    survival.evidence.push(`${plural(deaths, 'death')} in ${plural(total, 'round')}`);
    if (isVerified) {
      // A first death a teammate traded leaves the round even (8.7.2): only
      // the untraded ones come off Survival.
      const fd = verified.filter((r) => r.firstDeath && r.traded !== true).length;
      const allowance = role === 'Duelist' ? 0.22 : 0.14;
      const excess = Math.max(0, fd / total - allowance);
      if (fd) survival.evidence.push(`first to die and not traded in ${fd} of ${plural(total, 'round')}`);
      s -= excess * 100;
      const lived = verified.filter((r) => !r.died).length;
      if (lived) survival.evidence.push(`survived ${plural(lived, 'round')}`);
    }
    survival.score = s;
  }

  // Impact: combat score against the player's own role average, or an absolute
  // ladder until there are three matches to compare with. Opening kills and
  // multi kill rounds on top.
  const impact = { key: 'impact', label: 'Impact', weight: 30, score: null, evidence: [] };
  const acs = sl ? num(sl.acs) : null;
  if (acs !== null) {
    const base = roleBaseline(input.history, role, 'acs');
    let s;
    if (base) {
      s = curve(acs / base.mean, [[0.6, 38], [0.8, 56], [1.0, 72], [1.2, 86], [1.45, 97]]);
      impact.evidence.push(`${Math.round(acs)} combat score a round, your ${role || ''} average is ${Math.round(base.mean)}`.replace('  ', ' '));
    } else {
      s = curve(acs, [[110, 30], [160, 48], [210, 64], [260, 78], [320, 90], [390, 98]]);
      impact.evidence.push(`${Math.round(acs)} combat score a round`);
    }
    if (sl && num(sl.kills) !== null) impact.evidence.push(`${plural(sl.kills, 'kill')}, ${plural(sl.deaths, 'death')}, ${plural(sl.assists == null ? 0 : sl.assists, 'assist')}`);
    if (isVerified) {
      const fk = verified.filter((r) => r.firstKill).length;
      const multi = verified.filter((r) => num(r.kills) !== null && r.kills >= 3).length;
      if (fk) impact.evidence.push(`first kill in ${plural(fk, 'round')}`);
      if (multi) impact.evidence.push(`${plural(multi, 'round')} with three or more kills`);
      s += Math.min(6, Math.max(0, fk / total - 0.1) * 60) + Math.min(6, multi * 2);
    }
    impact.score = s;
  } else if (isVerified) {
    // Riot's rounds without a combat score: kills a round.
    const kills = verified.reduce((a, r) => a + (num(r.kills) || 0), 0);
    impact.score = curve(kills / total, [[0.3, 30], [0.55, 50], [0.8, 68], [1.05, 84], [1.35, 96]]);
    impact.evidence.push(`${plural(kills, 'kill')} in ${plural(total, 'round')}`);
  }

  /*
   * RIOT'S KILL FEED IS A FACT ABOUT THE WHOLE MATCH, not about the deaths in
   * it. This used to be inferred from the deaths: the count of who was standing
   * only exists on a death round, and the trade ratio needed three deaths. So a
   * verified swiftplay at 14/2/3 had its two trades ignored under a note saying
   * the feed "was not available", and the same match with no deaths left
   * Decisions unmeasured and the whole grade provisional on a complete record.
   * reconcile() now says per round whether the feed was read whole
   * (feedKnown); the numbers standing are kept as a fallback for rows built
   * without it.
   */
  const hasFeed = verified.some((r) => r.feedKnown === true || !!r.aliveAtDeath);
  const trades = verified.reduce((a, r) => a + (num(r.trades) || 0), 0);

  // Teamplay: were your deaths answered, did you answer theirs, and assists.
  const teamplay = { key: 'teamplay', label: 'Teamplay', weight: 20, score: null, evidence: [] };
  // A death as the last player alive is left out (8.7.2): nobody was there to
  // trade a clutch, so it says nothing about the player's spacing.
  const alone = (r) => !!(r.aliveAtDeath && typeof r.aliveAtDeath.mates === 'number' && r.aliveAtDeath.mates <= 1);
  const known = verified.filter((r) => r.died && typeof r.traded === 'boolean' && !alone(r));
  const assists = sl ? num(sl.assists) : null;
  if (known.length >= 3) {
    const traded = known.filter((r) => r.traded).length;
    // Same reason: whoever goes in first is the hardest player to trade, and in
    // solo queue the trade is mostly the team's to make. The real Abyss Jett was
    // traded once in 21 deaths.
    const TRADED = role === 'Duelist'
      ? [[0, 42], [0.12, 56], [0.25, 70], [0.4, 84], [0.55, 95]]
      : [[0, 36], [0.15, 50], [0.3, 66], [0.45, 82], [0.6, 94]];
    let s = curve(traded / known.length, TRADED);
    s += Math.min(10, trades * 2);
    if (assists !== null) s += curve(assists / total, [[0, 0], [0.15, 2], [0.3, 5]]);
    teamplay.score = s;
    teamplay.evidence.push(`${traded} of ${plural(known.length, 'death')} traded by a teammate`);
    if (trades) teamplay.evidence.push(`you traded a teammate ${times(trades)}`);
    if (assists !== null) teamplay.evidence.push(plural(assists, 'assist'));
  } else if (assists !== null && total >= 3) {
    // Under three deaths there are too few to say whether this player's deaths
    // get answered, so that ratio waits. The trades they MADE do not depend on
    // how often they died, and count whenever the feed was there.
    let s = curve(assists / total, [[0.05, 45], [0.15, 60], [0.3, 76], [0.45, 90]]);
    teamplay.evidence.push(`${plural(assists, 'assist')} in ${plural(total, 'round')}`);
    if (hasFeed) {
      s += Math.min(10, trades * 2);
      if (trades) teamplay.evidence.push(`you traded a teammate ${times(trades)}`);
    } else {
      notes.push('Teamplay is from assists alone: Riot\'s kill feed was not available to count trades.');
    }
    teamplay.score = s;
  }

  // Decisions: deaths the record calls avoidable, against the rounds played.
  //   the team was up in numbers and the round was lost
  //   the ultimate was ready and never used
  //   the coach looked at the frame and saw a mistake from the closed list
  // Clutches won count the other way. With the feed and no deaths at all,
  // nothing was thrown, which is the top of the curve, not a missing category.
  // Three rounds at least, the floor the other categories keep, or a remake
  // two rounds long would grade on a share of two.
  const decisions = { key: 'decisions', label: 'Decisions', weight: 25, score: null, evidence: [] };
  // NOT A LOOK FROM THE SCREEN ALONE (8.2). Its frames were chosen by when the
  // screen read the death, which can be late, and with it a review Riot never
  // checked would speak in two categories: graded on its deaths and four of
  // the coach's labels, which is the grade from the screen that one category
  // is not a grade exists to refuse. It is shown, and counted in the lists.
  const looked = rows.filter((r) => r.died && r.forensics && r.forensics.cause && r.forensics.cause !== 'unclear'
    && r.forensics.source !== 'screen');
  if (total >= 3 && (hasFeed || looked.length)) {
    const flagged = new Set();
    // A traded death keeps the advantage, so it is not one given back (8.7.2).
    // Nor is a death in a round whose five a side standing Riot's record
    // proves wrong or cannot rule out (9.2.3, insights.js the same), unless
    // the enemy alone may be short: the lead it counts is then a real one.
    const thrown = verified.filter((r) => gaveBack(r) === true);
    for (const r of thrown) flagged.add(r.n);
    // An ultimate held through a death is a flag only where it could have won
    // or escaped the fight (8.7.2): a Sentinel's or a Controller's is a site
    // tool a coach tells the player to hold (Resurrection cannot be cast on
    // herself, Lockdown and Annihilation wait for the retake), so those roles
    // keep the miss in the lists and lose nothing here.
    const ultSaves = role !== 'Sentinel' && role !== 'Controller';
    const ult = ultSaves ? rows.filter((r) => r.died && r.ultAtDeath === 'ready') : [];
    for (const r of ult) flagged.add(r.n);
    const avoid = looked.filter((r) => isAvoidable(r.forensics.cause));
    for (const r of avoid) flagged.add(r.n);
    // Neither flagged nor clean (unjudgedLine): an untraded death in a lost
    // round the team may have been ahead in, the record unable to say, and
    // flagged by nothing else, leaves the rounds judged.
    const unjudged = verified.filter((r) => gaveBack(r) === null && !flagged.has(r.n));
    const judged = total - unjudged.length;
    if (judged >= 3) {
      let s = curve(decisionsShare(flagged.size, judged), DECISIONS_CURVE);
      // A clutch won ALIVE (9.1, the AI audit; insights.js clutchWonAlive): a
      // player who died after being left last, the round then won by the spike,
      // won it for the team and was credited a clutch here and in the lists.
      const clutches = verified.filter((r) => r.clutch && r.clutch.won === true && r.died === false).length;
      s += Math.min(8, clutches * 4);
      decisions.score = s;
      if (thrown.length) decisions.evidence.push(`died with the team ahead in numbers and lost the round ${times(thrown.length)}`);
      if (ult.length) decisions.evidence.push(`died with the ultimate ready ${times(ult.length)}`);
      if (looked.length) {
        decisions.evidence.push(looked.length === 1
          ? `the one death the coach looked at was ${avoid.length ? '' : 'not '}avoidable`
          : `${avoid.length} of the ${looked.length} deaths the coach looked at ${avoid.length === 1 ? 'was' : 'were'} avoidable`);
      }
      if (clutches) decisions.evidence.push(`won ${clutches} clutch${clutches === 1 ? '' : 'es'}`);
      if (unjudged.length) decisions.evidence.push(unjudgedLine(unjudged.length));
      if (!decisions.evidence.length) decisions.evidence.push(input.riotOnly ? NONE_COUNTED : NONE_AVOIDABLE);
      if (judged < SHORT_MATCH_ROUNDS) decisions.evidence.push(SHORT_MATCH_LINE);
    } else {
      // Under the floor once those rounds are out: no score, never one on a
      // share of two (decisionsShare of none gave the curve's top, 96).
      notes.push(`Decisions is not graded: too few rounds are left to judge once ${plural(unjudged.length, 'round')} where Riot's record cannot say how many were alive ${unjudged.length === 1 ? 'is' : 'are'} set aside.`);
    }
  }

  return finish([survival, impact, teamplay, decisions], !isVerified, notes);
}

/**
 * A Riot only grade saved before 8.2, in the words it is graded in now: its
 * Decisions said "no avoidable death on record". Shown, never saved, and a
 * grade with nothing to change comes back as it was.
 */
function riotWords(grade) {
  if (!grade || !Array.isArray(grade.categories)) return grade;
  const said = (c) => c && c.key === 'decisions' && Array.isArray(c.evidence) && c.evidence.includes(NONE_AVOIDABLE);
  if (!grade.categories.some(said)) return grade;
  return { ...grade, categories: grade.categories.map((c) => (said(c)
    ? { ...c, evidence: c.evidence.map((e) => (e === NONE_AVOIDABLE ? NONE_COUNTED : e)) } : c)) };
}

// ── League of Legends ───────────────────────────────────────────────────────

function lol(review) {
  if (!review || !review.scoreline) return null;
  const s = review.scoreline;
  const g = review.game || {};
  const min = num(g.durationSec) ? g.durationSec / 60 : null;
  const support = /support|utility/i.test(g.role || '');
  // WHAT A MODE HAS TO GRADE (9.2.3). ARAM has no wards to place, and Arena
  // ('CHERRY') no minions, wards or objectives: graded on the Rift's terms an
  // ARAM game took Vision 40 on a ward score of 0, and an Arena game Farming
  // 35 on 0 CS. A mode not recorded is the Rift. By the map as well as the
  // mode (lol-grader.js noWards): ARAM is one of several modes on the Howling
  // Abyss, and none of them has wards.
  const arena = lolGrader.isArena(g.mode, g.map);
  const noWards = lolGrader.noWards(g.mode, g.map);
  const notes = [];

  const farming = { key: 'farming', label: 'Farming', weight: support || arena ? 0 : 25, score: null, evidence: [] };
  if (!support && !arena && min && num(s.cs) !== null) {
    const cpm = s.cs / min;
    farming.score = curve(cpm, [[3.5, 35], [5, 55], [6.5, 70], [8, 85], [9.5, 96]]);
    farming.evidence.push(`${s.cs} CS, ${round1(cpm)} a minute`);
    if (num(s.csAt10) !== null) farming.evidence.push(`${s.csAt10} CS at 10 minutes`);
  }

  const survival = { key: 'survival', label: 'Survival', weight: 25, score: null, evidence: [] };
  if (min && num(s.deaths) !== null) {
    const per10 = (s.deaths / min) * 10;
    let sc = curve(per10, [[0.8, 95], [1.8, 80], [2.8, 65], [4, 50], [5.5, 36]]);
    const f = review.fights || {};
    if (num(f.caughtAlone) !== null && s.deaths) sc -= Math.min(10, (f.caughtAlone / s.deaths) * 12);
    survival.score = sc;
    survival.evidence.push(`${plural(s.deaths, 'death')} in ${plural(Math.round(min), 'minute')}`);
    if (f.caughtAlone) survival.evidence.push(`${f.caughtAlone} caught alone`);
  }

  const vision = { key: 'vision', label: 'Vision', weight: noWards ? 0 : support ? 35 : 20, score: null, evidence: [] };
  if (!noWards && min && num(s.ward) !== null) {
    const wpm = s.ward / min;
    vision.score = curve(wpm, support ? [[0.8, 40], [1.4, 60], [2, 76], [2.6, 90]] : [[0.25, 40], [0.5, 58], [0.8, 74], [1.2, 90]]);
    vision.evidence.push(`vision score ${s.ward}, ${round1(wpm)} a minute`);
  }

  const objectives = { key: 'objectives', label: 'Objectives', weight: arena ? 0 : support ? 40 : 30, score: null, evidence: [] };
  const o = review.objectives || {};
  const forO = (o.dragonsFor || 0) + (o.baronsFor || 0) * 2 + (o.turretsFor || 0) * 0.5;
  const againstO = (o.dragonsAgainst || 0) + (o.baronsAgainst || 0) * 2 + (o.turretsAgainst || 0) * 0.5;
  // Null is not measured (lol-review.js objectives, a list whose names were
  // not read): turrets alone are not the category, and "dragons 0 to 0" would
  // be a number nothing counted.
  const read = ['dragonsFor', 'dragonsAgainst', 'baronsFor', 'baronsAgainst', 'turretsFor', 'turretsAgainst'].every((k) => o[k] !== null);
  if (!arena && read && forO + againstO >= 2) {
    objectives.score = curve(forO / (forO + againstO), [[0.15, 36], [0.35, 52], [0.5, 66], [0.7, 82], [0.9, 95]]);
    objectives.evidence.push(`dragons ${o.dragonsFor || 0} to ${o.dragonsAgainst || 0}, barons ${o.baronsFor || 0} to ${o.baronsAgainst || 0}, turrets ${o.turretsFor || 0} to ${o.turretsAgainst || 0}`);
  }
  const cats = [farming, survival, vision, objectives].filter((c) => c.weight > 0);
  if (arena) notes.push('Arena has no minions, wards or objectives: farming, vision and objectives are left out.');
  else if (noWards) notes.push(`${lolGrader.modeOf(g.mode) === 'ARAM' ? 'ARAM' : 'The Howling Abyss'} has no wards to place: vision is left out.`);
  if (support && !arena) notes.push(noWards ? 'Graded as a support: farming is left out.' : 'Graded as a support: farming is left out and vision counts for more.');
  return finish(cats, false, notes);
}

module.exports = { valorant, lol, letter, curve, combine, riotWords, decisionsShare, NONE_AVOIDABLE, NONE_COUNTED,
  SHORT_MATCH_ROUNDS, TYPICAL_SHARE, SHORT_MATCH_LINE, DECISIONS_CURVE, unjudgedLine, isUnjudged };
