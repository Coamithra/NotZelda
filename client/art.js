// ---------------------------------------------------------------------------
// ART — sprite-sheet loader and low-level drawing helpers.
// Sheets live in client/art/*.png, the atlas in art_data.js (both built by
// tools/art/build.js). Everything is authored at 1 px = 1/16 tile and scaled
// up with nearest-neighbour at draw time.
// ---------------------------------------------------------------------------
const UI_FONT = '"Jersey 10", "Fira Mono", Consolas, monospace';

const ART = (() => {
  const img = {};
  let loaded = 0;
  const readyCallbacks = [];

  function loadSheet(name, attempt) {
    const im = new Image();
    im.onload = () => {
      img[name] = im;
      if (++loaded === ART_SHEETS.length) readyCallbacks.splice(0).forEach(fn => fn());
    };
    im.onerror = () => {
      // Flaky mobile connection: retry with backoff instead of leaving the world blank
      if (attempt < 6) setTimeout(() => loadSheet(name, attempt + 1), 400 * (attempt + 1));
      else console.error("Could not load art sheet", name);
    };
    im.src = `/art/${name}.png?v=${ART_VERSION}`;
  }
  ART_SHEETS.forEach(name => loadSheet(name, 0));

  const isReady = () => loaded === ART_SHEETS.length;
  const onReady = fn => { if (isReady()) fn(); else readyCallbacks.push(fn); };
  const has = key => Object.prototype.hasOwnProperty.call(ART_ATLAS, key);
  const frames = key => (has(key) ? ART_ATLAS[key].f.length : 0);

  function makeCanvas(w, h) {
    const c = document.createElement("canvas");
    c.width = w; c.height = h;
    return c;
  }

  /** Draw frame `i` of `key` at screen position (x, y) = tile corner, `S` screen px per art px.
      opts: flip (mirror horizontally around the 16px tile, or opts.span px), raw (ignore anchor). */
  function draw(ctx, key, i, x, y, S, opts) {
    const e = ART_ATLAS[key];
    if (!e || !img[e.s]) return;
    const f = e.f[((i % e.f.length) + e.f.length) % e.f.length];
    const ax = opts && opts.raw ? 0 : e.ax, ay = opts && opts.raw ? 0 : e.ay;
    ctx.imageSmoothingEnabled = false;
    if (opts && opts.flip) {
      const span = opts.span || 16;
      ctx.save();
      ctx.translate(Math.round(x + (span - ax) * S), Math.round(y + ay * S));
      ctx.scale(-1, 1);
      ctx.drawImage(img[e.s], f[0], f[1], f[2], f[3], 0, 0, f[2] * S, f[3] * S);
      ctx.restore();
    } else {
      ctx.drawImage(img[e.s], f[0], f[1], f[2], f[3],
        Math.round(x + ax * S), Math.round(y + ay * S), f[2] * S, f[3] * S);
    }
  }

  // Extracted single frames (and recoloured variants), cached as canvases
  const cache = new Map();
  function cached(id, build) {
    let c = cache.get(id);
    if (!c) {
      if (cache.size > 400) cache.clear();
      c = build();
      cache.set(id, c);
    }
    return c;
  }
  function frameCanvas(key, i) {
    return cached(`${key}#${i}`, () => {
      const e = ART_ATLAS[key], f = e.f[i % e.f.length], c = makeCanvas(f[2], f[3]);
      c.getContext("2d").drawImage(img[e.s], f[0], f[1], f[2], f[3], 0, 0, f[2], f[3]);
      return c;
    });
  }
  /** Greyscale sprite multiplied by a colour (projectiles, player arrows). */
  function tinted(key, i, color) {
    return cached(`${key}#${i}#${color}`, () => {
      const src = frameCanvas(key, i), c = makeCanvas(src.width, src.height), g = c.getContext("2d");
      g.drawImage(src, 0, 0);
      g.globalCompositeOperation = "multiply"; g.fillStyle = color; g.fillRect(0, 0, c.width, c.height);
      g.globalCompositeOperation = "destination-in"; g.drawImage(src, 0, 0);
      return c;
    });
  }
  /** Solid silhouette, used for hit and hurt flashes. */
  function silhouette(src, id, color) {
    return cached(`sil#${id}#${color}`, () => {
      const c = makeCanvas(src.width, src.height), g = c.getContext("2d");
      g.drawImage(src, 0, 0);
      g.globalCompositeOperation = "source-in"; g.fillStyle = color; g.fillRect(0, 0, c.width, c.height);
      return c;
    });
  }

  /** Nine-slice a sprite into a rectangle given in screen px. `b` = border in art px. */
  function nine(ctx, key, x, y, w, h, b, S) {
    const e = ART_ATLAS[key];
    if (!e || !img[e.s]) return;
    const [sx, sy, sw, sh] = e.f[0], B = b * S;
    x = Math.round(x); y = Math.round(y); w = Math.round(w); h = Math.round(h);
    ctx.imageSmoothingEnabled = false;
    const cols = [[0, b, 0, B], [b, sw - 2 * b, B, w - 2 * B], [sw - b, b, w - B, B]];
    const rows = [[0, b, 0, B], [b, sh - 2 * b, B, h - 2 * B], [sh - b, b, h - B, B]];
    for (const [v, vh, dy, dh] of rows) for (const [u, uw, dx, dw] of cols) {
      if (dw > 0 && dh > 0) ctx.drawImage(img[e.s], sx + u, sy + v, uw, vh, x + dx, y + dy, dw, dh);
    }
  }

  /** Text with a dark pixel outline. ctx.font must be set. */
  function outlined(ctx, text, x, y, color, outline, width) {
    ctx.lineJoin = "round";
    ctx.lineWidth = width || 4;
    ctx.strokeStyle = outline || "#1c1230";
    ctx.strokeText(text, x, y);
    ctx.fillStyle = color;
    ctx.fillText(text, x, y);
  }

  // -------------------------------------------------------------------------
  // Automatic pass for AI-generated sprites and tiles, which arrive as flat
  // [colorKey, x, y, w, h] rects: adds an outline, top-left light and
  // bottom-right shade, and rounds hard corners so they sit next to drawn art.
  // -------------------------------------------------------------------------
  const INK = [43, 26, 51];
  function parseColor(c) {
    if (typeof c !== "string") return [136, 136, 136];
    if (c[0] === "#") {
      let h = c.slice(1);
      if (h.length < 6) h = [...h.slice(0, 3)].map(q => q + q).join("");
      const n = parseInt(h.slice(0, 6), 16);
      return Number.isNaN(n) ? [136, 136, 136] : [n >> 16 & 255, n >> 8 & 255, n & 255];
    }
    const m = c.match(/[\d.]+/g);
    return m && m.length >= 3 ? m.slice(0, 3).map(Number) : [136, 136, 136];
  }
  function rasterize(layers, colors, size, margin, base) {
    const n = size + margin * 2, px = new Array(n * n).fill(null);
    if (base) for (let i = 0; i < px.length; i++) px[i] = base;
    for (const [key, x, y, w, h] of layers || []) {
      const col = parseColor((colors && colors[key]) || (typeof PALETTE !== "undefined" && PALETTE[key]) || key);
      for (let j = Math.round(y); j < Math.round(y + h); j++) for (let i = Math.round(x); i < Math.round(x + w); i++) {
        const X = i + margin, Y = j + margin;
        if (X >= 0 && Y >= 0 && X < n && Y < n) px[Y * n + X] = col;
      }
    }
    return { n, px };
  }
  function toCanvas(n, px) {
    const c = makeCanvas(n, n), g = c.getContext("2d"), id = g.createImageData(n, n);
    px.forEach((p, i) => { if (p) { id.data[i * 4] = p[0]; id.data[i * 4 + 1] = p[1]; id.data[i * 4 + 2] = p[2]; id.data[i * 4 + 3] = 255; } });
    g.putImageData(id, 0, 0);
    return c;
  }
  const lighten = (c, k) => c.map((v, i) => v + (255 - v) * [.38, .34, .2][i] * k);
  const darken = (c, k) => c.map((v, i) => v * (1 - [.4, .42, .22][i] * k));
  const SPRITE_MARGIN = 2;
  function shadeSprite(layers, colors, size) {
    const { n, px } = rasterize(layers, colors, size, SPRITE_MARGIN);
    const at = (x, y) => (x >= 0 && y >= 0 && x < n && y < n ? px[y * n + x] : null);
    const same = (x, y, c) => { const q = at(x, y); return !!q && q[0] === c[0] && q[1] === c[1] && q[2] === c[2]; };
    const out = new Array(n * n).fill(null);
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      let c = at(x, y);
      if (!c) continue;
      const lum = (c[0] + c[1] + c[2]) / 3, l = at(x - 1, y), r = at(x + 1, y), u = at(x, y - 1), d = at(x, y + 1);
      const corner = [l, r, u, d].filter(Boolean).length === 2 && ((!l && !u) || (!r && !u));
      if (corner && lum > 45 && same(x, y + 1, c) && (same(x + 1, y, c) || same(x - 1, y, c)) && (same(x + 1, y + 1, c) || same(x - 1, y + 1, c))) continue;
      let k = 0;
      if (!u || !l) k += 1;
      if (!d || !r) k -= 1;
      if (k === 0 && same(x, y - 1, c) && same(x, y - 2, c) && same(x, y - 3, c)) k = -.5;
      if (lum > 45 || Math.max(...c) > 150) c = k > 0 ? lighten(c, k) : k < 0 ? darken(c, -k) : c;
      out[y * n + x] = c;
    }
    const edge = [];
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      if (out[y * n + x]) continue;
      if ((x > 0 && out[y * n + x - 1]) || (x < n - 1 && out[y * n + x + 1]) || (y > 0 && out[(y - 1) * n + x]) || (y < n - 1 && out[(y + 1) * n + x])) edge.push(y * n + x);
    }
    edge.forEach(i => { out[i] = INK; });
    return toCanvas(n, out);
  }
  /** 16x16 tile from a rect recipe. Solid tiles get a lit top edge; both get gentle texture. */
  function shadeTile(recipe) {
    const colors = recipe.colors || {}, base = parseColor(colors.base || "#888");
    const { n, px } = rasterize(recipe.layers, colors, 16, 0, base);
    const out = px.map((c, i) => {
      const x = i % n, y = (i / n) | 0, u = y > 0 ? px[i - n] : c, l = x > 0 ? px[i - 1] : c, d = y < n - 1 ? px[i + n] : c;
      const diff = q => q[0] !== c[0] || q[1] !== c[1] || q[2] !== c[2];
      let k = ((x * 7 + y * 13 + x * y) % 11 === 0 ? .14 : 0);
      if (diff(u) || diff(l)) k += .45;
      if (diff(d)) k -= .4;
      return k > 0 ? lighten(c, k) : k < 0 ? darken(c, -k) : c;
    });
    return toCanvas(n, out);
  }

  return { img, isReady, onReady, has, frames, draw, frameCanvas, tinted, silhouette, nine, outlined, cached, makeCanvas, shadeSprite, shadeTile, SPRITE_MARGIN };
})();
