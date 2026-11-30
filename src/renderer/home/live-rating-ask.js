'use strict';

/*
 * THE LIVE RATING'S ONE QUESTION ON HOME (the owner, 28 Nov 2026,
 * docs/claude/screen-silence.md "The live rating"). The live rating shows a
 * number and what happened, never advice, so it has no warning and no
 * confirm: the player is asked once whether to show it. A new player is
 * asked in onboarding; a player who finished onboarding before the question
 * was in it is asked here, once, between matches.
 *
 * Main decides when (PUSH_STATE's `liveRatingAsk`, index.js
 * liveRatingAskOpen): onboarded, not answered, Valorant, nothing recording,
 * no seal, no review being built. This card only draws the question and
 * hands the answer to main (LIVE_RATING_ANSWER), which takes it from Home
 * only while it is asking. Either answer is final: the card goes and is
 * never shown again. Keep it off is first, Off being the default.
 */
(function () {
  const $ = (id) => document.getElementById(id);
  const box = $('h-lra');
  const off = $('h-lra-off');
  const on = $('h-lra-on');
  if (!box || !off || !on || !window.occlara || typeof window.occlara.answerLiveRating !== 'function') return;

  let asking = false;    // what main says
  let answered = false;  // answered from this card: gone, whatever a late push says
  let busy = false;

  function paint() {
    const show = asking && !answered;
    // Going away with the keyboard on it: the keyboard goes to Start, not to nothing.
    const had = !show && !box.hidden && box.contains(document.activeElement);
    box.hidden = !show;
    off.disabled = busy;
    on.disabled = busy;
    if (had) { const start = $('h-start'); if (start && typeof start.focus === 'function') start.focus(); }
  }

  async function answer(yes) {
    if (busy || answered) return;
    busy = true; paint();
    let r = null;
    try { r = await window.occlara.answerLiveRating(yes); } catch { r = null; }
    busy = false;
    // Main took it: answered for good. Refused (no longer asking: answered
    // in Settings, or a match began), the card waits for main's word.
    if (r && r.ok) answered = true;
    paint();
  }
  off.addEventListener('click', () => answer(false));
  on.addEventListener('click', () => answer(true));

  /** What main says: whether to ask now. */
  function take(s) {
    if (!s || typeof s.liveRatingAsk !== 'boolean') return;
    asking = s.liveRatingAsk;
    paint();
  }
  if (typeof window.occlara.onState === 'function') window.occlara.onState(take);
  Promise.resolve(window.occlara.getState()).then(take).catch(() => {});
  // Asked again as Home comes back to the front: the moment may have changed.
  if (typeof window.occlara.onPage === 'function') {
    window.occlara.onPage((m) => {
      if (m && m.phase === 'arm') Promise.resolve(window.occlara.getState()).then(take).catch(() => {});
    });
  }
  paint();
})();
