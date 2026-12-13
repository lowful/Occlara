'use strict';

const { app, globalShortcut, screen, protocol, dialog, safeStorage, shell, clipboard, session, Menu } = require('electron');
const path = require('path');
const fs   = require('fs');

// ── App identity and the profile folder ─────────────────────────────
// The product is called Occlara. Two things underneath it deliberately still
// say ghostcoach, and they are NOT cosmetic leftovers: appId is what Windows
// and electron-updater match an install on, and the releases repo URL is
// compiled into every client already in the field. Moving either orphans
// every existing user. A brand is what users see; an identity is what the
// software IS.
//
// The profile folder is not in that category, because it can be moved WITH the
// data inside it. It used to be pinned to '%APPDATA%\GhostCoach 2.0' precisely
// because renaming it without moving the contents would point a renamed build
// at an empty directory, and to a player that looks exactly like the app wiped
// their account: no licence, no history, no settings.
app.setName('Occlara');

const LEGACY_USER_DATA = path.join(app.getPath('appData'), 'GhostCoach 2.0');
const USER_DATA        = path.join(app.getPath('appData'), 'Occlara');

// Extracted so it can be tested against real temp directories rather than
// trusted: this is the one piece of startup that can lose a player's licence.
const profileMigration = require('./services/profile-migration');

// OCCLARA_DEV_USERDATA is a dev-only escape hatch: it runs this build against a
// throwaway profile, so a smoke test can boot alongside an installed copy
// without touching its config, license, or session history. Only a build run
// from the repo takes it, as every other dev switch (RECORDER_DEV): an
// installed build pointed at another profile by a leftover variable looks to
// the player like a wiped licence and library (test:webguard).
app.setPath('userData', (!app.isPackaged && process.env.OCCLARA_DEV_USERDATA) || profileMigration.migrate(LEGACY_USER_DATA, USER_DATA, console));

// Every page the app makes is held to our own files: no navigation or
// redirect elsewhere, no window opened by a page (windows/web-guard.js).
const webGuard = require('./windows/web-guard');
app.on('web-contents-created', (_e, contents) => webGuard.guard(contents, { log: (m) => console.log(m) }));

const logger   = require('./logger');
const store    = require('./services/store');
const advancedCoaching = require('./services/advanced-coaching');
const capture  = require('./services/capture');
const { Recorder, valorantInMatch, valorantKeepSince } = require('./services/recorder');
const recorderWindow = require('./windows/recorder-window');
const CoachingEngine = require('./services/coaching-engine');
const { cropAgentBar } = require('./services/agent-crop');
const { scoreAfter, verifyCoachedMatch, pickCoachedMatch, linkEarly, mayGoOn, linkRetries, linkAgentOf, sameName, RIOT_ROUNDS_RETRY_MS } = require('./services/match-link');
const { normalize: normalizeLang } = require('../shared/i18n');
const registry = require('./windows/registry');
// THE ONE WINDOW (8.1): the shell and every page beside it, replacing the
// panel and the review, library, Settings, Stats and Ask Coach windows.
const mainWindow       = require('./windows/main-window');
const weeklyWindow     = require('./windows/weekly-window');
const learnWindow      = require('./windows/learn-window');
const { LolRecorder }  = require('./services/lol-recorder');
const aiLogWindow      = require('./windows/ailog-window');
const dockWindow       = require('./windows/dock-window');
const activationWindow = require('./windows/activation-window');
const onboardingWindow = require('./windows/onboarding-window');
const splashWindow     = require('./windows/splash-window');
const api              = require('./services/api-client');
const importVideo      = require('./services/import-video');
const aiLogStore       = require('./services/ai-log-store');
const aiLogTimeline    = require('./services/ai-log-timeline');
// The live rating (the owner's second exception, docs/claude/screen-silence.md):
// the kill feed read off the recorder's own frames, the rating kept in main, the
// stream widget's loopback server.
const { createLiveRatingService, wantFeed } = require('./services/live-rating-service');
const liveRatingAsk = require('./services/live-rating-ask');
const { createRatingStream, newToken: newWidgetToken } = require('./services/rating-stream');
const ratingWidgetPage = require('./services/rating-widget-page');
const killfeed         = require('../shared/killfeed');
const retiredGames     = require('./services/retired-games');
const { reconcile: reconcileDeaths, summarise: summariseDeaths, makeCheckCache } = require('./services/death-reconcile');
const tray     = require('./tray');
const hotkeys  = require('./hotkeys');
const registerIpc = require('./ipc/register-ipc');
const licenseService = require('./services/license-service');
const agentData = require('./services/agent-data');
const { API, CAPTURE } = require('../shared/config');
const gameRegistry = require('../shared/games');
const { assembleReport, readableRows, weekKey, rankIndex, trendDirection } = require('./services/weekly-report');
const updater  = require('./updater');
const C = require('../shared/channels');
const { ReviewStore, newId, MAX_REVIEWS, ID_RE: REVIEW_ID_RE } = require('./services/review-store');
const storageUsage = require('./services/storage-usage');
const { createHistoryGate, pageOf: shellPageOf } = require('../shared/shell-nav');
const grader      = require('../shared/grade');
const insightsOf  = require('../shared/insights');
const patternsOf  = require('../shared/patterns');
const progressOf  = require('../shared/progress');
const breakdownOf = require('../shared/breakdown');
const momentsOf   = require('../shared/moments');
// What Home draws of a review's clips, by the rule its preload draws it by (getReview).
const homeFix     = require('../shared/home-model');
// Ask Coach's chat IDs and round links (Nov 2026).
const chatLinks   = require('../shared/chat-links');
const { Backfill, claimOf } = require('./services/backfill');
const { RankHistory } = require('./services/rank-history');
const rankBandOf = require('../shared/rank-band');
const riotRank = require('../shared/riot-rank');
const { rrForRows, pointForMatch, rrWaitingFor } = require('../shared/home-model');
const deathFrames = require('../shared/death-frames');
const deathFlags = require('../shared/death-flags');
const flagKeys = require('../shared/flag-key');
const { createDeathExplain } = require('./services/death-explain');
// THE NARRATIVE OWED (9.4.1): asked again with the same body (narrative-owed.js).
const { failureOf, retryInOf, SCREEN_RETRY, SCREEN_RETRY_MS, OWED_LAUNCH_MS, OWED_CREDITS_GAP_MS } = require('../shared/narrative-owed');
const { createNarrativeRetry } = require('./services/narrative-retry');
const clips = require('../shared/clips');
const clipScheme = require('./services/clip-scheme');
const reviewClips = require('./services/review-clips');
const lookStills = require('./services/look-stills');
const reviewWork = require('../shared/review-work');
const quitAsk = require('../shared/quit-ask');
const usage = require('../shared/usage');
const { createAccountService } = require('./services/account-service');

// ── The account (8.7) ────────────────────────────────────────────────────────
// account-service.js says what it does: the browser sign in, the session it
// leaves, the headers every request sends (`authed`), and the account's games.
// A stored licence key is still sent when nobody is signed in, so an 8.6
// install keeps working on the key it holds (`licenseKey` in the store).
const account = createAccountService({
  store,
  api,
  safeStorage,
  openExternal: (url) => shell.openExternal(url),
  deviceId: () => licenseService.computeDeviceId(),
  deviceName: () => require('os').hostname() || 'Unknown Device',
  // Free games are one per player (8.8): Windows' MachineGuid, hashed, at sign in.
  machineId: () => require('./services/machine-id').machineId(),
  log: (...a) => console.log(...a),
});
/** The auth every request to the server sends (api-client.js authHeaders). */
const authed = () => account.auth();
// HELP IMPROVE THE COACH (docs/claude/improve-coach.md): the switch marks
// every review request of the account it was turned on for (read when it is
// sent), and turning it off asks the server to forget, again at each launch,
// sign in and account state until it is done for that account. The account
// is known only by a session's /me, as a hash of its email (accountOf),
// never of its key, which a purchase moves.
const { createImproveCoach, accountOf } = require('./services/improve-coach');
const improveCoach = createImproveCoach({ store, post: (p, b) => api.post(p, b, authed, 15000),
  who: () => (account.signedIn() ? accountOf(account.cached()) : null),
  log: (...a) => console.log(...a) });
api.setReviewHeaders(() => improveCoach.headers());
account.onChange(() => { improveCoach.retry().catch(() => {}); });

// THE YEAR RECORD (docs/claude/wrapped.md): one compact row per reviewed match,
// never trimmed, written on every save of a review and taken back only by a
// removal on purpose. Each row is given the rank tier the history main keeps
// on disk knows for its Riot match, when it knows one (rank-history.js keeps
// no name: numbers, tiers and match ids).
const { YearRecord } = require('./services/year-record');
const yearRecord = new YearRecord(path.join(app.getPath('userData'), 'wrapped'), { log: (...a) => console.log(...a) });
let rankPointsCache = { at: -1, points: null };
function rankPointFor(matchId) {
  if (typeof matchId !== 'string' || !matchId) return null;
  const file = path.join(app.getPath('userData'), 'rank-history.json');
  let mtime = 0;
  try { mtime = fs.statSync(file).mtimeMs; } catch { return null; }
  if (rankPointsCache.at !== mtime) {
    let points = [];
    try { const rec = JSON.parse(fs.readFileSync(file, 'utf8')); points = rec && rec.data && Array.isArray(rec.data.points) ? rec.data.points : []; } catch { points = []; }
    rankPointsCache = { at: mtime, points };
  }
  return rankPointsCache.points.find((p) => p && p.matchId === matchId) || null;
}

// Every post-match review, for every game. See services/review-store.js.
const reviewStore = new ReviewStore(path.join(app.getPath('userData'), 'reviews'), {
  year: yearRecord,
  yearExtra: (_id, review) => ({ rank: rankPointFor(review && review.matchId) }),
});

// THE CLIPS OF A REVIEW'S MOMENTS (8.3) play in its page's <video> through
// occlara-clip://, served by main alone (services/clip-scheme.js says why, and
// what it refuses). Privileged here, before the app is ready, as Chromium
// requires: without it the scheme is opaque and a <video> cannot stream from
// it. It is handled once the app is ready (below, beside the sweep).
try {
  protocol.registerSchemesAsPrivileged([clipScheme.PRIVILEGED]);
} catch (e) {
  console.warn('[clips] the clip scheme could not be registered:', e.message);
}
// The breakdown reads every saved review of a game, so it is kept until the
// next save or removal rather than read from disk on every repaint.
const breakdownCache = new Map();

// ── Session state ────────────────────────────────────────────────────────────
const state = {
  isCoaching: false,
  isPaused:   false,
  status:     'idle',   // idle | coaching | paused | stopped
  // No agent here (8.4.4): the engine reads it off the player's own HUD and
  // keeps it with the match, and nothing of it is pushed to a window.
  notice:     null,     // the window's one notice line, never about the match
  cadence:    null,     // the current gap between reads, in ms
  lastGrade:  null,     // { score, letter, game } of the latest reviewed match
  licenseActive: true,  // false once the subscription ends (locks coaching)
  licenseReason: '',    // why it ended (expired | cancelled | payment_failed | ...)
};

let mainLaunched = false;
let surfacesUp   = false;   // main window/tray built; gated behind onboarding on first run
let sealTimer    = null;    // the one second check that seals the main window mid match
let sealHeld     = false;   // recording stopped mid match: sealed until the player opens a page or records again
let heldWords    = null;    // what the held screen says: null, its review is in Matches, or 'unkept', it has none (sealWords)
let appQuitting  = false;
app.on('before-quit', () => { appQuitting = true; });

// ── The match recorded on this PC (8.3) ──────────────────────────────────────
// services/recorder.js says what it does and why; this is only what it is
// wired to. It records Valorant's sessions and League's, whose reviews have
// deaths to clip (clipLooks, clipLolDeaths).
//
// THE DEV SWITCHES WORK UNPACKAGED ONLY, so no installed build can be talked
// into recording a canvas instead of the screen, or into giving up early:
//   OCCLARA_FAKE_CAPTURE=1      record a generated canvas, and make every GDI
//                               frame a flat grey one: nothing touches the screen
//                               (=black draws the canvas black, =busy draws
//                               blocks that move every frame, a picture the
//                               encoder spends its whole budget on)
//   OCCLARA_DEV_FAKE_FPS        how many frames a second the canvas is drawn
//                               at (30 unless set; a capture asked for 45
//                               delivers up to 45)
//   OCCLARA_DEV_RECORDER_ASK_FPS the frame rate the capture is asked for, at
//                               every size, a whole number from 15 to 120
//                               (45 at 720p and 1080p, 30 at 480p unless set;
//                               recorder.js ratesFor), to try another in a game
//   OCCLARA_DEV_RECORDER_MIN_FPS, OCCLARA_DEV_RECORDER_BUSY_MS
//                               the busy rule's frame floor and how long it holds
//   OCCLARA_DEV_RECORDER_PAGE_MS a page's length
const RECORDER_DEV = !app.isPackaged;
const devNumber = (name) => {
  const n = Number(RECORDER_DEV ? process.env[name] : NaN);
  return Number.isFinite(n) && n > 0 ? n : undefined;
};
// Read at each recording's start, so one check can draw black for a session.
const fakeCapture = () => {
  const v = RECORDER_DEV ? process.env.OCCLARA_FAKE_CAPTURE : '';
  return v ? (v === 'black' || v === 'busy' ? v : 'canvas') : null;
};
if (fakeCapture()) capture.setFake(true);
// A match the watch ended can resume within five minutes (match-end.js
// RESUME), and its recording is held until then too, or a resumed match would
// lose what was played after the false end.
const RECORDING_RESUME_MS = 5 * 60 * 1000;
const recorder = new Recorder({
  root: path.join(app.getPath('userData'), 'recording'),
  prefs: store,
  page: () => recorderWindow.open(),
  source: () => recorderWindow.primarySource(),
  gdi: () => capture.captureGdi('standard'),
  capture,
  metrics: recorderWindow.createMetrics(),
  // A Valorant match or a League game in progress: what the PC is judged in.
  // Not matchInProgress() alone for Valorant, the seal's cautious test, which
  // holds through the menus after a match left before round 3 and through a
  // session whose reads all fail (recorder.js valorantInMatch says why). Nor
  // for League (9.2.3): the seal holds for a game the player is not found in
  // too (lol-recorder.js present), a loading screen among them, whose CPU is
  // not the game's, and of which nothing is kept.
  inMatch: () => {
    if (engine instanceof CoachingEngine) return valorantInMatch(engine, matchInProgress());
    return engine instanceof LolRecorder && !!state.isCoaching && engine.live;
  },
  // The match in progress is kept from its start: its hold is only placed once
  // it ends (onValorantMatchEnded, clipLolDeaths). A Valorant one once a read
  // has landed, and ninety minutes back at most (valorantKeepSince).
  keepSince: () => {
    if (engine instanceof CoachingEngine) return valorantKeepSince(engine, matchInProgress(), Date.now());
    if (engine instanceof LolRecorder && engine.live) return engine.liveSince;
    return null;
  },
  // The read's frame, the capture profile in use, which the recording covers.
  // League's screen is never read, so its recording covers the standard frame
  // whatever Performance says (null: recorder.js READ_SIZE), as Settings says.
  readSize: () => {
    if (engine instanceof LolRecorder) return null;
    const p = CAPTURE.profiles[store.get('captureQuality') === 'performance' ? 'performance' : 'standard'];
    return { width: p.targetW, height: p.targetH };
  },
  cadence: () => state.cadence || 1000,
  // League's screen is not read: its review is built from the game's own record.
  still: () => (engine instanceof LolRecorder ? "The review is still built from the game's own record." : null),
  limits: () => ({ minFps: devNumber('OCCLARA_DEV_RECORDER_MIN_FPS'), sustainMs: devNumber('OCCLARA_DEV_RECORDER_BUSY_MS') }),
  pageMs: () => devNumber('OCCLARA_DEV_RECORDER_PAGE_MS'),
  fake: fakeCapture,
  fakeFps: () => devNumber('OCCLARA_DEV_FAKE_FPS'),
  askFps: () => devNumber('OCCLARA_DEV_RECORDER_ASK_FPS'),
  // The app's own version, as api-client.js reads it: run any way but as the
  // app (a check), app.getVersion() is Electron's.
  version: (() => { try { return require('../../package.json').version; } catch { return app.getVersion(); } })(),
  log: (...a) => console.log(...a),
});
// Its only voice: the window's notice line, about capture, never the match.
recorder.on('notice', (n) => {
  if (!n) return;
  if (n.text) pushNotice(n.text, n.kind);
  else if (state.notice && state.notice.kind === n.kind) pushNotice(null);
});
// Out of the recording while one is made: the AI log (the main window is out
// of it while sealed, main-window.js, and the corner mark always is). And
// Settings' status line follows it, from the state.
recorder.on('running', (on) => {
  aiLogWindow.setProtected(on);
  registry.broadcast(C.PUSH_STATE, buildState());
});
// Auto turned itself off: Settings says so, from the state.
recorder.on('prefs', () => registry.broadcast(C.PUSH_STATE, buildState()));
// The recording's frame rate moved past its rounding (Settings' "about 30
// fps"), or this session stopped recording and Settings gives the reason.
recorder.on('view', () => registry.broadcast(C.PUSH_STATE, buildState()));
// WINDOWS ENDING ITS SESSION (a shutdown, a restart, a logoff) emits no
// before-quit, and Occlara sits in the tray with no login item, so the
// recording stayed on disk until the player opened the app again by hand.
// The main window hears it ('session-end') and the recording ends at once,
// deleted before the handler returns, since Windows can end the process next.
//
// AND THE MATCH BEING RECORDED IS KEPT FIRST (9.2.3), as a quit keeps it
// (cleanupAndQuit, the close question's "rounds recorded so far are kept in
// Matches", quit-ask.js): a forced restart for an update mid match lost every round read,
// since nothing stopped the engine and match-ended never came. engine.stop()
// saves the part at once (match-ended, saveReview's fsynced write), the AI
// log's index is written whole, a delete the store could not write down yet
// (flushDeleted) gets its last try, since the quit's own (before-quit) never
// comes, and only then is the recording deleted. Each in its own try:
// deleting the recording is this hook's first job.
mainWindow.onSessionEnd(() => {
  try { if (engine) { engine.stop(); engine = null; } } catch (e) { console.warn('[main] engine stop at session end:', e.message); }
  try { flushAiLog(true); } catch (e) { console.warn('[ai-log] write at session end:', e.message); }
  try { if (reviewStore.flushDeleted) reviewStore.flushDeleted(); } catch (e) { console.warn('[reviews] the deleted matches at session end:', e.message); }
  recorder.shutdown({ exiting: true });
});
// AND EVERY QUIT, not the tray's alone: an update's "Restart to update" (updater.js
// quitAndInstall) quits without cleanupAndQuit, so its session ended with no
// counts, Settings kept the session before's reason, and the recording waited
// for the next launch's sweep. before-quit comes first in every quit; after
// cleanupAndQuit's own shutdown it finds nothing to end.
app.on('before-quit', () => {
  try { recorder.shutdown({ exiting: true }); } catch (e) { console.warn('[recorder] shutdown at quit:', e.message); }
  // A delete this session that deleted.json could not take yet (held by a
  // scanner, a full disk: review-store.js writeTombs) gets one more try as
  // the app goes, so the next launch still knows the match was deleted.
  try { reviewStore.flushDeleted(); } catch (e) { console.warn('[reviews] the deleted matches at quit:', e.message); }
});
// COUNTS FOR THE DEVELOPER, one block a session (recorder.js reportBlock): how
// PCs cope, never what was on them. Never in the way of anything: it waits
// for nothing, and a block is posted once, and once more at the next launch
// only if that post was not taken, never in a loop.
//
// KEPT BEFORE IT IS SENT. A session ended by Quit, a logout or Windows ending
// its session ends in recorder.shutdown() with app.quit() straight after, and
// the post raced the exit: those sessions, the usual way a tray app ends, were
// missing from the counts the recorder's thresholds are tuned from. So the
// newest block is kept (recordingReportPending, one at most) until the server
// takes it, and the next launch sends the one a quit left (sendPendingReport).
//
// AND AS THE APP GOES, ONLY KEPT. A block handed out as the process ends (a
// quit, Windows ending its session: shutdown's `exiting`; not a logout, after
// which the app goes on) is not posted then: raced with the exit, the post
// can reach the server and lose its answer, and the next launch sent the
// same session again, counted twice. The next launch posts it, once.
let reportSeq = 0;
recorder.on('report', (block, how) => {
  if (!block) return;
  const kept = { at: Date.now(), n: ++reportSeq, block };
  store.set('recordingReportPending', kept);
  if (!(how && how.exiting)) sendReport(kept);
});

/** One kept block to the server; taken, it is let go, unless a newer one has replaced it. */
function sendReport(kept) {
  if (!account.hasAuth() || !kept || !kept.block) return;
  api.post('/api/coach/session-report', kept.block, authed, 8000).then((r) => {
    const now = store.get('recordingReportPending');
    if (r && r.ok && now && now.at === kept.at && now.n === kept.n) store.set('recordingReportPending', null);
  }).catch(() => {});
}

let pendingReportSent = false;
/** At launch, once the licence key is known: the block a quit left, sent once. */
function sendPendingReport() {
  if (pendingReportSent || !account.hasAuth()) return;
  const kept = store.get('recordingReportPending');
  if (!kept || typeof kept !== 'object' || !kept.block) return;
  pendingReportSent = true;
  sendReport(kept);
}

function liveSwitches() {
  const all = store.store || {};
  return { liveMap: all.liveMap !== false, liveAgent: all.liveAgent !== false, liveScore: all.liveScore !== false, liveRound: all.liveRound !== false,
    // The live rating and its stream widget: OFF unless the player turned them on.
    liveRating: all.liveRating === true, liveRatingStream: all.liveRating === true && all.liveRatingStream === true,
    // On, but recording off or at 480p: the kill feed is read only off the
    // recorder's frames at 720p or 1080p (liveRatingSupported), so no rating
    // can come, and the Recording screen says why (9.1) as Settings does.
    liveRatingNeeds: all.liveRating === true && (all.recordingMode === 'off' || String(all.recordingRes) === '480') };
}
// Found answered once, and not asked of the config again this session: an answer is for good.
let liveRatingAnswered = false;
/**
 * THE LIVE RATING'S ONE QUESTION ON HOME (the owner, 28 Nov 2026,
 * services/live-rating-ask.js): asked of a player who finished onboarding
 * before the question was in it, once, at a calm moment between matches.
 * Never while a session records (between matches included), never while the
 * window is sealed or a seal is held, never while a review is still being
 * built or an import read, and only in Valorant. Answered (onboarding, Home,
 * Settings, or the rating already on), never again.
 */
function liveRatingAskOpen() {
  try {
    // ANSWERED, A SESSION RECORDING, A SEAL, A REVIEW BEING BUILT OR AN IMPORT
    // READ: never asked, and the config file not read for it (9.2.3). The
    // seal's tick asks this every second for the life of the app, and each
    // store.get below reads and parses the whole file: three or four a second,
    // every match included, and for most players every second between them,
    // the question long answered.
    if (liveRatingAnswered) return false;
    if (state.isCoaching || windowSealed() || reviewBeingBuilt() || (!!importerOne && importerOne.running())) return false;
    liveRatingAnswered = liveRatingAsk.asked(store);
    if (liveRatingAnswered) return false;
    return liveRatingAsk.askNow({
      onboarded: !!store.get('onboardingCompleted'),
      asked: liveRatingAnswered,
      game: gameRegistry.get(store.get('game')).id,
      recording: !!state.isCoaching,
      sealed: windowSealed(),
      building: reviewBeingBuilt(),
      importing: !!importerOne && importerOne.running(),
    });
  } catch { return false; }
}
// Home hears when the question opens or closes (a review finished, Stop
// pressed, an answer from Settings), on the seal's one second tick: the
// state is sent again only on a change.
let liveRatingAskSent = null;
function followLiveRatingAsk() {
  const open = liveRatingAskOpen();
  if (open === liveRatingAskSent) return;
  const first = liveRatingAskSent === null;
  liveRatingAskSent = open;
  if (!first) registry.broadcast(C.PUSH_STATE, buildState());
}
function buildState() {
  return {
    isCoaching: state.isCoaching,
    isPaused:   state.isPaused,
    status:     state.status,
    // Was hardcoded to 'Valorant', which made this field a lie the moment a
    // second game existed. Nothing was reading it, so the bug was invisible;
    // gameId is what the panel gates its Learn entry on, so it has to be true.
    game:       gameRegistry.get(store.get('game')).label,
    gameId:     gameRegistry.get(store.get('game')).id,
    // The window's notice line: a licence ending, capture blocked, the
    // server unreachable. Nothing the coach thinks about the match, ever.
    notice:     state.notice,
    // How often the game is being read right now, and how it was chosen.
    cadence:    state.cadence,
    captureSpeed: store.get('captureSpeed') || 'auto',
    lastGrade:  state.lastGrade,
    // No agent and no mains to pick from (8.4.4): nothing asks the player for
    // one, and the agent of a match in progress is the engine's alone.
    licenseActive: state.licenseActive,
    licenseReason: state.licenseReason,
    riotId:          (store.get('riotId') || '').trim(),
    sounds:          store.get('sounds'),
    licensePlan:     store.get('licensePlan'),
    licenseStatus:   store.get('licenseStatus'),
    licenseExpiry:   store.get('licenseExpiry'),
    // The match recorder's setting, why Auto is off if it turned itself off,
    // and whether a recording is being made: Settings paints from it. About
    // the capture only, never the match.
    recording:       recorder.view(),
    // The Recording screen's four switches (8.10.3): Settings and the shell
    // repaint from here, so a change in one shows in the other at once.
    live:            liveSwitches(),
    // Whether Home asks the live rating's one question now (liveRatingAskOpen):
    // a fact of the player's settings and of the app's moment, never of a match.
    liveRatingAsk:   liveRatingAskOpen(),
    // The stream widget's address while it is served (both switches on), for
    // Settings to show and copy. An address, never anything of the rating.
    ratingWidget:    widgetState(),
  };
}

// The minimize hint is gone with the panel (8.1). It existed because an
// always-on-top panel left on screen could swallow a click mid aim; the main
// window sits behind the game like any other app, so there is nothing to tuck
// away.

/**
 * Is a Valorant match being played right now, as opposed to the session merely
 * running? Between matches the session is still on, the watch has ended the
 * last match, and nothing is being coached, so the review may be opened.
 */
function matchInProgress() {
  if (!state.isCoaching || !engine) return false;
  // League records from the game client's own API, live while a game is on,
  // and a game the player is not found in (activePlayer absent, or naming
  // them in a form the rows do not have) is sealed as one all the same,
  // nothing of it recorded (lol-recorder.js present, 9.2.3): the seal fails
  // closed. A spectated game or a replay is neither.
  if (engine instanceof LolRecorder) return !!(engine.live || engine.present);
  if (!engine.endWatch) return false;
  if (engine.endWatch.ended) return false;
  // Before the first round of the session, a menu is just a menu.
  return engine.ledger.size() > 0 || !engine.inLobby;
}

/**
 * The session log is closed to every viewer while its match is in progress.
 * The log shows what was read off the screen frame by frame, so an open log on
 * a second monitor would be a live feed of the match by another name.
 */
function liveLogSealed() {
  // Only the Valorant reader writes the log. A League game in progress has
  // nothing in it to seal, and sealing hid the finished Valorant session
  // behind it.
  return engine instanceof CoachingEngine && matchInProgress();
}

/*
 * THE LIVE STATUS (Progress v3). The owner chose to show, on the Recording
 * screen while a match is recorded, the four facts the player's own HUD
 * already shows: the map, their agent, the score and the round. It reverses
 * 8.0's "nothing reaches the screen" on purpose and stays as narrow as that
 * choice allows (docs/claude/screen-silence.md): nothing else of the reader's
 * context ever leaves main (no HP, positions, economy, the enemy, a read, a
 * tip or anything of a review), only a Valorant match the reader is under
 * way in, and each fact only while its Settings switch is on, decided here so
 * a fact switched off never reaches a window. The agent is the one the look
 * locked (agentConfirmed), the map the one the map lock holds, the score and
 * the round the guarded scoreboard's. The round tape is the score's history:
 * a round added to the team is a W, to the enemy an L, and a jump of more
 * than one (reads missed) is that many rounds of unknown order, drawn as
 * neither. Checked once a second and sent only when it changed.
 */
const LIVE_EVERY_MS = 1000;
let liveSent = 'null';
let liveNow = null;
let liveTape = [];
let liveLast = null;
function liveView(snapshot) {
  if (!state.isCoaching || !(engine instanceof CoachingEngine)) { liveTape = []; liveLast = null; return null; }
  // A match the end watch closed may resume (coaching-engine.js resumeMatch):
  // its tape is kept until a new match reads a lower score, so a false end
  // does not redraw every played round as unknown (8.10.3).
  // Waiting, too, until the reader has seen a game at all: a Valorant engine
  // counts as in a match from its start (the seal's caution, kept), and the
  // Recording view showed an empty 0 : 0 until its first read said menu.
  if (!matchInProgress() || !engineSawGame(engine)) return { state: 'waiting', startedAt: state.sessionStartedAt || null };
  const c = engine.matchContext || {};
  const team = Number.isInteger(c.teamScore) && c.teamScore >= 0 ? c.teamScore : 0;
  const enemy = Number.isInteger(c.enemyScore) && c.enemyScore >= 0 ? c.enemyScore : 0;
  // A new match, or a score read lower than before: the tape starts again.
  if (liveLast && (team < liveLast.team || enemy < liveLast.enemy)) liveTape = [];
  const before = liveLast || { team: 0, enemy: 0 };
  const dt = team - before.team, de = enemy - before.enemy;
  if (dt === 1 && de === 0) liveTape.push('W');
  else if (de === 1 && dt === 0) liveTape.push('L');
  else if (dt > 0 || de > 0) for (let i = 0; i < dt + de; i++) liveTape.push('?');
  liveLast = { team, enemy };
  // One read of the store a tick, not four: conf reads and parses the whole
  // file on every get, in the process that hosts the capturer (8.10.3);
  // pushLive hands over the one it read for the live rating too.
  const all = snapshot || store.store || {};
  const on = (k) => all[k] !== false;
  const out = { state: 'live', startedAt: state.sessionStartedAt || null,
    mode: c.gameMode === 'swiftplay' || c.gameMode === 'standard' ? c.gameMode : null };
  if (on('liveMap') && typeof c.map === 'string' && c.map) out.map = c.map;
  if (on('liveAgent') && c.agentConfirmed && typeof c.agent === 'string' && c.agent) out.agent = c.agent;
  if (on('liveScore')) { out.team = team; out.enemy = enemy; out.tape = liveTape.slice(-30); }
  if (on('liveRound') && Number.isInteger(c.roundNumber) && c.roundNumber > 0) out.round = c.roundNumber;
  // THE LIVE RATING (the owner's second exception, 2026-11-26): only with its
  // switch on, and only its own fields (live-rating-service.js field, pick).
  const rated = liveRating.field({ on: all.liveRating === true, inMatch: liveRatingSupported(), now: Date.now() });
  if (rated) out.rating = rated;
  return out;
}
function pushLive() {
  const all = store.store || {};
  // The rating's switch off: whatever was kept goes, and the widget stops.
  try { syncLiveRating(all); } catch (e) { console.log('[live-rating] sync error:', e.message); }
  let view = null;
  try { view = liveView(all); } catch (e) { view = null; }
  const text = JSON.stringify(view);
  if (text === liveSent) return;
  liveSent = text;
  liveNow = view;
  // The shell alone draws it (shell-preload onLive): no other window is sent it.
  registry.sendTo('main', C.PUSH_LIVE, view);
}
{
  const t = setInterval(pushLive, LIVE_EVERY_MS);
  if (t && typeof t.unref === 'function') t.unref();
}

/*
 * THE LIVE RATING (build 2 of the match rating; the owner's second deliberate
 * exception to "nothing reaches the screen", 2026-11-26, docs/claude/
 * screen-silence.md "The live rating"). OFF by default (liveRating). On, every
 * read the live Valorant reader applies hands its record here (the AI log's,
 * engine diagnostics) as the context alone, and the recorder's page reads the
 * kill feed's corner of its own frames five times a second
 * (shared/killfeed.js) and sends the rows, fed with that context to
 * shared/live-rating.js (live-rating-service.js). Only its view
 * leaves main: on PUSH_LIVE for the Recording screen (liveView), and with the
 * second switch (liveRatingStream) on the stream widget's loopback server
 * (rating-stream.js). Off, no frame is read for it, nothing is kept, no field
 * exists and the server is stopped. An import runs a reader of its own with no
 * such hook; League has no reader here. Nothing is drawn over the game.
 */
/*
 * WHERE THE KILL FEED IS READ (round 2, measured): only from the recorder's
 * own frames, five a second, at 720p or 1080p (setFeed, below). The reads'
 * frames, once a second, at the read's size, missed too many of the player's
 * kills to show a number (rating.md "Live"), so they give the rating its
 * context (round, side, score, spike, the guarded alive) and never its kills.
 * Recording off, or at 480p, the rating stays off and says why in Settings.
 */
function liveRatingSupported() {
  try {
    const v = recorder.liveView();
    return !!(v && Number(v.height) >= 700);
  } catch { return false; }
}
const liveRating = createLiveRatingService({});
let liveRatingSwitch = { on: false, stream: false };   // read once a tick and on a config change
let ratingStream = null;
let widgetStarting = false;
let widgetError = null;
let widgetFullTime = null;                             // { value, until, match }: "Full time" on the widget
const ratingLogged = new Set();                        // reviews whose live final was logged
const WIDGET_FULL_TIME_MS = 2 * 60 * 1000;
const SESSION_DIR = /^session-[0-9A-Za-z-]+$/;

/** One applied read of the live reader (its AI log record), to the live rating. Never costs the reader a frame. */
function feedLiveRating(rec) {
  try {
    if (!(engine instanceof CoachingEngine) || !state.isCoaching) return;
    // A new match re-arms the corner read: one hitch (three slow reads on a
    // load screen) stopped it for the whole recording before round 4.
    const id = rec && rec.match !== undefined && rec.match !== null ? rec.match : null;
    if (id !== null && id !== feedMatch) { feedMatch = id; if (feedSlow) { feedSlow = false; console.log("[live-rating] a new match: the kill feed's corner is read again"); } }
    liveRating.feed(rec, engine.matchContext, { on: liveRatingSwitch.on });
  } catch (e) { /* the rating is never worth a read */ }
}

/*
 * THE RECORDER'S CORNER READS (round 2): while the switch is on and a match is
 * recorded, the recorder's page reads the kill feed's corner of its newest
 * frame five times a second and sends only the rows (recorder.js setFeed,
 * renderer/recorder feedTick); the read's own frame is never decoded for it.
 * What the page spends on it is counted
 * and written to the debug log once a minute, never shown.
 */
let feedCostAt = 0;
let feedCost = { ms: 0, reads: 0 };
recorder.on('feed', (m) => {
  try {
    if (!(engine instanceof CoachingEngine) || !state.isCoaching || !liveRatingSwitch.on) return;
    liveRating.feedTap(m, { on: liveRatingSwitch.on });
    feedCost.ms += Number(m && m.ms) || 0;
    feedCost.reads += 1;
    const now = Date.now();
    if (!feedCostAt) feedCostAt = now;
    if (now - feedCostAt >= 60000) {
      const secs = (now - feedCostAt) / 1000;
      console.log(`[live-rating] the kill feed's corner: ${feedCost.reads} reads in ${Math.round(secs)} s, ${(feedCost.ms / secs).toFixed(1)} ms a second in the recorder's page, ${(feedCost.ms / Math.max(1, feedCost.reads)).toFixed(2)} ms a read`);
      feedCostAt = now;
      feedCost = { ms: 0, reads: 0 };
    }
  } catch (e) { /* the rating is never worth a frame */ }
});

/** The two switches, read once; off, what was kept goes; the widget follows both. */
let feedSlow = false;    // the page stopped reading: a corner read over budget (its 'feed-off'), until the next match
let feedMatch = null;    // the match the reads are of, to re-arm the corner read on a new one
let feedLagging = false; // the recorder fell behind; back only once well under the limit (wantFeed)
recorder.on('feed-off', (m) => {
  feedSlow = true;
  console.log(`[live-rating] the recorder's page stopped reading the kill feed: ${(m && m.why) || 'slow'} (${(m && m.ms) || '?'} ms a read)`);
});
recorder.on('running', () => { feedSlow = false; });

function syncLiveRating(snapshot) {
  const all = snapshot || store.store || {};
  const on = all.liveRating === true;
  const stream = on && all.liveRatingStream === true;
  const was = liveRatingSwitch;
  liveRatingSwitch = { on, stream };
  // The recorder reads the corner only with the switch on, in a Valorant
  // session recorded at 700 rows or more, and not once it was too slow or the
  // recorder fell behind (live-rating-service.js wantFeed); stopped for its
  // cost, the screen says the feed is not being read.
  if (!on) feedSlow = false;
  try {
    const lv = recorder.liveView();
    const health = recorder.health || {};
    const want = wantFeed({ on, game: gameRegistry.get(all.game).id, valorantSession: engine instanceof CoachingEngine && state.isCoaching,
      height: lv && lv.height, slow: feedSlow, lagMs: health.lagMs, wasLagging: feedLagging });
    feedLagging = want.lagging;
    recorder.setFeed(want.on);
    liveRating.halt(on && (want.why === 'slow' || want.why === 'lag') ? want.why : null);
  } catch { /* no recorder: the rating says it is not reading */ }
  if (!on) liveRating.reset();
  if (!on || !stream) widgetFullTime = null;
  if (stream && (!ratingStream || !ratingStream.running()) && !widgetStarting) startWidget();
  if (!stream && ratingStream && ratingStream.running()) {
    ratingStream.stop().then(() => registry.broadcast(C.PUSH_STATE, buildState())).catch(() => {});
  }
  if (stream && ratingStream && ratingStream.running()) {
    const inMatch = engine instanceof CoachingEngine && state.isCoaching && matchInProgress() && liveRatingSupported();
    ratingStream.send(liveRating.widget({ on, stream, inMatch, fullTime: widgetFullTime, now: Date.now() }));
  }
  if (was.on !== on || was.stream !== stream) registry.broadcast(C.PUSH_STATE, buildState());
}

/** The widget's server, on 127.0.0.1 alone, its token made once per install and kept in main. */
function startWidget() {
  widgetStarting = true;
  try {
    let token = store.get('ratingWidgetToken');
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{32,}$/.test(token)) { token = newWidgetToken(); store.set('ratingWidgetToken', token); }
    if (!ratingStream) {
      const port = Number(store.get('ratingWidgetPort'));
      ratingStream = createRatingStream({ token, port: Number.isInteger(port) ? port : null, page: ratingWidgetPage.page, log: (l) => console.log(l) });
    }
  } catch (e) { widgetStarting = false; widgetError = 'start'; return; }
  ratingStream.start().then((r) => {
    widgetStarting = false;
    widgetError = r && r.ok ? null : (r && r.error) || 'start';
    if (r && r.ok) store.set('ratingWidgetPort', r.port);
    // Switched off while it started: stopped again at once.
    if (!liveRatingSwitch.stream && ratingStream.running()) ratingStream.stop().catch(() => {});
    registry.broadcast(C.PUSH_STATE, buildState());
  }).catch(() => { widgetStarting = false; widgetError = 'start'; });
}

/** For Settings: the widget's address while served, its two sizes, or why it could not start. */
function widgetState() {
  const running = !!(ratingStream && ratingStream.running());
  if (!liveRatingSwitch.stream) return { on: false };
  return { on: true, running, url: running ? ratingStream.url('standard') : null, compactUrl: running ? ratingStream.url('compact') : null,
    error: running ? null : widgetError };
}

/**
 * The review's confirmed rating (Riot's record laid over) against the live
 * final of its match: one line in that match's AI log folder, never shown,
 * so the gap can be measured in the field; and "Full time" on the widget for
 * two minutes.
 */
function logLiveFinal(review) {
  try {
    if (!review || !review.rating || typeof review.rating.value !== 'number' || ratingLogged.has(review.id)) return;
    const log = review.aiLog;
    const match = log && log.match;
    if (!match) return;
    const line = liveRating.compare(match, review.rating);
    if (!line) return;
    ratingLogged.add(review.id);
    console.log(`[live-rating] live final ${line.live} against confirmed ${line.confirmed} (${line.gap > 0 ? '+' : ''}${line.gap})`);
    if (log.session && SESSION_DIR.test(log.session)) {
      const dir = path.join(aiLogRoot(), log.session);
      if (fs.existsSync(dir)) fs.writeFileSync(path.join(dir, 'live-rating.json'), JSON.stringify({ at: Date.now(), app: app.getVersion(), ...line }));
    }
    if (liveRatingSwitch.stream) widgetFullTime = { value: review.rating.value, until: Date.now() + WIDGET_FULL_TIME_MS, match };
  } catch (e) { console.log('[live-rating] could not log the live final:', e.message); }
}

/*
 * THE FLAG KEY (8.13, the owner's idea): the player presses it after a death
 * they want kept and explained. HELD ONLY WHILE A VALORANT MATCH IS PLAYED,
 * because a key held here reaches nothing else on the PC, and taken again once
 * a second if the choice changes. A press is one wall clock time kept here
 * until the match's review reads it (readFlags) and one tick in the shell, the
 * same whether or not a death matches, so it says nothing about the game
 * (docs/claude/screen-silence.md). Nothing is drawn.
 */
const FLAG_PRESS_KEEP_MS = 4 * 60 * 60 * 1000;
const FLAG_RETRY_MS = 30000;
let flagPresses = [];
let flagKeyFailedAt = 0;
let flagRetryAt = 0;
let flagKeyChosen;     // read once, and again when the config changes
function flagKeyNow() {
  if (flagKeyChosen === undefined) flagKeyChosen = flagKeys.normal(store.get('flagKey'));
  return flagKeyChosen;
}
// Only once a game has been read: right after Start the reader has seen no
// lobby yet, and the key would be taken from whatever the player is doing.
const flagMatchLive = () => !!state.isCoaching && engine instanceof CoachingEngine && matchInProgress()
  && (!!engine.sawGame || engine.ledger.size() > 0);
function onFlagPress() {
  if (!flagMatchLive()) return;
  const now = Date.now();
  const kept = flagPresses.filter((at) => now - at < FLAG_PRESS_KEEP_MS);
  const next = deathFlags.addPress(kept, now);
  const heard = next.length > kept.length;
  flagPresses = next;
  if (heard) registry.broadcast(C.PUSH_FLAG_TICK);
}
function syncFlagKey() {
  const key = flagMatchLive() ? flagKeyNow() : '';
  if (!key) { hotkeys.unregisterFlag(); return; }
  if (hotkeys.flagHeld() === key) return;
  const now = Date.now();
  if (now < flagRetryAt) return;
  if (hotkeys.registerFlag(key, onFlagPress)) { flagRetryAt = 0; return; }
  // Another app holds it: tried again, and the review says so.
  flagKeyFailedAt = now;
  flagRetryAt = now + FLAG_RETRY_MS;
}
{
  const t = setInterval(() => {
    try { syncFlagKey(); } catch (e) { console.warn('[flag] the key:', e.message); }
  }, LIVE_EVERY_MS);
  if (t && typeof t.unref === 'function') t.unref();
}

/**
 * The window's notice line: a licence ending, capture blocked, the server
 * unreachable. There is no tip stream any more; Occlara says nothing about the
 * match until the review.
 */
function pushNotice(text, kind) {
  state.notice = text ? { text: String(text), at: Date.now(), kind: kind || null } : null;
  registry.broadcast(C.PUSH_STATE, buildState());
}

/*
 * THE ACCOUNT'S NOTICES AND PUSHES, NEVER MID MATCH (8.7). A cap's notice
 * ("You have used your 4 free games ...") is said only while nothing is being
 * recorded and the window is not sealed, live or held: one that comes up mid
 * session waits, and is said as the seal lifts or the recording stops
 * (flushAccountWaits, from syncSeal and controller.stop). It is written when
 * it is said, from the account as it stands then. The account's view
 * (ACCOUNT_CHANGED) is held while a match is in progress or the window is
 * sealed, and sent once it is free.
 */
/**
 * THE ACCOUNT AS EVERY PAGE BUT SETTINGS IS HANDED IT (9.2): never the account
 * key (the licence key itself on a key alone, X-License-Key's whole value) or
 * the email. Only Settings shows them, and asks for them from its own view
 * (register-ipc.js ACCOUNT_GET, fromPage 'settings'); the push every page
 * hears (ACCOUNT_CHANGED), Players and Duos among them, which paint other
 * players' words and clips, carries neither (test:accountpages).
 */
function accountForPage(v) {
  if (!v || typeof v !== 'object') return v;
  const { accountKey, email, ...rest } = v;
  return rest;
}
/*
 * THE LIBRARY'S PUSHES WAIT FOR THE MATCH (9.2.3). A review saved while the
 * next match is played (the last match's late link to Riot's record, its
 * rounds, the look, a next-match end) and its work moving on (noteWork) told
 * every page at once, and each page opened that session whose ask main
 * answers mid match (Home, Matches, Patterns, Clips, Settings, Stats, Ask
 * Coach) read the library again in main, in agent select and the first
 * rounds: 0.4 to 0.7 s of main a save, seconds with Clips. Practice and
 * Profile read nothing then, their asks answered null mid match already
 * (practice-store.js busy, profileIpc.get), so for them only the push itself
 * waits. Every page is sealed and hidden then, so they wait while a match is
 * in progress and go once it is over (flushLibrary, from flushAccountWaits, so
 * from the seal's tick and controller.stop). The match alone: at a Stop in the
 * middle of one they go, while ACCOUNT_CHANGED waits out the held seal too.
 *
 * WHAT WAITED IS READ ONCE. Any PUSH_REVIEWS has a page read everything again,
 * whichever review it names, so one save stands for every save held (the last),
 * and one removal for every removal; a save sent now takes the place of the one
 * that waited, and a step that waited (PUSH_REVIEW_WORK, each review's last)
 * goes to the review page alone, the others hearing of it by that one push. So
 * as the next match's review opens, the pages read the library for its own save
 * and its own step, as they always did, and not for the last match's besides.
 * The review page is told what waited before anything newer, a review shown
 * included (showReview, tellSteps), so it never hears an older step after a
 * newer one: a review painted whole is never turned back into its loading
 * screen.
 *
 * A DELETE WAITS TOO (reviewGone, deleteMatch, deleteClip). One asked mid match
 * is refused, but a held file is tried for about four seconds, and a match
 * begun in them had the delete say which clips went, a push a clip, up to a
 * dozen; and a grading run taking back what it made mid match (dropReview) said
 * each review it took. Between matches each goes at once, as ever, and mid
 * match they wait as one removal.
 *
 * AND THE POSTERS MADE AS A MATCH BEGAN (postersMade). Clips and Practice read
 * them as they read themselves again, so each is told of them only where
 * nothing else that goes has it do that: told both, it read its 40 reviews
 * twice in one tick, as the next match's review opens.
 *
 * So mid match no PUSH_REVIEWS and no PUSH_REVIEW_WORK is sent: the row
 * ratings' own are made between matches only (fillRowRatings). The review page
 * alone still hears its own review's newer version at once (showReview).
 */
const libraryWaits = { reviews: new Map(), work: new Map(), posters: false };
function pushLibrary(ch, msg) {
  // Coaching's queue hears every save and delete, held or not: a note on this
  // PC only, sent after the match (coaching-service.js noteReview).
  if (ch === C.PUSH_REVIEWS) { try { coachingIpc.noteReview(msg); } catch { /* not built yet at launch */ } }
  if (matchInProgress()) {
    if (ch === C.PUSH_REVIEW_WORK) libraryWaits.work.set(msg.id, msg);
    else libraryWaits.reviews.set(msg.removed ? 'removed' : 'save', msg);
    return;
  }
  // This review's own step replaces one that waited, which is older.
  if (ch === C.PUSH_REVIEW_WORK) libraryWaits.work.delete(msg.id);
  flushLibrary(ch, msg);
  registry.broadcast(ch, msg);
}
/** The review page told each step that waited; the others read it with the next PUSH_REVIEWS, held for them here if none is. */
function tellSteps() {
  if (!libraryWaits.work.size || matchInProgress()) return;
  for (const msg of libraryWaits.work.values()) {
    registry.sendTo('review', C.PUSH_REVIEW_WORK, msg);
    if (!libraryWaits.reviews.size) libraryWaits.reviews.set('save', { id: msg.id, game: 'valorant' });
  }
  libraryWaits.work.clear();
}
/**
 * What waited goes, unless a match is in progress. `ch` and `next`: the push
 * about to be sent after it, if one is. A PUSH_REVIEWS says all a save held
 * does, and where one goes, held or next, neither Clips nor Practice is told
 * of a poster besides.
 */
function flushLibrary(ch, next) {
  if (!libraryWaits.reviews.size && !libraryWaits.work.size && !libraryWaits.posters) return;
  if (matchInProgress()) return;
  tellSteps();
  const own = ch === C.PUSH_REVIEWS ? next : null;
  const held = [...libraryWaits.reviews.values()].filter((msg) => !own || (msg.removed && !own.removed));
  libraryWaits.reviews.clear();
  for (const msg of held) registry.broadcast(C.PUSH_REVIEWS, msg);
  if (!libraryWaits.posters) return;
  libraryWaits.posters = false;
  // Clips and Practice read themselves again, posters and all, on any
  // PUSH_REVIEWS, and Clips on a step that says a review is whole.
  const read = !!own || held.length > 0;
  if (!read && !(ch === C.PUSH_REVIEW_WORK && !next.work)) registry.sendTo('moments', C.PUSH_REVIEWS, { posters: true });
  reviewPostersLanded();
  practicePostersLanded(read);
}
let capNoticeWaiting = false;
let accountPushWaiting = false;
// The server stopped taking the sign in while a match was recorded or held
// sealed (onRefused, below): the session ends once neither is true.
let sessionEndedWhileRecording = false;
// What's new after an update (changelogIpc, below): the line Home shows once.
let changelogWaiting = null;
let changelogPushed = false;
function windowSealed() {
  try { return !!mainWindow.current().sealed || sealHeld; } catch { return sealHeld; }
}
function capNoticeSoon() {
  capNoticeWaiting = true;
  flushAccountWaits();
}
function flushAccountWaits() {
  // The library's pushes, held while a match was in progress (9.2.3).
  flushLibrary();
  // An import's last word, held while the window was sealed (8.12).
  flushImportPush();
  // The games toast's waits (8.9.1): pushed once no match is on and no seal holds.
  if (gamesWatch.pending().length) flushGamesToasts();
  if (accountPushWaiting && !matchInProgress() && !windowSealed()) {
    accountPushWaiting = false;
    // Another account, or none: nothing of the last one's public profile is kept.
    try { socialIpc.forget(); } catch { /* not built yet at launch */ }
    // Nor of its duos: the queue and the partner's clips in the duo cache go.
    try { duosIpc.forget(); } catch { /* not built yet at launch */ }
    // Nor of its coaching: the queue, the link kept here and the coach cache
    // go, but only when it is another account or none. A change of the state
    // alone (games used, the bonus) keeps them: what was sent is the one
    // record of what a deleted match withdraws (coaching-service noteAccount).
    try { coachingIpc.noteAccount(gamesToast.whoOf(account.cached())); } catch { /* not built yet at launch */ }
    registry.broadcast(C.ACCOUNT_CHANGED, accountForPage(account.view()));
  }
  if (capNoticeWaiting && !state.isCoaching && !windowSealed()) {
    capNoticeWaiting = false;
    const text = usage.capNotice(account.cached())
      || 'You have no games left. Upgrade at occlara.app/pricing or invite friends for more.';
    pushNotice(text, 'cap');
  }
  // THE UPDATE LINE (Home's "Occlara updated to ..."), held like the cap's
  // notice: pushed once nothing is recorded and no seal holds. Home also asks
  // for it as it paints (CHANGELOG_NOTICE), which answers null until then.
  if (changelogWaiting && !changelogPushed && !state.isCoaching && !matchInProgress() && !windowSealed()) {
    changelogPushed = true;
    registry.broadcast(C.PUSH_CHANGELOG, changelogWaiting);
  }
  // A SIGN IN THAT ENDED MID MATCH ends here, never over the match: the Sign
  // in window waits until nothing is recorded AND no seal holds, a stop in the
  // middle of a match (sealHeld) included, as the cap's notice does. Checked
  // again a tick later, after a stop has settled its own seal.
  if (sessionEndedWhileRecording && !state.isCoaching && !windowSealed()) {
    setImmediate(() => { if (sessionEndedWhileRecording && !state.isCoaching && !windowSealed()) endSession(); });
  }
}
/*
 * GAMES RECEIVED (8.9.1, services/games-toast.js, ui.md "The games toast").
 * Every fresh account state is compared with the last one this PC kept for
 * the same account: games that came by a gift, an invite, a purchase, a plan
 * starting or the free allowance raised become a toast at the top right.
 * Held while a match is in progress or the window is sealed, exactly as the
 * account's push is (flushGamesToasts from flushAccountWaits), and the main
 * window holds them again while sealed, hidden or minimised.
 *
 * The version this PC ran before is read here, at load, before the
 * changelog's start writes this one: the one time 8.9.0 upgrade rule needs it.
 */
const gamesToast = require('./services/games-toast');
const GAMES_PRIOR_VERSION = String(store.get('changelogSeenVersion') || '')
  || (store.get('onboardingCompleted') ? '0.0.0' : '');
// Signed in or holding a key before this launch: an account made today on an
// old install is never told its 4 games went up.
let gamesHadAccount = false;
// Read from the store, never through account.hasAuth(): this runs at module
// load, before the app is ready, and decrypting the kept sign in then is not
// possible (safeStorage is not available yet), which used to sign the player out.
try { gamesHadAccount = !!(store.get('accountToken') || store.get('licenseKey')); } catch { gamesHadAccount = false; }
const gamesWatch = gamesToast.createGamesWatch({ store, priorVersion: GAMES_PRIOR_VERSION, hadAccount: gamesHadAccount });
let giftNameAsk = null;
function flushGamesToasts() {
  if (matchInProgress() || windowSealed()) return;
  // A gift's giver is asked for first (their own chosen name, never a Riot
  // ID), a few seconds at most; without it the toast says "Someone".
  if (giftNameAsk) return;
  for (const t of gamesWatch.take(false)) mainWindow.toast(t);
}
function observeGames(st) {
  let raised = [];
  try { raised = gamesWatch.observe(st); } catch (e) { console.warn('[games] observe:', e.message); }
  if (!raised.length) return;
  console.log('[games] received:', raised.map((e) => `${e.kind} ${e.n}`).join(', '));
  if (raised.some((e) => e.kind === 'gift') && account.signedIn() && !giftNameAsk) {
    const timeout = new Promise((r) => setTimeout(() => r(null), 4000));
    giftNameAsk = Promise.race([account.gifts().catch(() => null), timeout]).then((list) => {
      const got = list && Array.isArray(list.received) ? list.received.find((g) => g && g.state === 'running') : null;
      if (got && got.from_name) gamesWatch.nameGift(got.from_name);
    }).catch(() => {}).finally(() => { giftNameAsk = null; flushGamesToasts(); });
  }
  flushGamesToasts();
}
mainWindow.onToastClick(() => {
  if (matchInProgress() || windowSealed()) return;
  openPage('profile');
});

account.onChange(() => {
  accountPushWaiting = true;
  // Games again (an upgrade, a new month): the cap's line is no longer true.
  const st = account.cached();
  if (st && !usage.capState(st) && state.notice && state.notice.kind === 'cap') pushNotice(null);
  if (st) observeGames(st);
  flushAccountWaits();
});

function setStatus(status) {
  state.status = status;
  syncStill();
  registry.broadcast(C.PUSH_STATUS, { status });
  registry.broadcast(C.PUSH_STATE, buildState());
  tray.update(state.isCoaching, trayActions);
}

// ── The match library ────────────────────────────────────────────────────────
// id -> the newest version of that review saved while its delete is tried
// ({ review, game, frames }, null for none yet), deleteMatch's holdWorkOf.
const savesHeld = new Map();

/**
 * Keep a review and tell every surface. Called on EVERY version of a review,
 * because the Valorant one improves twice after it first opens, and the saved
 * copy must be the best one. The frames it looked at go beside it, so the
 * library can show the moment long after the AI log has rolled past it.
 */
function saveReview(review, game, frames) {
  if (!review || !review.id) return;
  // Deleted by the player (9.2.2, review-store.js bury): no version of it is
  // kept again, and no page is told of one.
  if (reviewStore.buried(review.id)) {
    // BEING DELETED, NOT DELETED YET (9.2.3, holdWorkOf): the newest version
    // its work saves while the delete is tried waits, saved if the delete
    // does not take (letWorkGo), so a job's work that lands in those seconds
    // is never lost for a match the player keeps; dropped once it all went.
    if (savesHeld.has(review.id)) {
      const was = savesHeld.get(review.id);
      savesHeld.set(review.id, { review, game, frames: was && was.frames ? { ...was.frames, ...(frames || {}) } : (frames || null) });
      console.log(`[reviews] ${review.id} is being deleted: this version waits for the delete`);
      return;
    }
    console.log(`[reviews] ${review.id} was deleted by the player: this version of it is not kept`);
    return;
  }
  try {
    const { frameData, ...clean } = review;
    const meta = reviewStore.save({ id: review.id, game, at: review.at || Date.now(), review: clean, frames });
    // The live rating's final against the confirmed one, once Riot's record is laid over.
    if (game === 'valorant') logLiveFinal(clean);
    breakdownCache.clear();
    // THE PANEL'S "LAST MATCH" IS THE NEWEST GRADED MATCH IN THE LIBRARY, the
    // rule the startup and a withdrawn review already use. An older match
    // graded after the fact (Riot's record, a late link) never takes it, and
    // the newest one re-graded updates it.
    if (meta) {
      const top = reviewStore.list().find((r) => r.grade);
      state.lastGrade = top ? { ...top.grade, game: top.game, id: top.id } : null;
    }
    // Held while a match is in progress (pushLibrary): the next match's.
    pushLibrary(C.PUSH_REVIEWS, { id: review.id, game });
    registry.broadcast(C.PUSH_STATE, buildState());
  } catch (e) {
    console.error('[reviews] save failed:', e.message);
  }
}

/** A review out of the library and every window, and off the panel if it was the last grade. */
function dropReview(id) {
  // Its game read before it goes: the push named every removal Valorant's, so
  // a League review deleted refreshed the wrong game's pages (9.1).
  const was = reviewStore.get(id);
  const game = (was && was.game) || String(id || '').split('-')[0] || 'valorant';
  reviewStore.remove(id);
  reviewGone(id, game);
}

/** A review off the disk already (dropReview, deleteMatch): every page, the panel and the history let go of it. */
function reviewGone(id, game) {
  breakdownCache.clear();
  // Open from Matches, it stayed painted, and Ctrl+Shift+E opened it again.
  if (lastReviewShown && lastReviewShown.id === id) {
    lastReviewShown = null;
    leaveReview();
  }
  if (state.lastGrade && state.lastGrade.id === id) {
    const top = reviewStore.list().find((r) => r.grade);
    state.lastGrade = top ? { ...top.grade, game: top.game, id: top.id } : null;
  }
  // The history never steps back onto a review that is gone (9.1).
  mainWindow.historyDrop((e) => e.page === 'review' && e.key === id);
  // Held while a match is in progress (pushLibrary).
  pushLibrary(C.PUSH_REVIEWS, { id, game, removed: true });
  registry.broadcast(C.PUSH_STATE, buildState());
}

// ── Grading recent matches from Riot's record ────────────────────────────────
// backfill.js says what it does and why. This is only what it is wired to.
const backfill = new Backfill({
  get: (p, timeoutMs) => api.get(p, authed, timeoutMs),
  // A review from Riot's record alone is no game (the server grants it and
  // counts nothing, 29 Nov 2026). Were it ever refused again, the cap's
  // notice waits for the window to be free.
  claim: async (c) => {
    const got = await account.claim(c);
    if (got && got.granted === false) capNoticeSoon();
    return got;
  },
  // A run taken back gives back each game it claimed (backfill.js takeBack).
  release: (clientMatchId) => account.release(clientMatchId),
  library: () => reviewStore.list('valorant').map((meta) => ({
    meta,
    // The whole review only where the plan reads one: those not checked
    // against Riot yet, linked or not.
    review: meta.source !== 'riot' && (!meta.matchId || !meta.verified)
      ? ((reviewStore.get(meta.id) || {}).review || null) : null,
  })),
  // The index alone for "linked already?", and the one review an upgrade
  // rewrites read whole, so a run never re-reads the library per match.
  metas: () => reviewStore.list('valorant'),
  whole: (id) => ((reviewStore.get(id) || {}).review || null),
  // The Valorant matches the player deleted, kept across launches (9.2.3,
  // review-store.js entomb, a year each, the newest 500): a run leaves each
  // out while it is kept (backfill.js deletedHolds).
  deleted: () => reviewStore.deleted().filter((r) => r.game === 'valorant'),
  activeIds: () => new Set([...reviewJobs.values()].map((j) => j.id)),
  // A review a run takes back (backfill.js takeBack()): out of the library and
  // every window, and off the panel if it was the last grade.
  remove: (id) => dropReview(id),
  // What saving a new review pushes out of the full library, of any game,
  // read whole with its kept frames before the save deletes it, and saved
  // again whole when a run takes back what it did (backfill.js takeBack()).
  evicts: (review) => reviewStore.pushedOutBy(review.id, review.at).map((id) => {
    const e = reviewStore.get(id);
    return e ? { id: e.id, game: e.game, at: e.at, review: e.review, frames: reviewStore.framesOf(id) } : null;
  }).filter(Boolean),
  restore: (entry) => {
    // A take back never puts back a match the player deleted (9.2.2).
    if (!entry || reviewStore.buried(entry.id)) return;
    reviewStore.save(entry);
    breakdownCache.clear();
    // Open in the window, it repaints as it was put back.
    if (lastReviewShown && lastReviewShown.id === entry.id) showReview(withFrames(entry.review));
    const top = reviewStore.list().find((r) => r.grade);
    state.lastGrade = top ? { ...top.grade, game: top.game, id: top.id } : null;
    pushLibrary(C.PUSH_REVIEWS, { id: entry.id, game: entry.game });
    registry.broadcast(C.PUSH_STATE, buildState());
  },
  // The Riot ID in Settings: a run for any other account stops (backfill.js).
  account: () => (store.get('riotId') || '').trim(),
  // Whether a review dated `at` would survive the library's cap, which prunes
  // the oldest of every game on each save.
  keeps: (at) => {
    const rows = reviewStore.list();
    return rows.length < MAX_REVIEWS || at > rows[rows.length - 1].at;
  },
  save: (review) => {
    // An upgrade or a stamp of a recording the player deleted while the run
    // went on (9.2.2): not saved again, and not counted as graded.
    if (review && reviewStore.buried(review.id)) throw new Error('the player deleted it');
    saveReview(review, 'valorant', null);
    // saveReview swallows a failed write, so what landed is read back: THIS
    // version, not just the id, because an upgrade whose write failed leaves
    // the old unlinked review under the same id. A review that is not in the
    // library is not counted as graded, and gets no baseline row.
    const back = reviewStore.get(review.id);
    if (!back || back.review.matchId !== review.matchId || !!back.review.verified !== !!review.verified) {
      throw new Error('the review was not saved');
    }
    // A RECORDING UPGRADED IN PLACE KEEPS THE CLIPS ITS CARDS NAME (8.3). The
    // upgrade drops a look at a death Riot says never happened (riot-review.js
    // upgradeWatched: the real Abyss round 17), and its clip stayed on disk,
    // played by nothing, counted in Settings and against the cap until the cap
    // or Clear clips took it. None is still being cut: a review whose work is
    // going on is never upgraded (activeIds). Saved by now, so a clip that will
    // not go is no failed save.
    if (review.lateLinked) {
      keepOnly(review.id, reviewClips.namedClips(review));
    }
    // A recording upgraded with Riot's record while its window is open
    // repaints there, rather than staying on the version Riot just corrected.
    if (lastReviewShown && lastReviewShown.id === review.id) showReview(withFrames(review));
  },
  history: {
    get: () => store.get('valorantHistory') || [],
    set: (rows) => store.set('valorantHistory', rows),
  },
  // When the last late link started, kept across launches, so it runs once
  // in six hours however often the app is opened (backfill.js late()).
  lateAt: {
    get: () => store.get('lateLinkAt') || 0,
    set: (at) => store.set('lateLinkAt', at),
  },
  inMatch: () => matchInProgress(),
  onStatus: (s) => {
    // A run that listed its matches proves the account exists, whether or not
    // Riot has a ranked profile for it, so the Riot ID is remembered as
    // connected: the tour shown again and Settings say so without a Connect.
    if ((s.state === 'grading' || s.state === 'done') && s.account && store.get('riotConnected') !== s.account) {
      store.set('riotConnected', s.account);
    }
    // And one Riot says does not exist is connected no longer.
    if (s.state === 'error' && s.error === 'not-found' && s.account) forgetRiotId(s.account);
    registry.broadcast(C.PUSH_BACKFILL, s);
  },
  // Not while recording: the panel's line then says it is recording, and that
  // matters more than a library update.
  notice: (text) => { if (!state.isCoaching) pushNotice(text, 'review'); },
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  now: () => Date.now(),
  log: (...a) => console.log(...a),
});

/** A saved review with its kept frames attached as data URLs, for the window. */
function withFrames(review) {
  if (!review || !review.id) return review;
  const names = new Set();
  for (const card of review.rounds || []) {
    for (const n of (card && card.forensics && card.forensics.frames) || []) names.add(n);
  }
  if (!names.size) return review;
  const frameData = {};
  for (const n of names) {
    const b64 = reviewStore.frame(review.id, n);
    if (b64) frameData[n] = `data:image/jpeg;base64,${b64}`;
  }
  return { ...review, frameData };
}

/*
 * WHAT THE SEALED SCREEN SAYS where its ordinary words would be false (9.2.3,
 * shell.js SEALED_TEXT), null everywhere else. A League game the player is not
 * found in is sealed and not recorded (lol-recorder.js present), and the
 * screen said "Recording" and that the review opens the moment it ends, with
 * no review ever coming: 'looking' for its first minute, when it is most
 * likely a loading screen, and 'unread' from then (lol-recorder.js unread), or
 * 'rest' where its first part was recorded and has a review (presentRest).
 * And a stop that left nothing to find in Matches is 'unkept', where the held
 * screen said its review was saved there. About the capture, never the match.
 */
function sealWords(live) {
  if (!live) return sealHeld ? heldWords : null;
  if (!(engine instanceof LolRecorder) || engine.live || !engine.present) return null;
  if (!engine.unread) return 'looking';
  return engine.presentRest ? 'rest' : 'unread';
}

/**
 * THE SEAL FOLLOWS THE MATCH. While one is in progress the main window shows
 * no page at all, only the Recording screen (main-window.js): an open page on
 * a second monitor would otherwise be the live feed the policy forbids.
 * Checked on a one second tick and before every page is opened, so the review
 * of the match that just ended never waits behind a seal for a tick.
 *
 * A STOP IN THE MIDDLE OF A MATCH HOLDS IT (sealHeld). Not recording, there is
 * no telling when that match ends, and Home would paint its review, the
 * focus for the next match included, while it is still being played. So the
 * seal stays, with the sidebar open, until the player opens a page: their
 * own choice, as opening Matches was before 8.1. Or until they record again,
 * in any game, whose own match the seal then follows (controller.start()).
 */
function syncSeal() {
  const live = !!state.isCoaching && matchInProgress();
  const words = sealWords(live);
  mainWindow.setSealed(live || sealHeld, { held: !live && sealHeld, words });
  // A notice that is no longer true: Start's, whose review is not coming, and
  // the last game's (LOL_MISSED_NOTICE), once the next one is on.
  const note = state.notice && state.notice.kind;
  if (((words === 'unread' || words === 'rest') && note === 'recording') || (live && note === 'missed')) pushNotice(null);
  placeMark(live || sealHeld);
  // The Ctrl+Shift keys are let go while sealed (hotkeys.js hold): they are
  // Valorant's crouch and walk with a letter, and one pulled the window over
  // the game. Taken again once the seal lifts.
  hotkeys.hold('match', live || sealHeld);
  // The AI log may stay open on a finished session, but what the coach
  // answered in it goes as the seal comes on (9.2.3, ailog-window.js).
  try { aiLogWindow.setSealed(live || sealHeld); } catch (e) { console.warn('[ailog] the seal could not reach it:', e.message); }
  // The weekly report is a window of its own, with the mistakes that keep
  // repeating and their fixes: closed in the tick the seal comes on.
  if (live || sealHeld) closeWeekly();
  // And League's lessons, a window of its own with the coach's assignment
  // and its lessons: closed in the same tick (openLearn refuses while sealed).
  if (live || sealHeld) closeLearn();
  // The account's notice and view, held while sealed, go once it lifts, and
  // the library's pushes held while a match was in progress (9.2.3).
  if (libraryWaits.reviews.size || libraryWaits.work.size || libraryWaits.posters
    || capNoticeWaiting || accountPushWaiting || sessionEndedWhileRecording || (changelogWaiting && !changelogPushed)
    || gamesWatch.pending().length) flushAccountWaits();
}

/**
 * Open a page of the main window, the seal settled first. Every page opened
 * while not recording is the player's own choice (a review opening by itself
 * needs a recording that saw the match end), so it lifts a held seal.
 */
function openPage(id, opts) {
  if (!state.isCoaching) sealHeld = false;
  syncSeal();
  return mainWindow.show(id, opts);
}

/*
 * THE MATCH RATING ON A LIBRARY ROW (9.1, the owner's item 16): Home and
 * Matches show each match's rating beside its grade, `rating: { value, shown }`
 * on REVIEWS_LIST's rows (shown on the 100 scale), null where a Valorant match
 * has none. A review saved since 9.1 carries it in its row (review-store.js
 * metaOf); one saved before is rated once, in the background after the first
 * list, from its saved review (rating.js ratingOfReview, the number its page
 * shows), kept in memory for the session, and Home and Matches are told to
 * list again (PUSH_REVIEWS { ratings: true }, to those two alone). Four reviews a turn, and none while
 * a match is played.
 */
const rowRatings = new Map();
let rowRatingsRunning = false;
function fillRowRatings(rows) {
  if (rowRatingsRunning) return;
  const todo = (rows || []).filter((r) => r && r.game === 'valorant' && r.rating === undefined && !rowRatings.has(r.id)).map((r) => r.id);
  if (!todo.length) return;
  rowRatingsRunning = true;
  const ratingOf = require('../shared/rating');
  const Display = require('../shared/display');
  let found = 0;
  const step = () => {
    if (matchInProgress()) { setTimeout(step, 5000); return; }
    for (let n = 0; n < 4 && todo.length; n++) {
      const id = todo.shift();
      let out = null;
      try {
        const e = reviewStore.get(id);
        const r = e && e.review ? ratingOf.ratingOfReview(e.review).rating : null;
        out = r && typeof r.value === 'number' ? { value: r.value, shown: Display.rating(r.value) } : null;
      } catch { out = null; }
      rowRatings.set(id, out);
      if (out) found += 1;
    }
    if (todo.length) { setImmediate(step); return; }
    rowRatingsRunning = false;
    // To the two pages that show it, not every page that lists reviews.
    if (found) for (const page of ['home', 'matches']) registry.sendTo(page, C.PUSH_REVIEWS, { ratings: true });
  };
  setImmediate(step);
}

/*
 * STILL WHILE RECORDING (9.1, the owner's item 9): every animation in the app
 * pauses while a match is recorded and plays again after. Main says so to
 * every surface (PUSH_STILL, and STILL_GET for a document loading), each puts
 * html.rec-still on its own document (preload/still.js), and shared/motion.js
 * folds it into its ambient switch. Only on a change.
 */
let stillNow = false;
function syncStill() {
  const still = !!state.isCoaching;
  if (still === stillNow) return;
  stillNow = still;
  registry.broadcast(C.PUSH_STILL, { still });
  // Wrapped's one opening by itself waits while recording (wrapped-service.js
  // mayOpenNow): the recording stopped with Home on screen is its next chance,
  // a stop that changes no page included.
  if (!still) { try { wrappedSoon(); } catch (e) { console.warn('[wrapped] after recording:', e.message); } }
}

/*
 * THE HISTORY (9.1, the owner's item 7): the pages visited, back and forward
 * (shell-nav.js createHistory, held by main-window.js). A review's entry is
 * named by its id, and a review deleted since is passed over. Never mid match:
 * sealed, a step does nothing. On the Recording view, back is the page under
 * it. The one press of a side button that reaches the app twice (Windows'
 * app-command, the page's mouse button) is taken once (createHistoryGate).
 */
const historyGate = createHistoryGate();
const historyOk = (e) => !!e && !!shellPageOf(e.page) && (e.page !== 'review' || !e.key || reviewStore.has(e.key));
function navHistory(dir, from, fallback) {
  const d = dir === 'forward' ? 'forward' : 'back';
  syncSeal();
  const now = mainWindow.current();
  if (now.sealed) return mainWindow.historyState();
  if ((from === 'app' || from === 'mouse') && !historyGate.allow(d, from)) return mainWindow.historyState();
  if (now.rec) {
    if (d === 'back') {
      const here = mainWindow.historyCurrent();
      openPage(here && historyOk(here) ? here.page : 'home', { history: true });
    }
    return mainWindow.historyState();
  }
  const e = mainWindow.historyStep(d === 'back' ? -1 : 1);
  if (!e) {
    if (d === 'back' && typeof fallback === 'string' && shellPageOf(fallback) && fallback !== 'review') openPage(fallback);
    return mainWindow.historyState();
  }
  showEntry(e);
  return mainWindow.historyState();
}
/** A history entry shown: a review's own review painted first, the page then shown as a step (no new visit). */
function showEntry(e) {
  if (e.page === 'review' && e.key && !(lastReviewShown && lastReviewShown.id === e.key)) {
    const r = reviewStore.get(e.key);
    if (r) showReview(withFrames(r.review));
  }
  if (e.page === 'whatsnew') changelogIpc.opened();
  openPage(e.page, { history: true });
}
mainWindow.setHistoryHooks({
  key: (page) => (page === 'review' && lastReviewShown && lastReviewShown.id ? lastReviewShown.id : null),
  ok: historyOk,
  ask: (dir, from) => navHistory(dir, from),
});

/**
 * THE RECORDING VIEW (9.1, the owner's item 14): Start takes the window to
 * the Recording screen at once, in its waiting state ("Waiting for your match
 * to start", since when, Stop), and the match's facts and the live rating
 * (when on) arrive on it as the reader sees them (liveView). It is no seal: no
 * match is in progress, so the links stay open and a page the player opens
 * takes its place (main-window.js setRecordingView). The seal, when the match
 * is seen, is unchanged and still shows the same screen with the pages
 * locked. Only while recording; the window is not brought forward.
 */
function showRecordingView() {
  if (!state.isCoaching) return;
  try { mainWindow.setRecordingView(true); } catch (e) { console.warn('[coach] recording view:', e.message); }
}

/**
 * A review taken out of the library leaves the page that showed it.
 * @param opts.outOfTheWay  withdrawn because its match carries on: the window
 *   that came forward for it gets out of the game's way, as the review window
 *   used to close
 */
function leaveReview(opts) {
  const w = mainWindow.get();
  if (!w || mainWindow.current().page !== 'review') return;
  mainWindow.show('home', { reveal: false });
  if (opts && opts.outOfTheWay && w.isFocused() && !w.isMinimized()) w.minimize();
}

/**
 * Out of sight (Ctrl+Shift+M, or the tray menu's Hide; its X, Alt+F4 and the
 * taskbar's Close quit since 8.4.1), the main window leaves a small
 * click-through mark in the corner of the screen to say Occlara is still
 * running; it never catches the cursor. Back by any path (a page opened, the
 * tray, a second launch) the mark goes. The tray's Show or Hide follows both.
 *
 * NEVER WHILE SEALED (8.3.2). The mark is always on top, at the top right of
 * the screen, over Valorant's kill feed, and the window is out of sight
 * exactly while a match is played, which onboarding tells players to do. It
 * showed nothing, but it covered part of the kill feed, and "nothing on
 * screen during a match" was not literally true. So it follows the seal's own
 * test (syncSeal, live or held): gone in the same call as the seal comes on,
 * a match in progress or a stop mid match holding it, and back once the seal
 * lifts with the window still out of sight.
 */
let markFor = null;   // the main window the mark stands in for, while it is out of sight
/**
 * Never throws: the seal and every page opened run through here, and the
 * mark is not worth a review that does not open.
 */
function placeMark(sealed) {
  try {
    const w = mainWindow.get();
    if (appQuitting || sealed || !w || w !== markFor || w.isVisible()) { dockWindow.hide(); return; }
    if (dockWindow.isShown()) return;
    // Shown on the next turn, and only if it is still wanted then: a held
    // seal lifts as a page opens (openPage), a moment before the window comes
    // back, and shown at once the mark flashed up for that moment.
    setImmediate(showMark);
  } catch (e) {
    console.warn('[dock] place:', e.message);
  }
}
function showMark() {
  try {
    const w = mainWindow.get();
    if (appQuitting || mainWindow.current().sealed || !w || w !== markFor || w.isVisible() || dockWindow.isShown()) return;
    const wa = screen.getPrimaryDisplay().workArea;
    dockWindow.showAt({ x: wa.x + wa.width - dockWindow.SIZE - 16, y: wa.y + 16 });
  } catch (e) {
    console.warn('[dock] show:', e.message);
  }
}
function onMainWindow(kind) {
  if (appQuitting) return;
  // Wrapped may open by itself the first time the window is shown in its
  // window (wrapped-service.js maybeAuto): asked a beat after it comes up.
  // And as a page comes on screen: Home shown again is its next chance.
  if (kind === 'show' || kind === 'restore' || kind === 'focus' || kind === 'page') wrappedSoon();
  if (kind === 'focus' || kind === 'page') return;
  if (kind === 'hide' || kind === 'show') {
    markFor = kind === 'hide' ? mainWindow.get() : null;
    placeMark(mainWindow.current().sealed);
  }
  if (surfacesUp) {
    try { tray.update(state.isCoaching, trayActions); } catch (e) { console.warn('[tray] update:', e.message); }
  }
}
mainWindow.onWindowChange(onMainWindow);
// CLOSING QUITS (8.4.1): its X, Alt+F4 and the taskbar's Close, asking first
// only when that would lose something (quitFromClose, by cleanupAndQuit).
mainWindow.onCloseAsk(() => { quitFromClose(); });

/**
 * THE ONE WAY A REVIEW REACHES A WINDOW. Every review a renderer is handed,
 * live or saved, any game, passes through here first: showReview's push, and
 * the review page and Home asking for one (getReview, getLolReview). So what
 * a page may be shown is decided once, here, and not in each surface or in
 * each saved file.
 *
 * Returns a copy; the review main holds is never changed, because the repaint
 * paths tell one version from the next by the object they hold.
 *
 * A study note is its text and nothing else. Reviews saved before 8.2 kept the
 * name of whoever a note was imported from beside it, and the app never says
 * where its knowledge comes from (check:attribution).
 *
 * A Valorant review is in today's words (valorant-review.js served()). One
 * graded from Riot's record alone states facts, whenever it was saved: 8.0.3
 * and 8.1 saved theirs with fix lines and titles that claim what Riot never
 * records, and they are converted here rather than on disk.
 *
 * Its place in the AI log leaves as one word, 'kept', 'gone' or null, for the
 * eye on its page (8.2): which session and which frames are main's to find
 * (REVIEW_AILOG), never a page's.
 *
 * And its clips (8.3): each one a card names is played from occlara-clip
 * while it is on disk (clipUrl), and said to be cleared, for space or from
 * Settings, once it is not (clipGone). Asked of the disk each time, because
 * the cap takes the oldest reviews' clips whenever a new one is kept.
 *
 * And its work (8.4.1): the step a review still being built is on, which its
 * page shows as a loading screen until the review is whole, or null
 * (workForId, shared/review-work.js). Only a review whose job is still here
 * has any, so one saved before, or reopened after a launch, never does.
 *
 * FOR HOME (`forHome`, 9.2.3, getReview) its clips' posters are asked for
 * where none is made yet, as for every page, and none is read or sent, and no
 * clip's frames are read: Home draws one clip, whose frames getReview adds.
 */
function present(review, forHome) {
  if (!review || typeof review !== 'object') return review;
  const { served } = require('../shared/valorant-review');
  const out = require('../shared/plain-text').scrubText({ ...served(review) });   // no semicolons, even in a review saved before the rule
  // Opened at one of its rounds (8.7, Moments): the page jumps there once an
  // open, `jumpAt` telling one open from the next at the same round.
  if (reviewJump && review.id && reviewJump.id === review.id) { out.jumpTo = reviewJump.round; out.jumpAt = reviewJump.at; }
  if (Array.isArray(review.study)) {
    out.study = review.study.filter((n) => n && typeof n.text === 'string' && n.text).map((n) => ({ text: n.text }));
  }
  out.aiLog = aiLogStateOf(reviewLogEntry(review, review.at));
  out.work = review.id ? workForId(review.id) : null;
  // ITS NARRATIVE OWED (9.4.1): the page is told what to say and whether Try
  // again is offered (narrative-retry.js view), never the mark itself.
  if (review.narrativeOwed && !review.summary) out.owed = narrativeRetry().view(review);
  delete out.narrativeOwed;
  // FIGHT IT AGAIN (shared/trainer-replay.js): a death the Trainer can replay
  // carries its replay's id, so its row draws the button; main decides, the
  // page only paints. Never mid match or sealed, when the Trainer is shut.
  if (review.id && review.kind === 'valorant' && Array.isArray(out.rounds) && !(matchInProgress() || windowSealed())) {
    out.rounds = require('../shared/trainer-replay').markRounds(review, out.rounds);
  }
  if (!review.id) return out;
  return reviewClips.presentClips(out, {
    has: (name) => reviewStore.hasClip(review.id, name),
    url: (name) => clipScheme.urlFor(review.id, name),
    // Each frame's own time, for the clip's player to step by (8.4.4), read once a file.
    frames: (name) => (forHome ? null : reviewClips.frameTimes(reviewStore.clipFile(review.id, name))),
    // Its poster (9.1), the Clips page's own (clipPosters), asked for once
    // where none is made yet; the page is told when it lands (reviewPostersLanded).
    poster: (name, atSec) => {
      if (forHome && reviewStore.hasPoster(review.id, name)) return null;
      return posterFor(review.id, name, atSec);
    },
  });
}

/*
 * THE ROUND A REVIEW OPENS AT (8.7): a Moments row names its review and its
 * round, and the review page jumps to that round's row once it is painted
 * (review.js, `jumpTo`). Kept here for the few seconds the open takes, since
 * the page can get the review by the push or by asking for it as it loads,
 * and cleared after, so a later version of the review (Riot's record landing)
 * does not jump again. Each open is stamped (`at`), and the page keys its one
 * jump on the stamp as well as the round, so the same review opened at the
 * same round a second time jumps again, while the two paints of one open
 * (the push, then the page's own ask) still jump once.
 */
let reviewJump = null;
// Settings opened at a row (9.1, controller.openSettings): { at, until }, taken once.
let settingsAtWant = null;
let reviewJumpTimer = null;
const JUMP_MS = 5000;
/*
 * THE CLIPS PAGE'S POSTERS (Orbit, 28 Nov 2026, services/clip-posters.js):
 * each kept clip carries its poster, one real still of it made once by the
 * bundled ffmpeg and kept beside it, or none yet, when it is asked for (a
 * death's just before the death, a highlight's just before its first kill)
 * and the page is told once it lands. Never mid match or sealed.
 */
const clipPosters = require('./services/clip-posters').createPosters({
  store: reviewStore,
  ffmpeg: importVideo.ffmpegPath({ packaged: app.isPackaged, resourcesPath: process.resourcesPath }),
  busy: () => matchInProgress() || windowSealed(),
  made: () => postersMade(),
});
/**
 * Posters made: Clips reads itself again, and the review page and Practice are
 * handed theirs (flushLibrary). ONCE NO MATCH IS IN PROGRESS (9.2.3): none is
 * begun in one, but the one being made as a match begins ends in it, and Clips,
 * told then, read its 40 reviews and every poster in main. Held, it goes with
 * the library's pushes, and with no read of its own where one of them goes.
 */
function postersMade() {
  libraryWaits.posters = true;
  flushLibrary();
}
function withPosters(model) {
  if (!model || !Array.isArray(model.matches)) return model;
  for (const m of model.matches) {
    for (const x of m.moments || []) {
      const c = x && x.clip;
      if (!c || typeof c.name !== 'string') continue;
      c.poster = clipPosters.dataUrl(m.id, c.name);
      if (c.poster) continue;
      clipPosters.want(m.id, c.name, clips.posterAt(c));
    }
  }
  return model;
}
/*
 * THE REVIEW'S POSTERS (9.1): the same poster beside the same clip, so a
 * highlight's clip in its round's row (and a flagged death's, and League's)
 * shows a still of its moment before it is played, never an empty box. One
 * not made yet is asked for here, as the Clips page asks; once it lands, the
 * review page still showing that review is handed it (PUSH_CLIP_POSTERS) and
 * puts it on that clip where it stands, with no repaint.
 */
const reviewPosterWants = new Map();
function posterFor(id, name, atSec) {
  const url = clipPosters.dataUrl(id, name);
  if (url) return url;
  reviewPosterWants.set(`${id}/${name}`, { id, name });
  clipPosters.want(id, name, atSec);
  return null;
}
function reviewPostersLanded() {
  const shown = lastReviewShown && lastReviewShown.id ? lastReviewShown.id : null;
  const posters = [];
  for (const [key, w] of reviewPosterWants) {
    if (w.id !== shown) { reviewPosterWants.delete(key); continue; }
    const poster = clipPosters.dataUrl(w.id, w.name);
    if (!poster) continue;
    reviewPosterWants.delete(key);
    posters.push({ url: clipScheme.urlFor(w.id, w.name), poster });
  }
  if (posters.length) registry.sendTo('review', C.PUSH_CLIP_POSTERS, { id: shown, posters });
}
/*
 * PRACTICE'S POSTERS (9.1, the final critic): a mistake's clip on the
 * Practice page whose look kept no frame shows the same poster (practice.js
 * clipFor), asked for once here where none is made yet; once one lands, the
 * Practice page is told to ask again (it keeps a clip being watched across
 * the repaint). Meanwhile the page shows the map's art, dimmed, with a label.
 */
const practicePosterWants = new Set();
function practicePoster(id, name, atSec) {
  const url = clipPosters.dataUrl(id, name);
  if (url) return url;
  practicePosterWants.add(`${id}/${name}`);
  clipPosters.want(id, name, atSec);
  return null;
}
// `read`: a PUSH_REVIEWS goes with it, and the page asks again on that (9.2.3).
function practicePostersLanded(read) {
  if (!practicePosterWants.size) return;
  let landed = false;
  for (const key of practicePosterWants) {
    const cut = key.indexOf('/');
    if (clipPosters.dataUrl(key.slice(0, cut), key.slice(cut + 1))) { practicePosterWants.delete(key); landed = true; }
  }
  // Asked of a page that is gone or a clip that failed: let go, the next ask asks again.
  if (!landed) practicePosterWants.clear();
  if (landed && !read) registry.sendTo('practice', C.PUSH_PRACTICE, null);
}

function setReviewJump(id, round) {
  clearTimeout(reviewJumpTimer);
  reviewJump = id && Number.isInteger(round) && round > 0 ? { id, round, at: Date.now() } : null;
  if (reviewJump) reviewJumpTimer = setTimeout(() => { reviewJump = null; }, JUMP_MS);
}

/** Paint a review in the review window, whichever game it is from. */
function showReview(review) {
  if (!review) return;
  // A step that waited for the match goes first, never after this (pushLibrary).
  tellSteps();
  // Held as main has it, so the repaint paths still recognise what is on
  // screen; only the copy that leaves for the window is presented.
  lastReviewShown = review;
  const ch = review.kind === 'valorant' ? C.PUSH_VALORANT_REVIEW : C.PUSH_LOL_REVIEW;
  registry.broadcast(ch, present(review));
}

// ── The Valorant post-match review ───────────────────────────────────────────
/**
 * The engine says a match is over, or coaching was stopped mid match.
 *
 * THE WINDOW OPENS AT ONCE and fills in later. Riot publishes the match a few
 * minutes after it ends, so waiting for the scoreboard before showing anything
 * meant a player who had already queued again never saw their review. The
 * computed half (rounds, patterns) and the coach's read are ready now; the
 * scoreboard and the comparison against the player's own average land when
 * the tracker can verify it is THIS match, and the review repaints.
 */
function buildValorantReview(snap, tracker, extra) {
  const valorantReview = require('../shared/valorant-review');
  const ai = snap.ai || {};
  // THE ROLE IS RIOT'S AGENT'S once its record names one, the scoreboard's or
  // Riot's own line, as the review's agent is (game.agent), and the screen's
  // only before it. Since 8.4.4 the screen's agent is the engine's look at the
  // HUD, which no link holds to Riot's (match-link.js linkAgentOf): a Sova
  // locked where Riot has Jett graded the match on an Initiator's curves and
  // gave its baseline row an Initiator's role (historyEntry), so a Duelist's
  // next matches were held to the wrong average. With no agent locked, the
  // row had no role at all.
  const agent = (tracker && tracker.agent) || (extra && extra.riotMe && extra.riotMe.agent)
    || (snap.context && snap.context.agent);
  const role = agent ? agentData.getRole(agent) : null;
  const built = valorantReview.build({
    rounds: snap.rounds,
    context: snap.context,
    endedBy: snap.endedBy,
    ai: {
      // summary, never review: the server fills review with placeholder text
      // when the model fails, and that was painted as the coach's read.
      summary: ai.summary || null,
      rounds: ai.rounds || {},
      focus: ai.focus || null,
      // The counted mistake the focus is about, when the server names it (Nov 2026).
      focusKey: typeof ai.focusKey === 'string' ? ai.focusKey : null,
      study: Array.isArray(ai.study) ? ai.study : [],
    },
    tracker,
    role,
    // The rank band (rankBandNow), for the headshot line of the mistakes
    // (insights.js 'low-headshots'); none is Silver and Gold's line.
    rankBand: rankBandNow(),
    history: (extra && extra.history) || store.get('valorantHistory') || [],
    verification: extra && extra.verification,
    riotMe: extra && extra.riotMe,
    // Riot's name for the queue, so the review says Competitive or Unrated
    // rather than the screen's guess at the mode.
    queue: (extra && extra.queue) || (tracker && tracker.mode) || null,
    riotIdSet: (store.get('riotId') || '').includes('#'),
    linkMissing: (extra && extra.linkMissing) || false,
    // Both team comps from Riot's round record (8.5.0), agents only.
    comps: (extra && extra.comps) || null,
  });
  // narrativeComing: the first version, saved before the narrative call, says
  // nothing about the narrative rather than that it failed.
  built.aiUnavailable = !snap.ai && !(extra && (extra.narrativePending || extra.narrativeComing));
  built.narrativePending = !!(extra && extra.narrativePending);
  built.thin = !!ai.thin;
  // When the screen saw the match start (onValorantMatchEnded), for When you
  // play on Matches where Riot's own start is not linked (play-times.js).
  if (Number.isFinite(snap.watchedFrom) && snap.watchedFrom > 0) built.watchedFrom = snap.watchedFrom;
  // The Riot match this review is linked to, so no other review links it too.
  built.matchId = (tracker && tracker.matchId) || null;
  // Recording stopped mid match: the link rules above treat it as a part.
  built.stoppedLive = !!snap.stoppedLive;
  // From a recording the player imported (8.12): the file's base name only.
  if (snap.importRun) {
    built.imported = true;
    built.importedFile = snap.importRun.fileName;
    // Its own log folder, so deleting the import can take its frames too.
    built.importedLog = snap.importRun.log ? snap.importRun.log.id : null;
  }
  // What a later Riot link needs, kept only while Riot's record is missing:
  // a Riot ID added after this review's link gave up can still grade it
  // (riot-review.js, backfill.js).
  built.ledger = built.verified ? null : valorantReview.ledgerOf(snap);
  return { built, role };
}

/**
 * Riot's round by round record of a linked match, or null.
 *
 * Only ever called with a match fetchCoachedMatch has already VERIFIED as the
 * one this session watched, so a round list from someone else's game can never
 * be laid over this review. `idOf` says, as the request is about to go, the
 * Riot ID its review's link asks under, or null and nothing is asked
 * (linkIdOf): Settings' only for a caller that hands none over.
 */
async function riotRoundsFor(lm, idOf) {
  if (!lm || !lm.matchId) return null;
  const riotId = String((idOf ? await idOf() : store.get('riotId')) || '').trim();
  if (!riotId.includes('#')) return null;
  try {
    const { ok, data } = await api.get(
      // purpose=live: the one call verified against the recording, the only
      // one whose puuid the server may note (free-allowance.js linkMayNote).
      `/api/coach/match-rounds?matchId=${encodeURIComponent(lm.matchId)}&username=${encodeURIComponent(riotId)}&purpose=live`,
      authed, 30000);
    if (!ok || !data || data.error || !Array.isArray(data.perRound) || !data.perRound.length) {
      console.log('[review] no Riot round record:', (data && data.error) || 'no answer');
      return null;
    }
    // THE RECORD'S SHAPE, key names only (8.5.0, riot-rounds.js deeperShape),
    // to the debug log on each link: below the top level the only live
    // evidence of what HenrikDev's v4 record holds was four key lists, and the
    // next linked match shows the live keys with no call of its own.
    if (data.shape && typeof data.shape === 'object') {
      try { console.log(`[review] Riot round record shape: ${JSON.stringify(data.shape).slice(0, 4000)}`); } catch { /* the log only */ }
    }
    return data;
  } catch (e) {
    console.log('[review] Riot round record failed:', e.message);
    return null;
  }
}

/**
 * The coach's look at the deaths worth teaching: frames of each one, sent to
 * the server with the facts about it (death-forensics.js), and a cause from a
 * closed list back. Four deaths at most, one call each.
 *
 * Riot's verified deaths by default, timed by Riot's record against the
 * round's own clock (death-frames.js deathMoment). With `opts.source` 'screen'
 * (8.2), the deaths the screen saw in a review Riot's record never reached,
 * timed by when the screen read each one, and the server is told so: it then
 * claims no second and names no killer.
 *
 * THE LOOK SEES THE RECORDING (8.3.1). The clip of each moment is cut first,
 * while the match's recording is held (clipLooks), and the look is sent a few
 * stills of it around the death (recordingStills, clips.LOOK_AT) with their
 * seconds from it: on the real Sunset match the two frames the live read took
 * showed none of its four fights, and all four looks came back unclear. A
 * death with no clip (not recorded, Off, no AI log hold) is sent the read's
 * frames around it, as before. Only stills leave the PC.
 *
 * `opts.job` is the review the look is for, whose clips it cuts and keeps,
 * and `opts.stale` says when a newer look has taken over, which then keeps
 * its own (the screen's look is stale once Riot's begins).
 *
 * Returns { byRound: { n: { cause, what, better, frames, frameAt, framesFrom,
 * source, at, moment, clip } }, frames: { name: b64 } }: frames in time order,
 * frameAt each one's seconds from the death when the look knew it, framesFrom
 * 'recording' or 'reads', `at` when the first frame was taken, `moment` when
 * the death was. Empty, never an error, when there are no frames: the AI log
 * was off, or the deaths were in rounds the coach never saw.
 */
async function forensicsFor(rounds, snap, opts) {
  const source = opts && opts.source === 'screen' ? 'screen' : 'riot';
  const job = (opts && opts.job) || null;
  const stale = opts && typeof opts.stale === 'function' ? opts.stale : () => false;
  const empty = { byRound: {}, frames: {} };
  const log = snap.log;
  if (!log || !log.dir || !log.records.length) return empty;
  // The deaths the player flagged (8.13) are looked at and clipped first.
  const targets = job ? readFlags(job, rounds, snap) : [];
  const looks = deathFrames.looksFor(log.records, rounds, { from: snap.startedAt, to: snap.endedAt }, source, 4, targets.map((t) => t.n));
  const cut = job ? await clipLooks(job, looks, stale, targets) : new Map();
  if (stale()) return empty;
  if (job) noteFlagClips(job, targets, cut);
  // The highlights' clips (8.17), off Riot's record alone, cut in the same
  // step and before the recording goes, so it is never let go first.
  const lit = job && source === 'riot' ? await clipHighlights(job, rounds, snap, stale) : new Map();
  if (stale()) return empty;
  // Riot's look has its clips, the review's to keep: the recording goes now,
  // never held through the wait for a match in progress (recordingCut).
  if (job && source === 'riot') recordingCut(job, cut, lit);
  const stills = cut.size ? await recordingStills(job, looks, cut, source, stale) : new Map();
  if (stale()) return empty;
  // Riot's match id (8.5.0), the key to the match's own name set on the
  // server, for the look's name gate alone: Riot's look's, else the scoreboard's.
  const matchId = (opts && opts.matchId) || (job && job.tracker && job.tracker.matchId) || null;
  const looked = await askForensics(looks, stills, snap, source, log, matchId);
  // Refused for the cap (8.7): the review is saved locked, and no look is kept.
  // Nor the highlights' clips just cut (8.17): a locked review names none, so
  // nothing would play them while they counted against the cap. Every other
  // clip in its folder stays exactly as it did before them.
  if (looked.capped) {
    if (job) {
      lockReview(job);
      if (lit.size) dropHighlightClips(job, lit);
    }
    return empty;
  }
  if (stale()) return empty;
  if (job) keepLookClips(job, looked, cut, lit);
  return looked;
}

/*
 * THE DEATHS THE PLAYER FLAGGED (8.13, shared/death-flags.js). Each press is
 * read against the deaths as they stand, the screen's first and Riot's once
 * its record lands, so a flag follows its death. A flagged death is looked at
 * first, its clip is the longer one (clips.flagWindow) and is cut even where
 * no look can be taken, and it is kept whatever the look answers.
 */
function readFlags(job, rounds, snap) {
  if (!job || !Array.isArray(job.flagPresses) || !job.flagPresses.length) return [];
  const log = snap && snap.log;
  if (!log || !Array.isArray(log.records)) return [];
  const deaths = deathFrames.flagDeaths(log.records, rounds, { from: snap.startedAt, to: snap.endedAt });
  job.flags = deathFlags.merge(job.flags, deathFlags.resolve(job.flagPresses, deaths));
  const byRound = new Map(deaths.map((d) => [d.n, d]));
  // Each flag remembers its death's times: one Riot then says never happened
  // still gets its clip, cut from where the screen saw it.
  const out = [];
  for (const r of job.flags.rounds) {
    if (byRound.has(r.n)) r.target = byRound.get(r.n);
    if (r.target) out.push(r.target);
  }
  return out;
}

/** Each flagged death names the clip cut of it; none once the player chose Off. */
function noteFlagClips(job, targets, cut) {
  if (!job.flags) return;
  const off = !clips.cutsClips(store);
  const byRound = new Map((targets || []).map((t) => [t.n, t]));
  for (const r of job.flags.rounds) {
    if (off) { delete r.clip; delete r.clipDeath; continue; }
    const c = cut.get(r.n);
    if (!c) continue;
    const t = byRound.get(r.n);
    r.clip = c.name;
    r.clipDeath = t ? clips.deathInClip(t.moment, c.startWall) : null;
  }
}

/** A review the coach may not look at (no games left) still keeps what was flagged. */
async function flagsOnly(job, rounds, snap, stale) {
  const targets = readFlags(job, rounds, snap);
  if (!job.flags || !job.flags.rounds.length) return false;
  const cut = await clipLooks(job, [], stale, targets);
  if (stale()) return false;
  noteFlagClips(job, targets, cut);
  const names = deathFlags.clipNames(job.flags);
  keepOnly(job.id, names);
  if (names.length) applyClipCap();
  return true;
}

/*
 * FURTHER EXPLAIN (8.13, services/death-explain.js), asked from a death's row,
 * and for a flagged death by itself once its review's work is done.
 */
let deathExplainer = null;
function explainer() {
  if (!deathExplainer) {
    deathExplainer = createDeathExplain({
      get: (id) => reviewStore.get(id),
      frame: (id, name) => reviewStore.frame(id, name),
      logFrames: explainLogFrames,
      post: (body) => api.post(API.DEATH_EXPLAIN, body, authed, 45000),
      save: saveExplain,
      sealed: () => matchInProgress() || !!mainWindow.current().sealed,
      language: () => store.get('language'),
      rankBand: () => rankBandNow(),
      now: () => Date.now(),
    });
  }
  return deathExplainer;
}

/*
 * THE NARRATIVE OWED, ASKED AGAIN (9.4.1, services/narrative-retry.js), made
 * where it is first used. When this process started is the session a
 * screen-only body is asked in (its side file says which), and when a match
 * of any game last began is read off the seal's tick (noteMatchBegun): a
 * screen-only ask after one would land on that match's game.
 */
const OWED_SESSION = Date.now();
let matchBegunAt = 0;
let matchWasOn = false;
let matchOnStartedAt = null;
function noteMatchBegun() {
  const on = matchInProgress();
  // A match begun straight over the last one (the engine's next-match,
  // closeUnendedMatch) never reads as off between the two: the seal stays on
  // and only the engine's matchStartedAt moves. Read as on and off alone, the
  // second match never began here, and a screen-only ask of the first one's
  // review was let through after it, to land on the second's game.
  const started = on && engine instanceof CoachingEngine ? engine.matchStartedAt : null;
  if (on && (!matchWasOn || started !== matchOnStartedAt)) matchBegunAt = Date.now();
  matchWasOn = on;
  matchOnStartedAt = started;
}
let narrativeRetryOne = null;
function narrativeRetry() {
  if (narrativeRetryOne) return narrativeRetryOne;
  narrativeRetryOne = createNarrativeRetry({
    get: (id) => reviewStore.get(id),
    list: () => reviewStore.list('valorant'),
    owedOf: (id) => reviewStore.owedOf(id),
    dropOwed: (id) => reviewStore.dropOwed(id),
    saveMark: saveOwedMark,
    // As openReviewById shows one, its frames with it, and never over a match.
    show: (id) => {
      if (!lastReviewShown || lastReviewShown.id !== id || matchInProgress() || windowSealed()) return;
      const e = reviewStore.get(id);
      if (e && e.review) showReview(withFrames(e.review));
    },
    post: (body) => api.post(API.MATCH_REVIEW, body, authed, 60000),
    // purpose=fill: the round record asked again for its name set, never a puuid noted (free-allowance.js linkMayNote).
    refreshNames: async (matchId, riotId) => {
      const id = String(riotId || '').trim();
      if (!matchId || !id.includes('#')) return false;
      const res = await api.get(`/api/coach/match-rounds?matchId=${encodeURIComponent(matchId)}`
        + `&username=${encodeURIComponent(id)}&purpose=fill`, authed, 30000);
      return !!(res && res.ok && res.data && !res.data.error);
    },
    sealed: () => matchInProgress() || windowSealed() || sealHeld,
    // The backfill or a review's own job at work, Ask Coach's rule (askCoach busy).
    busy: () => !!backfill.running || [...reviewJobs.values()].some((j) => j && !j.cancelled && !j.finished),
    unfinished: (id) => [...reviewJobs.values()].some((j) => j && j.id === id && !j.cancelled && !j.finished),
    held: (id) => savesHeld.has(id),
    matchBegunSince: (t) => matchBegunAt > t,
    sessionStart: () => OWED_SESSION,
    accountId: () => gamesToast.whoOf(account.cached()),
    hasAuth: () => account.hasAuth(),
    lastHenrikAt: () => backfill.lastCall || 0,
    now: () => Date.now(),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    log: (...a) => console.log(...a),
  });
  return narrativeRetryOne;
}

/**
 * An owed review's mark saved, or its narrative once it came (9.4.1): at
 * store level, as Ask Coach's fill saves (saveFilled), since nothing graded
 * changes. Never for a review the player deleted, nor one whose delete is
 * tried (savesHeld): saved over the copy on disk, it would replace the newer
 * version waiting there, saveExplain's old bug. False when not saved.
 */
function saveOwedMark(entry) {
  if (!entry || !entry.id || reviewStore.buried(entry.id) || savesHeld.has(entry.id)) return false;
  try {
    if (!reviewStore.save({ id: entry.id, game: entry.game, at: entry.at, review: entry.review })) return false;
  } catch (e) {
    console.warn('[narrative] the review was not saved:', e.message);
    return false;
  }
  breakdownCache.clear();
  pushLibrary(C.PUSH_REVIEWS, { id: entry.id, game: entry.game });
  return true;
}

/** The launch's ask of every review still owed (9.4.1), put off again while a match or a review's work holds it. */
let owedTimer = null;
function owedAtLaunch() {
  owedTimer = null;
  narrativeRetry().sweep('launch').then((got) => {
    if (got && (got.why === 'busy' || got.why === 'match') && surfacesUp && !owedTimer) owedTimer = setTimeout(owedAtLaunch, OWED_LAUNCH_MS);
  }).catch((e) => console.log('[narrative] the launch ask failed:', e.message));
}

/** The AI log's two frames around a death, base64, while the log still keeps them. */
function explainLogFrames(review, card) {
  const scope = aiLogScopeOf(reviewLogEntry(review, review.at));
  if (!scope) return [];
  const m = aiLogStore.matchRecords(aiLogRoot(), scope);
  if (!m) return [];
  const r = card.riot || {};
  const recs = deathFrames.framesFor(m.records,
    { n: card.n, died: true, verified: !!card.verified, deathSec: r.sec, afterPlant: !!r.afterPlant }, { from: scope.from, to: scope.to });
  const out = [];
  for (const rec of recs) {
    try { out.push(fs.readFileSync(path.join(m.dir, rec.frame)).toString('base64')); } catch { /* gone */ }
  }
  return out;
}

function saveExplain(id, n, answer) {
  const e = reviewStore.get(id);
  if (!e || !e.review) return;
  // WHILE ITS DELETE IS TRIED (9.2.3, holdWorkOf): a newer version than the
  // one on disk may wait (savesHeld, a job's repaint with Riot's record), and
  // the answer goes onto that one. Built on the copy on disk, it took the
  // waiting version's place, which was lost once the delete did not take.
  const waiting = savesHeld.get(id);
  const base = waiting && waiting.review ? waiting.review : e.review;
  const next = { ...base, deathExplains: { ...(base.deathExplains || {}), [n]: answer } };
  for (const job of reviewJobs.values()) if (job.id === id) job.explains = next.deathExplains;
  saveReview(next, e.game);
  // Only its row changes: a repaint of the page would stop a clip being watched.
  if (lastReviewShown && lastReviewShown.id === id) lastReviewShown = { ...lastReviewShown, deathExplains: next.deathExplains };
  registry.broadcast(C.PUSH_DEATH_EXPLAIN, { id, n, explain: require('../shared/plain-text').scrubText({ ...answer }) });
}

async function explainFlagged(job) {
  const rounds = job.flags ? job.flags.rounds.filter((r) => !r.noDeath) : [];
  if (job.locked || !rounds.length) return;
  for (const r of rounds) {
    if (!(await afterMatch(() => job.cancelled))) return;
    const got = await explainer().explain(job.id, r.n);
    if (got && got.error === 'locked') return;
  }
}

/**
 * The look's call to the server, from the stills of the recording where there
 * are some and the read's frames elsewhere. Since 8.5.0 it sends Riot's match
 * id, for the server's name gate (the match's own name set), and keeps what a
 * look asked with variant b also says: its judgement of the fight, the one
 * thing its better play changes, and the prompt it was asked with
 * (valorant-review.js lookJudgement), which a cause's trend is held to.
 */
async function askForensics(looks, stills, snap, source, log, matchId) {
  const empty = { byRound: {}, frames: {} };
  const deaths = [];
  const kept = {};
  for (const look of looks) {
    const r = look.round;
    const moment = clips.momentOf(look);
    const imgs = [];
    const names = [];
    let frameAt = [];
    let framesFrom = 'reads';
    const shot = stills.get(r.n);
    if (shot && shot.length) {
      framesFrom = 'recording';
      shot.forEach((s, k) => {
        const name = clips.stillName(r.n, k + 1, s.at);
        if (!name) return;
        const b64 = s.jpeg.toString('base64');
        imgs.push(b64);
        names.push(name);
        frameAt.push(s.at);
        kept[name] = b64;
      });
    } else {
      look.frames.forEach((rec, i) => {
        try {
          const b64 = fs.readFileSync(path.join(log.dir, rec.frame)).toString('base64');
          const name = look.names[i];
          imgs.push(b64);
          names.push(name);
          kept[name] = b64;
          if (Array.isArray(look.frameAt) && Number.isFinite(look.frameAt[i])) frameAt.push(look.frameAt[i]);
        } catch {}
      });
    }
    if (!imgs.length) continue;
    // Each frame's seconds from the death, where the look knows when the death
    // was: Riot's, or the stills, which are taken at seconds from the moment.
    if (frameAt.length !== names.length) frameAt = null;
    // A ledger row carries none of Riot's facts, so a look from the screen
    // sends its round, side, spot and plant alone.
    deaths.push({
      n: r.n, side: r.side, sec: r.deathSec, killer: r.killerAgent, weapon: r.weapon,
      firstDeath: r.firstDeath, traded: r.traded, alive: r.aliveAtDeath,
      planted: r.planted, afterPlant: r.afterPlant, spot: r.deathSpot, frames: imgs, names,
      gap: framesFrom === 'recording' ? null : look.gap,
      frameAt, framesFrom,
      // The round record at the death (8.8, valorant-verify.js recordExtras),
      // Riot's look only and only where the record had it: Riot's callout,
      // the team's buy and the nearest teammate (death-forensics.js recordOf).
      // Dead to their own hand or a teammate's (the review truth audit, Nov
      // 2026), Riot's look only: no enemy killed them, so the look's killer
      // gate drops a line naming one (death-forensics.js noEnemyOf).
      ...(source === 'riot' && r.died && (r.deathBy === 'self' || r.deathBy === 'mate') ? { deathBy: r.deathBy } : {}),
      ...(source === 'riot' && r.died && r.deathBy && r.deathSpike === true ? { deathSpike: true } : {}),
      ...(source === 'riot' && r.riotSpot ? { place: r.riotSpot } : {}),
      // A side short of five, or not ruled out (9.2.3, riot-rounds.js
      // unevenRounds), Riot's look only: the server tells the look no
      // standing of it (death-forensics.js buildPrompt). `alive` stays.
      ...(source === 'riot' && r.uneven === true ? { uneven: true } : {}),
      ...(source === 'riot' && r.buy ? { buy: r.buy } : {}),
      ...(source === 'riot' && (r.mateNear === 'close' || r.mateNear === 'far') ? { mate: r.mateNear } : {}),
      // THE ROUND BEFORE THE DEATH (the context audit, Nov 2026): Riot's kill
      // feed of the round, the plant's moment and site and how it ended, Riot's
      // look only, so the server tells the look the half minute that led to the
      // death (death-forensics.js recordOf, round-situation.js lead). Sides,
      // agents, guns and callouts only, as valorant-verify.js kept them.
      ...(source === 'riot' && Array.isArray(r.feed) && r.feed.length ? { feed: r.feed } : {}),
      ...(source === 'riot' && typeof r.riotPlantMs === 'number' ? { plantSec: Math.round(r.riotPlantMs / 100) / 10 } : {}),
      ...(source === 'riot' && r.plantSite ? { plantSite: r.plantSite } : {}),
      ...(source === 'riot' && typeof r.end === 'string' && r.end ? { end: r.end } : {}),
      // When the first frame was taken, for the eye at that moment, and when
      // the death itself was: kept here, never sent.
      at: framesFrom === 'recording' && Number.isFinite(moment) ? Math.round(moment + frameAt[0] * 1000) : look.at,
      moment,
    });
  }
  if (!deaths.length) return empty;
  try {
    // The rank band (8.8, rankBandNow), sent only when one is known.
    const band = rankBandNow();
    const body = {
      // From the screen, only an agent the engine locked off the player's own
      // HUD, two answers on buy phase frames (lookForAgent), the rule every
      // guard keeps: one detected while spectating named a teammate, and the
      // ability gate would then pass that teammate's kit as the player's.
      // Riot's look is handed Riot's agent.
      agent: source === 'screen' && !snap.context.agentConfirmed ? null : snap.context.agent,
      map: snap.context.map, language: snap.context.language || 'en',
      source,
      ...(typeof matchId === 'string' && matchId ? { matchId } : {}),
      ...(band ? { rankBand: band } : {}),
      deaths: deaths.map(({ names, at, moment, frames, frameAt, framesFrom, ...d }) => {
        if (!frameAt) return { ...d, frames };
        // The last frame before the death and the first after it lead, as the
        // two a server from before 8.3.1 keeps and reads (look-stills.js).
        const order = lookStills.sendOrder(frameAt);
        return { ...d, frames: order.map((i) => frames[i]), frameAt: order.map((i) => frameAt[i]), framesFrom };
      }),
    };
    const { ok, status, data } = await api.post(API.DEATH_FORENSICS, body, snap.importRun ? snap.importRun.auth : authed, 60000);
    if (status === 402 && data && data.error === 'cap') return { ...empty, capped: true };
    if (!ok || !data || !Array.isArray(data.deaths)) {
      console.log('[review] death forensics unavailable:', (data && data.error) || 'no answer');
      return empty;
    }
    const out = { byRound: {}, frames: {} };
    for (const f of data.deaths) {
      const d = deaths.find((x) => x.n === f.n);
      if (!d || f.failed) continue;
      out.byRound[f.n] = {
        cause: f.cause, what: f.what || null, better: f.better || null, frames: d.names,
        ...(d.frameAt ? { frameAt: d.frameAt } : {}), framesFrom: d.framesFrom,
        source, at: typeof d.at === 'number' ? d.at : null, moment: typeof d.moment === 'number' ? d.moment : null,
        // The fight, the change and the prompt (8.5.0): the look's own, the
        // reply's variant where the look names none. A server from before
        // names none, and its looks were asked with a.
        ...require('../shared/valorant-review').lookJudgement({ ...f, variant: f.variant || data.variant }),
      };
      for (const name of d.names) out.frames[name] = kept[name];
    }
    console.log(`[review] death forensics${source === 'screen' ? ' from the screen' : ''}: `
      + `${Object.entries(out.byRound).map(([n, f]) => `R${n} ${f.cause} (${f.frames.length} ${f.framesFrom === 'recording' ? 'from the recording' : 'read'})`).join(', ')}`);
    return out;
  } catch (e) {
    console.log('[review] death forensics failed:', e.message);
    return empty;
  }
}

/*
 * NEVER WHILE A MATCH IS BEING PLAYED (8.3.1). Decoding a clip is work for the
 * PC, and the look waits for the match in progress to end before it takes its
 * stills: Riot publishes a match 90 s to four minutes after it, by which time
 * the next one may be under way. Nobody sees the review mid match, so the
 * wait costs nothing on screen. An hour at most, the holds' own limit
 * (aiLogStore.HOLD_MAX_MS); past it, or with the review withdrawn, the read's
 * frames are sent.
 */
const AFTER_MATCH_MAX_MS = 60 * 60 * 1000;
const AFTER_MATCH_POLL_MS = 2000;
async function afterMatch(stop) {
  const end = Date.now() + AFTER_MATCH_MAX_MS;
  let said = false;
  while (matchInProgress()) {
    if (stop() || Date.now() > end) return false;
    if (!said) { said = true; console.log('[review] a match is being played: the look waits for it to end'); }
    await new Promise((resolve) => setTimeout(resolve, AFTER_MATCH_POLL_MS));
  }
  return !stop();
}

/**
 * The stills of each clipped moment (look-stills.js): from the clip kept
 * beside the review, at clips.LOOK_AT's seconds from the death, decoded in the
 * frames page (windows/frames-window.js), opened for this and closed after it,
 * never while a match is in progress. Map n -> [{ at, jpeg }], for the deaths
 * that got any.
 *
 * None once the player chose Off meanwhile (cutsClips): the look is then sent
 * the read's frames, as a look taken after Off is, and keeps no clip
 * (keepLookClips).
 */
async function recordingStills(job, looks, cut, source, stale) {
  const out = new Map();
  const offsets = clips.LOOK_AT[source === 'screen' ? 'screen' : 'riot'];
  const prof = (CAPTURE.profiles && CAPTURE.profiles.standard) || { targetW: 1280, targetH: 720, jpegQuality: 70 };
  const off = () => !clips.cutsClips(store);
  const stop = () => job.cancelled || stale() || off();
  let page = null;
  const t0 = Date.now();
  try {
    for (const look of looks) {
      const c = cut.get(look.round.n);
      // Riot's look only around Riot's own death on the wall clock, the
      // screen's around its read of it (clips.stillsMomentOf); a death with
      // neither is sent the read's frames.
      const moment = clips.stillsMomentOf(look, source);
      if (!c || !Number.isFinite(c.startWall) || !Number.isFinite(moment)) continue;
      if (matchInProgress() && page) { page.close(); page = null; }
      if (!(await afterMatch(stop))) break;
      let bytes = null;
      try { bytes = fs.readFileSync(reviewStore.clipFile(job.id, c.name)); } catch { bytes = null; }
      if (!bytes) continue;
      if (!page) {
        try { page = await require('./windows/frames-window').open(); } catch (e) {
          console.log('[review] the frames page did not open:', e.message);
          break;
        }
      }
      const got = await lookStills.stillsOf({
        bytes, startWall: c.startWall, moment, offsets, decode: (j) => page.decode(j),
        size: { width: prof.targetW, height: prof.targetH, quality: prof.jpegQuality / 100 },
      });
      if (got.length) out.set(look.round.n, got);
    }
  } finally {
    if (page) page.close();
  }
  if (off()) {
    console.log(`[review] ${job.id}: Off was chosen while the look was out, no stills from the recording`);
    return new Map();
  }
  if (cut.size) {
    console.log(`[review] ${job.id}: stills from the recording for ${out.size} of ${cut.size} clipped deaths`
      + ` (${[...out.values()].reduce((n, s) => n + s.length, 0)} frames, ${Date.now() - t0} ms)`);
  }
  return out;
}

/**
 * THE COACH'S LOOK WHEN RIOT'S RECORD IS NOT COMING (8.2). Frames reached a
 * review only through Riot's verified deaths, so a review Riot's record never
 * reached showed no picture, though the AI log kept the frames around every
 * death the screen registered. Those deaths are looked at instead
 * (forensicsFor with source 'screen'), and the review repaints with them,
 * its frames saved beside it as Riot's looks are.
 *
 * ONCE A REVIEW, NEVER OVER RIOT'S. It runs right after the narrative when no
 * Riot ID is set, since nothing will say when the player died, and otherwise
 * when the link gives up without Riot's rounds (done() in linkRiotRecord), and
 * always before the review's frames are let go, because it reads them off
 * disk. A look from Riot's record that lands first, or while this one is out,
 * is the one kept.
 */
function screenLook(job) {
  if (!job.screenLook) {
    job.screenLook = lookFromScreen(job).catch((e) => console.log('[review] the look from the screen failed:', e.message))
      // From the screen alone, the look is the review's last step (8.4.1).
      .then(() => { job.screenLooked = true; noteWork(job); });
  }
  return job.screenLook;
}

async function lookFromScreen(job) {
  // BEGUN WHILE ITS MATCH'S DELETE IS TRIED (9.2.3, goOn: its link given up
  // in those seconds): its clips are cut and the model asked only for a
  // match kept.
  if (job.held && !(await goOn(job))) return;
  const snap = job.snap;
  // Locked, nothing is asked of the model, and a flagged death keeps its clip.
  if (job.locked && !job.cancelled && !job.riotLooked) {
    const kept = await flagsOnly(job, snap.rounds, snap, () => job.cancelled || job.riotBusy || job.riotLooked);
    if (kept && !job.cancelled && !job.riotBusy && !job.riotLooked) {
      repaintReview(job, buildValorantReview(snap, job.tracker || null,
        { history: job.history, linkMissing: job.linkMissing || false }).built);
    }
    return;
  }
  if (job.cancelled || job.riotLooked || job.locked) return;
  // Told Riot's agent once the scoreboard has linked and only its rounds never
  // came, the agent the review names (game.agent): since 8.4.4 the screen's is
  // the engine's look at the HUD, which no link holds to Riot's, and the
  // look's ability gate would pass that agent's kit as the player's.
  const riotAgent = job.tracker && typeof job.tracker.agent === 'string' && job.tracker.agent ? job.tracker.agent : null;
  const seen = riotAgent ? { ...snap, context: { ...snap.context, agent: riotAgent, agentConfirmed: true } } : snap;
  // Its clips are cut and kept by the look itself, never over Riot's look,
  // which is the one kept whenever it lands.
  const looked = await forensicsFor(snap.rounds, seen,
    { source: 'screen', job, stale: () => job.cancelled || job.riotBusy || job.riotLooked });
  // Riot's rounds landed while this look was out. Theirs is painted, and if it
  // fails after all, the link's end looks again.
  if (job.riotBusy) { job.screenLook = null; return; }
  // A flagged death's clip is named on the review even when no look came back.
  if (job.cancelled || job.riotLooked
    || (!Object.keys(looked.byRound).length && !deathFlags.clipNames(job.flags).length)) return;
  // On the ledger's own rows, so a version built after this one (a scoreboard
  // linked late) still carries the looks. Riot's reconcile builds its rounds
  // afresh and keeps none of them.
  for (const r of snap.rounds) if (looked.byRound[r.n]) r.forensics = looked.byRound[r.n];
  // Built as the version on screen was: its scoreboard if one linked, and the
  // reason Riot's record is missing if the link gave up.
  repaintReview(job, buildValorantReview(snap, job.tracker || null,
    { history: job.history, linkMissing: job.linkMissing || false }).built, looked.frames);
}

/**
 * THE CLIPS OF A LOOK'S MOMENTS (8.3): cut out of the match's recording while
 * its hold still keeps the pages (let go once Riot's look has cut its clips,
 * recordingCut, or else when the link is done, releaseMatchHolds),
 * kept beside the review (review-store.js saveClip), and named on the look
 * (`clip`), which its card then plays. 11 seconds before each death to 4
 * after it (shared/clips.js), six a review at most, then the cap. Since 8.3.1
 * they are cut BEFORE the look is sent, which takes its stills from them
 * (recordingStills), and named once it answers (keepLookClips).
 *
 * A match the recorder did not record (Off, given up as busy, a PC with no
 * hardware encoder, a death before the recording began) has no clip, and its
 * moments show their frames as they always have.
 *
 * NOR ONCE THE PLAYER CHOSE OFF, whatever the recorder still holds of a match
 * already played (shared/clips.js cutsClips): recorder.js lets its recordings
 * go when it is told of Off, and this holds where it was not. Riot's look
 * landing minutes after Off cut its clips out of the match's held recording
 * and kept them beside the review.
 *
 * ONE LOOK'S CLIPS AT A TIME, a review's later look after its earlier one,
 * and only while that look is still the one the review will keep (`stale`):
 * the screen's look and Riot's could otherwise both be cutting, the screen's
 * finishing last, and the review keeping Riot's cards with the screen's clips
 * in place of theirs. The last look's are the ones kept, and a clip an earlier
 * look cut of a round this one did not choose goes (keepClips).
 *
 * Resolves Map n -> { name, startWall }: the clips cut, and where each one's
 * own 0 is on the wall clock.
 */
function clipLooks(job, looks, stale, targets) {
  const run = () => cutLookClips(job, looks, stale, targets);
  const cut = (job.clipping || Promise.resolve()).then(run, run)
    .catch((e) => { console.log('[clips] the clips could not be cut:', e.message); return new Map(); });
  job.clipping = cut;
  return cut;
}

async function cutLookClips(job, looks, stale, targets) {
  const cut = new Map();
  const flagged = new Map((targets || []).map((t) => [t.n, t]));
  if (stale()) return cut;
  // Off: nothing is cut. The look is still the review's last, so its cards
  // name no clip, and an earlier look's clips go once it answers, as they do
  // when the recording holds none of this one's moments.
  const off = () => !clips.cutsClips(store);
  if (off()) {
    console.log(`[clips] ${job.id}: Off was chosen, no clip cut`);
    return cut;
  }
  const looked = new Set((looks || []).map((l) => l.round.n));
  const wanted = (looks || [])
    // From no earlier than its round's barriers, its stills inside (clips.lookWindow, 8.4.1).
    // A flagged death's is the longer one, its stills inside too (8.13).
    .map((l) => ({ key: l.round.n, name: clips.roundClip(l.round.n), moment: clips.momentOf(l),
      window: (flagged.has(l.round.n) && clips.flagWindow(flagged.get(l.round.n))) || clips.lookWindow(l) }))
    // And a flagged death no look could be taken of still gets its clip.
    .concat([...flagged.values()].filter((t) => !looked.has(t.n)).map((t) => ({ key: t.n, name: clips.roundClip(t.n),
      moment: Number.isFinite(t.moment) ? t.moment : t.read, window: clips.flagWindow(t) })))
    .filter((l) => l.name && Number.isFinite(l.moment))
    // Flagged first, so the limit of six can never drop one.
    .sort((a, b) => Number(flagged.has(b.key)) - Number(flagged.has(a.key)) || a.key - b.key);
  if (!wanted.length) return cut;
  // The recording let go once Riot's look had cut its clips (recordingCut):
  // a look after it takes those clips, the rounds it wants that they are of,
  // and asks the recorder for nothing.
  if (job.recordingLetGo) {
    for (const l of wanted) {
      const c = job.clipsCut && job.clipsCut.get(l.key);
      if (c && reviewStore.hasClip(job.id, c.name)) cut.set(l.key, c);
    }
    console.log(`[clips] ${job.id}: ${cut.size} of ${wanted.length} moments already clipped, the recording let go`);
    return cut;
  }
  let r = { kept: [], tried: 0, missed: 0 };
  try {
    r = await reviewClips.cutClips({
      looks: wanted, max: clips.MAX_CLIPS,
      // An imported recording's clips come out of its file (import-video.js).
      cut: (from, to, at) => (job.importRun ? job.importRun.cut(from, to, at) : recorder.cutClip(from, to, at)),
      // Never a clip the player deleted while the review was improved (9.2.2, deleteClip).
      save: (name, bytes) => !stale() && !playerDeleted(job, name) && reviewStore.saveClip(job.id, name, bytes) > 0,
      // Off chosen while they are cut: the ones kept stay named, no more.
      stopped: () => stale() || off(),
    });
  } catch (e) {
    console.log('[clips] the clips could not be cut:', e.message);
    return cut;
  }
  for (const k of r.kept) cut.set(k.key, { name: k.name, startWall: k.startWall });
  console.log(`[clips] ${job.id}: ${r.kept.length} of ${wanted.length} moments clipped`
    + `${r.missed ? `, ${r.missed} not in the recording` : ''} (${Math.round(r.kept.reduce((n, k) => n + k.bytes, 0) / 1024)} KB)`);
  return cut;
}

/**
 * THE CLIPS OF A MATCH'S HIGHLIGHTS (8.17, shared/clips.js HIGHLIGHTS). The
 * player got a 3K and nothing of it was kept: only deaths were ever cut. Each
 * round Riot's record proves a highlight with kills (an ace, a 4K, a clutch
 * won, a 3K, a 2K, filled in that order, then the earlier round,
 * clips.MAX_HIGHLIGHT_CLIPS a review apart from its deaths') is cut as one
 * clip of its kills, the dead time between them left out (recorder.cutJoined),
 * kept as h<n>-clip.mkv with where each kill and each cut falls in it, and
 * named on its round's card once the look answers (keepLookClips, riotLook).
 *
 * Riot's look alone, which knows every kill to the millisecond: a kill is
 * timed exactly as its round's death is, the round's barriers read off its
 * clocked frames plus Riot's milliseconds (death-frames.js killMoments). A
 * round with no drop, or a planted one without Riot's plant time, has no
 * highlight clip, and its highlight on the Moments page shows none and says
 * nothing about one. The rules that stop a death's clip stop these too:
 * Off, a locked review, a look no longer the review's (`stale`), and the
 * recording let go, after which a later look takes the clips cut here and
 * asks the recorder for nothing. Chained on the same queue as the looks'
 * clips (job.clipping), one clip at a time.
 *
 * Resolves Map n -> { name, length, kills, cuts }.
 */
function clipHighlights(job, rounds, snap, stale) {
  const run = () => cutHighlightClips(job, rounds, snap, stale);
  const cut = (job.clipping || Promise.resolve()).then(run, run)
    .catch((e) => { console.log('[clips] the highlights could not be cut:', e.message); return new Map(); });
  job.clipping = cut;
  return cut;
}

async function cutHighlightClips(job, rounds, snap, stale) {
  const cut = new Map();
  const off = () => !clips.cutsClips(store);
  if (stale() || off() || job.locked) return cut;
  if (job.recordingLetGo) {
    for (const [n, h] of job.highlightsCut || []) if (reviewStore.hasClip(job.id, h.name)) cut.set(n, h);
    return cut;
  }
  const log = snap && snap.log;
  if (!log || !Array.isArray(log.records) || !log.records.length) return cut;
  const window = { from: snap.startedAt, to: snap.endedAt };
  const timed = new Map();
  for (const r of rounds || []) {
    if (!r || !r.verified || clips.highlightRank(r) === null) continue;
    const km = deathFrames.killMoments(log.records, r, window);
    if (km) timed.set(r.n, km);
  }
  const wanted = clips.pickHighlights((rounds || []).filter((r) => r && timed.has(r.n)), clips.MAX_HIGHLIGHT_CLIPS)
    .map((r) => {
      const km = timed.get(r.n);
      const w = clips.killWindows(km.kills, km.drop);
      return w ? { key: r.n, name: clips.highlightClip(r.n), windows: w.windows, kills: km.kills } : null;
    })
    .filter((h) => h && h.name);
  if (!wanted.length) return cut;
  let r = { kept: [], tried: 0, missed: 0 };
  try {
    r = await reviewClips.cutHighlights({
      highlights: wanted, max: clips.MAX_HIGHLIGHT_CLIPS,
      // An imported recording's pieces come out of its file (import-video.js).
      cut: (windows, kills) => (job.importRun
        ? (typeof job.importRun.cutJoined === 'function' ? job.importRun.cutJoined(windows, kills) : null)
        : recorder.cutJoined(windows, kills)),
      // Never a clip the player deleted while the review was improved (9.2.2, deleteClip).
      save: (name, bytes) => !stale() && !playerDeleted(job, name) && reviewStore.saveClip(job.id, name, bytes) > 0,
      stopped: () => stale() || off(),
    });
  } catch (e) {
    console.log('[clips] the highlights could not be cut:', e.message);
    return cut;
  }
  for (const k of r.kept) cut.set(k.key, { name: k.name, ...k.marks });
  console.log(`[clips] ${job.id}: ${r.kept.length} of ${wanted.length} highlights clipped`
    + `${r.missed ? `, ${r.missed} not in the recording` : ''} (${Math.round(r.kept.reduce((n, k) => n + k.bytes, 0) / 1024)} KB)`);
  return cut;
}

/**
 * The highlight clips in `lit` taken off the review's folder, and no other (8.17).
 * What it keeps is read off the disk, so a clip an earlier keepOnly is still
 * trying to delete (held a moment, clipsGoing) is not kept again (9.2.2):
 * named here, the retry let go of it, and that clip, which no look names,
 * stayed on disk until some later keepOnly.
 */
function dropHighlightClips(job, lit) {
  const going = new Set([...lit.values()].map((h) => h.name));
  const leaving = clipsGoing(job.id);
  job.highlights = new Map();
  job.highlightsCut = new Map();
  keepOnly(job.id, reviewStore.clipsOf(job.id).map((c) => c.name).filter((n) => !going.has(n) && !leaving.has(n)));
}

/*
 * THE RECORDING GOES ONCE RIOT'S LOOK HAS CUT ITS CLIPS (8.3.1). Its stills are
 * decoded from those clips beside the review (recordingStills), never from the
 * recording, and they wait for a match in progress to end (afterMatch): held
 * to the link's end, the match before's recording, about 1.6 GB at 1080p, was
 * kept through the whole of the next one. Never before its clips are cut, and
 * never for a look that may still cut: Riot's is the look a review keeps, a
 * look before it has cut already (clipLooks runs one at a time), and a look
 * after it (Riot's again after a failure, the screen's if Riot's never
 * finished) takes the clips cut here (cutLookClips). The AI log's frames stay
 * held to the link's end, for a death with no clip.
 */
function recordingCut(job, cut, lit) {
  job.clipsCut = new Map(cut);
  // And the highlights' (8.17), which a look after it takes the same way.
  job.highlightsCut = new Map(lit || []);
  if (job.recordingLetGo) return;
  job.recordingLetGo = true;
  // Kept whole first when Settings says so (releaseRecording, given the job).
  releaseRecording(job.recording, job);
  job.recording = null;
  console.log(`[clips] ${job.id}: Riot's look has its clips, the match's recording is let go`);
}

/**
 * The look answered: each death it looked at names its clip, and the review
 * keeps those clips and no others (an earlier look's, a round the server
 * failed on, or every one when the look failed or Off was chosen). Then the
 * cap.
 *
 * OFF CHOSEN WHILE THE LOOK WAS OUT keeps none either (cutsClips, asked again
 * here). Its clips were cut before it was sent, and it can wait out a whole
 * match for its stills: asked only before the cut, Off chosen between matches
 * while Riot's look waited, or while the server answered, left its clip
 * beside the review and named on its card, where 8.3.0, cutting after the
 * look, kept none.
 */
function keepLookClips(job, looked, cut, lit) {
  const names = [];
  const off = !clips.cutsClips(store);
  for (const [n, f] of Object.entries((looked && looked.byRound) || {})) {
    const c = off ? null : cut.get(Number(n));
    // And where in it the moment the look's frames are timed against falls, for its player (8.4.4).
    if (c && f) { f.clip = c.name; f.clipDeath = reviewClips.lookDeathInClip(f, c.startWall); names.push(c.name); }
  }
  // The highlights' clips (8.17), Riot's look's alone, named on their cards
  // by riotLook (job.highlights); a look from the screen keeps none of them.
  job.highlights = off ? new Map() : new Map(lit || []);
  for (const h of job.highlights.values()) names.push(h.name);
  // A flagged death's clip stays whatever the look said of it (8.13).
  if (!off) names.push(...deathFlags.clipNames(job.flags));
  keepOnly(job.id, names);
  if (names.length) applyClipCap();
}

/**
 * THE CAP ON EVERY CLIP TOGETHER (Settings: 5, 10, 20 or 50 GB, 10 by
 * default). Past it the oldest reviews lose their clips first and keep their
 * frames and facts, and each says its clip was cleared for space
 * (review-store.js capClips).
 */
let clipCapSeen = clips.capGB(store.get('clipCapGB'));
let capRetry = null;
// The clips the cap's last pass meant to delete that would not go yet, [{ id, names }]
// (review-store.js capClips out.held): the only ones its retry lets go of.
let capHeld = [];
/*
 * A CLIP HELD FOR GOOD NEVER HOLDS THE CAP FOR GOOD (9.2.2). The cap stops at
 * a held clip rather than take a newer review's clips in its place, which is
 * right for a hold of a moment (our poster ffmpeg, a scanner). But a clip
 * another program keeps open (an old clip opened in a player from Explorer)
 * stopped it there for as long as it stayed open, and the folder grew past
 * the limit. So a clip STILL held when a whole round of tries has ended
 * (freeClips: about four seconds, our own ffmpeg stopped before each try) is
 * marked held for good, by its file (`${id}/${name}` -> clipStamp), and every
 * later pass, this round's next one first, tries it, and where it still will
 * not go passes over it and goes on (review-store.js capClips `stuck`), its
 * bytes still counted as kept, so a newer clip goes in its place. The mark
 * goes once the clip does, or is another file.
 */
const capStuck = new Map();
const CAP_ROUNDS = 6;
// `tell`: the pages hear of clips this takes (clipsCleared). Everywhere but
// after a look's or a flag's keep, whose own save tells them as it lands.
function applyClipCap(tell) {
  // At once, as ever; a clip that would not go is tried again (freeClips),
  // one round of tries at a time, each the cap worked out afresh. Only those
  // clips are let go of (clipPosters.release), never every poster being made.
  if (capOnce(tell) && !capRetry) {
    capRetry = (async () => {
      for (let round = 0; round < CAP_ROUNDS; round += 1) {
        if (await freeClips(() => capHeld, () => !capOnce(true))) return;
        // Held through the whole round: held for good, passed over from now.
        for (const h of capHeld) {
          for (const name of h.names) { const s = clipStamp(h.id, name); if (s) capStuck.set(`${h.id}/${name}`, s); }
        }
        console.warn(`[clips] the cap passes over ${capHeld.reduce((n, h) => n + h.names.length, 0)} clip(s) another program keeps open`);
        if (!capOnce(true)) return;
      }
    })()
      .catch((e) => console.warn('[clips] the cap could not be applied:', e.message))
      .finally(() => { capRetry = null; });
  }
}
/** The cap applied once; returns how many clips it meant to delete that would not go yet. `tell` as applyClipCap's. */
function capOnce(tell) {
  let ids = [];
  const out = {};
  // Flagged clips of a review whose next version is not saved yet (8.13).
  const flaggedNow = new Map([...reviewJobs.values()].map((j) => [j.id, deathFlags.clipNames(j.flags)]));
  for (const [key, stamp] of capStuck) {
    const at = key.indexOf('/');
    if (clipStamp(key.slice(0, at), key.slice(at + 1)) !== stamp) capStuck.delete(key);
  }
  const stuck = (id, name) => capStuck.has(`${id}/${name}`);
  try { ids = reviewStore.capClips(clips.capGB(store.get('clipCapGB')) * clips.GB, flaggedNow, out, stuck); } catch (e) {
    console.warn('[clips] the cap could not be applied:', e.message);
    capHeld = [];
    return 0;
  }
  capHeld = Array.isArray(out.held) ? out.held : [];
  if (ids.length) clipsCleared(ids, 'space', tell);
  return out.left || 0;
}

/*
 * LETTING GO OF A CLIP BEFORE IT IS DELETED (9.2.1). On Windows a clip a
 * program has open will not delete (EPERM), and that program can be ours:
 * the poster maker's ffmpeg reads a fresh clip for a fraction of a second
 * (clip-posters.js). check:clips caught Clear clips landing just then: the
 * delete was swallowed, the clip stayed on disk and its review said it was
 * cleared. A delete that does not take is now never counted as one that did
 * (review-store.js removeClipFile, dropClips), and every delete of clips
 * goes through here: our own ffmpeg on those clips is stopped and waited for
 * (clipPosters.release), and what still will not go (a scanner holding it)
 * is tried again, a little later each time, for about four seconds. A review
 * is told its clip went only once it has. `attempt` deletes, and says
 * whether everything it meant to delete is gone. `which` names the clips
 * about to be deleted, [{ id, names }] or one such, or a function giving
 * them afresh before each try, so only their posters are let go of: a
 * poster of any other clip is made on as before (null would be every clip,
 * and no caller here passes it).
 */
const FREE_RETRY_MS = [100, 250, 500, 1000, 2000];
async function freeClips(which, attempt) {
  for (let i = 0; ; i += 1) {
    await clipPosters.release(typeof which === 'function' ? which() : which);
    if (attempt()) return true;
    if (i >= FREE_RETRY_MS.length) return false;
    await new Promise((r) => setTimeout(r, FREE_RETRY_MS[i]));
  }
}

/**
 * A review's clips are the ones named (review-store.js keepClips), at once as
 * before; any other that would not go yet is tried again (freeClips), only
 * while it is the same file, since a newer look may cut one of that name, and
 * only while no later keepOnly for that review (keepLookClips, flagsOnly, the
 * late link, dropHighlightClips) names it: the retry reads the review's keep
 * set as it is now (keepNow) before each delete, never the one it began with.
 */
// id -> { keep: Set of the names the latest keepOnly for it named, runs: the
// `was` of each of its retries going (name -> stamp, the clips it still deletes) }.
const keepNow = new Map();
function keepOnly(id, names) {
  const keep = new Set(names || []);
  // Every retry still going for this review keeps what this call names, from now.
  if (keepNow.has(id)) keepNow.get(id).keep = keep;
  try { reviewStore.keepClips(id, names); } catch (e) { console.log('[clips] keepClips:', e.message); return; }
  const was = new Map(reviewStore.clipsOf(id).filter((c) => !keep.has(c.name)).map((c) => [c.name, clipStamp(id, c.name)]));
  if (!was.size) return;
  const now = keepNow.get(id) || { keep, runs: new Set() };
  now.runs.add(was);
  keepNow.set(id, now);
  const going = () => [...was.keys()].filter((name) => !now.keep.has(name));
  freeClips(() => ({ id, names: going() }), () => {
    for (const [name, stamp] of was) {
      if (now.keep.has(name) || clipStamp(id, name) !== stamp || reviewStore.removeClipFile(id, name)) was.delete(name);
    }
    return !was.size;
  }).then((all) => { if (!all) console.warn(`[clips] ${id}: ${was.size} clip${was.size === 1 ? '' : 's'} no look keeps could not be deleted`); })
    .catch((e) => console.log('[clips] keepClips:', e.message))
    .finally(() => { now.runs.delete(was); if (!now.runs.size && keepNow.get(id) === now) keepNow.delete(id); });
}

/**
 * The clips of a review a keepOnly retry is still trying to delete, and that
 * no later keepOnly names (9.2.2): a keep read off the disk (dropHighlightClips)
 * leaves these out, or it would name them, the retry would let go of them, and
 * a clip no look names would stay on disk.
 *
 * BY ITS FILE, AS THE RETRY KNOWS IT (9.2.2): a clip of that name cut again
 * since (a newer look) is another file, which the retry leaves alone once it
 * sees the stamp changed; counted here by name, it was left out of the keep
 * and the new keepOnly deleted the clip just cut. Only a name whose file is
 * still the one the retry stamped (clipStamp) is going.
 */
function clipsGoing(id) {
  const now = keepNow.get(id);
  const out = new Set();
  if (now) {
    for (const was of now.runs) {
      for (const [name, stamp] of was) if (!now.keep.has(name) && clipStamp(id, name) === stamp) out.add(name);
    }
  }
  return out;
}

/** A clip's file as it is now (size, written, inode), or null when it is not on disk: a newer clip of the same name is another file. */
function clipStamp(id, name) {
  try { const st = fs.statSync(reviewStore.clipFile(id, name)); return `${st.size}:${st.mtimeMs}:${st.ino}`; } catch { return null; }
}

/**
 * Clear clips' own work (controller.clearClips, once it is let through):
 * every clip goes through freeClips, letting go before each try of exactly
 * the clips still on disk (clipPosters.release by review and name, never
 * every poster), each review told as its clips go, and the pages (clipsCleared).
 * Resolves true once no clip is left of those the press found.
 *
 * ONLY THE CLIPS ON DISK AT THE PRESS (9.2.2). A held clip is tried again for
 * about four seconds, and each try used to clear every clip then on disk, so
 * a clip cut after the press (a look landing in that window) went too and its
 * review said its clips were cleared in Settings. Now the press keeps the
 * list it found, each clip by its file (clipStamp: a newer clip of the same
 * name is another file), and every try deletes only those (clearClips' `only`).
 */
async function clearEveryClip() {
  const pressed = new Map();
  for (const r of reviewStore.clipUsage().byReview) {
    const files = new Map(reviewStore.clipsOf(r.id).map((c) => [c.name, clipStamp(r.id, c.name)]));
    if (files.size) pressed.set(r.id, files);
  }
  // A clip gone, or no longer the file pressed on, is no longer this press's.
  const settle = () => {
    for (const [id, files] of pressed) {
      for (const [name, stamp] of files) { const now = clipStamp(id, name); if (now === null || now !== stamp) files.delete(name); }
      if (!files.size) pressed.delete(id);
    }
  };
  const onDisk = () => { settle(); return [...pressed].map(([id, files]) => ({ id, names: [...files.keys()] })); };
  const all = await freeClips(onDisk, () => {
    settle();
    const ids = reviewStore.clearClips('cleared', new Map([...pressed].map(([id, files]) => [id, new Set(files.keys())])));
    if (ids.length) clipsCleared(ids, 'cleared', true);
    settle();
    return pressed.size === 0;
  });
  if (!all) console.warn(`[clips] Clear clips: ${[...pressed.values()].reduce((n, f) => n + f.size, 0)} clip(s) could not be deleted yet`);
  return all;
}

/**
 * Reviews whose clips were taken (the cap, or Clear clips in Settings). A
 * review still being improved says so on every version it saves from now
 * (stampReview), or its next save would forget why its clip is gone; and the
 * one open on its page repaints, rather than keep a player on a deleted file.
 *
 * AND THE PAGES, WHERE NO SAVE WILL TELL THEM (`tell`, 9.2.3). The cap at
 * launch used to run before any page existed, and twelve seconds in it runs
 * after Home, Clips and Settings may have painted: Clips went on listing clips
 * that were gone, and Settings the space they took, until some later push.
 * Clear clips told none of them either, and the usual way to it starts on
 * Clips, whose Storage card opens Settings: back there, every clip just
 * cleared was still a tile to play, and Home's fix card kept its play mark.
 * One push is enough for all of them, since any has a page read everything
 * again.
 */
function clipsCleared(ids, reason, tell) {
  const gone = new Set(ids);
  const at = Date.now();
  for (const job of reviewJobs.values()) if (gone.has(job.id)) job.clipsCleared = { reason, at };
  if (lastReviewShown && gone.has(lastReviewShown.id)) {
    const e = reviewStore.get(lastReviewShown.id);
    if (e) showReview(withFrames(e.review));
  }
  if (tell) pushLibrary(C.PUSH_REVIEWS, { id: ids[0], game: String(ids[0]).split('-')[0], removed: true });
  console.log(`[clips] cleared ${reason === 'space' ? 'for space' : 'from Settings'}: ${ids.length} review${ids.length === 1 ? '' : 's'}`);
}

/*
 * EVERY VALORANT REVIEW STILL BEING IMPROVED, by when its match started. Riot's
 * record lands minutes after the match, so a review keeps working long after it
 * first opens, and that work has to be stoppable: a match the watch ended too
 * early resumes, and its review is withdrawn (withdrawReview). Each review keeps
 * its own retries, so the next match ending, or the player stopping recording,
 * no longer cancels the Riot link of the one before.
 */
const reviewJobs = new Map();

/**
 * A review still being built, for the bar's update control (updater.js busy):
 * a job is in reviewJobs until its link is done, and is counted for the hour
 * its match's frames and recording are held at most (aiLogStore.HOLD_MAX_MS),
 * so a job a throw never let go cannot keep the control back for good.
 */
function reviewBeingBuilt(now) {
  const t = Number.isFinite(now) ? now : Date.now();
  for (const job of reviewJobs.values()) {
    const end = job && job.snap && Number.isFinite(job.snap.endedAt) ? job.snap.endedAt : null;
    if (end !== null && t - end < aiLogStore.HOLD_MAX_MS) return true;
  }
  return false;
}

/*
 * A REVIEW STILL BEING BUILT IS A LOADING SCREEN (8.4.1). Each job says what is
 * left of its work (shared/review-work.js workOf, from the flags the steps below
 * set: byRiot and narrated once the narrative is back, screenLooked, tracker,
 * riotBusy and stage while Riot's record is laid over, finished once the last
 * version is painted or the link is over). The review page shows the step as a
 * loading screen and paints the review whole once it is null, and Home and
 * Matches say it is being checked where its grade would be. It goes with the
 * review (present()) and every library row, and is pushed on every change
 * (PUSH_REVIEW_WORK): at each step, and by a second's tick while any review
 * waits, for the waits the clock ends, Riot's record not in six minutes after
 * the end and nothing a loading screen past twelve. While a match is in
 * progress that push is held, each review's last step, and it goes once the
 * match is over (9.2.3, pushLibrary).
 */
const riotIdSet = () => (store.get('riotId') || '').includes('#');

/**
 * One job's loading screen, or null. ONCE NULL, NULL FOR GOOD (`released`): a
 * review painted from the screen at six minutes repaints when Riot's record
 * lands after all, and never turns back into a loading screen for its look.
 */
function workOfJob(job) {
  const work = reviewWork.workOf(job, Date.now(), riotIdSet());
  if (!work && job && !job.cancelled) job.released = true;
  return work;
}

/** The work of the review with this id, while its job is here; null for every other. */
function workForId(id) {
  for (const job of reviewJobs.values()) if (job && job.id === id) return workOfJob(job);
  return null;
}

/** Said to every page when it changed: the review page, Home and Matches. */
function noteWork(job) {
  if (!job || job.cancelled) return;
  const work = workOfJob(job);
  if (job.importRun && work) job.importRun.step(work.step);
  const said = JSON.stringify(work);
  if (said === job.workSaid) return;
  job.workSaid = said;
  // Held while a match is in progress, the last step of each review (pushLibrary).
  pushLibrary(C.PUSH_REVIEW_WORK, { id: job.id, work });
  if (work) watchWork();
}

let workTimer = null;
/** The second's tick, while any review is still a loading screen, and not a moment longer. */
function watchWork() {
  if (workTimer) return;
  workTimer = setInterval(() => {
    let waiting = false;
    for (const job of reviewJobs.values()) {
      try { noteWork(job); } catch (e) { console.warn('[review] the work of a review:', e.message); }
      if (job && !job.cancelled && job.workSaid && job.workSaid !== 'null') waiting = true;
    }
    if (!waiting) { clearInterval(workTimer); workTimer = null; }
  }, 1000);
}

/**
 * The engine says the last end was wrong: the match is still being played.
 * Its review is taken back everywhere it went, the window included, and the
 * real end reviews the whole match.
 *
 * SEALED FIRST. The match is in progress again from the moment it resumed,
 * and nothing else here seals: leaveReview's switch to Home ran unsealed,
 * with the withdrawn review, of the very match being played, kept over Home
 * as it went, and Home then on screen until the seal's next tick. Sealed
 * first, every page goes at once and Home is only remembered for the end.
 */
function withdrawReview(startedAt) {
  syncSeal();
  const job = reviewJobs.get(startedAt);
  if (!job) return;
  reviewJobs.delete(startedAt);
  job.cancelled = true;
  clearTimeout(job.timer);
  releaseMatchHolds(job);
  reviewStore.remove(job.id);
  if (lastReviewShown && lastReviewShown.id === job.id) {
    lastReviewShown = null;
    leaveReview({ outOfTheWay: true });
  }
  if (state.lastGrade && state.lastGrade.id === job.id) {
    const top = reviewStore.list().find((r) => r.grade);
    state.lastGrade = top ? { ...top.grade, game: top.game, id: top.id } : null;
  }
  breakdownCache.clear();
  // The match it was of is being played again: held for its end (pushLibrary).
  pushLibrary(C.PUSH_REVIEWS, { id: job.id, game: 'valorant', removed: true });
  registry.broadcast(C.PUSH_STATE, buildState());
  console.log(`[review] withdrawn, the match was not over: ${job.id}`);
}

/**
 * A REVIEW SAVED LOCKED (8.7): the account had no games left, by the engine's
 * 402 on the read or the server's on the look or the narrative. Every version
 * saved from now on says locked (stampReview), nothing more is asked of the
 * model for it, and the cap's notice waits for the window to be free.
 */
function lockReview(job) {
  if (!job || job.locked) return;
  job.locked = true;
  console.log(`[review] ${job.id} is saved locked: the account has no games left`);
  capNoticeSoon();
}

/**
 * Every version of a review is the same match: its id, its end, and its place
 * in the AI log, so the eye on it opens this match's frames whichever version
 * the library ends up keeping.
 */
function stampReview(job, built) {
  const flags = deathFlags.view(job.flags, !!job.flagKeyFailed);
  return Object.assign(built, { id: job.id, at: job.snap.endedAt || Date.now(), aiLog: job.aiLog || null },
    job.locked ? { locked: true } : {},
    // What the player flagged, and the answers saved so far (8.13).
    flags ? { deathFlags: flags } : {},
    job.explains ? { deathExplains: job.explains } : {},
    // Its clips taken while it was still being improved (clipsCleared): every
    // later version says why, as the saved one the cap or Settings marked did.
    job.clipsCleared ? { clipsCleared: job.clipsCleared } : {},
    // A clip the player deleted while it was still being improved (deleteClip,
    // 9.2.2): every later version still says so, never "Clip gone".
    Array.isArray(job.clipsDeleted) && job.clipsDeleted.length
      ? { clipsDeleted: [...new Set([...(Array.isArray(built.clipsDeleted) ? built.clipsDeleted : []), ...job.clipsDeleted])].slice(-32) } : {});
}

/** Whether the player deleted this clip of the job's review while its job went on (deleteClip, 9.2.2). */
function playerDeleted(job, name) {
  return !!job && Array.isArray(job.clipsDeleted) && job.clipsDeleted.includes(name);
}

/**
 * A JOB'S NEXT LINK TRY, ARMED AND REMEMBERED (9.2.3): its timer, and what the
 * try runs and when it is due (`nextTry`), so a delete being tried can hold it
 * (holdWorkOf) and a delete that does not take can arm it again (letWorkGo).
 * A job held meanwhile only remembers it: no try armed runs while its match
 * may be about to go. Work already in flight when the delete began is not a
 * try armed, and waits at its next step instead (goOn).
 */
function armTry(job, run, ms) {
  job.nextTry = { run, at: Date.now() + ms };
  if (job.held) return;
  clearTimeout(job.timer);
  job.timer = setTimeout(() => { job.timer = null; job.nextTry = null; run(); }, ms);
}

/**
 * WORK IN FLIGHT AT THE PRESS WAITS AT ITS NEXT STEP (9.2.3, the review of
 * the hold). armTry holds what is armed, but a find, a fetch of Riot's record
 * or a look already out when the delete began landed in its tries and went
 * on at once: withTracker wrote the baseline row, read the rank again and
 * retired the match's stop stubs, and Riot's record was laid over with its
 * look and narrative asked of the model, for a match about to go. Each of
 * those steps now asks here first: true once the delete did not take
 * (letWorkGo) and the work goes on, false once it took (cancelJobsOf) and
 * the job is over; at once for a job not held.
 */
function goOn(job) {
  if (!job || job.cancelled) return Promise.resolve(false);
  if (!job.held) return Promise.resolve(true);
  return new Promise((resolve) => { (job.waiting || (job.waiting = [])).push(resolve); });
}

/** Every step of a job waiting on its match's delete (goOn) told how it went. */
function tellWaiting(job, on) {
  const waiting = job.waiting || [];
  job.waiting = null;
  for (const go of waiting) go(on);
}

/**
 * A MATCH BEING DELETED HOLDS ITS WORK, IT DOES NOT END IT (9.2.3, the review
 * of 9.2.2, deleteMatch). 9.2.2 stopped every job of the match before the
 * first try, and a delete that then did not take (a file another program
 * holds open, or a match begun meanwhile) kept the match with its Riot link
 * tries gone for the session: a review painted from the screen at six
 * minutes, or a part stopped live, never got Riot's record, and its
 * recording and AI log frames were let go of. Now, while the delete is
 * tried, each job of it is held (`held`, its holds kept): its timer cleared
 * and its next try remembered (armTry), and work of it already in flight at
 * the press (a find, a fetch of Riot's record) waits at its next step
 * (goOn: withTracker, laying Riot's record over, the narrative, the look
 * from the screen). A look already out at the press, cutting its clips or
 * waiting on the model, runs to its answer: the clips it cuts in those
 * seconds are refused (review-store.js saveClip, buried), and the version
 * it saves waits, as the newest version anything saves of it does
 * (savesHeld, saveReview). Once it all went, the jobs are stopped
 * (cancelJobsOf) and that version dropped; a delete that did not take lets
 * them go on (letWorkGo). Returns the jobs held.
 */
function holdWorkOf(id) {
  if (!savesHeld.has(id)) savesHeld.set(id, null);
  const held = [];
  for (const job of reviewJobs.values()) {
    if (!job || job.id !== id || job.cancelled) continue;
    job.held = true;
    if (job.timer) { clearTimeout(job.timer); job.timer = null; }
    held.push(job);
  }
  if (held.length) console.log(`[review] ${id} is being deleted: ${held.length} job${held.length === 1 ? '' : 's'} of it wait${held.length === 1 ? 's' : ''}`);
  return held;
}

/**
 * A DELETE THAT DID NOT TAKE (9.2.3): the match stays, and its work goes on
 * where it was. Each job held is let go of, its next link try armed again for
 * when it was due (at once if that passed while the delete was tried), and
 * told which clips the delete took (`gone`, as deleteClip tells it), so every
 * later version says the player deleted them and no later look cuts them
 * again. The version saved while it was tried is saved now, with those clips
 * said deleted too. Called once the match is unburied.
 */
function letWorkGo(id, held, gone) {
  const waited = savesHeld.get(id);
  savesHeld.delete(id);
  const took = Array.isArray(gone) ? gone : [];
  const jobs = new Set(reviewJobs.values());
  let armed = 0;
  for (const job of held || []) {
    job.held = false;
    if (took.length) job.clipsDeleted = [...new Set([...(job.clipsDeleted || []), ...took])].slice(-32);
    // The steps that waited (goOn) go on, told the clips the delete took first.
    tellWaiting(job, !job.cancelled);
    const next = job.nextTry;
    if (job.cancelled || !next || !jobs.has(job)) continue;
    armTry(job, next.run, Math.max(0, next.at - Date.now()));
    armed += 1;
  }
  if (waited && waited.review) {
    const r = waited.review;
    const marked = took.length
      ? { ...r, clipsDeleted: [...new Set([...(Array.isArray(r.clipsDeleted) ? r.clipsDeleted : []), ...took])].slice(-32) } : r;
    saveReview(marked, waited.game, waited.frames);
  }
  if ((held && held.length) || waited) {
    console.log(`[review] ${id} was kept: ${armed} link tr${armed === 1 ? 'y' : 'ies'} armed again${waited ? ', and the version saved meanwhile kept' : ''}`);
  }
}

/**
 * EVERY JOB OF A MATCH THE PLAYER DELETED, STOPPED (9.2.2, deleteMatch:
 * before the first try then, and since 9.2.3 once it all went, holdWorkOf
 * holding them meanwhile). A review whose work had ended for the page (a part stopped
 * live, a match painted from the screen once Riot's record was six minutes
 * late) still had its job here, its link tries on their clock (up to 35
 * minutes for a stop), and the next try saved the deleted match again, cut
 * its clips again into a new folder, and held its recording and its AI log
 * frames all that time. Each is taken back as a withdrawn one is: cancelled,
 * its timer cleared, its holds let go of, and out of the jobs. Returns how
 * many there were.
 */
function cancelJobsOf(id) {
  let n = 0;
  for (const [key, job] of [...reviewJobs.entries()]) {
    if (!job || job.id !== id) continue;
    job.cancelled = true;
    // Its narrative, if it is still out, makes it no review again (onValorantMatchReview).
    if (job.snap) job.snap.deletedByPlayer = true;
    clearTimeout(job.timer);
    job.timer = null;
    // A step that waited on the delete (goOn) ends here, the job over.
    tellWaiting(job, false);
    releaseMatchHolds(job);
    reviewJobs.delete(key);
    n += 1;
  }
  if (n) console.log(`[review] ${id} deleted by the player: ${n} job${n === 1 ? '' : 's'} of it stopped`);
  return n;
}
// id -> the delete of that match going on (deleteMatch), so a second press waits for it.
const matchDeletes = new Map();

/**
 * Paint one version of a review, if nothing newer has been shown since, and
 * save it whatever is on screen, because the library keeps the best one. A
 * TRANSIENT version (the corrected numbers while the summary is rewritten) is
 * painted and not saved: a quit in that minute left the library copy saying
 * "Rewriting the coach's read" for good, with the old summary gone.
 */
function repaintReview(job, built, frames, opts) {
  if (job.cancelled) return;
  stampReview(job, built);
  // Every frame a look of this review was sent, so a version painted after a
  // look still shows its pictures: a scoreboard that links after the look
  // from the screen repaints without new frames of its own. A newer look's
  // frame of the same round replaces the older one, as it does on disk.
  if (frames) job.frames = { ...(job.frames || {}), ...frames };
  if (lastReviewShown === job.showing || (lastReviewShown && lastReviewShown.id === job.id)) {
    showReview(job.frames ? { ...built, frameData: dataUrls(job.frames) } : built);
  }
  job.showing = lastReviewShown && lastReviewShown.id === job.id ? lastReviewShown : built;
  if (!(opts && opts.transient)) saveReview(built, 'valorant', frames);
}

/** Riot match ids already linked to another saved review, never linked twice. */
function linkedMatchIds(job) {
  // Except a review recording was STOPPED in the middle of, against a later
  // recording: the player stopped and started again in the same match, and the
  // later one watched it end. Polling first, the stub used to take Riot's
  // record from it, and the review that opened was told the match was played
  // on another account.
  return new Set(reviewStore.list('valorant')
    .filter((r) => r && r.id !== job.id && r.matchId && !(r.stoppedLive && r.at <= job.snap.startedAt))
    .map((r) => r.matchId));
}

/**
 * A later recording of the same match linked Riot's record: the review of the
 * part before the player stopped is folded into it and goes, from the library
 * and from the retries, so the match is linked and counted once.
 */
function retireStopStubs(job, lm) {
  const verifyFor = (startedAt, endedAt, map) => verifyCoachedMatch(lm, startedAt, endedAt, { map }).ok;
  for (const [key, other] of [...reviewJobs.entries()]) {
    const o = other.snap;
    if (other === job || !o.stoppedLive || o.endedAt > job.snap.startedAt) continue;
    if (!verifyFor(o.startedAt, o.endedAt, o.context && o.context.map)) continue;
    other.cancelled = true;
    clearTimeout(other.timer);
    releaseMatchHolds(other);
    reviewJobs.delete(key);
    reviewStore.remove(other.id);
    console.log(`[review] ${other.id} was the start of this match, recorded before a stop: folded into ${job.id}`);
    breakdownCache.clear();
    pushLibrary(C.PUSH_REVIEWS, { id: other.id, game: 'valorant', removed: true });
  }
  for (const r of reviewStore.list('valorant')) {
    if (r.id !== job.id && r.matchId === lm.matchId && r.stoppedLive && r.at <= job.snap.startedAt) {
      reviewStore.remove(r.id);
      breakdownCache.clear();
      pushLibrary(C.PUSH_REVIEWS, { id: r.id, game: 'valorant', removed: true });
    }
  }
}

/**
 * The match is over, or recording stopped. The engine says so the moment it
 * happens, before the narrative call, and THIS is when the review is saved and
 * the match's AI log frames are held. Waiting for the narrative meant a quit or
 * an update in the next minute lost the review, and a Stop then Start pointed
 * its death frames at the next session's empty log.
 */
function onValorantMatchEnded(snap) {
  if (!snap) return;
  // The live rating's final of this match, kept for its review's confirmed
  // rating to be logged against (logLiveFinal). An import has none.
  if (!snap.importRun) { try { liveRating.end(snap.startedAt); } catch { /* nothing kept */ } }
  feedSlow = false;   // the next match reads the corner again, right after the rating's end (test:liveratingwiring)
  // WHEN THE SCREEN SAW THIS MATCH START (9.1, the owner's item 15: when the
  // player plays): from the first round its ledger read, kept on the review
  // as watchedFrom (buildValorantReview), so a match never linked to Riot's
  // record has a start of its own. snap.startedAt is when the engine began
  // waiting (Start, or the last match's end), lobby and queue included. The
  // ledger is the one this snapshot came from: the ended match's, the one a
  // new match closed into the library (closedMatch, 9.2.3: the next match's
  // ledger is in hand by then, and the closed match was saved with no start),
  // else the one still in hand (Stop). An import has none.
  if (!snap.importRun && !Number.isFinite(snap.watchedFrom)) {
    try {
      const ns = new Set((snap.rounds || []).map((r) => r && r.n));
      const ledgers = [engine && engine.endedMatch && engine.endedMatch.snap === snap ? engine.endedMatch.ledger : null,
        engine && engine.closedMatch && engine.closedMatch.snap === snap ? engine.closedMatch.ledger : null, engine && engine.ledger];
      const led = ledgers.find((l) => l && l.rounds && typeof l.rounds.values === 'function' && [...ns].every((n) => l.rounds.has(n)));
      const at = led ? require('../shared/play-times').screenStartOf([...led.rounds.values()].filter((r) => ns.has(r.n))) : null;
      if (Number.isFinite(at) && at > 0) snap.watchedFrom = at;
    } catch { /* no start kept */ }
  }
  // Two reviews of one match only happen when it resumed: the newer one is the
  // whole match, and the older one goes, from the library too.
  const prior = reviewJobs.get(snap.startedAt);
  if (prior) {
    prior.cancelled = true;
    clearTimeout(prior.timer);
    releaseMatchHolds(prior);
    reviewStore.remove(prior.id);
    breakdownCache.clear();
  }
  // An imported recording (8.12) brings its own frames and clips, holds nothing
  // of the live session's, and is saved quietly: its panel offers it when done.
  const run = snap.importRun || null;
  const job = {
    id: newId('valorant', snap.endedAt || Date.now()),
    snap, cancelled: false, timer: null, recorded: false, showing: null, importRun: run,
    // Its match may be long over: its loading screen counts from now (review-work.js).
    ...(run ? { workFrom: Date.now() } : {}),
    // THE RIOT ID ITS LINK ASKS UNDER (9.2.3, linkIdOf): the one in Settings as
    // the match ended, or for an import the one its match list was fetched
    // for. Each try read Settings again, and a duo partner's ID typed in while
    // the review waited for Riot linked the partner's record of the match.
    riotId: run ? importListedFor : String(store.get('riotId') || '').trim(),
    // THE ACCOUNT HAD NO GAMES LEFT (8.7, the engine's 402 cap): the review is
    // saved locked, Riot's record its only numbers, and neither the look at
    // the deaths nor the narrative is asked for (lockReview).
    locked: !!snap.capped,
    // The baseline as it was BEFORE this match. Its own history row is added
    // when the tracker links, and every version built after that compared the
    // match with an average that included the match itself.
    history: (store.get('valorantHistory') || []).slice(),
    // Held until the review has looked (released when the link is done, and
    // after the look from the screen when Riot's rounds never came), so a
    // match linked forty minutes later still has its frames.
    log: run ? run.log.hold(snap.startedAt, snap.endedAt) : holdAiLogFrames(snap.startedAt, snap.endedAt),
    // And its recording, held the same way (8.3), for the clips cut from the
    // moments the review looks at, and through the minutes a match the watch
    // ended too early can still resume in. An hour at most, as the frames, and
    // let go once Riot's look has cut its clips (recordingCut).
    recording: run ? null : holdRecording(snap.startedAt - 5000, (snap.endedAt || Date.now()) + RECORDING_RESUME_MS),
  };
  // AND KEPT WITH THE REVIEW (8.2): the session folder, and the match's stamp
  // and window, which every record of it carries. The eye on its row and its
  // page opens these frames and no others, long after the hold is let go.
  // Null when the log was off.
  job.aiLog = job.log ? aiLogStore.placeOf(job.log.dir, snap.startedAt, snap.endedAt) : null;
  snap.log = job.log;
  // The flag key's presses in this match (8.13), read against its deaths now
  // and again when Riot's record lands. An import has none.
  if (!run) {
    const end = (snap.endedAt || Date.now()) + 5000;
    job.flagPresses = deathFlags.pressesIn(flagPresses, snap.startedAt, end);
    job.flagKeyFailed = flagKeyFailedAt >= snap.startedAt && flagKeyFailedAt <= end;
    readFlags(job, snap.rounds, snap);
  }
  reviewJobs.set(snap.startedAt, job);
  if (job.locked) {
    console.log(`[review] ${job.id} is saved locked: the account has no games left`);
    capNoticeSoon();
  }

  // NOTHING OPENS OVER A MATCH IN PROGRESS: the next one already being played,
  // one the player had already left for the next (next-match), or the one
  // recording was stopped in the middle of. Those are kept in the library.
  //
  // And what opens is a loading screen (8.4.1, shared/review-work.js) until
  // the review is whole: this version, the screen's, is saved now and held by
  // the page, and painted once Riot's record and the coach's look are in, or
  // at six minutes without them.
  const live = !!run || matchInProgress() || snap.endedBy === 'next-match' || !!snap.stoppedLive;
  const first = stampReview(job, buildValorantReview(snap, null, { history: job.history, narrativeComing: true }).built);
  job.showing = first;
  if (!live) showReview(first);
  saveReview(first, 'valorant');
  if (!live) openPage('review');
  else if (!run && snap.stoppedLive) {
    // That match is most likely still being played: the window stays sealed
    // until the player opens a page (syncSeal).
    sealHeld = true;
    heldWords = null;
    syncSeal();
    pushNotice('Recording stopped in the middle of a match. Its review is saved in Matches.', 'review');
  }
  noteWork(job);
  console.log(`[review] valorant review ready: ${snap.rounds.length} rounds, ended by ${snap.endedBy}`
    + (live ? ', saved but not shown, a match is in progress' : ''));
}

/**
 * The narrative came back, or failed. Repaint with it, then link the match to
 * Riot's record, which is what grades it.
 *
 * With no Riot ID set, nothing is coming to say when the player died, so the
 * coach looks at the deaths the screen saw now, while the review is the one on
 * screen (screenLook), rather than after the link has spent its retries.
 *
 * A MATCH THE PLAYER DELETED IS NOT MADE AGAIN BY ITS NARRATIVE (9.2.3). A part
 * (a stop mid match, the next match begun over it) shows no work while its
 * narrative is still out (/match-review, up to 60 s), so it can be deleted
 * then. The engine still says match-review once the narrative lands, with a
 * copy of the job's own snapshot, and finding no job this saved the match
 * again under a new id the delete never buried, held the seal again and said
 * the stop's notice again. So a delete that stops the job marks that snapshot
 * (cancelJobsOf), which the engine's copy is made from, and a later snapshot
 * of the same start (a match that resumed) carries no mark.
 */
function onValorantMatchReview(reviewText, snap) {
  if (!snap) return;
  // Deleted while its narrative was out: nothing is saved, held or said again.
  if (snap.deletedByPlayer) {
    console.log('[review] the narrative of a match the player deleted came back: nothing of it is kept');
    return;
  }
  if (!reviewJobs.has(snap.startedAt)) onValorantMatchEnded(snap);
  const job = reviewJobs.get(snap.startedAt);
  if (!job || job.cancelled) return;
  snap.log = job.log;
  job.snap = snap;
  if (snap.capped) lockReview(job);
  if (!snap.ai && !job.locked) console.log('[review] no model narrative for this match');
  // Which way this review is finished, decided here, where the link and the
  // look from the screen start (shared/review-work.js pathOf).
  // An imported recording goes by Riot's record only when a match was picked.
  job.byRiot = job.importRun ? !!job.importRun.match : riotIdSet();
  // THE SCREEN NARRATIVE ASKED AGAIN, ONCE (9.4.1, shared/narrative-owed.js).
  // Where it is the review's last word (no Riot record coming), a 503, the
  // 60 s abort, no connection or an empty reply asked nothing again, and the
  // review said "The coach could not be reached" for good. Now the same body
  // is sent once more a minute later, before the look and the link start,
  // the page on its writing step meanwhile. Never for an import (its own
  // auth and watchdog), a locked review or a part (a match maybe still
  // played), and never while a match is in progress: then it is owed.
  if (job.byRiot === false && !job.importRun && !job.locked && !snap.stoppedLive && snap.endedBy !== 'next-match'
    && snap.aiBody && SCREEN_RETRY.has(snap.aiFailure)) {
    askScreenAgain(job, snap).catch((e) => console.log('[review] the narrative asked again failed:', e.message));
    return;
  }
  // The engine's body, owed if it failed; Riot's ask, if one comes, replaces it (riotLook).
  job.owed = owedOf(snap.aiBody, snap.aiFailure, snap.aiRetryIn, false);
  narrated(job, snap);
}

/**
 * What a job owes once its narrative failed (9.4.1): the body sent, why it
 * failed and whether it carries Riot's matchId, or null when nothing is
 * worth asking again (a summary written, thin, the cap's 402, a refusal).
 */
function owedOf(body, why, retryIn, late, linkId) {
  if (!body || !why || why === 'cap' || why === 'refused') return null;
  return { body, why, retryIn: retryIn || 0, late: !!late, ...(late ? { linkId: linkId || null } : {}) };
}

/**
 * The screen narrative's one ask again (9.4.1): SCREEN_RETRY_MS after it
 * failed, the same body, under the account's auth. Only once the match the
 * player is in is over: with one in progress then it is not asked, and the
 * review is owed (markOwed) instead of waiting out a match. A job withdrawn,
 * deleted or held by a delete meanwhile asks nothing. A 402 cap here never
 * locks the review: its game was counted by its first ask's gate already.
 */
async function askScreenAgain(job, snap) {
  let why = snap.aiFailure;
  let retryIn = snap.aiRetryIn || 0;
  await new Promise((r) => setTimeout(r, SCREEN_RETRY_MS * LINK_DELAY_SCALE));
  if (job.cancelled || snap.voided || snap.deletedByPlayer) return;
  if (job.held && !(await goOn(job))) return;
  if (!matchInProgress()) {
    let res = null;
    let err = null;
    try { res = await api.post(API.MATCH_REVIEW, snap.aiBody, authed, 60000); } catch (e) { err = e; }
    if (job.cancelled || snap.voided || snap.deletedByPlayer) return;
    why = failureOf(res, err);
    retryIn = retryInOf(res);
    if (!why) snap.ai = res.data;
    console.log(`[review] the narrative asked again: ${why || 'written'}`);
  } else {
    console.log('[review] a match is in progress: the narrative is owed, not asked again now');
  }
  if (job.held && !(await goOn(job))) return;
  job.owed = why ? owedOf(snap.aiBody, why, retryIn, false) : null;
  narrated(job, snap);
}

/**
 * A NARRATIVE STILL OWED AT THE JOB'S END (9.4.1), marked once, here, never
 * on a version on the way (stampReview): only the review the job ended on is
 * read, and only one with no summary, not thin, not locked and not marked
 * already, whose job kept a body worth sending again (job.owed). A body the
 * engine sent from the screen gets the matchId the scoreboard linked since,
 * so it is asked as the late review of the same match. The body goes beside
 * the review first (review-store.js saveOwed), and only once it is on disk
 * is the review marked, so a mark never names a body that is not there.
 * Then it is asked once by itself a minute on (narrative-retry.js soon), and,
 * with no other job at work, every review owed after a game (the window's).
 */
function markOwed(job) {
  const after = () => {
    if (job.locked || [...reviewJobs.values()].some((j) => j && !j.cancelled && !j.finished)) return;
    narrativeRetry().sweep('after-game').catch(() => {});
  };
  const o = job.owed;
  if (!o || !o.body || job.locked || job.cancelled || job.importRun) { after(); return false; }
  const e = reviewStore.get(job.id);
  const r = e && e.review;
  if (!r || r.summary || r.thin || r.narrativeOwed || reviewStore.buried(job.id) || savesHeld.has(job.id)) { after(); return false; }
  const body = { ...o.body };
  let late = !!o.late && typeof body.matchId === 'string' && !!body.matchId;
  if (!body.matchId && typeof r.matchId === 'string' && r.matchId) { body.matchId = r.matchId; late = true; }
  // A screen-only body of a match the next one began over (next-match): a
  // match had begun by its end, so its ask could only land on that match's game.
  if (!late && job.snap && job.snap.endedBy === 'next-match') {
    console.log(`[narrative] ${job.id} is not owed: the next match began over it, and it has no matchId`);
    after();
    return false;
  }
  const who = gamesToast.whoOf(account.cached());
  if (!who) { console.log(`[narrative] ${job.id} is not owed: no account is known to ask under`); after(); return false; }
  const token = require('crypto').randomBytes(6).toString('hex');
  const since = Number(job.snap && job.snap.endedAt) || e.at || Date.now();
  const kept = reviewStore.saveOwed(job.id, {
    token, body, linkId: late ? String(job.riotId || '').trim() || null : null, account: who, late, since, session: OWED_SESSION,
  });
  if (!kept) { console.log(`[narrative] ${job.id} is not owed: its body could not be kept`); after(); return false; }
  // Owed for credits gone: the server's own wait and the half hour hold from
  // here, as an ask's credits answer holds (narrative-retry.js), so neither the
  // ask a minute on nor a Try again goes to a wallet just found empty.
  const t = Date.now();
  const wait = o.why === 'credits' ? Math.max(0, Number(o.retryIn) || 0) : 0;
  const hold = o.why === 'credits' ? { next: t + Math.max(wait, OWED_CREDITS_GAP_MS), retryAt: t + wait } : { next: 0, retryAt: 0 };
  const review = { ...r, narrativeOwed: { token, state: 'owed', since, late, tries: 0, ...hold, why: o.why } };
  if (!saveOwedMark({ id: e.id, game: e.game, at: e.at, review })) { reviewStore.dropOwed(job.id); after(); return false; }
  console.log(`[narrative] ${job.id} is owed its coach's read (${o.why}${late ? ', with its matchId' : ''})`);
  if (lastReviewShown && lastReviewShown.id === job.id && !(matchInProgress() || windowSealed())) showReview(withFrames(review));
  narrativeRetry().soon(job.id);
  after();
  return true;
}

/** The narrative is in, or failed for good: repainted, then the look from the screen and the link (onValorantMatchReview). */
function narrated(job, snap) {
  job.narrated = true;
  repaintReview(job, buildValorantReview(snap, null, { history: job.history }).built);
  if (!job.byRiot && !job.locked) screenLook(job);
  linkRiotRecord(job);
  noteWork(job);
}

// A boot check (check:latelink) shortens every wait between a review's link
// tries by this factor, so a match Riot lists only once it is over and
// published runs on its real timeline in seconds. Never above 1.
const LINK_DELAY_SCALE = (() => {
  const s = app.isPackaged ? 1 : Number(process.env.OCCLARA_DEV_LINK_SCALE);
  return s > 0 && s < 1 ? s : 1;
})();

// How long a try waits for the Riot ID in Settings to come back to its own
// before it asks for nothing (linkIdOf), and how long one added after the
// match must hold still before it is taken: Settings saves the field as it is
// typed, and a player retyping it is not a player who changed it. The
// backfill gives a run the same grace (backfill.js SETTLE_MS).
const LINK_ID_SETTLE_MS = 5000;

/**
 * THE RIOT ID A REVIEW'S LINK ASKS UNDER (9.2.3), or null for none this try.
 *
 * The one the job was pinned to as its match ended (onValorantMatchEnded,
 * job.riotId); a match that ended with none takes the first one added after
 * it, as it is added (offerRiotId), since its review says to ("Add your Riot
 * ID in Settings, and it fills in here"), and keeps it, but for a longer one
 * that starts with it (below).
 * Every try used to read Settings again, and a duo partner's ID typed in to
 * look at their rank while the review waited for Riot (backfill.md names the
 * habit) linked the PARTNER'S record of the same match: the same map, window
 * and score, their agent, K/D/A and deaths laid over the player's recording,
 * a baseline row of their numbers, the match id taken so nothing corrected
 * it, and the server noting their puuid as this account's (purpose=live). So
 * while Settings holds another ID, after a few seconds' grace for retyping
 * (LINK_ID_SETTLE_MS), the try asks for nothing, and the tries left go on as
 * ever. Compared as the backfill compares accounts, trimmed and in lower case
 * (match-link.js sameName).
 *
 * ONE ADDED AFTER THE MATCH IS TAKEN ONLY WHOLE, AND STILL. Settings saves
 * the field half a second after each pause in the typing, unchecked, and an
 * ID taken here is kept, so a half typed one ("Me#", "Me#E") would be pinned
 * and every later try would ask nothing. So an ID is taken only whole (a name
 * and a tag of three to five characters, as Riot makes them) and only once
 * the field has held it for LINK_ID_SETTLE_MS. A field that moves meanwhile
 * gives nothing, and what it holds next is looked at in its turn.
 *
 * AND ONE TAKEN HERE STAYS OPEN TO A LONGER ONE (job.riotIdAdded). A tag of
 * three characters looks whole while more of it is still to come: "Me#123"
 * held still through a try and completed to "Me#1234" after it would stay
 * pinned, and every later try would ask nothing. So until Riot has answered
 * this match under it (job.tracker), a whole one in Settings that starts with
 * it takes it over the same way. One the match ended with typed halfway
 * ("Me#E") is taken over so too, only by a whole one that starts with it, and
 * is asked under as before while it is still in Settings as it was. A whole
 * one the match ended with is never taken over.
 */
async function linkIdOf(job) {
  const inSettings = () => String(store.get('riotId') || '').trim();
  // A name, and a tag of three to five characters (both sides trimmed).
  const whole = (id) => {
    const at = id.indexOf('#');
    const tag = at < 0 ? '' : id.slice(at + 1).trim();
    return at > 0 && tag.length >= 3 && tag.length <= 5 && !tag.includes('#');
  };
  const pinned = String(job.riotId || '').trim();
  // Still open to another: none as the match ended, one typed halfway, or one
  // taken here, until Riot has answered this match under it.
  if (!job.tracker && (!whole(pinned) || job.riotIdAdded)) {
    // What a whole one must start with to be taken: what is pinned, if anything.
    const from = pinned.includes('#') ? pinned.toLowerCase() : '';
    const added = inSettings();
    if (whole(added) && added.toLowerCase().startsWith(from) && !sameName(added, pinned)) {
      for (let waited = 0; waited < LINK_ID_SETTLE_MS; waited += 1000) {
        await new Promise((r) => setTimeout(r, 1000));
        if (job.cancelled) return null;
        if (!sameName(inSettings(), added)) {
          console.log('[match-link] the Riot ID in Settings is still being typed: not taken');
          return null;
        }
      }
      console.log('[match-link] this match ended with no whole Riot ID: its link asks under the one added since');
      job.riotId = added;
      job.riotIdAdded = true;
      return added;
    }
    // Nothing whole to take: the try asks nothing, unless one typed halfway is still there as it was.
    if (!from) return null;
  }
  for (let waited = 0; !sameName(inSettings(), pinned); waited += 1000) {
    if (job.cancelled) return null;
    if (waited >= LINK_ID_SETTLE_MS) {
      console.log("[match-link] the Riot ID in Settings is not the one this match ended under: this try asks Riot for nothing");
      return null;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return job.cancelled ? null : pinned;
}

/**
 * A RIOT ID ADDED IN SETTINGS, OFFERED AS IT IS ADDED to every match that ended
 * with none (9.2.3, onConfigChanged), which takes it if it is whole and holds
 * still (linkIdOf). A link's tries are minutes apart (90 seconds, then 4 and 8
 * minutes, up to 20 for a stop), and left to them a match took whichever ID
 * Settings held as the next one ran: the player's own, added and connected
 * between two tries, was passed over for the duo partner's typed over it
 * before the second, and the partner's record linked. The price is a whole
 * one typed wrong and left those seconds: it is taken too, nothing is asked
 * under the one that corrects it, and that match is left to Connect or the
 * late link (backfill.md). Never to one that ended with an ID typed halfway,
 * which only what completes it can take, at its next try, nor to an import,
 * which asks only under the ID its match list was fetched for (importListedFor).
 */
function offerRiotId() {
  for (const job of reviewJobs.values()) {
    if (job.importRun || String(job.riotId || '').includes('#')) continue;
    linkIdOf(job).catch(() => null);
  }
}

/**
 * THE MATCH THIS SESSION WATCHED, verified, then Riot's round record laid over
 * it. Retried on its own clock until Riot has published, and said plainly in
 * the review when it never links.
 */
function linkRiotRecord(job) {
  const snap = job.snap;
  const c = snap.context || {};
  const mctx = {
    map: c.map,
    // Only an agent the player confirmed (linkAgentOf): a detection taken
    // while spectating named a teammate, and the link then refused the real
    // match. One the engine read off the player's own HUD agrees with any
    // match, and Riot's agent, once its record is in, is the review's.
    agent: linkAgentOf(c),
    score: { team: c.teamScore | 0, enemy: c.enemyScore | 0, final: snap.endedBy === 'score' },
  };
  // THE LINK IS DONE: linked and looked at, given up, or withdrawn. When
  // Riot's rounds never came (the scoreboard never linked, or its rounds kept
  // failing), the coach looks at what the screen saw first (screenLook), and
  // only then are the frames let go, because the look reads them off disk.
  const done = () => {
    const look = job.cancelled || job.riotLooked ? job.screenLook : screenLook(job);
    Promise.resolve(look).then(() => {
      releaseMatchHolds(job);
      // Its work over, whichever way it went: no page is left waiting on it.
      job.finished = true;
      noteWork(job);
      if (reviewJobs.get(snap.startedAt) === job) reviewJobs.delete(snap.startedAt);
      if (job.importRun) job.importRun.finish({ id: job.id, locked: !!job.locked, matched: !!job.tracker });
      else if (!job.cancelled) {
        // A narrative still missing is owed, decided once, here (9.4.1), and
        // the reviews owed after a game played are asked again.
        markOwed(job);
        // The review is whole: the deaths the player flagged are explained (8.13).
        explainFlagged(job).catch((e) => console.log('[explain] flagged deaths:', e.message));
      }
    });
  };
  const lastTry = {};
  // Every request of the link goes under the Riot ID its match ended with, or
  // is not made (linkIdOf), settled as the request is about to go.
  const idOf = () => linkIdOf(job);
  // AN IMPORTED RECORDING LINKS ONLY THE MATCH ITS PLAYER PICKED, and only if
  // the screen agrees with it. The clock starts at that match, so time proves
  // nothing here: Riot's own rounds must stand at the very score the video
  // reached after that many rounds, or a Bind from last month would pass as
  // the Bind in the list. A wrong pick is reviewed from the screen.
  const importedMatch = async () => {
    const row = job.importRun.match;
    if (!row || linkedMatchIds(job).has(row.matchId)) return null;
    const v = verifyCoachedMatch(row, snap.startedAt, snap.endedAt, mctx);
    if (!v.ok) { console.log(`[import] the match picked is not this recording: ${v.why}`); return null; }
    const { team, enemy } = mctx.score;
    let riot = null;
    for (let i = 0; i < 3 && !riot; i++) {
      if (i) await new Promise((r) => setTimeout(r, 5000 * LINK_DELAY_SCALE));
      // Under the account its match was listed for, or nothing more is tried.
      const id = await idOf();
      if (!id) return null;
      riot = await riotRoundsFor(row, () => id);
    }
    const after = riot ? scoreAfter(riot, team + enemy) : null;
    if (!after || after.team !== team || after.enemy !== enemy) {
      console.log(`[import] Riot's record of the match picked never stood at ${team}-${enemy}`);
      return null;
    }
    lastTry.riot = { matchId: row.matchId, record: riot };
    return row;
  };
  // What another review holds is read once the ID has settled and the list is
  // in, never before those waits: a match that review links in them is its own.
  const find = async () => (job.importRun ? importedMatch()
    : fetchCoachedMatch(snap.startedAt, snap.endedAt, { ...mctx, get exclude() { return linkedMatchIds(job); } }, lastTry, idOf));

  /*
   * RIOT'S RECORD OVERRIDES THE SCREEN, and the narrative is written again.
   *
   * Checked against Riot on the real Abyss fixture, the screen read 22 deaths
   * where there were 21 and 6 early deaths where there were 19, and three of
   * the coach's death reviews named the wrong killer. A summary written from
   * those facts is wrong in the same places, so correcting the numbers and
   * keeping the old summary would leave the one sentence a player reads first
   * contradicting the numbers under it. The corrected half is shown at once
   * with the summary marked as updating, the coach looks at the deaths worth
   * teaching, then the model writes the summary again from all of it.
   */
  const withRiot = async (lm) => {
    // A match linked as ended early came with its round record already
    // (fetchCoachedMatch), and is not asked for twice. Used once: a retry
    // after a failed look asks again.
    const kept = lastTry.riot && lastTry.riot.matchId === lm.matchId ? lastTry.riot.record : null;
    lastTry.riot = null;
    const riot = kept || await riotRoundsFor(lm, idOf);
    if (!riot || job.cancelled) return false;
    // FETCHED WHILE ITS MATCH'S DELETE IS TRIED (9.2.3, goOn): laid over, its
    // clips cut and its look and narrative asked of the model, only once the
    // delete says the match stays.
    if (job.held && !(await goOn(job))) return false;
    // A look from the screen still out when Riot's rounds land paints nothing
    // over them (lookFromScreen), and none is taken once these are painted.
    job.riotBusy = true;
    // Riot's record is in: its loading screen moves on to laying it over the
    // screen's rounds, the look, then the review written again (8.4.1).
    job.stage = 'deaths';
    noteWork(job);
    try { return await riotLook(lm, riot); } finally { job.riotBusy = false; job.stage = null; noteWork(job); }
  };
  const riotLook = async (lm, riot) => {
    const verify = require('../shared/valorant-verify');
    const valorantReview = require('../shared/valorant-review');
    // With the match's AI log frames, which time each death against Riot's
    // (valorant-verify.js earlyBy): one the screen read well before it is not it.
    const { rounds, checks } = verify.reconcile(snap.rounds, riot,
      { records: snap.log ? snap.log.records : null, window: { from: snap.startedAt, to: snap.endedAt } });
    const context = { ...snap.context, agent: (riot.me && riot.me.agent) || snap.context.agent };
    const vsnap = { ...snap, rounds, context };
    const verification = verify.describe(checks);
    console.log(`[review] ${verification}`);
    const extra = { verification, riotMe: riot.me, queue: riot.queue, history: job.history, comps: riot.comps || null };
    repaintReview(job, buildValorantReview({ ...vsnap, ai: null }, lm, { ...extra, narrativePending: true }).built,
      null, { transient: true });

    // Timed by Riot's own milliseconds against the round's clock (8.3.1,
    // death-frames.js): reconcile keeps the second alone. Its clips are cut
    // by the look while the match's recording is held, and since Riot's look
    // is the one kept, its clips are, and the screen's go.
    job.stage = 'look';
    noteWork(job);
    // A locked review (8.7) shows Riot's record and asks the model nothing.
    if (job.locked) await flagsOnly(job, deathFrames.withRiotTimes(rounds, riot), { ...snap, context }, () => job.cancelled);
    const looked = job.locked ? { byRound: {}, frames: {} }
      : await forensicsFor(deathFrames.withRiotTimes(rounds, riot), { ...snap, context },
        { job, stale: () => job.cancelled, matchId: lm.matchId });
    if (job.cancelled) return false;
    for (const r of rounds) if (looked.byRound[r.n]) r.forensics = looked.byRound[r.n];
    // Each highlight names its clip (8.17, keepLookClips kept them), none once locked.
    for (const r of rounds) {
      const h = !job.locked && job.highlights ? job.highlights.get(r.n) : null;
      if (h) r.highlight = { clip: h.name, length: h.length, kills: h.kills, cuts: h.cuts };
    }
    // A look out when its match's delete began (9.2.3, goOn) ran to its
    // answer; the narrative is asked of the model only for a match kept.
    if (job.held && !(await goOn(job))) return false;

    job.stage = 'writing';
    noteWork(job);
    let ai = null;
    // What was sent, and why it failed (9.4.1): a review left with no
    // narrative is owed it, asked again with this same body, so the same
    // matchId (markOwed). It replaces the engine's body, written from facts
    // Riot's record corrects. Asked once here, as before: the asks again come
    // after the job, never inside it.
    let body = null;
    let res = null;
    let err = null;
    if (!job.locked) try {
      body = valorantReview.requestBody({
        rounds, context, endedBy: snap.endedBy, tips: [], notes: snap.notes,
        // What the library finds again across the matches before this one.
        recurring: recurringNow(job.id),
        riot: {
          agent: riot.me && riot.me.agent, map: riot.map, score: riot.score, result: riot.result,
          scoreline: { kills: riot.me && riot.me.kills, deaths: riot.me && riot.me.deaths,
            assists: riot.me && riot.me.assists, acs: lm.acs, mvp: lm.mvp || null },
          // Both comps (8.8): the enemy's agents go to the notes and cases.
          comps: riot.comps || null,
        },
      });
      body.context = { ...body.context, proPlaybook: snap.context.proPlaybook };
      // The rank band (8.8, rankBandNow), only when one is known.
      const band = rankBandNow();
      if (band) body.context.rankBand = band;
      // Riot's match id (8.5.0): the key to the match's own name set, which the
      // server holds for its review's name gate and never sends back.
      if (lm.matchId) body.matchId = lm.matchId;
      res = await api.post(API.MATCH_REVIEW, body, job.importRun ? job.importRun.auth : authed, 60000);
      ai = res && res.ok ? res.data : null;
      if (res && res.status === 402 && res.data && res.data.error === 'cap') lockReview(job);
    } catch (e) {
      err = e;
      console.log('[review] verified narrative failed:', e.message);
    }
    if (body) job.owed = owedOf(body, failureOf(res, err), retryInOf(res), !!lm.matchId, job.riotId);
    const final = buildValorantReview({ ...vsnap, ai }, lm, extra).built;
    // The review is whole: this version is the one its page paints (8.4.1).
    job.finished = true;
    repaintReview(job, final, Object.keys(looked.frames).length ? looked.frames : null);
    job.riotLooked = true;
    return true;
  };

  // Riot's round record can fail on its own (a rate limit, a slow publish)
  // after the scoreboard has linked, so it gets retries of its own
  // (RIOT_ROUNDS_RETRY_MS in match-link.js).
  const riotThen = (lm, delays) => {
    withRiot(lm)
      .catch((e) => { console.log('[review] Riot check failed:', e.message); return false; })
      .then((ok) => {
        if (ok || job.cancelled || !delays.length) { done(); return; }
        // Armed through armTry, so a delete being tried holds it (9.2.3, holdWorkOf).
        armTry(job, () => { if (!job.cancelled) riotThen(lm, delays.slice(1)); }, delays[0] * LINK_DELAY_SCALE);
      });
  };

  const withTracker = (lm) => {
    if (job.cancelled) return;
    // FOUND WHILE ITS MATCH'S DELETE IS TRIED (9.2.3, goOn): no baseline row,
    // rank read, stop stub retired or Riot's record asked for until the
    // delete says, and all of it only for a match kept.
    if (job.held) { goOn(job).then((on) => { if (on) withTracker(lm); }); return; }
    // Kept, so a look from the screen taken later builds on this scoreboard.
    job.tracker = lm;
    const valorantReview = require('../shared/valorant-review');
    const next = buildValorantReview(snap, lm, { history: job.history });
    // ONE HISTORY ROW PER MATCH, whichever attempt found the tracker. Every
    // version of this review is built from job.history, the baseline from
    // before this match, so the row never ends up compared with itself.
    if (!job.recorded) {
      job.recorded = true;
      const row = valorantReview.historyEntry(lm, next.role);
      if (row) {
        const past = store.get('valorantHistory') || [];
        store.set('valorantHistory', [...past, row].slice(-valorantReview.BASELINE_GAMES));
      }
    }
    // RIOT HAS PUBLISHED THIS MATCH, so the rank history read as it ended,
    // without its game, is not read back: the read the save below sets off
    // (Home's, on PUSH_REVIEWS) goes past main's cache and the server's
    // (rank-history.js), and the saves after it read that one. With the next
    // match in progress that push waits for its end (pushLibrary), so the read
    // is made here instead, at once, by published() itself (9.2.3, atLink).
    if (lm.matchId && !job.rankRead) {
      job.rankRead = true;
      rankHistory.published();
    }
    // Only repainted if nothing newer has been shown since. The retry can
    // land minutes later, by which time the next match may have its own
    // review open, and a late scoreboard must not replace it with this one.
    repaintReview(job, next.built);
    if (lm.matchId) retireStopStubs(job, lm);
    noteWork(job);
    // The totals are Riot's now; the rounds follow, and they are what fixes
    // the deaths, the timing and the coach's reads.
    riotThen(lm, RIOT_ROUNDS_RETRY_MS);
  };

  (async () => {
    // A fresh tracker profile, so the stats view and the next review's
    // baseline move with the match just played.
    if (!job.importRun) try {
      const current = await fetchTrackerStats(true);
      if (current) store.set('lastMatchStats', { ...current, _at: Date.now(), _riotId: (store.get('riotId') || '').trim() });
    } catch {}
    if (job.cancelled) return;
    // THE MATCH THIS SESSION WATCHED, or nothing. fetchCoachedMatch applies
    // the map, agent, score and timing checks, so it returns null rather than
    // a plausible scoreboard from a different game.
    let lm = null;
    try { lm = await find(); } catch {}
    if (lm) { withTracker(lm); return; }
    // An imported recording has nothing to wait for: its match was published
    // long ago, or the player said it is not in the list.
    if (job.importRun) {
      job.linkMissing = 'imported';
      repaintReview(job, buildValorantReview(snap, null, { history: job.history, linkMissing: 'imported' }).built);
      noteWork(job);
      done();
      return;
    }
    // Riot publishes a few minutes after the match. A match stopped halfway,
    // or one the watch ended on a score only swiftplay ends on, may still be
    // being played, so its review keeps trying for longer (match-link.js
    // linkRetries says how long, and the AI log holds its frames longer).
    const retry = (delays) => {
      if (job.cancelled) return;
      if (!delays.length) {
        // Nothing linked. Said in the review, rather than leaving it promising
        // a grade that is not coming.
        if ((store.get('riotId') || '').includes('#')) {
          // Refused because another review holds it is not "not found", and
          // nor is a match the watch may have ended early (mayGoOn): Riot
          // publishes a match once it is over, and a later launch's late link
          // checks it again (backfill.js late()).
          const taken = /already linked/.test(String(lastTry.why || ''));
          job.linkMissing = taken ? 'taken' : mayGoOn(mctx.score) ? 'later' : true;
          // Given up: painted from the screen with why, never left loading.
          repaintReview(job, buildValorantReview(snap, null,
            { history: job.history, linkMissing: job.linkMissing }).built);
          noteWork(job);
        }
        done();
        return;
      }
      // Armed through armTry, so a delete being tried holds it (9.2.3, holdWorkOf).
      armTry(job, async () => {
        if (job.cancelled) return;
        let found = null;
        try { found = await find(); } catch {}
        if (found) withTracker(found);
        else retry(delays.slice(1));
      }, delays[0] * LINK_DELAY_SCALE);
    };
    retry(linkRetries(snap.endedBy, mctx.score));
  })();
}

/*
 * ASK COACH (8.5.0): which match a question is about, the hold of a match a
 * Stop may have left being played, the context sent and the one time fill
 * are services/ask-coach.js's, handed what they read from here. The review's
 * old text for a server from before (chatReviewContext until 8.4.4) is
 * shared/chat-context.js oldText, sent beside the v2 context.
 */
let askCoachOne = null;
function askCoach() {
  if (askCoachOne) return askCoachOne;
  const { AskCoach } = require('./services/ask-coach');
  askCoachOne = new AskCoach({
    // ask-coach.js reads the key from the store and hands it to the api: the
    // account's auth goes in its place (8.7), and "a licence" is any auth,
    // a signed in session as much as a key.
    store: {
      get: (k) => (k === 'licenseKey' ? (store.get('licenseKey') || (account.signedIn() ? 'session' : '')) : store.get(k)),
      set: (k, v) => store.set(k, v),
    },
    api: {
      get: (p, _key, ms) => api.get(p, authed, ms),
      post: (p, body, _key, ms, extra) => api.post(p, body, authed, ms, extra),
    },
    reviews: {
      list: (game) => reviewStore.list(game || null),
      get: (id) => reviewStore.get(id),
      recent: (game, n) => reviewStore.recent(game, n),
      // The fill's save: the same review, its feed, plant and comps added,
      // and every surface told, as any save is (PUSH_REVIEWS).
      saveFilled: (entry) => {
        if (!entry || reviewStore.buried(entry.id)) return;
        reviewStore.save(entry);
        breakdownCache.clear();
        pushLibrary(C.PUSH_REVIEWS, { id: entry.id, game: entry.game });
      },
    },
    present,
    matchInProgress,
    // The clips of a review's deaths kept on disk, by round, read as the
    // Moments page reads them (moments.js): Ask Coach plays them under a reply.
    clips: (id) => {
      const e = reviewStore.get(id);
      if (!e || e.game !== 'valorant') return [];
      const built = momentsOf.build('valorant', [e], {
        clips: (rid) => reviewStore.clipsOf(rid).map((c) => c.name),
        url: (rid, name) => clipScheme.urlFor(rid, name),
        frames: (rid, name) => reviewClips.frameTimes(reviewStore.clipFile(rid, name)),
      });
      const m = built && built.matches && built.matches[0];
      return (m ? m.moments : []).filter((x) => x.kind === 'death' && x.clip)
        .map((x) => ({ round: x.round, url: x.clip.url, death: x.clip.death, frames: x.clip.frames }));
    },
    game: () => gameRegistry.get(store.get('game')).id,
    patterns: (game) => controller.getPatterns(game),
    breakdown: (game) => controller.getBreakdown(game),
    tracker: () => fetchTrackerStats(),
    recentMatches: async () => (await controller.getMatches(false)).matches,
    countable: (review) => insightsOf.countable(review),
    playbookMode,
    connectedRiotId,
    // The backfill or a review's own link at work: the fill yields to them.
    busy: () => !!backfill.running || [...reviewJobs.values()].some((j) => j && !j.cancelled && !j.finished),
    lastHenrikAt: () => backfill.lastCall || 0,
    language: () => normalizeLang(store.get('language')),
    advanced: () => advancedCoaching.on(store),
    rankBand: rankBandNow,
    failureText: chatFailureText,
    lastShownKind: () => (lastReviewShown ? lastReviewShown.kind : null),
    // A round link with no clip on the PC opens the review at that round's row (CHAT_ROUND).
    openReview: (id, round) => controller.openReviewById(id, round),
    now: () => Date.now(),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    log: (...a) => console.log(...a),
  });
  return askCoachOne;
}

/** { name: base64 } to { name: data URL }, for the window. */
function dataUrls(frames) {
  const out = {};
  for (const [k, v] of Object.entries(frames || {})) out[k] = `data:image/jpeg;base64,${v}`;
  return out;
}

// ── Coaching controller ──────────────────────────────────────────────────────
// Owns the CoachingEngine instance and forwards its events onto the IPC bus.
let engine = null;

/** What the engine asks of Settings, read live, for a session or an import. */
function engineExperiments() {
  return {
    proPlaybook:  playbookMode(),
    language:     normalizeLang(store.get('language')),
    // Read when the match ends, so the review uses the setting as it is
    // then, not as it was when recording started.
    advancedTips: advancedCoaching.on(store),
    // The rank band the review is sized to (rankBandNow), read as it ends.
    rankBand: rankBandNow(),
  };
}

/*
 * IMPORT A RECORDING (8.12, docs/claude/import.md). services/import-video.js
 * does the work; this is what it is wired to. It never reaches the live
 * session: its own engine and log, no seal, no live status, no recorder. It is
 * refused while a match is played or the window sealed, waits while a recording
 * session is on its way into a match, and says nothing while sealed.
 */
const importLogsHeld = new Set();
let importerOne = null;
let importPushWaiting = null;
// The Riot ID the last match list for an import was fetched under (riotMatchesForImport).
let importListedFor = '';
const importBusy = () => matchInProgress() || windowSealed();

function pushImport(status) {
  if (importBusy()) { importPushWaiting = status; return; }
  importPushWaiting = null;
  registry.broadcast(C.PUSH_IMPORT, status);
}
function flushImportPush() {
  if (importPushWaiting && !importBusy()) pushImport(importPushWaiting);
}

async function riotMatchesForImport() {
  const riotId = (store.get('riotId') || '').trim();
  if (!riotId.includes('#') || !account.hasAuth()) return [];
  let data = null;
  for (let i = 0; i < 3 && !data; i++) {
    if (i) await new Promise((r) => setTimeout(r, 2000));
    const res = await api.get(`/api/coach/recent-matches?username=${encodeURIComponent(riotId)}`, authed, 20000).catch(() => null);
    if (res && res.ok && res.data && Array.isArray(res.data.matches)) data = res.data;
  }
  // Never an empty list: that would read as "no match to pick".
  if (!data) throw new Error('no match list');
  // The account the match picked from it belongs to: its import links under it alone (job.riotId).
  importListedFor = riotId;
  const held = new Set(reviewStore.list('valorant').map((r) => r.matchId).filter(Boolean));
  return data.matches.filter((m) => m && m.matchId && Number.isFinite(m.startedAt))
    .map((m) => ({ ...m, taken: held.has(m.matchId) }));
}

/*
 * Resolves when the review's work is done. Ten working minutes is the most it
 * is given, not counting time a match was being played: a link that threw would
 * otherwise leave the import running for good, and what was saved by then is
 * the review.
 */
const IMPORT_REVIEW_MS = 10 * 60 * 1000;
function reviewImport({ run, engine: reader, snap }) {
  snap.importRun = run;
  return new Promise((resolve, reject) => {
    let worked = 0;
    const watch = setInterval(() => {
      if (!importBusy()) worked += 5000;
      if (worked < IMPORT_REVIEW_MS) return;
      const job = reviewJobs.get(snap.startedAt);
      console.log('[import] the review ran out of time, keeping what is saved');
      if (!job) { end(reject, new Error('the review never started')); return; }
      job.finished = true;
      noteWork(job);
      releaseMatchHolds(job);
      reviewJobs.delete(snap.startedAt);
      settle({ id: job.id, locked: !!job.locked, matched: !!job.tracker });
    }, 5000);
    if (watch.unref) watch.unref();
    const end = (fn, v) => { clearInterval(watch); fn(v); };
    // Done only with a review in the library: anything else is a failed import,
    // which gives the game back, never a "done" with nothing to open.
    const settle = (v) => (v && reviewStore.get(v.id) ? end(resolve, v) : end(reject, new Error('the review was not saved')));
    run.finish = settle;
    reader.on('match-ended', (s) => onValorantMatchEnded(s));
    reader.on('match-review', (text, s) => onValorantMatchReview(text, s));
    reader.requestMatchReview(snap).catch((e) => end(reject, e));
  });
}

function importer() {
  if (importerOne) return importerOne;
  importerOne = importVideo.createImporter({
    ffmpeg: importVideo.ffmpegPath({ packaged: app.isPackaged, resourcesPath: process.resourcesPath }),
    Engine: CoachingEngine,
    READ_PATH: API.READ,
    engineOptions: () => ({ experiments: engineExperiments, recurring: () => recurringNow(null) }),
    logRoot: aiLogRoot(),
    version: app.getVersion(),
    api,
    auth: authed,
    busy: importBusy,
    // Waits from Start until the match in front of it is over.
    shouldPause: () => importBusy() || (state.isCoaching && !(engine && engine.endWatch && engine.endWatch.ended)),
    // Owned by the window (9.2.3), so the picker is modal to it and stays in
    // front of it: with no owner it dropped behind Occlara at the first click
    // on the window, and a second press opened a second one.
    chooseFile: async () => {
      const opts = {
        title: 'Import a recording', properties: ['openFile'],
        filters: [{ name: 'Video', extensions: importVideo.EXTENSIONS.slice() }],
      };
      const w = mainWindow.get();
      const r = w ? await dialog.showOpenDialog(w, opts) : await dialog.showOpenDialog(opts);
      return r && !r.canceled && r.filePaths && r.filePaths[0] ? r.filePaths[0] : null;
    },
    riotMatches: riotMatchesForImport,
    idle: () => afterMatch(() => false),
    review: reviewImport,
    push: pushImport,
    // Let go (read and reviewed, failed or stopped): the log is kept to its
    // five sessions now, as a Start keeps it (pruneAiLogIdle).
    onLog: (id, held) => {
      if (held) importLogsHeld.add(id); else importLogsHeld.delete(id);
      aiLogDirsCache = null;
      if (!held) pruneAiLogIdle('after an import');
    },
  });
  return importerOne;
}

// How old an answer about the account Start still trusts (start()).
const START_TRUST_MS = 5 * 60 * 1000;

/*
 * A START THAT NEVER REACHES A GAME IS CANCELLED (services/no-game-watch.js,
 * docs/claude/match-to-review.md "A Start that never reaches a game"). Armed
 * at a Valorant Start, checked every TICK_MS until the reader's first reply
 * that is not LOBBY, which disarms it for the session: neither Valorant nor
 * Riot's client running for 5 minutes, or the game open with nothing but
 * menus for 30, and the session is stopped with nothing kept
 * (controller.cancelNoGame). No game was reserved for it, so none is released:
 * the server reserves one only on a reply in a match, which is never LOBBY.
 */
const noGame = require('./services/no-game-watch');
let noGameWatch = null;
let noGameTimer = null;
let noGameProbing = false;
function armNoGameWatch() {
  disarmNoGameWatch();
  noGameWatch = noGame.createNoGameWatch();
  noGameWatch.arm();
  noGameTimer = setInterval(() => { noGameTick().catch((e) => console.log('[coach] no game watch:', e.message)); }, noGame.TICK_MS);
  if (noGameTimer && typeof noGameTimer.unref === 'function') noGameTimer.unref();
}
function disarmNoGameWatch() {
  if (noGameTimer) clearInterval(noGameTimer);
  noGameTimer = null;
  noGameWatch = null;
}
/** Whether the reader has seen a game this session: a reply not LOBBY, a round, a match ended. */
function engineSawGame(e) {
  return !!e && (!!e.sawGame || !!(e.ledger && e.ledger.size() > 0) || !!(e.endWatch && e.endWatch.ended));
}
async function noGameTick() {
  const w = noGameWatch;
  const e = engine;
  if (!w || noGameProbing) return;
  if (!state.isCoaching || !(e instanceof CoachingEngine)) { disarmNoGameWatch(); return; }
  if (engineSawGame(e)) { disarmNoGameWatch(); return; }
  noGameProbing = true;
  let proc = null;
  try { proc = await noGame.probeValorant(); } catch { proc = null; } finally { noGameProbing = false; }
  // Stopped, or started again, while the process list was read.
  if (w !== noGameWatch || e !== engine || !state.isCoaching) return;
  const verdict = w.check({ sawGame: engineSawGame(e), paused: !!state.isPaused, inLobby: !!e.inLobby,
    lastLobbyAt: e.lastLobbyAt || 0, process: proc });
  if (!w.armed()) { disarmNoGameWatch(); return; }
  if (verdict) controller.cancelNoGame(verdict.reason);
}

const controller = {
  /**
   * START ASKS THE ACCOUNT (8.7), and refuses only on a definite cap: the
   * server enforcing and nothing left, said by me() as capped, in an answer
   * at most START_TRUST_MS old. me() is asked at launch, on the licence
   * watch's ticks and after every game counted, and again here, in the
   * background, so Start never waits on the network: no answer, an old one,
   * an error, an old server or accounts not live on it all let the player
   * through, and the server's own 402 on the read is the cap then (silent,
   * the review saved locked).
   */
  start() {
    if (state.isCoaching) return;
    // A sign in that ended while a stop mid match held the seal: Start is the
    // player's own choice, so the session ends now (the Sign in window, or a
    // key still valid here carries on) rather than recording with no account.
    if (sessionEndedWhileRecording) {
      endSession();
      if (!account.signedIn() && !licenseService.isLocallyValid()) return;
    }
    if (account.hasAuth()) {
      const st = account.age() < START_TRUST_MS ? account.cached() : null;
      account.me().catch(() => null);
      if (st && st.capped) {
        console.log('[coach] not started: the account has no games left');
        capNoticeSoon();
        return;
      }
    }
    controller.begin();
  },
  begin() {
    if (state.isCoaching) return;
    if (!state.licenseActive) {
      // Subscription ended: refuse to coach, remind the user, and re-check in
      // case they just renewed.
      pushNotice(licenseService.endedMessage(state.licenseReason));
      revalidateNow();
      return;
    }
    // The read's gap is the Valorant engine's, which says it as it starts: a
    // League session after a Valorant one showed the Valorant tier in
    // Settings and on the Recording screen.
    state.cadence = null;

    // REFUSE RATHER THAN COACH THE WRONG GAME.
    //
    // Every engine below is Valorant: the map lock, the callout gate, the side
    // and round arithmetic, the spike. Starting it while the app is set to
    // another game would produce tips that read perfectly and describe a game
    // the player is not in, which is worse than silence because it is
    // believable. The palette and layout switching is real; the coach is not,
    // and this is where that difference gets stated out loud.
    const chosenGame = store.get('game');
    if (!gameRegistry.canCoach(chosenGame)) {
      const g = gameRegistry.get(chosenGame);
      pushNotice(`${g.label} is not reviewed yet. Switch to Valorant or League of Legends in Settings to record a match.`);
      return;
    }

    // RECORDING AGAIN, IN ANY GAME, the seal follows this recording's match
    // (syncSeal) and no longer the one a stop left held. Cleared only in the
    // Valorant path, a held seal outlived a switch to League: the player
    // pressed Start, every page and the review at the game's end stayed
    // behind "Recording stopped", and only a Stop let them out. The seal is
    // settled once each branch below is recording (syncSeal after its
    // 'coaching' status), never here: not recording yet, settling it lifted the
    // seal outright, and a Valorant engine counts as in a match from its start,
    // so a Start pressed mid match showed Home until the next tick.
    sealHeld = false;

    // A DIFFERENT GAME GETS A DIFFERENT ENGINE, never this one with a new
    // palette. League is recorded from the game client's own data while this
    // one reads a Valorant HUD every second or so. Sharing the engine would
    // mean the map lock, the callout gate and the spike arithmetic all running
    // against a game that has none of those.
    //
    // LEAGUE RECORDS AND SAYS NOTHING. It is not a live coach and must never
    // become one: Riot's policy bans overlays that provide game-session-specific
    // information previously unknown to the player, and bans apps that dictate
    // player decisions. The legitimate form, named in Riot's own words, is
    // coaching the player "game over game", so this watches the match in silence
    // and the review arrives when it is over.
    if (chosenGame === 'lol') {
      engine = new LolRecorder({
        getRole: () => store.get('lolRole') || '',
        getBand: () => store.get('lolBand') || null,
        log: (m) => console.log(m),
      });
      engine.on('status', (s) => console.log('[lol] status', JSON.stringify(s)));
      engine.on('game', (record) => {
        // Held the moment it is handed over, before anything is awaited
        // (holdLolGame says why), and let go by finishLolGameNow.
        const hold = holdLolGame(record);
        // Stopped while the game had gone quiet (lol-recorder.js stop): it
        // may still be being played, a crash or a reconnect, so the seal
        // holds until the player opens a page, as a stop mid match does.
        if (record && record.endedBy === 'stop') {
          sealHeld = true;
          heldWords = null;
          syncSeal();
          pushNotice('Recording stopped while your game was away. Its review is saved in Matches.', 'review');
        }
        finishLolGame(record, hold);
      });
      // Stopped in the middle of a game there is no review of (lol-recorder.js
      // stop): one being recorded, not finished, or one the player was not
      // found in. It is most likely still being played, so the seal holds, as
      // for the stop above. One the screen had said is not recorded is told of
      // now, since its end will not be seen.
      engine.on('held', (h) => {
        sealHeld = true;
        heldWords = 'unkept';
        syncSeal();
        if (h && h.unread) pushNotice(LOL_MISSED_STOPPED, 'missed');
      });
      // A game the player was never found in is over, with none of it recorded
      // and no review to open (lol-recorder.js unpresent): said once, when
      // nothing is played and nothing sealed, naming no one.
      engine.on('missed', () => {
        syncSeal();
        if (!matchInProgress() && !sealHeld) pushNotice(LOL_MISSED_NOTICE, 'missed');
      });
      state.isCoaching = true;
      state.isPaused = false;
      engine.start();
      // The game recorded on this PC too (8.3), if Settings says Auto, for the
      // clips of its deaths in the review. Nothing reads the screen here; the
      // recording is display capture alone, and shows nothing.
      recorder.startSession('lol');
      pushNotice('Recording. Nothing appears during your game, and the graded review opens when it ends.', 'recording');
      setStatus('coaching');
      syncSeal();
      showRecordingView();
      return;
    }

    // EVERY OTHER GAME MUST OPT IN, rather than falling through to this one.
    //
    // Before League had a branch of its own it landed here and got the
    // Valorant coach: League frames going to a prompt about spike timers, with
    // the map lock and the callout gate running against a game that has
    // neither. So a game reaches this engine only by having a live coach:
    // silence when we cannot help, never a confident answer about the wrong
    // thing.
    if (!gameRegistry.hasFeature(chosenGame, 'live')) {
      const g = gameRegistry.get(chosenGame);
      console.log(`[coach] ${g.label} has no live coach, not starting one`);
      pushNotice(`${g.label} has no live coaching yet. What is built for it so far is in the Learn section.`);
      return;
    }
    engine = new CoachingEngine({
      licenseKey:      account.hasAuth() ? authed : '',
      captureFunction: () => capture.captureScreenshot(store.get('captureQuality') === 'performance' ? 'performance' : 'standard'),
      captureSpeed:    store.get('captureSpeed') || 'auto',
      // Experimental settings, read live so flipping them in Settings applies
      // to the very next capture without restarting the session.
      experiments: engineExperiments,
      // AI decision log: per-frame screenshot + parsed STATE + tip, to disk.
      diagnostics: (rec) => { recordAiFrame(rec); feedLiveRating(rec); },
      // The look at the agent is sent the player's bar alone, cut out of the
      // read's frame and scaled up, a JPEG of the read's own quality, and
      // nothing when it cannot be cut (agent-crop.js): never the whole frame.
      cropAgent: (shot) => cropAgentBar(shot,
        CAPTURE.profiles[store.get('captureQuality') === 'performance' ? 'performance' : 'standard'].jpegQuality),
      // The library's repeating mistakes (recurringNow), read once as a match
      // ends and before its review is saved, never per frame.
      recurring: () => recurringNow(null),
    });
    // A notice with no text is the engine saying the problem it reported is
    // over (reads or capture work again); it clears only that kind of notice.
    engine.on('notice', (n) => {
      if (!n) return;
      if (n.text) pushNotice(n.text, n.kind);
      else if (state.notice && state.notice.kind === n.kind) pushNotice(null);
    });
    engine.on('cadence', (ms) => {
      state.cadence = ms;
      registry.broadcast(C.PUSH_STATE, buildState());
    });
    engine.on('status', (status) => {
      state.isPaused = status === 'paused';
      setStatus(status);
      // Paused, nothing is read, and nothing is recorded either.
      if (status === 'paused') recorder.pause();
      else if (status === 'coaching') recorder.resume();
    });
    engine.on('match-ended', (snap) => onValorantMatchEnded(snap));
    engine.on('match-review', (reviewText, snap) => onValorantMatchReview(reviewText, snap));
    engine.on('match-resumed', (r) => withdrawReview(r && r.startedAt));
    // NO AGENT CHECK AT START (8.4.4). The record card asked "Playing <X>?" off
    // a frame taken three seconds in, usually agent select, which named a
    // teammate's agent; the engine now reads the agent off the player's own
    // HUD in the match (lookForAgent), and Riot's record names it once the
    // match is linked. Nothing of it reaches a window.
    // The server rejected our license key (401/403), confirm with an immediate
    // re-validation so a genuinely ended subscription locks fast (and a transient
    // server error does not, since revalidate is authoritative).
    engine.on('auth-suspect', () => recheckAuth());

    state.isCoaching = true;
    state.isPaused   = false;
    state.sessionStartedAt = Date.now();   // drives the 5-minute grading gate
    store.set('coachStartCount', (store.get('coachStartCount') || 0) + 1);
    state.notice     = null;
    engine.start();
    // A fresh tracker profile for the stats view and the review's baseline.
    fetchTrackerStats(true).catch(() => {});
    startAiLog();   // fresh AI decision-log folder for this session
    // The match recorded on this PC, if Settings says Auto (recorder.js). The
    // reads stay on the GDI helper until its stream has been shown to see
    // the game, and go back to it the moment recording stops.
    recorder.startSession('valorant');
    setStatus('coaching');
    syncSeal();
    showRecordingView();
    armNoGameWatch();
    console.log('[coach] started');
  },
  /**
   * A START THAT NEVER REACHED A GAME (noGameTick): stopped, and nothing of
   * it kept. The recording is stopped and deleted with no counts sent, the
   * session's AI log folder deleted, and no review is built (the reader's
   * ledger is empty, so its stop asks for none). Ready again at once, with one
   * calm line in the notice strip that names no match. Never while a match is
   * seen or a stop mid match holds the seal: a match always wins.
   */
  cancelNoGame(reason) {
    if (!state.isCoaching || !(engine instanceof CoachingEngine)) return false;
    if (engineSawGame(engine) || sealHeld) return false;
    console.log(`[coach] no game since Start (${reason}): stopped, the recording and the AI log discarded, nothing counted`);
    controller.stop({ discard: true });
    pushNotice(noGame.NOTICE, 'no-game');
    syncSeal();
    return true;
  },
  stop(opts) {
    if (!state.isCoaching) return;
    const discard = !!(opts && opts.discard === true);
    disarmNoGameWatch();
    state.isCoaching = false;
    state.isPaused   = false;
    // A review's Riot link keeps trying after recording stops: the player who
    // stops on the end screen is the usual case, and Riot publishes a few
    // minutes later. The link is verified against the coached window, map and
    // agent, so a late answer can only ever be that match.
    // The match just played should show in stats right away, not after a cache
    // window. The grade is written by the post-match review, per match.
    matchesClient = { competitive: emptyMatchBucket(), unrated: emptyMatchBucket() };
    rankHistory.clear();
    // The session's notices end with it ("Recording...", a server that was
    // down). A licence notice stays, it is still true. Cleared before the engine
    // stops, because stopping can leave a notice of its own about the review.
    if (state.licenseActive) state.notice = null;
    // The engine first: a match stopped halfway is held as it ends (its
    // 'match-ended'), then the recording stops with its last chunks written.
    if (engine) { engine.stop(); engine = null; }
    if (discard) {
      recorder.stopSession({ discard: true });
      discardAiLog();
    } else {
      recorder.stopSession();
      endAiLog();
    }
    setStatus('stopped');
    // The Recording view goes with the recording: the page the player was on
    // comes back (a stop mid match still holds the seal, syncSeal).
    try { mainWindow.setRecordingView(false); } catch (e) { console.warn('[coach] recording view:', e.message); }
    console.log('[coach] stopped');
    // A cap's notice held through the session, said now unless a seal holds.
    // And a sign in the server stopped taking during the session (onRefused)
    // goes back to the Sign in window, but only once no seal holds: a stop in
    // the middle of a match holds it (flushAccountWaits).
    flushAccountWaits();
  },
  pauseResume() {
    // The League recorder has nothing to pause: it reads what the game client
    // reports, and the hotkey used to throw on it.
    if (!state.isCoaching || !engine || typeof engine.pause !== 'function') return;
    if (state.isPaused) engine.resume();
    else                { engine.pause(); }
    // state.isPaused + status pushes are driven by the engine 'status' event.
  },
  getState() { return buildState(); },
  /** Whether Home is asking the live rating's one question now (LIVE_RATING_ANSWER takes Home's answer only then). */
  liveRatingAskOpen() { return liveRatingAskOpen(); },

  /**
   * The match library: saved reviews, newest first, one game or all. Each row
   * says whether the AI log still holds its match, for the eye on it, and
   * nothing about where: that is found again when the eye is pressed. And the
   * step a review still being built is on (8.4.1), so its row and Home's last
   * match say it is being checked where its grade would be, half done.
   */
  listReviews(game) {
    const rows = reviewStore.list(game || null);
    fillRowRatings(rows);
    return rows.map((row) => ({ ...row, aiLog: aiLogStateOf(rowLogEntry(row)), work: workForId(row.id),
      ...(row.rating === undefined && rowRatings.has(row.id) ? { rating: rowRatings.get(row.id) } : {}) }));
  },
  /**
   * HOME'S (REVIEW_GET, its one caller): a saved review as Home reads it, the
   * newest's and the one that lends its fix, with WHAT HOME DRAWS OF ITS CLIPS
   * AND NO MORE (9.2.3): the fix card's one frame, and the frame times of its
   * one clip, picked by the rule the preload draws the card by (home-model.js
   * fixPick). It sent every frame the review kept as data URLs, five a look
   * and up to fifty a review, every kept clip's poster, read off the disk each
   * time, and every clip's frame times, on every Home paint: its load, each
   * save and each step of a review's work.
   */
  getReview(id) {
    const e = reviewStore.get(id);
    if (!e) return null;
    const out = present(e.review, true);
    if (!e.review.id) return out;
    const read = new Map();
    const frameOf = (name) => {
      if (!read.has(name)) {
        const b64 = reviewStore.frame(e.review.id, name);
        read.set(name, b64 ? `data:image/jpeg;base64,${b64}` : null);
      }
      return read.get(name);
    };
    const pick = homeFix.fixPick(out, frameOf);
    if (!pick) return out;
    const { c, f, shot, clip } = pick;
    // The clip it plays, with its frames and its death placed by them, as present() gives every other page.
    const times = clip ? reviewClips.frameTimes(reviewStore.clipFile(e.review.id, f.clip)) : null;
    const played = times && times.times.length
      ? { ...c, forensics: { ...f, clipFrames: times, clipDeath: reviewClips.placedIn(f.clipDeath, times) } } : c;
    return { ...out, rounds: out.rounds.map((x) => (x === c ? played : x)), ...(shot ? { frameData: { [shot.name]: shot.src } } : {}) };
  },
  /** Open the review page on one saved review, at one of its rounds when asked (8.7). */
  openReviewById(id, round) {
    const e = reviewStore.get(id);
    if (!e) return;
    setReviewJump(e.review.id || id, round);
    // As saved: showReview presents what it sends, and holds the review as main has it.
    showReview(withFrames(e.review));
    openPage('review');
    // Its narrative still owed is asked again as it opens (9.4.1), never mid match.
    if (e.review.narrativeOwed && !e.review.summary) narrativeRetry().ask(id, 'open').catch(() => {});
  },
  /** Try again on a review still missing the coach's read (9.4.1, narrative-retry.js). */
  retryNarrative(id) {
    if (!id) return { error: 'gone' };
    if (matchInProgress() || windowSealed()) return { error: 'match' };
    if (!account.hasAuth()) return { error: 'failed' };
    return narrativeRetry().ask(id, 'player');
  },
  /**
   * The eye on a library row and on the review page (8.2): the AI log, on that
   * match's frames. The page names the review and nothing else, and which
   * session and which frames are decided here, from the review. A match the
   * log no longer holds opens on a window that says so, never on another
   * session in its place. Mid match it does nothing, as Ctrl+Shift+E does:
   * nothing opens over a match in progress, and its page is sealed anyway.
   *
   * AT ONE MOMENT OF IT (8.2), from the eye on a death the coach looked at:
   * `at`, when the frame it looked at was captured, opens the log on that
   * frame. Only a time inside the match's own window counts, and anything
   * else opens the match on its first death as before.
   */
  openReviewAiLog(id, at) {
    if (matchInProgress()) return;
    const e = reviewStore.get(id);
    const scope = e ? aiLogScopeOf(reviewLogEntry(e.review, e.at)) : null;
    if (scope === null) return;   // nothing was recorded, so no eye was offered
    const moment = scope && typeof at === 'number' && Number.isFinite(at)
      && at >= scope.from && at <= scope.to + 5000 ? at : null;
    aiLogWindow.open(moment === null ? { scope: scope || { gone: true } } : { scope, at: moment });
  },
  /**
   * What keeps happening across the last matches of one game. The lists are
   * the last ten RECORDED matches' (patterns.js), so more are read than ten,
   * to find them behind the matches graded from Riot's record. The library's
   * and Home's progress (8.7, progress.js libraryProgress) comes from the same
   * read, so neither page asks again.
   */
  getPatterns(game) {
    const g = game || gameRegistry.get(store.get('game')).id;
    const recent = reviewStore.recent(g, patternsOf.LOOK_BACK);
    return { game: g, ...patternsOf.summarise(recent), progress: progressOf.libraryProgress(recent) };
  },
  /**
   * One review against the ones before it (8.7, progress.js matchProgress),
   * for the review page: its own game's last LOOK_BACK reviews. Null for a
   * review the store does not hold, or one older than that window.
   */
  getProgress(id) {
    const e = id ? reviewStore.get(id) : null;
    if (!e) return null;
    return progressOf.matchProgress(reviewStore.recent(e.game, patternsOf.LOOK_BACK), id);
  },
  /**
   * WHAT RIOT'S RANK RECORD SAYS OF ONE REVIEW (8.7.9, REVIEW_RIOT): the RR
   * chip on its header and Riot's accolades for its "What went well", both
   * by its Riot match id (riot-rank.js). The RR is Home's own rule, the
   * library's rows through rrForRows, so the review and its row never
   * disagree. Read from what main holds or its five minute rank history, never
   * a read of its own mid match: null then, sealed, for League, or without a
   * Riot ID. Only RR as the game shows it, never the history's elo.
   */
  async getReviewRiot(id) {
    if (matchInProgress() || windowSealed()) return null;
    const e = typeof id === 'string' && id ? reviewStore.get(id) : null;
    if (!e || (e.game || String(id).split('-')[0]) !== 'valorant' || !e.review || e.review.kind !== 'valorant') return null;
    const riotId = (store.get('riotId') || '').trim();
    if (!riotId.includes('#')) return null;
    const history = await this.getRankHistory(false).catch(() => null);
    if (matchInProgress() || windowSealed()) return null;
    const rows = reviewStore.list('valorant');
    const rr = rrForRows(rows, history)[id];
    const matchId = e.review.matchId || null;
    const chip = riotRank.rrChip(rr, pointForMatch(history, matchId));
    const st = guardedTrackerPair().stats;
    const accolades = matchId && st ? riotRank.accoladeLines(st.accolades, matchId) : [];
    // A rated match that ended within the hour with no RR yet is one Riot has
    // not published (8.7.9): `waiting` has the review page ask again later.
    const waiting = !chip && rrWaitingFor(rows.find((r) => r && r.id === id), rr, Date.now());
    if (waiting) return { rr: null, accolades, waiting: true };
    return chip || accolades.length ? { rr: chip, accolades } : null;
  },
  /** Each rated Valorant row's RR chip in Matches (8.7.9, REVIEWS_RR), by row id; {} otherwise. */
  async getReviewsRR(game) {
    if (game !== 'valorant' || matchInProgress() || windowSealed()) return {};
    if (!(store.get('riotId') || '').trim().includes('#')) return {};
    const history = await this.getRankHistory(false).catch(() => null);
    if (matchInProgress() || windowSealed()) return {};
    const rows = reviewStore.list('valorant');
    const rr = rrForRows(rows, history);
    const out = {};
    for (const r of rows) {
      const chip = riotRank.rrChip(rr[r.id], pointForMatch(history, r.matchId));
      if (chip) out[r.id] = chip;
    }
    return out;
  },
  /**
   * The Moments page (8.7, src/shared/moments.js): every death and highlight
   * of one game's saved reviews, newest first, the clips kept beside them by
   * their URLs, and the compilation by the patterns across matches. The same
   * read the patterns are made from, and what is on disk beside each review.
   */
  getMoments(game) {
    const g = game || gameRegistry.get(store.get('game')).id;
    // The patterns' own window, so the compilation counts what Patterns counts.
    const recent = reviewStore.recent(g, patternsOf.LOOK_BACK);
    return withPosters(momentsOf.build(g, recent, {
      patterns: patternsOf.summarise(recent),
      clips: (id) => reviewStore.clipsOf(id).map((c) => c.name),
      url: (id, name) => clipScheme.urlFor(id, name),
      // Each kept clip's frames, for the player's frame step and marks (read once a file).
      frames: (id, name) => reviewClips.frameTimes(reviewStore.clipFile(id, name)),
      recordingMode: store.get('recordingMode') === 'off' ? 'off' : 'auto',
    }));
  },
  /** By map and agent (champion), counted from every saved review of one game. */
  getBreakdown(game, opts) {
    const g = game || gameRegistry.get(store.get('game')).id;
    const queue = opts && typeof opts.queue === 'string' ? opts.queue : 'All';
    const key = `${g}|${queue}`;
    if (!breakdownCache.has(key)) {
      breakdownCache.set(key, breakdownOf.build(g, reviewStore.recent(g, MAX_REVIEWS), { queue }));
    }
    return breakdownCache.get(key);
  },
  /**
   * Settings' line under Record match video (8.3): what the clips kept beside
   * the reviews take together, against the cap, counted off the disk.
   */
  clipsUsage() {
    const u = reviewStore.clipUsage();
    return { bytes: u.bytes, clips: u.clips, reviews: u.reviews, capGB: clips.capGB(store.get('clipCapGB')) };
  },
  /**
   * Clear clips, in Settings: every clip goes, every review keeps its frames
   * and facts and says so. Refused mid match or sealed (9.1), as deleting a
   * match or one clip is: Settings paints nothing of the answer and asks
   * again for the usage. Our own ffmpeg on a clip is stopped first, and a
   * clip that will not go yet is tried again (freeClips, 9.2.1); each review
   * is told as its clips go, and one still on disk at the end is counted in
   * the usage Settings paints, with Clear clips on to press again.
   */
  async clearClips() {
    if (importBusy()) return { ok: false, error: 'match' };
    await clearEveryClip();
    return this.clipsUsage();
  },
  /**
   * Grade the recent matches of the Riot ID in Settings. No page asks for it
   * since Matches' button went; the Riot ID's check (testTracker, below)
   * starts the same run, and check:clips drives it through BACKFILL_START.
   */
  startBackfill() {
    const riotId = (store.get('riotId') || '').trim();
    if (!riotId.includes('#')) {
      return { ...backfill.getStatus(), state: 'error', error: 'no-riot-id', message: 'Add your Riot ID in Settings first.' };
    }
    return backfill.start(riotId);
  },
  getBackfillStatus() { return backfill.getStatus(); },

  // Import a recording (8.12). Nothing is answered or started mid match.
  async importGet(withGate) {
    if (importBusy()) return { sealed: true };
    const imp = importer();
    const gate = withGate ? await imp.gate() : null;
    return { status: imp.status(), gate, card: gate ? usage.importCard(gate) : null };
  },
  async importPick() {
    if (importBusy()) return { error: 'match' };
    return importer().pick();
  },
  async importStart(matchId) {
    if (importBusy()) return { error: 'match' };
    return importer().start({ matchId });
  },
  async importCancel() { return importer().cancel(); },
  async importClose() { return importer().forget(); },
  /**
   * Delete an imported recording from Occlara (8.12): its review, the clips and
   * frames kept beside it, and its AI log folder. The player's own video file
   * is not ours and is never touched; Occlara never copied it. The game it used
   * stays used.
   */
  /** Further explain on one death of a saved review (8.13). */
  explainDeath(id, n) {
    if (!Number.isInteger(n) || n < 1 || !id) return { error: 'gone' };
    if (!account.hasAuth()) return { error: 'failed' };
    return explainer().explain(id, n);
  },
  /** Whether a key can flag a death: allowed, and not held by another app (8.13). */
  testFlagKey(accel) {
    const c = flagKeys.check(accel);
    if (!c.ok) return c;
    return hotkeys.flagKeyFree(c.accel) ? c : { ok: false, why: 'Another app is using that key. Choose another.' };
  },

  /**
   * DELETE A WHOLE MATCH (9.1, the owner's item 18), from a Matches row's menu
   * or the review, after the page's own confirm. Everything Occlara kept of it
   * goes: the review, its clips and their posters, its kept frames (its
   * folder), its library row and its year record (review-store.js remove), and
   * for an import the AI log folder made for it; the panel's last grade, an
   * open review page and the history's entries of it follow (dropReview). A
   * recorded match's frames in the AI log stay with their session, which the
   * log prunes itself, as they did before 9.1. And since 9.2.3 one small row
   * stays, so the match is not filed again: in deleted.json, for a year (the
   * newest 500), its id, game, Riot match id and times, and for a recording
   * never linked the window, map, agent and score it claimed of Riot's list
   * (review-store.js entomb), nothing else of the review. Refused mid match
   * or sealed, and while the review is still being built (its link, its
   * clips).
   *
   * ALL OF IT OR THE MATCH STAYS (9.2.2). Our poster ffmpeg reading one of
   * its clips, or another program with one open, refused that file's delete,
   * and the match was taken off the library with part of its folder left
   * behind. Now the posters of this match's clips are let go of first and a
   * file that will not go is tried again for about four seconds (freeClips),
   * through review-store.js removeMatch, which deletes the review's own file
   * and row only once every other file of it is gone. Still held at the end,
   * it answers 'held', never ok: the match stays listed and whole but for the
   * clips that went, each said deleted by the player, and the pages are told
   * of those clips as of a clip deleted alone.
   *
   * AND IT STAYS DELETED (9.2.2): its id buried (review-store.js bury)
   * before the first try, so no link try, look, League clip or backfill
   * saves it back; one press at a time per match, and mid match or work on
   * it asked again before every try. 9.2.2 stopped its jobs before the first
   * try too. Since 9.2.3 (the review of 9.2.2) its work is held instead
   * while it is tried (holdWorkOf); once it all went, its jobs are stopped
   * (cancelJobsOf) and it is kept as deleted for a year, the newest 500
   * (removeMatch, entomb), its Riot match id and what a recording never
   * linked claimed of Riot's list with it, so Connect leaves it out after a
   * restart too. A delete that does not take unburies it, and its work goes
   * on where it was (letWorkGo): its Riot link tries armed again.
   */
  async deleteMatch(id) {
    if (importBusy()) return { ok: false, error: 'match' };
    if (typeof id !== 'string' || !REVIEW_ID_RE.test(id)) return { ok: false, error: 'bad' };
    // ONE PRESS AT A TIME FOR A MATCH (9.2.2). A delete can wait seconds on a
    // held file, and a second press for the same match ran its own tries
    // beside it, the removal told twice. Now it waits for the first and then
    // finds what that one left: gone, or the match kept.
    const before = matchDeletes.get(id);
    let over = () => {};
    const mine = new Promise((resolve) => { over = resolve; });
    matchDeletes.set(id, mine);
    // The jobs this press holds, until it says whether the match went.
    let held = null;
    try {
      if (before) await before;
      // Asked again after any wait: a match may have begun in it.
      if (importBusy()) return { ok: false, error: 'match' };
      const e = reviewStore.get(id);
      if (!e || !e.review) return { ok: false, error: 'gone' };
      const log = e.review.imported === true ? e.review.importedLog || null : null;
      const working = () => !!workForId(id) || !!(log && importLogsHeld.has(log));
      if (working()) return { ok: false, error: 'working' };
      // NOTHING SAVES IT AGAIN (9.2.2): buried before the first try, so no
      // job, look, clip cut or backfill writes it while the delete is tried,
      // and (9.2.3) its work held, never ended, until the delete says (holdWorkOf).
      reviewStore.bury(id);
      held = holdWorkOf(id);
      const had = reviewStore.clipsOf(id).map((c) => c.name);
      // What the next launch keeps of it once it all went (removeMatch,
      // entomb): its Riot match id, and the time a recording never linked
      // claimed of Riot's list (backfill.js claimOf). Never a throw out of it.
      let claim = null;
      try { claim = e.game === 'valorant' ? claimOf(e) : null; } catch { claim = null; }
      const keep = { matchId: typeof e.review.matchId === 'string' && e.review.matchId ? e.review.matchId : null, claim };
      // And asked again before every try, the wait between them seconds long:
      // a match begun or work taken on it stops the delete there.
      let stopped = null;
      const all = await freeClips({ id }, () => {
        if (importBusy()) stopped = 'match';
        else if (working()) stopped = 'working';
        return stopped ? true : reviewStore.removeMatch(id, keep);
      });
      if (!all || stopped) {
        reviewStore.unbury(id);
        const gone = had.filter((n) => !reviewStore.hasClip(id, n));
        // Kept: its work goes on where it was (9.2.3), its link tries armed again.
        letWorkGo(id, held, gone);
        held = null;
        for (const clip of gone) pushLibrary(C.PUSH_REVIEWS, { id, game: e.game, clip, removed: true });
        const now = reviewStore.get(id);
        if (gone.length && now && !importBusy() && lastReviewShown && lastReviewShown.id === id) showReview(withFrames(now.review));
        if (stopped) {
          console.warn(`[reviews] ${id} was not deleted: ${stopped === 'match' ? 'a match began' : 'work began on it'} while it was tried (${gone.length} of ${had.length} clips went)`);
          return { ok: false, error: stopped };
        }
        console.warn(`[reviews] ${id} could not be deleted whole: a file of it is open in another program (${gone.length} of ${had.length} clips went)`);
        return { ok: false, error: 'held' };
      }
      // GONE, ALL OF IT: its work stops now (9.2.3), and what it saved while
      // the delete was tried is never kept.
      savesHeld.delete(id);
      cancelJobsOf(id);
      held = null;
      // The review page on it goes back where the player came from (or to
      // Matches) before it goes, rather than to Home as a withdrawn one does.
      // Never mid match: the seal has the window then.
      const open = !importBusy() && mainWindow.current().page === 'review' && lastReviewShown && lastReviewShown.id === id;
      if (open) {
        lastReviewShown = null;
        mainWindow.historyDrop((x) => x.page === 'review' && x.key === id);
        const here = mainWindow.historyCurrent();
        if (here && historyOk(here)) showEntry(here); else openPage('matches');
      }
      reviewGone(id, e.game || String(id).split('-')[0] || 'valorant');
      if (log) {
        aiLogStore.removeImported(aiLogRoot(), log);
        aiLogDirsCache = null;
        aiLogSpansCache.delete(log);
      }
      // The import panel must not go on offering to open what is gone.
      const s = importer().status();
      if (s.state === 'done' && s.reviewId === id) importer().forget();
      console.log(`[reviews] deleted by the player: ${id}`);
      return { ok: true, id };
    } catch (err) {
      // A delete that threw part way keeps a match that is still there
      // saveable, its work going on; one that is gone has its work stopped.
      if (reviewStore.has(id)) {
        reviewStore.unbury(id);
        if (held) letWorkGo(id, held, []);
      } else if (held) {
        savesHeld.delete(id);
        cancelJobsOf(id);
      }
      throw err;
    } finally {
      over();
      if (matchDeletes.get(id) === mine) matchDeletes.delete(id);
    }
  },

  /**
   * DELETE ONE CLIP (9.1, the owner's item 18, the Clips page): the file and
   * its poster (review-store.js removeClip), and the review told the player
   * deleted it (review.clipsDeleted), so Clips' row reads "Clip deleted" and
   * the review "You deleted its clip.", never "Clip gone". The review keeps
   * its frames, facts and grade; an open review page on it repaints without
   * the clip, from the review as it is saved now. Our own ffmpeg on it is
   * stopped first and a delete that does not take is tried again (freeClips,
   * 9.2.1); one still held at the end answers 'held', never 'gone'.
   */
  async deleteClip(id, name) {
    if (importBusy()) return { ok: false, error: 'match' };
    if (typeof id !== 'string' || typeof name !== 'string' || !reviewStore.clipFile(id, name)) return { ok: false, error: 'bad' };
    const e = reviewStore.get(id);
    if (!e) return { ok: false, error: 'gone' };
    if (workForId(id)) return { ok: false, error: 'working' };
    if (!reviewStore.hasClip(id, name)) return { ok: false, error: 'gone' };
    let bytes = 0;
    const went = await freeClips({ id, names: [name] }, () => {
      bytes = reviewStore.removeClip(id, name);
      return bytes > 0 || !reviewStore.hasClip(id, name);
    });
    if (!bytes) return { ok: false, error: went ? 'gone' : 'held' };
    // A review still improved by its job (its link tries, 9.2.2): the job's
    // next version says the player deleted it too, and no look cuts it again.
    for (const job of reviewJobs.values()) {
      if (job && job.id === id) job.clipsDeleted = [...new Set([...(job.clipsDeleted || []), name])].slice(-32);
    }
    if (lastReviewShown && lastReviewShown.id === id) showReview(withFrames((reviewStore.get(id) || e).review));
    pushLibrary(C.PUSH_REVIEWS, { id, game: e.game, clip: name, removed: true });
    console.log(`[clips] deleted by the player: ${id} ${name}`);
    return { ok: true, id, clip: name, bytes };
  },

  /**
   * A CLIP'S FILE IN EXPLORER (9.1, the owner's item 18): Explorer opened on
   * its folder with the file selected (shell.showItemInFolder). Only a clip
   * of a review, by its id and its name, inside the review store's own
   * folder, and on disk; never a path a page names. Not mid match or sealed,
   * as it would open over the game.
   */
  revealClip(id, name) {
    if (importBusy()) return { ok: false, error: 'match' };
    const file = typeof id === 'string' && typeof name === 'string' ? reviewStore.clipFile(id, name) : null;
    if (!file || !storageUsage.inside(reviewStore.root, file)) return { ok: false, error: 'bad' };
    if (!reviewStore.hasClip(id, name)) return { ok: false, error: 'gone' };
    shell.showItemInFolder(file);
    return { ok: true };
  },

  /**
   * THE KEPT RECORDINGS' FOLDER IN EXPLORER (Settings' Open folder under Keep
   * full match recordings, kept-recordings.js): main's own folder, made if it
   * is not there yet, never a path a page names. Not mid match or sealed, as
   * it would open over the game.
   */
  openKeptRecordings() {
    if (importBusy()) return { ok: false, error: 'match' };
    const dir = keptRoot();
    try { fs.mkdirSync(dir, { recursive: true }); } catch { return { ok: false, error: 'folder' }; }
    shell.openPath(dir);
    return { ok: true };
  },

  /**
   * WHAT OCCLARA KEEPS ON THIS PC (9.1, the owner's item 18, Clips' storage
   * bar): the clips, the recordings, the frames and the rest, the total and
   * the room left on the drive (services/storage-usage.js), the cap, and what
   * can be cleared by the player (the clips, by CLIPS_CLEAR or one at a time:
   * the recordings are held only until a match's clips are cut and go at
   * every quit, and the frames are thinned by the log itself). Null mid match.
   */
  async storage() {
    if (importBusy()) return null;
    const out = await storageUsage.measure({
      reviews: reviewStore.root,
      recording: path.join(app.getPath('userData'), 'recording'),
      aiLog: aiLogRoot(),
      freeBytes: (dir) => require('./services/recorder').realFreeBytes(dir),
      driveOf: (dir) => require('./services/pc-check').driveOf(dir),
    });
    // recordNeeds (9.1, Clips' storage): the free space the recorder's disk
    // guard asks before it starts (recorder.js DISK_START_BYTES), so the page
    // says plainly when the drive is too full to record a match.
    return { ...out, capGB: clips.capGB(store.get('clipCapGB')), clearable: { clips: out.clips.count > 0 },
      recordNeeds: require('./services/recorder').DISK_START_BYTES };
  },

  /** THE HISTORY (9.1): one step, from a page's arrow or a mouse button ({ dir, from, fallback }), and the state after it. */
  navHistory(m) {
    const o = m && typeof m === 'object' ? m : {};
    const from = o.from === 'mouse' ? 'mouse' : 'page';
    return navHistory(o.dir === 'forward' ? 'forward' : 'back', from, typeof o.fallback === 'string' ? o.fallback : null);
  },
  historyState() { return mainWindow.historyState(); },
  /** Still while recording (9.1): what a surface loading now should be. */
  stillState() { return { still: !!state.isCoaching }; },
  async importAction(what, id) {
    if (importBusy()) return { ok: false, error: 'match' };
    if (what === 'upgrade') return profileIpc.plans();
    if (what === 'buy') { openPage('profile'); return { ok: true }; }
    if (what === 'open' && id && reviewStore.get(id)) { controller.openReviewById(id); return { ok: true }; }
    if (what === 'licence' && app.isPackaged) {
      const err = await shell.openPath(path.join(process.resourcesPath, 'ffmpeg-NOTICE.txt'));
      return { ok: !err };
    }
    return { ok: false };
  },

  toggleMinimizePanel() {
    // Ctrl+Shift+M and the tray menu's Show or Hide: the main window out of
    // sight, or back, the corner mark and the tray following it
    // (onMainWindow). Back mid match, it comes up without taking the keyboard
    // from the game.
    return mainWindow.toggleHidden({ focus: !matchInProgress() });
  },
  /**
   * THE TRAY ICON OPENS THE APP (8.4.1). Clicked or double clicked, the window
   * comes up and to the front on the page it was on, from hidden, minimised or
   * behind another window, and the seal settled first decides what it shows:
   * mid match, the Recording screen. A click never hides it: the icon only had
   * a double click, and that toggled, so a window behind the game went out of
   * sight on it, and a single click did nothing at all. The player is in the
   * notification area, not the game, so the window takes the focus. (The
   * tray is only there while the app's surfaces are, so nothing is asked of
   * them here.)
   */
  showWindow() {
    syncSeal();
    mainWindow.reveal();
  },
  /**
   * The top strip's buttons. Its X closes the window as Alt+F4 and the
   * taskbar's Close do, and closing quits (8.4.1, quitFromClose), asking first
   * only when quitting would lose a match being recorded or a review still
   * being built.
   */
  windowAction(action) {
    if (action === 'minimize') mainWindow.minimize();
    // The bar's "Recording" (9.1): back to the Recording view, only while recording.
    else if (action === 'recording') showRecordingView();
    else if (action === 'maximize') mainWindow.toggleMaximize();
    else if (action === 'close') mainWindow.close();
    // The account menu (8.9.1) floats over the page in a view of its own
    // (main-window.js openMenu, SHELL_MENU); 'drawer-close' still shuts it.
    else if (action === 'drawer-open') mainWindow.setDrawer(true);
    else if (action === 'drawer-close') mainWindow.setDrawer(false);
  },
  /** A page of the main window, by its id in src/shared/shell-nav.js. */
  showPage(id) {
    // What's new opened: the update line on Home has done its job.
    if (id === 'whatsnew') changelogIpc.opened();
    openPage(id);
  },
  /** A page painted itself armed, and may be let in (main-window.js). */
  pageReady(id, sender) { mainWindow.pageReady(id, sender); },
  getShell() { syncSeal(); return mainWindow.shellState(); },
  // The live status as it stands (pushLive), for a shell loaded mid match.
  getLive() { pushLive(); return liveNow; },
  // The stream widget's address to the clipboard (Settings' Copy), only while served.
  copyRatingWidget(size) {
    const url = ratingStream && ratingStream.running() && liveRatingSwitch.stream ? ratingStream.url(size === 'compact' ? 'compact' : 'standard') : null;
    if (!url) return { ok: false };
    clipboard.writeText(url);
    return { ok: true };
  },
  // Settings, at one of its rows where a page asks (9.1: 'clips', from Clips'
  // Storage card), the row taken once by Settings as it shows (SETTINGS_AT).
  openSettings(at) {
    settingsAtWant = at === 'clips' ? { at, until: Date.now() + 5000 } : null;
    openPage('settings');
  },
  settingsAt() {
    const w = settingsAtWant;
    settingsAtWant = null;
    return w && Date.now() <= w.until ? w.at : null;
  },
  openHistory()   { openPage('matches'); },
  // THE WEEKLY REPORT IS SEALED LIKE EVERY SURFACE (screen-silence.md): its
  // recurring mistakes and their fixes are coaching, so mid match or sealed
  // it does not open (the tray's Weekly Report, Stats' button), and one open
  // is closed as the seal comes on (syncSeal).
  openWeekly()    { if (surfaceBusy()) return; weeklyWindow.open(); },
  // League's lessons the same: the shell's Learn row and a League review's
  // next lesson open nothing mid match or sealed, and closeLearn shuts one.
  openLearn()     { if (surfaceBusy()) return; learnWindow.open(); },
  /**
   * The last review. Mid match it does nothing: the review of a match in
   * progress does not exist yet, and opening an older one over the game helps
   * nobody. After a restart the newest saved review stands in.
   */
  openReview() {
    if (matchInProgress()) return;
    if (!lastReviewShown) {
      const top = reviewStore.list()[0];
      const e = top && reviewStore.get(top.id);
      if (e) lastReviewShown = withFrames(e.review);
    }
    // The review page is kept between visits, so it is painted again: a review
    // withdrawn or taken back since would otherwise come back from the old
    // paint. With none left it loads again, onto its empty state.
    if (lastReviewShown) showReview(lastReviewShown);
    openPage('review', { reload: !lastReviewShown });
  },
  /** The last graded League game, so a review window opened later still paints. */
  // WHICHEVER REVIEW ARRIVED LAST, not specifically the League one.
  //
  // The channel name is historical: this window was built for League and is now
  // the post match review window for every game. The renderer branches on
  // review.kind, so the honest answer to "what should this window show" is the
  // most recent review of either kind. Returning the League one unconditionally
  // meant a player of the other game who opened the window by hand saw either
  // nothing or last week's League game.
  getLolReview() {
    if (!lastReviewShown) {
      const top = reviewStore.list()[0];
      const e = top && reviewStore.get(top.id);
      if (e) lastReviewShown = withFrames(e.review);
    }
    return present(lastReviewShown);
  },

  /**
   * Everything the learning surface needs, in one call.
   *
   * Assembled here rather than fetched, because the curriculum and the roster
   * are both shipped with the app: this works with no network, no licence check
   * and no server, which is the point of a section you open between games.
   */
  getLearn() {
    const curriculum = require('../shared/lol-curriculum');
    let starters = {};
    let patch = 'unknown';
    try {
      const champs = require('../shared/lol-champions');
      patch = champs.patch();
      // Resolve each curated pick against the real roster. A champion that has
      // been renamed or removed upstream is DROPPED rather than drawn as a
      // broken card, which is the same silence rule the rest of the app follows.
      for (const [lane, picks] of Object.entries(champs.STARTERS)) {
        const resolved = picks
          .map((p) => { const c = champs.champion(p.id); return c ? { name: c.name, icon: c.icon, why: p.why } : null; })
          .filter(Boolean);
        if (resolved.length) starters[lane] = resolved;
      }
    } catch (err) {
      // No generated data in this build. The curriculum still works on its own,
      // and the surface says so rather than showing an empty panel.
      console.warn('[learn] champion data unavailable:', err.message);
    }
    // THE ASSIGNMENT: one skill, chosen by the coach rather than the player.
    // Given twelve free choices players pick the interesting ones and skip
    // warding, which is the one that would have moved them two divisions.
    const lessons = require('../shared/lol-lessons');
    const targetTable = require('../shared/lol-targets');
    const grader = require('../shared/lol-grader');

    // The games kept since 9.2.3 alone (lol-grader.js trusted), as a review's
    // baseline is: one kept before is no last game and no baseline, its CS at
    // 10 an end screen copy's final CS and every count off the events a 0.
    const history = grader.trusted(store.get('lolHistory') || []);
    const role = store.get('lolRole') || '';
    const bandN = store.get('lolBand') || targetTable.DEFAULT_BAND;
    const last = history.length ? history[history.length - 1] : null;
    const results = (last && last.graded) || [];

    const pick = grader.recommend(results) || (lessons.forRole(role)[0] || {}).id || null;
    const skill = lessons.skill(pick);
    const lastResult = results.find((r) => r.skill === pick) || null;

    let assignment = null;
    if (skill) {
      const t = skill.metric ? targetTable.targetFor(skill.metric) : null;
      // By the last game's mode (9.2.3): the band's target and the stretch are
      // the Rift's (lol-grader.js targetsIn), so after a game of another mode
      // the number is the player's own average in that one, never the Rift's
      // 65 CS at 10 beside an ARAM's 20.
      const { target: bandTarget, stretch } = skill.metric ? grader.targetsIn(skill.metric, bandN, role, last && last.mode)
        : { target: null, stretch: null };
      // Against the games of the last one's mode (9.2.3), as its review was.
      const base = skill.metric ? grader.baseline(skill.metric, history, last && last.mode) : null;
      const other = last && grader.modeOf(last.mode) !== 'CLASSIC' ? require('../shared/display').lolMode(last.mode) : '';
      assignment = {
        skillId: skill.id,
        klass: skill.klass,
        metric: skill.metric || null,
        metricLabel: skill.metric ? (lessons.metric(skill.metric) || {}).label : null,
        better: skill.metric ? (lessons.metric(skill.metric) || {}).better : null,
        // WHERE THE NUMBER CAME FROM, carried through so the surface can say
        // it. A sourced benchmark and a judgement call must never look alike.
        target: bandTarget !== null ? bandTarget : (stretch !== null ? stretch : base),
        targetKind: bandTarget !== null ? 'band'
          : (stretch !== null ? 'stretch' : (base !== null ? 'personal' : 'none')),
        // Sourced only as the band's number: the player's own average is none.
        sourced: bandTarget !== null && !!(t && t.sourced),
        note: other && skill.metric ? `Graded against your own last ten ${other} games.` : (t && t.note) || null,
        baseline: base,
      };
    }

    return {
      tracks: curriculum.TRACKS,
      lessons: curriculum.lessons(),
      skills: lessons.forRole(role),
      progress: store.get('lolProgress') || [],
      starters,
      patch,
      assignment,
      lastResult,
      gamesRecorded: history.length,
      role,
      band: bandN,
    };
  },

  /** Mark one lesson done or not done. Returns the whole list back. */
  setLearnProgress(payload) {
    const id = payload && payload.lessonId;
    const curriculum = require('../shared/lol-curriculum');
    if (!id || !curriculum.lesson(id)) return { ok: false, progress: store.get('lolProgress') || [] };
    const set = new Set(store.get('lolProgress') || []);
    if (payload.done) set.add(id); else set.delete(id);
    const next = [...set];
    store.set('lolProgress', next);
    return { ok: true, progress: next };
  },

  /**
   * Set the player's rank band and role, and hand back the whole recomputed
   * payload.
   *
   * Both are graded inputs, not preferences: the role decides which of the
   * twelve skills even apply (a support never sees the CS lesson) and the band
   * decides every sourced target. Returning getLearn() rather than an ok flag
   * means the dashboard repaints from one round trip and can never drift from
   * what main actually stored.
   */
  setLearnProfile(payload) {
    const p = payload || {};
    const band = Number(p.band);
    if (band >= 1 && band <= 5) store.set('lolBand', band);
    // '' is a real value here and means "not saying", which shows every skill.
    // Guessing a role and hiding a lesson is worse than showing one that does
    // not apply, so an unrecognised role clears rather than sticks.
    if (typeof p.role === 'string') {
      const ok = ['Top', 'Jungle', 'Mid', 'Bot', 'Support'];
      store.set('lolRole', ok.includes(p.role) ? p.role : '');
    }
    return this.getLearn();
  },
  /*
   * Opened at a particular session when the caller names one.
   *
   * Tip History hands over the log session that belongs to the archive being
   * read, so the two windows agree about which sitting is on screen. Without
   * an id the viewer opens at the newest, which is what every other entry
   * point wants.
   */
  // A session folder name, or nothing. One match of a session is opened from
  // its review alone (openReviewAiLog), with the scope main found for it.
  openAiLog(sessionId) { aiLogWindow.open(typeof sessionId === 'string' && sessionId ? sessionId : null); },
  getAiLog(id, scope) {
    // ONE MATCH, from a review's eye: strict, so the session or the match gone
    // is { gone: true }, never another session in its place, and the live
    // session stays sealed as it does for a whole read. `keeps` is for the
    // window to say how many sessions the log keeps when it has to say they
    // are gone.
    if (scope && typeof scope === 'object') {
      const keeps = AI_LOG_KEEP_SESSIONS;
      if (liveLogSealed() && id && String(id) === aiLogLiveId()) {
        return { records: [], sessions: [], scoped: true, sealed: true, keeps };
      }
      return { ...aiLogStore.read(aiLogRoot(), id, aiLogLiveId(), scope), keeps };
    }
    // SEALED MID MATCH with live tips closed. The log shows every tip the coach
    // wrote, frame by frame, as it writes them, so an open log window on a
    // second monitor was the live tip feed by another name. The session in
    // progress reopens the moment the match ends.
    //
    // DECIDED ON THE SESSION SERVED (8.2), never on the id asked for. This
    // checked the id, and an id pruned at Start while the window was open
    // passed it and was then served the newest folder, which is the match in
    // progress. A session the log no longer keeps is now gone, never another
    // in its place, and while sealed the live session is in no list handed
    // back (aiLogStore.serve).
    const log = aiLogStore.serve(aiLogRoot(), id, aiLogLiveId(), liveLogSealed());
    return log.gone ? { ...log, keeps: AI_LOG_KEEP_SESSIONS } : log;
  },
  getAiLogSessions() {
    const list = aiLogSessions();
    return liveLogSealed() ? list.filter((x) => !x.live) : list;
  },

  /** Check a logged session's deaths against Riot's own record of the match.
   *  Lazy and best effort: the viewer opens on the screen-read deaths straight
   *  away, and this arrives afterwards to confirm or correct them, so the log
   *  still works offline and without a Riot ID configured. */
  async confirmAiLogDeaths(id, scope) { return confirmDeaths(id, scope); },

  /** "Why did I die here?" against one frame of the AI log. The screenshot goes
   *  with the question so the coach looks at the moment instead of reasoning
   *  from a summary, and the two preceding frames ride along because a death is
   *  usually explained by what was happening just before it. */
  async askAboutFrame(payload) {
    // NOTHING THAT COACHES REACHES THE SCREEN MID MATCH, IN ANY GAME (9.2.3,
    // screen-silence.md). The log stays open on the newest finished session
    // mid match, as it always has, but its chat answered a question about it
    // ("Why did I die here?", "What should I have done instead?") in a window
    // a second monitor shows, opened from the tray, while Ask Coach, Further
    // explain and the weekly report all refuse then. So no question about any
    // session is read or sent while a match is played or the seal holds
    // (surfaceBusy, League's games included), and an answer that lands after
    // one began is not shown, each refusal saying its own way out
    // (frameChatBusy). What it answered before goes from the window as the
    // seal comes on (syncSeal, ailog-window.js setSealed).
    if (surfaceBusy()) return { error: frameChatBusy() };
    const licenseKey = account.hasAuth() ? authed : null;
    // Ask Coach's own words for neither a sign in nor a key (ask-coach.js SIGNED_OUT).
    if (!licenseKey) return { error: require('./services/ask-coach').SIGNED_OUT };
    const p = payload || {};
    const question = String(p.question || '').trim();
    if (!question) return { error: 'Ask a question first.' };

    // The session must come from the payload. When the viewer only ever showed
    // the newest session this could be implied, but now that older sessions are
    // browsable, reading the newest here would answer a question about frame 12
    // of Tuesday's game using frame 12 of tonight's, with a confident answer and
    // nothing to indicate it looked at the wrong picture.
    //
    // And it must still be KEPT, which is checked before the seal (8.2): the
    // seal used to check the session named, and one pruned at Start since it
    // was opened passed it and was read as the newest folder, so a frame of the
    // match in progress went to the coach and the answer was shown mid match.
    //
    // The index is into what the viewer has on screen: one match's frames when
    // it was opened from a review, so those are what is read here too.
    const asked = aiLogStore.askAbout(aiLogRoot(), p.session, p.scope, aiLogLiveId(), liveLogSealed());
    if (asked.refused === 'sealed') {
      return { error: 'This match is still being played. Ask about it once it ends.' };
    }
    const recs = asked.records;
    const i = Math.max(0, Math.min(recs.length - 1, Number(p.index) || 0));
    const target = recs[i];
    if (!target) return { error: 'That frame is no longer in the log.' };
    // A FRAME OF A HELD MATCH IS REFUSED (8.5.0): one a Stop may have left
    // being played (shared/chat-context.js held), as Ask Coach refuses it. A
    // frame of a match Riot's record linked takes its round's facts along.
    const frame = askCoach().frame(p.session, target);
    if (frame.held) {
      const { HELD_FRAME } = require('./services/ask-coach');
      return { error: HELD_FRAME };
    }

    // ONE frame of run-up, then the frame in question.
    //
    // It used to send three. The live analyze loop sends two and succeeds; this
    // asked the same model for an extra image AND a longer answer, and the whole
    // feature simply never replied. The provider currently in front of this is
    // the one coach.js documents as having once returned an empty string on
    // every call, and the same session logged 19 timeouts on the lighter
    // two-image path, so the third image was the difference between flaky and
    // useless.
    const b64 = (r) => (r && typeof r.frameData === 'string'
      ? r.frameData.replace(/^data:image\/[a-z]+;base64,/, '') : null);
    const images = [recs[i - 1], target].map(b64).filter(Boolean);

    try {
      const { ok, status, data } = await api.post('/api/coach/frame-chat', {
        question,
        images,
        state: target.state || {},
        // No tip since 8.0, so no `shown`: the round's Riot facts instead, when linked.
        ...(frame.riot ? { riot: frame.riot } : {}),
        history: Array.isArray(p.history) ? p.history.slice(-8) : [],
      }, licenseKey, 35000);
      // A match begun while it was answered (35 s at most): the answer waits for nobody.
      if (surfaceBusy()) return { error: frameChatBusy() };
      if (ok && data && data.reply) return { reply: data.reply };
      // SAY WHY, in the log and on screen. This used to return the error and log
      // NOTHING, so a chat that answered nothing all session left not one line in
      // debug.log while the engine beside it was logging every 503 it saw. The
      // feature looked broken and unfixable at the same time.
      console.error(`[ai-log] frame chat: status=${status} ${(data && (data.error || data.message)) || 'no reply'}`);
      return { error: chatFailureText(status, data) };
    } catch (e) {
      console.error('[ai-log] frame chat failed:', e.message);
      return { error: 'Could not reach the coach server.' };
    }
  },

  /* Nothing above this line explains a failure to the player, so this does. The
   * three that actually happen are worth separating: credits, rate limit and the
   * model itself, because only one of them is worth retrying immediately. */
  /** The weekly report the popup renders. Reading it marks the week as seen
   *  and rolls the comparison baseline, so next week measures from here. */
  getWeeklyReport() {
    // Nothing of it mid match or sealed: the page paints its empty state.
    if (surfaceBusy()) return null;
    const report = buildWeeklyReport();
    if (report.hasData) {
      store.set('weeklyReportWeek', report.weekOf);
      rollWeeklyBaseline();
    }
    return report;
  },
  // Opened plainly, the chat talks about the newest reviewed match, never a held one.
  openChat()      { askCoach().plain(); openPage('coach'); },
  // Home's Rank journey (8.4.1) opens Stats with the journey open, where it
  // opened Stats with the journey folded in the Rank tile: kept here until the
  // page asks (STATS_OPENED_FOR, taken once), as it loads or as it is about to
  // show. Opened any other way, Stats opens as it is.
  openStats(what) { state.statsOpenFor = what === 'journey' ? 'journey' : null; openPage('stats'); },
  takeStatsOpen() { const w = state.statsOpenFor || null; state.statsOpenFor = null; return w; },

  /** "Ask about this match" from a review, the library or Stats ({ reviewId,
   *  round? }): the chat opens on that match and asks its opening question,
   *  taken once by the page (CHAT_SEED). A match a Stop may have left being
   *  played is refused, and the page says why (services/ask-coach.js seed). */
  openChatSeeded(seed) {
    state.chatSeed = seed && typeof seed === 'object' && typeof seed.reviewId === 'string'
      ? askCoach().seed(seed) : null;
    if (!state.chatSeed) askCoach().plain();
    // The Ask Coach page is kept between visits, so it is loaded again to
    // take this seed and open on this match.
    openPage('coach', { reload: !!state.chatSeed });
  },
  /** Ask Coach's match list and its chip (CHAT_MATCHES, CHAT_MATCH). */
  chatMatches()   { return askCoach().matches(); },
  chatMatch(id)   { return askCoach().choose(id); },
  /** A round link in a reply (CHAT_ROUND): its clip, or the review opened at its row. Never mid match. */
  chatRound(id, round) { return askCoach().round(id, round); },
  /** A coach reply reported (CHAT_REPORT), through Report a problem's path (feedback-service.js sendChat). */
  chatReport(report) { return feedbackIpc.sendChat(report); },
  /**
   * A chat ID or a report's short ID to the clipboard (CHAT_COPY), and nothing
   * else: a page names what to copy only in one of those two shapes.
   */
  chatCopy(text) {
    const t = typeof text === 'string' ? text.trim() : '';
    if (matchInProgress() || (!chatLinks.isChatId(t) && !/^[0-9a-f]{8}$/.test(t))) return { ok: false };
    clipboard.writeText(t);
    return { ok: true };
  },
  takeChatSeed() {
    const s = state.chatSeed || null;
    state.chatSeed = null;
    return s;
  },

  /** The assembled extended-stats dashboard: category trends from the local
   *  performance log, rank/win-rate from the tracker profile, and the recent
   *  match list (server-cached 15 min, client-cached alongside). */
  /**
   * Competitive RR journey for the rank drop-down graph and Home, cached 5
   * minutes (services/rank-history.js). Forced (Stats' Refresh), or after a
   * review linked, the server's own cache is asked to step aside too, at the
   * manual rate it allows /matches.
   */
  getRankHistory(force) {
    return rankHistory.read(store.get('riotId'), force);
  },

  async getStatsDashboard(mode, force) {
    // WHICH GAME ARE THESE STATS FOR. The dashboard had no concept of this at
    // all: every field below is Valorant shaped (agents, competitive/unrated,
    // tracker.gg, a Valorant rank ladder), and selecting League returned them
    // unchanged, so a League player was shown a Valorant rank and a Valorant
    // agent list with no indication anything was wrong.
    //
    // A game with no stats source returns EMPTY AND SAYS WHY, rather than
    // falling through to the Valorant tracker. Same rule as the coaching guard,
    // ABSENCE MEANS SILENCE: no data is an honest answer, the wrong game's
    // data is not.
    const g = gameRegistry.get(store.get('game'));
    if (!gameRegistry.hasFeature(g.id, 'stats')) {
      return {
        game: g.id, gameLabel: g.label, statsSupported: false,
        categories: [], rank: { value: null, direction: 'flat' },
        winRate: { value: null, direction: 'flat' },
        mode: null, topAgents: [], sessions: [], sessionCount: 0,
        grading: null, matches: { matches: [], fetchedAt: 0, mode: null },
        riotId: '', riotConnected: false,
      };
    }

    const m = mode === 'unrated' ? 'unrated' : 'competitive';
    // The tracker profile and the recent-match list are two independent network
    // round-trips. They used to run one after the other, so a cold dashboard
    // open waited for the sum of both; running them together roughly halves it.
    // Unrated has no historical snapshot to trend against, so its arrows stay
    // flat; the numbers themselves come from unrated + swiftplay matches.
    let prevStats = null;
    // Competitive answers from the saved profile. With none, it is looked up
    // here, as Unrated's is, or Stats' Try again would never ask.
    const statsP = (m === 'unrated')
      ? fetchTrackerStats(!!force, 'unrated')
      : (force || profileWanted() ? fetchTrackerStats(true) : Promise.resolve()).then(() => {
          const pair = guardedTrackerPair();
          prevStats = pair.prevStats;
          return pair.stats;
        });
    const matchesP = this.getMatches(false, m);
    const [stats, matches] = await Promise.all([statsP, matchesP]);
    const categories = computeCategoryTrends([], stats, prevStats);
    // Without where a match's frames are in the AI log, which stays in main
    // (REVIEW_AILOG): Stats opens a graded match's review, never its log.
    const graded = reviewStore.list(g.id).filter((r) => r.grade).slice(0, 15).map(({ aiLog, ...r }) => r);

    const rank = {
      value: (stats && stats.rank) || null,
      direction: stats && prevStats ? trendDirection(rankIndex(stats.rank), rankIndex(prevStats.rank), 0) : 'flat',
    };
    const winRate = {
      value: stats && stats.winRate != null ? stats.winRate : null,
      direction: stats && prevStats ? trendDirection(stats.winRate, prevStats.winRate) : 'flat',
    };
    // No profile here and why: a lookup that failed never throws, and its empty
    // dashboard read as a player with no Riot ID (stats.js landNumbers).
    const said = stats ? null : profileLookup(m);

    return {
      // Carried on every response so the renderer can tell whose numbers these
      // are, and so a stale reply that lands after a game switch can be dropped
      // rather than painted.
      game: g.id, gameLabel: g.label, statsSupported: true,
      categories, rank, winRate, mode: m,
      // The rank tile's quiet line (8.7.9, riot-rank.js rankLine): the RR in
      // the tier, the peak and its act, shields, the leaderboard place, this
      // act's wins, and Riot's all time aces and clutches. Finished words, [] and
      // '' from an older server's profile, which has neither.
      rankLine: riotRank.rankLine(stats),
      accolades: riotRank.accoladeTotals(stats && stats.accolades),
      // THE PROFILE'S OWN NUMBERS (Stats' "Your numbers" and "Acts"): the
      // player's averages over the stored matches the profile already reads,
      // and each act's wins from the same MMR answer. Picked, never the whole
      // profile, and checked again in the page (shared/stats-profile.js).
      profile: stats ? {
        matches: stats.matches, kd: stats.kd, acs: stats.acs, adr: stats.adr,
        kpr: stats.kpr, dpr: stats.dpr, apr: stats.apr,
        headshotPct: stats.headshotPct, bodyshotPct: stats.bodyshotPct,
        acts: stats.rankDetail && Array.isArray(stats.rankDetail.acts) ? stats.rankDetail.acts : [],
      } : null,
      topAgents: (stats && stats.topAgents) || [],
      // Graded matches from the library, newest first, with what the grade
      // was built on. Opening one opens its review.
      sessions: graded,
      sessionCount: graded.length,
      patterns: this.getPatterns(g.id),
      grading: null,
      matches,   // fetched in parallel with the tracker profile above
      riotId: (store.get('riotId') || '').trim(),
      riotConnected: (store.get('riotId') || '').includes('#'),
      profileError: said === 'failed',    // could not be read, and none is kept
      riotMissing: said === 'missing',    // Riot has no such Riot ID
    };
  },

  /** Recent tracker matches with ratings. manual=true is the refresh button:
   *  rate limited to once per 3 minutes, otherwise the cache serves. */
  async getMatches(manual, mode) {
    const m = mode === 'unrated' ? 'unrated' : 'competitive';
    const bucket = matchesClient[m];
    const riotId = (store.get('riotId') || '').trim();
    if (!riotId.includes('#')) return { matches: [], fetchedAt: 0, mode: m, error: 'no-riot-id' };
    const now = Date.now();
    if (manual && now - bucket.lastManual < 3 * 60 * 1000) {
      return { matches: bucket.data || [], fetchedAt: bucket.fetchedAt, mode: m,
               refreshBlockedFor: 3 * 60 * 1000 - (now - bucket.lastManual) };
    }
    if (!manual && bucket.data && now - bucket.fetchedAt < 2 * 60 * 1000) {
      return { matches: bucket.data, fetchedAt: bucket.fetchedAt, mode: m };
    }
    try {
      const { ok, data } = await api.get('/api/coach/matches?username=' + encodeURIComponent(riotId)
        + '&mode=' + m + (manual ? '&refresh=1' : ''), authed, 20000);
      if (ok && data && Array.isArray(data.matches)) {
        // The Riot ID changed while this was out: the buckets are the new account's.
        const own = (store.get('riotId') || '').trim() === riotId;
        const lastManual = manual ? now : own ? matchesClient[m].lastManual : 0;
        // HenrikDev refused a queue and the server had none of its rows: not a
        // list with nothing in it, a list that could not be read. The rows here stand.
        if (data.partial && !data.matches.length) {
          if (own) matchesClient[m] = { ...matchesClient[m], lastManual };
          return { matches: bucket.data || [], fetchedAt: bucket.fetchedAt, mode: m, partial: true, error: 'unavailable' };
        }
        const fetchedAt = data.fetchedAt || now;
        if (own) matchesClient[m] = { data: data.matches, fetchedAt, lastManual };
        return { matches: data.matches, fetchedAt, mode: m };
      }
      return { matches: bucket.data || [], fetchedAt: bucket.fetchedAt, mode: m,
               error: (data && data.error) || 'unavailable' };
    } catch {
      return { matches: bucket.data || [], fetchedAt: bucket.fetchedAt, mode: m, error: 'network' };
    }
  },

  /** Ask Coach: one question about the match on the page's chip (8.5.0,
   *  services/ask-coach.js chat). Refused mid match before any request, and
   *  for a match a Stop may have left being played. `opts.reviewId` is the
   *  chip's match, or 'none' for general questions. */
  async chat(messages, opts) {
    return askCoach().chat(messages, opts);
  },

  /** Settings and onboarding "Connect": test the tracker link right now, and
   *  grade the account's recent matches from Riot's record. */
  async testTracker() {
    const riotId = (store.get('riotId') || '').trim();
    if (!riotId || !riotId.includes('#')) {
      return { ok: false, error: 'Enter your Riot ID as Name#TAG first.' };
    }
    const stats = await fetchTrackerStats(true);
    // THE FIELD SAVES AS IT IS TYPED, so it may hold another ID by the time
    // the profile answers. Grading the one read before the wait filed a
    // stranger's matches into the library when a typo that was somebody's
    // real account was corrected mid check. The answer belongs to the ID in
    // Settings now, or to nobody.
    if ((store.get('riotId') || '').trim().toLowerCase() !== riotId.toLowerCase()) {
      return { ok: false, stale: true, error: 'Your Riot ID changed while it was being checked. Press Connect again.' };
    }
    // What this lookup answered. fetchTrackerStats hands back a profile kept
    // from an earlier Connect when the lookup fails, so a profile is not proof
    // the account still exists: a Riot ID renamed since read as connected with
    // its old rank. The lookup's own error decides.
    const lastError = statsCache.riotId === riotId ? statsCache.lastError : null;
    const error = stats ? null : (lastError || 'Could not reach the stats service. Try again in a minute.');
    // AN ACCOUNT WITH NO RANKED PROFILE IS STILL AN ACCOUNT. HenrikDev answers
    // "found the account but no rank or match data yet" for a player who only
    // plays unrated, and their matches can still be graded. Only an account
    // that does not exist stops the backfill before it starts; anything else
    // is for it to find out and say. A Riot ID with no name or no tag cannot
    // exist either, and /player-stats says so as "Enter your Riot ID as
    // Name#TAG", where the other routes say "must be Name#TAG".
    const unranked = !stats && /found the account/i.test(error || '');
    const missing = /could not find|name#tag/i.test(lastError || error || '');
    if (missing) {
      forgetRiotId(riotId);
      return { ok: false, error: lastError || error };
    }
    backfill.start(riotId);
    // Found, ranked or not: the account exists (see the backfill's onStatus).
    if (stats || unranked) store.set('riotConnected', riotId);
    if (stats) return { ok: true, stats };
    if (unranked) return { ok: true, stats: null, unranked: true };
    // The profile could not be loaded right now (a rate limit, the service
    // down), and the grading started anyway: it says for itself if the
    // account turns out not to exist. Reported as a failed Connect, the page
    // said "not connected" over a run grading every match.
    return { ok: true, stats: null, profileError: error };
  },

  logout() {
    // A fresh sign-in gets the tour again (new player on this machine, or a
    // returning one who wants the refresher).
    store.set('onboardingCompleted', false);
    // Signed out of the account too (8.7): the server is told, the token goes.
    const wasSignedIn = account.signedIn();
    account.signOut().catch(() => {});
    logoutToActivation(wasSignedIn ? 'You have been signed out. Sign in again, or use a licence key.'
      : 'You have been logged out. Enter a license key to sign back in.');
  },
  finishOnboarding() {
    store.set('onboardingCompleted', true);
    onboardingWindow.close();
    // First run: the surfaces were held back until the tour finished, so open
    // them now, through the loader like every other launch. Before this, the
    // very first launch was the one that skipped the animation entirely.
    // A no-op if they already exist (tour re-run from Settings).
    openAppWithSplash();
  },
  onConfigChanged() {
    flagKeyChosen = undefined;   // the flag key, read again (8.13)
    // Help improve the coach turned off: the server forgets what it kept.
    improveCoach.sync();
    // The live rating's two switches: applied now, not at the next tick.
    try { syncLiveRating(); } catch (e) { /* the tick tries again */ }
    if (engine && engine.setCaptureSpeed) engine.setCaptureSpeed(store.get('captureSpeed') || 'auto');
    // Record match video turned Off, or On again (Settings' "Try again" after
    // it turned itself off): applied to the session in progress at once.
    recorder.prefsChanged();
    // The cap on clips lowered: the oldest go now, not at the next save.
    const capNow = clips.capGB(store.get('clipCapGB'));
    if (capNow !== clipCapSeen) { clipCapSeen = capNow; applyClipCap(true); }
    // Riot ID changed (new account connected): every tracker-derived cache is
    // now the WRONG player's data, drop it all immediately. Fresh data flows
    // back in on Connect, session start, or the next dashboard open.
    const riotId = (store.get('riotId') || '').trim();
    if (riotId !== lastRiotId) {
      lastRiotId = riotId;
      matchesClient = { competitive: emptyMatchBucket(), unrated: emptyMatchBucket() };
      statsCache = { at: 0, riotId: '', data: null, lastError: null };
      unratedStatsCache = { at: 0, riotId: '', data: null };
      rankHistory.clear();
      console.log('[stats] riot id changed, tracker caches cleared');
      // A grading run for another account stops by itself: it checks the
      // Riot ID in Settings before listing and before every save, and gives
      // a field being retyped a few seconds to come back (backfill.js ours()).
      // Cancelling here, on every debounced keystroke, stopped a run for good
      // when the player only retyped their own ID.

      // A match that ended with no Riot ID takes the first one added after it
      // as it is added (9.2.3), never whichever its next try finds in Settings.
      offerRiotId();
    }

    // GAME CHANGED. A harder boundary than a riot id change: it invalidates the
    // live session, every tracker cache, and the meaning of every open window.
    //
    // Order matters here. stop() archives and grades the session AND clears
    // matchesClient and the rank history itself, so it has to run BEFORE the
    // purge below, or the purge is immediately undone by a stop that follows it.
    const game = gameRegistry.get(store.get('game')).id;
    if (game !== lastGame) {
      const from = lastGame;
      lastGame = game;

      // A running Valorant engine does not become a League engine. It would
      // keep capturing frames and emitting spike and callout tips for a game
      // the player just deselected.
      if (state.isCoaching) {
        console.log(`[coach] game changed ${from} -> ${game}, stopping the running session`);
        this.stop();
      }

      // Every one of these is keyed on riot id alone, never on game, so after a
      // switch they serve Valorant rank, RR and match rows to a League
      // dashboard and look authoritative doing it.
      matchesClient = { competitive: emptyMatchBucket(), unrated: emptyMatchBucket() };
      statsCache = { at: 0, riotId: '', data: null, lastError: null };
      unratedStatsCache = { at: 0, riotId: '', data: null };
      rankHistory.clear();

      // The Learn surface is League only. The panel button hides on a switch
      // away, but an ALREADY OPEN window just sat there, which is the gate
      // being enforced in the renderer instead of where gates belong.
      if (game !== 'lol') learnWindow.close();

      console.log(`[game] ${from} -> ${game}, caches cleared`);
      registry.broadcast(C.PUSH_GAME, { id: game, label: gameRegistry.get(game).label });
    }

    registry.broadcast(C.PUSH_STATE, buildState());
  },
  quit() { cleanupAndQuit(); },
};

// Tracker stats for the player's saved Riot ID. Persisted to disk so the link
// survives restarts ("always connected"): the last good profile is seeded from
// the store on boot and returned instantly, while a background refresh updates
// it. Returns the profile object or null.
let statsCache = { at: 0, riotId: '', data: null, lastError: null };

/**
 * A Riot ID that Riot says does not exist is connected no longer, and the
 * profile kept from an earlier Connect of it goes too: Settings and
 * onboarding read that profile back as "Connected, rank Gold 2" for an
 * account that is not there any more, a renamed one included.
 */
function forgetRiotId(riotId) {
  const id = String(riotId || '').trim().toLowerCase();
  if (!id) return;
  if (String(store.get('riotConnected') || '').toLowerCase() === id) store.set('riotConnected', null);
  const saved = store.get('playerStats');
  if (saved && String(saved._riotId || '').trim().toLowerCase() === id) store.set('playerStats', null);
  if (String(statsCache.riotId || '').toLowerCase() === id) statsCache.data = null;
}

(function seedStatsFromDisk() {
  try {
    const savedId = (store.get('riotId') || '').trim();
    const saved   = store.get('playerStats');
    // Only reuse the saved profile if it belongs to the current Riot ID.
    // at: 0 means "usable as a fallback but always due for refresh", so a
    // days-old disk profile is never treated as current just because the
    // app restarted; the next stats request pulls fresh data.
    if (savedId && saved && saved._riotId === savedId) {
      statsCache = { at: 0, riotId: savedId, data: saved, lastError: null };
    }
  } catch {}
})();

/*
 * CONNECTED BEFORE riotConnected WAS KEPT (8.2.1, once). Up to 8.0.2 a
 * Connect kept the profile it loaded and nothing else, so an install from
 * then carries its connection as a profile saved for the Riot ID in Settings.
 * The late link trusts riotConnected alone (connectedRiotId()), so that
 * profile is taken for it here, at load, before this launch's own refresh can
 * write one, and on the first launch that reads it only: after that, a
 * profile is one a launch's refresh saved for whatever ID was typed, and
 * proves nothing.
 */
(function keepOldConnection() {
  try {
    if (store.get('riotConnectedKept')) return;
    store.set('riotConnectedKept', true);
    // Only an install that never ran 8.0.3, the version that brought Connect:
    // before it a typed Riot ID WAS the connection, and after it one typed and
    // never connected is not. rivalsTitlesRepaired is written at the first
    // launch of 8.0.3 or later, and this runs at module load, before this
    // launch's surfaces could write it. Its name is a repair's that is gone,
    // and it is no Rivals flag: it is kept for this meaning alone
    // (createAppSurfaces, retired-games.js).
    if (store.get('rivalsTitlesRepaired')) return;
    const id = (store.get('riotId') || '').trim();
    const saved = store.get('playerStats');
    if (id.includes('#') && !store.get('riotConnected') && saved
        && String(saved._riotId || '').trim().toLowerCase() === id.toLowerCase()) {
      store.set('riotConnected', id);
      console.log('[stats] the Riot ID connected before 8.0.3 is kept as connected');
    }
  } catch {}
})();

// Unrated/swiftplay aggregates live in their own cache; the competitive cache
// below stays the persisted profile the coach and chat run on.
let unratedStatsCache = { at: 0, riotId: '', data: null };
// The rank history for Stats and Home, and a link making it stale (rank-history.js).
// The last good history is also kept on disk (8.7.9), so a restart during a
// HenrikDev outage still shows RR: a small JSON in userData keyed by a hash of
// the Riot ID, with no name and no puuid (rank-history.js). The path is taken
// at each use, after the profile migration has settled userData; a write goes
// to a tmp file first, and any failure is ignored.
const rankHistoryFile = () => path.join(app.getPath('userData'), 'rank-history.json');
const rankHistory = new RankHistory({
  get: (p, timeoutMs) => api.get(p, authed, timeoutMs),
  // A late link landing in the next Valorant match (9.2.3): Home is told of it
  // only once that match is over, so the history is read here, at the link.
  // In League Home reads no rank, so nothing is read for it there either.
  atLink: () => (engine instanceof CoachingEngine && matchInProgress() ? (store.get('riotId') || '').trim() : null),
  disk: {
    load() {
      try { return JSON.parse(fs.readFileSync(rankHistoryFile(), 'utf8')); } catch { return null; }
    },
    save(rec) {
      try {
        const f = rankHistoryFile();
        fs.writeFileSync(f + '.tmp', JSON.stringify(rec));
        fs.renameSync(f + '.tmp', f);
      } catch {}
    },
  },
});

async function fetchUnratedStats(force) {
  const riotId = (store.get('riotId') || '').trim();
  if (!riotId || !riotId.includes('#')) return null;
  if (!force && unratedStatsCache.data && unratedStatsCache.riotId === riotId
      && Date.now() - unratedStatsCache.at < 10 * 60 * 1000) {
    return unratedStatsCache.data;
  }
  try {
    const { ok, data } = await api.get('/api/coach/player-stats?mode=unrated&username=' + encodeURIComponent(riotId), authed, 22000);
    const stats = ok && data && !data.error ? data : null;
    if (stats) unratedStatsCache = { at: Date.now(), riotId, data: stats, lastError: null };
    else unratedFailed(riotId, data && data.error);
    return stats || (unratedStatsCache.riotId === riotId ? unratedStatsCache.data : null);
  } catch {
    unratedFailed(riotId);
    return unratedStatsCache.data;
  }
}

/** An Unrated lookup that brought no profile: why, beside the last good one of this ID. */
function unratedFailed(riotId, error) {
  if (unratedStatsCache.riotId !== riotId) unratedStatsCache = { at: 0, riotId, data: null, lastError: null };
  unratedStatsCache.lastError = error || 'Could not reach the stats service.';
}

/**
 * What the last profile lookup of this queue said, for a dashboard with no
 * profile: 'none' (the account is there with no rank or matches), 'missing'
 * (Riot has no such Riot ID), 'failed', or null with no Riot ID or before any.
 * The server's own sentences, as testTracker reads them.
 */
function profileLookup(mode) {
  const riotId = (store.get('riotId') || '').trim();
  const cache = mode === 'unrated' ? unratedStatsCache : statsCache;
  const said = riotId.includes('#') && cache.riotId === riotId ? cache.lastError : null;
  if (!said) return null;
  return /found the account/i.test(said) ? 'none' : /could not find|name#tag/i.test(said) ? 'missing' : 'failed';
}

/** Whether Competitive has no saved profile and no answer saying there is none to have. */
function profileWanted() {
  if (!(store.get('riotId') || '').includes('#') || guardedTrackerPair().stats) return false;
  const said = profileLookup('competitive');
  return said === null || said === 'failed';
}

async function fetchTrackerStats(force, mode) {
  if (mode === 'unrated') return fetchUnratedStats(force);
  const riotId = (store.get('riotId') || '').trim();
  if (!riotId || !riotId.includes('#')) return null;
  if (!force && statsCache.data && statsCache.riotId === riotId && Date.now() - statsCache.at < 10 * 60 * 1000) {
    return statsCache.data;
  }
  try {
    const { ok, data } = await api.get('/api/coach/player-stats?username=' + encodeURIComponent(riotId), authed, 15000);
    const stats = ok && data && !data.error ? data : null;
    if (stats) {
      statsCache = { at: Date.now(), riotId, data: stats, lastError: null };
      store.set('playerStats', { ...stats, _riotId: riotId });   // persist = always connected
    } else {
      // Keep serving the last good profile on a transient failure; just note
      // why. Only this ID's: a lookup for the old ID landing after the switch
      // left its profile here, and relabelled, it read as this account's rank.
      if (statsCache.riotId !== riotId) statsCache = { at: 0, riotId, data: null, lastError: null };
      statsCache.lastError = (data && data.error) || 'Could not reach the stats service.';
    }
    return stats || (statsCache.riotId === riotId ? statsCache.data : null);
  } catch {
    // A lookup that timed out says nothing about the account. Left as it
    // was, the error of the lookup before stood in for this one, and an ID
    // once not found read as not found again for a dropped connection.
    if (statsCache.riotId !== riotId) statsCache = { at: 0, riotId, data: null, lastError: null };
    statsCache.lastError = 'Could not reach the stats service.';
    return statsCache.data;
  }
}

/** The most recent COMPLETED competitive match from the tracker, only when
 *  it ended recently enough to plausibly be this session's match (3 hours).
 *  Null when unavailable; the review simply shows without match stats.
 *  Asked under `id` alone (linkIdOf), and without one nothing is asked. */
async function fetchLastMatch(id) {
  const riotId = String(id || '').trim();
  const licenseKey = account.hasAuth() ? authed : null;
  if (!riotId || !riotId.includes('#') || !licenseKey) return null;
  try {
    const { ok, data } = await api.get('/api/coach/last-match?username=' + encodeURIComponent(riotId), licenseKey, 30000);
    if (!ok || !data || data.error || !data.result) return null;
    if (!data.startedAt || Date.now() - data.startedAt > 3 * 60 * 60 * 1000) return null;
    return data;
  } catch { return null; }
}

/**
 * Is this tracker match the one we just coached?
 *
 * fetchLastMatch() returns the most recent match within three hours, which is
 * NOT the same claim. A player can queue again before the review lands, alt
 * tab into a different game, or open the app after a match they never coached,
 * and every one of those would otherwise attribute someone else's numbers to
 * this session. A session graded on the wrong match is worse than one graded
 * on no match at all, because it looks authoritative while being wrong.
 *
 * So all three available facts have to agree:
 *   time   the match started inside the coached window (with slack at both
 *          ends, since coaching usually starts mid-agent-select and the clock
 *          Riot reports is the match start, not the buy phase)
 *   map    the map we watched, when the map lock ever confirmed one
 *   agent  the agent we watched, when the agent was confirmed
 *
 * Map and agent are only checked when WE know them; an unknown on our side is
 * not evidence against the match. But whatever we do know must not contradict.
 */
/**
 * The coached match, or null when it cannot be confirmed as ours.
 *
 * ENDED EARLY BY THE WATCH (8.2.1). A match the watch ended on a score it
 * could not continue from, which Riot's record has going on, is refused by
 * every check above for its score. When none of the matches verifies, the
 * ones that pass every check but that one have their round records asked
 * for, and one whose record stood at the screen's last score after that many
 * rounds is the match (match-link.js linkEarly, endedEarly). Its record is
 * handed back in `out.riot`, so the link lays it over the review without a
 * second request, and a record that refused is remembered in `out.refused`
 * for the link's later tries.
 *
 * Every request of it goes under the Riot ID its review's link asks under
 * (`idOf`, linkIdOf), settled once before the first, the early end's round
 * records included. None this try, and nothing is asked.
 */
async function fetchCoachedMatch(startedAt, endedAt, mctx, out, idOf) {
  const riotId = await idOf();
  const lm = riotId ? await fetchLastMatch(riotId) : null;
  if (!lm) return null;
  // The newest match and the few before it, each verified (pickCoachedMatch).
  const { match: m, why, tried } = pickCoachedMatch(lm, startedAt, endedAt, mctx);
  if (out) out.why = why;
  if (m) {
    console.log(`[match-link] linked: ${m.map} ${m.agent} ${m.result} ${m.score} (${m.kills}/${m.deaths}/${m.assists}, ACS ${m.acs})`);
    return m;
  }
  const refused = out ? (out.refused = out.refused || new Set()) : new Set();
  const early = await linkEarly(lm, startedAt, endedAt, mctx, (row) => riotRoundsFor(row, () => riotId), refused);
  if (early) {
    const e = early.match;
    const s = (mctx && mctx.score) || {};
    if (out) { out.why = null; out.riot = { matchId: e.matchId, record: early.riot }; }
    console.log(`[match-link] linked a match the watch ended early at ${s.team}-${s.enemy}: `
      + `${e.map} ${e.agent} ${e.result} ${e.score} (${e.kills}/${e.deaths}/${e.assists}, ACS ${e.acs})`);
    return e;
  }
  console.log(`[match-link] not linking any of the last ${tried} matches to this session: ${why}`);
  return null;
}

// ── Session performance log (extended stats dashboard) ──────────────────────
// One small record per coached session (four category scores + strengths and
// weaknesses text). Kept in its own file, NOT the 7-day session archive, so
// trends survive pruning. Capped at the last 100 sessions.
/**
 * A recorded League game: grade it, keep it, show it.
 *
 * The history cap matters. The last lol-targets.BASELINE_GAMES of a game's
 * mode are all a baseline is ever computed from, so an unbounded list would
 * grow forever inside the config file for no benefit at all: keepHistory
 * keeps that many of each mode and HISTORY_MAX in all (lol-grader.js).
 *
 * The REVIEW IS BUILT DETERMINISTICALLY, in lol-review.js, not generated. A
 * review is where a confident wrong sentence is most expensive, because the game
 * is over and the player cannot check it against anything but a half memory.
 */
/*
 * A LEAGUE GAME COUNTS AS A GAME (8.7), claimed once it is over and before its
 * review is built: refused, the review is saved locked. A game under five
 * minutes (a remake, a dodge the client reported as a game) is never counted,
 * and anything but the server's own no is granted (account-service.js claim),
 * a claim slower than LOL_CLAIM_MS included, so a review is never held back
 * long by it.
 */
const LOL_COUNT_MIN_SEC = 5 * 60;
const LOL_CLAIM_MS = 10000;
/** A League game sealed and never recorded: said once it is over (lol-recorder.js 'missed'), or as it is stopped ('held'). */
const LOL_MISSED_NOTICE = 'Your last game was not recorded: Occlara could not find you among its players.';
const LOL_MISSED_STOPPED = 'Recording stopped. That game was not recorded: Occlara could not find you among its players.';
/*
 * A LEAGUE GAME'S RECORDING, HELD THE MOMENT IT IS HANDED OVER (9.2.2). Once
 * the recorder hands a game over, keepSince no longer keeps it (it is null, or
 * the next game's start), and a game that ended by its grace running out
 * (client-gone), by a stop or by a new game has no page under two minutes
 * old: the recorder's next one second prune deleted all of it while the
 * claim above was still being asked, and its deaths had no clips. So it is
 * held here, from the game's start, synchronously in the 'game' handler, as
 * a Valorant match is held when it ends (onValorantMatchEnded), and let go by
 * finishLolGameNow on every path: the clips cut, or none to cut, or the review
 * failed. clipLolDeaths places its own hold before this one goes.
 */
const LOL_HOLD_MS = 10 * 60 * 1000;
function holdLolGame(record) {
  const timeline = record && Array.isArray(record.timeline) ? record.timeline : [];
  const first = timeline.find((p) => p && Number.isFinite(p.wall));
  const from = record && Number.isFinite(record.startedAt) ? record.startedAt : (first ? first.wall : NaN);
  return holdRecording(from - 5000, Date.now() + 1000, LOL_HOLD_MS);
}

function finishLolGame(record, hold) {
  const secs = Number(record && record.stats && record.stats.gameTimeSec) || 0;
  if (secs < LOL_COUNT_MIN_SEC || !account.hasAuth()) { finishLolGameNow(record, false, hold); return; }
  const clientMatchId = `lol:${Number(record.startedAt) || Date.now()}`;
  Promise.race([
    account.claim({ game: 'lol', kind: 'league', clientMatchId }),
    new Promise((resolve) => setTimeout(() => resolve({ granted: true, unknown: true }), LOL_CLAIM_MS)),
  ]).then((got) => finishLolGameNow(record, !!got && got.granted === false, hold),
    () => finishLolGameNow(record, false, hold));
}

function finishLolGameNow(record, locked, hold) {
  const review = require('../shared/lol-review');
  // Not "grader": that name is grade.js at the top of this file, and shadowing
  // it here made grader.lol throw, so every League review was saved ungraded.
  const lolGrader = require('../shared/lol-grader');
  try {
    const history = store.get('lolHistory') || [];
    const built = review.buildReview(record, history);
    const graded = lolGrader.gradeGame(record, history);

    const entry = {
      at: Date.now(),
      champion: record.champion || null,
      role: record.role || null,
      mode: record.mode || null,
      measured: graded.measured,
      graded: graded.results,
      // Counted with an event's names matched (lol-grader.js NAMES_MATCHED):
      // a game kept before is no baseline for anything (trusted), and nor is
      // one whose names were not this game's players' (gradeGame's unread).
      ...(graded.unread ? {} : { names: lolGrader.NAMES_MATCHED }),
    };
    // The last BASELINE_GAMES of each mode, HISTORY_MAX in all, so a mode
    // keeps its own baseline beside one played more; with four modes or more
    // the thirty newest of those (lol-grader.js keepHistory, 9.2.3).
    store.set('lolHistory', lolGrader.keepHistory(history, entry));

    built.kind = 'lol';
    built.id = newId('lol');
    built.at = Date.now();
    // STOPPED WHILE THE GAME WAS QUIET (lol-recorder.js stop): it may still be
    // being played, a crash or a reconnect, so it is saved as a part, as a
    // Valorant stop mid match is (buildValorantReview): held from Ask Coach
    // and the weekly report while that game may go on (chat-context.js held),
    // and its row, ungraded, says it was stopped early. Every other end is a
    // game over, never stopped live.
    built.stoppedLive = record.endedBy === 'stop';
    // No games left (finishLolGame): saved locked, and the cap's notice waits.
    if (locked) {
      built.locked = true;
      console.log(`[lol] ${built.id} is saved locked: the account has no games left`);
      capNoticeSoon();
    }
    try {
      built.grade = grader.lol(built);
      built.insights = insightsOf.lol(built);
    } catch (e) { console.error('[lol] grade failed:', e.message); }
    lastLolReview = built;
    // NOTHING OPENS OVER A GAME STILL BEING PLAYED (lol-recorder.js,
    // RECONNECT_GRACE_MS): only a game seen to end (GameEnd) or gone past its
    // grace opens its review. A game stopped while quiet, or one a new game
    // took the place of, is saved and opens nothing, and nothing opens while
    // a game is live or the seal holds.
    const ended = record.endedBy === 'game-end' || record.endedBy === 'client-gone' || !record.endedBy;
    // (sealHeld, not windowSealed: the window's seal is still on from the game
    // until openPage settles it.)
    const open = ended && !matchInProgress() && !sealHeld;
    if (open) showReview(built);
    saveReview(built, 'lol');
    if (open) openPage('review');
    else console.log(`[lol] ${built.id} saved, not shown: ${record.endedBy || 'ended'}, a game may still be being played`);
    console.log(`[lol] review ready: ${built.scoreline.kills}/${built.scoreline.deaths}/${built.scoreline.assists}`);
    // Counted while they are cut, the seconds closing asks about (lolClipsAtStake).
    lolClipping++;
    // The game's hold (holdLolGame) is let go once they are, or are not.
    clipLolDeaths(built, record).catch((e) => console.log('[clips] the League deaths could not be clipped:', e.message))
      .finally(() => { lolClipping = Math.max(0, lolClipping - 1); releaseRecording(hold); });
  } catch (e) {
    // A failed grade must never lose the game that was recorded, so the raw
    // record is kept for inspection, in memory and until the app closes: only
    // of a review that failed, and never on disk.
    releaseRecording(hold);
    console.error('[lol] review failed:', e.message);
    lastLolRaw = record;
  }
}

/**
 * A LEAGUE GAME'S DEATHS, CLIPPED (8.3), once its review is on screen. The
 * game stamps each death by its own clock, and the recorder noted that clock
 * against the wall clock on every poll (lol-recorder.js timeline), so a death
 * at 14:32 of game time is found in the recording by wall time (wallAt) and
 * cut 11 s before to 4 s after, as a Valorant look's moment is. Six at most,
 * spread across the game when it had more (pickSpread). The game's recording
 * is held from its start since it was handed over (holdLolGame), and held
 * here again, to now, while they are cut. A game not recorded has no clips, and "Your deaths" lists its
 * deaths as before. Nor does a game that ends after the player chose Off, or
 * one still waiting for its clips when they do (shared/clips.js cutsClips, as
 * in cutLookClips).
 */
const LOL_CLIP_SETTLE_MS = 6000;
// League games whose deaths are being clipped right now (finishLolGame): a
// quit in those seconds deletes the recording they are cut from, so closing
// asks first (lolClipsAtStake, 8.4.1).
let lolClipping = 0;
async function clipLolDeaths(built, record) {
  const { wallAt } = require('./services/lol-recorder');
  const off = () => !clips.cutsClips(store);
  // DELETED WHILE ITS CLIPS WERE CUT (9.2.2): a League review has no job, so
  // a delete in these seconds was let through, and the clips made its folder
  // again and the save after them brought the whole game back. Gone from the
  // library (the player's delete, or the cap), nothing more is cut or saved.
  const gone = () => reviewStore.buried(built.id) || !reviewStore.has(built.id);
  const deaths = Array.isArray(built.deathList) ? built.deathList : [];
  const timeline = record && Array.isArray(record.timeline) ? record.timeline : [];
  if (!deaths.length || !timeline.length || off() || gone()) return;
  const looks = clips.pickSpread(deaths, clips.MAX_CLIPS)
    .map((d) => ({ key: d.n, name: clips.deathClip(d.n), moment: wallAt(timeline, d.atSec) }))
    .filter((l) => l.name && Number.isFinite(l.moment));
  if (!looks.length) return;
  const from = Number.isFinite(record.startedAt) ? record.startedAt : Math.min(...looks.map((l) => l.moment)) - clips.BEFORE_MS;
  const hold = holdRecording(from - 5000, Date.now() + 1000, 10 * 60 * 1000);
  try {
    // A death in the last fight of the game ends its clip's four seconds
    // after the game's end, and the recording writes a second at a time:
    // a few seconds more, and those are on disk too.
    await new Promise((resolve) => setTimeout(resolve, LOL_CLIP_SETTLE_MS));
    if (off() || gone()) return;
    const r = await reviewClips.cutClips({
      looks, max: clips.MAX_CLIPS,
      cut: (a, b, at) => recorder.cutClip(a, b, at),
      save: (name, bytes) => !gone() && reviewStore.saveClip(built.id, name, bytes) > 0,
      stopped: () => off() || gone(),
    });
    console.log(`[clips] ${built.id}: ${r.kept.length} of ${looks.length} deaths clipped${r.missed ? `, ${r.missed} not in the recording` : ''}`);
    if (!r.kept.length || gone()) return;
    // ONTO THE REVIEW AS IT IS SAVED NOW (9.2.2), never the copy held since
    // the game ended: a clip deleted or cleared in these seconds was marked
    // on disk (markClipDeleted, markClipsCleared), and saving that copy whole
    // took the mark away again.
    const now = reviewStore.get(built.id);
    if (!now || !now.review) return;
    const saved = now.review;
    const savedDeaths = Array.isArray(saved.deathList) ? saved.deathList : [];
    for (const k of r.kept) {
      // And where in it the death is, by the game's clock on the wall clock, for its player (8.4.4).
      const mark = { clip: k.name, clipDeath: clips.deathInClip(k.moment, k.startWall) };
      const d = savedDeaths.find((x) => x && x.n === k.key);
      if (d) Object.assign(d, mark);
      const held = deaths.find((x) => x.n === k.key);
      if (held) Object.assign(held, mark);
    }
    saveReview(saved, 'lol');
    if (lastLolReview === built) lastLolReview = saved;
    if (lastReviewShown && lastReviewShown.id === built.id) showReview(saved);
    applyClipCap(true);
  } finally {
    releaseRecording(hold);
  }
}
let lastLolReview = null;
let lastLolRaw = null;
// Held for the same reason lastLolReview is: the review window can be opened by
// hand after the push, and a window that opens empty looks like a bug rather
// than like a match nobody has played yet.
// Whichever review arrived most recently, of either game, which is what the
// review window shows. Held because the window can be opened by hand after the
// push, and one that opens empty reads as a bug rather than as a match nobody
// has played yet.
let lastReviewShown = null;

/**
 * Turn a failed coach call into something worth reading.
 *
 * The old behaviour was a flat "The coach had no answer", which is the same
 * sentence whether the wallet is empty, the key is rate limited, or the model
 * timed out. Those need three different reactions from the player and only one
 * of them is "try again".
 */
function chatFailureText(status, data) {
  // THE DAY'S QUESTIONS ARE USED (8.5.0): Ask Coach's cap, which frame chat
  // shares, and when it is back, by the player's own clock.
  if (status === 429 && data && data.error === 'chat-daily') {
    const at = Date.parse(data.resetsAt);
    return Number.isFinite(at)
      ? `You've used today's questions. Ask Coach is back at ${new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.`
      : "You've used today's questions. Ask Coach is back tomorrow.";
  }
  // NO GAMES LEFT (8.7.3): every game is used, said plainly, never as credits.
  if (status === 429 && data && data.error === 'chat-cap') {
    return 'You have used all your games. Get more games in your Profile or upgrade your plan to ask me about your matches.';
  }
  // ONE QUESTION AT A TIME (8.7.3): the spam guard's own sentence for it.
  if (status === 429 && data && data.error === 'rate-limited' && data.what === 'chat-one-at-a-time') {
    return 'One question at a time. Ask again once this answer is in.';
  }
  const said = String((data && (data.error || data.message)) || '').toLowerCase();
  if (status === 402 || said.includes('credit')) {
    return 'The coach is out of credits on the server. This is not your connection, and it comes back when the balance does.';
  }
  if (status === 429 || said.includes('rate limit')) {
    return 'Too many questions too quickly. Wait a few seconds and ask again.';
  }
  if (status === 403) return 'That licence is not active any more.';
  if (status === 503 || status === 504) {
    return 'The coach took too long to look at this frame. Ask again, and a shorter question usually lands.';
  }
  if (said) return said.charAt(0).toUpperCase() + said.slice(1);
  return 'The coach had no answer for that frame.';
}

function emptyMatchBucket() { return { data: null, fetchedAt: 0, lastManual: 0 }; }
let matchesClient = { competitive: emptyMatchBucket(), unrated: emptyMatchBucket() };   // per-mode tracker cache
let lastRiotId = (store.get('riotId') || '').trim();               // detects account switches
// SEEDED FROM THE STORE, never left undefined. onConfigChanged runs on every
// config write, so if this started empty the first unrelated save (tip opacity,
// language, anything at all) would read as a game switch and stop a live
// coaching session. Same reason lastRiotId is seeded above.
let lastGame = gameRegistry.get(store.get('game')).id;             // detects game switches

/** Tracker-derived category levels, the heavier half of the ratings.
 *  Rubric (what the numbers mean, anchored to competitive reality):
 *    Aim         = HS% * 2.6 + KPR * 25
 *                  elite 90+ (27% HS, 0.9 kills/rd) · solid 70 (20%, 0.7) · weak under 50 (12%, 0.5)
 *    Positioning = 140 - deaths-per-round * 100 (dying less = positioned better)
 *                  elite 85 (0.55 DPR) · average 65 (0.75) · weak 45 (0.95)
 *    Utility     = 30 + assists-per-round * 150 (assists track util that enabled kills)
 *                  elite 90 (0.40 APR) · average 65 (0.23) · weak 45 (0.10)
 *    Impact      = 20 + ACS * 0.25 (combat score is Riot's own round-influence number)
 *                  elite 90 (280 ACS) · strong 75 (220) · weak under 58 (150)
 *  (Economy was retired: no tracker signal, and the coach never tips economy.)
 *  Values clamp to 5..95: nobody is a 0 or a 100 over ten games. */
function trackerCategoryScores(st) {
  if (!st || st.kpr == null) return {};
  const clamp = (v) => Math.max(5, Math.min(95, Math.round(v)));
  const out = {
    aim:         clamp((st.headshotPct || 0) * 2.6 + (st.kpr || 0) * 25),
    positioning: clamp(140 - (st.dpr != null ? st.dpr : 0.85) * 100),
    utility:     clamp(30 + (st.apr || 0) * 150),
  };
  if (st.acs != null) out.impact = clamp(20 + st.acs * 0.25);
  return out;
}

// ── Weekly report ────────────────────────────────────────────────────────────
// A once-a-week look back the player gets when they open the app: which stats
// moved and in which direction, what they have been doing well, and the one
// thing to work on. Everything is assembled from data the app already has, the
// tracker profile plus the graded coaching sessions, so it costs no extra calls.

/**
 * A window of its own with coaching in it (the weekly report, League's
 * lessons) never opens mid match or sealed (screen-silence.md).
 */
function surfaceBusy() {
  return matchInProgress() || windowSealed();
}
// What the AI log's frame chat answers then (askAboutFrame): while a match is
// played, and while a seal a stop left holds. That one never lifts by itself
// (syncSeal), so it says the way out, in the words of the screen it holds up
// (shell.js SEALED_TEXT.held).
const FRAME_CHAT_MID_MATCH = 'A match is in progress. Ask about this frame once it ends.';
const FRAME_CHAT_HELD = 'You stopped recording in the middle of a match. Choose a page in Occlara when that match is over, then ask about this frame.';
function frameChatBusy() {
  return sealHeld && !matchInProgress() ? FRAME_CHAT_HELD : FRAME_CHAT_MID_MATCH;
}

/** The weekly report's window, closed: the seal coming on (syncSeal). */
function closeWeekly() {
  try {
    const w = weeklyWindow.get();
    if (w && !w.isDestroyed()) w.close();
  } catch (e) { console.warn('[weekly] could not close for the seal:', e.message); }
}

/**
 * League's lessons window, closed the same way (syncSeal). openLearn refused
 * it mid match, but one opened between games stayed over the next one: the
 * skill the coach assigned from the last game and its lesson, on screen (a
 * second monitor) while the game is played.
 */
function closeLearn() {
  try {
    const w = learnWindow.get();
    if (w && !w.isDestroyed()) w.close();
  } catch (e) { console.warn('[learn] could not close for the seal:', e.message); }
}

/**
 * The newest n saved reviews of a game, as reviewStore.recent reads them,
 * with a held match left out (chat-context.js held, the rule Ask Coach keeps).
 */
function unheldRecent(game, n) {
  return readableRows(reviewStore.list(), game, Date.now())
    .slice(0, n).map((r) => reviewStore.get(r.id)).filter(Boolean);
}

/**
 * Gather this week's inputs and hand them to the report assembler. Only a
 * snapshot from the SAME account can serve as the baseline, otherwise a
 * switched Riot ID would show as a dramatic week of "improvement".
 */
function buildWeeklyReport() {
  const riotId   = (store.get('riotId') || '').trim();
  const snapshot = store.get('weeklySnapshot');
  const tp       = guardedTrackerPair();
  const game     = gameRegistry.get(store.get('game')).id;
  const base = snapshot && snapshot.stats && (!snapshot.riotId || snapshot.riotId === riotId)
    ? snapshot.stats : null;
  // Read once for both: the fortnight is the newest of them, and the patterns
  // look further back, for the last ten recorded matches (patterns.js).
  // A held match (chat-context.js held: a stop mid match, its review not yet
  // checked) may still be being played, so it is left out, as Ask Coach
  // leaves it out: its grade in no average, its sentences under no habit.
  const recent = unheldRecent(game, patternsOf.LOOK_BACK);

  return assembleReport({
    riotId,
    game,
    // Tracker stats are Valorant's; another game's week is its reviews alone.
    stats: game === 'valorant' ? tp.stats : null,
    base: game === 'valorant' ? base : null,
    snapshotAt: snapshot ? snapshot.at : null,
    // The last fortnight of graded matches, so this week can be compared with
    // the one before it.
    reviews: recent.filter((e) => e.at >= Date.now() - 14 * 24 * 60 * 60 * 1000),
    patterns: patternsOf.summarise(recent),
  });
}

/** Roll the comparison baseline forward once a week's report has been seen. */
function rollWeeklyBaseline() {
  const riotId = (store.get('riotId') || '').trim();
  const tp = guardedTrackerPair();
  if (!tp.stats) return;
  const snap = store.get('weeklySnapshot');
  const weekMs = 7 * 24 * 60 * 60 * 1000;
  if (!snap || !snap.at || Date.now() - snap.at >= weekMs || snap.riotId !== riotId) {
    store.set('weeklySnapshot', { at: Date.now(), riotId, stats: tp.stats });
    console.log('[weekly] baseline rolled forward');
  }
}

/**
 * THE PLAYER'S RANK BAND (8.8, src/shared/rank-band.js), sent with the
 * review, the look at a death and Ask Coach so the advice fits the level:
 * one of four keys, never a tier name and never a Riot ID. Read from what is
 * already held for the Riot ID in Settings, with no request of its own: the
 * rank history's newest rated game, then the tracker profile's rank, then
 * its peak. Null for League, with no Riot ID, or when nothing names a tier,
 * and a null band is sent as nothing, today's request byte for byte.
 */
function rankBandNow() {
  try {
    if (gameRegistry.get(store.get('game')).id !== 'valorant') return null;
    const riotId = (store.get('riotId') || '').trim();
    if (!riotId.includes('#')) return null;
    const st = guardedTrackerPair().stats;
    const hist = rankHistory.held(riotId);
    // The peak (MMR v3's, else the history's best rated game) and the trend
    // ride along (8.7.9, rank-band.js rankContext); the trend never moves the band.
    return rankBandOf.rankContext({
      current: hist && hist.current ? hist.current.tier : null,
      rank: st ? st.rank : null,
      peak: st ? st.peakRank : null,
      history: hist,
      trend: riotRank.rankTrend(hist),
    }).band;
  } catch {
    return null;
  }
}

/**
 * THE MISTAKES THAT KEEP REPEATING (round 4, patterns.js recurringKeys),
 * sent with a Valorant review so the server's lever (match-review.js leverOf)
 * may lead with the trade habit from Platinum only when the library truly
 * finds it again. The Patterns page's own read and count (getPatterns), the
 * match under review left out by its id. Keys only, never a title or a name.
 * An empty list on any failure: the request is then today's, byte for byte.
 */
function recurringNow(exclude) {
  try {
    return patternsOf.recurringKeys(reviewStore.recent('valorant', patternsOf.LOOK_BACK), exclude || null);
  } catch {
    return [];
  }
}

/** Riot-ID-guarded tracker snapshots (current profile + last-match snapshot). */
function guardedTrackerPair() {
  const riotId  = (store.get('riotId') || '').trim();
  const raw     = store.get('playerStats');
  const rawPrev = store.get('lastMatchStats');
  return {
    stats:     raw && raw._riotId === riotId ? raw : null,
    prevStats: rawPrev && (!rawPrev._riotId || rawPrev._riotId === riotId) ? rawPrev : null,
  };
}

/** Category ratings for the dashboard and the live coach: coached-session
 *  averages blended with tracker reality. The tracker carries the heavier
 *  weight (60/40) wherever it can speak; with only one source, that source
 *  stands alone. Direction compares the same blend against the previous
 *  10 sessions and the previous tracker snapshot. */
function computeCategoryTrends(perf, stats, prevStats) {
  const recent = perf.slice(-10);
  const prev   = perf.slice(-20, -10);
  const avg = (rows, k) => rows.length
    ? Math.round(rows.reduce((s, r) => s + ((r.scores && r.scores[k]) || 0), 0) / rows.length)
    : null;
  const tNow  = trackerCategoryScores(stats);
  const tPrev = trackerCategoryScores(prevStats);
  const blend = (sessionAvg, trackerVal) =>
    trackerVal == null ? sessionAvg
    : sessionAvg == null ? trackerVal
    : Math.round(trackerVal * 0.6 + sessionAvg * 0.4);
  const out = {};
  for (const k of ['impact', 'positioning', 'utility', 'aim']) {
    const nowV  = blend(avg(recent, k), tNow[k]);
    const prevV = blend(prev.length ? avg(prev, k) : null, tPrev[k]);
    out[k] = { avg: nowV, direction: trendDirection(nowV, prevV) };
  }
  return out;
}

// Rank ladder + trend arrows live with the weekly report, which is their main
// consumer; the stats dashboard shares the same helpers so both agree on what
// counts as a move up or down.

/** The Pro Playbook is no longer a setting: hybrid (classic brief plus
 *  situation-retrieved habits) proved the strongest mode and is now standard. */
function playbookMode() {
  return 'hybrid';
}

// ── AI decision log ──────────────────────────────────────────────────────────
// One folder per coaching session holding the frames the coach read, plus a
// log.json of what it parsed and said for each. This is the "look back and see
// what went wrong" record: every entry pairs a screenshot with the STATE the AI
// derived (its notes) and the tip. Capped per session and pruned to the few
// most recent sessions so it never grows without bound.
// At a read every second a match is two thousand frames, so the log keeps:
//   every frame of the last few minutes, whole
//   every frame around a death the engine registered, before and after it,
//     because that is what the review goes back to look at
//   every frame around a round change, where a round filed wrong is traced
//     to (8.3.1)
//   one frame every ten seconds of everything older, for the viewer
// and holds a finished match's frames whole until its review has looked.
const AI_LOG_RECENT        = 180;     // the last three minutes at the fastest read
const AI_LOG_THIN_MS       = 10000;   // older frames: one per ten seconds
const AI_LOG_DEATH_BEFORE  = 35000;   // kept before a registered death
const AI_LOG_DEATH_AFTER   = 5000;    // and after it
const AI_LOG_ROUND_MS      = 10000;   // kept either side of a round change
const AI_LOG_MAX_FRAMES    = 1500;    // hard ceiling, oldest go first
const AI_LOG_KEEP_SESSIONS = 5;       // only the most recent sessions survive
const AI_LOG_WRITE_MS      = 3000;    // log.json is rewritten at most this often
let aiLogDir = null;               // current session's folder
let aiLogRecords = [];             // in-memory index, flushed to log.json
let aiLogWarned = false;           // one write failure is reported per session
let aiLogSeq = 0;                  // frame file counter, never reused in a session
let aiLogKeepUntil = 0;            // frames up to here follow a death, and are kept
let aiLogTurnUntil = 0;            // and these a round change
let aiLogHolds = [];               // [{ from, to, until }] matches awaiting their review
let aiLogLastWrite = 0;
let aiLogWriteTimer = null;

function aiLogRoot() { return path.join(app.getPath('userData'), 'ai-log'); }

/** The id of the session being written right now, so the picker can mark it. */
function aiLogLiveId() { return aiLogDir ? path.basename(aiLogDir) : null; }

/** Start a fresh log folder for a coaching session. */
function startAiLog() {
  // Always on (8.9, the owner's rule): Settings locks the log on with
  // recording on and with it off, since the look at each death is found
  // through these frames either way (forensicsFor: no log, no look), and with
  // no video they are all it has. A stored aiLog false, from before the lock,
  // is not honoured.
  try {
    const root = aiLogRoot();
    if (!fs.existsSync(root)) fs.mkdirSync(root, { recursive: true });
    // Make room first. Pruning after the folder exists deleted the session
    // that had just been started, because it has no log.json until its first
    // frame lands and that is exactly what the empty rule looks for. And room
    // for it (9.2.3): pruned to the five before it, a Start kept six.
    pruneAiLog();

    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    aiLogDir = path.join(root, 'session-' + stamp);
    fs.mkdirSync(aiLogDir, { recursive: true });
    aiLogDirsCache = null;   // the session before this one is finished now
    aiLogRecords = [];
    aiLogWarned = false;
    aiLogSeq = 0;
    aiLogKeepUntil = 0;
    aiLogTurnUntil = 0;
    console.log('[ai-log] started', path.basename(aiLogDir));
  } catch (e) { aiLogDir = null; console.error('[ai-log] start failed:', e.message); }
}

/** Sink handed to the engine: write the frame, append the record, thin the old ones. */
function recordAiFrame(d) {
  if (!aiLogDir || !d || !d.image) return;
  try {
    const at = d.at || Date.now();
    const i = aiLogSeq++;
    const frameFile = `frame-${String(i).padStart(5, '0')}.jpg`;
    fs.writeFileSync(path.join(aiLogDir, frameFile), Buffer.from(d.image, 'base64'));
    const rec = {
      i, at, frame: frameFile, state: d.state || {},
      round: typeof d.round === 'number' ? d.round : null, died: !!d.died, match: d.match || null,
    };
    if (rec.died) {
      for (const r of aiLogRecords) if (r.at >= at - AI_LOG_DEATH_BEFORE) r.keep = true;
      rec.keep = true;
      aiLogKeepUntil = at + AI_LOG_DEATH_AFTER;
    } else if (at <= aiLogKeepUntil) {
      rec.keep = true;
    }
    // A ROUND CHANGE IS KEPT AS A DEATH IS (8.3.1): the ten seconds either side
    // of a frame the ledger filed under another round than the frame before.
    // The reads that moved the round are what a round filed wrong is traced to,
    // and thinned to one in ten seconds they were gone: on the player's Sunset
    // swiftplay a buy read seven seconds before round 4's buy phase ended began
    // round 5, and the play read that let it was not in the log. Marked apart
    // (`turn`), so the cap loses these before any death's.
    const prev = aiLogRecords[aiLogRecords.length - 1];
    if (prev && typeof rec.round === 'number' && typeof prev.round === 'number' && rec.round !== prev.round) {
      for (const r of aiLogRecords) if (r.at >= at - AI_LOG_ROUND_MS) r.turn = true;
      rec.turn = true;
      aiLogTurnUntil = at + AI_LOG_ROUND_MS;
    } else if (at <= aiLogTurnUntil) {
      rec.turn = true;
    }
    aiLogRecords.push(rec);
    if (i % 10 === 0) thinAiLog();
    flushAiLog(false);
  } catch (e) {
    /*
     * A dropped frame is not worth interrupting the read, and it is worth
     * saying once. Reported per session rather than per frame: at a frame
     * every second an unconditional log would bury everything else, and
     * silence is what let a whole broken session pass unnoticed for two weeks.
     */
    if (!aiLogWarned) {
      aiLogWarned = true;
      console.error('[ai-log] cannot write frames, this session will not be logged:', e.message);
    }
  }
}

/** Drop what the log no longer needs; see the constants above for what stays. */
function thinAiLog() {
  const now = Date.now();
  aiLogHolds = aiLogHolds.filter((h) => h.until > now);
  const held = (r) => aiLogHolds.some((h) => r.at >= h.from && r.at <= h.to);
  const edge = aiLogRecords.length - AI_LOG_RECENT;
  if (edge <= 0) return;
  const out = [];
  let lastKept = -Infinity;
  aiLogRecords.forEach((r, idx) => {
    const keep = idx >= edge || r.keep || r.turn || r.kept || held(r) || r.at - lastKept >= AI_LOG_THIN_MS;
    if (keep) {
      if (idx < edge) { r.kept = true; lastKept = r.at; }
      out.push(r);
    } else {
      try { fs.unlinkSync(path.join(aiLogDir, r.frame)); } catch {}
    }
  });
  // THE CAP LOSES THE LEAST FIRST, and never the last three minutes. Taking
  // the oldest unheld record took the live match's death windows once a long
  // hold (a review still waiting for Riot) filled the log. A round change's
  // frames go before any death's: the review goes back to the deaths. And
  // after a held match's other frames: ranked with them, the round changes of
  // a match played straight after another, the one before it held for its
  // review, were the first frames the cap took.
  while (out.length > AI_LOG_MAX_FRAMES) {
    const limit = out.length - AI_LOG_RECENT;
    const first = (test) => { for (let i = 0; i < limit; i++) if (test(out[i])) return i; return -1; };
    let k = first((r) => !r.keep && !r.turn && !held(r));
    if (k < 0) k = first((r) => !r.keep && !r.turn && held(r));
    if (k < 0) k = first((r) => !r.keep && !held(r));
    if (k < 0) k = first((r) => !r.keep && held(r));
    if (k < 0) k = first((r) => r.keep && !held(r));
    if (k < 0) k = 0;
    const drop = out.splice(k, 1)[0];
    try { fs.unlinkSync(path.join(aiLogDir, drop.frame)); } catch {}
  }
  aiLogRecords = out;
}

/** Write log.json, at most every few seconds unless forced. */
function flushAiLog(force) {
  if (!aiLogDir) return;
  const write = () => {
    aiLogWriteTimer = null;
    aiLogLastWrite = Date.now();
    try {
      // The app version is stamped so a review of this session can tell whether
      // it predates a guard.
      fs.writeFileSync(path.join(aiLogDir, 'log.json'), JSON.stringify({
        startedAt: aiLogRecords[0] ? aiLogRecords[0].at : Date.now(),
        app: app.getVersion(),
        records: aiLogRecords,
      }));
    } catch (e) {
      if (!aiLogWarned) { aiLogWarned = true; console.error('[ai-log] cannot write the index:', e.message); }
    }
  };
  if (force || Date.now() - aiLogLastWrite >= AI_LOG_WRITE_MS) { clearTimeout(aiLogWriteTimer); write(); return; }
  if (!aiLogWriteTimer) aiLogWriteTimer = setTimeout(write, AI_LOG_WRITE_MS);
}

/**
 * A Start that never reached a game (controller.cancelNoGame): the session's
 * folder deleted rather than written, so nothing of it stays in the log.
 */
function discardAiLog() {
  const dir = aiLogDir;
  clearTimeout(aiLogWriteTimer);
  aiLogWriteTimer = null;
  aiLogDir = null;
  aiLogRecords = [];
  aiLogDirsCache = null;
  if (!dir) return;
  try {
    fs.rmSync(dir, { recursive: true, force: true });
    console.log('[ai-log] discarded', path.basename(dir));
  } catch (e) { console.log('[ai-log] discard failed, the next prune takes it:', e.message); }
}

/**
 * A session stopped (controller.stop): its log.json written for good, or, with
 * not one frame recorded, its folder gone (9.2.3). A Start stopped before any
 * read (a look at the Recording screen, every read refused) was written as
 * `records: []`, and the prune counted that as a session kept, pushing out an
 * older one whose frames a review's eye and Further explain still read: four
 * of six kept on the owner's PC had no frame. A session with no frame has no
 * match in it to hold either, since a match is read off its frames.
 */
function endAiLog() {
  if (!aiLogRecords.length) { discardAiLog(); return; }
  flushAiLog(true);
}

/**
 * A finished match's frames, for its review, held whole until the review has
 * looked. Riot publishes the match minutes later, and thinning in the meantime
 * would delete the very frames the death forensics needs.
 *
 * UNTIL IT IS RELEASED (releaseAiLogFrames, when the link is done), however
 * long the link takes, and an hour at most (aiLogStore.HOLD_MAX_MS) for a
 * release that never comes. A fixed forty minutes ran out under a match
 * stopped halfway, whose link can still be trying, and its look from the
 * screen still to come, past that.
 */
function holdAiLogFrames(from, to) {
  if (!aiLogDir) return null;
  const hold = { from: from - 5000, to: to + 5000, until: Date.now() + aiLogStore.HOLD_MAX_MS };
  aiLogHolds.push(hold);
  flushAiLog(true);
  aiLogDirsCache = null;   // its index is on disk, so the review's eye finds the session
  return {
    dir: aiLogDir, hold,
    records: aiLogRecords.filter((r) => r.at >= hold.from && r.at <= hold.to).map((r) => ({ ...r })),
  };
}
function releaseAiLogFrames(log) {
  if (!log || !log.hold) return;
  aiLogHolds = aiLogHolds.filter((h) => h !== log.hold);
}

/**
 * A finished match's recording, held as its AI log frames are (8.3): pages
 * older than two minutes go unless a hold covers them, and a review looks at
 * its deaths minutes after the match, once Riot has published it. Until
 * released (releaseRecording: once Riot's look has cut its clips, or when the
 * review's work is done), and `forMs` at most, an hour by default (recorder.js
 * HOLD_MAX_MS).
 */
function holdRecording(from, to, forMs) { return recorder.hold(from, to, forMs); }
/**
 * A hold let go. Given the Valorant job it was held for (recordingCut,
 * releaseMatchHolds), the match's recording is kept whole first when Settings
 * says so (keepMatchRecording, a no-op off, for a cancelled job, an import,
 * or once Riot's look has let it go and kept it then). The keep lives here,
 * under the release, and not at its two callers: the tests that run
 * index.js's own look and link (test:clips, test:matchlink,
 * test:narrativeowed) stand their own release in, and a name called beside
 * it that they do not know threw in all three.
 */
function releaseRecording(hold, job) {
  if (job) keepMatchRecording(job);
  recorder.release(hold);
}

/*
 * KEEP FULL MATCH RECORDINGS (Settings, off by default, kept-recordings.js).
 * Called once a Valorant match's clips are cut, just before its hold is let
 * go (releaseRecording: from recordingCut, or from the link's end when Riot's
 * look never cut them, releaseMatchHolds). Off,
 * it returns before anything, and the recording goes as it always has. On,
 * the match's pages go to `<userData>/Kept recordings`, named by its date,
 * map and mode, and are joined into one file once no match is in progress.
 * Never uploaded; the clip cap never sees them; under the disk guard nothing
 * is kept and the review is untouched. An import holds no recording (null).
 */
const keptRecordings = require('./services/kept-recordings');
const keptRoot = () => path.join(app.getPath('userData'), keptRecordings.DIR);
// The joined file written again by the bundled ffmpeg, its frames copied, so a
// player can seek in it (kept-recordings.js madeSeekable): the ffmpeg of the
// clips and the imports, run on main's own file and nothing else.
const keptSeekable = () => keptRecordings.seekableWith(importVideo.ffmpegPath({ packaged: app.isPackaged, resourcesPath: process.resourcesPath }));
function keepMatchRecording(job) {
  if (store.get('keepRecordings') !== true) return;
  // Never a withdrawn, deleted or folded job's (cancelled): its hold is let go, and its pages go as they did.
  if (!job || job.cancelled || !job.recording || job.recordingKept || job.importRun) return;
  job.recordingKept = true;
  const snap = job.snap || {};
  const lm = job.tracker || {};
  const ctx = snap.context || {};
  try {
    const r = keptRecordings.keepMatch({
      on: true, recorder, root: keptRoot(), hold: job.recording,
      from: job.recording.from, to: (Number.isFinite(snap.endedAt) ? snap.endedAt : job.recording.to) + 5000,
      name: keptRecordings.nameFor(snap.startedAt, lm.map || ctx.map, lm.mode || ctx.gameMode),
      busy: () => matchInProgress(),
      seekable: keptSeekable(),
      log: (...a) => console.log(...a),
    });
    if (r.result === 'none') console.log(`[kept] ${job.id}: nothing of it on disk to keep`);
  } catch (e) {
    console.log('[kept] the recording could not be kept:', e.message);
  }
}

/**
 * A review's work is done (or withdrawn): its AI log frames and its recording
 * are let go together, the recording unless Riot's look let it go already
 * (recordingCut). The clips of the moments it looked at are cut before this,
 * as each look lands (clipLooks), since the recording's pages go once nothing
 * holds them.
 */
function releaseMatchHolds(job) {
  if (!job) return;
  releaseAiLogFrames(job.log);
  releaseRecording(job.recording, job);
}

/**
 * Keep only the most recent session folders, AI_LOG_KEEP_SESSIONS of them:
 * a Start's, before its own folder exists, so one is left for it (9.2.3):
 * pruned to five before it, every Start kept six.
 *
 * AT A START, AT LAUNCH AND AS AN IMPORT LETS GO OF ITS LOG (9.2.3). Only a
 * Start pruned, so a player who only imports never had the log pruned at all:
 * every finished import stayed, and one a quit or a crash cut short kept every
 * frame it read, with no log.json, until a Start. Launch's waits until it is
 * out of the way (AI_LOG_LAUNCH_PRUNE_MS), and neither it nor an import's runs
 * while a session records: its Start pruned, and the next one will.
 */
function pruneAiLog() {
  aiLogStore.prune(aiLogRoot(), AI_LOG_KEEP_SESSIONS - 1, aiLogHeldIds());
  aiLogDirsCache = null;
}
/**
 * The folders no prune takes. The live one, so no prune can remove the session
 * in progress, whichever order the caller happens to run in: between sessions
 * it names the one last recorded, whose review can still be reading its
 * frames. And an imported recording still being read or reviewed (8.12).
 */
function aiLogHeldIds() { return [aiLogLiveId(), ...importLogsHeld]; }
const AI_LOG_LAUNCH_PRUNE_MS = 30 * 1000;
let aiLogIdlePrune = Promise.resolve();   // one at a time, each choosing from what the one before it left
/**
 * The prune of a launch or of an import letting go of its log: never while a
 * session records, and stopped between two folders by a Start. Off main's
 * thread, the player being in the app (ai-log-store.js pruneIdle). Resolves
 * once it is done.
 */
function pruneAiLogIdle(why) {
  aiLogIdlePrune = aiLogIdlePrune.then(() => {
    if (state.isCoaching) return 0;
    return aiLogStore.pruneIdle(aiLogRoot(), AI_LOG_KEEP_SESSIONS, aiLogHeldIds(),
      { stop: () => state.isCoaching, gone: () => { aiLogDirsCache = null; } });
  }).catch((e) => { console.warn(`[ai-log] the prune ${why}:`, e.message); return 0; });
  return aiLogIdlePrune;
}

/*
 * WHICH FRAMES OF THE LOG ARE A REVIEW'S (8.2), for the eye on its library row
 * and its page. Read once and kept, never per row per paint: the kept session
 * folders change only when a session starts or is pruned (both above, and both
 * drop the list), and the matches a finished session holds never change. The
 * list also lives thirty seconds at most, for a folder deleted by hand.
 */
const AI_LOG_DIRS_MS = 30 * 1000;
let aiLogDirsCache = null;           // { at, ids }: the kept session folders
const aiLogSpansCache = new Map();   // a finished session's id -> the matches it holds

function keptAiLogDirs() {
  if (!aiLogDirsCache || Date.now() - aiLogDirsCache.at > AI_LOG_DIRS_MS) {
    aiLogDirsCache = { at: Date.now(), ids: aiLogStore.dirs(aiLogRoot()) };
  }
  return aiLogDirsCache.ids;
}

/** The finished sessions and the matches each holds, for a review saved before 8.2. */
function finishedAiLogSpans() {
  const live = aiLogLiveId();
  const ids = keptAiLogDirs().filter((id) => id !== live);
  for (const id of aiLogSpansCache.keys()) if (!ids.includes(id)) aiLogSpansCache.delete(id);
  return ids.map((id) => {
    if (!aiLogSpansCache.has(id)) aiLogSpansCache.set(id, aiLogStore.matchesIn(aiLogRoot(), id));
    return { id, spans: aiLogSpansCache.get(id) };
  });
}

/** What scopeFor() reads of a library row, and of a whole review. */
function rowLogEntry(row) {
  const r = row || {};
  return { valorant: r.game === 'valorant', source: r.source, at: r.at, aiLog: r.aiLog };
}
function reviewLogEntry(review, at) {
  const r = review || {};
  return { valorant: r.kind === 'valorant', source: r.source, at, aiLog: r.aiLog };
}

/** A review's frames in the log: its scope, false once gone, null with none to keep. */
function aiLogScopeOf(entry) {
  return aiLogStore.scopeFor(entry, keptAiLogDirs, finishedAiLogSpans);
}

/** The same, as the one word a page is handed: 'kept', 'gone' or null. */
function aiLogStateOf(entry) {
  const scope = aiLogScopeOf(entry);
  return scope === null ? null : scope ? 'kept' : 'gone';
}

/** Metadata for the session picker: every kept session, and no frames. */
function aiLogSessions() { return aiLogStore.sessions(aiLogRoot(), aiLogLiveId()); }

/**
 * Check a logged session's deaths against Riot's record of the match.
 *
 * Three tracker calls, so results are cached: the HenrikDev rate limit is strict
 * enough to have emptied whole queues out of the stats view before, and
 * reopening the log should not cost anything.
 *
 * A CONFIRMED result is cached for the life of the process, because a finished
 * match never changes. A FAILURE is cached only briefly, and that difference
 * matters more than it looks: the tracker takes a minute or two to index a match
 * after it ends, and the session a player is most likely to open is the one they
 * just played. Caching "no match lines up" permanently meant checking once,
 * seconds too early, and then never again, so the confirmation silently never
 * appeared for the game they actually wanted it for.
 *
 * Everything here fails to "unavailable" rather than to an error, because this
 * is a confirmation of something the viewer has already shown. No Riot ID, no
 * network, an unranked custom the tracker never saw: in all of those the deaths
 * read off the screen are still the best available answer.
 */
const DEATH_CHECK_RETRY_MS = 3 * 60 * 1000;   // how long a failure is remembered
const deathChecks = makeCheckCache(DEATH_CHECK_RETRY_MS);
const deathCheckRemember = (key, rec) => deathChecks.remember(key, rec);

async function confirmDeaths(id, scope) {
  // ONE MATCH of a session (a review's eye) is checked as it was read: that
  // session or nothing, and its own frames, whose deaths are the ones on
  // screen and line up with one Riot match. Cached apart from the session.
  //
  // AND A WHOLE SESSION IS THE ONE NAMED (8.2), as it is read: one the log no
  // longer keeps is unavailable, never the newest folder in its place, whose
  // deaths, the match in progress among them, would be summed up under this
  // one's marks. The session being written is not checked mid match either,
  // decided on the session checked (aiLogStore.served), as every read is.
  const scoped = !!scope && typeof scope === 'object';
  const chosen = scoped && !id ? null
    : aiLogStore.served(aiLogStore.dirs(aiLogRoot()), id, aiLogLiveId(), liveLogSealed()).id;
  if (!chosen) return { status: 'unavailable' };
  const key = scoped ? `${chosen}|${Number(scope.match)}` : chosen;
  const cached = deathChecks.get(key);
  if (cached) return cached;

  const riotId = (store.get('riotId') || '').trim();
  const licenseKey = account.hasAuth() ? authed : null;
  if (!riotId.includes('#') || !licenseKey) return { status: 'unavailable', why: 'no Riot ID set' };

  try {
    const log = aiLogStore.read(aiLogRoot(), chosen, null, scoped ? scope : undefined);
    const recs = log.records || [];
    if (!recs.length) return { status: 'unavailable' };
    const detected = aiLogTimeline.deaths(recs);
    const segs = aiLogTimeline.segments(recs);

    // Both queues, because a coached game is as likely to be unrated as ranked
    // and the match list is per queue.
    //
    // ONE RETRY PER QUEUE, because the tracker's account lookup fails
    // intermittently under its own rate limit and reports it as "Account not
    // found", which reads like a wrong Riot ID rather than a blip. Reproduced
    // here four times in a row: the first call failed and the second, seconds
    // later, returned all ten matches. Losing a queue to that means losing every
    // unrated game, which is most of what gets coached.
    const matches = [];
    for (const mode of ['competitive', 'unrated']) {
      for (let attempt = 0; attempt < 2; attempt++) {
        if (attempt) await new Promise((r) => setTimeout(r, 2500));
        const { ok, data } = await api.get(
          `/api/coach/matches?mode=${mode}&username=${encodeURIComponent(riotId)}`, licenseKey, 30000);
        if (ok && data && Array.isArray(data.matches)) { matches.push(...data.matches); break; }
        if (attempt) console.log(`[ai-log] ${mode} match list unavailable: ${(data && data.error) || 'no answer'}`);
      }
    }
    // The same verification the session review uses, so a session is never
    // graded against a match somebody else was playing.
    // The first MATCH's map: a warm up at the Range before it is a segment of
    // its own (ai-log-timeline.js, "The Range"), and Riot's record of the match
    // is no Range.
    const firstMatch = aiLogTimeline.firstMatch(segs);
    const mctx = { map: firstMatch && firstMatch.map, agent: null };
    const hit = matches.find((m) => verifyCoachedMatch(m, recs[0].at, recs[recs.length - 1].at, mctx).ok);
    if (!hit) {
      // Short lived on purpose: a match that has only just ended is not in the
      // tracker yet, and this is exactly the session a player opens first.
      return deathCheckRemember(key, { status: 'unavailable', why: 'no tracker match lines up with this session' });
    }

    const { ok, data } = await api.get(
      `/api/coach/match-deaths?matchId=${encodeURIComponent(hit.id)}&username=${encodeURIComponent(riotId)}`,
      licenseKey, 30000);
    if (!ok || !data || data.error) {
      return deathCheckRemember(key, { status: 'unavailable', why: (data && data.error) || 'tracker did not answer' });
    }

    const rec = reconcileDeaths(detected, data, recs);
    rec.summary = summariseDeaths(rec);
    rec.match = { map: hit.map, score: hit.score, agent: hit.agent, result: hit.result };
    console.log(`[ai-log] death check for ${key}: ${rec.summary}`);
    return deathCheckRemember(key, rec);
  } catch (e) {
    console.error('[ai-log] death check failed:', e.message);
    return { status: 'unavailable', why: 'the check could not run' };
  }
}

// ── License (real service) ───────────────────────────────────────────────────
// Thin adapter over license-service that also drives the window transitions
// (close activation + launch the app) on a successful activation.
const license = {
  async activate(key) {
    const result = await licenseService.activate(key);
    if (result.valid) {
      state.licenseActive = true;   // clear any prior "ended" lock
      state.licenseReason = '';
      // And the line that explained it. A Log out keeps the state, so the
      // new key's window opened saying "Your subscription has ended ... log
      // out in Settings and enter your new key" over the key just entered.
      state.notice = null;
      activationWindow.close();
      launchMainApp();
    }
    return result;
  },
  getCached() { return licenseService.getCached(); },
};

// ── Subscription lifecycle (soft lock) ───────────────────────────────────────
// When the subscription ends we DON'T force the user out; we stop all coaching
// (no AI and no library tips) and surface the ended state in the panel + Settings
// so they can renew. Coaching stays disabled until a re-validation says active.
function enterLicenseEnded(reason) {
  const before = state.licenseReason;
  state.licenseReason = reason || state.licenseReason || 'expired';
  if (!state.licenseActive) {
    // Ended already, for another reason now (a failed payment's grace run
    // out, then the subscription cancelled): the line says the new one, or
    // "Update your card" stayed up beside Settings' "enter your new key".
    if (state.licenseReason !== before) pushNotice(licenseService.endedMessage(state.licenseReason));
    else registry.broadcast(C.PUSH_STATE, buildState());
    return;
  }
  state.licenseActive = false;
  console.warn('[license] subscription ended:', state.licenseReason);
  if (state.isCoaching) controller.stop();   // kills the engine: no more tips at all
  // One notice saying why, and how back: a plan bought after this one ended
  // is a new key, entered after a Log out (license-service.js endedMessage).
  pushNotice(licenseService.endedMessage(state.licenseReason));
  registry.broadcast(C.PUSH_STATE, buildState());
}

function exitLicenseEnded() {
  if (state.licenseActive) return;
  state.licenseActive = true;
  state.licenseReason = '';
  state.notice = null;   // "your subscription has ended" is no longer true
  console.log('[license] subscription active again');
  registry.broadcast(C.PUSH_STATE, buildState());
}

// A FAILED PAYMENT IN ITS GRACE (license-service.js usable): the key works
// until its expiry while Stripe tries the card again. Said once as the grace
// begins, on the notice line, and taken down once the payment goes through;
// any other notice may take the line meanwhile, and is never pushed off it
// again by this one.
let paymentWarned = false;
function notePaymentGrace() {
  const step = licenseService.graceStep(paymentWarned, state.licenseActive, store.get('licenseStatus'));
  paymentWarned = step.warned;
  if (step.act === 'say') pushNotice(licenseService.endedMessage('payment_failed'), 'payment');
  else if (step.act === 'clear' && state.notice && state.notice.kind === 'payment') pushNotice(null);
}

/**
 * At launch. A key valid on this PC opens the app at once and is checked in
 * the background, only a server's explicit no ending it. Any other opens the
 * licence window, and a stored key that ended is asked about once beside it:
 * a card updated in the portal while the app was closed renews that same key,
 * which the window would otherwise have typed in again. If the server says
 * yes, the window goes and the app opens, as a key entered would.
 */
function launchWithLicence() {
  if (licenseService.isLocallyValid()) {
    launchMainApp();
    // The grace said or taken down on this answer too, not three minutes on.
    licenseService.revalidate()
      .then((r) => { if (r.valid === false) enterLicenseEnded(r.status); notePaymentGrace(); })
      .catch((err) => console.warn('[license] revalidate failed:', err.message));
    return;
  }
  showActivation();
  if (!store.get('licenseKey')) return;
  licenseService.revalidate()
    .then((r) => {
      if (!r || r.valid !== true || !licenseService.isLocallyValid() || mainLaunched) return;
      console.log('[license] the stored key was renewed while the app was closed');
      state.licenseActive = true;
      state.licenseReason = '';
      state.notice = null;
      activationWindow.close();
      launchMainApp();
      notePaymentGrace();
    })
    .catch(() => {});
}

// Authoritative check: only the license endpoint decides active vs ended.
function revalidateNow() {
  licenseService.revalidate()
    .then((r) => {
      if (r.valid === false) enterLicenseEnded(r.status);
      else if (r.valid)      exitLicenseEnded();
      notePaymentGrace();
    })
    .catch(() => {});
}

// Tear down the running session (windows, engine, tray, hotkeys) WITHOUT quitting
// the app, so we can return to the activation window.
function teardownSession() {
  try { if (engine) { engine.stop(); engine = null; } } catch (e) {}
  // Logged out: the recording stops, nothing of the screen stays on disk, the
  // session's counts are kept for the server, and the AI log, made again at
  // the next sign in, is back in captures ('running' false).
  try { recorder.shutdown(); } catch (e) {}
  // Logged out: no grading carries on under a licence that is gone, and no
  // late link starts after it.
  try { backfill.cancel(); } catch (e) {}
  if (lateLinkTimer) { clearTimeout(lateLinkTimer); lateLinkTimer = null; }
  // Nor any ask of a narrative owed (9.4.1): the next sign in may be another account.
  if (owedTimer) { clearTimeout(owedTimer); owedTimer = null; }
  if (narrativeRetryOne) narrativeRetryOne.stop();
  try { hotkeys.unregister(); } catch (e) {}
  try { tray.destroy(); } catch (e) {}
  try { capture.disposeWorker(); } catch (e) {}
  // The main window takes its page views with it (main-window.js).
  for (const name of ['dock', 'main', 'weekly', 'ailog', 'learn']) {
    const w = registry.get(name);
    if (w && !w.isDestroyed()) w.destroy();
  }
  if (sealTimer) { clearInterval(sealTimer); sealTimer = null; }
  sealHeld = false;
  state.isCoaching = false;
  state.isPaused   = false;
  state.status     = 'idle';
  surfacesUp       = false;   // a fresh login rebuilds the surfaces
}

// Log the user out: clear the cached license, tear the session down, and show the
// activation window. Stays logged out until a new key is activated.
function logoutToActivation(reason) {
  stopLicenseWatch();
  // The recording ends while the licence key is still there, so its session's
  // counts go with it: ended after the clear, the post found no key and the
  // block waited for the next launch, and a session ended before then took
  // its place unsent. teardownSession's own shutdown finds nothing left.
  try { recorder.shutdown(); } catch (e) {}
  licenseService.clear();
  teardownSession();
  mainLaunched = false;
  console.log('[license] logged out', reason ? `(${reason})` : '(manual)');
  showActivation(reason);
}

// ── Sign in (8.7) ────────────────────────────────────────────────────────────
/**
 * At launch: signed in through the browser, the app opens on the session and
 * the account is asked about in the background (an error there never blocks
 * anything). Otherwise the key's path as it always was (launchWithLicence),
 * whose window is the Sign in window: "Sign in with your browser" first, the
 * key form behind "Use a licence key".
 */
function launchWithAccount() {
  // A forget the server never confirmed is asked again (improve-coach.js).
  improveCoach.retry();
  if (account.signedIn()) {
    launchMainApp();
    account.me({ force: true }).catch(() => {});
    return;
  }
  launchWithLicence();
  // On a key, its games are asked about too, for Start (controller.start).
  if (account.hasAuth()) account.me().catch(() => {});
}

/** The browser sign in landed: the Sign in window goes and the app opens. */
function onSignedIn() {
  improveCoach.retry();
  state.licenseActive = true;
  state.licenseReason = '';
  state.notice = null;
  activationWindow.close();
  launchMainApp();
  registry.broadcast(C.PUSH_STATE, buildState());
}

/**
 * The server said 401 or 403 to a read. Signed in, the account is asked
 * (me(), whose 401 ends the session: onRefused below); on a key, the licence
 * is checked again as it always was.
 */
function recheckAuth() {
  if (account.signedIn()) { account.me({ force: true }).catch(() => {}); return; }
  // No key to check: a session refused mid match ends through endSession once
  // the match is over (onRefused). Revalidating nothing answered valid false,
  // which ended the licence, stopped the recording and said so mid match.
  if (!store.get('licenseKey')) return;
  revalidateNow();
}

/*
 * THE SERVER STOPPED TAKING THE SIGN IN (signed out on another device, the
 * session revoked). Never mid session: the recording goes on and the reads
 * fail as any refused read does, and once it stops the app goes back to the
 * Sign in window, unless a key still valid on this PC carries on.
 */
function endSession() {
  sessionEndedWhileRecording = false;
  if (!mainLaunched || account.signedIn()) return;
  if (licenseService.isLocallyValid()) { registry.broadcast(C.PUSH_STATE, buildState()); return; }
  logoutToActivation('Your sign in has ended. Sign in again to keep recording.');
}
account.onRefused(() => {
  // Recording, or a stop mid match holding the seal: it waits (flushAccountWaits).
  if (state.isCoaching || windowSealed()) { sessionEndedWhileRecording = true; return; }
  endSession();
});

/**
 * What register-ipc.js hands the pages (C.ACCOUNT_*, C.REFERRAL_*). The view
 * carries no token; the key and the invite link are copied by main.
 */
const accountIpc = {
  /** The account's view; the key and the email only for Settings' own page (`whole`, register-ipc.js). */
  async view(whole) {
    // Asked again when the cache is old, never mid match: nothing about the
    // account is fetched for a page while a match is played.
    if (account.hasAuth() && !account.fresh() && !matchInProgress()) await account.me().catch(() => null);
    return whole === true ? account.view() : accountForPage(account.view());
  },
  async signIn() {
    const r = await account.signIn();
    if (r && r.ok) onSignedIn();
    return r && r.account ? { ...r, account: accountForPage(r.account) } : r;
  },
  cancel() { return account.cancel(); },
  async signOut() { controller.logout(); return { ok: true }; },
  copyKey() {
    const key = account.view().accountKey;
    if (!key) return { ok: false };
    clipboard.writeText(key);
    return { ok: true };
  },
  async referral() {
    if (matchInProgress()) return null;
    return account.referral();
  },
  async copyLink() {
    const r = await account.referral();
    if (!r || !r.link) return { ok: false };
    clipboard.writeText(r.link);
    return { ok: true, link: r.link };
  },
};

/**
 * THE PROFILE PAGE (8.8, register-ipc.js C.PROFILE_*). The page is built here
 * by profile.js from the account's view (its games), every saved Valorant
 * review (Riot's kill feed and agent on each), the tracker profile main keeps
 * for the Riot ID in Settings (Riot's peak rank) and the rank history main
 * keeps (Stats' and Home's, cached five minutes). Nothing is read or opened
 * mid match: the seal hides the page then, and these refuse as well.
 *
 * Its two links are main's to open, each checked: the checkout only as
 * profile.isBuyUrl passes it (occlara.app/buy, a whole 1 to 500 and nothing
 * else), the plans only at occlara.app/#pricing. The site re-validates the
 * number and signs the player in, so no payment passes through the app.
 */
const profileModel = require('../shared/profile');
const giftsModel = require('../shared/gifts');
const PROFILE_HISTORY_MS = 6000;
// The links of the gifts this account bought, by id, from the last PROFILE_GET.
let profileGiftLinks = new Map();
const profileIpc = {
  async get() {
    if (matchInProgress() || windowSealed()) return null;
    const view = await accountIpc.view();
    const riotId = (store.get('riotId') || '').trim();
    const linked = riotId.includes('#');
    // The rank history from its cache, or the server's within a few seconds:
    // the page does not wait on a slow answer, and then says the rank could
    // not be fetched rather than guess one.
    const history = linked
      ? await Promise.race([
        controller.getRankHistory(false).catch(() => ({ error: 'unavailable' })),
        new Promise((r) => setTimeout(() => r({ error: 'unavailable' }), PROFILE_HISTORY_MS)),
      ])
      : null;
    const tracker = linked ? guardedTrackerPair().stats : null;
    // Each review cut to what the figures read, kept by its file's stamp and
    // read again only once it changed (9.2.3, review-store.js recentSlim):
    // every save and every account change asked for all 300 whole.
    let entries;
    try { entries = reviewStore.recentSlim('valorant', MAX_REVIEWS, profileModel.slimOf); } catch (e) {
      console.warn('[profile] the cut library:', e.message);
      entries = reviewStore.recent('valorant', MAX_REVIEWS);
    }
    // Gifts (8.8): the ones this account bought and redeemed, within a few
    // seconds or none. Their links stay in main for Copy link.
    const giftList = view && view.signedIn
      ? await Promise.race([
        account.gifts().catch(() => null),
        new Promise((r) => setTimeout(() => r(null), PROFILE_HISTORY_MS)),
      ])
      : null;
    profileGiftLinks = new Map(((giftList && giftList.bought) || [])
      .filter((g) => g && g.id && giftsModel.isGiftLink(g.link) && g.state !== 'void').map((g) => [String(g.id), g.link]));
    if (matchInProgress() || windowSealed()) return null;
    return profileModel.build(view, entries, { riotId: linked ? riotId : '', peak: tracker ? tracker.peakRank || null : null,
      peakSeason: tracker && tracker.rankDetail ? tracker.rankDetail.peakSeason || null : null, history },
      undefined, giftList);
  },
  /** The site's gift checkout for an offer (pro_monthly and so on), only as gifts.isGiftBuyUrl passes it. */
  async gift(offer) {
    if (matchInProgress() || windowSealed()) return { ok: false, error: 'match' };
    const url = giftsModel.giftBuyUrl(offer);
    if (!url || !giftsModel.isGiftBuyUrl(url)) return { ok: false, error: 'offer' };
    await shell.openExternal(url);
    console.log(`[profile] opened the gift checkout for ${offer}`);
    return { ok: true };
  },
  /** Redeems a pasted link or code on the signed in account: { ok, said }. */
  async redeem(text) {
    if (matchInProgress() || windowSealed()) return { ok: false, said: giftsModel.redeemSentence({ ok: false, reason: 'match' }) };
    const code = giftsModel.normalizeCode(typeof text === 'string' ? text : '');
    if (!code) return { ok: false, said: giftsModel.redeemSentence({ ok: false, reason: 'code' }) };
    const r = await account.redeemGift(code);
    console.log(`[profile] a gift redemption: ${r.ok ? 'redeemed' : `refused (${r.reason})`}`);
    return { ok: !!r.ok, said: giftsModel.redeemSentence(r) };
  },
  /** Copies the link of a gift this account bought, as the last list named it. */
  async copyGift(id) {
    if (matchInProgress() || windowSealed()) return { ok: false, error: 'match' };
    const link = profileGiftLinks.get(String(id || ''));
    if (!giftsModel.isGiftLink(link)) return { ok: false, error: 'gift' };
    clipboard.writeText(link);
    return { ok: true };
  },
  async buy(n) {
    if (matchInProgress() || windowSealed()) return { ok: false, error: 'match' };
    const url = profileModel.buyUrl(n);
    if (!url || !profileModel.isBuyUrl(url)) return { ok: false, error: 'number' };
    await shell.openExternal(url);
    console.log(`[profile] opened the checkout for ${n} game${n === 1 ? '' : 's'}`);
    return { ok: true };
  },
  async plans() {
    if (matchInProgress() || windowSealed()) return { ok: false, error: 'match' };
    await shell.openExternal(profileModel.PRICING_URL);
    return { ok: true };
  },
};

/*
 * WHAT'S NEW (the changelog, docs/claude/changelog.md). The page reads the
 * copy bundled in src/shared at once and asks main to refresh it from GET
 * /api/changelog in the background (community.js refresh, 4 s, silent on any
 * failure). The Discord invite is main's to open, exactly config.js
 * DISCORD_URL and never mid match or sealed (community.js openDiscord).
 *
 * THE UPDATE LINE: on the first launch after an update to a version the
 * changelog has an entry for, Home says "Occlara updated to X. See what's
 * new" once (changelog.js noticeFor). Never a modal, never mid match: it waits
 * for the seal like the cap's notice (flushAccountWaits). Once it has been on
 * screen the version is remembered (changelogSeenVersion), so the next launch
 * says nothing; opening What's new takes the line away at once. The first
 * launch ever remembers the version installed and says nothing.
 */
const changelogModel = require('../shared/changelog');
const { createCommunity } = require('./ipc/community');
const BUNDLED_CHANGELOG = (() => { try { return require('../shared/changelog.generated.json'); } catch { return []; } })();
const APP_VERSION = (() => { try { return require('../../package.json').version; } catch { return app.getVersion(); } })();
const communityIpc = createCommunity({
  openExternal: (url) => shell.openExternal(url),
  busy: () => matchInProgress() || windowSealed(),
  fetch: typeof fetch === 'function' ? (...a) => fetch(...a) : null,
  log: (...a) => console.log(...a),
});

/*
 * REPORT A PROBLEM (docs/claude/feedback.md, services/feedback-service.js):
 * the page's words and pictures, each picture checked, downscaled to 1600 px
 * and recompressed to JPEG here, sent with the account's own auth to POST
 * /api/feedback. Everything refused mid match or sealed. The Riot ID and the
 * email are handed over only so they can be taken out of the words.
 */
const { createFeedback } = require('./services/feedback-service');
const feedbackIpc = createFeedback({
  api,
  auth: authed,
  nativeImage: require('electron').nativeImage,
  busy: () => matchInProgress() || windowSealed(),
  version: APP_VERSION,
  osLine: () => {
    const os = require('os');
    let name = '';
    try { name = typeof os.version === 'function' ? os.version() : ''; } catch { name = ''; }
    return `${name || 'Windows'} ${os.release()}`.trim().slice(0, 80);
  },
  game: () => store.get('game') || 'valorant',
  gameLabel: () => { const g = gameRegistry.get(store.get('game') || 'valorant'); return g ? g.label : null; },
  lastReview: () => reviewStore.list(store.get('game') || 'valorant')[0] || null,
  riotId: () => store.get('riotId') || '',
  email: () => { const st = account.cached(); return (st && st.email) || ''; },
  // The account's own view, as the Invite page reads it: a session or a key.
  signedIn: async () => { const v = await accountIpc.view(); return !!(v && v.via); },
  // A reported Ask Coach chat's match, by its map, agent, result, score and day (feedback.md, "A reported chat").
  chatMatch: (id) => askCoach().reportMatch(id),
  log: (...a) => console.log(...a),
});
/*
 * PUBLIC PROFILES AND PLAYER SEARCH (docs/claude/social.md,
 * services/social-service.js): the Profile page's "Public profile" section
 * and the Players page, through /api/social with the account's own auth.
 * Nothing asked, shown or uploaded mid match or sealed; the snapshot (numbers,
 * agents and maps from the year record) waits for the match to end.
 */
const { createSocial } = require('./services/social-service');
const wrappedModel = require('../shared/wrapped');
const socialIpc = createSocial({
  api,
  auth: authed,
  busy: () => matchInProgress() || windowSealed(),
  rows: () => yearRecord.rows(),
  // Wrapped's title for the latest year it tells, once that year has one.
  title: () => {
    const y = wrappedModel.latestYear(Date.now());
    if (y < wrappedModel.FIRST_YEAR) return null;
    const st = wrappedModel.story(yearRecord.rows(y), { year: y });
    return st && st.valorant && st.valorant.title ? st.valorant.title.id : null;
  },
  store,
  open: (page) => openPage(page),
  broadcast: (payload) => registry.broadcast(C.PUSH_SOCIAL, payload),
  // The rank of the Riot ID in Settings as the tracker profile holds it, for
  // the snapshot ("From this player's PC" until a Riot ID is proved).
  rank: () => {
    const id = String(store.get('riotId') || '').trim().toLowerCase();
    const d = statsCache.data;
    if (!id || !d || String(statsCache.riotId || '').trim().toLowerCase() !== id) return null;
    return { current: d.rank || null, peak: d.peakRank || null };
  },
  riotId: () => store.get('riotId') || '',
  // Discoverable turned on under Duos' words: the duos service may report now (duos.md).
  onDiscoverable: (on) => { try { duosIpc.noteDiscoverable(on); } catch { /* built below */ } },
  agentArt: (name) => require('../shared/agent-icons').iconOf('valorant', name),
  // Signed in to an account (an app session), not a licence key alone.
  signedIn: async () => { const v = await accountIpc.view(); return !!(v && v.via === 'session'); },
  log: (...a) => console.log(...a),
});
/*
 * OCCLARA DUOS (docs/claude/duos.md, services/duos-service.js): the Duos page
 * through /api/social/duos with the account's own auth, and the files
 * straight to and from the private bucket through signed URLs. Nothing asked,
 * shown, uploaded or downloaded mid match or sealed: an upload in flight is
 * aborted the moment a match starts and sent again after it.
 */
const { createDuos } = require('./services/duos-service');
const duosIpc = createDuos({
  api,
  auth: authed,
  busy: () => matchInProgress() || windowSealed(),
  reviews: {
    list: (game) => reviewStore.list(game),
    get: (id) => reviewStore.get(id),
    hasClip: (id, name) => reviewStore.hasClip(id, name),
    clipFile: (id, name) => reviewStore.clipFile(id, name),
  },
  clipUrl: (id, name) => clipScheme.urlFor(id, name),
  store,
  cacheDir: path.join(app.getPath('userData'), 'duo-cache'),
  broadcast: (payload) => registry.broadcast(C.PUSH_DUOS, payload),
  openPlans: () => profileIpc.plans(),
  // The status the profiles service already holds (it asks at launch, when the
  // shell paints the account menu and Home its Players link, when a social page
  // opens, before a profile's snapshot goes, and as Settings loads and each
  // time it comes in): while Duos is not known live, the duos service asks
  // nothing of its own (duos.md, "What runs when"). socialLive is that
  // service's own ask, for the Duos row, its page and Settings' recording lines
  // (it remembers its answer a minute).
  peekStatus: () => socialIpc.peekStatus(),
  socialLive: () => socialIpc.state({ only: 'live' }),
  log: (...a) => console.log(...a),
});
/*
 * OCCLARA COACHING (docs/claude/coaching.md, services/coaching-service.js): a
 * real coach and the players who linked them, through /api/social/coaching
 * with the account's own auth, the clips straight to and from the private
 * bucket through signed URLs. Nothing asked, shown, uploaded or downloaded mid
 * match or sealed: an upload in flight is aborted the moment a match starts
 * and sent again after it. Told of every saved or deleted review
 * (pushLibrary), of every Practice mark and Trainer run (their changed), and
 * forgotten with the account (flushAccountWaits).
 */
const { createCoaching } = require('./services/coaching-service');
const coachingIpc = createCoaching({
  api,
  auth: authed,
  busy: () => matchInProgress() || windowSealed(),
  reviews: {
    list: (game) => reviewStore.list(game),
    get: (id) => reviewStore.get(id),
    hasClip: (id, name) => reviewStore.hasClip(id, name),
    clipFile: (id, name) => reviewStore.clipFile(id, name),
    clipsOf: (id) => reviewStore.clipsOf(id),
    stampOf: (id) => reviewStore.stampOf(id),
  },
  clipUrl: (id, name) => clipScheme.urlFor(id, name),
  store,
  cacheDir: path.join(app.getPath('userData'), 'coach-cache'),
  broadcast: (payload) => registry.broadcast(C.PUSH_COACHING, payload),
  // The status the profiles service already holds, its `coaching` field (as Duos reads it).
  peekStatus: () => socialIpc.peekStatus(),
  socialLive: () => socialIpc.state({ only: 'live' }),
  // What progress is judged from, on this PC: the Practice log and the Trainer's runs.
  practiceState: () => require('../shared/practice').normaliseState(store.get('practice')),
  trainerState: () => require('../shared/trainer-math').normaliseState(store.get('trainer')),
  // An assignment opened through the pages' own ways in.
  openPractice: (key, title) => practiceIpc.open(key, title),
  openTrainer: (id, from) => trainerIpc.open(id, from),
  log: (...a) => console.log(...a),
});
/*
 * PRACTICE (docs/claude/ui.md, "The Practice page", services/practice-store.js):
 * a plan from the player's own repeated mistakes, read from the Patterns
 * page's own read (getPatterns: reviewStore.recent and patterns.summarise),
 * the rank band (rankBandNow) and the drill library, kept in the store's
 * `practice` key. Everything local, and quiet mid match or sealed.
 */
const { createPractice } = require('./services/practice-store');
const practiceIpc = createPractice({
  store,
  recent: (g) => reviewStore.recent(g, patternsOf.LOOK_BACK),
  summarise: (saved) => patternsOf.summarise(saved),
  band: () => rankBandNow(),
  riotId: () => store.get('riotId') || '',
  busy: () => matchInProgress() || windowSealed(),
  game: () => gameRegistry.get(store.get('game')).id,
  gameLabel: (id) => { const g = gameRegistry.get(id); return g ? g.label : null; },
  open: (page) => openPage(page),
  // Linked to a coach: the page says the assignments' progress goes to them.
  coached: () => { try { return coachingIpc.linked(); } catch { return false; } },
  changed: () => {
    registry.broadcast(C.PUSH_PRACTICE, null);
    // A mark may move a coach's assignment (coaching-service.js noteProgress).
    try { coachingIpc.noteProgress(); } catch { /* not built yet */ }
  },
  // The player's own clip of each mistake (8.11): the clips kept beside each
  // review, their frames and the look's poster frame, read in main only.
  reviews: reviewStore,
  // Where the look kept no frame, the Clips page's poster of the clip (9.1).
  clipPoster: (id, name, atSec) => practicePoster(id, name, atSec),
  // The drill library, or a stand in for it in a dev run (check:mainwindow).
  ...(!app.isPackaged && process.env.OCCLARA_DRILLS ? { library: process.env.OCCLARA_DRILLS } : {}),
});
/*
 * THE TRAINER (docs/claude/trainer.md, services/trainer-store.js): the runs
 * kept in the store's `trainer` key, and the scenario Practice asked for.
 * Local, no AI and no network, and quiet mid match or sealed.
 */
const { createTrainer } = require('./services/trainer-store');
const TRAINER_REPLAY_MATCHES = 10;
const trainerIpc = createTrainer({
  store,
  busy: () => matchInProgress() || windowSealed(),
  open: (page) => openPage(page),
  coached: () => { try { return coachingIpc.linked(); } catch { return false; } },
  changed: () => {
    registry.broadcast(C.PUSH_TRAINER, null);
    // A run may move a coach's assignment (coaching-service.js noteProgress).
    try { coachingIpc.noteProgress(); } catch { /* not built yet */ }
  },
  // Fight it again (shared/trainer-replay.js): the deaths of the last ten
  // saved Valorant reviews, and one review by id for a row's own replay.
  recent: () => reviewStore.recent('valorant', TRAINER_REPLAY_MATCHES),
  review: (id) => reviewStore.get(id),
});
/*
 * While the Trainer has the pointer locked, the Ctrl+Shift keys are let go
 * (hotkeys.js suspend), so crouch and walk with a letter stay in the Trainer.
 * Taken back the moment the page says it let go, and on the 1 s tick whenever
 * the Trainer is not what the player is looking at (another page, the seal,
 * the window minimised or out of focus), so a page that died locked cannot
 * keep them.
 */
trainerIpc.playing = (on) => {
  if (on && !matchInProgress() && !windowSealed() && trainerInFront()) hotkeys.suspend();
  else hotkeys.resume();
};
function trainerInFront() {
  try {
    const w = mainWindow.get();
    const s = mainWindow.current();
    if (!(w && !w.isDestroyed() && w.isFocused() && !w.isMinimized() && !s.sealed && s.shown === 'trainer')) return false;
    // And its page is there to say when it lets the pointer go: a view that
    // crashed or is loading again cannot.
    const v = mainWindow.pageViews().get('trainer');
    const wc = v && v.webContents;
    return !!(wc && !wc.isDestroyed() && !wc.isCrashed() && !wc.isLoading());
  } catch { return false; }
}
{
  const t = setInterval(() => {
    try { if (hotkeys.suspended('trainer') && (!trainerInFront() || matchInProgress() || windowSealed())) hotkeys.resume(); }
    catch (e) { console.warn('[trainer] the keys:', e.message); }
  }, 1000);
  if (t && typeof t.unref === 'function') t.unref();
}
/*
 * OCCLARA WRAPPED (docs/claude/wrapped.md, services/wrapped-service.js): the
 * year's story from the year record, its own view over the whole window.
 * Never mid match or sealed (the seal closes the view, main-window.js), and it
 * opens by itself once a year, the first time the window is shown inside its
 * window with enough matches. Nothing of it leaves this PC.
 *
 * THE DEV SWITCHES, a run from the repo only (!app.isPackaged):
 *   OCCLARA_DEV_WRAPPED=sample   opens Wrapped on a sample year built from the
 *                                repo's fixtures (scripts/fixtures/wrapped-sample.js)
 *   OCCLARA_DEV_WRAPPED=open     opens it on this PC's own record, any day
 *   OCCLARA_DEV_WRAPPED_NOW=<ms> the clock its calendar reads (check:wrapped)
 */
const { createWrapped, mayOpenNow: mayOpenWrapped } = require('./services/wrapped-service');
const WRAPPED_DEV = !app.isPackaged ? String(process.env.OCCLARA_DEV_WRAPPED || '') : '';
const WRAPPED_NOW = !app.isPackaged && Number(process.env.OCCLARA_DEV_WRAPPED_NOW) > 0 ? Number(process.env.OCCLARA_DEV_WRAPPED_NOW) : 0;
let wrappedSampleRows = null;
function wrappedSample() {
  if (WRAPPED_DEV !== 'sample') return null;
  if (!wrappedSampleRows) {
    // A dev run's own file, never shipped (scripts/ is not in the installer).
    wrappedSampleRows = require(path.join(__dirname, '..', '..', 'scripts', 'fixtures', 'wrapped-sample.js')).rows();
  }
  return wrappedSampleRows;
}
const PROCESS_STARTED_AT = Date.now();
const inYear = (at, y) => Number.isFinite(at) && new Date(at).getFullYear() === y;
const wrappedIpc = createWrapped({
  year: yearRecord,
  store,
  now: () => (WRAPPED_NOW ? WRAPPED_NOW + (Date.now() - PROCESS_STARTED_AT) : Date.now()),
  busy: () => matchInProgress() || windowSealed(),
  // Only over Home settled on screen with nothing over it (wrapped-service.js
  // mayOpenNow): never over a review, the Trainer, a clip in Moments, Settings
  // or Profile. Otherwise it waits for Home to be shown again (onMainWindow 'page').
  free: () => {
    const w = mainWindow.get();
    const nav = mainWindow.current();
    const m = mainWindow.motionState();
    return mayOpenWrapped({
      surfacesUp, onboarded: !!store.get('onboardingCompleted'),
      visible: !!(w && w.isVisible()), minimized: !!(w && w.isMinimized()), focused: !!(w && w.isFocused()),
      match: matchInProgress(), sealed: windowSealed(), recording: !!state.isCoaching,
      shown: nav.shown, onScreen: m.onScreen, coming: !!m.coming,
      toast: mainWindow.toastState().shown, menu: mainWindow.menuState().open, wrapped: mainWindow.wrappedState().open,
    });
  },
  hasClip: (id, name) => reviewStore.hasClip(id, name),
  clipUrl: (id, name) => clipScheme.urlFor(id, name),
  extras: (y) => {
    let trainer = 0;
    let drills = 0;
    try { const t = store.get('trainer'); trainer = (t && Array.isArray(t.runs) ? t.runs : []).filter((r) => r && inYear(r.at, y)).length; } catch { trainer = 0; }
    try { const p = store.get('practice'); drills = (p && Array.isArray(p.log) ? p.log : []).filter((e) => e && inYear(e.at, y)).length; } catch { drills = 0; }
    return { trainer, drills };
  },
  sounds: () => store.get('sounds') !== false,
  // The panel's refresh rate, so the ground steps down only when the GPU cannot keep up (gl.js tooSlow).
  hz: () => { const w = mainWindow.get(); return w ? screen.getDisplayMatching(w.getBounds()).displayFrequency : null; },
  show: () => mainWindow.openWrapped(),
  sample: () => wrappedSample(),
  log: (...a) => console.log(...a),
});
let wrappedTimer = null;
let wrappedDevShown = false;
/** A beat after the window comes up: the dev switch's one opening, else the one time auto open. */
function wrappedSoon() {
  if (wrappedTimer) return;
  wrappedTimer = setTimeout(() => {
    wrappedTimer = null;
    try {
      if (WRAPPED_DEV && !wrappedDevShown) {
        const w = mainWindow.get();
        if (surfacesUp && w && w.isVisible() && !matchInProgress() && !windowSealed()) {
          wrappedDevShown = true;
          console.log('[wrapped] dev switch:', WRAPPED_DEV, JSON.stringify(wrappedIpc.open()));
        }
        return;
      }
      wrappedIpc.maybeAuto();
    } catch (e) { console.warn('[wrapped] auto:', e.message); }
  }, 900);
  if (wrappedTimer && typeof wrappedTimer.unref === 'function') wrappedTimer.unref();
}

const changelogIpc = {
  /** At launch: what this launch says, if anything. */
  start() {
    const r = changelogModel.noticeFor({
      current: APP_VERSION,
      seen: String(store.get('changelogSeenVersion') || ''),
      onboarded: !!store.get('onboardingCompleted'),
      entries: BUNDLED_CHANGELOG,
    });
    if (!r) return;
    if (r.seed) { store.set('changelogSeenVersion', r.seed); return; }
    changelogWaiting = r;
    changelogPushed = false;
    flushAccountWaits();
  },
  notice() {
    if (!changelogWaiting || state.isCoaching || matchInProgress() || windowSealed()) return null;
    return changelogWaiting;
  },
  /** Home had the line on screen: this version has been offered. */
  seen(version) {
    if (changelogWaiting && version === changelogWaiting.version) store.set('changelogSeenVersion', changelogWaiting.version);
  },
  /** What's new opened: the line goes from Home. */
  opened() {
    if (!changelogWaiting) return;
    store.set('changelogSeenVersion', changelogWaiting.version);
    changelogWaiting = null;
    changelogPushed = true;
    registry.broadcast(C.PUSH_CHANGELOG, null);
  },
};

// ── License watchdog ─────────────────────────────────────────────────────────
// Every minute: an offline-safe expiry check (the cached expiry date passing).
// Every ~10 minutes: a server re-validation, and a state broadcast so the open
// Settings window always reflects the current plan/status/expiry.
let licenseWatch = null;
let licenseTick  = 0;
function startLicenseWatch() {
  stopLicenseWatch();
  licenseTick = 0;
  licenseWatch = setInterval(() => {
    if (!mainLaunched) return;
    // Offline-safe: the cached expiry date has passed. (Doesn't return early, so
    // the server re-check below can still detect a renewal.)
    // Signed in (8.7), the session is the app's access and the key is only
    // its fallback: a key that ended is no reason to stop a signed in player.
    // Only a KEY ends this way: a session only player whose sign in was
    // refused has no key to be valid, and ends through endSession once the
    // match is over, never by a stop and a notice mid match.
    if (state.licenseActive && !account.signedIn() && store.get('licenseKey') && !licenseService.isLocallyValid()) {
      const status = store.get('licenseStatus');
      enterLicenseEnded(status && status !== 'active' ? status : 'expired');
    }
    // Server re-check every ~3 minutes: catches a server-side end AND a renewal,
    // and keeps the open Settings window's license block fresh.
    if (++licenseTick % 3 === 0 && account.signedIn()) {
      // The account's games and whether the server still takes the session.
      account.me({ force: true }).catch(() => {});
    } else if (licenseTick % 3 === 0 && store.get('licenseKey')) {
      // A key's games too (8.7), for Start's answer (controller.start).
      account.me({ force: true }).catch(() => {});
      licenseService.revalidate()
        .then((r) => {
          if (r.valid === false) enterLicenseEnded(r.status);
          else if (r.valid)      exitLicenseEnded();
          notePaymentGrace();
          registry.broadcast(C.PUSH_STATE, buildState());
        })
        .catch(() => {});
    }
  }, 60 * 1000);
}
function stopLicenseWatch() {
  if (licenseWatch) { clearInterval(licenseWatch); licenseWatch = null; }
}

// ── Tray / hotkey action maps ────────────────────────────────────────────────
const trayActions = {
  start:          () => controller.start(),
  stop:           () => controller.stop(),
  // The icon itself, clicked or double clicked: the window up and in front.
  show:           () => controller.showWindow(),
  toggleMinimize: () => controller.toggleMinimizePanel(),
  isMinimized:    () => mainWindow.isHidden(),
  openSettings:   () => controller.openSettings(),
  openHistory:    () => controller.openHistory(),
  openReview:     () => controller.openReview(),
  openWeekly:     () => controller.openWeekly(),
  openAiLog:      () => controller.openAiLog(),
  quit:           () => controller.quit(),
};

const hotkeyActions = {
  pauseResume:    () => controller.pauseResume(),
  minimizePanel:  () => controller.toggleMinimizePanel(),
  openSettings:   () => controller.openSettings(),
  openHistory:    () => controller.openHistory(),
  // The last review, from anywhere. Ctrl+Shift+E used to explain the last tip.
  openReview:     () => controller.openReview(),
};
// NO KEY ACTS MID MATCH (hotkeys.js quietWhile): the five are let go while
// sealed (syncSeal), and a press in the second before that tick does
// nothing, so no shortcut can raise or focus a window over the game.
hotkeys.quietWhile(() => matchInProgress() || windowSealed());

// ── Launch ───────────────────────────────────────────────────────────────────
// First run gates the app behind the onboarding tour: until it is completed we
// show ONLY the tour, and the overlay/panel/tray are not created, so the app
// never appears behind an unfinished tour. finishOnboarding() then builds the
// surfaces. A returning user (onboarding already done) goes straight in.
function launchMainApp() {
  if (mainLaunched) return;
  mainLaunched = true;
  // A key just activated: the recorder's counts a quit left, if launch had none.
  sendPendingReport();

  if (!store.get('onboardingCompleted')) {
    const tour = onboardingWindow.create();
    // Closed with Alt+F4 or from the taskbar rather than finished: the window
    // already marks the tour done, so the app opens as if it was. Without this
    // nothing else existed, no panel, no tray, and the process stayed alive
    // holding the single instance lock, so the app could not be opened again.
    if (tour) tour.on('closed', () => { if (!surfacesUp && mainLaunched) openAppWithSplash(); });
    console.log('[main] first run, waiting on onboarding before opening the app');
    return;
  }
  openAppWithSplash();
}

/**
 * The licence window, the only window there is until a key is activated. Closed
 * without activating (Alt+F4, the taskbar), it quits the app: before, the
 * process stayed alive with no window and no tray, held the single instance
 * lock, and every attempt to open the app again did nothing.
 */
function showActivation(reason) {
  const win = activationWindow.create(reason);
  if (win && !win.__quitsWhenAlone) {
    win.__quitsWhenAlone = true;
    win.on('closed', () => {
      if (!surfacesUp && !registry.get('onboarding') && !licenseService.isLocallyValid() && !account.signedIn()) {
        console.log('[main] licence window closed without a licence, quitting');
        cleanupAndQuit();
      }
    });
  }
  return win;
}

/**
 * THE LOADER OWNS THE SCREEN ALONE, then hands over to the app.
 *
 * The surfaces are still built immediately, because that is the startup cost
 * the animation is there to cover, but the panel is created hidden and only
 * revealed once the splash is gone. Building it first means the reveal is
 * instant and the panel is never seen part way through rendering.
 *
 * Used by EVERY path into the app. This lived inline in launchMainApp(),
 * which returns early on first run to show the tour, and finishOnboarding()
 * then built the surfaces directly. So a brand new user, the one person
 * seeing the app for the very first time, was the only one who never saw the
 * launch animation.
 */
function openAppWithSplash() {
  // Re-running the tour from Settings leaves every surface already up and the
  // panel loaded long ago, so did-finish-load would never fire again and the
  // loader would sit there until its own hard timeout. There is no startup
  // cost left to cover either. Just make sure the main window is showing.
  if (surfacesUp) { mainWindow.reveal(); return; }

  splashWindow.open();
  splashWindow.onTimeout(() => mainWindow.reveal());   // never strand a hidden window
  createAppSurfaces({ deferShow: true });

  const main = mainWindow.get();
  const handOver = () => splashWindow.close(() => mainWindow.reveal());
  if (main) main.webContents.once('did-finish-load', handOver);
  else handOver();
}

function createAppSurfaces(opts) {
  if (surfacesUp) return;
  surfacesUp = true;
  // 8.0.3 OR LATER HAS RUN ON THIS INSTALL, said at its first launch. A repair
  // of saved reviews wrote rivalsTitlesRepaired here from 8.0.3 on, and the
  // repair is gone with the game it was for, but the key is how
  // keepOldConnection() tells an install that ran 8.0.3, the version that
  // brought Connect, from one that never did. So it is still written here, at
  // the same moment, under the same name (retired-games.js says why it is no
  // Rivals key).
  if (!store.get('rivalsTitlesRepaired')) {
    try { store.set('rivalsTitlesRepaired', true); } catch {}
  }
  // The panel's "last match" grade survives a restart: it is the newest saved
  // review's, not only one reviewed since the app opened.
  try {
    const top = reviewStore.list().find((r) => r.grade);
    if (top && !state.lastGrade) state.lastGrade = { ...top.grade, game: top.game, id: top.id };
  } catch {}

  // deferShow keeps the main window hidden until the launch animation finishes.
  mainWindow.create({ deferShow: !!(opts && opts.deferShow) });
  tray.create(trayActions);
  hotkeys.register(hotkeyActions);
  // Background update checks, and the bar's update control (9.1), never shown
  // and never installing while the player is playing: a session running, a
  // stop mid match holding the seal, or a review still being built
  // (updater.js). It is told to the bar's own document alone. A few seconds
  // in, and never over a match (9.2.3, startUpdater): electron-updater loads
  // where it is first used now, 130 to 240 ms of main, which here raced the
  // splash and the window's first load. Settings' version line says it is
  // checking from here on, as it did (arm).
  // Set up once a process: a sign in after a logout hands these over again and no more.
  updater.arm();
  setTimeout(startUpdater, UPDATER_START_MS);

  // Send an initial state snapshot once the shell has loaded.
  const main = mainWindow.get();
  if (main) {
    main.webContents.once('did-finish-load', () => {
      setTimeout(() => registry.broadcast(C.PUSH_STATE, buildState()), 200);
    });
  }
  // The seal follows the match (syncSeal()), checked once a second.
  // And when a match last began (noteMatchBegun), for the narrative owed (9.4.1).
  if (!sealTimer) sealTimer = setInterval(() => { try { syncSeal(); } catch {} try { followLiveRatingAsk(); } catch {} try { noteMatchBegun(); } catch {} }, 1000);
  startLicenseWatch(); // detect expiry / revocation mid-session and keep Settings fresh
  paymentWarned = false;
  notePaymentGrace();  // a key launched in its payment grace says so once

  // Stay connected to the tracker across restarts: refresh the saved profile in
  // the background so live tips + chat have current stats without reconnecting.
  if ((store.get('riotId') || '').trim()) {
    fetchTrackerStats(true).catch(() => {});
  }
  // THE LATE LINK (8.2.1): the recent recordings Riot's record never reached
  // are checked against it by themselves, a little after launch, out of the
  // launch's way. backfill.js late() and atLaunch() say when it runs.
  if (!lateLinkTimer) lateLinkTimer = setTimeout(lateLinkAtLaunch, LATE_LINK_DELAY_MS);
  // THE NARRATIVES STILL OWED (9.4.1) are asked again a little after launch,
  // once no match, no review's job and no backfill (the late link) holds them.
  if (!owedTimer) owedTimer = setTimeout(owedAtLaunch, OWED_LAUNCH_MS);

  maybeShowWeeklyReport();
  console.log('[main] app surfaces created');
}

// The update check's start, and the clip cap's at launch (9.2.3), out of the
// splash's and the window's way on a usual start: fixed times, the updater's
// from the surfaces being made, the cap's from the app being ready.
const UPDATER_START_MS = 5000;
const CLIP_CAP_LAUNCH_MS = 12000;

/**
 * THE UPDATER STARTS A FEW SECONDS IN, NEVER OVER A MATCH (9.2.3).
 * UPDATER_START_MS after the surfaces are made, and with a match in progress
 * then, looked at again every UPDATER_START_MS until it is over. init is
 * where electron-updater's 159 modules load, 130 to 240 ms of main in one go
 * (updater.js autoUpdater), and a match can be in progress that early: a
 * Start pressed within those seconds is one until the first menu read
 * (coaching-engine.js inLobby), and a Start pressed in the middle of a match
 * (the app opened mid match) is that match to its end. Only a match puts it
 * off, never a session: between matches it starts, and while the player
 * plays the bar shows nothing of it (busy).
 */
function startUpdater() {
  if (matchInProgress()) { setTimeout(startUpdater, UPDATER_START_MS); return; }
  // The six hour check waits out a match being recorded, in either game, or the
  // seal a stop holds (matchNow), so it never starts a download into one; a
  // download already under way when a match begins carries on.
  updater.init({
    busy: () => !!state.isCoaching || sealHeld || reviewBeingBuilt() || (!!importerOne && importerOne.running()),
    matchNow: () => matchInProgress() || windowSealed(),
    push: (v) => registry.sendTo('main', C.PUSH_UPDATE, v),
  });
}

// A boot check sets OCCLARA_DEV_LATE_LINK_MS so it does not sit out the wait,
// nor the minute between tries while a match is being played.
const LATE_LINK_DEV_MS = (!app.isPackaged && Number(process.env.OCCLARA_DEV_LATE_LINK_MS)) || 0;
const LATE_LINK_DELAY_MS = LATE_LINK_DEV_MS || 20000;
let lateLinkTimer = null;

/**
 * The Riot ID in Settings when Riot has shown it is the player's: a Connect,
 * or a run that listed its matches, proved it (riotConnected). One typed and
 * never connected is not, so a typo never sends a request by itself, and one
 * Riot says does not exist loses it (forgetRiotId).
 *
 * A PROFILE IS NO PROOF. Every launch refreshes the profile of whatever ID
 * Settings holds (createAppSurfaces), a duo partner's typed in to look at
 * their rank included, so a ranked one read as connected twenty seconds into
 * the next launch, and the late link filled the player's recordings with that
 * player's agent and numbers. An install from before riotConnected kept its
 * connection as the profile alone, and that profile counted once, read at
 * load before any refresh could write one (keepOldConnection).
 */
function connectedRiotId() {
  const id = (store.get('riotId') || '').trim();
  if (!id.includes('#')) return null;
  return String(store.get('riotConnected') || '').trim().toLowerCase() === id.toLowerCase() ? id : null;
}

/**
 * The late link, if it is due: once in six hours, and never mid match, where
 * it tries again each minute until the match is over (backfill.js late(),
 * atLaunch()). `again` is that next try.
 */
function lateLinkAtLaunch(again) {
  lateLinkTimer = null;
  try {
    const run = typeof again === 'function' ? again() : backfill.atLaunch(connectedRiotId, armLateLink);
    if (run) console.log("[backfill] checking the recent recordings against Riot's record");
  } catch (e) {
    console.warn('[backfill] the late link did not start:', e.message);
  }
}

/** The late link's next try, kept in lateLinkTimer so a logout clears it (teardownSession). */
function armLateLink(again, ms) {
  lateLinkTimer = setTimeout(() => lateLinkAtLaunch(again), LATE_LINK_DEV_MS || ms);
}

/**
 * The weekly report popup, on the first app open of each calendar week.
 * Skipped when there is nothing honest to show (a brand new player with no
 * sessions and no connected account) so it never opens empty.
 *
 * Tracker stats arrive asynchronously, so this waits briefly for the refresh
 * kicked off at launch; without that the first report of the week would compare
 * against nothing and show every arrow flat.
 */
function maybeShowWeeklyReport() {
  if (store.get('weeklyReportWeek') === weekKey()) return;   // already seen this week
  setTimeout(() => {
    try {
      // Never over a match: the week stays unseen, for the next launch.
      if (surfaceBusy()) { console.log('[weekly] skipped, a match is in progress or the window is sealed'); return; }
      const preview = buildWeeklyReport();
      if (!preview.hasData) {
        console.log('[weekly] skipped, nothing to report yet:', preview.reason);
        return;
      }
      weeklyWindow.open();
      console.log('[weekly] report shown for', preview.weekOf);
    } catch (e) {
      console.error('[weekly] report failed:', e.message);
    }
  }, 4000);
}

/*
 * CLOSING QUITS (8.4.1). The window's X, Alt+F4 and the taskbar's Close used to
 * hide Occlara in the tray, so the review that had just opened kept being
 * checked against Riot's record; the player asked for closing to close it. So
 * a close (main-window.js onCloseAsk, handed over on the turn after its close
 * event, since a quit inside that event is one Electron cancels) quits by the
 * tray's own path, cleanupAndQuit, and asks first only when that would lose
 * something, each question once, a native dialog whose default and whose
 * Escape keep Occlara as it is (shared/quit-ask.js says what each one says and
 * why it is true):
 *
 *   a match being recorded right now (the seal's live test, and in League only
 *     while the game is recorded: one sealed because the player is not found
 *     in it loses nothing, matchAtStake)
 *   a review still being built (shared/review-work.js leftOf)
 *   a League game's death clips still being cut, the seconds after its review
 *     opens (clipLolDeaths, lolClipping)
 *
 * Kept open, nothing changes. The tray's Quit and Settings' quit as they
 * always did, with no question, and so do an update's Restart to update and Windows
 * ending its session, which close the window as the app goes (before-quit,
 * 'session-end') and never come here. A second close while a question is up
 * asks nothing more. Ctrl+Shift+M still hides the window to the corner mark.
 */
let closeAsking = false;
async function quitFromClose() {
  if (closeAsking || appQuitting) return;
  closeAsking = true;
  try {
    for (const ask of [matchAtStake, importAtStake, reviewAtStake, lolClipsAtStake]) {
      const q = ask();
      if (!q) continue;
      const answer = await askBeforeQuit(q);
      if (answer !== q.quit) {
        console.log(`[main] closing: kept open, the ${q.kind} question answered ${q.buttons[answer] || answer}`);
        return;
      }
    }
    console.log('[main] closing: quitting');
    cleanupAndQuit();
  } catch (e) {
    // A question that could not be asked is not a yes.
    console.warn('[main] closing: the question could not be asked, kept open:', e.message);
  } finally {
    closeAsking = false;
  }
}

/** Whether what is recorded of the match in progress would be clipped: recording on, and on disk. */
function recordingOnDisk() {
  try { return clips.cutsClips(store) && recorder.stats().pages > 0; } catch { return false; }
}

/** The question a recording still being imported asks (8.12), or null. */
function importAtStake() {
  return importerOne && importerOne.running() ? quitAsk.importQuestion() : null;
}

/** The question a match being recorded asks, or null. */
function matchAtStake() {
  if (!state.isCoaching || !matchInProgress()) return null;
  const lol = engine instanceof LolRecorder;
  // A League game is at stake only while it is recorded: one sealed because
  // the player is not found in it (lol-recorder.js present) records nothing,
  // so quitting loses nothing, and "A game is being recorded" would be false.
  if (lol && !engine.live) return null;
  return quitAsk.matchQuestion({
    game: lol ? 'lol' : 'valorant',
    // The rounds a stop files (coaching-engine.js matchSnapshot, the ledger's
    // list()), never size(): that counts a round only begun, filed off a
    // banner or the loading screen, and the question then said a round was
    // kept in Matches when the stop kept nothing.
    rounds: !lol && engine && engine.ledger && typeof engine.ledger.list === 'function' ? engine.ledger.list().length : 0,
    connected: !!connectedRiotId(),
    clips: recordingOnDisk(),
  });
}

/** The question the newest review still being built asks, or null. */
function reviewAtStake() {
  const now = Date.now();
  let newest = null;
  let left = null;
  for (const job of reviewJobs.values()) {
    const l = reviewWork.leftOf(job, now, riotIdSet(), aiLogStore.HOLD_MAX_MS);
    if (l && (!newest || job.snap.endedAt > newest.snap.endedAt)) { newest = job; left = l; }
  }
  if (!newest) return null;
  return quitAsk.reviewQuestion({
    left,
    riotIdSet: riotIdSet(),
    connected: !!connectedRiotId(),
    clips: clips.cutsClips(store) && ((newest.clipsCut && newest.clipsCut.size > 0) || recordingOnDisk()),
  });
}

/** The question a League game's death clips still being cut ask, or null. */
function lolClipsAtStake() {
  return quitAsk.clipsQuestion({ cutting: lolClipping });
}

/**
 * One question over the window, the answer's index. The window comes up for
 * it first: closed from the taskbar while minimised, a dialog it owns would
 * stay minimised with it.
 */
async function askBeforeQuit(q) {
  const w = mainWindow.get();
  if (w) {
    if (w.isMinimized()) w.restore();
    if (!w.isVisible()) w.show();
  }
  const opts = {
    type: 'question', title: 'Occlara', message: q.message, detail: q.detail,
    buttons: q.buttons, defaultId: 0, cancelId: 0, noLink: true,
  };
  const r = w ? await dialog.showMessageBox(w, opts) : await dialog.showMessageBox(opts);
  return r && Number.isInteger(r.response) ? r.response : 0;
}

function cleanupAndQuit() {
  try {

    if (engine) { engine.stop(); engine = null; }
    if (ratingStream) ratingStream.stop().catch(() => {});
    // Written for good, or gone with no frame in it, as a Stop does (endAiLog).
    endAiLog();
    // Quitting: no review job outlives the process, so neither does the
    // recording of the screen (and a quit that never gets here is swept at the
    // next launch). The session's counts are kept, not posted into the exit
    // (`exiting`), and the next launch sends them.
    recorder.shutdown({ exiting: true });
    capture.disposeWorker();
    hotkeys.unregister();
    globalShortcut.unregisterAll();
    tray.destroy();
  } catch (err) {
    console.error('[cleanup]', err.message);
  }
  app.quit();
}

// ── App lifecycle ────────────────────────────────────────────────────────────
app.setAppUserModelId('com.ghostcoach.app2');

// Single instance, focus existing rather than launching a second copy.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    // The sign in's fallback link, occlara://auth (8.7): taken only while a
    // browser sign in waits, with its own state (account-service.js).
    const link = account.deepLinkIn(argv);
    if (link && !account.handleDeepLink(link)) console.log('[account] a sign in link arrived with no sign in waiting for it');
    // Opened again from the Start menu or a shortcut: the window comes back
    // from wherever it went, hidden by Ctrl+Shift+M or the tray's Hide, or
    // minimised (its X quits since 8.4.1).
    if (surfacesUp) { mainWindow.reveal(); return; }
    const win = registry.get('activation') || registry.get('onboarding');
    if (win) {
      if (win.isMinimized()) win.restore();
      if (!win.isVisible()) win.show();
      win.focus();
    }
  });

  app.whenReady().then(() => {
    // THE INSTALLED APP'S MENU IS ZOOM'S THREE KEYS ALONE (9.2.3,
    // web-guard.js zoomMenu, ui-rules-ipc.md "Locks on the app itself"), set
    // before any window is made. With none set, Electron gives every window
    // its default File, Edit, View and Window menu, and its shortcuts work in
    // a frameless window too, for any key a page leaves alone: Ctrl+W closed
    // the window, which quits, Ctrl+R reloaded the bar, Ctrl+Shift+I opened
    // DevTools, Ctrl+M minimised, F11 went full screen with only F11 back, and
    // a crouch (Ctrl) held as a Trainer run ended made W a Ctrl+W. Zoom stays:
    // a page's zoom is saved and applied for good, so its way back must be.
    // Text fields keep Ctrl+C, V, X, A and Z: on Windows Chromium does them in
    // the page, which hears a key before any menu shortcut (the default menu
    // never even registered C, V and X). A run from the repo keeps the default
    // menu, for npm run dev's Ctrl+Shift+I.
    if (app.isPackaged) Menu.setApplicationMenu(Menu.buildFromTemplate(webGuard.zoomMenu()));
    logger.init(app);
    console.log('[main] Ready. Debug log:', logger.getLogPath());
    // Only the permissions our pages use, only for our own files (web-guard.js
    // holdPermissions): Electron's default grants every kind to every page.
    webGuard.holdPermissions(session.defaultSession, { log: (m) => console.log(m) });
    // A GAME OCCLARA NO LONGER COACHES, put away before any page can ask for
    // it (retired-games.js): a stored choice of Marvel Rivals becomes
    // Valorant, its config keys go, and its saved reviews are deleted with
    // their folders and rows, none of which can be opened any more. After the
    // first launch there is nothing left to do, and nothing is said.
    retiredGames.putAway({ store, reviewStore });
    // THE YEAR RECORD'S ONE TIME FILL (docs/claude/wrapped.md): every review on
    // disk the first time this version runs, so the year under way is not
    // empty; then the ranks the history has learned since, on rows without one.
    try {
      const n = yearRecord.backfill(reviewStore, (e) => ({ rank: rankPointFor(e.review && e.review.matchId) }));
      if (n) console.log(`[wrapped] the year record was filled from ${n} saved reviews`);
      yearRecord.fillRanks(rankPointFor);
    } catch (e) { console.warn('[wrapped] the year record:', e.message); }
    // A game that is coming soon (League for now) cannot stay chosen: an
    // install that had it picked goes back to Valorant. Its reviews are kept.
    if (gameRegistry.isComingSoon(store.get('game'))) store.set('game', gameRegistry.DEFAULT_GAME);
    // Whatever recording a run before this one left (a crash, a kill) is a
    // picture of somebody's screen that no review is waiting for any more.
    try { recorder.sweep(); } catch (e) { console.warn('[recorder] sweep failed:', e.message); }
    // A match kept whole whose join a quit cut short (kept-recordings.js): its
    // pages wait outside recording/, and are joined now, never mid match and
    // never under the disk guard, which the join asks again (joinOne).
    keptRecordings.joinAll(keptRoot(), { busy: () => matchInProgress(), free: () => recorder.free(), seekable: keptSeekable(), log: (...a) => console.log(...a) });
    // And the AI log kept to its five sessions (pruneAiLogIdle), a little after
    // launch, out of its way: a run that only imported never pruned it.
    setTimeout(() => pruneAiLogIdle('at launch'), AI_LOG_LAUNCH_PRUNE_MS);
    // The recorder's counts a quit left unsent, once, with the key kept from
    // the last run (launchMainApp sends it instead once a key is activated).
    sendPendingReport();
    // THE PRIMARY DISPLAY, FOLLOWED. A recording is of the display that was
    // primary when it opened and the GDI helper reads whichever is primary
    // now, so when another display becomes the primary one (the game moved to
    // it, a laptop docked) the recording starts again on it
    // (recorder.js displaysChanged), and the read never serves the old one.
    const followPrimary = () => {
      try { recorder.displaysChanged(screen.getPrimaryDisplay().id); } catch (e) { console.warn('[recorder] display change:', e.message); }
    };
    for (const ev of ['display-added', 'display-removed', 'display-metrics-changed']) screen.on(ev, followPrimary);
    // The clips a review's page plays (8.3): served from the reviews' own
    // folders and nowhere else (clip-scheme.js, review-store.js clipFile).
    try {
      protocol.handle(clipScheme.SCHEME, clipScheme.createHandler({ fileOf: (id, name) => reviewStore.clipFile(id, name),
        // A duo partner's clip, from the duo cache (docs/claude/duos.md).
        duoFileOf: (ref, name) => duosIpc.cacheFile(ref, name),
        // A coach's copy of a player's clip, from the coach cache (docs/claude/coaching.md).
        coachFileOf: (link, rid, name) => coachingIpc.cacheFile(link, rid, name) }));
    } catch (e) { console.warn('[clips] the clip scheme could not be handled:', e.message); }
    // And the cap on them, once at launch too: a run that quit between keeping
    // a clip and applying the cap left the clips past it. Twelve seconds after
    // the app is ready (9.2.3, CLIP_CAP_LAUNCH_MS), a fixed time tied to no
    // window, so on a usual start after the splash: its scan reads every
    // review's folder twice, about 0.5 s of main on 300 reviews of six clips,
    // and ran before the splash. Skipped, not put off, if a match is in
    // progress then: the next clip kept applies the cap. The pages painted by
    // then are told when it took any (clipsCleared).
    setTimeout(() => { if (!matchInProgress()) applyClipCap(true); }, CLIP_CAP_LAUNCH_MS);

    registerIpc({ controller, license, account: accountIpc, profile: profileIpc, community: communityIpc, changelog: changelogIpc, feedback: feedbackIpc, practice: practiceIpc, trainer: trainerIpc, wrapped: wrappedIpc, social: socialIpc, duos: duosIpc, coaching: coachingIpc });
    changelogIpc.start();
    // The public profile's snapshot: at launch (at most once every 3 hours), and
    // after a review is saved, never mid match (social-service.js sync).
    socialIpc.start();
    // Duos: after a match, its report, then the sheet and the clips one at a
    // time; nothing while a match is live (duos-service.js tick).
    duosIpc.start();
    // Coaching: after a match, the summaries, the clips and the progress the
    // player shares with their coach; nothing while a match is live
    // (coaching-service.js tick).
    coachingIpc.start();
    // occlara:// for the sign in's fallback link (8.7), on an installed build
    // only: a dev run would point Windows at electron.exe.
    if (app.isPackaged) {
      try { app.setAsDefaultProtocolClient('occlara'); } catch (e) { console.warn('[account] protocol:', e.message); }
    }

    // Dev-only self-test (never runs in normal use): bypasses the license server
    // and exercises launch → IPC round-trip, writing results to debug.log.
    // Never in an installed build (8.11): it skips the licence, so only a
    // run from the repo may use it.
    if (!app.isPackaged && process.env.OCCLARA_DEV_AUTOLAUNCH === '1') {
      setTimeout(() => {
        console.log('[dev] auto-launch (license bypassed) for self-test');
        launchMainApp();
        controller.start();
        if (process.env.OCCLARA_DEV_OPEN_SETTINGS === '1') openPage('settings');
        if (process.env.OCCLARA_DEV_OPEN_WEEKLY === '1') {
          console.log('[dev] weekly report:', JSON.stringify(buildWeeklyReport()).slice(0, 600));
          weeklyWindow.open();
        }
        if (process.env.OCCLARA_DEV_OPEN_AILOG === '1') aiLogWindow.open();
        if (process.env.OCCLARA_DEV_MINIMIZE === '1') setTimeout(() => controller.toggleMinimizePanel(), 1200);
        if (process.env.OCCLARA_DEV_NOQUIT !== '1') {
          setTimeout(() => { console.log('[dev] self-test: forcing quit'); cleanupAndQuit(); }, 4000);
        }
      }, 800);
      return;
    }

    // Dev-only: drive the REAL license path (service → live server → persist →
    // launch) with a key from the env. Lets us verify activation from the CLI.
    if (!app.isPackaged && process.env.OCCLARA_DEV_ACTIVATE_KEY) {
      if (!licenseService.isLocallyValid()) activationWindow.create();
      license.activate(process.env.OCCLARA_DEV_ACTIVATE_KEY).then((r) => {
        console.log('[dev] activate result:', JSON.stringify(r));
        if (!r.valid && process.env.OCCLARA_DEV_NOQUIT !== '1') {
          setTimeout(() => { console.log('[dev] quitting after failed activation'); cleanupAndQuit(); }, 1500);
        }
      });
      return;
    }

    // Trust-cache, re-activate in background: if a locally-valid license is
    // cached, launch instantly and silently re-check; only sign out on an
    // explicit valid:false. Otherwise the activation window, and a stored
    // key that ended asked about once beside it (launchWithLicence). Signed
    // in through the browser (8.7), the app opens on the session alone.
    launchWithAccount();
  });

  app.on('window-all-closed', () => {
    // Tray keeps the app alive; quit only via explicit action.
  });

  app.on('will-quit', () => {
    hotkeys.unregister();
    globalShortcut.unregisterAll();
  });
}

// ── Crash safety ─────────────────────────────────────────────────────────────
process.on('uncaughtException', (err) => {
  console.error('[crash] uncaughtException:', err.stack || err.message);
});
process.on('unhandledRejection', (reason) => {
  console.error('[crash] unhandledRejection:', reason);
});
