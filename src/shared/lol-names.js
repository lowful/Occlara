'use strict';

/**
 * WHO A LEAGUE NAME IS (9.2.3).
 *
 * The Live Client Data API names a player in more than one way. A row of
 * allPlayers, and activePlayer, carries the Riot ID with its tag, "Name#TAG"
 * (riotId, on current patches summonerName too, and riotIdGameName and
 * riotIdTagLine beside them), while older patches had the summoner name
 * alone, and the event list has the game name alone. So the player's own row
 * is found by a Riot ID with its tag the two share, then by a form without
 * one that a single row has, and only then by the game name (rowOf), an
 * event's name is matched with its tag and without it (sides), and neither
 * is ever matched by another player's name.
 *
 * Pure, no Electron. Names are held for the matching alone: the review keeps
 * only the player's own Riot ID (lol-review.js game.me), and no other
 * player's name is ever saved or shown.
 */

const str = (v) => (typeof v === 'string' ? v.trim() : '');
const fold = (v) => str(v).toLowerCase();
const hasTag = (v) => str(v).includes('#');

/** The game name of a Riot ID: "Name#TAG" is "Name", and a name with no tag is itself. */
function gameName(id) {
  const s = str(id);
  const i = s.indexOf('#');
  return i < 0 ? s : s.slice(0, i).trim();
}

/** Every full form a row of allPlayers, or activePlayer, names its player by: riotId, summonerName, the two halves joined. */
function idsOf(p) {
  const o = p && typeof p === 'object' ? p : {};
  const halves = str(o.riotIdGameName) && str(o.riotIdTagLine) ? `${str(o.riotIdGameName)}#${str(o.riotIdTagLine)}` : '';
  return [...new Set([str(o.riotId), str(o.summonerName), halves].filter(Boolean))];
}

/**
 * The one a row is known by: its first form that carries a tag (riotId, then
 * summonerName, then the halves), and a form with none only when the row has
 * no other, or ''. Known by its first form whatever it was, a row found by its
 * two halves ("Me#EUW") was the bare summoner name before them ("Me"), which
 * an enemy's row had too: that enemy's scores, deaths and clips were read as
 * the player's, and the enemy was dropped from the enemies.
 */
function keyOf(p) {
  const ids = idsOf(p);
  return ids.find(hasTag) || ids[0] || '';
}

/** What a row, or activePlayer, names its player by, in the fields' names alone (the log, lol-recorder.js readout): never the name. */
function namedBy(p) {
  const o = p && typeof p === 'object' ? p : {};
  return ['riotId', 'summonerName', 'riotIdGameName', 'riotIdTagLine'].filter((k) => str(o[k]))
    .map((k) => (hasTag(o[k]) ? `${k} with its tag` : k));
}

/** The game names a row goes by, case folded. */
function gameNamesOf(p) {
  const o = p && typeof p === 'object' ? p : {};
  return new Set([...idsOf(o).map(gameName), str(o.riotIdGameName)].map(fold).filter(Boolean));
}

/**
 * The row of `players` that is the player `who` names (activePlayer), or
 * null. First by a full Riot ID with its tag the two share, in `who`'s own
 * order (riotId first): a Riot ID is one player's, so the row that has it is
 * theirs. Then by a form without a tag (a summoner name, a game name alone),
 * which is no one's for sure: only when exactly one row has it, and never a
 * row with a tag of its own when `who` has one (the first test would have
 * matched it, so it is another player). Then, so a patch that names the
 * player one way here and another way there still finds them, by the game
 * name among the rows it can be, by the same two rules. An activePlayer that
 * names no one (a spectator's, a replay's, an error in its place) finds no
 * row, so a game the player is not in is never theirs.
 */
function rowOf(who, players) {
  const rows = (Array.isArray(players) ? players : []).filter((p) => p && typeof p === 'object');
  const mine = idsOf(who);
  if (!mine.length) return null;
  const tagged = mine.some(hasTag);
  // A row another player's for sure: its own tag, where `who` has one too.
  const other = (p) => tagged && idsOf(p).some(hasTag);
  for (const form of mine.filter(hasTag).map(fold)) {
    const hit = rows.find((p) => idsOf(p).some((id) => fold(id) === form));
    if (hit) return hit;
  }
  for (const form of mine.filter((id) => !hasTag(id)).map(fold)) {
    const hits = rows.filter((p) => !other(p) && idsOf(p).some((id) => fold(id) === form));
    if (hits.length === 1) return hits[0];
    if (hits.length > 1) return null;
  }
  const names = gameNamesOf(who);
  const could = rows.filter((p) => {
    if (other(p)) return false;
    for (const n of gameNamesOf(p)) if (names.has(n)) return true;
    return false;
  });
  return could.length === 1 ? could[0] : null;
}

/**
 * Whether two rows name one player: the same key (a row listed twice), or a
 * full Riot ID with its tag in common, in any of their forms. A key is a
 * tagged form wherever the row has one (keyOf), so two rows alike in an
 * untagged form and apart in their tags are two players; an untagged key in
 * common says one player only of two rows that have no tag at all. Any other
 * form without a tag in common is never enough, since another player may
 * share it. identify keeps the player's row listed twice out of their side,
 * where it made the player's own Riot ID no one's and every death of theirs
 * went uncounted.
 */
function samePlayer(a, b) {
  const ka = fold(keyOf(a));
  if (ka && ka === fold(keyOf(b))) return true;
  const tags = new Set(idsOf(a).filter(hasTag).map(fold));
  return idsOf(b).some((id) => hasTag(id) && tags.has(fold(id)));
}

/** A spectator's or a replay's error says so: Riot's reads "Spectator mode doesn't currently support this feature". */
const SPECTATOR = /spectat|replay/i;

/**
 * activePlayer as a spectator's error in its place: an object naming no one
 * whose error or message says it is a spectated game's or a replay's, where
 * the player at this PC plays no one, so nothing is sealed or recorded.
 *
 * EVERY OTHER ERROR IS NOT ONE. allgamedata puts a sub endpoint's error in
 * its place, so it is the likeliest form of the player's OWN game while
 * activeplayer is not ready (loading, a reconnect), and any error taken for a
 * spectator's left that game open on every page, Ask Coach and Learn, and
 * opened a review over it. The text is not verified on a live game (league.md,
 * the first real game): a spectator's answer worded another way is sealed,
 * which costs a locked window while they watch and nothing else.
 */
function isSpectator(p) {
  if (!p || typeof p !== 'object' || idsOf(p).length) return false;
  return SPECTATOR.test(str(p.error)) || SPECTATOR.test(str(p.message));
}

/**
 * WHO AN EVENT NAMES. Riot's event list names a player by the game name
 * alone, "Name", with no tag (RiotGames/developer-relations issue 857, still
 * open: eventdata is the one endpoint Riot did not move to the Riot ID),
 * while the rows the player and their side are known by carry "Name#TAG".
 * Compared exactly, every death, ally death and objective of the player's
 * side missed: no deaths listed and none clipped, deaths by 15 a measured 0,
 * the team's dragons counted against it. So an event's name is:
 *   - with a tag, only the player with that same Riot ID;
 *   - with none, the player in the game with that game name; when several
 *     share it, the side they are all on (two allies named alike are an ally
 *     either way), and no one when they are on different sides, since the
 *     event names neither of them for sure;
 *   - in any case alike, so game names that differ only in case are one
 *     name, shared;
 *   - no one when nobody in the game has it (a minion, a turret, a monster,
 *     an empty name).
 * The player's own Riot ID listed again among the others (their row twice)
 * is the player still: a Riot ID is one player's.
 *
 * NO ONE IS NOT NOBODY. A name players on different sides share is no one's,
 * and it may still be the player's or an ally's: `who.could(name, side)` says
 * so, and a count it could change is not measured, never a confident 0 (the
 * player shares their game name with an enemy: every death of theirs in the
 * list is that name). lol-grader.js and lol-review.js read it.
 *
 * @param me       the player's Riot ID
 * @param allies   the others on the player's side
 * @param enemies  the rest of the game (lol-recorder.js identify); a caller
 *                 with none listed knows of none, so an enemy is no one there
 * @returns who(name) => 'me' | 'ally' | 'enemy' | null,
 *          who.could(name, side) => whether a name that is no one's for sure
 *          could be that side's,
 *          who.stranger(name) => whether nobody listed has it, and
 *          who.team(name) => 'ours' | 'theirs' | null: the team a name is on
 *          for sure, so one the player and an ally share is ours
 */
function sides(me, allies, enemies) {
  // Every Riot ID in the game, case folded, and the sides it is listed on.
  const byId = new Map();
  const put = (id, side) => {
    const k = fold(id);
    if (!k) return;
    if (!byId.has(k)) byId.set(k, new Set());
    byId.get(k).add(side);
  };
  const self = fold(me);
  put(me, 'me');
  for (const a of Array.isArray(allies) ? allies : []) if (fold(a) !== self) put(a, 'ally');
  for (const e of Array.isArray(enemies) ? enemies : []) if (fold(e) !== self) put(e, 'enemy');
  // Every game name, and the sides of every Riot ID that has it.
  const byName = new Map();
  for (const [k, set] of byId) {
    const n = fold(gameName(k));
    if (!n) continue;
    if (!byName.has(n)) byName.set(n, new Set());
    for (const side of set) byName.get(n).add(side);
  }
  const sidesOf = (name) => {
    const s = fold(name);
    if (!s) return null;
    return (hasTag(s) ? byId : byName).get(s) || null;
  };
  const who = (name) => {
    const set = sidesOf(name);
    return set && set.size === 1 ? set.values().next().value : null;
  };
  who.could = (name, side) => {
    const set = sidesOf(name);
    return !!set && set.size > 1 && set.has(side);
  };
  who.stranger = (name) => !sidesOf(name);
  who.team = (name) => {
    const set = sidesOf(name);
    if (!set) return null;
    const ours = set.has('me') || set.has('ally');
    if (ours && set.has('enemy')) return null;
    return ours ? 'ours' : 'theirs';
  };
  return who;
}

/**
 * A GAME'S KILLS, EACH BY WHOSE DEATH IT WAS, AND WHETHER THE LIST WAS READ
 * AT ALL (9.2.3). Everything counted off the event list starts here: deaths
 * by 15, the fight split, the list of deaths, objective setup.
 *
 * A champion's death under a name nobody in the game has (a form the rows do
 * not carry, a field renamed: eventdata's names are unverified) is still a
 * player's death. It may be an ally's, so beside a death of the player's it
 * leaves what it could change unknown (maybeAlly). And when the scoreboard
 * counts more deaths than the list has of the player's, such a name is as
 * likely theirs, so the list was NOT READ (unread): a game of five deaths
 * whose names matched no one kept a measured 0 for deaths by 15, a fight
 * split of 0 and 0 and every objective set up, as history a baseline trusted.
 * Nor was a list in which no name at all is anyone's, whatever the scoreboard
 * says, one with no kill in it beside a scoreboard with deaths, or one whose
 * kills carry no time. A list with no name it could not read was read, though
 * the scoreboard counts more (a death the list does not carry).
 *
 * Judged only where the game has other players: a caller that lists no
 * enemies and counts no one else knows of none, and an enemy's name is
 * nobody's there. By how many there are, never by whether one has a name:
 * with every other name hidden no enemy is listed, and an ally dead 5 s before
 * the player was "No ally died within 20 seconds of it."
 *
 * @param deaths  the scoreboard's count of the player's deaths, or null
 * @param others  how many other players the game lists, named or not
 * @returns { kills: [{ t, victim, shared, stranger, maybeMe, maybeAlly }], unread }
 *          t the game's clock or null, victim 'me' | 'ally' | 'enemy' | null,
 *          shared a name players on different sides have
 */
function killsOf(events, me, allies, enemies, deaths, others) {
  const who = sides(me, allies, enemies);
  const known = (Array.isArray(enemies) && enemies.length > 0) || others > 0;
  const kills = (Array.isArray(events) ? events : [])
    .filter((e) => e && typeof e === 'object' && str(e.EventName) === 'ChampionKill')
    .map((e) => {
      const victim = who(e.VictimName);
      const stranger = known && who.stranger(e.VictimName);
      return {
        t: typeof e.EventTime === 'number' && Number.isFinite(e.EventTime) ? e.EventTime : null,
        victim,
        shared: !victim && !who.stranger(e.VictimName),
        stranger,
        maybeMe: !victim && who.could(e.VictimName, 'me'),
        maybeAlly: !victim && (stranger || who.could(e.VictimName, 'ally')),
      };
    });
  const mine = kills.filter((k) => k.victim === 'me' && k.t !== null).length;
  const odd = kills.some((k) => k.stranger || (k.t === null && k.victim !== 'enemy'));
  const none = kills.length > 0 && kills.every((k) => k.stranger);
  const counted = typeof deaths === 'number' && Number.isFinite(deaths);
  const unread = known && (none || (counted ? deaths > mine && (odd || !kills.length) : odd && !mine));
  return { kills, unread };
}

module.exports = { gameName, hasTag, idsOf, keyOf, namedBy, rowOf, samePlayer, isSpectator, SPECTATOR, sides, killsOf };
