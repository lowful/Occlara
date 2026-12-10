'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// ── SANDBOX KIT START: written by npm run sync:coachingpreload, never by hand ──────
// The Coaching page runs sandboxed (docs/claude/coaching.md, "The page"),
// and a sandboxed preload can require electron and nothing of ours. So what
// this bridge requires is here, from its own files: every channel the code
// names, with src/shared/channels.js's values; the words, from
// src/shared/coaching.js; src/preload/still.js, src/preload/page-motion.js, src/shared/agent-icons.js
// as they are. test:surfaces holds this block to what the sync writes from them.
const C = Object.freeze({
  "ACCOUNT_CHANGED": "push:account",
  "ACCOUNT_SIGNIN": "account:signIn",
  "COACHING_ASSIGN": "coaching:assign",
  "COACHING_CATALOG": "coaching:catalog",
  "COACHING_CLIP": "coaching:clip",
  "COACHING_CODE": "coaching:code",
  "COACHING_FOCUS": "coaching:focus",
  "COACHING_LABEL": "coaching:label",
  "COACHING_LINK": "coaching:link",
  "COACHING_MATCH": "coaching:match",
  "COACHING_OPEN": "coaching:open",
  "COACHING_OWNCLIP": "coaching:ownclip",
  "COACHING_PIN": "coaching:pin",
  "COACHING_PLAYER": "coaching:player",
  "COACHING_PLAYERS": "coaching:players",
  "COACHING_REMOVE": "coaching:remove",
  "COACHING_SHARE": "coaching:share",
  "COACHING_STATE": "coaching:state",
  "COACHING_UNASSIGN": "coaching:unassign",
  "COACHING_UNLINK": "coaching:unlink",
  "COACHING_UNPIN": "coaching:unpin",
  "COACHING_WANT": "coaching:want",
  "HISTORY_GET": "shell:historyGet",
  "HISTORY_GO": "shell:historyGo",
  "PAGE_READY": "page:ready",
  "PUSH_COACHING": "push:coaching",
  "PUSH_HISTORY": "push:history",
  "PUSH_LIST": Object.freeze(["push:status","push:state","push:game","push:reviews","push:backfill","push:import","push:lolReview","push:valorantReview","push:reviewWork","push:shell","push:history","push:still","push:page","push:account","push:changelog","push:update","push:live","push:flagTick","push:deathExplain","push:clipPosters","push:menu","push:menuAct","push:shellFocus","push:toast","push:wrapped","push:recorder","push:frames","push:practice","push:trainer","push:social","push:duos","push:coaching"]),
  "PUSH_PAGE": "push:page",
  "PUSH_STILL": "push:still",
  "SHELL_FOCUS": "shell:focus",
  "SHELL_NAV": "shell:nav",
  "STILL_GET": "app:stillGet",
});
const K = Object.freeze({
  "CAT_LABELS": {"survival":"Survival","impact":"Impact","teamplay":"Teamplay","decisions":"Decisions"},
  "CLIP_WORDS": {"r":"Death","d":"Flagged death","h":"Highlight","stored":"Ready to watch","wanted":"Asked, waiting for the player's PC","notUp":"Not uploaded yet","watch":"Watch","want":"Ask for this clip"},
  "COACH": {"BONUS_GAMES":5,"SEATS":50,"CODE_LEN":10,"CODE_DAYS":30,"GUESSES_PER_DAY":10,"FOCUS_MAX":3,"FOCUS_CHARS":200,"PIN_CHARS":280,"PINS_PER_CLIP":20,"OPEN_ASSIGNMENTS_MAX":10,"NOTE_CHARS":200,"LABEL_CHARS":32,"BACKFILL":10,"SUMMARY_MAX_BYTES":32768,"CLIP_MAX_BYTES":83886080,"KEEP_DAYS":30,"UPLOAD_BYTES":2147483648,"QUOTA_DAYS":30,"DOWNLOAD_BYTES_DAY":2147483648,"DOWNLOAD_URL_SEC":10,"TIMES_MAX":3,"WINS_MAX":5,"RUNS_MAX":20,"SCORE_MAX":10000000,"ROUNDS_MAX":50,"PROGRESS_MATCHES":20,"DONE_DAYS":30,"CLIPS_FROM":[9,3,0]},
  "FOCUS_CHOICES": [{"key":"first-death","title":"First to die"},{"key":"lost-advantage","title":"Gave back the advantage"},{"key":"untraded","title":"Deaths nobody traded"},{"key":"low-health","title":"Fights taken on low health"},{"key":"early","title":"Dying in the first 30 seconds"},{"key":"same-spot","title":"Dying at the same spot"},{"key":"same-killer","title":"One enemy agent kept winning"},{"key":"low-headshots","title":"Shots landing below the head"},{"key":"ult-held","title":"Died holding your ultimate"},{"key":"one-v-one","title":"One against one, lost"},{"key":"postplant-lost","title":"Post plants that slipped"},{"key":"cause:dry-peek","title":"Dry peeks"},{"key":"cause:isolated","title":"Caught alone"},{"key":"cause:repeek","title":"Repeeks"},{"key":"cause:crossfire","title":"Walked into crossfires"},{"key":"cause:rotating","title":"Caught rotating"},{"key":"cause:overextend","title":"Overextended"},{"key":"cause:exposed","title":"Exposed on the spike"},{"key":"cause:no-escape","title":"Risky spots, no escape"},{"key":"cause:lost-duel","title":"Lost duels"}],
  "LINK_BONUS": "The first time you link a coach you get 5 games, once per account.",
  "NAMES_NOTE": "A clip is the player's own screen recording, so it shows the game as it was, names in the kill feed and scoreboard included. Everything else here is numbers, agents and places.",
  "SAID": {"offline":"Occlara could not reach its server. Check your connection and try again.","failed":"Something went wrong on our side. Try again in a moment.","busy":"Too many requests in a short time. Wait a minute and try again.","signed-out":"Sign in to your Occlara account to add a coach.","not-live":"Coaching is not open yet.","loading":"Loading coaching","no-coach":"You have no coach yet. Paste the code your coach sent you to link them.","unlinked":"You are no longer linked to your coach. What you shared with them was deleted."},
  "SHARE": {"matches":"Share my matches","matchesHint":"Your coach sees a summary of each Valorant match you play from now on: your grade, rounds, mistakes and numbers. Never your Riot ID or anyone's name.","backfill":"Share my last 10 matches","clips":"Share my clips","clipsHint":"Deaths you flag upload after the match by themselves. Any other clip only when your coach asks for it. Clips are deleted after 30 days.","off":"Turning a switch off deletes what it shared."},
});
const kit = (() => {
  const files = new Map();
  const made = new Map();
  // One of the files here, run once, with a require that answers only from
  // the files here, as a sandboxed preload's answers only electron's.
  const load = (file) => {
    if (made.has(file)) return made.get(file).exports;
    const one = files.get(file);
    const module = { exports: {} };
    made.set(file, module);
    one.run((spec) => {
      if (!Object.prototype.hasOwnProperty.call(one.deps, spec)) throw new Error(`module not found: ${spec}`);
      return load(one.deps[spec]);
    }, module, module.exports);
    return module.exports;
  };
  files.set("src/shared/channels.js", { deps: {}, run: (require, module) => { module.exports = C; } });
  files.set("src/shared/valorant-data.generated.json", { deps: {}, run: (require, module) => { module.exports = {"agents":{"Gekko":{},"Fade":{},"Breach":{},"Deadlock":{},"Tejo":{},"Raze":{},"Chamber":{},"KAY/O":{},"Skye":{},"Cypher":{},"Sova":{},"Miks":{},"Killjoy":{},"Harbor":{},"Vyse":{},"Viper":{},"Hush":{},"Phoenix":{},"Veto":{},"Astra":{},"Brimstone":{},"Iso":{},"Clove":{},"Neon":{},"Yoru":{},"Waylay":{},"Sage":{},"Reyna":{},"Omen":{},"Jett":{}},"maps":["Abyss","Ascent","Bind","Breeze","Corrode","Fracture","Haven","Icebox","Lotus","Pearl","Split","Summit","Sunset"]}; } });
  files.set("src/shared/lol-champions.js", { deps: {}, run: (require, module) => { module.exports = { champion: () => null }; } });
  // src/preload/still.js, as it is:
  files.set("src/preload/still.js", { deps: {"../shared/channels":"src/shared/channels.js"}, run: (require, module, exports) => {
'use strict';

const C = require('../shared/channels');

/**
 * STILL WHILE RECORDING (9.1, the owner's item 9: "When recording starts,
 * pause EVERY animation in the app ... and resume after"). One switch for
 * every surface: main says whether a match is being recorded (PUSH_STILL on
 * every change, STILL_GET once as the document loads), and this puts
 * `html.rec-still` on the surface's own document, or takes it off.
 *
 * What pauses on it:
 *   - every infinite CSS animation, by a rule under html.rec-still beside it
 *     (motion.css, theme.css and each page's own; test:still finds every
 *     infinite animation in the renderer and asks for its rule);
 *   - the ambient motion shared/motion.js drives (html.ambient-off, which it
 *     now also puts on for rec-still): the agent's drift, the stars' twinkle,
 *     the moon, and any canvas loop that asks Motion.ambientOn() before it
 *     draws a frame and Motion.onAmbient(cb) when to start again.
 * What does not: an entrance or a change of state, which plays once and ends
 * on its own frame, and the live rating's count on the Recording screen, which
 * moves only when a fact arrives.
 *
 * Handed the preload's own ipcRenderer, as page-motion.js is, so the boot
 * checks and the fake DOM's stand in reach it the same way. Nothing here
 * throws: a surface with no document, or a stand in with no invoke, is left
 * as it is.
 */
const CLASS = 'rec-still';

function stillSync(ipcRenderer) {
  if (typeof document === 'undefined' || !ipcRenderer) return null;
  let still = false;
  let pushed = false;
  const paint = () => {
    const root = document.documentElement;
    if (root && root.classList) root.classList.toggle(CLASS, still);
  };
  const set = (v) => { still = v === true; paint(); };
  try {
    if (typeof ipcRenderer.on === 'function') ipcRenderer.on(C.PUSH_STILL, (_e, m) => { pushed = true; set(!!(m && m.still === true)); });
  } catch { /* no pushes in a stand in */ }
  try {
    if (typeof ipcRenderer.invoke === 'function') {
      Promise.resolve(ipcRenderer.invoke(C.STILL_GET))
        // A push that came first is newer than this answer.
        .then((m) => { if (!pushed) set(!!(m && m.still === true)); })
        .catch(() => {});
    }
  } catch { /* none */ }
  // The class on the page's <html> once there is one: a preload runs before it is parsed.
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') window.addEventListener('DOMContentLoaded', paint);
  return { still: () => still };
}

module.exports = { stillSync, CLASS };
  } });
  // src/preload/page-motion.js, as it is:
  files.set("src/preload/page-motion.js", { deps: {"../shared/channels":"src/shared/channels.js","./still":"src/preload/still.js"}, run: (require, module, exports) => {
'use strict';

const C = require('../shared/channels');
const { stillSync } = require('./still');

/**
 * Moving between pages (8.2): the two calls every page of the main window
 * needs, in one place so the six page preloads cannot drift apart.
 * src/renderer/shared/embed.js uses them: it hears what main-window.js asks
 * of the page (arm, enter, leave) and says when its armed frame is painted.
 *
 * Handed the preload's own ipcRenderer rather than requiring electron itself,
 * so the boot checks and the fake DOM's stand in reach it the same way.
 *
 *   contextBridge.exposeInMainWorld('occlara', { ...pageMotion(ipcRenderer), ... })
 *
 * Since 9.1 every page also gets, from here and nowhere else:
 *   - THE HISTORY (the owner's item 7): `history` on its bridge (historyApi
 *     below), and its mouse's side buttons going back and forward
 *     (mouseHistory below);
 *   - STILL WHILE RECORDING (item 9): html.rec-still while a match is
 *     recorded (still.js).
 * And since 9.2.3 THE PANE KEY, F6 between the page and the bar (paneKey).
 */
function pageMotion(ipcRenderer) {
  mouseHistory(ipcRenderer);
  paneKey(ipcRenderer);
  stillSync(ipcRenderer);
  return {
    /** (msg) => {} on every PUSH_PAGE: { phase: 'arm' | 'enter' | 'leave', dir }. */
    onPage(cb) {
      const h = (_e, msg) => cb(msg);
      ipcRenderer.on(C.PUSH_PAGE, h);
      return () => ipcRenderer.removeListener(C.PUSH_PAGE, h);
    },
    /** This page, by its id, has painted itself armed. */
    pageReady(id) { ipcRenderer.send(C.PAGE_READY, String(id || '')); },
    history: historyApi(ipcRenderer),
  };
}

/**
 * THE HISTORY a page can use (9.1, index.js navHistory): every call answers
 * the state after it, { back, forward, backTo, forwardTo, backLabel,
 * forwardLabel, at, length } (backLabel is the page's name, "Matches").
 *   back({ fallback })  one step back; with nothing to go back to, the page
 *                       `fallback` names opens instead (the review's arrow
 *                       passes 'matches')
 *   forward()           one step forward
 *   state()             whether either way has a page left, and which
 *   onChange(cb)        cb(state) whenever that changes; returns the unsubscribe
 * Mid match nothing moves (the seal), and the answer says so.
 */
function historyApi(ipcRenderer) {
  return {
    back(opts) {
      const fallback = opts && typeof opts.fallback === 'string' ? opts.fallback : undefined;
      return ipcRenderer.invoke(C.HISTORY_GO, { dir: 'back', from: 'page', ...(fallback ? { fallback } : {}) });
    },
    forward() { return ipcRenderer.invoke(C.HISTORY_GO, { dir: 'forward', from: 'page' }); },
    state() { return ipcRenderer.invoke(C.HISTORY_GET); },
    onChange(cb) {
      if (typeof cb !== 'function') return () => {};
      const h = (_e, s) => cb(s);
      ipcRenderer.on(C.PUSH_HISTORY, h);
      return () => ipcRenderer.removeListener(C.PUSH_HISTORY, h);
    },
  };
}

/**
 * THE MOUSE'S SIDE BUTTONS in this document (9.1): button 3 is back, 4 is
 * forward, as a browser takes them. Their press is kept from the page (no
 * click, no selection) and their release asks main for the step. Windows
 * also sends the same press to the window as an app-command, which main
 * hears too and takes once (shell-nav.js createHistoryGate). Not while the
 * Trainer holds the pointer: its buttons are the game's then.
 */
function mouseHistory(ipcRenderer) {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function' || !ipcRenderer) return false;
  if (window.__occlaraMouseHistory) return true;
  window.__occlaraMouseHistory = true;
  const on = (e) => {
    if (!e || (e.button !== 3 && e.button !== 4)) return;
    if (typeof document !== 'undefined' && document.pointerLockElement) return;
    if (typeof e.preventDefault === 'function') e.preventDefault();
    if (e.type !== 'mouseup') return;
    try {
      Promise.resolve(ipcRenderer.invoke(C.HISTORY_GO, { dir: e.button === 3 ? 'back' : 'forward', from: 'mouse' })).catch(() => {});
    } catch { /* a stand in with no invoke */ }
  };
  window.addEventListener('mousedown', on, true);
  window.addEventListener('mouseup', on, true);
  return true;
}

/**
 * F6, THE PANE KEY (9.2.3), the Windows and browser key for the next pane, in
 * this document. A page has the keyboard after every show(), and Tab only
 * ever wraps inside its own view, so a keyboard player had no way back to the
 * bar's links, Start or the account menu. F6, or Shift+F6, asks main to hand
 * the keyboard over (SHELL_FOCUS): from a page to the bar, from the bar back
 * to the page on screen; main decides (main-window.js paneKey). Heard as the
 * key bubbles and only when nothing took it, so a control that takes every
 * key for itself keeps it (the flag key's Change listens at the window's
 * capture and stops it there). Never a repeat, never with Ctrl, Alt or the
 * Windows key, and not while the Trainer holds the pointer.
 */
function paneKey(ipcRenderer) {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function' || !ipcRenderer) return false;
  if (window.__occlaraPaneKey) return true;
  window.__occlaraPaneKey = true;
  window.addEventListener('keydown', (e) => {
    if (!e || e.key !== 'F6' || e.repeat || e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey) return;
    if (typeof document !== 'undefined' && document.pointerLockElement) return;
    if (typeof e.preventDefault === 'function') e.preventDefault();
    try { ipcRenderer.send(C.SHELL_FOCUS); } catch { /* a stand in with no send */ }
  });
  return true;
}

/**
 * THE SUB SWITCH (Orbit, 27 Nov 2026): a group's pages and their words
 * (shell-nav.js SUB), for shared/subnav.js at the head of each page of the
 * group. Matches' and Practice's pages expose it as `subnav`.
 */
function subnav(group) {
  const { SUB } = require('../shared/shell-nav');
  return (SUB[group] || []).map(([id, label]) => ({ id, label }));
}

module.exports = { pageMotion, subnav, historyApi, mouseHistory, paneKey };
  } });
  // src/shared/agent-icons.js, as it is:
  files.set("src/shared/agent-icons.js", { deps: {"./valorant-data.generated.json":"src/shared/valorant-data.generated.json","./lol-champions":"src/shared/lol-champions.js"}, run: (require, module, exports) => {
'use strict';

/**
 * WHERE A CHARACTER'S ICON IS, under assets/ (8.7.x, the Verdict's share
 * image). Pure, no Electron, no DOM and no file system: it names a path the
 * page loads as 'self', and a picture that fails to load is left out there.
 *
 *   Valorant  valorant/agents/<Key>.png   written by npm run sync:agenticons
 *   League    lol/champions/<Id>.png      written by npm run sync:lol
 *
 * Only a name the generated data knows gets a path, so a misread or a free
 * string never asks for a file, and a string with a '#' (a Riot ID) is never
 * looked up at all.
 */

const valorant = require('./valorant-data.generated.json');
const champions = require('./lol-champions');

/** An agent's file key: its name with every character but a letter or a digit dropped (KAY/O is KAYO). */
const iconKey = (name) => String(name || '').replace(/[^A-Za-z0-9]/g, '');

const AGENTS = new Map(Object.keys(valorant.agents || {}).map((n) => [iconKey(n).toLowerCase(), iconKey(n)]));

/**
 * The icon of the character the player used, relative to assets/, or null.
 * @param game 'valorant' or 'lol'
 * @param name the agent or the champion as the review names it
 */
function iconOf(game, name) {
  if (typeof name !== 'string' || !name.trim() || name.includes('#')) return null;
  if (game === 'valorant') {
    const key = AGENTS.get(iconKey(name).toLowerCase());
    return key ? `valorant/agents/${key}.png` : null;
  }
  if (game === 'lol') {
    const c = champions.champion(name);
    return c && typeof c.icon === 'string' && c.icon.startsWith('lol/champions/') ? c.icon : null;
  }
  return null;
}

const MAPS = new Map((valorant.maps || []).map((n) => [iconKey(n).toLowerCase(), iconKey(n)]));

/**
 * A Valorant map's splash, relative to assets/, or null (Progress v3: drawn
 * dimmed behind the last match, the review's header and the Recording
 * screen). Written by npm run sync:mapart; only a map the generated data
 * lists gets a path, so a misread never asks for a file.
 */
function mapArtOf(name) {
  if (typeof name !== 'string' || !name.trim() || name.includes('#')) return null;
  const key = MAPS.get(iconKey(name).toLowerCase());
  return key ? `valorant/maps/${key}.jpg` : null;
}

module.exports = { iconOf, iconKey, mapArtOf };
  } });
  return load;
})();
const agentIcons = kit("src/shared/agent-icons.js");
const { pageMotion } = kit("src/preload/page-motion.js");
// ── SANDBOX KIT END ──────────────────────────────────────────────────────────────

/**
 * Bridge for the Coaching page (src/renderer/coaching/, docs/claude/coaching.md):
 * a player's coach, the work they gave, the notes on their clips, and for a
 * coach their code, their players and each player's matches, progress, focus
 * and assignments. Main makes every request with the account's own auth and
 * answers finished words (src/shared/coaching.js views), or null mid match or
 * sealed, when the seal hides this page anyway. A clip plays from
 * occlara-clip:// only: the player's own from its review's folder, a player's
 * on their coach's PC from the coach cache once it is opened.
 *
 * THIS PAGE RUNS SANDBOXED, as the Duos page does (duos.md, "The page's
 * sandbox"): a coach watches a player's clip, media another account chose.
 * So this file requires electron alone; what it needs of ours is the kit
 * above, which npm run sync:coachingpreload writes from the same files.
 *
 * Every argument is rebuilt here field by field, so the page can hand main
 * nothing but strings, whole numbers and booleans of the shapes the channels
 * take (channels.js COACHING_*).
 */
function subscribe(channel, cb) {
  if (!C.PUSH_LIST.includes(channel)) return () => {};
  const h = (_e, payload) => cb(payload);
  ipcRenderer.on(channel, h);
  return () => ipcRenderer.removeListener(channel, h);
}

const s = (x) => (typeof x === 'string' ? x : x === null || x === undefined ? '' : String(x));
const obj = (x) => (x && typeof x === 'object' ? x : {});
const whole = (x) => (Number.isInteger(x) ? x : -1);
/** An assignment's target: only the one number its kind takes, a whole number. */
function targetOf(t) {
  const o = obj(t);
  for (const k of ['times', 'score', 'runs', 'wins']) if (Number.isInteger(o[k])) return { [k]: o[k] };
  return {};
}
const clipRef = (x) => ({ link: s(obj(x).link), rid: s(obj(x).rid), name: s(obj(x).name) });

contextBridge.exposeInMainWorld('occlara', {
  ...pageMotion(ipcRenderer),
  state:     () => ipcRenderer.invoke(C.COACHING_STATE),
  link:      (x) => ipcRenderer.invoke(C.COACHING_LINK, {
    code: s(obj(x).code),
    share: { matches: obj(obj(x).share).matches === true, clips: obj(obj(x).share).clips === true },
    backfill: obj(x).backfill === true,
  }),
  unlink:    () => ipcRenderer.invoke(C.COACHING_UNLINK),
  share:     (x) => ipcRenderer.invoke(C.COACHING_SHARE, { matches: obj(x).matches === true, clips: obj(x).clips === true }),
  open:      (ref) => ipcRenderer.invoke(C.COACHING_OPEN, s(ref)),
  ownClip:   (x) => ipcRenderer.invoke(C.COACHING_OWNCLIP, { rid: s(obj(x).rid), name: s(obj(x).name) }),
  makeCode:  () => ipcRenderer.invoke(C.COACHING_CODE),
  players:   () => ipcRenderer.invoke(C.COACHING_PLAYERS),
  player:    (link) => ipcRenderer.invoke(C.COACHING_PLAYER, { link: s(link) }),
  match:     (link, rid) => ipcRenderer.invoke(C.COACHING_MATCH, { link: s(link), rid: s(rid) }),
  clip:      (x) => ipcRenderer.invoke(C.COACHING_CLIP, clipRef(x)),
  want:      (x) => ipcRenderer.invoke(C.COACHING_WANT, clipRef(x)),
  pin:       (x) => ipcRenderer.invoke(C.COACHING_PIN, { ...clipRef(x), ms: whole(obj(x).ms), text: s(obj(x).text) }),
  unpin:     (ref) => ipcRenderer.invoke(C.COACHING_UNPIN, { ref: s(ref) }),
  focus:     (link, list) => ipcRenderer.invoke(C.COACHING_FOCUS, {
    link: s(link),
    focus: Array.from(Array.isArray(list) ? list : []).slice(0, K.COACH.FOCUS_MAX).map((f) => ({ text: s(obj(f).text), key: obj(f).key ? s(obj(f).key) : null })),
  }),
  assign:    (x) => ipcRenderer.invoke(C.COACHING_ASSIGN, {
    link: s(obj(x).link), kind: s(obj(x).kind), targetRef: s(obj(x).targetRef), target: targetOf(obj(x).target), note: s(obj(x).note),
  }),
  unassign:  (link, ref) => ipcRenderer.invoke(C.COACHING_UNASSIGN, { link: s(link), ref: s(ref) }),
  label:     (link, label) => ipcRenderer.invoke(C.COACHING_LABEL, { link: s(link), label: s(label) }),
  remove:    (link) => ipcRenderer.invoke(C.COACHING_REMOVE, { link: s(link) }),
  catalog:   () => ipcRenderer.invoke(C.COACHING_CATALOG),
  signIn:    () => ipcRenderer.invoke(C.ACCOUNT_SIGNIN),
  onCoaching: (cb) => subscribe(C.PUSH_COACHING, cb),
  onAccount: (cb) => subscribe(C.ACCOUNT_CHANGED, cb),
  go:        (page) => ipcRenderer.send(C.SHELL_NAV, page),
  agentArt:  (name) => agentIcons.iconOf('valorant', name),
  mapArt:    (name) => agentIcons.mapArtOf(name),
  // The words the page says that need no state, src/shared/coaching.js's.
  words: {
    said: { ...K.SAID }, linkBonus: K.LINK_BONUS, share: { ...K.SHARE }, names: K.NAMES_NOTE, clip: { ...K.CLIP_WORDS },
    cats: { ...K.CAT_LABELS }, focusChoices: K.FOCUS_CHOICES.map((x) => ({ ...x })),
    limits: {
      focus: K.COACH.FOCUS_MAX, focusChars: K.COACH.FOCUS_CHARS, pinChars: K.COACH.PIN_CHARS, noteChars: K.COACH.NOTE_CHARS,
      labelChars: K.COACH.LABEL_CHARS, timesMax: K.COACH.TIMES_MAX, winsMax: K.COACH.WINS_MAX, scoreMax: K.COACH.SCORE_MAX,
      backfill: K.COACH.BACKFILL, bonusGames: K.COACH.BONUS_GAMES, keepDays: K.COACH.KEEP_DAYS, openMax: K.COACH.OPEN_ASSIGNMENTS_MAX,
    },
  },
});
