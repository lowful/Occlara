'use strict';

/*
 * ASK COACH (8.5.0): one conversation about one match, named on the chip.
 *
 * The chip is the match this thread is about: the newest of the game when
 * the page is opened from the sidebar, the review "Ask about this match" came
 * from, or whichever the player picks, "No match, general questions"
 * included. Switching starts a new thread under a one line divider, and a
 * question that names another match moves the chip by itself (main decides,
 * services/ask-coach.js). A match a Stop may have left being played is never
 * listed, and asking about it says why, in its game's words (heldLine). The
 * day's questions used is a line of its own, never a coach bubble, and so is
 * every game used (8.7.3), with a button to the Profile page. A reply keeps
 * its paragraphs (pre-line).
 *
 * Every string is the page's i18n keys (shared/i18n.js chat.*), and every
 * sentence of a reply is set as text, never markup.
 */

const $ = (id) => document.getElementById(id);
const threadEl = $('thread');
const introEl = $('intro');
const startersEl = $('starters');
const composer = $('composer');
const inputEl = $('input');
const sendBtn = $('send');
const pickEl = $('match-pick');

// English until the catalogue answers (initI18n); every key below is in
// shared/i18n.js, so this is only what shows if the bridge never does.
const EN = {
  'chat.noMatch': 'No match, general questions', 'chat.matchLabel': 'The match you are asking about',
  'chat.won': 'won', 'chat.lost': 'lost', 'chat.drew': 'drew', 'chat.to': 'to',
  'chat.win': 'win', 'chat.loss': 'loss', 'chat.draw': 'draw', 'chat.match': 'match',
  'chat.divider': 'Now about your {match}', 'chat.dividerNone': 'Now general questions, about no match',
  'chat.walk': 'Walk me through round {n}', 'chat.change': 'What should I change on {agent}?',
  'chat.losing': 'Where am I losing rounds?', 'chat.kit': "How should I use my agent's kit?",
  'chat.trade': 'How do I trade my teammates better?', 'chat.sheriff': 'How do I win more duels with a Sheriff?',
  'chat.workOn': 'What should I work on first?',
  'chat.openRecorded': 'Go through my {match} match with me. What was my most costly mistake, and what should I work on first?',
  'chat.openRiot': "Go through my {map} match with me. What does Riot's record show, and where would you start?",
  'chat.held': "This match may still be going on. Ask Coach can talk about it once Riot's record has it, or in 90 minutes.",
  'chat.heldLol': 'This game may still be going on. Ask Coach can talk about it in 90 minutes, or once a later game is recorded.',
  'chat.cap': "You've used today's questions. Ask Coach is back at {time}.",
  'chat.capTomorrow': "You've used today's questions. Ask Coach is back tomorrow.",
  'chat.locked': 'You have used all your games. Get more games in your Profile or upgrade your plan to ask me about your matches.',
  'chat.openProfile': 'Open Profile',
  'chat.which': '{count} of your last ten matches are on {map}. Which one do you mean? Pick it from the match list above.',
  'chat.noneOnMap': 'None of your last ten matches is on {map}. Pick a match from the list above, or ask about this one.',
  'chat.failed': 'Could not reach your coach right now. Try again in a moment.',
  'chat.midMatch': 'A match is in progress. Ask Coach is back once it ends.',
  'chat.honest': "I couldn't give you an answer I can stand behind for that one. Ask me about a round, a death or your agent in this match.",
  'chat.clipOpen': 'Watch round {n}',
  'chat.clipLabel': 'Your death in round {n}',
  'chat.clipFailed': 'This clip could not be played.',
  'chat.roundPlay': 'Play your clip of round {n}',
  'chat.roundOpen': 'Open round {n} in the review',
  'chat.roundClip': 'Round {n}',
  'chat.report': 'Report this answer',
  'chat.reportTitle': 'What was wrong?',
  'chat.reportFacts': 'A fact was wrong',
  'chat.reportRound': 'Wrong round or match',
  'chat.reportAdvice': 'The advice did not fit',
  'chat.reportOther': 'Something else',
  'chat.reportMore': 'Anything to add (optional)',
  'chat.reportSend': 'Send report',
  'chat.reportCancel': 'Cancel',
  'chat.reportNote': 'Sends Occlara this chat, its ID, the match and what the coach was given for it. Never your Riot ID, and another player\'s name only if you typed it.',
  'chat.reportSent': 'Thanks. This chat is reported, and it will be read.',
  'chat.reportId': 'Report {id}',
  'chat.chatId': 'Chat {id}',
  'chat.copy': 'Copy',
  'chat.copyChat': 'Copy chat ID',
  'chat.copyReport': 'Copy report ID',
  'chat.copied': 'Copied',
};
let tr = (key) => EN[key] || key;
const t = (key) => {
  const v = tr(key);
  return v && v !== key ? v : (EN[key] || key);
};
const say = (key, vars) => t(key).replace(/\{(\w+)\}/g, (all, k) => (vars && vars[k] != null ? String(vars[k]) : ''));
/*
 * THE HELD LINE IN THE HELD REVIEW'S OWN WORDS. Main sends the held review's
 * game with the refusal (ask-coach.js heldOf). Riot's record never links a
 * League review, so a held League game's line never names that way out, and
 * it is a game, not a match.
 */
const heldLine = (game) => t(game === 'lol' ? 'chat.heldLol' : 'chat.held');

let state = { game: null, list: [], chosen: { id: null, how: null }, current: null, starters: null };
let history = [];   // { role: 'user' | 'assistant', content }, since the last divider
let busy = false;
let picker = null;

/*
 * THE CONVERSATION'S IDS (Nov 2026, shared/chat-links.js, feedback.md "A
 * reported chat"). A chat ID is made here when a conversation's first
 * question goes, and a new one after each divider the player makes by moving
 * the chip; the server gives each reply its own ID. Both go with every
 * question, so the server can tie a reply to its conversation, and with a
 * report, so the owner can see what the model was given. The chat ID shows
 * under the composer with a copy button. Nothing of it reaches the screen mid
 * match: the page is sealed then.
 */
const Links = window.OcclaraChatLinks || null;
const freshThread = () => ({ chatId: null, replyIds: [], shown: [] });
let thread = freshThread();
// The round link the player last clicked, sent with the next question about
// that match as the round in focus (ask-coach.js, chat-links.js focusOf).
let clicked = null;

function newChatId() {
  if (!Links) return null;
  try { return Links.newChatId((n) => window.crypto.getRandomValues(new Uint8Array(n))); } catch { return null; }
}

/** The match the chip is on, or null for general questions. */
const chipReview = () => (state.chosen.how === 'none' ? null : state.chosen.id || null);

// ── Naming a match ─────────────────────────────────────────────────────────

/** "Fracture, Jett, won 5 to 1, 13 Oct", in the player's language. */
function label(row) {
  if (!row) return t('chat.noMatch');
  const res = row.result === 'Victory' ? t('chat.won') : row.result === 'Defeat' ? t('chat.lost') : row.result === 'Draw' ? t('chat.drew') : null;
  const score = row.score ? row.score.replace('-', ` ${t('chat.to')} `) : null;
  return [row.map, row.agent, res && score ? `${res} ${score}` : (res || score), row.day].filter(Boolean).join(', ');
}

/** "Split win, 4 Oct", for the divider. */
function noun(row) {
  const what = row.result === 'Victory' ? t('chat.win') : row.result === 'Defeat' ? t('chat.loss') : row.result === 'Draw' ? t('chat.draw') : t('chat.match');
  return [[row.map || row.agent, what].filter(Boolean).join(' '), row.day].filter(Boolean).join(', ');
}

// ── The thread ─────────────────────────────────────────────────────────────

function scrollDown() { threadEl.scrollTop = threadEl.scrollHeight; }

/** At the end of the thread, or where `before` stands: an answer stays in the thread it was asked in. */
function place(el, before) {
  if (before && before.parentNode === threadEl) threadEl.insertBefore(el, before);
  else threadEl.append(el);
}

function addMsg(role, text, opts = {}) {
  introEl.hidden = true;
  const el = document.createElement('div');
  el.className = `msg ${role === 'user' ? 'user' : 'coach'}${opts.error ? ' error' : ''}`;
  const coach = role !== 'user' && !opts.error;
  const clips = coach ? clipsOf(opts.clips) : [];
  const links = coach ? linksOf(opts.meta) : null;
  // A reply's paragraphs are kept: the bubble is pre-line (chat.css), its
  // round links set inline between runs of text, so the text is unchanged.
  if (!clips.length) paintText(el, text, links);
  else paintWithClips(el, text, clips, links);
  if (coach && opts.meta && opts.meta.reportable) el.append(actionsFor(el, opts.meta));
  place(el, opts.before);
  scrollDown();
  return el;
}

/*
 * THE ROUND LINKS (Nov 2026, the player: "make the clips links ... so the user
 * can click the round to see what the coach is talking about"). In a reply
 * about a match, every "round 13", "rounds 4 and 7" and "R5" of a round the
 * match has is a link (shared/chat-links.js roundSegments): clicked, it plays
 * that round's clip when this PC keeps one, in the review's own clip player
 * under the reply, else main opens the match's review at that round's row
 * (CHAT_ROUND). "13 kills" never links. Main decides, never mid match.
 */
function linksOf(meta) {
  if (!Links || !meta || typeof meta.reviewId !== 'string' || !meta.reviewId || !Array.isArray(meta.rounds) || !meta.rounds.length) return null;
  return { reviewId: meta.reviewId, rounds: meta.rounds.filter((n) => Number.isInteger(n)), clips: new Set((meta.clipRounds || []).filter((n) => Number.isInteger(n))) };
}

/** Text and its round links into an element, every run set as text; `host` the reply a clip goes under. */
function paintText(el, text, links, host) {
  const segs = links ? Links.roundSegments(String(text || ''), links.rounds) : null;
  if (!segs || !segs.some((s) => s.round)) { el.textContent = text; return; }
  for (const s of segs) el.append(s.round ? roundLink(host || el, s, links) : document.createTextNode(s.text));
}

function roundLink(msgEl, seg, links) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'round-link';
  b.dataset.round = String(seg.round);
  b.textContent = seg.text;
  const what = say(links.clips.has(seg.round) ? 'chat.roundPlay' : 'chat.roundOpen', { n: seg.round });
  b.title = what;
  b.setAttribute('aria-label', `${seg.text}, ${what}`);
  b.addEventListener('click', () => openRound(msgEl, links, seg.round));
  return b;
}

async function openRound(msgEl, links, round) {
  clicked = { reviewId: links.reviewId, round };
  let res = null;
  try { res = await window.occlara.openRound(links.reviewId, round); } catch { res = null; }
  if (res && res.ok && res.clip) showRoundClip(msgEl, res.clip);
}

/** A round's clip under the reply, in the review's own clip player: played, never before a click. */
function showRoundClip(msgEl, clip) {
  if (!clip || typeof clip.url !== 'string' || !CLIP_URL.test(clip.url) || !Number.isInteger(clip.round)) return;
  // The reply's own capsule of that round counts too (clipCard): still a
  // capsule, it opens as its click would, so one clip has one player.
  const had = msgEl.querySelector(`.chat-clip[data-round="${clip.round}"]`);
  if (had) {
    const capsule = had.querySelector('.chat-clip-open');
    const v = had.querySelector('video');
    if (!v && capsule) capsule.click();
    else if (v && typeof v.play === 'function') { const p = v.play(); if (p && typeof p.catch === 'function') p.catch(() => {}); }
    if (typeof had.scrollIntoView === 'function') had.scrollIntoView({ block: 'nearest' });
    return;
  }
  if (!window.ClipPlayer || typeof window.ClipPlayer.create !== 'function') return;
  const box = document.createElement('div');
  box.className = 'chat-clip';
  box.dataset.round = String(clip.round);
  const cap = document.createElement('p');
  cap.className = 'chat-clip-cap';
  cap.textContent = say('chat.clipLabel', { n: clip.round });
  const p = window.ClipPlayer.create({ url: clip.url, death: typeof clip.death === 'number' ? clip.death : null, frames: clip.frames || null, label: cap.textContent });
  box.append(cap, p.el);
  const actions = msgEl.querySelector('.msg-actions');
  if (actions) msgEl.insertBefore(box, actions); else msgEl.append(box);
  const played = p.video && typeof p.video.play === 'function' ? p.video.play() : null;
  if (played && typeof played.catch === 'function') played.catch(() => { cap.textContent = t('chat.clipFailed'); cap.classList.add('bad'); });
}

// ── Report this answer ─────────────────────────────────────────────────────

const ICON_FLAG = 'M6 20.5V4.5M6 4.5h10.5l-2.2 4 2.2 4H6';
const ICON_COPY = ['M9 9h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H11a2 2 0 0 1-2-2z', 'M5 15H4a1 1 0 0 1-1-1V5a2 2 0 0 1 2-2h9a1 1 0 0 1 1 1v1'];

function icon(paths, size) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size || 16));
  svg.setAttribute('height', String(size || 16));
  svg.setAttribute('aria-hidden', 'true');
  for (const d of [].concat(paths)) {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}

/*
 * A QUIET REPORT CONTROL ON EACH COACH REPLY (Nov 2026, feedback.md "A
 * reported chat"): the flag of Report a problem, seen on hover or focus, a
 * button the keyboard reaches. It opens a short sheet under the reply, "What
 * was wrong?" and optional words, and sends the chat ID, the reply IDs, this
 * conversation as shown and the match through Report a problem's path
 * (CHAT_REPORT). The player gets a short report ID to paste in Discord.
 */
function actionsFor(msgEl, meta) {
  const row = document.createElement('div');
  row.className = 'msg-actions';
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'msg-act';
  b.title = t('chat.report');
  b.setAttribute('aria-label', t('chat.report'));
  b.append(icon(ICON_FLAG, 15));
  b.addEventListener('click', () => openReport(msgEl, meta, b));
  row.append(b);
  return row;
}

const WHAT = [['facts', 'chat.reportFacts'], ['round', 'chat.reportRound'], ['advice', 'chat.reportAdvice'], ['other', 'chat.reportOther']];

// The sheet open under each reply, so a second press goes back to it.
const REPORTS = new WeakMap();

function openReport(msgEl, meta, opener) {
  const had = REPORTS.get(msgEl);
  if (had && had.parentNode) {
    const first = had.querySelector('.chat-report-choice') || had.querySelector('.chat-report-copy');
    if (first) first.focus();
    return;
  }
  const sheet = document.createElement('div');
  sheet.className = 'chat-report';
  sheet.setAttribute('role', 'group');
  sheet.setAttribute('aria-label', t('chat.reportTitle'));
  const title = document.createElement('p');
  title.className = 'chat-report-title';
  title.textContent = t('chat.reportTitle');
  const choices = document.createElement('div');
  choices.className = 'chat-report-choices';
  choices.setAttribute('role', 'radiogroup');
  choices.setAttribute('aria-label', t('chat.reportTitle'));
  let chosen = null;
  const buttons = WHAT.map(([id, key]) => {
    const c = document.createElement('button');
    c.type = 'button';
    c.className = 'chat-report-choice';
    c.dataset.what = id;
    c.setAttribute('role', 'radio');
    c.setAttribute('aria-checked', 'false');
    c.textContent = t(key);
    c.addEventListener('click', () => pick(id));
    choices.append(c);
    return c;
  });
  const more = document.createElement('textarea');
  more.className = 'chat-report-more';
  more.rows = 2;
  more.maxLength = 1000;
  more.placeholder = t('chat.reportMore');
  more.setAttribute('aria-label', t('chat.reportMore'));
  const note = document.createElement('p');
  note.className = 'chat-report-note';
  note.textContent = t('chat.reportNote');
  const row = document.createElement('div');
  row.className = 'chat-report-row';
  const sendB = document.createElement('button');
  sendB.type = 'button';
  sendB.className = 'btn btn-primary sm chat-report-send';
  sendB.textContent = t('chat.reportSend');
  sendB.disabled = true;
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'btn btn-link sm chat-report-cancel';
  cancel.textContent = t('chat.reportCancel');
  const said = document.createElement('p');
  said.className = 'chat-report-said';
  said.setAttribute('aria-live', 'polite');
  row.append(sendB, cancel);
  sheet.append(title, choices, more, note, row, said);

  // One report at a time (9.2.3): another choice clicked while it was going
  // freed Send, and a second press sent it twice.
  let sending = false;
  function pick(id) {
    chosen = id;
    for (const c of buttons) c.setAttribute('aria-checked', c.dataset.what === id ? 'true' : 'false');
    sendB.disabled = sending;
  }
  function close() {
    sheet.remove();
    REPORTS.delete(msgEl);
    if (opener && typeof opener.focus === 'function') opener.focus();
  }
  cancel.addEventListener('click', close);
  sheet.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); close(); return; }
    const at = buttons.indexOf(document.activeElement);
    if (at >= 0 && (e.key === 'ArrowRight' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowUp')) {
      e.preventDefault();
      const to = buttons[(at + (e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : buttons.length - 1)) % buttons.length];
      to.focus();
      pick(to.dataset.what);
    }
  });
  sendB.addEventListener('click', async () => {
    if (!chosen || sending || sendB.disabled) return;
    sending = true;
    sheet.inert = true;
    sendB.disabled = true;
    said.textContent = '';
    const own = meta.thread || thread;
    let res = null;
    try {
      res = await window.occlara.report({
        what: chosen, text: more.value, chatId: own.chatId, replyIds: own.replyIds.slice(),
        reported: meta.replyId || null, conversation: own.shown.slice(), reviewId: meta.reviewId || null,
      });
    } catch { res = null; }
    sending = false;
    sheet.inert = false;
    if (res && res.ok) {
      sent(sheet, res);
      if (opener) { opener.disabled = true; opener.classList.add('reported'); }
    } else {
      said.textContent = (res && res.said) || t('chat.failed');
      sendB.disabled = false;
      sendB.focus();
    }
  });
  msgEl.after(sheet);
  REPORTS.set(msgEl, sheet);
  scrollDown();
  buttons[0].focus();
}

/** The sheet once sent: the thanks, and the short report ID with its copy button. */
function sent(sheet, res) {
  const short = typeof res.short === 'string' && /^[0-9a-f]{8}$/.test(res.short) ? res.short : null;
  const line = document.createElement('p');
  line.className = 'chat-report-done';
  line.textContent = (res && res.said) || t('chat.reportSent');
  sheet.replaceChildren(line);
  sheet.classList.add('done');
  if (short) {
    const idRow = document.createElement('div');
    idRow.className = 'chat-report-idrow';
    const id = document.createElement('span');
    id.className = 'chat-report-id';
    id.textContent = say('chat.reportId', { id: short });
    idRow.append(id, copyButton(short, 'chat.copyReport', 'chat-report-copy'));
    sheet.append(idRow);
    const c = sheet.querySelector('.chat-report-copy');
    if (c) c.focus();
  }
}

/** A quiet copy button: main writes the ID to the clipboard (CHAT_COPY), and it says Copied for a moment. */
function copyButton(text, labelKey, cls) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = `id-copy ${cls || ''}`.trim();
  b.title = t(labelKey);
  b.setAttribute('aria-label', t(labelKey));
  b.append(icon(ICON_COPY, 13));
  const done = document.createElement('span');
  done.className = 'id-copied';
  done.setAttribute('aria-live', 'polite');
  b.addEventListener('click', async () => {
    let r = null;
    try { r = await window.occlara.copy(text); } catch { r = null; }
    if (r && r.ok) {
      done.textContent = t('chat.copied');
      setTimeout(() => { done.textContent = ''; }, 1600);
    }
  });
  const wrap = document.createElement('span');
  wrap.className = 'id-copy-wrap';
  wrap.append(b, done);
  return wrap;
}

/** The chat ID under the composer, with its copy button, once the conversation has one. */
function paintFoot() {
  const foot = $('chat-foot');
  if (!foot) return;
  const id = thread.chatId;
  foot.hidden = !id;
  foot.replaceChildren();
  if (!id) return;
  const label = document.createElement('span');
  label.className = 'chat-foot-id';
  label.textContent = say('chat.chatId', { id });
  foot.append(label, copyButton(id, 'chat.copyChat', 'chat-foot-copy'));
}

/*
 * THE PLAYER'S CLIPS IN A REPLY. The coach may attach the clip of a death it
 * talks about (server chat-clips.js, main's ask-coach.js clipsFor): each one
 * is a round of the match on the chip whose clip main found on this PC, and
 * goes under the paragraph that talks about it. Nothing loads and nothing
 * plays until the player clicks: the capsule then becomes the review's own
 * clip player (review/clip-player.js, the Moments page's too), 1x, 0.5x and
 * 0.25x, the death marked. Never autoplay, and nothing of it mid match: the
 * question is refused then, the page is sealed, and a hidden page pauses
 * every clip (clip-player.js).
 */
const CLIP_URL = /^occlara-clip:\/\/review\/[^/\s]+\/[^/\s]+$/;

/** The clips main handed over, three at most, one a round, each a clip URL. */
function clipsOf(list) {
  const seen = new Set();
  return (Array.isArray(list) ? list : []).filter((c) => {
    if (!c || !Number.isInteger(c.round) || !Number.isInteger(c.para) || c.para < 0) return false;
    if (typeof c.url !== 'string' || !CLIP_URL.test(c.url) || seen.has(c.round)) return false;
    seen.add(c.round);
    return true;
  }).slice(0, 3);
}

/** A reply's paragraphs, each its own text, with the clips under theirs. */
function paintWithClips(el, text, clips, links) {
  el.classList.add('with-clips');
  const paras = String(text || '').split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  paras.forEach((para, i) => {
    const p = document.createElement('p');
    p.className = 'msg-para';
    paintText(p, para, links, el);
    el.append(p);
    for (const c of clips) if (c.para === i) el.append(clipCard(c));
  });
}

/** A capsule naming the round, the clip's player once it is clicked. */
function clipCard(c) {
  const box = document.createElement('div');
  box.className = 'chat-clip';
  // Its round, so a round link to it opens this one (showRoundClip), never a second player.
  box.dataset.round = String(c.round);
  const open = document.createElement('button');
  open.type = 'button';
  open.className = 'chat-clip-open';
  open.setAttribute('aria-label', say('chat.clipOpen', { n: c.round }));
  const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  icon.setAttribute('viewBox', '0 0 24 24');
  icon.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', 'M8 5.5v13l10.5-6.5z');
  icon.append(path);
  const words = document.createElement('span');
  words.textContent = say('chat.clipOpen', { n: c.round });
  open.append(icon, words);
  open.addEventListener('click', () => {
    if (!window.ClipPlayer || typeof window.ClipPlayer.create !== 'function') return;
    const p = window.ClipPlayer.create({ url: c.url, death: c.death, frames: c.frames || null, label: say('chat.clipLabel', { n: c.round }) });
    const cap = document.createElement('p');
    cap.className = 'chat-clip-cap';
    cap.textContent = say('chat.clipLabel', { n: c.round });
    box.replaceChildren(cap, p.el);
    const played = p.video && typeof p.video.play === 'function' ? p.video.play() : null;
    if (played && typeof played.catch === 'function') {
      played.catch(() => { cap.textContent = t('chat.clipFailed'); cap.classList.add('bad'); });
    }
  });
  box.append(open);
  return box;
}

/** A line of its own, never a bubble: the cap, the hold, a match in progress. */
function addLine(kind, text, opts = {}) {
  const el = document.createElement('p');
  el.className = `chat-line ${kind}`;
  el.textContent = text;
  place(el, opts.before);
  scrollDown();
  return el;
}

/*
 * EVERY GAME USED (8.7.3): the server answers no question for an account with
 * no games left. Said calmly as a line, never a bubble or an error, with the
 * way to the Profile page, where games are bought. Never mid match: main
 * refuses the question before it is sent, and the Profile page is sealed then.
 */
function addLocked(opts = {}) {
  const el = addLine('cap', t('chat.locked'), opts);
  if (window.occlara && typeof window.occlara.go === 'function') {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn btn-ghost sm chat-line-action';
    b.textContent = t('chat.openProfile');
    b.addEventListener('click', () => window.occlara.go('profile'));
    el.append(b);
  }
  return el;
}

function showTyping() {
  const el = document.createElement('div');
  el.className = 'typing';
  for (let i = 0; i < 3; i++) el.append(document.createElement('i'));
  threadEl.append(el);
  scrollDown();
  return el;
}

/** A new thread under a divider: the match named, the starters again. */
function newThread(row, before) {
  history = [];
  // A new conversation: its own chat ID once its first question goes.
  thread = freshThread();
  clicked = null;
  paintFoot();
  const line = document.createElement('div');
  line.className = 'chat-divider';
  line.setAttribute('role', 'separator');
  const text = document.createElement('span');
  text.textContent = row ? say('chat.divider', { match: noun(row) }) : t('chat.dividerNone');
  line.append(text);
  if (before && before.parentNode === threadEl) threadEl.insertBefore(line, before);
  else threadEl.append(line);
  if (!before) {
    threadEl.append(introEl);
    introEl.hidden = false;
  }
  scrollDown();
  return line;
}

// ── Starters, from the match on the chip ───────────────────────────────────

// Each is a ghost capsule holding the question alone (8.7): the icons that
// led them went, the words are the whole of it.

/**
 * The questions the page offers for the match on the chip, or for no match.
 * Never an economy question: the server answers one with its fixed scope line
 * and no model call (chat-prompt.js outOfScope, the owner's rule of 9 Nov), so
 * a starter about saving was refused by the coach that offered it.
 */
function starterTexts() {
  const s = state.starters;
  if (!state.current || !s) return [t('chat.kit'), t('chat.trade'), t('chat.sheriff')];
  if (s.lol) return [s.agent ? say('chat.change', { agent: s.agent }) : null, t('chat.workOn')].filter(Boolean);
  return [s.walk ? say('chat.walk', { n: s.walk }) : null, s.agent ? say('chat.change', { agent: s.agent }) : null, t('chat.losing')].filter(Boolean);
}

function paintStarters() {
  startersEl.replaceChildren();
  starterTexts().forEach((text) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'starter';
    b.textContent = text;
    b.addEventListener('click', () => send(text));
    startersEl.append(b);
  });
}

// ── The chip ───────────────────────────────────────────────────────────────

function paintPicker() {
  if (!window.Dropdown || !pickEl) return;
  const options = state.list.map((r) => ({ value: r.id, label: label(r) }));
  options.push({ value: 'none', label: t('chat.noMatch') });
  if (!picker) {
    picker = window.Dropdown.create(pickEl, { options, label: t('chat.matchLabel'), onChange: (v) => choose(v) });
  } else {
    picker.setOptions(options, true);
  }
  picker.setValue(state.chosen.how === 'none' ? 'none' : (state.chosen.id || 'none'));
}

/*
 * An answer main could not give (safeHandle's { ok: false } for a throw, or
 * none) is not taken (after 9.2.2): the chip, the starters and the thread stay
 * as they were. Taken as a list with nothing in it, the chip said "No match,
 * general questions" over a thread about one, and the next question went with
 * no match, which main answered about the match it still had picked.
 * @returns whether it was taken
 */
function take(res) {
  if (!res || res.ok === false || !Array.isArray(res.list)) return false;
  state = {
    game: res.game || null,
    list: res.list.filter(Boolean),
    chosen: res.chosen && typeof res.chosen === 'object' ? res.chosen : { id: null, how: null },
    current: res.current || null,
    starters: res.starters || null,
  };
  paintPicker();
  paintStarters();
  return true;
}

async function loadMatches() {
  try { return take(await window.occlara.getMatches()); } catch { return false; /* the chip stays as it was */ }
}

/** The player moved the chip: a new thread about that match. */
async function choose(id) {
  let res = null;
  try { res = await window.occlara.setMatch(id === 'none' ? 'none' : id); } catch { /* not moved */ }
  if (take(res)) newThread(state.current);
  else paintPicker();   // back on the match the thread is still about
}

// ── A question ─────────────────────────────────────────────────────────────

const clock = (at) => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

async function send(text) {
  if (busy) return;
  const q = String(text || '').trim();
  if (!q) return;
  busy = true;
  sendBtn.disabled = true;
  inputEl.value = '';

  const bubble = addMsg('user', q);
  history.push({ role: 'user', content: q });
  // THE ANSWER STAYS IN THE THREAD IT WAS ASKED IN. The chip can move while a
  // reply is on its way, and the answer about the match before landed under
  // the new match's divider and in its thread (the verifier's probe, 15 Oct):
  // it goes where the typing dots stood, into the thread that asked it.
  let own = history;
  // And its IDs with it: the conversation's chat ID, made with its first question.
  let ownThread = thread;
  if (!ownThread.chatId) { ownThread.chatId = newChatId(); paintFoot(); }
  ownThread.shown.push({ role: 'user', text: q });
  // The round link clicked since the last question, when it is of this match.
  const focus = clicked && clicked.reviewId === chipReview() ? clicked.round : null;
  clicked = null;
  const typing = showTyping();
  let res = null;
  try {
    res = await window.occlara.sendChat(history.slice(-12), { reviewId: state.chosen.how === 'none' ? 'none' : state.chosen.id,
      ...(ownThread.chatId ? { chatId: ownThread.chatId, replies: ownThread.replyIds.slice(-24) } : {}), ...(focus ? { focus } : {}) });
  } catch { res = null; }
  const at = { before: typing };
  try {
    if (res && res.ok && res.reply) {
      // The question named another match: the chip moved with it, and the
      // thread starts again above the question, the same conversation.
      if (res.moved && res.match) {
        // Main moved it whatever the list says: unread, the chip goes by the answer.
        if (!(await loadMatches()) && res.match.id) {
          state = { ...state, chosen: { id: res.match.id, how: 'picked' }, current: res.match, starters: null };
          paintPicker();
          paintStarters();
        }
        newThread(res.match, bubble);
        history = [{ role: 'user', content: q }];
        own = history;
        thread.chatId = ownThread.chatId;
        thread.shown.push({ role: 'user', text: q });
        ownThread = thread;
        paintFoot();
      }
      const reply = res.honest ? t('chat.honest') : res.reply;
      const replyId = Links && Links.isReplyId(res.replyId) ? res.replyId : null;
      addMsg('assistant', reply, { ...at, clips: res.honest ? null : res.clips,
        meta: { reportable: true, replyId, thread: ownThread,
          reviewId: typeof res.reviewId === 'string' ? res.reviewId : (res.match && res.match.id) || null,
          rounds: res.honest ? null : res.rounds, clipRounds: res.clipRounds } });
      own.push({ role: 'assistant', content: reply });
      ownThread.shown.push({ role: 'coach', text: reply, ...(replyId ? { replyId } : {}) });
      if (replyId) ownThread.replyIds.push(replyId);
    } else if (res && res.ok && res.which) {
      const reply = say('chat.which', { count: res.which.count, map: res.which.map });
      addMsg('assistant', reply, at);
      own.push({ role: 'assistant', content: reply });
      ownThread.shown.push({ role: 'coach', text: reply });
    } else if (res && res.ok && res.none) {
      const reply = say('chat.noneOnMap', { map: res.none.map });
      addMsg('assistant', reply, at);
      own.push({ role: 'assistant', content: reply });
      ownThread.shown.push({ role: 'coach', text: reply });
    } else {
      own.pop();
      const kind = res && res.kind;
      if (kind === 'chat-daily') addLine('cap', res.resetsAt ? say('chat.cap', { time: clock(res.resetsAt) }) : t('chat.capTomorrow'), at);
      else if (kind === 'chat-cap') addLocked(at);
      else if (kind === 'held') addLine('held', heldLine(res.game), at);
      else if (kind === 'mid-match') addLine('note', t('chat.midMatch'), at);
      else addMsg('assistant', (res && res.error) || t('chat.failed'), { error: true, ...at });
    }
  } finally {
    typing.remove();
    busy = false;
    sendBtn.disabled = false;
    inputEl.focus();
  }
}

composer.addEventListener('submit', (e) => { e.preventDefault(); send(inputEl.value); });

// ── "Ask about this match" ─────────────────────────────────────────────────

/*
 * The seed "Ask about this match" leaves (CHAT_SEED), taken once: the page
 * opens on that match and asks its opening question, a recorded review's
 * "most costly mistake", a review graded from Riot's record alone its own,
 * or a round's walk through. A match that may still be going on says so.
 */
async function checkSeed() {
  let seed = null;
  try { seed = await window.occlara.getSeed(); } catch { seed = null; }
  if (!seed || busy) return;
  await loadMatches();
  if (seed.held) { addLine('held', heldLine(seed.game)); return; }
  const q = seed.round ? say('chat.walk', { n: seed.round })
    : seed.riotOnly ? say('chat.openRiot', { map: seed.map || seed.title })
      : say('chat.openRecorded', { match: seed.title || 'last' });
  send(q);
}

// A newer review moves "newest"; a match picked by hand stays picked.
if (window.occlara && typeof window.occlara.onReviews === 'function') {
  window.occlara.onReviews(async () => {
    const was = state.chosen.id;
    const newest = state.chosen.how === 'newest';
    await loadMatches();
    if (newest && was && state.chosen.id !== was && history.length) newThread(state.current);
  });
}
if (window.occlara && typeof window.occlara.onGame === 'function') {
  window.occlara.onGame(async (g) => {
    let got = false;
    try { got = take(await window.occlara.setMatch(null)); } catch { /* asked again below */ }
    // Neither read: another game's match is never kept under this one's name.
    // 'none' is what the next question goes with, so main answers about no match.
    if (!got && !(await loadMatches())) take({ game: g && g.id, list: [], chosen: { id: null, how: 'none' }, current: null, starters: null });
    if (history.length) newThread(state.current);
  });
}

window.addEventListener('focus', () => { checkSeed(); });

// A page of the main window has no window of its own to close.
$('close').addEventListener('click', () => {
  if (!(window.occlaraEmbedded && window.occlaraEmbedded())) window.close();
});

(async () => {
  if (window.initI18n) {
    try {
      const bound = await window.initI18n(() => { paintPicker(); paintStarters(); });
      if (typeof bound === 'function') tr = bound;
    } catch { /* English */ }
  }
  await loadMatches();
  await checkSeed();
  inputEl.focus();
})();
console.log('[chat] ready');
