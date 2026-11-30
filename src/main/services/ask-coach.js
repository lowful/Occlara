'use strict';

/**
 * ASK COACH, MAIN'S HALF (8.5.0): which match a question is about, what the
 * page may list, the hold, what is sent, and the one time fill.
 *
 * index.js's chat() and the fill live here, with everything they read handed
 * in (deps), so test:chatcontext runs them on fakes: no Electron, no network.
 *
 *   NOTHING MID MATCH. A question asked while a match is being played is
 *   refused here, before any request (matchInProgress()): Ask Coach is a page
 *   a second monitor could show, and the seal already hides it.
 *   NOTHING OF A HELD MATCH. A review saved after a Stop in the middle of its
 *   match (chat-context.js held) may be of a match still being played: never
 *   the default, never listed, refused when "Ask about this match" names it,
 *   and frame chat refuses its frames, until Riot's record links it, a later
 *   match is recorded, or 90 minutes pass.
 *   WHICH MATCH, IN CODE. The seeded or picked review, else the newest of the
 *   game, and a question naming a map moves it only by the map rule
 *   (chat-context.js pickMatch); a question naming a map two of the ten share
 *   is answered by asking which, with no model call.
 *   BOTH SHAPES. The v2 context (chat-context.js build) and today's fields
 *   beside it, so a server that does not serve v2 answers as it always did.
 *   Today's fields lose what was never to be sent: the engine's match memory,
 *   the tracker's _riotId, the match list's 0 to 100 rating.
 *   THE FILL, ONCE. A linked review saved before 8.5.0 has no kill feed, no
 *   plant time and no comps, though Riot's round record has them: Ask Coach
 *   opening on it asks /match-rounds once (purpose=fill, the connected Riot ID
 *   only), three seconds after any other HenrikDev request of this app, never
 *   mid match, never for a held match and never while the backfill or a
 *   review's own link is at work, and stores those fields and the stamp
 *   alone (chat-context.js applyRoundRecord). An answer that will not change
 *   stamps it asked, never asked again; a 503 asks again on the next open.
 */

const chatContext = require('../../shared/chat-context');
// The chat and reply IDs, the round links and the round in focus (Nov 2026).
const Links = require('../../shared/chat-links');
// The coach's words as the player reads them: Practice, never practise (9.1).
const { practiceSpelling } = require('../../shared/plain-text');
const patternsOf = require('../../shared/patterns');
const breakdownOf = require('../../shared/breakdown');
// A saved card's round by today's rule for a death no enemy made (the review truth audit).
const { savedOwnSide } = require('../../shared/valorant-verify');

// Every review the breakdown counts (review-store.js MAX_REVIEWS), when a held
// match's are left out of it.
const LIBRARY_MAX = 300;

const MID_MATCH = 'A match is in progress. Ask Coach is back once it ends.';
const HELD_FRAME = 'This match may still be going on. Ask about its frames once Riot\'s record has it, or in 90 minutes.';
/*
 * NEITHER A SIGN IN NOR A KEY (after 9.2.2), said by Ask Coach and the frame
 * chat (index.js askAboutFrame) as Report a problem says it (shared/feedback.js
 * SAID.auth). It comes when the server stops taking a sign in while the player
 * records: the session ends only once the recording stops, and between matches
 * a question met three words from before accounts, licence in the US spelling,
 * where Ask Coach and Report a problem say licence (test:chatcontext holds
 * them gone from main).
 */
const SIGNED_OUT = 'Sign in from Settings, or add your licence key, to ask your coach.';
const FILL_GAP_MS = 3000;
// How long a question waits for a fill already under way before it is asked without it.
const FILL_WAIT_MS = 8000;
const CHAT_TIMEOUT_MS = 50000;

class AskCoach {
  /**
   * @param deps.store           get(key)
   * @param deps.api             get(path, key, ms), post(path, body, key, ms)
   * @param deps.reviews         list(game?), get(id), recent(game, n), saveFilled({ id, game, at, review })
   * @param deps.present         the review as a window is shown it (index.js present())
   * @param deps.matchInProgress () => boolean
   * @param deps.game            () => the game chosen in Settings
   * @param deps.patterns        (game) => patterns.js summarise() of the library
   * @param deps.breakdown       (game) => breakdown.js build() of the library
   * @param deps.tracker         async () => the tracker profile, or null
   * @param deps.recentMatches   async () => the tracker's recent matches
   * @param deps.countable       (review) => insights.countable(review)
   * @param deps.playbookMode    () => 'on' | 'off' | ...
   * @param deps.connectedRiotId () => the Riot ID Connect proved, or null
   * @param deps.busy            () => the backfill or a review's own link is at work
   * @param deps.lastHenrikAt    () => when this app last asked HenrikDev for something, in ms
   * @param deps.language        () => the player's language code
   * @param deps.advanced        () => Advanced coaching on
   * @param deps.failureText     (status, data) => a failed call in words (index.js chatFailureText)
   * @param deps.lastShownKind   () => the game of the review last shown, for "played before"
   * @param deps.now, deps.sleep, deps.log
   */
  constructor(deps) {
    this.d = deps;
    this.pick = { id: null, how: null };
    this.filling = new Map();
    this.lastFillAt = 0;
  }

  now() { return this.d.now ? this.d.now() : Date.now(); }

  rows() {
    try { return (this.d.reviews.list() || []).filter(Boolean); } catch { return []; }
  }

  /** The library row of a review, or null. */
  row(id) {
    return this.rows().find((r) => r.id === id) || null;
  }

  /** Whether a review is held now (chat-context.js held). */
  isHeld(id) {
    const rows = this.rows();
    const row = rows.find((r) => r.id === id);
    return !!row && chatContext.held(row, rows, this.now());
  }

  /** The game the page is on: a picked or seeded review's, else Settings'. */
  game() {
    const row = this.pick.id ? this.row(this.pick.id) : null;
    return (row && row.game) || this.d.game();
  }

  /**
   * The ten newest of the game, held ones left out, as the page names them,
   * and the match "Ask about this match" or the chip named when it is older
   * than those ten: it stays the match. Without it, asking about the player's
   * eleventh review answered about the newest (the verifier's probe, 15 Oct).
   */
  list(game) {
    const g = game || this.game();
    const rows = this.rows();
    const out = chatContext.chatList(rows, g, this.now());
    const id = this.pick.id;
    if (id && !out.some((r) => r.id === id)) {
      const row = rows.find((r) => r.id === id);
      if (row && (!g || row.game === g) && !chatContext.held(row, rows, this.now())) out.push(row);
    }
    return out;
  }

  /** The match the page is on: { id, how }, the newest when nothing is chosen. */
  chosen(list) {
    const rows = list || this.list();
    if (this.pick.how === 'none') return { id: null, how: 'none' };
    if (this.pick.id && rows.some((r) => r.id === this.pick.id)) return { id: this.pick.id, how: this.pick.how };
    return { id: rows[0] ? rows[0].id : null, how: 'newest' };
  }

  /** What the page paints: the list, the match chosen and its starters. */
  matches() {
    const game = this.game();
    const list = this.list(game);
    const chosen = this.chosen(list);
    const entry = chosen.id ? this.d.reviews.get(chosen.id) : null;
    if (entry) this.fillSoon(entry.id);
    return {
      game,
      list: list.map(chatContext.labelOf),
      chosen,
      current: chosen.id ? chatContext.labelOf(list.find((r) => r.id === chosen.id)) : null,
      starters: entry ? chatContext.startersOf(entry.review) : null,
    };
  }

  /** The chip: a review's id, 'none' for general questions, or null for the newest. */
  choose(id) {
    if (id === 'none') this.pick = { id: null, how: 'none' };
    else if (typeof id === 'string' && id && this.list().some((r) => r.id === id)) this.pick = { id, how: 'picked' };
    else this.pick = { id: null, how: null };
    return this.matches();
  }

  /** Opened from the sidebar: the newest. */
  plain() {
    this.pick = { id: null, how: null };
  }

  /**
   * "Ask about this match" (OPEN_CHAT_SEEDED { reviewId, round? }): the
   * review picked, or, held, refused with when its hold lifts and its game
   * (heldOf). What the page takes once (CHAT_SEED).
   */
  seed(seed) {
    const id = seed && typeof seed.reviewId === 'string' ? seed.reviewId : null;
    const entry = id ? this.d.reviews.get(id) : null;
    if (!entry) return null;
    const rows = this.rows();
    const row = rows.find((r) => r.id === id);
    if (row && chatContext.held(row, rows, this.now())) {
      return { reviewId: id, held: true, ...heldOf(row) };
    }
    this.pick = { id, how: 'seeded' };
    const g = entry.review.game || {};
    return {
      reviewId: id,
      round: Number.isInteger(seed.round) && seed.round > 0 && seed.round <= 40 ? seed.round : null,
      // A League map by its name, never the API's 'Map11' (chat-context.js
      // mapWords, 9.2.3): the page asks "Go through my <title> match with me"
      // in the player's own words.
      title: [chatContext.mapWords(entry.game, entry.review), g.agent || g.champion, g.score].filter(Boolean).join(' ') || 'last',
      ...chatContext.startersOf(entry.review),
    };
  }

  /** The fill of a review, started and not waited for. */
  fillSoon(id) {
    this.fill(id).catch(() => {});
  }

  /** The one time fill (8.10): 'filled', 'asked', 'retry', or why it did not ask. */
  fill(id) {
    if (this.filling.has(id)) return this.filling.get(id);
    const run = this.fillOnce(id)
      .catch((e) => { this.log('[chat] the fill failed:', e && e.message); return 'error'; })
      .finally(() => this.filling.delete(id));
    this.filling.set(id, run);
    return run;
  }

  log(...a) { try { (this.d.log || console.log)(...a); } catch { /* never the question's problem */ } }

  async fillOnce(id) {
    const d = this.d;
    if (d.matchInProgress()) return 'mid-match';
    const entry = d.reviews.get(id);
    if (!entry || entry.game !== 'valorant') return 'none';
    if (this.isHeld(id)) return 'held';
    if (!chatContext.needsFill(entry.review)) return 'done';
    const riotId = d.connectedRiotId();
    if (!riotId) return 'no-id';
    if (d.busy()) return 'busy';
    const wait = Math.max(Number(d.lastHenrikAt()) || 0, this.lastFillAt) + FILL_GAP_MS - this.now();
    if (wait > 0) await d.sleep(wait);
    if (d.matchInProgress()) return 'mid-match';
    if (d.busy()) return 'busy';
    this.lastFillAt = this.now();
    const path = `/api/coach/match-rounds?matchId=${encodeURIComponent(entry.review.matchId)}`
      + `&username=${encodeURIComponent(riotId)}&purpose=fill`;
    let res = null;
    try { res = await d.api.get(path, d.store.get('licenseKey'), 30000); } catch { return 'unreachable'; }
    const data = res && res.data;
    if (!res || res.status === 503 || res.status === 429) return 'retry';
    // Read again: nothing between this read and the save, so a version the
    // review's own work saved meanwhile is never written over.
    const fresh = d.reviews.get(id);
    if (!fresh || fresh.review.matchId !== entry.review.matchId || !chatContext.needsFill(fresh.review)) return 'done';
    if (res.ok && data && !data.error && Array.isArray(data.perRound) && data.perRound.length) {
      d.reviews.saveFilled({ id: fresh.id, game: fresh.game, at: fresh.at, review: chatContext.applyRoundRecord(fresh.review, data, this.now()) });
      this.log(`[chat] filled ${fresh.id} from Riot's round record`);
      return 'filled';
    }
    if (chatContext.fillRefused(data)) {
      d.reviews.saveFilled({ id: fresh.id, game: fresh.game, at: fresh.at, review: { ...fresh.review, roundRecordAsked: this.now() } });
      this.log(`[chat] Riot's round record of ${fresh.id} will not change; not asked again`);
      return 'asked';
    }
    return 'retry';
  }

  /** A fill under way for this review, waited for a few seconds at most. */
  async fillWait(id) {
    const entry = this.d.reviews.get(id);
    if (!entry || !chatContext.needsFill(entry.review)) return;
    const run = this.fill(id);
    let timer = null;
    await Promise.race([run, new Promise((r) => { timer = setTimeout(r, FILL_WAIT_MS); })]);
    clearTimeout(timer);
  }

  /**
   * The library's patterns and breakdown as the chat is told them, A HELD
   * MATCH'S COUNTS LEFT OUT. Its mistakes and numbers went into "across your
   * last matches" while that match may still be being played (the verifier's
   * probe, 15 Oct): the hold kept it from being the topic and nothing else.
   * With nothing held they are the library's own (index.js getPatterns,
   * getBreakdown), as Home and Matches show them.
   */
  library(game) {
    const d = this.d;
    const rows = this.rows();
    const now = this.now();
    const held = new Set(rows.filter((r) => chatContext.held(r, rows, now)).map((r) => r.id));
    if (!held.size) return { patterns: safe(() => d.patterns(game)), breakdown: safe(() => d.breakdown(game)) };
    const recent = (n) => (safe(() => d.reviews.recent(game, n)) || []).filter((e) => e && e.review && !held.has(e.id));
    return {
      patterns: safe(() => ({ game, ...patternsOf.summarise(recent(patternsOf.LOOK_BACK)) })),
      breakdown: safe(() => breakdownOf.build(game, recent(LIBRARY_MAX), { queue: 'All' })),
    };
  }

  /**
   * The clips of a Valorant review's deaths kept on this PC, by round, as the
   * Moments page plays them: [{ round, url, death, frames }] (deps.clips,
   * index.js, over moments.js). None for League, none without the dep.
   */
  clipsOf(entry) {
    if (!entry || entry.game !== 'valorant' || typeof this.d.clips !== 'function') return [];
    const out = safe(() => this.d.clips(entry.id));
    return (Array.isArray(out) ? out : []).filter((c) => c && Number.isInteger(c.round) && c.round >= 1 && c.round <= 40
      && typeof c.url === 'string' && CLIP_URL.test(c.url));
  }

  /** Today's fields, as a server that does not read v2 answers from them. */
  async oldShape(game, entry, review, tracker) {
    const d = this.d;
    const valorant = game === 'valorant';
    const rows = this.rows();
    const hasSessionData = rows.some((r) => r.game === game) || d.lastShownKind() === game;
    let recentMatches = [];
    if (valorant) {
      try {
        recentMatches = ((await d.recentMatches()) || []).slice(0, 5).map((m) => ({
          map: m.map, agent: m.agent, result: m.result, score: m.score,
          kills: m.kills, deaths: m.deaths, assists: m.assists,
          kd: m.kd, acs: m.acs, adr: m.adr, headshotPct: m.headshotPct,
          queue: m.queue,
          when: m.startedAt
            ? new Date(m.startedAt).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
            : null,
        }));
      } catch { recentMatches = []; }
    }
    const recentSessions = (d.reviews.recent(game, 6) || []).filter((e) => e && !this.isHeld(e.id)).slice(0, 3).map((e) => ({
      date: new Date(e.at).toLocaleDateString([], { month: 'short', day: 'numeric' }),
      map: chatContext.mapWords(e.game, e.review), overall: e.review.grade && e.review.grade.score,
      scores: Object.fromEntries(((e.review.grade && e.review.grade.categories) || []).map((c) => [c.key, c.score])),
      strengths: d.countable(e.review).strengths.slice(0, 2).map((x) => x.title).join('. '),
      weaknesses: d.countable(e.review).mistakes.slice(0, 2).map((x) => x.title).join('. '),
    }));
    return {
      game,
      agent: valorant && review ? ((review.game && review.game.agent) || null) : null,
      sessionTips: [],
      matchMemory: [],
      stats: valorant ? chatContext.oldStats(tracker) : null,
      noSessionYet: !hasSessionData,
      recentMatches,
      recentSessions,
      matchReview: entry && review ? chatContext.oldText(entry.game, entry.at, review) : null,
      proPlaybook: valorant ? d.playbookMode() : 'off',
    };
  }

  /**
   * One question. `opts.reviewId` is the match on the page's chip, or 'none';
   * main's own pick when the page sends none.
   *
   * @returns { ok: true, reply, honest, match, moved, from }
   *        | { ok: true, which: { map, count }, match } | { ok: true, none: { map }, match }
   *        | { ok: false, kind: 'mid-match' | 'held' | 'chat-daily' | 'chat-cap' | 'error', error, resetsAt?, until?, game? }
   */
  async chat(messages, opts) {
    const d = this.d;
    const key = d.store.get('licenseKey');
    if (!key) return { ok: false, kind: 'error', error: SIGNED_OUT };
    // NOTHING MID MATCH, not even the request.
    if (d.matchInProgress()) return { ok: false, kind: 'mid-match', error: MID_MATCH };
    const thread = (Array.isArray(messages) ? messages : []).filter((m) => m && typeof m.content === 'string' && m.content.trim())
      .slice(-12).map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content.slice(0, 1200) }));
    const last = [...thread].reverse().find((m) => m.role === 'user');
    if (!last) return { ok: false, kind: 'error', error: 'Ask a question first.' };
    const o = opts || {};
    if (o.reviewId === 'none') this.pick = { id: null, how: 'none' };
    else if (typeof o.reviewId === 'string' && o.reviewId && o.reviewId !== this.pick.id) {
      if (this.isHeld(o.reviewId)) return { ok: false, kind: 'held', ...heldOf(this.row(o.reviewId)) };
      if (this.row(o.reviewId)) this.pick = { id: o.reviewId, how: this.pick.how === 'seeded' && this.pick.id === o.reviewId ? 'seeded' : 'picked' };
    }
    if (this.pick.id && this.isHeld(this.pick.id)) return { ok: false, kind: 'held', ...heldOf(this.row(this.pick.id)) };
    const game = this.game();
    const list = this.list(game);
    const chosen = this.chosen(list);
    const pick = chatContext.pickMatch(last.content, chosen, list);
    const label = (id) => chatContext.labelOf(list.find((r) => r.id === id) || null);
    // A map two of the ten share, or none of them: asked, with no model call.
    if (pick.which) return { ok: true, which: pick.which, match: label(chosen.id) };
    if (pick.none) return { ok: true, none: pick.none, match: label(chosen.id) };
    let send = thread;
    let from = null;
    if (pick.moved) {
      from = list.find((r) => r.id === pick.from) || null;
      this.pick = { id: pick.id, how: 'picked' };
      // The thread was about another match: only the question goes.
      send = [last];
    }
    let entry = pick.id ? d.reviews.get(pick.id) : null;
    if (entry) {
      await this.fillWait(entry.id);
      if (d.matchInProgress()) return { ok: false, kind: 'mid-match', error: MID_MATCH };
      entry = d.reviews.get(entry.id);
    }
    const review = entry ? d.present(entry.review) : null;
    const tracker = game === 'valorant' ? await Promise.resolve().then(() => d.tracker()).catch(() => null) : null;
    const context = {
      ...(await this.oldShape(game, entry, review, tracker)),
      ...chatContext.build(review, { rows: this.rows(), ...this.library(game) },
        tracker, last.content, { game, language: d.language(), advanced: d.advanced(), switchedFrom: from, now: this.now() }),
    };
    // THE ROUNDS WITH A CLIP ON THIS PC, by number alone: the model may attach
    // one to a paragraph, and only these (server chat-clips.js). Never a path.
    const have = entry ? this.clipsOf(entry) : [];
    if (have.length && context.match && typeof context.match === 'object') {
      context.match = { ...context.match, clips: have.map((c) => c.round) };
    }
    // THE PLAYER'S RANK BAND (8.8, deps.rankBand over src/shared/rank-band.js):
    // one of four keys, never a tier or a Riot ID, and nothing when unknown.
    const band = game === 'valorant' && typeof d.rankBand === 'function' ? safe(() => d.rankBand()) : null;
    if (band) context.rankBand = band;
    /*
     * THE ROUND IN FOCUS (Nov 2026, the round links, chat-links.js focusOf): a
     * question that names no round, asked right after the player clicked one,
     * or a follow up that points back ("that's what I did", "that round"),
     * is about that round, and the server is told it as the asked round, so
     * its full record (the kill feed in order, the plant, the look) is in the
     * prompt and the gates hold the answer to it. A question that names its
     * own round, or a general one, is sent as before.
     */
    const rounds = entry && entry.game === 'valorant' ? roundsOfReview(entry.review) : [];
    const focus = rounds.length && !pick.moved && context.ask && typeof context.ask === 'object' && !context.ask.round && !(context.ask.rounds || []).length
      ? Links.focusOf(send, rounds, Number.isInteger(o.focus) ? o.focus : null) : null;
    if (focus) context.ask = { ...context.ask, round: focus.round, rounds: [focus.round], focus: focus.how };
    // THE CHAT AND ITS REPLIES (chat-trace.js on the server): the page's chat
    // ID and the reply IDs this thread holds, so a reply is traced with its
    // conversation. Checked here: anything else is not sent.
    const chat = Links.isChatId(o.chatId)
      ? { id: o.chatId, replies: [...new Set((Array.isArray(o.replies) ? o.replies : []).filter(Links.isReplyId))].slice(-24) } : null;
    // Asked again here: the fill and the tracker took time, and a match may have begun.
    if (d.matchInProgress()) return { ok: false, kind: 'mid-match', error: MID_MATCH };
    let res;
    try {
      res = await d.api.post('/api/coach/chat', { messages: send, context, ...(chat ? { chat } : {}) }, key, CHAT_TIMEOUT_MS);
    } catch (e) {
      this.log('[chat] failed:', e && e.message);
      return { ok: false, kind: 'error', error: 'Could not reach the coach server.' };
    }
    const data = (res && res.data) || {};
    const match = label(pick.id);
    if (res && res.ok && typeof data.reply === 'string' && data.reply) {
      const clips = data.honest ? [] : clipsFor(data.clips, have, data.reply);
      return { ok: true, reply: practiceSpelling(data.reply), honest: !!data.honest, match, moved: !!pick.moved, from: from ? chatContext.labelOf(from) : null,
        ...(clips.length ? { clips } : {}),
        // The reply's ID from the server, for the page's Report control and the next question.
        ...(Links.isReplyId(data.replyId) ? { replyId: data.replyId } : {}),
        // The match's rounds, for the page's round links, and those with a clip on this PC.
        ...(rounds.length && !data.honest ? { reviewId: entry.id, rounds, clipRounds: have.map((c) => c.round) } : {}),
        ...(focus ? { focus: focus.round } : {}) };
    }
    // NO GAMES LEFT (8.7.3, the server's chatLocked): the page says it as a
    // line of its own with the way to the Profile page, never as an error.
    if (res && res.status === 429 && data.error === 'chat-cap') {
      return { ok: false, kind: 'chat-cap', error: d.failureText(429, data) };
    }
    if (res && res.status === 429 && data.error === 'chat-daily') {
      const at = Date.parse(data.resetsAt);
      return { ok: false, kind: 'chat-daily', resetsAt: Number.isFinite(at) ? at : null, error: d.failureText(429, data) };
    }
    this.log(`[chat] status=${res && res.status} ${(data && (data.error || data.message)) || 'no reply'}`);
    return { ok: false, kind: 'error', error: d.failureText(res && res.status, data) };
  }

  /*
   * A ROUND LINK CLICKED (Nov 2026, CHAT_ROUND): the round's own clip when
   * this review keeps one on the PC, for the page to play in the clip player,
   * else the review opened at that round's row (deps.openReview). Only a
   * round this Valorant review has, never mid match and never of a held match.
   */
  round(reviewId, n) {
    const d = this.d;
    if (d.matchInProgress()) return { ok: false, error: 'match' };
    const entry = typeof reviewId === 'string' && reviewId ? d.reviews.get(reviewId) : null;
    if (!entry || entry.game !== 'valorant' || !Number.isInteger(n)) return { ok: false, error: 'round' };
    if (!roundsOfReview(entry.review).includes(n)) return { ok: false, error: 'round' };
    if (this.isHeld(entry.id)) return { ok: false, error: 'held' };
    const clip = this.clipsOf(entry).find((c) => c.round === n);
    if (clip) {
      return { ok: true, clip: { round: n, url: clip.url, death: typeof clip.death === 'number' && Number.isFinite(clip.death) ? clip.death : null, frames: clip.frames || null } };
    }
    if (typeof d.openReview !== 'function') return { ok: false, error: 'round' };
    d.openReview(entry.id, n);
    return { ok: true, opened: true };
  }

  /**
   * A reported chat's match, as the report names it (feedback-service.js
   * chatMatch): never a name. With its Riot match ID (the review of 9.2.2),
   * which the server looks the match's name set up by, to scrub a name the
   * player typed when the chat's trace is gone, and leaves off the kept
   * match; a trace the server still holds keeps its own matchId on the
   * report, as since 9.2 (feedback.md, "A reported chat").
   */
  reportMatch(reviewId) {
    const row = this.row(reviewId);
    if (!row) return null;
    const l = chatContext.labelOf(row);
    return { reviewId: row.id, map: l.map || null, agent: l.agent || null, mode: l.mode || null, result: l.result || null, score: l.score || null, day: l.day || null,
      matchId: typeof row.matchId === 'string' && row.matchId ? row.matchId : null };
  }

  /**
   * A frame of the AI log, for its chat: held when it is a held match's, and
   * its round's facts from Riot's record when its match is linked. Matched to
   * a review by the review's place in the log (8.2, aiLog).
   */
  frame(session, record) {
    const rows = this.rows();
    const rec = record || {};
    const row = rows.find((r) => r && r.game === 'valorant' && r.aiLog && r.aiLog.session === session
      && (rec.match === r.aiLog.match || (typeof rec.at === 'number' && rec.at >= r.aiLog.from && rec.at <= r.aiLog.to)));
    if (!row) return { held: false, riot: null };
    if (chatContext.held(row, rows, this.now())) return { held: true, until: chatContext.holdEndsAt(row), riot: null };
    if (!row.verified || !Number.isInteger(rec.round)) return { held: false, riot: null };
    const e = this.d.reviews.get(row.id);
    const card = e && Array.isArray(e.review.rounds) ? e.review.rounds.find((c) => c && c.n === rec.round) : null;
    if (!card || !card.riot) return { held: false, riot: null };
    const r = card.riot;
    // A review saved before the review truth audit named the player's own
    // agent as a fall's killer, "not traded" over it and the fall as the
    // round's first death: read by today's rule (valorant-verify.js savedOwnSide).
    const own = savedOwnSide(r, card.died);
    const site = /^[ABC]$/.test(String(r.plantSite || '')) ? r.plantSite : null;
    return {
      held: false,
      riot: {
        round: card.n,
        won: card.result === 'won' ? true : card.result === 'lost' ? false : null,
        died: !!card.died,
        sec: typeof r.sec === 'number' ? r.sec : null,
        killer: own.killer || null,
        weapon: r.weapon || null,
        firstDeath: !!own.firstDeath,
        traded: typeof own.traded === 'boolean' ? own.traded : null,
        // No standing of a round a side may have been short of five in (9.2.3,
        // the card's `uneven`): the route says it as Riot's exact record, "4
        // against 3 standing" of a round that stood 3 against 3, and no gate
        // of frame chat reads it.
        alive: r.uneven === true ? null : (r.alive || null),
        plantSite: site,
        afterPlant: !!r.afterPlant,
      },
    };
  }
}

function safe(fn) {
  try { return fn(); } catch { return null; }
}

/*
 * A HELD REVIEW REFUSED, AS THE PAGE IS TOLD IT (seed, chat): when its hold
 * lifts on time, and its game, so the page says it in that game's words
 * (chat.js heldLine). Riot's record never links a League review, so a held
 * League game's line never names that way out, and it is a game, not a match.
 */
function heldOf(row) {
  return { until: chatContext.holdEndsAt(row), game: (row && row.game) || null };
}

/** The round numbers a Valorant review's cards hold, in order. */
function roundsOfReview(review) {
  const cards = review && Array.isArray(review.rounds) ? review.rounds : [];
  return [...new Set(cards.map((c) => c && c.n).filter((n) => Number.isInteger(n) && n >= 1 && n <= 40))].sort((a, b) => a - b);
}

/*
 * THE CLIPS A REPLY ATTACHED, PLAYED FROM THIS PC ALONE. The server answers
 * { round, para } and nothing else (chat-clips.js place); each is played only
 * when THIS review holds a clip of that round on disk (`have`, read before
 * the question went), under a paragraph the reply has. A round of another
 * match, one whose clip is gone, a URL or a path the answer carried: none of
 * it is read, so none of it plays. Three at most, one a round.
 */
const CLIP_URL = /^occlara-clip:\/\/review\/[^/\s]+\/[^/\s]+$/;
const MAX_CLIPS = 3;

function clipsFor(asked, have, reply) {
  const paras = String(reply || '').split(/\n\s*\n/).filter((p) => p.trim()).length;
  const byRound = new Map((Array.isArray(have) ? have : []).filter((c) => c && typeof c.url === 'string' && CLIP_URL.test(c.url))
    .map((c) => [c.round, c]));
  const out = [];
  const seen = new Set();
  for (const a of Array.isArray(asked) ? asked : []) {
    if (!a || typeof a !== 'object' || !Number.isInteger(a.round) || seen.has(a.round)) continue;
    if (!Number.isInteger(a.para) || a.para < 0 || a.para >= paras) continue;
    const c = byRound.get(a.round);
    if (!c) continue;
    seen.add(a.round);
    out.push({ round: a.round, para: a.para, url: c.url,
      death: typeof c.death === 'number' && Number.isFinite(c.death) ? c.death : null, frames: c.frames || null });
    if (out.length >= MAX_CLIPS) break;
  }
  return out;
}

module.exports = { AskCoach, clipsFor, roundsOfReview, CLIP_URL, MID_MATCH, HELD_FRAME, SIGNED_OUT, FILL_GAP_MS, FILL_WAIT_MS, CHAT_TIMEOUT_MS };
