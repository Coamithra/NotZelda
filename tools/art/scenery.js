// Walls (autotiled) and everything that stands on the ground.
// Each entry: { frames:[Buf], ax, ay } with ax/ay = sprite top-left relative to its tile's top-left.
"use strict";
const { Buf, spr, mir, ramp, rgb, pick, bay, clamp, hash, noise, sculpt, INK, mix } = require("./lib");
const O = {}, WALL = {};
const reg = (k, frames, ax, ay, o = {}) => { O[k] = { frames: Array.isArray(frames) ? frames : [frames], ax, ay, ...o }; };
const put = (b, rows, x, y, pal) => b.blit(spr(rows, pal), x, y);

// ---- walls --------------------------------------------------------------------
// cap[mask] for mask bits N1 E2 S4 W8 = neighbour is also wall. face[ends] ends: 1=left open, 2=right open.
// Four variants of every cap so long runs don't stamp the same 16 px. The lip above the face is drawn by scene.js.
function wall(name, o) {
  const cap = [], face = [], FH = o.face;
  for (let v = 0; v < 4; v++) for (let m = 0; m < 16; m++) {
    const b = new Buf(16, 16), nN = m & 1, nE = m & 2, nW = m & 8;
    // depth of the ragged edge; always 1 at tile ends so neighbouring segments meet
    const dep = (q, a) => !o.rough ? 0 : q < 2 || q > 13 ? 1 : Math.floor(noise(q / 3, m * 4 + v, a) * o.rough);
    const inside = (x, y) => !(!nN && y < dep(x, 5) || !nW && x < dep(y, 6) || !nE && x > 15 - dep(y, 7));
    const out = (x, y) => (y < 0 ? !nN : x < 0 ? !nW : x > 15 ? !nE : y > 15 ? false : !inside(x, y));
    b.each((x, y) => {
      if (!inside(x, y)) return;
      let c = o.top(x, y, m, v);
      if (out(x - 1, y) || out(x + 1, y) || out(x, y - 1) || out(x, y + 1)) c = rgb(o.ink);
      else if (out(x - 2, y) || out(x - 3, y) || out(x, y - 2) || out(x, y - 3)) c = rgb(o.hi);
      else if (out(x + 2, y) || out(x + 3, y)) c = rgb(o.lo);
      b.set(x, y, c);
    });
    cap.push(b);
  }
  for (let e = 0; e < 4; e++) { const v = []; for (let k = 0; k < 4; k++) { const b = new Buf(16, FH); b.each((x, y) => {
    let c = o.wall(x, y, k); if (o.sink && y >= FH - o.sink) c = mix(c, rgb(o.ink), .28); if (y === FH - 1) c = mix(c, rgb(o.ink), .6);
    const j = o.rough ? Math.floor(noise(y / 3, e + k, 6) * o.rough * .8) : 0;
    if (e & 1 && x < j || e & 2 && x > 15 - j) return; if (e & 1 && x === j || e & 2 && x === 15 - j) c = rgb(o.ink); else if (e & 2 && x > 12 - j) c = mix(c, rgb(o.ink), .3); b.set(x, y, c); }); v.push(b); } face.push(v); }
  WALL[name] = { cap, face, raise: o.raise, fh: FH, lip: o.lip, ink: o.ink };
}
const bricks = (R, joint, bw, bh, seed, o = {}) => (x, y, k) => {
  const row = Math.floor(y / bh), X = x + (row & 1) * (bw >> 1), u = X % bw, v = y % bh, id = Math.floor((X % 16) / bw) + row * 4;
  const mossy = o.drip ? y < noise((x + k * 16) / 2.2, 1, seed + 4) * 9 - 2.6 : o.moss && noise((x + k * 16) / 3.4, y / 4, seed + 4) > o.moss[0];
  if (mossy) return pick(ramp(o.moss[1]), hash(x + k * 16, y, seed) * .5 + (y < 2 || v === 0 ? .45 : .2));
  if (v === bh - 1 || u === 0) return rgb(joint);
  if (o.holes && row > 0 && hash(id, k, seed + 9) > .84) return rgb(v === 0 ? "#2b2540" : o.holes);
  return pick(R, .18 + hash(id, k, seed) * .5 + (v === 0 ? .28 : 0) - y / 60);
};
const speck = (R, seed, sx = 4, sy = 4) => { const r = ramp(R); return (x, y, m, v) => pick(r, noise((x + v * 16) / sx, y / sy, seed, 64 / sx, 16 / sy) * .8 + hash((x + v * 16) >> 1, y >> 1, seed) * .2); };
wall("dungeon", { raise: 4, face: 12, sink: 6, ink: "#171029", hi: "#8f84aa", lo: "#4a3f6c", lip: "#c2b6cf", top: speck("#282044 #2f264d #392f5a", 201), wall: bricks(ramp("#3a3058 #463b68 #564a7a #766a99"), "#251d40", 8, 4, 202) });
wall("temple", { raise: 4, face: 12, sink: 5, ink: "#0b2038", hi: "#7fcdc4", lo: "#235a74", lip: "#a4e2cf", top: speck("#143a58 #194664 #205470", 211), wall: bricks(ramp("#174052 #1b4d62 #246578 #358590"), "#0f2f47", 8, 6, 212, { drip: 1, moss: [0, "#24806a #46a878 #8fd890"] }) });
wall("stone", { raise: 4, face: 12, sink: 2, ink: "#3a3152", hi: "#efe8de", lo: "#8d849b", lip: "#fbf5e8", top: (x, y, m, v) => ((m & 10) ? x === [3, 11, 7, 14][v] : y === [4, 12, 8, 14][v]) ? rgb("#a59cab") : pick(ramp("#beb6bc #cdc6c6"), noise((x + v * 16) / 6, y / 5, 221, 16, 4) * 1.1), wall: (x, y, k) => k === 2 && noise(x / 3, y / 3, 226) > .66 ? pick(ramp("#5a8a5c #7fae68"), hash(x, y, 227)) : y === 0 ? rgb("#cfc8c9") : bricks(ramp("#7a7190 #8e859d #a59cab #bfb7bd"), "#5b5273", 8, 4, 222)(x, y, k) });
wall("wood", { raise: 4, face: 12, ink: "#3a2030", hi: "#c98c54", lo: "#5a3430", lip: "#eab878", top: (x, y, m, v) => { const side = (m & 5) && (m & 10) !== 10, a = side ? x : y, z = side ? y : x + v * 16, q = a & 7; return q === 7 ? rgb("#4b2a2c") : pick(ramp("#5f382f #6e4236 #7d4d3b"), hash(a >> 3, 1, 231) * .5 + noise(z / 6, a / 2, 232) * .5); }, wall: (x, y, k) => { if (k === 0 && x > 5 && x < 11) return rgb(x === 6 || x === 10 ? "#4f2c2c" : x === 7 ? "#b57a4e" : "#96603f"); if (y < 2) return rgb(y ? "#5c3430" : "#a9693f"); if (y > 9) return rgb(y === 10 ? "#a9693f" : "#6b3d32"); const u = x & 3; return u === 3 ? rgb("#4f2c2c") : pick(ramp("#744334 #85503a #966042"), hash(x >> 2, k, 233) * .7 + (u === 0 ? .3 : 0)); } });
wall("ruins", { raise: 5, face: 13, sink: 3, rough: 2.6, ink: "#3a3452", hi: "#f4eee2", lo: "#958ea2", lip: "#fbf5e8", top: (x, y, m, v) => v === 1 && noise(x / 4, y / 4, 241 + (m & 3), 4, 4) > .56 ? pick(ramp("#3f8a4b #5fa952 #93cf5f"), hash(x, y, 242)) : pick(ramp("#beb6bc #ccc5c6 #dad3cf"), noise((x + v * 16) / 5.33, y / 5.33, 243, 12, 3) * .8 + hash((x + v * 16) >> 2, y >> 2, 244) * .3), wall: bricks(ramp("#6b6480 #7f7890 #9a93a2 #bab2b6"), "#524a6b", 8, 4, 245, { holes: "#3a3452", moss: [.7, "#2f7a4a #55a450 #8ccb5b"] }) });
// rock faces: a few broad facets with one ledge, not hair-thin streaks
const crag = (R, dark, seed) => (x, y, k) => { const X = x + k * 16, w = X + noise(X / 6, y / 5, seed + 2) * 3, s = noise(w / 4.6, y / 11, seed), e = noise((w + 1.6) / 4.6, y / 11, seed); const v = .5 + (s - e) * 3.4 + (s - .5) * .34 - y * .02 + (y < 7 ? .07 : -.05); if (y > 1 && Math.abs(s - .4) < .02) return rgb(dark); if (y === 7 && noise(X / 4, 3, seed + 3) > .42) return rgb(dark); return pick(R, clamp(v, 0, .99)); };
const rockTop = (cols, seed) => { const r = ramp(cols), pts = Array.from({ length: 20 }, (_, i) => [(i % 5 + hash(i, seed)) * 12.8, ((i / 5 | 0) + hash(i, seed, 1)) * 4, hash(i, seed, 2)]); return (x, y, m, k) => { const X = x + k * 16; let d1 = 99, d2 = 99, v = 0; for (const [px, py, h] of pts) for (const ox of [-64, 0, 64]) for (const oy of [-16, 0, 16]) { const dx = X - px - ox, dy = y - py - oy, d = Math.hypot(dx * .8, dy * 1.25); if (d < d1) { d2 = d1; d1 = d; v = h * .5 - dx * .02 - dy * .035; } else if (d < d2) d2 = d; } return d2 - d1 < .7 ? r[0] : pick(r, clamp(.42 + v, .26, .99)); }; };
wall("rock", { raise: 7, face: 15, sink: 2, rough: 3.4, ink: "#332b48", hi: "#f0eae2", lo: "#918894", lip: "#fbf5ea", top: rockTop("#a89ea6 #b9afb4 #cac1c2 #dcd5d0", 251), wall: crag(ramp("#4b4362 #5d5572 #726a86 #8b839b #a39ba8"), "#3b3352", 252) });
wall("cave", { raise: 7, face: 15, sink: 2, rough: 3.4, ink: "#1c1430", hi: "#84708c", lo: "#43365a", lip: "#a38da0", top: rockTop("#33284a #3b2f53 #45385d #524468", 261), wall: (x, y, k) => y > 12 && hash((x + k * 16) >> 1, 3, 266) > .62 ? rgb(y === 13 ? "#786685" : "#4b3d60") : crag(ramp("#3b2f50 #4b3d60 #5f4f72 #786685 #97839a"), "#2b213f", 262)(x, y, k) });
wall("cliff", { raise: 6, face: 14, sink: 2, rough: 3, ink: "#3c2836", hi: "#f0d3a0", lo: "#9a6a50", lip: "#f7e2b8", top: rockTop("#b98a62 #c79a6d #d5ab7b #e3bf90", 271), wall: (x, y, k) => { const X = x + k * 16, q = y + noise(X / 6, 1, 273) * 2.4, edges = [2, 7, 10, 14, 19], b = edges.findIndex(e => q < e), top = b ? edges[b - 1] : 0; if (x === 4 + k * 2 && q > 3 && q < 9 || x === 13 - k && q > 8) return rgb("#7a4c42"); if (edges[b] - q < 1) return rgb("#6e4540"); return q - top < 1 ? rgb("#dba878") : pick(ramp("#8a5a48 #a06c50 #b67f5a #cb966a"), hash(b, k, 274) * .6 + noise(X / 3, y / 4, 275) * .4); } });

// ---- trees --------------------------------------------------------------------
const BARK = ramp("#4a2b30 #6e4438 #96623f #b98050");
function broad(seed, cols, ink, o = {}) {
  const R = ramp(cols), b = new Buf(34, 42), cx = 16.5, bl = [];
  for (let y = 27; y < 40; y++) for (let x = 9; x < 25; x++) { const w = y > 37 ? 5.4 : y > 35 ? 4 : 3.2; if (Math.abs(x - cx) < w) b.set(x, y, pick(BARK, .85 - (x - cx + w) / (2 * w) * .8 - (y < 31 ? .4 : 0) + ((x * 3 + y) % 5 === 0 ? -.15 : 0))); }
  for (let i = 0; i < 11; i++) { const a = i / 11 * 6.283 + hash(i, seed) * .7, r = i < 8 ? 8.6 : 3; bl.push([cx + Math.cos(a) * r * 1.08, 15.5 + Math.sin(a) * r * .94, 5.2 + hash(i, seed, 3) * 1.8, i < 8 ? 0 : 3]); }
  bl.push([cx - 2, 12, 7.6, 3]); if (o.wide) bl.push([cx - 6.4, 9.6, 5.6, 1], [cx + 6, 9.2, 5.4, 1]);
  if (o.low) bl.forEach(q => { q[1] += 3; });
  for (let y = 0; y < 34; y++) for (let x = 0; x < 34; x++) { let best = -9, l = 0; for (const [bx, by, r, z] of bl) { const dx = x - bx, dy = y - by, q = r * r - dx * dx - dy * dy; if (q > 0) { const zz = Math.sqrt(q) + z + dy * .25; if (zz > best) { best = zz; l = (-dx * .5 - dy * .75 + Math.sqrt(q) * .45) / r; } } } if (best > -9) { const g = (16 - y) * .017 - (x - cx) * .008, cl = (hash(x >> 1, (y + (x >> 1 & 1)) >> 1, seed) - .5) * .34; b.set(x, y, pick(R, .42 + l * .3 + g + cl)); } }
  for (let i = 0; i < 5; i++) { const x = cx + 1 + hash(i, seed, 21) * 9 | 0, y = 14 + hash(i, seed, 22) * 12 | 0; if (b.has(x - 2, y) && b.has(x + 3, y + 1)) put(b, ["d..d", ".dd."], x - 1, y, { d: cols.split(" ")[0] }); } // gaps between leaf clusters
  return b.outline(rgb(ink));
}
function pine(seed, cols, ink, sq = 0) {
  const R = ramp(cols), b = new Buf(34, 46), cx = 16.5;
  for (let y = 36; y < 44; y++) for (let x = 11; x < 23; x++) { const w = y > 41 ? 4 : 2.6; if (Math.abs(x - cx) < w) b.set(x, y, pick(BARK, .8 - (x - cx + w) / (2 * w) * .8 - (y < 39 ? .3 : 0))); }
  const tiers = [[25, 38, 12.5], [16, 30, 10.5], [8, 21, 8], [1, 13, 5.2]].map(([a, z, w], t) => [a + sq * (t + 1) / 4 * 1.2, z + sq * t / 4, w + (sq ? 1.2 : 0)]);
  tiers.forEach(([y0, y1, w], t) => { for (let y = y0; y <= y1; y++) for (let x = 0; x < 34; x++) { const u = (y - y0) / (y1 - y0), hw = w * (.12 + u * .88), dx = (x - cx) / hw, tooth = Math.abs(((x + seed * 2 + t * 3) % 5) - 2); if (Math.abs(dx) > 1 || y > y1 - tooth * .9 - Math.abs(dx) * 1.5) continue; const v = .62 - dx * .24 - u * .22 + (hash(x >> 1, y >> 1, seed + t) - .5) * .28 - (u < .3 && t < 3 ? .3 : 0) + (y >= y1 - tooth * .9 - Math.abs(dx) * 1.5 - 1.2 ? .1 : 0) + (dx < -.72 ? .2 : 0); b.set(x, y, pick(R, clamp(v, 0, .99))); } });
  return b.outline(rgb(ink));
}
const LG = "#17403f #1d5a49 #2e7b4a #539f4d #8cc258 #c6de70", LF = "#12363c #164a45 #226647 #3b844a #68a650 #86b862", LP = "#123240 #17474a #1f6150 #3a7f56 #6aa562 #a2c874";
reg("tree", [1, 2, 3].map(s => broad(s, LG, "#132c38", { low: s === 2 })), -9, -25, { sh: [8, 14, 13, 5] });
reg("tree_forest", [4, 5, 6].map(s => broad(s, LF, "#0f2634", { low: s === 5 })), -9, -25, { sh: [8, 14, 13, 5] });
reg("pine", [1, 2].map(s => pine(s, LP, "#0f2634", s === 2 ? 6 : 0)), -9, -29, { sh: [8, 14, 11, 4] });
reg("tree_autumn", [7, 8, 9].map(s => broad(s, "#5a2c30 #8a3f36 #bb5a3a #e08544 #f4b45a #fbdc8a", "#38202e", { wide: 1, low: s === 9 })), -9, -25, { sh: [8, 14, 13, 5] });
function dead(seed) {
  const b = new Buf(46, 40), R = ramp("#3d2f42 #5b4854 #7d6668 #a08a80");
  const limb = (x, y, a, len, w, d) => { for (let i = 0; i < len; i++) { a += (hash(i + d * 31, seed, d) - .5) * .32; if (Math.sin(a) > -.12) a = Math.cos(a) > 0 ? -.2 : -2.94; x += Math.cos(a); y += Math.sin(a); const last = w * .56 <= .7, ww = Math.max(0, w * (1 - i / len * .5) * (last ? Math.min(1, (len - i) / 4) : 1)); for (let q = -ww; q <= ww; q += .5) { const px = x - Math.sin(a) * q, py = y + Math.cos(a) * q; b.set(px, py, pick(R, .62 - (px - x) / (ww + .6) * .3 - (py - y) / (ww + .6) * .15 + ((i * 3 + d) % 7 === 0 ? -.2 : 0))); } } if (w > .7) { limb(x, y, a - .55 - hash(d, seed, 9) * .4, len * .72, w * .56, d * 2 + 1); limb(x, y, a + .55 + hash(d, seed, 8) * .4, len * .7, w * .56, d * 2 + 2); } };
  limb(23, 38, -1.57 + (hash(1, seed) - .5) * .3, 12, 3, 0); limb(22.5, 27, -2.7, 7, 1.1, 40); limb(23.5, 29, -.45, 6, 1, 50);
  for (const [x, y] of [[18, 38], [17, 39], [19, 37], [27, 37], [28, 38], [29, 39], [18, 39], [28, 39]]) b.set(x, y, R[1]);
  put(b, ["ooo", "ooo", ".o."], 22, 29, { o: "#2b1f36" });
  return b.outline(rgb("#33283c"));
}
reg("dead", [1, 2, 3, 4].map(dead), -15, -24, { sh: [8, 14, 9, 3] });

// ---- boulders, cactus, flowers, tall grass --------------------------------------
function rock(seed, cols, ink, o = {}) {
  const w = 22, h = 20, b = new Buf(w, h), R = ramp(cols), fc = [], f2 = seed & 1;
  for (let i = 0; i < 7; i++) fc.push([3 + hash(i, seed) * 15, 3 + hash(i, seed, 1) * 13, hash(i, seed, 2) * .3 - .15]);
  b.each((x, y) => {
    const dx = (x - 10.5) / (8.7 + hash(seed, 1)), dy = (y - 10.5) / (y < 10 ? 8.6 : 7.4), an = Math.atan2(dy, dx), lump = 1 + (noise(an * 1.6 + 9, seed, 17) - .5) * .5;
    if (Math.abs(dx) ** 2.6 + Math.abs(dy) ** 2.6 >= lump || Math.abs(dy) > .97 || Math.abs(dx) > .96) return;
    if (f2 ? x - y > 11.5 : x + y < 8) return;                       // one chipped shoulder
    if (y > 16 && Math.abs(x - 10.5) > 7.5) return;                 // sits flat on the ground
    let m = 99, f = 0; for (const q of fc) { const d = Math.hypot(x - q[0], (y - q[1]) * 1.2); if (d < m) { m = d; f = q[2] + (10.5 - q[0]) * .022 + (9 - q[1]) * .035; } }
    b.set(x, y, pick(R, .5 + f - dx * .16 - dy * .12 - (dx + dy > .95 ? .2 : 0)));
  });
  const top = x => { for (let y = 0; y < h; y++) if (b.has(x, y)) return y; return -1; };
  if (o.moss) { const G = ramp(o.moss); for (let x = 3; x < 13 + seed; x++) { const t = top(x); if (t < 0) continue; const d = 2 + Math.round(noise(x / 2.4, seed, 19) * 2.4) + (hash(x, seed, 20) > .78 ? 2 : 0); for (let q = 0; q < d; q++) if (b.has(x, t + q)) b.set(x, t + q, G[q === 0 ? 2 : q < d - 1 ? 1 : 0]); } }
  if (o.crack) { let x = 12 - seed, y = 6; for (let i = 0; i < 6; i++) { b.set(x, y, R[0]); y++; if (hash(i, seed, 23) > .45) x += f2 ? 1 : -1; } }
  if (o.rim) for (let x = 3; x < 12; x++) { const t = top(x); if (t >= 0) b.set(x, t, rgb(o.rim)); }
  return b.outline(rgb(ink));
}
const RK = (k, c, i, o) => reg(k, [1, 2, 3, 4].map(s => rock(s, c, i, o)), -3, -3, { sh: [10, 15, 11, 4] });
RK("boulder", "#4c4562 #6d6783 #928da3 #b9b5bf #e0dcd6", "#2f2842", { moss: "#3f8a4b #6db352 #a4d45f" });
RK("boulder_sand", "#7a4f48 #a06c50 #c48f63 #e0b480 #f6dba8", "#4a2c36");
RK("boulder_cave", "#352b4a #4b3e60 #675878 #867490 #aa97a8", "#1c1430", { rim: "#aa97a8" });
RK("boulder_grey", "#5a5264 #7d7582 #a59da2 #cfc8c4 #efeae2", "#2f2842", { crack: 1 });
function cactus(seed) {
  const b = new Buf(22, 30), R = ramp("#1d5b52 #2b8159 #4ea85c #8fd06c"), sp = rgb("#f3f0b8");
  const col = (cx, y0, y1, r) => { for (let y = y0; y <= y1; y++) for (let x = 0; x < 22; x++) { const d = Math.abs(x - cx), rr = y - y0 < r ? Math.sqrt(Math.max(0, r * r - (r - (y - y0) - .5) ** 2)) : r; if (d < rr) b.set(x, y, (Math.round(x - cx) === -1 || Math.round(x - cx) === 2) && (y + (x > cx ? 2 : 0)) % 4 === 0 ? sp : pick(R, .6 - (x - cx) / r * .42)); } };
  let fl = -1; const y0 = 4 + Math.floor(hash(seed, 7) * 5), arms = seed !== 8;
  if (seed % 5 < 2) { b.each((x, y) => { const dx = (x - 10.5) / 8.4, dy = (y - 20) / 8; if (dx * dx + dy * dy < 1 && y < 28) b.set(x, y, x % 5 === 1 && y % 4 === 0 ? sp : pick(R, .62 - dx * .35 - dy * .25 - (x % 3 === 1 ? .12 : 0))); }); fl = 10; }
  else { const f = hash(seed, 1) > .5 ? 1 : -1; col(10.5, y0, 27, 3.4 + hash(seed, 8) * .6); if (arms) for (let i = 0; i < 5; i++) for (let j = 0; j < 3; j++) { b.set(10.5 + f * (3 + i * .8), 17 + j, R[1]); b.set(10.5 - f * (3 + i * .8), 20 + j, R[1]); } if (arms) { col(10.5 + f * 7, 10, 19, 2.2); col(10.5 - f * 6.8, 14, 22, 2.1); } if (hash(seed, 2) > .5 || !arms) fl = y0 - 1; }
  b.outline(rgb("#17363d")); if (fl > 0) put(b, [".oooo.", "oppppo", "opwwpo", ".PPPP."], 7, fl - 2, { o: "#5a1f44", p: "#ff9fb0", w: "#fff0c8", P: "#f0577a" }); return b;
}
reg("cactus", [2, 3, 4, 5, 7, 8].map(cactus), -3, -14, { sh: [9, 14, 9, 3] });
const FLOWERS = { r: ["#ff7a6b", "#d23c55"], y: ["#ffe27a", "#e8a53a"], w: ["#ffffff", "#cfd8f0"], p: ["#f7a3d0", "#c45aa8"], b: ["#9db8ff", "#5f78d8"] };
function flowers(seed, kinds) { // full blooms and smaller buds, none cut by the tile edge
  const b = new Buf(16, 16), P = [[1, 1], [9, 0], [5, 5], [11, 7], [1, 10], [7, 10]];
  P.forEach(([x0, y0], i) => { if (hash(i, seed) < .16) return; const x = Math.min(11, x0 + Math.floor(hash(i, seed, 1) * 3)), y = Math.min(10, y0 + Math.floor(hash(i, seed, 2) * 2)), [c, d] = FLOWERS[kinds[(i + seed * 2 + Math.floor(hash(i, seed, 3) * 2)) % kinds.length]]; put(b, hash(i, seed, 4) < .36 ? ["....", ".cc.", ".dd.", "..g.", ".lg."] : [".cc.", "cyyc", "cyyd", ".dd.", "lg.l", ".lg."], x, y, { c, d, y: "#fff0a8", g: "#2c7a4a", l: "#3c9350" }); });
  return b;
}
reg("flowers", [1, 2, 3, 4].map(s => flowers(s, "rywp")), 0, 0, { flat: 1 }); reg("flowers_cool", [5, 6, 7].map(s => flowers(s, "wbp")), 0, 0, { flat: 1 });
// Tall grass: clear tapering blades over a dense foot. cut: 1 = patch ends on the left, 2 = on the right
const SWAY = [-1, 0, 2, 1];
function tall(seed, sway, cols, cut = 0, tips = 9) {
  const b = new Buf(20, 18), R = ramp(cols), x1 = cut & 1 ? 5 : 1, x2 = cut & 2 ? 14 : 18;
  for (let x = x1; x <= x2; x++) { const h = 3 + Math.floor(hash(x, seed, 5) * 3) - (cut & 1 && x < 7 || cut & 2 && x > 12 ? 1 : 0); for (let k = 0; k < h; k++) b.set(x, 17 - k, R[k < 2 ? 0 : 1]); }
  for (let i = 0; i < 9; i++) {
    const x0 = 1 + i * 2 + hash(i, seed) * 1.2; if (x0 < x1 - 1 || x0 > x2) continue;
    const hh = 8 + hash(i, seed, 1) * 6, ln = (hash(i, seed, 2) - .5) * 5, by = 17 - Math.floor(hash(i, seed, 6) * 2); let px = null;
    for (let k = 0; k < hh; k++) { const u = k / hh, x = Math.round(x0 + ln * u * u + sway * u ** 3), t = Math.min(R.length - 1, 1 + Math.floor(u * (R.length - 1) + .15)), c = t === R.length - 1 && i % 9 >= tips ? R[t - 1] : R[t]; b.set(x, by - k, c); if (u < .5) b.set(x + 1, by - k, R[Math.max(0, t - 1)]); if (px !== null && Math.abs(px - x) > 1) b.set((px + x) >> 1, by - k, c); px = x; }
  }
  return b;
}
for (const [k, c, tips] of [["tall", "#1f6a48 #368a4a #63b050 #9fd35c #d6ee88"], ["tall_dry", "#7a6a42 #a08a4a #c4ac5a #e4cf7c #fbf0b4"], ["tall_grave", "#34524c #4c6e58 #6c8a62 #94aa72 #c4cf98", 3]]) reg(k, [0, 1, 2, 3].flatMap(cut => [0, 1, 2].flatMap(s => SWAY.map(w => tall(s + 5, w, c, cut, tips)))), -2, -6, { anim: 4 });
reg("reeds", [0, 1, 2, 3].flatMap(cut => [0, 1, 2].flatMap(s => SWAY.map(w => { const b = new Buf(20, 22).blit(tall(s + 15, w, "#33503c #4a6a42 #6d8a4c #97a85a #c6c878", cut), 0, 4); [4, 9, 14].forEach((x, i) => { if (cut & 1 && i === 0 || cut & 2 && i === 2) return; const top = [2, 0, 4, 1, 5][(i * 2 + s) % 5], X = x + Math.round(w * .6); for (let y = top + 5; y < 20; y++) b.set(Math.round(x + (X - x) * (1 - (y - top) / 20)) + 1, y, rgb("#6d8a4c")); put(b, [".o.", "oko", "oko", "oKo", ".o."], X, top, { o: "#33241f", k: "#7d4d32", K: "#a86c42" }); }); return b; }))), -2, -10, { anim: 4 });

// ---- graveyard & fences -----------------------------------------------------------
const GSP = { o: "#2f2842", W: "#d6d0d2", w: "#aaa3b0", v: "#817a92", d: "#5d5674", l: "#7a976c", i: "#4c6b5e" };
reg("grave", [
  ["....oooooo....", "..ooWWWWwwoo..", ".oWWWwwwwwvvo.", ".oWwwwwwwwvvo.", "oWWwddddddwvvo", "oWwwwwwwwwwvvo", "oWwwwddddwwvvo", "oWwwwwwwwwwvvo", "oWwwwwwwwwvvvo", "oWlwwwwwwwvvvo", "olllwwwwwvvlvo", "ollilwwwvvllio", "oooooooooooooo"],
  [".....oooo.....", ".....oWwo.....", ".oooooWwooooo.", ".oWWWWWwwwwvo.", ".owwwwwwvvvvo.", ".oooooWwooooo.", ".....oWvo.....", ".....oWvo.....", ".....oWvo.....", "...oooWvooo...", "..oWWwwwvvvo..", ".olwwwwwvvvlo.", ".oooooooooooo."],
  ["...oo.........", "..oWWoo..oo...", ".oWWwwwooWwo..", ".oWwwwwwowwvo.", "oWWwwdwwwowvvo", "oWwwddwwwwdvvo", "oWwwwdddwwwvvo", "oWwwwwwwdwvvvo", "oWwdddwwwwvvvo", "oWwwwwwwwwvvvo", "olwwwwwwwvvvlo", "olilwwwvvvliio", "oooooooooooooo"]].map((r, k) => { const b = spr(r, GSP); return k === 1 ? b.shift(1, 0, 0, 7) : b; }), 1, 0, { sh: [9, 13, 8, 3] });
{ // iron fence: post in the middle, rails toward connected neighbours. mask N1 E2 S4 W8
  const f = [], P = { o: "#1f1830", m: "#5b5f82", M: "#9aa2c4", k: "#3b3a5e" };
  for (let m = 0; m < 16; m++) {
    const b = new Buf(16, 24), bar = x => put(b, [".M.", "MmM", ...Array(10).fill(".m.")], x - 1, 8, P);
    const rail = (x0, x1) => { for (const y of [12, 18]) for (let x = x0; x < x1; x++) { b.set(x, y, rgb(P.M)); b.set(x, y + 1, rgb(P.k)); } };
    if (m & 8) { rail(0, 8); bar(3); } if (m & 2) { rail(8, 16); bar(12); }
    if (m & 5) { const a = m & 1 ? 0 : 10, z = m & 4 ? 24 : 16; b.rect(6, a, 1, z - a, rgb("#c4cae0")); b.rect(7, a, 1, z - a, rgb(P.m)); b.rect(8, a, 1, z - a, rgb(P.k)); } // side view: one long rail
    if ((m & 10) === 10 && !(m & 5)) bar(7); else put(b, [".MM.", "MmmM", ".mm.", ...Array((m & 5) && !(m & 10) ? 9 : 12).fill("Mmmk"), "kkkk"], 6, (m & 5) && !(m & 10) ? 9 : 6, P);
    f.push(b.outline(rgb(P.o)));
  } reg("fence", f, 0, -8, { mask: 1 });
}

// ---- interior furniture -------------------------------------------------------------
{
  const b = new Buf(16, 18); // anvil on a stump
  put(b, ["..oooooooooooo..", ".oWWWWWWWWWwwo..", "oWMMMMMMMMmmmmo.", "ommmmmmmmmnnnnno", ".oonnnnnnnnnooo.", "...oonnnnnoo....", "....ommnno......".padEnd(16, "."), "...ommmnnno.....", "..onnnnnnnnno...", "..ooooooooooo...", "..oKKkkkkkkbo...", "..oKkkbkkbkbo...", "..oKkkkkkkkbo...", "...ooooooooo...."], 0, 3); reg("anvil", b, 0, -3, { sh: [8, 13, 8, 3] });
  // tables: variant (mug + candle, plate + bread, bare) + 3 * mask of joined neighbours (1 left, 2 right)
  reg("table", [0, 1, 2, 3].flatMap(m => [0, 1, 2].map(v => { const t = new Buf(18, 20), L = m & 1 ? 0 : 1, E = m & 2 ? 17 : 16;
    if (!(m & 1)) { t.rect(2, 13, 3, 6, rgb("#5e362b")); t.rect(2, 13, 1, 6, rgb("#8a5236")); } if (!(m & 2)) { t.rect(13, 13, 3, 6, rgb("#5e362b")); t.rect(13, 13, 1, 6, rgb("#8a5236")); }
    t.each((x, y) => { if (x < L || x > E || y < 3 || y > 14 || (y === 3 || y === 14) && (x === 1 && !(m & 1) || x === 16 && !(m & 2))) return; t.set(x, y, y > 12 ? rgb("#5e362b") : y === 12 || y === 3 ? rgb("#e6b878") : (y - 3) % 3 === 2 ? rgb("#8f5638") : pick(ramp("#b0733f #c4854c #d69a5c"), hash(x >> 2, y / 3 | 0, 7) * .6 + .3 - x * .015)); });
    t.outline(rgb(INK)); if (m & 1) for (let y = 4; y < 14; y++) t.clear(0, y); if (m & 2) for (let y = 4; y < 14; y++) t.clear(17, y);
    if (v === 0) { put(t, ["oooo.", "oWWWo.", "oyygoo", "oyygyo", "oyyyoo", ".ooo."], 3, 5); put(t, [".f.", ".F.", ".W.", ".W.", "WWW", "ooo"], 11, 5, { F: "#ffb14a", f: "#fff0b8" }); }
    if (v === 1) { put(t, [".oooo.", "oWWWWo", "oWttwo", ".oooo."], 2, 6, { t: "#c9704a" }); put(t, [".oooo.", "oyyyKo", "oKKKko", ".oooo."], 10, 7, { y: "#ecc07a", K: "#c98a4c", k: "#96603f" }); }
    return t; })), -1, -4, { sh: [8, 13, 9, 3] });
  // pew: mask of joined neighbours (1 left, 2 right) drops the shared ends
  reg("pew", [0, 1, 2, 3].map(m => { const p = new Buf(16, 18); put(p, ["oooooooooooooooo", "oHHHHHHHHHHHHHHo", "ohhhhhhhhhhhhhho", "ohdhhhdhhhdhhhdo", "ohhhhhhhhhhhhhho", "oddddddddddddddo", "oHHHHHHHHHHHHHHo", "ohhhhhhhhhhhhhho", "ohhhhhhhhhhhhhho", "oddddddddddddddo", "odhossssssssohdo", "odhossssssssohdo", "oooo........oooo"], 0, 4, { h: "#a4683f", H: "#d79a5c", d: "#6b3f2f", s: "#2a1b30" });
    if (m & 1) { for (let y = 5; y < 14; y++) p.set(0, y, p.get(2, y)); p.rect(0, 14, 4, 2, rgb("#2a1b30")); p.rect(0, 16, 4, 1, null); for (let x = 0; x < 4; x++) p.clear(x, 16); } if (m & 2) { for (let y = 5; y < 14; y++) p.set(15, y, p.get(13, y)); p.rect(12, 14, 4, 2, rgb("#2a1b30")); for (let x = 12; x < 16; x++) p.clear(x, 16); } return p; }), 0, -3, { sh: [8, 12, 8, 2] });
}
// hearth: 4 flame frames per mask of joined neighbours (1 left, 2 right): one wide fireplace, not separate ovens
reg("hearth", [0, 1, 2, 3].flatMap(m => [0, 1, 2, 3].map(k => {
  const b = new Buf(16, 28), S = ramp("#5b5273 #7a7190 #a59cab #cdc6c6"), a = m & 1 ? 0 : 3, z = m & 2 ? 16 : 13;
  b.each((x, y) => { if (y > 25) return; if (y < 4) b.set(x, y, y === 0 ? rgb("#3a3152") : y < 3 ? rgb("#efe8de") : rgb("#8d849b")); else { const r = (y - 4) >> 2, X = x + (r & 1) * 4; b.set(x, y, (y - 4) % 4 === 3 || X % 8 === 0 ? rgb("#4d4466") : pick(S, .3 + hash(X >> 3, r, 301) * .5)); } });
  b.each((x, y) => { if (y > 8 && y < 26 && x >= a && x < z && (y > 10 || (a === 0 || x > a) && (z === 16 || x < z - 1))) b.set(x, y, y > 23 ? rgb("#4d2f3a") : rgb("#24172e")); });
  if (!(m & 1)) b.rect(0, 0, 1, 26, rgb("#3a3152")); if (!(m & 2)) b.rect(15, 0, 1, 26, rgb("#3a3152"));
  b.rect(0, 26, 16, 1, rgb("#8d849b")); b.rect(0, 27, 16, 1, rgb("#3a3152")); // hearthstone
  put(b, [".KkkkkkkkK.", "KkkKkkkKkkk", ".bbkkbbkkb."], 3, 22, { K: "#a86c42", k: "#7d4d32", b: "#4a2b30" }); flameInto(b, 7.5, 22, 1.15, k, 2); return b; })), 0, -11, { anim: 4 });
function flameInto(b, x0, y0, s, k, seed, cols = "#fff6cf #ffe07a #ffb03e #f36b34 #b93344") { const F = ramp(cols), t = k / 4 * 6.283, tiny = s < 1, h = Math.round(12 * s), w = 5 * s; for (let j = 0; j < h; j++) { const u = j / h, sw = Math.sin(t + j * .7 + seed) * u * 1.8, hw = w * (j === 0 ? .42 : u < .25 ? .65 + u * 1.4 : 1 - (u - .25) / .75) * (.88 + .12 * Math.sin(t * 2 + seed + j)); for (let i = -Math.ceil(w); i <= w; i++) { const d = Math.abs(i + .5 - sw); if (d < hw) b.set(x0 + i + .5, y0 - j, pick(F, Math.min(tiny ? .78 : 1, d / hw * .62 + u * .42))); } } b.set(x0 + Math.sin(k * 2 + seed) * 3, y0 - h - 2 - k, F[1]); }
const flames = (s, w, h, cols) => [0, 1, 2, 3].map(k => { const b = new Buf(w, h); flameInto(b, w / 2 - .5, h - 1, s, k, 1, cols); return b; });

// ---- stairs, bridge ------------------------------------------------------------------
// Up: treads narrow and brighten toward the top, between side walls. Down: treads sink into a black hole.
function stairs(up, cols, edge, ink) {
  const b = new Buf(16, 16), R = ramp(cols), I = rgb(ink), E = rgb(edge);
  b.each((x, y) => {
    if (x === 0 || x === 15 || y === 15 || (up && y === 0)) return b.set(x, y, I);
    if (up) {
      const s = 4 - Math.floor((y - 1) / 3), inset = 1 + (s >> 1), v = (y - 1) % 3;                 // s: 0 bottom .. 4 top
      if (x <= inset) return b.set(x, y, x === inset ? I : R[2]); if (x >= 15 - inset) return b.set(x, y, x === 15 - inset ? I : R[0]);
      const c = v === 0 ? E : v === 1 ? R[3] : R[1]; return b.set(x, y, mix(I, c, (.62 + s * .095) * (x > 12 - inset ? .82 : 1)));
    }
    if (y === 14 || x === 1 || x === 14) return b.set(x, y, x === 14 ? R[1] : E);                    // lit rim on three sides
    if (y < 6) return b.set(x, y, I); const v = (y - 6) % 2, dep = .25 + (y - 6) / 8 * .7; b.set(x, y, mix(I, v ? R[1] : R[3], dep));
  });
  return b;
}
for (const [k, c, e, i] of [["wood", "#8a5a44 #b07a50 #c9985f #e0b478", "#fbe3ae", "#3a2030"], ["stone", "#6a6282 #8d859a #aba3af #c6bec0", "#f3eee6", "#2b2344"], ["temple", "#1f5a74 #2f7890 #4395a4 #6fb8b8", "#bdf0dc", "#0b2038"]]) { reg("stairs_up_" + k, stairs(1, c, e, i), 0, 0, { flat: 1 }); reg("stairs_down_" + k, stairs(0, c, e, i), 0, 0, { flat: 1 }); }
reg("plinth", (() => { const b = new Buf(22, 22); b.each((x, y) => { if ((x < 1 || x > 20) && (y < 1 || y > 20)) return; b.set(x, y, y > 18 ? rgb("#5b5273") : y === 18 ? rgb("#2f2842") : x === 0 || x === 21 || y === 0 ? rgb("#d6d0d2") : (x + (y >> 3 & 1) * 5) % 10 === 0 || y % 8 === 0 ? rgb("#857d94") : rgb("#9f96a5")); }); for (let x = 0; x < 22; x += 2) b.set(x, 21, rgb("#dff7f1")); return b; })(), -3, -2, { flat: 1 }); // stone footing for stairs that stand in water
reg("bridge_end", [0, 1, 2, 3].map(k => { // N, S, W, E: end board and two posts
  const b = new Buf(22, 24), post = (x, y) => put(b, [".oo.", "oKko", "oKko", "oKko", "oKko", "oKko", "oddo", ".oo."], x, y, { K: "#d79a5c", k: "#a4683f", d: "#5a3430" }), y = k ? 17 : 5;
  if (k < 2) { b.rect(3, y + 1, 16, 2, rgb("#5a3430")); post(1, y - 4); post(17, y - 4); } else { const x = k === 2 ? 3 : 17; b.rect(x, 6, 2, 16, rgb("#5a3430")); post(x - 1, 1); post(x - 1, 15); } return b; }), -3, -6, { flat: 1 });
{ const v = []; // vertical-travel bridge: mask 1 = left rail, 2 = right rail; horizontal versions follow
  for (let m = 0; m < 4; m++) { const b = new Buf(16, 16), R = ramp("#8d5a3c #a56c46 #bb8152 #d29a62"); b.each((x, y) => { const p = y >> 2; b.set(x, y, y % 4 === 3 ? rgb("#5a3430") : pick(R, .15 + hash(p, m, 311) * .4 + (y % 4 === 0 ? .35 : 0) + noise(x / 4, p, 312) * .15)); if ((x === 4 || x === 11) && y % 4 === 1) b.set(x, y, rgb("#5a3430")); }); if (m & 1) put(b, Array(16).fill("oKbo"), 0, 0, { o: INK, K: "#d79a5c", b: "#7d4d32" }); if (m & 2) put(b, Array(16).fill("oKbo"), 12, 0, { o: INK, K: "#d79a5c", b: "#7d4d32" }); v.push(b); }
  const h = v.map((x, m) => { const b = new Buf(16, 18), R = ramp("#8d5a3c #a56c46 #bb8152 #d29a62"); b.each((x, y) => { if (y > 15) return; const p = x >> 2; b.set(x, y, x % 4 === 3 ? rgb("#5a3430") : pick(R, .15 + hash(p, m, 313) * .4 + (x % 4 === 0 ? .3 : 0) + noise(p, y / 4, 314) * .15)); }); const rl = y => { for (let x = 0; x < 16; x++) ["#2b1a33", "#d79a5c", "#7d4d32", "#2b1a33"].forEach((c, i) => b.set(x, y + i, rgb(c))); }; if (m & 1) rl(0); if (m & 2) { rl(12); b.rect(0, 16, 16, 2, rgb("#5a3430")); } return b; });
  reg("bridge", [...v, ...h], 0, 0, { flat: 1 }); }

// ---- dungeon set ------------------------------------------------------------------------
const PLR = ramp("#40385c #5d5181 #7d72a0 #a298bb #cfc6d6");
reg("pillar", [0, 1, 2].map(v => { const b = new Buf(18, 26); b.each((x, y) => { const cx = 8.5, w = y < 5 ? 8 : y < 7 ? 7 : y > 21 ? 8.2 : y > 19 ? 7 : 5.8; if (Math.abs(x - cx) >= w || y > 24 || y < 1) return; if (y < 5) { const q = ((x - cx) / 8) ** 2 + ((y - 3) / 2.4) ** 2; if (y < 3 && q > 1) return; if (q < .82) return b.set(x, y, rgb(x < 7 ? "#e8e0ea" : "#d8cfe0")); } const dx = (x - cx) / w; let u = .62 - dx * .42 - (y > 16 && y < 20 ? .14 : 0); if (y >= 7 && y <= 19 && Math.round(x - cx + 6) % 3 === 0) u -= .2; if (y === 22) u += .3; if (y === 6 || y === 20) u = .08; b.set(x, y, pick(PLR, clamp(u, 0, .99))); });
  if (v === 1) for (const [x, y] of [[5, 9], [6, 10], [6, 11], [7, 12], [7, 13], [8, 14], [11, 17], [10, 18]]) b.set(x, y, rgb("#352b55")); if (v === 2) { for (const [x, y] of [[15, 23], [16, 23], [16, 22], [15, 24], [14, 24], [15, 4], [16, 4], [16, 3]]) b.clear(x, y); b.rect(11, 10, 3, 2, rgb("#40385c")); }
  return b.outline(rgb("#171029")); }), -1, -10, { sh: [9, 13, 10, 4] });
{ const b = new Buf(20, 20), R = ramp("#3d2b3f #6b4644 #a06a4b #d79f5c #ffdd92"); b.each((x, y) => { const dx = x - 9.5, w = y < 11 ? 8.4 - (y - 4) * .75 : y < 15 ? 3.6 : 5.4; if (y > 4 && y < 19 && Math.abs(dx) < w) b.set(x, y, y === 5 ? rgb((x & 3) === 1 ? "#ffe07a" : x & 1 ? "#b93344" : "#ffb14a") : y === 6 ? R[3] : pick(R, .62 - dx / w * .4 - (y > 10 && y < 13 ? .2 : 0))); }); reg("brazier", b.outline(rgb("#1a1026")), -2, -3, { sh: [9, 14, 9, 3], fx: { k: "flame", x: -1, y: -15, l: [8, 2, 66] } }); }
reg("flame", flames(1.2, 18, 20), 0, 0, { anim: 4 }); reg("flame_small", flames(.72, 12, 14), 0, 0, { anim: 4 });
reg("sconce", [ // on the front face, angled from a right-hand or left-hand wall, standing on the wall top
  ["oooooooo", "oyygggGo", ".oggGGo.", "..oggo..", ".oykkGo.", ".okkkko.", "..oooo.."],
  ["..oooooo", "..oyygGo", "o..oggo.", "Go.oGo..", "kGoGo...", "kkGo....", "ooo....."], ["oooooo..", "oyyggo..", ".oggo..o", "..oGo.oG", "...oGoGk", "....oGkk", ".....ooo"],
  ["oooooooo", "oyygggGo", ".oggGGo.", "..oggo..", "..oggo..", ".oykkGo.", ".oooooo."]].map(r => spr(r, { y: "#ffdd92", g: "#c08a3a", G: "#8a5a34", k: "#4a3a5e", o: "#1a1026" })), 4, 3, {});
{ // algae glow and shell lamp
  reg("algae", [0, 1].map(k => { const a = new Buf(16, 14); put(a, [".....gggg.......", "..ggmmmmmgg.....", ".gmmWWmmmmmgg...", "gmmWWWWmmWWmmg..", "gmmmWWmmmWWWmmg.", ".gmmmmmmmmWmmmg.", ".ggmmgmmmgmmgg..", "..gm..gmg..gm...", "..gm..gm...gm...", "...g..gm....g...", ".......g........"], 1, 1, k ? { g: "#1f8a8c", m: "#6ff0d0", W: "#e8fff4" } : { g: "#1f7a80", m: "#4fd4b8", W: "#c0ffe8" }); return a; }), 0, 2, { anim: 2 });
  const s = sculpt(20, 22, [{ x: 10, y: 17.5, rx: 6, ry: 3.4, c: ramp("#7a3f58 #b56070 #e28f86 #f8c4a8"), z: 0, h: 3 }], { outline: null }); s.each((x, y) => { const dx = x - 9.5, dy = 16.5 - y, r = Math.hypot(dx, dy * .94), a = Math.atan2(dy, dx); if (dy > -1 && r < 9.2 + Math.cos(a * 14) * .5 && y < 17) { const rib = Math.sin(a * 13) > .55; s.set(x, y, r < 4.4 ? pick(ramp("#5fe0c8 #a8fff0 #ffffff"), 1 - r / 4.4) : pick(ramp("#b56070 #e28f86 #f8c4a8 #fff0d8"), (rib ? .15 : .62) + (r - 4) * .04 - dx * .02)); } }); s.rect(8, 12, 2, 1, rgb("#ffffff")); reg("shell", s.outline(rgb("#3a2a4c")), -2, -6, { sh: [8, 13, 8, 3] }); }
function coral(seed) { const R = ramp(seed % 2 ? "#8a2f55 #c9476a #f0757c #ffb39c" : "#a04a34 #e07844 #ff9d5a #ffe0a0"), b = new Buf(24, 28), limb = (x, y, a, len, w, d) => { for (let i = 0; i < len; i++) { if (d >= 3 && i > len - 3) w = Math.min(w, 1); a += (hash(i + d * 17, seed, d) - .5) * .25; x += Math.cos(a); y += Math.sin(a); for (let q = -w; q <= w; q += .5) for (let z = -w; z <= w; z += .5) if (q * q + z * z <= w * w) b.set(x + q, y + z, pick(R, clamp(.6 - q / w * .25 - z / w * .2, 0, .99))); } if (d < 3) { limb(x, y, a - .5, len * .72, w * .8, d * 2 + 1); limb(x, y, a + .5, len * .72, w * .8, d * 2 + 2); } else b.set(x, y, R[3]); }; if (seed > 4) { for (let y = 3; y < 25; y++) for (let x = 0; x < 24; x++) { const dx = x - 11.5, dy = 24 - y, r = Math.hypot(dx, dy), a = Math.atan2(dy, dx); if (r < 18 + Math.sin(a * 16) * 1.5 && r > 3 && a > .5 && a < 2.64 && (Math.sin(a * 22 + r * .2) > -.35 || Math.floor(r) % 5 === 0)) b.set(x, y, pick(R, clamp(.3 + r / 26 - dx / 40, 0, .99))); } } else { limb(12, 26, -1.57, 6, 2.6, 0); limb(11, 23, -2.3, 6, 1.8, 7); limb(13, 23, -.85, 6, 1.8, 8); } b.map((c, x, y) => (y > 21 ? mix(c, R[0], .5) : c)); b.rect(7, 25, 10, 2, R[0]); return b.outline(rgb("#1a1a3c")); }
reg("coral", [1, 2, 3, 4, 5, 6].map(coral), -4, -13, { sh: [8, 13, 8, 3] });
reg("kelp", [0, 1, 2].flatMap(s => SWAY.map(w => { const b = new Buf(26, 30), R = ramp("#145048 #1f7a56 #3da765 #86d87a"); for (let i = 0; i < 3; i++) { const x0 = 7 + i * 5 + hash(i, s) * 2, h = 18 + hash(i, s, 1) * 9; for (let k = 0; k < h; k++) { const u = k / h, x = x0 + Math.sin(k * .34 + i * 1.7 + s) * 1.5 * Math.min(1, u * 3) + w * 1.2 * u, y = 28 - k; b.set(x, y, pick(R, .34 + u * .3)); b.set(x + 1, y, pick(R, .1 + u * .3)); if (k % 5 === 2 && k > 2) { const l = (k / 5 | 0) % 2; b.set(l ? x + 2 : x - 1, y, R[2]); b.set(l ? x + 3 : x - 2, y - 1, l ? R[2] : R[3]); b.set(l ? x + 3 : x - 2, y, R[1]); } } } return b.outline(rgb("#0d2a3a")); })), -5, -14, { anim: 4, sh: [8, 14, 8, 3] });
reg("fountain", [0, 1, 2, 3].map(k => { const R = ramp("#1f5a74 #2f7890 #57a5ac #9ad6c8 #e0fff0"), b = new Buf(26, 32), el = (x, y, cy, rx, ry) => ((x - 12.5) / rx) ** 2 + ((y - cy) / ry) ** 2;
  b.each((x, y) => { const lip = el(x, y, 22, 11.6, 4.6), foot = el(x, y, 26, 10.6, 4.4); if (lip < 1) b.set(x, y, el(x, y, 22, 9.4, 3.2) < 1 ? rgb((x + y * 3 + k * 2) % 9 < 2 ? "#c4f6f0" : y < 21 ? "#2f8fb0" : "#4fc0d0") : pick(R, y < 22 ? .72 : .92)); else if (foot < 1 || y > 21 && y < 27 && Math.abs(x - 12.5) < 11) b.set(x, y, pick(R, .62 - (x - 12.5) / 22 - (y > 27 ? .2 : 0))); });
  b.rect(11, 12, 4, 11, R[2]); b.rect(11, 12, 1, 11, R[4]); b.rect(14, 12, 1, 11, R[0]); b.rect(7, 10, 12, 2, R[3]); b.rect(7, 10, 5, 1, R[4]); b.rect(9, 12, 8, 1, R[1]); b.outline(rgb("#0b2038"));
  for (const x of [8, 17]) for (let y = 12; y < 22; y++) b.set(x, y, rgb((y - k * 2 + 16) % 5 < 2 ? "#ffffff" : "#8fe0ee"));      // water falling off the bowl
  b.rect(12, 4 + (k & 1), 2, 6 - (k & 1), rgb("#ffffff")); for (let i = 0; i < 6; i++) { const p = (i / 6 + k / 4) % 1, s = i & 1 ? 1 : -1, n = 1 + (i >> 1); b.set(12.5 + s * p * (2 + n * 1.4), 4 - Math.sin(p * 3.14) * 3 + p * 6, rgb(p < .5 ? "#ffffff" : "#a8f0ff")); } return b; }), -5, -16, { anim: 4, sh: [8, 14, 12, 4] });
reg("tidepool", [0, 1, 2].flatMap(s => [0, 1, 2, 3].map(k => { const b = new Buf(16, 16); b.each((x, y) => { const an = Math.atan2(y - 8, x - 7.5), r = 1 + (noise(an * 1.4 + 6, s, 330) - .5) * .3, d = Math.hypot((x - 7.5) / 7.2, (y - 8) / 5.4) / r; if (d >= 1) return; b.set(x, y, d > .84 ? rgb(y < 8 ? "#1b4a62" : "#a4d8d0") : d > .68 ? rgb(y < 8 ? "#256f8c" : "#3a97ae") : rgb(y % 4 === (s + 1) % 4 && (x + k + y) % 8 < 4 ? "#c4f3ee" : "#46aebd")); }); if (s < 2) put(b, s ? ["..x..", "xxXxx", ".xxx.", "x...x"] : ["..x..", ".xXx.", "xxxxx", ".x.x."], 4 + s * 4, 7, s ? { x: "#f0757c", X: "#ffc0b0" } : { x: "#ffb45a", X: "#fff0b8" }); return b; })), 0, 0, { flat: 1, anim: 4 });
// floor decals
const decal = (k, n, f) => reg(k, Array.from({ length: n }, (_, i) => { const b = new Buf(16, 16); f(b, i); return b; }), 0, 0, { flat: 1 });
decal("mosaic", 3, (b, i) => b.each((x, y) => { const a = Math.abs(x - 7.5), c = Math.abs(y - 7.5), m = a + c; if (i && hash(x >> 1, y >> 1, 340 + i) > .9) return b.set(x, y, rgb("#4a3f62")); b.set(x, y, m < 2.2 ? rgb("#e6c878") : m < 4 ? rgb("#2a7a7e") : m < 6.2 ? rgb("#4a9f94") : m < 7.6 ? rgb("#c9a456") : m < 8.6 ? rgb("#683450") : pick(ramp("#80394f #934658"), hash(x >> 1, y >> 1, 3))); }));
decal("reef", 4, (b, i) => { // broken-tile mosaic: irregular shards in dark grout, a few of them missing
  const R = [["#b5737c", "#d08a8c", "#8f5564"], ["#4f9790", "#6cb5a8", "#37747a"], ["#b99762", "#d4b27a", "#94754e"], ["#3f7688", "#548fa0", "#2f5f74"]], pts = Array.from({ length: 25 }, (_, k) => [(k % 5 + .15 + hash(k, i, 345) * .7) * 3.2, ((k / 5 | 0) + .15 + hash(k, i, 346) * .7) * 3.2]);
  b.each((x, y) => { let d1 = 99, d2 = 99, id = 0; pts.forEach(([px, py], k) => { const d = Math.hypot(x - px, y - py); if (d < d1) { d2 = d1; d1 = d; id = k; } else if (d < d2) d2 = d; }); const q = Math.hypot(pts[id][0] - 8, pts[id][1] - 8); if (d2 - d1 < .75 || hash(id, i, 347) > .88) return b.set(x, y, rgb("#1f4a66")); const t = R[hash(id, i, 348) > .8 ? 3 : q < 3 ? 2 : q < 6.4 ? 0 : 1], v = (x - pts[id][0]) + (y - pts[id][1]); b.set(x, y, rgb(t[v < -1.1 ? 1 : v > 1.3 ? 2 : 0])); });
});
// cracks: thin lines that run out to the slab edge, no blob in the middle
const crackLine = (b, x, y, a, n, seed, dk, lt) => { for (let k = 0; k < n; k++) { a += (hash(k, seed, 5) - .5) * 1.1; x += Math.cos(a) * .95; y += Math.sin(a) * .95; b.set(x, y, rgb(dk)); if (k & 1 && !b.has(Math.round(x), Math.round(y + 1))) b.set(x, y + 1, rgb(lt)); if (k === (n >> 1)) for (let q = 1, X = x, Y = y, A = a + (seed & 1 ? 1.1 : -1.1); q < 5; q++) { X += Math.cos(A); Y += Math.sin(A); b.set(X, Y, rgb(dk)); } } };
decal("cracks", 3, (b, i) => { crackLine(b, [0, 15, 7][i], [4, 3, 0][i], [.5, 2.5, 1.4][i], 16, i + 1, "#231a3a", "#8f86ac"); crackLine(b, [8, 8, 9][i], [8, 9, 8][i], [-1.1, 1.2, .2][i], 8, i + 4, "#231a3a", "#8f86ac"); });
decal("eroded", 3, (b, i) => { const inn = (x, y) => { const v = noise(x / 3.6, y / 3.6, 341 + i), e = Math.max(Math.abs(x - 7.5), Math.abs(y - 7.5)); return e < 6.8 && v - (e / 8) ** 2 * .42 > .2; }; b.each((x, y) => { if (!inn(x, y)) return; const dark = !inn(x, y - 1) || !inn(x - 1, y), lit = !inn(x, y + 1) || !inn(x + 1, y); b.set(x, y, rgb(dark ? "#173f58" : lit ? "#7fc0be" : !inn(x, y - 2) ? "#1f5068" : "#2a6880")); }); for (let k = 0; k < 3; k++) put(b, ["ab"], 4 + hash(k, i, 344) * 8 | 0, 5 + hash(k, i, 345) * 7 | 0, { a: "#5fa8b0", b: "#1b4a62" }); });
// one runner per doorway: 3 horizontal pieces (left, middle, right), 3 vertical (top, middle, bottom), then a lone mat each way
decal("mat", 8, (b, i) => { const vert = i === 3 || i === 4 || i === 5 || i === 7, p = i > 5 ? -1 : i % 3, a = p === 0 || p < 0 ? 2 : 0, z = p === 2 || p < 0 ? 14 : 16, S = (x, y, c) => (vert ? b.set(y, x, rgb(c)) : b.set(x, y, rgb(c))); for (let x = a; x < z; x++) for (let y = 3; y < 13; y++) S(x, y, y === 3 || y === 12 ? "#7a2f45" : y === 5 || y === 10 ? "#ffd98a" : y === 4 || y === 11 ? "#a8425a" : (x + y) % 6 === 0 ? "#d98074" : "#c0585c"); for (let y = 3; y < 13; y += 2) { if (a) S(1, y, "#f0d8a8"); if (z === 14) S(14, y, "#f0d8a8"); } });
// pebbles tinted to the ground they lie on
for (const [k, a, c] of [["pebbles_road", "#dcc79c", "#8d7160"], ["pebbles_rock", "#b9b2ba", "#5f5774"], ["pebbles_cave", "#97839a", "#41344f"], ["pebbles_sand", "#f7e4ad", "#b98658"]]) decal(k, 3, (b, i) => { for (let n = 0; n < 3; n++) put(b, [["ab", "cc"], [".aa", "aab", ".cc"], ["aab", ".cc"]][(n + i) % 3], 1 + hash(n, i, 351) * 12 | 0, 1 + hash(n, i, 352) * 12 | 0, { a, b: "#" + mix(rgb(a), rgb(c), .45).map(v => v.toString(16).padStart(2, "0")).join(""), c }); });
decal("shells", 2, (b, i) => put(b, i ? ["...x...", "..xxx..", "xxxXxxx", ".xxxxx.", ".xxxxx.", ".xs.sx.", ".s...s."] : [".aaaa.", "ababaa", "abaaba", "aabaab", ".sbbs."], 5, 5, i ? { x: "#e8704a", X: "#ffb088", s: "#a8483c" } : { a: "#fff6e4", b: "#e0a890", s: "#a86a5c" }));
decal("lily", 3, (b, i) => { for (let k = 0; k < 2; k++) put(b, [".gGGg..", "gGGg.gg", "gGGGggg", "gggGggg", ".ddddd."], k * 8 + hash(k, i) * 2 | 0, 1 + k * 7 + hash(k, i, 2) * 2 | 0, { g: "#2f7d52", G: "#63b050", d: "#1f4a44" }); if (i === 0) put(b, [".w.", "wyw", ".p."], 11, 8, { w: "#ffe4f0", y: "#ffd76a", p: "#f7a3c0" }); });
decal("bones", 2, (b, i) => put(b, i ? ["WW.....WW", "WWWWWWWWWs", ".sWWWWWss", "WW.sss.WW", ".s.....ss"] : [".WWWWW..", "WWWWWWs.", "WooWooWs", "WWWWWWWs", ".WoWoWs.", "..WWWs.."], i ? 3 : 4, 5, { W: "#fff6e4", o: "#574862", s: "#a08058" }));
decal("crystal", 2, (b, i) => put(b, i ? ["....a....", "...ab.a..", "..abb.bc.", "..abbabc.", ".rbbcbcr.", "rrrccrrrd", ".ddddddd."] : ["...a.....", "..ab..a..", "..abc.bc.", ".aabcabc.", ".rbbcbcr.", "rrrccrrrd", ".ddddddd."], 3, 5, i ? { a: "#d9a2ea", b: "#a565c8", c: "#6a3fa0", r: "#574862", d: "#41344f" } : { a: "#a4dcea", b: "#5cb0d0", c: "#3572a8", r: "#574862", d: "#41344f" }));
// scatter: small ground marks that scene.js sprinkles per room
const dec = (k, sets, pal) => reg("dec_" + k, sets.map(r => spr(r, pal)), 0, 0, { flat: 1 });
const TUFT = [["l..", "d.l", "d.d"], ["..l.", "l.d.", "dld."], ["l.l", ".d."], ["l...l", "d.l.d", ".dld."]];
for (const [k, d, l] of [["grass", "#2c7a4a", "#a2d968"], ["grass_grave", "#3a5555", "#a0b27c"], ["grass_swamp", "#3c5236", "#b9c674"]]) dec(k, TUFT, { d, l });
dec("grass_forest", [...TUFT, ["aA", "Aa"], ["Aa", "aa"]], { d: "#1f5f49", l: "#86c05e", a: "#b0814a", A: "#d79a5c" });
dec("grass_dry", [TUFT[0], TUFT[1], ["l..l", "l.l.", ".ll."], ["l.l", "lll", ".d."]], { d: "#61834c", l: "#d8c66e" });
dec("leaves", [["aA", "Aa"], ["A.a", "aA."], ["rA", "ar"]], { a: "#e08544", A: "#f4b45a", r: "#bb5a3a" });
dec("swamp", [...TUFT.slice(0, 3), [".aa..", "agba.", ".aa.b", "...b."], [".aaa.", "agbba", ".aaa."]], { d: "#34453c", l: "#97a25a", a: "#3f5248", b: "#4c6358", g: "#c4d8b0" });
dec("ruins", [["l.", "gl", "gg"], [".gg.", "glgg", ".g.."], ["c...", ".c..", ".cc.", "...c"], ["..c", ".c.", "cc.", "c.."]], { g: "#4f8a55", l: "#86bf62", c: "#6b6480" });
dec("dungeon", [["cc....", "..cc..", "....cc", ".....c"], ["...c", "..c.", ".cc.", "c..."], ["c..c.", ".cc.c", "....c"]], { c: "#3a3158" });
dec("temple", [["ab.", "aab", ".a."], ["ba", ".a"], [".ab", "ab.", "a.."]], { a: "#2f8a78", b: "#63bf8e" });
// snowy peak that sits on wide mountain masses
reg("peak", [1, 2].map(s => { const b = new Buf(20, 18), R = ramp("#746c86 #8f8798 #b0a7ae #cdc5c6"); b.each((x, y) => { const cx = 9.5 + Math.sin(y / 4 + s) * 1.2, w = 2 + (y - 1) * .42 + noise(y / 2, s, 361) * 1.6; if (y < 1 || y > 15 || Math.abs(x - cx) >= w || y > 13 && hash(x >> 1, y, s) > .6) return; const rd = x - cx + Math.sin(y * .7 + s), sn = y < 4 + noise(x / 2, s, 362) * 2; b.set(x, y, sn ? rgb(rd < 0 ? "#ffffff" : "#c3cdee") : pick(R, clamp((rd < 0 ? .7 : .26) + (noise(x / 2.4, y / 3, 363 + s) - .5) * .4, 0, .99))); }); const base = b.clone(); b.outline(rgb("#332b48")); for (let x = 0; x < 20; x++) for (let y = 14; y < 18; y++) if (!base.has(x, y)) b.clear(x, y); return b; }), -2, -11); // low snow-capped crag on wide rock masses

// ---- portal -----------------------------------------------------------------------------
reg("portal", Array.from({ length: 8 }, (_, k) => { const b = new Buf(28, 24), V = ramp("#2f1866 #5a2fae #9450e0 #cf8cff #fbe3ff"), t = k / 8 * 6.283; b.each((x, y) => { const i = x - 13.5, j = y - 12, d = Math.hypot(i / 12.6, j / 9.6); if (d > 1) return; const a = Math.atan2(j / 9.6, i / 12.6); if (d > .77) { const q = (a + 3.15) * 1.75, seg = Math.floor(q); b.set(x, y, d > .95 || q % 1 < .13 ? rgb("#3b3352") : j < 0 ? pick(ramp("#a8a1ae #d9d2d2"), hash(seg, 1)) : pick(ramp("#6b6480 #8a8399"), hash(seg, 1))); } else b.set(x, y, pick(V, .98 - d * 1.05 + .22 * Math.sin(a * 2 + d * 9 - t))); }); const o = new Buf(28, 28).blit(b, 0, 4); for (let i = 0; i < 4; i++) { const p = (k / 8 + i * .27) % 1; o.set(7 + i * 4.6 + (i & 1), 15 - p * 13, rgb(p < .5 ? "#fbe3ff" : "#cf8cff"), 255 - p * 140); } return o; }), -6, -8, { flat: 1, anim: 8 });

// ---- dungeon doors: k in N,E,S,W. Drawn over the doorway cell. ------------------------------
function door(kind, side, part = 0) {
  const v = side === "N" || side === "S", b = new Buf(16, v ? 20 : 22), I = "#171029";
  if (kind === "boss") { // an open gateway: red glow in the dark, skull on the lintel of the middle piece
    b.each((x, y) => { const d = Math.hypot((x - 7.5) / 9, (y - 13) / 9); b.set(x, y, pick(ramp("#171029 #2a1030 #45163a #5a1c3c"), clamp(1 - d + bay(x, y) * .12, 0, .99))); });
    if (v || part === 1) { b.rect(0, 0, 16, 5, rgb("#2a1030")); b.rect(0, 1, 16, 2, rgb("#7a3050")); b.rect(0, 1, 16, 1, rgb("#a84a62")); b.rect(0, 5, 16, 1, rgb(I)); }
    if (v ? part === 1 : true) { b.rect(0, 0, 3, b.h, rgb("#7a3050")); b.rect(0, 0, 1, b.h, rgb("#a84a62")); b.rect(3, v || part === 1 ? 5 : 0, 1, b.h, rgb(I)); } if (v ? part === 2 : true) { b.rect(13, 0, 3, b.h, rgb("#5a1c3c")); b.rect(12, v || part === 1 ? 5 : 0, 1, b.h, rgb(I)); }
    if (part === 0) put(b, ["..oooooo..", ".oWWWWwwo.", "oWWWWWWwwo", "oWoxWWxowo", "oWooWWoowo", ".owWoowwo.", "..oWwWwo..", "..oooooo.."], 3, v ? 5 : 7, { o: I, x: "#ff5a3c", W: "#fbf4e0", w: "#d9cdbf" }); return b;
  }
  const metal = kind === "closed", R = metal ? ["#c3c9de", "#8f97b8", "#4c5074"] : ["#d79a5c", "#a4683f", "#6b3f2f"];
  b.rect(0, 0, 16, b.h, rgb(I));
  if (!v) { // set in a side wall: the leaf is seen edge-on, one long leaf across all its tiles
    const top = part === 1 ? 5 : 0, bot = part === 2 ? b.h - 1 : b.h;
    if (part === 1) { b.rect(0, 0, 16, 3, rgb("#2f264d")); b.rect(0, 0, 16, 1, rgb("#8f84aa")); b.rect(0, 3, 16, 1, rgb("#c2b6cf")); }
    if (metal) for (let y = part === 1 ? 6 : 2; y < bot - 1; y += 4) { b.rect(4, y, 8, 1, rgb(R[0])); b.rect(4, y + 1, 8, 1, rgb(R[2])); } else { b.rect(4, top, 8, bot - top, rgb(R[1])); b.rect(4, top, 2, bot - top, rgb(R[0])); b.rect(10, top, 2, bot - top, rgb(R[2])); }
    if (metal) { b.rect(7, top, 2, bot - top, rgb(R[1])); b.rect(7, top, 1, bot - top, rgb(R[0])); }
    else if (part) { const y = part === 1 ? 9 : 12; b.rect(3, y, 10, 1, rgb("#cdd3e4")); b.rect(3, y + 1, 10, 2, rgb("#7a80a4")); b.rect(3, y + 3, 10, 1, rgb(I)); }
    if (part) return b;
    if (kind === "key") put(b, [".oooooo.", "oYyyyygo", "oyyooygo", "oyoooogo", "oyyooygo", "oyyooygo", "ogggggGo", ".oooooo."], 4, 7, { o: I, y: "#ffd86a", g: "#c08a3a" });
    if (kind === "locked") put(b, ["..oooo..", ".oMoomo.", ".oooooo.", "oMMMmmno", "oMMoomno", "oMmoomno", "ommmmnno", ".oooooo."], 4, 7, { o: I }); return b;
  }
  if (metal) { for (let x = 1; x < 15; x += 3) { b.rect(x, 0, 1, b.h - 3, rgb(R[0])); b.rect(x + 1, 0, 1, b.h - 3, rgb(R[2])); b.set(x, b.h - 3, rgb(R[1])); } for (const y of [4, 13]) { b.rect(0, y, 16, 1, rgb(R[0])); b.rect(0, y + 1, 16, 1, rgb(R[1])); b.rect(0, y + 2, 16, 1, rgb(I)); } return b; }
  for (let x = 1; x < 15; x++) for (let y = 1; y < b.h - 1; y++) b.set(x, y, rgb((x - 1) % 5 === 4 ? R[2] : (x - 1) % 5 === 0 ? R[0] : R[1])); for (const y of [3, b.h - 6]) { b.rect(0, y, 16, 1, rgb("#cdd3e4")); b.rect(0, y + 1, 16, 2, rgb("#7a80a4")); b.rect(0, y + 3, 16, 1, rgb(I)); for (const x of [2, 7, 13]) b.set(x, y + 1, rgb("#ffffff")); }
  if (part) return b;
  if (kind === "key") put(b, ["oooooooo", "oYyyyyyo", "oyyyyygo", "oyyooygo", "oyooooyo", "oyyooygo", "oyyooygo", "oggggggo", "oooooooo"], 4, 6, { o: I, y: "#ffd86a", g: "#c08a3a" });
  if (kind === "locked") put(b, ["..oooo..", ".oMoomo.", ".oMoomo.", "oooooooo", "oMMMmmno", "oMMoomno", "oMmoomno", "ommmmnno", "oooooooo"], 4, 6, { o: I }); return b;
}
for (const k of ["closed", "locked", "key", "boss"]) reg("door_" + k, [0, 1, 2].flatMap(p => ["N", "E", "S", "W"].map(s => door(k, s, p))), 0, -4);   // part 0 = middle or single, 1 = first, 2 = last
module.exports = { O, WALL };
