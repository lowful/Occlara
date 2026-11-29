'use strict';

/**
 * A KEPT CLIP'S POSTER (Orbit's Clips page, 28 Nov 2026): one real still of
 * the clip, made ONCE by the bundled ffmpeg (import-video.js ffmpegPath, the
 * file the recorder, the clips and the importer use) and kept beside the clip
 * (review-store.js savePoster, <clip>-poster.jpg), so the Clips page shows a
 * frame of the moment instead of the map. Asked for the first time a clip is
 * shown without one; a poster is never drawn, guessed or taken from another
 * clip, and a clip with none yet shows the map's art until it lands.
 *
 * Small and quiet: 480 wide, one JPEG at quality 5, one ffmpeg at a time, a
 * clip that failed is not tried again this session, and NOTHING RUNS WHILE A
 * MATCH IS RECORDED OR THE WINDOW IS SEALED (`busy`), so it never competes
 * with the game or the recorder. The poster goes with its clip (the cap, Clear
 * clips, a look that keeps other clips: review-store.js removeClipFile) and is
 * never counted against the cap (a few KB beside a clip's MB).
 *
 * LET GO BEFORE A CLIP IS DELETED (9.2.1, `release`). While ffmpeg reads a
 * clip, Windows refuses to delete it (EPERM): ffmpeg opens its input without
 * letting another delete it, and a poster is asked for as soon as a fresh
 * clip is shown. check:clips caught Clear clips landing in that fraction of a
 * second, the delete swallowed and the review told its clip was cleared with
 * the file still on disk. So whatever deletes clips (index.js freeClips)
 * first calls `release`: the queued posters of those clips are dropped, the
 * ffmpeg reading one is stopped, and it resolves once that ffmpeg has exited
 * and let go of the file. A poster stopped so is neither kept nor counted as
 * failed; one still wanted is asked for again the next time its clip is shown.
 *
 *   const posters = createPosters({ store, ffmpeg, busy, made });
 *   posters.dataUrl(id, name)      // 'data:image/jpeg;base64,...' or null
 *   posters.want(id, name, atSec)  // make it later if it is missing
 *   await posters.release(which)   // { id, names }, a list of them, or nothing for every clip
 */
const childProcess = require('child_process');

const WIDTH = 480;
const TIMEOUT_MS = 15000;
const MAX_BYTES = 400 * 1024;

function createPosters(deps) {
  const d = deps || {};
  const spawn = typeof d.spawn === 'function' ? d.spawn : childProcess.spawn;
  const queue = [];
  const queued = new Set();
  const failed = new Set();
  // The job ffmpeg is on now: { id, name, child, released, done }, or null.
  let current = null;
  let madeAny = false;

  /** The poster as a data URL while it and its clip are on disk, or null. */
  function dataUrl(id, name) {
    const b64 = d.store && typeof d.store.poster === 'function' ? d.store.poster(id, name) : null;
    return b64 ? `data:image/jpeg;base64,${b64}` : null;
  }

  /** One still at `atSec` of the clip, as JPEG bytes, or null. `job.child` is the ffmpeg while it runs. */
  function grab(job, file, atSec) {
    return new Promise((resolve) => {
      if (!d.ffmpeg || !file) { resolve(null); return; }
      const at = Math.max(0, Number(atSec) || 0).toFixed(2);
      let child;
      try {
        child = spawn(d.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-ss', at, '-i', file, '-frames:v', '1',
          '-vf', `scale=${WIDTH}:-2`, '-q:v', '5', '-f', 'image2', '-vcodec', 'mjpeg', 'pipe:1'], { windowsHide: true });
      } catch { resolve(null); return; }
      job.child = child;
      const parts = [];
      let size = 0;
      let ended = false;
      const end = (v) => { if (ended) return; ended = true; clearTimeout(timer); job.child = null; resolve(v); };
      const timer = setTimeout(() => { try { child.kill(); } catch {} }, TIMEOUT_MS);
      child.stdout.on('data', (b) => { size += b.length; if (size <= MAX_BYTES) parts.push(b); });
      child.on('error', () => end(null));
      // 'close' comes once the process has exited, and with it its hold on the clip.
      child.on('close', (code) => {
        const bytes = Buffer.concat(parts);
        // A JPEG starts FF D8; anything else, or too much, is no poster.
        end(code === 0 && size <= MAX_BYTES && bytes.length > 2 && bytes[0] === 0xff && bytes[1] === 0xd8 ? bytes : null);
      });
    });
  }

  async function next() {
    if (current) return;
    const job = queue.shift();
    if (!job) {
      if (madeAny && typeof d.made === 'function') { madeAny = false; try { d.made(); } catch {} }
      return;
    }
    if (typeof d.busy === 'function' && d.busy()) {
      // Mid match: drop the queue; the page asks again after the match.
      queue.length = 0;
      queued.clear();
      return;
    }
    const key = `${job.id}/${job.name}`;
    let finished;
    job.done = new Promise((r) => { finished = r; });
    current = job;
    try {
      const file = d.store.clipFile(job.id, job.name);
      const bytes = d.store.hasClip(job.id, job.name) ? await grab(job, file, job.at) : null;
      // Let go of for a delete (release): no poster, and no failure either.
      if (!job.released) {
        if (bytes && d.store.savePoster(job.id, job.name, bytes)) madeAny = true;
        else failed.add(key);
      }
    } catch { if (!job.released) failed.add(key); }
    queued.delete(key);
    current = null;
    finished();
    next();
  }

  /** Make a clip's poster later, at atSec into it, when it has none and has not failed. */
  function want(id, name, atSec) {
    const key = `${id}/${name}`;
    if (queued.has(key) || failed.has(key) || !d.store || !d.ffmpeg) return;
    if (typeof d.busy === 'function' && d.busy()) return;
    if (dataUrl(id, name)) return;
    queued.add(key);
    queue.push({ id, name, at: atSec });
    setTimeout(next, 0);
  }

  /**
   * Let go of clips about to be deleted: `{ id, names }` (names left out:
   * every clip of that review), a list of those (an empty list: no clip), or
   * nothing for every clip. Their queued posters are dropped and the ffmpeg
   * reading one is stopped; a poster of any other clip is made on as before.
   * Resolves once that ffmpeg has exited, at once when none reads them, and
   * in any case within `waitMs`, so a delete never waits on a stuck process
   * for long.
   */
  function release(which, waitMs = 5000) {
    const one = (w) => {
      const names = Array.isArray(w.names) ? new Set(w.names) : null;
      return (j) => (w.id === undefined || w.id === null || j.id === w.id) && (!names || names.has(j.name));
    };
    const tests = Array.isArray(which) ? which.filter((w) => w && typeof w === 'object').map(one) : [one(which || {})];
    const hit = (j) => tests.some((t) => t(j));
    for (let i = queue.length - 1; i >= 0; i -= 1) {
      if (!hit(queue[i])) continue;
      queued.delete(`${queue[i].id}/${queue[i].name}`);
      queue.splice(i, 1);
    }
    const job = current;
    if (!job || !hit(job)) return Promise.resolve();
    job.released = true;
    if (job.child) { try { job.child.kill(); } catch {} }
    let timer;
    return Promise.race([job.done, new Promise((r) => { timer = setTimeout(r, waitMs); })]).then(() => clearTimeout(timer));
  }

  return { dataUrl, want, release, state: () => ({ queued: queue.length, running: !!current, failed: failed.size }) };
}

module.exports = { createPosters, WIDTH };
