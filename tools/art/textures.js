// Ground textures (seamless 64x64) and animated water (8 seamless frames per kind).
"use strict";
const { Buf, ramp, rgb, pick, bay, hash, noise, clamp, mod, mix } = require("./lib");
const N = 64, T = {}, WATER = {};
const n2 = (x, y, s, a = 4, b = 5) => noise(x / N * a, y / N * b, s, a, b) * .62 + noise(x / N * a * 2, y / N * b * 2, s + 1, a * 2, b * 2) * .38;
const stamp = (b, x, y, rows, pal) => rows.forEach((r, j) => [...r].forEach((c, i) => { if (c !== ".") b.set(mod(x + i, N), mod(y + j, N), rgb(pal[c])); }));
const tex = (name, f, after) => { const b = new Buf(N, N); b.each((x, y) => b.set(x, y, f(x, y))); if (after) after(b); T[name] = b; };

// Base tones only: tufts, pebbles, bubbles and leaves are scattered per room by scene.js (obj_dec_* sprites),
// so nothing recognisable repeats every 64 px.
const ground = (name, cols, seed, a = 4, b = 5) => { const R = ramp(cols); tex(name, (x, y) => pick(R, .08 + n2(x, y, seed, a, b) * .84 + bay(x, y) * .1)); };
ground("grass", "#3c9350 #4aa352 #5cb256 #74c05b", 11);
ground("grass_forest", "#2b7550 #358450 #459354 #58a257", 21);
ground("grass_grave", "#4c6b5e #587a62 #678866 #7a976c", 31);
ground("grass_swamp", "#56703f #66823f #7a9448 #90a656", 35);
ground("grass_dry", "#7d9a52 #90a958 #a5b962 #bcc872", 41);
ground("swamp", "#45563f #506446 #5e7049 #6f7c4c", 51);
ground("dirt", "#a97650 #bb895b #cb9d69 #dcb47c", 71, 4, 6);
ground("road", "#b0926c #c2a57b #d2b88c #e2cb9f", 81, 4, 6);
ground("cave", "#574862 #64546c #726177 #7c6a7c", 91, 4, 6);
ground("rock", "#746c86 #827a91 #918a9d #a098a8", 101, 4, 6);
ground("sandstone", "#b08a62 #c29a6e #d3ae80 #e2c496", 105, 4, 6);
{ // sand: wind ripples that come and go, instead of stripes everywhere
  const SA = ramp("#dcae68 #e8c47f #f0d595 #f7e4ad");
  tex("sand", (x, y) => { const v = n2(x, y, 61), on = noise(x / 16, y / 16, 65, 4, 4) > .42, rp = Math.sin((y * 2 * Math.PI / 64) * 7 + Math.sin(x * 2 * Math.PI / 64) * 2.2 + Math.sin(x * 4 * Math.PI / 64 + 1) * .9); return pick(SA, (on ? .2 + v * .5 : .3 + v * .34) + (on && rp > .8 ? .24 : on && rp < -.93 ? -.14 : 0) + bay(x, y) * .1); });
}
// Slabs: joints from a layout fn -> [cellId, u, v, w, h]
function slabs(name, lay, cols, o) {
  const R = ramp(cols), J = rgb(o.joint), HI = rgb(o.hi), LO = rgb(o.lo);
  tex(name, (x, y) => {
    const [id, u, v, w, h] = lay(x, y), k = hash(id, 5, o.seed);
    if (u === 0 || v === 0) return J; if (o.round && ((u === 1 || u === w - 1) && (v === 1 || v === h - 1))) return J;
    if (u === 1 || v === 1) return HI; if (u === w - 1 || v === h - 1) return LO;
    return pick(R, .12 + k * .5 + noise(x / 5, y / 5, o.seed + 2, 64) * .3);
  }, o.after);
}
const course = (rowH, widths, seed) => (x, y) => { const row = Math.floor(y / rowH), W = widths(row); let acc = 0; const off = Math.floor(hash(row, 1, seed) * 8) * 2, X = mod(x + off, 64); let i = 0; while (acc + W[i % W.length] <= X) acc += W[i++ % W.length]; return [row * 40 + i, X - acc, y % rowH, W[i % W.length], rowH]; };
{ // cobbles: jittered rounded stones, close in tone so a plaza never reads as a wall
  const R = ramp("#aaa2ae #b5adb5 #c0b9bd #cbc4c4"), GX = 8, GY = 9, CX = N / GX, CY = N / GY;
  tex("cobble", (x, y) => {
    let d1 = 99, d2 = 99, id = 0, ox = 0, oy = 0; const ca = Math.floor(x / CX), cb = Math.floor(y / CY);
    for (let q = -2; q < 3; q++) for (let p = -2; p < 3; p++) {
      const i = mod(ca + p, GX), j = mod(cb + q, GY), X = (ca + p + .5 + (j & 1 ? .5 : 0) + (hash(i, j, 112) - .5) * .5) * CX, Y = (cb + q + .5 + (hash(i, j, 113) - .5) * .4) * CY, d = Math.hypot((x + .5 - X) * .92, (y + .5 - Y) * 1.08);
      if (d < d1) { d2 = d1; d1 = d; id = j * GX + i; ox = x + .5 - X; oy = y + .5 - Y; } else if (d < d2) d2 = d;
    }
    const e = d2 - d1; if (e < 1.15) return rgb("#948b9f");
    const edge = e < 2.7 ? (ox + oy < -1 ? .28 : ox + oy > 1 ? -.2 : 0) : 0;
    const h = hash(id, 9, 115); // one in fifteen is a warmer stone, a few have sunk
    if (h > .93) return rgb(edge > 0 ? "#cdc4c1" : "#bfb5b4"); return pick(R, clamp(.18 + hash(id, 5, 114) * .5 - (h < .08 ? .22 : 0) + edge, 0, .99));
  });
}
slabs("flag", course(16, r => r % 2 ? [16, 16, 32] : [32, 16, 16], 9), "#938a9d #9f96a5 #aba2ac", { joint: "#6d6483", hi: "#c6bebf", lo: "#827990", seed: 121 });
slabs("dungeon", course(16, r => r % 2 ? [16, 32, 16] : [32, 16, 16], 4), "#4a4465 #554e70 #625b7c #6f6888", { joint: "#332b4f", hi: "#746c94", lo: "#40385c", seed: 131 });
slabs("temple", course(16, r => r % 2 ? [16, 16, 16, 16] : [32, 32], 6), "#2b5f78 #337089 #3e8196 #4d92a2", { joint: "#1b4260", hi: "#4c93a2", lo: "#265672", seed: 141 });
slabs("ruins", course(16, r => r % 2 ? [16, 16, 16, 16] : [32, 16, 16], 8), "#8c858f #9a939a #a8a1a4 #b3adad", { joint: "#78728a", hi: "#c2bab6", lo: "#7d758a", seed: 151 });
{
  const R = ramp("#966240 #a56f48 #b27e54 #bd8c5c");
  tex("wood", (x, y) => { const row = y >> 3, v = y & 7, off = [0, 24, 44, 12, 34, 4, 52, 20][row], X = mod(x + off, 64), u = X % 32, id = row * 3 + (X >> 5); if (v === 7) return rgb("#6e4333"); if (u === 0) return rgb("#7d4d38"); if (v === 0) return rgb("#c99a64"); if ((u === 2 || u === 30) && v === 3 && hash(id, u, 162) > .5) return rgb("#6e4333"); const g = noise(x / 9, y * 1.3, 161, 1e6); return pick(R, .12 + hash(id, 1, 160) * .5 + g * .34); });
}
// ---- water ----
// Calm body colour with little crescent wavelets that swell, drift and fade on their own clocks
function water(name, D, S, FD, FS) {
  const deep = ramp(D), sh = ramp(S), fd = rgb(FD), fs = rgb(FS);
  WATER[name] = { deep: [], shallow: [] };
  const wavelets = (b, f, count, seed, col, dim) => {
    for (let i = 0; i < count; i++) {
      // stratified spots so the 64px repeat has no visible clumps
      const gx = i % 4, gy = Math.floor(i / 4), rows = Math.ceil(count / 4);
      const life = ((f / 8 + hash(i, 1, seed)) % 1), grow = Math.sin(life * Math.PI); if (grow < .3) continue;
      const w = Math.round((3 + hash(i, 2, seed) * 5) * grow), cx = Math.round((gx + .15 + hash(i, 3, seed) * .7) * 16 + life * 3), cy = Math.round((gy + .1 + hash(i, 4, seed) * .8) * 64 / rows);
      for (let q = -w; q <= w; q++) { const lift = Math.abs(q) > w * .62 ? 1 : 0; if (Math.abs(q) === w && grow < .7) continue; b.set(mod(cx + q, N), mod(cy - lift, N), grow > .75 && Math.abs(q) < w * .7 ? col : dim); }
      if (grow > .85 && w > 4) for (let q = -w + 3; q <= w - 4; q++) b.set(mod(cx + q + 2, N), mod(cy + 2, N), dim);
    }
  };
  for (let f = 0; f < 8; f++) {
    const a = new Buf(N, N), b = new Buf(N, N);
    a.each((x, y) => {
      const wx = x + Math.sin(y / 64 * 6.283 * 2) * 3, v = n2(wx, y, 171, 2, 5), u = n2(wx, y, 172, 3, 6);
      a.set(x, y, pick(deep, (name === "temple" ? .12 : .2) + v * (name === "temple" ? .74 : .5) + bay(x, y) * .07));
      b.set(x, y, pick(sh, .08 + u * .74 + bay(x, y) * .09));
    });
    // a hint of the bed through the shallows; drifting scum on murky deeps
    if (name === "clear") for (let i = 0; i < 6; i++) stamp(b, hash(i, 1, 173) * N | 0, hash(i, 2, 173) * N | 0, i & 1 ? [".dd.", "dddd"] : ["dd"], { d: "#5fb8cc" });
    if (name === "murky") for (let i = 0; i < 3; i++) stamp(a, (hash(i, 1, 174) * N | 0) + (f < 4 ? 0 : 1), hash(i, 2, 174) * N | 0, [".sss.", "ssSss"], { s: "#4c6b56", S: "#5f7a58" });
    wavelets(a, f, 16, 181, fd, mix(fd, deep[1], .5)); wavelets(b, f, 20, 191, fs, mix(fs, sh[1], .5));
    WATER[name].deep.push(a); WATER[name].shallow.push(b);
  }
}
water("clear", "#2566a8 #2f7abb #3d90c9", "#4fb0cf #6cc7d8 #8fdce0", "#5db0dc", "#c4f3ee");
water("murky", "#2f4a4c #385856 #44685c", "#3f7068 #4c8076 #62968a", "#5f8a72", "#aebf86");
water("temple", "#0f3158 #174a7c #246a98", "#3288a2 #44a2b0 #5cbabc", "#3f93b8", "#9be6da");
module.exports = { T, WATER };
