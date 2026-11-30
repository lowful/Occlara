'use strict';

/**
 * WHO WAS AHEAD IN NUMBERS, WHERE A SIDE MAY HAVE BEEN SHORT OF FIVE (9.2.3,
 * docs/claude/riot-record.md, "A side short of five"). The standing at a death
 * counts five a side, and a round whose standing Riot's record proves wrong or
 * cannot rule out says `uneven`, with `short`: the most the five a side lead
 * may be too big (`mate`, our side short) and too small (`enemy`, theirs). It
 * is counted once, on the server (riot-rounds.js unevenRounds), and read here
 * alone, so the lists (insights.js), the grade (grade.js), a death's chain
 * (death-chain.js), Progress and the library's trends judge one death alike.
 *
 *   only theirs may be short  the team was ahead by at least what the count
 *                             says, so a counted lead is a real one, and a
 *                             level count may hide one
 *   ours may be short         a counted lead may be real or none at all
 *   an uneven round that does not say which side: one of either, never a guess
 *
 * The server's copy for what it checks itself is server/services/uneven.js,
 * since src/ never requires server/: test:deathchain holds the two equal.
 *
 * Pure.
 */

const { cardSatOut } = require('./sat-out');

const fin = (v) => typeof v === 'number' && Number.isFinite(v);
const count = (v) => Number.isInteger(v) && v >= 0 && v <= 4;

/** A round's `short` kept only as two whole counts, one of them above 0; else null. */
function shortKept(s) {
  return s && typeof s === 'object' && count(s.mate) && count(s.enemy) && s.mate + s.enemy > 0 ? { mate: s.mate, enemy: s.enemy } : null;
}

/** What an uneven round hands on to the next reader, { uneven, short }; nothing for any other round. */
function carried(x) {
  if (!x || x.uneven !== true) return {};
  const short = shortKept(x.short);
  return short ? { uneven: true, short } : { uneven: true };
}

/** The most the five a side lead may be off in this round, each way: none in a round that is not uneven. */
function shortOf(x) {
  if (!x || x.uneven !== true) return { mate: 0, enemy: 0 };
  return shortKept(x.short) || { mate: 1, enemy: 1 };
}

/** Whether our side's own count stands: every teammate it has alive was there. */
const oursWhole = (x) => shortOf(x).mate === 0;

/**
 * Whether the player's team was ahead in numbers: true, false, or null where
 * Riot's record cannot say. `alive` is the five a side standing, the player
 * among the mates, and `x` what carries the round's `uneven` and `short`.
 */
function aheadOf(alive, x) {
  if (!alive || !fin(alive.mates) || !fin(alive.enemies)) return false;
  const s = shortOf(x);
  const lead = alive.mates - alive.enemies;
  if (lead > 0 && s.mate === 0) return true;
  return lead + s.enemy > 0 ? null : false;
}

/**
 * Whether a death gave an advantage back: untraded (a traded death keeps it,
 * 8.7.2), in a lost round, the team ahead in numbers. True, false, or null
 * where the record cannot say the team was. `r` is a reconciled row.
 */
function gaveBack(r) {
  return r && r.died && r.result === 'lost' && r.traded !== true ? aheadOf(r.aliveAtDeath, r) : false;
}

/** The same of a saved round card, whose Riot facts sit under `riot`: never in a round the player sat out. */
function cardGaveBack(c) {
  const r = c && c.riot && typeof c.riot === 'object' ? c.riot : null;
  if (!r || cardSatOut(c)) return false;
  return gaveBack({ died: c.died, result: c.result, traded: r.traded, aliveAtDeath: r.alive, uneven: r.uneven, short: r.short });
}

/**
 * Whether a saved review holds a death that may have given an advantage back
 * and that no list could count, so its having none of them says nothing.
 */
const leadUnjudged = (review) => Array.isArray(review && review.rounds) && review.rounds.some((c) => cardGaveBack(c) === null);

/** Whether a saved review holds a round a side may have been short of five in: no clutch of it was counted (riot-rounds.js). */
const someUneven = (review) => Array.isArray(review && review.rounds) && review.rounds.some((c) => !!(c && c.riot && c.riot.uneven === true));

module.exports = { shortKept, carried, shortOf, oursWhole, aheadOf, gaveBack, cardGaveBack, leadUnjudged, someUneven };
