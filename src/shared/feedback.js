'use strict';

/**
 * REPORT A PROBLEM, the app's half of the rules (docs/claude/feedback.md).
 * Pure: main (services/feedback-service.js), the preload and the tests read
 * it. The server keeps the same numbers in server/services/feedback.js,
 * since server/ cannot require src/ nor src/ server/; test:feedback holds the
 * two equal.
 *
 * Every sentence a player reads is here, finished: no dash, no semicolon.
 */

const KINDS = ['broke', 'coaching', 'idea'];
const KIND_LABEL = { broke: 'Something broke', coaching: 'Wrong coaching', idea: 'Idea' };
const TEXT_MIN = 10;
const TEXT_MAX = 4000;
const MAX_IMAGES = 3;
// A picture the player picks, before main downscales it. 20 MB (the review of
// 9.2.2, 5 MB before): a full screen PNG of the game is often over 5 MB at
// 1440p and about 10 MB or more at 4K (an estimate from typical PNG sizes, no
// real frame was measured), and it was refused though main makes it a JPEG of
// 2 MB at most before anything leaves the PC. The server sees only that JPEG.
const FILE_MAX_BYTES = 20 * 1024 * 1024;
const FILE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
// What main sends: the long side at most this, recompressed to JPEG, and no
// bigger than the server takes (IMAGE_MAX_BYTES there).
const LONG_SIDE = 1600;
const SEND_MAX_BYTES = 2 * 1024 * 1024;
const JPEG_QUALITY = 85;
const JPEG_QUALITY_SMALLER = 70;
const PREVIEW_HEIGHT = 160;

/** What the page says for each answer main gives. */
const SAID = {
  sent: 'Thanks. Your report is in, and it will be read.',
  match: 'Reports wait until the match is over.',
  auth: 'Sign in from Settings, or add your licence key, to send a report.',
  busy: 'You have sent a lot of reports lately. Try again later.',
  later: 'Reports cannot be sent right now. Try again later.',
  unreachable: 'Occlara could not reach its server. Check your connection and try again.',
  short: `Tell us a little more, at least ${TEXT_MIN} characters.`,
  long: `That is more than ${TEXT_MAX} characters. Shorten it a little.`,
  kind: 'Choose what kind of report this is.',
  invalid: 'This report could not be sent. Try again.',
  type: 'Only PNG, JPG and WebP pictures can be added.',
  size: `That picture is over ${FILE_MAX_BYTES / (1024 * 1024)} MB.`,
  image: 'That picture could not be read.',
  many: `Up to ${MAX_IMAGES} pictures can be added.`,
};

/** What is sent, as the page shows it under the form. */
const WHAT_IS_SENT = 'Your words, the pictures you add, the app version, your Windows version and the game. If you attach your last review, its id goes too, and its match by the map, agent, mode, result, score and day when your words leave room for it.';
const NEVER_SENT = 'Never your Riot ID, your licence key or your email. Your account is sent as an id. A picture is sent as it is, so crop out names you do not want to share.';

/**
 * The player's words with what must never leave the PC taken out: their
 * Riot ID as stored, any licence key and any email address. Plain string
 * work, no regex beyond the two asserted in test:feedback.
 */
const KEY_SHAPE = /GC-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}/gi;
const EMAIL_SHAPE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;

function replaceAllInsensitive(text, needle, by) {
  if (!needle) return text;
  const low = text.toLowerCase();
  const n = needle.toLowerCase();
  let out = '';
  let i = 0;
  for (;;) {
    const j = low.indexOf(n, i);
    if (j < 0) break;
    out += text.slice(i, j) + by;
    i = j + n.length;
  }
  return out + text.slice(i);
}

const REGEX_CHARS = /[.*+?^${}()|[\]\\]/g;
/*
 * The player's own Riot ID with any spacing around its "#" and between its
 * name's words, none included (the review of 9.2.2: "BigTuna#EUW1" for a
 * stored "Big Tuna#EUW1" was sent as typed, though the page says never your
 * Riot ID), or null. Exactly that name's letters and that tag: "xBigTuna#EUW1"
 * and "BigTuna#EUW12" are someone else's, and the name alone is no ID.
 */
function ownIdShape(name, tag) {
  const words = String(name).trim().split(/\s+/).filter(Boolean).map((w) => w.replace(REGEX_CHARS, '\\$&'));
  const tg = String(tag).trim().replace(REGEX_CHARS, '\\$&');
  if (!words.length || !tg) return null;
  return new RegExp(`(?<![\\p{L}\\p{N}_.])${words.join('\\s*')}\\s*#\\s*${tg}(?![\\p{L}\\p{N}])`, 'giu');
}

function scrubText(text, { riotId, email } = {}) {
  let t = typeof text === 'string' ? text : '';
  const id = typeof riotId === 'string' ? riotId.trim() : '';
  if (id.includes('#')) {
    const [name, tag] = id.split('#');
    // The ID as stored, and as typed with a space before the tag.
    t = replaceAllInsensitive(t, id, 'my Riot ID');
    if (name && tag) t = replaceAllInsensitive(t, `${name.trim()} #${tag.trim()}`, 'my Riot ID');
    // And typed any other way around the "#" or between the name's words
    // ("Big Tuna # EUW1" for "Big Tuna#EUW1"), exactly that name and tag.
    const own = ownIdShape(name || '', tag || '');
    if (own) t = t.replace(own, 'my Riot ID');
  }
  if (typeof email === 'string' && email.includes('@')) t = replaceAllInsensitive(t, email.trim(), 'my email');
  t = t.replace(KEY_SHAPE, 'my licence key');
  t = t.replace(EMAIL_SHAPE, 'an email');
  return t;
}

/*
 * A REPORTED ASK COACH CHAT (Nov 2026, feedback.md "A reported chat"). The
 * Report control on a coach reply asks one thing, what was wrong, and takes
 * optional words, then sends the chat ID, the reply IDs, the conversation as
 * shown and the match through this report path. The server keeps the same
 * four choices (server/services/feedback.js CHAT_WHAT), held equal by
 * test:chattrace.
 */
const CHAT_WHAT = ['facts', 'round', 'advice', 'other'];
const CHAT_WHAT_LABEL = { facts: 'A fact was wrong', round: 'Wrong round or match', advice: 'The advice did not fit', other: 'Something else' };
const CHAT_WORDS_MAX = 1000;
const CHAT_SAID = {
  sent: 'Thanks. This chat is reported, and it will be read.',
  what: 'Choose what was wrong.',
  long: `That is more than ${CHAT_WORDS_MAX} characters. Shorten it a little.`,
};

/** The report's words: what was wrong, then the player's own, never under TEXT_MIN. */
function chatReportText(what, words) {
  const w = typeof words === 'string' ? words.trim() : '';
  return `Ask Coach report: ${CHAT_WHAT_LABEL[what] || 'Something else'}.${w ? `\n\n${w}` : ''}`.slice(0, TEXT_MAX);
}

/*
 * A CHAT'S MESSAGES SCRUBBED AS A REPORT'S WORDS ARE (scrubText), and any
 * Riot ID's shape the player typed ("Big Bob#NA1") made "a player", as the
 * server makes it before the model (coach.js scrubAsked). "round #12" is a
 * round and stays one.
 */
const ROUND_HASH = /\bround\s*#\s*(\d{1,2})\b/gi;
/*
 * A RIOT ID WITH SPACES IN ITS NAME (the review of the 9.2 fixes): a Riot
 * name is 3 to 16 characters and may hold spaces, and the shape alone read
 * only the word before the tag, so "my teammate Big Bob#NA1" reached the
 * inbox as "my teammate Big a player". The word before the tag is read in any
 * script, then the scrub walks back over the words before it that are part of
 * the name, as the server does (coach.js scrubAsked): a capitalised word, up
 * to Riot's 16 characters, never one a sentence says before a name ("ask Big
 * Bob#NA1" and "Ask Big Bob#NA1" keep "ask", "why did I lose to" stays). The
 * player's own ID is scrubbed first, exactly, by scrubText; the server then
 * scrubs every word the match's name set knows (feedback.js scrubChatNames).
 */
const RIOT_ID_SHAPE = /(?<![\p{L}\p{N}_.])([\p{L}\p{N}_.]{1,16})[ \t]?#[ \t]?[\p{L}\p{N}]{2,5}(?![\p{L}\p{N}])/gu;
const NAME_WORD_BEFORE = /(?:^|\s)([\p{L}\p{N}_.]+) $/u;
const SENTENCE_WORDS = new Set(('i me my mine we us our you your he him his she her they them their it its a an the and or but so then if '
  + 'to of in on at by for from with vs versus against ask tell why what when where who whom how which did does do was were is are be '
  + 'been can could should would will not no yes ok okay hey also just even like after before than killed kill lost lose beat beats '
  + 'teammate teammates enemy enemies duo friend player this that these those every each').split(' '));
function scrubIdShapes(s) {
  let out = '';
  let last = 0;
  for (const m of s.matchAll(new RegExp(RIOT_ID_SHAPE))) {
    let start = m.index;
    let len = m[1].length;
    for (;;) {
      const w = NAME_WORD_BEFORE.exec(s.slice(last, start));
      if (!w) break;
      const word = w[1];
      if (len + 1 + word.length > 16 || !/^\p{Lu}/u.test(word) || SENTENCE_WORDS.has(word.toLowerCase())) break;
      len += 1 + word.length;
      start -= word.length + 1;
    }
    // One letter before a tag is no name ("a #12"): left as it is.
    if (len < 2) continue;
    out += s.slice(last, start) + 'a player';
    last = m.index + m[0].length;
  }
  return out + s.slice(last);
}
function scrubChat(text, who) {
  const t = scrubText(typeof text === 'string' ? text : '', who || {});
  return scrubIdShapes(t.replace(ROUND_HASH, 'round $1'));
}

/*
 * ATTACH IT (the review of 9.2.2): the last review's id means nothing off the
 * player's PC (review-store.js newId), so the owner read "Review: <id>" and
 * nothing of the match. A report it is attached to now opens on the match by
 * its words, as a reported chat's match goes (ask-coach.js reportMatch, the
 * same library row through chat-context.js labelOf): "About: Abyss, Jett,
 * Competitive, lost 7 to 13, 28 Nov." The map, the agent, the mode, the
 * result and score, the day, never a name. A field not of its shape is left
 * out, as the server leaves it out of a chat's match (MATCH_WORD there).
 */
const MATCH_WORD = /^[A-Za-z][A-Za-z' .&/-]{0,29}$/;
const SCORE_SHAPE = /^\d{1,2}-\d{1,2}$/;
const DAY_SHAPE = /^\d{1,2} [A-Z][a-z]{2}$/;
const RESULT_VERB = { Victory: 'won', Defeat: 'lost', Draw: 'drew' };
function aboutLine(label) {
  if (!label || typeof label !== 'object') return null;
  const word = (v) => (typeof v === 'string' && MATCH_WORD.test(v.trim()) ? v.trim() : null);
  const score = typeof label.score === 'string' && SCORE_SHAPE.test(label.score) ? label.score.replace('-', ' to ') : null;
  const verb = Object.prototype.hasOwnProperty.call(RESULT_VERB, label.result) ? RESULT_VERB[label.result] : null;
  const outcome = verb && score ? `${verb} ${score}` : (verb ? label.result : score);
  const day = typeof label.day === 'string' && DAY_SHAPE.test(label.day) ? label.day : null;
  const bits = [word(label.map), word(label.agent), word(label.mode), outcome, day].filter(Boolean);
  return bits.length ? `About: ${bits.join(', ')}.` : null;
}

/*
 * The report's words with the attached review's match first, never past
 * TEXT_MAX and NEVER AT THE COST OF THE PLAYER'S OWN WORDS (the review of the
 * 9.2.2 fixes: the whole was cut to 4,000, so with Attach it on the end of a
 * long report was lost, silently, while the page's count said it fit). When
 * the words leave no room for the line they go whole and alone, as they did
 * before it, and the review's id still goes beside them (feedback-service.js).
 */
function textWithAbout(text, about) {
  const t = typeof text === 'string' ? text : '';
  if (!about) return t;
  const whole = `${about}\n\n${t}`;
  return whole.length <= TEXT_MAX ? whole : t;
}

/** The last review as the page names it, from a library row, or null. */
function reviewLine(row) {
  if (!row || !row.id) return null;
  const bits = [row.map, row.title ? `as ${row.title}` : null].filter(Boolean);
  return { id: String(row.id), line: bits.length ? `Your last match, ${bits.join(' ')}` : 'Your last match' };
}

/** The error word main answers, for a server answer. */
function errorOfStatus(status) {
  if (status === 401 || status === 403) return 'auth';
  if (status === 429) return 'busy';
  if (status === 413) return 'size';
  if (status === 400) return 'invalid';
  return 'later';
}

module.exports = {
  KINDS, KIND_LABEL, TEXT_MIN, TEXT_MAX, MAX_IMAGES, FILE_MAX_BYTES, FILE_TYPES, LONG_SIDE, SEND_MAX_BYTES,
  JPEG_QUALITY, JPEG_QUALITY_SMALLER, PREVIEW_HEIGHT, SAID, WHAT_IS_SENT, NEVER_SENT,
  scrubText, reviewLine, errorOfStatus, replaceAllInsensitive, aboutLine, textWithAbout, MATCH_WORD,
  CHAT_WHAT, CHAT_WHAT_LABEL, CHAT_WORDS_MAX, CHAT_SAID, ROUND_HASH, RIOT_ID_SHAPE, chatReportText, scrubChat,
};
