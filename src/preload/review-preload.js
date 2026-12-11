'use strict';

const { contextBridge, ipcRenderer } = require('electron');
const C = require('../shared/channels');
const { pageMotion } = require('./page-motion');
const verdict = require('../shared/verdict');
const clips = require('../shared/clips');
const { clutchWonAlive } = require('../shared/insights');
const { aceInFeed } = require('../shared/rating');
const { mapArtOf } = require('../shared/agent-icons');
const { portraitOfIcon } = require('../shared/agent-portraits');

/**
 * Bridge for the post-game review.
 *
 * Read only by design: this surface reports what a finished game contained and
 * has nothing to command. Its writes are window requests rather than changes to
 * anything: a lesson, the library, Ask Coach on this match, and the AI log on
 * this match's frames.
 */
contextBridge.exposeInMainWorld('occlara', {
  // Moving between pages (shared/embed.js).
  ...pageMotion(ipcRenderer),
  // The window can be opened by the push OR by hand later, so it can always ask
  // for the last review rather than depending on having caught the event.
  getReview: () => ipcRenderer.invoke(C.LOL_REVIEW_GET),
  onReview:  (cb) => {
    const h = (_e, r) => cb(r);
    ipcRenderer.on(C.PUSH_LOL_REVIEW, h);
    return () => ipcRenderer.removeListener(C.PUSH_LOL_REVIEW, h);
  },
  // The Valorant review, round by round, arrives on its own channel, carrying
  // its own shape. Both land in the same window, and the renderer branches on
  // review.kind rather than on which listener fired, so opening the window by
  // hand and receiving the push take the same path.
  onValorantReview: (cb) => {
    const h = (_e, r) => cb(r);
    ipcRenderer.on(C.PUSH_VALORANT_REVIEW, h);
    return () => ipcRenderer.removeListener(C.PUSH_VALORANT_REVIEW, h);
  },
  // A review still being built (8.4.1): { id, work }, the step it is on, or
  // work null once it is whole and the page paints it.
  onReviewWork: (cb) => {
    const h = (_e, w) => cb(w);
    ipcRenderer.on(C.PUSH_REVIEW_WORK, h);
    return () => ipcRenderer.removeListener(C.PUSH_REVIEW_WORK, h);
  },
  // The Verdict at the top of a graded review (8.6.0, shared/verdict.js),
  // built here so the page does no counting of its own.
  verdictOf: (r) => verdict.of(r),
  // THE ONE CLUTCH RULE (9.1): the best highlight is ranked by clips.js
  // highlightRank, the order main cut the clips in, and a clutch is named
  // only where insights.js clutchWonAlive says the player lived through it.
  // The page keeps no copy of either rule. ({ kills, clutch, died }) each.
  highlightRank: (r) => clips.highlightRank(r && typeof r === 'object' ? r : null),
  clutchWonAlive: (r) => clutchWonAlive(r && typeof r === 'object' ? r : null),
  // THE ONE ACE RULE (9.1): an ace only where Riot's feed shows five
  // different enemies (rating.js aceInFeed), as the replay and Clips say it.
  aceInFeed: (feed) => aceInFeed(Array.isArray(feed) ? feed : null),
  // The map's bundled splash behind the Verdict (Progress v3), or null: only
  // a map the generated data lists gets one (agent-icons.js mapArtOf).
  mapArt: (name) => {
    const rel = mapArtOf(name);
    return rel ? `../../../assets/${rel}` : null;
  },
  // The agent's full portrait for the hero (Orbit), from the Verdict's head
  // icon path, or null: only an agent the generated data knows gets one
  // (agent-portraits.js). The page falls back to the head icon on an error.
  agentPortrait: (icon) => {
    const rel = portraitOfIcon(icon);
    return rel ? `../../../assets/${rel}` : null;
  },
  // This review against the ones before it (8.7, shared/progress.js): its
  // finished lines and the counts beside them, or null.
  progressOf: (id) => ipcRenderer.invoke(C.PROGRESS_GET, id),
  // Riot's rank record of this match (8.7.9, REVIEW_RIOT): its RR chip and
  // Riot's accolades for "What went well", finished words from main, or null.
  riotOf: (id) => ipcRenderer.invoke(C.REVIEW_RIOT, id),
  // Further explain on one death (8.13): main gathers what is kept of it, asks
  // the coach once and saves the answer on the review.
  explainDeath: (id, n) => ipcRenderer.invoke(C.REVIEW_EXPLAIN, id, n),
  // Try again on a review still missing the coach's read (9.4.1): main asks
  // the coach with what was sent before and repaints the review if it lands.
  retryNarrative: (id) => ipcRenderer.invoke(C.REVIEW_NARRATIVE, id),
  onDeathExplained: (cb) => {
    const h = (_e, a) => cb(a);
    ipcRenderer.on(C.PUSH_DEATH_EXPLAIN, h);
    return () => ipcRenderer.removeListener(C.PUSH_DEATH_EXPLAIN, h);
  },
  // A kept clip's poster made after the review was shown (9.1): { id,
  // posters: [{ url, poster }] }, a JPEG data URL for the clip at that URL.
  onClipPosters: (cb) => {
    const h = (_e, p) => cb(p);
    ipcRenderer.on(C.PUSH_CLIP_POSTERS, h);
    return () => ipcRenderer.removeListener(C.PUSH_CLIP_POSTERS, h);
  },
  // Read only: the reveal's sound asks whether sounds are on and whether a
  // match is being coached, and plays nothing while one is.
  getState: () => ipcRenderer.invoke(C.STATE_GET),
  openLearn: () => ipcRenderer.send(C.OPEN_LEARN),
  // The library, and Ask Coach opened on this match.
  openMatches: () => ipcRenderer.send(C.OPEN_HISTORY),
  askAbout:    (id) => ipcRenderer.send(C.OPEN_CHAT_SEEDED, { reviewId: id }),
  // The eye: the review's id only, and main finds its frames in the AI log.
  // The eye on one death the coach looked at adds when its frame was taken,
  // so the log opens at that moment of the match (8.2).
  openAiLog:   (id, at) => (typeof at === 'number' && Number.isFinite(at)
    ? ipcRenderer.send(C.REVIEW_AILOG, id, at) : ipcRenderer.send(C.REVIEW_AILOG, id)),
  // The locked review's upgrade card (8.7): the account's view for its lines
  // (usage.js capState), and its two ways on, opened by main.
  getAccount:  () => ipcRenderer.invoke(C.ACCOUNT_GET),
  openUpgrade: () => ipcRenderer.send(C.OPEN_UPGRADE),
  openInvite:  () => ipcRenderer.send(C.SHELL_NAV, 'invite'),
  // The grade's empty state offers the Riot ID (Settings), and asks the config
  // whether one is set already, so the button is only drawn without one.
  openSettings: () => ipcRenderer.send(C.SHELL_NAV, 'settings'),
  // The Fix card's Practice this: the Practice page, opened on that mistake.
  openPractice: (key, title) => ipcRenderer.send(C.PRACTICE_OPEN, String(key || ''), typeof title === 'string' ? title : null),
  // A death's Fight it again: the Trainer, opened on that death's replay by
  // the id main put on its row (shared/trainer-replay.js). Main checks it.
  openReplay:   (id) => ipcRenderer.send(C.TRAINER_OPEN, `replay:${String(id || '')}`),
  getConfig:    () => ipcRenderer.invoke(C.CONFIG_GET),
  // DELETE A WHOLE MATCH (9.1, the owner's item 18): after the page's own confirm. { ok, id } | { ok: false, error: 'match' | 'bad' | 'gone' | 'working' }.
  deleteMatch:  (id) => ipcRenderer.invoke(C.MATCH_DELETE, typeof id === 'string' ? id : null),
  close:     () => window.close(),
});
