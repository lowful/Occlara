'use strict';

/**
 * THE NARRATIVE OWED (9.4.1, the 7 Dec 2026 report). A review whose written
 * read (the summary, the focus, each round's why) the coach could not write
 * as the match ended kept "The coach could not be reached" for good: the
 * engine's ask and Riot's late one were each made once, and a 503, a timeout
 * or an empty reply threw away the body that had been sent. Now the review
 * asks again with the same body, so the same Riot matchId, which the server
 * takes as the late review of the same match (coach.js /match-review,
 * `reviewed.late`), never a second game.
 *
 * This file is the rules alone: what kind of failure an answer is, how long
 * each wait is, and what the review page is told. index.js asks once more a
 * minute after a screen narrative failed (onValorantMatchReview), and marks
 * a review still without one at its job's end (markOwed); the asks after that
 * are services/narrative-retry.js's. Plain data, no Electron, nothing from
 * server/ (check:clientboot): test:narrativeowed holds the constants that
 * mirror the server's to them.
 */

// The screen narrative's one ask again inside its job, after its first failed.
const SCREEN_RETRY_MS = 60 * 1000;
// A review marked owed is asked once by itself this long after its job ended.
const SOON_MS = 60 * 1000;
// Between two automatic asks of one review, and after a credits answer.
const OWED_GAP_MS = 10 * 60 * 1000;
const OWED_CREDITS_GAP_MS = 30 * 60 * 1000;
// Answered failures (unavailable, timeout, empty) an owed review is asked
// through, automatic and the player's Try again together. Each one is a slot
// of the newest game's review budget on the server (usage.js withinBudget),
// so the count stays small.
const OWED_MAX_TRIES = 4;
// A late ask (Riot's matchId) only while the server can still hold the
// match's name set for its name gate (riot-rounds.js NAME_SET_MS): past it a
// cached match-rounds answer (matchRoundsCache) can refresh nothing, and the
// review would be written with no names to keep out.
const OWED_LATE_MS = 24 * 60 * 60 * 1000;
// A screen-only ask (no matchId) only within the server's review window
// (usage.js LIMITS.REVIEW_WINDOW_MS), and only in the session it was owed in
// with no match begun since (narrative-retry.js).
const OWED_SCREEN_MS = 6 * 60 * 60 * 1000;
// The launch's sweep of owed reviews, out of the launch's way.
const OWED_LAUNCH_MS = 45 * 1000;
// A name set refresh waits this long after any other HenrikDev request of the
// app, Ask Coach's fill gap (ask-coach.js FILL_GAP_MS).
const NAMES_GAP_MS = 3000;

/*
 * THE KINDS OF FAILURE. Counted: the model was asked and wrote nothing (a
 * 5xx, the client's 60 s abort, a 200 with no summary). Put off and never
 * counted: the server or the network said not now (credits gone, a rate
 * limit, the auth, no connection). The window: the server's review gate
 * found no game to let it through on (402 cap). Final: any other refusal.
 */
const COUNTED = new Set(['unavailable', 'timeout', 'empty']);
const PUT_OFF = new Set(['credits', 'busy', 'auth', 'network']);
// The kinds the screen narrative is asked again for inside its job.
const SCREEN_RETRY = new Set(['unavailable', 'timeout', 'network', 'empty']);
// Every kind a review can be owed for: all but the window and a refusal.
const OWEABLE = new Set([...COUNTED, ...PUT_OFF]);
// A mark's states. Terminal ones are never asked again.
const TERMINAL = new Set(['gaveUp', 'expired']);

/**
 * What kind of failure one /match-review answer is, or null for none (a
 * summary written, or a match too short to narrate, thin, which is final).
 * `err` is what api.post threw: its AbortError is the 60 s limit, anything
 * else no connection.
 */
function failureOf(res, err) {
  if (err) return err && err.name === 'AbortError' ? 'timeout' : 'network';
  if (!res || typeof res !== 'object') return 'network';
  const s = Number(res.status) || 0;
  const d = res.data && typeof res.data === 'object' ? res.data : {};
  if (res.ok) {
    if (d.thin) return null;
    return typeof d.summary === 'string' && d.summary ? null : 'empty';
  }
  if (s === 402 && d.error === 'ai-credits') return 'credits';
  if (s === 402 && d.error === 'cap') return 'cap';
  if (s === 429) return 'busy';
  if (s === 401 || s === 403) return 'auth';
  if (s >= 400 && s < 500) return 'refused';
  return 'unavailable';
}

/** How long a credits answer says to wait, in ms (its retryInSec), else 0. */
function retryInOf(res) {
  const sec = res && res.data && Number(res.data.retryInSec);
  return Number.isFinite(sec) && sec > 0 ? Math.round(sec * 1000) : 0;
}

/*
 * WHAT THE REVIEW PAGE IS TOLD (owedView), finished words from main: the
 * line in place of the coach's read, a note under it, and whether Try again
 * is offered. No dash and no semicolon in any of them (test:narrativeowed).
 */
const LINE = 'The coach could not be reached to write this part. Everything else on this page was computed from the match.';
const LINE_GAVE_UP = 'The coach could not write this part, and it will not be asked again. Everything else on this page was computed from the match.';
const NOTE_OWED = 'Occlara asks again by itself, or you can try now.';
const NOTE_CREDITS = 'The coach is busy right now. Occlara asks again later.';
const NOTE_WINDOW = 'Occlara asks again after your next match.';

/**
 * The page's view of one review's mark: { line, note, canTry, asking }.
 * `ctx`: sealed (a match in progress or the window sealed), unfinished (a job
 * of this review still at work), asking (an ask of it out now), now, and
 * sessionStart (a screen-only mark from before it is asked no more).
 */
function owedView(mark, ctx) {
  if (!mark || typeof mark !== 'object') return null;
  const c = ctx || {};
  const state = mark.state;
  const line = state === 'gaveUp' ? LINE_GAVE_UP : LINE;
  if (TERMINAL.has(state)) return { line, note: null, canTry: false, asking: false };
  const now = Number(c.now) || 0;
  const since = Number(mark.since) || 0;
  // The rule its next ask is held to, read without the side file.
  const stale = mark.late ? now > since + OWED_LATE_MS
    : now > since + OWED_SCREEN_MS || (Number(c.sessionStart) > 0 && since < c.sessionStart) || !!c.matchSince;
  const quiet = !!c.sealed || !!c.unfinished || stale;
  const canTry = !quiet && state === 'owed' && (Number(mark.tries) || 0) < OWED_MAX_TRIES;
  const note = quiet ? null
    : state === 'window' ? NOTE_WINDOW
      : mark.why === 'credits' ? NOTE_CREDITS : NOTE_OWED;
  return { line, note, canTry, asking: !!c.asking && !quiet };
}

/**
 * What a Try again answer is called on the page (review.js OWED_SAID): the
 * failure kind of an ask, as the error the player is told.
 */
function errorOf(why) {
  if (why === 'credits') return 'later';
  if (why === 'busy') return 'busy';
  if (why === 'cap') return 'window';
  if (why === 'refused') return 'gone';
  return 'failed';
}

module.exports = {
  failureOf, retryInOf, owedView, errorOf,
  COUNTED, PUT_OFF, SCREEN_RETRY, OWEABLE, TERMINAL,
  SCREEN_RETRY_MS, SOON_MS, OWED_GAP_MS, OWED_CREDITS_GAP_MS, OWED_MAX_TRIES, OWED_LATE_MS, OWED_SCREEN_MS,
  OWED_LAUNCH_MS, NAMES_GAP_MS,
  LINE, LINE_GAVE_UP, NOTE_OWED, NOTE_CREDITS, NOTE_WINDOW,
};
