'use strict';

const { contextBridge, ipcRenderer } = require('electron');
const C = require('../shared/channels');
const I18N = require('../shared/i18n');
const RankTiers = require('../shared/rank-tiers');
const { iconOf } = require('../shared/agent-icons');
const { pageMotion, subnav } = require('./page-motion');

/**
 * Stats dashboard bridge: read the assembled dashboard, refresh tracker
 * matches (rate limited), and hand a session's context to Ask Coach. Ask Coach
 * itself is a page in the sidebar, so the header has no button for it.
 */
contextBridge.exposeInMainWorld('occlara', {
  // Moving between pages (shared/embed.js).
  ...pageMotion(ipcRenderer),
  // The sub switch at the page's head (Orbit, shared/subnav.js).
  subnav,
  // i18n: the catalogue is required here (preloads have Node) and handed to the
  // renderer as a plain translator, so no surface needs Node access to be
  // translated. Read at call time, so a language change repaints correctly.
  i18n: {
    languages: () => I18N.LANGUAGES,
    t: (code, key) => I18N.t(code, key),
    hasUi: (code) => I18N.hasUi(code),
  },

  // The Riot ID the page opens for, so the first change of it heard is a change (onState).
  getState:        () => ipcRenderer.invoke(C.STATE_GET),
  getDashboard:    (mode, force) => ipcRenderer.invoke(C.STATS_DASHBOARD, mode, force),
  refreshMatches:  (mode) => ipcRenderer.invoke(C.STATS_REFRESH, mode),
  matchesFor:      (mode) => ipcRenderer.invoke(C.STATS_MATCHES, mode),
  rankHistory:     (force) => ipcRenderer.invoke(C.STATS_RANK_HISTORY, force),
  // 9.1, the owner's item 10: the tier's own bundled icon (sync:rankicons),
  // or null for a name the ladder does not know; and the way to the next tier
  // from a rank history point (rank-tiers.js), the RR as the game shows it.
  rankIcon:        (tier) => { const f = RankTiers.iconFile(tier); return f ? `../../../assets/${f}` : null; },
  // An agent's bundled icon (npm run sync:agenticons), as the shell's: Top
  // agents draws at once and offline, never from valorant-api.com, and a name
  // the game data does not know is null (the page's letter badge).
  agentArt:        (name) => { const r = iconOf('valorant', name); return r ? `../../../assets/${r}` : null; },
  rankProgress:    (tier, elo) => {
    // An elo of 0 is a rank only at Iron 1, 0 RR (9.1); an unrated point carries 0 too.
    const place = RankTiers.placeOf(tier);
    if (place === null || typeof elo !== 'number' || !Number.isFinite(elo) || elo < 0 || (elo === 0 && place !== 0)) return null;
    // Below Immortal the RR is the elo's last two digits, as Home reads it (home-model.js inTier).
    const capped = RankTiers.capped(tier);
    const rr = capped ? Math.round(elo) % 100 : RankTiers.rrOf(tier, elo);
    return rr === null ? null : { rr, next: RankTiers.nextOf(tier), capped };
  },
  // What the page was opened to show, taken once: 'journey' from Home's Rank
  // journey, else null (8.4.1).
  openedFor:       () => ipcRenderer.invoke(C.STATS_OPENED_FOR),
  openWeekly:      () => ipcRenderer.send(C.OPEN_WEEKLY),
  // Another page of the window (8.7): Settings, from the line that asks for a
  // Riot ID, as Home's go does.
  go:              (page) => ipcRenderer.send(C.SHELL_NAV, page),
  openAiLog:       (sessionId) => ipcRenderer.send(C.OPEN_AILOG, sessionId || null),
  askAboutSession: (seed) => ipcRenderer.send(C.OPEN_CHAT_SEEDED, seed),
  openReview:      (id) => ipcRenderer.send(C.REVIEW_OPEN, id),
  // Pushed app state; the stats window watches it to follow a Riot ID switch.
  onState: (cb) => {
    const h = (_e, s) => cb(s);
    ipcRenderer.on(C.PUSH_STATE, h);
    return () => ipcRenderer.removeListener(C.PUSH_STATE, h);
  },
  // The selected game changed. Edge triggered, so the dashboard reloads exactly
  // once rather than diffing gameId out of every PUSH_STATE, which it did not
  // do, which is why it kept showing Valorant rank and agents under League.
  onGame: (cb) => {
    const h = (_e, g) => cb(g);
    ipcRenderer.on(C.PUSH_GAME, h);
    return () => ipcRenderer.removeListener(C.PUSH_GAME, h);
  },
  // A review was saved or improved: the first version when a match ends, then
  // Riot's record a few minutes later. The same push the match library repaints
  // on. Without it Graded matches only ever showed what was saved before the
  // window opened, however long it stayed open.
  onReviews: (cb) => {
    const h = (_e, r) => cb(r);
    ipcRenderer.on(C.PUSH_REVIEWS, h);
    return () => ipcRenderer.removeListener(C.PUSH_REVIEWS, h);
  },
});
