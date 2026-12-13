'use strict';

const { contextBridge, ipcRenderer } = require('electron');
const C = require('../shared/channels');
const I18N = require('../shared/i18n');
const GAMES = require('../shared/games');
const flagKey = require('../shared/flag-key');
const { DISCORD_URL } = require('../shared/config');
const { pageMotion } = require('./page-motion');

/**
 * Settings bridge, read/write config + license info, plus live state.
 */
function subscribe(channel, cb) {
  const handler = (_e, data) => cb(data);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('occlara', {
  // Moving between pages (shared/embed.js).
  ...pageMotion(ipcRenderer),
  // i18n: the catalogue is required here (preloads have Node) and handed to the
  // renderer as a plain translator, so no surface needs Node access to be
  // translated. Read at call time, so a language change repaints correctly.
  // The registry is required here (preloads have Node) and handed over as
  // plain data, so no surface needs Node access to draw the picker.
  //
  // `coaching` is canCoach(), not the registry's bare `coaching` key. Only
  // Valorant carries that key; League declares a feature map instead, so the
  // bare key read false for it and Settings told its players that coaching
  // for their game was not built, while Start ran their recorder and graded
  // reviews landed in Matches. canCoach() is the same question Start asks
  // before it refuses a game.
  games: {
    list: (includeUnavailable) => GAMES.list(includeUnavailable)
      .map((g) => ({ id: g.id, label: g.label, coaching: GAMES.canCoach(g.id), preview: !!g.preview, comingSoon: !!g.comingSoon })),
  },

  i18n: {
    languages: () => I18N.LANGUAGES,
    t: (code, key) => I18N.t(code, key),
    hasUi: (code) => I18N.hasUi(code),
  },

  getConfig:    () => ipcRenderer.invoke(C.CONFIG_GET),
  setConfig:    (partial) => ipcRenderer.invoke(C.CONFIG_SET, partial),
  // The key that flags a death (8.13, shared/flag-key.js).
  flagKey: {
    fromEvent: (e) => flagKey.fromEvent(e),
    label: (accel) => flagKey.label(accel),
    test: (accel) => ipcRenderer.invoke(C.FLAG_KEY_TEST, accel),
  },
  getLicense:  () => ipcRenderer.invoke(C.LICENSE_GET),
  getState:     () => ipcRenderer.invoke(C.STATE_GET),
  testTracker:  () => ipcRenderer.invoke(C.STATS_TEST),
  getVersion:   () => ipcRenderer.invoke(C.APP_VERSION),
  checkUpdate:  () => ipcRenderer.invoke(C.APP_UPDATE_CHECK),
  openPurchase: () => ipcRenderer.send(C.OPEN_PURCHASE),
  openAiLog:    () => ipcRenderer.send(C.OPEN_AILOG),
  logout:       () => ipcRenderer.send(C.LICENSE_LOGOUT),
  quit:         () => ipcRenderer.send(C.APP_QUIT),
  // The grading Connect starts, followed under the Connect status, and the
  // library it fills.
  getBackfill:  () => ipcRenderer.invoke(C.BACKFILL_STATUS),
  onBackfill:   (cb) => subscribe(C.PUSH_BACKFILL, cb),
  openMatches:  () => ipcRenderer.send(C.OPEN_HISTORY),
  // The clips kept beside the reviews (8.3): what they take against the cap,
  // Clear clips, and a review saved meanwhile (its clips just kept, the cap
  // just applied), after which the line is read again.
  getClipsUsage: () => ipcRenderer.invoke(C.CLIPS_USAGE),
  clearClips:    () => ipcRenderer.invoke(C.CLIPS_CLEAR),
  // Keep full match recordings' Open folder: main's own folder in Explorer.
  openKeptRecordings: () => ipcRenderer.invoke(C.KEPT_RECORDINGS_OPEN),
  // Whether Occlara Duos is open (duos.md), as the account menu's row asks it,
  // for what the recording lines say of where a duo's clips go; null mid match.
  duosLive:      () => ipcRenderer.invoke(C.DUOS_STATE, { only: 'live' }),
  // Whether Occlara Coaching is open (coaching.md), the same way, for what the
  // recording lines say of where clips shared with a coach go; null mid match.
  coachingLive:  () => ipcRenderer.invoke(C.COACHING_STATE, { only: 'live' }),
  // The row a page opened Settings at (9.1, Clips' Storage card), once: 'clips' | null.
  settingsAt:    () => ipcRenderer.invoke(C.SETTINGS_AT),
  // What Occlara keeps on this PC and the room left (9.1, STORAGE_GET).
  getStorage:    () => ipcRenderer.invoke(C.STORAGE_GET),
  onReviews:     (cb) => subscribe(C.PUSH_REVIEWS, cb),
  onState:  (cb) => subscribe(C.PUSH_STATE, cb),
  onStatus: (cb) => subscribe(C.PUSH_STATUS, cb),

  // The Account section (8.7): email, tier, games left and the account key,
  // all as main hands them (account-service.js view, usage.js strings), the
  // key copied by main, Sign out, and Manage plan and Upgrade on occlara.app.
  getAccount:   () => ipcRenderer.invoke(C.ACCOUNT_GET),
  onAccount:    (cb) => subscribe(C.ACCOUNT_CHANGED, cb),
  copyAccountKey: () => ipcRenderer.invoke(C.ACCOUNT_COPY_KEY),
  // The live rating's stream widget: its address to the clipboard, main's to copy.
  copyRatingWidget: (size) => ipcRenderer.invoke(C.STREAM_WIDGET_COPY, size === 'compact' ? 'compact' : 'standard'),
  signOut:      () => ipcRenderer.invoke(C.ACCOUNT_SIGNOUT),
  // A player on a key alone can sign in from here too (the view's via 'key').
  signIn:       () => ipcRenderer.invoke(C.ACCOUNT_SIGNIN),
  cancelSignIn: () => ipcRenderer.send(C.ACCOUNT_SIGNIN_CANCEL),
  openAccount:  () => ipcRenderer.send(C.OPEN_ACCOUNT),
  openUpgrade:  () => ipcRenderer.send(C.OPEN_UPGRADE),
  openInvite:   () => ipcRenderer.send(C.SHELL_NAV, 'invite'),
  // The Community and What's new rows: the Discord invite by main (exactly
  // DISCORD_URL, never mid match), and the What's new page.
  openDiscord:  () => ipcRenderer.invoke(C.DISCORD_OPEN, DISCORD_URL),
  openWhatsNew: () => ipcRenderer.send(C.SHELL_NAV, 'whatsnew'),
  // Report a problem, from the colophon's "Found a bug" line (feedback.md).
  openFeedback: () => ipcRenderer.send(C.SHELL_NAV, 'feedback'),
});
