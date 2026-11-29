'use strict';

/**
 * Which map was actually being played, across a logged session.
 *
 * A session often covers several matches, and the obvious way to find the
 * boundaries is to watch the model's map read change. That is wrong, and the
 * logs say so plainly. Across five real sessions the model reported:
 *
 *     Sunset x119, Bind x3, Lotus x3      (one match, score 1-0 up to 12-5)
 *     Haven  x65,  Lotus x5, Bind x1      (one match, score 0-0 up to 4-4)
 *     Sunset x49,  Haven x6, Bind x1      (one match, score 0-0 up to 5-3)
 *
 * Every one of those sessions was a SINGLE map. Splitting on a map change would
 * have cut them into seven, nine and eight matches. This is the same failure the
 * map lock exists for, arriving here through the log rather than through a tip.
 *
 * So matches are not found from the map read at all. They are found from the
 * SCOREBOARD, because a new match starts at 0-0 and the score otherwise only
 * climbs. Within a match the map is then decided by two independent methods that
 * must agree:
 *
 *   1. the model's own reads, taken as a plurality over the whole match rather
 *      than frame by frame, so three bad frames cannot outvote a hundred good
 *      ones
 *   2. mapFromLabels, the rarity-weighted fingerprint built from the location
 *      names Valorant prints on screen, which is the more reliable of the two
 *      and is what the engine itself trusts over the model
 *
 * When they disagree the labels win, matching the engine, and the segment is
 * reported as unconfirmed so the interface can say so rather than assert it.
 */
const { __test } = require('./coaching-engine');
const { clockSeconds, isBuyPhase, BUY_MAX_LEFT } = require('../../shared/valorant-rounds');
const { countsSpectators } = require('../../shared/spectate-tells');
const { borrowedInto } = require('../../shared/death-frames');
const { filedRounds } = require('./death-reconcile');

// A map change with no score reset behind it needs this many consecutive frames
// AND an agreeing label fingerprint before it counts. The longest run of pure
// misreads measured in real logs is 2 (a session opened "Bind, Bind" on Sunset),
// so anything at or under that must never be able to create a segment.
const MIN_RUN = 5;

// The score total dropping by more than this is read as a new match. One point
// of slack absorbs a single misread digit; a real match reset drops by the whole
// scoreline, which in practice is far larger.
const RESET_DROP = 2;

const scoreTotal = (s) =>
  (s && typeof s.teamScore === 'number' && typeof s.enemyScore === 'number')
    ? s.teamScore + s.enemyScore : null;

/**
 * Frame indices where a new match begins, from the scoreboard alone.
 *
 * A drop needs TWO agreeing frames before it is believed, which is the rule the
 * engine's scoreboard continuity already uses: a single frame reading 0-0
 * mid-match is a misread, and treating it as a match boundary would split a game
 * in half every time the scoreboard was briefly unreadable.
 */
function matchStarts(records) {
  const starts = [0];
  let last = null;
  for (let i = 0; i < records.length; i++) {
    const t = scoreTotal(records[i].state);
    if (t == null) continue;                       // unreadable never splits
    if (last != null && t <= last - RESET_DROP) {
      const next = records.slice(i + 1).find((r) => scoreTotal(r.state) != null);
      const agrees = next && scoreTotal(next.state) >= t && scoreTotal(next.state) <= last - RESET_DROP;
      if (agrees) { starts.push(i); last = t; continue; }
      continue;                                    // lone low read, not a reset
    }
    last = t;
  }
  return starts;
}

/** The map for one span of frames, decided twice and cross-checked. */
function mapOf(records, from, to) {
  const span = records.slice(from, to + 1);

  const votes = new Map();
  for (const r of span) {
    const m = r.state && r.state.map;
    if (m) votes.set(m, (votes.get(m) || 0) + 1);
  }
  const ranked = [...votes.entries()].sort((a, b) => b[1] - a[1]);
  // A tie is not a plurality. Insertion order would otherwise pick a winner, and
  // "whichever map the model happened to name first" is not evidence.
  const tied = ranked.length > 1 && ranked[0][1] === ranked[1][1];
  const byModel = (ranked.length && !tied) ? ranked[0][0] : null;

  const labels = span.map((r) => r.state && r.state.locLabel).filter(Boolean);
  const fp = __test.mapFromLabels(labels) || {};
  const byLabel = fp.confident ? fp.map : null;

  // The labels are the better witness, so they decide when the two disagree.
  // Agreement is what "confirmed" means here, and it is reported rather than
  // assumed, because an interface that states the wrong map confidently is worse
  // than one that admits it is unsure.
  const map = byLabel || byModel;
  return {
    map,
    confirmed: !!(byLabel && byModel && byLabel === byModel),
    byModel,
    byLabel,
    votes: ranked.map(([m, n]) => ({ map: m, frames: n })),
    labels: new Set(labels).size,
  };
}

/**
 * Segments of a session, one per match, each with the map it was played on.
 *
 * Consecutive segments on the same map are merged, because a score reset within
 * one map is a new match but not a map change, and the timeline marks map
 * changes. A stretch at the Range (below) is a segment of its own, marked
 * `range: true`, never a match: `firstMatch` skips it.
 */
function segments(records) {
  const recs = Array.isArray(records) ? records : [];
  if (!recs.length) return [];

  // A stretch inside one match is no warm up (a killcam, a HUD the model could
  // not read): it is put back and the session cut again without it.
  let stretches = rangeStretches(recs);
  for (;;) {
    const out = cutAround(recs, stretches);
    const k = out.findIndex((s, n) => s.range && insideOneMatch(recs, out[n - 1], out[n + 1]));
    if (k < 0) return out;
    stretches = stretches.filter((r) => r.from !== out[k].from);
  }
}

// A frame nothing was read off: no map, no score, no callout.
const unread = (r) => { const s = (r && r.state) || {}; return !s.map && !s.locLabel && scoreTotal(s) == null; };

/** The Range stretches as segments of their own, each span between them cut into matches. */
function cutAround(recs, stretches) {
  const out = [];
  let at = 0;
  for (const r of [...stretches, { from: recs.length, to: recs.length - 1, end: true }]) {
    let from = r.from;
    if (from > at) {
      // Frames nothing was read off, before a stretch at the Range or after the
      // last one, belong to no match: as their own segment they were a match
      // with no map, the first one, which the death check took and so turned
      // every tracker match away for want of a map (9.2.2). They are the
      // Range's. Between a stretch and a match they are the match's, as before.
      const blank = recs.slice(at, from).every(unread);
      const prev = out[out.length - 1];
      if (blank && !r.end) from = at;
      else if (blank && prev && prev.range) prev.to = from - 1;
      else for (const seg of matchSegments(recs.slice(at, from))) out.push({ ...seg, from: seg.from + at, to: seg.to + at });
    }
    if (!r.end) out.push({ from, to: r.to, ...mapOf(recs, from, r.to), range: true });
    at = r.to + 1;
  }
  return out;
}

/**
 * Whether the segments either side of a Range stretch are one match: the same
 * map, and the score carrying on across it rather than dropping to a new
 * match's (matchStarts' rule). No scoreboard either side is no evidence, and
 * the stretch stands.
 */
function insideOneMatch(recs, before, after) {
  if (!before || !after || before.range || after.range || !before.map || before.map !== after.map) return false;
  let last = null;
  for (let i = before.to; i >= before.from && last == null; i--) last = scoreTotal(recs[i].state);
  let next = null;
  for (let i = after.from; i <= after.to && next == null; i++) next = scoreTotal(recs[i].state);
  return last != null && next != null && next > last - RESET_DROP;
}

// THE RANGE (9.2.2). The practice range is no match and has no scoreboard, and
// a session that opens there before a match is loaded (or goes there after
// one) is as common as warming up. Neither rule above sees the change: no score
// drops, since the Range shows none, and the labels never fingerprint the
// Range, so the model's reads of it were simply folded into the match. A long
// warm up then outvoted the match and the whole session, its match too, was
// named "Range", and the death check held Riot's record of the Haven match to
// "Range" and turned it away as another map.
//
// So the Range is believed on two witnesses of its own: the model reads it for
// a real run (MIN_RUN reads, unreadable frames between them tolerated) AND no
// frame of that run shows a score, which no frame at the Range can. A frame
// with a score or naming another map ends the run, and so do printed callouts
// that fingerprint a map. One stray "Range" read (a real session on the owner's
// PC opened with one before 17 reads of Haven) is far under the run and
// changes nothing.
// The model has written it "Range"; the game calls it the Range, its menu the
// Practice Range.
const RANGE_NAMES = new Set(['range', 'the range', 'practice range']);
const atRange = (m) => typeof m === 'string' && RANGE_NAMES.has(m.trim().toLowerCase());

/** The runs of frames at the Range, { from, to } each, from the first read of it to the last. */
function rangeStretches(recs) {
  const runs = [];
  let i = 0;
  while (i < recs.length) {
    const s = recs[i].state || {};
    if (!atRange(s.map) || scoreTotal(s) != null) { i++; continue; }
    let reads = 0;
    let last = i;
    let j = i;
    for (; j < recs.length; j++) {
      const sj = recs[j].state || {};
      if (scoreTotal(sj) != null || (sj.map && !atRange(sj.map))) break;
      if (atRange(sj.map)) { reads++; last = j; }
    }
    // A run the next one carries on across ONE scored frame is the same run:
    // a score needs two agreeing frames, matchStarts' rule, and a lone "0-0"
    // in a warm up used to split it, leaving the frame between, named "Range"
    // and no stretch, as the first match the death check took. Only when the
    // run after it is a real run of its own, so a match's first buy phase
    // frames (0-0, then the real session's one stray read) never join it.
    const prev = runs[runs.length - 1];
    const cut = prev && prev.brokeOn < recs.length ? (recs[prev.brokeOn].state || {}) : null;
    const lone = !!cut && scoreTotal(cut) != null && (!cut.map || atRange(cut.map));
    if (lone && reads >= MIN_RUN && recs.slice(prev.brokeOn + 1, i).every(unread)) {
      prev.to = last; prev.reads += reads; prev.brokeOn = j;
    } else {
      runs.push({ from: i, to: last, reads, brokeOn: j });
    }
    i = j > i ? j : i + 1;
  }
  return runs.filter((r) => {
    const labels = recs.slice(r.from, r.to + 1).map((x) => x.state && x.state.locLabel).filter(Boolean);
    const fp = __test.mapFromLabels(labels) || {};
    return r.reads >= MIN_RUN && !fp.confident;
  }).map((r) => ({ from: r.from, to: r.to }));
}

/** The matches of a span with no Range stretch in it, each with its map. */
function matchSegments(recs) {
  const starts = matchStarts(recs);
  const out = [];
  for (let i = 0; i < starts.length; i++) {
    const from = starts[i];
    const to = (i + 1 < starts.length ? starts[i + 1] - 1 : recs.length - 1);
    const seg = { from, to, ...mapOf(recs, from, to) };

    // A map change with no scoreboard behind it. Believed only when the read
    // holds for a real run AND the labels in that run agree, so the two
    // witnesses are still both required.
    const prev = out[out.length - 1];
    if (prev && prev.map && seg.map && prev.map === seg.map) { prev.to = seg.to; continue; }
    out.push(seg);
  }

  return splitOnSustainedChange(recs, out);
}

/**
 * Catch a genuine map change the scoreboard missed, without letting a flicker
 * through. Requires a run of at least MIN_RUN frames naming the new map AND the
 * labels within that run agreeing, which is the same two-witness rule used
 * everywhere else here.
 */
function splitOnSustainedChange(recs, segs) {
  const out = [];
  for (const seg of segs) {
    // The first frame where a map other than the segment's own holds for
    // MIN_RUN frames. Unreadable frames inside the run are tolerated, since the
    // scoreboard and the map both blank out during a killcam, but a frame naming
    // a DIFFERENT map breaks it.
    let cut = -1;
    for (let i = seg.from; i <= seg.to - MIN_RUN + 1; i++) {
      const m = recs[i].state && recs[i].state.map;
      if (!m || m === seg.map) continue;
      let holds = true;
      for (let k = i; k < i + MIN_RUN; k++) {
        const mk = recs[k].state && recs[k].state.map;
        if (mk && mk !== m) { holds = false; break; }
      }
      // The second witness: the printed location names over the rest of the
      // segment must fingerprint the same new map.
      if (holds && mapOf(recs, i, seg.to).byLabel === m) { cut = i; break; }
    }
    if (cut > seg.from) {
      out.push({ ...mapOf(recs, seg.from, cut - 1), from: seg.from, to: cut - 1 });
      out.push({ ...mapOf(recs, cut, seg.to), from: cut, to: seg.to });
    } else {
      out.push(seg);
    }
  }
  return out;
}

/**
 * Just the maps a session was played on, in order, for a compact label: its
 * matches, never the Range, unless the Range is all it was (then the label says
 * so rather than nothing).
 */
function mapsPlayed(records) {
  const segs = segments(records);
  const maps = (list) => list.map((s) => s.map).filter(Boolean).filter((m, i, a) => m !== a[i - 1]);
  const played = maps(segs.filter((s) => !s.range));
  return played.length ? played : maps(segs.filter((s) => s.range));
}

/** The first segment that is a match on a named map, not a stretch at the Range, or null. */
function firstMatch(segs) {
  return (Array.isArray(segs) ? segs : []).find((s) => s && !s.range && s.map) || null;
}

// ── Deaths ───────────────────────────────────────────────────────────────────
// The timeline used to pin `shown.death`, which marks a frame where a death
// REVIEW was displayed. That is a record of coaching, not of dying, and the two
// are deliberately different: the engine sends at most DEATH_TIPS_MAX reviews
// per death and then goes quiet until the next buy phase, so a death during the
// silence leaves no mark at all. Measured on a real session that showed 5 review
// markers, the player actually died 9 times.
//
// Deciding it from the frames instead needs care in BOTH directions, because
// both errors were found in the same session by opening the screenshots:
//
//   - the "KILLED BY <enemy>" combat report stays on screen through the end of
//     the round and into the next buy phase. Three frames showing a living
//     player at full health carried that panel, so anything keying off it
//     invents deaths that already happened.
//   - the health number belongs to the SPECTATED teammate while dead, so a
//     confident "100 HP" is not evidence of being alive.
//
// The signal that actually separates them is the spectator interface: SWITCH
// PLAYER, a killcam, or watching a named player. That is what is required here.

// Evidence that the player is watching somebody else, which is the only
// dependable sign of being dead. A person or the spectator UI, not the
// scoreboard, which a living player opens too.
const SPECTATING = /\bswitch player\b|\bkill ?cam\b|\bspectat(?:e|es|ing|or)\b|\bwatching (?:a |your )?teammate\b|\bteammate\b[^.]{0,24}\bhp\b/i;
const NOT_SPECTATING = /\bspectat(?:e|es|ing|or)\s+(?:the\s+)?(?:score\s?board|mini\s?map)\b/i;
// Evidence the player is looking at their OWN hud: their loadout and health.
const OWN_HUD = /\bown (?:hp|health|loadout|weapon|abilit)/gi;
// AND NOT ITS NEGATION (8.4.1), which the model writes as often as the claim:
// "KILLED BY ASTRA and COMBAT REPORT panel visible, no own health number",
// "own HP not visible". Read as the player's own HUD, it made the frame after
// each real death of the player's Fracture swiftplay alive, so every one was
// pinned a frame or two late (92 for 91, 303 for 301, 325 for 324). In every
// session the player's PC kept (four, 1,501 frames), each negation sat right
// beside the words, before them ("no own health") or after them ("own HP not
// visible"), so only those two places are read, a number word allowed between
// ("own health number not shown").
const OWN_NEGATED_BEFORE = /\b(?:no|not|without|never|nor)\s+$/i;
const OWN_NEGATED_AFTER = /^\s*(?:numbers?\s+|bars?\s+)?(?:is\s+|are\s+|was\s+)?(?:not|no|isn't|aren't|missing|hidden|gone|absent|replaced)\b/i;

/** Whether a tell names the player's own HUD, and does not say it is missing. */
function ownHud(tell) {
  const t = String(tell || '');
  for (const m of t.matchAll(OWN_HUD)) {
    const before = t.slice(Math.max(0, m.index - 12), m.index);
    // To the end of its own clause, the rest of a cut word ("abilit|ies") left out.
    const after = t.slice(m.index + m[0].length).split(/[,.;|]/)[0].replace(/^\w*/, '');
    if (!OWN_NEGATED_BEFORE.test(before) && !OWN_NEGATED_AFTER.test(after)) return true;
  }
  return false;
}

// PROOF rather than interpretation. Valorant prints SWITCH PLAYER on screen only
// while spectating, so the model reporting those words is reporting something it
// read. "Spectating <name>" is the model's own description, and it is wrong: two
// frames were opened whose tells read "Spectating teammate at C Garage with
// Sheriff" and "Spectating teammate Vandal and 100 HP bottom center", and both
// screenshots show a living player mid round holding their own weapon, with a
// teammate simply visible in the world. So the weak phrasing needs the death to
// last, and the strong phrasing stands on its own.
const SPECTATING_PROOF = /\bswitch player\b|\bkill ?cam\b|\bspectating own death\b|\bdead [a-z]{0,10} ?body\b/i;

/** dead | alive | unknown for one frame, from the tell rather than the flag. */
function aliveVerdict(state) {
  const s = state || {};
  const tell = String(s.aliveTell || '');
  // The SPECTATORS counter ("Spectating 1 top right") counts who is watching a
  // LIVING player, as the engine reads it (spectate-tells.js countsSpectators):
  // on the Sunset match it listed a death here that the review never had.
  const spectating = SPECTATING.test(tell) && !countsSpectators(tell)
    && !(NOT_SPECTATING.test(tell) && !/\bswitch player\b|\bkill ?cam\b/i.test(tell));
  if (spectating) return 'dead';
  // Seeing your OWN loadout and health, with no spectator interface anywhere,
  // beats the flag. It has to, because the flag can already be wrong: the server
  // used to force it false on any sentence containing "spectating", and one real
  // frame read "own HP 100 and knife bottom center, spectating scoreboard" while
  // the screenshot showed a living player with the scoreboard open. Logs written
  // before that was fixed still carry the wrong flag, so this reads the evidence
  // and not the conclusion.
  if (ownHud(tell)) return 'alive';
  // A dead flag whose tell is the counter and nothing the death screen prints
  // is the read the engine drops, not waits on (CLAUDE.md, the SPECTATORS
  // counter): no evidence either way. "Spectating 1 top right and teammate
  // shown, no own HP" was alive here only while "no own HP" read as the
  // player's own HUD (8.4.1).
  if (s.playerAlive === false && countsSpectators(tell)) return 'unknown';
  if (s.playerAlive === false) return 'dead';
  if (s.playerAlive === true) return 'alive';
  return 'unknown';
}

/**
 * Every death in a session: the frame the player was first seen dead, whether a
 * review was shown for it, and which round it fell in.
 *
 * A death is a transition from a corroborated ALIVE run to a corroborated DEAD
 * run. Unknown frames extend whichever run they sit in rather than ending it,
 * because the hud is genuinely unreadable during a killcam and a gap is not
 * evidence of anything.
 */
/**
 * When the buy timer last read at or before frame i runs out, in ms, or 0.
 * Looks back a few dozen frames, which is more than a buy phase at any rate.
 */
function buyTimerEnd(recs, i) {
  for (let j = i; j >= 0 && j >= i - 40; j--) {
    const s = recs[j].state || {};
    if (isBuyPhase(s.phase, s.clock)) {
      const left = clockSeconds(s.clock);
      return (recs[j].at || 0) + (left === null ? 0 : left * 1000) + 2000;
    }
  }
  return 0;
}

/**
 * THE ENGINE'S OWN DEATHS, in a log it wrote (8.4.1). Every record since 8.0
 * carries `died`, true on the one frame the engine REGISTERED a death on, after
 * every guard (HP beats death, the spectator rules, nobody dies in a buy
 * phase), and `round`, the round the ledger filed that frame under. Since
 * 8.3.1 a death on a weak tell waits a read for its verdict and its record is
 * written with it (coaching-engine.js judgeTrial, settleTrial): false when the
 * next read withdrew it. So a withdrawn death is already no death here.
 *
 * The log used to find its own deaths in runs of frames (runDeaths, below,
 * kept for a log from before 8.0, whose records carry neither), and on the
 * player's Fracture swiftplay it listed 6 where the engine registered 5, its
 * ledger kept 4 and Riot has 3: each real death a frame or two late, one
 * SWITCH PLAYER frame in round 3 the engine never registered (its weak tell
 * a read before was withdrawn, and the cooldown held), and round 6 twice. Its
 * header then said "the coach marked 6" beside a review saying the screen read
 * 4. The eye opens a match on the first of these (ailog.js), so on a death the
 * engine kept, never a frame it withdrew or never registered.
 *
 * ONE A ROUND, THE FIRST, as the ledger keeps them (valorant-rounds.js: a
 * second registration in one round is a misread, and the later one was
 * measured to move a real death 36 s late), in the round the record is filed
 * under (death-reconcile.js filedRounds: the ledger's round it carries, or for
 * a record read after the watch ended a match, the round its score says). Each
 * match counts its own rounds, so a round is a match's (its stamp). On the five
 * committed sessions replayed through the real engine these are the ledger's
 * own deaths, round for round (test-ailog-timeline.js).
 *
 * AND A DEATH ON THE BANNER IS THE ROUND BEFORE'S, as the ledger files it. A
 * death registered on the first frames of a round, before its buy phase or any
 * play, is filed back into the round that ended when that round has none
 * (valorant-rounds.js, the score lags), while its record carries the round the
 * ledger was on, the new one. On the real 24 round Abyss match rounds 6 and 24
 * died on the banner that already printed the next score: taken at the round
 * on their records, round 6's death was round 7's, round 7's own was then
 * refused as a second, and round 24's went to a round 25 the match never had,
 * so the log listed 21 deaths where its ledger has 22, and Riot's check found
 * none in round 25. The rule is the review's own frame picker's
 * (death-frames.js borrowedInto), held to the ledger on that match and on a
 * banner death driven through the real engine.
 */
function engineWrote(recs) {
  return (Array.isArray(recs) ? recs : []).some((r) => !!r && typeof r.died === 'boolean');
}

function engineDeaths(recs) {
  const out = [];
  const filed = new Set();
  const under = filedRounds(recs);
  // Each match's records under the round each is filed under, for the banner.
  const view = recs.map((r, i) => ({ ...(r || {}), round: under[i].round }));
  const byMatch = new Map();
  view.forEach((v, i) => {
    if (!byMatch.has(under[i].match)) byMatch.set(under[i].match, []);
    byMatch.get(under[i].match).push(v);
  });
  for (let i = 0; i < recs.length; i++) {
    const r = recs[i] || {};
    if (r.died !== true) continue;
    const { match } = under[i];
    const stamped = under[i].round;
    const round = typeof stamped === 'number' && borrowedInto(byMatch.get(match), stamped) === view[i]
      ? stamped - 1 : stamped;
    const key = `${match}|${round}`;
    if (filed.has(key)) continue;
    filed.add(key);
    // What the death screen showed, as long as it stayed up: up to the next
    // frame of the player's own HUD or the next death registered.
    let to = i;
    while (to + 1 < recs.length && recs[to + 1].died !== true && aliveVerdict(recs[to + 1].state) !== 'alive') to++;
    const tells = recs.slice(i, to + 1).map((x) => String((x.state || {}).aliveTell || '')).join(' | ');
    out.push({
      at: i,
      frames: to - i + 1,
      proven: SPECTATING_PROOF.test(tells),
      // The engine's first read of the session (or of the match on screen)
      // registered it: there is no run up to show.
      joinedInProgress: i === 0,
      round,
      // Registered by the engine, so its round is the ledger's: what Riot's
      // check pairs it by (death-reconcile.js).
      registered: true,
      killedBy: killerOf(recs, i),
      reviewed: recs.slice(i, to + 2).some((x) => x.shown && x.shown.death),
      ...windowFor(recs, i),
    });
  }
  return out;
}

/**
 * Every death in a session: the engine's own in a log it wrote (engineDeaths),
 * and in a log from before 8.0, found in runs of frames (runDeaths).
 */
function deaths(records) {
  const recs = Array.isArray(records) ? records : [];
  return engineWrote(recs) ? engineDeaths(recs) : runDeaths(recs);
}

/** A log from before 8.0, which carries no verdict of the engine's: deaths found in runs of frames. */
function runDeaths(recs) {
  // Group into runs first, because a death is judged on the run and not on the
  // frame that started it. Unknown frames extend whichever run they sit in.
  const runs = [];
  let state = null;
  for (let i = 0; i < recs.length; i++) {
    const v = aliveVerdict(recs[i].state);
    if (v === 'unknown') { if (runs.length) runs[runs.length - 1].to = i; continue; }
    if (v !== state) { runs.push({ verdict: v, from: i, to: i, opening: state === null }); state = v; }
    else if (runs.length) runs[runs.length - 1].to = i;
  }

  const out = [];
  for (const run of runs) {
    if (run.verdict !== 'dead') continue;
    const tells = recs.slice(run.from, run.to + 1)
      .map((r) => String((r.state || {}).aliveTell || '')).join(' | ');
    const proven = SPECTATING_PROOF.test(tells);
    const frames = run.to - run.from + 1;

    // A REAL death lasts. Dying ends your round, so the spectator hud stays up
    // until the next one, which at a ten second capture is almost never a single
    // frame. A lone dead frame between two living ones is the model misreading a
    // teammate in the world as a spectator view, so it needs the printed proof.
    if (!proven && frames < 2) continue;

    // NOBODY DIES IN A BUY PHASE. A dead run that starts while a buy timer is
    // still running is the last round's combat report, which Valorant puts
    // back up as the buy phase starts ("KILLED BY Reyna" in its panel). On a
    // real session read every second that made 21 deaths out of 20 rounds.
    const first = recs[run.from];
    const left = clockSeconds((first.state || {}).clock);
    if ((left === null || left <= BUY_MAX_LEFT) && (first.at || 0) < buyTimerEnd(recs, run.from)) continue;

    const s = recs[run.from].state || {};
    out.push({
      at: run.from,
      frames,
      proven,
      // A session that opens on a dead frame joined a death already in progress.
      // Recording it beats dropping it: one nine frame session began mid death,
      // and dropping it reported zero deaths for a session that had visibly
      // shown a death review.
      joinedInProgress: !!run.opening,
      round: (typeof s.teamScore === 'number' && typeof s.enemyScore === 'number')
        ? s.teamScore + s.enemyScore + 1 : null,
      killedBy: killerOf(recs, run.from),
      // Was the player actually told anything about this one?
      reviewed: recs.slice(run.from, run.to + 2).some((r) => r.shown && r.shown.death),
      // THE RUN UP, and the honest size of the gap in it.
      //
      // `at` is the first frame that reads DEAD, which is a frame taken after
      // the death. The death itself happened between the last living frame and
      // that one, and at this capture rate it was never photographed at all:
      // measured across 33 real deaths in five sessions, that window runs 8.9s
      // to 29.3s with a median of 11.0s, and the frame before a death almost
      // always shows the player at full health walking somewhere.
      //
      // So the log shows the window rather than pretending one frame is the
      // death. lastAlive walks BACK to the last frame that actually verdicts
      // alive rather than assuming at-1, because unknown frames are absorbed
      // into the preceding run and in 3 of those 33 the real last-alive frame
      // was two or more back.
      ...windowFor(recs, run.from),
    });
  }
  return out;
}

/**
 * The frames around a death, and how much time the camera never saw.
 *
 * Returns lastAlive (index, or null when the session opened dead), gapMs (the
 * real time between that frame and the first dead one) and runUp (the indices
 * worth looking at, oldest first, ending one frame past the death).
 */
function windowFor(recs, at) {
  let lastAlive = null;
  for (let i = at - 1; i >= 0; i--) {
    if (aliveVerdict(recs[i].state) === 'alive') { lastAlive = i; break; }
  }
  const t0 = lastAlive !== null ? num(recs[lastAlive].at) : null;
  const t1 = num(recs[at].at);
  const from = lastAlive !== null ? lastAlive : at;
  const to = Math.min(recs.length - 1, at + 1);
  const runUp = [];
  for (let i = from; i <= to; i++) runUp.push(i);
  return {
    lastAlive,
    gapMs: (t0 !== null && t1 !== null) ? Math.max(0, t1 - t0) : null,
    runUp,
  };
}

const num = (v) => (typeof v === 'number' && isFinite(v) ? v : null);

/** Who did it, from the kill feed or the tell, when either says so plainly. */
/**
 * Who killed the player, named by AGENT and never by username.
 *
 * The raw capture greedily swallowed whatever followed "killed by", which on a
 * real kill feed is a name and then more feed. One real session produced
 * "Sage PLAYERNAME69 killed", which is ugly, leaks another player's handle, and
 * is not what a review should say. A player is an agent here, the same way the
 * coach names them in a tip.
 */
function killerOf(recs, i) {
  const AGENTS = (() => {
    try { return Object.keys(require('../../shared/valorant-data.generated.json').agents || {}); }
    catch { return []; }
  })();

  for (const r of recs.slice(i, i + 3)) {
    const s = r.state || {};
    const text = `${s.aliveTell || ''} ${s.killFeed || ''}`;
    const m = /killed by ([A-Za-z0-9|_. -]{2,24})/i.exec(text);
    if (!m) continue;
    const raw = m[1].trim().replace(/[,.]$/, '');
    // Prefer an agent name found anywhere in the capture. That is the part worth
    // showing, and it is usually the first word of a messy match.
    const agent = AGENTS.find((a) => new RegExp(`\\b${a}\\b`, 'i').test(raw));
    if (agent) return agent;
    // No agent in it: a bare handle is not worth showing at all.
    return /^[A-Za-z]+$/.test(raw) ? raw : null;
  }
  return null;
}

/**
 * A player dies at most ONCE per round, so more deaths than rounds means the
 * detector is wrong somewhere. This REPORTS that rather than acting on it.
 *
 * Merging deaths that share a round was tried first and was worse. It silently
 * threw away real deaths, because the round is derived from the model's own
 * scoreboard read and that read lags: three genuine deaths, each verified
 * against its screenshot, all carried the score 2-3 while the screenshots showed
 * 1-2, 2-3 and 2-3. A ceiling built on an unreliable number must not be allowed
 * to delete evidence, so it is a diagnostic and nothing more.
 *
 * The engine's own deaths (engineDeaths) are one a round because their round is
 * the LEDGER's, which the score's lag is already worked out of, and in a log
 * the engine wrote the rounds here are the ledger's too, and a record with no
 * ledger round its score's, as engineDeaths files it.
 */
function deathSanity(records) {
  const found = deaths(records);
  const recs = Array.isArray(records) ? records : [];
  let rounds = 0;
  if (engineWrote(recs)) {
    for (const f of filedRounds(recs)) if (typeof f.round === 'number') rounds = Math.max(rounds, f.round);
  } else {
    for (const r of recs) {
      const s = r.state || {};
      if (typeof s.teamScore === 'number' && typeof s.enemyScore === 'number') rounds = Math.max(rounds, s.teamScore + s.enemyScore + 1);
    }
  }
  return {
    deaths: found.length,
    rounds: rounds || null,
    reviewed: found.filter((d) => d.reviewed).length,
    // True when the count is impossible, which means a run of frames was read
    // as alive in the middle of a death, or as dead in the middle of a life.
    overCeiling: !!rounds && found.length > rounds,
  };
}

module.exports = { segments, mapsPlayed, firstMatch, rangeStretches, atRange, matchStarts, deaths, deathSanity, aliveVerdict, engineWrote, ownHud, MIN_RUN };
