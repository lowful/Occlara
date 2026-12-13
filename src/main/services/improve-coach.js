'use strict';

/**
 * HELP IMPROVE THE COACH, THE APP'S HALF (docs/claude/improve-coach.md).
 *
 * Settings' switch (`improveCoach`, off by default). On, every review request
 * carries `X-Occlara-Improve: 1` (api-client.js setReviewHeaders, read when it
 * is sent) and the server keeps that review's facts under a code of the
 * account. Turned off, the server is asked to delete everything it kept
 * (POST /api/coach/samples/forget).
 *
 * THE SWITCH BELONGS TO AN ACCOUNT, not to this PC: turned on, it remembers
 * the signed in account it was turned on for (`improveCoachAccount`, `who()`,
 * `accountOf`, a hash of the session's email, never the account's key: a
 * purchase writes the bought key over account_key, and a hash of the key
 * would stop the header and orphan the forget), and the header goes only
 * while that account is signed in. Another player signing in on this PC is
 * never kept.
 *
 * A FORGET IS OWED TO AN ACCOUNT TOO: turned off, the account it was on for
 * goes on `improveCoachForget` (a list, main's alone), and the forget is
 * posted only while that account is signed in, and cleared only when the
 * server said it is done for it. Asked again at launch, at sign in, when
 * the account's state arrives and when a review is sent. While one is owed for the account signed in,
 * no review of it is marked, even with the switch on again: an old forget
 * never deletes a new sample, and an old sample never outlives a forget.
 * The switch found off with an account still bound (a crash between the two
 * writes) owes the forget as well.
 *
 * Plain Node, no Electron, so test:improvecoach runs it as it is.
 *
 *   createImproveCoach({ store, post, who, log }) -> { headers, sync, retry }
 *     post(path, body) -> { ok, status, data }, throws when not reached
 *     who() -> the signed in account's hash, or null (signed out, or not known yet)
 */

const crypto = require('crypto');
const { API } = require('../../shared/config');

const OWED_MAX = 20;

/** The account a /me state is, as a short hash of its email alone (lower cased); null without one, so nothing is marked. */
function accountOf(st) {
  const email = st && typeof st === 'object' && typeof st.email === 'string' ? st.email.trim().toLowerCase() : '';
  if (!email) return null;
  return crypto.createHash('sha256').update(`occlara-improve:${email}`).digest('hex').slice(0, 16);
}

function createImproveCoach({ store, post, who = () => null, log = () => {} }) {
  let last = store.get('improveCoach') === true;
  let inFlight = null;

  const str = (x) => (typeof x === 'string' ? x : '');
  const owed = () => (Array.isArray(store.get('improveCoachForget')) ? store.get('improveCoachForget').filter((x) => typeof x === 'string' && x) : []);
  const whoNow = () => { try { return str(who()); } catch { return ''; } };

  /** The switch is off and an account is still bound: a forget is owed for it. */
  function owe() {
    const bound = str(store.get('improveCoachAccount'));
    if (store.get('improveCoach') === true || !bound) return;
    const list = owed();
    if (!list.includes(bound)) store.set('improveCoachForget', [...list, bound].slice(-OWED_MAX));
    store.set('improveCoachAccount', '');
  }

  /**
   * The review's header: the switch on, for the account signed in now, and no
   * forget owed for it. A review sent while one is owed for that account asks
   * it again, so an app left open for days forgets at its next review.
   */
  function headers() {
    const w = whoNow();
    if (w && owed().includes(w)) {
      retry().catch(() => {});
      return {};
    }
    if (store.get('improveCoach') !== true) return {};
    const bound = str(store.get('improveCoachAccount'));
    if (!bound || w !== bound) return {};
    return { 'X-Occlara-Improve': '1' };
  }

  /** Ask the server to forget, for the account signed in, if one is owed for it; one at a time. Resolves true once done. */
  function retry() {
    owe();
    if (inFlight) return inFlight;
    const w = whoNow();
    if (!w || !owed().includes(w)) return Promise.resolve(false);
    inFlight = (async () => {
      try {
        const r = await post(API.SAMPLES_FORGET, {});
        // Cleared only for the account it was posted as, still signed in.
        if (r && r.status === 200 && r.data && r.data.ok === true && whoNow() === w) {
          store.set('improveCoachForget', owed().filter((x) => x !== w));
          log('[improve] the server forgot every sample of this account');
          return true;
        }
        log(`[improve] forget not done (${r && r.status}), asked again at the next launch or sign in`);
        return false;
      } catch {
        log('[improve] forget not reached, asked again at the next launch or sign in');
        return false;
      } finally {
        inFlight = null;
      }
    })();
    return inFlight;
  }

  /** After a config write: turned on, it is bound to the account signed in; turned off, the forget is owed and asked. */
  function sync() {
    const now = store.get('improveCoach') === true;
    const was = last;
    last = now;
    if (!was && now) {
      store.set('improveCoachAccount', whoNow());
      return Promise.resolve(false);
    }
    if (was && !now) return retry();
    return Promise.resolve(false);
  }

  return { headers, sync, retry };
}

module.exports = { createImproveCoach, accountOf };
