'use strict';

/*
 * OCCLARA COACHING (docs/claude/coaching.md): a player's coach and the work
 * they gave, and for a coach their code, their players and one player's
 * matches, progress, focus notes and assignments.
 *
 * Every line is main's (src/shared/coaching.js through the preload): this
 * page counts nothing, sets every string as text, and plays clips only from
 * occlara-clip://. Main answers null mid match or sealed, when the seal hides
 * this page, and a null paints nothing: nothing here is on screen, playing or
 * loading during a match.
 *
 * WHAT MAIN ANSWERS (COACHING_STATE, services/coaching-service.js state,
 * docs/claude/ui.md "The Coaching page"):
 *   { coaching, problem: null | 'signed-out' | 'sign-in-required' | 'offline' | 'failed' | 'busy' | 'not-live' | ...,
 *     line (the problem in words, when main has them), bonusGiven (games, 0 when none),
 *     coach: null | { code: { live, line } | null, seats, players, seatsLine },
 *     player: null | { ref, coach (name, or "Your coach"), linkedLine, share: { matches, clips },
 *                      focus: [{ text, key, title }], assignments: [assignmentView + state], open,
 *                      pins: [{ rid, title, when, clips: [{ name, own, pins: [{ ref, ms, at, text }] }] }],
 *                      uploads: { line } } }
 */

const $ = (id) => document.getElementById(id);
const api = window.occlara || {};
const W = api.words || { said: {}, share: {}, clip: {}, cats: {}, focusChoices: [], limits: {} };
const L = W.limits || {};

let state = null;         // the last state main answered
let player = null;        // the player open: PLAYER's answer and its link
let match = null;         // the match open in that player's Matches
let stage = null;         // the clip on the coach's stage: { clip, round, video }
let catalog = null;       // the drills and scenarios a coach may assign
let replaysSeen = new Map(); // the deaths of this player's matches opened so far that can be fought again, by ref
let ask = 0;

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined && text !== null) e.textContent = String(text);
  return e;
}
function button(cls, text, fn, label) {
  const b = el('button', cls, text);
  b.type = 'button';
  if (label) b.setAttribute('aria-label', label);
  if (fn) b.addEventListener('click', fn);
  return b;
}
const assetUrl = (rel) => (typeof rel === 'string' && /^valorant\/(agents|maps)\/[A-Za-z0-9]+\.(png|jpg)$/.test(rel) ? `../../../assets/${rel}` : null);
function face(agent) {
  const src = assetUrl(agent && typeof api.agentArt === 'function' ? api.agentArt(agent) : null);
  if (!src) return el('span', 'pl-face sm none');
  const img = document.createElement('img');
  img.src = src;
  img.alt = '';
  img.className = 'pl-face sm';
  img.addEventListener('error', () => img.remove());
  return img;
}
const call = (fn, ...a) => (typeof api[fn] === 'function' ? Promise.resolve(api[fn](...a)).catch(() => null) : Promise.resolve(null));
const said = (id, text) => { $(id).textContent = text || ''; };
const failed = () => W.said.failed || 'Something went wrong on our side. Try again in a moment.';
const lineOf = (r) => (r && typeof r.line === 'string' && r.line) || failed();
const setSwitch = (id, on) => $(id).setAttribute('aria-checked', String(on === true));
const isOn = (id) => $(id).getAttribute('aria-checked') === 'true';

// ── The page's one problem line ────────────────────────────────────────────
let stateAct = null;
function stateLine(word, action) {
  $('co-state').hidden = !word;
  $('co-state-line').textContent = word ? (W.said[word] || word) : '';
  const b = $('co-state-act');
  b.hidden = !action;
  b.textContent = action ? action.label : '';
  stateAct = action ? action.fn : null;
}
$('co-state-act').addEventListener('click', () => { if (typeof stateAct === 'function') stateAct(); });
const SECTIONS = ['co-code-sec', 'co-roster-sec', 'co-link-sec', 'co-mine-sec', 'co-focus-sec', 'co-tasks-sec', 'co-notes-sec', 'co-unlink-sec'];
function sections(on) { for (const id of SECTIONS) $(id).hidden = !on; }

async function signIn() {
  const r = await call('signIn');
  if (r && r.ok) boot();
}

// ── The player: linking a coach ────────────────────────────────────────────
function paintLinkForm(s) {
  const sh = W.share || {};
  $('co-link-what').textContent = W.said['no-coach'] || '';
  $('co-sw-matches-l').textContent = sh.matches || '';
  $('co-sw-matches-h').textContent = sh.matchesHint || '';
  $('co-sw-backfill-l').textContent = sh.backfill || '';
  $('co-sw-clips-l').textContent = sh.clips || '';
  $('co-sw-clips-h').textContent = sh.clipsHint || '';
  // The games are once per account: an account that had them is not promised them again.
  const given = s.bonusGiven === true || Number(s.bonusGiven) > 0;
  $('co-bonus-line').textContent = given ? '' : (W.linkBonus || '');
  $('co-bonus-line').hidden = given;
  $('co-sw-backfill').disabled = !isOn('co-sw-matches');
}

// ── The player: linked ─────────────────────────────────────────────────────
function paintMine(link) {
  const sh = W.share || {};
  $('co-coach-name').textContent = link.coach || 'Your coach';
  $('co-linked').textContent = link.linkedLine || '';
  $('co-uploads').textContent = (link.uploads && link.uploads.line) || '';
  $('co-my-matches-l').textContent = sh.matches || '';
  $('co-my-matches-h').textContent = sh.matchesHint || '';
  $('co-my-clips-l').textContent = sh.clips || '';
  $('co-my-clips-h').textContent = sh.clipsHint || '';
  $('co-off-line').textContent = sh.off || '';
  const share = link.share || {};
  setSwitch('co-my-matches', share.matches === true);
  setSwitch('co-my-clips', share.clips === true);

  const focus = Array.isArray(link.focus) ? link.focus : [];
  $('co-focus').replaceChildren(...focus.map((f) => {
    const li = el('li', 'co-note');
    li.append(el('span', 'co-note-t', f.text));
    if (f.title) li.append(el('span', 'co-sub', f.title));
    return li;
  }));
  $('co-focus-sec').hidden = !focus.length;

  const tasks = Array.isArray(link.assignments) ? link.assignments : [];
  $('co-tasks').replaceChildren(...tasks.map((a) => taskRow(a, true)));
  $('co-tasks-empty').hidden = tasks.length > 0;

  // The coach's notes on the player's own clips, a match at a time, each
  // clip with Watch while its copy is still on this PC.
  const notes = Array.isArray(link.pins) ? link.pins : [];
  const rows = [];
  for (const m of notes) {
    for (const c of Array.isArray(m.clips) ? m.clips : []) {
      const li = el('li', 'pl-row co-clip-row');
      const who = el('span', 'pl-who');
      who.append(el('span', 'pl-name', m.title), el('span', 'co-sub', [c.title || c.name, m.when].filter(Boolean).join(', ')));
      const pins = el('ul', 'co-pins');
      for (const p of c.pins || []) {
        const row = el('li', 'co-pin-row');
        row.append(el('i', 'co-pin-dot'), el('span', 'co-pin-t', p.at), el('span', 'co-pin-w', p.text));
        pins.append(row);
      }
      who.append(pins);
      const acts = el('span', 'co-acts');
      if (c.own) acts.append(button('btn btn-ghost sm', (W.clip && W.clip.watch) || 'Watch', () => watchOwn(m, c), `Watch ${m.title}, ${c.title || c.name}`));
      else acts.append(el('span', 'co-sub', 'Not on this PC any more'));
      li.append(who, acts);
      rows.push(li);
    }
  }
  $('co-notes').replaceChildren(...rows);
  $('co-notes-sec').hidden = !rows.length;
}

/** One assignment: what, how far, the coach's note, and Open (the player) or Remove (the coach). */
function taskRow(a, mine) {
  const li = el('li', `pl-row co-task${a.done ? ' done' : ''}`);
  const who = el('span', 'pl-who');
  who.append(el('span', 'pl-name', a.title), el('span', 'co-sub', [a.target, a.progress].filter(Boolean).join(', ')));
  if (a.note) who.append(el('span', 'co-quote', a.note));
  const acts = el('span', 'co-acts');
  if (a.done) acts.append(el('span', 'co-done', 'Done'));
  if (mine && !a.done) {
    acts.append(button('btn btn-ghost sm', a.openLabel || 'Open', async (e) => {
      const b = e.currentTarget;
      b.disabled = true;
      const r = await call('open', a.ref);
      b.disabled = false;
      if (!r || r.ok === false) said('co-tasks-said', r ? lineOf(r) : '');
    }, `${a.openLabel || 'Open'}: ${a.title}`));
  }
  if (!mine) {
    acts.append(button('btn btn-link sm', 'Remove', async (e) => {
      const b = e.currentTarget;
      b.disabled = true;
      const r = await call('unassign', player.link, a.ref);
      if (r && r.ok) { said('cpa-said', 'Removed.'); refreshPlayer(); }
      else { b.disabled = false; said('cpa-said', r ? lineOf(r) : ''); }
    }, `Remove ${a.title}`));
  }
  li.append(who, acts);
  return li;
}

/** The player's own copy of a clip their coach left notes on, from this PC. */
async function watchOwn(m, c) {
  const host = $('co-own-stage');
  release(host);
  const mine = ++ask;
  said('co-own-said', 'Opening the clip');
  const r = await call('ownClip', { rid: m.rid, name: c.name });
  if (mine !== ask) return;
  if (!r) { said('co-own-said', ''); return; }
  if (!r.ok || !r.url) { said('co-own-said', r.line || 'That clip is no longer on this PC.'); return; }
  said('co-own-said', '');
  host.hidden = false;
  host.append(clipPlayer(r.url, `Your clip, ${m.title}`));
}

/** The review's own clip player, or a bare video without it. */
function clipPlayer(url, label, marks) {
  const m = marks || {};
  if (window.ClipPlayer && typeof window.ClipPlayer.create === 'function') {
    const p = window.ClipPlayer.create({ url, death: m.death, kills: m.kills, cuts: m.cuts, label });
    p.el.video = p.video;
    return p.el;
  }
  const v = document.createElement('video');
  v.muted = true;
  v.setAttribute('controls', '');
  v.setAttribute('src', url);
  v.video = v;
  return v;
}
function release(host) {
  if (window.ClipPlayer && typeof window.ClipPlayer.release === 'function') window.ClipPlayer.release(host);
  host.replaceChildren();
  host.hidden = true;
}

// ── The coach: the code and the roster ─────────────────────────────────────
function paintCoach(c) {
  const code = c.code || null;
  $('co-code-live').textContent = code && code.line ? code.line : '';
  $('co-seats').textContent = c.seatsLine || '';
}

// A line to say once the roster is drawn again (Removed...), and the row to
// put the keyboard back on when the coach comes back from a player.
let rosterNote = '';
let rosterFocus = null;

async function paintRoster() {
  const r = await call('players');
  if (!r) return;
  if (!r.ok) { said('co-roster-said', lineOf(r)); return; }
  said('co-roster-said', rosterNote);
  rosterNote = '';
  const list = Array.isArray(r.players) ? r.players : [];
  $('co-roster').replaceChildren(...list.map((p, i) => {
    const li = el('li', 'pl-result rise-in');
    li.style.setProperty('--i', String(Math.min(i, 8)));
    const b = button('pl-result-btn co-player-btn', null, () => openPlayer(p.link));
    b.dataset.link = String(p.link || '');
    const who = el('span', 'pl-who');
    const line = [p.matchesLine, p.lastMatch].filter(Boolean).join(', ');
    who.append(el('span', 'pl-name', p.label), el('span', 'co-sub', line));
    b.append(who, el('span', 'co-arrow', 'Open'));
    b.setAttribute('aria-label', [p.label, line].filter(Boolean).join(', '));
    li.append(b);
    return li;
  }));
  $('co-roster-empty').hidden = list.length > 0;
  if (rosterFocus !== null) {
    const want = rosterFocus;
    rosterFocus = null;
    const row = [...$('co-roster').querySelectorAll('.co-player-btn')].find((x) => x.dataset.link === want);
    focusOn(row || $('co-roster-title'));
  }
}

/** Keyboard focus moved to where the view now is (a heading takes it without joining the Tab order). */
function focusOn(node) {
  if (!node || typeof node.focus !== 'function') return;
  if (!/^(BUTTON|A|INPUT|SELECT|TEXTAREA)$/.test(node.tagName || '') && !node.hasAttribute('tabindex')) node.tabIndex = -1;
  try { node.focus({ preventScroll: true }); } catch { node.focus(); }
}

/** The roster code shown once goes when the account or the role does. */
function clearCode() {
  $('co-code-box').hidden = true;
  $('co-code').textContent = '';
  $('co-code-line').textContent = '';
  said('co-code-said', '');
}

// ── The page ───────────────────────────────────────────────────────────────
function paint(s) {
  if (!s) return;
  state = s;
  const p = s.problem;
  if (p === 'signed-out' || p === 'sign-in-required') { sections(false); stateLine(s.line || 'signed-out', { label: 'Sign in', fn: signIn }); return; }
  if (p === 'not-live' || s.coaching === false) { sections(false); stateLine('not-live'); return; }
  if (p === 'offline' || p === 'busy') { sections(false); stateLine(p, { label: 'Try again', fn: boot }); return; }
  if (p) { sections(false); stateLine(s.line || 'failed', { label: 'Try again', fn: boot }); return; }
  stateLine(null);
  const coach = s.coach || null;
  const link = s.player || null;
  $('co-code-sec').hidden = !coach;
  $('co-roster-sec').hidden = !coach;
  if (coach) { paintCoach(coach); paintRoster(); } else clearCode();
  // Anyone without a coach may add one, a coach too (their own code is refused: own-code).
  $('co-link-sec').hidden = !!link;
  if (!link) paintLinkForm(s);
  for (const id of ['co-mine-sec', 'co-tasks-sec', 'co-unlink-sec']) $(id).hidden = !link;
  if (!link) { $('co-focus-sec').hidden = true; $('co-notes-sec').hidden = true; release($('co-own-stage')); }
  else paintMine(link);
}

// Linking.
for (const id of ['co-sw-matches', 'co-sw-backfill', 'co-sw-clips']) {
  $(id).addEventListener('click', () => {
    setSwitch(id, !isOn(id));
    // The last matches go only with the matches.
    if (id === 'co-sw-matches') { $('co-sw-backfill').disabled = !isOn('co-sw-matches'); if (!isOn('co-sw-matches')) setSwitch('co-sw-backfill', false); }
  });
}
$('co-link-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const code = $('co-link-code').value.trim();
  if (!code) { said('co-link-said', 'Paste the code your coach sent you.'); return; }
  $('co-link-go').disabled = true;
  const r = await call('link', { code, share: { matches: isOn('co-sw-matches'), clips: isOn('co-sw-clips') }, backfill: isOn('co-sw-matches') && isOn('co-sw-backfill') });
  $('co-link-go').disabled = false;
  if (!r) return;
  said('co-link-said', [r.line || (r.ok ? '' : failed()), r.bonusLine].filter(Boolean).join(' '));
  if (r.ok) $('co-link-code').value = '';
  if (r.state) { paint(r.state); if (r.ok) said('co-share-said', [r.line, r.bonusLine].filter(Boolean).join(' ')); }
});

// The switches, linked: what each shares goes the moment it is turned off.
async function setShare(id) {
  const next = { matches: isOn('co-my-matches'), clips: isOn('co-my-clips') };
  if (id === 'co-my-matches') next.matches = !next.matches; else next.clips = !next.clips;
  $(id).disabled = true;
  const r = await call('share', next);
  $(id).disabled = false;
  if (!r) return;
  if (r.state) paint(r.state);
  else if (r.ok) { setSwitch('co-my-matches', (r.share || next).matches === true); setSwitch('co-my-clips', (r.share || next).clips === true); }
  said('co-share-said', r.ok ? (r.line || '') : lineOf(r));
}
$('co-my-matches').addEventListener('click', () => setShare('co-my-matches'));
$('co-my-clips').addEventListener('click', () => setShare('co-my-clips'));

// Unlink: asked once more, saying what goes.
let unlinkAsked = false;
$('co-unlink').addEventListener('click', async () => {
  const b = $('co-unlink');
  if (!unlinkAsked) { unlinkAsked = true; b.textContent = 'Unlink and delete what I shared'; return; }
  b.disabled = true;
  const r = await call('unlink');
  b.disabled = false;
  if (!r) return;
  if (r.ok) { unlinkAsked = false; b.textContent = 'Unlink'; }
  said('co-unlink-said', r.ok ? (r.line || W.said.unlinked || '') : lineOf(r));
  if (r.state) { paint(r.state); if (r.ok) said('co-link-said', r.line || W.said.unlinked || ''); }
});

// The coach's code: shown once, then only that it is live.
$('co-code-make').addEventListener('click', async () => {
  $('co-code-make').disabled = true;
  const r = await call('makeCode');
  $('co-code-make').disabled = false;
  if (!r) return;
  if (r.ok && r.code) {
    $('co-code-box').hidden = false;
    $('co-code').textContent = r.code;
    $('co-code-line').textContent = [r.line, r.codeLine].filter(Boolean).join(' ');
    said('co-code-said', '');
  } else said('co-code-said', lineOf(r));
});
$('co-code-copy').addEventListener('click', async () => {
  const code = $('co-code').textContent;
  let done = false;
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') { await navigator.clipboard.writeText(code); done = true; }
  } catch { done = false; }
  said('co-code-said', done ? 'Copied.' : 'Select the code and copy it.');
});

// ── One player, as their coach sees them ───────────────────────────────────
function showHome() {
  releaseStage();
  $('co-home').hidden = false;
  $('co-player').hidden = true;
  player = null;
  match = null;
}

async function openPlayer(link) {
  const mine = ++ask;
  stateLine('loading');
  const r = await call('player', link);
  if (mine !== ask) return;
  if (!r) { stateLine(null); return; }
  if (!r.ok) { stateLine(r.line || 'failed', { label: 'Try again', fn: () => openPlayer(link) }); return; }
  stateLine(null);
  player = { ...r, link };
  match = null;
  replaysSeen = new Map();
  paintPlayer();
  setTab('matches');
  $('co-home').hidden = true;
  $('co-player').hidden = false;
  const body = document.querySelector('.body');
  if (body) body.scrollTop = 0;
  focusOn($('cp-title'));
}

async function refreshPlayer() {
  if (!player) return;
  const link = player.link;
  const r = await call('player', link);
  if (!r || !r.ok || !player || player.link !== link) return;
  player = { ...r, link };
  paintPlayer();
}

function paintPlayer() {
  const p = player.player || {};
  $('cp-title').textContent = p.label || 'Player';
  $('cp-sub').textContent = [p.matchesLine, p.lastMatch, p.linkedAt].filter(Boolean).join(', ') || p.line || '';
  $('cp-label').value = p.label || '';
  paintMatchList();
  paintProgress();
  paintFocus();
  paintAssign();
}

// Rename and Remove player.
$('cp-rename').addEventListener('click', () => { $('cp-rename-form').hidden = !$('cp-rename-form').hidden; });
$('cp-rename-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const label = $('cp-label').value.trim();
  if (!label || !player) return;
  $('cp-rename-go').disabled = true;
  const r = await call('label', player.link, label);
  $('cp-rename-go').disabled = false;
  if (!r) return;
  if (r.ok) { $('cp-rename-form').hidden = true; said('cp-said', ''); refreshPlayer(); }
  else said('cp-said', lineOf(r));
});
let removeAsked = false;
$('cp-remove').addEventListener('click', async () => {
  const b = $('cp-remove');
  if (!player) return;
  if (!removeAsked) { removeAsked = true; b.textContent = 'Remove and delete what they shared'; return; }
  b.disabled = true;
  const r = await call('remove', player.link);
  b.disabled = false;
  if (!r) return;
  if (r.ok) {
    removeAsked = false;
    b.textContent = 'Remove player';
    rosterNote = r.line || 'Removed. What they shared with you was deleted.';
    said('co-roster-said', rosterNote);
    rosterFocus = '';
    showHome();
    boot();
  }
  else said('cp-said', lineOf(r));
});
$('cp-back').addEventListener('click', () => {
  removeAsked = false;
  $('cp-remove').textContent = 'Remove player';
  rosterFocus = player ? String(player.link || '') : '';
  showHome();
  boot();
});

// The tabs.
function setTab(t) {
  for (const b of $('cp-tabs').querySelectorAll('button')) {
    const on = b.dataset.tab === t;
    b.setAttribute('aria-selected', String(on));
    b.setAttribute('aria-pressed', String(on));
  }
  $('cp-matches').hidden = t !== 'matches';
  $('cp-progress').hidden = t !== 'progress';
  $('cp-focus').hidden = t !== 'focus';
  $('cp-assign').hidden = t !== 'assign';
  if (t !== 'matches') releaseStage();
}
for (const b of $('cp-tabs').querySelectorAll('button')) b.addEventListener('click', () => setTab(b.dataset.tab));

// ── Matches ────────────────────────────────────────────────────────────────
function paintMatchList() {
  const rows = Array.isArray(player.matches) ? player.matches : [];
  $('cp-match-list').replaceChildren(...rows.map((m, i) => {
    const li = el('li', 'pl-result rise-in');
    li.style.setProperty('--i', String(Math.min(i, 8)));
    const b = button('pl-result-btn co-match-btn', null, () => openMatch(m.rid));
    b.dataset.rid = String(m.rid || '');
    const who = el('span', 'pl-who');
    who.append(el('span', 'pl-name', m.title), el('span', 'co-sub', [m.agent, m.mode, m.result, m.when].filter(Boolean).join(', ')));
    if (m.mistakes && m.mistakes.length) who.append(el('span', 'co-sub', m.mistakes.map((x) => x.title).join(', ')));
    const g = el('span', 'co-grade');
    g.append(el('b', 'co-grade-n', m.grade || '-'), el('span', 'co-sub', m.gradeLine || ''));
    b.append(face(m.agent), who, g);
    b.setAttribute('aria-label', [m.title, m.agent, m.result, m.gradeLine, m.when].filter(Boolean).join(', '));
    li.append(b);
    return li;
  }));
  $('cp-match-list').hidden = !rows.length || !!match;
  $('cp-matches-empty').hidden = rows.length > 0 || !!match;
}

async function openMatch(rid) {
  const mine = ++ask;
  said('cp-said', 'Opening the match');
  const r = await call('match', player.link, rid);
  if (mine !== ask) return;
  if (!r) { said('cp-said', ''); return; }
  if (!r.ok || !r.match) { said('cp-said', lineOf(r)); return; }
  said('cp-said', '');
  match = r.match;
  noteReplays();
  paintMatch();
  $('cp-match').hidden = false;
  $('cp-match-list').hidden = true;
  $('cp-matches-empty').hidden = true;
  focusOn($('cpm-title'));
}

async function reloadMatch() {
  if (!player || !match) return;
  const rid = match.rid;
  const r = await call('match', player.link, rid);
  if (!r || !r.ok || !r.match || !match || match.rid !== rid) return;
  match = r.match;
  noteReplays();
  paintMatch(true);
}

/** The deaths of the open match that can be fought again, named as the match is. */
function noteReplays() {
  for (const r of match.rounds || []) {
    if (r.replay) replaysSeen.set(`${match.rid}:${r.n}`, { ref: `${match.rid}:${r.n}`, title: `${match.title}, round ${r.n}`, day: match.when || match.day || '' });
  }
}

function keyList(id, list) {
  $(id).replaceChildren(...(list || []).map((k) => {
    const li = el('li', 'co-key');
    li.append(el('span', 'co-key-t', k.title), el('span', 'co-sub', [k.count, k.rounds].filter(Boolean).join(', ')));
    if (k.fix) li.append(el('span', 'co-fix', k.fix));
    return li;
  }));
  if (!(list || []).length) $(id).append(el('li', 'co-sub', 'None'));
}

function paintMatch(keepStage) {
  const m = match;
  $('cpm-title').textContent = m.title;
  $('cpm-sub').textContent = [m.agent, m.mode, m.result, m.when, m.source].filter(Boolean).join(', ');
  const stats = [{ label: 'Grade', value: m.grade || '-', sub: m.gradeLine }];
  if (m.line) stats.push({ label: 'K / D / A', value: m.line });
  if (m.rating) stats.push({ label: 'Rating', value: m.rating, sub: [m.ratingLine, m.place].filter(Boolean).join(', ') });
  for (const x of m.stats || []) stats.push(x);
  $('cpm-stats').replaceChildren(...stats.map((x) => {
    const d = el('div', 'stat');
    d.append(el('b', 'stat-n', x.value), el('span', 'pl-label', x.label));
    if (x.sub) d.append(el('span', 'pv-sub', x.sub));
    return d;
  }));
  $('cpm-cats').replaceChildren(...(m.cats || []).map((c) => {
    const d = el('div', 'stat');
    d.append(el('b', 'stat-n', c.value || '-'), el('span', 'pl-label', c.label));
    return d;
  }));
  $('cpm-focus').textContent = m.focus ? `The review's focus: ${m.focus}` : '';
  keyList('cpm-mistakes', m.mistakes);
  keyList('cpm-missed', m.missed);
  keyList('cpm-strengths', m.strengths);
  $('cpm-names').textContent = m.namesNote || W.names || '';
  $('cpm-rounds').replaceChildren(...(m.rounds || []).map((r) => roundRow(r)));
  if (!keepStage) releaseStage();
  else if (stage) {
    // The clip on the stage keeps playing; its notes are the reloaded match's.
    const c = clipOf(stage.round, stage.clip.name);
    if (c) { stage.clip = c; drawPins(); }
  }
}

const clipOf = (n, name) => {
  const r = (match.rounds || []).find((x) => x.n === n);
  return r ? (r.clips || []).find((c) => c.name === name) || null : null;
};

function roundRow(r) {
  const li = el('li', 'co-round');
  const head = el('div', 'co-round-head');
  head.append(el('b', 'co-round-n', `Round ${r.n}`), el('span', 'co-sub', [r.side, r.result].filter(Boolean).join(', ')));
  if (r.replay) {
    head.append(button('btn btn-link sm', 'Assign Fight it again', () => {
      kind = 'replay';
      setTab('assign');
      paintPicker();
      $('cpa-pick').value = `${match.rid}:${r.n}`;
    }, `Assign Fight it again on round ${r.n}`));
  }
  const body = el('div', 'co-round-body');
  if (r.line) body.append(el('span', 'co-line', r.line));
  if (r.killLine) body.append(el('span', 'co-sub', r.killLine));
  if (r.cause) body.append(el('span', 'co-sub', r.cause));
  if (r.chips && r.chips.length) {
    const chips = el('span', 'co-chips');
    for (const c of r.chips) chips.append(el('span', `co-chip ${c.tone || ''}`.trim(), c.word));
    body.append(chips);
  }
  for (const c of r.clips || []) {
    const row = el('div', 'co-clip');
    row.append(el('span', 'co-clip-k', c.kindLabel));
    if (c.statusLine) row.append(el('span', 'co-sub', c.statusLine));
    if (c.pins && c.pins.length) row.append(el('span', 'co-sub', `${c.pins.length} ${c.pins.length === 1 ? 'note' : 'notes'}`));
    if (c.action === 'watch') row.append(button('btn btn-ghost sm', c.actionLabel, () => watchClip(r, c), `${c.actionLabel}: round ${r.n}, ${c.kindLabel}`));
    else if (c.action === 'want') {
      row.append(button('btn btn-link sm', c.actionLabel, async (e) => {
        const b = e.currentTarget;
        b.disabled = true;
        const a = await call('want', { link: player.link, rid: match.rid, name: c.name });
        if (a && a.ok) { said('cp-said', a.line || ''); reloadMatch(); }
        else { b.disabled = false; said('cp-said', a ? lineOf(a) : ''); }
      }, `${c.actionLabel}: round ${r.n}, ${c.kindLabel}`));
    }
    body.append(row);
  }
  li.append(head, body);
  return li;
}

// ── The coach's stage: one clip, the names notice beside it, its notes ────
function releaseStage() {
  const host = $('cpm-stage');
  if (window.ClipPlayer && typeof window.ClipPlayer.release === 'function') window.ClipPlayer.release(host);
  host.replaceChildren();
  stage = null;
  $('cpm-stage-sec').hidden = true;
  $('cpm-pins').replaceChildren();
  said('cpm-stage-said', '');
}

async function watchClip(r, c) {
  releaseStage();
  const mine = ++ask;
  const sec = $('cpm-stage-sec');
  sec.hidden = false;
  $('cpm-stage-title').textContent = `Round ${r.n}, ${c.kindLabel}`;
  said('cpm-stage-said', 'Opening the clip');
  sec.scrollIntoView({ block: 'start', behavior: 'smooth' });
  // A copy already in the coach cache plays at once (main's url); else main downloads it now.
  const u = c.url ? { ok: true, url: c.url } : await call('clip', { link: player.link, rid: match.rid, name: c.name });
  if (mine !== ask) return;
  if (!u || !u.ok || !u.url) { said('cpm-stage-said', u ? (u.line || 'That clip could not be opened.') : ''); return; }
  said('cpm-stage-said', '');
  const fig = clipPlayer(u.url, `The clip of round ${r.n}`);
  $('cpm-stage').append(fig);
  stage = { round: r.n, clip: c, video: fig.video };
  drawPins();
}

function drawPins() {
  if (!stage) return;
  const pins = stage.clip.pins || [];
  $('cpm-pins').replaceChildren(...pins.map((p) => {
    const li = el('li', 'co-pin-row');
    li.append(el('i', 'co-pin-dot'), el('span', 'co-pin-t', p.at), el('span', 'co-pin-w', p.text));
    li.append(button('btn btn-link sm', 'Go there', () => {
      try { stage.video.pause(); stage.video.currentTime = p.ms / 1000; } catch { /* loading */ }
    }, `Go to the note at ${p.at}`));
    li.append(button('btn btn-link sm', 'Remove', async (e) => {
      const b = e.currentTarget;
      b.disabled = true;
      const r = await call('unpin', p.ref);
      if (r && r.ok) reloadMatch();
      else { b.disabled = false; said('cpm-stage-said', r ? lineOf(r) : ''); }
    }, 'Remove this note'));
    return li;
  }));
}

$('cpm-pin-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!stage || !match) return;
  const text = $('cpm-pin-text').value.trim();
  if (!text) { said('cpm-stage-said', 'Write the note first.'); return; }
  let ms = 0;
  try { ms = Math.max(0, Math.round((stage.video.currentTime || 0) * 1000)); } catch { ms = 0; }
  $('cpm-pin-go').disabled = true;
  const r = await call('pin', { link: player.link, rid: match.rid, name: stage.clip.name, ms, text });
  $('cpm-pin-go').disabled = false;
  if (!r) return;
  if (!r.ok) { said('cpm-stage-said', lineOf(r)); return; }
  $('cpm-pin-text').value = '';
  said('cpm-stage-said', 'Note added. The player sees it on their Coaching page.');
  reloadMatch();
});
$('cpm-back').addEventListener('click', () => {
  releaseStage();
  const was = match ? String(match.rid || '') : '';
  match = null;
  $('cp-match').hidden = true;
  paintMatchList();
  const row = [...$('cp-match-list').querySelectorAll('.co-match-btn')].find((x) => x.dataset.rid === was);
  focusOn(row || $('cp-match-list'));
});

// ── Progress ───────────────────────────────────────────────────────────────
const SVGNS = 'http://www.w3.org/2000/svg';
/** The grade line, drawn from main's places (x and y, 0 to 1), oldest on the left. */
function drawChart(points) {
  const host = $('cpp-chart');
  host.replaceChildren();
  const drawn = (points || []).filter((p) => typeof p.x === 'number' && typeof p.y === 'number');
  host.hidden = drawn.length < 2;
  if (drawn.length < 2) return;
  const svg = document.createElementNS(SVGNS, 'svg');
  svg.setAttribute('viewBox', '0 0 100 40');
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('class', 'co-chart-svg');
  const at = (p) => `${(p.x * 100).toFixed(2)},${((1 - p.y) * 36 + 2).toFixed(2)}`;
  for (const g of [0.6, 0.8]) {
    const line = document.createElementNS(SVGNS, 'line');
    line.setAttribute('x1', '0'); line.setAttribute('x2', '100');
    line.setAttribute('y1', String((1 - g) * 36 + 2)); line.setAttribute('y2', String((1 - g) * 36 + 2));
    line.setAttribute('class', 'co-chart-guide');
    svg.append(line);
  }
  const path = document.createElementNS(SVGNS, 'polyline');
  path.setAttribute('points', drawn.map(at).join(' '));
  path.setAttribute('class', 'co-chart-line');
  svg.append(path);
  host.append(svg);
  host.setAttribute('aria-label', `Grade over the shared matches: ${drawn.map((p) => p.label).join('; ')}`);
  const foot = el('div', 'co-chart-foot');
  foot.append(el('span', null, drawn[0].day), el('span', null, drawn[drawn.length - 1].day));
  host.append(foot);
}

function paintProgress() {
  const v = player.progress || {};
  $('cpp-count').textContent = v.count || '';
  $('cpp-empty').hidden = !v.empty;
  $('cpp-empty').textContent = v.empty || '';
  drawChart(v.chart && v.chart.points);
  $('cpp-cats').replaceChildren(...(v.cats || []).map((c) => {
    const d = el('div', 'stat');
    d.append(el('b', 'stat-n', c.value || '-'), el('span', 'pl-label', c.label));
    return d;
  }));
  const trends = v.trends || [];
  $('cpp-trends').replaceChildren(...trends.map((t) => {
    const li = el('li', `co-note co-trend ${t.way || ''}`.trim());
    li.append(el('span', 'co-note-t', t.title), el('span', 'co-sub', t.line));
    if (t.text) li.append(el('span', 'co-quote', t.text));
    return li;
  }));
  $('cpp-trends-empty').hidden = trends.length > 0;
  const done = v.done || [];
  $('cpp-done').replaceChildren(...done.map((d) => {
    const li = el('li', 'co-note');
    li.append(el('span', 'co-note-t', d.title), el('span', 'co-sub', d.when));
    return li;
  }));
  $('cpp-done-empty').hidden = done.length > 0;
}

// ── Focus ──────────────────────────────────────────────────────────────────
function paintFocus() {
  const notes = Array.isArray(player.focus) ? player.focus : [];
  const rows = [];
  for (let i = 0; i < (L.focus || 3); i++) {
    const f = notes[i] || {};
    const row = el('div', 'co-focus-row');
    const text = el('input', 'input pl-q co-focus-text');
    text.type = 'text';
    text.setAttribute('maxlength', String(L.focusChars || 200));
    text.setAttribute('aria-label', `Focus note ${i + 1}`);
    text.setAttribute('placeholder', i === 0 ? 'Trade your entry before you peek' : 'Another focus, if you like');
    text.value = f.text || '';
    const pick = el('select', 'input co-select co-focus-key');
    pick.setAttribute('aria-label', `The mistake focus note ${i + 1} follows`);
    const none = el('option', null, 'No mistake picked');
    none.value = '';
    pick.append(none);
    for (const c of W.focusChoices || []) {
      const o = el('option', null, c.title);
      o.value = c.key;
      if (f.key === c.key) o.setAttribute('selected', '');
      pick.append(o);
    }
    pick.value = f.key || '';
    row.append(text, pick);
    rows.push(row);
  }
  $('cpf-rows').replaceChildren(...rows);
}
$('cpf-save').addEventListener('click', async () => {
  if (!player) return;
  const focus = [];
  for (const row of $('cpf-rows').querySelectorAll('.co-focus-row')) {
    const text = row.querySelector('.co-focus-text').value.trim();
    if (text) focus.push({ text, key: row.querySelector('.co-focus-key').value || null });
  }
  $('cpf-save').disabled = true;
  const r = await call('focus', player.link, focus);
  $('cpf-save').disabled = false;
  if (!r) return;
  said('cpf-said', r.ok ? (r.line || 'Saved. Their next reviews lean toward it.') : lineOf(r));
  if (r.ok) refreshPlayer();
});

// ── Assignments ────────────────────────────────────────────────────────────
let kind = 'drill';
function paintAssign() {
  const list = (Array.isArray(player.assignments) ? player.assignments : []).filter((a) => a && a.state !== 'removed');
  $('cpa-list').replaceChildren(...list.map((a) => taskRow(a, false)));
  $('cpa-empty').hidden = list.length > 0;
  paintPicker();
}

const KIND_WORDS = {
  drill: { pick: 'Which drill', num: 'Days to mark it practiced (once a day)', none: 'No drill to pick.' },
  trainer: { pick: 'Which Trainer scenario', num: 'Score to reach', none: 'No Trainer scenario to pick.' },
  replay: { pick: 'Which death', num: 'Fights to win in one run', none: 'Open a shared match under Matches first, then pick one of its deaths here.' },
};
function choicesOf(k) {
  if (k === 'drill') return ((catalog && catalog.drills) || []).map((d) => ({ value: d.id, title: d.title }));
  if (k === 'trainer') return ((catalog && catalog.scenarios) || []).map((d) => ({ value: d.id, title: d.title }));
  const seen = new Map(replaysSeen);
  for (const d of (player && Array.isArray(player.replays) ? player.replays : [])) if (d && d.ref) seen.set(d.ref, d);
  return [...seen.values()].map((d) => ({ value: d.ref, title: [d.title, d.day].filter(Boolean).join(', ') }));
}
function paintPicker() {
  for (const b of $('cpa-kind').querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.val === kind));
  const w = KIND_WORDS[kind];
  const choices = choicesOf(kind);
  $('cpa-pick-l').textContent = w.pick;
  $('cpa-num-l').textContent = w.num;
  const pick = $('cpa-pick');
  pick.replaceChildren(...choices.map((c) => { const o = el('option', null, c.title); o.value = c.value; return o; }));
  pick.value = choices.length ? choices[0].value : '';
  pick.hidden = !choices.length;
  $('cpa-pick-l').hidden = !choices.length;
  $('cpa-none').hidden = choices.length > 0;
  $('cpa-none').textContent = w.none;
  const num = $('cpa-num');
  if (kind === 'trainer') { num.removeAttribute('max'); num.value = ''; num.setAttribute('placeholder', 'Score'); }
  else { num.setAttribute('max', String(kind === 'drill' ? (L.timesMax || 3) : (L.winsMax || 5))); num.value = '1'; num.removeAttribute('placeholder'); }
  $('cpa-go').disabled = !choices.length;
}
for (const b of $('cpa-kind').querySelectorAll('button')) b.addEventListener('click', () => { kind = b.dataset.val; paintPicker(); });

$('cpa-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!player) return;
  const targetRef = $('cpa-pick').value;
  const n = Number($('cpa-num').value);
  if (!targetRef) { said('cpa-said', KIND_WORDS[kind].none); return; }
  if (!Number.isInteger(n) || n < 1) { said('cpa-said', kind === 'trainer' ? 'Set the score to reach.' : 'Set a whole number.'); return; }
  const target = kind === 'drill' ? { times: n } : kind === 'trainer' ? { score: n } : { wins: n };
  $('cpa-go').disabled = true;
  const r = await call('assign', { link: player.link, kind, targetRef, target, note: $('cpa-note').value.trim() });
  $('cpa-go').disabled = false;
  if (!r) return;
  said('cpa-said', r.ok ? (r.line || 'Assigned.') : lineOf(r));
  if (r.ok) { $('cpa-note').value = ''; refreshPlayer(); }
});

// ── Boot ───────────────────────────────────────────────────────────────────
async function boot() {
  const s = await call('state');
  if (!s) return;   // mid match: the seal hides this page
  if (!player) paint(s);
  else state = s;
  if (s.coach && !catalog) {
    const c = await call('catalog');
    if (c && typeof c === 'object' && !c.error) catalog = c;
    if (player) paintPicker();
  }
}

if (typeof api.onCoaching === 'function') api.onCoaching(() => { if (!player) boot(); });
if (typeof api.onAccount === 'function') api.onAccount(() => { showHome(); clearCode(); catalog = null; boot(); });
stateLine('loading');
try { if (typeof window.occlaraSeg === 'function') { window.occlaraSeg($('cp-tabs')); window.occlaraSeg($('cpa-kind')); } } catch { /* drawn flat */ }

boot().then(() => console.log('[coaching] ready')).catch(() => {});
