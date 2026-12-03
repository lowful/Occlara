'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// ── SANDBOX KIT START: written by npm run sync:duospreload, never by hand ──────
// The Duos page runs sandboxed (docs/claude/duos.md, "The page's sandbox"),
// and a sandboxed preload can require electron and nothing of ours. So what
// this bridge requires is here, from its own files: every channel the code
// names, with src/shared/channels.js's values; the words, src/shared/duos.js's;
// src/preload/still.js, src/preload/page-motion.js and src/shared/agent-icons.js
// as they are. test:duos holds this block to what the sync writes from them.
const C = Object.freeze({
  "ACCOUNT_CHANGED": "push:account",
  "ACCOUNT_SIGNIN": "account:signIn",
  "DUOS_ACCEPT": "duos:accept",
  "DUOS_CANCEL": "duos:cancel",
  "DUOS_CLIP": "duos:clip",
  "DUOS_CODE": "duos:code",
  "DUOS_DECLINE": "duos:decline",
  "DUOS_FLAG": "duos:flag",
  "DUOS_INVITE": "duos:invite",
  "DUOS_MATCH": "duos:match",
  "DUOS_PIN": "duos:pin",
  "DUOS_PLANS": "duos:plans",
  "DUOS_REMOVE": "duos:remove",
  "DUOS_STATE": "duos:state",
  "DUOS_UNPIN": "duos:unpin",
  "DUOS_UPLOAD": "duos:upload",
  "HISTORY_GET": "shell:historyGet",
  "HISTORY_GO": "shell:historyGo",
  "PAGE_READY": "page:ready",
  "PUSH_DUOS": "push:duos",
  "PUSH_HISTORY": "push:history",
  "PUSH_LIST": Object.freeze(["push:status","push:state","push:game","push:reviews","push:backfill","push:import","push:lolReview","push:valorantReview","push:reviewWork","push:shell","push:history","push:still","push:page","push:account","push:changelog","push:update","push:live","push:flagTick","push:deathExplain","push:clipPosters","push:menu","push:menuAct","push:shellFocus","push:toast","push:wrapped","push:recorder","push:frames","push:practice","push:trainer","push:social","push:duos","push:coaching"]),
  "PUSH_PAGE": "push:page",
  "PUSH_STILL": "push:still",
  "SHELL_FOCUS": "shell:focus",
  "SHELL_NAV": "shell:nav",
  "SOCIAL_BLOCK": "social:block",
  "STILL_GET": "app:stillGet",
});
const D = Object.freeze({
  "ASK_INVITE": "Ask a friend with Max to invite you, or paste the code they sent you below.",
  "DUO": {"PARTNERS_MAX":5,"INVITES_OPEN_MAX":10,"INVITE_DAYS":7,"CODE_LEN":10,"GUESSES_PER_DAY":10,"KEEP_DAYS":30,"REPORT_DAYS":3,"REPORT_GAME_HOURS":4,"PAIR_WINDOW_MIN":180,"CLIP_MAX_BYTES":83886080,"CLIPS_PER_MATCH":18,"UPLOAD_BYTES":2147483648,"QUOTA_DAYS":30,"DOWNLOAD_BYTES_DAY":1610612736,"DOWNLOAD_URLS_DAY":120,"DOWNLOAD_URL_SEC":10,"ISSUES_MAX":6,"PINS_PER_CLIP":20,"SHEET_MAX_BYTES":24576,"ROUNDS_MAX":50,"CACHE_BYTES":2147483648,"ENDED_DAYS":14,"MATCHES_MAX":60},
  "NAMES_NOTE": "A partner's clip is their own screen recording, shared by their choice, so it shows the game as it was on their screen, names in the kill feed and scoreboard included. Everything else here is numbers, agents and places.",
  "NEEDS_MAX": "Duos needs a Max plan on one side. You can start a duo with Max, and anyone can join one, with any plan or none.",
  "PIN_CHOICES": [{"key":"good-trade","word":"Good trade"},{"key":"should-trade","word":"Should have traded"},{"key":"too-far","word":"Too far from me"},{"key":"good-utility","word":"Good utility"},{"key":"wait-for-me","word":"Wait for me"},{"key":"nice-shot","word":"Nice shot"},{"key":"wrong-timing","word":"Wrong timing"},{"key":"my-mistake","word":"My mistake"}],
  "REACTION_CHOICES": [{"key":"nice","word":"Nice"},{"key":"wow","word":"Wow"},{"key":"agreed","word":"Agreed"},{"key":"oops","word":"Oops"}],
  "SAID": {"offline":"Occlara could not reach its server. Check your connection and try again.","signed-out":"Sign in to an Occlara account to use Duos.","no-username":"Pick a username on your Profile first. It is how your duo partner knows you.","failed":"Something went wrong on our side. Try again in a moment.","busy":"Too many requests in a short time. Wait a minute and try again.","loading":"Loading your duos"},
  "WHAT": "Play with a friend who uses Occlara. After each match you play together on one team, you both see where each of you died, what each of you was doing round by round, and each other's clips, side by side.",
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
 * Bridge for the Duos page (src/renderer/duos/, docs/claude/duos.md): a
 * friend's side of the matches played together. Main makes every request
 * with the account's own auth and answers finished words
 * (src/shared/duos.js), or null mid match or sealed, when the seal hides this
 * page anyway. A clip plays from occlara-clip:// only: the player's own from
 * its review's folder, the partner's from the duo cache once it is opened.
 * The art is the bundled files only (agent-icons.js).
 *
 * THIS PAGE RUNS SANDBOXED (9.2.3), the one page that does: it plays a
 * partner's clip, media another account chose, and Chromium's sandbox is
 * what keeps a bug in its demuxer or a decoder from running as the player.
 * So this file requires electron alone; what it used to require is the kit
 * above, which npm run sync:duospreload writes from the same files.
 */
function subscribe(channel, cb) {
  if (!C.PUSH_LIST.includes(channel)) return () => {};
  const h = (_e, payload) => cb(payload);
  ipcRenderer.on(channel, h);
  return () => ipcRenderer.removeListener(channel, h);
}

contextBridge.exposeInMainWorld('occlara', {
  ...pageMotion(ipcRenderer),
  state:     () => ipcRenderer.invoke(C.DUOS_STATE),
  invite:    (name) => ipcRenderer.invoke(C.DUOS_INVITE, String(name || '')),
  makeCode:  () => ipcRenderer.invoke(C.DUOS_CODE),
  acceptCode: (code) => ipcRenderer.invoke(C.DUOS_ACCEPT, { code: String(code || '') }),
  acceptFrom: (from) => ipcRenderer.invoke(C.DUOS_ACCEPT, { from: String(from || '') }),
  decline:   (from) => ipcRenderer.invoke(C.DUOS_DECLINE, String(from || '')),
  cancel:    (ref) => ipcRenderer.invoke(C.DUOS_CANCEL, String(ref || '')),
  remove:    (name) => ipcRenderer.invoke(C.DUOS_REMOVE, String(name || '')),
  flag:      (name, reason) => ipcRenderer.invoke(C.DUOS_FLAG, { name: String(name || ''), reason: String(reason || '') }),
  block:     (name) => ipcRenderer.invoke(C.SOCIAL_BLOCK, { name: String(name || ''), on: true }),
  setUpload: (on) => ipcRenderer.invoke(C.DUOS_UPLOAD, on === true),
  plans:     () => ipcRenderer.invoke(C.DUOS_PLANS),
  match:     (ref) => ipcRenderer.invoke(C.DUOS_MATCH, String(ref || '')),
  openClip:  (x) => ipcRenderer.invoke(C.DUOS_CLIP, { ref: String((x && x.ref) || ''), name: String((x && x.name) || ''), match: String((x && x.match) || ''), expiresAt: String((x && x.expiresAt) || '') }),
  pin:       (b) => ipcRenderer.invoke(C.DUOS_PIN, b && typeof b === 'object' ? { clip: String(b.clip || ''), at: Number.isInteger(b.at) ? b.at : -1,
    label: String(b.label || ''), reaction: b.reaction ? String(b.reaction) : null } : {}),
  unpin:     (ref) => ipcRenderer.invoke(C.DUOS_UNPIN, String(ref || '')),
  signIn:    () => ipcRenderer.invoke(C.ACCOUNT_SIGNIN),
  onDuos:    (cb) => subscribe(C.PUSH_DUOS, cb),
  onAccount: (cb) => subscribe(C.ACCOUNT_CHANGED, cb),
  go:        (page) => ipcRenderer.send(C.SHELL_NAV, page),
  agentArt:  (name) => agentIcons.iconOf('valorant', name),
  mapArt:    (name) => agentIcons.mapArtOf(name),
  // The fixed lists and the words the page says that need no state.
  words: {
    what: D.WHAT, needsMax: D.NEEDS_MAX, askInvite: D.ASK_INVITE, names: D.NAMES_NOTE, said: { ...D.SAID },
    pins: D.PIN_CHOICES.map((x) => ({ ...x })), reactions: D.REACTION_CHOICES.map((x) => ({ ...x })),
    keepDays: D.DUO.KEEP_DAYS, partnersMax: D.DUO.PARTNERS_MAX,
  },
});
