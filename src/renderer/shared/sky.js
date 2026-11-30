'use strict';
/*
 * THE SKY (Orbit, 27 Nov 2026): the star field and the moon. Loaded with
 * <script src="../shared/moon-sky-data.js"></script> and
 * <script src="../shared/sky.js"></script>, and read as window.OcclaraSky.
 *
 * THE MOON IS THE SITE'S MOON (9.2, the owner: "I want the moon on the app to
 * be the same moon on the website. Make the moon sharper"). It is the logo's
 * moon, as the site draws it: its seas where they are on the real near side,
 * its craters, silver falling to indigo away from the light, the lit rim and
 * the indigo round it, seen far closer than the logo shows it, and turning.
 * The same map of the seas and the same craters (assets/moon/seas.png and
 * moon-sky-data.js, written by scripts/make-moon-sky.js from the logo's own
 * geometry by the site's own arithmetic), the same shader, the same turn; see
 * "THE MOON" below. It stands still while a match is recorded, out of sight
 * and under reduced motion, and nothing of it is set up mid match. Where
 * WebGL cannot draw it, a still picture of the same view stands in, drawn by
 * this same shader (assets/moon/<view>.webp).
 *
 * WINDOW COORDINATES. The bar is the shell's document and Home is a view of
 * its own under it, so each draws the sky as the whole window would and
 * shifts it by where its document sits (opts.top, TOP_H for a page view):
 * Home's sky and the strip of it the bar shows meet with no seam.
 *
 * No colour here is a token's: the stars are the sky's own grey, and the
 * moon's colours are the logo drawing's own (scripts/moon/moon-art.js),
 * mixed in the shader as that drawing layers them.
 */
(function () {
  // A small seeded generator, so the sky is the same on every launch and in
  // every document that draws it.
  function rng(seed) {
    let a = seed >>> 0;
    return () => {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /*
   * THE STARS: one canvas, a fixed field of points over the window, denser
   * near the top. canvas is sized to its own box; opts.top shifts the field
   * up by that many pixels, so a page view under the bar continues the bar's
   * field; opts.height is the whole window's height when known.
   */
  function stars(canvas, opts) {
    if (!canvas || typeof canvas.getContext !== 'function' || typeof canvas.getBoundingClientRect !== 'function') return;
    const o = opts || {};
    const r = canvas.getBoundingClientRect();
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    const w = Math.max(1, Math.round(r.width)), h = Math.max(1, Math.round(r.height));
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const top = Number(o.top) || 0;
    const fullH = Math.max(h + top, Number(o.height) || 0);
    const rnd = rng(3);
    const n = Math.round((w * fullH) / 2500);
    for (let i = 0; i < n; i++) {
      const x = Math.round(rnd() * w);
      const y = Math.round(Math.pow(rnd(), 1.2) * fullH) - top;
      const a = 0.08 + Math.pow(rnd(), 2.2) * 0.34;
      const s = rnd() < 0.07 ? 2 : 1;
      if (y < -2 || y > h + 2) continue;
      ctx.fillStyle = `rgba(232, 236, 255, ${a.toFixed(3)})`;
      ctx.fillRect(x, y, s, s);
    }
  }

  /** A few stars that twinkle (CSS, .sky-twinkle), put into host once. */
  function twinkles(host, count) {
    if (!host || host.childElementCount) return;
    const rnd = rng(19);
    for (let i = 0; i < (count || 10); i++) {
      const t = document.createElement('i');
      t.className = 'sky-twinkle';
      t.style.left = `${(4 + rnd() * 92).toFixed(2)}%`;
      t.style.top = `${(3 + rnd() * 46).toFixed(2)}%`;
      t.style.setProperty('--d', `${(6 + rnd() * 3).toFixed(2)}s`);
      t.style.setProperty('--dl', `-${(rnd() * 6).toFixed(2)}s`);
      host.append(t);
    }
  }

  /*
   * ── THE MOON (9.2) ─────────────────────────────────────────────────────────
   *
   * WHY IT IS DRAWN AND NOT A PICTURE, as on the site. A picture of a disc a
   * window and more across is either heavy or soft. Here every pixel of the
   * screen is worked out for itself by a small WebGL shader, so the limb,
   * the coasts, the craters and the grain are sharp at any size and any
   * pixel density, and the files behind it are one small map of the seas
   * (assets/moon/seas.png, 28 KB) and a list of craters (moon-sky-data.js).
   * 9.1's moon sampled NASA's maps (1.1 MB, 8 MB on the GPU) and was soft
   * wherever a texel was wider than a pixel; it is gone, maps and all.
   *
   * HOW IT TURNS. A point of the screen inside the disc is a point of a
   * sphere. The shader turns that point round the moon's own axis by the
   * time, and asks what is there: sea or highland, a crater's wall, a grain.
   * So the surface moves as a sphere's does, slow and squeezed at the limb,
   * rising over it. What does not turn is the light: the shade that falls to
   * indigo, the lit rim and the indigo round the disc are fixed on the
   * screen, and every crater is lit from the same side wherever it has
   * turned to. One turn takes TURN_S, eight minutes, the site's.
   *
   * THE VIEWS. Each host shows one, named by its CSS (--moon-view), and each
   * is the site's where the app shows the same part of the disc:
   *   limb   Home and the bar's strip of it: the lower left of a disc far
   *          larger than the window, hung past its top right corner, the
   *          site's hero (its light, its focus, its starting place).
   *   rise   the Recording screen: the top of the disc rising at the
   *          window's foot, the site's closing section.
   *   whole  the review: the whole disc, lit as the logo is, starting on the
   *          logo's own face (the near side, north up).
   * The disc's centre is its host's, its radius DISC of the host's width,
   * and the halo reaches HALO radii, as the site's shader draws it.
   *
   * ONLY WHAT IS SEEN IS DRAWN. The canvas covers the part of the disc and
   * its halo inside this document's window, at the device's own resolution
   * (on Home the shell draws only the bar's strip), snapped to the device's
   * pixels, never the whole box. A host turned by CSS (none is now) would be
   * drawn whole, at most WHOLE_PX across.
   *
   * IN STEP EVERYWHERE. The turn is read from the wall clock since the app
   * began (THE TURN BEGINS WITH THE APP, below: each view opens on its
   * starting place, as the site's does), never counted per document, and
   * the craters the shader lights (the CRATERS_IN_VIEW
   * largest, as on the site) are chosen from the whole window, never from
   * one document's part of it, so Home, the bar's strip of it and the review
   * agree to the pixel and the strip meets Home with no seam.
   *
   * STILL WHEN IT SHOULD BE. 30 frames a second at most; no frame while the
   * window or the page is out of sight, while a match is recorded
   * (html.rec-still, Motion.onAmbient), under reduced motion, or while an
   * ancestor holds it at no opacity (the shell's sky off Home): it draws one
   * frame where it stands and waits. Its setup (the two small textures; the
   * code calls it the bake) waits while the shell is sealed and while a match
   * is recorded (html.rec-still, between matches too), the still of its view
   * standing in, and mid match the shell sets nothing up at all, the still
   * alone goes up (a picture, nothing drawn). It is taken up where it stopped
   * once the recording ends.
   *
   * LIGHT ON THE GPU. The map of the seas in one byte a texel (R8 on WebGL 2,
   * 512 KB, where 9.1's two NASA maps took about 8 MB) and a 256 KB picture
   * of random greys the grain reads, nothing else; a page (Home, the review)
   * hidden for FREE_MS lets them go and takes them up again as it comes back,
   * its last frame standing. The shell's moon is kept: it stands behind the
   * Recording screen mid match, when nothing may be taken up.
   *
   * WHERE WEBGL IS MISSING (a test's DOM), is the software renderer or has no
   * full precision, the still of the view stands in for good.
   */
  const DATA = (typeof window !== 'undefined' && window.OcclaraMoonData) || null;
  const HERE = (typeof document !== 'undefined' && document.currentScript && document.currentScript.src) || '';
  const assetUrl = (rel) => { try { return new URL(`../../../assets/${rel}`, HERE || document.baseURI).href; } catch (e) { return null; } };
  const SEAS = 'moon/seas.png';
  const stillUrl = (name) => assetUrl(`moon/${name}.webp`);

  const RAD = Math.PI / 180;
  const TURN_S = 480;                  // one whole turn in eight minutes, as the site's
  const FPS = 30;
  const CRATERS_IN_VIEW = 28;          // how many craters the shader lights at once, the largest in view
  const DISC = 0.46;                   // the disc's radius, as a share of its host's width
  const HALO = 1.3;                    // how far the indigo round it reaches, in radii: the shader draws nothing past it
  const WHOLE_PX = 2048;               // a turned host, drawn whole, at most this many pixels across
  const FREE_MS = 120000;              // a page out of sight this long lets its textures go

  // The images 9.0 and 9.1 drew and kept (a drawn moon, then one drawn from
  // NASA's maps) go: the moon that stands in is a file now.
  try {
    if (window.localStorage) { window.localStorage.removeItem('occlara.sky.moon.v1'); window.localStorage.removeItem('occlara.sky.moon.v2'); }
  } catch (e) { /* no storage here */ }

  /*
   * The views (THE MOON above). light: where the light comes from, degrees
   * round from the right with y down; focus: the point of the disc the turn
   * is set at, the middle of what is seen of it; start: the place on the
   * moon under it at the turn's start; rim: the lit rim's width, a share of
   * the radius, set so it is as many pixels as the site's; still: the part
   * of the disc its still picture keeps (x0 y0 x1 y1, the disc's radius 1,
   * y down) and its radius there in pixels.
   */
  const VIEWS = {
    limb: { light: -148, focus: [-0.56, 0.78], start: { lat: -14, lon: -34 }, rim: 0.0043, still: { x0: -1.3, y0: 0.44, x1: -0.1, y1: 1.3, r: 1000 } },
    rise: { light: -128, focus: [0, -0.94], start: { lat: 30, lon: -22 }, rim: 0.0031, still: { x0: -0.9, y0: -1.3, x1: 0.9, y1: -0.84, r: 1000 } },
    whole: { light: -128, focus: [-0.6, 0], start: { lat: 0, lon: -36.87 }, rim: 0.009, still: { x0: -1.3, y0: -1.3, x1: 1.3, y1: 1.3, r: 330 } },
  };

  // ── The turning, as plain arithmetic (the site's moon-sky.ts) ──────────────
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const scale = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
  const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  const unit = (a) => scale(a, 1 / Math.hypot(a[0], a[1], a[2]));
  const apply = (m, v) => [dot(m[0], v), dot(m[1], v), dot(m[2], v)];
  const transpose = (m) => [[m[0][0], m[1][0], m[2][0]], [m[0][1], m[1][1], m[2][1]], [m[0][2], m[1][2], m[2][2]]];
  const times = (a, b) => { const t = transpose(b); return [[dot(a[0], t[0]), dot(a[0], t[1]), dot(a[0], t[2])], [dot(a[1], t[0]), dot(a[1], t[1]), dot(a[1], t[2])], [dot(a[2], t[0]), dot(a[2], t[1]), dot(a[2], t[2])]]; };
  /** A matrix whose columns are these. */
  const columns = (a, b, c) => [[a[0], b[0], c[0]], [a[1], b[1], c[1]], [a[2], b[2], c[2]]];
  function inverse(m) {
    const [a, b, c] = transpose(m);
    const r0 = cross(b, c), r1 = cross(c, a), r2 = cross(a, b);
    const det = dot(a, r0);
    return [scale(r0, 1 / det), scale(r1, 1 / det), scale(r2, 1 / det)];
  }
  /** A place on the moon as a point of its sphere, as the logo's geometry sets it: x to the east, y to the south, z toward the earth. */
  function place(lat, lon) {
    const la = lat * RAD, lo = lon * RAD;
    return [Math.cos(la) * Math.sin(lo), -Math.sin(la), Math.cos(la) * Math.cos(lo)];
  }
  /** A point of the disc as a point of the sphere facing the viewer. */
  const onDisc = (x, y) => [x, y, Math.sqrt(Math.max(0, 1 - x * x - y * y))];
  /** The moon turned about its own axis by an angle: a place's longitude grows by it. */
  function spin(angle) {
    const c = Math.cos(angle), s = Math.sin(angle);
    return [[c, 0, s], [0, 1, 0], [-s, 0, c]];
  }
  /**
   * How a view holds the moon before it has turned at all: the matrix that
   * takes a point of the moon to a point of the screen's sphere. It puts the
   * view's starting place under its focus, and sets the moon's axis so that
   * the surface there moves straight up over the limb toward the viewer.
   */
  function hold(view) {
    const p = onDisc(view.focus[0], view.focus[1]);
    const toward = unit(add([0, 0, 1], scale(p, -p[2])));
    const axis = unit(cross(p, toward));
    const m0 = place(view.start.lat, view.start.lon);
    // The axis leans from the focus by the starting place's latitude, so the place can sit under it.
    const lean = Math.asin(m0[1]);
    const south = add(scale(axis, Math.cos(lean)), scale(p, Math.sin(lean)));
    const y = [0, 1, 0];
    return times(columns(p, south, cross(p, south)), inverse(columns(m0, y, cross(m0, y))));
  }
  /** Which way the moon turns, so that at the focus the surface rises over the limb and comes toward the viewer. */
  function turnSign(held, view) {
    const m0 = place(view.start.lat, view.start.lon);
    const before = apply(held, m0), after = apply(held, apply(spin(-0.01), m0));
    return after[2] > before[2] ? 1 : -1;
  }
  const prepared = {};
  /** A view with what never changes worked out once: how it holds the moon, its way round, its light. */
  function viewNamed(name) {
    if (prepared[name]) return prepared[name];
    const v = VIEWS[name];
    if (!v) return null;
    const held = hold(v);
    prepared[name] = Object.assign({ name, held, back: transpose(held), sign: turnSign(held, v), L: [Math.cos(v.light * RAD), Math.sin(v.light * RAD)] }, v);
    return prepared[name];
  }
  /** How far the moon has turned at this many seconds of the clock, as an angle. */
  const turnOf = (v, s) => v.sign * ((((s % TURN_S) + TURN_S) % TURN_S) / TURN_S) * 2 * Math.PI;

  // Every crater as a point of the moon, worked out once.
  let places = null;
  /**
   * The craters in view at this turn, each as the shader takes it (where its
   * middle is on the screen's sphere, and its radius as an angle), into out:
   * at most CRATERS_IN_VIEW, the largest first, from those inside cull (the
   * window, in the disc's units; null for all) and more than a pixel at this
   * radius in pixels. Returns how many.
   */
  function cratersIn(v, angle, cull, radiusPx, out) {
    const C = DATA.CRATERS;
    if (!places) { places = []; for (let i = 0; i < C.length; i += 3) places.push(place(C[i], C[i + 1])); }
    const m = times(v.held, spin(-angle));
    const found = [];
    for (let i = 0; i < places.length; i++) {
      const deg = C[i * 3 + 2];
      // One too small to be more than a pixel is left out.
      if (deg * RAD * radiusPx < 1.2) continue;
      const c = apply(m, places[i]);
      const reach = deg * RAD * 1.5;
      if (c[2] < -reach) continue;
      if (cull && (c[0] < cull.x0 - reach || c[0] > cull.x1 + reach || c[1] < cull.y0 - reach || c[1] > cull.y1 + reach)) continue;
      found.push([c[0], c[1], c[2], deg * RAD]);
    }
    found.sort((a, b) => b[3] - a[3]);
    out.fill(0);
    const n = Math.min(CRATERS_IN_VIEW, found.length);
    for (let i = 0; i < n; i++) out.set(found[i], i * 4);
    return n;
  }

  // ── The shader (the site's, line for line) ─────────────────────────────────
  // One thing is the app's own: the grain's strength is a uniform
  // (u_grain), the site's at every size the site draws, fainter only on a
  // disc too small for its first octave (drawMoon), where the site's shader
  // draws that octave finer than two pixels at full strength and the moon
  // reads as sand.
  // The logo drawing's own colours (scripts/moon/moon-art.js: its shade, its
  // ground, its seas, its craters' walls and its halo), 0 to 255, as the
  // site's shader writes them; none is a token, and the shader has no CSS.
  const INK = {
    white: [255, 255, 255],
    shade: [[250, 251, 254], [228, 230, 243], [195, 199, 228], [129, 136, 194], [71, 78, 150], [35, 40, 95], [16, 18, 51]],
    ground: [[245, 245, 248], [228, 229, 234], [208, 209, 218]],
    seas: [[61, 64, 88], [51, 54, 79], [38, 42, 75]],
    apron: [11, 13, 41],
    bowl: [42, 46, 82],
    wall: [13, 15, 46],
    halo: [81, 106, 246],
    ring: [111, 133, 255],
    limb: [154, 168, 255],
  };
  const v3 = (c) => `vec3(${c.map((x) => (x / 255).toFixed(4)).join(', ')})`;
  const SEA_RANGE = (DATA && DATA.SEA_RANGE) || [-0.3, 0.7];

  const VERTEX = `attribute vec2 a_at;
void main() { gl_Position = vec4(a_at, 0.0, 1.0); }`;

  const FRAGMENT = `precision highp float;
uniform vec3 u_disc;      // the disc's centre from the top left, and its radius, in pixels
uniform float u_top;      // the canvas's height, to count pixels from the top
uniform mat3 u_turn;      // a point of the screen's sphere to a point of the moon
uniform vec2 u_light;     // toward the light, on the screen
uniform float u_rim;      // the lit rim's width, as a share of the radius
uniform float u_fine;     // how many octaves of grain this size has pixels for
uniform float u_grain;    // how strong the grain is: the site's (1), fainter on a disc too small for it
uniform sampler2D u_seas;
uniform sampler2D u_noise;
uniform vec4 u_craters[${CRATERS_IN_VIEW}];
uniform int u_count;

const float PI = 3.14159265358979;

// Smooth noise of a point in space, from one small picture of random greys.
float noise(vec3 x) {
  vec3 p = floor(x), f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  vec2 uv = p.xy + vec2(37.0, 17.0) * p.z + f.xy;
  vec2 rg = texture2D(u_noise, (uv + 0.5) / 256.0).yx;
  return mix(rg.x, rg.y, f.z);
}
float cloud(vec3 p) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 5; i++) { s += a * noise(p); p = p * 2.03 + 19.7; a *= 0.5; }
  return s / 0.96875;
}
float grain(vec3 p) {
  float s = 0.0, a = 0.5, n = 0.0;
  for (int i = 0; i < 6; i++) {
    float w = a * clamp(u_fine - float(i), 0.0, 1.0);
    s += w * noise(p); n += w; p = p * 2.07 + 31.3; a *= 0.9;
  }
  return s / max(n, 0.001);
}
vec3 over(vec3 under, vec3 colour, float a) { return mix(under, colour, clamp(a, 0.0, 1.0)); }

// The shade that falls away from the light, as the logo's drawing steps it.
vec3 shade(float t) {
  vec3 c = mix(${v3(INK.white)}, ${v3(INK.shade[0])}, clamp(t / 0.42, 0.0, 1.0));
  c = mix(c, ${v3(INK.shade[1])}, clamp((t - 0.42) / 0.14, 0.0, 1.0));
  c = mix(c, ${v3(INK.shade[2])}, clamp((t - 0.56) / 0.10, 0.0, 1.0));
  c = mix(c, ${v3(INK.shade[3])}, clamp((t - 0.66) / 0.09, 0.0, 1.0));
  c = mix(c, ${v3(INK.shade[4])}, clamp((t - 0.75) / 0.08, 0.0, 1.0));
  c = mix(c, ${v3(INK.shade[5])}, clamp((t - 0.83) / 0.08, 0.0, 1.0));
  c = mix(c, ${v3(INK.shade[6])}, clamp((t - 0.91) / 0.09, 0.0, 1.0));
  return c;
}

void main() {
  vec2 q = (vec2(gl_FragCoord.x, u_top - gl_FragCoord.y) - u_disc.xy) / u_disc.z;
  float d = length(q);
  float px = 1.0 / u_disc.z;
  if (d > ${HALO.toFixed(1)}) { gl_FragColor = vec4(0.0); return; }

  // Round the disc: a little indigo, soft and wide, and a closer ring of it.
  float wide = 0.34 / (1.0 + exp(1.702 * (d - 1.01) / 0.09));
  float ring = 0.14 * exp(-(d - 1.004) * (d - 1.004) / 0.00056);
  vec4 outside = vec4(${v3(INK.halo)} * wide, wide);
  outside = outside * (1.0 - ring) + vec4(${v3(INK.ring)} * ring, ring);
  float cover = clamp((1.0 - d) * u_disc.z + 0.5, 0.0, 1.0);
  if (cover <= 0.0) { gl_FragColor = outside; return; }

  float dd = min(d, 1.0);
  vec2 qq = q * (dd / max(d, 0.0001));
  vec3 n = vec3(qq, sqrt(max(0.0, 1.0 - dd * dd)));
  vec3 m = u_turn * n;
  vec2 L = u_light;

  // The ground: silver, a little warmer where the light falls straightest.
  float ta = length(qq - L * 0.33) / 1.5;
  vec3 col = mix(${v3(INK.ground[0])}, ${v3(INK.ground[1])}, clamp(ta / 0.55, 0.0, 1.0));
  col = mix(col, ${v3(INK.ground[2])}, clamp((ta - 0.55) / 0.45, 0.0, 1.0));
  col = over(col, vec3(0.16, 0.165, 0.22), (1.3 - 2.4 * cloud(m * 2.4 + 3.1)) * 0.5);

  // The seas: the coast is where the map of them crosses nought.
  float lat = asin(clamp(-m.y, -1.0, 1.0)), lon = atan(m.x, m.z);
  float sea = texture2D(u_seas, vec2(lon / (2.0 * PI) + 0.5, 0.5 - lat / PI)).r * ${(SEA_RANGE[1] - SEA_RANGE[0]).toFixed(3)} + ${SEA_RANGE[0].toFixed(3)};
  col = over(col, ${v3(INK.seas[0])}, smoothstep(-0.045, 0.045, sea) * 0.22);
  col = over(col, ${v3(INK.seas[1])}, smoothstep(-0.03, 0.03, sea) * clamp(1.5 * cloud(m * 4.5 + 11.7) - 0.2, 0.0, 1.0) * 0.46);
  col = over(col, ${v3(INK.seas[2])}, smoothstep(0.07, 0.57, sea) * 0.2);

  // The craters in view, each lit from the light's side wherever it has turned to.
  for (int i = 0; i < ${CRATERS_IN_VIEW}; i++) {
    if (i >= u_count) break;
    vec4 c = u_craters[i];
    float e = length(n - c.xyz) / c.w;
    if (e > 1.5) continue;
    float face = max(0.18, c.z);
    float small = c.w * face;
    float k = clamp(c.w / 0.03, 0.5, 1.0);
    // Its edge is soft by a share of its own size, and never by less than a pixel.
    float soft = max(0.07, 1.4 * px / small);
    // The bowl moved away from the light and toward it, to cut its two walls.
    vec2 sa = -L * 0.36 * small, st = L * 0.24 * small;
    vec3 ca = normalize(c.xyz + vec3(sa, -dot(sa, c.xy) / face));
    vec3 ct = normalize(c.xyz + vec3(st, -dot(st, c.xy) / face));
    float bowl = smoothstep(1.0 + soft, 1.0 - soft, e);
    float away = smoothstep(1.0 + soft, 1.0 - soft, length(n - ca) / c.w);
    float toward = smoothstep(1.0 + soft, 1.0 - soft, length(n - ct) / c.w);
    float along = dot(qq - c.xy, L);
    float apron = smoothstep(1.42, 1.12, e);
    float tl = 0.5 - along / (2.68 * c.w);
    col = over(col, vec3(1.0), apron * 0.4 * k * clamp(1.0 - tl / 0.42, 0.0, 1.0));
    col = over(col, ${v3(INK.apron)}, apron * 0.3 * k * clamp((tl - 0.58) / 0.42, 0.0, 1.0));
    col = over(col, ${v3(INK.bowl)}, bowl * 0.16 * k);
    col = over(col, ${v3(INK.wall)}, bowl * (1.0 - away) * 0.62 * k);
    col = over(col, vec3(1.0), bowl * (1.0 - toward) * 0.55 * k);
    float crest = smoothstep(0.045 + soft * 0.6, 0.0, abs(e - 1.0));
    col = over(col, vec3(1.0), crest * 0.8 * k * clamp(along / small, 0.0, 1.0));
  }

  // The grain of the ground, down to the pixel.
  col = over(col, vec3(0.08, 0.09, 0.2), (1.02 - 1.9 * grain(m * 170.0 + 5.3)) * 0.2 * u_grain);
  col = over(col, vec3(1.0), (1.9 * grain(m * 170.0 + 41.9) - 1.0) * 0.2 * u_grain);

  // The light, which does not turn: the shade, the indigo that catches the far limb, the lit rim.
  col *= shade(length(qq - L * 0.55) / 1.6);
  float across = (1.0 - dot(qq, L)) * 0.5;
  float ga = mix(0.0, 0.16, clamp((dd - 0.78) / 0.15, 0.0, 1.0));
  ga = mix(ga, 0.5, clamp((dd - 0.93) / 0.07, 0.0, 1.0));
  vec3 glow = mix(${v3(INK.ring)}, ${v3(INK.limb)}, clamp((dd - 0.93) / 0.07, 0.0, 1.0));
  col = mix(col, 1.0 - (1.0 - col) * (1.0 - glow), ga * clamp((across - 0.35) / 0.5, 0.0, 1.0));
  float ra = mix(0.95, 0.55, clamp(across / 0.22, 0.0, 1.0));
  ra = mix(ra, 0.0, clamp((across - 0.22) / 0.26, 0.0, 1.0));
  col = over(col, vec3(1.0), ra * smoothstep(1.0 - u_rim - px, 1.0 - u_rim + px, d));

  gl_FragColor = mix(outside, vec4(col, 1.0), cover);
}`;

  /** The picture of random greys the noise reads: its green is its red moved by 37 across and 17 down, which is what lets one lookup blend two layers. */
  function noisePixels() {
    let a = 20261128;
    const next = () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    const red = new Uint8Array(256 * 256);
    for (let i = 0; i < red.length; i++) red[i] = Math.floor(next() * 256);
    const out = new Uint8Array(256 * 256 * 4);
    for (let y = 0; y < 256; y++) {
      for (let x = 0; x < 256; x++) {
        const i = (y * 256 + x) * 4;
        out[i] = red[y * 256 + x];
        out[i + 1] = red[((y - 17) & 255) * 256 + ((x - 37) & 255)];
        out[i + 3] = 255;
      }
    }
    return out;
  }

  const CONTEXT = { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: false, powerPreference: 'low-power' };
  /** Whether this GPU can run the shader: full precision, and room for the craters' list. */
  function fit(gl) {
    try {
      const precise = gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT);
      return !!precise && precise.precision >= 23 && gl.getParameter(gl.MAX_FRAGMENT_UNIFORM_VECTORS) >= CRATERS_IN_VIEW + 16;
    } catch (e) { return false; }
  }
  /** A software renderer draws this on the CPU at every frame: the still instead. */
  function software(gl) {
    let name = '';
    try {
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      name = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER) || '');
    } catch (e) { name = ''; }
    return /swiftshader|llvmpipe|softpipe|software|basic render/i.test(name);
  }
  const UNIFORMS = ['u_disc', 'u_top', 'u_turn', 'u_light', 'u_rim', 'u_fine', 'u_grain', 'u_seas', 'u_noise', 'u_craters[0]', 'u_count'];
  /*
   * THE PROGRAM BUILT WITHOUT WAITING FOR IT (9.2, measured by
   * scripts/measure-smooth.js): asking whether the shaders compiled waits for
   * the GPU to compile them, and the fragment shader took about 104 ms of the
   * page's main thread, in the shell and in Home at once as the window opened.
   * startProgram only hands the GPU the work; where KHR_parallel_shader_compile
   * is offered it is done off that thread, and programDone says when, never
   * waiting; finishProgram asks then. Without the extension, programDone says
   * yes at once and finishProgram waits, as makeProgram always did.
   */
  function startProgram(gl) {
    const make = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      return s;
    };
    const v = make(gl.VERTEX_SHADER, VERTEX), f = make(gl.FRAGMENT_SHADER, FRAGMENT);
    const p = gl.createProgram();
    gl.attachShader(p, v); gl.attachShader(p, f);
    gl.bindAttribLocation(p, 0, 'a_at');
    gl.linkProgram(p);
    return { p, v, f, par: gl.getExtension('KHR_parallel_shader_compile') };
  }
  function programDone(gl, h) {
    return !h.par || gl.getProgramParameter(h.p, h.par.COMPLETION_STATUS_KHR) !== false;
  }
  /** The program, its one triangle over the canvas and its uniforms' places, or null. */
  function makeProgram(gl) { return finishProgram(gl, startProgram(gl)); }
  function finishProgram(gl, h) {
    const { p, v, f } = h;
    for (const s of [v, f]) {
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) { console.warn('[sky] shader:', gl.getShaderInfoLog(s)); return null; }
    }
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) { console.warn('[sky] program:', gl.getProgramInfoLog(p)); return null; }
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const u = {};
    for (const n of UNIFORMS) u[n] = gl.getUniformLocation(p, n);
    return { p, buf, u, list: new Float32Array(CRATERS_IN_VIEW * 4) };
  }
  /** The map of the seas in one grey channel (R8 on WebGL 2, luminance on WebGL 1) and the picture of random greys, each its own texture. */
  function textures(gl, gl2, seas) {
    const make = (fill, wrapT) => {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
      fill();
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrapT);
      return t;
    };
    gl.activeTexture(gl.TEXTURE0);
    const sea = make(() => {
      if (gl2) gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, gl.RED, gl.UNSIGNED_BYTE, seas);
      else gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, gl.LUMINANCE, gl.UNSIGNED_BYTE, seas);
    }, gl.CLAMP_TO_EDGE);
    const noise = make(() => gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 256, 0, gl.RGBA, gl.UNSIGNED_BYTE, noisePixels()), gl.REPEAT);
    return { sea, noise };
  }
  /**
   * One frame of a view at a turn: f the canvas's size and the disc in it
   * (cx, cy, radius, in its own pixels from its top left), cull the window
   * in the disc's units the craters are chosen from.
   */
  function drawMoon(gl, pr, tex, v, angle, f, cull) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, f.width, f.height);
    gl.disable(gl.BLEND);
    gl.disable(gl.SCISSOR_TEST);
    gl.useProgram(pr.p);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex.sea);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, tex.noise);
    const u = pr.u;
    gl.uniform1i(u.u_seas, 0);
    gl.uniform1i(u.u_noise, 1);
    // A point of the screen's sphere to a point of the moon: back through how the view holds it, then round by the turn.
    const turn = times(spin(angle), v.back);
    gl.uniformMatrix3fv(u.u_turn, false, [turn[0][0], turn[1][0], turn[2][0], turn[0][1], turn[1][1], turn[2][1], turn[0][2], turn[1][2], turn[2][2]]);
    gl.uniform2f(u.u_light, v.L[0], v.L[1]);
    gl.uniform1f(u.u_rim, v.rim);
    gl.uniform3f(u.u_disc, f.cx, f.cy, f.radius);
    gl.uniform1f(u.u_top, f.height);
    // The finest grain is a little over two pixels across, whatever the size.
    const fineAt = (radius) => Math.log2(radius / 2.4 / 170) / Math.log2(2.07) + 1;
    const fine = fineAt(f.radius);
    gl.uniform1f(u.u_fine, Math.min(6, Math.max(1, fine)));
    // A disc too small even for the first octave (under 408 pixels across
    // its radius: the review's at 1x) has its grain fade as it would were
    // the site's moon drawn larger and made smaller, never finer than a
    // pixel at full strength; at every size the site draws it is the site's.
    // How strong is judged by the disc's size in CSS pixels where the caller
    // gives it (f.css), so a 2x screen shows the strength 1x does, only
    // sharper: by its device pixels the review's whole disc at 2x (500 to 650
    // of radius) had the grain at full strength in cells of about three
    // device pixels and read as static beside the site's limb (the
    // independent review of feat/9.2). Never stronger than by its device
    // pixels (a whole disc drawn under WHOLE_PX at 1x), so 1x is as it was.
    // A still (drawStill) is its own pixels.
    gl.uniform1f(u.u_grain, Math.min(1, Math.max(0, fineAt(f.css > 0 ? Math.min(f.css, f.radius) : f.radius))));
    const count = cratersIn(v, angle, cull, f.radius, pr.list);
    gl.uniform4fv(u['u_craters[0]'], pr.list);
    gl.uniform1i(u.u_count, count);
    gl.bindBuffer(gl.ARRAY_BUFFER, pr.buf);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /** The map of the seas, decoded off the main thread: a promise of it, or of null where it cannot be had. Once a document. */
  let seasImg = null;                  // decoded, or false where it cannot load
  let seasLoading = null;
  function loadSeas() {
    if (seasLoading) return seasLoading;
    seasLoading = new Promise((resolve) => {
      const src = assetUrl(SEAS);
      if (!src || typeof Image === 'undefined') { seasImg = false; resolve(null); return; }
      const img = new Image();
      img.decoding = 'async';
      const done = () => {
        seasImg = img.naturalWidth > 0 ? img : false;
        if (!seasImg) console.warn('[sky] the map of the moon\'s seas did not load');
        resolve(seasImg || null);
      };
      img.onload = () => { if (typeof img.decode === 'function') img.decode().then(done, done); else done(); };
      img.onerror = () => { seasImg = false; console.warn('[sky] the map of the moon\'s seas did not load'); resolve(null); };
      img.src = src;
    });
    return seasLoading;
  }

  /*
   * THE STILL: a view's picture, drawn by this same shader at the turn's
   * start (drawStill, by scripts/make-moon-sky.js), put up where the view's
   * part of the disc sits in host, fading in as it decodes. Nothing is drawn
   * here: it is a file. A host showing another view has its still changed.
   */
  function putStill(host, name) {
    const had = host.querySelector('img.sky-moon-img');
    if (had && had.dataset.view === name) return;
    if (had) had.remove();
    const s = VIEWS[name] && VIEWS[name].still;
    const src = s && stillUrl(name);
    if (!src || typeof document.createElement !== 'function') return;
    const img = document.createElement('img');
    img.className = 'sky-moon-img';
    img.dataset.view = name;
    img.alt = '';
    img.decoding = 'async';
    img.draggable = false;
    const pc = (x) => `${(x * 100).toFixed(4)}%`;
    img.style.position = 'absolute';
    img.style.left = pc(0.5 + DISC * s.x0);
    img.style.top = pc(0.5 + DISC * s.y0);
    img.style.width = pc(DISC * (s.x1 - s.x0));
    img.style.height = pc(DISC * (s.y1 - s.y0));
    img.style.pointerEvents = 'none';
    img.addEventListener('load', () => img.classList.add('ready'), { once: true });
    img.src = src;
    host.append(img);
  }

  /** A view's still drawn into canvas from the map of the seas (an image), for scripts/make-moon-sky.js; false where it cannot be. */
  function drawStill(canvas, name, seas) {
    const v = viewNamed(name);
    if (!v || !DATA || !canvas || typeof canvas.getContext !== 'function' || !seas) return false;
    const s = v.still;
    canvas.width = Math.round((s.x1 - s.x0) * s.r);
    canvas.height = Math.round((s.y1 - s.y0) * s.r);
    let gl = null;
    try { gl = canvas.getContext('webgl', Object.assign({}, CONTEXT, { preserveDrawingBuffer: true })); } catch (e) { gl = null; }
    if (!gl || !fit(gl)) return false;
    const pr = makeProgram(gl);
    if (!pr) return false;
    const tex = textures(gl, false, seas);
    drawMoon(gl, pr, tex, v, 0, { width: canvas.width, height: canvas.height, cx: -s.x0 * s.r, cy: -s.y0 * s.r, radius: s.r }, s);
    return true;
  }

  const still = () => document.documentElement.classList.contains('rec-still');
  // Mid match the shell is sealed (and no page is on screen): nothing is
  // set up then. Between matches while recording (the Recording view, a
  // page) html.rec-still holds it too (9.1, the owner's item 9: every loop
  // pauses while recording).
  const sealedHere = () => !!document.querySelector('.app.is-sealed');
  // A page of the main window (embed.js): never on screen mid match.
  const embeddedPage = () => document.documentElement.classList.contains('embedded');
  const reducedMotion = () => { try { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) { return false; } };
  const ambientOn = () => (window.Motion && typeof window.Motion.ambientOn === 'function' ? window.Motion.ambientOn() : document.visibilityState !== 'hidden' && !reducedMotion());
  const pageOut = () => {
    const c = document.documentElement.classList;
    return c.contains('page-armed') || c.contains('page-leaving') || document.visibilityState === 'hidden';
  };
  /** The view a host shows, as its CSS names it (--moon-view): Home's limb unless it says otherwise. */
  function viewOf(host) {
    let name = '';
    try { name = window.getComputedStyle(host).getPropertyValue('--moon-view').trim(); } catch (e) { name = ''; }
    return VIEWS[name] ? name : 'limb';
  }
  /** The six numbers of a CSS transform, or null for none. */
  function matrixOf(el) {
    if (typeof window.getComputedStyle !== 'function') return null;
    const t = window.getComputedStyle(el).transform;
    if (!t || t === 'none') return null;
    const flat = t.match(/^matrix\(([^)]+)\)$/);
    const deep = t.match(/^matrix3d\(([^)]+)\)$/);
    if (!flat && !deep) return { turned: true };
    const v = (flat || deep)[1].split(',').map(Number);
    const off = (x, want) => Math.abs(x - want) > 1e-6;
    // A slide alone moves it; anything else (a turn, a scale) is drawn whole.
    if (flat) return { e: v[4], f: v[5], turned: off(v[0], 1) || off(v[1], 0) || off(v[2], 0) || off(v[3], 1) };
    const turned = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 15].some((i) => off(v[i], i === 0 || i === 5 || i === 10 || i === 15 ? 1 : 0));
    return { e: v[12], f: v[13], turned };
  }
  /** An ancestor holding the moon at no opacity or out of the layout (the shell's sky off Home). */
  function hiddenAbove(host) {
    if (typeof window.getComputedStyle !== 'function') return false;
    for (let e = host, i = 0; e && e !== document.documentElement && i < 6; e = e.parentElement, i++) {
      const s = window.getComputedStyle(e);
      if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) return true;
    }
    return false;
  }
  /*
   * What of the disc and its halo this document draws, in the host's own CSS
   * pixels (x, y, w, h, from its top left; it may reach past the host's box,
   * as the halo does), at k canvas pixels to one, and the whole window in
   * the disc's units (cull), which the craters are chosen from. The host's
   * box against the window, any slide of its ancestors (the review's sky
   * follows the scroll) taken back so the part kept is the one at rest; in
   * the shell's document on Home only the bar's strip, which is all of it a
   * page leaves uncovered. Its edges are snapped out to the device's pixels,
   * so a canvas pixel is a screen pixel and the strip meets Home pixel for
   * pixel. The window of a page under the bar (Home) begins --bar above it.
   */
  function regionOf(host, sliding) {
    const S = host.offsetWidth || 0;
    if (S < 8) return null;
    const C = S / 2, R = S * DISC, reach = R * HALO;
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    // Drawn whole, the disc and its halo, at most WHOLE_PX across: a host
    // turned by CSS, or one sliding to a new place (the review's moon, from
    // the loading screen's place to the hero's, review.css .v-moon), whose
    // part in the window is not yet the part it will show.
    const whole = { x: C - reach, y: C - reach, w: 2 * reach, h: 2 * reach, k: Math.min(dpr, WHOLE_PX / (2 * reach)), S, cull: null };
    const own = matrixOf(host);
    if ((own && own.turned) || sliding) return whole;
    const r = host.getBoundingClientRect();
    let dx = 0, dy = 0;
    for (let e = host.parentElement; e && e !== document.documentElement; e = e.parentElement) {
      const m = matrixOf(e);
      if (m && !m.turned) { dx += m.e || 0; dy += m.f || 0; }
    }
    const left = r.left - dx, top = r.top - dy;
    const winW = window.innerWidth || 0, winH = window.innerHeight || 0;
    let bottom = winH;
    const bar = document.querySelector('.app.home-page:not(.is-sealed):not(.rec-view) > .bar');
    if (bar && host.closest('.sky')) bottom = Math.min(bottom, bar.getBoundingClientRect().bottom);
    const x0 = Math.floor(Math.max(0, left + C - reach) * dpr) / dpr, y0 = Math.floor(Math.max(0, top + C - reach) * dpr) / dpr;
    const x1 = Math.ceil(Math.min(winW, left + C + reach) * dpr) / dpr, y1 = Math.ceil(Math.min(bottom, top + C + reach) * dpr) / dpr;
    if (x1 - x0 < 1 || y1 - y0 < 1) return null;
    let above = 0;
    try { above = parseFloat(window.getComputedStyle(host).getPropertyValue('--bar')) || 0; } catch (e) { above = 0; }
    const cull = { x0: (-left - C) / R, x1: (winW - left - C) / R, y0: (-above - top - C) / R, y1: (winH - top - C) / R };
    return { x: x0 - left, y: y0 - top, w: x1 - x0, h: y1 - y0, k: dpr, S, cull };
  }

  /*
   * THE TURN BEGINS WITH THE APP (9.2). The site's moon begins at its view's
   * starting place as the page opens, the logo's coast in sight; by the wall
   * clock alone the app's opened anywhere in the turn, the far side's
   * highlands as often as not. So the shell says when the app began
   * (startTurn, once a launch) in localStorage, which every page of the app
   * shares (they are all file: pages), and every document turns from that
   * moment by the wall clock: Home, the bar's strip and the review stay in
   * step to the frame. A page that read the last launch's moment before the
   * shell wrote this one hears it (the storage event), and every document
   * reads it again every two seconds besides.
   */
  const TURN_KEY = 'occlara.sky.turn0';
  let turn0 = null, turnReadAt = 0;
  function begun() {
    const now = Date.now();
    if (turn0 === null || now - turnReadAt > 2000) {
      turnReadAt = now;
      try {
        const kept = Number(window.localStorage && window.localStorage.getItem(TURN_KEY));
        if (Number.isFinite(kept) && kept > 0) turn0 = kept;
      } catch (e) { /* no storage here: the moment this document knows, or the wall clock's own */ }
      if (turn0 === null) turn0 = 0;
    }
    return turn0;
  }
  /** The shell, as the app starts: the turn begins now, at each view's starting place. */
  function startTurn() {
    turn0 = Date.now() / 1000;
    turnReadAt = Date.now();
    try { if (window.localStorage) window.localStorage.setItem(TURN_KEY, String(turn0)); } catch (e) { /* kept in this document alone */ }
  }
  window.addEventListener('storage', (e) => { if (e.key === TURN_KEY) turnReadAt = 0; });
  // How many seconds the moon has turned: since the app began, by the wall
  // clock; a picture can hold it (window.__occlaraMoonTime, seconds of turning).
  const clock = () => (typeof window.__occlaraMoonTime === 'number' ? window.__occlaraMoonTime : Date.now() / 1000 - begun());

  /** The turning moon in host, or null where WebGL cannot draw it (the still stands in). */
  function glMoon(host) {
    if (!DATA) return null;
    const canvas = document.createElement('canvas');
    if (typeof canvas.getContext !== 'function') return null;
    // WebGL 2 keeps the grey map in a byte a texel (R8); WebGL 1 as luminance.
    let gl = null, gl2 = false;
    try {
      gl = canvas.getContext('webgl2', CONTEXT);
      gl2 = !!gl;
      if (!gl) gl = canvas.getContext('webgl', CONTEXT) || canvas.getContext('experimental-webgl', CONTEXT);
    } catch (e) { gl = null; }
    if (!gl) return null;
    // A context refused for this moon is let go at once, not left to the collector.
    const refuse = () => { try { const x = gl.getExtension('WEBGL_lose_context'); if (x) x.loseContext(); } catch (e) { /* gone */ } return null; };
    if (software(gl) || !fit(gl)) return refuse();
    // Handed to the GPU now, taken up by the setup once it is built (startProgram).
    let building = startProgram(gl);
    let pr = null;

    canvas.className = 'sky-moon-img sky-moon-gl';
    canvas.setAttribute('aria-hidden', 'true');
    canvas.style.position = 'absolute';
    canvas.style.pointerEvents = 'none';
    const st = { tex: null, baked: false, reg: null, view: viewOf(host), sliding: new Set(),
      raf: 0, bakeRaf: 0, last: 0, n: 0, park: 0, free: 0, shown: false, lost: false, failed: false };

    /** The setup waits: the shell sealed, or a match recorded (html.rec-still). */
    const held = () => sealedHere() || still();
    /** While it waits with nothing drawn, the still of its view stands in. */
    const standIn = () => { if (!st.baked && !st.shown) putStill(host, st.view); };

    /**
     * The two textures taken up, never while the shell is sealed and never
     * while a match is recorded (html.rec-still), between matches included
     * (the owner's item 9). Held, the still stands in, and the setup is taken
     * up where it stopped once the recording ends (the observer below: wake)
     * or the shell is unsealed (the shell lays it out again: wake). The map
     * of the seas is loaded first, once a document, off the main thread.
     */
    function bakeStep() {
      st.bakeRaf = 0;
      if (st.lost || st.baked) return;
      if (held()) { standIn(); return; }
      if (seasImg === false) { standIn(); return; }
      if (!seasImg) { loadSeas().then(() => wake()); return; }
      // The program as the GPU finishes it, asked again a frame later until then.
      if (!pr) {
        if (!programDone(gl, building)) { st.bakeRaf = requestAnimationFrame(bakeStep); return; }
        pr = finishProgram(gl, building);
        if (!pr) { fallBack(); return; }
      }
      st.tex = textures(gl, gl2, seasImg);
      st.baked = true;
      layout();
    }

    /** The GPU would not build the program: the still stands in for good, as where WebGL cannot draw. */
    function fallBack() {
      st.lost = true;
      st.failed = true;
      canvas.remove();
      refuse();
      putStill(host, viewOf(host));
    }

    /** A frame at the clock's turn. */
    function paint() {
      if (!st.baked || !st.reg || st.lost) return;
      const r = st.reg, v = viewNamed(st.view);
      const k = canvas.width / r.w, C = r.S / 2;
      drawMoon(gl, pr, st.tex, v, turnOf(v, clock()), { width: canvas.width, height: canvas.height, cx: (C - r.x) * k, cy: (C - r.y) * k, radius: r.S * DISC * k, css: r.S * DISC }, r.cull);
      if (!st.shown) {
        st.shown = true;
        // The still that stood in goes once the moon is up.
        for (const img of host.querySelectorAll('img.sky-moon-img')) img.remove();
        requestAnimationFrame(() => canvas.classList.add('ready'));
      }
    }

    /** The textures let go: a page out of sight for FREE_MS. Its last frame stands. */
    function release() {
      st.free = 0;
      if (st.lost || !st.baked || !embeddedPage() || document.visibilityState !== 'hidden') return;
      cancelAnimationFrame(st.raf); st.raf = 0;
      gl.deleteTexture(st.tex.sea); gl.deleteTexture(st.tex.noise);
      st.tex = null;
      st.baked = false;
    }
    function freeSoon() {
      // A check can shorten the wait (window.__occlaraMoonFreeMs), as a picture holds the clock.
      const ms = typeof window.__occlaraMoonFreeMs === 'number' ? window.__occlaraMoonFreeMs : FREE_MS;
      if (!st.free && st.baked && embeddedPage()) st.free = setTimeout(release, ms);
    }

    const moving = () => st.baked && !!st.reg && !st.lost && ambientOn() && !pageOut();
    function frame(now) {
      st.raf = 0;
      if (!moving()) return;
      if (now - st.last >= 1000 / FPS - 2) { st.last = now; paint(); }
      // Now and then: an ancestor that took it out of sight parks it.
      if (++st.n % FPS === 0 && hiddenAbove(host)) { park(); return; }
      st.raf = requestAnimationFrame(frame);
    }
    function park() {
      clearTimeout(st.park);
      st.park = setTimeout(() => { st.park = 0; if (!hiddenAbove(host)) wake(); else park(); }, 1000);
    }
    /** Back to work: the setup where it stopped, then the frames. Out of sight, the textures go in time. */
    function wake() {
      if (st.lost) return;
      if (document.visibilityState === 'hidden') freeSoon();
      else if (st.free) { clearTimeout(st.free); st.free = 0; }
      if (!st.baked) {
        if (held()) standIn();
        else if (!st.bakeRaf) st.bakeRaf = requestAnimationFrame(bakeStep);
        return;
      }
      if (st.raf || st.park) return;
      if (moving()) st.raf = requestAnimationFrame(frame);
    }
    function layout() {
      if (st.failed) { putStill(host, viewOf(host)); return; }
      if (st.lost) return;
      st.view = viewOf(host);
      // A still standing in follows the view (the shell's moon on Home, then on the Recording screen).
      if (!st.shown && host.querySelector('img.sky-moon-img')) putStill(host, st.view);
      const reg = regionOf(host, st.sliding.size > 0);
      st.reg = reg;
      if (!reg) { canvas.style.display = 'none'; return; }
      canvas.style.display = '';
      const bw = Math.max(1, Math.round(reg.w * reg.k)), bh = Math.max(1, Math.round(reg.h * reg.k));
      canvas.style.left = `${reg.x}px`; canvas.style.top = `${reg.y}px`;
      canvas.style.width = `${reg.w}px`; canvas.style.height = `${reg.h}px`;
      // A canvas sized again is cleared: with its textures let go, nothing stands until they are back.
      if ((canvas.width !== bw || canvas.height !== bh) && !st.baked) st.shown = false;
      if (canvas.width !== bw) canvas.width = bw;
      if (canvas.height !== bh) canvas.height = bh;
      paint();
      wake();
    }

    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      st.lost = true;
      cancelAnimationFrame(st.raf); cancelAnimationFrame(st.bakeRaf); clearTimeout(st.park); clearTimeout(st.free);
      st.raf = st.bakeRaf = st.park = st.free = 0;
    });
    canvas.addEventListener('webglcontextrestored', () => {
      if (st.failed) return;
      // Everything of the old context is gone, the program and the textures with it.
      st.lost = false;
      st.shown = false;
      st.tex = null;
      st.baked = false;
      pr = null;
      building = startProgram(gl);
      wake();
    });

    // The host sliding by its own transition (the review's moon moving from
    // the loading screen's place to the hero's): drawn whole while it moves,
    // and laid out again for where it stopped, or the part of it the window
    // cut where it began stays cut where it ends.
    const slide = (e) => {
      if (e.target !== host) return;
      if (e.type === 'transitionrun') st.sliding.add(e.propertyName); else st.sliding.delete(e.propertyName);
      layout();
    };
    for (const type of ['transitionrun', 'transitionend', 'transitioncancel']) host.addEventListener(type, slide);

    host.append(canvas);
    // While a match is recorded before it is ready, the still stands in: a picture, and no loop.
    if (held()) standIn();
    // The setup starts once the page is idle, after its own first paint.
    const begin = () => { if (!st.bakeRaf && !st.baked) wake(); };
    if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(begin, { timeout: 1500 }); else setTimeout(begin, 120);
    // stop() holds the frames, and the setup with them while a match is
    // recorded (a setup a hidden window held is taken up by wake, as before).
    const stop = () => {
      cancelAnimationFrame(st.raf); st.raf = 0;
      if (still()) { cancelAnimationFrame(st.bakeRaf); st.bakeRaf = 0; standIn(); }
    };
    return { layout, wake, stop };
  }

  /** The still alone, for good: where WebGL cannot draw the moon. It follows its host's view. */
  function stillMoon(host) {
    const layout = () => putStill(host, viewOf(host));
    return { layout, wake() {}, stop() {} };
  }

  // The moons of this document, by host.
  const moons = new Map();

  /**
   * The moon put into host: the turning moon where WebGL draws it, else the
   * still of its view. Asked again (a resize, the shell's state changing, a
   * page shown) it lays itself out again for what the window now shows. Mid
   * match (the shell sealed) nothing is set up: the still of the view goes
   * up alone, and the turning moon is set up the next time it is asked.
   */
  function moon(host) {
    if (!host) return;
    const had = moons.get(host);
    if (had) { had.layout(); return; }
    if (sealedHere()) { putStill(host, viewOf(host)); return; }
    const m = glMoon(host) || stillMoon(host);
    moons.set(host, m);
    m.layout();
  }

  // Each moon follows the window's size, ambient motion (a recording, the
  // window hidden, reduced motion) and its page coming back on screen.
  const all = () => [...moons.values()];
  let resized = 0;
  window.addEventListener('resize', () => { clearTimeout(resized); resized = setTimeout(() => { for (const m of all()) m.layout(); }, 150); });
  window.addEventListener('occlara-page-enter', () => { for (const m of all()) m.wake(); });
  document.addEventListener('visibilitychange', () => { for (const m of all()) m.wake(); });
  if (window.Motion && typeof window.Motion.onAmbient === 'function') {
    window.Motion.onAmbient((on) => { for (const m of all()) { if (on) m.wake(); else m.stop(); } });
  }
  // html.rec-still heard here as well: a setup a recording held is taken
  // up again as it ends even where ambient motion stays off (reduced motion).
  if (typeof MutationObserver === 'function') {
    let was = still();
    try {
      new MutationObserver(() => {
        const now = still();
        if (now === was) return;
        was = now;
        for (const m of all()) { if (now) m.stop(); else m.wake(); }
      }).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    } catch (e) { /* none */ }
  }

  window.OcclaraSky = Object.freeze({ stars, twinkles, moon, startTurn, drawStill, TURN_S, VIEWS: Object.freeze(Object.keys(VIEWS)) });
})();
