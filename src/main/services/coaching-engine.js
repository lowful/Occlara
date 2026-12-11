'use strict';

const EventEmitter = require('events');
const api = require('./api-client');
const agentData = require('./agent-data');
const { API, CAPTURE_TIERS } = require('../../shared/config');

// Reads allowed in flight at once: two until the read's latency is measured,
// then as many as its p90 needs to keep the gap (inFlightLimit), never past
// four. At a fixed two, a read a second held only while p90 stayed under 2.2
// seconds, and auto ran at two seconds falling to three on real sessions. Four
// covers a slow model without letting it build a queue of stale frames.
const MIN_IN_FLIGHT = 2;
const MAX_IN_FLIGHT = 4;
// How long a read is waited for. The server gives up on one at 9 seconds
// (READ_TIMEOUT_MS in server/routes/coach.js), so a read still out at 12 will
// never be answered, and replies are applied in capture order: at the 30
// seconds every other call gets, one hung read held every reply behind it
// that long.
const READ_TIMEOUT_MS = 12000;
const spectate = require('../../shared/spectate-tells');
const { weaponWord, mapWord, placeWord, seenWord } = require('../../shared/log-words');
const { RoundLedger, clockSeconds, isBuyPhase, BUY_MAX_LEFT, ROUND_SECONDS } = require('../../shared/valorant-rounds');
const { MatchEndWatch, isFinalScore } = require('../../shared/match-end');
const { ReadCadence } = require('../../shared/read-cadence');
const { validBand } = require('../../shared/rank-band');
const valorantReview = require('../../shared/valorant-review');
const { failureOf, retryInOf } = require('../../shared/narrative-owed');

/**
 * The match reader. Lives in the main process; the heavy screen capture runs in
 * a Worker Thread (injected as captureFunction) so the game never stalls.
 *
 * It reads the game and says NOTHING during a match. Every read goes through
 * the guards in updateMatchContext into the round ledger, and when the match
 * ends the review is written from that ledger.
 *
 * Emits:
 *   'status'       'coaching' | 'paused' | 'stopped'
 *   'notice'       { kind, text } a problem worth one line on the panel
 *   'cadence'      the current gap between reads, in ms
 *   'match-ended'  snapshot, the moment a match is over or recording stops
 *   'match-review' (reviewText, snapshot) once the narrative is written
 *   'match-resumed' { startedAt, from } the last end was wrong, its review is void
 */
class CoachingEngine extends EventEmitter {
  constructor(opts = {}) {
    super();
    this.licenseKey      = opts.licenseKey || '';
    this.captureFunction = opts.captureFunction || null;
    // How often the game is read. 'auto' starts at the fastest tier and steps
    // with measured latency; a number pins it (from Settings).
    this.captureSpeed = CAPTURE_TIERS.includes(Number(opts.captureSpeed)) ? Number(opts.captureSpeed) : 'auto';
    this.gapMs = this.captureSpeed === 'auto' ? CAPTURE_TIERS[0] : this.captureSpeed;
    this.inFlight = 0;
    this.seq = 0;
    this.nextSeq = 0;
    this.pending = new Map();
    this.latencies = [];
    this.readErrors = 0;
    this.lastSendAt = 0;
    this.rateLimitedAt = 0;   // the server's read limiter last answered 429
    this.captureTimes = [];   // the capture helper's time per frame, for the log
    // How far above the gap each phase reads (read-cadence.js), and the reads
    // it held back since the last capture log line, by phase.
    this.readCadence = new ReadCadence();
    this.skipped = {};
    this.skipMark = 0;
    this.lastNote = null;
    this.lastUltRead = null;  // this frame's own ultimate read, for the ledger's strict rule
    this.lastHpRead = null;   // this frame's own health read, after the guards, for the health a death was fought on
    this.frameAt = 0;         // when the frame being applied was CAPTURED
    this.onTrial = null;      // a death on a weak tell, waiting one read for its verdict (judgeTrial)
    this.deathClock = null;   // { at, left } the round clock at the last registered death
    this.returnHeld = false;  // a return from the dead read once, waiting for a second read
    this.newMatchRun = null;  // { from, reads, ledger, before, context } the next match's low score, read `reads` times since `from`,
                              // and the old match as the first low read found it, kept when `from` and `reads` start again;
                              // { low, frames } the last low score read and every game frame since `from`, for the new match's ledger
    this.newMatchHeld = false; // this frame read that low score and is waiting for the verdict
    // Experimental settings, read live from the store so a settings flip
    // applies to the very next capture: { proPlaybook: 'off'|'on'|'hybrid' }.
    this.experiments = typeof opts.experiments === 'function' ? opts.experiments : () => ({});
    // The library's repeating mistake keys (index.js recurringNow), asked once
    // as a match ends for its review request, never per frame. None given, none sent.
    this.recurring = typeof opts.recurring === 'function' ? opts.recurring : () => [];
    // AI decision log: gets { at, image, state, tip, shown } per analyzed frame,
    // for the "what did the coach see and say" viewer. No-op when not provided.
    this.diagnostics = typeof opts.diagnostics === 'function' ? opts.diagnostics : null;
    // The look at the agent's own image of a frame (lookForAgent): the
    // player's bar cut out of the read's frame and scaled up, a base64 JPEG or
    // null (agent-crop.js, Electron's nativeImage, which index.js hands in and
    // a test stands in for). Without one the look sends nothing.
    this.cropAgent = typeof opts.cropAgent === 'function' ? opts.cropAgent : null;
    // How many looks a match may send (AGENT_LOOKS_PER_MATCH, 0: the look is
    // off), held here so a test can run the look as it runs once it is on.
    this.agentLooksPerMatch = AGENT_LOOKS_PER_MATCH;

    this.matchContext = freshContext();

    this.isRunning   = false;
    this.isCapturing = false;
    this.paused      = false;
    this.shouldAbort = false;
    this.lastCaptureTime = 0;

    this.lastServerStatus = null; // last HTTP status (0 = network/unreachable)
    this.warnedFailure    = false; // one-time server "why no AI tips" notice
    this.failStreak       = 0;     // consecutive analyze failures (1 is a hiccup, 2+ is real)
    this.aiCreditsOutAt   = 0;     // when the AI last reported out of credits (402), 0 = fine
    this.capped           = null;  // { at } the account had no games left (402 cap), null = reading (8.7)
    this.warnedCapture    = false; // one-time capture-failure notice
    this.lastAuthSuspect  = 0;     // throttle for 401/403 -> license re-check

    this.enemyHistory  = [];      // recent enemy spots/angles the AI reported
    this.lastWarnedSpot = null;   // de-dupe the "they keep peeking X" warning
    this.lastPhaseChange = null;  // { from, to, at }: round-transition awareness
    this.inLobby        = false;  // server saw a menu/lobby: silence ALL tips
    // A START THAT NEVER REACHES A GAME (index.js, no-game-watch.js): whether
    // any reply since Start was not LOBBY, and when the last LOBBY was captured.
    this.sawGame        = false;
    this.lastLobbyAt    = 0;
    this.matchMemory    = [];     // running log of the match (rounds, streaks, reads)
    this.playerNotes    = [];     // observed FACTS about what the player did on screen
    this.analyzedFrames = 0;      // frames analyzed this session (warm-up gate)
    this.lastDeathAt    = 0;      // when the player last died (death-review window)
    this.deathTipsSent  = 0;      // coaching tips shown since that death (capped, then silence)
    this.lastRoundLostAt = 0;     // when the team last lost a round (round-review window)
    this.aliveFalseStreak = 0;    // consecutive alive:false reads (2 confirm a death)
    this.firstHalfSide    = null; // locked first-half side; halftime flip is then arithmetic
    this.pendingFirstSide = null; // needs two agreeing reads before locking
    this.lockedSide       = null; // sticky side for the window halftime math cannot cover
    this.sideChallenge    = null; // a contradicting side read waiting for a second opinion
    this.pendingMap       = null; // map needs two agreeing reads before locking
    // Game mode decides the halftime math: swiftplay halves are 4 rounds,
    // unrated/competitive halves are 12. Locked from two agreeing HUD reads,
    // from score/round arithmetic (a 6th round win or a 10th round can only
    // be a standard match), from round 5's buy phase (a pistol round only in
    // swiftplay), or from a side swap read in the buy phase of rounds 5-8.
    this.pendingMode      = null; // vision-reported mode awaiting a 2nd agreeing read
    this.standardEvidence = 0;    // consecutive frames whose score/round prove standard
    this.swapEvidence     = 0;    // consecutive flipped buy phase side reads in rounds 5-8
    this.swapAtFour       = 0;    // the same in round 4's own buy phase (Spike Rush swaps after 3)
    this.spikeRushOver    = 0;    // reads past Spike Rush's first to 4 while it is locked
    this.economyEvidence  = 0;    // round 5 buy reads with more than pistol credits (standard)
    this.pistolEvidence   = 0;    // round 5 buy reads with a pistol round's timer (swiftplay)
    this.buyAtFiveEvidence = 0;   // buy phases with a team on 5 wins (standard)
    this.firstHalfLockedAt = null; // the round the first-half side was locked in

    // THE MATCH, as the post-match review will tell it. The ledger records each
    // round from the guarded context, the watch decides when the match is
    // over, and matchStartedAt marks which tips belong to this match rather
    // than to the one before it in the same session.
    this.ledger = new RoundLedger();
    this.endWatch = new MatchEndWatch();
    this.matchStartedAt = Date.now();
    // The match the watch just ended, kept until a new one shows itself in case
    // it was not over (RESUME in match-end.js), and what was read since, so a
    // resumed match loses nothing.
    this.endedMatch = null;
    this.afterEnd = [];
    // A match a new one closed into the library (closeUnendedMatch), with its
    // own ledger. Set after that close's own beginMatch, so it is kept through
    // the match that closed it, until the next beginMatch (that match's end,
    // another new match or another close) or a Start: the save of its review
    // (match-ended, index.js onValorantMatchEnded) reads when the screen saw
    // it start off its own rounds (watchedFrom), and the ledger in hand is
    // the new match's by then. Never resumed, unlike endedMatch.
    this.closedMatch = null;
    // The look for the match's agent on the player's own HUD (lookForAgent),
    // and this frame's spectate read, which the look weighs.
    this.agentLook = freshLook();
    this.hudRead = null;

    this.timers = [];
    this.loopTimer = null;
  }

  // ── lifecycle ───────────────────────────────────────────────────────────────
  start() {
    if (this.isRunning) return;
    this.isRunning = true;
    this.paused = false;
    this.shouldAbort = false;
    this.matchContext = freshContext();
    this.inFlight = 0;
    this.seq = 0;
    this.nextSeq = 0;
    this.pending = new Map();
    this.latencies = [];
    this.readErrors = 0;
    this.lastSendAt = 0;
    this.rateLimitedAt = 0;
    this.capped = null;
    this.captureTimes = [];
    this.readCadence.reset();
    this.skipped = {};
    this.skipMark = 0;
    this.warnedFailure = false;
    this.warnedCapture = false;
    this.failStreak = 0;
    this.enemyHistory = [];
    this.lastWarnedSpot = null;
    this.lastPhaseChange = null;
    this.inLobby = false;
    this.sawGame = false;
    this.lastLobbyAt = 0;
    this.matchMemory = [];
    this.playerNotes = [];
    this.analyzedFrames = 0;
    this.lastDeathAt = 0;
    this.deathTipsSent = 0;
    this.firstHalfSide = null;
    this.pendingFirstSide = null;
    this.lockedSide = null;
    this.sideChallenge = null;
    this.pendingMap = null;
    this.scoreboardChallenge = null;   // pending implausible round/score read
    this.lastScoreAt = 0;              // when a round/score read was last believed, for the rate ceiling
    this.seenLabels = [];              // location labels the game printed, for map fingerprinting
    this.mapConfirmedByLabels = false; // once true, the model cannot change the map
    this.mapDoubt = 0;                 // else a stale doubt keeps blocking callouts
    this.mapChallenger = null;
    this.labelDoubt = 0;               // printed labels the locked map does not have, since the lock
    this.aliveFalseStreak = 0;
    this.lastUltRead = null;
    this.lastHpRead = null;
    this.frameAt = 0;
    this.onTrial = null;
    this.deathClock = null;
    this.returnHeld = false;
    this.newMatchRun = null;
    this.newMatchHeld = false;
    this.pendingMode = null;
    this.standardEvidence = 0;
    this.swapEvidence = 0;
    this.swapAtFour = 0;
    this.spikeRushOver = 0;
    this.economyEvidence = 0;
    this.pistolEvidence = 0;
    this.buyAtFiveEvidence = 0;
    this.firstHalfLockedAt = null;
    this.emit('status', 'coaching');
    this.ledger = new RoundLedger();
    this.endWatch = new MatchEndWatch();
    this.matchStartedAt = Date.now();
    this.endedMatch = null;
    this.afterEnd = [];
    this.closedMatch = null;
    // No agent is asked for at Start: it is read off the player's own HUD as
    // the match is played (lookForAgent).
    this.agentLook = freshLook();
    this.hudRead = null;

    // A short heartbeat decides when the next read goes out; the gap and the
    // in-flight limit live in tick(), so the cadence can change mid match.
    this.loopTimer = setInterval(() => this.tick(), 200);
    this.emit('cadence', this.gapMs);

    console.log('[engine] started, reading every', this.gapMs, 'ms (', this.captureSpeed, '), key', this.licenseKey ? 'set' : 'MISSING');
  }

  stop() {
    if (!this.isRunning) return;
    this.isRunning = false;
    this.shouldAbort = true;
    this.timers.forEach(clearTimeout); this.timers = [];
    if (this.loopTimer)  { clearInterval(this.loopTimer);  this.loopTimer = null; }
    this.pending.clear();
    // A death still on trial has no next read coming: it stands.
    this.settleTrial(true);
    this.emit('status', 'stopped');

    // A match the watch already ended has had its review. Anything since, a
    // match stopped halfway included, gets one for the rounds it watched.
    if (!this.endWatch.ended) {
      // A final score read but not yet settled is still a score end: the
      // player stopped on the end screen. Not a swiftplay one, whose mode is
      // the weakest fact the engine has.
      const p = this.endWatch.pendingFinal;
      // Or a final score read once, on the banner, with only menus after it,
      // or on the very last frame read: the player stopped on the banner.
      const fc = this.finalCandidate;
      const candidate = !p && !!fc && (this.inLobby || fc.frame === this.analyzedFrames)
        && this.adoptFinalCandidate();
      // A Stop while the wait for the next match counts (newMatchRun) reviews
      // the match on its context as the wait began, as the belief closes it,
      // because the next match's reads go on landing in the live one: two of
      // another map correct a map the model's reads hold, and stopped there the
      // match took the next one's map, which the link then refused it for. Its
      // score is the live one, the guards' own, which no read of the next match
      // moves and a final adopted here sets.
      const run = this.newMatchRun;
      const c = this.matchContext;
      const waited = run && run.from !== null && run.ledger === this.ledger
        ? { ...run.context, teamScore: c.teamScore, enemyScore: c.enemyScore, roundNumber: c.roundNumber } : undefined;
      const snap = this.matchSnapshot((p && !p.swift) || candidate ? 'score' : 'stop', waited);
      // Stopped with a round on screen rather than a menu or an end screen: the
      // match is most likely still being played, so its review must not open
      // over it (the player restarting to fix tracking, say).
      if (snap) snap.stoppedLive = !this.inLobby && !p && !candidate;
      if (snap) this.requestMatchReview(snap);
    }
    console.log('[engine] stopped');
  }

  // ── the match, for the review ──────────────────────────────────────────────

  /**
   * Record one analysed frame into the round ledger, and end the match when
   * the watch says it is over.
   *
   * Called after processAIResponse, so everything read here has already been
   * through the guards: the spectator merge, HP beats death, the scoreboard
   * continuity check. `died` is true only on the frame a death was REGISTERED,
   * which is the engine's own debounced decision, never the raw alive flag.
   *
   * ON THE TIME THE FRAME WAS CAPTURED (`at`, applyRead's), never the time
   * its reply was applied. With up to four reads out a reply lands one to four
   * seconds after its frame, and later still behind a slow one, so the buy
   * phase a buy timer puts its start at moved from run to run: on the player's
   * Sunset swiftplay replayed at a read p90 of 2.7 seconds, round 5's post
   * plant was filed under round 6 again in 2 runs of 100, and the Abyss
   * swiftplay lost round 1's death in 14.
   */
  recordFrame({ lobby, died, at: capturedAt }) {
    const at = Number.isFinite(capturedAt) ? capturedAt : Date.now();
    // A death the read before this one left on trial: its AI log record goes
    // now, with the verdict, before this frame's.
    this.settleTrial();
    if (lobby) {
      const w = this.endWatch.lobby({ at, rounds: this.ledger.size() });
      if (w && w.kind === 'end') this.endMatch(w.reason);
      return;
    }
    const c = this.matchContext;
    const seen = {
      at, team: c.teamScore | 0, enemy: c.enemyScore | 0, side: c.side, phase: c.phase,
      alive: c.playerAlive, died: !!died, deathSpot: c.deathSpot,
      clock: c.clock, ult: c.playerUlt, spike: c.spike, spikeSpot: c.spikeSpot,
      // This frame's own ultimate read, null when it read none: `ult` is the
      // last one read, which the context keeps, so one misread "ready" rode on
      // to a false death two frames later (valorant-rounds.js, the ultimate).
      ultRead: this.lastUltRead,
      // This frame's own health read, null when it read none or it was not
      // the player's (processRead): the health a death was fought on.
      hpRead: this.lastHpRead,
      // On the frame that registered a death, when the run of dead reads that
      // registered it began (processRead): its health gap counts back from there.
      deadSince: died && this.aliveFalseStreak > 0 && Number.isFinite(this.deadSince) ? this.deadSince : null,
      loc: c.locLabel || c.playerSpot,
      // What the player was SEEN doing this frame, a fact. It fills the round's
      // "what the coach saw" lines, which live tips used to fill.
      note: this.lastNote,
    };
    // A death on trial is filed now, and the ledger as it stood is kept, in
    // case the next read withdraws it (judgeTrial).
    const trial = this.onTrial && this.onTrial.frame === this.analyzedFrames ? this.onTrial : null;
    if (trial) trial.seen = seen;
    const w = this.endWatch.play({
      team: seen.team, enemy: seen.enemy, mode: c.gameMode, phase: c.phase, clock: c.clock, map: c.map,
      scoreRead: this.scoreReadThisFrame !== false, at,
    });
    if (w && w.kind === 'end') { this.endMatch(w.reason); return; }
    if (w && w.kind === 'ignore') {
      // Kept while the ended match might still resume. Bounded, because a
      // session can sit on an end screen or in a deathmatch for a long time.
      if (this.endedMatch) {
        this.afterEnd.push(seen);
        if (this.afterEnd.length > 600) this.afterEnd.shift();
      }
      return;
    }
    if (w && w.kind === 'resume') this.resumeMatch(w.from);
    // The agent is NOT reset here: endMatch already did, and started the look
    // for the new one again (lookForAgent).
    if (w && w.kind === 'new-match') {
      this.endedMatch = null;
      this.afterEnd = [];
      this.beginMatch(false);
    }
    // Every game frame while the wait counts is kept for the new match, at the
    // low score last read (updateMatchContext, newMatchRun): believed, it is
    // filed again into the new match's ledger, the death among them included.
    const run = this.newMatchRun;
    if (run && run.from !== null) run.frames.push({ seen, team: run.low.team, enemy: run.low.enemy });
    // A frame that reads as the NEXT match's first, waiting for the time a new
    // match needs (updateMatchContext, newMatchRun), carries this match's held
    // score: filed here it was a round bought at 13-12 that nobody played.
    if (this.newMatchHeld) return;
    if (trial) trial.filed = { ledger: this.ledger, before: ledgerState(this.ledger) };
    this.ledger.observe(seen);
  }

  /**
   * THE NEXT READ JUDGES A DEATH ON A WEAK TELL. A death registered without
   * anything the death screen prints (KILLED BY, the COMBAT REPORT, SWITCH
   * PLAYER) is withdrawn when the very next read, in the same round, shows the
   * player's own HUD as it stood before it: the same health and the same gun.
   * On the player's Sunset swiftplay, in round 5's post plant, the model wrote
   * "Spectating teammate, own HP not shown" off the SPECTATORS 1 counter while
   * the player stood at 100 health with a Ghost, and the read a second later
   * was "own HP 100 and Ghost". Riot has the round survived, and its round 6
   * death was refused for that one.
   *
   * The same health and the same gun, because the read after a real death is
   * often the spectated teammate's HUD read as the player's own: on the Abyss
   * swiftplay round 1 died "spectating teammate with HP 61", and the read after
   * it said "own HP 61 and knife", the teammate's, where the player had 75 and
   * a Bandit. Riot's record still puts back the rare revive this takes away.
   *
   * The death's cooldown stands, so the counter read again a frame later is no
   * second death either.
   *
   * The very next read is one taken within seconds (TRIAL_MS): one after a
   * pause or a server outage can be a later round whose score went unread, the
   * player at full health with the same rifle bought again. And its HUD is weighed
   * by the spectate guard's own rules too, so a teammate's kit called "own",
   * the guard's strongest signal ("own HP 19 and Sova abilities" while the
   * player was Iso), is the teammate's HUD at the player's health and gun.
   */
  judgeTrial(updates, now) {
    const t = this.onTrial;
    if (!t || t.judged) return;
    t.judged = true;
    const u = updates || {};
    const sameRound = u.phase !== 'buy'
      && (typeof u.teamScore !== 'number' || u.teamScore === t.team)
      && (typeof u.enemyScore !== 'number' || u.enemyScore === t.enemy);
    const soon = now - t.at <= TRIAL_MS;
    const hud = spectate.readHudOwner({
      tell: u.aliveTell, agent: this.matchContext.agentConfirmed ? this.matchContext.agent : null,
      weapon: u.playerWeapon, prevWeapon: t.weapon, hp: u.playerHp, prevHp: t.hp, killFeed: u.killFeed, phase: u.phase,
    });
    const ownHud = u.playerAlive === true && typeof u.playerHp === 'number' && u.playerHp > 0
      && u.playerHp === t.hp && !!u.playerWeapon && u.playerWeapon === t.weapon
      && !spectate.tellSaysSpectating(u.aliveTell) && !spectate.affirms(DEATH_SCREEN, u.aliveTell)
      && !spectate.KILLED_BY_PLAYER.test(String(u.killFeed || '')) && !hud.spectating;
    if (sameRound && soon && ownHud) {
      const c = this.matchContext;
      // No read's words in the log (9.2.3, log-words.js): a tell quotes the
      // screen, a teammate's name in SPECTATING, a killer's in KILLED BY, and
      // players share debug.log. What fired and what it changed, as numbers
      // and the game data's own words.
      console.log(`[engine] death withdrawn: the next read is the player's own HUD again, ${u.playerHp} health`
        + ` and ${weaponWord(u.playerWeapon)}, as before the death on a weak tell`);
      t.withdrawn = true;
      if (t.seen) t.seen.died = false;
      // The ledger as it stood before that frame, the frame filed again as no
      // death. Nothing reached the ledger between the two.
      if (t.filed && t.filed.before && t.filed.ledger === this.ledger) {
        try {
          putLedgerBack(this.ledger, t.filed.before);
          this.ledger.observe(t.seen);
        } catch (e) { console.log('[engine] round ledger error:', e.message); }
      }
      c.playerAlive = true;
      if (c.phase === 'dead') c.phase = t.phase && t.phase !== 'dead' ? t.phase : 'active';
      c.playerHp = t.hp;
      c.consecutiveDeaths = t.consecutiveDeaths;
      c.consecutiveWins = t.consecutiveWins;
      c.deathSpot = t.deathSpot;
      c.spectateSuspected = false;
      this.aliveFalseStreak = 0;
      for (const line of t.lines) {
        const i = this.matchMemory.lastIndexOf(line);
        if (i >= 0) this.matchMemory.splice(i, 1);
      }
    }
    this.settleTrial(true);
  }

  /**
   * The trial is over: the AI log gets its frame, with the verdict. A death
   * frame logged as one tells the review's frame picker that the death was
   * there (death-frames.js, the frame that registered it), so it waits a read
   * for the verdict, or for the stop (`force`), where no read is coming.
   */
  settleTrial(force) {
    const t = this.onTrial;
    if (!t || (!force && t.frame >= this.analyzedFrames)) return;
    this.onTrial = null;
    if (t.rec) {
      t.rec.died = !t.withdrawn;
      this.writeDiagnostics(t.rec);
    }
  }

  /** Everything the review needs about the match so far, or null if too thin.
   *  `ctx` is the match's context when the live one has moved on (closeUnendedMatch). */
  matchSnapshot(endedBy, ctx) {
    const c = ctx || this.matchContext;
    const lastRound = endedBy === 'score' ? (c.teamScore | 0) + (c.enemyScore | 0) : null;
    const rounds = this.ledger.list(lastRound);
    if (!rounds.length) return null;
    return {
      endedBy,
      rounds,
      tips: [],
      notes: this.playerNotes.slice(-20),
      context: { ...c, proPlaybook: this.experiments().proPlaybook || 'off',
        // On unless the player turned it off (8.8, advanced-coaching.js).
        advancedTips: this.experiments().advancedTips !== false,
        language: this.experiments().language || 'en' },
      startedAt: this.matchStartedAt,
      endedAt: Date.now(),
      // The account had no games left as the match ended (8.7): its review is
      // saved locked, and nothing is asked of the model for it.
      ...(this.capped ? { capped: true } : {}),
    };
  }

  /** The match is over: review it, then get ready for the next one. */
  endMatch(reason) {
    // The banner read the final score once and the end screen then read as
    // menus: the menu path ended it, and the score it ended on is that one.
    if (reason === 'lobby' && this.adoptFinalCandidate()) {
      reason = 'score';
      const c = this.matchContext;
      this.endWatch.adoptFinal(c.teamScore | 0, c.enemyScore | 0);
    }
    this.finalCandidate = null;
    const snap = this.matchSnapshot(reason);
    console.log(`[engine] match over (${reason}), ${snap ? snap.rounds.length : 0} rounds recorded`);
    const c = this.matchContext;
    this.endedMatch = {
      ledger: this.ledger, startedAt: this.matchStartedAt,
      notes: this.playerNotes.slice(), memory: this.matchMemory.slice(),
      agent: c.agent, agentConfirmed: c.agentConfirmed, agentSource: c.agentSource || null, snap,
    };
    this.afterEnd = [];
    this.beginMatch(true);
    if (snap) this.requestMatchReview(snap);
  }

  /**
   * A FINAL SCORE READ ONCE. A step forward needs two agreeing reads, and at a
   * read a second the round end banner of the last round is often read once
   * before the end screen, which reads as a menu: the real 13 to 11 Abyss match
   * read 13-11 on its last frame only, and ended 45 seconds later on the menu
   * path at 12-11 with no result. So that one read is kept (finalCandidate)
   * and, when nothing but menus came after it, it is the score the match ended
   * on. It is never taken while a round could still be on: a later read of
   * another score, or a buy phase, drops it.
   *
   * @returns true when the candidate was applied to the context and the ledger
   */
  adoptFinalCandidate() {
    const f = this.finalCandidate;
    this.finalCandidate = null;
    if (!f) return false;
    const c = this.matchContext;
    if ((c.teamScore | 0) > f.team || (c.enemyScore | 0) > f.enemy) return false;
    console.log(`[engine] the final score ${f.team}-${f.enemy} was read once on the banner, then only menus: the match ended on it`);
    c.teamScore = f.team;
    c.enemyScore = f.enemy;
    c.roundNumber = f.team + f.enemy + 1;
    // One observation at the final score, so the last round gets its result.
    this.ledger.observe({ at: this.frameAt || Date.now(), team: f.team, enemy: f.enemy, side: c.side, phase: null,
      alive: c.playerAlive, died: false, clock: null });
    return true;
  }

  /**
   * A new match began while the watch still thought the last one was running
   * (a remake, an unrated 13-12 or a surrender whose menus were never read).
   * The last one is reviewed into the library and never opened over the new
   * one, or dropped when it is too short to review, like the menu path does.
   * `ctx` is its context as the wait for the new match began on it.
   */
  closeUnendedMatch(ctx) {
    const enough = this.ledger.size() >= this.endWatch.minRounds;
    const snap = enough ? this.matchSnapshot('next-match', ctx) : null;
    const ledger = this.ledger;
    console.log(`[engine] the last match was never seen ending: `
      + (snap ? `reviewing its ${snap.rounds.length} rounds` : 'too short to review'));
    this.endWatch.reset();
    this.endedMatch = null;
    this.afterEnd = [];
    this.beginMatch(true);
    // Its own rounds beside its snapshot, for the save (closedMatch, above):
    // the new match's ledger is the one in hand from here.
    if (snap) this.closedMatch = { snap, ledger };
    if (snap) this.requestMatchReview(snap);
  }

  /**
   * The watch ended a match that was still being played. Put it back as it
   * was, with every frame read since, and tell the app, which withdraws the
   * review it opened too early. The next end reviews the whole match.
   */
  resumeMatch(from) {
    const m = this.endedMatch;
    const since = this.afterEnd;
    this.endedMatch = null;
    this.afterEnd = [];
    if (!m) return;
    if (m.snap) m.snap.voided = true;   // a review still being written never opens
    console.log(`[engine] the match was not over (ended by ${from}), resuming it with its ${m.ledger.size()} rounds`
      + ` and the ${since.length} frames read since`);
    this.ledger = m.ledger;
    this.matchStartedAt = m.startedAt;
    this.playerNotes = m.notes.concat(this.playerNotes).slice(-25);
    this.matchMemory = m.memory.concat(this.matchMemory).slice(-16);
    for (const seen of since) this.ledger.observe(seen);
    // The match's own agent, when the gap locked none. The false end let it go
    // and the look started again, and the resumed match went on with no agent,
    // or looked for one it had already found.
    const ctx = this.matchContext;
    if (m.agent && !ctx.agent) {
      ctx.agent = m.agent;
      ctx.agentConfirmed = m.agentConfirmed;
      ctx.agentSource = m.agentSource || null;
    }
    this.emit('match-resumed', { startedAt: m.startedAt, from });
  }

  /**
   * A clean slate for the next match in the same session.
   *
   * The agent goes too. It used to survive for the whole session, which was
   * harmless while one session was one match, and wrong now that the app
   * sits running between matches: the second match's review would name the
   * first match's agent, and the ability gate would check the wrong kit. And
   * the look starts again (lookForAgent), its frames, its count and an answer
   * still out all left behind with the match: an answer about the last match's
   * HUD never lands in this one.
   */
  beginMatch(resetAgent) {
    this.ledger = new RoundLedger();
    this.closedMatch = null;
    this.matchStartedAt = Date.now();
    this.playerNotes = [];
    this.matchMemory = [];
    this.newMatchRun = null;   // a wait for the next match weighed the last one's ledger
    if (resetAgent) {
      this.matchContext.agent = null;
      this.matchContext.agentConfirmed = false;
      this.matchContext.agentSource = null;
      this.agentLook = freshLook();
    } else if (this.agentLook) {
      // A death the look saw before this match began is the last match's
      // (ownHudFrame): kept, it held this match's buy frames to its score.
      this.agentLook.deathRounds = null;
    }
  }

  pause() {
    if (!this.isRunning || this.paused) return;
    this.paused = true;
    this.emit('status', 'paused');
    console.log('[engine] paused');
  }

  resume() {
    if (!this.isRunning || !this.paused) return;
    this.paused = false;
    this.emit('status', 'coaching');
    console.log('[engine] resumed');
  }

  // ── the live read ───────────────────────────────────────────────────────────
  /**
   * READING THE GAME, NEVER COACHING IT. Occlara shows nothing during a match:
   * each frame's only job is to report the HUD (POST /api/coach/read), and the
   * review writes the coaching once the match is over.
   *
   * UP TO FOUR READS IN FLIGHT, PROCESSED IN CAPTURE ORDER. A read takes one to
   * five seconds depending on the model, so one at a time capped the capture
   * rate at the model's latency, and two capped a read a second at a p90 of 2.2
   * seconds. How many may be out follows the measured latency (inFlightLimit).
   * Replies can come back out of order, and the round ledger, the death edge
   * and the scoreboard continuity guard all assume time runs forwards, so
   * replies wait in `pending` until every earlier one has been applied.
   *
   * What that costs is the context a read carries (readContext), the state as
   * of the last APPLIED reply: with four out it is four reads old, the same four
   * seconds two out at a two second gap gave, and older while a slow reply holds
   * the order, which is the other reason a read gives up at 12 seconds. The
   * prompt gives it as context only, the current frame deciding every field,
   * and every guard judges a reply against the state it lands on, never the one
   * it was sent with. bench:read -- --lag 4 measures the read on it.
   *
   * THE GAP ADAPTS, "the fastest the pipeline can sustain" rather than a fixed
   * number: tiers from CAPTURE_TIERS, stepping slower when p90 latency exceeds
   * what four in flight can cover, when three reads fail in a row, or when the
   * server answers 429 (which also stops sending for ten seconds), and faster
   * again when there is clear headroom. A manual speed in Settings pins it.
   *
   * AND THE GAP IS A FLOOR (read-cadence.js, 8.3.2). Outside play a phase is
   * read slower than it: menus every 5 s, a buy phase two reads have
   * confirmed every 5 s until 4 s before its barriers drop, a dead player
   * every 3 s from 5 s after the death. Each is decided on the state already
   * applied, and is the gap again the moment that state is in doubt. The
   * live round is read at the gap.
   */
  tick() {
    if (!this.isRunning || this.paused || this.isCapturing) return;
    if (this.aiCreditsOutAt && Date.now() - this.aiCreditsOutAt < AI_CREDITS_BACKOFF_MS) return;
    // No games left (callServer): one read every CAP_PROBE_MS asks whether
    // there are again, answered by the server without a model call.
    if (this.capped && Date.now() - this.capped.at < CAP_PROBE_MS) return;
    if (this.rateLimitedAt && Date.now() - this.rateLimitedAt < RATE_LIMIT_PAUSE_MS) return;
    if (this.inFlight >= this.inFlightLimit()) return;
    const now = Date.now();
    if (now - this.lastSendAt < this.gapMs) return;
    const phase = this.phaseGap(now);
    if (now - this.lastSendAt < phase.ms) {
      // A read the gap alone would have sent, counted once a gap for the log.
      if (now - this.skipMark >= this.gapMs) {
        this.skipMark = now;
        this.skipped[phase.why] = (this.skipped[phase.why] || 0) + 1;
      }
      return;
    }
    this.sendRead();
  }

  /** The gap this phase is read at, { ms, why }, never under the engine's own. */
  phaseGap(now = Date.now()) {
    try {
      return this.readCadence.gap(this.cadenceState(), now, this.gapMs);
    } catch (e) {
      // A bug in the cadence must never cost the reader a read: the gap.
      if (this.cadenceError !== e.message) console.log('[engine] read cadence error:', e.message);
      this.cadenceError = e.message;
      return { ms: this.gapMs, why: 'error' };
    }
  }

  /**
   * What the read cadence decides on, as the last APPLIED read left it: never
   * the read in flight, whose frame is not known yet.
   */
  cadenceState() {
    const c = this.matchContext;
    const L = this.ledger;
    const w = this.endWatch;
    return {
      reads: this.analyzedFrames,
      inLobby: this.inLobby,
      ended: !!(w && w.ended),
      rounds: L ? L.size() : 0,
      // The ledger's own buy phase since its last round boundary, and when its
      // timer runs out.
      bought: !!(L && L.since && L.since.bought),
      buyEndsAt: L && Number.isFinite(L.buyEndsAt) ? L.buyEndsAt : null,
      // Until when a dead read is the combat report of the round before
      // (updateMatchContext, NOBODY DIES IN A BUY PHASE), 0 before any.
      buyUntil: Number.isFinite(this.buyUntil) ? this.buyUntil : 0,
      team: c.teamScore | 0,
      enemy: c.enemyScore | 0,
      mode: c.gameMode || null,
      phase: c.phase || null,
      clock: c.clock || null,
      alive: c.playerAlive,
      lastDeathAt: this.lastDeathAt || 0,
      onTrial: !!this.onTrial,
      // A score step or a final read once, waiting for its second read.
      unsettled: !!(this.scoreboardChallenge || (w && w.pendingFinal) || this.finalCandidate),
    };
  }

  /**
   * How many reads may be out at once: enough for the measured p90 to cover
   * the gap with one to spare, at least two and at most four. Two before any
   * latency is measured, which is where a fixed limit always stood.
   */
  inFlightLimit() {
    if (!this.latencies.length) return MIN_IN_FLIGHT;
    const need = Math.ceil(quantile(this.latencies, 0.9) / this.gapMs) + 1;
    return Math.min(MAX_IN_FLIGHT, Math.max(MIN_IN_FLIGHT, need));
  }

  async sendRead() {
    const seq = this.seq++;
    const sentAt = Date.now();
    this.lastSendAt = sentAt;
    this.skipMark = sentAt;
    this.inFlight++;
    let result = { failed: true };
    try {
      let shot = null;
      this.isCapturing = true;
      try { shot = await this.captureFunction(); }
      catch (e) { console.error('[engine] capture error:', e.message); }
      finally { this.isCapturing = false; }
      if (this.shouldAbort) return;
      if (!shot) { this.onCaptureFailed(); return; }
      this.noteCapture(Date.now() - sentAt);
      // A notice says what is wrong NOW. Once capture or the server works
      // again, the line on the panel goes, rather than warning all session.
      if (this.warnedCapture) this.emit('notice', { kind: 'capture', text: null });
      this.warnedCapture = false;

      const at = Date.now();
      const { data, status, capped } = await this.callServer(API.READ, { image: shot, context: this.readContext() },
        { timeoutMs: READ_TIMEOUT_MS });
      if (this.shouldAbort) return;
      // No games left: nothing is said and nothing counts as a failure.
      if (capped) return;
      if (!data) {
        this.onReadFailed();
        // A 429 has a rule of its own. Counted as failed reads too, three
        // refused together stepped the cadence down twice for one refusal.
        if (status === 429) this.onRateLimited();
        else this.noteLatency(null);
        return;
      }
      if (this.warnedFailure) this.emit('notice', { kind: 'read-failed', text: null });
      this.warnedFailure = false;
      this.failStreak = 0;
      this.noteLatency(Date.now() - at);
      result = { data, shot, at };
    } catch (e) {
      console.error('[engine] read error:', e.message);
    } finally {
      this.inFlight--;
      if (!this.shouldAbort) {
        this.pending.set(seq, result);
        this.drain();
      }
    }
  }

  /** Apply finished reads strictly in the order they were captured. */
  drain() {
    while (this.pending.has(this.nextSeq)) {
      const r = this.pending.get(this.nextSeq);
      this.pending.delete(this.nextSeq);
      this.nextSeq++;
      if (!r.failed) this.applyRead(r);
    }
  }

  applyRead({ data, shot, at }) {
    this.analyzedFrames++;
    // Every guard measures time on when the frame was captured, which is what
    // its clock, its buy timer and its death were read at. On when its reply
    // was applied, the Split round 18 combat report and the Abyss swiftplay
    // round 1 death each came out differently from run to run of the same
    // session with the latency drawn again.
    const now = Number.isFinite(at) ? at : Date.now();
    this.frameAt = now;
    // The score this read printed, before the guards take it (read-cadence.js).
    const printed = data && !data.lobby && data.context
      ? { team: data.context.teamScore, enemy: data.context.enemyScore } : {};
    // And the read as it came, before the guards take anything from it, for
    // the look at the agent (lookForAgent): what the model saw on this frame.
    const read = data && !data.lobby && data.context ? { ...data.context } : null;
    const deathBefore = this.lastDeathAt;
    this.processRead(data, now);
    const died = this.lastDeathAt !== deathBefore;
    // The round ledger and the match-end watch. Guarded, because a bug in the
    // review's bookkeeping must never cost the reader its next frame.
    try {
      this.recordFrame({ lobby: this.inLobby, died, at: now });
    } catch (e) { console.log('[engine] round ledger error:', e.message); }
    // The agent, off this frame when it shows the player's own HUD. Guarded
    // the same way: the look must never cost the reader a frame.
    try {
      this.lookForAgent(read, shot, now, died);
    } catch (e) { console.log('[engine] agent look error:', e.message); }
    // The AI decision log keeps the frame and what was read from it. The post
    // match review goes back to these frames for the moments before a death,
    // matched on the round the ledger filed the frame under and the clock on it.
    if (this.diagnostics && !this.inLobby) {
      const rec = { at, image: shot, state: data.context || {}, aiTip: '', shown: null, reject: null,
        died, round: this.ledger.current(), match: this.matchStartedAt };
      // A death on trial is logged with its verdict, a read later.
      const trial = this.onTrial && this.onTrial.frame === this.analyzedFrames ? this.onTrial : null;
      if (trial) trial.rec = rec;
      else this.writeDiagnostics(rec);
    }
    // And the read cadence learns what this read said, on the state it left:
    // its own phase, clock, tell and spike as the guards left them, and the
    // score it printed before them.
    try {
      const c = this.inLobby ? null : ((data && data.context) || {});
      this.readCadence.applied(this.cadenceState(), c ? {
        at: now, lobby: false, phase: c.phase, clock: c.clock, aliveTell: c.aliveTell, spike: c.spike,
        team: printed.team, enemy: printed.enemy,
      } : { at: now, lobby: true });
    } catch (e) { console.log('[engine] read cadence error:', e.message); }
  }

  writeDiagnostics(rec) {
    if (!this.diagnostics) return;
    try { this.diagnostics(rec); } catch (e) { console.log('[engine] diagnostics sink error:', e.message); }
  }

  /** One read into the match state, through every guard in updateMatchContext. */
  processRead(data, now = Date.now()) {
    this.lastNote = null;
    this.lastUltRead = null;
    this.lastHpRead = null;
    if (!data || data.lobby) {
      if (!this.inLobby) console.log('[engine] menu or lobby');
      this.inLobby = true;
      this.lastLobbyAt = now;
      return;
    }
    const c = data.context || {};
    // ONLY A REPLY THE SERVER COULD COUNT IS A GAME (8.10.3), the same rule as
    // coach.js inMatchState: parsed, and a phase, a round or both scores. A
    // reply in prose ("this is not Valorant") or an empty STATE used to set
    // sawGame and switch the no game watch off for the whole session, and
    // took the engine out of the lobby so the window sealed at 0 : 0. Such a
    // reply now leaves a lobby a lobby.
    const countable = data.parsed !== false && (!!c.phase || c.roundNumber != null
      || (c.teamScore != null && c.enemyScore != null));
    if (!countable && this.inLobby) return;
    this.inLobby = false;
    // Every reply the server could reserve a game on is one of these
    // (coach.js inMatchState), so a session with none reserved nothing.
    if (countable) this.sawGame = true;
    this.updateMatchContext(c, now);
    // The ultimate THIS frame read, the player's own only: once dead, the icon
    // is the spectated teammate's.
    if ((c.playerUlt === 'ready' || c.playerUlt === 'charging') && !this.isSpectating()) {
      this.lastUltRead = c.playerUlt;
    }
    // The health THIS frame read, the player's own only, as the guards left it
    // (valorant-rounds.js HP_GAP_MS): a spectated teammate's is deleted from the
    // read above and never merged, so only a number the context took on this
    // frame, with the player alive, not spectating and no dead read waiting
    // for its second, is theirs. Read here, never changed: no guard moves.
    const hpRead = Number.isFinite(c.playerHp) ? Math.round(c.playerHp) : null;
    if (hpRead !== null && hpRead >= 1 && hpRead <= 150 && this.matchContext.playerHp === c.playerHp
        && this.matchContext.playerAlive !== false && !this.isSpectating() && !this.aliveFalseStreak) {
      this.lastHpRead = hpRead;
    }
    this.trackEnemy(c);
    // What the player was SEEN doing, a fact rather than advice. It goes into
    // the round ledger, and the review is written from it.
    if (c.playerNote) {
      this.addPlayerNote(c.playerNote);
      this.lastNote = c.playerNote;
    }
  }

  /** The little the read prompt needs: enough to stay consistent frame to frame. */
  readContext() {
    this.expireStalePlan();
    const c = this.matchContext;
    return {
      // Only once the match's agent is locked, off the player's own HUD
      // (lookForAgent), as only a confirmed agent ever was.
      agent: c.agentConfirmed ? c.agent : null,
      map: c.map, side: c.side, phase: c.phase, gameMode: c.gameMode,
      teamScore: c.teamScore, enemyScore: c.enemyScore, roundNumber: c.roundNumber,
      playerAlive: c.playerAlive,
    };
  }

  noteLatency(ms) {
    if (ms === null) this.readErrors++;
    else {
      this.readErrors = 0;
      this.latencies.push(ms);
      if (this.latencies.length > 30) this.latencies.shift();
    }
    this.adaptCadence();
  }

  /** `limited`: the server's read limiter just refused a read (onRateLimited). */
  adaptCadence(limited = false) {
    if (this.captureSpeed !== 'auto') return;
    const tiers = CAPTURE_TIERS;
    const i = Math.max(0, tiers.indexOf(this.gapMs));
    const setTier = (j, why) => {
      if (j === i) return;
      console.log(`[engine] read cadence ${tiers[i]}ms -> ${tiers[j]}ms (${why})`);
      this.gapMs = tiers[j];
      this.latencies = [];
      this.readErrors = 0;
      this.emit('cadence', this.gapMs);
    };
    if (limited && i < tiers.length - 1) { setTier(i + 1, 'the server is limiting reads'); return; }
    if (this.readErrors >= 3 && i < tiers.length - 1) { setTier(i + 1, 'reads failing'); return; }
    if (this.latencies.length < 12) return;
    const p90 = quantile(this.latencies, 0.9);
    // With four in flight a read may take four gaps before a fifth would be
    // needed. Past that, reads pile up and the frames go stale.
    if (p90 > this.gapMs * MAX_IN_FLIGHT * 1.1 && i < tiers.length - 1) setTier(i + 1, `p90 ${p90}ms`);
    else if (i > 0 && p90 < tiers[i - 1] * MAX_IN_FLIGHT * 0.7) setTier(i - 1, `p90 ${p90}ms`);
  }

  /**
   * The server's read limiter answered 429. Sending stops for ten seconds and
   * the cadence steps down once. The reads that were out beside the refused one
   * were sent before it said so, so their refusals extend the pause without
   * stepping again.
   */
  onRateLimited() {
    const now = Date.now();
    const fresh = now - this.rateLimitedAt >= RATE_LIMIT_PAUSE_MS;
    this.rateLimitedAt = now;
    if (!fresh) return;
    console.log(`[engine] the server is limiting reads, sending none for ${RATE_LIMIT_PAUSE_MS / 1000}s`);
    this.adaptCadence(true);
  }

  /**
   * The capture helper's time for one frame, logged as a p50 and a p90 every
   * CAPTURE_LOG_EVERY frames. The helper is launched once per frame and tick()
   * waits for a capture to finish, so a capture near the gap sets the cadence
   * by itself, whatever the server does. Past about 700ms, a steady read a
   * second needs a capture source that stays running, not one launched per
   * frame.
   */
  noteCapture(ms) {
    this.captureTimes.push(ms);
    if (this.captureTimes.length < CAPTURE_LOG_EVERY) return;
    const t = this.captureTimes;
    this.captureTimes = [];
    console.log(`[engine] capture p50 ${quantile(t, 0.5)}ms, p90 ${quantile(t, 0.9)}ms over the last ${t.length} frames;`
      + ` reading every ${this.gapMs}ms, up to ${this.inFlightLimit()} in flight`
      + (this.latencies.length ? `, read p90 ${quantile(this.latencies, 0.9)}ms` : '')
      + `; ${this.skippedSince()}`);
  }

  /**
   * The reads the phase held back since the last line, by phase (read-cadence.js),
   * "23 reads skipped by phase (buy 15, dead 8)", and the count starts again.
   */
  skippedSince() {
    const by = Object.entries(this.skipped || {}).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
    this.skipped = {};
    const total = by.reduce((s, [, n]) => s + n, 0);
    if (!total) return 'no read skipped by phase';
    return `${total} read${total === 1 ? '' : 's'} skipped by phase (${by.map(([why, n]) => `${why} ${n}`).join(', ')})`;
  }

  /** Pin a speed from Settings, or hand it back to 'auto'. */
  setCaptureSpeed(speed) {
    this.captureSpeed = speed === 'auto' || !CAPTURE_TIERS.includes(Number(speed)) ? 'auto' : Number(speed);
    this.gapMs = this.captureSpeed === 'auto' ? (this.gapMs || CAPTURE_TIERS[0]) : this.captureSpeed;
    this.latencies = [];
    this.emit('cadence', this.gapMs);
  }

  onReadFailed() {
    // A rejected licence (401/403) asks the controller to re-validate now,
    // throttled so a burst of failures does not spam the licence endpoint.
    if ((this.lastServerStatus === 401 || this.lastServerStatus === 403) &&
        Date.now() - this.lastAuthSuspect > 60000) {
      this.lastAuthSuspect = Date.now();
      this.emit('auth-suspect');
    }
    // One miss is a hiccup, not an outage. Only a streak is worth a notice, and
    // it goes to the panel's status line, never over the game.
    this.failStreak++;
    if (this.failStreak < 3 || this.warnedFailure) return;
    this.warnedFailure = true;
    let text;
    if (!this.licenseKey) text = 'No licence picked up, so the coach cannot read your match.';
    else if (this.lastServerStatus === 401 || this.lastServerStatus === 403) text = 'Your licence is not active. Re-activate it in Settings.';
    else if (this.lastServerStatus === 402) text = 'The coach AI is out of credits, so this match is not being read.';
    else if (this.lastServerStatus === 429) text = 'The coach server is limiting reads, so this match is read less often for now.';
    else if (this.lastServerStatus >= 500) text = 'The coach server is having trouble. Reading resumes when it is back.';
    else text = 'Cannot reach the coach server right now. Reading resumes when it is back.';
    this.emit('notice', { kind: 'read-failed', text });
  }

  /** Screen capture failed (an antivirus block, usually). Said once, on the panel. */
  onCaptureFailed() {
    if (this.warnedCapture) return;
    this.warnedCapture = true;
    this.emit('notice', { kind: 'capture', text: 'Windows blocked screen capture. Add Occlara to your antivirus exclusions '
      + '(Windows Security, Virus and threat protection, Exclusions), then start again.' });
  }

  // ── the agent, off the player's own HUD ─────────────────────────────────────
  /**
   * THE AGENT IS READ OFF THE PLAYER'S OWN HUD, NEVER ASKED FOR (8.4.4). Until
   * 8.4.3 a frame went to detect-agent three seconds after Start and every 30
   * seconds until one named an agent, and nine seconds in the record card
   * asked "Playing <X>?" with a tick, or for the agent to be typed. Start is
   * pressed in the menus or in agent select, so the first frame was usually
   * agent select: on the player's Fracture swiftplay it named a teammate's
   * KAY/O, and the player had to type Jett. And the card asked mid match.
   *
   * So the frames are the read's own, after its reply is applied, and only one
   * that surely shows the player's own ability bar (ownHudFrame): no capture of
   * its own, and no frame of a menu, agent select, a loading screen, a death or
   * the spectator camera. The match's agent is one two answers agree on, from
   * two frames at least AGENT_PAIR_GAP_MS apart (look.lastAt keeps every frame
   * sent that far from the one before it), with no answer naming another
   * between them; an answer naming another keeps looking, and is the one the
   * next must agree with. An answer naming none is no evidence either way.
   * Locked so (lockAgent, source 'hud'), it is the confirmed agent every guard
   * holds the HUD to, and the read's context: the spectate guard's teammate's
   * kit called "own", the trial of a weak death, the ability gate on the round
   * notes and on the screen's look at a death. Never the Riot link's: a HUD
   * agent agrees with any match (match-link.js linkAgentOf), and Riot's agent,
   * once its record is in, is the review's.
   *
   * At most AGENT_LOOKS_PER_ROUND calls in a round and AGENT_LOOKS_PER_MATCH in
   * a match, one out at a time, none once locked, and the look starts again
   * with every match (beginMatch). Two calls a match when the first two agree.
   * Nothing of it reaches the screen, at any time.
   *
   * AND THE CALL CARRIES THE PLAYER'S BAR, NEVER THE FRAME (agent-crop.js,
   * this.cropAgent): the health number to the ammo count, scaled up three
   * times. Sent whole, the frame's 30 pixel icons read as another agent, and
   * chat, the kill feed and a teammate standing in front named others. A crop
   * that cannot be made sends nothing.
   *
   * THE LOOK IS OFF: AGENT_LOOKS_PER_MATCH is 0 (this.agentLooksPerMatch), so
   * nothing is sent and nothing locks until a reader pinned for the route
   * passes the crop's bench, which the route's reader failed.
   */
  lookForAgent(read, shot, at, died) {
    const look = this.agentLook;
    if (!look || this.matchContext.agent || !this.isRunning || this.paused || this.shouldAbort) return;
    // When the look last read a round beginning, which the fallback needs.
    if (seesRoundBegin(read)) look.startAt = at;
    // A death this frame registered, and the rounds the score had then, which
    // a buy frame after it must be past (ownHudFrame).
    if (died) look.deathRounds = (this.matchContext.teamScore | 0) + (this.matchContext.enemyScore | 0);
    const kind = this.ownHudFrame(read, at);
    if (!kind) return;
    if (kind === 'buy') look.buyFrames++;
    if (look.inFlight || typeof shot !== 'string' || !shot) return;
    if (!(look.sent < this.agentLooksPerMatch)) return;
    if (look.lastAt !== null && at - look.lastAt < AGENT_PAIR_GAP_MS) return;
    const round = (this.ledger && this.ledger.current()) || 0;
    if ((look.byRound[round] || 0) >= AGENT_LOOKS_PER_ROUND) return;
    let image = null;
    try { image = this.cropAgent ? this.cropAgent(shot) : null; } catch { image = null; }
    if (typeof image !== 'string' || !image) {
      if (!look.cropFailed) console.log('[engine] agent look: the bar could not be cut out of the frame, nothing sent');
      look.cropFailed = true;
      return;
    }
    look.byRound[round] = (look.byRound[round] || 0) + 1;
    look.sent++;
    look.lastAt = at;
    look.inFlight = true;
    // Off the read path: nothing waits for it, and nothing is captured for it.
    this.callServer(API.DETECT_AGENT, { image })
      .then((res) => this.takeAgentRead(look, res && res.data, at, kind))
      .catch((e) => {
        look.inFlight = false;
        console.log('[engine] agent look error:', e.message);
      });
  }

  /**
   * Whether this frame surely shows the PLAYER'S OWN ability bar: 'buy', 'live'
   * (the fallback below) or null. `read` is the reply as it came, before the
   * guards, which have their say through the context they left.
   *
   * THE BUY PHASE. Nobody spectates in it, and everyone is alive: the read saw
   * the player's own health and nothing of the death screen, a buy timer read
   * on this frame from 0:45 down to AGENT_BUY_MIN_LEFT, begun after the last
   * frame of play (valorant-rounds.js beganAfterPlay), and the guards left it
   * a buy phase with the player alive. The buy phase is where Valorant shows
   * the COMBAT REPORT of the round before, KILLED BY ASTRA over Astra's face,
   * so a frame whose tell or kill feed prints any of it is no frame to read
   * the player's agent off. And the round end countdown reads like a buy timer
   * (0:07 down to 0:00 on the player's Fracture swiftplay, the TAB scoreboard
   * with every agent's portrait open over one of them), which the two clock
   * rules leave out.
   *
   * AND ITS TIMER IS THE LEDGER'S: the buy phase the frame's own clock puts
   * its end at (its capture time plus its timer) agrees to AGENT_BUY_END_MS
   * with the round ledger's buyEndsAt once this frame is filed, when the
   * ledger has one. A frame the ledger took as its buy phase set that end
   * itself; one it did not is a buy read that was not: on the bench sessions
   * the 0:00 of Abyss round 19 as its barriers dropped, read "buy 0:10", a
   * live round at 1:39 read "buy 0:08", and Sunset round 5's post plant read
   * "buy 0:39" off the ammo counter. Each showed the player's own bar alive,
   * but a reader that reads the bar well reads a spectated teammate's as well,
   * and a buy read with a misread clock while dead would lock the teammate.
   *
   * AND NEVER AFTER A DEATH UNTIL A ROUND HAS ENDED (look.deathRounds): the
   * score, as the frame printed it or as the guards hold it, past the rounds
   * it had when the look saw the player die. Dead, the player is on a
   * teammate's camera until the round is over, and the ledger takes a buy read
   * there for the next buy phase, the spectator camera's frames being no play
   * to it, so that read's own timer sets the end the rule above holds it to:
   * "buy 0:39" read off a spectated teammate's ammo counter as "own HP 100 and
   * Vandal", twenty seconds into the spectator camera, passed it, and so did a
   * second three seconds later, two answers that lock the teammate. On the
   * bench sessions it leaves out five first buy frames after a death, of 181,
   * each with no score read past the death's yet.
   *
   * THE FALLBACK, a live round, only from round AGENT_LIVE_FROM_ROUND of a
   * match no buy phase frame has shown the HUD in (a player who stays in the
   * shop, every buy read a LOBBY): its first 20 seconds, the tell claiming the
   * player's own HUD, the spectate guard seeing no sign at all of someone
   * else's, and no death in the last AGENT_LIVE_AFTER_DEATH_MS. A dead player's
   * HUD is the spectated teammate's, and that is how detection named the wrong
   * agent for a whole match.
   *
   * AND ONLY IN A ROUND READ AS IT BEGAN (look.startAt, seesRoundBegin): its
   * first seven seconds on the clock, or a buy phase read in the ten seconds
   * before its barriers dropped. Start pressed mid match, or a pause lifted,
   * finds a round the engine never saw begin, and a death in it nobody
   * registered: Start pressed while dead in round 6's first 20 seconds, the
   * spectated teammate's HUD read as "own HP 100 and Ghost" on frames no sign
   * flagged, sent those frames, and two answers naming the teammate's Sova
   * locked it as the player's. A LOBBY read is no round beginning: Start is
   * pressed in Occlara's own window, read as one.
   *
   * Never the end screen or what is played after it until the next match shows
   * itself, and never the next match's frames while the wait for it counts.
   */
  ownHudFrame(read, at) {
    const r = read || null;
    if (!r || this.inLobby) return null;
    if (this.endWatch && this.endWatch.ended) return null;
    if (this.newMatchHeld || (this.newMatchRun && this.newMatchRun.from !== null)) return null;
    const c = this.matchContext;
    const tell = String(r.aliveTell || '');
    const sawOwn = r.playerAlive === true && typeof r.playerHp === 'number' && r.playerHp > 0
      && !spectate.affirms(DEATH_SCREEN, tell) && !spectate.tellSaysSpectating(tell) && !UNSURE_TELL.test(tell)
      && !spectate.affirms(DEATH_SCREEN, String(r.killFeed || ''));
    const guarded = c.playerAlive === true && !this.isSpectating() && c.spectateSuspected !== true
      && !(this.hudRead && this.hudRead.spectating);
    if (!sawOwn || !guarded) return null;
    const left = clockSeconds(r.clock);
    const ends = this.ledger && Number.isFinite(this.ledger.buyEndsAt) ? this.ledger.buyEndsAt : null;
    const look = this.agentLook;
    const printed = typeof r.teamScore === 'number' && typeof r.enemyScore === 'number' ? r.teamScore + r.enemyScore : -1;
    const roundOver = !(look && Number.isFinite(look.deathRounds))
      || Math.max(printed, (c.teamScore | 0) + (c.enemyScore | 0)) > look.deathRounds;
    if (r.phase === 'buy' && c.phase === 'buy' && left !== null && left >= AGENT_BUY_MIN_LEFT && left <= BUY_MAX_LEFT
        && !!this.ledger && this.ledger.beganAfterPlay(at, left)
        && (ends === null || Math.abs(at + left * 1000 - ends) <= AGENT_BUY_END_MS) && roundOver) {
      return 'buy';
    }
    const round = this.ledger ? this.ledger.current() : null;
    if (look && look.buyFrames === 0 && round !== null && round >= AGENT_LIVE_FROM_ROUND
        && r.phase === 'active' && c.phase === 'active' && left !== null && left >= AGENT_LIVE_MIN_LEFT
        && spectate.OWN_HUD.test(tell) && !!this.hudRead && this.hudRead.signals.length === 0
        && !(this.lastDeathAt > 0 && at - this.lastDeathAt < AGENT_LIVE_AFTER_DEATH_MS)
        && look.startAt !== null && look.startAt >= at - (ROUND_SECONDS - left) * 1000 - AGENT_START_SLACK_MS) {
      return 'live';
    }
    return null;
  }

  /** One answer of the look, for the frame captured at `at`. */
  takeAgentRead(look, data, at, kind) {
    look.inFlight = false;
    // Stopped, or the match that frame was of is over, while the call was out.
    if (look !== this.agentLook || this.shouldAbort || !this.isRunning || this.matchContext.agent) return;
    const name = exactAgent(data && data.agent);
    const where = kind === 'buy' ? 'a buy phase frame' : 'a live round frame';
    if (!name) {
      console.log(`[engine] agent look: no agent read off ${where}`);
      return;
    }
    const c = look.candidate;
    if (c && c.agent === name) {
      if (at - c.at < AGENT_PAIR_GAP_MS) return;
      this.lockAgent(name, 'hud');
      console.log(`[engine] agent locked off the player's own HUD: ${name}, read on two frames`
        + ` ${((at - c.at) / 1000).toFixed(1)} s apart, ${look.sent} looks`);
      return;
    }
    if (c) console.log(`[engine] agent look: ${c.agent}, then ${name} off ${where}: nothing locked, looking again`);
    else console.log(`[engine] agent look: ${name} off ${where}, waiting for a second frame to agree`);
    look.candidate = { agent: name, at };
  }

  /**
   * The match's agent, from now on the one every guard holds the HUD to and
   * the read is told. `source` 'hud' is the only one this engine makes: an
   * agent the screen found by itself, which the Riot link never refuses a
   * match over (match-link.js linkAgentOf). False for a name the game data
   * does not know.
   */
  lockAgent(name, source) {
    const agent = exactAgent(name);
    if (!agent) return false;
    const c = this.matchContext;
    c.agent = agent;
    c.agentConfirmed = true;
    c.agentSource = source || 'hud';
    return true;
  }

  /**
   * One call to the server: `data` when it answered, null when it did not, and
   * this call's own `status` either way (0 when it was never reached). The
   * status travels with the call because with up to four reads out,
   * `lastServerStatus` is whichever of them answered last.
   */
  async callServer(path, body, opts = {}) {
    try {
      const headers = opts.forced ? { 'X-Forced': 'true' } : undefined;
      // 30s unless the caller says otherwise. Agent detection runs past the
      // server's own 22 second race plus the network, so a slow answer is
      // waited out rather than read as a failure. The read passes its own 12
      // (READ_TIMEOUT_MS): it is one of up to four out at once and they are
      // applied in order, so a read the server has abandoned must not hold
      // the ones behind it for 30.
      const { ok, status, data } = await api.post(path, body, this.licenseKey, opts.timeoutMs || 30000, headers);
      this.lastServerStatus = status;
      if (!ok) {
        // THE ACCOUNT HAS NO GAMES LEFT (8.7): 402 { error: 'cap' }, answered
        // before any model call. Silent, as everything mid match is: no
        // notice, no failed read counted, and the reads stop for this match
        // (capped, tick()) while the recording goes on. The review it ends
        // with is saved locked (matchSnapshot, index.js).
        if (status === 402 && data && data.error === 'cap') {
          if (!this.capped) console.log('[engine] the account has no games left: reads stop for this match');
          this.capped = { at: Date.now() };
          return { data: null, status, capped: true };
        }
        // 402 = the AI account is out of credits. Not transient, so record it
        // and let the loop idle instead of retrying every few seconds.
        if (status === 402) {
          if (!this.aiCreditsOutAt) console.error('[engine] AI out of credits, pausing AI requests');
          this.aiCreditsOutAt = Date.now();
        } else {
          console.error('[engine] server', path, 'status', status);
        }
        return { data: null, status };
      }
      this.aiCreditsOutAt = 0;   // a success proves credits are back
      // A read the server took again: the account has games once more (an
      // upgrade, a new month), and the server counted this match.
      if (path === API.READ && this.capped) {
        console.log('[engine] the account has games again: reading resumes');
        this.capped = null;
      }
      return { data, status };
    } catch (e) {
      this.lastServerStatus = 0; // network/unreachable
      console.error('[engine] server', path, 'error:', e.message);
      return { data: null, status: 0 };
    }
  }

  /** Drop the team plan once it is too old to trust. A buy-phase read describes
   *  the opening push; by the time most of a round has run, the team has often
   *  rotated and coaching "within the plan" actively points the player the wrong
   *  way. Cleared rather than guessed at, so the coach falls back to what it can
   *  actually see. */
  expireStalePlan() {
    const at = this.matchContext.teamReadAt;
    if (!at || !this.matchContext.teamRead) return;
    if (Date.now() - at > TEAM_PLAN_TTL_MS) {
      console.log('[engine] team plan expired (stale), dropping it');
      this.matchContext.teamRead = null;
      this.matchContext.teamReadAt = 0;
    }
  }

  // ── enemy pattern tracking ────────────────────────────────────────────────────
  // Reads whatever enemy-location signal the AI returns in response.context and,
  // if the same spot shows up repeatedly, warns the player to pre-aim it.
  extractEnemySpot(ctx) {
    if (!ctx) return null;
    const cand = ctx.enemyAngle || ctx.enemySpot || ctx.enemyPosition ||
                 ctx.enemyLocation || ctx.lastSeenEnemy ||
                 (Array.isArray(ctx.enemyPositions) && ctx.enemyPositions.length === 1 ? ctx.enemyPositions[0] : null);
    return typeof cand === 'string' && cand.trim() ? cand.trim().toLowerCase() : null;
  }

  trackEnemy(ctx) {
    const spot = this.extractEnemySpot(ctx);
    if (!spot) return;
    this.enemyHistory.push(spot);
    if (this.enemyHistory.length > 8) this.enemyHistory.shift();

    // A repeated spot goes into MATCH MEMORY + ENEMY PATTERNS so the AI folds
    // the read into a real, situation-aware tip. (The old hardcoded "Heads up,
    // they keep swinging X" template tip is gone: templated spam, not coaching.)
    const recent  = this.enemyHistory.slice(-3);
    const repeats = recent.filter((s) => s === spot).length;
    if (repeats >= 2 && spot !== this.lastWarnedSpot) {
      this.lastWarnedSpot = spot;
      this.remember(`Enemies keep taking ${prettySpot(spot)}`);
    }
  }

  /** Observed facts about the player's actual play, deduped and capped.
   *  Unlike tips (advice that was merely SHOWN), these describe what really
   *  happened on screen, so reviews and session grades stay honest. */
  addPlayerNote(note) {
    const n = String(note).trim().slice(0, 90);
    if (!n || n.length < 8) return;
    const lower = n.toLowerCase();
    if (this.playerNotes.some((x) => x.toLowerCase() === lower)) return;
    this.playerNotes.push(n);
    if (this.playerNotes.length > 25) this.playerNotes.shift();
  }

  /** Append one line to the match memory (deduped, capped) so the AI keeps a
   *  running picture of the match instead of judging every frame cold. */
  remember(line) {
    if (!line || this.matchMemory[this.matchMemory.length - 1] === line) return;
    this.matchMemory.push(line);
    if (this.matchMemory.length > 16) this.matchMemory.shift();
  }

  /**
   * The map lock, which every callout depends on.
   *
   * This used to be write-once: two agreeing reads locked it, and from then on
   * `if (!this.matchContext.map)` threw away every later read. So one early
   * misread (a loading screen, a dark frame, a model bias toward a common map)
   * locked the WRONG map for the entire match, and it failed in the worst
   * possible direction: the callout gate trusts the lock, so it then actively
   * WAVED THROUGH that map's callouts. A player on Breeze got told to hold
   * "Elbow" and "B Back Site", which are Ascent callouts, and the gate approved
   * because it believed the map was Ascent.
   *
   * Now the lock is revisable. Two agreeing reads still acquire it, and two
   * agreeing CONTRADICTING reads correct it: if the evidence was good enough to
   * set the map, the same weight of evidence is good enough to change it. While
   * a contradiction is pending the map is treated as in doubt, which suppresses
   * named callouts rather than letting the wrong map's callouts through.
   */
  applyMapRead(raw) {
    const v = String(raw || '').trim();
    if (!v) return;
    // Printed location labels already settled this. The model's opinion does not
    // get to overturn evidence the game itself rendered.
    if (this.mapConfirmedByLabels) return;
    const same = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();
    // NOR A MAP THE LABELS RULE OUT. Short of naming one map, the printed labels
    // still narrow it, and a read outside what they leave is refused, not even
    // pending: on the player's Sunset swiftplay the model said Haven for three
    // minutes while the game printed B Lobby, B Main and Mid Bottom, none of
    // them on Haven. A map the game data does not know has no labels to weigh
    // (weighLockAgainst), so the labels never refuse it.
    const fits = this.labelCandidates();
    if (fits.length && MAP_LABEL_INDEX[v.toLowerCase()] && !fits.includes(v.toLowerCase())) {
      if (!same(this.lastRefusedMap, v)) {
        console.log(`[engine] map read ${mapWord(v)} refused: the printed labels (${labelWords(this.seenLabels)}) fit only ${fits.join(', ')}`);
      }
      this.lastRefusedMap = v;
      return;
    }
    this.lastRefusedMap = null;

    // Not locked yet: two agreeing reads acquire the lock.
    if (!this.matchContext.map) {
      if (same(this.pendingMap, v)) {
        this.matchContext.map = v;
        this.pendingMap = null;
        this.mapDoubt = 0;
        this.labelDoubt = 0;
        this.matchContext.mapUncertain = false;
        console.log(`[engine] map locked: ${mapWord(v)}`);
      } else {
        this.pendingMap = v;
      }
      return;
    }

    // Locked and this read agrees: clear any pending doubt.
    if (same(this.matchContext.map, v)) {
      if (this.mapDoubt) console.log(`[engine] map doubt cleared, still ${mapWord(this.matchContext.map)}`);
      this.mapDoubt = 0;
      this.mapChallenger = null;
      this.matchContext.mapUncertain = false;
      return;
    }

    // Locked but this read disagrees. Count consecutive challenges from the
    // SAME challenger; a one-off misread should not unseat a good lock.
    if (same(this.mapChallenger, v)) {
      this.mapDoubt = (this.mapDoubt || 0) + 1;
    } else {
      this.mapChallenger = v;
      this.mapDoubt = 1;
    }

    if (this.mapDoubt >= 2) {
      console.log(`[engine] map corrected: ${mapWord(this.matchContext.map)} -> ${mapWord(v)} (2 agreeing contradictions)`);
      this.matchContext.map = v;
      this.mapDoubt = 0;
      this.mapChallenger = null;
      this.labelDoubt = 0;
      this.matchContext.mapUncertain = false;
      // Everything derived from the old map is now meaningless.
      this.matchContext.playerSpot = null;
      this.matchContext.playerSpotVerified = false;
      this.matchContext.teamRead = null;
      this.matchContext.enemySpot = null;
      this.remember(`Map corrected to ${v}`);
    } else {
      this.matchContext.mapUncertain = true;
      console.log(`[engine] map in doubt: locked ${mapWord(this.matchContext.map)}, read ${mapWord(v)} (callouts suppressed)`);
    }
  }

  /** True while a contradicting map read is pending, so we do not know which
   *  map's callouts are legal. Named callouts are blocked until it resolves. */
  mapInDoubt() { return (this.mapDoubt || 0) > 0; }

  /**
   * Identify the map from the location labels the game prints beside the
   * minimap. This is the answer to the model being confidently and CONSISTENTLY
   * wrong about the map: a correction rule that waits for it to disagree with
   * itself never fires, but the labels are independent evidence.
   *
   * Each label narrows the candidates ("Mid Top" fits eight maps, adding
   * "B Market" leaves only Sunset). When exactly one map contains every label
   * seen this session, that IS the map, and it overrides whatever the model
   * claims, including a lock the model already won.
   */
  applyLocationLabel(label) {
    const l = String(label || '').trim();
    if (!l) return;
    if (!this.seenLabels) this.seenLabels = [];
    if (!this.seenLabels.includes(l)) this.seenLabels.push(l);
    if (this.seenLabels.length > 12) this.seenLabels.shift();

    const id = mapFromLabels(this.seenLabels);
    if (!id) return;

    if (id.confident && id.map) {
      if (this.matchContext.map !== id.map) {
        console.log(`[engine] map identified from printed labels as ${id.map}`
          + ` (was ${this.matchContext.map ? mapWord(this.matchContext.map) : 'unknown'}), labels: ${labelWords(this.seenLabels)}`);
        this.matchContext.map = id.map;
        this.matchContext.playerSpot = null;
        this.matchContext.playerSpotVerified = false;
        this.matchContext.teamRead = null;
      }
      // Printed text is the strongest evidence available, so it also settles
      // any pending doubt outright.
      this.mapDoubt = 0;
      this.mapChallenger = null;
      this.labelDoubt = 0;
      this.matchContext.mapUncertain = false;
      this.mapConfirmedByLabels = true;
      return;
    } else if (!id.candidates.length) {
      // No single map contains all these labels, so one was misread. Drop the
      // oldest and keep going rather than locking onto a contradiction.
      this.seenLabels.shift();
    }
    this.weighLockAgainst(l);
  }

  /**
   * A LOCK THE PRINTED LABELS CONTRADICT IS RELEASED. The model's map won the
   * lock on two agreeing reads, and nothing the game printed could take it
   * back until the labels named one map outright: the server dropped the map
   * claim of every read whose label the locked map lacks (mapLabelConflict,
   * coach.js), and the client never looked. On the player's Sunset swiftplay
   * Haven was locked on the first two buy phase reads, the game then printed B
   * Lobby, which Haven does not have, and Haven went back to the model as
   * context for three minutes, its notes naming C Link and A Long.
   *
   * So two reads of a label some map has and the locked one does not release
   * it, the bar two agreeing contradictions already set. A label only some maps
   * have, the locked one among them, clears the doubt: a right lock sees those
   * every round. One every map has proves nothing either way.
   *
   * Nor does any label prove anything about a map the game data does not know,
   * one released after the last sync:valorant: none of its callouts is in the
   * index, so every label it prints read as one it lacks, its lock went on the
   * second, and its reads were refused while the labels fitted another map.
   * The server's labelFitsMap has no opinion on such a map either.
   */
  weighLockAgainst(label) {
    const locked = String(this.matchContext.map || '').toLowerCase();
    if (!locked || this.mapConfirmedByLabels || !MAP_LABEL_INDEX[locked]) return;
    const maps = mapsWithLabel(normaliseLabel(label));
    if (!maps.length || maps.length === Object.keys(MAP_LABEL_INDEX).length) return;
    if (maps.includes(locked)) { this.labelDoubt = 0; return; }
    this.labelDoubt = (this.labelDoubt || 0) + 1;
    if (this.labelDoubt < 2) return;
    console.log(`[engine] map lock released: ${mapWord(this.matchContext.map)} has no "${placeWord(label)}"`
      + ` (labels: ${labelWords(this.seenLabels)})`);
    this.matchContext.map = null;
    this.pendingMap = null;
    this.mapDoubt = 0;
    this.mapChallenger = null;
    this.labelDoubt = 0;
    this.matchContext.mapUncertain = false;
    this.matchContext.playerSpot = null;
    this.matchContext.playerSpotVerified = false;
    this.matchContext.teamRead = null;
    this.matchContext.enemySpot = null;
    this.remember('Map unknown again: the printed labels do not fit the map it was locked to');
  }

  /** The maps every printed label seen so far fits, lowercase, or [] when they say nothing. */
  labelCandidates() {
    const id = mapFromLabels(this.seenLabels || []);
    return id && Array.isArray(id.candidates) ? id.candidates.map((m) => String(m).toLowerCase()) : [];
  }

  /** Dead and watching. Either signal counts: the phase read and the alive flag
   *  are kept consistent, but one can land a frame before the other. */
  isSpectating() {
    return this.matchContext.playerAlive === false || this.matchContext.phase === 'dead';
  }

  updateMatchContext(updates, now = Date.now()) {
    // A death the read before this one left on trial is judged first, so a
    // withdrawn one is undone before this read is weighed against it.
    if (this.onTrial) this.judgeTrial(updates, now);
    const prevPhase = this.matchContext.phase;
    const prevRound = this.matchContext.roundNumber;
    const prevTeam  = this.matchContext.teamScore  | 0;
    const prevEnemy = this.matchContext.enemyScore | 0;
    const prevAlive = this.matchContext.playerAlive;
    const prevSpike = this.matchContext.spike;
    // The score this read printed, before the guards below take a step's first
    // read or fill a lone digit (a return from the dead, below).
    const printedTeam = updates.teamScore;
    const printedEnemy = updates.enemyScore;
    let newMatch = false;   // set by the new-match reset, so the continuity guard stands down

    // ONE SCORE IS NOT A SCOREBOARD. The server validates the two digits
    // separately, so a frame where one is hidden arrives with the other alone
    // and no round, which skipped every check below and was merged raw: at 12-9
    // a lone 13 ended a match in round 22, and at 5-5 a lone 1 dropped the score
    // to 5-1 and relabelled four rounds. The held value stands in for the
    // missing digit, so the lone one faces the same guard as a full read, and
    // the frame still does not count as one that read the score.
    const loneScore = (typeof updates.teamScore === 'number') !== (typeof updates.enemyScore === 'number');
    if (loneScore) {
      if (typeof updates.teamScore !== 'number') updates.teamScore = prevTeam;
      else updates.enemyScore = prevEnemy;
      delete updates.roundNumber;   // derived from the pair below
    }

    // A NEW MATCH in the same session: the round counter falls back to 1 and
    // the score resets to 0-0. Every per-match side lock must reset with it,
    // a first-half side carried over from the previous match is exactly the
    // wrong-side bug. Judged on the round the two scores give, since the model
    // leaves its own round empty on a third of frames.
    //
    // A NEW MATCH NEEDS TIME, NOT TWO READS (8.4.3). It took two reads in a row
    // from round 5 and three before it, and at a read a second two reads are
    // one moment read twice, the rule the match end already keeps: on the
    // bench the live read prompt read the Fracture's round 5, 4 to 0 printed
    // plainly and the round clock at 1:38, as 0 to 0 three times in two
    // seconds, the first with 4 to 0 in its context, which closed the match into the
    // library at round 5 and filed the rest of it as a new match. So the low
    // score has to be read over NEW_MATCH_MS, first such read to the latest,
    // on NEW_MATCH_READS reads at least, and a read of the held score or a
    // higher one between them starts the wait again; a read with no score of
    // its own, or one digit, is no evidence either way. A real new match
    // spends 45 seconds in its first buy phase at 0 to 0, and the old match is
    // safe meanwhile: its score never goes backwards (below) and nobody dies in
    // a buy phase. The frames of the count that is believed are the new
    // match's, and they are filed into its ledger then (recordFrame keeps
    // them): held, a death read in them was filed nowhere, and a new match
    // whose reads began in its round 1, its buy phase paused through, lost the
    // death seven seconds in at a read every 1, 2 and 3 s. What the
    // wait filed into the old match's ledger, the new match's frames with no
    // score of their own at the old match's held one, comes off it again when
    // the new match is believed: filed, a buy phase read was a round 27 bought
    // at 13-12 that nobody played. And the old match is reviewed on its context
    // as the wait began, because the new match's reads go on landing in the
    // live one: two of another map correct a map the model's reads hold, and
    // over the wait the closed match took the next one's map, which the link
    // then refused its own match for (map mismatch).
    //
    // AND THE WAIT IS BOUNDED. A read with no score of its own never ends it,
    // and a real session goes minutes without one: the Abyss match's AI log
    // has 144 seconds, two rounds and fifteen reads, with no score read. So
    // three 0 to 0 misreads spread over a stretch like that added up to a new
    // match, where reads in a row, the rule before, never would have. The
    // three reads and the ten seconds must fall within NEW_MATCH_WITHIN_MS of
    // the wait's first read: the first read past it starts the wait again when
    // it is a low one and ends it when it is not. What the wait kept of the old
    // match, its ledger and its context as the first low read found them,
    // stays until its score is read again: a shop held half a minute splits a
    // real new match's first low reads, and taken again where the wait began
    // again, the closed match was reviewed on the next one's map. A real new
    // match's first buy phase is read every 5 s at the slowest (the slowest
    // capture speed, or a buy phase asleep), so it is believed on its third
    // read, 10 s after its first: at every speed test:readpolicy's remake is
    // believed 10 to 12 s after it.
    //
    // Once the watch has ended the match there is no live match to protect, so
    // one read is enough, and a match that ended before round 5 (a surrender,
    // a remake) does not leave the next one's 0 to 0 rejected as a score going
    // backwards.
    const afterEnd = !!(this.endWatch && this.endWatch.ended);
    const bothScores = !loneScore && typeof updates.teamScore === 'number' && typeof updates.enemyScore === 'number';
    const readRound = bothScores ? updates.teamScore + updates.enemyScore + 1 : null;
    const looksNew = bothScores && readRound <= 2 && updates.teamScore <= 1 && updates.enemyScore <= 1
      && prevRound > readRound && (prevRound >= 5 || afterEnd || this.ledger.size() > 0);
    let run = this.newMatchRun;
    if (run && run.from !== null && now - run.from > NEW_MATCH_WITHIN_MS) {
      run.from = null;
      run.reads = 0;
      run.frames = [];
    }
    if (looksNew && !afterEnd) {
      if (!run) {
        run = this.newMatchRun = { from: null, reads: 0, ledger: this.ledger, before: ledgerState(this.ledger),
          context: { ...this.matchContext }, low: null, frames: [] };
      }
      if (run.from === null) run.from = now;
      run.reads++;
      run.low = { team: updates.teamScore, enemy: updates.enemyScore };
    } else if (run && bothScores && updates.teamScore >= prevTeam && updates.enemyScore >= prevEnemy) {
      this.newMatchRun = run = null;
    }
    const believed = looksNew && (afterEnd || (run.reads >= NEW_MATCH_READS && now - run.from >= NEW_MATCH_MS));
    // A low read still waiting is filed nowhere (recordFrame).
    this.newMatchHeld = looksNew && !believed;
    if (believed) {
      this.newMatchRun = null;
      // THE WATCH NEVER ENDED THE LAST ONE: a remake, an unrated 13-12 or a
      // surrender whose menus were never read. Without this the new match was
      // filed into the old ledger under round 27, and the old match's rounds
      // were reviewed under the new match's score. It is closed here, reviewed
      // into the library without opening (the player is already in the next
      // match), or dropped when it is too short to review, its ledger and its
      // context as they stood when the wait began.
      if (!afterEnd && this.ledger.size() > 0) {
        const began = run && run.ledger === this.ledger ? run : null;
        if (began && began.before) {
          try { putLedgerBack(this.ledger, began.before); } catch (e) { console.log('[engine] round ledger error:', e.message); }
        }
        this.closeUnendedMatch(began ? began.context : null);
        // And the frames of the count that was believed are the new match's:
        // each is filed into its ledger at the low score it read, or the last
        // one read before it, its side left to the new match's own reads (the
        // old match's lock held meanwhile). A death read while the wait held
        // its frames was filed nowhere: a new match whose reads began in its
        // round 1 lost the death seven seconds in.
        if (began) {
          for (const f of began.frames) {
            try { this.ledger.observe({ ...f.seen, team: f.team, enemy: f.enemy, side: null }); }
            catch (e) { console.log('[engine] round ledger error:', e.message); }
          }
        }
      }
      console.log(`[engine] new match detected (round ${prevRound} -> ${readRound}), side/mode/map locks reset`);
      this.firstHalfSide = null;
      this.pendingFirstSide = null;
      this.lockedSide = null;
      this.sideChallenge = null;
      this.pendingMode = null;
      this.standardEvidence = 0;
      this.swapEvidence = 0;
      this.swapAtFour = 0;
      this.spikeRushOver = 0;
      this.economyEvidence = 0;
      this.pistolEvidence = 0;
      this.buyAtFiveEvidence = 0;
      this.firstHalfLockedAt = null;
      this.matchContext.gameMode = null;
      this.matchContext.side = null;   // stale side from the last match: re-read it fresh
      this.matchContext.map = null;    // a new match may be a new map: re-read and re-lock
      this.pendingMap = null;
      // The label fingerprint has to go with it. applyMapRead returns early
      // while mapConfirmedByLabels is set, so clearing the map without clearing
      // the confirmation left the new match unable to lock a map at all, and the
      // old match's labels still filtering the candidates.
      this.mapConfirmedByLabels = false;
      this.seenLabels = [];
      this.mapDoubt = 0;
      this.mapChallenger = null;
      this.labelDoubt = 0;
      this.matchContext.mapUncertain = false;
      this.scoreboardChallenge = null;
      // The rest of what belongs to one match: the score clock the rate
      // ceiling measures from, the weapons seen this round, a pending step.
      this.lastScoreAt = now;
      this.roundWeapons = new Set();
      this.lastStep = null;
      this.rollbackReads = 0;
      this.finalCandidate = null;
      this.lastRoundClock = null;
      this.lastLiveClock = null;
      this.roundEndCountdown = null;
      this.scoreboardMidRound = null;
      newMatch = true;
    }

    // ── Scoreboard continuity ───────────────────────────────────────────────
    // The round number and score decide the HALFTIME SIDE, so a single misread
    // digit does not just look wrong, it flips the player's side and every tip
    // after it becomes anti-coaching. Observed in a real session: the round read
    // jumped 4 -> 12 -> 4 -> 13, the round-13 read tripped the halftime swap,
    // and an attacking player was coached to set up defensive crossfires for
    // minutes.
    //
    // Those bad reads were internally CONSISTENT (round 13 with a 3-9 score
    // really does add up), so self-consistency alone cannot catch them. What
    // gives them away is continuity: a round can only hold or tick up by one,
    // and scores never fall. An implausible read is held as a challenge and only
    // accepted if the next read agrees, which is the same evidence bar the map
    // lock uses and still lets the app pick up a match it joined late.
    // THE SCOREBOARD IS PRINTED, THE ROUND NUMBER IS NOT.
    //
    // Valorant's HUD shows two scores at the top. It does not show "round 6", so
    // any round number is the model INFERRING one, and it infers badly: across a
    // real session it sat on round 3 while the score climbed 2-1, 2-2, 3-2.
    //
    // That was expensive, because the invariant check below treats a round that
    // disagrees with the scores as an implausible reading and throws away the
    // WHOLE thing, both scores included. So a perfectly good scoreboard read
    // kept being discarded on account of a number the model made up, and the
    // tracked score went as long as 249 seconds without an update, roughly two
    // and a half rounds blind.
    //
    // Valorant's own arithmetic settles it: round = your score + their score + 1.
    // Two separately printed numbers beat one invented one, so the round is now
    // derived whenever both scores are readable, and the checks below run on the
    // corrected value. When the scores are missing there is nothing to derive
    // from and the model's round stands, as before.
    if (typeof updates.teamScore === 'number' && typeof updates.enemyScore === 'number') {
      const derived = updates.teamScore + updates.enemyScore + 1;
      if (updates.roundNumber !== derived) {
        if (typeof updates.roundNumber === 'number') {
          console.log(`[engine] round ${updates.roundNumber} does not match the scoreboard`
            + ` ${updates.teamScore}-${updates.enemyScore}, using round ${derived}`);
        }
        updates.roundNumber = derived;
      }
    }

    if (!newMatch && typeof updates.roundNumber === 'number' && prevRound > 0) {
      const jump = updates.roundNumber - prevRound;
      const scoresFell =
        (typeof updates.teamScore === 'number' && updates.teamScore < prevTeam) ||
        (typeof updates.enemyScore === 'number' && updates.enemyScore < prevEnemy);
      // Valorant's own invariant: round = your score + their score + 1.
      const inconsistent =
        typeof updates.teamScore === 'number' && typeof updates.enemyScore === 'number' &&
        updates.teamScore + updates.enemyScore + 1 !== updates.roundNumber;

      // A round NEVER goes backwards inside a match; only a new match resets it,
      // and that is detected separately above. So a backwards read can never be
      // confirmed, however many times it repeats. Without this, a repeated
      // misread gets accepted and then the true (lower) round walks it back, and
      // the round flaps, which is what drives the halftime side math back and
      // forth mid match.
      const backwards = jump < 0 || scoresFell;
      // Whether this read carries both scores, and whether the step waiting
      // for its second read did (a challenge's signature ends in its scores).
      const scored = typeof updates.teamScore === 'number' && typeof updates.enemyScore === 'number';
      const heldScored = typeof this.scoreboardChallenge === 'string'
        && !this.scoreboardChallenge.endsWith('|undefined|undefined');

      // TIME IS THE CEILING, AND NO AMOUNT OF AGREEMENT BEATS IT.
      //
      // "Twice in a row: believe it" was too weak on its own. The model reads
      // the SAME wrong HUD on consecutive frames, so agreeing with itself costs
      // it nothing, and a real session walked from round 3 to round 12 in 90
      // seconds and from 1-2 to 2-10 in another 81. Nine rounds cannot happen
      // in ninety seconds: a Valorant round is 100 seconds of play plus a buy
      // phase, so even the fastest possible round cannot repeat under about
      // half a minute.
      //
      // So the clock decides what is possible and the agreement rule only
      // decides what is believable within it. A genuine gap (alt tab, a paused
      // session) still passes, because the allowance grows with real elapsed
      // time rather than with frames.
      const sinceScore = this.lastScoreAt ? (now - this.lastScoreAt) : 0;
      const roundsPossible = this.lastScoreAt
        ? 1 + Math.floor(sinceScore / MIN_ROUND_MS)
        : Infinity;   // first read of the session has nothing to measure against
      const tooFast = jump > roundsPossible;

      // A STEP THAT WAS A MISREAD IS TAKEN BACK. A step forward needs two
      // agreeing reads (below), but the model can misread the same digit on
      // consecutive frames, and after that every true read was "backwards" and
      // thrown away for good: at 12-10 a 13 that was never scored ended the
      // match, and a 6-3 that was 5-3 swapped two rounds' results. So three
      // agreeing reads that carry on from the score BEFORE the step (that score
      // itself, or one round after it) undo the step, unless a buy phase read
      // at the new score has confirmed it since.
      const step = this.lastStep;
      const readSig = `${updates.teamScore}|${updates.enemyScore}`;
      const fromSum = step ? step.from.team + step.from.enemy : 0;
      const carriesOn = backwards && !!step && !step.bought && now - step.at < STEP_ROLLBACK_MS
        && typeof updates.teamScore === 'number' && typeof updates.enemyScore === 'number'
        && updates.teamScore >= step.from.team && updates.enemyScore >= step.from.enemy
        && updates.teamScore + updates.enemyScore - fromSum <= 1;
      // Counted over frames that read both scores; one with no score is no
      // evidence either way, and a quarter of frames carry none.
      if (typeof updates.teamScore === 'number' && typeof updates.enemyScore === 'number') {
        this.rollbackReads = carriesOn && this.rollbackSig === readSig ? (this.rollbackReads || 0) + 1 : (carriesOn ? 1 : 0);
        this.rollbackSig = carriesOn ? readSig : null;
      }
      if (carriesOn && this.rollbackReads >= 3) {
        console.log(`[engine] score step to ${step.to.team}-${step.to.enemy} was a misread, the score is `
          + `${updates.teamScore}-${updates.enemyScore}`);
        if (typeof this.ledger.rollback === 'function') this.ledger.rollback(step.from);
        const isFrom = updates.teamScore === step.from.team && updates.enemyScore === step.from.enemy;
        this.lastStep = isFrom ? null
          : { from: step.from, to: { team: updates.teamScore, enemy: updates.enemyScore }, at: now, bought: false };
        this.rollbackReads = 0;
        this.rollbackSig = null;
        this.scoreboardChallenge = null;
        updates.roundNumber = updates.teamScore + updates.enemyScore + 1;
      } else if (backwards) {
        console.log(`[engine] ignoring backwards scoreboard read: round ${prevRound} -> ${updates.roundNumber}`);
        delete updates.roundNumber;
        delete updates.teamScore;
        delete updates.enemyScore;
      } else if (tooFast) {
        // Never confirmable. Repeating an impossible claim does not make it true.
        console.log(`[engine] ignoring impossible scoreboard jump: round ${prevRound} -> ${updates.roundNumber}`
          + ` (+${jump}) after only ${Math.round(sinceScore / 1000)}s, at most +${roundsPossible} was possible`);
        if (scored || !heldScored) this.scoreboardChallenge = null;
        delete updates.roundNumber;
        delete updates.teamScore;
        delete updates.enemyScore;
      } else if ((jump >= 1 || inconsistent) && !scored && heldScored) {
        // A FRAME WITH NO SCORE IS NO EVIDENCE EITHER WAY, as for the rollback
        // above: a round number alone is the model's inference. It used to
        // take the place of a step read once with its scores
        // ("5|undefined|undefined" over "5|3|1"), so the second read of the
        // step was a first read again, and the sparser the reads the longer a
        // real round went unaccepted.
        delete updates.roundNumber;
      } else if (jump >= 1 || inconsistent) {
        // ONE ROUND FORWARD needs a second read too, like every other jump.
        // At a read a second that costs one frame, and it is the difference
        // between a misread digit and a round the match never played.
        const sig = `${updates.roundNumber}|${updates.teamScore}|${updates.enemyScore}`;
        // A SCORE NEVER CHANGES IN THE MIDDLE OF A ROUND (read-2). On the
        // Abyss unrated session a "buy 0:08" at 3-4 was followed by "active
        // 1:39" and "active 1:30" both reading 3-5: two agreeing reads, so
        // the step was taken in the first seconds of the round that buy phase
        // opened, and round 8 lost its death and its win (Riot: won, died 17 s
        // in), and round 10 took round 8's result. A step first read on an
        // active frame whose clock carries on from the buy phase the ledger
        // last saw (buyEndsAt) is held until a buy phase at the new score, a
        // clock at ten seconds or under, or the round's whole length since
        // that buy phase confirms it.
        const buyEnd = this.ledger && Number.isFinite(this.ledger.buyEndsAt) ? this.ledger.buyEndsAt : null;
        const left = clockSeconds(updates.clock);
        const mid = this.scoreboardMidRound && this.scoreboardMidRound.sig === sig ? this.scoreboardMidRound : null;
        const confirmsMid = isBuyPhase(updates.phase, updates.clock) || (left !== null && left <= MID_HOLD_LOW_LEFT)
          || (mid && now - mid.buyEnd >= MID_HOLD_MS);
        if (this.scoreboardChallenge === sig && mid && !confirmsMid) {
          console.log(`[engine] score step to ${updates.teamScore}-${updates.enemyScore} held: read in the round `
            + `the buy phase at ${prevTeam}-${prevEnemy} opened (${left === null ? 'no clock' : updates.clock})`);
          delete updates.roundNumber;
          delete updates.teamScore;
          delete updates.enemyScore;
        } else if (this.scoreboardChallenge === sig) {
          this.scoreboardMidRound = null;
          // Twice in a row: believe it. Covers a genuinely missed stretch of
          // frames (alt-tab, a long death) rather than a one-off misread.
          if (jump > 1 || inconsistent) console.log(`[engine] scoreboard jump confirmed, accepting round ${updates.roundNumber}`);
          this.scoreboardChallenge = null;
          this.finalCandidate = null;   // read twice: the watch holds it now
          if (typeof updates.teamScore === 'number' && typeof updates.enemyScore === 'number') {
            // The frame that accepted it, which can never be the one that
            // confirms it (see bought below).
            this.lastStep = { from: { team: prevTeam, enemy: prevEnemy },
              to: { team: updates.teamScore, enemy: updates.enemyScore }, at: now, bought: false,
              frame: this.analyzedFrames };
          }
        } else {
          this.scoreboardChallenge = sig;
          this.scoreboardMidRound = updates.phase === 'active' && left !== null && left > MID_HOLD_LOW_LEFT
            && buyEnd !== null && now >= buyEnd - 1000 && now - buyEnd < MID_HOLD_MS
            && Math.abs((ROUND_SECONDS - left) - (now - buyEnd) / 1000) <= MID_HOLD_CARRY_S
            ? { sig, buyEnd } : null;
          // A final score read once is kept, in case the next frame is the end
          // screen (adoptFinalCandidate).
          this.finalCandidate = jump === 1 && !inconsistent
            && isFinalScore(updates.teamScore, updates.enemyScore, 'standard')
            ? { team: updates.teamScore, enemy: updates.enemyScore, frame: this.analyzedFrames } : null;
          if (jump > 1 || inconsistent) {
            console.log(`[engine] implausible scoreboard read ignored: round ${prevRound} -> ${updates.roundNumber}`
              + `, score ${prevTeam}-${prevEnemy} -> ${updates.teamScore}-${updates.enemyScore}`
              + (inconsistent ? ' (does not add up)' : ''));
          }
          delete updates.roundNumber;
          delete updates.teamScore;
          delete updates.enemyScore;
        }
      } else if (scored || !heldScored) {
        this.scoreboardChallenge = null;   // a clean read clears any pending doubt
      }
      // Stamp the clock whenever a read SURVIVED the guard above. Anything the
      // guard stripped leaves roundNumber deleted, so the allowance keeps
      // growing from the last believed read rather than resetting on a rejection
      // and quietly handing the next bad read a bigger budget.
      if (typeof updates.roundNumber === 'number') this.lastScoreAt = now;
    }

    // Whether THIS frame carried a score of its own past the guard. The context
    // keeps the last one when it did not, and the match-end watch has to know
    // the difference (match-end.js). A lone digit filled from the held score
    // above is not a read of the scoreboard.
    this.scoreReadThisFrame = !loneScore
      && typeof updates.teamScore === 'number' && typeof updates.enemyScore === 'number';
    // THE ROUND THAT ENDED TAKES ITS PLANT AND ITS CLOCK WITH IT. A field the
    // model leaves empty is never merged, so a plant and a mid round clock rode
    // on into the next round whenever its buy phase went unread, and the ledger
    // counted the banner as play there and planted a round that had no plant.
    // Cleared before this frame's own fields merge, so a plant or a clock the
    // banner actually prints still lands (the ledger files it back).
    if (this.scoreReadThisFrame
        && (updates.teamScore !== prevTeam || updates.enemyScore !== prevEnemy)) {
      this.matchContext.spike = null;
      this.matchContext.spikeSpot = null;
      this.matchContext.clock = null;
    }
    // A buy phase read AT the new score, on a LATER frame than the one that
    // accepted the step, confirms it: from here the match has moved on, and
    // nothing takes the step back. The accepting frames themselves could not:
    // two buy phase frames misreading 6-3 at 5-3 confirmed their own misread.
    if (this.lastStep && this.scoreReadThisFrame && this.analyzedFrames > (this.lastStep.frame || 0)
        && isBuyPhase(updates.phase, updates.clock)
        && updates.teamScore === this.lastStep.to.team && updates.enemyScore === this.lastStep.to.enemy) {
      this.lastStep.bought = true;
    }
    // The candidate final goes the moment the game shows it was not the end:
    // another score read on a later frame, or a buy phase.
    if (this.finalCandidate && this.analyzedFrames > this.finalCandidate.frame
        && ((this.scoreReadThisFrame && (updates.teamScore !== this.finalCandidate.team
          || updates.enemyScore !== this.finalCandidate.enemy)) || isBuyPhase(updates.phase, updates.clock))) {
      this.finalCandidate = null;
    }

    // Game mode from the HUD (agent select header, loading screen, scoreboard,
    // end-of-round banner): two agreeing reads lock it for the match, exactly
    // like the side lock, so one misread frame cannot set the halftime math.
    if (updates.gameMode === 'swiftplay' || updates.gameMode === 'standard' || updates.gameMode === 'spikerush') {
      if (!this.matchContext.gameMode) {
        if (this.pendingMode === updates.gameMode) {
          this.matchContext.gameMode = updates.gameMode;
          console.log(`[engine] game mode locked: ${updates.gameMode}`);
        } else {
          this.pendingMode = updates.gameMode;
        }
      }
      delete updates.gameMode;   // never merged raw; only the lock above sets it
    }

    // Death detection. Frames arrive about 12 seconds apart, so demanding two
    // consecutive dead reads (the old rule) meant a death was only believed
    // 12 to 24 seconds after it happened, usually after the round had already
    // moved on, and any single flickered "alive" read reset the wait entirely.
    // That is why deaths went unnoticed.
    //
    // Now the model reports the EVIDENCE for its read. A named dead tell (a
    // spectate label, a killcam, a teammate's name where the player's own
    // loadout belongs) is direct proof, so one frame is enough. Only a bare
    // alive:false with no tell, which is what a flashbang or a dark frame
    // produces, still has to be confirmed by a second frame.
    // A readable health number beats any "dead" read. This is the ground truth
    // and it is what stops a hallucinated spectate tell from silencing the
    // coach for a player who is very much alive.
    //
    // WHOSE HUD IS THIS. Health only beats a dead read when the health is the
    // PLAYER'S OWN, and after a death it is not: the spectator camera puts a
    // teammate's health, weapon and abilities in the same corner of the screen.
    //
    // The old rule here had no way to tell the difference and, worse, deleted
    // the tell at the same time, destroying the only evidence the check below
    // could have used. A real session went: "own HP 100 and Ghost", "own HP 100
    // and Bandit", "own HP 19 and Sova abilities" while the player was Iso.
    // Health won all three times, the death never registered, and with it went
    // the death flag, the spectator merge guard and two correct death reviews.
    //
    // A RETURN FROM THE DEAD IN THE SAME ROUND WAITS FOR A SECOND READ (8.4.1).
    // Nobody comes back mid round but by a revive, and one read saying so is
    // likelier the death screen read wrong: on the player's Fracture swiftplay,
    // 34 seconds after round 6's death, a frame showing SWITCH PLAYER, a
    // teammate's portrait and the COMBAT REPORT read "own HP 50 and Sheriff".
    // Believed, it was the boundary below (coming back from spectating), which
    // switches off every weak signal, the gun gone from Ghost to Sheriff among
    // them, the player was alive again, and the next read's SWITCH PLAYER
    // registered a second death in the round. So while a registered death
    // stands, an alive claim whose round clock carries on the clock at the
    // death (within 3 s) is held for one more read: the next such claim is
    // believed, a dead read or a buy read starts it again, and a buy read, a
    // score that moved, or a clock that does not carry on is never held.
    // judgeTrial, above, has already ruled on a death on trial.
    const dc = this.deathClock;
    const leftNow = clockSeconds(updates.clock);
    const stepped = (typeof printedTeam === 'number' && printedTeam > prevTeam)
      || (typeof printedEnemy === 'number' && printedEnemy > prevEnemy);
    const sameRound = !!dc && dc.left !== null && leftNow !== null && leftNow > 0
      && Math.abs(dc.left - (now - dc.at) / 1000 - leftNow) <= 3;
    // The phase a held read claimed, which the spike guard below still weighs.
    let heldPhase = null;
    if (prevAlive === false && updates.playerAlive === true && updates.phase !== 'buy'
        && !stepped && sameRound && this.lastDeathAt > 0 && !this.onTrial) {
      if (!this.returnHeld) {
        this.returnHeld = true;
        console.log('[engine] holding a return from the dead for a second read: alive'
          + `${typeof updates.playerHp === 'number' ? ` at ${updates.playerHp} health` : ''}${updates.phase ? `, ${updates.phase}` : ''}`
          + `, ${leftNow} s on the round clock, which carries on the clock at the death`);
        delete updates.playerAlive;
        if (updates.phase === 'active' || updates.phase === 'postplant') {
          heldPhase = updates.phase;
          delete updates.phase;
        }
        delete updates.playerHp;
      } else {
        this.returnHeld = false;
      }
    } else if (updates.playerAlive === false || updates.phase === 'dead' || updates.phase === 'buy') {
      this.returnHeld = false;
    }
    // A BUY PHASE IS ALWAYS A BOUNDARY, and leaning only on roundNumber is not
    // safe: in the session this was built from, roundNumber was missing on a
    // third of the frames. Without this, the weapon and health carried over from
    // the SPECTATED teammate into the player's next living round and read as two
    // weak spectate signals, which would have called a living player dead.
    const roundChanged = (updates.phase === 'buy')
      || (typeof updates.roundNumber === 'number'
          && typeof this.matchContext.roundNumber === 'number'
          && updates.roundNumber !== this.matchContext.roundNumber)
      // Coming back from spectating is a boundary too: everything remembered
      // about the HUD belonged to somebody else.
      || (this.matchContext.spectateSuspected === true && updates.playerAlive === true);
    if (roundChanged) this.roundWeapons = new Set();
    if (!this.roundWeapons) this.roundWeapons = new Set();
    if (updates.playerWeapon) this.roundWeapons.add(String(updates.playerWeapon));

    const hud = spectate.readHudOwner({
      tell:        updates.aliveTell,
      // Only the match's locked agent, two answers off the player's own HUD
      // (lookForAgent). A detection taken while dead names a teammate, and the
      // player's own abilities then read as somebody else's.
      agent:       this.matchContext.agentConfirmed ? this.matchContext.agent : null,
      weapon:      updates.playerWeapon,
      prevWeapon:  this.matchContext.playerWeapon,
      weaponChurn: this.roundWeapons.size,
      hp:          updates.playerHp,
      prevHp:      this.matchContext.playerHp,
      roundChanged,
      // The two the model already reads and this check never saw. A kill feed
      // reading "Killed by <agent>" is printed on screen, not inferred, and it
      // is the strongest death tell available.
      killFeed:    updates.killFeed,
      phase:       updates.phase,
    });
    this.matchContext.spectateSuspected = hud.spectating;
    // Kept for the look at the agent, which reads no frame the guard saw any
    // sign of someone else's HUD on (ownHudFrame).
    this.hudRead = hud;

    if (hud.spectating) {
      // The tell wins and the health number is DROPPED rather than reassigned,
      // because it belongs to somebody else and a teammate's health passed off
      // as the player's is worse than no reading at all.
      if (updates.playerHp != null || updates.playerAlive !== false) {
        console.log(`[engine] spectating: ${hud.signals.join('; ')}`);
      }
      updates.playerAlive = false;
      delete updates.playerHp;
    } else if (updates.playerAlive === false && typeof updates.playerHp === 'number' && updates.playerHp > 0) {
      console.log(`[engine] ignoring dead read: health is ${updates.playerHp}`);
      updates.playerAlive = true;
      // The tell is NOT deleted any more. It is the evidence the spectate check
      // above runs on, and throwing it away is what made this bug unfixable
      // from inside the guard that caused it.
    }
    // HP BEATS A DEAD PHASE TOO. The phase is the model's one word guess, and
    // the rule above only looked at the alive flag, so a frame reading phase
    // "dead" next to "own HP 100 and Vandal" registered a death by itself. The
    // spectate check has already said the health is the player's own here.
    if (updates.phase === 'dead' && !hud.spectating
        && typeof updates.playerHp === 'number' && updates.playerHp > 0) {
      console.log(`[engine] ignoring phase "dead": own health is ${updates.playerHp}`);
      delete updates.phase;
    }
    // THE SPECTATOR COUNTER IS NOT A DEATH (spectate-tells.js). A dead read whose
    // only evidence is "SPECTATORS 1" is a living player's HUD read wrong, so it
    // is dropped rather than waited on: on the round 4 banner of the player's
    // Sunset swiftplay the counter was read as dead on two frames running, and
    // two agreeing reads are what an unproven death waits for. Only a strong
    // signal outranks it (a foreign agent's kit, the kill feed's KILLED BY);
    // the weak ones, a gun changed and the model's own "dead", do not.
    if ((updates.playerAlive === false || updates.phase === 'dead') && hud.confidence !== 'strong'
        && spectate.countsSpectators(updates.aliveTell)) {
      console.log('[engine] ignoring a dead read on the spectator counter, with no strong sign beside it: '
        + `${[updates.playerAlive === false ? 'alive false' : null, updates.phase === 'dead' ? 'phase dead' : null].filter(Boolean).join(' and ')} dropped`);
      delete updates.playerAlive;
      if (updates.phase === 'dead') delete updates.phase;
      this.matchContext.spectateSuspected = false;
    }
    // THE ROUND END COUNTDOWN IS NOT PLAY (read-6). On the player's Fracture
    // swiftplay round 1, "active 1:06" at 100 health was followed a second
    // later by "dead 0:06" and "SWITCH PLAYER", a strong tell, and the death
    // registered at once, where Riot has the player alive and the round won.
    // The clock fell sixty seconds in one: that is the countdown after the
    // round ended, not the round. So a dead read whose clock fell more than
    // CLOCK_JUMP_S further than the time since the last live read (within
    // CLOCK_JUMP_WITHIN_MS of it), with no score step printed on it and no
    // spike down (whose timer replaces the round clock), is no death read, and
    // neither is any dead read after it until a buy phase or the player's own
    // HUD (COUNTDOWN_MS at most): the round is over. The Fracture's next two
    // were "postplant 0:03" and "postplant 0:00" at 1-0, both read dead.
    // A score step PRINTED on the first frame, taken or still waiting for its
    // second read, keeps it a death read: the round ended, and the player may
    // have died in it. On the Abyss unrated round 6 "dead 0:05" at 2-4 with
    // SWITCH PLAYER came after a stale "active 1:20", and Riot has that death.
    const liveClock = this.lastLiveClock;
    const deadLeft = clockSeconds(updates.clock);
    const steppedHere = typeof printedTeam === 'number' && typeof printedEnemy === 'number'
      && (printedTeam !== prevTeam || printedEnemy !== prevEnemy);
    const saysDead = updates.playerAlive === false || updates.phase === 'dead';
    if (this.roundEndCountdown && (now - this.roundEndCountdown.at > COUNTDOWN_MS
        || isBuyPhase(updates.phase, updates.clock) || updates.playerAlive === true)) {
      this.roundEndCountdown = null;
    }
    const countdownStarts = saysDead && !this.roundEndCountdown && liveClock && deadLeft !== null && !steppedHere
      && prevSpike !== 'planted' && updates.spike !== 'planted' && now - liveClock.at <= CLOCK_JUMP_WITHIN_MS
      && (liveClock.left - deadLeft) - (now - liveClock.at) / 1000 > CLOCK_JUMP_S;
    if (countdownStarts) this.roundEndCountdown = { at: now };
    if (saysDead && this.roundEndCountdown) {
      console.log(countdownStarts
        ? `[engine] ignoring a dead read on the round end countdown: the clock fell from ${liveClock.left} s`
          + ` to ${deadLeft} s in ${Math.round((now - liveClock.at) / 100) / 10} s`
        : '[engine] ignoring a dead read after the round ended');
      delete updates.playerAlive;
      if (updates.phase === 'dead') delete updates.phase;
    }
    // ONE PROOF, WHICHEVER SIGNAL SAYS DEAD. The phase "dead" used to skip all
    // of this and register a death on one frame of its own, so the false death
    // on that Sunset banner went in unchecked. And the alive flag's proof knew
    // "spectating", the counter's word, and nothing the death screen prints:
    // none of the match's five real deaths, each "KILLED BY <agent> and COMBAT
    // REPORT", proved anything, and two of them registered a frame late.
    const deadRead = updates.playerAlive === false || updates.phase === 'dead';
    if (deadRead) {
      const tell   = String(updates.aliveTell || '');
      // A named tell only counts as proof when the health number was ALSO
      // genuinely absent. In a real session the health went unread on more than
      // half the frames, which left a single hallucinated tell able to declare
      // a death on its own; requiring the corroborating absence keeps the fast
      // path for real deaths (where there is no health to read) and makes a
      // frame the model simply could not parse wait for a second opinion.
      const healthAbsent = updates.playerHp == null || updates.playerHp === 0;
      const proven = healthAbsent && spectate.affirms(DEAD_TELL, tell) && !UNSURE_TELL.test(tell)
        && !spectate.countsSpectators(tell);
      this.aliveFalseStreak = (this.aliveFalseStreak || 0) + 1;
      // When this run of dead reads began, only carried to the ledger: the
      // health a death was fought on is counted back from it (valorant-rounds.js
      // HP_GAP_MS), not from the later frame a second read registered it on.
      if (this.aliveFalseStreak === 1) this.deadSince = now;
      if (proven) {
        if (this.aliveFalseStreak === 1) console.log(`[engine] death seen on one frame: its tell names the death, ${updates.playerHp == null ? 'no health read' : 'health 0'}`);
      } else if (this.aliveFalseStreak < 2 && prevAlive !== false) {
        // Unproven, wait for a second read: the phase as much as the flag.
        delete updates.playerAlive;
        if (updates.phase === 'dead') delete updates.phase;
      }
    } else if (updates.playerAlive === true || updates.phase === 'active') {
      this.aliveFalseStreak = 0;
      // The last live read with the round clock on it, for the countdown above.
      const liveLeft = clockSeconds(updates.clock);
      if (updates.playerAlive === true && updates.phase === 'active' && liveLeft !== null && liveLeft > BUY_MAX_LEFT) {
        this.lastLiveClock = { at: now, left: liveLeft };
      }
    }

    // NOBODY DIES IN A BUY PHASE. The barriers are up, and what a dead read
    // there sees is the COMBAT REPORT of the round before ("KILLED BY Reyna" in
    // its panel), which Valorant shows again as the next buy phase starts. On a
    // real competitive session 9 of 29 death registrations were that panel,
    // each filed into the new round, where the ledger's one death a round then
    // refused the round's real death. So while a buy timer read on this frame
    // or an earlier one is still running, a dead read is a living player
    // buying. A round clock, more than 45 seconds, ends it: the round is live.
    const clockLeft = clockSeconds(updates.clock);
    // But only a REAL buy phase opens that window. A "buy" read whose clock
    // carries on the round clock read a moment ago is the round still running
    // (on the real session, "buy 0:30" two seconds after "active 0:32"), and
    // opening the window there hid the player's real death for half a minute.
    // The round clock chain is anchored on what cannot be a buy timer (more than
    // 45 seconds, or a post plant spike timer), so a buy phase misread as active
    // can never start one.
    const rc = this.lastRoundClock;
    const carriesOn = (left) => !!rc && left !== null && now - rc.at < 15000
      && Math.abs(rc.left - (now - rc.at) / 1000 - left) <= 3;
    if (updates.phase === 'buy' && carriesOn(clockLeft)) updates.phase = rc.phase;
    // NO SPIKE IS DOWN WHILE THE ROUND CLOCK RUNS (8.4.1). Once planted the
    // spike icon takes the timer's place, so a read of the live round, its own
    // round clock still counting (over 45 seconds, or carrying on the clock of
    // the round in play), saying "planted" read it off something else: on the
    // player's Fracture swiftplay, round 3 at 0:51, the chat line "spotted the
    // SPIKE in B", the clock running on to 0:41 and 0:32 after it, and Riot has
    // no plant. The claim goes before the merge, so the context never holds
    // it; a plant the context already holds stays. The frame of the plant
    // itself can still show the timer's last second, and is read "postplant":
    // the Split's round 2 plant, which Riot has, was read only there, at 1:12.
    if (updates.spike === 'planted' && (updates.phase === 'active' || heldPhase === 'active') && clockLeft !== null
        && (clockLeft > BUY_MAX_LEFT || (!!rc && rc.phase === 'active' && carriesOn(clockLeft)))) {
      console.log(`[engine] ignoring "planted" on a live round read, its round clock ${updates.clock} still running`);
      delete updates.spike;
      delete updates.spikeSpot;
    }
    const buyRead = isBuyPhase(updates.phase, updates.clock);
    // A buy read with no clock knows only that the buy phase is still on, so
    // it never cuts short a window two clocked reads agree on: two seconds of
    // the timer read apart, saying it runs out within two seconds of each
    // other. It did on the real Split: "buy 0:24" and "buy 0:18" six seconds
    // apart held the window to the same second, a "buy" read nine seconds
    // later cut it to two, and the combat report one second after that
    // registered as round 18's death, a round Riot has the player alive. A
    // window one clocked read opened is still cut, because that read can be a
    // misread mid round: on the Abyss swiftplay "buy 0:29" was read with the
    // round clock at a minute, and only the "buy" read after it closed the
    // window over round 1's real death six seconds later.
    if (buyRead) {
      const until = now + (clockLeft === null ? 0 : clockLeft * 1000) + 2000;
      const w = this.buyWindow;
      const near = !!w && now < w.until && Math.abs(w.until - until) <= 2000;
      if (clockLeft !== null) {
        const clock = String(updates.clock);
        this.buyWindow = { until, clock, confirmed: near && (w.confirmed || w.clock !== clock) };
        this.buyUntil = until;
      } else {
        // And only while the round ledger's own buy phase ends there too
        // (valorant-rounds.js buyEndsAt), because two misreads can agree by
        // chance. The ledger takes a buy timer read after play only when its
        // clock can be one (buyVerdict), so a post plant's misreads set it
        // nothing. On the Sunset swiftplay round 5's post plant read five
        // "buy" timers in six seconds, 0:39, 0:13, 0:23, 0:19 and 0:39: had
        // the last been 0:18, it and the 0:19 would have held the window over
        // the rest of the post plant, the buy reads with no clock after them
        // cutting nothing, and a real death there read as the combat report
        // (test:sessionreplay replays it with one).
        const L = this.ledger;
        const ledgerEnd = L && Number.isFinite(L.buyEndsAt) ? L.buyEndsAt : null;
        const held = !!w && w.confirmed && now < w.until
          && ledgerEnd !== null && Math.abs(ledgerEnd + 2000 - w.until) <= 3000;
        this.buyUntil = held ? Math.max(w.until, until) : until;
      }
    }
    const inBuy = buyRead
      || (now < (this.buyUntil || 0) && (clockLeft === null || clockLeft <= BUY_MAX_LEFT));
    if (!inBuy && clockLeft !== null
        && ((updates.phase === 'active' && (clockLeft > BUY_MAX_LEFT || carriesOn(clockLeft)))
          || updates.phase === 'postplant')) {
      this.lastRoundClock = { at: now, left: clockLeft, phase: updates.phase };
    }
    if (inBuy && (updates.playerAlive === false || updates.phase === 'dead')) {
      console.log('[engine] ignoring a dead read in the buy phase, it is the combat report of the round before:'
        + ` alive kept${updates.phase === 'dead' ? ', the phase taken as buy' : ''}`);
      updates.playerAlive = true;
      if (updates.phase === 'dead') updates.phase = 'buy';
      this.matchContext.spectateSuspected = false;
      this.aliveFalseStreak = 0;
    } else if (inBuy && deadRead) {
      // One the proof above already set aside to wait for a second read is no
      // first read either: it was a living player buying. Counted, the Abyss
      // round 10 buy phase's last frame, its kill feed still reading "killed by
      // Skye", made the next frame's unproven "dead" the second read, and a
      // death registered three seconds into a round the player lived another
      // twelve of.
      this.aliveFalseStreak = 0;
    }

    // A DEAD PLAYER'S HUD BELONGS TO SOMEBODY ELSE.
    //
    // Valorant puts you on a teammate's camera the moment you die, so the
    // health, the weapon and the position on screen are THEIRS, not the
    // player's. Nothing here knew that, so the spectated teammate's loadout was
    // merged in as the player's own. One real session reported nine different
    // weapons while the player was dead (Operator, Bulldog, Sheriff, Phantom,
    // Vandal, Shorty and more) and the coach then told the player "you died
    // peeking a close angle with the Operator" for a gun they never held.
    //
    // The last values read while the player was actually alive are the true
    // ones, so while spectating these fields are simply not merged. The death
    // review then describes the player's own loadout, which is what it is for.
    const spectatingNow = updates.playerAlive === false || updates.phase === 'dead'
                          || this.isSpectating();
    // playerHp belongs here for the same reason as the rest, and it is the one
    // that mattered most: the server strips a spectated health number before it
    // is ever sent, so the merge below simply skipped the field and the player's
    // LAST-ALIVE health stayed in context. The server then reads
    // `alive || hp > 0` and told the model "THE PLAYER IS ALIVE RIGHT NOW, at
    // 100 HP" while they were watching a killcam, which is precisely the
    // contradiction the whole death pipeline exists to prevent.
    // playerUlt joins this list for the reason the whole list exists: the moment
    // the player dies the HUD becomes the SPECTATED teammate's, so a charged
    // ultimate icon down there is THEIR ultimate, not the player's.
    const SPECTATOR_OWNED = ['playerWeapon', 'playerCredits', 'playerSpot', 'mmPos', 'playerHp', 'playerUlt'];

    for (const key of Object.keys(updates)) {
      const v = updates[key];
      if (v === null || v === undefined) continue;
      if (spectatingNow && SPECTATOR_OWNED.includes(key)) {
        if (this.matchContext[key] !== v) {
          console.log(`[engine] ignoring ${key}="${seenWord(key, v)}" while spectating (it belongs to the spectated player)`);
        }
        continue;
      }
      // The agent is the look's alone (lookForAgent): two answers off the
      // player's own HUD. A read never names one, and one that did locks
      // nothing.
      if (key === 'agent' || key === 'agentConfirmed' || key === 'agentSource') continue;
      // Map locks only after TWO agreeing reads. A single misread (Haven seen
      // as Bind) used to lock for the whole match and let foreign callouts
      // ("go to Hookah" on Haven) pass, since the callout gate trusts the lock.
      // Until it locks, the map stays unknown and every named callout is
      // rejected, so unlocked frames only ever get general directions.
      if (key === 'map') {
        this.applyMapRead(v);
        continue;
      }
      // The location label the GAME printed. Accumulating these fingerprints the
      // map far more reliably than asking the model which map it is on, because
      // the label is text the game rendered rather than the model's judgement.
      if (key === 'locLabel') {
        // The label still identifies the MAP while spectating, because the
        // teammate is on the same map, so fingerprinting always gets it.
        this.applyLocationLabel(v);
        // But it stops being where the PLAYER is the moment they die: it then
        // follows the spectator camera. One session walked A Main, Mid Top, A
        // Tower, A Security, A Link and B Nest while the player lay dead in one
        // spot, and the death reviews named whichever one they happened to land
        // on. Keeping the last label read while alive is what makes "you died
        // at X" true.
        if (!spectatingNow) this.matchContext.locLabel = v;
        continue;
      }
      // handled separately (mode needs its 2-read lock), never merged raw
      if (key === 'recentTopics' || key === 'playerNote' || key === 'gameMode') continue;
      // The team's plan can CHANGE mid-round (a rotate). A read from the buy
      // phase kept driving tips all round, so the coach would still say "hit B"
      // after the team had rotated to A. Stamp each read, and when the plan
      // actually changes, record it so the coach follows the NEW plan.
      if (key === 'teamRead') {
        const prevRead = this.matchContext.teamRead;
        this.matchContext.teamRead = v;
        this.matchContext.teamReadAt = now;
        if (prevRead && String(prevRead).toLowerCase() !== String(v).toLowerCase()) {
          this.remember(`Team plan changed: ${v}`);
          console.log('[engine] team plan changed');
        }
        continue;
      }
      this.matchContext[key] = v;
    }

    if (typeof updates.roundNumber === 'number' && updates.roundNumber > prevRound) {
      this.matchContext.roundsPlayed++;
    }
    // Round-transition awareness: note phase flips (buy -> active -> postplant …)
    // so the next request coaches the NEW phase and the cooldown briefly relaxes.
    if (updates.phase && updates.phase !== prevPhase) {
      this.lastPhaseChange = { from: prevPhase, to: updates.phase, at: now };
      // A new buy phase means a new plan: drop last round's team read so a
      // stale "4 stacking A" never coaches this round, and drop the player's
      // last known spot, everyone is back at spawn.
      if (updates.phase === 'buy') {
        this.matchContext.teamRead = null;
        this.matchContext.playerSpot = null;
        this.matchContext.playerSpotVerified = false;
        // Buy phase means a fresh round: everyone just respawned, so the player
        // is alive by definition. This clears a "dead" state that would
        // otherwise get stuck if the model later reports alive as null (unsure)
        // rather than an explicit true, which used to leave a live player being
        // coached as if they were still spectating. (consecutiveDeaths has its
        // own reset on respawn below, so it is deliberately left alone here.)
        this.matchContext.playerAlive = true;
        this.aliveFalseStreak = 0;
        this.deathTipsSent = 0;   // new round, the coach speaks again
        // Per-round facts: a stale "spike planted" would have the coach
        // coaching a retake for a round that already ended.
        this.matchContext.spike = null;
        this.matchContext.spikeSpot = null;
        this.matchContext.killFeed = null;
      }
      // The round going live locks the plan into match memory for continuity.
      if (updates.phase === 'active' && prevPhase === 'buy' && this.matchContext.teamRead) {
        this.remember(`Round plan: ${this.matchContext.teamRead}`);
      }
    }
    // A death registers from EITHER signal: the phase going to 'dead', or the
    // alive flag flipping false. The phase read misses plenty of deaths, and
    // previously that path only opened the review window without counting the
    // death or recording it, so streaks and match memory quietly lost deaths.
    // Both paths now do the full bookkeeping. Edge-triggered, plus a cooldown
    // so a flapping read cannot log the same death twice.
    const diedByPhase = updates.phase === 'dead' && prevPhase !== 'dead';
    const diedByAlive = updates.playerAlive === false && prevAlive !== false;
    if ((diedByPhase || diedByAlive) && now - this.lastDeathAt > 20000) {
      // A death on a weak tell, nothing the death screen prints, is on trial
      // until the next read (judgeTrial), with what it is about to change.
      const tell = String(updates.aliveTell || '');
      const trial = {
        frame: this.analyzedFrames, at: now,
        team: this.matchContext.teamScore | 0, enemy: this.matchContext.enemyScore | 0,
        hp: this.matchContext.playerHp, weapon: this.matchContext.playerWeapon, phase: prevPhase,
        consecutiveDeaths: this.matchContext.consecutiveDeaths, consecutiveWins: this.matchContext.consecutiveWins,
        deathSpot: this.matchContext.deathSpot, lines: [],
      };
      const note = (line) => {
        const pushed = this.matchMemory[this.matchMemory.length - 1] !== line;
        this.remember(line);
        if (pushed) trial.lines.push(line);
      };
      this.onTrial = spectate.affirms(DEATH_SCREEN, tell) || spectate.KILLED_BY_PLAYER.test(String(updates.killFeed || ''))
        ? null : trial;
      this.matchContext.consecutiveDeaths++;
      this.matchContext.consecutiveWins = 0;
      // The round clock at the death, which a return in the same round carries on.
      this.deathClock = { at: now, left: clockSeconds(this.matchContext.clock) };
      this.returnHeld = false;
      this.lastDeathAt = now;          // opens the death-review window
      this.matchContext.lastDeathAt = this.lastDeathAt;   // visible to the tip verifier
      this.deathTipsSent = 0;          // this death gets its own review budget
      // The health they died with is not health they still have. Leaving it set
      // makes every later frame report a live player to the server, since it
      // treats any positive hp as alive.
      this.matchContext.playerHp = null;
      // WHERE THE PLAYER ACTUALLY DIED, pinned at the moment of death.
      // Everything positional goes stale the instant the spectator camera takes
      // over, so the review has to be told the spot rather than read it off a
      // frame showing a teammate somewhere else entirely. Both fields still
      // hold their last-alive values here, because the spectator guard above
      // stopped merging them.
      this.matchContext.deathSpot =
        this.matchContext.locLabel || this.matchContext.playerSpot || null;
      const where = this.matchContext.deathSpot;
      note(`Player died round ${(this.matchContext.teamScore | 0) + (this.matchContext.enemyScore | 0) + 1}${where ? ` at ${where}` : ''}`);
      if (this.matchContext.consecutiveDeaths >= 2) {
        note(`Player has died ${this.matchContext.consecutiveDeaths} rounds in a row`);
      }
      console.log(`[engine] death registered via ${diedByPhase ? 'phase' : 'alive flag'}`
        + (this.onTrial ? ', on a weak tell: the next read can withdraw it' : ', on the death screen'));
    }
    // Back alive: a new round started for this player.
    if ((updates.phase === 'active' && prevPhase === 'dead')
        || (updates.playerAlive === true && prevAlive === false)) {
      this.matchContext.consecutiveDeaths = 0;
      this.deathTipsSent = 0;   // coaching resumes now that they can act again
      // The last death's location must not survive into the round after it, or
      // a later tip can cite a spot from a round that already ended.
      this.matchContext.deathSpot = null;
    }
    // A dead player is never in some other phase. Keeping these consistent is
    // what makes the verifier that blocks action advice for dead players fire,
    // since it keys off phase 'dead'.
    if (this.matchContext.playerAlive === false) this.matchContext.phase = 'dead';

    // The spike going down is the single biggest swing in a round, so it goes
    // into memory the moment it is first seen.
    if (updates.spike === 'planted' && prevSpike !== 'planted') {
      const where = updates.spikeSpot || this.matchContext.spikeSpot;
      this.remember(`Spike planted${where ? ' at ' + where : ''}`);
    }

    // Match memory: record round outcomes from score changes so future tips
    // know the flow of the match, not just the current frame.
    const team  = this.matchContext.teamScore  | 0;
    const enemy = this.matchContext.enemyScore | 0;
    if (team > prevTeam)  this.remember(`Won round ${team + enemy} (score ${team}-${enemy})`);
    if (enemy > prevEnemy) {
      this.remember(`Lost round ${team + enemy} (score ${team}-${enemy})`);
      this.lastRoundLostAt = now;   // opens the round-review window
    }

    // ── Halftime math (mode-aware) ─────────────────────────────────────────
    // Vision can misread ATK/DEF, but round numbers are reliable, so once one
    // half's side is known the other half is arithmetic and it OVERRIDES
    // whatever the model claims. The halves depend on the game mode:
    //   swiftplay          4-round halves, first to 5, sudden death round 9
    //   unrated/competitive 12-round halves, overtime from round 25
    // Until the mode is known, only rounds where both modes agree on the half
    // are used (1-4 first half; 10+ can only be a standard match), so a
    // swiftplay's round 5 side swap is never bulldozed by 12-round math.
    const rn = this.matchContext.roundNumber | 0;
    const flipSide = (s) => (s === 'attacking' ? 'defending' : s === 'defending' ? 'attacking' : null);

    // Score/round arithmetic beats every other mode signal: swiftplay ends at
    // 5 round wins and 9 rounds total, so a 6th win or a 10th round proves a
    // standard match. Two consecutive frames of proof are required (a single
    // misread digit cannot lock it), and the proof even overrides a swiftplay
    // lock that came from vision, in which case the side locks reset because
    // they were derived with the wrong half length.
    if (this.matchContext.gameMode !== 'standard'
        && ((this.matchContext.teamScore | 0) >= 6 || (this.matchContext.enemyScore | 0) >= 6 || rn >= 10)) {
      this.standardEvidence++;
      if (this.standardEvidence >= 2) this.lockStandard('score/round past swiftplay limits');
    } else {
      this.standardEvidence = 0;
    }

    // THE BUY PHASE OF ROUND 5 SAYS WHICH MODE, in printed numbers. Swiftplay
    // swaps sides after round 4, so its round 5 is a PISTOL round: 800 credits
    // and a 45 second buy timer. A standard round 5 is neither, it has four
    // rounds of money and the usual 30 seconds. Measured on the logged
    // sessions: swiftplay round 5 was bought at 0:43 with 800, competitive
    // round 5 at 0:29 with 3,550 and 2,000.
    //
    // This replaced the side swap as the swiftplay tell, which is the model's
    // inference and not a printed fact. On a real competitive match it read the
    // side flipped twice in two seconds at round 5, locked swiftplay, and the
    // wrong lock then went back to the model as context, so rounds 5 to 9 all
    // read as defence and 3 to 5 ended the match in the middle of round 9.
    //
    // Only round 5's own buy phase counts: the score can lag a round, so a buy
    // phase after play at 2 to 2 is round 6 being bought.
    //
    // AND ONLY A BUY TIMER THAT BEGAN AFTER ROUND 4 WAS PLAYED (8.4.1), by the
    // clock printed on this frame: buyVerdict's start, to within the 2 s a
    // whole second clock and the countdown's own 0:00 leave (valorant-rounds.js
    // beganAfterPlay). The round end countdown reads like a buy timer, and on
    // the player's Fracture swiftplay the TAB scoreboard was open over round
    // 4's: "buy 0:01" and "buy 0:00" with round 4's 4,550 credits still on it,
    // after the banner's 4 to 0 had moved the ledger to round 5. Two reads
    // locked standard, and nothing could take it back: rounds 5 and 6 were
    // played on defence by the halftime math, 4 to 1 was no match point, and
    // the final 5 to 1 was never read. A timer at 0:01 began 29 seconds
    // before, inside round 4. The real buy phase's 0:43 and 0:42 began after
    // it, and two of them lock swiftplay (test:sessionreplay).
    const sideRead = typeof updates.side === 'string' ? updates.side : null;
    const buying = isBuyPhase(updates.phase, updates.clock);
    const L = this.ledger;
    const roundFive = buying && team + enemy === 4 && !!L && L.base === 5 && L.offset === 0
      && !(L.since && L.since.played) && L.beganAfterPlay(now, clockSeconds(updates.clock));
    if (roundFive && typeof updates.playerCredits === 'number' && updates.playerCredits > PISTOL_CREDITS) {
      this.economyEvidence++;
      if (this.economyEvidence >= 2 && this.matchContext.gameMode !== 'standard') {
        this.lockStandard(`round 5 was bought with ${updates.playerCredits} credits, more than a pistol round has`);
      }
    }
    const buyLeft = buying ? clockSeconds(updates.clock) : null;
    if (roundFive && buyLeft !== null && buyLeft >= PISTOL_BUY_LEFT
        && !this.matchContext.gameMode && !this.economyEvidence) {
      this.pistolEvidence++;
      if (this.pistolEvidence >= 2) {
        this.matchContext.gameMode = 'swiftplay';
        console.log(`[engine] game mode locked: swiftplay (round 5 has a pistol round's buy timer, ${updates.clock})`);
      }
    }
    // A team on 5 wins buying another round can only be a standard match,
    // because swiftplay is over at 5.
    if (buying && this.scoreReadThisFrame && Math.max(updates.teamScore, updates.enemyScore) === 5
        && this.matchContext.gameMode !== 'standard') {
      this.buyAtFiveEvidence++;
      if (this.buyAtFiveEvidence >= 2) this.lockStandard(`a buy phase at ${team}-${enemy}, and swiftplay ends at 5`);
    }
    // SPIKE RUSH SWAPS AFTER ROUND 3 (read-3), first to 4. With no mode read,
    // round 4 was forced onto the first half's side (both other modes agree
    // rounds 1 to 4 are the first half), although every read of it said the
    // other, and the swap seen again in rounds 5 to 8 then locked swiftplay.
    // Round 4's own buy phase (the ledger's round 4, no play seen since its
    // buy timer began, as round 5's rule above reads its own) printing the
    // other side on SWAP_READS reads in a row locks Spike Rush.
    const roundFour = buying && team + enemy === 3 && !!L && L.base === 4 && L.offset === 0
      && !(L.since && L.since.played) && L.beganAfterPlay(now, clockSeconds(updates.clock));
    if (!this.matchContext.gameMode && this.firstHalfSide && sideRead && roundFour) {
      if (sideRead === flipSide(this.firstHalfSide)) {
        this.swapAtFour++;
        if (this.swapAtFour >= SWAP_READS) {
          this.matchContext.gameMode = 'spikerush';
          console.log('[engine] game mode locked: spikerush (sides swapped in the buy phase of round 4)');
        }
      } else {
        this.swapAtFour = 0;
      }
    }
    // And a team on 5 wins is past Spike Rush's first to 4: the lock was wrong,
    // and so is a first-half side derived from its 3 round halves.
    if (this.matchContext.gameMode === 'spikerush' && this.scoreReadThisFrame
        && Math.max(updates.teamScore, updates.enemyScore) >= 5) {
      this.spikeRushOver++;
      if (this.spikeRushOver >= 2) {
        console.log(`[engine] spikerush unlocked: ${team}-${enemy} is past first to 4, side locks reset`);
        this.matchContext.gameMode = null;
        if (this.firstHalfLockedAt === null || this.firstHalfLockedAt > 3) {
          this.firstHalfSide = null;
          this.pendingFirstSide = null;
          this.firstHalfLockedAt = null;
        }
      }
    } else if (this.matchContext.gameMode === 'spikerush') {
      this.spikeRushOver = 0;
    }
    // THE SIDE SWAP, the fallback for a session that missed round 5's buy
    // phase. Only buy phase reads count, where the prompt reads the printed
    // ATTACKING or DEFENDING banner instead of guessing from the spike, and it
    // takes four in a row with nothing in the economy against it.
    if (!this.matchContext.gameMode && !this.economyEvidence && this.firstHalfSide && sideRead && buying
        && rn >= 5 && rn <= 8) {
      if (sideRead === flipSide(this.firstHalfSide)) {
        this.swapEvidence++;
        if (this.swapEvidence >= SWAP_READS) {
          this.matchContext.gameMode = 'swiftplay';
          console.log('[engine] game mode locked: swiftplay (sides swapped in the buy phase of rounds 5-8)');
        }
      } else {
        this.swapEvidence = 0;
      }
    }

    const half = halfOfRound(rn, this.matchContext.gameMode);
    if (half && !this.firstHalfSide && this.matchContext.side) {
      const asFirstHalf = half === 1 ? this.matchContext.side : flipSide(this.matchContext.side);
      if (this.pendingFirstSide === asFirstHalf) {
        this.firstHalfSide = asFirstHalf;
        this.firstHalfLockedAt = rn;
        console.log(`[engine] first-half side locked: ${asFirstHalf}`);
      } else {
        this.pendingFirstSide = asFirstHalf;
      }
    }
    if (half && this.firstHalfSide) {
      const expected = half === 1 ? this.firstHalfSide : flipSide(this.firstHalfSide);
      if (this.matchContext.side !== expected) {
        console.log(`[engine] side corrected by halftime math: round ${rn} -> ${expected} (${this.matchContext.gameMode || 'mode unknown'})`);
        this.matchContext.side = expected;
      }
      this.sideChallenge = null;   // halftime math is authoritative, drop any pending flip
      return;
    }

    // NO HALFTIME MATH AVAILABLE. halfOfRound() returns null for rounds 5-9
    // while the mode is still unknown, because swiftplay and standard disagree
    // about where the half ends, and standard only locks at a score of 6 or
    // round 10. That left a live window with NO side guard at all, and the
    // model's side read is not stable enough to go unguarded: real sessions
    // show 5 stray "attacking" frames inside 33 "defending" ones in rounds 1-5,
    // which is a read that cannot be true, since sides only swap at halftime.
    //
    // So in that window the side becomes sticky. A flip has to be confirmed by
    // two consecutive agreeing reads before it is accepted, exactly like the
    // scoreboard and map guards. One odd frame can no longer turn the coach
    // around and have it call a defence like an attack.
    if (sideRead && this.lockedSide && sideRead !== this.lockedSide) {
      if (this.sideChallenge === sideRead) {
        console.log(`[engine] side flip confirmed by two reads: ${this.lockedSide} -> ${sideRead}`);
        this.lockedSide = sideRead;
        this.sideChallenge = null;
      } else {
        this.sideChallenge = sideRead;
        this.matchContext.side = this.lockedSide;   // hold the line until corroborated
        console.log(`[engine] side read ${sideRead} contradicts locked ${this.lockedSide}, waiting for a second read`);
      }
    } else if (sideRead) {
      this.lockedSide = sideRead;
      this.sideChallenge = null;
    }
  }

  /**
   * Standard is proven. A swiftplay lock before it was wrong, and so is a
   * first-half side derived from its 4 round halves, so that goes too. A side
   * locked in rounds 1 to 4 stays: both modes agree those are the first half.
   */
  lockStandard(why) {
    if (this.matchContext.gameMode === 'swiftplay' || this.matchContext.gameMode === 'spikerush') {
      console.log(`[engine] mode corrected to standard (${why}), side locks reset`);
      if (this.firstHalfLockedAt === null || this.firstHalfLockedAt > (this.matchContext.gameMode === 'spikerush' ? 3 : 4)) {
        this.firstHalfSide = null;
        this.pendingFirstSide = null;
        this.firstHalfLockedAt = null;
      }
    } else {
      console.log(`[engine] game mode locked: standard (${why})`);
    }
    this.matchContext.gameMode = 'standard';
  }

  /**
   * Ask the server to write the review, then hand everything to the app.
   *
   * THE REVIEW ARRIVES EVEN WHEN THE MODEL DOES NOT. The rounds, the patterns
   * and the scoreline are computed here and in valorant-review.js; the model
   * only adds the summary and a why per round. So a timeout, an empty wallet
   * or a server that is down costs the player the narrative, never the match.
   */
  async requestMatchReview(snap) {
    if (!snap) return;
    // The library's repeating mistakes, read BEFORE match-ended saves this
    // match, so they are the earlier matches' habits alone (patterns.js recurringKeys).
    let recurring = [];
    try { recurring = this.recurring() || []; } catch { recurring = []; }
    // AT ONCE, before the narrative call: the app saves the computed review and
    // holds this match's AI log frames now. Waiting for the model meant a quit,
    // an update or a quick Stop and Start in the next minute lost the review,
    // or pointed its death frames at the next session's empty log.
    this.emit('match-ended', snap);
    let data = null;
    // A locked review (8.7) is written by nobody: no game was counted for it.
    if (snap.capped) {
      if (!snap.voided) this.emit('match-review', null, { ...snap, ai: null });
      return;
    }
    // WHY IT FAILED AND WHAT WAS SENT (9.4.1, shared/narrative-owed.js): handed
    // to the app with the review, which asks again with this same body a
    // minute later, and later still once it is owed. The engine keeps no
    // timer of its own.
    let body = null;
    let failure = null;
    let retryIn = 0;
    try {
      body = valorantReview.requestBody({ ...snap, recurring });
      body.context = { ...body.context, proPlaybook: snap.context.proPlaybook };
      // The player's rank band (8.8, index.js rankBandNow), only when known.
      const band = validBand(this.experiments().rankBand);
      if (band) body.context.rankBand = band;
      // 60s rather than the 30s every frame gets: this is one call a match, it
      // writes up to ten round explanations, and the player is in a menu.
      const res = await api.post(API.MATCH_REVIEW, body, this.licenseKey, 60000);
      data = res && res.ok ? res.data : null;
      failure = failureOf(res);
      retryIn = retryInOf(res);
      // Refused for the cap (8.7): the review is saved locked.
      if (res && res.status === 402 && res.data && res.data.error === 'cap') snap.capped = true;
      else if (!data) console.error('[engine] match-review status', res && res.status);
    } catch (e) {
      failure = body ? failureOf(null, e) : null;
      console.error('[engine] match-review error:', e.message);
    }
    // The match resumed while the narrative was being written: this review is
    // of half a match that is still going, and must never open.
    if (snap.voided) {
      console.log('[engine] review dropped, the match it reviewed is still being played');
      return;
    }
    this.emit('match-review', data && data.review ? data.review : null,
      { ...snap, ai: data, aiFailure: failure, aiRetryIn: retryIn, aiBody: failure ? body : null });
  }
}

// ── helpers ──────────────────────────────────────────────────────────────────
function freshContext() {
  return {
    // The match's agent once the look has locked it (lockAgent): confirmed for
    // every guard, and 'hud' as its source, which the Riot link never weighs.
    agent: null, agentConfirmed: false, agentSource: null, map: null, side: null, teammates: null,
    gameMode: null,   // 'swiftplay' (4-round halves) | 'standard' (12) | null; locked by 2 agreeing reads or score math
    roundNumber: 0, teamScore: 0, enemyScore: 0, clock: null,   // round timer (mm:ss) for stage-aware coaching
    phase: 'unknown', playerCredits: null, playerWeapon: null, playerAlive: true,
    playerUlt: null,  // 'ready' | 'charging' | null. Spectator-owned: after a death the
                      // ultimate icon on the HUD belongs to the teammate being watched.

    teammatesAlive: null, enemiesAlive: null,   // reported by the AI from the HUD bar
    playerHp: null,   // own health number: the ground truth for being alive
    deathSpot: null,  // where the player died, pinned at death; positional reads go stale once spectating starts
    spike: null,      // 'planted' | 'carried' | 'dropped', drives retake / post-plant coaching
    spikeSpot: null,  // where it is, for the retake call
    killFeed: null,   // last factual event from the kill feed (top right)
    teamRead: null,   // pre-round minimap read of the team's plan ("4 A, player alone mid")
    teamReadAt: 0,    // when that read landed; the plan expires so a rotate is not coached against
    playerSpot: null, // the player's own minimap location ("B main", "mid"), cleared each buy phase
    playerSpotVerified: false, // true when the spot came from minimap coordinates, not the model's wording
    consecutiveDeaths: 0, consecutiveWins: 0, roundsPlayed: 0,
  };
}

/** The look at the agent as a match begins (lookForAgent). */
function freshLook() {
  return { candidate: null, sent: 0, lastAt: null, inFlight: false, byRound: {}, buyFrames: 0, startAt: null, cropFailed: false,
    deathRounds: null };
}

/**
 * A read of a round beginning, on the frame's own clock (lookForAgent, for the
 * fallback in ownHudFrame): a buy phase, its timer read, or a live round's
 * first seconds. Never a LOBBY: Start is pressed in Occlara's own window, and
 * the frames of it read as one, the player dead in the game behind it or not.
 */
function seesRoundBegin(r) {
  const left = r ? clockSeconds(r.clock) : null;
  if (left === null) return false;
  return (r.phase === 'buy' && left <= BUY_MAX_LEFT) || (r.phase === 'active' && left >= AGENT_ROUND_START_LEFT);
}

/**
 * The game's own name for an agent the server named, or null: the same name,
 * case and punctuation aside ("KAYO" is KAY/O), never a near one. A name the
 * game data does not know locks nothing, since its kit cannot be checked.
 */
function exactAgent(name) {
  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z]/g, '');
  const want = norm(name);
  if (!want) return null;
  return agentData.allNames().find((n) => norm(n) === want) || null;
}

/**
 * Which half a round belongs to, or null when the side must be trusted from
 * the HUD instead of derived:
 *   swiftplay  rounds 1-4 first half, 5-8 second, 9 (sudden death) HUD
 *   spikerush  rounds 1-3 first half, 4-6 second, 7 (the decider) HUD
 *   standard   rounds 1-12 first half, 13-24 second, 25+ (overtime) HUD
 *   unknown    rounds 1-4 first half (both modes agree), 5-9 ambiguous (a
 *              swiftplay may already have swapped), 10-24 standard halves by
 *              elimination (swiftplay never reaches round 10), 25+ HUD
 */
function halfOfRound(rn, mode) {
  if (rn < 1) return null;
  if (mode === 'swiftplay') return rn <= 4 ? 1 : rn <= 8 ? 2 : null;
  if (mode === 'spikerush') return rn <= 3 ? 1 : rn <= 6 ? 2 : null;
  if (mode === 'standard')  return rn <= 12 ? 1 : rn <= 24 ? 2 : null;
  if (rn <= 4) return 1;
  if (rn >= 10 && rn <= 24) return rn <= 12 ? 1 : 2;
  return null;
}

/**
 * The round ledger's own state, copied. It is plain data (valorant-rounds.js is
 * a pure module), so the copy is exact, and null if that ever stops being so:
 * a death then stays filed, as every death did before it could be withdrawn.
 */
function ledgerState(ledger) {
  try { return structuredClone({ ...ledger }); } catch { return null; }
}

/** Put a ledger back as ledgerState found it, the same object. */
function putLedgerBack(ledger, state) {
  for (const k of Object.keys(ledger)) delete ledger[k];
  Object.assign(ledger, state);
}

/** A quantile of a list of milliseconds, taken the way the cadence always took its p90. */
function quantile(list, q) {
  const sorted = list.slice().sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))];
}

// Tidy a raw enemy-spot token into a readable callout, e.g. "a_main" → "A Main".
function prettySpot(spot) {
  return String(spot).replace(/[_-]+/g, ' ').trim().replace(/\b\w/g, (c) => c.toUpperCase());
}

// The fastest a Valorant round can possibly repeat: a 30 second buy phase plus
// the shortest survivable round. Real rounds average well over a minute, so
// this is already generous, and it needs to be: too loose and a run of rejected
// reads banks enough time for the bad value to walk in anyway, which is exactly
// what 30 seconds did when replayed against the session that prompted this.
const MIN_ROUND_MS = 40000;

// A score step read in the round a buy phase just opened is held (read-2):
// until a clock at MID_HOLD_LOW_LEFT seconds or under, a buy phase at the new
// score, or MID_HOLD_MS after that buy phase ended (100 seconds of play and the
// 45 of a spike timer, so the round is over whatever happened in it). The
// first read must carry on that buy phase's end to within MID_HOLD_CARRY_S.
const MID_HOLD_LOW_LEFT = 10;
const MID_HOLD_MS = 145000;
const MID_HOLD_CARRY_S = 10;

// A dead read whose clock fell this many seconds more than the time since the
// last live read, within CLOCK_JUMP_WITHIN_MS of it, is the round end
// countdown, not the round (read-6, the Fracture round 1 false death).
const CLOCK_JUMP_S = 20;
const CLOCK_JUMP_WITHIN_MS = 10000;
const COUNTDOWN_MS = 15000;

// How long a score step can still be taken back as a misread: a round and a
// buy phase. Past it, a buy phase has confirmed the step or the match moved on.
const STEP_ROLLBACK_MS = 3 * 60 * 1000;

// How long, and on how many reads, the next match's low score must be read
// before a match the watch never ended is closed for it (updateMatchContext, A
// NEW MATCH NEEDS TIME). A new match's first buy phase is 45 seconds at 0 to 0;
// a misread one is a moment, read again on the frames after it. And all of it
// within NEW_MATCH_WITHIN_MS of the wait's first read, or the wait starts again.
const NEW_MATCH_MS = 10000;
const NEW_MATCH_READS = 3;
const NEW_MATCH_WITHIN_MS = 30000;

// A pistol round's money and buy timer, the two printed facts that tell a
// swiftplay round 5 from a standard one. A normal buy phase is 30 seconds, so
// 32 leaves a misread digit some room.
const PISTOL_CREDITS = 800;
const PISTOL_BUY_LEFT = 32;
// Buy phase side reads in a row that make a side swap at round 5 believable.
const SWAP_READS = 4;

// How long the engine stops sending frames after the AI reports it is out of
// credits. Long enough that an outage costs almost nothing, short enough that
// topping up resumes coaching on its own without a restart.
const AI_CREDITS_BACKOFF_MS = 3 * 60 * 1000;
// With no games left, how often one read asks whether there are again (8.7).
const CAP_PROBE_MS = 5 * 60 * 1000;

// How long sending stops after the server's read limiter answers 429. The
// limiter counts reads a minute per licence, and the cadence steps down once
// as well, so what resumes asks less of it.
const RATE_LIMIT_PAUSE_MS = 10000;

// How many captures one line of the capture log sums up: a minute at a read a
// second, enough for a p90 that means something.
const CAPTURE_LOG_EVERY = 60;

// How long a pre-round team plan stays trustworthy once the round is live. A
// round is 1:40, so a plan from the buy phase describes the opening push; past
// this the team has usually rotated and the plan misleads more than it helps.
const TEAM_PLAN_TTL_MS = 45000;

// Evidence that the player is genuinely dead and spectating, as reported in the
// model's aliveTell. Any one of these is direct proof, so the death registers
// from a single frame instead of waiting ~12s for a second one to agree. The
// death screen's own words came last: every real death of the player's Sunset
// swiftplay read "KILLED BY <agent> and COMBAT REPORT" first, and this matched
// none of them. "spectat" is also the spectator counter's word, which the
// proof weighs apart (spectate-tells.js, countsSpectators). Both lists are
// read through spectate.affirms (8.4.3): a death word its own clause negates,
// "SWITCH PLAYER not shown", "no SWITCH PLAYER", proves nothing, and is no
// death screen either.
const DEAD_TELL = /spectat|kill ?cam|death ?recap|observer|you died|respawn|teammate'?s? (?:name|loadout)|no hp|grey(?:ed)?[- ]?out|killed by|combat report|switch player/i;
// What only the death screen prints. A death registered without any of it is
// on a weak tell, and the read after it can withdraw it (judgeTrial).
const DEATH_SCREEN = /killed by|combat report|switch player|kill ?cam|death ?recap/i;
// How soon after the death the read that judges it must have been taken. The
// slowest cadence is a read every five seconds, and a buy phase is thirty, so
// a read later than this is a pause or an outage, and may be another round.
const TRIAL_MS = 15000;
// A read the model itself was not sure about never counts as proof.
const UNSURE_TELL = /unreadable|kept previous|unclear|not sure|cannot tell|can.?t tell|assum/i;

// THE LOOK AT THE AGENT (lookForAgent). Two answers on two frames at least this
// far apart lock it; at most this many calls a round and a match.
const AGENT_PAIR_GAP_MS = 3000;
const AGENT_LOOKS_PER_ROUND = 3;
// THE LOOK IS OFF (8.4.4): no call a match, so nothing is sent and nothing
// locks, and the agent waits for Riot's record. The route's reader
// (qwen/qwen3.7-flash, its live prompt), sent the bar alone, locked Neon on the
// player's Fracture Jett and Killjoy on the Pearl Raze in the app's own
// sequence, and named Raze on none of the Pearl's 24 frames. Eight, as it
// was, once a reader pinned for the route passes the same bench.
const AGENT_LOOKS_PER_MATCH = 0;
// A buy timer with less left than this can be the round end countdown, which
// ran from 0:07 to 0:00 on the player's Fracture swiftplay.
const AGENT_BUY_MIN_LEFT = 8;
// How far the end a buy frame's own timer gives may be from the ledger's.
const AGENT_BUY_END_MS = 3000;
// The fallback (ownHudFrame): from this round, when no buy phase frame has
// shown the HUD, a live round's first 20 seconds, never this soon after a death.
const AGENT_LIVE_FROM_ROUND = 4;
const AGENT_LIVE_MIN_LEFT = 80;
const AGENT_LIVE_AFTER_DEATH_MS = 30000;
// And only in a round read as it began (seesRoundBegin): a live round's first
// seven seconds on its clock, or a buy phase read no more than this long
// before its barriers dropped.
const AGENT_ROUND_START_LEFT = 93;
const AGENT_START_SLACK_MS = 10000;

// Which maps contain a given printed location label. Built from the game's own
// callout data, so it stays correct as maps are added or renamed.
const MAP_LABEL_INDEX = (() => {
  try {
    const geo = require('../../shared/valorant-data.generated.json').mapGeometry || {};
    const idx = {};
    for (const [map, g] of Object.entries(geo)) {
      const names = new Set();
      for (const c of g.callouts) {
        names.add(c.n.toLowerCase());
        if (c.a) names.add(String(c.a).toLowerCase());
      }
      idx[map] = names;
    }
    return idx;
  } catch (e) {
    console.log('[engine] map label index unavailable:', e.message);
    return {};
  }
})();

/** The printed labels seen so far as a line of the log may say them (log-words.js). */
const labelWords = (labels) => (labels || []).map(placeWord).join(', ');

/**
 * A printed label as the index stores it.
 *
 * The model sometimes qualifies what the game prints, "B Site (Attacker Side)"
 * for "B Site". The qualifier is commentary, not part of the name, and keeping
 * it turns a perfectly good label into an unknown one.
 */
function normaliseLabel(l) {
  return String(l || '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Narrow the map by intersecting every printed label seen so far.
 *
 * ONE UNKNOWN LABEL USED TO DISABLE THIS FOR THE ENTIRE SESSION. The test was
 * that EVERY label seen so far belongs to the candidate map, so a single name
 * the index did not carry ("Fountain", which is a real Bind callout the game
 * data does not list) emptied the candidate set and it never refilled. No error,
 * no log line: the map lock, and the callout gate that depends on it, simply
 * stopped existing, which is the failure this guard was written to prevent.
 *
 * It survived a long time because it needs a model that phrases labels slightly
 * differently to trigger it. Across three sessions on the previous model there
 * was not one unrecognised label; the first session on a new one produced two in
 * the first four frames and the map never locked again.
 *
 * A label no map has ever printed cannot tell two maps apart, so it is now
 * ignored rather than allowed to poison the set. The strictness that matters is
 * kept exactly as it was: every label that IS recognised must still agree on one
 * map, so a real callout from the wrong map still blocks the lock.
 */
function mapsWithLabel(l) {
  const hits = [];
  for (const [map, names] of Object.entries(MAP_LABEL_INDEX)) {
    // The game prints "B Fountain"; a model reasonably writes "Fountain". Accept
    // the bare name when the site letter is the only thing missing, otherwise a
    // map-exclusive callout is thrown away as unrecognised.
    if (names.has(l) || names.has(`a ${l}`) || names.has(`b ${l}`) || names.has(`c ${l}`)) hits.push(map);
  }
  return hits;
}

/**
 * Narrow the map by intersecting the printed labels seen so far, then, if that
 * is inconclusive, by weighing them.
 *
 * NOT ALL LABELS ARE WORTH THE SAME, and treating them as equal is what broke
 * this. "B Long" exists on exactly one map, so seeing it IS the answer. "A Site"
 * exists on all thirteen and carries no information whatsoever. Under a plain
 * intersection a single wrong generic label ("B Main", real, on nine maps, not
 * one of them Bind) silently vetoes a label that identified the map outright,
 * and the lock never engages for the rest of the session.
 *
 * So a label now counts for 1/(number of maps that have it): exclusive callouts
 * dominate, generic ones barely register, and one misread cannot cancel real
 * evidence. Locking still demands a lot, because a WRONG lock is worse than
 * none: the model can no longer correct it, and the callout gate starts
 * rejecting valid callouts. It needs a full exclusive-label's worth of evidence
 * and to beat the runner up by double.
 */
const LABEL_EVIDENCE_MIN = 1.0;    // one map-exclusive label, or several near-exclusive ones
const LABEL_EVIDENCE_EDGE = 2;     // and it must be twice the next best map
// ...AND enough labels to be worth weighing at all. Weighing exists to stop one
// bad label vetoing good ones, which only makes sense once there are good ones
// to protect. On two or three labels a single wrong-but-real callout can carry
// the vote outright, and a real 3-frame sample did exactly that, locking Haven
// on a Bind session. Below this the strict path still locks whenever the labels
// genuinely agree, so clean evidence is never held back; only the contested case
// has to wait, which is the case that needs the evidence.
const LABEL_VOTE_MIN = 4;

function mapFromLabels(labels) {
  const seen = [...new Set((labels || []).map(normaliseLabel).filter(Boolean))];
  if (!seen.length) return null;
  const known = seen.map((l) => [l, mapsWithLabel(l)]).filter(([, m]) => m.length);
  if (!known.length) return { map: null, confident: false, candidates: [] };

  const title = (n) => n.charAt(0).toUpperCase() + n.slice(1);

  // Clean agreement: every recognised label fits one map and only one. This is
  // the original rule and it still decides the common case.
  const candidates = Object.keys(MAP_LABEL_INDEX)
    .filter((map) => known.every(([, maps]) => maps.includes(map)));
  if (candidates.length === 1) {
    return { map: title(candidates[0]), confident: true, candidates };
  }

  // Contradictory labels. Weigh them by how much each one actually narrows the
  // map rather than letting the weakest veto the strongest, but only once there
  // is enough of them that the weighing means something.
  if (known.length < LABEL_VOTE_MIN) return { map: null, confident: false, candidates };
  const score = new Map();
  for (const [, maps] of known) {
    const w = 1 / maps.length;
    for (const m of maps) score.set(m, (score.get(m) || 0) + w);
  }
  const ranked = [...score.entries()].sort((a, b) => b[1] - a[1]);
  const [best, bestScore] = ranked[0] || [null, 0];
  const runnerUp = ranked[1] ? ranked[1][1] : 0;
  if (best && bestScore >= LABEL_EVIDENCE_MIN && bestScore >= runnerUp * LABEL_EVIDENCE_EDGE) {
    return { map: title(best), confident: true, candidates: [best] };
  }
  return { map: null, confident: false, candidates };
}

module.exports = CoachingEngine;
// Exposed for tests: the map fingerprint is the guard the review leans on.
module.exports.__test = { mapFromLabels };
