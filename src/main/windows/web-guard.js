'use strict';

const path = require('path');
const { fileURLToPath } = require('url');

/**
 * NO PAGE OF OURS EVER BECOMES SOMEONE ELSE'S PAGE.
 *
 * Every window loads one of our own files with its preload, and several
 * preloads run with the sandbox off. A link or a form in text a page paints
 * from the server or the model would navigate the window itself, and the
 * remote page it loaded would get the preload's bridge with it: the content
 * security policy stops an injected script, not a navigation. So every
 * webContents the app makes (app 'web-contents-created', index.js) is held to
 * our own files: a navigation or a redirect to anything else is refused, and
 * no page opens a window at all. Every link out of the app goes through main
 * (shell.openExternal, with a URL main holds), never through a page.
 *
 * Plain Node but for what it is handed, so test:webguard runs it with stand ins.
 */

const RENDERER_ROOT = path.resolve(__dirname, '..', '..', 'renderer');

/** Whether `url` is one of our own pages: a file under src/renderer, nothing else. */
function isOwnPage(url, root = RENDERER_ROOT) {
  let u;
  try { u = new URL(String(url || '')); } catch { return false; }
  if (u.protocol !== 'file:') return false;
  let file;
  try { file = path.resolve(fileURLToPath(u)); } catch { return false; }
  const base = path.resolve(root);
  const rel = path.relative(base, file);
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * Hold one webContents to our own pages. `log` is told what was refused,
 * by its origin only (a URL can carry a query nobody should keep).
 */
function guard(contents, opts) {
  const o = opts || {};
  const root = o.root || RENDERER_ROOT;
  const log = typeof o.log === 'function' ? o.log : () => {};
  const originOf = (url) => { try { return new URL(String(url)).origin; } catch { return 'an unreadable url'; } };
  const refuse = (what) => (event, url) => {
    if (isOwnPage(url, root)) return;
    try { event.preventDefault(); } catch {}
    log(`[web-guard] ${what} to ${originOf(url)} refused`);
  };
  contents.on('will-navigate', refuse('a navigation'));
  contents.on('will-redirect', refuse('a redirect'));
  // A FRAME INSIDE A PAGE IS HELD TOO (9.2). will-navigate is the main frame's
  // alone, so an iframe (none of our pages has one) could go anywhere, an
  // external protocol included. Every subframe is held to our own files.
  contents.on('will-frame-navigate', (details) => {
    if (!details || details.isMainFrame) return;
    if (isOwnPage(details.url, root)) return;
    try { details.preventDefault(); } catch {}
    log(`[web-guard] a frame's navigation to ${originOf(details.url)} refused`);
  });
  contents.on('will-attach-webview', (event) => {
    try { event.preventDefault(); } catch {}
    log('[web-guard] a webview refused');
  });
  if (typeof contents.setWindowOpenHandler === 'function') {
    contents.setWindowOpenHandler(({ url }) => {
      log(`[web-guard] a window to ${originOf(url)} refused`);
      return { action: 'deny' };
    });
  }
  return contents;
}

/*
 * NO PAGE IS GRANTED WHAT IT DOES NOT USE (9.2). Electron's own answer to a
 * permission request with no handler is yes, to every kind and every page:
 * notifications, the location, MIDI, HID, serial and USB devices, reading
 * the clipboard, and 'openExternal', a page handing a URL of any protocol to
 * Windows to open. Our pages use four, so only those, only for our own files:
 *   media                       the recorder's capture of the screen (never the microphone)
 *   pointerLock                 the Trainer
 *   clipboard-sanitized-write   Copy buttons (Settings, Verdict, Wrapped)
 *   fullscreen                  a <video>'s own control
 * Everything else, and anything at all for a page that is not ours, is no
 * (test:webguard, check:pagepermissions in a real Electron).
 */
const ALLOWED_PERMISSIONS = new Set(['media', 'pointerLock', 'clipboard-sanitized-write', 'fullscreen']);

/** Whether a permission may be granted to the page at `url` (details as Electron gives them). */
function permissionAllowed(permission, url, details, root = RENDERER_ROOT) {
  if (!ALLOWED_PERMISSIONS.has(String(permission || ''))) return false;
  if (!isOwnPage(url, root)) return false;
  if (permission === 'media') {
    const d = details || {};
    const types = Array.isArray(d.mediaTypes) ? d.mediaTypes : (d.mediaType ? [d.mediaType] : []);
    // The screen, never the microphone: no page of ours records sound.
    if (types.includes('audio')) return false;
  }
  return true;
}

/** The URL a permission is asked for: the frame's own, else the page's. */
function askingUrl(contents, details) {
  const d = details || {};
  if (typeof d.requestingUrl === 'string' && d.requestingUrl) return d.requestingUrl;
  try { return contents && typeof contents.getURL === 'function' ? contents.getURL() : ''; } catch { return ''; }
}

/** Hold a session's permission requests and checks to permissionAllowed. */
function holdPermissions(ses, opts) {
  const o = opts || {};
  const root = o.root || RENDERER_ROOT;
  const log = typeof o.log === 'function' ? o.log : () => {};
  const originOf = (url) => { try { return new URL(String(url)).origin; } catch { return 'an unreadable url'; } };
  if (!ses) return ses;
  if (typeof ses.setPermissionRequestHandler === 'function') {
    ses.setPermissionRequestHandler((contents, permission, callback, details) => {
      const url = askingUrl(contents, details);
      const yes = permissionAllowed(permission, url, details, root);
      if (!yes) log(`[web-guard] the ${permission} permission refused to ${originOf(url)}`);
      try { callback(yes); } catch {}
    });
  }
  if (typeof ses.setPermissionCheckHandler === 'function') {
    ses.setPermissionCheckHandler((contents, permission, _origin, details) => permissionAllowed(permission, askingUrl(contents, details), details, root));
  }
  return ses;
}

/*
 * THE INSTALLED APP'S MENU IS ZOOM'S THREE KEYS, AND NOTHING ELSE (9.2.3,
 * ui-rules-ipc.md "Locks on the app itself"). Every window is frameless, and a
 * frameless window draws no menu, so all a menu gives it is its shortcuts. The
 * one Electron gives an app that sets none had Ctrl+W, which quit Occlara,
 * Ctrl+R, Ctrl+Shift+I, Ctrl+M and F11. Not no menu at all: up to 9.2.2 its
 * zoom keys zoomed the page with the focus, and Chromium saves a page's zoom
 * (userData Preferences, by the page's whole file URL) and applies it at every
 * later load, an update and a reinstall no different. With Ctrl+0 gone as
 * well, a player who ever zoomed a page, to read it or by a slip, had no way
 * back, and one who zooms to read could not any more.
 *
 * A template for Menu.buildFromTemplate (index.js), so this file stays plain
 * Node. A new one each time: Electron makes its own items of it.
 */
function zoomMenu() {
  return [{ label: 'View', submenu: [{ role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }] }];
}

/**
 * A DOCUMENT MAIN LAYS BY THE PIXEL IS ALWAYS AT ITS OWN SIZE (main-window.js):
 * the bar, 56 px over the pages main lays from TOP_H down, and the account
 * menu, whose rectangle is the bar's own pixels. Zoomed, the bar was cut off
 * under the page and the menu's rectangle was off. So as it commits, before it
 * paints, a zoom saved for it is put back, which also drops it from
 * Preferences, and with `keys` (the installed app, whose menu is zoom's keys
 * alone) no key held with Ctrl reaches the menu while it has the keyboard:
 * neither document uses one, and a key's own name is another on another
 * layout, so it is every one. Ctrl with Alt is AltGr, which types.
 * A page's zoom is the player's own.
 */
function holdOwnSize(contents, opts) {
  if (!contents || typeof contents.on !== 'function') return contents;
  contents.on('did-navigate', () => { try { contents.setZoomLevel(0); } catch { /* gone */ } });
  if (opts && opts.keys) {
    contents.on('before-input-event', (event, input) => {
      if (input && input.control === true && input.alt !== true) event.preventDefault();
    });
  }
  return contents;
}

module.exports = { guard, isOwnPage, permissionAllowed, holdPermissions, zoomMenu, holdOwnSize, ALLOWED_PERMISSIONS, RENDERER_ROOT };
