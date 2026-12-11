'use strict';

/**
 * THE NARRATIVE OWED, ASKED AGAIN (9.4.1, shared/narrative-owed.js says what
 * and why). A review whose job ended with no written read and a body worth
 * sending again is marked owed (index.js markOwed): the body beside it in
 * its folder (review-store.js saveOwed), never in the review the page and
 * Ask Coach read, and a mark on the review with a token that names that
 * side file. This asks again with the body exactly as it was sent:
 *
 *   - by itself a minute after the job ended (soon), when the review is
 *     opened, after the player's next match, and at launch (sweep), and when
 *     the player presses Try again;
 *   - never while a match is in progress or the window is sealed, while any
 *     review's own job is at work or the backfill runs, or while the
 *     review's delete is tried (savesHeld);
 *   - A LATE ASK (Riot's matchId) only within a day, the name set's life on
 *     the server (riot-rounds.js NAME_SET_MS), and only after the match's
 *     round record was asked for again (refreshNames, purpose=fill), so the
 *     server holds the names its gate keeps out of the review: a deploy
 *     forgets them, and the record cached there gives none back;
 *   - A SCREEN-ONLY ASK (no matchId) lands on whatever game the server finds
 *     newest (usage.js gameFor) and counts it, so only in the session the
 *     review was owed in, with no match of any game begun since, within the
 *     server's six hour window;
 *   - only under the account the review was owed under.
 *
 * Every terminal outcome is saved once on the review, so its row stops
 * saying owed and no launch asks again. Plain Node: everything it touches is
 * handed in (test:narrativeowed).
 */

const rules = require('../../shared/narrative-owed');
const { withNarrative } = require('../../shared/valorant-review');

const {
  failureOf, retryInOf, owedView, errorOf, COUNTED, TERMINAL,
  SOON_MS, OWED_GAP_MS, OWED_CREDITS_GAP_MS, OWED_MAX_TRIES, OWED_LATE_MS, OWED_SCREEN_MS, NAMES_GAP_MS,
} = rules;

// A soon ask put off by a match or a busy app is armed again, for this long.
const SOON_FOR_MS = 60 * 60 * 1000;
// The answers that stop a sweep: the next review would get the same one.
const SWEEP_STOPS = new Set(['credits', 'match', 'busy', 'cap', 'network', 'names', 'auth']);

const markOf = (entry) => (entry && entry.review && entry.review.narrativeOwed
  && typeof entry.review.narrativeOwed === 'object' ? entry.review.narrativeOwed : null);

/**
 * @param d.get(id)            the saved review entry, or null
 * @param d.list()             the Valorant index rows, `owed` on a marked one
 * @param d.owedOf(id)         the side file, or null
 * @param d.dropOwed(id)       the side file deleted
 * @param d.saveMark(entry)    the review saved as it is, at store level; false when not
 * @param d.show(id)           the review shown again where it is on screen, never sealed
 * @param d.post(body)         /match-review, { ok, status, data }, throws offline or at 60 s
 * @param d.refreshNames(matchId, riotId)  the round record asked for again, true when it answered
 * @param d.sealed() d.busy() d.held(id) d.unfinished(id) d.matchBegunSince(t)
 * @param d.sessionStart() d.accountId() d.hasAuth() d.lastHenrikAt() d.now() d.sleep(ms) d.log
 */
function createNarrativeRetry(d) {
  const out = new Map();      // id -> the ask out for it
  const posting = new Set();  // ids whose ask is at the server now
  const soonTimers = new Map();
  const timer = d.setTimeout || setTimeout;
  const untimer = d.clearTimeout || clearTimeout;
  let lastNamesAt = 0;
  let sweeping = null;

  const log = (...a) => { try { (d.log || console.log)(...a); } catch { /* the log only */ } };

  /** The review saved with this mark, at store level. */
  function putMark(entry, mark) {
    return d.saveMark({ id: entry.id, game: entry.game, at: entry.at, review: { ...entry.review, narrativeOwed: mark } });
  }

  /** A terminal state saved once, the side file gone. */
  function finish(entry, mark, state) {
    d.dropOwed(entry.id);
    putMark(entry, { ...mark, state });
    log(`[narrative] ${entry.id} is owed no more: ${state}`);
  }

  async function run(id, by) {
    if (d.sealed()) return { error: 'match', why: 'match' };
    if (d.busy() || d.held(id)) return { error: 'busy', why: 'busy' };
    const entry = d.get(id);
    const mark = markOf(entry);
    const side = mark ? d.owedOf(id) : null;
    if (!entry || !mark || TERMINAL.has(mark.state) || !side || side.token !== mark.token || !side.body) {
      // A review rebuilt since (the late link), deleted, or one whose body is
      // gone: nothing is asked, and its row says owed no more.
      d.dropOwed(id);
      if (entry && mark && !TERMINAL.has(mark.state)) finish(entry, mark, 'expired');
      return { error: 'gone', why: 'gone' };
    }
    // Under another account, or none signed in: not asked, and kept for its own.
    const who = d.accountId();
    if (!who || side.account !== who) return { error: 'gone', why: 'account' };
    if (!d.hasAuth()) return { error: 'failed', why: 'auth' };
    const now = d.now();
    const since = Number(mark.since) || 0;
    const late = !!mark.late && typeof side.body.matchId === 'string' && !!side.body.matchId;
    if (late ? now > since + OWED_LATE_MS
      : side.session !== d.sessionStart() || d.matchBegunSince(since) || now > since + OWED_SCREEN_MS) {
      finish(entry, mark, 'expired');
      return { error: 'gone', why: 'expired' };
    }
    // The window (402 cap): asked again only once a new game was played.
    if (mark.state === 'window' && by !== 'after-game') return { error: 'window', why: 'wait' };
    const tries = Number(mark.tries) || 0;
    if (tries >= OWED_MAX_TRIES) { finish(entry, mark, 'gaveUp'); return { error: 'gone', why: 'gaveUp' }; }
    if (by !== 'player' && now < (Number(mark.next) || 0)) return { error: 'later', why: 'wait' };
    if (mark.why === 'credits' && now < (Number(mark.retryAt) || 0)) return { error: 'later', why: 'credits' };

    // THE NAMES FIRST, for a late ask: the round record asked for again, on
    // Ask Coach's fill rules (its gap after any HenrikDev request, a 503 or a
    // 429 put off). Put off, it is not counted.
    if (late) {
      const wait = Math.max(Number(d.lastHenrikAt()) || 0, lastNamesAt) + NAMES_GAP_MS - d.now();
      if (wait > 0) await d.sleep(wait);
      if (d.sealed()) return { error: 'match', why: 'match' };
      if (d.busy() || d.held(id)) return { error: 'busy', why: 'busy' };
      lastNamesAt = d.now();
      let named = false;
      try { named = await d.refreshNames(side.body.matchId, side.linkId); } catch { named = false; }
      if (!named) {
        const fresh = d.get(id);
        const fm = markOf(fresh);
        if (fresh && fm && fm.token === mark.token) putMark(fresh, { ...fm, next: d.now() + OWED_GAP_MS });
        log(`[narrative] ${id}: Riot's round record did not answer, the ask is put off`);
        return { error: 'busy', why: 'names' };
      }
      if (d.sealed()) return { error: 'match', why: 'match' };
      if (d.busy() || d.held(id)) return { error: 'busy', why: 'busy' };
      // Signed out, or into another account, in those seconds: the post would
      // go under that account's auth, so it is not made, and the mark is kept.
      if (d.accountId() !== side.account) return { error: 'gone', why: 'account' };
      if (!d.hasAuth()) return { error: 'failed', why: 'auth' };
    }

    // THE SAME BODY, unchanged: the same matchId on every ask.
    posting.add(id);
    let res = null;
    let err = null;
    try { res = await d.post(side.body); } catch (e) { err = e; }
    posting.delete(id);
    const why = failureOf(res, err);
    // Read again, nothing awaited before the save: a version saved meanwhile
    // (a late link rebuilt it, a Further explain answer) is never written over.
    const fresh = d.get(id);
    const fm = markOf(fresh);
    if (!fresh || !fm || fm.token !== mark.token) {
      log(`[narrative] ${id} changed while it was asked: the answer is not kept`);
      return { error: 'gone', why: 'gone' };
    }
    const t = d.now();
    if (!why) {
      if (d.held(id) || !d.saveMark({ id: fresh.id, game: fresh.game, at: fresh.at, review: withNarrative(fresh.review, res.data) })) {
        return { error: 'busy', why: 'busy' };
      }
      d.dropOwed(id);
      log(`[narrative] ${id} has its coach's read now (${by})`);
      d.show(id);
      return { ok: true };
    }
    const next = { ...fm, why, last: t, state: 'owed' };
    if (COUNTED.has(why)) {
      next.tries = (Number(fm.tries) || 0) + 1;
      next.next = t + OWED_GAP_MS;
      if (next.tries >= OWED_MAX_TRIES) next.state = 'gaveUp';
    } else if (why === 'credits') {
      const wait = retryInOf(res);
      next.next = t + Math.max(wait, OWED_CREDITS_GAP_MS);
      next.retryAt = t + wait;
    } else if (why === 'cap') {
      // No game to let it through on: never locked, its own game was paid. A
      // late body waits for the next game (the window). A screen-only one
      // never could: the next match begun expires it (matchBegunSince), so
      // the window's note, "after your next match", would never come true.
      next.state = late ? 'window' : 'expired';
    } else if (why === 'refused') {
      next.state = 'gaveUp';
    } else {
      // busy, auth, network: not counted.
      next.next = t + OWED_GAP_MS;
    }
    if (TERMINAL.has(next.state)) d.dropOwed(id);
    putMark(fresh, next);
    log(`[narrative] ${id} asked again (${by}): ${why}${COUNTED.has(why) ? `, try ${next.tries} of ${OWED_MAX_TRIES}` : ''}`);
    d.show(id);
    return { error: next.state === 'expired' ? 'gone' : errorOf(why), why };
  }

  /** { ok } or { error: 'match' | 'busy' | 'later' | 'window' | 'gone' | 'failed', why }. One ask out per review. */
  function ask(id, by) {
    if (typeof id !== 'string' || !id) return Promise.resolve({ error: 'gone', why: 'gone' });
    if (out.has(id)) return out.get(id);
    const p = run(id, by || 'player')
      .catch((e) => { log('[narrative] the ask failed:', e && e.message); return { error: 'failed', why: 'error' }; })
      .finally(() => { out.delete(id); posting.delete(id); });
    out.set(id, p);
    return p;
  }

  /**
   * One ask SOON_MS after the review was marked, armed again while a match
   * or a review's work puts it off, for an hour at most.
   */
  function soon(id, from) {
    const start = Number.isFinite(from) ? from : d.now();
    untimer(soonTimers.get(id));
    soonTimers.set(id, timer(() => {
      soonTimers.delete(id);
      ask(id, 'soon').then((got) => {
        if (got && (got.why === 'busy' || got.why === 'match') && d.now() - start < SOON_FOR_MS) soon(id, start);
      });
    }, SOON_MS));
  }

  /**
   * Every review the index says is owed, oldest first, one at a time, until
   * an answer the next one would get too. A review whose soon ask is still
   * armed is left to it. Returns the answer it stopped at, or { ok }.
   */
  function sweep(by) {
    if (sweeping) return sweeping;
    sweeping = (async () => {
      let rows = [];
      try { rows = (d.list() || []).filter((r) => r && r.owed && !soonTimers.has(r.id)); } catch { rows = []; }
      rows.sort((a, b) => (a.at || 0) - (b.at || 0));
      for (const r of rows) {
        const got = await ask(r.id, by);
        if (got && SWEEP_STOPS.has(got.why)) return got;
      }
      return { ok: true };
    })().finally(() => { sweeping = null; });
    return sweeping;
  }

  /** What the review page is told of a review's mark (narrative-owed.js owedView), or null. */
  function view(review) {
    const mark = review && review.narrativeOwed;
    if (!mark || typeof mark !== 'object' || review.summary) return null;
    return owedView(mark, {
      sealed: d.sealed(), unfinished: d.unfinished(review.id), asking: posting.has(review.id),
      now: d.now(), sessionStart: d.sessionStart(), matchSince: !mark.late && d.matchBegunSince(Number(mark.since) || 0),
    });
  }

  /** Every timer let go of (a logout). */
  function stop() {
    for (const t of soonTimers.values()) untimer(t);
    soonTimers.clear();
  }

  return { ask, soon, sweep, view, stop };
}

module.exports = { createNarrativeRetry, SOON_FOR_MS, SWEEP_STOPS };
