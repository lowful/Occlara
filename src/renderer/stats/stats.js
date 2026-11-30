'use strict';

const cardsEl        = document.getElementById('cards');
const matchListEl    = document.getElementById('match-list');
const matchEmptyEl   = document.getElementById('match-empty');
const sessionListEl  = document.getElementById('session-list');
const sessionEmptyEl = document.getElementById('session-empty');
const updatedEl      = document.getElementById('updated');
const refreshBtn     = document.getElementById('refresh');

/*
 * A TILE'S WAY (9.1): up, down or sideways in a round of its own, the
 * marks Home's What repeats and trend draw, each with words saying what was
 * compared (main's trendDirection: this read of your stats against the one
 * before). A flat trend was a middle dot after the number ("64 ·"), read as
 * a stray full stop, then a bare line, which read as a minus or a remove
 * button: steady is an arrow pointing on.
 */
const WAY_PATH = {
  up: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  down: '<path d="M12 5v14M6 13l6 6 6-6"/>',
  flat: '<path d="M5 12h14M13 6l6 6-6 6"/>',
};
const WAY_WORDS = {
  up: 'Up on the read of your stats before this one',
  down: 'Down on the read of your stats before this one',
  flat: 'Steady since the read of your stats before this one',
};
let lastFetchedAt = 0;
// Until when Refresh counts down, by queue, as main and the server keep their
// three minutes: pressing a queue frees nothing. Pressing one set the one
// countdown there was to 0, so a failing HenrikDev was one press away again.
let blockedUntil = {};
// A Refresh still on its way. Main and the server count a refresh only once it
// has answered, so the button stays "Refreshing" until then: the 1 s tick used
// to turn it back on within a second, and a second press went to HenrikDev
// again, its answer (a fallback after a rate limit, say) replacing the first's.
let refreshing = false;
let matchMode = 'competitive';   // always opens on Competitive; Unrated = unrated + swiftplay

// ── Top score badges ─────────────────────────────────────────────────────────
// A graded match is linked to the tracker row by time and map: a tracker match
// that started in the hour before the review was written is that match. Matches from every loaded mode bucket accumulate in knownMatches.
// THE BADGE NAMES WHAT IT COUNTS: the top combat score. Since 13.06 the
// game names its MVP by Performance Score, so a badge reading MVP named a
// player the game did not.
const mvpText = (kind) => (kind === 'match' ? 'Top score' : 'Team top score');
const knownMatches = new Map();   // match id -> { startedAt, map, mvp }
const sessionMvpSlots = [];       // { s, slot } placeholders on rendered session rows

function annotateSessionMvps() {
  for (const { s, slot } of sessionMvpSlots) {
    if (slot.dataset.done) continue;
    // A review is stamped when its match ended, so the match started in the
    // hour before it.
    const start = (s.at || 0) - 70 * 60000;
    const end   = (s.at || 0) + 2 * 60000;
    for (const m of knownMatches.values()) {
      if (!m.mvp || !m.startedAt || m.startedAt < start || m.startedAt > end) continue;
      if (s.map && m.map && s.map !== m.map) continue;
      slot.dataset.done = '1';
      slot.className = `mvp ${m.mvp}`;
      slot.textContent = mvpText(m.mvp);
      slot.hidden = false;
      break;
    }
  }
}

/*
 * WHOSE ANSWER PAINTS (after 9.2.2). The page's reads answer in any order: a
 * load (a cold open, a Riot ID or game switch) waits on the tracker and brings
 * everything, a queue click reads its list and its numbers apart, a Refresh
 * the list past main's cache and then the numbers, and a saved review's push
 * the graded matches. So each read carries the account and game (loadSeq) and
 * the queue it was asked for, numbered in the order asked:
 *
 *   - an answer for an account, game or queue no longer on screen paints
 *     nothing of a queue's. A slow first load painted Competitive's rank and
 *     list under the Unrated capsule, and an older account's over the newer's.
 *     The graded matches belong to no queue, and every load's answer paints
 *     them: a load dropped whole would leave them empty;
 *   - an older answer gives way to a newer one of its queue that has PAINTED,
 *     never to one only asked. A Refresh pressed during a cold open threw the
 *     load's good list and numbers away, and where the Refresh was slow or
 *     failed the page was left without any;
 *   - a read that failed is no empty page: safeHandle's { ok: false } for a
 *     throw in main, no answer, or a list main could not read. This queue's
 *     last good answer stands; with none, its part says it could not be read,
 *     never "No recent matches found yet" or "Connect your Riot ID".
 */
const UNREAD = 'unread';
let loadSeq = 0;                              // the account and game on the page: each load is its own
let readSeq = 0;                              // every read, numbered as it is asked
let kept = { list: {}, numbers: {} };         // by queue, the newest answer that painted: { n, got }
// What is on screen: the queue whose list and whose numbers (true for the
// graded matches), UNREAD for the line in their place, null for nothing yet.
const shown = { list: null, numbers: null, graded: null };

const newRead = (mode) => ({ n: ++readSeq, load: loadSeq, mode });
const lastOf = (part, mode) => kept[part][mode] || { n: 0, got: null };
/** Whether a read may still paint its part: its account, game and queue on screen, and no newer read painted there. */
const owns = (part, read) => read.load === loadSeq && read.mode === matchMode && read.n > lastOf(part, read.mode).n;
/** A dashboard main read. A failed one carries no graded matches. */
const wasRead = (d) => !!d && d.ok !== false && Array.isArray(d.sessions);
/**
 * And its numbers: HenrikDev failing throws nothing, so main's dashboard comes
 * whole, with no profile in it and `profileError` to say it could not be read.
 */
const hasNumbers = (d) => wasRead(d) && d.profileError !== true;
/** A list main read, an empty one included. One it could not read comes with its error, and no rows unless main had some. */
const hasList = (res) => !!res && Array.isArray(res.matches) && (res.matches.length > 0 || !res.error || res.error === 'no-riot-id');

/**
 * One list read's answer. A failed one leaves what this queue has on screen,
 * or puts its last good list back, or says it could not be read; a Refresh's
 * (`quiet`) says nothing, since it was pressed over what is there and a load
 * or a queue's own read may still land. Rows main already had, from a read
 * that failed or a Refresh it blocked, are a failed read's where this queue
 * had a list as new, and never count as a newer read: any other paints over
 * them.
 */
function landList(read, res, quiet) {
  if (!owns('list', read)) return;
  const was = lastOf('list', read.mode);
  const had = !!res && (!!res.refreshBlockedFor || (!!res.error && res.error !== 'no-riot-id'));
  if (!hasList(res) || (had && was.got && !(res.fetchedAt > was.got.fetchedAt))) {
    if (quiet || shown.list === read.mode) return;
    shown.list = was.got ? read.mode : UNREAD;
    renderMatches(was.got);
    return;
  }
  kept.list[read.mode] = { n: had ? was.n : read.n, got: res };
  shown.list = read.mode;
  renderMatches(res);
}

/** One dashboard read's rank, numbers, agents and acts, by the same rules. */
function landNumbers(read, d, quiet) {
  if (!owns('numbers', read) || (d && d.statsSupported === false)) return;
  if (hasNumbers(d)) {
    kept.numbers[read.mode] = { n: read.n, got: d };
    paintNumbers(d, owns('list', read));
    return;
  }
  if (quiet || shown.numbers === read.mode) return;
  const was = lastOf('numbers', read.mode).got;
  if (was) paintNumbers(was, false);
  else if (shown.numbers !== UNREAD) numbersUnread();   // already said: its Try again may hold the keyboard
}

/**
 * And its graded matches, which belong to no queue: main reads the library as
 * it answers, so the answer that lands last is the newest one.
 * @returns whether they were read and painted
 */
function landGraded(read, d) {
  if (read.load !== loadSeq || (d && d.statsSupported === false)) return false;
  if (!wasRead(d) && shown.graded === true) return false;
  shown.graded = wasRead(d) ? true : UNREAD;
  renderSessions(wasRead(d) ? d : null);
  return shown.graded === true;
}

/** The list let go, for a queue or an account newly asked for. */
function clearList() {
  shown.list = null;
  agentFeed.matches = [];
  matchListEl.innerHTML = '';
  matchEmptyEl.hidden = false;
  matchEmptyEl.textContent = 'Loading matches...';
}

// Mode toggle: same ratings, same treatment, just not ranked. Re-clicking a
// mode always retries (the old early return left it stuck when the first
// fetch failed, the "have to click a couple times" glitch).
async function loadMatches(mode) {
  const read = newRead(mode);
  clearList();
  let res = null;
  try { res = await window.occlara.matchesFor(mode); } catch { /* main never answered */ }
  landList(read, res);
}

const modeSeg = document.getElementById('modeseg');
// One capsule, one thumb that slides to the chosen mode (shared/seg.js). The
// buttons keep their .active, which is what the thumb follows.
try { if (typeof window.occlaraSeg === 'function') window.occlaraSeg(modeSeg); } catch { /* the buttons stand as they are */ }
modeSeg.addEventListener('click', (e) => {
  const btn = e.target.closest('button');
  if (!btn) return;
  matchMode = btn.dataset.mode;   // re-clicking the same mode retries on purpose
  for (const b of modeSeg.querySelectorAll('button')) b.classList.toggle('active', b === btn);
  tickRefresh();   // this queue's own countdown
  loadMatches(matchMode);
  refreshDashboardForMode(matchMode);   // overview + agents follow the queue too
});

// ── Overview cards ────────────────────────────────────────────────────────────
function card(label, value, direction, small) {
  const el = document.createElement('div');
  el.className = 'card';
  const l = document.createElement('span');
  l.className = 'label';
  l.textContent = label;
  const row = document.createElement('div');
  row.className = 'val-row';
  const v = document.createElement('span');
  v.className = 'value' + (small ? ' small' : '') + (value == null ? ' none' : '');
  v.textContent = value == null ? '·' : value;
  const a = document.createElement('span');
  const way = WAY_PATH[direction] ? direction : 'flat';
  a.className = `arrow ${way}`;
  // No number, no trend: a flat mark beside nothing would read as "no change".
  if (value != null) {
    a.classList.add('way');
    a.setAttribute('role', 'img');
    a.setAttribute('aria-label', WAY_WORDS[way]);
    a.title = WAY_WORDS[way];
    a.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${WAY_PATH[way]}</svg>`;
  }
  row.append(v, a);
  el.append(l, row);
  return el;
}

// Per-rank field notes: what the rank is about and the mistakes that keep
// players hardstuck there, distilled from Radiant coaching material.
const RANK_NOTES = {
  iron: { summary: 'The foundations rank, rounds are decided by raw gun handling before anything else.',
    issues: ['Spamming pistols instead of respecting each gun\'s reset time, the Ghost, Classic, and Sheriff each have their own rhythm between accurate shots',
      'Crosshair drifting to the floor or walls between fights',
      'Fix it in the Range at 10 meters: slow down until your shots stop flying up, then speed back up'] },
  bronze: { summary: 'Utility exists here, but it works against the team as often as for it.',
    issues: ['Panic dumping abilities the moment enemies are seen or heard, a solo dart at round start that nobody can swing on helps no one',
      'Bad utility is worse than none, a bad smoke blocks your own team\'s crossfires and gives free space',
      'Before every ability, ask what it does for the team right now. No answer in one sentence, do not press the key'] },
  silver: { summary: 'Aim starts landing, and confidence becomes the trap.',
    issues: ['Ego peeking and overheating: one kill, then an instant swing for more into someone you missed',
      'Chasing clips instead of winning rounds',
      'The fix is disciplined aggression: after a kill ask if more is risky, and if yes, reposition and play with your team'] },
  gold: { summary: 'Just enough map awareness to talk yourself into bad rotations.',
    issues: ['Panic rotating off one utility sound or a few footsteps, gold is the easiest rank in the game to fake',
      'Leaving your site free the moment noise happens elsewhere',
      'Learn to anchor: pick your site and do not leave until enemies are actually confirmed hitting the other one'] },
  platinum: { summary: 'The duels are fine, the economy and macro are out of sync with the team.',
    issues: ['Hero buys while the team saves, one selfish rifle creates two or three mismatched rounds after it',
      'Buying on feeling instead of what the team can afford together',
      'Press Tab before every buy and match the team: save together, buy together'] },
  diamond: { summary: 'Skilled but predictable, the same script every round gets pre aimed.',
    issues: ['Running the same "if X then Y" in the same spot every round, enemies need only a few rounds to read it',
      'Feeling constantly one tapped is often just being predictable',
      'Condition your opponents: teach them a pattern, then break it, and rotate your setups between rounds'] },
  ascendant: { summary: 'The accidental baiter rank: smart positioning that leaves teammates fighting alone.',
    issues: ['Sitting too far behind the entry to trade, arriving after the duelist is already dead',
      'The trade window is 1 to 2 seconds after contact, outside it the trade is gone forever',
      'Stay within a step or two of your entry on attack, and pair up on defense so every fight gets answered'] },
  immortal: { summary: 'Mechanics are Radiant level, the gap is mental endurance and consistency.',
    issues: ['Checking out after unlucky clutches or toxic teammates, then throwing the rounds that decide the game',
      'Inconsistency across a full match, not a lack of skill',
      'Play every round like the score is 12 to 12: three seconds of breath before each buy phase, then the best play'] },
  radiant: { summary: 'The top. Staying here is pure consistency, every round played like overtime.',
    issues: ['Complacency, streaks end on relaxed rounds',
      'Keep the 12 to 12 mindset that got you here'] },
};

function rankTier(rankValue) {
  const l = String(rankValue || '').toLowerCase();
  return Object.keys(RANK_NOTES).find((t) => l.startsWith(t)) || null;
}

const rankNotesEl = document.getElementById('rank-notes');
const rankReveal = document.getElementById('rank-reveal');

/*
 * THE RANK NOTES OPEN BY HEIGHT IN PLACE (8.2): #rank-reveal grows its one row
 * from nothing to the notes' height (.reveal, ui.css) and back, and is hidden
 * once closed, so a closed one is nothing at all to a screen reader. rankOpen
 * is the state: hidden only comes some time after the close.
 */
/** --t-med in ms, read from theme.css so the timer and the reveal agree. */
function revealMs() {
  try {
    const v = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--t-med'));
    return Number.isFinite(v) ? v : 220;
  } catch { return 220; }
}
let rankOpen = false;
let rankCloseTimer = null;
function openRankNotes() {
  clearTimeout(rankCloseTimer);
  rankOpen = true;
  rankReveal.hidden = false;
  void rankReveal.offsetHeight;   // at 0fr first, or there is nothing to grow from
  rankReveal.classList.add('open');
  markRankCard();
}
function closeRankNotes(now) {
  rankOpen = false;
  rankReveal.classList.remove('open');
  markRankCard();
  clearTimeout(rankCloseTimer);
  if (now) { rankReveal.hidden = true; return; }
  rankCloseTimer = setTimeout(() => { if (!rankOpen) rankReveal.hidden = true; }, revealMs());
}
/** The rank tile's chevron turns over while its notes are open. */
function markRankCard() {
  const tile = cardsEl && cardsEl.querySelector('.card.clickable');
  if (tile) tile.classList.toggle('notes-open', rankOpen);
}

// ── Rank journey graph: competitive RR movement, drawn as an SVG line ────────
// Its colours are stats.css's (.rg-area, .rg-line, .rg-dot), tokens over one
// solid fill, the line and its dot as Home draws the same journey (8.4.1). It
// was the retired cyan over a gradient fill, written into the markup. The dot
// is a span over the line, as Home's is: a circle in a box stretched to the
// card (preserveAspectRatio none) is drawn as an ellipse.
async function renderRankGraph(host, opts) {
  const old = host.querySelector('.rank-graph');
  if (old) old.remove();
  const wrap = document.createElement('div');
  wrap.className = 'rank-graph';
  wrap.innerHTML = '<div class="rg-loading">Loading your rank journey...</div>';
  host.prepend(wrap);
  // Through the tile's shared read (rrPoints), so a Refresh with the notes
  // open asks for the history once, not twice at once on the one stats key.
  let points = [];
  try { points = (await rrPoints(!!(opts && opts.force))).slice(); } catch {}
  // Placements and act resets make elo leap by hundreds and fake absurd RR
  // gains (+1535 from "Unrated" to Diamond). Keep only rated games, then cut
  // at the newest discontinuity so the graph covers one honest stretch, and
  // report net RR as the sum of per-game changes, what was actually gained.
  points = points.filter(ratedPoint);
  let startIdx = 0;
  for (let i = points.length - 1; i > 0; i--) {
    if (Math.abs(points[i].elo - points[i - 1].elo) > 300) { startIdx = i; break; }
  }
  points = points.slice(startIdx);
  if (points.length < 2) { wrap.remove(); return; }

  const W = 560, H = 130, PAD = 10;
  const elos = points.map((p) => p.elo);
  const min = Math.min(...elos), max = Math.max(...elos);
  const span = Math.max(max - min, 20);
  const x = (i) => PAD + (i / (points.length - 1)) * (W - PAD * 2);
  const y = (e) => H - PAD - ((e - min) / span) * (H - PAD * 2);
  const path = points.map((p, i) => (i ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(p.elo).toFixed(1)).join(' ');
  const net = points.reduce((sum, p) => sum + (p.change || 0), 0);
  const last = points[points.length - 1];

  // Tiers and numbers come from the server: text is escaped and numbers are
  // made numbers before they go into the markup (8.11).
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  wrap.innerHTML = `
    <div class="rg-head">
      <span class="rg-title">Rank journey · last ${points.length} comp games</span>
      <span class="rg-net ${net >= 0 ? 'up' : 'down'}">${net >= 0 ? '+' : ''}${num(net)} RR</span>
    </div>
    <div class="rg-plot">
      <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">
        <path class="rg-area" d="${path} L ${x(points.length - 1).toFixed(1)} ${H - PAD} L ${x(0).toFixed(1)} ${H - PAD} Z"/>
        <path class="rg-line" d="${path}"/>
      </svg>
      <span class="rg-dot" style="left: ${((x(points.length - 1) / W) * 100).toFixed(2)}%; top: ${((y(last.elo) / H) * 100).toFixed(2)}%"></span>
    </div>
    <div class="rg-foot">
      <span>${esc(points[0].tier)}</span>
      <span>${esc(last.tier)}${last.change != null ? ' · last game ' + (num(last.change) >= 0 ? '+' : '') + num(last.change) + ' RR' : ''}</span>
    </div>`;
}

function toggleRankNotes(rankValue) {
  if (rankOpen) { closeRankNotes(); return; }
  const tier = rankTier(rankValue);
  rankNotesEl.innerHTML = '';
  renderRankGraph(rankNotesEl);   // graph on top, insights below
  const title = document.createElement('h4');
  const body  = document.createElement('p');
  if (!tier) {
    title.textContent = 'Rank insights';
    body.textContent = (riotOn ? 'Play ranked' : 'Connect your Riot ID in Settings and play ranked') + ' to see what typically holds players back at your rank.';
    rankNotesEl.append(title, body);
  } else {
    const n = RANK_NOTES[tier];
    title.textContent = `About ${tier.charAt(0).toUpperCase() + tier.slice(1)}`;
    body.textContent = n.summary;
    const label = document.createElement('div');
    label.className = 'rn-label';
    label.textContent = 'Why players get stuck here';
    const ul = document.createElement('ul');
    for (const issue of n.issues) {
      const li = document.createElement('li');
      li.textContent = issue;
      ul.append(li);
    }
    rankNotesEl.append(title, body, label, ul);
  }
  openRankNotes();
}

/*
 * OPENED FOR THE JOURNEY (8.4.1). Home's Rank journey opened this page with
 * the journey folded in the Rank tile, one more click from what the button
 * names. Main keeps what the page was opened to show until the page asks
 * (STATS_OPENED_FOR, taken once): as it loads, since a page still loading
 * misses what main sends it, and each time it is about to be shown again
 * (PUSH_PAGE's arm) or comes in (its enter: a page called back before the one
 * replacing it arrived comes back with an enter and no arm). The journey then
 * opens, never toggles, once the tile it opens under is painted with this
 * account's rank, and the overview is scrolled to, for a page kept between
 * visits further down.
 */
let riotOn = false;          // the dashboard painted last was a connected Riot ID's
let shownRank;               // the rank the tile shows, undefined until it is painted
let journeyWanted = false;   // asked for before the tile was there to open it under
function showJourney() {
  if (!journeyWanted || shownRank === undefined) return;
  journeyWanted = false;
  if (!rankOpen) toggleRankNotes(shownRank);
  const overview = document.getElementById('sec-overview');
  if (overview && typeof overview.scrollIntoView === 'function') overview.scrollIntoView({ block: 'start' });
}
async function askOpenedFor() {
  if (typeof window.occlara.openedFor !== 'function') return;
  let what = null;
  try { what = await window.occlara.openedFor(); } catch { return; }
  if (what !== 'journey') return;
  journeyWanted = true;
  showJourney();
}

/*
 * THE RANK TILE SAYS WHAT THE LAST RATED GAME DID, IN RR. Its arrow was a trend
 * between two tracker snapshots, and with no older snapshot to compare it was a
 * flat dash beside every rank, which reads as "no change" when it means "not
 * known". The rank history (the points the rank journey draws, cached in main
 * for five minutes) has the real number: its newest rated point, elo above zero
 * with a change of 60 or less, because placements and act resets move the elo
 * by hundreds. Not known, the tile shows nothing at all.
 */
function rankDelta(points) {
  const list = Array.isArray(points) ? points : [];
  for (let i = list.length - 1; i >= 0; i--) {
    const p = list[i];
    if (eloRated(p) && Number.isFinite(p.change) && Math.abs(p.change) <= 60) return p.change;
  }
  return null;
}

/*
 * A RATED ELO (9.1): above 0, or 0 where the tier is Iron 1, whose 0 RR is an
 * elo of 0 just as an unrated point's is. Read as unrated, Iron 1 at 0 showed
 * the game before it. Home reads it the same way (home-model.js eloRated).
 */
function eloRated(p) {
  return !!p && typeof p.elo === 'number' && Number.isFinite(p.elo)
    && (p.elo > 0 || (p.elo === 0 && /^iron ?1$/i.test(String(p.tier || '').trim())));
}
/** A point of a rated game: a rated elo and a tier that is not Unrated or Unranked. */
function ratedPoint(p) { return eloRated(p) && !!p.tier && !/unrated|unranked/i.test(p.tier); }

async function paintRankDelta(el) {
  const change = rankDelta(await rrPoints());
  if (change === null) return;
  el.textContent = `${change > 0 ? '+' : ''}${change} RR`;
  el.classList.add(change > 0 ? 'gain' : change < 0 ? 'loss' : 'even');
  el.title = 'RR from your last rated game';
}

/*
 * THE RANK'S OWN ICON (9.1, the owner's item 10): the tier's icon from the
 * bundled set (sync:rankicons; the preload names the file) before the tier,
 * fading in once decoded; a name the ladder does not know, or a file that
 * fails, leaves the words alone.
 */
function paintRankIcon(card, tier) {
  const src = tier && typeof window.occlara.rankIcon === 'function' ? window.occlara.rankIcon(tier) : null;
  const row = card.querySelector('.val-row');
  if (!src || !row) return;
  const img = document.createElement('img');
  img.className = 'rank-icon';
  img.alt = '';
  img.decoding = 'async';
  img.draggable = false;
  img.addEventListener('load', () => img.classList.add('ready'), { once: true });
  img.addEventListener('error', () => { img.remove(); row.classList.remove('with-icon'); }, { once: true });
  img.src = src;
  row.classList.add('with-icon');
  row.prepend(img);
}

/*
 * THE WAY TO THE NEXT TIER (9.1, item 10), under the rank: the RR in the tier
 * as a bar and how far to the next ("43 RR to Diamond 2"), from the rank
 * history's newest rated game, only when it is the tier the tile shows. From
 * Immortal 1 the RR is not capped at 100: no bar, the RR and that the next
 * rank is set by the region's leaderboard.
 */
async function paintRankProgress(card, tier) {
  if (!tier || typeof window.occlara.rankProgress !== 'function') return;
  const points = await rrPoints();
  const newest = [...points].reverse().find(ratedPoint);
  // The tile may have been built again meanwhile (the mode, Refresh): only the one on the page.
  if (!newest || String(newest.tier).trim().toLowerCase() !== String(tier).trim().toLowerCase() || !cardsEl.contains(card)) return;
  const prog = window.occlara.rankProgress(newest.tier, newest.elo);
  if (!prog) return;
  const box = document.createElement('div');
  box.className = 'rank-progress' + (prog.capped ? '' : ' uncapped');
  if (prog.capped) {
    const bar = document.createElement('div');
    bar.className = 'rank-bar';
    const fill = document.createElement('i');
    fill.style.width = `${Math.max(1, Math.min(100, prog.rr))}%`;
    bar.append(fill);
    box.append(bar);
  }
  const foot = document.createElement('div');
  foot.className = 'rank-foot';
  const a = document.createElement('span');
  const b = document.createElement('span');
  // The RR is said once (9.1), at the bar's left foot as Home's rank card
  // says it, beside how far to go (or why there is no bar). The quiet line
  // under the tile (main's rankLine, from Riot's MMR) opens with it whenever
  // Riot gives one: that piece moves into the foot, Riot's own number, and
  // the line keeps the rest ("Peak Diamond 2 in E9A3"). It read "57 RR" a
  // line under the bar in another face, the foot's left empty.
  const sub = card.querySelector('.rank-sub');
  const parts = sub ? sub.textContent.split(/\s+\u00b7\s+/) : [];
  const lead = parts.length && /^\d+ RR$/.test(parts[0].trim()) ? parts[0].trim() : null;
  a.textContent = lead || `${prog.rr} RR`;
  if (lead) {
    sub.textContent = parts.slice(1).join('  \u00b7  ');
    if (!sub.textContent) sub.remove();
  }
  b.textContent = prog.capped ? `${100 - prog.rr} RR to ${prog.next || 'the next rank'}` : prog.next ? `${prog.next} is set by your region's leaderboard` : 'The highest rank';
  foot.append(a, b);
  box.append(foot);
  if (sub) card.insertBefore(box, sub); else card.append(box);
}

/** Nothing to count yet: no rank and no number, as before a Riot ID is connected. */
function nothingToShow(d) {
  const c = d.categories || {};
  return !(d.rank && d.rank.value) && ['impact', 'positioning', 'utility', 'aim'].every((k) => c[k] == null || c[k].avg == null)
    && !(d.winRate && d.winRate.value != null);
}

function renderCards(d) {
  riotOn = d.riotConnected === true;
  cardsEl.innerHTML = '';
  const rankCard = card('Rank', d.rank?.value, d.rank?.direction, true);
  // Empty until the rank history answers, never the trend's dash.
  const rr = rankCard.querySelector('.arrow');
  rr.className = 'arrow rr';
  rr.textContent = '';
  // The RR in words, not the tile's way: none of the way's own name stays on it.
  rr.removeAttribute('role');
  rr.removeAttribute('aria-label');
  rr.removeAttribute('title');
  paintRankDelta(rr);
  // 9.1: the tier's icon beside it and the way to the next tier under it.
  if (!nothingToShow(d)) {
    paintRankIcon(rankCard, d.rank && d.rank.value);
    paintRankProgress(rankCard, d.rank && d.rank.value);
  }
  rankCard.classList.add('clickable');
  const chev = document.createElement('span');
  chev.className = 'rank-chev';
  chev.textContent = '▾';
  rankCard.querySelector('.label').append(' ', chev);
  rankCard.title = 'What holds players back at this rank';
  // The whole line opens the notes, from the keyboard as well.
  rankCard.setAttribute('role', 'button');
  rankCard.tabIndex = 0;
  rankCard.addEventListener('click', () => toggleRankNotes(d.rank && d.rank.value));
  rankCard.addEventListener('keydown', (e) => {
    if (e.target !== rankCard || (e.key !== 'Enter' && e.key !== ' ')) return;
    e.preventDefault();
    toggleRankNotes(d.rank && d.rank.value);
  });
  // Built again by the mode toggle, Refresh and a Riot ID switch, any of which
  // can come while the notes stay open under it, so the chevron is read off
  // rankOpen here too, not only as the notes open and close (markRankCard).
  rankCard.classList.toggle('notes-open', rankOpen);
  // THE RANK'S QUIET LINE (8.7.9): main's finished words from Riot's MMR
  // (riot-rank.js rankLine), the RR in the tier, the peak and its act,
  // shields, the leaderboard place and this act's wins, and the account's
  // aces and clutches as Riot counts them. Only what the game itself shows,
  // never a rating, and nothing at all from a server before it.
  const said = (Array.isArray(d.rankLine) ? d.rankLine : []).filter((s) => typeof s === 'string' && s)
    .concat(typeof d.accolades === 'string' && d.accolades ? [d.accolades] : []);
  if (said.length && d.rank && d.rank.value) {
    const sub = document.createElement('span');
    sub.className = 'rank-sub';
    sub.textContent = said.join('  ·  ');
    rankCard.append(sub);
  }
  // NO RIOT ID, NO EMPTY COLUMNS (8.7): six quiet marks under their labels
  // read as a broken page. The rank row alone stays, its value one line
  // saying what is missing and one ghost button to Settings; its notes still
  // open under it (the journey Home asks for), and the five columns are
  // painted once there is a number to show. Asked to connect only when there
  // is no Riot ID: the server's "no rank or match data yet" is also what a
  // rate limit past its first call reads as, so a connected player's line is
  // true either way.
  if (nothingToShow(d)) {
    const missing = riotOn && d.riotMissing === true;
    const p = document.createElement('p');
    p.id = 'cards-none';
    p.textContent = missing ? 'Your Riot ID could not be found. Check it in Settings to see your rank and numbers here.'
      : riotOn ? 'Your rank and numbers are not here. Riot\'s record could not be read, or has none for this queue yet.'
        : 'Connect your Riot ID in Settings to see your rank and numbers here.';
    const row = rankCard.querySelector('.val-row');
    row.replaceChildren(p);
    if ((!riotOn || missing) && typeof window.occlara.go === 'function') {
      const go = document.createElement('button');
      go.type = 'button';
      go.id = 'cards-settings';
      go.className = 'btn btn-ghost sm';
      go.textContent = 'Open Settings';
      go.addEventListener('click', (e) => { e.stopPropagation(); window.occlara.go('settings'); });
      row.append(go);
    }
    cardsEl.append(rankCard);
    shownRank = null;
    showJourney();
    return;
  }
  const c = d.categories || {};
  // The rank first, the page's hero on a line of its own; the five numbers
  // under it in columns (stats.css .cards).
  cardsEl.append(
    rankCard,
    card('Impact',      c.impact?.avg,      c.impact?.direction),
    card('Positioning', c.positioning?.avg, c.positioning?.direction),
    card('Utility',     c.utility?.avg,     c.utility?.direction),
    card('Aim',         c.aim?.avg,         c.aim?.direction),
    card('Win rate',    d.winRate?.value != null ? d.winRate.value + '%' : null, d.winRate?.direction),
  );
  shownRank = (d.rank && d.rank.value) || null;
  showJourney();   // Home asked for the journey before the tile was painted
}

// ── Recent matches ────────────────────────────────────────────────────────────
// The TRACKER SCORE (the server's computeMatchRating: a base for the result
// plus a K/D bonus), neither Occlara's grade nor its match rating, so it keeps
// its own bands and its own name. A review's grade is coloured by its band,
// below in Graded matches.
function ratingClass(r) { return r >= 85 ? 'great' : r >= 70 ? 'good' : r >= 55 ? 'mid' : 'low'; }
const TRACKER_SCORE_TIP = "Tracker score, out of 100: your result and your K/D in this match, from Riot's record. "
  + "Not Occlara's grade, and not the match rating.";

// The one grade colour rule (shared/grade-view.js), by the score alone: 80
// and up good, 70 to 79 the ink, 60 to 69 a warning, below 60 a problem.
// Without the script a grade only loses its colour; the number is still printed.
const gradeTone = (g) => (window.GradeView ? window.GradeView.gradeTone(g) : '');

// Grade a per-match stat for the tile colors: g = good, y = okay, r = bad.
// Thresholds follow common tracker expectations for competitive play.
function grade(kind, v) {
  if (v == null) return '';
  switch (kind) {
    case 'kd':   return v >= 1.2 ? 'g' : v >= 0.9  ? 'y' : 'r';
    case 'acs':  return v >= 230 ? 'g' : v >= 180  ? 'y' : 'r';
    case 'adr':  return v >= 150 ? 'g' : v >= 120  ? 'y' : 'r';
    case 'hs':   return v >= 20  ? 'g' : v >= 12   ? 'y' : 'r';
    case 'kpr':  return v >= 0.8 ? 'g' : v >= 0.6  ? 'y' : 'r';
    case 'dpr':  return v <= 0.7 ? 'g' : v <= 0.85 ? 'y' : 'r';   // lower is better
    case 'apr':  return v >= 0.4 ? 'g' : v >= 0.2  ? 'y' : 'r';
    case 'dmg':  return v >= 20  ? 'g' : v >= -20  ? 'y' : 'r';   // damage +/- per round
    default:     return '';
  }
}

function statTile(label, value, gradeClass) {
  const tile = document.createElement('div');
  tile.className = 'tile';
  const l = document.createElement('span');
  l.className = 't-label';
  l.textContent = label;
  const v = document.createElement('span');
  v.className = `t-val ${gradeClass || ''}`;
  v.textContent = value == null ? '·' : value;
  tile.append(l, v);
  return tile;
}

/*
 * A ROW'S DROP DOWN OPENS BY HEIGHT IN PLACE (8.2), as the rank notes do: the
 * detail sits in a .reveal under the row's top line, and .open on the row
 * grows it from nothing (stats.css). Closed, what is in it is out of reach as
 * well as out of sight.
 */
/** A row that opens on a click, and on Enter or Space from the keyboard. */
function expandable(row) {
  row.setAttribute('role', 'button');
  row.tabIndex = 0;
  row.setAttribute('aria-expanded', 'false');
  const toggle = () => {
    row.classList.toggle('open');
    row.setAttribute('aria-expanded', row.classList.contains('open') ? 'true' : 'false');
  };
  row.addEventListener('click', (e) => {
    // A click on what the row opened (a number, the team) is reading, not folding.
    const t = e && e.target;
    if (t && t !== row && typeof t.closest === 'function' && t.closest('.detail')) return;
    toggle();
  });
  row.addEventListener('keydown', (e) => {
    if (e.target !== row || (e.key !== 'Enter' && e.key !== ' ')) return;
    e.preventDefault();
    toggle();
  });
}

function dropDown(detail) {
  const reveal = document.createElement('div');
  reveal.className = 'reveal';
  const clip = document.createElement('div');
  clip.className = 'reveal-clip';
  clip.append(detail);
  reveal.append(clip);
  return reveal;
}

function matchRow(m) {
  const row = document.createElement('div');
  row.className = `row expandable ${m.result === 'Victory' ? 'win' : m.result === 'Defeat' ? 'loss' : ''}`;
  const top = document.createElement('div');
  top.className = 'top';
  const chev = document.createElement('span');
  chev.className = 'chev';
  chev.innerHTML = '<svg viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M9 5l7 7-7 7"/></svg>';
  const place = document.createElement('span');
  place.className = 'place';
  place.textContent = m.map || 'Unknown';
  const sub = document.createElement('span');
  sub.className = 'sub';
  sub.textContent = [m.agent, m.queue && m.queue !== 'Competitive' ? m.queue : null].filter(Boolean).join(' · ');
  const spacer = document.createElement('span');
  spacer.className = 'spacer';
  const kda = document.createElement('span');
  kda.className = 'kda';
  kda.textContent = `${m.kills}/${m.deaths}/${m.assists}`;
  // Three results, as the row's own class above: the server sends 'Draw' for a
  // tied score (the overtime draw vote), which read "Loss 14-14" in red. A
  // draw has no tone, and a result none of the three is the score alone.
  const res = document.createElement('span');
  const out = m.result === 'Victory' ? 'win' : m.result === 'Defeat' ? 'loss' : '';
  const word = out === 'win' ? 'Win' : out === 'loss' ? 'Loss' : m.result === 'Draw' ? 'Draw' : '';
  res.className = 'res' + (out ? ` ${out}` : '');
  res.textContent = [word, m.score].filter(Boolean).join(' ');
  // THE TRACKER SCORE, never "Match rating" (9.1, one name for each number):
  // Occlara's match rating is how much the player moved their team's chance
  // to win (display.js NAMES.rating), on the same 100 scale, so the same match
  // showed two different "match ratings" here and in its review.
  const rating = document.createElement('span');
  rating.className = `rating ${ratingClass(m.rating)}`;
  rating.textContent = m.rating;
  rating.title = TRACKER_SCORE_TIP;
  rating.setAttribute('aria-label', `Tracker score ${m.rating} out of 100`);
  top.append(chev, place, sub, spacer, kda, res);
  if (m.mvp) {
    const mvp = document.createElement('span');
    mvp.className = `mvp ${m.mvp}`;
    mvp.textContent = mvpText(m.mvp);
    mvp.title = m.mvp === 'match'
      ? 'Top combat score on the winning team'
      : 'Top combat score on your team';
    top.append(mvp);
  }
  top.append(rating);

  // Drop-down: the tracker's most important stats, graded green/yellow/red.
  const detail = document.createElement('div');
  detail.className = 'detail';
  const tiles = document.createElement('div');
  tiles.className = 'tiles';
  const dmgVal = m.dmgDelta == null ? null : (m.dmgDelta > 0 ? '+' + m.dmgDelta : String(m.dmgDelta));
  tiles.append(
    statTile('K/D',        m.kd,          grade('kd',  m.kd)),
    statTile('ACS',        m.acs,         grade('acs', m.acs)),
    statTile('ADR',        m.adr,         grade('adr', m.adr)),
    statTile('HS%',        m.headshotPct != null ? m.headshotPct + '%' : null, grade('hs', m.headshotPct)),
    statTile('Kills/Rd',   m.kpr,         grade('kpr', m.kpr)),
    statTile('Deaths/Rd',  m.dpr,         grade('dpr', m.dpr)),
    statTile('Assists/Rd', m.apr,         grade('apr', m.apr)),
    statTile('Dmg +/- Rd', dmgVal,        grade('dmg', m.dmgDelta)),
  );
  // HOW THE TEAM PLAYED: each teammate by agent, with their numbers, ordered
  // by combat score like the in-game scoreboard, the player's own row marked
  // "You" rather than removed, so the row they are looking for is where they
  // expect it.
  //
  // NEVER ANOTHER PLAYER'S NAME OR TAG (8.4.1). This list showed every
  // teammate's full Riot ID, and Valorant lets a player hide theirs from
  // anyone outside their party; Riot's policy is that a product shows no
  // player's identity to others without their opt in. The server sends none
  // since, and a name an older server still sends is never read here.
  let teamEl = null;
  if (Array.isArray(m.team) && m.team.length) {
    const team = document.createElement('div');
    team.className = 'team-list';
    const head = document.createElement('div');
    head.className = 'team-head';
    head.textContent = 'Your team';
    team.append(head);
    for (const p of m.team) {
      const row = document.createElement('div');
      row.className = 'team-row' + (p.me ? ' me' : '');
      const agent = document.createElement('span');
      agent.className = 'team-agent';
      agent.textContent = p.agent || 'Unknown agent';
      const you = document.createElement('span');
      you.className = 'team-you';
      you.textContent = p.me ? 'You' : '';
      const line = document.createElement('span');
      line.className = 'team-line';
      line.textContent = `${p.kills}/${p.deaths}/${p.assists}${p.acs != null ? '  ACS ' + p.acs : ''}`;
      row.append(agent, you, line);
      team.append(row);
    }
    teamEl = team;
  }

  detail.append(tiles);
  if (teamEl) detail.append(teamEl);
  row.append(top, dropDown(detail));
  expandable(row);
  return row;
}

function timeAgo(ts) {
  if (!ts) return '';
  const m = Math.max(0, Math.round((Date.now() - ts) / 60000));
  return m < 1 ? 'just now' : m === 1 ? '1 minute ago' : m < 60 ? `${m} minutes ago` : `${Math.round(m / 60)}h ago`;
}

/** The list, and Maps and Top agents counted from it. Null is a list that could not be read (landList). */
function renderMatches(res) {
  matchListEl.innerHTML = '';
  const matches = (res && res.matches) || [];
  lastFetchedAt = res ? res.fetchedAt || lastFetchedAt : 0;   // a list that could not be read was never updated
  updatedEl.textContent = lastFetchedAt ? `Last updated ${timeAgo(lastFetchedAt)}` : '';

  renderMaps(matches);
  // Top agents counts this list when Riot's profile sent none.
  agentFeed.matches = matches;
  if (!agentFeed.top.length) renderAgents();
  if (!matches.length) {
    matchEmptyEl.hidden = false;
    const noRiot = !!(res && res.error === 'no-riot-id');
    matchEmptyEl.textContent = !res ? 'Could not load matches. Click the mode again to retry.'
      : noRiot ? 'Connect your Riot ID in Settings to see your recent matches here.'
        : 'No recent matches found yet. Matches appear a few minutes after they end.';
    // The queue switch and Refresh wait for a Riot ID too (8.7): with none,
    // nothing they do can answer.
    matchTools(!noRiot);
    return;
  }
  matchTools(true);
  matchEmptyEl.hidden = true;
  // A row already on screen is settled (8.7): it does not rise again on a
  // Refresh or a dashboard repaint, as a graded match's row does not.
  const had = new Set(knownMatches.keys());
  for (const m of matches) if (m.id) knownMatches.set(m.id, m);
  annotateSessionMvps();
  matches.forEach((m, i) => {
    const r = matchRow(m);
    if (m.id && had.has(m.id)) r.classList.add('settled');
    else r.style.animationDelay = Math.min(i, 8) * 40 + 'ms';   // rows rise once, 40ms apart, eight at most
    matchListEl.append(r);
  });
}

/** The queue capsule and Refresh, shown only where a Riot ID can answer them. */
function matchTools(on) {
  const seg = document.getElementById('modeseg');
  if (seg) seg.hidden = !on;
  refreshBtn.hidden = !on;
  updatedEl.hidden = !on;
}

// Manual refresh, rate limited to once per 3 minutes (mirrored on the server),
// and one at a time: a press while one is out asks main nothing.
//
// EVERY ANSWER STARTS THE COUNTDOWN, a failed one included. Main answers its
// own network or upstream error with the rows it had (getMatches), and
// safeHandle a throw as { ok: false, error }. Main starts its three minutes
// only on an answer that carries a list, a partial one and the server's stale
// rows after an upstream error included, and the server only when it builds a
// list, a partial one included; an error with no list counts nowhere. So the
// countdown is what keeps a Refresh a second off a failing HenrikDev. It is
// the queue's and the account's the Refresh was pressed for (blockedUntil):
// the other queue's Refresh is free, and pressing a queue frees none. A queue
// pressed is no Refresh: it asks the server only past main's two minute cache
// of a list it has, and while its list fails every press does, short of the
// server's own limit on Riot lookups (accounts.md, "Rate limits": 120 in ten
// minutes an account, 40 a free one). Only a call that rejects, main never
// answering, frees the button at once.
//
// Its answer is numbered as it lands, not as it was pressed: nothing asked
// meanwhile, from main's cache, is newer than a list read past it. And it
// paints as every list does (landList): one that failed keeps what is there.
refreshBtn.addEventListener('click', async () => {
  if (refreshing) return;
  refreshing = true;
  refreshBtn.disabled = true;
  refreshBtn.textContent = 'Refreshing';
  const read = newRead(matchMode);
  try {
    const res = await window.occlara.refreshMatches(read.mode);
    if (read.load === loadSeq) blockedUntil[read.mode] = Date.now() + ((res && res.refreshBlockedFor) || 3 * 60 * 1000);
    read.n = ++readSeq;
    if (!(res && res.mode && res.mode !== read.mode)) landList(read, res, true);
  } catch {} finally { refreshing = false; }
  // RR moved? The rank history is read again FORCED, because main keeps it
  // five minutes: a Refresh just after Riot published a game showed the game
  // before it on the tile as "RR from your last rated game", beside a match
  // list that already had the new one. Started before the dashboard, so the
  // tile it repaints reads this one.
  rrPoints(true);
  refreshDashboardForMode(matchMode, true);   // agents + overview stay fresh too
  // Not forced again: rrPoints(true) above is the read, and the graph shares it.
  if (rankOpen) renderRankGraph(rankNotesEl);
  tickRefresh();
});

function tickRefresh() {
  const left = (blockedUntil[matchMode] || 0) - Date.now();
  if (refreshing) {
    // Held until the refresh answers; the countdown starts from its answer.
    refreshBtn.disabled = true;
    refreshBtn.textContent = 'Refreshing';
  } else if (left > 0) {
    refreshBtn.disabled = true;
    refreshBtn.textContent = `Refresh in ${Math.ceil(left / 1000)}s`;
  } else {
    refreshBtn.disabled = false;
    refreshBtn.textContent = 'Refresh';
  }
  if (lastFetchedAt) updatedEl.textContent = `Last updated ${timeAgo(lastFetchedAt)}`;
}
setInterval(tickRefresh, 1000);

// ── Coaching sessions ─────────────────────────────────────────────────────────
/** "Today, 9:25 PM", "Yesterday, 9:25 PM" or "Nov 22, 9:25 PM": when a match was played, as every page says it (9.1, shared/display.js matchWhen). */
const dayWhen = (ts) => (window.OcclaraDisplay ? window.OcclaraDisplay.matchWhen(ts) : '');

/** The grade counts up from 0 as the review's does, in CSS alone (stats.css
 *  .grade-chip.counting, @property --n): the real number is the text from the
 *  start, and the count is drawn over it, so nothing here does arithmetic. */
function revealScore(el, target, delay) {
  // Less motion: the number, at once (the count drew a 0 through its delay).
  if (typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  el.style.setProperty('--to', String(target));
  el.style.animationDelay = delay + 'ms';
  el.classList.add('counting');
}

/**
 * One graded match from the library. The number is the review's grade; opening
 * the row shows what it was built on, and the button opens the whole review.
 *
 * `settled` is a row that was already on screen with the same grade and is
 * being repainted because another review was saved. It skips the count up and
 * the entrance, so only the match that is new or changed draws the eye.
 */
function sessionRow(s, i, settled) {
  const row = document.createElement('div');
  row.className = 'row expandable session' + (settled ? ' settled' : '');
  row.dataset.id = s.id || '';
  if (!settled) row.style.animationDelay = Math.min(i, 8) * 40 + 'ms';   // rows rise once, 40ms apart, eight at most
  const top = document.createElement('div');
  top.className = 'top';
  const chev = document.createElement('span');
  chev.className = 'chev';
  chev.innerHTML = '<svg viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M9 5l7 7-7 7"/></svg>';
  // THE SAME ROW AS MATCHES' (9.1, the owner's item 11): the agent on the
  // map, the day, the result and the score in its tone, the grade. It read
  // "Nov 28 7:00 AM · Abyss · Jett · Victory 13-11", the date first and the
  // result grey among the rest, where the Matches tab beside it says
  // "Jett on Abyss", "Today, 7:00 AM" and "Victory 13 : 11" in its tone.
  const place = document.createElement('span');
  place.className = 'place';
  place.textContent = s.title && s.map ? `${s.title} on ${s.map}` : (s.title || s.map || dayWhen(s.at));
  const sub = document.createElement('span');
  sub.className = 'sub';
  sub.textContent = s.title || s.map ? dayWhen(s.at) : '';
  const spacer = document.createElement('span');
  spacer.className = 'spacer';
  // Result in the collapsed row: whether the match was a win is the first
  // thing anyone wants next to its grade, and it should not need a click.
  const outcome = /^(?:vict|win)/i.test(s.result || '') ? 'win' : /^(?:defeat|loss)/i.test(s.result || '') ? 'loss' : '';
  const resText = [s.result, s.score ? String(s.score).replace(/\s*[-:]\s*/, ' : ') : null].filter(Boolean).join(' ');
  const res = document.createElement('span');
  res.className = 'res session-res' + (outcome ? ' ' + outcome : '');
  res.textContent = resText;
  res.hidden = !resText;
  const mvpSlot = document.createElement('span');
  mvpSlot.hidden = true;   // fills in when a known match links to this one
  sessionMvpSlots.push({ s, slot: mvpSlot });
  // Coloured by the grade's SCORE, as everywhere else (GradeView.gradeTone).
  // This chip used the tracker rating's bands at 85, 70 and 55, so an 82 was
  // white here and green in the review, the library and the panel.
  const tone = gradeTone(s.grade);
  const target = (s.grade && s.grade.score) || 0;
  const score = document.createElement('span');
  score.className = 'grade-chip';
  score.title = s.grade && s.grade.provisional ? 'Grade, provisional' : 'Grade';
  score.textContent = String(target);
  if (tone) score.classList.add(tone);
  if (!settled) revealScore(score, target, Math.min(i, 8) * 40);
  top.append(chev, place, sub, spacer, res, mvpSlot, score);

  const detail = document.createElement('div');
  detail.className = 'detail';
  if (s.topMistake) {
    const wl = document.createElement('div'); wl.className = 'd-label w'; wl.textContent = 'Top repeated mistake';
    const wp = document.createElement('p');   wp.textContent = s.topMistake;
    detail.append(wl, wp);
  }
  const note = document.createElement('p');
  note.className = 'd-note';
  note.textContent = s.verified ? "Checked against Riot's record of the match." : 'Graded from what the screen showed.';
  detail.append(note);
  const actions = document.createElement('div');
  actions.className = 'd-actions';
  const open = document.createElement('button');
  open.className = 'btn sm ask-btn no-drag';
  // "Open review", the Matches row menu's words.
  open.textContent = 'Open review';
  open.addEventListener('click', (e) => { e.stopPropagation(); window.occlara.openReview(s.id); });
  const ask = document.createElement('button');
  ask.className = 'btn sm ask-btn no-drag';
  ask.textContent = 'Ask Coach about this';
  ask.addEventListener('click', (e) => { e.stopPropagation(); window.occlara.askAboutSession({ reviewId: s.id }); });
  actions.append(open, ask);
  detail.append(actions);
  row.append(top, dropDown(detail));
  expandable(row);
  return row;
}

// The rank history points, cached per window as the read itself, so whoever
// asks while it is out shares it and an older read landing late never
// replaces a newer one. Refresh starts a forced one, past main's own five
// minute cache, and the rank tile repainted after it reads that.
//
// SHARED FOR A MOMENT, NOT FOR THE PAGE'S LIFE. The page is kept between
// visits, and main drops its own cache when a recording stops so the match
// just played shows at once; a read held here for good left it out of the
// rank graph until a Refresh. So a read is shared for RR_SHARE_MS, which
// covers one paint's tile and match rows, and main is asked again after.
const RR_SHARE_MS = 30 * 1000;
let rrPointsCache = null;
let rrPointsAt = 0;
function rrPoints(force) {
  const now = performance.now();
  if (rrPointsCache && !force && now - rrPointsAt < RR_SHARE_MS) return rrPointsCache;
  rrPointsAt = now;
  rrPointsCache = (async () => {
    try {
      const r = await window.occlara.rankHistory(!!force);
      return (r && !r.error && Array.isArray(r.points)) ? r.points : [];
    } catch { return []; }
  })();
  return rrPointsCache;
}

const GRADED_NONE = sessionEmptyEl.textContent;   // the page's own words for a library with none

// The grade each row on screen is showing, by review id, so a repaint can tell
// a new or changed grade (counts up, slides in) from one already there.
const shownGrades = new Map();

/**
 * Every graded review in the library, newest first; the empty state only
 * appears with none at all, and null is a read that failed, which says so
 * (landGraded). A review is saved the moment its match ends, so
 * there is no "grading" placeholder any more: the row is the review, and it
 * repaints when Riot's record improves it (onReviews below).
 */
function renderSessions(d) {
  // A row someone has opened stays open through a repaint, rather than folding
  // shut under the cursor because a different match was saved.
  const open = new Set([...sessionListEl.querySelectorAll('.row.session.open')].map((r) => r.dataset.id));
  sessionListEl.innerHTML = '';
  sessionMvpSlots.length = 0;   // rows are being rebuilt, drop stale slots
  const sessions = (d && d.sessions) || [];
  const before = new Map(shownGrades);
  shownGrades.clear();
  if (!sessions.length) {
    sessionEmptyEl.textContent = d ? GRADED_NONE : 'Your graded matches could not be read.';
    sessionEmptyEl.hidden = false;
    return;
  }
  sessionEmptyEl.hidden = true;
  sessions.forEach((s, i) => {
    const score = s.grade ? s.grade.score : null;
    const row = sessionRow(s, i, before.has(s.id) && before.get(s.id) === score);
    if (open.has(s.id)) row.classList.add('open');
    shownGrades.set(s.id, score);
    sessionListEl.append(row);
  });
  annotateSessionMvps();   // matches may have loaded first
}

// ── Top Agents ────────────────────────────────────────────────────────────────
const agentTilesEl = document.getElementById('agent-tiles');
const agentEmptyEl = document.getElementById('agent-empty');

// Each agent's icon ships with the app (assets/valorant/agents, npm run
// sync:agenticons), as on every other page, so the tiles draw at once and
// offline. Until after 9.2.2 they waited on valorant-api.com's whole agents
// list, the one third party call of any page, and were all letters without it.
// A name the game data does not know, or a file that fails to load, is a
// lettered badge.
const agentArt = (name) => (typeof window.occlara.agentArt === 'function' ? window.occlara.agentArt(name) : null);

function agentLetterBadge(name) {
  const s = document.createElement('span');
  s.className = 'agent-icon letter';
  s.textContent = (name || '?').slice(0, 1).toUpperCase();
  return s;
}

// What Top agents is drawn from, kept so the match list landing after the
// dashboard (or the other way round) draws it again from the newest of both.
const agentFeed = { top: [], matches: [], sessions: [], riot: true };

/**
 * Top agents, never saying "play a few matches" over matches that are there.
 * Riot's profile first; with none from it, the match list on this page counted
 * by agent (stats-profile.js agents); with neither, a line that agrees with
 * what the page does show: graded matches named, a Riot ID asked for.
 */
function agentsEmptyLine() {
  // The numbers, or the list they would be counted from, could not be read.
  if (shown.numbers === UNREAD || shown.list === UNREAD) return 'Your agent numbers could not be read.';
  const graded = (agentFeed.sessions || []).some((s) => s && typeof s.title === 'string' && s.title.trim());
  if (!agentFeed.riot) return 'Connect your Riot ID in Settings to see your agent numbers here.';
  if (graded) return 'Your agent numbers come from Riot\'s record, which has none for this queue yet.';
  return 'Play a few matches to see your most played agents here.';
}

function renderAgents(d) {
  if (d && typeof d === 'object') {
    if ('topAgents' in d) agentFeed.top = Array.isArray(d.topAgents) ? d.topAgents : [];
    if (hasList(d.matches)) agentFeed.matches = d.matches.matches;   // never a list that could not be read, over one that was
    if (Array.isArray(d.sessions)) agentFeed.sessions = d.sessions;
    if (typeof d.riotConnected === 'boolean') agentFeed.riot = d.riotConnected;
  }
  const list = agentFeed.top.length ? agentFeed.top
    : (StatsProfile ? StatsProfile.agents(agentFeed.matches) : []);
  return drawAgents(list);
}

function drawAgents(list) {
  agentTilesEl.innerHTML = '';
  agentEmptyEl.textContent = agentsEmptyLine();
  agentEmptyEl.hidden = list.length > 0;
  if (!list.length) return;
  list.forEach((a, i) => {
    const tile = document.createElement('div');
    tile.className = 'agent-tile';
    const url = agentArt(a.name);
    let icon;
    if (url) {
      icon = document.createElement('img');
      icon.className = 'agent-icon';
      icon.src = url;
      icon.alt = a.name;
      icon.onerror = () => icon.replaceWith(agentLetterBadge(a.name));
    } else {
      icon = agentLetterBadge(a.name);
    }
    const info = document.createElement('div');
    info.className = 'agent-info';
    const nm = document.createElement('div');
    nm.className = 'agent-name';
    nm.textContent = a.name || 'Unknown';
    const chips = document.createElement('div');
    chips.className = 'agent-chips';
    // How often the agent was played, in the row's numbers, said once.
    const count = document.createElement('span');
    count.className = 'agent-chip played';
    count.textContent = `${a.matches} ${a.matches === 1 ? 'match' : 'matches'} · ${a.pct}%`;
    count.title = `${a.pct}% of your recent games`;
    chips.append(count);
    const wr = document.createElement('span');
    wr.className = `agent-chip ${a.winRate >= 55 ? 'good' : a.winRate <= 45 ? 'bad' : 'mid'}`;
    wr.textContent = `${a.winRate}% WR`;
    const kd = document.createElement('span');
    kd.className = `agent-chip ${a.kd >= 1.1 ? 'good' : a.kd < 0.9 ? 'bad' : 'mid'}`;
    kd.textContent = `${a.kd} KD`;
    const acs = document.createElement('span');
    acs.className = `agent-chip ${a.acs >= 220 ? 'good' : a.acs < 150 ? 'bad' : 'mid'}`;
    acs.textContent = `${a.acs} ACS`;
    // Counted from the match list, a number no match carried is left out.
    chips.append(wr);
    if (a.kd != null) chips.append(kd);
    if (a.acs != null) chips.append(acs);
    info.append(nm, chips);
    tile.append(icon, info);
    tile.style.animationDelay = Math.min(i, 8) * 40 + 'ms';
    agentTilesEl.append(tile);
  });
}

// ── Your numbers, Maps, Acts ──────────────────────────────────────────────────
// What the profile and the match list already carry and the page did not show
// (shared/stats-profile.js reads it safely). The combat score is the lead,
// K/D and damage beside it, the per round numbers a ruled list, the shot split
// one bar in the ink's three strengths, never a colour per part. Maps are
// counted from the match list of this queue, acts come from Riot's record.
// The player's own numbers only; a section with nothing in it is hidden.
const StatsProfile = window.StatsProfile || null;
const queueWord = () => (matchMode === 'unrated' ? 'unrated and swiftplay' : 'competitive');
const fmtNum = (v, digits) => (v == null ? '·' : (digits ? Number(v).toFixed(digits) : String(Math.round(v))));

/*
 * MOTION (8.9.2, shared/motion.js), once per visit of the page and only once
 * it is on screen, keyed on the host that stays, so a refresh of the numbers
 * (a mode switch, a Refresh) paints them as they are. Nothing under reduced
 * motion. fn returns what takes the classes off again once played.
 */
const M = window.Motion || null;
function entrance(host, key, fn) {
  if (!M || !host || !M.once(host, key) || M.reduced()) return;
  M.whenShown(() => {
    if (M.reduced()) return;
    const undo = fn();
    if (typeof undo === 'function') setTimeout(undo, 800 + 120);
  });
}

function leadItem(label, value, lead) {
  const el = document.createElement('div');
  el.className = 'nl-item' + (lead ? ' lead' : '');
  const v = document.createElement('span');
  v.className = 'nl-val' + (value === '·' ? ' none' : '');
  v.textContent = value;
  const l = document.createElement('span');
  l.className = 'nl-label';
  l.textContent = label;
  el.append(v, l);
  return el;
}

function ruledRow(label, value) {
  const row = document.createElement('div');
  row.className = 'nr-row';
  const l = document.createElement('span');
  l.className = 'nr-label';
  l.textContent = label;
  const v = document.createElement('span');
  v.className = 'nr-val' + (value === '·' ? ' none' : '');
  v.textContent = value;
  row.append(l, v);
  return row;
}

function renderNumbers(d) {
  const sec = document.getElementById('sec-numbers');
  if (!sec) return;
  const n = StatsProfile ? StatsProfile.numbers(d && d.profile) : null;
  sec.hidden = !n;
  if (!n) return;
  document.getElementById('numbers-span').textContent =
    `Averages over your last ${n.matches} ${queueWord()} ${n.matches === 1 ? 'match' : 'matches'}`;
  const lead = document.getElementById('numbers-lead');
  lead.replaceChildren(
    leadItem('Combat score a round', fmtNum(n.acs), true),
    leadItem('K/D', fmtNum(n.kd, 2)),
    leadItem('Damage a round', fmtNum(n.adr)),
  );
  // The three results count up once per visit, each ending on the text it was
  // painted with (fmtNum's digits), tabular so the width holds still.
  entrance(lead, 'count', () => {
    const vals = [[n.acs, 0], [n.kd, 2], [n.adr, 0]];
    const counted = [];
    [...lead.querySelectorAll('.nl-val')].forEach((v, i) => {
      const [x, digits] = vals[i] || [];
      if (x == null || !Number.isFinite(Number(x))) return;
      if (!digits) {
        // A whole number: counted in CSS over its real text (stats.css .m-counting).
        v.style.setProperty('--to', fmtNum(x));
        v.classList.add('m-counting');
        counted.push(v);
      } else {
        M.countUp(v, Number(x), { format: (k) => fmtNum(k, digits) });
      }
    });
    return () => counted.forEach((v) => v.classList.remove('m-counting'));
  });
  const list = document.getElementById('numbers-list');
  list.replaceChildren(
    ruledRow('Kills a round', fmtNum(n.kpr, 2)),
    ruledRow('Deaths a round', fmtNum(n.dpr, 2)),
    ruledRow('Assists a round', fmtNum(n.apr, 2)),
  );
  const shots = document.getElementById('numbers-shots');
  shots.replaceChildren();
  shots.hidden = !n.shots;
  if (!n.shots) return;
  const head = document.createElement('div');
  head.className = 'shots-head';
  head.textContent = 'Where your shots land';
  const bar = document.createElement('div');
  bar.className = 'shots-bar';
  bar.setAttribute('role', 'img');
  bar.setAttribute('aria-label', `Head ${n.shots.head}%, body ${n.shots.body}%, legs ${n.shots.legs}%`);
  const key = document.createElement('div');
  key.className = 'shots-key';
  for (const [part, label] of [['head', 'Head'], ['body', 'Body'], ['legs', 'Legs']]) {
    const v = n.shots[part];
    if (v > 0) {
      const seg = document.createElement('span');
      seg.className = `shots-seg sh-${part}`;
      seg.style.width = v + '%';
      bar.append(seg);
    }
    const k = document.createElement('span');
    k.className = `shots-k sh-${part}`;
    const sw = document.createElement('span');
    sw.className = 'sw';
    const t = document.createElement('span');
    t.textContent = `${label} ${v}%`;
    k.append(sw, t);
    key.append(k);
  }
  shots.append(head, bar, key);
  // The split fills from the left once per visit (stats.css .sh-fill).
  entrance(shots, 'fill', () => {
    const b = shots.querySelector('.shots-bar');
    if (!b) return null;
    b.classList.add('sh-fill');
    return () => b.classList.remove('sh-fill');
  });
}

/** One row of a ledger: cells in the order of the head, the first one a name,
 *  `words` the indexes of cells that are words (a rank), not numbers. */
function ledgerRow(cells, head, words) {
  const row = document.createElement('div');
  row.className = 'lg-row' + (head ? ' lg-head' : '');
  row.setAttribute('role', 'row');
  cells.forEach((c, i) => {
    const cell = document.createElement('span');
    cell.className = 'lg-cell' + (i === 0 ? ' name' : '') + (words && words.includes(i) ? ' word' : '') + (c === '·' ? ' none' : '');
    cell.setAttribute('role', head ? 'columnheader' : 'cell');
    cell.textContent = c;
    row.append(cell);
  });
  return row;
}

function renderMaps(matches) {
  const sec = document.getElementById('sec-maps');
  if (!sec) return;
  const list = Array.isArray(matches) ? matches : [];
  const rows = StatsProfile ? StatsProfile.byMap(list) : [];
  sec.hidden = !rows.length;
  if (!rows.length) return;
  const counted = rows.reduce((s, r) => s + r.played, 0);
  document.getElementById('maps-span').textContent =
    `From your last ${counted} ${queueWord()} ${counted === 1 ? 'match' : 'matches'}`;
  const table = document.getElementById('maps-table');
  table.replaceChildren(ledgerRow(['Map', 'Played', 'Won', 'K/D', 'ACS'], true));
  for (const r of rows) {
    table.append(ledgerRow([r.map, String(r.played), String(r.won), fmtNum(r.kd, 2), fmtNum(r.acs)]));
  }
  // The rows rise once per visit, --stagger apart, six at most (motion.css).
  if (M) M.stagger(table, 'rows');
}

function renderActs(d) {
  const sec = document.getElementById('sec-acts');
  if (!sec) return;
  const rows = StatsProfile ? StatsProfile.acts(d && d.profile && d.profile.acts) : [];
  sec.hidden = !rows.length;
  if (!rows.length) return;
  const table = document.getElementById('acts-table');
  table.replaceChildren(ledgerRow(['Act', 'Rank', 'Wins', 'Games', 'Win rate'], true, [1]));
  for (const a of rows) {
    table.append(ledgerRow([a.season, a.rank || '·', a.wins == null ? '·' : String(a.wins),
      a.games == null ? '·' : String(a.games), a.winRate == null ? '·' : a.winRate + '%'], false, [1]));
  }
  if (M) M.stagger(table, 'rows');
}

/** A dashboard's rank, numbers, agents and acts, for the queue on screen; its match list too only where it is still its own (withList). */
function paintNumbers(d, withList) {
  const a = document.activeElement;
  const onRetry = !!a && a.id === 'cards-retry';   // a push's read, landing under the keyboard
  shown.numbers = matchMode;
  renderCards(d);
  renderNumbers(d);
  renderAgents(withList ? d : { ...d, matches: null });
  renderActs(d);
  if (onRetry) focusNumbers();
}

/** The keyboard on what took Try again's place, not the body under a button that went away. */
function focusNumbers() {
  const to = cardsEl.querySelector('.card.clickable, #cards-retry');
  if (to) to.focus();
}

/*
 * THE NUMBERS COULD NOT BE READ, and nothing of this queue is there to keep:
 * one line in the rank's place and Try again. renderCards would say "Connect
 * your Riot ID" of an answer with no rank in it, to a player who has one. What
 * the queue or the account before left goes too: its numbers, its acts, its
 * agents and the rank's notes.
 */
function numbersUnread() {
  shown.numbers = UNREAD;
  shownRank = undefined;   // no tile for the journey to open under
  closeRankNotes(true);
  const box = document.createElement('div');
  box.className = 'card unread';
  const p = document.createElement('p');
  p.id = 'cards-none';
  p.textContent = 'Your rank and numbers could not be read. Try again in a moment.';
  const again = document.createElement('button');
  again.type = 'button';
  again.id = 'cards-retry';
  again.className = 'btn btn-ghost sm';
  again.textContent = 'Try again';
  again.addEventListener('click', tryAgain);
  box.append(p, again);
  cardsEl.replaceChildren(box);
  renderNumbers(null);
  renderActs(null);
  agentFeed.top = [];
  renderAgents();
}

/** Try again: the page read again for the queue on screen, and the keyboard on what it brought. */
async function tryAgain() {
  showCardSkeleton();
  await readPage();
  const a = document.activeElement;
  if (a && a !== document.body && document.documentElement.contains(a)) return;   // gone elsewhere meanwhile
  focusNumbers();
}

// The whole dashboard follows the mode toggle: overview numbers, agent tiles,
// and the match list all re-pull for the selected queue. The graded matches
// too, where no load has painted them.
async function refreshDashboardForMode(mode, force) {
  const read = newRead(mode);
  if (!force && shown.numbers === UNREAD) showCardSkeleton();   // asked again, it reads as loading
  let d = null;
  try { d = await window.occlara.getDashboard(mode, !!force); } catch { /* main never answered */ }
  landNumbers(read, d, force);
  if (shown.graded !== true && wasRead(d)) landGraded(read, d);
}

// A skeleton for the overview cards so a cold open (which waits on a live
// tracker fetch) reads as loading rather than frozen. Cleared by renderCards.
function showCardSkeleton() {
  shown.numbers = null;
  cardsEl.innerHTML = '';
  for (let i = 0; i < 6; i++) {
    const s = document.createElement('div');
    s.className = 'card skeleton';
    cardsEl.append(s);
  }
}

// ── Boot ──────────────────────────────────────────────────────────────────────
/**
 * Show the whole dashboard, or the "no stats for this game" panel instead.
 *
 * Every section below the header is Valorant shaped: a Valorant rank ladder,
 * agent tiles, and a competitive/unrated split that only Valorant has. Painting
 * them under another game is not a cosmetic mismatch, it is showing one game's
 * numbers while naming a different game.
 */
function showDashboard(on) {
  for (const id of ['sec-overview', 'sec-agents', 'sec-matches', 'sec-sessions']) {
    const el = document.getElementById(id);
    if (el) el.hidden = !on;
  }
  // Shown by their own renders, and only with something in them.
  if (!on) {
    for (const id of ['sec-numbers', 'sec-maps', 'sec-acts']) {
      const el = document.getElementById(id);
      if (el) el.hidden = true;
    }
  }
  const ns = document.getElementById('nostats');
  if (ns) ns.hidden = on;
}

/**
 * The whole page read for the queue on screen, each part landing by its own
 * rules: a load's, Try again's, and a push's over numbers that could not be
 * read.
 */
async function readPage() {
  const read = newRead(matchMode);
  let d = null;
  try {
    d = await window.occlara.getDashboard(read.mode);
  } catch (e) {
    console.error('[stats] load failed', e);
  }
  if (read.load !== loadSeq) return;   // a newer load owns the page

  // A game with no stats source says so and stops. It must never fall through
  // to the render calls below, which would paint the Valorant tracker's last
  // response under whatever game is now selected.
  if (d && d.statsSupported === false) {
    const label = d.gameLabel || 'This game';
    document.getElementById('nostats-title').textContent = label + ' stats';
    document.getElementById('nostats-body').textContent =
      'Occlara has no stats source for ' + label + ' yet, so there is nothing here to show. '
      + 'Rank and match history need a connection this app does not have yet. '
      + 'Switch to Valorant in Settings for the full dashboard.';
    showDashboard(false);
    return;
  }
  showDashboard(true);
  landNumbers(read, d);
  landList(read, d && d.matches);
  landGraded(read, d);
}

/** An account and game newly on the page: a cold open, a Riot ID or a game switch. Nothing read before it paints again. */
function load() {
  loadSeq++;
  kept = { list: {}, numbers: {} };
  blockedUntil = {};   // another account's, as main keeps its three minutes
  tickRefresh();
  shown.graded = null;
  showCardSkeleton();
  clearList();
  return readPage();
}

/*
 * A REVIEW SAVED WHILE THIS WINDOW IS OPEN lands in Graded matches without
 * reopening it. It used to wait on a 4 second poll that only ran while the
 * dashboard reported a grade in flight, and the dashboard never reports one
 * (grading is always null since reviews are saved when the match ends), so a
 * Stats window left open on a second monitor never showed the match just
 * played.
 *
 * Only that list is repainted. The tracker sections did not change, and a
 * skeleton over them on every save reads as the dashboard reloading for
 * nothing. A Valorant review is saved again every time Riot's record improves
 * it, so a burst of pushes is folded into one fetch; two fetches both paint,
 * the one that lands last the newest (landGraded).
 *
 * TOP AGENTS IS THE QUEUE'S. The read asks for the queue on screen, and a
 * queue clicked (or a Refresh pressed) while it is out has a read of its own:
 * painted whole, this one drew Competitive's agents under the Unrated capsule.
 * So its tiles are drawn only with that queue's numbers on screen and no newer
 * read of it painted (owns), and otherwise only its graded matches reach the
 * agents' empty line, which names them.
 */
let reviewsTimer = null;
async function refreshSessions() {
  const read = newRead(matchMode);
  try {
    const d = await window.occlara.getDashboard(read.mode);
    // A dashboard that failed comes back as { ok: false, error } from
    // safeHandle, with no sessions in it. renderSessions reads a missing list as
    // an empty library, so painting it would wipe the graded matches already on
    // screen and show "no graded matches" over a hiccup. Keep what is there.
    if (!wasRead(d) || !landGraded(read, d)) return;
    // Its empty line names graded matches.
    if (hasNumbers(d) && shown.numbers === read.mode && owns('numbers', read)) renderAgents(owns('list', read) ? d : { ...d, matches: null });
    else renderAgents({ sessions: d.sessions });
  } catch {}
}
if (window.occlara.onReviews) {
  window.occlara.onReviews(() => {
    clearTimeout(reviewsTimer);
    // Over numbers that could not be read, the push reads the whole page: a
    // page left unread brings itself back with the next review.
    reviewsTimer = setTimeout(() => { if (shown.numbers === UNREAD) readPage(); else refreshSessions(); }, 400);
  });
}

document.getElementById('weekly').addEventListener('click', () => window.occlara.openWeekly());
document.getElementById('ailog').addEventListener('click', () => window.occlara.openAiLog());
// A page of the main window has no window of its own to close.
document.getElementById('close').addEventListener('click', () => {
  if (!(window.occlaraEmbedded && window.occlaraEmbedded())) window.close();
});

// Follow a Riot ID switch made in Settings while this window is open: the
// tracker caches are already cleared in main, so wipe the local match/RR
// caches, snap back to Competitive, and reload every panel from the new
// account. Guarded so the frequent state pushes during coaching are no-ops.
//
// The ID it opens for is asked of main, as Home does (seedRiot). It was taken
// from the first push heard, and a page made on its first visit is pushed
// nothing until something changes: that push IS the switch, so the old
// account's load painted under the new one, and "Connect your Riot ID" stood
// over the ID just connected. A push heard before main answers loads the page
// once more, whatever it says, which costs a read and never shows the wrong
// account.
let lastSeenRiot = null;
async function seedRiot() {
  let s = null;
  try { s = await window.occlara.getState(); } catch { /* the first push heard loads the page instead */ }
  if (lastSeenRiot === null && s && typeof s.riotId === 'string') lastSeenRiot = s.riotId;
}
window.occlara.onState((s) => {
  if (!s || typeof s.riotId !== 'string' || s.riotId === lastSeenRiot) return;
  lastSeenRiot = s.riotId;
  knownMatches.clear();
  rrPointsCache = null;
  matchMode = 'competitive';
  for (const b of modeSeg.querySelectorAll('button')) b.classList.toggle('active', b.dataset.mode === 'competitive');
  load();
  if (rankOpen) renderRankGraph(rankNotesEl, { force: true });
});

// Follow a game switch made in Settings while this window is open. Main has
// already stopped any running session and cleared every tracker cache, so this
// only has to drop what the renderer itself is holding and reload.
//
// This is the bug the channel exists for: PUSH_STATE has always carried gameId,
// but the handler above only diffs riotId, so switching to League left a
// Valorant rank, a Valorant agent list and Valorant matches on screen.
window.occlara.onGame(() => {
  knownMatches.clear();
  rrPointsCache = null;
  matchMode = 'competitive';
  for (const b of modeSeg.querySelectorAll('button')) b.classList.toggle('active', b.dataset.mode === 'competitive');
  closeRankNotes(true);
  journeyWanted = false;   // the journey asked for was the last game's
  shownRank = undefined;
  load();
});

// What Home opened this page for: asked as it loads, and as it is about to
// be shown again or comes in (showJourney, above).
if (typeof window.occlara.onPage === 'function') {
  window.occlara.onPage((m) => { if (m && (m.phase === 'arm' || m.phase === 'enter')) askOpenedFor(); });
}
askOpenedFor();
seedRiot();   // asked before the load, so the load is for this ID or a later one
load();
console.log('[stats] ready');
