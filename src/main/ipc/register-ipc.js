'use strict';

const { ipcMain, shell } = require('electron');
const C = require('../../shared/channels');
const { PURCHASE_URL, SIGNUP_URL } = require('../../shared/config');
const { capGB } = require('../../shared/clips');
const { UPGRADE_URL, ACCOUNT_URL } = require('../../shared/usage');
const { pageWritable } = require('./config-keys');
const { normaliseSettings: normaliseTrainerSettings } = require('../../shared/trainer-math');
const store = require('../services/store');
const advancedCoaching = require('../services/advanced-coaching');
const liveRatingAsk = require('../services/live-rating-ask');
const updater = require('../updater');
const pcCheck = require('../services/pc-check');
const { resOf } = require('../services/recorder');
const { gbPerHour } = require('../services/kept-recordings');
const { isOwnPage } = require('../windows/web-guard');
const registry = require('../windows/registry');

/**
 * Registers every ipcMain handler in one place. All channel names come from the
 * shared registry. `deps` injects the pieces that change across phases so this
 * file never needs to know how coaching/licensing are implemented.
 *
 * deps = {
 *   controller: { start, stop, pauseResume, getState, openSettings, openReviewById, listReviews, quit },
 *   license:    { activate(key) → result, getCached() → {...} },
 *   account:    { view(), signIn(), cancel(), signOut(), copyKey(), referral(), copyLink() } (8.7, index.js)
 *   profile:    { get(), buy(n), plans() } (8.8, index.js)
 *   community:  { openDiscord(url), refresh() } (community.js, built in index.js)
 *   changelog:  { notice(), seen(version) } (Home's update line, index.js)
 *   feedback:   { info(), prepare(file), drop(token), send(report) } (services/feedback-service.js, built in index.js)
 *   practice:   { get(game), mark(id), remove(id), today(), open(key, title) } (services/practice-store.js, built in index.js)
 *   trainer:    { get(), save(run), clear(id), open(id), playing(on) } (services/trainer-store.js, built in index.js)
 *   social:     { state(), checkName(n), setName(n), setFlags(f), search(q), view(u), block(b), report(b), open(u), take() } (services/social-service.js, built in index.js)
 *   duos:       { state(), invite(n), makeCode(), accept(x), decline(n), cancel(r), remove(n), flag(b), setUpload(on), plans(), match(r), openClip(x), pin(b), unpin(r) } (services/duos-service.js)
 *   coaching:   { state(o), link(x), unlink(), share(x), open(r), home(), ownClip(x), makeCode(), players(), player(x), match(x), openClip(x), want(x), pin(x), unpin(x), focus(x), assign(x), unassign(x), label(x), remove(x), catalog() } (services/coaching-service.js)
 * }
 */
function registerIpc(deps) {
  const { controller, license, account, profile, community, changelog, feedback, practice, trainer, wrapped, social, duos, coaching } = deps;

  // ── Occlara Wrapped (docs/claude/wrapped.md) ──────────────────────────────
  // All local, and every one null or refused mid match or sealed (wrapped-service.js busy()).
  if (wrapped) {
    safeHandle(C.WRAPPED_GET, async () => wrapped.get());
    safeHandle(C.WRAPPED_ENTRY, async () => wrapped.entry());
    safeHandle(C.WRAPPED_OPEN, async (_e, year) => wrapped.open(Number.isInteger(year) ? year : null));
  }

  // ── the account (8.7) ─────────────────────────────────────────────────────
  if (account) {
    // The account key and the email go to Settings' own view alone (9.2, index.js accountForPage).
    safeHandle(C.ACCOUNT_GET, async (e) => account.view(fromPage(e, 'settings')));
    safeHandle(C.ACCOUNT_SIGNIN, async () => account.signIn());
    safeHandle(C.ACCOUNT_SIGNOUT, async () => account.signOut());
    safeHandle(C.ACCOUNT_COPY_KEY, async () => account.copyKey());
    safeHandle(C.REFERRAL_GET, async () => account.referral());
    safeHandle(C.REFERRAL_COPY, async () => account.copyLink());
    safeOn(C.ACCOUNT_SIGNIN_CANCEL, () => guard('signInCancel', () => account.cancel()));
  }
  // ── the Profile page (8.8) ────────────────────────────────────────────────
  // Main builds the page and opens its two links, each checked in index.js
  // (profile.isBuyUrl), and refuses both mid match.
  if (profile) {
    safeHandle(C.PROFILE_GET, async () => profile.get());
    safeHandle(C.PROFILE_BUY, async (_e, n) => profile.buy(n));
    safeHandle(C.PROFILE_PLANS, async () => profile.plans());
    // Gifts (8.8): the checkout (gifts.isGiftBuyUrl), a redemption and a
    // bought gift's link, each refused mid match in index.js.
    safeHandle(C.PROFILE_GIFT, async (_e, offer) => profile.gift(offer));
    safeHandle(C.PROFILE_REDEEM, async (_e, text) => profile.redeem(text));
    safeHandle(C.PROFILE_GIFT_COPY, async (_e, id) => profile.copyGift(id));
  }
  // ── the community and What's new ──────────────────────────────────────────
  // The Discord invite opens only as exactly config.js DISCORD_URL, never mid
  // match or sealed (community.js); the changelog's refresh is a checked GET.
  if (community) {
    safeHandle(C.DISCORD_OPEN, async (_e, url) => community.openDiscord(url));
    safeHandle(C.CHANGELOG_REFRESH, async () => community.refresh());
  }
  // ── Report a problem (docs/claude/feedback.md) ────────────────────────────
  // Every one refused mid match or sealed (feedback-service.js busy()).
  if (feedback) {
    safeHandle(C.FEEDBACK_INFO, async () => feedback.info());
    safeHandle(C.FEEDBACK_PREPARE, async (_e, file) => feedback.prepare(file));
    safeHandle(C.FEEDBACK_DROP, async (_e, token) => feedback.drop(token));
    safeHandle(C.FEEDBACK_SEND, async (_e, report) => feedback.send(report));
  }
  // ── Public profiles and player search (docs/claude/social.md) ─────────────
  // Every one null mid match or sealed, with no request made (social-service.js busy()).
  if (social) {
    const text = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
    safeHandle(C.SOCIAL_STATE, async (_e, opts) => social.state(opts && opts.only === 'live' ? { only: 'live' } : null));
    safeHandle(C.SOCIAL_NAME_CHECK, async (_e, name) => social.checkName(text(name, 40)));
    safeHandle(C.SOCIAL_NAME_SET, async (_e, name) => social.setName(text(name, 40)));
    safeHandle(C.SOCIAL_FLAGS, async (_e, f) => social.setFlags(f && typeof f === 'object' ? f : {}));
    safeHandle(C.SOCIAL_SEARCH, async (_e, q) => social.search(text(q, 60)));
    safeHandle(C.SOCIAL_VIEW, async (_e, name) => social.view(text(name, 40)));
    safeHandle(C.SOCIAL_BLOCK, async (_e, b) => social.block(b && typeof b === 'object' ? { name: text(b.name, 40), on: b.on !== false } : {}));
    safeHandle(C.SOCIAL_REPORT, async (_e, b) => social.report(b && typeof b === 'object' ? { name: text(b.name, 40), reason: text(b.reason, 20) } : {}));
    safeHandle(C.SOCIAL_RIOT_START, async (_e, riotId) => social.riotStart(text(riotId, 40)));
    safeHandle(C.SOCIAL_RIOT_CHECK, async () => social.riotCheck());
    safeHandle(C.SOCIAL_OPEN, async (_e, name) => social.open(text(name, 40)));
    safeHandle(C.SOCIAL_TAKE, async () => social.take());
  }
  // ── Occlara Duos (docs/claude/duos.md) ───────────────────────────────────
  // Every one null mid match or sealed, with no request made (duos-service.js busy()).
  if (duos) {
    const text = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
    const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
    safeHandle(C.DUOS_STATE, async (_e, opts) => duos.state(opts && opts.only === 'live' ? { only: 'live' } : null));
    safeHandle(C.DUOS_INVITE, async (_e, name) => duos.invite(text(name, 40)));
    safeHandle(C.DUOS_CODE, async () => duos.makeCode());
    safeHandle(C.DUOS_ACCEPT, async (_e, x) => { const o = obj(x); return duos.accept(typeof o.code === 'string' ? { code: text(o.code, 40) } : { from: text(o.from, 40) }); });
    safeHandle(C.DUOS_DECLINE, async (_e, from) => duos.decline(text(from, 40)));
    safeHandle(C.DUOS_CANCEL, async (_e, ref) => duos.cancel(text(ref, 20)));
    safeHandle(C.DUOS_REMOVE, async (_e, name) => duos.remove(text(name, 40)));
    safeHandle(C.DUOS_FLAG, async (_e, b) => { const o = obj(b); return duos.flag({ name: text(o.name, 40), reason: text(o.reason, 20) }); });
    safeHandle(C.DUOS_UPLOAD, async (_e, on) => duos.setUpload(on === true));
    safeHandle(C.DUOS_PLANS, async () => duos.plans());
    safeHandle(C.DUOS_MATCH, async (_e, ref) => duos.match(text(ref, 20)));
    safeHandle(C.DUOS_CLIP, async (_e, x) => { const o = obj(x); return duos.openClip({ ref: text(o.ref, 20), name: text(o.name, 20), match: text(o.match, 20), expiresAt: text(o.expiresAt, 40) }); });
    safeHandle(C.DUOS_PIN, async (_e, b) => { const o = obj(b); return duos.pin({ clip: text(o.clip, 20), at: Number.isInteger(o.at) ? o.at : -1, label: text(o.label, 20), reaction: o.reaction === null ? null : text(o.reaction, 20) }); });
    safeHandle(C.DUOS_UNPIN, async (_e, ref) => duos.unpin(text(ref, 20)));
  }
  // ── Occlara Coaching (docs/claude/coaching.md) ───────────────────────────
  // Every one null mid match or sealed, with no request made (coaching-service.js
  // busy()). Every input clamped here, to its shape, before the service sees it.
  if (coaching) {
    const text = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
    const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
    const bool = (v) => (v === true ? true : v === false ? false : undefined);
    const whole = (v, max) => (Number.isInteger(v) && v >= 0 && v <= max ? v : -1);
    const clip = (o) => ({ link: text(o.link, 20), rid: text(o.rid, 40), name: text(o.name, 20) });
    const target = (t) => {
      const o = obj(t);
      const out = {};
      for (const k of ['times', 'score', 'runs', 'wins']) if (Number.isInteger(o[k]) && o[k] >= 0 && o[k] <= 100000000) out[k] = o[k];
      return out;
    };
    safeHandle(C.COACHING_STATE, async (_e, opts) => coaching.state(opts && opts.only === 'live' ? { only: 'live' } : null));
    safeHandle(C.COACHING_LINK, async (_e, x) => {
      const o = obj(x);
      const s = obj(o.share);
      return coaching.link({ code: text(o.code, 40), share: { matches: s.matches !== false, clips: s.clips !== false }, backfill: o.backfill === true });
    });
    safeHandle(C.COACHING_UNLINK, async () => coaching.unlink());
    safeHandle(C.COACHING_SHARE, async (_e, x) => { const o = obj(x); return coaching.share({ matches: bool(o.matches), clips: bool(o.clips) }); });
    safeHandle(C.COACHING_OPEN, async (_e, ref) => coaching.open(text(typeof ref === 'string' ? ref : obj(ref).ref, 20)));
    safeHandle(C.COACHING_HOME, async () => coaching.home());
    safeHandle(C.COACHING_OWNCLIP, async (_e, x) => { const o = obj(x); return coaching.ownClip({ rid: text(o.rid, 40), name: text(o.name, 20) }); });
    safeHandle(C.COACHING_CODE, async () => coaching.makeCode());
    safeHandle(C.COACHING_PLAYERS, async () => coaching.players());
    safeHandle(C.COACHING_PLAYER, async (_e, x) => coaching.player({ link: text(obj(x).link, 20) }));
    safeHandle(C.COACHING_MATCH, async (_e, x) => { const o = obj(x); return coaching.match({ link: text(o.link, 20), rid: text(o.rid, 40) }); });
    safeHandle(C.COACHING_CLIP, async (_e, x) => coaching.openClip(clip(obj(x))));
    safeHandle(C.COACHING_WANT, async (_e, x) => coaching.want(clip(obj(x))));
    safeHandle(C.COACHING_PIN, async (_e, x) => { const o = obj(x); return coaching.pin({ ...clip(o), ms: whole(o.ms, 600000), text: text(o.text, 600) }); });
    safeHandle(C.COACHING_UNPIN, async (_e, x) => coaching.unpin({ ref: text(typeof x === 'string' ? x : obj(x).ref, 20) }));
    safeHandle(C.COACHING_FOCUS, async (_e, x) => {
      const o = obj(x);
      const list = Array.isArray(o.focus) ? o.focus.slice(0, 4).map((f) => { const g = obj(f); return { text: text(g.text, 400), key: typeof g.key === 'string' ? text(g.key, 48) : null }; }) : null;
      return coaching.focus({ link: text(o.link, 20), focus: list });
    });
    safeHandle(C.COACHING_ASSIGN, async (_e, x) => {
      const o = obj(x);
      return coaching.assign({ link: text(o.link, 20), kind: text(o.kind, 10), targetRef: text(o.targetRef, 80), target: target(o.target), note: typeof o.note === 'string' ? text(o.note, 400) : null });
    });
    safeHandle(C.COACHING_UNASSIGN, async (_e, x) => { const o = obj(x); return coaching.unassign({ link: text(o.link, 20), ref: text(o.ref, 20) }); });
    safeHandle(C.COACHING_LABEL, async (_e, x) => { const o = obj(x); return coaching.label({ link: text(o.link, 20), label: o.label === null ? null : text(o.label, 80) }); });
    safeHandle(C.COACHING_REMOVE, async (_e, x) => coaching.remove({ link: text(obj(x).link, 20) }));
    safeHandle(C.COACHING_CATALOG, async () => coaching.catalog());
  }
  // ── the Practice page (docs/claude/ui.md, "The Practice page") ───────────
  // All local, and every one quiet mid match or sealed (practice-store.js busy()).
  if (practice) {
    safeHandle(C.PRACTICE_GET, async (_e, game, asked) => practice.get(typeof game === 'string' ? game : null, asked && typeof asked === 'object' ? asked : null));
    safeHandle(C.PRACTICE_MARK, async (_e, id) => practice.mark(typeof id === 'string' ? id : null));
    safeHandle(C.PRACTICE_REMOVE, async (_e, id) => practice.remove(typeof id === 'string' ? id : null));
    safeHandle(C.PRACTICE_TODAY, async () => practice.today());
    safeOn(C.PRACTICE_OPEN, (_e, key, title) => guard('practiceOpen', () => practice.open(typeof key === 'string' ? key : null, typeof title === 'string' ? title : null)));
  }
  // ── the Trainer (docs/claude/trainer.md) ──────────────────────────────────
  // All local, and every one quiet mid match or sealed (trainer-store.js busy()).
  if (trainer) {
    safeHandle(C.TRAINER_GET, async () => trainer.get());
    safeHandle(C.TRAINER_SAVE, async (_e, run) => trainer.save(run && typeof run === 'object' ? run : null));
    safeHandle(C.TRAINER_CLEAR, async (_e, id) => trainer.clear(typeof id === 'string' ? id : null));
    // Fight it again (shared/trainer-replay.js): null, and { ok: false, error: 'match' }, mid match or sealed.
    safeHandle(C.TRAINER_REPLAYS, async () => trainer.replays());
    safeHandle(C.TRAINER_REPLAYS_SEEN, async () => trainer.seen());
    safeOn(C.TRAINER_OPEN, (_e, id) => guard('trainerOpen', () => trainer.open(typeof id === 'string' ? id : null)));
    safeOn(C.TRAINER_PLAYING, (e, on) => guard('trainerPlaying', () => {
      // Only the Trainer's own page may let the keys go.
      if (on === true && !/[\\/]renderer[\\/]trainer[\\/]index\.html/.test(decodeURIComponent(String((e && e.sender && e.sender.getURL && e.sender.getURL()) || '')))) return;
      trainer.playing(on === true);
    }));
  }
  if (changelog) {
    safeHandle(C.CHANGELOG_NOTICE, async () => changelog.notice());
    safeOn(C.CHANGELOG_SEEN, (_e, version) => guard('changelogSeen', () => changelog.seen(version)));
  }
  safeOn(C.OPEN_UPGRADE, () => guard('upgrade', () => shell.openExternal(UPGRADE_URL)));
  safeOn(C.OPEN_ACCOUNT, () => guard('account', () => shell.openExternal(ACCOUNT_URL)));

  // ── request/response ──────────────────────────────────────────────────────
  safeHandle(C.LICENSE_ACTIVATE, async (_e, key) => license.activate(key));

  safeHandle(C.LICENSE_GET, async () => license.getCached());

  safeHandle(C.CONFIG_GET, async () => snapshotConfig());

  safeHandle(C.CONFIG_SET, async (_e, partial) => {
    // Only the settings a page owns, each with a value it can hold
    // (config-keys.js): the sign in, the licence fields, the key and every
    // other key main alone writes are never a page's to set.
    const keep = pageWritable(partial);
    // THE LIVE RATING turns ON through CONFIG_SET only from Settings' own
    // page: from any other page the switch can only go off. Turning it off
    // is anyone's. No warning and no confirm (the owner, 28 Nov 2026): it
    // shows a number and what happened, never advice. Settings setting it
    // either way answers its one question for good (live-rating-ask.js).
    if (keep.liveRating === true && !fromSettings(_e)) delete keep.liveRating;
    if (keep.liveRatingStream === true && !fromSettings(_e)) delete keep.liveRatingStream;
    for (const [k, v] of Object.entries(keep)) store.set(k, v);
    if (typeof keep.liveRating === 'boolean' && fromSettings(_e)) store.set('liveRatingAsked', true);
    controller.onConfigChanged?.();
    return { ok: true, config: snapshotConfig() };
  });

  // THE LIVE RATING'S ONE QUESTION (the owner, 28 Nov 2026,
  // services/live-rating-ask.js): Off or On, asked once. Taken from
  // onboarding's own window and its main frame (its "Live rating while you
  // play" step, the tour run again after a logout included), and from Home's
  // own view and its main frame only while main is asking there
  // (controller.liveRatingAskOpen: onboarded, not yet answered, Valorant,
  // nothing recording, no seal, no review being built). Anything but a
  // boolean, or any other sender, writes nothing.
  safeHandle(C.LIVE_RATING_ANSWER, async (_e, on) => {
    const now = () => ({ ok: false, on: store.get('liveRating') === true });
    if (typeof on !== 'boolean') return now();
    const fromTour = fromPage(_e, 'onboarding');
    const fromHome = !fromTour && fromPage(_e, 'home') && controller.liveRatingAskOpen?.() === true;
    if (!fromTour && !fromHome) return now();
    const r = liveRatingAsk.answer(store, on);
    if (!r.ok) return now();
    controller.onConfigChanged?.();
    return { ok: true, on: store.get('liveRating') === true };
  });

  safeHandle(C.STATE_GET, async () => controller.getState());
  safeHandle(C.SHELL_GET, async () => controller.getShell());
  // The history (9.1, the owner's item 7): a page's back arrow or its mouse's side buttons, and what it allows now.
  safeHandle(C.HISTORY_GO, async (_e, m) => (controller.navHistory ? controller.navHistory(m && typeof m === 'object' ? { dir: m.dir, from: m.from, fallback: m.fallback } : null) : null));
  safeHandle(C.HISTORY_GET, async () => (controller.historyState ? controller.historyState() : null));
  // Still while recording (9.1, the owner's item 9): what a surface loading now should be.
  safeHandle(C.STILL_GET, async () => (controller.stillState ? controller.stillState() : { still: false }));
  safeHandle(C.LIVE_GET, async () => (controller.getLive ? controller.getLive() : null));
  // The stream widget's address to the clipboard, main's to copy (the live rating).
  safeHandle(C.STREAM_WIDGET_COPY, async (_e, size) => (controller.copyRatingWidget ? controller.copyRatingWidget(size === 'compact' ? 'compact' : 'standard') : { ok: false }));

  safeHandle(C.CHAT_SEND, async (_e, messages, opts) => controller.chat(messages, opts && typeof opts === 'object' ? opts : {}));
  // Ask Coach's match (8.5.0): the list and the chip, main's to decide.
  safeHandle(C.CHAT_MATCHES, async () => controller.chatMatches());
  safeHandle(C.CHAT_MATCH, async (_e, id) => controller.chatMatch(typeof id === 'string' ? id : null));
  // A round link, a reply reported, an ID copied (Nov 2026): main decides each, nothing mid match.
  safeHandle(C.CHAT_ROUND, async (_e, id, round) => (controller.chatRound
    ? controller.chatRound(typeof id === 'string' ? id : null, Number.isInteger(round) ? round : null) : { ok: false }));
  safeHandle(C.CHAT_REPORT, async (_e, report) => (controller.chatReport
    ? controller.chatReport(report && typeof report === 'object' ? report : {}) : { ok: false }));
  safeHandle(C.CHAT_COPY, async (_e, text) => (controller.chatCopy ? controller.chatCopy(text) : { ok: false }));

  safeHandle(C.STATS_TEST, async () => controller.testTracker());

  safeHandle(C.REVIEWS_LIST, async (_e, game) => controller.listReviews(game));
  safeHandle(C.REVIEW_GET, async (_e, id) => controller.getReview(id));
  safeHandle(C.PATTERNS_GET, async (_e, game) => controller.getPatterns(game));
  safeHandle(C.PROGRESS_GET, async (_e, id) => controller.getProgress(typeof id === 'string' ? id : null));
  // Riot's rank record of one review, and the RR chips of Matches (8.7.9),
  // each null or {} mid match and sealed (index.js getReviewRiot, getReviewsRR).
  safeHandle(C.REVIEW_RIOT, async (_e, id) => (controller.getReviewRiot ? controller.getReviewRiot(typeof id === 'string' ? id : null) : null));
  safeHandle(C.REVIEW_EXPLAIN, async (_e, id, n) => controller.explainDeath(typeof id === 'string' ? id : null, Number(n)));
  // Try again on a review still missing the coach's read (9.4.1, index.js retryNarrative).
  safeHandle(C.REVIEW_NARRATIVE, async (_e, id) => controller.retryNarrative(typeof id === 'string' ? id : null));
  safeHandle(C.FLAG_KEY_TEST, async (_e, accel) => controller.testFlagKey(typeof accel === 'string' ? accel : ''));
  safeHandle(C.REVIEWS_RR, async (_e, game) => (controller.getReviewsRR ? controller.getReviewsRR(typeof game === 'string' ? game : null) : {}));
  safeHandle(C.BREAKDOWN_GET, async (_e, game, opts) => controller.getBreakdown(game, opts));
  safeHandle(C.MOMENTS_GET, async (_e, game) => controller.getMoments(game));
  safeHandle(C.BACKFILL_START, async () => controller.startBackfill());
  safeHandle(C.BACKFILL_STATUS, async () => controller.getBackfillStatus());
  safeHandle(C.IMPORT_GET, async (_e, withGate) => controller.importGet(withGate === true));
  safeHandle(C.IMPORT_PICK, async () => controller.importPick());
  safeHandle(C.IMPORT_START, async (_e, id) => controller.importStart(typeof id === 'string' ? id : null));
  safeHandle(C.IMPORT_CANCEL, async () => controller.importCancel());
  safeHandle(C.IMPORT_CLOSE, async () => controller.importClose());
  safeHandle(C.IMPORT_ACTION, async (_e, what, id) => controller.importAction(String(what || ''), typeof id === 'string' ? id : null));
  safeHandle(C.CLIPS_USAGE, async () => controller.clipsUsage());
  safeHandle(C.CLIPS_CLEAR, async () => controller.clearClips());
  // Deleting and storage (9.1, the owner's item 18): a whole match, one clip, a clip's file in Explorer, what is kept.
  safeHandle(C.MATCH_DELETE, async (_e, id) => controller.deleteMatch(typeof id === 'string' ? id : null));
  safeHandle(C.CLIP_DELETE, async (_e, id, name) => controller.deleteClip(typeof id === 'string' ? id : null, typeof name === 'string' ? name : null));
  safeHandle(C.CLIP_REVEAL, async (_e, id, name) => controller.revealClip(typeof id === 'string' ? id : null, typeof name === 'string' ? name : null));
  safeHandle(C.STORAGE_GET, async () => controller.storage());
  // Settings' Open folder under Keep full match recordings: main's own folder, never a page's path.
  safeHandle(C.KEPT_RECORDINGS_OPEN, async () => controller.openKeptRecordings());
  // Onboarding's PC check (8.3.1): what Node can tell of this PC, and the
  // recorder's encoder asks for the page to put to WebCodecs. Called through
  // the module, so check:onboardingriot can stand facts in for this PC's.
  safeHandle(C.PC_CHECK, async () => pcCheck.gather());

  safeHandle(C.STATS_DASHBOARD, async (_e, mode, force) => controller.getStatsDashboard(mode, force));
  safeHandle(C.STATS_REFRESH, async (_e, mode) => controller.getMatches(true, mode));
  safeHandle(C.STATS_MATCHES, async (_e, mode) => controller.getMatches(false, mode));
  safeHandle(C.STATS_RANK_HISTORY, async (_e, force) => controller.getRankHistory(force));
  safeHandle(C.CHAT_SEED, async () => controller.takeChatSeed());
  safeHandle(C.STATS_OPENED_FOR, async () => controller.takeStatsOpen());
  safeHandle(C.WEEKLY_GET, async () => controller.getWeeklyReport());
  safeHandle(C.LEARN_GET, async () => controller.getLearn());
  safeHandle(C.LEARN_PROGRESS, async (_e, p) => controller.setLearnProgress(p));
  safeHandle(C.LEARN_PROFILE, async (_e, p) => controller.setLearnProfile(p));
  safeHandle(C.LOL_REVIEW_GET, async () => controller.getLolReview());
  safeHandle(C.AILOG_GET, async (_e, id, scope) => controller.getAiLog(id, scope));
  safeHandle(C.AILOG_SESSIONS, async () => controller.getAiLogSessions());
  safeHandle(C.AILOG_CONFIRM, async (_e, id, scope) => controller.confirmAiLogDeaths(id, scope));
  safeHandle(C.AILOG_ASK, async (_e, payload) => controller.askAboutFrame(payload));
  safeHandle(C.APP_VERSION, async () => updater.getStatus());
  safeHandle(C.APP_UPDATE_CHECK, async () => updater.checkNow());
  // THE UPDATER IN THE BAR (9.1): what its control may show (null while the
  // player is playing), and its "Restart to update", taken from the bar's own
  // document alone (the main window, registry 'main') and refused mid match.
  safeHandle(C.UPDATE_GET, async () => updater.view());
  safeHandle(C.UPDATE_INSTALL, async (e) => (fromPage(e, 'main') ? updater.install() : { ok: false, error: 'not-ready' }));

  // ── fire-and-forget commands ──────────────────────────────────────────────
  safeOn(C.COACH_START,    () => guard('start',    () => controller.start()));
  safeOn(C.COACH_STOP,     () => guard('stop',     () => controller.stop()));
  safeOn(C.COACH_PAUSE,    () => guard('pause',    () => controller.pauseResume()));
  // The one window (8.1): a page by its id, and the top strip's buttons.
  safeOn(C.SHELL_NAV,      (_e, page) => guard('nav', () => controller.showPage(String(page || ''))));
  safeOn(C.SHELL_WINDOW,   (_e, action) => guard('window', () => controller.windowAction(String(action || ''))));
  // A page painted itself armed (8.2), checked against the view that sent it.
  safeOn(C.PAGE_READY,     (e, page) => guard('pageReady', () => controller.pageReady(String(page || ''), e.sender)));
  safeOn(C.OPEN_SETTINGS,  (_e, at) => guard('settings', () => controller.openSettings(at === 'clips' ? 'clips' : null)));
  // The row Settings was opened at (9.1), taken once by Settings as it shows.
  safeHandle(C.SETTINGS_AT, async () => (typeof controller.settingsAt === 'function' ? controller.settingsAt() : null));
  safeOn(C.OPEN_HISTORY,   () => guard('history',  () => controller.openHistory()));
  safeOn(C.OPEN_CHAT,      () => guard('chat',     () => controller.openChat()));
  // Home's Rank journey names the journey; anything else a page sends is Stats as it is.
  safeOn(C.OPEN_STATS,     (_e, what) => guard('stats', () => controller.openStats(what === 'journey' ? 'journey' : null)));
  safeOn(C.OPEN_WEEKLY,    () => guard('weekly',   () => controller.openWeekly()));
  safeOn(C.OPEN_LEARN,     () => guard('learn',    () => controller.openLearn()));
  safeOn(C.OPEN_AILOG,     (_e, sessionId) => guard('ailog', () => controller.openAiLog(sessionId)));
  safeOn(C.OPEN_CHAT_SEEDED, (_e, seed) => guard('chatSeeded', () => controller.openChatSeeded(seed)));
  // At one of its rounds when a page names one (8.7, Moments): a positive
  // integer and nothing else reaches the review.
  safeOn(C.REVIEW_OPEN,    (_e, id, round) => guard('reviewOpen',
    () => controller.openReviewById(id, Number.isInteger(round) && round > 0 ? round : null)));
  safeOn(C.REVIEW_AILOG,   (_e, id, at) => guard('reviewAiLog', () => controller.openReviewAiLog(id, at)));
  // The account page, or the sign up page for the licence window's "Get one":
  // a page names which, never a URL.
  safeOn(C.OPEN_PURCHASE,  (_e, which) => guard('purchase',
    () => shell.openExternal(which === 'signup' ? SIGNUP_URL : PURCHASE_URL)));
  safeOn(C.LICENSE_LOGOUT, () => guard('logout',   () => controller.logout()));
  safeOn(C.ONBOARDING_DONE,() => guard('onboarding', () => controller.finishOnboarding()));
  safeOn(C.APP_QUIT,       () => guard('quit',     () => controller.quit()));
}

/** A write that came from Settings' own page (its frame's file under renderer/settings). */
/**
 * The write came from the Settings page itself (round 4): its sender is the
 * Settings view's own webContents in the registry and the frame is that
 * webContents' main frame. Never told by a URL, which another page or a frame
 * inside one could carry.
 */
function fromSettings(e) { return fromPage(e, 'settings'); }
/** The same test for any page or window by its registry id (the live rating's question: Home, onboarding). */
function fromPage(e, id) {
  const view = registry.get(id);
  const wc = view && view.webContents;
  if (!wc || (typeof wc.isDestroyed === 'function' && wc.isDestroyed())) return false;
  if (!e || e.sender !== wc) return false;
  const f = e.senderFrame;
  const m = wc.mainFrame;
  if (!f || !m) return false;
  if (f === m) return true;
  // The same frame handed back as another wrapper: the same process and routing id.
  return Number.isInteger(f.routingId) && f.routingId === m.routingId && f.processId === m.processId;
}

function snapshotConfig() {
  const stats = store.get('playerStats');
  return {
    captureSpeed:    store.get('captureSpeed') || 'auto',
    advancedTips:    advancedCoaching.on(store),   // on when unset (8.8)
    riotId:          store.get('riotId'),
    playerStats:     stats && stats._riotId === (store.get('riotId') || '').trim() ? stats : null,
    // The last Riot ID shown to exist: by a profile, by Riot saying it has no
    // ranked one, or by a grading run listing its matches. Without it a player
    // with no ranked profile read as never connected (backfill.js).
    riotConnected:   store.get('riotConnected') || null,
    aiLog:           store.get('aiLog'),
    sounds:          store.get('sounds'),
    // The key that flags a death (8.13), '' when turned off.
    flagKey:         typeof store.get('flagKey') === 'string' ? store.get('flagKey') : 'F8',
    // The Trainer's settings, whole (trainer-math.js), the defaults until saved.
    trainerSettings: normaliseTrainerSettings(store.get('trainerSettings')),
    // The live status's four switches (Progress v3), on unless set off.
    liveMap:         store.get('liveMap') !== false,
    liveAgent:       store.get('liveAgent') !== false,
    liveScore:       store.get('liveScore') !== false,
    liveRound:       store.get('liveRound') !== false,
    // The live rating and its widget, off unless turned on (never the token).
    liveRating:       store.get('liveRating') === true,
    liveRatingStream: store.get('liveRating') === true && store.get('liveRatingStream') === true,
    // Help improve the coach, off unless turned on (never whether a forget is pending).
    improveCoach:     store.get('improveCoach') === true,
    panelMinimized:  store.get('panelMinimized'),
    // The log window's keyboard hint counts its own appearances. Same trap as
    // language below: without it here, getConfig() reads undefined, the counter
    // restarts from zero on every open, and a hint the user dismissed comes
    // straight back.
    ailogHintSeen:   store.get('ailogHintSeen'),
    // WRITTEN BUT NEVER READ BACK, which is why the language would not stick.
    //
    // setConfig persists any key, so choosing a language saved correctly and the
    // review followed it immediately, because the main process reads
    // store.get('language') directly. This snapshot is the renderer's ONLY view
    // of the config though, and language was missing from the list, so:
    //   - Settings read cfg.language as undefined and reset the picker to
    //     English every time it opened, making a saved choice look discarded
    //   - initI18n resolved the language to English on every refresh, so no
    //     window ever repainted, in any language
    // The result was an app that coached in German and looked entirely English,
    // and a Save button that appeared to do nothing. One missing line.
    language:        store.get('language'),
    captureQuality:  store.get('captureQuality'),
    // The renderer needs this to paint the right palette. A setting the
    // renderer writes but cannot read back is exactly how the language setting
    // silently never applied, which is what check:config now exists to catch.
    game:            store.get('game'),
    devGames:        store.get('devGames'),
    // The match recorder (8.3): Auto or Off and the size, which Settings
    // writes, and why Auto is off if it turned itself off, and how the last
    // session went, which only main writes.
    recordingMode:    store.get('recordingMode') === 'off' ? 'off' : 'auto',
    // '480', '720' or '1080' (recorder.js resOf), anything else saved '720'.
    recordingRes:     resOf(store.get('recordingRes')),
    recordingAutoOff: store.get('recordingAutoOff') || null,
    recordingLast:    store.get('recordingLast') || null,
    // The cap on the clips kept beside the reviews, in GB (5, 10, 20, 50).
    clipCapGB:        capGB(store.get('clipCapGB')),
    // Keep full match recordings (off by default, kept-recordings.js), and
    // about how many GB an hour of play takes at each size, from the bitrates.
    keepRecordings:   store.get('keepRecordings') === true,
    keptGBPerHour:    gbPerHour(),
  };
}

/**
 * Whether a call came from one of our own pages (8.11). web-guard already holds
 * every window to our files, so this is the second lock: a frame that is not a
 * file under src/renderer is refused.
 *
 * A REAL CALL WITHOUT A FRAME TO READ IS REFUSED (9.2). Every message a page
 * sends has its webContents as `sender`; its frame is null only once that frame
 * has navigated or gone, and its URL empty only before it has a document, and
 * neither is a page of ours to answer. Before 9.2 both were let through, and
 * the fire and forget channels below (start, stop, quit, the account's links)
 * never asked at all. Only an event with no sender, which no page can send (a
 * check's ipcMain.emit in main, a test's stand in), is taken without a frame.
 * test:ipcsender drives every channel this file registers.
 */
function fromOwnPage(event) {
  if (!event || !event.sender) return true;
  let f = null;
  try { f = event.senderFrame; } catch { return false; }
  if (!f) return false;
  let url = '';
  try { url = f.url; } catch { return false; }
  return !!url && isOwnPage(url);
}

function safeHandle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    if (!fromOwnPage(event)) {
      console.warn(`[ipc] ${channel} refused: not one of our pages`);
      return { ok: false, error: 'refused' };
    }
    try {
      return await fn(event, ...args);
    } catch (err) {
      console.error(`[ipc] ${channel} failed:`, err.message);
      return { ok: false, error: err.message };
    }
  });
}

/** A fire and forget channel, held to our own pages as an invoke is (9.2). */
function safeOn(channel, fn) {
  ipcMain.on(channel, (event, ...args) => {
    if (!fromOwnPage(event)) {
      console.warn(`[ipc] ${channel} refused: not one of our pages`);
      return;
    }
    fn(event, ...args);
  });
}

function guard(label, fn) {
  try { fn(); }
  catch (err) { console.error(`[ipc] ${label} failed:`, err.message); }
}

module.exports = registerIpc;
