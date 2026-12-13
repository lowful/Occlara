'use strict';

/**
 * KEPT RECORDINGS (Settings' "Keep full match recordings", off by default,
 * the owner's ask of 11 Dec 2026: whole recordings of his own matches for a
 * human coach to watch).
 *
 * Off, nothing here runs and the recording goes as it always has, once its
 * review's clips are cut (recorder.md "What is kept"). On, a finished
 * Valorant match's pages are taken out of the recorder as it lets the
 * recording go (recorder.js takeMatch: moved, a page still wanted for
 * another match copied), into `<userData>/Kept recordings/.saving/<name>/`,
 * and joined there into one file, `<name>.mkv`, its init segment and its
 * pages one after another, which is the recording byte for byte. The pages
 * go once the file is whole, and the file is then written again by the
 * bundled ffmpeg, its frames copied, so a player can seek in it
 * (madeSeekable). Nothing is uploaded, ever: this file touches the disk,
 * runs that ffmpeg on its own file, and nothing else.
 *
 * WHERE: beside `recording/`, never inside it, as everything under it is
 * swept at launch and deleted at quit (recorder.js sweep, shutdown). The clip
 * cap never looks here (review-store.js capClips counts the review folders),
 * and the uninstaller leaves it (build/uninstaller.nsh names its folders).
 *
 * THE NAME is the match's date and time, its map and its mode, nothing else,
 * and never a player's name: map and mode are cut to letters, digits and
 * spaces (nameFor), so whatever reached those fields leaves no path in them.
 *
 * THE DISK GUARD STILL HOLDS (keepDecision): the join writes the whole file
 * before the pages go, so the match takes its own size again for a moment,
 * and kept files are never deleted by the app. A match is kept only while the
 * drive keeps at least the recorder's start guard free after it (8 GB,
 * recorder.js DISK_START_BYTES), so keeping one never stops the next match
 * being recorded. Under it the match is not kept, one line says so in the
 * debug log, and the review is untouched either way.
 *
 * NOTHING RUNS MID MATCH: the join waits while a match is in progress
 * (`busy`), as the look's stills do, since it reads and writes the whole
 * recording, and asks again before each page, so a match that begins part
 * way stops it there. A quit before it is done leaves the pages in
 * `.saving`, and the next launch joins them (joinAll at launch), a half
 * written file dropped first. The guard is asked again as the join starts
 * (joinOne), since the recorder may have filled the drive while it waited.
 */

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { execFile } = require('child_process');
const { RES, RES_CHOICES, RECORD_FPS, DISK_START_BYTES } = require('./recorder');

const DIR = 'Kept recordings';
const SAVING = '.saving';
const GB = 1024 * 1024 * 1024;
const PAGE_FILE = /^page-\d+\.mkv$/;
const NOT_A_NAME = /[^A-Za-z0-9 ]+/g;
const POLL_MS = 5000;
// The longest ffmpeg is given to write a kept file again (madeSeekable): a copy, seconds as a rule.
const SEEK_MAX_MS = 10 * 60 * 1000;
// The least of the joined file's size a file written again may be and still take its place (madeSeekable).
const SEEK_MIN_SHARE = 0.9;

/**
 * Whether a finished match's recording is kept: 'keep', or why not, 'off'
 * (the switch, off by default) or 'disk' (the free space not known, or under
 * the recorder's start guard once the join has written `bytes` more).
 */
function keepDecision(o) {
  const x = o || {};
  if (x.on !== true) return 'off';
  const need = Number.isFinite(x.bytes) && x.bytes > 0 ? x.bytes : 0;
  if (!Number.isFinite(x.free) || x.free - need < DISK_START_BYTES) return 'disk';
  return 'keep';
}

/** A map's or a mode's name as a file name may carry it: letters, digits and spaces. */
function clean(s) {
  const t = String(s || '').replace(NOT_A_NAME, ' ').replace(/\s+/g, ' ').trim().slice(0, 24).trim();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : '';
}

const two = (n) => String(n).padStart(2, '0');

/** "2026-12-11 21-04 Ascent Competitive": the match's start (local time), map and mode. */
function nameFor(at, map, mode) {
  const d = new Date(Number.isFinite(at) ? at : Date.now());
  const when = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}-${two(d.getMinutes())}`;
  return [when, clean(map) || 'Match', clean(mode)].filter(Boolean).join(' ');
}

/**
 * A name no kept file and no folder being saved has yet: `base`, else
 * `base (2)`, `base (3)`. A match recorded in more than one piece (a pause,
 * the display changed) is `name`, `name part 2`, ... (keepMatch).
 */
function freeName(root, base) {
  const taken = (name) => fs.existsSync(path.join(root, name + '.mkv')) || fs.existsSync(path.join(root, SAVING, name));
  for (let k = 1; k < 1000; k++) {
    const b = k === 1 ? base : `${base} (${k})`;
    if (!taken(b)) return b;
  }
  return `${base} ${Date.now()}`;
}

/**
 * About how many GB an hour of play takes at each size, for Settings' line:
 * the bitrate each size is asked for (recorder.js RES), and at 480p half of
 * it, since Chromium gives each frame a thirtieth of a second's bits and 480p
 * records 15 a second (recorder.md "480p, the light size"). A display bigger
 * than the size's box is given more (bitrateFor), so it is "about".
 */
function gbPerHour() {
  const out = {};
  for (const r of RES_CHOICES) {
    const t = RES[r];
    const bps = t.bitrate * (t.record / RECORD_FPS);
    out[r] = Math.round(((bps * 3600) / 8 / GB) * 10) / 10;
  }
  return out;
}

/**
 * ffmpeg's arguments to write `src` again as `dst`: every frame copied, none
 * encoded again, and each path a file: path, so a name is never read as a
 * protocol (import-video.js inputArgs).
 */
function seekArgs(src, dst) {
  return ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-i', `file:${src}`, '-map', '0', '-c', 'copy', '-f', 'matroska', `file:${dst}`];
}

/**
 * `seekable` for joinAll and keepMatch, on the ffmpeg at `ffmpeg` (the one
 * shipped for clips and imports, import-video.js ffmpegPath): (src, dst) =>
 * a promise of whether `dst` was written. False, never a throw, when there
 * is no ffmpeg, it failed or it ran past SEEK_MAX_MS. `run` stands in for
 * execFile in a test.
 */
function seekableWith(ffmpeg, run) {
  const exec = run || execFile;
  return (src, dst) => new Promise((resolve) => {
    if (!ffmpeg) { resolve(false); return; }
    try {
      exec(ffmpeg, seekArgs(src, dst), { windowsHide: true, timeout: SEEK_MAX_MS }, (err) => resolve(!err));
    } catch { resolve(false); }
  });
}

/**
 * THE KEPT FILE SEEKS. What the join makes is what Chromium wrote, a live
 * stream: no Duration, no Cues, and its first frame at whatever minute of
 * the recording the match began (webm.js "WHAT CHROMIUM WRITES"; ffmpeg
 * reads such a file as "Duration: N/A, start: 7.09"). A player shows no
 * length for it and cannot be moved through it, which is no use to a coach
 * watching forty minutes. So the joined file is written once more by the
 * bundled ffmpeg (`seekable`, seekableWith), beside it in `.saving`, with a
 * Duration, Cues and its time from 0, and takes the joined file's place only
 * once it is whole and flushed. Never started mid match. Anything short of
 * that (no ffmpeg, it failed, a player has the file open) and the joined
 * file stays as it was recorded, one line saying so: it still plays from
 * its start. The pages are gone by now, so it takes the match's size again
 * and no more than the join did. A `.part` a quit left goes at the next
 * join; the kept file is whole either way.
 *
 * TWO THINGS IT MUST NOT DO, the joined file being the only copy there is
 * once its pages are gone. Fill the drive: it can wait a whole match before
 * it starts (idle), so the disk guard is asked again for the file's size
 * (`free`, as joinOne asks it), and under it the file stays as recorded.
 * Or put less in the kept file's place: ffmpeg ends well on a file it read
 * only part of (a Cluster it could not read is skipped with a line on
 * stderr, no error), and "not empty" would let that replace the whole
 * match. Every frame copied, the file written again is the joined file's
 * size within a container's overhead, so one under SEEK_MIN_SHARE of it is
 * not the match and is dropped.
 */
async function madeSeekable(file, tmp, j) {
  const { log, idle, seekable, free } = j;
  let why = 'ffmpeg did not write it';
  try {
    await idle();
    const size = (await fsp.stat(file)).size;
    if (typeof free === 'function' && keepDecision({ on: true, free: free(), bytes: size }) !== 'keep') {
      why = `${DISK_START_BYTES / GB} GB must stay free`;
    } else if (await seekable(file, tmp) === true) {
      const got = (await fsp.stat(tmp)).size;
      if (got > 0 && got >= size * SEEK_MIN_SHARE) {
        const h = await fsp.open(tmp, 'r+');
        try { await h.sync(); } finally { await h.close(); }
        await fsp.rename(tmp, file);
        return true;
      }
      why = `ffmpeg wrote ${got} bytes of its ${size}, not the whole match`;
    }
  } catch (e) { why = e.message; }
  await fsp.rm(tmp, { force: true }).catch(() => {});
  log(`[kept] ${path.basename(file)} is kept as it was recorded, it could not be written again to seek: ${why}`);
  return false;
}

/**
 * One folder of pages joined into `out`: init.mkv first, then the pages in
 * order. `j` is joinEvery's: log, idle() (resolves once no match is in
 * progress, true when it had to wait), free (the drive's free bytes, or
 * absent where no guard is asked, a test) and seekable (madeSeekable, or
 * absent where the joined file is left as it is, a test).
 *
 * THE DISK GUARD AGAIN, HERE: the take's guard was read when the pages were
 * taken, and a join can wait a whole match, which the recorder fills the
 * drive through meanwhile. So the join starts only while the start guard
 * stays free once it has written the pages' size again, and asks again for
 * what is left to write after any wait part way. Under it nothing is
 * written and the pages wait for the next join (a kept match's, a launch's).
 *
 * NO HALF FILE, AND NO PAGE LOST: a join that fails (the disk full, a page
 * that will not read) takes its `.part` with it and leaves every page; the
 * file is flushed to the disk before it takes its name, since the pages are
 * deleted on its word; and the pages go only after that.
 */
async function joinOne(dir, out, j) {
  const { log, idle, free } = j;
  let names;
  try { names = await fsp.readdir(dir); } catch { return false; }
  const pages = names.filter((n) => PAGE_FILE.test(n)).sort();
  if (!names.includes('init.mkv') || !pages.length) {
    log(`[kept] ${path.basename(dir)}: nothing to join, left as it is`);
    return false;
  }
  const files = ['init.mkv', ...pages];
  let left = 0;
  for (const f of files) left += (await fsp.stat(path.join(dir, f))).size;
  const room = () => typeof free !== 'function' || keepDecision({ on: true, free: free(), bytes: left }) === 'keep';
  if (!room()) {
    log(`[kept] ${path.basename(dir)} not joined yet: ${(left / GB).toFixed(1)} GB to write and ${DISK_START_BYTES / GB} GB must stay free. Its pages wait in ${SAVING}.`);
    return false;
  }
  const tmp = dir + '.mkv.part';
  let bytes = 0;
  try {
    const h = await fsp.open(tmp, 'w');
    try {
      for (const f of files) {
        // A match that began part way: nothing is read or written while it is played.
        if (await idle() && !room()) throw new Error(`the drive filled while it waited, ${DISK_START_BYTES / GB} GB must stay free`);
        const b = await fsp.readFile(path.join(dir, f));
        await h.writeFile(b);
        bytes += b.length;
        left = Math.max(0, left - b.length);
      }
      await h.sync();
    } finally { await h.close(); }
    await fsp.rename(tmp, out);
  } catch (e) {
    await fsp.rm(tmp, { force: true }).catch(() => {});
    throw e;
  }
  log(`[kept] kept ${path.basename(out)}: ${pages.length} minute${pages.length === 1 ? '' : 's'}, ${Math.round(bytes / 1048576)} MB`);
  // The file is whole and named: its pages go. One that will not go is said, never a reason to call the file lost.
  await fsp.rm(dir, { recursive: true, force: true }).catch((e) => log(`[kept] the pages of ${path.basename(out)} could not be removed from ${SAVING}: ${e.message}`));
  // And written again so a player can seek in it; as it was recorded where that cannot be done.
  if (typeof j.seekable === 'function') await madeSeekable(out, dir + '.seek.part', j);
  return true;
}

async function joinEvery(root, opts) {
  const o = opts || {};
  const log = o.log || (() => {});
  const busy = typeof o.busy === 'function' ? o.busy : () => false;
  const wait = o.wait || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  /** Resolves once no match is in progress; true when it had to wait. */
  const idle = async () => {
    let waited = false;
    while (busy()) { waited = true; await wait(o.pollMs || POLL_MS); }
    return waited;
  };
  const saving = path.join(root, SAVING);
  let entries;
  try { entries = await fsp.readdir(saving, { withFileTypes: true }); } catch { return 0; }
  // A file a quit cut short: its pages are still beside it, so it is written again.
  for (const e of entries) {
    if (e.isFile() && e.name.endsWith('.part')) await fsp.rm(path.join(saving, e.name), { force: true }).catch(() => {});
  }
  let n = 0;
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    await idle();
    let out = path.join(root, e.name + '.mkv');
    if (fs.existsSync(out)) out = path.join(root, `${e.name} ${Date.now()}.mkv`);
    try { if (await joinOne(path.join(saving, e.name), out, { log, idle, free: o.free, seekable: o.seekable })) n += 1; } catch (err) {
      log(`[kept] ${e.name} could not be joined, its pages are left in ${SAVING}: ${err.message}`);
    }
  }
  try { if (!(await fsp.readdir(saving)).length) await fsp.rmdir(saving); } catch { /* left for the next one */ }
  return n;
}

// One join at a time: a launch's and a match's never write the same folder.
let chain = Promise.resolve(0);
/** Every folder in `.saving` joined into its file, one after another. Resolves with how many. */
function joinAll(root, opts) {
  const log = (opts && opts.log) || (() => {});
  chain = chain.then(() => joinEvery(root, opts)).catch((e) => { log(`[kept] the join failed: ${e.message}`); return 0; });
  return chain;
}

/**
 * A finished match's recording, kept or not (index.js keepMatchRecording,
 * as the recorder lets it go). deps:
 *   on        whether the switch is on
 *   recorder  { free(), matchBytes(from, to), takeMatch(from, to, hold, dirFor) }
 *   root      the Kept recordings folder
 *   from, to  the match's window, wall clock ms
 *   hold      the match's own hold (not counted as another match's)
 *   name      nameFor's
 *   seekable  seekableWith's, which writes the joined file again to seek
 *   busy, log
 * Returns 'off', 'disk', 'none' (nothing of it on disk) or 'keep'; with
 * 'keep' the join is under way (`joined`, a promise of how many files).
 */
function keepMatch(deps) {
  const d = deps || {};
  const log = d.log || (() => {});
  if (d.on !== true) return { result: 'off' };
  const rec = d.recorder;
  const bytes = rec.matchBytes(d.from, d.to);
  if (!bytes) return { result: 'none' };
  const free = rec.free();
  const why = keepDecision({ on: true, free, bytes });
  if (why === 'disk') {
    log(`[kept] ${d.name} not kept: ${!Number.isFinite(free) ?'the free space could not be read' : `${(free / GB).toFixed(1)} GB free`},`
      + ` ${(bytes / GB).toFixed(1)} GB to keep, and ${DISK_START_BYTES / GB} GB must stay free. The review is not affected.`);
    return { result: 'disk' };
  }
  // Each folder is one nothing has yet (freeName): a page is never moved over one that waits there.
  let first = null;
  const parts = rec.takeMatch(d.from, d.to, d.hold, (i) => {
    if (first === null) first = freeName(d.root, d.name);
    return path.join(d.root, SAVING, i === 0 ? first : freeName(d.root, `${first} part ${i + 1}`));
  });
  if (!parts.length) return { result: 'none' };
  log(`[kept] ${d.name}: ${parts.length} recording${parts.length === 1 ? '' : 's'} taken to be kept, ${Math.round(bytes / 1048576)} MB`);
  return { result: 'keep', joined: joinAll(d.root, { busy: d.busy, free: () => rec.free(), seekable: d.seekable, log, wait: d.wait, pollMs: d.pollMs }) };
}

module.exports = { DIR, SAVING, keepDecision, nameFor, clean, freeName, gbPerHour, joinAll, keepMatch, seekArgs, seekableWith, NOT_A_NAME, PAGE_FILE };
