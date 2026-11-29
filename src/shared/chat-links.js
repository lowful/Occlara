'use strict';

/**
 * ASK COACH'S IDS AND ROUND LINKS (Nov 2026). One file the chat page loads
 * (`<script src="../../shared/chat-links.js">`, window.OcclaraChatLinks) and
 * main requires (services/ask-coach.js, feedback-service.js), so both read an
 * ID and a round the same way.
 *
 *   THE IDS. A chat ID for every Ask Coach conversation, made here when one
 *   starts: "C-" and two groups of four of Crockford's base32 (no I, L, O or
 *   U, so one read off a screenshot cannot be misread), 40 random bits, for
 *   example C-7F3K-2QXM. The server makes the reply IDs, R-XXXX-XXXX, in the
 *   same alphabet (server/services/chat-trace.js), and this file only checks
 *   them. Both travel with each question so the server can tie a reply to its
 *   conversation, and with a report so the owner can find what the model was
 *   given (docs/claude/feedback.md, "A reported chat").
 *
 *   THE ROUND LINKS (the player: "make the clips links ... so the user can
 *   click the round to see what the coach is talking about"). In a reply about
 *   a match, "round 13", "rounds 4 and 7" and "R5" become links, each a round
 *   the match has. A number that is not a round never is: "13 kills", "the
 *   round 33 s in" (a time), "the round 4 against 3" (a standing), "and 2
 *   more" (a count). roundSegments splits a text into plain runs and links;
 *   the page sets every run as text.
 *
 *   THE ROUND IN FOCUS. A question that names no round and points back ("that
 *   round", "died there", "what happened there", "that's what I did") is
 *   about the round the player just clicked, else the round the thread was
 *   on; one that asks of a single moment ("what should I have done?") takes
 *   the clicked round too. Any other question stays general, a click
 *   notwithstanding: main tells the server that round in full (focusOf).
 *
 * Pure: no DOM, no Node, no clock.
 */
(function (root, make) {
  const api = make();
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  else root.OcclaraChatLinks = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  const CHAT_ID = /^C-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/;
  const REPLY_ID = /^R-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/;

  // A curly apostrophe reads as a straight one.
  const CURLY = new RegExp('[' + String.fromCharCode(0x2018, 0x2019) + ']', 'g');

  const isChatId = (x) => typeof x === 'string' && CHAT_ID.test(x);
  const isReplyId = (x) => typeof x === 'string' && REPLY_ID.test(x);

  /**
   * A new chat ID. `random(n)` gives n random bytes: the page passes
   * crypto.getRandomValues, a test its own. 256 is a multiple of 32, so every
   * letter is as likely as any other.
   */
  function newChatId(random) {
    const bytes = random(8);
    let s = '';
    for (let i = 0; i < 8; i++) s += ALPHABET[bytes[i] % 32];
    return `C-${s.slice(0, 4)}-${s.slice(4)}`;
  }

  // "round 13", "Round 13", "rounds 4 and 7", "rounds 4, 7 and 9", "rounds 4
  // to 7", the list's numbers each a link of its own.
  const ROUND_RUN = /\b(rounds?)(\s+)(\d{1,2})\b((?:\s*(?:,\s*(?:and\s+|or\s+)?|and\s+|or\s+|to\s+|through\s+)\d{1,2}\b)*)/gi;
  // "R13", the way the record's own lines write a round.
  const R_LABEL = /\bR(\d{1,2})\b/g;
  // What makes a number after "round" no round: a time ("the round 33 s in"),
  // a standing ("the round 4 against 3", a number after the word: "Round 6
  // against a Jett" and "Round 6 vs Reyna" are round 6), a count ("and 2 more").
  const NOT_A_ROUND_AFTER = /^\s*(?:s|secs?|seconds?|ms|(?:against|vs\.?|versus|v)\s*[0-5]|more|times|x|of\s+the\s+match)\b/i;
  // A number with a count noun after it is a count, never a round (the review
  // of 9.2): "In round 3, 4 enemies pushed B", "In round 9, 3 kills came",
  // "Round 8 and 2 teammates died", "in the round 2 enemies pushed".
  const COUNT_AFTER = /^\s*(?:enem(?:y|ies)|kills?|deaths?|teammates?|mates?|players?|people|opponents?|attackers?|defenders?|headshots?|hits?|shots?|bullets?|assists?|duels?|fights?|frags?|picks?|others|guys|of\s+(?:them|us|you|your|their|my|our))\b/i;
  // The count noun in the singular. After a round's own number it is the
  // round's ("Your round 5 death came from A Main", "the round 8 fight", the
  // review of the 9.2 fixes); in a list it counts one alone ("and 1 teammate").
  const COUNT_ONE = /^\s*(?:enemy|kill|death|teammate|mate|player|opponent|attacker|defender|headshot|hit|shot|bullet|assist|duel|fight|frag|pick)\b/i;
  // A count of `n` after it: a plural count noun, or a singular one after 1.
  const countAfter = (rest, n) => COUNT_AFTER.test(rest) && (!COUNT_ONE.test(rest) || n === 1);
  // "round" as a plain noun before its number ("the round 2 enemies", "your
  // first round 2 kills"), where a count may follow; "In round 13 kills came
  // easy" names round 13.
  const ROUND_AS_NOUN = /\b(?:the|that|this|a|an|each|every|first|last|next|same|one|whole|your|their|my|our|his|her)\s+$/i;
  const LIST_NUMBER = /(\s*(?:,\s*(?:and\s+|or\s+)?|and\s+|or\s+|to\s+|through\s+))(\d{1,2})\b/gi;

  /**
   * A text in runs: { text } and { text, round } for each round link, in
   * order, every round one of `rounds` (the match's own). The runs joined are
   * the text, character for character.
   */
  function roundSegments(text, rounds) {
    const t = String(text == null ? '' : text);
    const has = new Set((Array.isArray(rounds) ? rounds : []).filter((n) => Number.isInteger(n)));
    if (!t || !has.size) return t ? [{ text: t }] : [];
    const links = [];   // { from, to, round }
    // A fresh copy of each: matchAll starts at the shared regex's lastIndex,
    // which a caller's .test() on it (a test's) leaves past the start.
    for (const m of t.matchAll(new RegExp(ROUND_RUN))) {
      const head = m.index + m[1].length + m[2].length;
      const firstEnd = head + m[3].length;
      const first = Number(m[3]);
      const plural = /s$/i.test(m[1]);
      const asNoun = ROUND_AS_NOUN.test(t.slice(Math.max(0, m.index - 12), m.index));
      // "round 13" with the word: one link. A time, a standing or a count after it is no round,
      // and nor is a score after "the round" ("the round 4 to 7 was lost").
      const counted = asNoun && COUNT_AFTER.test(t.slice(firstEnd)) && !COUNT_ONE.test(t.slice(firstEnd));
      const scored = !plural && asNoun && /^\s*to\s+\d{1,2}\b/i.test(t.slice(firstEnd));
      if (has.has(first) && !counted && !scored && !NOT_A_ROUND_AFTER.test(t.slice(firstEnd))) links.push({ from: m.index, to: firstEnd, round: first });
      // The list after it: each number its own link, the joins plain, a count ("and 2 teammates") none.
      // After "round" only "and" or "or" joins a round: "In round 5, 2 died", "In round 12, 4 to 7
      // behind" are a count and a score (the review of the 9.2 fixes). After "rounds" a bare comma
      // once "and", "or" or "to" has closed the list is the clause's end: "In rounds 8 and 9, 3
      // enemies pushed B" names two.
      let closed = false;
      for (const x of String(m[4] || '').matchAll(new RegExp(LIST_NUMBER))) {
        const comma = x[1].includes(',');
        const bare = /^\s*,\s*$/.test(x[1]);
        if (!plural && (comma || /^\s*(?:to|through)\s/i.test(x[1]))) break;
        if (bare && closed) break;
        const from = firstEnd + x.index + x[1].length;
        const n = Number(x[2]);
        const rest = t.slice(from + x[2].length);
        const count = countAfter(rest, n);
        // ", 3 enemies" after a list is a count, the list ended.
        if (bare && count) break;
        // After "rounds" a count word is the rounds' own ("Rounds 8 and 9 deaths came early"); after "round" it is a count.
        const listCount = count && (counted || !plural);
        if (has.has(n) && !NOT_A_ROUND_AFTER.test(rest) && !listCount) links.push({ from, to: from + x[2].length, round: n });
        if (!bare) closed = true;
      }
    }
    for (const m of t.matchAll(new RegExp(R_LABEL))) {
      const n = Number(m[1]);
      if (has.has(n) && !links.some((l) => m.index < l.to && m.index + m[0].length > l.from)) links.push({ from: m.index, to: m.index + m[0].length, round: n });
    }
    links.sort((a, b) => a.from - b.from);
    const out = [];
    let pos = 0;
    for (const l of links) {
      if (l.from < pos) continue;
      if (l.from > pos) out.push({ text: t.slice(pos, l.from) });
      out.push({ text: t.slice(l.from, l.to), round: l.round });
      pos = l.to;
    }
    if (pos < t.length) out.push({ text: t.slice(pos) });
    return out;
  }

  /** The rounds a text links to, each once, in order. */
  function roundsIn(text, rounds) {
    const out = [];
    for (const s of roundSegments(text, rounds)) if (s.round && !out.includes(s.round)) out.push(s.round);
    return out;
  }

  // A follow up that points back at the round the thread was on: "that round",
  // "that fight", "died there", "what happened there", "that's what I did",
  // "I did that". Never a bare "there" or "in it" (the review of 9.2): "Is
  // there a lineup I should learn for Bind?" and "any pattern in it?" (the
  // match) were made questions about the last linked round. "There" points
  // back only after a verb of the round ("die", "happen", "do", "play") or
  // alone at the question's end ("why there?"). "That one" and "this one" point
  // back only at the question's end ("what about that one?"): "Is this one of
  // my best matches?" and "What is this one called in the playbook?" are
  // general, and so are "get there" and "go there" ("How do I get there faster
  // as Jett on Bind?"), while "went there", "got there" and "did I go there"
  // tell of the round (the review of the 9.2 fixes).
  const POINTS_BACK = /\b(?:that|this|the\s+same)\s+(?:round|fight|duel|death|kill|moment|play|spot|angle)\b|\b(?:that|this|the\s+same)\s+one\s*[?!.]*\s*$|\b(?:die|died|dying|happen|happened|happens|happening|do|did|done|doing|went|gone|play|played|playing|fight|fought|peek|peeked|stand|stood|push|pushed|hold|held|lose|lost|win|won|rotate|rotated|got|killed|caught|wrong)(?:\s+(?:over|in|out|back|up|differently|better|instead|wrong|right))?\s+there\b|\bdid\s+i\s+(?:go|get)\s+(?:over\s+|in\s+|out\s+|back\s+|up\s+)?there\b|^\s*(?:why|what\s+about|how\s+about|and)\s+there\s*[?!.]*\s*$|\b(?:that'?s|that\s+is|thats)\s+(?:exactly\s+|basically\s+|literally\s+)?what\s+i\b|\bi\s+(?:already\s+)?did\s+(?:that|this|it)\b|\bwhat\s+i\s+did\b|\bthen\s+what\b/i;
  // A question about one moment that names none ("what should I have done?",
  // "why did I die?"): the round the player just clicked, and only that one.
  const ASKS_A_MOMENT = /^\s*(?:so\s+|and\s+|ok\s+|okay\s+)?(?:what\s+(?:should|could|would)\s+i\s+(?:have\s+)?(?:done|do)(?:\s+(?:differently|better|instead))?|what\s+(?:happened|went\s+wrong)|why\s+did\s+i\s+(?:die|lose(?:\s+(?:it|the\s+fight|the\s+duel))?)|how\s+did\s+i\s+die|who\s+killed\s+me|was\s+(?:it|that)\s+my\s+fault|could\s+i\s+have\s+(?:won|survived|traded)(?:\s+it)?)\s*[?!.]*\s*$/i;

  /**
   * The round a question is about when it names none: the round the player
   * clicked since the last question, else, for a follow up that points back,
   * the round the player's question before named (its first), else the one
   * round the coach's last reply named. Null when none: a question that
   * names its own round, or a general one, keeps today's context.
   *
   * @param thread   [{ role: 'user' | 'assistant', content }], the last the question
   * @param rounds   the match's round numbers
   * @param clicked  the round the player clicked since the last question, or null
   */
  function focusOf(thread, rounds, clicked) {
    const has = new Set((Array.isArray(rounds) ? rounds : []).filter((n) => Number.isInteger(n)));
    const list = Array.isArray(thread) ? thread.filter((m) => m && typeof m.content === 'string') : [];
    const last = list[list.length - 1];
    if (!has.size || !last || last.role === 'assistant') return null;
    if (roundsIn(last.content, [...has]).length) return null;
    const asked = String(last.content).replace(CURLY, "'");
    const back = POINTS_BACK.test(asked);
    // The round clicked, only for a question that points back or asks of one moment:
    // "is there a better agent for me?" after a click stays general.
    if (Number.isInteger(clicked) && has.has(clicked) && (back || ASKS_A_MOMENT.test(asked))) return { round: clicked, how: 'clicked' };
    if (!back) return null;
    // The coach's reply just before, where it named one round: what "that" points at.
    const prev = list[list.length - 2];
    const prevNamed = prev && prev.role === 'assistant' ? roundsIn(prev.content, [...has]) : [];
    if (prevNamed.length === 1) return { round: prevNamed[0], how: 'thread' };
    // Else the round the player's own question before named, its first.
    for (let i = list.length - 2; i >= 0; i--) {
      const m = list[i];
      if (m.role !== 'user') continue;
      const named = roundsIn(m.content, [...has]);
      if (named.length) return { round: named[0], how: 'thread' };
    }
    return null;
  }

  return { ALPHABET, CHAT_ID, REPLY_ID, ROUND_RUN, R_LABEL, NOT_A_ROUND_AFTER, COUNT_AFTER, COUNT_ONE, ROUND_AS_NOUN, POINTS_BACK, ASKS_A_MOMENT, isChatId, isReplyId, newChatId, roundSegments, roundsIn, focusOf };
});
