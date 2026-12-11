'use strict';

/**
 * Every post-match review, kept, for every game.
 *
 * A review used to be pushed to a window and then gone, so closing the window
 * lost the match. The library is where the player goes back to them, and the
 * cross-match patterns are counted from what is saved here, so a review that
 * is not saved is a match that does not count.
 *
 *   <root>/index.json          one small row per review, newest first, for the list
 *   <root>/<id>.json           the whole review, exactly as the window paints it
 *   <root>/<id>/<name>.jpg     the frames the review looked at, when it looked
 *   <root>/<id>/r<n>-clip.mkv  a clip of each moment it looked at, cut from the
 *                              match's recording (8.3, shared/clips.js), under
 *                              a cap on what every clip takes together; a
 *                              League game's are d<k>-clip.mkv, by death
 *   <root>/deleted.json        the matches the player deleted, one small row
 *                              each, so none is filed again from Riot's record
 *                              after a restart: a year each, the newest 500
 *                              (entomb, 9.2.3; deleted.json.bad, a copy of one
 *                              that did not read whole, writeTombs)
 *
 * A REVIEW IS SAVED MORE THAN ONCE. The Valorant review opens at once from the
 * screen, again when the scoreboard links, and again when Riot's round record
 * and the rewritten summary land. Every version goes to the same id, so the
 * library holds the best one and never three copies of one match.
 *
 * A GAME OCCLARA NO LONGER COACHES (games.js RETIRED) HAS NO REVIEWS HERE.
 * Its saved ones are never listed or opened, so none is counted or shown
 * anywhere, and they are deleted at launch, folder and row and all
 * (removeRetired(), from retired-games.js): there is no page left to open
 * one with.
 *
 * Plain fs, no Electron, so the tests run it against a temp folder.
 */

const fs = require('fs');
const path = require('path');
const { CLIP_RE, posterNameOf } = require('../../shared/clips');
const { isRetired } = require('../../shared/games');
const { clipNames } = require('../../shared/death-flags');
const { cleanSaved } = require('../../shared/rating');
const Display = require('../../shared/display');
const { todaysTitle } = require('../../shared/mistake-titles');

const MAX_REVIEWS = 300;          // about a season of daily play
const ID_RE = /^[a-z]+-\d{10,}-[a-z0-9]{4,}$/;
const FRAME_RE = /^[a-z0-9-]{1,40}\.jpg$/;
// THE MATCHES THE PLAYER DELETED, KEPT ACROSS LAUNCHES (9.2.3, entomb): the
// newest this many, each for a year. Connect looks at the last ten matches
// HenrikDev stores for the account whatever their age, so a short life (90
// days was proposed) would let a match deleted by a player who plays rarely
// come back; the count bounds the file for one who deletes a lot.
const DELETED_FILE = 'deleted.json';
const MAX_DELETED = 500;
const DELETED_KEEP_MS = 365 * 24 * 3600 * 1000;
// A write of deleted.json that failed (a full disk, a file that will not be
// replaced) is tried again by an ask no sooner than this, since each try
// writes and flushes the whole file; the next delete and the quit try at
// once, and a file only held for reading is asked again at every ask.
const TOMB_RETRY_MS = 2000;
// The narrative owed's body beside a review (saveOwed, 9.4.1).
const OWED_FILE = 'narrative-owed.json';

/** A review id of a retired game: an id starts with its game (newId). */
const retiredId = (id) => isRetired(String(id || '').split('-')[0]);
/** A library row of a retired game, by its game or its id. */
const retiredRow = (r) => !!r && (isRetired(r.game) || retiredId(r.id));

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

/**
 * Write through a temp file, so a crash mid write never leaves half a JSON,
 * flushed to the disk before the rename: renamed unflushed, a power cut can
 * leave the new name on a file of no bytes.
 */
function writeJson(file, data) {
  const tmp = `${file}.tmp`;
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeSync(fd, JSON.stringify(data));
    try { fs.fsyncSync(fd); } catch {}
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
}

/** When an id says it was made (newId), or null. */
function atOfId(id) {
  const m = /^[a-z]+-(\d{10,})-/.exec(String(id || ''));
  const at = m ? Number(m[1]) : NaN;
  return Number.isFinite(at) ? at : null;
}

/**
 * The kept deletes as the store hands them out, newest first: one row an id,
 * none older than a year (a clock set back keeps it), the newest 500. A row
 * of a file cut short or edited by hand that is not one is passed over, and
 * a `claim` is kept only as an object, for backfill.js to read (claimOf).
 */
function cleanDeleted(rows, now) {
  const all = (Array.isArray(rows) ? rows : [])
    .filter((r) => r && typeof r === 'object' && ID_RE.test(String(r.id || '')) && Number.isFinite(r.deletedAt)
      && now - r.deletedAt <= DELETED_KEEP_MS)
    .sort((a, b) => b.deletedAt - a.deletedAt);
  const seen = new Set();
  const out = [];
  for (const r of all) {
    if (seen.has(r.id)) continue;
    seen.add(r.id);
    out.push({
      id: r.id,
      game: typeof r.game === 'string' && r.game ? r.game : String(r.id).split('-')[0],
      matchId: typeof r.matchId === 'string' && r.matchId ? r.matchId : null,
      at: Number.isFinite(r.at) ? r.at : atOfId(r.id),
      deletedAt: r.deletedAt,
      ...(r.claim && typeof r.claim === 'object' && !Array.isArray(r.claim) ? { claim: r.claim } : {}),
    });
    if (out.length >= MAX_DELETED) break;
  }
  return out;
}

/**
 * deleted.json as the disk holds it now (entomb). ONE READ THAT FAILS IS
 * NEVER "NO DELETES" (9.2.3, the review of the kept deletes): read as none,
 * the store kept that none for the whole session, so Connect filed every
 * earlier delete again, and the next delete wrote its one row over all of
 * them, for good, since nothing can rebuild the file the way the index is
 * rebuilt from the reviews. So the read says which it was:
 *   { whole: true, rows }     read whole, or no file there yet (ENOENT): none
 *   { held: code, rows: [] }  there and not readable now (a scanner holding
 *                             it, EBUSY or EPERM): nothing of it known
 *   { bad: true, rows }       there and not whole (cut short, edited by
 *                             hand): the whole rows it still holds
 */
function readDeleted(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) {
    if (e && e.code === 'ENOENT') return { whole: true, rows: [] };
    return { held: (e && e.code) || 'unreadable', rows: [] };
  }
  try {
    const rows = JSON.parse(text);
    if (Array.isArray(rows)) return { whole: true, rows };
  } catch { /* not whole: the rows it still holds, below */ }
  return { bad: true, rows: salvageRows(text) };
}

// The characters salvageRows walks by, as codes: no escape is written here.
const CH = { quote: 34, backslash: 92, openObj: 123, closeObj: 125, openList: 91, closeList: 93 };

/**
 * The whole rows of a deleted.json that does not parse: each object at the
 * top of its array that closes before the text breaks off, read alone, so a
 * file cut short keeps every row it still holds whole. A string is walked
 * over whole, an escaped quote in it too, so a brace in a value never ends a
 * row. None for a file that is no array.
 */
function salvageRows(text) {
  const s = String(text || '').trimStart();
  const out = [];
  if (s.charCodeAt(0) !== CH.openList) return out;
  let depth = 0;
  let from = -1;
  let inString = false;
  let escaped = false;
  for (let i = 1; i < s.length; i += 1) {
    const c = s.charCodeAt(i);
    if (inString) {
      if (escaped) escaped = false;
      else if (c === CH.backslash) escaped = true;
      else if (c === CH.quote) inString = false;
    } else if (c === CH.quote) {
      inString = true;
    } else if (c === CH.openObj || c === CH.openList) {
      if (depth === 0) from = c === CH.openObj ? i : -1;
      depth += 1;
    } else if (c === CH.closeObj || c === CH.closeList) {
      // The array's own end: what follows it is no row.
      if (depth === 0) break;
      depth -= 1;
      if (depth === 0 && from >= 0) {
        try { out.push(JSON.parse(s.slice(from, i + 1))); } catch { /* not one */ }
        from = -1;
      }
    }
  }
  return out;
}

/** A new id: the game, the time, and a few random characters. */
function newId(game, at = Date.now()) {
  return `${String(game || 'match').toLowerCase().replace(/[^a-z]/g, '') || 'match'}-${at}-${Math.random().toString(36).slice(2, 8)}`;
}

/** The row the list shows, from a whole review. */
/** A saved rating as a row carries it: { value, shown } on the 100 scale, or null. */
function rowRating(saved) {
  const s = cleanSaved(saved);
  return s ? { value: s.value, shown: Display.rating(s.value) } : null;
}

function metaOf(id, game, review, at) {
  const r = review || {};
  const g = r.game || {};
  const grade = r.grade || null;
  const top = r.insights && r.insights.mistakes && r.insights.mistakes[0];
  const flaggedClips = clipNames(r.deathFlags).filter((n) => CLIP_RE.test(n));
  return {
    id, game, at,
    title: g.agent || g.champion || null,
    map: g.map || null,
    mode: g.mode || null,
    result: g.result || null,
    score: g.score || null,
    grade: grade && grade.score !== null && grade.score !== undefined
      ? { score: grade.score, letter: grade.letter, provisional: !!grade.provisional } : null,
    topMistake: top ? top.title : null,
    // THE MATCH RATING on the row (9.1, the owner's item 16: Home and Matches
    // show it beside the grade): the saved one, as its page shows it, on the
    // 100 scale. A Valorant review with none saved is null; League has no key.
    // A row saved before 9.1 has no key either, and index.js rates it once
    // in the background (fillRowRatings).
    ...(game === 'valorant' ? { rating: rowRating(r.rating) } : {}),
    verified: !!r.verified,
    // The Riot match it is linked to, so the match link never gives the same
    // match to a second review.
    matchId: r.matchId || null,
    // And when Riot says that match started, so Home places it in the rank
    // history by its own start (home-model.js startOf) rather than one put
    // back from `at`, which is when the watch ended it or Stop was pressed.
    matchStartedAt: Number.isFinite(r.matchStartedAt) && r.matchStartedAt > 0 ? r.matchStartedAt : null,
    // And when the screen saw it start (9.1, index.js onValorantMatchEnded):
    // When you play on Matches times a match never linked to Riot's record by
    // it (play-times.js startOf). Only on a review that kept one, so every row
    // saved before is written as it was.
    ...(Number.isFinite(r.watchedFrom) && r.watchedFrom > 0 ? { watchedFrom: r.watchedFrom } : {}),
    // A review recording was stopped in the middle of: it never owns its Riot
    // link against a later recording of the same match.
    stoppedLive: !!r.stoppedLive,
    // 'riot' when it was graded from Riot's record of a match the coach never
    // watched, so the list can say so (backfill.js).
    source: r.source || null,
    // Saved while the account had no games left (8.7): the list shows Riot's
    // numbers and the upgrade card's line for it. Only on a locked one, so
    // every row saved before is written as it was.
    ...(r.locked === true ? { locked: true } : {}),
    // From a recording the player imported (8.12), a live match's review in
    // every other way. Only on one, so every other row is written as it was.
    ...(r.imported === true ? { imported: true } : {}),
    // The clips of the deaths the player flagged (8.13), which the cap spares
    // (capClips). Only on a review that has some.
    ...(flaggedClips.length ? { flaggedClips } : {}),
    // Where its frames are in the AI log (8.2, index.js), so the list can say
    // whether they are still kept without opening the review. Null when the
    // log was off; left out for a review saved before 8.2, which kept none
    // and is looked up by when its match ended (ai-log-store.js scopeFor).
    ...(r.aiLog !== undefined ? { aiLog: r.aiLog || null } : {}),
    // ITS NARRATIVE STILL OWED (9.4.1, services/narrative-retry.js): the
    // launch's sweep reads the index alone for the reviews to ask again. Only
    // on one still to be asked, so every other row is written as it was.
    ...(r.narrativeOwed && (r.narrativeOwed.state === 'owed' || r.narrativeOwed.state === 'window') ? { owed: true } : {}),
  };
}

/**
 * A row as the list hands it out. A review graded from Riot's record alone has
 * no mistakes (insights.countable), but 8.0.3 and 8.1 wrote the first of the
 * list it then had into the index as its top one, and a row is only written
 * again when its own review is saved again. So it is cleaned on the way out,
 * for the library and Stats alike, and never rewritten on disk. Its top
 * mistake is in today's words too (9.1, mistake-titles.js): a row saved as
 * "Died where nobody could trade" lists as "Deaths nobody traded", as its
 * review now reads. A League row's mode lists by its name (9.2.3,
 * display.js lolMode): saved as the API's id, every row read "CLASSIC". And
 * its map by its name (display.js lolMap): the recorder keeps the API's
 * mapName as it comes ('Map11'), so every row read "Ahri on Map11". A map
 * that says the mode again (the Rift, "Summoner's Rift" in both) is left out,
 * so the row reads "Ahri" and its queue "Summoner's Rift", and an ARAM row
 * "Ahri on Howling Abyss" and "ARAM"; one the list has not met is left out.
 */
function listed(row) {
  if (!row) return row;
  let out = row;
  if (out.source === 'riot' && out.locked) { const { locked: _l, ...open } = out; out = open; }
  if (out.source === 'riot' && out.topMistake) out = { ...out, topMistake: null };
  else {
    const top = out.topMistake ? todaysTitle(null, out.topMistake) : null;
    if (top && top !== out.topMistake) out = { ...out, topMistake: top };
  }
  if (out.game === 'lol' && out.mode) {
    const name = Display.lolMode(out.mode) || null;
    if (name !== out.mode) out = { ...out, mode: name };
  }
  if (out.game === 'lol' && out.map) {
    const name = Display.lolMap(out.map);
    const map = name && name !== out.mode ? name : null;
    if (map !== out.map) out = { ...out, map };
  }
  return out;
}

class ReviewStore {
  /**
   * @param opts.year  the year record (year-record.js), which every save
   *   writes its row to and a removal on purpose takes it from; the library's
   *   own trim never does (docs/claude/wrapped.md)
   * @param opts.yearExtra  (id, review) => { rank } for the row, optional
   */
  constructor(root, opts) {
    this.root = root;
    this.year = (opts && opts.year) || null;
    this.yearExtra = (opts && typeof opts.yearExtra === 'function') ? opts.yearExtra : null;
    // A MATCH THE PLAYER DELETED IS NEVER SAVED AGAIN (9.2.2): the ids deleted
    // or being deleted this session (bury), which save() and saveClip() refuse.
    this.gone = new Set();
    // And the deletes that took, kept on disk for the launches after (entomb, a year each),
    // [{ id, game, matchId, at, deletedAt, claim? }]: deleted.json's rows as
    // last read whole this session (null until one read is whole, so a read
    // that failed is asked again, never kept as none), and the deletes that
    // took this session, which count whatever the file says and are written
    // into it once it can take them (`unsaved`, writeTombs).
    this.tombs = null;
    this.tombView = null;
    this.mine = new Map();
    this.unsaved = false;
    this.tombsSaid = false;
    this.tombRetryAt = 0;
    // Each page's cut copies of the reviews it reads (recentSlim), by the cut.
    this.slims = new Map();
  }

  /*
   * A MATCH THE PLAYER DELETED STAYS DELETED (9.2.2). A Valorant review's job
   * went on after the delete (a part stopped live, a match painted from the
   * screen before Riot's record came), and its later link try saved it again,
   * whole, its row and its year row with it; a League game deleted while its
   * clips were cut was saved back by them. So an id the player deleted is
   * buried (index.js deleteMatch buries it as the delete begins, removeMatch
   * once it all went), and nothing writes it again: save() answers null and
   * saveClip() 0, whichever path asks, a job's repaint, a backfill's upgrade
   * or its take back, Ask Coach's fill. Only the player's delete buries; a
   * review folded away (a match that resumed, a stop, a backfill taken back)
   * is not, and ids are never made twice.
   *
   * AND AFTER A RESTART (9.2.3, the review of 9.2.2). The burial was for the
   * session alone, and Connect after a restart, or after the delete in the
   * same session, graded the deleted match again from Riot's record under a
   * new id: it was back in Matches, Home and the year. So a delete that took
   * is kept on disk for a year, the newest 500 (entomb, deleted.json): its
   * id, which save() refuses at every launch while it is kept, its Riot
   * match id and, for a recording never linked, the time it claimed of
   * Riot's list, which a full run reads (backfill.js deletedHolds) to leave
   * that match out. A delete being tried is the
   * session's alone (bury): a launch after a crash mid delete finds the match
   * whole and saveable, never a review that can no longer be written.
   *
   * AND A READ OF THE FILE THAT FAILS LOSES NONE OF IT (the review of the
   * kept deletes). A scanner holding deleted.json the moment it was first
   * read (EBUSY, EPERM) made it read as no deletes, kept so for the session,
   * and the next delete wrote its one row over every other. Now only a file
   * read whole, or none there yet, is kept (readDeleted); one that could not
   * be read is asked again at every buried() and deleted(), this session's
   * deletes answering meanwhile; and the file is read again just before
   * every write and never written over unread: held, it is left alone and
   * the session's deletes are written once it reads; not whole, it is copied
   * aside (deleted.json.bad) and the whole rows it still holds are kept.
   */
  /** Bury an id: nothing saves it again this session. */
  bury(id) { if (ID_RE.test(String(id || ''))) this.gone.add(id); }
  /** Unbury it: a delete that did not take (held), whose match stays listed. */
  unbury(id) { this.gone.delete(id); }
  /** Whether the player deleted this id: this session, or at any launch kept (entomb). */
  buried(id) {
    if (this.gone.has(id)) return true;
    return this.tombsNow().some((r) => r.id === id);
  }

  /**
   * The kept deletes as known now, newest first: this session's and
   * deleted.json's. The file is read again until a read is whole (one that
   * failed is never kept as none), and a delete of this session it does not
   * hold yet is written into it first (writeTombs), so one the file could
   * not take at the delete goes in at the next ask that can: at once after
   * a read that was held, no sooner than TOMB_RETRY_MS after a write that
   * failed.
   */
  tombsNow() {
    if (this.unsaved && Date.now() >= this.tombRetryAt) this.writeTombs();
    if (this.tombs && this.tombView) return this.tombView;
    let disk = this.tombs;
    if (!disk) {
      const got = readDeleted(path.join(this.root, DELETED_FILE));
      if (got.whole) this.tombs = cleanDeleted(got.rows, Date.now());
      disk = this.tombs || got.rows;
    }
    const view = cleanDeleted([...this.mine.values(), ...disk], Date.now());
    // Kept while nothing changes, and only once the file has read whole.
    this.tombView = this.tombs ? view : null;
    return view;
  }

  /** The matches the player deleted, kept across launches (entomb), newest first. */
  deleted() {
    return this.tombsNow().map((r) => ({ ...r }));
  }

  /**
   * Keep that the player deleted this match, for the launches of a year after (9.2.3):
   * `row` is { id, game, matchId, at, claim? }, kept with when. Known for the
   * session at once, and written into deleted.json (writeTombs); a file that
   * cannot take it now (held, a full disk) is said and tried again at the
   * next ask, the next delete and the quit, never a throw out of the delete,
   * which took.
   */
  entomb(row) {
    if (!row || !ID_RE.test(String(row.id || ''))) return;
    this.mine.set(row.id, { ...row, deletedAt: Date.now() });
    this.tombView = null;
    this.unsaved = true;
    this.writeTombs();
  }

  /**
   * This session's deletes written into deleted.json, merged with what the
   * file holds NOW, read again just before: never written over a file that
   * could not be read. One held is left as it is, and its rows and the
   * session's go in together once it reads; one not whole is copied aside
   * first (deleted.json.bad, for a person to look at) and the whole rows it
   * still holds are kept. Through a temp file like the index. Returns
   * whether the file holds every delete of this session.
   */
  writeTombs() {
    const file = path.join(this.root, DELETED_FILE);
    const got = readDeleted(file);
    if (got.held) { this.tombRetryAt = 0; return this.tombsWait(`it could not be read (${got.held})`); }
    // A read that is whole is the file as it is, kept whether the write below takes or not.
    if (got.whole) { this.tombs = cleanDeleted(got.rows, Date.now()); this.tombView = null; }
    try {
      this.ensure();
      if (got.bad) fs.copyFileSync(file, `${file}.bad`);
      const rows = cleanDeleted([...this.mine.values(), ...got.rows], Date.now());
      writeJson(file, rows);
      this.tombs = rows;
      this.tombView = null;
      this.unsaved = false;
      this.tombRetryAt = 0;
      if (this.tombsSaid) console.log('[reviews] the matches deleted this session are kept for the next launch now');
      this.tombsSaid = false;
      return true;
    } catch (e) {
      this.tombRetryAt = Date.now() + TOMB_RETRY_MS;
      return this.tombsWait(`it could not be written (${e && (e.code || e.message)})`);
    }
  }

  /** The session's deletes waiting for deleted.json: said once until they go in, false. */
  tombsWait(why) {
    if (!this.tombsSaid) {
      this.tombsSaid = true;
      console.warn(`[reviews] the matches deleted this session are kept for it, and for the next launch once deleted.json takes them: ${why}`);
    }
    return false;
  }

  /** As the app goes: one more try for a delete deleted.json could not take yet (index.js before-quit). True when none waits. */
  flushDeleted() {
    return !this.unsaved || this.writeTombs();
  }

  /** The year record told of a save (by id, so a save again replaces): never a throw out of a save. */
  recordYear(id, game, at, review) {
    if (!this.year) return;
    try {
      const extra = this.yearExtra ? this.yearExtra(id, review) : null;
      this.year.put(id, game, at, review, extra);
    } catch (e) {
      console.warn('[reviews] the year record:', e && e.message);
    }
  }

  ensure() {
    if (!fs.existsSync(this.root)) fs.mkdirSync(this.root, { recursive: true });
  }

  /**
   * The library's rows, newest first.
   *
   * AN INDEX THAT CANNOT BE READ IS NEVER AN EMPTY LIBRARY. index.json cut
   * short by a power cut, or held by a scanner the moment it was read, used to
   * come back as no rows: the next save wrote an index of one review over
   * every other row, a remove wrote none, and the clip cap and Clear clips
   * then took every old review's folder for one no review owns and deleted it
   * whole, frames and all. So an index that is missing or unreadable is
   * rebuilt from the reviews on disk (rebuild()), and every write after it
   * writes the whole library back. A whole index is the list as it is.
   */
  index() {
    const rows = readJson(path.join(this.root, 'index.json'), null);
    if (!Array.isArray(rows)) return this.rebuild();
    if (!rows.some((r) => r && r.fromId)) return rows;
    // A row a rebuild could only make from its id: its review read again.
    return rows.map((r) => (r && r.fromId ? this.rowOf(r.id) || r : r));
  }

  /** One review's row from its own file, or null when it cannot be read. */
  rowOf(id) {
    const e = readJson(path.join(this.root, `${id}.json`), null);
    if (!e || !e.review) return null;
    const at = Number.isFinite(e.at) ? e.at : atOfId(id);
    return metaOf(id, e.game || String(id).split('-')[0], e.review, at);
  }

  /**
   * Every review on disk as the list's rows, newest first: what the index
   * says when it says nothing. A review whose own file cannot be read either
   * is still listed, its game and time from its id, and read again at the
   * next index() (fromId), so a moment's lock never unlists it for good.
   */
  rebuild() {
    let names = [];
    try { names = fs.readdirSync(this.root); } catch { return []; }
    const rows = [];
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      const id = name.slice(0, -'.json'.length);
      if (!ID_RE.test(id)) continue;
      const row = this.rowOf(id);
      if (row) { rows.push(row); continue; }
      const at = atOfId(id);
      if (at !== null) rows.push({ ...metaOf(id, id.split('-')[0], null, at), fromId: true });
    }
    rows.sort((a, b) => b.at - a.at);
    return rows;
  }

  /**
   * Save (or replace) one review.
   *
   * @param entry.id      the review's id, from newId(); the same id replaces
   * @param entry.game    'valorant' | 'lol'
   * @param entry.at      when the match ended
   * @param entry.review  the review object the window paints
   * @param entry.frames  { name: jpeg base64 } to keep beside it, optional
   */
  save({ id, game, at, review, frames }) {
    if (!ID_RE.test(String(id || ''))) throw new Error(`bad review id: ${id}`);
    // Deleted by the player (bury and entomb above): never written again.
    if (this.buried(id)) {
      console.log(`[reviews] ${id} was deleted by the player, not saved again`);
      return null;
    }
    this.ensure();
    const when = at || Date.now();
    writeJson(path.join(this.root, `${id}.json`), { id, game, at: when, review });
    if (frames && typeof frames === 'object') {
      const dir = path.join(this.root, id);
      for (const [name, b64] of Object.entries(frames)) {
        if (!FRAME_RE.test(name) || typeof b64 !== 'string') continue;
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, name), Buffer.from(b64, 'base64'));
      }
    }
    const rows = this.index().filter((r) => r && r.id !== id);
    rows.push(metaOf(id, game, review, when));
    rows.sort((a, b) => b.at - a.at);
    // THE TRIM: the oldest reviews past the cap go, files and folders. Their
    // rows in the year record STAY (trim() never tells it), so Wrapped keeps
    // a heavy player's January.
    for (const old of rows.splice(MAX_REVIEWS)) this.trim(old.id);
    writeJson(path.join(this.root, 'index.json'), rows);
    this.recordYear(id, game, when, review);
    return rows[0] && rows.find((r) => r.id === id);
  }

  /** A review pushed out by the cap: its files go, its index row is the caller's, its year row stays. */
  trim(id) {
    if (!ID_RE.test(String(id || ''))) return false;
    try { fs.rmSync(path.join(this.root, `${id}.json`), { force: true }); } catch {}
    try { fs.rmSync(path.join(this.root, id), { recursive: true, force: true }); } catch {}
    return true;
  }

  /** The list, newest first, optionally one game's. Never a retired game's. */
  list(game) {
    const rows = this.index().filter((r) => !retiredRow(r)).map(listed);
    return game ? rows.filter((r) => r.game === game) : rows;
  }

  /** One whole review, or null. Null for a retired game's: none can be opened. */
  get(id) {
    if (!ID_RE.test(String(id || '')) || retiredId(id)) return null;
    const e = readJson(path.join(this.root, `${id}.json`), null);
    if (!e || !e.review || isRetired(e.game) || isRetired(e.review.kind)) return null;
    // NO GAME, SO NO LOCK (9.2.4): a match graded from Riot's record alone
    // used a game until 29 Nov 2026, and past the last one was saved locked,
    // its grade kept under it. It counts as none now, so it reads open, here
    // and in its row (listed).
    if (e.review.source === 'riot' && e.review.locked === true) delete e.review.locked;
    return e;
  }

  /** The last `n` whole reviews of one game, newest first. */
  recent(game, n = 10) {
    return this.list(game).slice(0, n).map((r) => this.get(r.id)).filter(Boolean);
  }

  /**
   * A review file's stamp: its size, when it was written and its file id, or
   * null for an id that is not a review's or a file that cannot be read.
   * Every write goes through writeJson's temp file and rename, so each one
   * moves it.
   */
  stampOf(id) {
    if (!ID_RE.test(String(id || ''))) return null;
    try {
      const st = fs.statSync(path.join(this.root, `${id}.json`));
      return st.isFile() ? `${st.size}:${st.mtimeMs}:${st.ino}` : null;
    } catch { return null; }
  }

  /**
   * THE LAST `n` REVIEWS OF ONE GAME, EACH CUT TO WHAT ONE PAGE READS (9.2.3),
   * newest first, as recent() would hand them to `slim` (an entry as get()
   * gives it, to what is kept of it). The Profile page reads every saved
   * Valorant review for three figures (profile.js slimOf), and asked again on
   * every save and every account change: 300 files read and parsed in main,
   * 0.3 to 0.5 s, several times a match (measured on 300 copies of a 45 KB
   * review in the Temp folder, where a warm ask is about 40 ms now). Each cut
   * is kept by its file's stamp (stampOf) and the file is read again only once
   * that moved: a save, a clip deleted or cleared. A review gone from the list
   * goes from what is kept, and one that cannot be read is skipped, as
   * recent() skips it.
   */
  recentSlim(game, n, slim) {
    let kept = this.slims.get(slim);
    if (!kept) { kept = new Map(); this.slims.set(slim, kept); }
    const out = [];
    const listed = new Set();
    for (const r of this.list(game).slice(0, n)) {
      listed.add(r.id);
      const stamp = this.stampOf(r.id);
      const had = kept.get(r.id);
      if (stamp && had && had.stamp === stamp) { out.push(had.value); continue; }
      const e = stamp ? this.get(r.id) : null;
      if (!e) { kept.delete(r.id); continue; }
      const value = slim(e);
      kept.set(r.id, { stamp, value });
      out.push(value);
    }
    for (const id of [...kept.keys()]) if (!listed.has(id)) kept.delete(id);
    return out;
  }

  /** Whether a review is on disk by that id: its own file, read nowhere (the history's test of a review entry). */
  has(id) {
    if (!ID_RE.test(String(id || ''))) return false;
    try { return fs.statSync(path.join(this.root, `${id}.json`)).isFile(); } catch { return false; }
  }

  /** A kept frame as base64, or null. */
  frame(id, name) {
    if (!ID_RE.test(String(id || '')) || !FRAME_RE.test(String(name || ''))) return null;
    try { return fs.readFileSync(path.join(this.root, id, name)).toString('base64'); } catch { return null; }
  }

  /** Every kept frame of one review, { name: base64 }, to save it again whole. */
  framesOf(id) {
    const out = {};
    if (!ID_RE.test(String(id || ''))) return out;
    let names = [];
    try { names = fs.readdirSync(path.join(this.root, id)); } catch { return out; }
    for (const name of names) {
      const b64 = FRAME_RE.test(name) ? this.frame(id, name) : null;
      if (b64) out[name] = b64;
    }
    return out;
  }

  /*
   * THE NARRATIVE OWED'S BODY (9.4.1, services/narrative-retry.js): what was
   * sent to /match-review, kept beside the review in its own folder, never
   * in the review the page, Ask Coach and every other reader get. Its name is
   * neither a frame's nor a clip's, so neither list ever counts it, and it
   * goes with the folder (trim, remove, removeMatch). Never for a review the
   * player deleted. saveOwed returns whether it was written.
   */
  owedFile(id) {
    return ID_RE.test(String(id || '')) ? path.join(this.root, id, OWED_FILE) : null;
  }
  saveOwed(id, data) {
    const file = this.owedFile(id);
    if (!file || !data || typeof data !== 'object' || this.buried(id)) return false;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      writeJson(file, data);
      return true;
    } catch (e) {
      console.warn(`[reviews] ${id}'s owed narrative was not kept: ${e && (e.code || e.message)}`);
      return false;
    }
  }
  owedOf(id) {
    const file = this.owedFile(id);
    const got = file ? readJson(file, null) : null;
    return got && typeof got === 'object' ? got : null;
  }
  dropOwed(id) {
    const file = this.owedFile(id);
    if (!file) return false;
    try { fs.rmSync(file, { force: true }); } catch { return false; }
    return !fs.existsSync(file);
  }

  /**
   * The ids that saving review `id` dated `at` would push out of the cap, the
   * same sort save() makes. Replacing a review pushes nothing out.
   */
  pushedOutBy(id, at) {
    const all = this.index().filter(Boolean);
    if (all.some((r) => r.id === id)) return [];
    const rows = [...all, { id, at: at || Date.now() }].sort((a, b) => b.at - a.at);
    return rows.slice(MAX_REVIEWS).map((r) => r.id).filter((x) => x !== id);
  }

  /**
   * A review taken out ON PURPOSE (the player deleting an imported recording,
   * a match that resumed, a stop folded into the whole match, a backfill taken
   * back): its files, its index row and its year record row go, so the year
   * never counts a match that was deleted. The cap's trim is trim() above,
   * and removeRetired's is a game Occlara no longer coaches, which never had
   * a row; `skipIndex` is that one's.
   *
   * Returns whether its file and its folder are both off the disk (9.2.2):
   * a file another program has open (a clip in a player, our poster ffmpeg)
   * can keep part of the folder there, and true then would be a lie. The row
   * and the year row go either way, as they always did, for the callers that
   * fold a review away (a match that resumed, a stop); what stays is a folder
   * no review owns, which the cap and Clear clips take whole. Deleting a whole
   * match on the player's word is removeMatch() below, which never leaves
   * half a match behind and calls it deleted.
   */
  remove(id, skipIndex = false) {
    if (!this.trim(id)) return false;
    if (!skipIndex) {
      writeJson(path.join(this.root, 'index.json'), this.index().filter((r) => r.id !== id));
      if (this.year) { try { this.year.drop(id); } catch (e) { console.warn('[reviews] the year record:', e && e.message); } }
    }
    return !fs.existsSync(path.join(this.root, `${id}.json`)) && !fs.existsSync(path.join(this.root, id));
  }

  /**
   * A WHOLE MATCH DELETED BY THE PLAYER (index.js deleteMatch, 9.2.2), all of
   * it or the review stays. Its clips go first, one by one with their posters
   * (removeClipFile); then its folder (frames and the rest); and only once both
   * are off the disk its own file, its library row and its year row. A file
   * that will not go yet (on Windows, a clip open in another program, or our
   * poster ffmpeg reading it: index.js lets go of that first and tries again)
   * stops it there: the review stays listed with its file and row, and each
   * clip that did go is said deleted by the player (markClipDeleted), so its
   * page reads "You deleted its clip." and never a clip simply gone. True only
   * when every file of the match is off the disk.
   *
   * KEPT AS DELETED FOR A YEAR AFTER, THE NEWEST 500 (9.2.3, entomb), once its own file
   * is off the disk and before its row goes: its game, its Riot match id and
   * `keep.claim`, what a recording never linked claimed of Riot's list
   * (backfill.js claimOf, index.js works it out). `keep.matchId` stands in
   * for a review file that could not be read.
   */
  removeMatch(id, keep) {
    if (!ID_RE.test(String(id || ''))) return false;
    const dir = path.join(this.root, id);
    const file = path.join(this.root, `${id}.json`);
    const had = this.clipsOf(id).map((c) => c.name);
    for (const name of had) this.removeClipFile(id, name);
    const stays = () => {
      const left = new Set(this.clipsOf(id).map((c) => c.name));
      // A review file held for writing too is not marked; the clip then reads as gone, never a throw out of the delete.
      for (const name of had) {
        if (left.has(name)) continue;
        try { this.markClipDeleted(id, name); } catch (e) { console.warn(`[reviews] ${id} could not be told ${name} went: ${e && (e.code || e.message)}`); }
      }
      return false;
    };
    if (this.clipsOf(id).length) return stays();
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {
      console.warn(`[reviews] ${id}'s folder could not be deleted yet: ${e && (e.code || e.message)}`);
    }
    if (fs.existsSync(dir)) return stays();
    // What its kept delete says of it, read once, as its file goes.
    const was = readJson(file, null);
    try { fs.rmSync(file, { force: true }); } catch (e) {
      console.warn(`[reviews] ${id} could not be deleted yet: ${e && (e.code || e.message)}`);
    }
    // Its own file held (9.2.2): the clips and the folder went, and the
    // clips are said deleted by the player as on the other two paths, never
    // a clip simply gone from a match that was kept.
    if (fs.existsSync(file)) return stays();
    // Gone, all of it: nothing saves it again this session (bury above), nor
    // at a launch for a year after, and Connect leaves its match out (entomb).
    this.gone.add(id);
    const k = keep && typeof keep === 'object' ? keep : {};
    const r = was && was.review && typeof was.review === 'object' ? was.review : {};
    const matchId = (typeof r.matchId === 'string' && r.matchId) || (typeof k.matchId === 'string' && k.matchId) || null;
    this.entomb({
      id,
      game: (was && typeof was.game === 'string' && was.game) || String(id).split('-')[0],
      matchId,
      at: was && Number.isFinite(was.at) ? was.at : atOfId(id),
      ...(k.claim && typeof k.claim === 'object' ? { claim: k.claim } : {}),
    });
    writeJson(path.join(this.root, 'index.json'), this.index().filter((r2) => r2.id !== id));
    if (this.year) { try { this.year.drop(id); } catch (e) { console.warn('[reviews] the year record:', e && e.message); } }
    return true;
  }

  /**
   * Every saved review of a game Occlara no longer coaches, deleted: its
   * file, its folder (frames, clips) and its library row, and a file or a
   * folder of one left without a row too. Returns how many reviews went, 0
   * when there was nothing to delete.
   *
   * THE INDEX IS READ ONCE, and written back only from that one read. Read
   * again after the deletes, an index the disk did not hand over at that
   * moment (a scanner holding the file) came back as no rows at all, and was
   * written back empty over every Valorant and League row in the library. An
   * index that cannot be read is not written at all: its retired rows are
   * never listed or opened, and go at the next launch that reads it.
   */
  removeRetired() {
    const file = path.join(this.root, 'index.json');
    const read = readJson(file, null);
    const rows = Array.isArray(read) ? read : null;
    const ids = new Set((rows || []).filter(retiredRow).map((r) => r.id).filter((id) => ID_RE.test(String(id || ''))));
    let names = [];
    try { names = fs.readdirSync(this.root); } catch { names = []; }
    for (const name of names) {
      const id = name.endsWith('.json') ? name.slice(0, -'.json'.length) : name;
      if (ID_RE.test(id) && retiredId(id)) ids.add(id);
    }
    const gone = (r) => !!r && (ids.has(r.id) || retiredRow(r));
    const stale = !!rows && rows.some(gone);
    if (!ids.size && !stale) return 0;
    for (const id of ids) this.remove(id, true);
    if (stale) writeJson(file, rows.filter((r) => !gone(r)));
    return ids.size;
  }

  // ── Clips (8.3) ────────────────────────────────────────────────────────────
  // A clip of each moment a review looked at, cut from its match's recording
  // (review-clips.js). Kept in the review's folder beside its frames, so it
  // goes with the review whichever way the review goes (remove() above, or
  // pushed out of the library by save()). Never read whole into a review: the
  // page plays it by range through occlara-clip (clip-scheme.js), and this is
  // where that scheme's path comes from.

  /**
   * Where one clip of one review is kept, or null when the id is not a
   * review's or the name not a clip's (shared/clips.js CLIP_RE): that review's
   * own folder under the root, and nowhere else.
   */
  clipFile(id, name) {
    if (!ID_RE.test(String(id || '')) || !CLIP_RE.test(String(name || ''))) return null;
    return path.join(this.root, id, name);
  }

  /**
   * Keep one clip beside a review, WRITTEN BY PATH: the bytes go to the file
   * and nowhere else, never into the review's JSON or through base64 as its
   * frames do, a clip being a few MB. Through a temp file, so a page playing
   * the last one under that name never reads half of the next. Returns the
   * bytes kept, 0 when nothing was.
   */
  saveClip(id, name, bytes) {
    const file = this.clipFile(id, name);
    if (!file || !bytes || !bytes.length) return 0;
    // A match the player deleted: no clip makes its folder again (bury and entomb above).
    if (this.buried(id)) return 0;
    const dir = path.dirname(file);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const tmp = `${file}.tmp`;
    try {
      fs.writeFileSync(tmp, bytes);
      fs.renameSync(tmp, file);
    } catch (e) {
      try { fs.rmSync(tmp, { force: true }); } catch {}
      throw e;
    }
    return bytes.length;
  }

  /*
   * A clip's POSTER (Orbit, 28 Nov 2026, services/clip-posters.js): one still
   * of it, kept beside it as <clip>-poster.jpg, read only while its clip is
   * still there, and deleted wherever its clip is (keepClips, dropClips).
   */
  /** Where a clip's poster is kept, or null for an id or a clip name that is not one. */
  posterFile(id, clip) {
    const name = posterNameOf(clip);
    if (!name || !ID_RE.test(String(id || ''))) return null;
    return path.join(this.root, id, name);
  }

  /** A clip's poster as base64, or null: none made yet, or its clip gone. */
  poster(id, clip) {
    const file = this.posterFile(id, clip);
    if (!file || !this.hasClip(id, clip)) return null;
    try { return fs.readFileSync(file).toString('base64'); } catch { return null; }
  }

  /** Whether a clip's poster is made, read nowhere (Home, which asks for one to be made and draws none). */
  hasPoster(id, clip) {
    const file = this.posterFile(id, clip);
    return !!file && fs.existsSync(file);
  }

  /** Keep a clip's poster beside it, through a temp file; only while the clip is there. Returns the bytes kept. */
  savePoster(id, clip, bytes) {
    const file = this.posterFile(id, clip);
    if (!file || !bytes || !bytes.length || !this.hasClip(id, clip)) return 0;
    const tmp = `${file}.tmp`;
    try {
      fs.writeFileSync(tmp, bytes);
      fs.renameSync(tmp, file);
    } catch (e) {
      try { fs.rmSync(tmp, { force: true }); } catch {}
      return 0;
    }
    return bytes.length;
  }

  /**
   * A clip deleted, and its poster with it. True once the clip is off the
   * disk, false while it is still there (9.2.1): on Windows a program reading
   * it refuses the delete (EPERM), and swallowed, that left a clip on disk
   * whose review was told it was cleared. A clip that stays keeps its poster,
   * and every caller counts it as still there (index.js freeClips lets go of
   * it and tries again).
   */
  removeClipFile(id, clip) {
    const file = path.join(this.root, id, clip);
    try { fs.rmSync(file, { force: true }); } catch (e) {
      if (fs.existsSync(file)) {
        console.warn(`[clips] ${id} ${clip} could not be deleted yet: ${e && (e.code || e.message)}`);
        return false;
      }
    }
    if (fs.existsSync(file)) return false;
    const poster = this.posterFile(id, clip);
    if (poster) {
      try { fs.rmSync(poster, { force: true }); } catch (e) { console.warn(`[clips] ${id} ${clip}'s poster could not be deleted: ${e && (e.code || e.message)}`); }
    }
    return true;
  }

  /**
   * ONE CLIP DELETED BY THE PLAYER (9.1, the owner's item 18, CLIP_DELETE):
   * the file and its poster, nothing else. The review keeps its frames, facts
   * and grade, and its page shows the frames where the clip was (present()
   * asks the disk each time). Returns the bytes freed, 0 when there was no
   * such clip (a name that is not a clip's, or one already gone).
   */
  removeClip(id, name) {
    const file = this.clipFile(id, name);
    if (!file) return 0;
    let bytes = 0;
    try { const st = fs.statSync(file); if (!st.isFile()) return 0; bytes = st.size; } catch { return 0; }
    if (!this.removeClipFile(id, name) || this.hasClip(id, name)) return 0;
    this.markClipDeleted(id, name);
    return bytes;
  }

  /**
   * Say on the saved review that the player deleted this one clip (9.1), so
   * every page names it "Clip deleted" rather than taking it for one simply
   * missing (`review.clipsDeleted`, the clip names, each once, at most every
   * clip a review can name). Only the review's own file is written.
   */
  markClipDeleted(id, name) {
    if (!ID_RE.test(String(id || '')) || !CLIP_RE.test(String(name || ''))) return false;
    const file = path.join(this.root, `${id}.json`);
    const e = readJson(file, null);
    if (!e || !e.review) return false;
    const had = Array.isArray(e.review.clipsDeleted) ? e.review.clipsDeleted.filter((n) => typeof n === 'string' && CLIP_RE.test(n)) : [];
    if (had.includes(name)) return true;
    e.review.clipsDeleted = [...had, name].slice(-32);
    writeJson(file, e);
    return true;
  }

  /** Whether that clip is on disk. */
  hasClip(id, name) {
    const file = this.clipFile(id, name);
    if (!file) return false;
    try { return fs.statSync(file).isFile(); } catch { return false; }
  }

  /** One review's clips on disk: [{ name, bytes }], by name. */
  clipsOf(id) {
    if (!ID_RE.test(String(id || ''))) return [];
    let names = [];
    try { names = fs.readdirSync(path.join(this.root, id)); } catch { return []; }
    const out = [];
    for (const name of names.filter((n) => CLIP_RE.test(n)).sort()) {
      try {
        const st = fs.statSync(path.join(this.root, id, name));
        if (st.isFile()) out.push({ name, bytes: st.size });
      } catch {}
    }
    return out;
  }

  /**
   * A review's clips are the last look's: any other clip in its folder (one an
   * earlier look cut, of a round this one did not choose) goes. Returns how
   * many went; one that would not go yet is not counted (removeClipFile).
   */
  keepClips(id, names) {
    const keep = new Set(names || []);
    let gone = 0;
    for (const c of this.clipsOf(id)) {
      if (keep.has(c.name)) continue;
      if (this.removeClipFile(id, c.name)) gone += 1;
    }
    return gone;
  }

  /**
   * Every clip kept, review by review, oldest first: { bytes, clips, reviews,
   * byReview: [{ id, at, bytes, clips }] }. A folder of clips whose review is
   * gone from the library (written as it went) sorts before every review.
   */
  clipUsage() {
    const rows = this.index().filter(Boolean);
    const at = new Map(rows.map((r) => [r.id, r.at]));
    const flagged = new Map(rows.filter((r) => Array.isArray(r.flaggedClips)).map((r) => [r.id, r.flaggedClips]));
    let dirs = [];
    try { dirs = fs.readdirSync(this.root, { withFileTypes: true }); } catch { dirs = []; }
    const byReview = [];
    for (const d of dirs) {
      if (!d.isDirectory() || !ID_RE.test(d.name)) continue;
      const list = this.clipsOf(d.name);
      if (!list.length) continue;
      // Owned when its review is on disk, listed or not: a folder is only
      // deleted whole when no review is left to lose its frames.
      const listed = at.has(d.name);
      const owned = listed || fs.existsSync(path.join(this.root, `${d.name}.json`));
      byReview.push({
        id: d.name, at: listed ? at.get(d.name) : owned ? (atOfId(d.name) ?? -Infinity) : -Infinity, owned,
        bytes: list.reduce((n, c) => n + c.bytes, 0), clips: list.length,
        ...(flagged.has(d.name) ? { flagged: flagged.get(d.name) } : {}),
      });
    }
    byReview.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return {
      bytes: byReview.reduce((n, r) => n + r.bytes, 0),
      clips: byReview.reduce((n, r) => n + r.clips, 0),
      reviews: byReview.length,
      byReview,
    };
  }

  /**
   * THE CAP. Past `capBytes` together, the clips go a review at a time, the
   * oldest review first (a folder no review owns before any), until what is
   * left fits. A review that lost its clips keeps its frames, its facts and
   * its grade, and is told why (clipsCleared, 'space'), which its page says.
   * A DEATH THE PLAYER FLAGGED KEEPS ITS CLIP (8.13): the cap passes over it,
   * and only Clear clips or deleting the review takes it. Returns the ids
   * cleared, oldest first.
   *
   * A CLIP THAT WOULD NOT GO YET (removeClipFile, 9.2.1) is not freed, so the
   * cap counts only the bytes that actually went, and STOPS at it: it never
   * takes a newer review's clips for an older one's that is held, or the
   * held clip, once let go, would be deleted as well and a review lost its
   * clips for space that was never short. The review it is in, if any of its
   * clips did go, is told (clipsCleared, among the ids returned): a clip
   * still on disk plays as ever (present() asks the disk), and the ones that
   * went say they were cleared for space, never a review silently stripped.
   * `out`, when given: `out.left`, how many would not go, and `out.held`,
   * [{ id, names }], which, for index.js to let go of and try again.
   *
   * BUT NEVER FOR GOOD (9.2.2). A clip another program keeps open (an old
   * clip opened in a player from Explorer) held the cap at that review for as
   * long as it stayed open, and the folder grew past the limit. `stuck(id,
   * name)`, when given, says a held clip is held for good: index.js marks one
   * still held after a whole round of tries (about four seconds, our own
   * ffmpeg stopped before each), never one held for a moment. The cap still
   * tries to delete it first, but where every clip of a review that stayed is
   * such a one, it moves on past that review instead of stopping, its bytes
   * still counted as kept, and says so in `out.skipped` ([{ id, names }]);
   * `out.left` and `out.held` name only the clips held for a moment.
   */
  capClips(capBytes, flaggedNow, out, stuck) {
    if (out) { out.left = 0; out.held = []; out.skipped = []; }
    const forGood = typeof stuck === 'function' ? stuck : () => false;
    const cap = Number(capBytes);
    if (!Number.isFinite(cap) || cap < 0) return [];
    const u = this.clipUsage();
    // `flaggedNow`: id -> names, for a review whose flagged clips were cut and
    // whose next version is not saved yet. Flagged clips do not count against
    // the cap, so a pile of them never clears every other clip.
    const spareOf = (r) => new Set([...(r.flagged || []), ...((flaggedNow && flaggedNow.get(r.id)) || [])]);
    let total = 0;
    for (const r of u.byReview) {
      const spare = spareOf(r);
      total += this.clipsOf(r.id).filter((c) => !spare.has(c.name)).reduce((n, c) => n + c.bytes, 0);
    }
    const cleared = [];
    for (const r of u.byReview) {
      if (total <= cap) break;
      const spare = spareOf(r);
      const going = this.clipsOf(r.id).filter((c) => !spare.has(c.name));
      if (!going.length) continue;
      const left = this.dropClips(r, 'space', spare);
      const stays = new Set(left.map((c) => c.name));
      const went = going.filter((c) => !stays.has(c.name));
      total -= went.reduce((n, c) => n + c.bytes, 0);
      if (!left.length || (r.owned && went.length)) cleared.push(r.id);
      if (!left.length) continue;
      const brief = left.filter((c) => !forGood(r.id, c.name));
      if (!brief.length) {
        // Held for good, every one: passed over, never counted freed.
        if (out) out.skipped.push({ id: r.id, names: left.map((c) => c.name) });
        continue;
      }
      if (out) { out.left += brief.length; out.held.push({ id: r.id, names: brief.map((c) => c.name) }); }
      break;
    }
    return cleared;
  }

  /**
   * Every clip, gone (Clear clips in Settings), each review told so. Returns
   * the ids cleared: every review any clip of which went. One a clip of which
   * would not go yet is told for the ones that did (that clip, on disk,
   * plays as ever) and is left out only when none went; clipUsage still
   * counts what stayed, for index.js to try again.
   *
   * `only` (9.2.2), when given: id -> the names of the clips to go (a Set or
   * a list), the clips on disk when Clear clips was pressed. Any other clip
   * stays, and a review it does not name is not touched or told: a clip cut
   * after the press (a look landing while a held clip is tried again) is no
   * clip the player asked to clear.
   */
  clearClips(reason, only) {
    const why = reason === 'space' ? 'space' : 'cleared';
    const cleared = [];
    for (const r of this.clipUsage().byReview) {
      let spare = null;
      if (only) {
        const names = only.get(r.id);
        if (!names) continue;
        const going = new Set(names);
        spare = new Set(this.clipsOf(r.id).map((c) => c.name).filter((n) => !going.has(n)));
      }
      const before = this.clipsOf(r.id).filter((c) => !(spare && spare.has(c.name))).length;
      if (!before) continue;
      if (this.dropClips(r, why, spare).length < before) cleared.push(r.id);
    }
    return cleared;
  }

  /**
   * One review's clips deleted, and the review told why; a folder no review
   * owns, deleted whole. Returns the clips still on disk that were to go
   * ([{ name, bytes }]). The review is told once any of them went, so one
   * that lost some never reads as if nothing happened; a clip still there
   * plays as ever (9.2.1). None went, it is not told. A clip in `spare` stays,
   * and a folder no review owns that holds one loses only its other clips,
   * never the folder whole (9.2.2).
   */
  dropClips(r, why, spare) {
    if (!r.owned) {
      const keeps = !!spare && this.clipsOf(r.id).some((c) => spare.has(c.name));
      if (keeps) {
        for (const c of this.clipsOf(r.id)) if (!spare.has(c.name)) this.removeClipFile(r.id, c.name);
        return this.clipsOf(r.id).filter((c) => !spare.has(c.name));
      }
      try { fs.rmSync(path.join(this.root, r.id), { recursive: true, force: true }); } catch (e) {
        console.warn(`[clips] ${r.id}, a folder no review owns, could not be deleted yet: ${e && (e.code || e.message)}`);
      }
      return this.clipsOf(r.id);
    }
    let went = 0;
    for (const c of this.clipsOf(r.id)) {
      if (spare && spare.has(c.name)) continue;
      if (this.removeClipFile(r.id, c.name)) went += 1;
    }
    const left = this.clipsOf(r.id).filter((c) => !(spare && spare.has(c.name)));
    if (went || !left.length) this.markClipsCleared(r.id, why);
    return left;
  }

  /**
   * Say on the saved review that its clips were cleared, and why: 'space'
   * (the cap) or 'cleared' (Settings). Only the review's own file is written:
   * the library's row carries nothing about clips.
   */
  markClipsCleared(id, reason) {
    if (!ID_RE.test(String(id || ''))) return false;
    const file = path.join(this.root, `${id}.json`);
    const e = readJson(file, null);
    if (!e || !e.review) return false;
    e.review.clipsCleared = { reason: reason === 'space' ? 'space' : 'cleared', at: Date.now() };
    writeJson(file, e);
    return true;
  }
}

module.exports = { ReviewStore, newId, metaOf, MAX_REVIEWS, ID_RE, FRAME_RE, CLIP_RE, MAX_DELETED, DELETED_KEEP_MS, OWED_FILE };
