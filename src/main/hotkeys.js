'use strict';

const { globalShortcut } = require('electron');

/**
 * Global hotkeys. `actions` injects handlers. Registration failures (e.g. a key
 * already grabbed by another app) are logged, never thrown.
 */
const BINDINGS = {
  'CommandOrControl+Shift+P': 'pauseResume',
  'CommandOrControl+Shift+M': 'minimizePanel',
  'CommandOrControl+Shift+S': 'openSettings',
  // The last review. Mid match it is not even held (hold('match') below), and
  // its action does nothing then either, because the review of a match in
  // progress does not exist yet and a half one would be live coaching.
  'CommandOrControl+Shift+E': 'openReview',
  // The match library.
  'CommandOrControl+Shift+H': 'openHistory',
};

let bound = null;        // the actions register() was given, for taking the keys again
let taken = false;       // the five are registered with Windows now
const holds = new Set(); // why they are let go: 'trainer', 'match'
let quiet = null;        // () => true while no key may act (index.js: a match or the seal)

/*
 * NOTHING ACTS MID MATCH (docs/claude/screen-silence.md). Ctrl is crouch and
 * Shift is walk in Valorant by default, so crouch-walking back is
 * Ctrl+Shift+S, and that opened Settings and pulled the window over the game,
 * focused, mid round (an exclusive fullscreen game minimises). So the five
 * are let go while a match is played or the seal holds (hold('match'), from
 * index.js syncSeal), and the game gets the chord. And a press that lands in
 * the second before the seal's tick lets them go does nothing: every press
 * asks `quiet` first, the same test the seal makes.
 */
function quietWhile(fn) { quiet = typeof fn === 'function' ? fn : null; }

function isQuiet() {
  try { return !!(quiet && quiet()); } catch { return true; }
}

function take() {
  if (!bound || taken || holds.size) return;
  const actions = bound;
  taken = true;
  for (const [accel, action] of Object.entries(BINDINGS)) {
    try {
      const ok = globalShortcut.register(accel, () => {
        if (isQuiet()) return;
        try { actions[action]?.(); }
        catch (err) { console.error(`[hotkeys] ${action} failed:`, err.message); }
      });
      if (!ok) console.warn(`[hotkeys] Failed to register ${accel}`);
    } catch (err) {
      console.warn(`[hotkeys] Error registering ${accel}:`, err.message);
    }
  }
}

function letGo() {
  if (!taken) return;
  for (const accel of Object.keys(BINDINGS)) { try { globalShortcut.unregister(accel); } catch {} }
  taken = false;
}

/** The five keys, with the actions they run. Taken now unless something holds them. */
function register(actions) {
  letGo();
  bound = actions;
  take();
}

function unregister() {
  globalShortcut.unregisterAll();
  flagAccel = null;
  bound = null;
  taken = false;
  holds.clear();
}

/**
 * The five let go for a reason, or taken again once no reason is left. Held
 * for the match, the Trainer letting go of its hold takes nothing back.
 */
function hold(reason, on) {
  const why = String(reason || '');
  if (!why) return;
  if (on) holds.add(why); else holds.delete(why);
  if (holds.size) letGo(); else take();
}

/*
 * THE TRAINER HOLDS THE KEYBOARD (docs/claude/trainer.md). Ctrl is crouch and
 * Shift is walk there, so crouch-walking back (Ctrl+Shift+S) would open
 * Settings mid run. While the Trainer has the pointer locked the five keys are
 * let go, and taken again the moment it does not. The flag key is not touched:
 * it is held only mid match, when the Trainer is sealed.
 */
function suspend() { if (bound) hold('trainer', true); }

function resume() { hold('trainer', false); }

/** Whether the keys are let go for this reason, or with none named, for any. */
function suspended(reason) { return reason ? holds.has(String(reason)) : holds.size > 0; }

/*
 * THE FLAG KEY (8.13, shared/flag-key.js). The player's own choice, and held
 * only while a Valorant match is being played (index.js syncFlagKey), because a
 * key held here never reaches anything else on the PC.
 */
let flagAccel = null;

function registerFlag(accel, onPress) {
  if (flagAccel === accel) return true;
  unregisterFlag();
  try {
    const ok = globalShortcut.register(accel, () => {
      try { onPress(); }
      catch (err) { console.error('[hotkeys] flag failed:', err.message); }
    });
    if (ok) flagAccel = accel;
    else console.warn('[hotkeys] Failed to register the flag key');
    return !!ok;
  } catch (err) {
    console.warn('[hotkeys] Error registering the flag key:', err.message);
    return false;
  }
}

function unregisterFlag() {
  if (!flagAccel) return;
  try { globalShortcut.unregister(flagAccel); } catch {}
  flagAccel = null;
}

/** Whether a key is free for the flag: taken for a moment and let go. */
function flagKeyFree(accel) {
  if (flagAccel === accel) return true;
  try {
    if (globalShortcut.isRegistered(accel)) return false;
    const ok = globalShortcut.register(accel, () => {});
    if (ok) globalShortcut.unregister(accel);
    return !!ok;
  } catch { return false; }
}

module.exports = { register, unregister, suspend, resume, suspended, hold, quietWhile, taken: () => taken, registerFlag, unregisterFlag, flagKeyFree, flagHeld: () => flagAccel, BINDINGS };
