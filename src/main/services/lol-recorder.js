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
 * produces "not measured", never a confident wrong number. Nothing of a game's
 * events is kept: the record goes once its review is built. What a first real
 * game leaves to correct the readers from is a few lines in the app's log,
 * counts and field names that name no one (note, readout; league.md, "The
 * first real game").
 */

const EventEmitter = require('events');
const https = require('https');
const names = require('../../shared/lol-names');
const { LOL_NO_GAME } = require('../../shared/display');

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

/** A snapshot is the mark's only within this long after it (9.2.3). The first
 *  poll past 10:00, however late, was CS at 10: a recording started at 20:00
 *  said "CS at 10:00: 160", and its baseline failed the games after it. A
 *  game polled every 2 s always has one inside; a late start, or a reconnect
 *  across the mark, honestly has none, and the grader says not measured. */
const MARK_SLACK_SEC = 30;

/** The scores as a game ended are the last poll's, or one no older than this
 *  before it: a player whose row could not be found for longer (a name with no
 *  tag that another row came to have) has none, never an earlier scoreline. */
const FINAL_SLACK_SEC = 60;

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

/*
 * NO GAME AT ALL (9.2.3): the practice tool and the tutorials (TUTORIAL,
 * TUTORIAL_MODULE_1 and on), the breakdown's own no games, from the one list
 * (display.js LOL_NO_GAME). A ten minute warm up was sealed, recorded, claimed
 * as a counted game, graded on the Rift's terms and added to the Rift's
 * baseline, and left from the menu its review opened about four minutes later,
 * over the champion select the player had queued into. Such a mode never goes
 * live. Nor does Teamfight Tactics ('TFT'), another game of the same client,
 * which serves the same endpoint with the player in it: a match of it was a
 * counted game, graded as League on 0 CS and a ward score of 0.
 */
const NO_GAME = LOL_NO_GAME;

/**
 * This many answers of one game the player is not found in, and it is said not
 * to be recorded (unread): a minute of polls with the game's clock running. A
 * loading screen, whose activePlayer may have no name yet, has none to run, so
 * it says nothing, and an answer that gives no clock at all counts. Whatever
 * the clock says, four minutes of them are no loading screen.
 */
const UNREAD_POLLS = 30;
const UNREAD_POLLS_MAX = 120;

/** The forms a turret's name is seen in, for the log's counts (readout). */
const TURRET_FORM = /^Turret_(T1|T2|TOrder|TChaos)_/;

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
    // Each poll's turn, and the newest one whose answer was read (tick):
    // never reset, so an answer asked before a game ended stays older than
    // the one that ended it.
    this.asked = 0;
    this.answered = 0;
    // A GAME THE PLAYER CANNOT BE FOUND IN IS STILL SEALED (9.2.3). The
    // answer's, not a record's, so reset() leaves it: true once the game
    // answers with players, is not over, is no NO_GAME mode, and activePlayer
    // does not say it is a spectator's, but the player's row is not found
    // (activePlayer absent, empty, an error in its place, or naming them in a
    // form the rows do not have: the schema is unverified). index.js
    // matchInProgress() reads it as live, so the window is sealed, Ask Coach
    // refuses and Learn and the weekly report stay shut, as they were for
    // every answer with players before only the player's own game went live;
    // nothing of it is recorded, claimed or reviewed.
    //
    // HELD AS A LIVE GAME'S SEAL IS. It goes off when the player is found
    // (then it is live), when the game is seen over (a GameEnd) or an answer
    // is no game at all (NO_GAME), on a stop, which holds the seal, and with
    // the game quiet for the grace (presentQuiet): no answer for three polls,
    // or one that says nothing of it, with no players or a spectator's, as a
    // crash, a hang or a reconnect still loading looks. One such answer took
    // the seal off mid game, with the keys, the pages and Ask Coach.
    this.present = false;
    this.presentQuiet = null;
    // Not found for long enough to be no loading screen (UNREAD_POLLS): the
    // Recording screen says the game is not recorded (index.js sealWords),
    // and, over, one notice does (the 'missed' event). Every answer counted,
    // and those with the clock running. presentRest: what is on is the rest
    // of a game whose record the grace handed over, which has a review. And
    // the last clock and the champions seen of it (presentHere), by which
    // another game is told from the same one still loading.
    this.presentAnew();
    this.reset();
  }

  reset() {
    this.live = false;        // a game is currently being recorded
    this.unseen = '';         // the last kind of answer with no game to record that was logged (note)
    this.strikes = 0;
    this.goneSince = null;    // the game went quiet at (RECONNECT_GRACE_MS), still live
    this.heard = null;        // quiet, the last answer that may be a game loading: { at, gameTime, players } (quietOver)
    this.me = '';
    this.allies = [];
    this.enemies = [];        // the rest of the game, so an event's name shared with one of them is no one's (lol-names.js sides)
    this.others = 0;          // how many other players the game lists, named or not (lol-names.js killsOf)
    this.team = '';           // the player's side, ORDER or CHAOS, so a turret is ours or theirs by its own name (lol-review.js)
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
      this.log(this.readout());
      this.reset();
      this.emit('status', { running: false, watching: false, game: 'lol' });
      this.log('[lol] recorder stopped');
      this.emit('game', record);
      return;
    }
    // A game abandoned part way is not graded: a partial record would produce
    // confident numbers about a game that did not finish. But it is most
    // likely still being played, recorded (live) or not (present, answering
    // or gone quiet), so 'held' has index.js hold the seal until the player
    // opens a page, as a stop mid match does in Valorant: without it the
    // pages were back over the game the moment Stop was pressed.
    const on = this.live || this.present;
    const unread = this.unread && !this.presentRest;
    this.reset();
    this.unpresent();
    this.emit('status', { running: false, watching: false, game: 'lol' });
    this.log('[lol] recorder stopped');
    if (on) this.emit('held', { unread });
  }

  /**
   * An answer of a game the player is not found in (present).
   *
   * ANOTHER GAME THAN THE LAST ANSWER'S STARTS ITS OWN COUNTS, the seal on
   * throughout. A remake, or a game left early, is followed by the next inside
   * the grace with no GameEnd seen between them, so nothing took the seal off
   * (unpresent), and the next was said not to be recorded all through its
   * loading. It is another by a clock behind the last one that is running, or
   * that comes with a champion the answers before did not have: a loading
   * screen's clock is 0, the same game's still loading a reconnect too.
   *
   * @param gameTime  its clock, or null with none given
   * @param players   its rows
   */
  presentHere(gameTime, players) {
    const cast = arr(players).map((p) => (p && typeof p === 'object' ? str(p.championName) : '')).filter(Boolean);
    const behind = gameTime !== null && this.presentClock !== null && gameTime < this.presentClock - SAME_GAME_SLACK_SEC;
    const newcomer = !!this.presentCast && cast.some((c) => !this.presentCast.has(c));
    if (behind && (gameTime >= 1 || newcomer)) this.presentAnew();
    this.present = true;
    this.presentQuiet = null;
    this.presentPolls += 1;
    if (gameTime === null || gameTime >= 1) this.presentPlayed += 1;
    if (gameTime !== null && (this.presentClock === null || gameTime > this.presentClock)) this.presentClock = gameTime;
    if (cast.length) this.presentCast = new Set([...(this.presentCast || []), ...cast]);
    if (this.presentPlayed >= UNREAD_POLLS || this.presentPolls >= UNREAD_POLLS_MAX) this.unread = true;
  }

  /** Nothing counted, or known, of the game sealed yet. */
  presentAnew() {
    this.unread = false;
    this.presentPolls = 0;
    this.presentPlayed = 0;
    this.presentRest = false;
    this.presentClock = null;
    this.presentCast = null;
  }

  /** That game quiet: nothing answered for three polls, or an answer that says nothing of it. Held for the grace, as a live one is. */
  presentGone() {
    if (this.presentQuiet === null) this.presentQuiet = this.now();
    if (this.now() - this.presentQuiet < this.graceMs) return;
    this.log('[lol] the game you were not found in went quiet past the grace: the seal is let go');
    this.unpresent(true);
  }

  /**
   * No game the player cannot be found in is on any more.
   * @param over  it is over, rather than found or stopped: one long enough to
   *   have been said not to be recorded (unread), none of it recorded, is told
   *   of once, now that nothing is played ('missed')
   */
  unpresent(over) {
    const missed = !!over && this.unread && !this.presentRest;
    this.present = false;
    this.presentQuiet = null;
    this.presentAnew();
    if (missed) this.emit('missed');
  }

  /**
   * THE QUIET GAME'S GRACE HAS RUN OUT, WHATEVER THE POLL IT RAN OUT ON GAVE.
   * Where an answer inside the grace may have been a game loading (heard: one
   * naming no one for the player, or with no players, which the game's own
   * process answers as it loads), that game is sealed (present) before the
   * quiet one is handed over, so its review never opens over it. By the last
   * such answer, quiet from when it came: the poll that crosses the grace may
   * fail (a busy loading screen, a 404 between two answers), and that one
   * failed poll opened the review over the game being reconnected to. It is
   * the rest of the quiet game unless its clock says another (presentHere).
   */
  quietOver() {
    const heard = this.heard;
    if (heard && this.now() - heard.at < this.graceMs) {
      this.presentRest = true;
      this.presentClock = this.lastGameTime || null;
      this.presentHere(heard.gameTime, heard.players);
      // Answering this moment, with players, it is on. Otherwise that answer is
      // where its quiet began.
      if (heard.at !== this.now() || !heard.players.length) this.presentQuiet = heard.at;
    }
    this.finish('client-gone');
  }

  async tick() {
    // AN ANSWER OLDER THAN ONE ALREADY READ IS DROPPED (9.2.3). The polls are
    // 2 s apart and a request may take 4 s, so two can be in flight at once,
    // and the older one can land last: read after the answer that held the
    // GameEnd, it held none, and started the game over as a second record.
    const asked = ++this.asked;
    const all = await getJson('/liveclientdata/allgamedata');
    if (asked < this.answered) return;
    this.answered = asked;

    if (!all) {
      if (!this.live) {
        // A game the player is not found in, gone quiet: its seal is held as a
        // live game's is (present), three failed polls and then the grace.
        if (this.present) {
          this.strikes += 1;
          if (this.presentQuiet !== null || this.strikes >= GONE_STRIKES) this.presentGone();
        }
        return;                               // no game, nothing to do, stay quiet
      }
      // Gone quiet: held for the grace (RECONNECT_GRACE_MS), then over. The
      // endpoint disappearing is how a game ends without a GameEnd seen, and
      // how a crash or a reconnect looks too.
      if (this.goneSince !== null) {
        if (this.now() - this.goneSince >= this.graceMs) this.quietOver();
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
    const kind = this.kindOf(all, players, active, stats);

    let replaced = null;
    if (this.live && this.goneSince !== null) {
      // Answering again, with no players (loading, a stale endpoint), or with
      // no name for the player yet (a reconnect still loading): not back yet,
      // and nothing to say it is another game either (9.2.3).
      if (!players.length || !names.idsOf(active).length) {
        // What may be a game loading is remembered for the end of the grace
        // (quietOver): an answer that is a game all the same (activePlayer
        // absent, empty or an error in its place, the reconnect still loading),
        // or one with no players. A GameEnd, or a mode that is no game, says
        // none is; a spectator's answer says nothing of it, as with present.
        if (kind === 'game' || kind === 'blank') this.heard = { at: this.now(), gameTime: num(stats.gameTime), players };
        else if (kind === 'over' || kind === 'none') this.heard = null;
        if (this.now() - this.goneSince >= this.graceMs) this.quietOver();
        return;
      }
      if (this.sameGame(active, players, gameTime, stats)) {
        this.goneSince = null;
        this.log('[lol] the game is back: the same game, recorded on');
      } else {
        // Another game already: the quiet one is over, kept without being
        // shown, since this one is being played (index.js finishLolGameNow).
        // Handed over once this one is live below, so nothing reads the
        // moment between them as no game; an answer that is no game to start
        // (below) hands it over with none live.
        replaced = this.toRecord('replaced');
        this.log('[lol] a new game began while the last was quiet: the last is kept');
        this.log(this.readout());
        this.reset();
      }
    }

    if (!this.live) {
      // NOT A GAME TO START (kindOf), and a quiet one a new answer replaced is
      // still handed over, with nothing live. An end screen or a NO_GAME mode
      // is no game, nothing to seal. An answer with no players, or a
      // spectator's, where the player at this PC plays no one, starts no seal
      // and takes none off a game on: that one is held for its grace (present).
      if (kind !== 'game') {
        this.note(kind, {
          over: '[lol] an end screen answers: nothing of it is recorded',
          none: '[lol] the practice tool, a tutorial or Teamfight Tactics answers: no game',
          blank: '[lol] an answer with no players (loading, or a stale endpoint): no game',
          watching: "[lol] a spectated game or a replay answers (activePlayer's error says so): not recorded, not sealed",
        }[kind]);
        if (kind === 'over' || kind === 'none') this.unpresent(true);
        else if (this.present) this.presentGone();
        if (replaced) this.emit('game', replaced);
        return;
      }
      // THE PLAYER'S OWN GAME ONLY (9.2.3). A spectated game or a replay
      // answers with its players: it went live all the same, sealed the
      // window for the whole game, was recorded, claimed as a game and opened
      // as an empty review. So the player is looked for in every answer until
      // found (an activePlayer with no name yet is tried again on the next),
      // and only then is it live: found by identify (names.rowOf), and found
      // again by the key it keeps, since every number of the game is read off
      // the row mePlayer finds. Not found in a game that is no spectator's,
      // it may still be the player's own (activePlayer absent, an error, or
      // naming them in a form the rows do not have): the seal FAILS CLOSED,
      // sealed as a game is while nothing of it is recorded (present), where
      // it had been left open for the whole game.
      const found = this.identify(active, players);
      if (!found || !this.mePlayer(players)) {
        this.presentHere(num(stats.gameTime), players);
        this.note('unread', '[lol] a game answers and you are not found among its players: sealed, not recorded'
          + ` (activePlayer has ${names.namedBy(active).join(', ') || 'no name'}, the rows ${names.namedBy(players[0]).join(', ') || 'none'})`);
        if (replaced) this.emit('game', replaced);
        return;
      }
      this.unpresent();
      this.live = true;
      this.unseen = '';
      this.liveSince = Date.now();
      this.mapName = str(stats.mapName);
      this.gameMode = str(stats.gameMode);
      this.log(`[lol] recording ${this.gameMode || 'a game'} as ${this.champion || 'unknown champion'}`);
      this.log(`[lol] you are named by ${names.namedBy(active).join(', ')}, your row by ${names.namedBy(found).join(', ')}, the map '${this.mapName}'`);
      this.emit('status', { running: true, watching: true, recording: true, game: 'lol' });
    }
    if (replaced) this.emit('game', replaced);

    // An answer with no players says nothing of the game being recorded: its
    // clock (none, read as 0) was kept as the game's, so a game that ended on
    // one had no length, was never counted, and any clock was the same game.
    if (kind === 'blank') return;

    this.notePoll(gameTime, Date.now());
    this.lastGameTime = gameTime;
    this.collectEvents(all);

    const mine = this.mePlayer(players);
    if (mine) {
      const snap = this.snapshot(mine, gameTime);
      this.last = snap;
      if (!this.at10 && gameTime >= MARK_10 && gameTime < MARK_10 + MARK_SLACK_SEC) this.at10 = snap;
      if (!this.at15 && gameTime >= MARK_15 && gameTime < MARK_15 + MARK_SLACK_SEC) this.at15 = snap;
    }

    // A clean GameEnd is the other way a game finishes.
    if (this.events.some((e) => str(e.EventName) === 'GameEnd')) this.finish('game-end');
  }

  /*
   * WHAT AN ANSWER IS (9.2.3), for tick:
   *   'over'      events that already hold a GameEnd: the end cinematic and
   *               the Victory or Defeat screen, served until Continue with the
   *               whole game's event list on every poll, so each poll of it
   *               went live again, took the GameEnd and finished again in the
   *               same tick, a record every 2 s, each claimed, saved and
   *               opened over the last, its CS at 10 the final CS;
   *   'none'      a mode that is no game at all (NO_GAME);
   *   'blank'     no players: loading, or a stale endpoint from a previous
   *               game. It says nothing of a game already on, so it never ends
   *               one or takes its seal off, as 'over' and 'none' do;
   *   'watching'  a spectated game or a replay, a replay of the player's own
   *               game too, whose players include them: activePlayer an error
   *               that says so (lol-names.js isSpectator), and no other error;
   *   'game'      one the player may be in.
   */
  kindOf(all, players, active, stats) {
    if (arr((all.events || {}).Events).some((e) => e && typeof e === 'object' && str(e.EventName) === 'GameEnd')) return 'over';
    if (NO_GAME.test(str(stats.gameMode).trim())) return 'none';
    if (!players.length) return 'blank';
    return names.isSpectator(active) ? 'watching' : 'game';
  }

  /** A line logged once for each run of answers of one kind (kindOf, and 'unread'), naming no one. */
  note(kind, line) {
    if (this.unseen === kind) return;
    this.unseen = kind;
    this.log(line);
  }

  /**
   * Work out who the player is and who is on their side.
   *
   * Riot moved from summonerName to the riotId fields, and both appear in the
   * wild depending on patch and region, so the player's row is the one that
   * shares the Riot ID with activePlayer (lol-names.js rowOf), and the player
   * is known by that row's own key from then on. Getting this wrong would
   * silently grade someone else's game, so it is also recorded on the result
   * for inspection. No row found (a spectator, a replay, a game name two rows
   * share) leaves no key, no champion and no game to go live on (tick): known
   * by activePlayer's own name in its place, the first row of that name, an
   * enemy's as likely, was read as the player's. The player's row listed
   * twice is the player, never an ally (lol-names.js samePlayer): kept among
   * the allies by object alone, it made the player's own Riot ID no one's,
   * and every death, turret and objective of theirs went unmatched.
   *
   * @returns the player's row, or null
   */
  identify(active, players) {
    const rows = arr(players);
    const mine = names.rowOf(active, rows);
    this.me = mine ? names.keyOf(mine) : '';
    this.champion = mine ? str(mine.championName) : '';
    const team = mine ? str(mine.team) : '';
    this.team = team;
    const others = rows.filter((p) => p && typeof p === 'object' && p !== mine && !(mine && names.samePlayer(p, mine)));
    // Counted named or not: where a row has no name, a name in the event list
    // that is nobody's may be that player's (lol-names.js killsOf).
    this.others = others.length;
    this.allies = others.filter((p) => str(p.team) === team).map(names.keyOf).filter(Boolean);
    // Every other player too (9.2.3): events name players by the game name
    // alone, and one an enemy shares with the player or an ally is no one's.
    this.enemies = others.filter((p) => str(p.team) !== team).map(names.keyOf).filter(Boolean);
    return mine;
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

  /**
   * The player's own row, by the key identify() found it under: none for a
   * player not found, and none where several rows have a key with no tag,
   * which is then no one's for sure (names.rowOf's rule).
   */
  mePlayer(players) {
    if (!this.me) return null;
    const rows = arr(players).filter((p) => p && typeof p === 'object' && names.keyOf(p) === this.me);
    return rows.length === 1 || names.hasTag(this.me) ? rows[0] || null : null;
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
    const mine = names.rowOf(active, arr(players));
    if (!mine || !this.me || names.keyOf(mine) !== this.me) return false;
    if (str(mine.championName) !== this.champion) return false;
    if (str(stats.gameMode) !== this.gameMode || str(stats.mapName) !== this.mapName) return false;
    return gameTime >= this.lastGameTime - SAME_GAME_SLACK_SEC;
  }

  /** Build the record the grader expects, then hand it over. */
  finish(reason) {
    if (!this.live) return;
    const record = this.toRecord(reason);
    this.log(`[lol] game finished (${reason}), ${this.events.length} events recorded`);
    this.log(this.readout());
    this.reset();
    this.emit('status', { running: true, watching: true, recording: false, game: 'lol' });
    this.emit('game', record);
  }

  /** The player's scores as the game ended (FINAL_SLACK_SEC), or null. */
  finalScores() {
    return this.last && this.lastGameTime - this.last.t <= FINAL_SLACK_SEC ? this.last : null;
  }

  /** The event list's deaths, by whose each was (lol-names.js killsOf), beside the scoreboard's count of the player's. */
  kills() {
    const final = this.finalScores();
    return names.killsOf(this.events, this.me, this.allies, this.enemies, final ? final.deaths : null, this.others);
  }

  /**
   * WHAT THE GAME'S LIST LOOKED LIKE, in one line of counts for the log that
   * names no one: whose deaths its names were, the turrets' namings, who took
   * the dragons and barons. The schema is unverified and nothing of a game's
   * events is kept, so this is what a first real game is read against
   * (league.md, "The first real game").
   */
  readout() {
    const read = this.kills();
    const final = this.finalScores();
    const who = names.sides(this.me, this.allies, this.enemies);
    const n = (f) => read.kills.filter(f).length;
    const turrets = { T1: 0, T2: 0, TOrder: 0, TChaos: 0, other: 0 };
    const taken = { ours: 0, theirs: 0, neither: 0 };
    for (const e of this.events) {
      if (str(e.EventName) === 'TurretKilled') turrets[(TURRET_FORM.exec(str(e.TurretKilled)) || [])[1] || 'other'] += 1;
      if (str(e.EventName) === 'DragonKill' || str(e.EventName) === 'BaronKill') taken[who.team(e.KillerName) || 'neither'] += 1;
    }
    const all = (o) => Object.keys(o).map((k) => `${k} ${o[k]}`).join(', ');
    return `[lol] read ${read.kills.length} kills (yours ${n((k) => k.victim === 'me')}, allies' ${n((k) => k.victim === 'ally')}, `
      + `enemies' ${n((k) => k.victim === 'enemy')}, a shared name's ${n((k) => k.shared)}, no player's ${n((k) => !k.victim && !k.shared)}, `
      + `with no time ${n((k) => k.t === null)}), the scoreboard's deaths ${final && final.deaths !== null ? final.deaths : 'not given'}; `
      + `turrets ${all(turrets)}; dragons and barons ${all(taken)}${read.unread ? '; ITS NAMES COULD NOT BE READ' : ''}`;
  }

  /**
   * The shape lol-grader.gradeGame() expects.
   *
   * Anything not actually observed stays null so the grader reports "not
   * measured". A zero here would grade as a failure, which is the specific way
   * this kind of code lies.
   */
  toRecord(endedBy) {
    // The victim by its game name as well as its Riot ID (lol-names.js sides):
    // the event list has no tags, and compared exactly no death was ever the
    // player's, so deaths by 15 was a measured 0. A death before 15:00 that
    // may be the player's and cannot be told apart (a game name they share
    // with another side), or a list whose names were not read (killsOf),
    // leaves the count not measured, never a 0.
    const final = this.finalScores();
    const read = this.kills();
    const by15 = read.kills.filter((k) => (k.t || 0) <= MARK_15);
    const deathsBy15 = read.unread || by15.some((k) => k.maybeMe) ? null
      : by15.filter((k) => k.victim === 'me').length;

    return {
      me: this.me,
      allies: this.allies,
      // Never saved or shown: for matching an event's name alone (buildReview).
      enemies: this.enemies,
      others: this.others,
      // ORDER or CHAOS: a turret is ours or theirs by its own name (lol-review.js objectives).
      team: this.team || null,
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
        deathsBy15,
        wardScore: final ? final.ward : null,
        // Not derivable from this API. Left null ON PURPOSE so the grader says
        // "not measured" rather than scoring a zero.
        deathsAhead: null,
        goldHeldSec: null,
      },
      final,
      at10: this.at10,
      at15: this.at15,
      events: this.events,
      // When the game was first seen, and its clock on the wall clock, for the
      // clips of its deaths (8.3); neither is kept in the review.
      startedAt: this.liveSince,
      timeline: this.timeline.slice(),
      // How it was read. The whole record goes once its review is built.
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

module.exports = { LolRecorder, probe, wallAt, POLL_MS, MARK_10, MARK_15, MARK_SLACK_SEC, TIMELINE_MAX, GONE_STRIKES, RECONNECT_GRACE_MS, UNREAD_POLLS, UNREAD_POLLS_MAX, NO_GAME };
