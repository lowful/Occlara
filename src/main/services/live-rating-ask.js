'use strict';

/*
 * THE LIVE RATING IS ASKED ONCE (the owner's decision, 28 Nov 2026,
 * docs/claude/screen-silence.md "The live rating"). It shows a number and
 * what happened, never advice, so it carries no warning and no confirm: the
 * player is asked once whether to show it, Off the default, and never again
 * once answered.
 *
 *   - A new player is asked as one step of onboarding (onboarding.js, the
 *     "Live rating while you play" page): the step shown is the answer as it
 *     stands, Off unless picked, and a pick there answers again.
 *   - A player who finished onboarding before the question existed is asked
 *     on Home (home/live-rating-ask.js) at a calm moment between matches:
 *     never while a session records or the window is sealed, never while a
 *     review is still being built, and only in Valorant, the one game it
 *     reads. Main decides when (askNow); Home only draws the card.
 *   - Settings' switch is an answer too: a player who set it there is never
 *     asked.
 *
 * Pure: the store and the moment are handed in, so test:liveratingask runs
 * every rule with no Electron.
 */

/** Whether the question has been answered: by onboarding, by Home's card, by Settings, or by a rating already on. */
function asked(store) {
  if (!store || typeof store.get !== 'function') return false;
  return store.get('liveRatingAsked') === true || store.get('liveRating') === true;
}

/**
 * Whether Home asks now. `onboarded`: the tour is done (a new player is
 * asked in it). `asked`: answered already. `game`: the game chosen, Valorant
 * alone. `recording`: a session is on, between matches included. `sealed`:
 * the window is sealed, live or held. `building`: a review is still being
 * built. `importing`: an import is being read.
 */
function askNow(m) {
  const o = m && typeof m === 'object' ? m : {};
  return o.onboarded === true && o.asked !== true && o.game === 'valorant'
    && !o.recording && !o.sealed && !o.building && !o.importing;
}

/**
 * The answer, as main writes it: the switch as chosen (Off turns the stream
 * widget off with it, as Settings' Off does), and the question answered for
 * good. `on` must be a boolean; anything else writes nothing.
 */
function answer(store, on) {
  if (typeof on !== 'boolean' || !store || typeof store.set !== 'function') return { ok: false };
  store.set('liveRating', on);
  if (!on) store.set('liveRatingStream', false);
  store.set('liveRatingAsked', true);
  return { ok: true, on };
}

module.exports = { asked, askNow, answer };
