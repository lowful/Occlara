'use strict';

/**
 * The League recorder. It watches a game and says NOTHING while it is running.
 *
 * WHY IT IS SILENT, and this is not a limitation to engineer around later.
 * Riot's League policy lists exactly one approved overlay category, "game
 * overlays that provide static data that is available prior to the game", and
 * bans two things that describe a live coaching tip precisely: products that
 * "provide any game-session-specific information that would be previously
 * unknown to the player", and "apps that dictate player decisions". Riot's
 * VALORANT policy names the legitimate alternative in the same breath: altering
 * behaviour "upon reflection, learning and coaching the player game over game".
 *
 * So this records, and the coaching happens afterwards. Nothing reaches the
 * overlay while the player is in champion select or on the Rift.
 *
 * WHAT IT READS. The Live Client Data API on 127.0.0.1:2999, which Riot
 * documents on the developer portal and which needs no API key. It is not the
 * LCU, which Riot classes as unsupported for third parties. It is not memory
 * reading, not file access and not input automation, so the founding promise
 * still holds: this client only ever sees what is already on the player's own
 * machine and screen.
 *
 * THE SCHEMA IS NOT VERIFIED AGAINST A LIVE GAME. No League client was running
 * when this was written, so field names come from Riot's published docs rather
 * than from a real payload. Everything is therefore read through num(), str()
 * and arr(), which treat absence as UNKNOWN. A field name that turns out wrong
 * produces "not measured", never a confident wrong number. The raw event list
 * is stored verbatim so a first real game can be inspected and the readers
 * corrected without having lost anything.
 */

const EventEmitter = require('events');
const https = require('https');

const HOST = '127.0.0.1';
const PORT = 2999;

/** Every 2s. The game is on the same machine, so this costs nothing, and the
 *  snapshots (gold held, who was alive into an objective) land within two
 *  seconds of the moment they describe instead of five. Events never needed
 *  it: /eventdata returns the full list and is de-duplicated by EventID. */
const POLL_MS = 2000;

/** Snapshot marks, in seconds of game time. Both are standard coaching
 *  checkpoints: CS at 10 minutes and deaths before 15 minutes. */
const MARK_10 = 600;
const MARK_15 = 900;

/** After this many consecutive failures following a live game, the game has gone quiet. */
const GONE_STRIKES = 3;

/*
 * GONE QUIET IS NOT OVER (screen-silence.md). The endpoint is served by the
 * game itself, so a crash (a bugsplat), a hang or a reconnect takes it down
 * exactly as the end of a game does, and the player is still in that game:
 * it went on without them and they press Reconnect. Ended at once, its review
 * opened and raised the window over a game still being played, and the rest of
 * it was recorded as a second game, claimed again. So a game gone quiet is
 * held, still live, still sealed, for this long; back within it, at the same
 * player and champion and a clock no earlier than it was, it is the same game
 * and goes on in the same record. Only a GameEnd seen, or this running out,
 * ends it.
 */
const RECONNECT_GRACE_MS = 4 * 60 * 1000;

/** A clock this far behind the last poll is still the same game (rounding, a pause). */
const SAME_GAME_SLACK_SEC = 30;

/** The game clock against the wall clock, one point a poll: two hours of them. */
const TIMELINE_MAX = 3600;

const num = (v) => (typeof v === 'number' && isFinite(v) ? v : null);
const str = (v) => (typeof v === 'string' ? v : '');
const arr = (v) => (Array.isArray(v) ? v : []);

/**
 * The client serves HTTPS with a SELF SIGNED certificate, so a normal request
 * fails verification.
 *
 * This agent is scoped to these requests and nothing else. Setting
 * NODE_TLS_REJECT_UNAUTHORIZED=0, which is the answer most snippets give, would
 * disable certificate checking for the WHOLE process, including the licence
 * check and the coaching API. That would turn a local convenience into a real
 * security hole, so it is never done here.
 */
const agent = new https.Agent({ rejectUnauthorized: false, keepAlive: true });

function getJson(path, timeoutMs = 4000) {
  return new Promise((resolve) => {
    const req = https.request(
      { host: HOST, port: PORT, path, method: 'GET', agent, timeout: timeoutMs },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { body += c; });
        res.on('end', () => {
          if (res.statusCode !== 200) return resolve(null);
          try { resolve(JSON.parse(body)); } catch { resolve(null); }
        });
      },
    );
    // No game running is the normal state, not an error. Every failure path
    // resolves null and the caller simply waits.
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.end();
  });
}

/** Is a game in progress right now? Cheap enough to call from the UI. */
async function probe() {
  const g = await getJson('/liveclientdata/gamestats');
  if (!g) return { running: false };
  return {
    running: true,
    gameMode: str(g.gameMode),
    mapName: str(g.mapName),
    gameTime: num(g.gameTime) || 0,
  };
}

class LolRecorder extends EventEmitter {
  /**
   * @param opts.role  the player's role, for grading
   * @param opts.band  their rank band, for grading
   * @param opts.log   line logger
   */
  constructor(opts) {
    super();
    const o = opts || {};
    this.getRole = o.getRole || (() => '');
    this.getBand = o.getBand || (() => null);
    this.log = o.log || (() => {});
    this.now = typeof o.now === 'function' ? o.now : () => Date.now();
    this.graceMs = Number.isFinite(o.graceMs) ? o.graceMs : RECONNECT_GRACE_MS;
    this.timer = null;
    this.reset();
  }

  reset() {
    this.live = false;        // a game is currently being recorded
    this.strikes = 0;
    this.goneSince = null;    // the game went quiet at (RECONNECT_GRACE_MS), still live
    this.me = '';
    this.allies = [];
    this.champion = '';
    this.events = [];
    this.seenEventIds = new Set();
    this.at10 = null;         // scores snapshot at MARK_10
    this.at15 = null;
    this.last = null;         // most recent scores snapshot
    this.lastGameTime = 0;
    this.mapName = '';
    this.gameMode = '';
    // THE GAME'S CLOCK ON THE WALL CLOCK (8.3): every poll's gameTime beside
    // when it was read, so a death the game stamps in game seconds is found in
    // the match recorded on this PC, which counts in wall time (wallAt). And
    // when the game was first seen, from which its recording is kept.
    this.timeline = [];
    this.liveSince = null;
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick().catch(() => {}), POLL_MS);
    this.log('[lol] recorder watching for a game, no tips will be shown');
    this.emit('status', { running: true, watching: true, game: 'lol' });
    this.tick().catch(() => {});
  }

  stop() {
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
    // A game gone quiet (a crash, a reconnect, or an end with no GameEnd seen)
    // and then stopped is graded as far as it was seen, as it would have been
    // once its grace ran out: 'stop' says it may still be being played, so
    // index.js saves it and holds the seal, opening nothing.
    if (this.live && this.goneSince !== null) {
      const record = this.toRecord('stop');
      this.log('[lol] stopped while the game was quiet: kept, held');
      this.reset();
      this.emit('status', { running: false, watching: false, game: 'lol' });
      this.log('[lol] recorder stopped');
      this.emit('game', record);
      return;
    }
    // A game abandoned part way is not graded: a partial record would produce
    // confident numbers about a game that did not finish.
    this.reset();
    this.emit('status', { running: false, watching: false, game: 'lol' });
    this.log('[lol] recorder stopped');
  }

  async tick() {
    const all = await getJson('/liveclientdata/allgamedata');

    if (!all) {
      if (!this.live) return;                 // no game, nothing to do, stay quiet
      // Gone quiet: held for the grace (RECONNECT_GRACE_MS), then over. The
      // endpoint disappearing is how a game ends without a GameEnd seen, and
      // how a crash or a reconnect looks too.
      if (this.goneSince !== null) {
        if (this.now() - this.goneSince >= this.graceMs) this.finish('client-gone');
        return;
      }
      this.strikes += 1;
      if (this.strikes >= GONE_STRIKES) {
        this.goneSince = this.now();
        this.log('[lol] the game went quiet: held, in case it comes back');
      }
      return;
    }
    this.strikes = 0;

    const stats = all.gameData || {};
    const gameTime = num(stats.gameTime) || 0;
    const players = arr(all.allPlayers);
    const active = all.activePlayer || {};

    let replaced = null;
    if (this.live && this.goneSince !== null) {
      // Answering again, with no players (loading, a stale endpoint): not back yet.
      if (!players.length) {
        if (this.now() - this.goneSince >= this.graceMs) this.finish('client-gone');
        return;
      }
      if (this.sameGame(active, players, gameTime, stats)) {
        this.goneSince = null;
        this.log('[lol] the game is back: the same game, recorded on');
      } else {
        // Another game already: the quiet one is over, kept without being
        // shown, since this one is being played (index.js finishLolGameNow).
        // Handed over once this one is live below, so nothing reads the
        // moment between them as no game.
        replaced = this.toRecord('replaced');
        this.log('[lol] a new game began while the last was quiet: the last is kept');
        this.reset();
      }
    }

    if (!this.live) {
      // Do not start recording off a stale endpoint from a previous game.
      if (!players.length) return;
      this.live = true;
      this.liveSince = Date.now();
      this.mapName = str(stats.mapName);
      this.gameMode = str(stats.gameMode);
      this.identify(active, players);
      this.log(`[lol] recording ${this.gameMode || 'a game'} as ${this.champion || 'unknown champion'}`);
      this.emit('status', { running: true, watching: true, recording: true, game: 'lol' });
    }
    if (replaced) this.emit('game', replaced);

    this.notePoll(gameTime, Date.now());
    this.lastGameTime = gameTime;
    this.collectEvents(all);

    const mine = this.mePlayer(players);
    if (mine) {
      const snap = this.snapshot(mine, gameTime);
      this.last = snap;
      if (!this.at10 && gameTime >= MARK_10) this.at10 = snap;
      if (!this.at15 && gameTime >= MARK_15) this.at15 = snap;
    }

    // A clean GameEnd is the other way a game finishes.
    if (this.events.some((e) => str(e.EventName) === 'GameEnd')) this.finish('game-end');
  }

  /**
   * Work out who the player is and who is on their side.
   *
   * Riot moved from summonerName to the riotId fields, and both appear in the
   * wild depending on patch and region, so every candidate is tried and the
   * first non-empty one wins. Getting this wrong would silently grade someone
   * else's game, so it is also recorded on the result for inspection.
   */
  identify(active, players) {
    this.me = str(active.riotId) || str(active.summonerName)
      || str((active.riotIdGameName && active.riotIdTagLine)
        ? active.riotIdGameName + '#' + active.riotIdTagLine : '');

    const key = (p) => str(p.riotId) || str(p.summonerName)
      || str((p.riotIdGameName && p.riotIdTagLine) ? p.riotIdGameName + '#' + p.riotIdTagLine : '');

    const mine = players.find((p) => key(p) === this.me);
    this.champion = mine ? str(mine.championName) : '';
    const team = mine ? str(mine.team) : '';
    this.allies = players
      .filter((p) => str(p.team) === team && key(p) !== this.me)
      .map(key)
      .filter(Boolean);
  }

  /** One poll's game clock, read at `wall` (ms). A clock that went backwards is not this game's. */
  notePoll(gameTime, wall) {
    const t = num(gameTime);
    if (t === null || !Number.isFinite(wall)) return;
    const last = this.timeline[this.timeline.length - 1];
    if (last && t < last.t) return;
    this.timeline.push({ t, wall });
    if (this.timeline.length > TIMELINE_MAX) this.timeline.shift();
  }

  mePlayer(players) {
    const key = (p) => str(p.riotId) || str(p.summonerName)
      || str((p.riotIdGameName && p.riotIdTagLine) ? p.riotIdGameName + '#' + p.riotIdTagLine : '');
    return players.find((p) => key(p) === this.me) || null;
  }

  snapshot(p, gameTime) {
    const s = p.scores || {};
    return {
      t: gameTime,
      cs: num(s.creepScore),
      kills: num(s.kills),
      deaths: num(s.deaths),
      assists: num(s.assists),
      ward: num(s.wardScore),
      level: num(p.level),
      items: arr(p.items).map((i) => ({ id: num(i.itemID), name: str(i.displayName), slot: num(i.slot) })),
    };
  }

  /**
   * Accumulate events, de-duplicated by EventID.
   *
   * The endpoint returns the FULL list every poll rather than only new entries,
   * so appending blindly would multiply every kill by the number of polls and
   * turn a 4 death game into a 200 death one.
   */
  collectEvents(all) {
    const list = arr((all.events || {}).Events);
    for (const e of list) {
      if (!e || typeof e !== 'object') continue;
      const id = num(e.EventID);
      const k = id === null ? `${str(e.EventName)}@${num(e.EventTime)}` : `id:${id}`;
      if (this.seenEventIds.has(k)) continue;
      this.seenEventIds.add(k);
      this.events.push(e);
    }
  }

  /**
   * The game that went quiet, back? The same player on the same champion in
   * the same mode and map, its clock no earlier than the last poll's (with a
   * little slack). A new game starts at the beginning of its clock.
   */
  sameGame(active, players, gameTime, stats) {
    const me = str(active.riotId) || str(active.summonerName)
      || str((active.riotIdGameName && active.riotIdTagLine) ? active.riotIdGameName + '#' + active.riotIdTagLine : '');
    if (!me || me !== this.me) return false;
    const mine = this.mePlayer(players);
    if (!mine || str(mine.championName) !== this.champion) return false;
    if (str(stats.gameMode) !== this.gameMode || str(stats.mapName) !== this.mapName) return false;
    return gameTime >= this.lastGameTime - SAME_GAME_SLACK_SEC;
  }

  /** Build the record the grader expects, then hand it over. */
  finish(reason) {
    if (!this.live) return;
    const record = this.toRecord(reason);
    this.log(`[lol] game finished (${reason}), ${this.events.length} events recorded`);
    this.reset();
    this.emit('status', { running: true, watching: true, recording: false, game: 'lol' });
    this.emit('game', record);
  }

  /**
   * The shape lol-grader.gradeGame() expects.
   *
   * Anything not actually observed stays null so the grader reports "not
   * measured". A zero here would grade as a failure, which is the specific way
   * this kind of code lies.
   */
  toRecord(endedBy) {
    const mineDeaths = this.events.filter((e) =>
      str(e.EventName) === 'ChampionKill' && str(e.VictimName) === this.me);

    return {
      me: this.me,
      allies: this.allies,
      champion: this.champion,
      role: this.getRole(),
      band: this.getBand(),
      map: this.mapName,
      mode: this.gameMode,
      stats: {
        gameTimeSec: this.lastGameTime || null,
        // Measured AT the ten minute mark, not extrapolated from the final
        // total, which would flatter anyone who farmed well late.
        csAt10: this.at10 ? this.at10.cs : null,
        deathsBy15: mineDeaths.filter((e) => (num(e.EventTime) || 0) <= MARK_15).length,
        wardScore: this.last ? this.last.ward : null,
        // Not derivable from this API. Left null ON PURPOSE so the grader says
        // "not measured" rather than scoring a zero.
        deathsAhead: null,
        goldHeldSec: null,
      },
      final: this.last,
      at10: this.at10,
      at15: this.at15,
      events: this.events,
      // When the game was first seen, and its clock on the wall clock, for the
      // clips of its deaths (8.3); neither is kept in the review.
      startedAt: this.liveSince,
      timeline: this.timeline.slice(),
      // Kept so a first real game can be inspected when a field name turns out
      // to be wrong for the current patch.
      recordedWith: { poll: POLL_MS, endpoint: `https://${HOST}:${PORT}` },
      // How it ended: 'game-end' (GameEnd seen), 'client-gone' (quiet past
      // the grace), 'stop' (stopped while quiet) or 'replaced' (a new game
      // began while it was quiet). Only the first two may open its review.
      endedBy: typeof endedBy === 'string' ? endedBy : null,
    };
  }
}

/**
 * The wall time (ms) a moment of the game's own clock (seconds, as its events
 * are stamped) happened at, from the timeline the polls kept: the last poll at
 * or before it, carried on at one second a second. A pause holds the game
 * clock while the wall clock runs, and the last poll before the moment is the
 * one after any pause before it. A moment before the first poll (recording
 * started mid game) is carried back from the first. Null with no timeline.
 */
function wallAt(timeline, gameTime) {
  const t = num(gameTime);
  const pts = arr(timeline).filter((p) => p && num(p.t) !== null && Number.isFinite(p.wall));
  if (t === null || !pts.length) return null;
  let at = null;
  for (const p of pts) { if (p.t <= t) at = p; else break; }
  const from = at || pts[0];
  return from.wall + (t - from.t) * 1000;
}

module.exports = { LolRecorder, probe, wallAt, POLL_MS, MARK_10, MARK_15, TIMELINE_MAX, GONE_STRIKES, RECONNECT_GRACE_MS };
