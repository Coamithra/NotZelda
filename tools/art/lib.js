// Pixel-art toolkit for the sprite-sheet generator. Plain Node, no dependencies.
"use strict";
const zlib = require("zlib");
const fs = require("fs");

const rgb = h => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const ramp = s => s.trim().split(/\s+/).map(rgb);          // dark -> light
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const mod = (a, n) => ((a % n) + n) % n;
const hash = (x, y = 0, s = 0) => {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(s | 0, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
const smooth = t => t * t * (3 - 2 * t);
// Value noise; px/py = lattice period so textures tile seamlessly
const noise = (x, y, s = 0, px = 1e6, py = px) => {
  const a = Math.floor(x), b = Math.floor(y), u = smooth(x - a), v = smooth(y - b);
  const h = (i, j) => hash(mod(i, px), mod(j, py), s);
  return (h(a, b) * (1 - u) + h(a + 1, b) * u) * (1 - v) + (h(a, b + 1) * (1 - u) + h(a + 1, b + 1) * u) * v;
};
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map(v => (v + .5) / 16 - .5);
const bay = (x, y) => BAYER[(y & 3) * 4 + (x & 3)];
const pick = (r, v) => r[clamp(Math.floor(v * r.length), 0, r.length - 1)];
const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));

class Buf {
  constructor(w, h) { this.w = w; this.h = h; this.d = new Uint8Array(w * h * 4); }
  set(x, y, c, a = 255) {
    x = Math.round(x); y = Math.round(y);
    if (!c || x < 0 || y < 0 || x >= this.w || y >= this.h) return this;
    const i = (y * this.w + x) * 4;
    this.d[i] = c[0]; this.d[i + 1] = c[1]; this.d[i + 2] = c[2]; this.d[i + 3] = a;
    return this;
  }
  clear(x, y) { if (x >= 0 && y >= 0 && x < this.w && y < this.h) this.d[(y * this.w + x) * 4 + 3] = 0; }
  has(x, y) { return x >= 0 && y >= 0 && x < this.w && y < this.h && this.d[(y * this.w + x) * 4 + 3] > 0; }
  get(x, y) { const i = (y * this.w + x) * 4; return [this.d[i], this.d[i + 1], this.d[i + 2]]; }
  a(x, y) { return this.has(x, y) ? this.d[(y * this.w + x) * 4 + 3] : 0; }
  rect(x, y, w, h, c, a) { for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.set(x + i, y + j, c, a); return this; }
  each(f) { for (let y = 0; y < this.h; y++) for (let x = 0; x < this.w; x++) f(x, y); return this; }
  blit(src, x, y) { src.each((i, j) => { const a = src.a(i, j); if (a) this.set(x + i, y + j, src.get(i, j), a); }); return this; }
  clone() { const b = new Buf(this.w, this.h); b.d.set(this.d); return b; }
  flip() { const b = new Buf(this.w, this.h); this.each((x, y) => { const a = this.a(x, y); if (a) b.set(this.w - 1 - x, y, this.get(x, y), a); }); return b; }
  rot() { const b = new Buf(this.h, this.w); this.each((x, y) => { const a = this.a(x, y); if (a) b.set(this.h - 1 - y, x, this.get(x, y), a); }); return b; } // 90 cw
  crop(x, y, w, h) { const b = new Buf(w, h); b.each((i, j) => { const a = this.a(x + i, y + j); if (a) b.set(i, j, this.get(x + i, y + j), a); }); return b; }
  shift(dx, dy, y0 = 0, y1 = this.h) { // move rows y0..y1 by dx,dy
    const b = new Buf(this.w, this.h);
    this.each((x, y) => { const a = this.a(x, y); if (a && !(y >= y0 && y < y1)) b.set(x, y, this.get(x, y), a); });
    this.each((x, y) => { const a = this.a(x, y); if (a && y >= y0 && y < y1) b.set(x + dx, y + dy, this.get(x, y), a); });
    return b;
  }
  outline(c, a = 255) {
    const p = [];
    this.each((x, y) => { if (!this.has(x, y) && (this.has(x - 1, y) || this.has(x + 1, y) || this.has(x, y - 1) || this.has(x, y + 1))) p.push([x, y]); });
    p.forEach(q => this.set(q[0], q[1], c, a)); return this;
  }
  map(f) { this.each((x, y) => { const a = this.a(x, y); if (a) { const r = f(this.get(x, y), x, y, a); if (r === null) this.clear(x, y); else this.set(x, y, r, r[3] === undefined ? a : r[3]); } }); return this; }
}

// Shared palette for pixel maps. `.` = transparent.
const INK = "#2b1a33";
const PAL = {
  o: INK, h: "#8a5230", H: "#b87842", d: "#5c3027", s: "#f6cf9f", t: "#d99a75", c: "#f0a184", e: "#2b1a33",
  R: "#f2705e", r: "#d23c48", q: "#8f2347", b: "#6b3f2a", y: "#ffd76a", Y: "#fff3c4", p: "#3f55a8", P: "#6480d2",
  k: "#5a3428", K: "#8d5a3c", W: "#fbf4e0", w: "#c9bdb4", v: "#8b7c8c", x: "#ff5148", B: "#7a4a96", f: "#ffffff",
  g: "#c08a3a", G: "#8a5a2c", m: "#8f97b4", M: "#cdd3e4", n: "#5b5f82", l: "#7fc255", L: "#c6de70", i: "#2f7d52",
};
function spr(rows, over = {}, w) {
  const p = { ...PAL, ...over }, W = w || Math.max(...rows.map(r => r.length)), b = new Buf(W, rows.length);
  rows.forEach((r, y) => [...r].forEach((ch, x) => {
    if (ch === "." || ch === " ") return;
    if (!p[ch]) throw new Error("unknown colour key " + ch + " in " + r);
    b.set(x, y, rgb(p[ch]));
  }));
  return b;
}
// Mirror a left half into a full map. `shade` swaps keys on the right side so light stays top-left.
const mir = (half, shade = {}) => { const w = Math.max(...half.map(r => r.length)); return half.map(r => { r = r.padStart(w, "."); return r + [...r].reverse().map(c => shade[c] || c).join(""); }); };

// Sculpt: layered shaded ellipsoids. part = {x,y,rx,ry,c:ramp,z,h,p,k,amb,t}
//   z base depth, h bulge, p superellipse power, k shading strength, t texture fn(x,y)->offset
function sculpt(w, h, parts, opt = {}) {
  const b = new Buf(w, h), D = new Float32Array(w * h).fill(-99), I = new Int16Array(w * h).fill(-1);
  const L = opt.light || [-.52, -.68, .52];
  parts.forEach((q, id) => {
    const pw = q.p || 2, rot = q.a || 0, ca = Math.cos(rot), sa = Math.sin(rot);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const ox = x + .5 - q.x, oy = y + .5 - q.y, dx = (ox * ca + oy * sa) / q.rx, dy = (-ox * sa + oy * ca) / q.ry;
      const d = Math.abs(dx) ** pw + Math.abs(dy) ** pw; if (d >= 1) continue;
      if (q.clip && !q.clip(x, y)) continue;
      const nz = Math.sqrt(1 - d), z = (q.z || 0) + nz * (q.h === undefined ? 3 : q.h), i = y * w + x;
      if (z <= D[i]) continue;
      D[i] = z; I[i] = id;
      const nx = (dx * ca - dy * sa), ny = (dx * sa + dy * ca);
      const l = nx * L[0] + ny * L[1] + nz * L[2];
      const v = (q.amb === undefined ? .42 : q.amb) + l * (q.k === undefined ? .52 : q.k) + bay(x, y) * (q.di === undefined ? .06 : q.di) + (q.t ? q.t(x, y, dx, dy) : 0);
      b.set(x, y, pick(q.c, clamp(v, 0, .999)));
    }
  });
  if (opt.inner !== false) { // contour where a nearer part overlaps a farther one
    const marks = [];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x; if (I[i] < 0) continue;
      for (const [a, c] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) {
        const X = x + a, Y = y + c; if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
        const j = Y * w + X; if (I[j] < 0 || I[j] === I[i]) continue;
        if (parts[I[i]].nl || parts[I[j]].nl) continue;
        if (D[j] - D[i] > (opt.gap || 1.2)) { marks.push([x, y]); break; }
      }
    }
    marks.forEach(([x, y]) => b.set(x, y, parts[I[y * w + x]].c[0]));
  }
  if (opt.outline !== null) b.outline(rgb(opt.outline || INK));
  return b;
}

// Minimal PNG writer (RGBA8)
const CRC = (() => { const t = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc = b => { let c = 0xffffffff; for (const v of b) c = CRC[(c ^ v) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function png(buf) {
  const raw = Buffer.alloc((buf.w * 4 + 1) * buf.h);
  for (let y = 0; y < buf.h; y++) Buffer.from(buf.d.buffer, y * buf.w * 4, buf.w * 4).copy(raw, y * (buf.w * 4 + 1) + 1);
  const chunk = (t, d) => { const o = Buffer.alloc(12 + d.length); o.writeUInt32BE(d.length, 0); o.write(t, 4, "latin1"); d.copy(o, 8); o.writeUInt32BE(crc(o.subarray(4, 8 + d.length)), 8 + d.length); return o; };
  const hd = Buffer.alloc(13); hd.writeUInt32BE(buf.w, 0); hd.writeUInt32BE(buf.h, 4); hd[8] = 8; hd[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", hd), chunk("IDAT", zlib.deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}
const writePng = (file, buf) => fs.writeFileSync(file, png(buf));

module.exports = { rgb, ramp, clamp, mod, hash, noise, bay, pick, mix, smooth, Buf, INK, PAL, spr, mir, sculpt, png, writePng };
