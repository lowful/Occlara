'use strict';

/**
 * Turn a recorded League game into a review.
 *
 * DETERMINISTIC ON PURPOSE. Every line below is computed from numbers the
 * recorder actually observed, and the model is not involved. That is the same
 * rule the Valorant guards enforce, one level up: when code and model disagree,
 * code wins, and here the code is the only one that saw the game.
 *
 * A generated review would be fluent and occasionally wrong, and a review is
 * exactly where "occasionally wrong" is most expensive: the player cannot check
 * it, because the game is over and they are reading a summary of something they
 * half remember. So it says less and every sentence is checkable.
 *
 * WHAT IT REFUSES TO SAY. The Live Client Data API carries no position, no
 * camera, no wave state and no enemy cooldowns. So the review never comments on
 * positioning, map awareness in the abstract, "you should have warded here",
 * itemisation choices, or anything about what the enemy was doing. Those are
 * the lines an automated review most wants to write and least deserves to.
 */

const grader = require('./lol-grader');
const lessons = require('./lol-lessons');
const curriculum = require('./lol-curriculum');
const names = require('./lol-names');

const num = (v) => (typeof v === 'number' && isFinite(v) ? v : null);
const arr = (v) => (Array.isArray(v) ? v : []);
const str = (v) => (typeof v === 'string' ? v : '');

/** mm:ss from seconds, for timestamps a player can scrub to in a replay. */
function clock(sec) {
  const s = Math.max(0, Math.round(num(sec) || 0));
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}

/*
 * WHY THE DEATHS ARE NOT SPLIT (lol-grader.js analyseDeaths `why`): which
 * deaths were the player's is not known, or whether an ally's was near one,
 * and for which reason, so the review never says a name is shared when the
 * list's names could not be matched at all.
 */
const UNSPLIT = {
  mine: {
    shared: "Another player in this game shares your game name, and the game's list of kills gives that name alone, "
      + 'so it cannot say which of these deaths were yours. They are not split into fights, listed or clipped here.',
    unread: "The names in the game's list of kills could not be matched to this game's players, "
      + 'so it cannot say which of these deaths were yours. They are not split into fights, listed or clipped here.',
  },
  ally: {
    shared: "An ally and an enemy in this game share a game name, and the game's list of kills gives that name alone, "
      + 'so it cannot always say whether an ally died near one of your deaths. They are not split into fights here.',
    unread: "A name in the game's list of kills could not be matched to this game's players, "
      + 'so it cannot always say whether an ally died near one of your deaths. They are not split into fights here.',
  },
};

/**
 * How the deaths happened, which is the single most useful thing in the record.
 *
 * ChampionKill events carry a timestamp, a victim and a killer, and that alone
 * separates the two ways games are actually lost at these ranks: arriving at a
 * fight that was already down a body, and being caught with nobody near you.
 * Neither needs a model, a position, or anything but arithmetic on timestamps.
 */
function deathStory(fights, deaths) {
  const f = fights || {};
  const total = num(deaths);
  // NOT MEASURED IS SAID (9.2.3): no count of deaths at all was "You did not die".
  if (total === null) {
    return { headline: 'Your deaths were not measured in this game.', detail: 'The game did not report them, so nothing here counts them.' };
  }
  if (!total) {
    return { headline: 'You did not die.', detail: 'Nothing to review here. That is the whole point of the lesson on dying.' };
  }
  // A SPLIT THE RECORD CANNOT MAKE IS NOT MADE (9.2.3, lol-grader.js
  // analyseDeaths): a game name players on different sides share, or a list
  // whose names could not be matched, leaves the player's deaths, or an
  // ally's next to them, no one's for sure, and the split was a confident "0
  // into a fight already lost, 0 alone".
  if (f.joinedLost === null || f.caughtAlone === null) {
    const times = total === 1 ? 'once' : total === 2 ? 'twice' : `${total} times`;
    const unsplit = f.deaths === null ? UNSPLIT.mine : UNSPLIT.ally;
    return { headline: `You died ${times}.`, detail: f.why === 'unread' ? unsplit.unread : unsplit.shared };
  }
  const joined = num(f.joinedLost) || 0;
  const alone = num(f.caughtAlone) || 0;
  const other = Math.max(0, total - joined - alone);

  // Lead with whichever pattern actually dominated, rather than always leading
  // with the same one.
  if (joined > alone && joined > other) {
    return {
      headline: `${joined} of your ${total} deaths came after an ally had already died.`,
      detail: 'That is arriving at a fight that was already lost. The count was against you before you got there, '
        + 'and dying second turns a bad trade into a worse one. Before you walk toward a fight, count who is actually arriving.',
    };
  }
  if (alone > joined && alone > other) {
    return {
      headline: `${alone} of your ${total} deaths happened with no ally dying anywhere near them.`,
      detail: 'That is being caught alone while nothing else was happening on the map. These are the cheapest deaths to remove, '
        + 'because no fight was being contested and nothing was being traded for them.',
    };
  }
  return {
    headline: `You died ${total} times: ${joined} into a fight already lost, ${alone} alone, ${other} otherwise.`,
    detail: 'No single pattern dominated this game, which usually means the deaths were situational rather than habitual.',
  };
}

/**
 * EVERY DEATH OF THE PLAYER, in order (8.3): when it was by the game's clock,
 * and the one fact the record gives about it, by the arithmetic deathStory
 * counts with (lol-grader.js analyseDeaths): an ally had died in the window
 * before it, none died within the window of it either way, or one died in the
 * window after it. Nothing about where it was or why, which the record cannot
 * show. Main adds the clip of each, from the recording on this PC, when the
 * game was recorded (index.js clipLolDeaths); the page plays it beside its
 * line. A victim is matched by its game name too, as the event list names it
 * (lol-names.js sides): matched exactly, the list was always empty.
 *
 * WHAT CANNOT BE TOLD APART IS NOT LISTED (9.2.3), by analyseDeaths' rule: a
 * death that may be the player's (a game name they share with another side,
 * or a list whose names were not read, lol-names.js killsOf) leaves the list
 * unknown, so it is empty, none numbered or clipped as theirs, and deathStory
 * says why; a death that may be an ally's in a death's window leaves that
 * death with no fact, never "No ally died within 20 seconds".
 *
 * @param deaths  the scoreboard's count of the player's deaths, or null
 * @param others  how many other players the game lists, named or not
 */
function deathList(events, me, allies, enemies, deaths, others) {
  if (!str(me)) return [];
  const read = names.killsOf(events, me, allies, enemies, deaths, others);
  if (read.unread || read.kills.some((k) => k.maybeMe)) return [];
  const W = grader.FIGHT_WINDOW_S;
  const kills = read.kills.filter((k) => k.t !== null).sort((a, b) => a.t - b.t);
  const allyDeaths = kills.filter((k) => k.victim === 'ally');
  const maybeAlly = kills.filter((k) => k.maybeAlly);
  const inBefore = (list, d) => list.some((a) => a.t <= d.t && d.t - a.t <= W);
  const inAfter = (list, d) => list.some((a) => a.t > d.t && a.t - d.t <= W);
  return kills.filter((k) => k.victim === 'me').map((d, i) => {
    const before = inBefore(allyDeaths, d);
    const after = inAfter(allyDeaths, d);
    const unsureBefore = !before && inBefore(maybeAlly, d);
    const unsureAfter = !before && !after && inAfter(maybeAlly, d);
    return {
      n: i + 1,
      atSec: d.t,
      at: clock(d.t),
      fact: before ? `An ally had died in the ${W} seconds before it.`
        : unsureBefore ? null
          : after ? `An ally died in the ${W} seconds after it.`
            : unsureAfter ? null
              : `No ally died within ${W} seconds of it.`,
    };
  });
}

/**
 * The moments worth scrubbing to.
 *
 * Timestamps only. The review says WHEN and what the record shows, never what
 * the player should have been doing at that second, because it cannot see it.
 */
function moments(marks) {
  const out = [];
  // gradeGame() returns marks at the TOP level, NOT inside fights. Reading
  // fights.marks silently produced an always-empty list, which looked like
  // "nothing worth reviewing" rather than a bug.
  for (const m of arr(marks).slice(0, 5)) {
    out.push({ at: clock(m.at), atSec: num(m.at), why: str(m.why) });
  }
  return out;
}

/*
 * WHOSE A STRUCTURE WAS, BY ITS OWN NAME (9.2.3). A turret's name carries its
 * side: Turret_T1_ and Turret_TOrder_ are ORDER's (team 100), Turret_T2_ and
 * Turret_TChaos_ are CHAOS's (team 200), in Riot's older and newer namings
 * (Turret_T2_L_03_A, Turret_TOrder_L0_P3_3795288474), and an inhibitor's
 * (Barracks_T2_L1) the same. '' for a name that says neither.
 */
const STRUCTURE_SIDE = /^(?:Turret|Barracks|Inhib)_T(1|2|Order|Chaos)_/i;
function structureSide(name) {
  const m = STRUCTURE_SIDE.exec(str(name).trim());
  if (!m) return '';
  return m[1] === '1' || m[1].toLowerCase() === 'order' ? 'ORDER' : 'CHAOS';
}

/**
 * Objectives the team took or gave up, straight off the event list.
 *
 * OURS BY OUR KILLER, THEIRS BY THEIRS (9.2.3). The killer is named as the
 * event list names a player, by the game name alone (lol-names.js sides).
 * Anything not ours used to count as theirs, so with names never matching
 * every dragon and baron the team took counted against it. Now one counts
 * for the team when the player or an ally took it and against when one of
 * the enemies did. A KILLER WHOSE TEAM IS UNKNOWN (a name shared across the
 * sides, one nobody in the game has) LEAVES THE KIND NOT MEASURED, null on
 * both sides: counted for neither, three dragons and a baron of a player who
 * shares their game name with an enemy were "dragons 0 to 0, barons 0 to 0",
 * and Objectives 36.
 *
 * A TURRET BY WHOSE IT WAS (9.2.3). Its last hit is a minion as often as a
 * champion (Minion_T100L2S41N0261), so by the killer every enemy turret the
 * team's waves finished was a turret lost. With the player's side known
 * (`team`, ORDER or CHAOS, from their row), the other side's turret fallen
 * is ours and our own is theirs, whoever landed the hit; a name that says
 * neither side, or no side known, keeps the killer's rule: a minion's is no
 * one's, and a name shared across the sides leaves turrets not measured.
 *
 * A LIST WHOSE NAMES WERE NOT READ COUNTS NONE BY A NAME (`unread`,
 * lol-names.js killsOf): dragons and barons are null, not measured, never "0
 * to 0", and turrets too unless it has some and every one says its own side.
 */
function objectives(events, me, allies, enemies, team, unread) {
  const who = names.sides(me, allies, enemies);
  const side = str(team).trim().toUpperCase();
  const known = side === 'ORDER' || side === 'CHAOS';
  // arr() guards the LIST and str() guards the FIELDS, and between them sat the
  // same gap the grader's evts() closes: a null entry reached a property read
  // and threw, losing the whole review rather than one line of it.
  const count = (name, ours) => arr(events).filter((e) => {
    if (!e || typeof e !== 'object') return false;
    if (str(e.EventName) !== name) return false;
    const fell = name === 'TurretKilled' && known ? structureSide(e.TurretKilled) : '';
    if (fell) return ours ? fell !== side : fell === side;
    // By team (9.2.3): a name the player and an ally share is ours, whichever
    // of the two took it, and one shared across the sides is neither's.
    return who.team(e.KillerName) === (ours ? 'ours' : 'theirs');
  }).length;
  const turrets = arr(events).filter((e) => e && typeof e === 'object' && str(e.EventName) === 'TurretKilled');
  const sided = known && turrets.length > 0 && turrets.every((e) => structureSide(e.TurretKilled));
  // One of them whose taker cannot be told: how many each took is not known.
  const untold = (name) => arr(events).some((e) => {
    if (!e || typeof e !== 'object' || str(e.EventName) !== name || who.team(e.KillerName)) return false;
    return name !== 'TurretKilled' || (!(known && structureSide(e.TurretKilled)) && !who.stranger(e.KillerName));
  });
  const told = (name, ours) => ((unread && !(name === 'TurretKilled' && sided)) || untold(name) ? null : count(name, ours));

  return {
    dragonsFor: told('DragonKill', true), dragonsAgainst: told('DragonKill', false),
    baronsFor: told('BaronKill', true), baronsAgainst: told('BaronKill', false),
    turretsFor: told('TurretKilled', true), turretsAgainst: told('TurretKilled', false),
  };
}

/**
 * Build the whole review.
 *
 * @param record  what lol-recorder produced
 * @param history previous graded games, newest last, for the personal baseline
 */
function buildReview(record, history) {
  const r = record || {};
  const graded = grader.gradeGame(r, history);
  const fights = graded.fights || { deaths: 0, joinedLost: 0, caughtAlone: 0 };
  const final = r.final || {};
  const stats = r.stats || {};

  const kills = num(final.kills);
  const deaths = num(final.deaths);
  const assists = num(final.assists);

  // Only skills that actually produced a verdict. "unmeasured" is reported
  // separately and never as a failure.
  const results = arr(graded.results);
  const scored = results.filter((x) => x.verdict === 'pass' || x.verdict === 'fail');
  const unmeasured = results.filter((x) => x.verdict === 'unmeasured').map((x) => x.skill);

  const nextId = grader.recommend(results);
  const nextSkill = nextId ? lessons.skill(nextId) : null;
  const nextLesson = nextSkill ? curriculum.lesson(nextSkill.lesson || nextSkill.id) : null;

  return {
    // What was played. Named so the player can tell at a glance that the
    // recorder followed the right game and the right person.
    game: {
      champion: str(r.champion) || null,
      mode: str(r.mode) || null,
      map: str(r.map) || null,
      role: str(r.role) || null,
      durationSec: num(stats.gameTimeSec),
      duration: stats.gameTimeSec ? clock(stats.gameTimeSec) : null,
      me: str(r.me) || null,
    },
    scoreline: {
      kills, deaths, assists,
      cs: num(final.cs),
      csAt10: num(stats.csAt10),
      ward: num(final.ward),
      level: num(final.level),
    },
    deaths: deathStory(fights, deaths !== null ? deaths : fights.deaths),
    // Each death on its own, by the game's clock, for "Your deaths" and the
    // clips of them (8.3).
    deathList: deathList(r.events, r.me, r.allies, r.enemies, deaths, r.others),
    fights,
    moments: moments(graded.marks),
    objectives: objectives(r.events, r.me, r.allies, r.enemies, r.team, graded.unread),
    // Per skill, against the player's own recent baseline.
    scored,
    unmeasured,
    // What to do next, which is the half a review usually forgets.
    next: nextSkill && nextLesson ? {
      skillId: nextSkill.id,
      title: nextLesson.title,
      mistake: nextLesson.mistake,
      klass: nextSkill.klass,
    } : null,
    // First run honesty: how many games the baseline is built from, the games
    // of this one's mode (lol-grader.js historyOf, 9.2.3), and which mode that
    // is, so the page names it; a review saved before counted every mode.
    gamesRecorded: grader.historyOf(history, r.mode).length,
    gamesMode: grader.modeOf(r.mode),
  };
}

module.exports = { buildReview, deathStory, deathList, objectives, structureSide, clock };
