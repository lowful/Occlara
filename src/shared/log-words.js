'use strict';

/**
 * WHAT debug.log MAY SAY OF A READ (9.2.3, docs/claude/games.md "debug.log
 * carries no other player's name").
 *
 * A read's words are the model's own, off the screen: the server passes a
 * weapon, a place, a label and a map as any 40 characters and the team's plan
 * as any 60, and a name sits in any of them. On the real Split session the
 * weapon field read "Spectating teammate weapon, own hands em", a spectator
 * sentence, where the name goes. Players share debug.log. So a line says a
 * value only in the game data's own words, a weapon, a map or a callout it
 * knows, or as a number, and anything else as "an unknown one".
 *
 * For the log alone: nothing here decides anything, and no guard reads it.
 */

const DATA = (() => { try { return require('./valorant-data.generated.json'); } catch { return {}; } })();

const UNKNOWN = 'an unknown one';

const bare = (s) => String(s === null || s === undefined ? '' : s).toLowerCase().replace(/[^a-z0-9]/g, '');
const titled = (s) => s.charAt(0).toUpperCase() + s.slice(1);

// The guns by the game data's own keys, and the knife, which its list leaves
// out: Riot's kill feed calls it Melee and the read calls it Knife.
const WEAPONS = new Map([...Object.keys(DATA.weapons || {}), 'melee', 'knife'].map((w) => [bare(w), titled(w)]));
const MAPS = new Map((DATA.maps || []).map((m) => [bare(m), m]));
// A map's callouts by what the game prints, lower case, its alias beside it.
const PLACES = new Map();
for (const geo of Object.values(DATA.mapGeometry || {})) {
  for (const c of (geo && geo.callouts) || []) {
    for (const name of [c.n, c.a]) if (name) PLACES.set(String(name).toLowerCase(), String(name));
  }
}

/** A weapon the game data knows, in its spelling, or "an unknown one". */
function weaponWord(v) { return WEAPONS.get(bare(v)) || UNKNOWN; }

/** A map the game data knows, in its spelling, or "an unknown one". */
function mapWord(v) { return MAPS.get(bare(v)) || UNKNOWN; }

/**
 * A callout the game data knows, in its spelling, or "an unknown one". Read as
 * the map lock reads a printed label (coaching-engine.js normaliseLabel,
 * mapsWithLabel): what is in brackets is the model's commentary, and the site
 * letter may be left off.
 */
function placeWord(v) {
  const l = String(v || '').toLowerCase().replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
  if (!l) return UNKNOWN;
  if (PLACES.has(l)) return PLACES.get(l);
  const site = ['a', 'b', 'c'].find((s) => PLACES.has(`${s} ${l}`));
  return site ? PLACES.get(`${site} ${l}`).slice(2) : UNKNOWN;
}

/** A field of a read by its name (coaching-engine.js SPECTATOR_OWNED), as a line may say it. */
function seenWord(key, v) {
  if (typeof v === 'number') return String(v);
  if (Array.isArray(v)) return v.length && v.every((n) => typeof n === 'number') ? v.join(',') : UNKNOWN;
  if (key === 'playerWeapon') return weaponWord(v);
  if (key === 'playerSpot') return placeWord(v);
  if (key === 'playerUlt') return v === 'ready' || v === 'charging' ? v : UNKNOWN;
  return UNKNOWN;
}

module.exports = { weaponWord, mapWord, placeWord, seenWord, UNKNOWN };
