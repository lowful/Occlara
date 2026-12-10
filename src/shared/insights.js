'use strict';

/**
 * What one match says about the player, in three lists:
 *
 *   mistakes   the repeated ones, most serious first
 *   strengths  what went well
 *   missed     chances left on the table, one-offs included
 *
 * Every entry is ARITHMETIC over the round record, never a sentence the model
 * wrote, for the reason every review here gives: a confident wrong sentence
 * costs most after the match, when the player can only check it against a half
 * memory. The one model judgement that is counted is the death cause from
 * death-forensics, and it is counted only as a label from a closed list.
 *
 * EACH ENTRY HAS A FLOOR, stated beside it. "Repeated" means at least twice,
 * and a share of the deaths large enough that it is a habit rather than a
 * coincidence. A thin match shows fewer entries, which is the honest outcome.
 *
 * Entries carry a stable `key`, because the match library counts them across
 * matches (patterns.js). Renaming a key orphans every saved review that used it.
 *
 * A MATCH GRADED FROM RIOT'S RECORD ALONE HAS NONE OF THE THREE. Riot records
 * what happened and never why, so the same counts are one neutral list of
 * facts there (asFacts), and nothing of it is counted across matches
 * (countable).
 *
 * Pure, no Electron, so the tests build them from the real fixtures.
 */

const { CAUSES, isAvoidable, causeTitle } = require('./death-causes');
const { satOut, cardSatOut } = require('./sat-out');
const { gaveBack } = require('./uneven');
const { validBand } = require('./rank-band');
const { TITLES, todaysTitle, todaysEntryTitle } = require('./mistake-titles');
const { noSemicolons, practiceSpelling } = require('./plain-text');

const plural = (n, one, many) => `${n} ${n === 1 ? one : (many || one + 's')}`;
const times = (n) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`);
/*
 * THE TRADES LINE, ITS COUNT FIRST (8.4.1). "You killed the player who had
 * just killed a teammate twice." read as the enemy killing a teammate twice,
 * the count landing on the last verb. Said first, it can only be the player's.
 */
const tradesDetail = (n) => `${n === 1 ? 'Once,' : n === 2 ? 'Twice' : `${n} times`} you killed an enemy right after they killed a teammate.`;
/** The last one standing, against how many: "alone against one", "alone against 3". */
const alone = (vs) => `alone against ${Number(vs) === 1 ? 'one' : vs}`;
/*
 * A CLUTCH WON, ALIVE (9.1): the player was the last one up on their side
 * against at least one enemy (riot-rounds.js teamworkOf), the round was won,
 * and Riot's record says the player did not die in it. A death after the
 * clutch began (the spike planted alone, then the player killed and the
 * spike going off) wins the round for the team, not as the last one
 * standing, and a round whose death is unknown claims nothing. Every guard
 * the rule had is kept: a clutch at all, won, against one or more.
 */
const clutchWonAlive = (r) => !!(r && r.clutch && r.clutch.won === true && r.clutch.vs >= 1 && r.died === false);

/** "round 4", "rounds 2 and 9", "rounds 2, 5, 9 and 3 more". */
function roundList(ns) {
  if (!ns.length) return '';
  if (ns.length === 1) return `round ${ns[0]}`;
  const shown = ns.slice(0, 6);
  const rest = ns.length - shown.length;
  if (rest > 0) return `rounds ${shown.join(', ')} and ${rest} more`;
  return `rounds ${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`;
}

/** How much each repeated mistake weighs when ranking them. */
const WEIGHT = {
  'first-death': 3,       // the round starts four against five
  'lost-advantage': 3,    // the team was ahead in numbers and gave it back
  'untraded': 2,          // nobody could answer the death
  'low-health': 2.5,      // a fight taken already hurt is lost before it starts, and it was a choice
  'early': 1.5,
  'same-spot': 1.5,
  'same-killer': 1,
  'ult-held': 1,
  // Counted once a match (its count is 1), so its weight is its whole rank:
  // about what a cause the coach saw in two or three deaths ranks at.
  'low-headshots': 5,
};
const CAUSE_WEIGHT = 2;

/*
 * THE RANK OF A REPEATED MISTAKE (Nov 2026, the coaching audit): its weight
 * times its count, the count capped at RANK_CAP. Ranked by the raw count,
 * "Deaths nobody traded", 8 to 12 deaths at weight 2, led nearly every match
 * over a first death given away in 4 rounds at weight 3. Past four a count
 * says the habit is there, not that it costs more than another habit that is
 * there too. The count shown is the real one, only the order uses the cap.
 * patterns.js ranks the library's repeats by the same cap.
 */
const RANK_CAP = 4;
const rankOf = (e) => (Number(e && e.weight) || 0) * Math.min(Number(e && e.count) || 0, RANK_CAP);

/*
 * SHOTS LANDING BELOW THE HEAD (Nov 2026, the coaching audit): Riot's head,
 * body and leg hits of the player over the match (riot-rounds.js parse, `me`,
 * the review's riotMe), against the rate usual at the player's rank band. A
 * copy of the server's line (server/services/match-review.js HS_USUAL and
 * HS_BELOW, aimEvidence), since src/ never requires server/: flagged at the
 * band's usual rate less HS_BELOW points or under, and with no band at
 * Silver and Gold's (the server's own default there is the lowest band's,
 * the audit asked for the middle one here). Only over HS_HITS_MIN hits, so a
 * short or quiet match is never read as aim.
 */
const HS_USUAL = { iron_bronze: 14, silver_gold: 17, plat_diamond: 20, asc_plus: 23 };
const HS_BELOW = 5;
const HS_HITS_MIN = 30;
const HS_DEFAULT_BAND = 'silver_gold';
/** { head, total } from Riot's line (headshots, bodyshots, legshots) or { head, body, legs }; null without all three. */
function hitsOf(h) {
  if (!h || typeof h !== 'object') return null;
  const whole = (v) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null);
  const head = whole(h.headshots != null ? h.headshots : h.head);
  const body = whole(h.bodyshots != null ? h.bodyshots : h.body);
  const legs = whole(h.legshots != null ? h.legshots : h.legs);
  if (head === null || body === null || legs === null) return null;
  return { head, total: head + body + legs };
}
/** The headshot line for a band: the rate at or under which the match is flagged. */
const hsLine = (band) => HS_USUAL[validBand(band) || HS_DEFAULT_BAND] - HS_BELOW;

/** The least count at which `clears` holds: a card's own floor. */
function floorOf(clears) {
  for (let n = 0; n <= 999; n++) if (clears(n)) return n;
  return 1000;
}
/*
 * THE TARGET FOR THE NEXT MATCH (Nov 2026, the coaching audit), in code: the
 * count this match had and the count at which the card would no longer show,
 * its own floor less one, so "fix it" has a number the next review checks.
 * A floor that is a share of the rounds or deaths is this match's share.
 */
const targetLine = (now, floor) => `This match: ${now}. Next match, this goes away at ${Math.max(0, floor - 1)} or fewer.`;

/*
 * WHOLE SITES ARE NO SPOT (Nov 2026, as death-chain.js isSite): "A Site" names
 * half of a map, so dying there three times is no place the enemy learned.
 * NOR ANY OTHER AREA THE LOCATOR WIDENS TO (9.2.3, the deep hunt): a point
 * Riot's record places between callouts is said as its region, "A site",
 * "Mid", "Attacker Side" or "Defender Side" (server callout-locator.js), and
 * four deaths "at Mid" made "Dying at Mid: ... They know you play there.",
 * the reasoning the audit rejected for "A Site". The regions are the map
 * data's super regions that are no site letter, never a callout's own name,
 * so "Mid Top" stays a spot (knowledge.js WIDE_AREAS, the same set). With no
 * data a whole site is still no spot.
 */
const WHOLE_SITE = /^[abc] site$/i;
let WIDE_AREAS = null;
function wideAreas() {
  if (WIDE_AREAS) return WIDE_AREAS;
  WIDE_AREAS = new Set();
  try {
    for (const g of Object.values(require('./valorant-data.generated.json').mapGeometry || {})) {
      for (const c of (g && Array.isArray(g.callouts) ? g.callouts : [])) {
        if (c && typeof c.s === 'string' && c.s && !/^[abc]$/i.test(c.s)) WIDE_AREAS.add(c.s.toLowerCase());
      }
    }
  } catch { /* no data, no area known */ }
  return WIDE_AREAS;
}
// A spot's title, its place behind these words.
const SPOT_TITLE = 'Dying at ';
/** Whether a place is an area and never a spot: a whole site, or another region the locator widens to. */
function isArea(place) {
  const t = String(place == null ? '' : place).trim();
  return WHOLE_SITE.test(t) || wideAreas().has(t.toLowerCase());
}

/**
 * A saved 'same-spot' entry whose place is an area (isArea): one a version
 * before 9.2.3 counted and none counts now, so what reads the library for a
 * mistake that went away passes over it (progress.js, practice.js, patterns.js).
 */
function areaSpot(e) {
  if (!e || e.key !== 'same-spot') return false;
  const title = typeof e.title === 'string' ? e.title : '';
  return isArea(typeof e.place === 'string' && e.place ? e.place : title.startsWith(SPOT_TITLE) ? title.slice(SPOT_TITLE.length) : title);
}

/** The side most of these rows were played on, more than half of them, or null. */
function sideMost(rows) {
  const att = rows.filter((r) => r.side === 'attacking').length;
  const def = rows.filter((r) => r.side === 'defending').length;
  return att * 2 > rows.length ? 'attacking' : def * 2 > rows.length ? 'defending' : null;
}
/** The side every one of these rows was played on, or null. */
function sideAll(rows) {
  return rows.length && rows.every((r) => r.side === rows[0].side) && (rows[0].side === 'attacking' || rows[0].side === 'defending')
    ? rows[0].side : null;
}

/**
 * The habit that fixes each death cause, in one line. Repeek's (8.5.0) is the
 * widened cause's: staying on the angle after the first exchange is one too
 * (death-causes.js), and the old line, "never peek the same spot twice", said
 * nothing to a player who never left it. Rewritten from the coaching audit
 * (Nov 2026); a cause whose habit depends on the side has its lines in
 * CAUSE_FIX_SIDE, and this one stands where the side is mixed or not known.
 */
const CAUSE_FIX = {
  'dry-peek': 'Before you wide swing an angle you expect to be held, get information first, a quick jiggle to draw the shot, a sound, '
    + 'or an ability from you or a teammate, and with none of those, take another angle or wait for your team.',
  'isolated': 'Play within trading distance of a teammate: close enough that they can swing the moment you die.',
  'repeek': 'After the first exchange or a kill, get out of their sight and take the next fight from somewhere else, '
    + 'because they are already aimed where they last saw you.',
  'crossfire': 'Clear one angle at a time. Smoke or flash off the second one before you step out.',
  'rotating': 'Rotate on a clear call, by the route the enemy cannot reach first, and walk the last corner before the site with your crosshair at head height.',
  'overextend': 'After a kill, step back into cover and check the minimap before your next step forward, and push on only with a teammate beside you.',
  'exposed': 'Plant behind cover that the main entrances cannot see, and start a defuse only once the angles on the spike are smoked, '
    + 'blocked or watched by a teammate.',
  'no-escape': 'Take the first fight from a spot you can step back from after the kill, because the next enemy can come right behind the first.',
};
/*
 * BY THE SIDE OF THE DEATHS. Caught alone on attack is spacing behind a
 * teammate, on defence a lone hold that stayed for the second attacker, so
 * the line follows the side most of those deaths were on. Caught rotating
 * names the attackers only when every one of those deaths was on defence.
 */
const CAUSE_FIX_SIDE = {
  'isolated': {
    pick: sideMost,
    attacking: 'On attack, move a step behind and to the side of a teammate, close enough to kill whoever kills you within a second or two, not on the same line.',
    defending: 'On defence, when you hold a spot alone, take one look for information, then fall back toward your team before the second attacker arrives.',
  },
  'rotating': {
    pick: sideAll,
    defending: 'Rotate on a clear call, by the route the attackers cannot reach first, and walk the last corner before the site with your crosshair at head height.',
  },
};
/** A cause's fix for these deaths: its side's line where it has one, else its own. */
function causeFix(cause, rows) {
  const bySide = CAUSE_FIX_SIDE[cause];
  const side = bySide ? bySide.pick(rows || []) : null;
  return (side && bySide[side]) || CAUSE_FIX[cause] || null;
}

/*
 * GAVE BACK THE ADVANTAGE, THE FIX BY SIDE (Nov 2026, the coaching audit). Up
 * in numbers the play is the spike's: on attack before the plant take the
 * site and plant, waiting loses to the clock (8.7.2); on a retake go onto it
 * together; on defence before the plant, or on attack once it is down, the
 * other team has to come, so hold. Rounds of more than one kind, or a side
 * not known, get the line that says all of it.
 */
const ADVANTAGE_FIX = {
  'attack-pre': 'When your team is up in numbers, take the site together behind one piece of utility and plant, then hold from cover.',
  'retake': 'When your team is up in numbers on a retake, go onto the spike together on one piece of utility, and defuse only with a teammate '
    + 'watching the angle the shots would come from.',
  'hold': 'When your team is up in numbers, take fights only where a teammate can see the same enemy, hold the space you have and make them come to you.',
  'mixed': 'When your team is up in numbers, take fights only where a teammate can see the same enemy, and let the spike decide: plant together '
    + 'on attack, hold until they plant on defence, then go onto it together.',
};
const plantedBefore = (r) => !!(r.planted && r.afterPlant !== false);
function advantageKind(r) {
  if (r.side === 'attacking') return plantedBefore(r) ? 'hold' : 'attack-pre';
  if (r.side === 'defending') return plantedBefore(r) ? 'retake' : 'hold';
  return 'mixed';
}
function advantageFix(rows) {
  const kinds = new Set(rows.map(advantageKind));
  return ADVANTAGE_FIX[kinds.size === 1 ? [...kinds][0] : 'mixed'];
}

// The Operator, the Outlaw and the Marshal: a killer with one holds a long line.
const SNIPERS = new Set(['operator', 'outlaw', 'marshal']);

/**
 * A round the player was alive in when the spike went down, so a post plant or
 * a retake they played. Riot says whether a death came after the plant
 * (afterPlant), and the ledger whether it saw the plant before the death. On
 * the player's Sunset swiftplay round 1 counted as a post plant that slipped
 * though they died before the plant, and the retakes counted two rounds they
 * died in before the enemy planted. A row from before either field existed
 * counts as it always did.
 */
function aliveAtPlant(r) {
  return !!r.planted && (!r.died || r.afterPlant !== false);
}

/*
 * FIGHTS TAKEN ON LOW HEALTH (Dec 2026, coach quality: where the review's
 * focus was still wrong, the blind judges wanted this, "three deaths at 15, 28
 * and 6 HP, walking into a new fight instead of falling back"). The health is
 * the player's own HUD read before the death (valorant-rounds.js HP_GAP_MS:
 * never after it, never a spectated teammate's), `hpAtDeath`, left out where
 * none was read, so a death without it is unknown and never counted as 0.
 * LOW_HP is 40: any headshot, or two body shots from a rifle (a Vandal's 39
 * each, a Phantom's 33 up close), kill a player there, where a player at full
 * health and shield takes four, so a duel taken on it is one they cannot trade
 * shots in. The judges' own picks (15, 28 and 6 on the Split) all sit under it.
 */
const LOW_HP = 40;
/** The health a death was fought on, a whole number 1 to 150, or null where none was read. */
function hpOf(r) {
  const v = r && r.hpAtDeath;
  return Number.isInteger(v) && v >= 1 && v <= 150 ? v : null;
}

/**
 * A saved review that could not count 'low-health': fewer than two of its
 * deaths carry a health read (its cards' hpAtDeath) among those the count
 * itself takes (valorant(), hpKnown: not sat out, not as the last one alive,
 * not deathBy), as every review saved before the field existed. So it is no
 * match "without" fights on low health (progress.js couldCount, patterns.js
 * comparable). A card keeps Riot's facts under `riot` (valorant-review.js).
 */
function healthUnread(review) {
  const cards = review && Array.isArray(review.rounds) ? review.rounds : [];
  return cards.filter((c) => {
    if (!c || !c.died || hpOf(c) === null || cardSatOut(c)) return false;
    const riot = c.riot || {};
    if (c.deathBy || riot.deathBy) return false;
    return !diedAlone({ aliveAtDeath: c.aliveAtDeath || riot.alive });
  }).length < 2;
}

/** A death as the last player alive on the team: nobody was left to trade it. */
function diedAlone(r) {
  return !!(r.aliveAtDeath && typeof r.aliveAtDeath.mates === 'number' && r.aliveAtDeath.mates <= 1);
}

/**
 * The floor of a count that is a strength: a share of the rounds, never
 * under two. Three was the floor for any match, sized for 24 rounds, and a
 * seven round swiftplay with first kills in two of them showed no strength
 * at all. One in eight rounds keeps the 24 round floor at three.
 */
const shareFloor = (n) => Math.max(2, Math.ceil(n / 8));

// A strong scoreline: this K/D with at least this many kills, or a combat
// score this far above the player's own average in the role.
const KD_STRONG = 1.5;
const KD_KILLS = 8;
const ACS_ABOVE = 1.1;

/**
 * Valorant.
 *
 * @param rounds  reconciled rounds (valorant-verify) or ledger rows, each
 *                optionally carrying `forensics: { cause, what, better }`
 * @param opts    { role, scoreline: { kills, deaths, acs }, against: the
 *                review's rows against the player's own average (ACS among them),
 *                hits: Riot's line of the player ({ headshots, bodyshots,
 *                legshots }, the review's riotMe), band: the rank band or null }
 *
 * Each mistake carries `target` (Nov 2026): the sentence that says this
 * match's count and the count at which the card goes away (targetLine).
 */
function valorant(rounds, opts = {}) {
  const rows = Array.isArray(rounds) ? rounds : [];
  const out = { mistakes: [], strengths: [], missed: [] };
  if (rows.length < 3) return out;
  const role = opts.role || null;
  const push = (list, e) => list.push({ ...e, rounds: e.rounds || [], count: e.count != null ? e.count : (e.rounds || []).length });

  // A ROUND RIOT SAYS THE PLAYER SAT OUT IS NO MISTAKE (8.8): its was_afk or
  // its stayed_in_spawn (riot-rounds.js), carried by reconcile as afk and
  // inSpawn (sat-out.js). Every list below counts the rounds the player
  // played: the mistakes, the strengths and the misses (8.8). The misses
  // counted every round, so the AFK round on the real Split came back as a
  // second miss under the same cause as a played one.
  const played = rows.filter((r) => !satOut(r));
  const mDeaths = played.filter((r) => r.died);
  const mVerified = played.filter((r) => r.verified);

  // ── Mistakes ──────────────────────────────────────────────────────────────
  // First to die. Every player is first sometimes; a Duelist's job makes it
  // more common, so the floor is higher for one.
  // A first death a teammate traded leaves the round four against four, not
  // four against five (8.7.2): only the untraded ones count, and a Duelist,
  // whose job is first contact, is told how to take it, never to stop.
  const firstRows = mVerified.filter((r) => r.firstDeath && r.traded !== true);
  const firsts = firstRows.map((r) => r.n);
  const fdFloor = role === 'Duelist' ? 0.25 : 0.15;
  const fdClears = (n) => n >= 3 && n >= mVerified.length * fdFloor;
  if (fdClears(firsts.length)) {
    // Mostly on defence, for any role (Nov 2026, the coaching audit): there
    // the attackers have to come, so the first duel is no Duelist's job either.
    const defenceMost = firstRows.filter((r) => r.side === 'defending').length * 2 > firstRows.length;
    // What it left the team, only where every one of those rounds stood five
    // a side (9.2.3, uneven): with an enemy gone they were level after it.
    const left = firstRows.some((r) => r.uneven === true) ? '.' : ', so your team played those rounds a player down.';
    push(out.mistakes, {
      key: 'first-death', title: 'First to die',
      detail: `You were the first player down and nobody traded it in ${plural(firsts.length, 'round')}, ${roundList(firsts)}${left}`,
      rounds: firsts, weight: WEIGHT['first-death'], untradedOnly: true,
      fix: defenceMost
        ? 'On defence, hold your first angle from a spot a teammate also covers or you can step back from, and take one look for information instead of the round\'s first duel.'
        : role === 'Duelist'
          ? 'Take first contact only when a teammate is close enough to swing the moment you fire, and only after the flash or the smoke has landed.'
          : 'Let a teammate or your utility make first contact. Take the second fight, the one you can trade.',
      target: targetLine(`first to die and not traded in ${plural(firsts.length, 'round')}`, floorOf(fdClears)),
    });
  }

  // Died with the team ahead in numbers, and the round was lost. A traded
  // death keeps the advantage (4 against 3 becomes 3 against 2), so it is not
  // one given back (8.7.2). In a round whose five a side standing Riot's
  // record proves wrong or cannot rule out (9.2.3, uneven), only where the
  // enemy alone may be short, whose counted lead is a real one: after a
  // teammate left, a round that stood 3 against 3 read as one given back.
  const thrown = mVerified.filter((r) => gaveBack(r) === true);
  if (thrown.length >= 2) {
    // The fix by the side and the plant of those rounds (advantageFix): on
    // attack before the plant, waiting loses the round to the clock, so the
    // fix there is to take the site together and plant, never to hold.
    push(out.mistakes, {
      key: 'lost-advantage', title: 'Gave back the advantage',
      detail: `In ${roundList(thrown.map((r) => r.n))} your team was up in numbers when you died, and the round was lost.`,
      rounds: thrown.map((r) => r.n), weight: WEIGHT['lost-advantage'], untradedOnly: true,
      fix: advantageFix(thrown),
      target: targetLine(`gave back the advantage in ${plural(thrown.length, 'round')}`, 2),
    });
  }

  // Nobody traded the death. Needs the feed, so only rounds where it spoke,
  // and never a death as the last player alive (8.7.2): nobody could trade a
  // clutch, so it says nothing about the player's spacing.
  const knownTrade = mDeaths.filter((r) => typeof r.traded === 'boolean' && !diedAlone(r));
  const untraded = knownTrade.filter((r) => r.traded === false);
  /*
   * ALONE, OR CLOSE AND NOT TRADED (8.8). "Died where nobody could trade" was
   * the title of every untraded death, and on the real Split Riot has a
   * teammate close (mateNear, under 1500 units) in 6 of them: somebody could
   * have traded those. So the floor is still read on every untraded death,
   * whether the habit is there at all, and the deaths are then told apart:
   * Riot's far, or no distance known (a round with no positions, a review
   * from before 8.7.9), and a teammate close.
   *
   * ONE KEY FOR THE HABIT (8.8 review). The close deaths were their own entry,
   * 'untraded-close', for a while, and every reader of the trade habit looks
   * at 'untraded' only: the review's focus lever and its rule (match-review.js
   * focusLever, leverOf, leverRule4 read the N of M in its detail), Ask
   * Coach's two weakest, the Verdict, and the library's repeats (patterns,
   * input.recurring). Split, 8 untraded deaths of 10 with 6 close became an
   * 'untraded' entry of 2, under its own floor of 3, the trade lever was lost
   * and the prompt said never to make trading the focus. So 'untraded' keeps
   * the whole count, rounds and floor; the split is in its title, its detail,
   * its fix and two fields, close (a count) and closeRounds.
   *
   * ONE TITLE (9.1, mistake-titles.js). Until 9.1 a match where no death had a
   * teammate close kept the old title, "Died where nobody could trade", and
   * one where any had was "Deaths nobody traded": one key under two names,
   * which the library and Home showed as two habits side by side. It is
   * "Deaths nobody traded" either way, true of the count whatever the
   * distance, and a review saved under the old title is shown under this one
   * (todaysEntry, repeatTitle).
   */
  const untradedClears = (n) => n >= 3 && n * 10 >= knownTrade.length * 6;
  if (untradedClears(untraded.length)) {
    const close = untraded.filter((r) => r.mateNear === 'close');
    const closeRounds = close.map((r) => r.n);
    const of = plural(knownTrade.length, 'death');
    const closeTail = !close.length ? '.'
      : `, and in ${close.length === 1 ? 'one' : close.length} of them a teammate was close, ${roundList(closeRounds)}.`;
    push(out.mistakes, {
      key: 'untraded', title: TITLES.untraded,
      detail: `${untraded.length} of your ${of} went unanswered: no teammate killed your killer within five seconds${closeTail}`,
      rounds: untraded.map((r) => r.n), weight: WEIGHT.untraded, untradedOnly: true, of: knownTrade.length,
      close: close.length, closeRounds,
      fix: close.length * 2 >= untraded.length
        ? 'When a teammate is near, fight where they can see whoever shoots you, a step to their side, never in front of them or on their line.'
        : 'Before you take a fight, glance at the minimap for your nearest teammate, and if nobody is within a few steps, move toward them first.',
      target: targetLine(`${untraded.length} of your ${of} went untraded`, floorOf(untradedClears)),
    });
  }

  // Early deaths. A Duelist entering dies early by design, so for one this
  // needs to be most of their deaths before it reads as a habit.
  const early = mDeaths.filter((r) => r.early);
  const earlyShare = role === 'Duelist' ? 0.7 : 0.4;
  const earlyClears = (n) => n >= 3 && n >= mDeaths.length * earlyShare;
  if (earlyClears(early.length)) {
    push(out.mistakes, {
      key: 'early', title: 'Dying in the first 30 seconds',
      detail: `${early.length} of your ${plural(mDeaths.length, 'death')} came in the first 30 seconds, before any plant.`,
      rounds: early.map((r) => r.n), weight: WEIGHT.early,
      fix: 'In the first 30 seconds, take only fights the enemy walks into: hold a covered spot or use one ability for information until your team has contact.',
      target: targetLine(`${early.length} of your ${plural(mDeaths.length, 'death')} came in the first 30 seconds`, floorOf(earlyClears)),
    });
  }

  // Fights taken on low health (LOW_HP), among the deaths whose health was
  // read. Never a death as the last player alive (8.7.2, as the trades): with
  // nobody left to fall back to, the fight was the round's. Never a death no
  // enemy made (deathBy, the spike, their own utility, a teammate). Twice at
  // least, and a quarter of the deaths with a health read.
  const hpKnown = mDeaths.filter((r) => hpOf(r) !== null && !diedAlone(r) && !r.deathBy);
  const hurt = hpKnown.filter((r) => hpOf(r) <= LOW_HP);
  const hurtClears = (n) => n >= 2 && n * 4 >= hpKnown.length;
  if (hurtClears(hurt.length)) {
    const ofRead = `${plural(hpKnown.length, 'death')} the coach read your health before`;
    const shown = hurt.slice(0, 6).map((r) => hpOf(r));
    const hp = shown.length === 1 ? `${shown[0]}` : `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`;
    push(out.mistakes, {
      key: 'low-health', title: 'Fights taken on low health',
      detail: `In ${hurt.length} of the ${ofRead}, you went into the fight on ${LOW_HP} health or less, ${roundList(hurt.map((r) => r.n))}, `
        + `at ${hp} health${hurt.length > shown.length ? ' among them' : ''}.`,
      rounds: hurt.map((r) => r.n), weight: WEIGHT['low-health'], of: hpKnown.length,
      fix: 'When you are hurt, give the angle up: fall back to a teammate and play for the trade or the clock, and never open a new fight until you have healed or the round needs you.',
      target: targetLine(`${hurt.length} of the ${ofRead} came on ${LOW_HP} health or less`, floorOf(hurtClears)),
    });
  }

  // The same place: Riot's where its record places the death, the screen's
  // only in a round it has none for (8.7.10, valorant-review.js deathPlace,
  // the same rule, written here because that file requires this one).
  const placeOf = (r) => (r.verified && typeof r.riotSpot === 'string' && r.riotSpot ? r.riotSpot
    : typeof r.deathSpot === 'string' && r.deathSpot ? r.deathSpot : null);
  // A whole site, or Mid or a spawn side, is never the spot (isArea): it is
  // counted among the deaths the coach could place, never as a place of its own.
  const spots = new Map();
  for (const r of mDeaths) {
    const place = placeOf(r);
    if (!place || isArea(place)) continue;
    const k = place.toLowerCase();
    const e = spots.get(k) || { name: place, rounds: [] };
    e.rounds.push(r.n);
    spots.set(k, e);
  }
  const placed = mDeaths.filter((r) => placeOf(r)).length;
  const top = [...spots.values()].sort((a, b) => b.rounds.length - a.rounds.length)[0];
  const spotClears = (n) => n >= 3 && n * 10 >= placed * 3;
  if (top && spotClears(top.rounds.length)) {
    push(out.mistakes, {
      key: 'same-spot', title: `${SPOT_TITLE}${top.name}`,
      detail: `${top.rounds.length} of the deaths the coach could place were at ${top.name}, ${roundList(top.rounds)}. `
        + 'They know you play there.',
      rounds: top.rounds, weight: WEIGHT['same-spot'], place: top.name,
      fix: `After a death at ${top.name}, change one thing the next time you play it, the spot, the timing, or an ability before you show yourself, `
        + 'because the enemy who killed you there is already aimed at it.',
      target: targetLine(`${plural(top.rounds.length, 'death')} at ${top.name}`, floorOf(spotClears)),
    });
  }

  // The same killer, three times and a quarter of the deaths.
  const byKiller = new Map();
  for (const r of mDeaths) if (r.killerAgent) byKiller.set(r.killerAgent, [...(byKiller.get(r.killerAgent) || []), r.n]);
  const topKiller = [...byKiller.entries()].sort((a, b) => b[1].length - a[1].length)[0];
  const killerClears = (n) => n >= 3 && n * 4 >= mDeaths.length;
  if (topKiller && killerClears(topKiller[1].length)) {
    const agent = topKiller[0];
    // WITH A LONG GUN (Nov 2026, the coaching audit): an enemy who won twice
    // or more with the Operator, the Outlaw or the Marshal holds a line, and
    // the fix is how to cross it. Riot's weapon of each of those deaths; the
    // one used most is named.
    const guns = new Map();
    for (const r of mDeaths) {
      if (r.killerAgent !== agent || typeof r.weapon !== 'string' || !SNIPERS.has(r.weapon.trim().toLowerCase())) continue;
      const w = r.weapon.trim();
      guns.set(w, (guns.get(w) || 0) + 1);
    }
    const sniped = [...guns.values()].reduce((a, b) => a + b, 0);
    const gun = [...guns.entries()].sort((a, b) => b[1] - a[1])[0];
    push(out.mistakes, {
      key: 'same-killer', title: `${agent} kept winning`,
      detail: `${agent} killed you ${times(topKiller[1].length)}, ${roundList(topKiller[1])}.`,
      rounds: topKiller[1], weight: WEIGHT['same-killer'], agent,
      fix: sniped >= 2 && gun
        ? `Their ${agent} killed you with the ${gun[0]}: cross that line only behind a smoke or a flash, or take another route.`
        : `Note where their ${agent} killed you, and meet them there next time with a teammate swinging beside you or an ability first.`,
      target: targetLine(`${agent} killed you ${times(topKiller[1].length)}`, floorOf(killerClears)),
    });
  }

  // The coach's look at the deaths: a cause from the closed list, twice or more.
  const byCause = new Map();
  const causeRows = new Map();
  for (const r of mDeaths) {
    const c = r.forensics && r.forensics.cause;
    if (!c || !isAvoidable(c)) continue;
    byCause.set(c, [...(byCause.get(c) || []), r.n]);
    causeRows.set(c, [...(causeRows.get(c) || []), r]);
  }
  for (const [cause, ns] of byCause) {
    if (ns.length < 2) continue;
    push(out.mistakes, {
      key: `cause:${cause}`, title: causeTitle(cause, ns.length),
      detail: `The coach looked at the moment before ${plural(ns.length, 'death')} and saw the same thing: `
        + `${CAUSES[cause].detail}, ${roundList(ns)}.`,
      rounds: ns, weight: CAUSE_WEIGHT, judged: true, fix: causeFix(cause, causeRows.get(cause)),
      target: targetLine(`the coach's look saw this in ${plural(ns.length, 'death')}`, 2),
    });
  }

  // Shots landing below the head, from Riot's hits over the match (HS_USUAL).
  const hits = hitsOf(opts.hits);
  if (hits && hits.total >= HS_HITS_MIN) {
    const pct = Math.round((hits.head * 100) / hits.total);
    const line = hsLine(opts.band);
    if (pct <= line) {
      push(out.mistakes, {
        key: 'low-headshots', title: 'Shots landing below the head',
        detail: `${hits.head} of your ${hits.total} hits were to the head, ${pct} percent.`,
        rounds: [], count: 1, weight: WEIGHT['low-headshots'], pct, line,
        fix: 'Move with your crosshair at head height on the edge of the next corner you will clear, so the first bullet lands without a drag up.',
        target: `This match: ${pct} percent of your hits went to the head. Next match, this goes away at ${line + 1} percent or more.`,
      });
    }
  }

  // Ranked by weight and count, the count capped (RANK_CAP). Stable, so a tie
  // keeps the order above.
  out.mistakes.sort((a, b) => rankOf(b) - rankOf(a));

  // ── Strengths ─────────────────────────────────────────────────────────────
  // FLOORS FOR THE MATCH THAT WAS PLAYED. They were counts sized for 24 rounds,
  // and the player's 7 round Sunset swiftplay, twice as many kills as deaths,
  // a combat score over their own Duelist average, a four kill round and the
  // first kill in two rounds, came back with no strength at all, under three
  // mistakes. A count is now a share of the rounds, never under two
  // (shareFloor); one round of four kills is a multi kill round on its own; and
  // the scoreboard itself can be the strength.
  const openers = mVerified.filter((r) => r.firstKill).map((r) => r.n);
  if (openers.length >= shareFloor(mVerified.length)) {
    push(out.strengths, {
      key: 'first-kill', title: 'Opened rounds',
      detail: `You got the first kill of the round ${times(openers.length)}, ${roundList(openers)}.`,
      rounds: openers,
    });
  }
  const multi = mVerified.filter((r) => typeof r.kills === 'number' && r.kills >= 3);
  const big = multi.filter((r) => r.kills >= 4);
  if (multi.length >= 2 || big.length) {
    const one = multi.length === 1 ? multi[0] : null;
    push(out.strengths, {
      key: 'multi-kill', title: 'Multi kill rounds',
      detail: one
        ? `${plural(one.kills, 'kill')} in round ${one.n}${one.kills >= 5 ? ', an ace' : ''}.`
        : `Three or more kills in ${plural(multi.length, 'round')}, ${roundList(multi.map((r) => r.n))}.`,
      rounds: multi.map((r) => r.n),
    });
  }
  const tradeRounds = mVerified.filter((r) => typeof r.trades === 'number' && r.trades > 0);
  const tradeCount = tradeRounds.reduce((a, r) => a + r.trades, 0);
  if (tradeCount >= shareFloor(mVerified.length)) {
    push(out.strengths, {
      key: 'trades', title: 'Traded your teammates',
      detail: tradesDetail(tradeCount),
      rounds: tradeRounds.map((r) => r.n), count: tradeCount,
    });
  }
  // WON AS THE LAST ONE STANDING NEEDS THE PLAYER STANDING AT THE END (9.1,
  // the AI audit): riot-rounds.js marks a clutch from the moment the player
  // is the last one up, and the round's winner fills in `won`, so a player
  // who planted alone, died, and saw the spike go off had "Won as the last
  // one standing" (Split, 4 Oct, round 12). A clutch is credited only where
  // Riot's record says the player did not die in the round (clutchWonAlive).
  const clutchWon = mVerified.filter(clutchWonAlive);
  if (clutchWon.length >= 1) {
    push(out.strengths, {
      key: 'clutch', title: 'Won as the last one standing',
      // "Round 4, one against 1." read as a one against one whatever the
      // number, so it says the player was alone, and against how many.
      detail: clutchWon.map((r) => `Round ${r.n}, ${alone(r.clutch.vs)}`).join('. ') + '.',
      rounds: clutchWon.map((r) => r.n),
    });
  }
  const decided = played.filter((r) => r.result && r.side);
  const post = decided.filter((r) => aliveAtPlant(r) && r.side === 'attacking');
  const postWon = post.filter((r) => r.result === 'won');
  if (post.length >= 3 && postWon.length * 10 >= post.length * 6) {
    push(out.strengths, {
      key: 'postplant', title: 'Closed out post plants',
      // Only the rounds the player was alive in at the plant, and it says so (9.1, the AI audit).
      detail: `Won ${postWon.length} of ${post.length} attack rounds you were alive in once the spike was down.`,
      rounds: postWon.map((r) => r.n),
    });
  }
  const retakes = decided.filter((r) => aliveAtPlant(r) && r.side === 'defending');
  const retakeWon = retakes.filter((r) => r.result === 'won');
  if (retakes.length >= 3 && retakeWon.length * 2 >= retakes.length) {
    push(out.strengths, {
      key: 'retake', title: 'Won retakes',
      detail: `Won ${retakeWon.length} of ${retakes.length} defence rounds you were alive in after they planted.`,
      rounds: retakeWon.map((r) => r.n),
    });
  }
  // Survival, only where Riot says who lived: the screen cannot.
  const lived = mVerified.filter((r) => !r.died);
  if (mVerified.length >= 6 && lived.length * 10 >= mVerified.length * 4) {
    push(out.strengths, {
      key: 'survived', title: 'Stayed alive',
      detail: `You survived ${lived.length} of ${plural(mVerified.length, 'round')}.`,
      rounds: lived.map((r) => r.n),
    });
  }
  // THE SCOREBOARD, once Riot's is in: half again as many kills as deaths
  // with eight kills at least, or a combat score a tenth above the player's
  // own average in the role (valorant-review.js against, three matches at
  // least). A few points above an average is a coin flip; the average beside
  // a K/D that clears is said whenever the match beat it.
  const sl = opts.scoreline || null;
  const kills = sl && typeof sl.kills === 'number' ? sl.kills : null;
  const died = sl && typeof sl.deaths === 'number' ? sl.deaths : null;
  const kd = kills !== null && died !== null && kills >= KD_KILLS && (died === 0 || kills / died >= KD_STRONG);
  const acs = (opts.against || []).find((a) => a && a.label === 'ACS' && typeof a.value === 'number'
    && typeof a.baseline === 'number' && a.baseline > 0 && a.value > a.baseline);
  if (kd || (acs && acs.value >= acs.baseline * ACS_ABOVE)) {
    const said = [];
    if (kd) said.push(`${plural(kills, 'kill')} against ${plural(died, 'death')}`);
    if (acs) {
      said.push(`${acs.value} combat score a round against your ${role ? `${role} ` : ''}average of ${acs.baseline}, `
        + `over ${plural(acs.games, 'match', 'matches')}`);
    }
    push(out.strengths, {
      key: 'scoreline', title: 'Strong scoreline', detail: `${said.join(', and ')}.`, rounds: [], count: 1,
    });
  }

  // ── Missed ────────────────────────────────────────────────────────────────
  const heldUlt = mDeaths.filter((r) => r.ultAtDeath === 'ready');
  if (heldUlt.length >= 1) {
    push(out.missed, {
      key: 'ult-held', title: 'Died holding your ultimate',
      detail: `Your ultimate was ready when you died in ${roundList(heldUlt.map((r) => r.n))}.`,
      fix: 'Check your ultimate at every buy phase and plan the round it goes in.',
      rounds: heldUlt.map((r) => r.n),
    });
  }
  if (thrown.length === 1) {
    const r = thrown[0];
    push(out.missed, {
      key: 'lost-advantage', title: 'An advantage given back',
      // The lead without its numbers in an uneven round: theirs is one too many.
      detail: r.uneven === true ? `Round ${r.n}: your team was up in numbers when you died, and the round was lost.`
        : `Round ${r.n}: ${r.aliveAtDeath.mates} against ${r.aliveAtDeath.enemies} when you died, and the round was lost.`,
      // The fix for its side and plant, as the repeated one's (advantageFix).
      rounds: [r.n], untradedOnly: true, fix: advantageFix([r]),
    });
  }
  const clutchLost = mVerified.filter((r) => r.clutch && r.clutch.won === false && r.clutch.vs === 1);
  if (clutchLost.length >= 1) {
    push(out.missed, {
      key: 'one-v-one', title: 'One against one, lost',
      detail: `${roundList(clutchLost.map((r) => r.n))}: the round came down to you and one of them.`,
      rounds: clutchLost.map((r) => r.n),
      fix: 'When the round comes down to you and one enemy, check the spike and the clock first: with time on your side hold a covered angle '
        + 'and make them come, without it find them by sound before you peek.',
    });
  }
  if (post.length >= 3 && postWon.length * 10 < post.length * 4) {
    push(out.missed, {
      key: 'postplant-lost', title: 'Post plants that slipped',
      detail: `Won only ${postWon.length} of ${post.length} attack rounds you were alive in with the spike down.`,
      fix: 'After the plant, watch the spike from cover on a different line from your teammates, and peek only when you hear the defuse start.',
      rounds: post.filter((r) => r.result === 'lost').map((r) => r.n),
    });
  }
  // The coach's better play for each death it looked at, as a miss per round.
  for (const r of mDeaths) {
    const f = r.forensics;
    if (!f || !f.better || !isAvoidable(f.cause)) continue;
    if ((byCause.get(f.cause) || []).length >= 2) continue;   // already a repeated mistake
    push(out.missed, {
      // The title is the cause alone, never the round: the library counts this
      // key across matches, and "Round 3" means nothing in the next one. One
      // death, so the cause in the singular (8.4.1), as its round's chip says it.
      key: `cause:${f.cause}`, title: causeTitle(f.cause, 1),
      detail: `Round ${r.n}: ${f.what || f.better}`, fix: f.better, rounds: [r.n], judged: true,
    });
  }
  return out;
}

const fmt = (v) => (Math.abs(v) >= 1000 ? Math.round(v).toLocaleString('en-US') : String(Math.round(v * 100) / 100));

/**
 * League of Legends, from the computed review: the skills the grader judged
 * against the player's own baseline, and the death story the recorder saw.
 */
function lol(review) {
  const out = { mistakes: [], strengths: [], missed: [] };
  if (!review) return out;
  const lessons = require('./lol-lessons');
  for (const s of review.scored || []) {
    const m = lessons.metric(s.metric);
    const label = (m && m.label) || s.skill;
    const detail = typeof s.measured === 'number' && typeof s.baseline === 'number'
      ? `${label}: ${fmt(s.measured)} this game, against your average of ${fmt(s.baseline)}.` : label;
    const entry = { key: `skill:${s.skill}`, title: label, detail, rounds: [], count: 1 };
    if (s.verdict === 'pass') out.strengths.push(entry);
    else if (s.verdict === 'fail') out.mistakes.push({ ...entry, weight: 2 });
  }
  const f = review.fights || {};
  const total = typeof f.deaths === 'number' ? f.deaths : 0;
  if (total >= 3 && (f.caughtAlone || 0) * 10 >= total * 4) {
    out.mistakes.push({ key: 'caught-alone', title: 'Caught alone',
      detail: `${f.caughtAlone} of your ${plural(total, 'death')} happened with no ally dying anywhere near.`, rounds: [], count: f.caughtAlone, weight: 3 });
  }
  if (total >= 3 && (f.joinedLost || 0) * 10 >= total * 4) {
    out.mistakes.push({ key: 'joined-lost', title: 'Walked into lost fights',
      detail: `${f.joinedLost} of your ${plural(total, 'death')} came after an ally had already died there.`, rounds: [], count: f.joinedLost, weight: 2.5 });
  }
  out.mistakes.sort((a, b) => b.weight * b.count - a.weight * a.count);
  const o = review.objectives || {};
  const lost = (o.dragonsAgainst || 0) + (o.baronsAgainst || 0);
  if (lost >= 3) {
    // "2 dragons and 1 barons" and "3 dragons and 0 barons" both reached the
    // list: the recorder fills both counts, so a zero is left out of the
    // sentence rather than read out.
    const took = [[o.dragonsAgainst, 'dragon'], [o.baronsAgainst, 'baron']]
      .filter(([n]) => n > 0).map(([n, what]) => plural(n, what));
    out.missed.push({ key: 'objectives-lost', title: 'Objectives conceded',
      detail: `The enemy took ${took.join(' and ')}.`, rounds: [], count: lost });
  }
  return out;
}

/**
 * A REPEAT ACROSS MATCHES IS NOT ONE MATCH'S TITLE. Two entries are named
 * from one match's specifics: "Dying at A Site" and "Skye kept winning".
 * Counted across matches under the newest one's title, "Dying at B Main, in 3
 * of your last 3" was printed when only one of those deaths was at B Main.
 * This is the title and fix a count across matches may carry: the newest
 * specific one when every sighting names the same place or agent, otherwise
 * one that is true of all of them.
 *
 * @param key        the insight key
 * @param list       'mistakes' | 'strengths' | 'missed' (no title depends on it now; kept for the callers)
 * @param newest     the newest sighting ({ title, fix })
 * @param specifics  the distinct places or agents its sightings named (case folded)
 */
function repeatTitle(key, list, newest, specifics) {
  const one = specifics && specifics.size <= 1;
  if (key === 'same-spot' && !one) {
    return { title: 'Dying at the same spot', fix: 'Change your position each round, or play one step off where they expect you.' };
  }
  if (key === 'same-killer' && !one) {
    return { title: 'One enemy agent kept winning',
      fix: 'Track where their strongest player plays, then fight them with a teammate or with utility, never alone.' };
  }
  // A cause counted across matches is two of it at least, so its plural
  // (8.4.1), whatever the newest match's own count: one look's miss is "Repeek".
  const cause = String(key || '').startsWith('cause:') ? String(key).slice('cause:'.length) : null;
  if (cause && CAUSES[cause]) return { title: causeTitle(cause, 2), fix: newest.fix || null };
  // In today's words (mistake-titles.js): Wrapped names a key by a sighting
  // the year record kept as it was saved.
  return { title: todaysTitle(key, newest.title), fix: newest.fix || null };
}

/**
 * The place or agent an entry is named after, case folded, or null. A place
 * is a place on one map (A Site exists on nearly every map), so the map the
 * match was played on is part of it.
 */
function specificOf(e, map) {
  if (!e) return null;
  if (e.key === 'same-spot') {
    const place = String(e.place || e.title || '').trim().toLowerCase();
    return place ? `${String(map || '').trim().toLowerCase()}:${place}` : null;
  }
  if (e.key === 'same-killer') return String(e.agent || e.title || '').trim().toLowerCase() || null;
  return null;
}

// ── Riot's record alone ─────────────────────────────────────────────────────

/**
 * WHAT RIOT'S RECORD SHOWS, in the order it is read: every key a match graded
 * from Riot's record alone can count, under a title that says what was counted
 * and claims nothing Riot does not record. "Died where nobody could trade"
 * was the title of the deaths no teammate answered within five seconds, and
 * "Gave back the advantage" of the deaths with the team ahead in a round that
 * was lost: Riot saw the count, never the reason. The key stays, because the
 * library counts by it; only the title is the fact's.
 *
 * A KEY WITH NO TITLE HERE IS NO FACT, and asFacts leaves it out. A death spot
 * and the ultimate are the screen's, the coach's look at a death is a
 * judgement, and a new insight reaches a Riot only review once it has a title
 * true of its count.
 */
const newCount = (e) => !!(e && (e.untradedOnly === true || /\bnobody traded it\b/.test(String(e.detail || ''))));
const FACTS = [
  ['first-kill', 'Kills in the first fight'],
  // Since 8.7.2 a traded death leaves these three counts, and a death as the
  // last one alive leaves the untraded one (untradedOnly, above): a title by
  // key said "First to die in the round = 4" where Riot has 7. A count saved
  // before keeps the title it was made for.
  ['first-death', (e) => (newCount(e) ? 'First to die and not traded' : 'First to die in the round')],
  ['multi-kill', 'Rounds with three or more kills'],
  ['trades', 'Kills that traded a teammate'],
  ['untraded', (e) => (newCount(e) ? 'Deaths not traded, a teammate alive to trade' : 'Deaths not traded within five seconds')],
  ['early', 'Deaths in the first 30 seconds'],
  ['lost-advantage', (e) => (newCount(e) ? 'Died with your team ahead, untraded, round lost' : 'Died with your team ahead, round lost')],
  ['same-killer', (e) => (e.agent ? `Deaths to ${e.agent}` : 'Deaths to one agent')],
  ['clutch', 'Rounds won as the last one standing'],
  ['one-v-one', 'Rounds lost one against one'],
  ['postplant', 'Attack rounds after the plant'],
  ['postplant-lost', 'Attack rounds after the plant'],
  ['retake', 'Defence rounds after their plant'],
  ['survived', 'Rounds survived'],
];
const FACT_TITLE = new Map(FACTS);
const FACT_ORDER = FACTS.map(([key]) => key);

/**
 * THE CLUTCH LINE AS IT WAS WRITTEN BEFORE 8.2, "Round 4, one against 1.",
 * which read as a one against one whatever the number. A saved review keeps
 * it, so it is put in today's words wherever one is shown.
 */
const CLUTCH_RE = /\bone against (\d+)/;
const clutchWords = (text) => String(text).replace(new RegExp(CLUTCH_RE.source, 'g'), (_m, n) => alone(n));
/*
 * THE TRADES LINE AS IT WAS WRITTEN BEFORE 8.4.1, "You killed the player who
 * had just killed a teammate twice.", which read as the enemy killing a
 * teammate twice (tradesDetail). A saved review keeps it, so it is put in
 * today's words wherever one is shown, its facts and the patterns included.
 */
const TRADES_RE = /^You killed the player who had just killed a teammate (once|twice|(\d+) times)\.$/;
const tradesWords = (text) => {
  const m = TRADES_RE.exec(String(text));
  return m ? tradesDetail(m[1] === 'once' ? 1 : m[1] === 'twice' ? 2 : Number(m[2])) : text;
};
// "Won only 1 of 4" is a miss's verdict on a number, and the fact is the number.
const ONLY_RE = /\bWon only (\d+)/;

/**
 * One entry as a fact: its key, its counted detail and its rounds, under the
 * title by key, and no fix, because a fact is not a mistake. Null for an entry
 * that is no fact.
 */
function factsView(e) {
  if (!e || !e.key || e.judged) return null;
  const title = FACT_TITLE.get(String(e.key));
  if (!title) return null;
  let detail = String(e.detail || '');
  if (e.key === 'clutch') detail = clutchWords(detail);
  if (e.key === 'trades') detail = tradesWords(detail);
  if (e.key === 'postplant-lost') detail = detail.replace(ONLY_RE, 'Won $1');
  const rounds = Array.isArray(e.rounds) ? e.rounds.slice() : [];
  return {
    key: e.key, title: typeof title === 'function' ? title(e) : title, detail, rounds,
    count: typeof e.count === 'number' ? e.count : rounds.length,
    ...(e.agent ? { agent: e.agent } : {}),
    // Carried, so a fact made again from a fact keeps its title (above).
    ...(e.untradedOnly === true ? { untradedOnly: true } : {}),
    ...(typeof e.of === 'number' ? { of: e.of } : {}),
  };
}

/**
 * A Riot only review's insights: three empty lists, and its facts in the order
 * FACTS reads them. Made from a fresh count's three lists, from the lists a
 * review saved before 8.2 kept, or from facts already made, and the same facts
 * come out every way (test:riotreview holds them equal on the real match).
 */
function asFacts(ins) {
  const i = ins || {};
  const from = Array.isArray(i.facts) ? i.facts : [...(i.mistakes || []), ...(i.strengths || []), ...(i.missed || [])];
  const facts = [];
  for (const e of from) {
    const f = factsView(e);
    // One fact a key: 'lost-advantage' is a mistake from two rounds and a miss
    // from one, never both.
    if (f && !facts.some((x) => x.key === f.key)) facts.push(f);
  }
  facts.sort((a, b) => FACT_ORDER.indexOf(a.key) - FACT_ORDER.indexOf(b.key));
  return { mistakes: [], strengths: [], missed: [], facts };
}

/**
 * The lists a review gives when matches are counted together: the patterns,
 * the breakdown's repeats and the weekly report. A REVIEW GRADED FROM RIOT'S
 * RECORD ALONE GIVES NONE. Its counts are facts about one match, not habits,
 * and counted as habits they made Home's "most repeated mistake" mostly a
 * quote from matches Occlara never saw. One saved before 8.2 still holds three
 * lists, and gives none of them either.
 *
 * IN TODAY'S WORDS, like a review shown whole (valorant-review.js served()).
 * The patterns quote the latest match's line ("Latest match: ..."), and
 * straight from the file a review saved before 8.2 said "Round 4, one against
 * 1." there, the wording 8.2 changed because it read as a one against one.
 */
function countable(review) {
  const r = review || {};
  const ins = r.source === 'riot' ? {} : (r.insights || {});
  return inTodaysWords({ mistakes: ins.mistakes || [], strengths: ins.strengths || [], missed: ins.missed || [] });
}

/**
 * A recorded review's three lists in today's words: its clutch line, its
 * trades line (8.4.1), a cause's title by its own count, "Repeek" for one
 * look's miss where 8.4.0 saved "Repeeks", and a title a key no longer goes
 * by, "Deaths nobody traded" where it was saved as "Died where nobody could
 * trade" (9.1, mistake-titles.js). Nothing else changes.
 */
function inTodaysWords(ins) {
  if (!ins || typeof ins !== 'object') return ins;
  const fix = (list) => (Array.isArray(list) ? list.map(todaysEntry) : list);
  return { ...ins, mistakes: fix(ins.mistakes), strengths: fix(ins.strengths), missed: fix(ins.missed) };
}

function todaysEntry(e) {
  if (!e || typeof e !== 'object') return e;
  let out = todaysEntryTitle(e);
  const detail = String(e.detail || '');
  if (e.key === 'clutch' && CLUTCH_RE.test(detail)) out = { ...out, detail: clutchWords(detail) };
  if (e.key === 'trades' && TRADES_RE.test(detail)) out = { ...out, detail: tradesWords(detail) };
  const cause = typeof e.key === 'string' && e.key.startsWith('cause:') ? e.key.slice('cause:'.length) : null;
  const c = cause ? CAUSES[cause] : null;
  const count = typeof e.count === 'number' ? e.count : Array.isArray(e.rounds) ? e.rounds.length : null;
  // Only a title the list itself wrote: either form of this cause's.
  if (c && count && (e.title === c.title || e.title === c.one) && causeTitle(cause, count) !== e.title) {
    out = { ...out, title: causeTitle(cause, count) };
  }
  // The fix and the line can be the model's words (a cause's fix is the
  // look's `better`), and every reader of the lists shows them: Practice's
  // focus, the Patterns fix, the breakdown's "Repeated here" and the weekly
  // report. Spelt Practice and with no semicolon (plain-text.js, 9.1), here
  // once for all of them.
  for (const k of ['fix', 'detail']) {
    const was = out[k];
    if (typeof was !== 'string' || !was) continue;
    const now = practiceSpelling(noSemicolons(was));
    if (now !== was) out = { ...out, [k]: now };
  }
  return out;
}

/*
 * THE CHAINS COUNTED (Nov 2026, death-chain.js): every death's first mistake
 * and what made it worse, counted apart, so the repeated mistakes reflect
 * every mistake of a death and not its one label. Nothing here changes the
 * three lists above or the grade: it is its own count, shown beside them
 * (valorant-review.js withView, `review.context.chains`) and handed to the
 * narrative and Ask Coach as code's facts.
 *
 *   first  [{ kind, title, count, rounds }]  as a death's first mistake
 *   worse  [{ kind, title, count, rounds }]  as what made one worse
 *   main   the match's biggest repeat in a sentence, or null: the kind that
 *          was a mistake (first or worse) in the most rounds, twice at least,
 *          a cause before what a death cost, and the kind most often beside
 *          it in those same rounds, twice at least ("and in 4 of those ...").
 */
const CHAIN_COST = new Set(['first-death', 'gave-advantage', 'same-killer', 'untraded-close']);
function chainCounts(chains) {
  const dc = require('./death-chain');
  const list = (Array.isArray(chains) ? chains : []).filter((e) => e && Number.isInteger(e.n) && e.chain);
  const titleOf = (k) => (dc.KINDS[k] ? dc.KINDS[k].one : CAUSES[k] ? CAUSES[k].one : k);
  const tally = (pick) => {
    const m = new Map();
    for (const e of list) for (const k of pick(e.chain)) m.set(k, [...(m.get(k) || []), e.n]);
    return [...m.entries()].map(([kind, rounds]) => ({ kind, title: titleOf(kind), count: rounds.length, rounds }))
      .sort((a, b) => b.count - a.count || dc.WORSE_ORDER.indexOf(a.kind) - dc.WORSE_ORDER.indexOf(b.kind));
  };
  const first = tally((c) => (c.first ? [c.first.kind] : []));
  const worse = tally((c) => (c.worse || []).map((w) => w.kind));
  const kindsOf = (c) => [c.first && c.first.kind, ...(c.worse || []).map((w) => w.kind)].filter(Boolean);
  const all = tally(kindsOf);
  const firstCount = (k) => (first.find((x) => x.kind === k) || { count: 0 }).count;
  const pool = all.filter((x) => x.count >= 2);
  const top = pool.filter((x) => !CHAIN_COST.has(x.kind)).sort((a, b) => b.count - a.count || firstCount(b.kind) - firstCount(a.kind))[0]
    || pool.sort((a, b) => b.count - a.count)[0] || null;
  let main = null;
  let beside = null;
  if (top) {
    const these = list.filter((e) => top.rounds.includes(e.n));
    const co = new Map();
    for (const e of these) for (const k of new Set(kindsOf(e.chain))) if (k !== top.kind) co.set(k, (co.get(k) || 0) + 1);
    const best = [...co.entries()].filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1] || dc.WORSE_ORDER.indexOf(a[0]) - dc.WORSE_ORDER.indexOf(b[0]))[0];
    const gerund = (k) => dc.KINDS[k] ? dc.KINDS[k].gerund : dc.LOOK_GERUND[k] || titleOf(k).toLowerCase();
    main = `Your biggest repeat: ${gerund(top.kind)}, in ${plural(top.count, 'round')}, ${roundList(top.rounds)}`
      + (best ? `, and in ${best[1]} of those rounds also ${gerund(best[0])}.` : '.');
    if (best) beside = { kind: best[0], count: best[1] };
  }
  return { first, worse, main, mainKind: top ? top.kind : null, mainRounds: top ? top.rounds : [], beside };
}

module.exports = { chainCounts, CHAIN_COST, valorant, lol, roundList, repeatTitle, specificOf, WEIGHT, aliveAtPlant, shareFloor,
  factsView, asFacts, countable, inTodaysWords, tradesDetail, clutchWonAlive, CLUTCH_RE, ONLY_RE, TRADES_RE,
  RANK_CAP, rankOf, LOW_HP, hpOf, healthUnread, HS_USUAL, HS_BELOW, HS_HITS_MIN, hsLine, WHOLE_SITE, isArea, areaSpot, CAUSE_FIX, ADVANTAGE_FIX };
