'use strict';

const crypto = require('crypto');
const F = require('../../shared/feedback');
const Links = require('../../shared/chat-links');

/**
 * REPORT A PROBLEM, main's half (docs/claude/feedback.md). The page asks
 * three things, each refused mid match or while the window is sealed:
 *
 *   info()          what a report will carry, for the page's note: the
 *                   version, Windows, the game and the last review's line.
 *                   Null mid match.
 *   prepare(file)   one picture the player picked, pasted or dropped:
 *                   { type, size, bytes }. Checked (PNG, JPG or WebP, at most
 *                   20 MB, its bytes really an image), downscaled to at most
 *                   1600 px on its long side and recompressed to JPEG HERE,
 *                   then held under a token until it is sent. The page gets
 *                   the token and a small preview, never the bytes back.
 *                   A WebP arrives as the PNG the page drew it to, since
 *                   nativeImage reads PNG and JPEG only.
 *   send(report)    { kind, text, tokens, withReview }: the words scrubbed of
 *                   the Riot ID, any licence key and any email, the pictures
 *                   held, the version, Windows, the game, and the last
 *                   review's id and its match by its words (the words' first
 *                   line) only when the player ticked it, POSTed to
 *                   /api/feedback with the account's own auth.
 *
 * Built with its effects passed in, so test-feedback.js drives it.
 *
 * @param deps.api          api-client.js ({ post })
 * @param deps.auth         () => headers, account-service.js auth()
 * @param deps.nativeImage  electron's nativeImage (or a fake)
 * @param deps.busy()       true mid match or while the window is sealed
 * @param deps.version      the running version
 * @param deps.osLine()     "Windows 11 Home 10.0.26200"
 * @param deps.game()       'valorant' | 'lol'
 * @param deps.lastReview() the newest library row of the game, or null
 * @param deps.riotId()     the stored Riot ID, only to take it out of the words
 * @param deps.email()      the account's email, only to take it out of the words
 * @param deps.gameLabel()  the game's name as the page shows it
 * @param deps.signedIn()   whether a report would carry any auth at all (may be async)
 * @param deps.chatMatch(reviewId)  a reported chat's match: { reviewId, map, agent, mode, result, score, day, matchId } or null
 *                   (ask-coach.js reportMatch; matchId, Riot's, only for the server's name set lookup)
 */
const ROUTE = '/api/feedback';
const SEND_MS = 30000;
// Pictures held for a page that has not sent yet: more than the three a
// report takes, so a picture swapped out does not push a kept one out.
const MAX_HELD = 9;

function createFeedback(deps) {
  const d = deps || {};
  const log = d.log || (() => {});
  const held = new Map();   // token -> { jpeg, at }
  const busy = () => !!(d.busy && d.busy());

  async function info() {
    if (busy()) return null;
    let signed = false;
    try { signed = !!(await (d.signedIn ? d.signedIn() : false)); } catch { signed = false; }
    // Asked again after the wait: a match may have started meanwhile.
    if (busy()) return null;
    let row = null;
    try { row = d.lastReview ? d.lastReview() : null; } catch { row = null; }
    return {
      version: d.version || 'unknown',
      os: safe(d.osLine) || 'Windows',
      game: safe(d.game) || null,
      gameLabel: safe(d.gameLabel) || null,
      review: F.reviewLine(row),
      signedIn: signed,
      limits: { min: F.TEXT_MIN, max: F.TEXT_MAX, images: F.MAX_IMAGES, fileBytes: F.FILE_MAX_BYTES, types: F.FILE_TYPES.slice() },
      kinds: F.KINDS.map((id) => ({ id, label: F.KIND_LABEL[id] })),
      whatIsSent: F.WHAT_IS_SENT,
      neverSent: F.NEVER_SENT,
      said: { ...F.SAID },
    };
  }

  function prepare(file) {
    if (busy()) return said(false, 'match');
    const f = file && typeof file === 'object' ? file : {};
    if (!F.FILE_TYPES.includes(f.type)) return said(false, 'type');
    if (!(Number(f.size) > 0) || Number(f.size) > F.FILE_MAX_BYTES) return said(false, 'size');
    const buf = toBuffer(f.bytes);
    // A WebP drawn to PNG by the page can be larger than the file it came
    // from, never by this much.
    if (!buf || !buf.length || buf.length > F.FILE_MAX_BYTES * 4) return said(false, 'size');
    if (!looksLikeImage(buf)) return said(false, 'type');
    if (!d.nativeImage) return said(false, 'image');
    let img;
    try { img = d.nativeImage.createFromBuffer(buf); } catch { img = null; }
    if (!img || img.isEmpty()) return said(false, 'image');
    const { width, height } = img.getSize();
    if (!(width > 0) || !(height > 0)) return said(false, 'image');
    const scale = Math.min(1, F.LONG_SIDE / Math.max(width, height));
    const w = Math.max(1, Math.round(width * scale));
    const h = Math.max(1, Math.round(height * scale));
    const out = scale < 1 ? img.resize({ width: w, height: h, quality: 'good' }) : img;
    let jpeg = out.toJPEG(F.JPEG_QUALITY);
    if (jpeg.length > F.SEND_MAX_BYTES) jpeg = out.toJPEG(F.JPEG_QUALITY_SMALLER);
    if (!jpeg || !jpeg.length || jpeg.length > F.SEND_MAX_BYTES) return said(false, 'size');
    const token = crypto.randomUUID();
    held.set(token, { jpeg, at: Date.now() });
    while (held.size > MAX_HELD) held.delete(held.keys().next().value);
    const ph = Math.min(F.PREVIEW_HEIGHT, h);
    const pw = Math.max(1, Math.round(w * (ph / h)));
    const small = ph < h ? out.resize({ width: pw, height: ph, quality: 'good' }) : out;
    const preview = `data:image/jpeg;base64,${small.toJPEG(80).toString('base64')}`;
    return { ok: true, token, width: w, height: h, bytes: jpeg.length, preview };
  }

  /** A held picture the page took away again. */
  function drop(token) {
    held.delete(String(token || ''));
    return { ok: true };
  }

  async function send(report) {
    if (busy()) return said(false, 'match');
    const r = report && typeof report === 'object' ? report : {};
    if (!F.KINDS.includes(r.kind)) return said(false, 'kind');
    const raw = typeof r.text === 'string' ? r.text.trim() : '';
    if (raw.length < F.TEXT_MIN) return said(false, 'short');
    if (raw.length > F.TEXT_MAX) return said(false, 'long');
    const tokens = Array.isArray(r.tokens) ? r.tokens.map(String) : [];
    if (tokens.length > F.MAX_IMAGES) return said(false, 'many');
    const pictures = tokens.map((t) => held.get(t)).filter(Boolean);
    if (pictures.length !== tokens.length) return said(false, 'image');
    const words = F.scrubText(raw, { riotId: safe(d.riotId), email: safe(d.email) });
    let row = null;
    if (r.withReview === true) { try { row = d.lastReview ? d.lastReview() : null; } catch { row = null; } }
    // ATTACH IT (the review of 9.2.2): the review's id means nothing off this
    // PC, so its match goes by its words too (feedback.js aboutLine), at the
    // head of the report's words when the whole fits the server's 4,000, and
    // left out when it does not, the words never cut for it (textWithAbout).
    const text = F.textWithAbout(words, row ? F.aboutLine(matchLabel(row)) : null);
    const body = {
      kind: r.kind,
      text,
      version: d.version,
      os: safe(d.osLine) || null,
      game: safe(d.game) || null,
      reviewId: row && row.id ? String(row.id) : null,
      images: pictures.map((p) => ({ type: 'image/jpeg', data: p.jpeg.toString('base64') })),
    };
    // Asked once more right before it leaves: a match may have started.
    if (busy()) return said(false, 'match');
    let res;
    try {
      res = await d.api.post(ROUTE, body, d.auth, SEND_MS);
    } catch {
      return said(false, 'unreachable');
    }
    if (res && res.ok && res.data && typeof res.data.id === 'string') {
      for (const t of tokens) held.delete(t);
      log(`[feedback] report sent (${r.kind}, ${pictures.length} picture${pictures.length === 1 ? '' : 's'})`);
      return { ok: true, id: res.data.id, said: F.SAID.sent };
    }
    const error = F.errorOfStatus(res && res.status);
    log(`[feedback] report refused (${res ? res.status : 'no answer'})`);
    return said(false, error);
  }

  /*
   * A REPORTED ASK COACH CHAT (feedback.md, "A reported chat"): the Report
   * control on a coach reply. { what, text, chatId, replyIds, reported,
   * conversation: [{ role, text, replyId? }], reviewId }. The same path as a
   * report: refused mid match or sealed, the player's account's own auth, the
   * words and every message scrubbed (the stored Riot ID, the email, a key,
   * any email, a Riot ID's shape), the match named by its map, agent, result,
   * score and day (deps.chatMatch), never a player's name. Kind 'coaching'.
   */
  async function sendChat(report) {
    if (busy()) return said(false, 'match');
    const r = report && typeof report === 'object' ? report : {};
    if (!F.CHAT_WHAT.includes(r.what)) return chatSaid('what');
    const words = typeof r.text === 'string' ? r.text.trim() : '';
    if (words.length > F.CHAT_WORDS_MAX) return chatSaid('long');
    if (!Links.isChatId(r.chatId)) return said(false, 'invalid');
    const who = { riotId: safe(d.riotId), email: safe(d.email) };
    const replyIds = [...new Set((Array.isArray(r.replyIds) ? r.replyIds : []).filter(Links.isReplyId))].slice(-24);
    const conversation = (Array.isArray(r.conversation) ? r.conversation : []).slice(-30).map((m) => ({
      role: m && m.role === 'coach' ? 'coach' : 'user',
      text: F.scrubChat(String((m && m.text) || ''), who).slice(0, 4000),
      ...(m && Links.isReplyId(m.replyId) ? { replyId: m.replyId } : {}),
    })).filter((m) => m.text.trim());
    // The newest messages first, under the server's 40,000 characters a conversation.
    let room = 36000;
    for (let i = conversation.length - 1; i >= 0; i--) {
      room -= conversation[i].text.length;
      if (room < 0) { conversation.splice(0, i + 1); break; }
    }
    let match = null;
    if (typeof r.reviewId === 'string' && r.reviewId) {
      try { match = d.chatMatch ? d.chatMatch(r.reviewId) : null; } catch { match = null; }
    }
    const body = {
      kind: 'coaching',
      text: F.chatReportText(r.what, F.scrubChat(words, who)),
      version: d.version,
      os: safe(d.osLine) || null,
      game: safe(d.game) || null,
      reviewId: match && match.reviewId ? String(match.reviewId) : null,
      images: [],
      chat: { chatId: r.chatId, replyIds, what: r.what, reported: Links.isReplyId(r.reported) ? r.reported : null, conversation, match },
    };
    if (busy()) return said(false, 'match');
    let res;
    try {
      res = await d.api.post(ROUTE, body, d.auth, SEND_MS);
    } catch {
      return said(false, 'unreachable');
    }
    if (res && res.ok && res.data && typeof res.data.id === 'string') {
      log(`[feedback] an Ask Coach chat reported (${r.what}, ${replyIds.length} repl${replyIds.length === 1 ? 'y' : 'ies'})`);
      return { ok: true, id: res.data.id, short: res.data.id.slice(0, 8), said: F.CHAT_SAID.sent };
    }
    const error = F.errorOfStatus(res && res.status);
    log(`[feedback] an Ask Coach report refused (${res ? res.status : 'no answer'})`);
    return said(false, error);
  }

  return { info, prepare, drop, send, sendChat, _held: held };
}

function chatSaid(error) {
  return { ok: false, error, said: F.CHAT_SAID[error] || F.SAID.invalid };
}

function said(ok, error) {
  return { ok, error, said: F.SAID[error] || F.SAID.invalid };
}

function safe(fn) {
  try { return typeof fn === 'function' ? fn() : null; } catch { return null; }
}

/**
 * A library row's match in fields (chat-context.js labelOf, the words a
 * reported chat's match is named by), or null. Required here, not at the top:
 * it is read only when a report is sent with its review.
 */
function matchLabel(row) {
  try { return require('../../shared/chat-context').labelOf(row); } catch { return null; }
}

function toBuffer(b) {
  if (!b) return null;
  if (Buffer.isBuffer(b)) return b;
  if (b instanceof Uint8Array) return Buffer.from(b.buffer, b.byteOffset, b.byteLength);
  if (b instanceof ArrayBuffer) return Buffer.from(b);
  return null;
}

/** PNG or JPEG by its first bytes: what nativeImage reads. */
function looksLikeImage(buf) {
  if (buf.length < 8) return false;
  if (buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) return true;
  return buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47;
}

module.exports = { createFeedback, ROUTE, MAX_HELD, looksLikeImage };
