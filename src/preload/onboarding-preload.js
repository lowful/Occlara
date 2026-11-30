'use strict';

const { contextBridge, ipcRenderer } = require('electron');
const C = require('../shared/channels');
const I18N = require('../shared/i18n');
const flagKey = require('../shared/flag-key');

/**
 * Onboarding bridge: dismiss the welcome tour for good, save its choices
 * (Riot ID, advanced coaching, how Occlara watches) straight to config, answer
 * the live rating's one question, check what this PC can record with, and
 * Connect a Riot ID, whose recent matches main then grades and pushes as it
 * goes.
 */
function subscribe(channel, cb) {
  if (!C.PUSH_LIST.includes(channel)) return () => {};
  const h = (_e, payload) => cb(payload);
  ipcRenderer.on(channel, h);
  return () => ipcRenderer.removeListener(channel, h);
}

contextBridge.exposeInMainWorld('occlara', {
  // i18n: the catalogue is required here (preloads have Node) and handed to the
  // renderer as a plain translator, so no surface needs Node access to be
  // translated. Read at call time, so a language change repaints correctly.
  i18n: {
    languages: () => I18N.LANGUAGES,
    t: (code, key) => I18N.t(code, key),
    hasUi: (code) => I18N.hasUi(code),
  },

  done: () => ipcRenderer.send(C.ONBOARDING_DONE),
  // The tour writes to the same config the Settings window uses, so the two
  // can never disagree.
  setConfig: (patch) => ipcRenderer.invoke(C.CONFIG_SET, patch),
  getConfig: () => ipcRenderer.invoke(C.CONFIG_GET),
  // The key that flags a death (8.13, shared/flag-key.js).
  flagKey: {
    fromEvent: (e) => flagKey.fromEvent(e),
    label: (accel) => flagKey.label(accel),
    test: (accel) => ipcRenderer.invoke(C.FLAG_KEY_TEST, accel),
  },
  // What this PC has and the recorder's encoder asks (pc-check.js). The page
  // puts the asks to VideoEncoder itself, as the recorder's page does.
  checkPc: () => ipcRenderer.invoke(C.PC_CHECK),
  // The live rating's one question (the owner, 28 Nov 2026): Off or On, a
  // boolean. Main sets the switch and marks the question answered for good
  // (services/live-rating-ask.js), from this window's own main frame.
  answerLiveRating: (on) => ipcRenderer.invoke(C.LIVE_RATING_ANSWER, on === true),
  // Connect tests the Riot ID and starts grading its recent matches; the
  // page then follows the grading as main pushes it.
  testTracker: () => ipcRenderer.invoke(C.STATS_TEST),
  getBackfill: () => ipcRenderer.invoke(C.BACKFILL_STATUS),
  onBackfill:  (cb) => subscribe(C.PUSH_BACKFILL, cb),
});

// Still while a match is recorded (9.1, the owner's item 9): html.rec-still on this document (still.js).
require('./still').stillSync(ipcRenderer);
