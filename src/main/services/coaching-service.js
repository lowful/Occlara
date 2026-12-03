'use strict';

/**
 * OCCLARA COACHING, main's half (docs/claude/coaching.md). Not the AI coach:
 * a real coach the owner gave the role, and the players who linked them.
 *
 * Every request to /api/social/coaching goes from here with the account's own
 * auth, every answer reaches the Coaching page and Home's "From your coach"
 * card as finished words (src/shared/coaching.js), and the clips go straight
 * between this PC and the private bucket through the signed URLs the server
 * issues. Built in the shape of duos-service.js.
 *
 * NOTHING HERE RUNS MID MATCH. Every method answers null while a match is in
 * progress or the window is sealed (busy), asking nothing; the tick does
 * nothing then; and an upload or a download in flight is ABORTED the moment a
 * match starts (watched every half second while it runs). It is sent again,
 * whole, once the match is over.
 *
 * THE PLAYER'S SIDE (the tick, every TICK_MS, while linked):
 *   the summary queue  every saved Valorant review after the link (and, at
 *                      the link, the newest COACH.BACKFILL when the player
 *                      kept that switch on) goes up as a SUMMARY
 *                      (coaching.js summaryOf), sent again when its file moves
 *                      (a clip kept or deleted, a late grade); a review the
 *                      player deleted is withdrawn (POST /match/remove). The
 *                      queue is the store's `coachQueue`, so it survives a
 *                      match, a quit and a failure, and is sent whole after.
 *   clip uploads       while "Share my clips" is on: each flagged death clip
 *                      (d) of a shared match by itself, and any clip the coach
 *                      asked for (GET /wants), one at a time.
 *   progress           after a Practice mark or a Trainer run (noteProgress),
 *                      each open assignment judged on this PC (coaching.js
 *                      progressOf) and sent as numbers only, once per change.
 *
 * THE COACH'S SIDE: the roster, a player's matches, progress, focus and
 * assignments, asked when the page asks. A player's clip is downloaded only
 * when opened, into the coach cache (userData/coach-cache, CACHE_BYTES, least
 * recently used first out), checked to be a Matroska file before it is ever
 * played, and played through occlara-clip://coach/<link>/<rid>/<name>
 * (clip-scheme.js).
 *
 * FORGET: signing out, another account, Coaching switched off, or a licence
 * key alone with no session empties the cache, the queue and everything kept
 * of the link (forget). An unlink, by the player or the coach, empties the
 * player's side (forgetPlayer).
 *
 * deps: { api, auth, busy, reviews: { list, get, hasClip, clipFile, clipsOf, stampOf }, clipUrl(id, name),
 *         store, cacheDir, fetch, fs, now, log, broadcast(payload), peekStatus(), socialLive(),
 *         practiceState(), trainerState(), openPractice(key, title), openTrainer(id, from), catalog() }
 */

const path = require('path');
const nodeFs = require('fs');
const crypto = require('crypto');
const S = require('../../shared/coaching');
const duos = require('../../shared/duos');
const Display = require('../../shared/display');
const clipScheme = require('./clip-scheme');

const { COACH } = S;
const BASE = '/api/social/coaching';
const TICK_MS = 60 * 1000;
const TIMEOUT_MS = 8000;
const PUT_TIMEOUT_MS = 10 * 60 * 1000;
const BUSY_WATCH_MS = 500;
const LIVE_KEEP_MS = 15 * 60 * 1000;         // the status answer kept at least this long while live
const OFF_KEEP_MS = 6 * 60 * 60 * 1000;      // a "not live" this service asked itself, kept this long
const ME_LINKED_MS = 10 * 60 * 1000;         // GET /me asked again this often while linked
const ME_IDLE_MS = 6 * 60 * 60 * 1000;       // and this often while not
const WANTS_MS = 5 * 60 * 1000;              // the clips the coach asked for, asked this often
const RETRY_MS = 6 * 60 * 60 * 1000;         // a quota or an update refusal, tried again after this
const BACKOFF_MS = [60 * 1000, 5 * 60 * 1000, 15 * 60 * 1000, 60 * 60 * 1000];
const backoff = (n) => BACKOFF_MS[Math.min(Math.max(0, n), BACKOFF_MS.length - 1)];
const SCAN = 60;                             // the newest Valorant reviews looked at for the queue
const PUTS_PER_TICK = 20;
const MAX_TRIES = 5;
const CACHE_BYTES = 2 * 1024 * 1024 * 1024;  // a coach's copies of their players' clips
const MIME = 'video/x-matroska';
const EBML = [0x1a, 0x45, 0xdf, 0xa3];
const REF = /^[0-9a-f]{16}$/;
const RID = /^valorant-\d{10,16}-[a-z0-9]{1,12}$/;
const CLIP_NAME = duos.CLIP_NAME;
// A signed URL is https, never anything else (duos-service.js, 9.2).
const SIGNED_URL = /^https:\/\/[^\s/?#@]+\/\S*$/;
const signedUrl = (u) => typeof u === 'string' && u.length <= 4096 && SIGNED_URL.test(u);
const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
const timeOf = (v) => (Number.isFinite(v) ? v : typeof v === 'string' ? Date.parse(v) : NaN);

const WORDS = Object.freeze({
  codeShape: 'A code is 10 letters and digits, like K7M2Q-9XH4P.',
  notCoach: 'Only a coach can do that. The Occlara team gives the role.',
  update: 'Update Occlara to watch your players\' clips.',
  budget: `Your download limit for today, ${duos.bytesText(COACH.DOWNLOAD_BYTES_DAY)}, is used. Clips you opened before still play.`,
  clipGone: 'This clip is not shared any more. It was deleted, or the player stopped sharing it.',
  notClip: 'That file is not a clip, so it was not played.',
  clipFailed: 'That clip could not be downloaded. Try again in a moment.',
  ownGone: 'That clip is no longer on this PC.',
  pinFailed: 'The note could not be saved. Try again in a moment.',
  pinsFull: `This clip has ${COACH.PINS_PER_CLIP} notes, the most there can be.`,
  wantFailed: 'The ask could not be sent. Try again in a moment.',
  focusBad: `Up to ${COACH.FOCUS_MAX} notes, each up to ${COACH.FOCUS_CHARS} characters.`,
  focusFailed: 'The focus could not be saved. Try again in a moment.',
  assigned: 'Sent to your player.',
  assignFull: `This player has ${COACH.OPEN_ASSIGNMENTS_MAX} open assignments, the most there can be. Remove one first.`,
  assignBad: 'Pick what to assign and its goal first.',
  assignFailed: 'The assignment could not be sent. Try again in a moment.',
  openGone: 'That assignment is not there any more.',
  openReplayGone: 'That match is no longer on this PC, so it cannot be fought again.',
  openDrillGone: 'That drill is not in this version of Occlara.',
  openScenarioGone: 'That Trainer scenario is not in this version of Occlara.',
  labelBad: `A name is 1 to ${COACH.LABEL_CHARS} characters.`,
});

function createCoaching(deps = {}) {
  const api = deps.api;
  const auth = deps.auth;
  const busy = () => { try { return !!(deps.busy && deps.busy()); } catch { return true; } };
  const now = deps.now || (() => Date.now());
  const log = deps.log || (() => {});
  const store = deps.store || { get: () => undefined, set: () => {} };
  const reviews = deps.reviews || {};
  const broadcast = deps.broadcast || (() => {});
  const fsx = deps.fs || nodeFs;
  const fsp = fsx.promises;
  const fetchFn = deps.fetch || ((...a) => globalThis.fetch(...a));
  const cacheDir = deps.cacheDir || null;

  const status = { at: 0, coaching: false, known: false, ownNext: 0 };
  let ticker = null;
  let running = false;
  let upInflight = null;        // { ctrl } the player's upload under way
  let downInflight = null;      // { ctrl } the coach's download under way (its own, so one never aborts the other)
  let pausedForMatch = false;   // the upload in flight was aborted by a match starting
  let soon = null;              // a tick asked for sooner (a page action, a mark, a run)
  let progressDirty = true;
  let me = null;                // { at, data } the last GET /me, this account's
  let catalogCache = null;

  // ── Reading what this PC holds, never throwing ──────────────────────────
  const listOf = (game) => { try { const r = typeof reviews.list === 'function' ? reviews.list(game) : []; return Array.isArray(r) ? r : []; } catch { return []; } };
  const getOf = (id) => { try { return typeof reviews.get === 'function' ? reviews.get(id) : null; } catch { return null; } };
  const hasClip = (id, name) => { try { return typeof reviews.hasClip === 'function' && reviews.hasClip(id, name) === true; } catch { return false; } };
  const clipFile = (id, name) => { try { return typeof reviews.clipFile === 'function' ? reviews.clipFile(id, name) : null; } catch { return null; } };
  const clipNames = (id) => {
    try {
      const r = typeof reviews.clipsOf === 'function' ? reviews.clipsOf(id) : [];
      return (Array.isArray(r) ? r : []).map((c) => (typeof c === 'string' ? c : c && c.name)).filter((n) => typeof n === 'string' && CLIP_NAME.test(n)).sort();
    } catch { return []; }
  };
  /** What a review's summary rests on: its file's stamp and the clips beside it. A change sends it again. */
  const sigOf = (id) => {
    let stamp = '';
    try { stamp = typeof reviews.stampOf === 'function' ? String(reviews.stampOf(id) || '') : ''; } catch { stamp = ''; }
    return `${stamp}|${clipNames(id).join(',')}`;
  };
  const practiceState = () => { try { return deps.practiceState ? deps.practiceState() : null; } catch { return null; } };
  const trainerState = () => { try { return deps.trainerState ? deps.trainerState() : null; } catch { return null; } };

  // ── The server ──────────────────────────────────────────────────────────
  function credentialed() {
    try { return !!(api && typeof api.authHeaders === 'function' && Object.keys(api.authHeaders(auth)).length); } catch { return false; }
  }
  /** A session (an Authorization header), not a licence key alone: Coaching is an account's. */
  function isSession() {
    try { const h = api && typeof api.authHeaders === 'function' ? api.authHeaders(auth) : {}; return !!(h && (h.Authorization || h.authorization)); } catch { return false; }
  }
  async function call(method, p, body) {
    if (!credentialed()) return { ok: false, status: 401, data: { error: 'sign-in-required' } };
    try {
      return method === 'GET' ? await api.get(p, auth, TIMEOUT_MS) : await api.post(p, body || {}, auth, TIMEOUT_MS);
    } catch {
      return { offline: true };
    }
  }
  function problem(r) {
    if (!r || r.offline) return 'offline';
    if (r.status === 403 && r.data && r.data.error === 'sign-in-required') return 'sign-in-required';
    if (r.status === 403 && r.data && r.data.error === 'not-coach') return 'not-coach';
    if (r.status === 401 || r.status === 403) return 'signed-out';
    if (r.status === 503 && r.data && (r.data.error === 'coaching-not-live' || r.data.error === 'social-not-live')) return 'not-live';
    if (r.status === 426) return 'update';
    if (r.status === 429) return 'busy';
    if (r.status === 404) return 'not-found';
    return 'failed';
  }
  /** A refusal said in the page's words. */
  const lineOf = (p) => (p === 'not-coach' ? WORDS.notCoach : p === 'update' ? WORDS.update : S.linkLine(p === 'not-found' ? 'failed' : p));
  function noteNotLive(r) {
    if (problem(r) === 'not-live') { status.coaching = false; status.known = true; status.at = now(); }
  }

  /*
   * WHETHER COACHING IS OPEN (the Duos rule). While it is not known to be
   * live this service asks nothing of its own: it reads the status the
   * profiles service already holds (deps.peekStatus, its `coaching` field).
   * Once live, its answer is kept at least LIVE_KEEP_MS, then asked again
   * here, only while live, to notice it switched off. A profiles service that
   * holds no `coaching` field (it says live but not this) is answered by one
   * ask of this service's own, kept the same way. Null when not known yet.
   */
  function adopt(p) {
    if (!p || typeof p.live !== 'boolean' || !Number.isFinite(p.at) || p.at <= status.at) return false;
    if (p.live === true && typeof p.coaching !== 'boolean') return false;
    status.coaching = !!(p.live && p.coaching); status.at = p.at; status.known = true;
    return true;
  }
  const peek = () => { try { return typeof deps.peekStatus === 'function' ? deps.peekStatus() : null; } catch { return null; } };
  async function askStatus() {
    const r = await call('GET', '/api/social/status');
    if (r.ok && r.data) adopt({ live: r.data.live === true, coaching: r.data.coaching === true, at: Math.max(now(), status.at + 1) });
    else if (status.known) status.at = now() - LIVE_KEEP_MS + 5 * 60 * 1000;   // not reached: kept, asked again in 5 minutes
    status.ownNext = now() + 5 * 60 * 1000;
  }
  async function live() {
    const p = peek();
    adopt(p);
    const fieldless = !!(p && p.live === true && typeof p.coaching !== 'boolean');
    if (status.known && status.coaching && now() - status.at >= LIVE_KEEP_MS) await askStatus();
    else if (fieldless && now() >= status.ownNext && (!status.known || (!status.coaching && now() - status.at >= OFF_KEEP_MS))) await askStatus();
    return status.known ? status.coaching : null;
  }
  /** For the shell, the page and Home: the profiles service's own ask (it remembers its answer a minute), then its answer. */
  async function liveForPage() {
    if (typeof deps.socialLive === 'function') {
      try {
        const r = await deps.socialLive();
        if (r && typeof r.live === 'boolean') adopt({ live: r.live, coaching: typeof r.coaching === 'boolean' ? r.coaching : undefined, at: now() });
      } catch { /* the peek below */ }
    }
    return live();
  }

  // ── The link, as this PC knows it ───────────────────────────────────────
  /** { ref, since, share { matches, clips } } or null. */
  const linkNow = () => {
    const l = store.get('coachLink');
    return isObj(l) && REF.test(String(l.ref || '')) ? { ref: l.ref, since: Number(l.since) || 0, share: { matches: !(l.share && l.share.matches === false), clips: !(l.share && l.share.clips === false) } } : null;
  };
  const obj = (k) => { const v = store.get(k); return isObj(v) ? v : {}; };
  const queue = () => obj('coachQueue');
  const saveQueue = (q) => store.set('coachQueue', q);
  const sentMap = () => obj('coachSent');
  const saveSent = (s) => store.set('coachSent', s);
  const clipSlots = () => obj('coachClips');
  const saveClips = (c) => store.set('coachClips', c);

  /** The player's side forgotten: the link, the queue, what was sent, the clips, the progress. */
  function forgetPlayer() {
    if (upInflight) upInflight.ctrl.abort();
    // Written only where something is kept: the tick forgets on every minute it is off.
    const clear = (k, empty) => {
      const v = store.get(k);
      const isEmpty = v === undefined || v === null || v === 0 || (Array.isArray(v) && !v.length) || (isObj(v) && !Object.keys(v).length);
      if (!isEmpty) store.set(k, empty);
    };
    clear('coachLink', null);
    for (const k of ['coachQueue', 'coachSent', 'coachClips', 'coachProgress']) clear(k, {});
    clear('coachWants', []);
    for (const k of ['coachWantsAt', 'coachQueueNext', 'coachQueueFails', 'coachClipsNext']) clear(k, 0);
  }

  /** GET /me's answer taken in: the link this PC keeps follows it. */
  function noteMe(data) {
    me = { at: now(), data: isObj(data) ? data : { coach: null, link: null, bonusGiven: 0 } };
    store.set('coachMeAt', now());
    const l = me.data.link;
    const had = linkNow();
    if (!isObj(l) || !REF.test(String(l.ref || ''))) { if (had) forgetPlayer(); return; }
    if (had && had.ref !== l.ref) forgetPlayer();
    const kept = linkNow();
    const share = { matches: !(l.share && l.share.matches === false), clips: !(l.share && l.share.clips === false) };
    const linked = timeOf(l.linkedAt);
    let since = kept ? kept.since : (Number.isFinite(linked) ? linked : now());
    // Matches turned off deletes what they shared: nothing is kept as sent, and only what comes after goes.
    if (kept && kept.share.matches && !share.matches) { saveSent({}); saveQueue({}); }
    if (kept && !kept.share.matches && share.matches) since = now();
    if (kept && kept.share.clips && !share.clips) { saveClips({}); if (upInflight) upInflight.ctrl.abort(); }
    store.set('coachLink', { ref: l.ref, since, share });
    progressDirty = true;
  }
  async function fetchMe() {
    const r = await call('GET', `${BASE}/me`);
    if (r.ok && r.data) { noteMe(r.data); return { ok: true, data: me.data }; }
    noteNotLive(r);
    if (r.status === 401 || r.status === 403) { me = null; if (linkNow()) forgetPlayer(); store.set('coachMeAt', now()); }
    return { ok: false, r };
  }
  async function meDue() {
    const at = Number(store.get('coachMeAt')) || 0;
    const every = linkNow() ? ME_LINKED_MS : ME_IDLE_MS;
    if (me && now() - me.at < every) return;
    if (!me && at && now() - at < every && !linkNow()) return;   // not linked, asked lately: nothing to ask
    if (now() < (Number(store.get('coachMeNext')) || 0)) return;
    const got = await fetchMe();
    if (!got.ok && !(got.r && (got.r.status === 401 || got.r.status === 403))) {
      const n = Number(store.get('coachMeFails')) || 0;
      store.set('coachMeFails', n + 1);
      store.set('coachMeNext', now() + backoff(n));
    } else store.set('coachMeFails', 0);
  }

  /** The server's assignment with the snake case names the shared model reads too. */
  const norm = (a) => (isObj(a) ? { ...a, target_ref: a.target_ref || a.targetRef || null, created_at: a.created_at || a.createdAt || null, done_at: a.done_at || a.doneAt || null } : a);

  // ── The catalog (the assign picker, and every assignment's title) ───────
  function catalog() {
    if (catalogCache) return catalogCache;
    let c = null;
    try { c = typeof deps.catalog === 'function' ? deps.catalog() : null; } catch { c = null; }
    if (!c) {
      const read = (f) => { try { return JSON.parse(nodeFs.readFileSync(path.join(__dirname, '..', '..', 'shared', f), 'utf8')); } catch { return null; } };
      c = S.catalogOf(read('drill-library.json'), read('trainer-scenarios.json'));
    }
    catalogCache = c && Array.isArray(c.drills) && Array.isArray(c.scenarios) ? c : { drills: [], scenarios: [] };
    return catalogCache;
  }

  // ── Progress, judged on this PC ─────────────────────────────────────────
  function progressByRef(assignments) {
    const p = practiceState();
    const t = trainerState();
    const out = {};
    for (const a of Array.isArray(assignments) ? assignments : []) {
      if (!isObj(a) || !REF.test(String(a.ref || ''))) continue;
      let v = null;
      try { v = S.progressOf(norm(a), p, t); } catch { v = null; }
      if (v) out[a.ref] = v;
    }
    return out;
  }

  // ── The page's state ────────────────────────────────────────────────────
  function uploadModel() {
    const sent = Object.values(sentMap()).filter((v) => isObj(v) && !v.refused).length;
    const waiting = Object.values(queue()).filter((op) => op === 'put').length;
    const slots = Object.values(clipSlots());
    const up = slots.filter((s) => s && s.st === 'done').length;
    const clipWait = slots.filter((s) => s && s.st === 'wait').length;
    const lines = [];
    lines.push(sent ? `Shared ${sent === 1 ? 'one match' : `${sent} matches`} and ${up === 1 ? 'one clip' : `${up} clips`} with your coach.` : 'Nothing shared yet. Matches you play from now on are shared here.');
    if (waiting || clipWait) lines.push(`${waiting + clipWait === 1 ? 'One more goes' : `${waiting + clipWait} more go`} up after your match, one at a time.`);
    if (store.get('coachQuotaUntil') && now() < Number(store.get('coachQuotaUntil'))) lines.push(`Your upload limit, ${duos.bytesText(COACH.UPLOAD_BYTES)} in ${COACH.QUOTA_DAYS} days, is reached. Clips wait until older uploads leave the window.`);
    return { line: lines.join(' '), matches: sent, clips: up, waiting: waiting + clipWait };
  }

  function playerModel(link) {
    if (!isObj(link)) return null;
    const cat = catalog();
    const assignments = (Array.isArray(link.assignments) ? link.assignments : []).filter((a) => isObj(a) && a.state !== 'removed');
    const prog = progressByRef(assignments.filter((a) => a.state === 'open'));
    const views = assignments.map((a) => {
      const v = S.assignmentView(norm(a), a.state === 'open' ? prog[a.ref] || null : null, cat);
      return v ? { ...v, state: a.state } : null;
    }).filter(Boolean);
    // The coach's notes on the player's own clips, by match, the match named from this PC's review.
    const byRid = new Map();
    for (const p of Array.isArray(link.pins) ? link.pins : []) {
      if (!isObj(p) || !RID.test(String(p.rid || '')) || !CLIP_NAME.test(String(p.name || ''))) continue;
      if (!byRid.has(p.rid)) byRid.set(p.rid, []);
      byRid.get(p.rid).push(p);
    }
    const pins = [...byRid.entries()].map(([rid, list]) => {
      const saved = getOf(rid);
      let title = 'A match you deleted';
      let when = '';
      let s = null;
      if (saved) {
        try { s = S.summaryOf(saved); } catch { s = null; }
        const row = s ? S.matchRow(s, now()) : null;
        title = row ? row.title : 'A match';
        when = row ? row.when : '';
      }
      const names = [...new Set(list.map((p) => p.name))].sort();
      return {
        rid, title, when,
        clips: names.map((name) => ({
          name, title: S.clipTitle(name, s), own: hasClip(rid, name),
          pins: list.filter((p) => p.name === name).sort((a, b) => a.ms - b.ms)
            .map((p) => ({ ref: p.ref, ms: p.ms, at: duos.clockText(p.ms / 1000), text: p.text })),
        })),
      };
    });
    const linked = timeOf(link.linkedAt);
    return {
      ref: link.ref,
      coach: typeof link.coachName === 'string' && link.coachName ? link.coachName : 'Your coach',
      linkedLine: Number.isFinite(linked) ? `Linked ${Display.matchDay(linked, now())}` : null,
      share: { matches: link.share ? link.share.matches !== false : true, clips: link.share ? link.share.clips !== false : true },
      focus: (Array.isArray(link.focus) ? link.focus : []).filter((f) => isObj(f) && typeof f.text === 'string' && f.text)
        .map((f) => ({ text: f.text, key: f.key || null, title: f.key ? S.titleOf(f.key) : null })),
      assignments: views,
      open: views.filter((v) => v.state === 'open' && !v.done).length,
      pins,
      uploads: uploadModel(),
    };
  }

  function coachModel(c) {
    if (!isObj(c)) return null;
    const exp = c.code && c.code.live ? timeOf(c.code.expiresAt) : NaN;
    return {
      code: c.code && c.code.live ? { live: true, line: Number.isFinite(exp) ? `Your roster code ${duos.leftText(new Date(exp).toISOString(), now())}.` : 'Your roster code works.' } : null,
      seats: Number(c.seats) || 0,
      players: Number(c.players) || 0,
      seatsLine: `${Number(c.players) || 0} of ${Number(c.seats) || 0} players linked`,
    };
  }

  async function state(opts) {
    if (busy()) return null;
    const only = opts && opts.only === 'live';
    if (!credentialed()) return only ? { coaching: false, sharingClips: false } : { coaching: null, problem: 'signed-out', player: null, coach: null };
    const on = await liveForPage();
    // A match may have started while it was asked: nothing comes out then.
    if (busy()) return null;
    if (only) {
      const l = linkNow();
      return { coaching: on === true, sharingClips: !!(on === true && l && l.share.clips) };
    }
    if (on === null) return { coaching: null, problem: 'offline', player: null, coach: null };
    if (!on) return { coaching: false, problem: 'not-live', player: null, coach: null };
    if (!isSession()) return { coaching: true, problem: 'sign-in-required', line: S.linkLine('sign-in-required'), player: null, coach: null };
    const got = await fetchMe();
    if (busy()) return null;
    if (!got.ok) {
      const p = problem(got.r);
      noteNotLive(got.r);
      return { coaching: p !== 'not-live', problem: p, line: lineOf(p), player: null, coach: null };
    }
    const d = me.data;
    // The page was opened: a good time to send what waits (never mid match: the tick says so).
    kick();
    return {
      coaching: true,
      problem: null,
      player: playerModel(d.link),
      coach: coachModel(d.coach),
      bonusGiven: Number(d.bonusGiven) || 0,
      noCoach: d.link ? null : S.SAID['no-coach'],
      linkBonus: S.LINK_BONUS,
      share: S.SHARE,
      names: S.NAMES_NOTE,
    };
  }

  /** After an action: the page told, the tick asked to run soon. */
  function moved() { broadcast({}); kick(); }

  // ── The player's actions ────────────────────────────────────────────────
  async function link(x) {
    if (busy()) return null;
    const o = isObj(x) ? x : {};
    const code = S.codeOf(typeof o.code === 'string' ? o.code : '');
    if (!code) return { ok: false, reason: 'bad-code', line: WORDS.codeShape, bonusLine: null, state: null };
    const sh = isObj(o.share) ? o.share : {};
    const share = { matches: sh.matches !== false, clips: sh.clips !== false };
    const r = await call('POST', `${BASE}/link`, { code, share });
    if (busy()) return null;
    if (r.offline || !r.ok) {
      const p = problem(r);
      noteNotLive(r);
      const reason = p === 'not-found' ? 'failed' : p;
      return { ok: false, reason, line: lineOf(reason), bonusLine: null, state: null };
    }
    const d = r.data || {};
    if (d.ok !== true) return { ok: false, reason: String(d.reason || 'failed'), line: S.linkLine(d.reason || 'failed'), bonusLine: null, state: null };
    // A fresh link: nothing of an older one is kept, and the backfill waits in the queue.
    forgetPlayer();
    const l = isObj(d.link) ? d.link : {};
    const linkedAt = timeOf(l.linkedAt);
    if (REF.test(String(l.ref || ''))) {
      const s = isObj(l.share) ? { matches: l.share.matches !== false, clips: l.share.clips !== false } : share;
      store.set('coachLink', { ref: l.ref, since: Number.isFinite(linkedAt) ? linkedAt : now(), share: s });
      if (o.backfill === true && s.matches) {
        const q = {};
        for (const row of listOf('valorant').filter((rw) => rw && RID.test(String(rw.id || ''))).slice(0, COACH.BACKFILL)) q[row.id] = 'put';
        saveQueue(q);
      }
    }
    me = null;
    const out = {
      ok: true, reason: 'linked',
      line: S.linkLine('linked', { coachName: typeof l.coachName === 'string' ? l.coachName : null }),
      bonusLine: S.bonusLine(d.bonus),
      state: await state(),
    };
    moved();
    return out;
  }

  async function unlink() {
    if (busy()) return null;
    const r = await call('POST', `${BASE}/unlink`, {});
    if (busy()) return null;
    if (r.offline || !r.ok) return { ok: false, line: lineOf(problem(r)), state: null };
    forgetPlayer();
    me = null;
    const out = { ok: true, line: S.SAID.unlinked, state: await state() };
    moved();
    return out;
  }

  async function share(x) {
    if (busy()) return null;
    const o = isObj(x) ? x : {};
    const body = {};
    if (typeof o.matches === 'boolean') body.matches = o.matches;
    if (typeof o.clips === 'boolean') body.clips = o.clips;
    if (!Object.keys(body).length) return { ok: false, state: null };
    const r = await call('POST', `${BASE}/share`, body);
    if (busy()) return null;
    if (r.offline || !r.ok || !r.data || r.data.ok !== true) return { ok: false, line: lineOf(r.offline || !r.ok ? problem(r) : 'failed'), state: null };
    const was = linkNow();
    if (was && isObj(r.data.share)) {
      const s = { matches: r.data.share.matches !== false, clips: r.data.share.clips !== false };
      let since = was.since;
      if (was.share.matches && !s.matches) { saveSent({}); saveQueue({}); }
      if (!was.share.matches && s.matches) since = now();
      if (was.share.clips && !s.clips) { saveClips({}); if (upInflight) upInflight.ctrl.abort(); }
      store.set('coachLink', { ref: was.ref, since, share: s });
    }
    me = null;
    const out = { ok: true, state: await state() };
    moved();
    return out;
  }

  /** An assignment opened: Practice at the drill, the Trainer at the scenario, or Fight it again. */
  async function open(ref) {
    if (busy()) return null;
    if (!REF.test(String(ref || ''))) return { ok: false, line: WORDS.openGone };
    if (!me || !me.data || !me.data.link) await fetchMe();
    if (busy()) return null;
    const l = me && me.data && me.data.link;
    const a = l && Array.isArray(l.assignments) ? l.assignments.find((x) => isObj(x) && x.ref === ref && x.state !== 'removed') : null;
    if (!a) return { ok: false, line: WORDS.openGone };
    const target = a.targetRef || a.target_ref;
    let opened = false;
    try {
      if (a.kind === 'drill') opened = !!(deps.openPractice && deps.openPractice(`drill:${target}`, 'From your coach'));
      else if (a.kind === 'trainer') opened = !!(deps.openTrainer && deps.openTrainer(target, 'coach'));
      else if (a.kind === 'replay') opened = !!(deps.openTrainer && deps.openTrainer(`replay:${target}`, 'coach'));
    } catch { opened = false; }
    if (opened) return { ok: true };
    return { ok: false, line: a.kind === 'replay' ? WORDS.openReplayGone : a.kind === 'drill' ? WORDS.openDrillGone : WORDS.openScenarioGone };
  }

  /** Home's "From your coach", or null: mid match, signed out, off, no link. Asks the server at most as the tick does. */
  async function home() {
    if (busy() || !credentialed() || !isSession()) return null;
    const on = await live();
    if (on !== true) return null;
    if (!me || now() - me.at >= ME_LINKED_MS) {
      if (!linkNow() && me) return null;
      await fetchMe();
    }
    if (busy() || !me || !me.data || !me.data.link) return null;
    const l = me.data.link;
    const assignments = (Array.isArray(l.assignments) ? l.assignments : []).map(norm);
    try { return S.homeModel({ ...l, assignments }, progressByRef(assignments), catalog()); } catch { return null; }
  }

  /** The player's own kept clip, for a coach's note on it. */
  function ownClip(x) {
    if (busy()) return null;
    const o = isObj(x) ? x : {};
    const rid = String(o.rid || '');
    const name = String(o.name || '');
    if (!RID.test(rid) || !CLIP_NAME.test(name) || !hasClip(rid, name) || typeof deps.clipUrl !== 'function') return { ok: false, line: WORDS.ownGone };
    return { ok: true, url: deps.clipUrl(rid, name) };
  }

  // ── The coach's actions ─────────────────────────────────────────────────
  async function makeCode() {
    if (busy()) return null;
    const r = await call('POST', `${BASE}/code`, {});
    if (busy()) return null;
    if (r.offline || !r.ok || !r.data || typeof r.data.code !== 'string') return { ok: false, code: null, codeLine: null, line: lineOf(r.offline || !r.ok ? problem(r) : 'failed') };
    const exp = r.data.expiresAt;
    moved();
    return {
      ok: true, code: r.data.code,
      codeLine: exp ? `It ${duos.leftText(exp, now())}, and works for every player until you make a new one.` : null,
      line: 'Send this code to your players. It is shown once: making a new one stops this one.',
    };
  }

  function playerRow(p) {
    const linked = timeOf(p.linkedAt);
    const last = timeOf(p.lastMatchAt);
    const n = Number(p.matches) || 0;
    return {
      link: p.link, label: p.label, name: p.name || null,
      linkedAt: Number.isFinite(linked) ? `Linked ${Display.matchDay(linked, now())}` : '',
      lastMatch: Number.isFinite(last) ? `Last match ${Display.matchWhen(last, now())}` : 'No shared match yet',
      matches: n,
      matchesLine: n === 1 ? 'One shared match' : `${n} shared matches`,
      share: isObj(p.share) ? { matches: p.share.matches !== false, clips: p.share.clips !== false } : { matches: true, clips: true },
      open: Number(p.open) || 0,
    };
  }

  async function players() {
    if (busy()) return null;
    const r = await call('GET', `${BASE}/players`);
    if (busy()) return null;
    if (r.offline || !r.ok || !r.data || !Array.isArray(r.data.players)) return { ok: false, players: [], line: lineOf(problem(r)) };
    const list = r.data.players.filter((p) => isObj(p) && REF.test(String(p.link || '')));
    pruneCache(new Set(list.map((p) => p.link)));
    return { ok: true, players: list.map(playerRow) };
  }

  async function player(x) {
    if (busy()) return null;
    const lk = String((isObj(x) && x.link) || '');
    if (!REF.test(lk)) return { ok: false, line: lineOf('not-found') };
    const [ps, ms] = await Promise.all([call('GET', `${BASE}/players`), call('GET', `${BASE}/player/matches?link=${encodeURIComponent(lk)}`)]);
    if (busy()) return null;
    if (ms.offline || !ms.ok) return { ok: false, line: ms.status === 404 ? 'This player is not linked to you any more.' : lineOf(problem(ms)) };
    const row = ps.ok && ps.data && Array.isArray(ps.data.players) ? ps.data.players.find((p) => isObj(p) && p.link === lk) : null;
    const d = ms.data || {};
    const summaries = (Array.isArray(d.matches) ? d.matches : []).filter((s) => isObj(s) && RID.test(String(s.rid || '')));
    // The player's focus and assignments, where the server answers them with the matches.
    const focus = (Array.isArray(d.focus) ? d.focus : Array.isArray(row && row.focus) ? row.focus : []).filter((f) => isObj(f) && typeof f.text === 'string');
    const raw = (Array.isArray(d.assignments) ? d.assignments : Array.isArray(row && row.assignments) ? row.assignments : []).filter((a) => isObj(a) && a.state !== 'removed').map(norm);
    const cat = catalog();
    let progress = null;
    try { progress = S.progressView(summaries, focus, raw, { catalog: cat, now: now() }); } catch { progress = null; }
    return {
      ok: true,
      player: row ? playerRow(row) : { link: lk, label: 'Your player', name: null },
      matches: summaries.slice().sort((a, b) => (b.at || 0) - (a.at || 0)).map((s) => S.matchRow(s, now())).filter(Boolean),
      progress,
      focus: focus.map((f) => ({ text: f.text, key: f.key || null, title: f.key ? S.titleOf(f.key) : null })),
      assignments: raw.map((a) => { const v = S.assignmentView(a, null, cat); return v ? { ...v, state: a.state } : null; }).filter(Boolean),
    };
  }

  async function match(x) {
    if (busy()) return null;
    const o = isObj(x) ? x : {};
    const lk = String(o.link || '');
    const rid = String(o.rid || '');
    if (!REF.test(lk) || !RID.test(rid)) return { ok: false, line: lineOf('not-found') };
    const r = await call('GET', `${BASE}/player/match?link=${encodeURIComponent(lk)}&rid=${encodeURIComponent(rid)}`);
    if (busy()) return null;
    if (r.offline || !r.ok || !r.data || !isObj(r.data.summary)) return { ok: false, line: r.status === 404 ? 'This match is not shared any more.' : lineOf(problem(r)) };
    const d = r.data;
    const pins = (Array.isArray(d.pins) ? d.pins : []).map((p) => ({ ...p, rid }));
    const view = S.matchView(d.summary, { clips: Array.isArray(d.clips) ? d.clips : undefined, pins, now: now() });
    if (!view) return { ok: false, line: lineOf('failed') };
    for (const round of view.rounds) {
      for (const c of round.clips) c.url = cached(lk, rid, c.name) ? clipScheme.coachUrlFor(lk, rid, c.name) : null;
    }
    const replays = (d.summary.deaths || []).filter((x2) => x2 && x2.replay === true).map((x2) => `${rid}:${x2.n}`);
    return { ok: true, match: { ...view, link: lk, replays } };
  }

  // ── The coach cache ─────────────────────────────────────────────────────
  const indexFile = () => (cacheDir ? path.join(cacheDir, 'index.json') : null);
  let index = null;
  function loadIndex() {
    if (index) return index;
    index = { entries: {} };
    try { const raw = JSON.parse(fsx.readFileSync(indexFile(), 'utf8')); if (raw && isObj(raw.entries)) index = raw; } catch { /* a fresh cache */ }
    return index;
  }
  function saveIndex() {
    if (!cacheDir) return;
    try { fsx.mkdirSync(cacheDir, { recursive: true }); fsx.writeFileSync(indexFile(), JSON.stringify(index)); } catch (e) { log(`[coaching] the clip cache index was not written: ${e.message}`); }
  }
  const keyOf = (lk, rid, name) => `${lk}-${rid}-${name}`;
  const fileOf = (lk, rid, name) => (cacheDir && REF.test(lk) && RID.test(rid) && CLIP_NAME.test(name) ? path.join(cacheDir, keyOf(lk, rid, name)) : null);
  function cached(lk, rid, name) {
    const f = fileOf(lk, rid, name);
    if (!f || !loadIndex().entries[keyOf(lk, rid, name)]) return false;
    try { return fsx.statSync(f).isFile(); } catch { return false; }
  }
  /** The scheme's lookup: a cached copy of a player's clip, or null. Marks it used. */
  function cacheFile(lk, rid, name) {
    if (!cached(lk, rid, name)) return null;
    const e = loadIndex().entries[keyOf(lk, rid, name)];
    if (now() - (e.usedAt || 0) > 60000) { e.usedAt = now(); saveIndex(); }
    return fileOf(lk, rid, name);
  }
  function dropEntry(key) {
    if (!loadIndex().entries[key]) return;
    try { fsx.rmSync(path.join(cacheDir, key), { force: true }); } catch { /* gone */ }
    delete index.entries[key];
  }
  function evict(cap = CACHE_BYTES) {
    const list = Object.entries(loadIndex().entries).sort((a, b) => (a[1].usedAt || 0) - (b[1].usedAt || 0));
    let total = list.reduce((n, [, e]) => n + (e.bytes || 0), 0);
    for (const [key, e] of list) {
      if (total <= cap) break;
      dropEntry(key);
      total -= e.bytes || 0;
    }
    saveIndex();
  }
  /** Clips of players no longer linked, or older than a clip lives, leave this PC. */
  function pruneCache(links) {
    if (!cacheDir) return;
    const idx = loadIndex();
    let changed = false;
    for (const [key, e] of Object.entries(idx.entries)) {
      if (!links.has(e.link) || now() - (e.at || 0) > COACH.KEEP_DAYS * 86400000) { dropEntry(key); changed = true; }
    }
    if (changed) saveIndex();
  }
  function sweepStrays() {
    if (!cacheDir) return 0;
    let names = [];
    try { names = fsx.readdirSync(cacheDir); } catch { return 0; }
    const keep = new Set(Object.keys(loadIndex().entries));
    keep.add('index.json');
    let n = 0;
    for (const f of names) {
      if (keep.has(f)) continue;
      try { fsx.rmSync(path.join(cacheDir, f), { force: true, recursive: true }); n++; } catch { /* in use: next time */ }
    }
    return n;
  }
  function wipeCache() {
    if (!cacheDir) return;
    const idx = loadIndex();
    if (Object.keys(idx.entries).length) { for (const key of Object.keys(idx.entries)) dropEntry(key); saveIndex(); }
    sweepStrays();
  }

  /** A player's clip opened: from the cache, else downloaded now through a signed URL, checked to be a Matroska file. */
  async function openClip(x) {
    if (busy()) return null;
    const o = isObj(x) ? x : {};
    const lk = String(o.link || '');
    const rid = String(o.rid || '');
    const name = String(o.name || '');
    if (!REF.test(lk) || !RID.test(rid) || !CLIP_NAME.test(name) || !cacheDir) return { ok: false, line: WORDS.clipFailed };
    if (cached(lk, rid, name)) { cacheFile(lk, rid, name); return { ok: true, url: clipScheme.coachUrlFor(lk, rid, name) }; }
    const r = await call('POST', `${BASE}/clip/url`, { link: lk, rid, name });
    if (busy()) return null;
    if (r.offline) return { ok: false, line: S.SAID.offline };
    if (!r.ok) {
      const why = r.data && r.data.reason;
      return { ok: false, line: r.status === 426 || why === 'update' ? WORDS.update : why === 'budget' || r.status === 429 ? WORDS.budget : r.status === 404 ? WORDS.clipGone : S.SAID.failed };
    }
    const url = r.data && r.data.url;
    if (!signedUrl(url)) return { ok: false, line: S.SAID.failed };
    const tmp = path.join(cacheDir, `${lk}-${crypto.randomBytes(4).toString('hex')}.part`);
    try {
      await fsp.mkdir(cacheDir, { recursive: true });
      const ctrl = new AbortController();
      downInflight = { ctrl };
      const timer = setTimeout(() => ctrl.abort(), PUT_TIMEOUT_MS);
      const watch = setInterval(() => { if (busy()) ctrl.abort(); }, BUSY_WATCH_MS);
      let buf;
      try {
        const res = await fetchFn(url, { method: 'GET', signal: ctrl.signal });
        if (!res || !res.ok) throw new Error(`download answered ${res && res.status}`);
        buf = Buffer.from(await res.arrayBuffer());
      } finally { clearTimeout(timer); clearInterval(watch); downInflight = null; }
      if (buf.length > COACH.CLIP_MAX_BYTES || buf.length < 64) throw new Error('not a clip (its size)');
      if (!EBML.every((b, i) => buf[i] === b)) throw new Error('not a Matroska file');
      if (busy()) throw new Error('a match started');
      await fsp.writeFile(tmp, buf);
      await fsp.rename(tmp, fileOf(lk, rid, name));
      loadIndex().entries[keyOf(lk, rid, name)] = { link: lk, rid, name, bytes: buf.length, at: now(), usedAt: now() };
      evict();
      return { ok: true, url: clipScheme.coachUrlFor(lk, rid, name) };
    } catch (e) {
      try { await fsp.rm(tmp, { force: true }); } catch { /* none */ }
      log(`[coaching] a player's clip was not opened: ${e.message}`);
      if (busy()) return null;
      return { ok: false, line: /Matroska|size/.test(e.message) ? WORDS.notClip : WORDS.clipFailed };
    }
  }

  async function want(x) {
    if (busy()) return null;
    const o = isObj(x) ? x : {};
    const body = { link: String(o.link || ''), rid: String(o.rid || ''), name: String(o.name || '') };
    if (!REF.test(body.link) || !RID.test(body.rid) || !CLIP_NAME.test(body.name)) return { ok: false, line: WORDS.wantFailed };
    const r = await call('POST', `${BASE}/clip/want`, body);
    if (busy()) return null;
    if (r.offline || !r.ok || !r.data || r.data.ok !== true) return { ok: false, line: r.offline || !r.ok ? lineOf(problem(r)) : WORDS.wantFailed };
    moved();
    return { ok: true, line: S.CLIP_WORDS.wanted };
  }

  async function pin(x) {
    if (busy()) return null;
    const o = isObj(x) ? x : {};
    const v = S.validPin({ ms: o.ms, text: o.text });
    const lk = String(o.link || '');
    const rid = String(o.rid || '');
    const name = String(o.name || '');
    if (!REF.test(lk) || !RID.test(rid) || !CLIP_NAME.test(name)) return { ok: false, line: WORDS.pinFailed };
    if (!v.ok) return { ok: false, line: v.error === 'text' ? `A note is 1 to ${COACH.PIN_CHARS} characters.` : WORDS.pinFailed };
    const r = await call('POST', `${BASE}/pin`, { link: lk, rid, name, ms: v.value.ms, text: v.value.text });
    if (busy()) return null;
    if (r.offline || !r.ok || !r.data || r.data.ok !== true || !REF.test(String(r.data.ref || ''))) {
      return { ok: false, line: r.data && r.data.reason === 'too-many' ? WORDS.pinsFull : r.offline || !r.ok ? lineOf(problem(r)) : WORDS.pinFailed };
    }
    moved();
    return { ok: true, ref: r.data.ref };
  }
  async function unpin(x) {
    if (busy()) return null;
    const ref = String((isObj(x) ? x.ref : x) || '');
    if (!REF.test(ref)) return { ok: false };
    const r = await call('POST', `${BASE}/pin/remove`, { ref });
    if (busy()) return null;
    if (r.ok) moved();
    return { ok: !!r.ok };
  }

  async function focus(x) {
    if (busy()) return null;
    const o = isObj(x) ? x : {};
    const lk = String(o.link || '');
    const v = S.validFocus(o.focus);
    if (!REF.test(lk) || !v.ok) return { ok: false, line: WORDS.focusBad };
    const r = await call('POST', `${BASE}/focus`, { link: lk, focus: v.value });
    if (busy()) return null;
    if (r.offline || !r.ok || !r.data || r.data.ok !== true) return { ok: false, line: r.offline || !r.ok ? lineOf(problem(r)) : WORDS.focusFailed };
    moved();
    return { ok: true, focus: Array.isArray(r.data.focus) ? r.data.focus : v.value };
  }

  async function assign(x) {
    if (busy()) return null;
    const o = isObj(x) ? x : {};
    const lk = String(o.link || '');
    const v = S.validAssignment({ kind: o.kind, targetRef: o.targetRef, target: o.target, note: o.note }, catalog());
    if (!REF.test(lk) || !v.ok) return { ok: false, ref: null, line: WORDS.assignBad };
    const r = await call('POST', `${BASE}/assign`, { link: lk, ...v.value });
    if (busy()) return null;
    if (r.offline || !r.ok || !r.data || r.data.ok !== true || !REF.test(String(r.data.ref || ''))) {
      const why = r.data && r.data.reason;
      return { ok: false, ref: null, line: why === 'too-many' ? WORDS.assignFull : r.offline || !r.ok ? lineOf(problem(r)) : WORDS.assignFailed };
    }
    moved();
    return { ok: true, ref: r.data.ref, line: WORDS.assigned };
  }
  async function unassign(x) {
    if (busy()) return null;
    const o = isObj(x) ? x : {};
    const lk = String(o.link || '');
    const ref = String(o.ref || '');
    if (!REF.test(lk) || !REF.test(ref)) return { ok: false };
    const r = await call('POST', `${BASE}/assign/remove`, { link: lk, ref });
    if (busy()) return null;
    if (r.ok) moved();
    return { ok: !!r.ok };
  }
  async function label(x) {
    if (busy()) return null;
    const o = isObj(x) ? x : {};
    const lk = String(o.link || '');
    const v = o.label === null || o.label === '' ? { ok: true, value: null } : S.validLabel(o.label);
    if (!REF.test(lk) || !v.ok) return { ok: false, line: WORDS.labelBad };
    const r = await call('POST', `${BASE}/player/label`, { link: lk, label: v.value });
    if (busy()) return null;
    const ok = !!(r.ok && r.data && r.data.ok === true);
    if (ok) moved();
    return ok ? { ok: true } : { ok: false, line: r.offline || !r.ok ? lineOf(problem(r)) : S.SAID.failed };
  }
  async function remove(x) {
    if (busy()) return null;
    const lk = String((isObj(x) && x.link) || '');
    if (!REF.test(lk)) return { ok: false };
    const r = await call('POST', `${BASE}/player/remove`, { link: lk });
    if (busy()) return null;
    if (!r.ok) return { ok: false, line: lineOf(problem(r)) };
    // Nothing of theirs is kept here.
    const idx = loadIndex();
    for (const [key, e] of Object.entries(idx.entries)) if (e.link === lk) dropEntry(key);
    saveIndex();
    moved();
    return { ok: true, line: 'The player was removed. What they shared with you was deleted.' };
  }
  function catalogFor() {
    if (busy()) return null;
    return catalog();
  }

  // ── After a match: the summaries, the clips, the progress ───────────────
  /** The queue made whole against the library: new and changed reviews put, deleted ones removed. */
  function scan() {
    const l = linkNow();
    if (!l || !l.share.matches) return;
    const q = queue();
    const sent = sentMap();
    const rows = listOf('valorant');
    const ids = new Set(rows.map((r) => r && r.id));
    let changed = false;
    for (const row of rows.slice(0, SCAN)) {
      if (!row || !RID.test(String(row.id || ''))) continue;
      const was = sent[row.id];
      if (!was && !(Number(row.at) >= l.since)) continue;
      if (q[row.id]) continue;
      if (!was || was.sig !== sigOf(row.id)) { q[row.id] = 'put'; changed = true; }
    }
    for (const rid of Object.keys(sent)) {
      if (!ids.has(rid) && q[rid] !== 'remove') { q[rid] = 'remove'; changed = true; }
    }
    if (changed) saveQueue(q);
  }

  /** The queue sent, in order, until it is empty, a match starts, or the server cannot take it now. */
  async function sendQueue() {
    const l = linkNow();
    if (!l || !l.share.matches) return 'idle';
    if (now() < (Number(store.get('coachQueueNext')) || 0)) return 'wait';
    let puts = 0;
    for (const [rid, op] of Object.entries(queue())) {
      if (busy()) return 'stop';
      const q = queue();
      const sent = sentMap();
      if (q[rid] !== op) continue;
      let r;
      let summary = null;
      let sig = null;
      if (op === 'put') {
        if (puts >= PUTS_PER_TICK) break;
        const saved = getOf(rid);
        try { summary = saved ? S.summaryOf(saved, { hasClip: (n) => hasClip(rid, n) }) : null; } catch { summary = null; }
        if (!summary) {
          // No summary of it (locked, League, gone): withdrawn if it went up, else nothing to send.
          if (sent[rid]) q[rid] = 'remove'; else delete q[rid];
          saveQueue(q);
          continue;
        }
        sig = sigOf(rid);
        puts++;
        r = await call('POST', `${BASE}/match`, { summary });
      } else {
        r = await call('POST', `${BASE}/match/remove`, { rid });
      }
      if (r.offline || r.status === 401 || r.status === 403 || r.status === 429 || r.status >= 500) {
        const n = Number(store.get('coachQueueFails')) || 0;
        store.set('coachQueueFails', n + 1);
        store.set('coachQueueNext', now() + backoff(n));
        noteNotLive(r);
        return 'stop';
      }
      store.set('coachQueueFails', 0);
      const q2 = queue();
      const s2 = sentMap();
      if (op === 'put') {
        if (r.ok && r.data && r.data.ok === true) s2[rid] = { sig, at: now() };
        else {
          // Refused for good (a bad summary, no link, sharing off): kept as refused until the review moves.
          s2[rid] = { sig, at: now(), refused: String((r.data && r.data.reason) || r.status || 'refused').slice(0, 20) };
          if (r.data && r.data.reason === 'none') me = null;   // the link may be gone: asked again
        }
      } else delete s2[rid];
      if (q2[rid] === op) delete q2[rid];
      saveSent(s2);
      saveQueue(q2);
    }
    return 'idle';
  }

  /** The clips the coach asked for, asked at most every WANTS_MS. */
  async function wantsDue() {
    if (now() - (Number(store.get('coachWantsAt')) || 0) < WANTS_MS) return;
    const r = await call('GET', `${BASE}/wants`);
    store.set('coachWantsAt', now());
    if (r.ok && r.data && Array.isArray(r.data.wants)) {
      store.set('coachWants', r.data.wants.filter((w) => isObj(w) && RID.test(String(w.rid || '')) && CLIP_NAME.test(String(w.name || '')))
        .slice(0, 80).map((w) => ({ rid: w.rid, name: w.name })));
    }
  }

  /** One PUT of one clip to its signed URL, aborted the moment a match starts. */
  async function putFile(url, file) {
    if (!signedUrl(url)) throw new Error('the upload address is not https');
    const buf = await fsp.readFile(file);
    if (buf.length > COACH.CLIP_MAX_BYTES) { const e = new Error('too big'); e.tooBig = true; throw e; }
    // A match may have started while the file was read: no byte goes then.
    if (busy()) { pausedForMatch = true; const e = new Error('a match started'); e.name = 'AbortError'; throw e; }
    const ctrl = new AbortController();
    upInflight = { ctrl };
    const watch = setInterval(() => { if (busy()) { pausedForMatch = true; ctrl.abort(); } }, BUSY_WATCH_MS);
    const timer = setTimeout(() => ctrl.abort(), PUT_TIMEOUT_MS);
    try {
      const res = await fetchFn(url, { method: 'PUT', headers: { 'Content-Type': MIME, 'cache-control': 'max-age=3600' }, body: buf, signal: ctrl.signal });
      if (!res || !res.ok) {
        const e = new Error(`upload answered ${res && res.status}`);
        if (res && res.status === 413) e.tooBig = true;
        throw e;
      }
      return buf.length;
    } finally {
      clearInterval(watch);
      clearTimeout(timer);
      upInflight = null;
    }
  }

  /** The clips to send: each flagged death of a shared match, then each the coach asked for. */
  function clipTodo() {
    const sent = sentMap();
    const out = [];
    const seen = new Set();
    const add = (rid, name) => {
      const k = `${rid}/${name}`;
      if (seen.has(k) || !sent[rid] || sent[rid].refused || !hasClip(rid, name)) return;
      seen.add(k);
      out.push({ rid, name, key: k });
    };
    for (const rid of Object.keys(sent)) for (const n of clipNames(rid)) if (n[0] === 'd') add(rid, n);
    const wants = store.get('coachWants');
    for (const w of Array.isArray(wants) ? wants : []) if (isObj(w)) add(w.rid, w.name);
    return out;
  }

  /** The next clip sent: 'more' | 'idle' | 'stop'. */
  async function uploadStep() {
    const l = linkNow();
    if (!l || !l.share.clips) return 'idle';
    const t = now();
    if (t < (Number(store.get('coachQuotaUntil')) || 0) || t < (Number(store.get('coachClipsNext')) || 0)) return 'idle';
    const slots = clipSlots();
    const next = clipTodo().find((c) => { const s = slots[c.key]; return !s || (s.st === 'wait' && (s.tries || 0) < MAX_TRIES && t >= (s.next || 0)); });
    if (!next) return 'idle';
    if (busy()) return 'stop';
    const slot = slots[next.key] || (slots[next.key] = { st: 'wait', tries: 0 });
    // After every await the link may be gone or its clips turned off (both
    // empty the slots): nothing of this snapshot is written back then, and
    // otherwise only this one slot is, over what the store holds now.
    const still = () => { const l2 = linkNow(); return !!(l2 && l2.ref === l.ref && l2.share.clips); };
    const keep = () => { if (!still()) return false; const cur = clipSlots(); cur[next.key] = slot; saveClips(cur); return true; };
    const file = clipFile(next.rid, next.name);
    let size = 0;
    try { size = (await fsp.stat(file)).size; } catch { slot.st = 'failed'; return keep() ? 'more' : 'idle'; }
    if (!still()) return 'idle';
    if (size > COACH.CLIP_MAX_BYTES) { slot.st = 'too-large'; keep(); return 'more'; }
    const wait = () => { slot.waits = (slot.waits || 0) + 1; slot.next = t + backoff(slot.waits); keep(); return 'stop'; };
    const st = await call('POST', `${BASE}/clip/start`, { rid: next.rid, name: next.name, size });
    if (!still()) return 'idle';
    // A match started while it was asked: no byte goes, no try counted.
    if (busy()) { keep(); return 'stop'; }
    if (st.status === 426) { store.set('coachClipsNext', t + RETRY_MS); return 'stop'; }
    if (st.offline || [401, 403, 429].includes(st.status) || st.status >= 500) return wait();
    const d = st.data || {};
    if (st.status === 413 || d.reason === 'too-big') { slot.st = 'too-large'; keep(); return 'more'; }
    if (!st.ok || d.ok !== true) {
      if (d.reason === 'quota') { store.set('coachQuotaUntil', t + RETRY_MS); keep(); return 'stop'; }
      // A clip the server will not take (not in the match, no link, sharing off): never again.
      slot.st = 'failed'; slot.why = String(d.reason || st.status || 'refused').slice(0, 20);
      keep();
      return 'more';
    }
    if (d.stored) { slot.st = 'done'; slot.bytes = size; keep(); return 'more'; }
    try {
      const sent = await putFile(d.url, file);
      if (!still()) return 'idle';
      // A match started as the last bytes went: done is said after it (the
      // next start finds the file and settles it), never mid match.
      if (busy()) { keep(); return 'stop'; }
      const done = await call('POST', `${BASE}/clip/done`, { rid: next.rid, name: next.name });
      if (!still()) return 'idle';
      if (done.ok && done.data && done.data.ok === true) { slot.st = 'done'; slot.bytes = sent; log('[coaching] a clip went up to the coach'); }
      else if (done.data && done.data.reason === 'too-big') slot.st = 'too-large';
      else if (done.offline || [401, 403, 429].includes(done.status) || done.status >= 500) return wait();
      else slot.tries = (slot.tries || 0) + 1;
    } catch (e) {
      // Unlinked or clips turned off meanwhile (that aborted it): nothing written back.
      if (!still()) return 'idle';
      // A match aborted it: no try, sent again whole after. A timeout is a try.
      if (busy() || (e && e.name === 'AbortError' && pausedForMatch)) { keep(); return 'stop'; }
      slot.tries = (slot.tries || 0) + 1;
      if (e && e.tooBig) slot.st = 'too-large';
      log(`[coaching] a clip upload failed (try ${slot.tries}): ${e && e.message}`);
    }
    if (slot.st === 'wait' && slot.tries >= MAX_TRIES) slot.st = 'failed';
    keep();
    return 'more';
  }

  /** Each open assignment's progress, sent once per change, numbers only. */
  async function reportProgress() {
    if (!progressDirty || !me || !me.data || !me.data.link) return;
    const list = (Array.isArray(me.data.link.assignments) ? me.data.link.assignments : []).filter((a) => isObj(a) && a.state === 'open' && REF.test(String(a.ref || '')));
    const prog = progressByRef(list);
    const kept = obj('coachProgress');
    let failed = false;
    for (const a of list) {
      if (busy()) return;
      const p = prog[a.ref];
      if (!p) continue;
      const value = Number.isFinite(p.value) ? p.value : 0;
      const sig = `${value}|${p.done === true}`;
      if (kept[a.ref] === sig) continue;
      const server = Number.isFinite(Number(a.value)) && a.value !== null ? Number(a.value) : 0;
      if (server === value && !p.done) { kept[a.ref] = sig; continue; }
      const r = await call('POST', `${BASE}/assignment/progress`, { ref: a.ref, value, done: p.done === true });
      if (r.ok && r.data && r.data.ok !== false) {
        kept[a.ref] = sig;
        a.value = value;
        if (p.done) a.state = 'done';
      } else if (r.offline || r.status === 429 || r.status >= 500) { failed = true; break; }
      else kept[a.ref] = sig;   // refused (gone, removed): not sent again for this value
    }
    const refs = new Set(list.map((a) => a.ref));
    store.set('coachProgress', Object.fromEntries(Object.entries(kept).filter(([k]) => refs.has(k))));
    if (!failed) progressDirty = false;
  }

  /** A signature of what the pages draw from the tick's work. */
  function drawn() {
    try {
      return JSON.stringify([me && me.data, store.get('coachLink'), store.get('coachSent'), store.get('coachClips'), store.get('coachProgress'),
        store.get('coachQueue'), store.get('coachQuotaUntil') || 0]);
    } catch { return String(now()); }
  }

  async function tick() {
    if (busy()) {
      if (upInflight) { pausedForMatch = true; upInflight.ctrl.abort(); }
      if (downInflight) downInflight.ctrl.abort();
      return null;
    }
    if (running) return null;
    running = true;
    try {
      // Signed out: nothing of an account is kept, and nothing is asked.
      if (!credentialed()) { forget(); return 'off'; }
      // A licence key alone: Coaching is an account's, nothing is asked.
      if (!isSession()) { forget(); return 'idle'; }
      const on = await live();
      // Switched off: everything kept goes, but what this service knows of the status stays (no asking every minute).
      if (on === false) { me = null; forgetPlayer(); wipeCache(); return 'off'; }
      if (on !== true) { sweepStrays(); return 'off'; }
      sweepStrays();
      pausedForMatch = false;
      // The pages are told only when something they draw moved: a tick that
      // changed nothing says nothing (the Coaching page asks state() on every
      // push, and state() kicks a tick, so an unconditional push never ends).
      const before = drawn();
      await meDue();
      if (busy()) return null;
      if (!linkNow()) return 'idle';
      scan();
      if (await sendQueue() === 'stop' || busy()) return busy() ? null : 'done';
      if (linkNow() && linkNow().share.clips) {
        await wantsDue();
        for (let i = 0; i < 20; i++) {
          const r = await uploadStep();
          if (r !== 'more') break;
        }
      }
      if (busy()) return null;
      await reportProgress();
      if (drawn() !== before) broadcast({});
      return 'done';
    } finally {
      running = false;
    }
  }

  /** A tick soon (a page action, a review saved, a mark, a run), never mid match: the tick itself says so. */
  function kick(ms = 1500) {
    if (soon) return;
    soon = setTimeout(() => { soon = null; tick().catch(() => {}); }, ms);
    if (soon && typeof soon.unref === 'function') soon.unref();
  }
  /** A review saved or deleted (index.js pushLibrary): the queue made whole on the next tick. */
  function noteReview(msg) {
    if (!linkNow()) return;
    const id = msg && typeof msg.id === 'string' ? msg.id : null;
    if (id && RID.test(id)) {
      const q = queue();
      const l = linkNow();
      // Withdrawn only when the review is really gone: clearing its clips (the
      // clip cap, Clear clips) says removed with no clip while the review
      // stays, and that is a change to send, never a withdrawal.
      if (msg.removed === true && !msg.clip && !getOf(id)) { if (sentMap()[id]) { q[id] = 'remove'; saveQueue(q); } }
      else if (l.share.matches && q[id] !== 'remove') {
        const row = listOf('valorant').find((r) => r && r.id === id);
        if (sentMap()[id] || (row && Number(row.at) >= l.since)) { q[id] = 'put'; saveQueue(q); }
      }
    }
    if (!busy()) kick(5000);
  }
  /** A Practice mark or a Trainer run: progress judged and sent on the next tick. */
  function noteProgress() {
    progressDirty = true;
    if (linkNow() && !busy()) kick(3000);
  }

  function start() {
    if (ticker) return;
    sweepStrays();
    ticker = setInterval(() => { tick().catch(() => {}); }, TICK_MS);
    if (ticker && typeof ticker.unref === 'function') ticker.unref();
  }
  function stop() {
    if (ticker) clearInterval(ticker);
    ticker = null;
    if (soon) clearTimeout(soon);
    soon = null;
    if (upInflight) upInflight.ctrl.abort();
    if (downInflight) downInflight.ctrl.abort();
  }

  /** Signed out, another account, or Coaching off: nothing of the last one is kept, the coach cache included. */
  function forget() {
    status.at = 0; status.coaching = false; status.known = false; status.ownNext = 0;
    me = null;
    forgetPlayer();
    for (const k of ['coachMeAt', 'coachMeNext', 'coachMeFails', 'coachQuotaUntil']) if (Number(store.get(k)) || 0) store.set(k, 0);
    wipeCache();
  }

  /**
   * The account changed (index.js account.onChange). Only a change of WHO it
   * is forgets: none to some is taken as is (going to none forgot already),
   * some to none or A to B forget. A plain change of the state (games used,
   * the bonus) keeps the link, the queue and what was sent, which is the one
   * record of what to withdraw. `who` is a short hash (games-toast whoOf),
   * never the key or the email. True when it forgot.
   */
  function noteAccount(who) {
    const mark = typeof who === 'string' && who ? who : null;
    const kept = store.get('coachWho');
    const had = typeof kept === 'string' && kept ? kept : null;
    if (had === mark) return false;
    store.set('coachWho', mark);
    if (had === null) return false;
    forget();
    return true;
  }

  /** Linked to a coach on this PC: the progress on their assignments is sent (Practice and the Trainer say so). */
  function linked() { return !!linkNow(); }

  return {
    state, link, unlink, share, open, home, ownClip, linked,
    makeCode, players, player, match, openClip, want, pin, unpin, focus, assign, unassign, label, remove, catalog: catalogFor,
    cacheFile, tick, start, stop, forget, forgetPlayer, noteAccount, noteReview, noteProgress, uploadModel, evict, pruneCache, sweepStrays,
    _status: status, _inflight: () => upInflight || downInflight, _me: () => me,
  };
}

module.exports = { createCoaching, TICK_MS, LIVE_KEEP_MS, ME_LINKED_MS, WANTS_MS, MAX_TRIES, CACHE_BYTES, WORDS };
