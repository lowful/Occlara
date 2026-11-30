'use strict';

const { app } = require('electron');

/*
 * ELECTRON-UPDATER IS LOADED WHERE IT IS FIRST USED (9.2.3): its 159 modules
 * took 130 to 240 ms to load, at index.js's own load, before the app was
 * ready and so before the splash; a run from the repo, which never checks,
 * never loads it at all now.
 */
let updaterOne = null;
function autoUpdater() {
  if (!updaterOne) updaterOne = require('electron-updater').autoUpdater;
  return updaterOne;
}

/**
 * Auto-updates. Checks the public releases feed as it starts, a few seconds
 * after the app opens, or once a match in progress then is over (index.js
 * startUpdater, 9.2.3), and every 6 hours
 * after, downloads new versions silently in the background
 * (differential via the blockmap, so updates are small), and installs one
 * only when the player asks for it, or when they quit the app.
 *
 * Only runs in the packaged app; `npm start` dev sessions never check.
 * Every failure path is log-only: an update problem must never affect
 * coaching. electron-updater's flow is the one it always was (autoDownload,
 * autoInstallOnAppQuit, quitAndInstall, the feed's latest.yml): only the
 * question changed.
 *
 * THE UPDATER IN THE BAR (9.1, the owner's item 22). The restart question was
 * a native box that came up whenever the download landed. It is gone: the
 * bar's green control at its top right says it instead (shell.js
 * paintUpdate), a download arrow with the download's progress round it while
 * it downloads, then "Restart to update" once it is ready. Pressing that is
 * the one way this module ever calls quitAndInstall (install()); nothing here
 * restarts the app by itself. Quitting meanwhile installs it, as "Later" did.
 *
 * NEVER WHILE THE PLAYER IS PLAYING. The download lands whenever it lands, a
 * check every six hours, and its question came up over the game mid round, a
 * window nothing may put on the screen while a match is played, and in agent
 * select; "Restart now" then quit the recording, and the review still being
 * checked against Riot's record with it, whose clips are cut from that
 * recording as its look lands. So while `busy()` says a session is running, a
 * stop mid match holds the seal, a review is still being built or an import
 * runs, the control is not shown at all (view() is null) and install() is
 * refused. It is looked at again every second (WATCH_MS) while there is an
 * update to show, and pushed the moment that changes.
 *
 * AND THE SIX HOUR CHECK STARTS NO DOWNLOAD INTO A MATCH BEING RECORDED (9.2.3).
 * electron-updater downloads what a check finds at once (autoDownload): a
 * differential of tens of MB, or the whole installer when that fails, on the
 * player's connection while they play, which Duos and the backfill wait out
 * for the same reason. So the six hour check, which lands whenever it lands
 * in an app left running, waits while `matchNow()` says a match is being
 * played (index.js: a match in either game, or the seal a stop holds,
 * narrower than busy so a session left running all evening still checks
 * between matches) and runs once it is over. matchNow() is asked for that
 * check alone, never for the one init makes as it starts, and it sees only a
 * match being recorded: with no Start pressed, either one's download can run
 * into a match. A download already under way when a match begins carries on,
 * and electron-updater's flow is unchanged.
 *
 * ONCE A PROCESS (9.2.3). A logout tears the app's surfaces down and the next
 * sign in builds them again (index.js createAppSurfaces), and each init added
 * another set of listeners and another six hour check. A later init only
 * takes the new busy, matchNow and push.
 */
// How often a held control checks whether the player has stopped playing.
const WATCH_MS = 1000;
// How often the feed is looked at again after the launch's check.
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;
// The newest version downloaded and ready to install, or null: a session can
// outlast a six hour check, so the control names what a restart installs.
let downloaded = null;
// The download under way: its whole percent, or null when electron-updater
// has said nothing of its progress yet (a differential download may not).
let percent = null;
// Pressed and on its way out: nothing more is offered.
let installing = false;
// Surfaced in Settings next to the version, so the player can see at a glance
// whether they are current instead of guessing whether an update landed.
let status = { state: 'idle', version: null, checkedAt: 0 };
let options = {};
let lastPushed = 'null';
let watch = null;
// The listeners and the timed check are set up once (init).
let inited = false;
// A timed check that came due mid match, waiting for it to end (later).
let owed = null;

function getStatus() {
  return { ...status, percent: status.state === 'downloading' ? percent : null, current: app.getVersion(), packaged: app.isPackaged };
}

/** A version ready or on its way: what the bar shows, which a new check never takes away. */
function holdsBar() {
  return status.state === 'ready' || status.state === 'downloading';
}

/** Whether the player is playing now, by index.js's busy(); a throw is not busy. */
function playing() {
  try { return typeof options.busy === 'function' && !!options.busy(); } catch { return false; }
}

/** Whether a match is being played now, by index.js's matchNow(); a throw, or none handed over, is no match. */
function inMatch() {
  try { return typeof options.matchNow === 'function' && !!options.matchNow(); } catch { return false; }
}

/** A timed check now, or, mid match, once the match is over: one wait at a time. */
function later(check) {
  if (!inMatch()) { check(); return; }
  if (owed) return;
  owed = setInterval(() => {
    if (inMatch()) return;
    clearInterval(owed);
    owed = null;
    check();
  }, options.watchMs || WATCH_MS);
  if (typeof owed.unref === 'function') owed.unref();
}

/**
 * What the bar may show, or null: nothing to show, or the player is playing.
 *   { state: 'downloading', version, percent: 0 to 100 | null }
 *   { state: 'ready', version }
 *   { state: 'installing', version }
 */
function view() {
  if (!app.isPackaged || playing()) return null;
  if (installing && downloaded) return { state: 'installing', version: downloaded.version };
  if (status.state === 'downloading') return { state: 'downloading', version: status.version || null, percent };
  if (downloaded) return { state: 'ready', version: downloaded.version };
  return null;
}

/** The bar told, only when what it may show changed. */
function emit() {
  const v = view();
  const key = JSON.stringify(v);
  if (key !== lastPushed) {
    lastPushed = key;
    try { if (typeof options.push === 'function') options.push(v); } catch (e) { console.error('[updater] push failed:', e.message); }
  }
  // Watched while there is something to show: a match starting hides it, its
  // end shows it again. Nothing to show, nothing watched.
  const something = status.state === 'downloading' || !!downloaded;
  if (something && !watch) {
    watch = setInterval(emit, options.watchMs || WATCH_MS);
    if (typeof watch.unref === 'function') watch.unref();
  } else if (!something && watch) {
    clearInterval(watch);
    watch = null;
  }
}

/**
 * The bar's "Restart to update", pressed. Installs only what is downloaded,
 * only while the player is not playing, once.
 * @returns {{ ok: true } | { ok: false, error: 'dev' | 'match' | 'not-ready' | 'installing' }}
 */
function install() {
  if (!app.isPackaged) return { ok: false, error: 'dev' };
  if (installing) return { ok: false, error: 'installing' };
  if (playing()) { emit(); return { ok: false, error: 'match' }; }
  if (!downloaded || status.state === 'downloading') return { ok: false, error: 'not-ready' };
  installing = true;
  emit();
  console.log('[updater] restart to update pressed:', downloaded.version);
  setImmediate(() => {
    try { autoUpdater().quitAndInstall(); } catch (e) {
      installing = false;
      console.error('[updater] install failed:', e.message);
      emit();
    }
  });
  return { ok: true };
}

/**
 * THE START IS ARMED (9.2.3, index.js startUpdater): a few seconds off, or past
 * the match in progress then. Until it checks, the status is what the app's
 * opening left it at when it checked at once: checking, or the dev build in a
 * run from the repo. Left 'idle', Settings opened in those seconds said
 * nothing beside its version, and, asking again only while it is checking or
 * downloading, went on saying nothing until it was left and opened again.
 * Nothing is loaded and nothing is checked here.
 */
function arm() {
  if (status.state !== 'idle') return;
  status = app.isPackaged ? { ...status, state: 'checking' } : { state: 'dev', version: null, checkedAt: Date.now() };
}

function init(opts) {
  options = opts || {};
  if (!app.isPackaged) {
    status = { state: 'dev', version: null, checkedAt: Date.now() };
    return;
  }
  // A sign in after a logout: the new busy, matchNow and push are taken above,
  // and the listeners and the timed check already set up stay the only ones.
  if (inited) return;
  inited = true;

  const au = autoUpdater();
  au.autoDownload = true;
  au.autoInstallOnAppQuit = true;   // quitting the app installs one that is ready
  au.logger = console;

  au.on('checking-for-update', () => {
    // A check while one is ready, or downloading, leaves the bar as it is:
    // 'checking' is no state the bar draws, so a check mid download (the six
    // hour timer, Settings' Check for updates) took the ring away.
    if (!holdsBar()) status = { ...status, state: 'checking' };
  });

  au.on('update-not-available', () => {
    status = downloaded ? { state: 'ready', version: downloaded.version, checkedAt: Date.now() }
      : { state: 'current', version: null, checkedAt: Date.now() };
    emit();
  });

  au.on('update-available', (info) => {
    const version = info && info.version;
    // The six hour check finding the version already downloaded: it is ready
    // still, and the bar does not go back to downloading for it.
    if (downloaded && version === downloaded.version) {
      status = { state: 'ready', version, checkedAt: Date.now() };
      emit();
      return;
    }
    // A check mid download finding the version already on its way: the
    // download carries on, and so does its percent (not the unsure quarter
    // again until the next progress event).
    if (status.state === 'downloading' && version && version === status.version) {
      status = { ...status, checkedAt: Date.now() };
      emit();
      return;
    }
    // A newer one supersedes what was downloaded: it is the one a restart
    // installs once it lands.
    downloaded = null;
    percent = null;
    status = { state: 'downloading', version, checkedAt: Date.now() };
    console.log('[updater] update available:', version, '(downloading in background)');
    emit();
  });

  au.on('download-progress', (p) => {
    const n = p && Number.isFinite(p.percent) ? Math.max(0, Math.min(100, Math.floor(p.percent))) : null;
    if (n === null || n === percent) return;
    percent = n;
    if (status.state !== 'downloading') status = { ...status, state: 'downloading' };
    emit();
  });

  au.on('update-downloaded', (info) => {
    downloaded = info && info.version ? { version: info.version } : downloaded || { version: null };
    percent = null;
    status = { state: 'ready', version: downloaded.version, checkedAt: Date.now() };
    console.log('[updater] update downloaded:', info && info.version);
    emit();
  });

  au.on('error', (err) => {
    // Offline, feed unreachable, rate limited: all fine, try again later. One
    // already downloaded is still ready; a download that failed shows nothing.
    percent = null;
    status = downloaded ? { state: 'ready', version: downloaded.version, checkedAt: Date.now() }
      : { ...status, state: 'offline', checkedAt: Date.now() };
    console.log('[updater] check failed (will retry):', err == null ? 'unknown' : err.message);
    emit();
  });

  const check = () => au.checkForUpdates().catch(() => {});
  check();                                     // as it starts, a few seconds after the app opens, never over a match
  // And every 6 hours, never into a match being recorded: one due mid match waits for its end (later).
  const every = setInterval(() => later(check), CHECK_EVERY_MS);
  if (typeof every.unref === 'function') every.unref();
}

/** Settings "check now": forces a fresh look at the feed. */
function checkNow() {
  if (!app.isPackaged) return Promise.resolve(getStatus());
  if (!holdsBar()) status = { ...status, state: 'checking' };
  return autoUpdater().checkForUpdates().catch(() => {}).then(() => getStatus());
}

module.exports = { arm, init, getStatus, checkNow, view, install };
