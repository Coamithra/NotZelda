// Items, HUD, effects and UI pieces.
"use strict";
const { Buf, spr, mir, ramp, rgb, pick, clamp, bay, hash, noise, sculpt, INK, mix } = require("./lib");
const I = {};
const reg = (k, frames, o = {}) => { I[k] = { frames: Array.isArray(frames) ? frames : [frames], ax: 0, ay: 0, ...o }; };
const S = (rows, pal) => spr(rows, pal);

// ---- carried / pickup items (16x16 cells, centred) ----
const item = (k, rows, pal) => { const s = S(rows, pal), b = new Buf(16, 16); reg("item_" + k, b.blit(s, Math.floor((16 - s.w) / 2), Math.floor((16 - s.h) / 2))); };
item("sword", [".............ooo", "............oWWo", "...........oWWmo", "..........oWWmo.", ".........oWWmo..", "........oWWmo...", ".......oWWmo....", ".oo...oWWmo.....", "oYyo.oWWmo......", ".oyyoWWmo.......", "..oygomo........", "...oyygo........", "..oKoyygo.......", ".oKko.oygo......", "oYyo...oo.......", "oygo............"]);
item("map", ["..oooooooooooo..", ".oYYpYYYYYYpYYo.", "ooYYpYYYYYYpYYoo", "ogYllYYYYYYxYxgo", "ogllliYYYYYYxYgo", "ogYliYkYkYYxYxgo", "ooYYkYYYYkYYYYoo", ".oYkYYYYYYkYkYo.", ".oYYkYYYYvYYYYo.", "ooYYYkYYvwvYYYoo", "ogYYYYYvwwwvYYgo", "ogYYYYvvwwvvvYgo", "ooYYpYYYYYYpYYoo", ".oooooooooooooo."], { Y: "#f5deab", p: "#e0bb80", g: "#c79a60", l: "#7fc255", i: "#4d9a54", k: "#96603f", x: "#c23545" });
item("compass", [".....oooo.....", "...ooyyyyoo...", "..oyYYyyyggo..", ".oyYookkooggo.", ".oyoCCCCCCogo.", "oyyoCCCCxCoggo", "oyoCCCCxxCCogo", "oykCCCrxCCCkgo", "oyoCCMmrCCCogo", "oyyoCMMCCCoggo", ".oyoMCCCCCogo.", ".oggookkooGGo.", "..ogggGGGGGo..", "...ooGGGGoo...", ".....oooo....."], { C: "#fff6dc", M: "#5a6a9a", m: "#8fa0d0", y: "#ffd76a", Y: "#fff3c4", x: "#e8374e", r: "#9d2348", k: "#8a5a2c" });
item("heart", ["..ooo...ooo..", ".oRRRo.orrro.", "oRffRRorrrrqo", "oRfRRrrrrrrqo", "oRRrrrrrrrrqo", "oRrrrrrrrrqqo", ".orrrrrrrrqo.", "..orrrrrrqo..", "...orrrrqo...", "....orrqo....", ".....oqo.....", "......o......"], { R: "#ff9486", r: "#e8374e", q: "#9d2348" });
item("heart_container", ["...ooo...ooo...", "..oyyyo.oyyyo..", ".oyRRRyoyrrrgo.", "oyRffRryrrrrqgo", "oyRfRrrrrrrrqgo", "oyRRrrrrrrrrqgo", "oyRrrrrrrrrqqgo", ".oyrrrrrrrrqgo.", "..oyrrrrrrqgo..", "...oyrrrrqgo...", "....oyrrqgo....", ".....oyqgo.....", "......ogo......", ".......o......."], { R: "#ff9486", r: "#e8374e", q: "#9d2348" });
item("key", ["....oooo....", "...oYyygo...", "..oYyooygo..", "..oyo..ogo..", "..oyo..ogo..", "..oyyooggo..", "...oyyggo...", "....oYgo....", "....oygo....", "....oygoooo.", "....oyyyygo.", "....oygoogo.", "....oyyygo..", "....oygoo...", ".....oo....."]);
item("spirit_jar", ["....oooooo....", "....oKKkko....", "....oooooo....", "...oCccccBo...", "..oCcLLLccBo..", ".oCcLffLLccBo.", ".oCLfLLLLLcBo.", ".oCLEELLEELBo.", ".oCLEfLLEfLBo.", ".oCLLLLLLLLBo.", ".oClLLlLLlLBo.", "..ocLcllcLBo..", "...oBBBBBBo...", "....oooooo...."], { C: "#e8fbff", c: "#7fb8c8", B: "#4a7a98", L: "#8dffc0", f: "#ffffff", l: "#4fd894", E: "#12443c" });
item("lantern", ["....oooo....", "...oM..mo...", "..oM....no..", "...oooooo...", "..oGyyyygo..", ".oooooooooo.", ".oyonFnnogo.", ".oynFYFnngo.", ".oynYfYFngo.", ".oyFYffYFgo.", ".oyoFYYFogo.", ".oooooooooo.", ".oGyyyyyggo.", "..oooooooo.."], { Y: "#ffe58a", F: "#ff9f3a", f: "#fffbe0", n: "#7a3f2a" });
item("tide_medallion", ["....oyyo....", "....o..o....", "....oooo....", "..ooYYyyoo..", ".oYocccogyo.", "oYocffCccogo", "oyoffccfcogo", "oyfCcccfBogo", "oyCccBffBBgo", "oycBBBBBBogo", ".oyoBffBogo.", "..oyyyyggo..", "...oooooo..."], { c: "#4fb0cf", C: "#a8ecf4", B: "#2566a8", Y: "#fff3c4" });
item("seal_fragment", ["......oo......", ".....oLCo.....", "....oLCCCo....", "...oLfCCCco...", "..oLfCCpCcco..", "..oLCCpPpcco..", ".oLCCpPYPpcao.", ".oCCCCpPpccao.", "..oCCCCpccao..", "..ocCCCcccao..", "...occCccao...", "....occcao....", ".....ooao.....", ".......o......"], { L: "#ffffff", C: "#b8d4ff", c: "#7c96ea", a: "#4a55b0", p: "#ffd76a", P: "#ffe9a0", Y: "#ffffff", f: "#ffffff" });

// ---- HUD hearts (11x10) ----
const H = ["..ooo.ooo..", ".oRRrorrro.", "oRfRrrrrrqo", "oRRrrrrrrqo", "orrrrrrrqqo", ".orrrrrqqo.", "..orrrqqo..", "...orqqo...", "....oqo....", ".....o....."];
const HP = { R: "#ff9486", r: "#e8374e", q: "#9d2348" }, EP = { R: "#8d7aa0", r: "#5a4668", q: "#4a3858", f: "#8d7aa0" };
const full = S(H, HP), empty = S(H, EP), half = empty.clone(); full.each((x, y) => { if (x < 5 && full.has(x, y)) half.set(x, y, full.get(x, y)); }); for (let y = 2; y < 8; y++) if (full.has(5, y)) half.set(5, y, rgb("#6b1a38"));
reg("heart_full", full); reg("heart_half", half); reg("heart_empty", empty);
reg("hud_key", S([".oooo.......", "oYyygo......", "oyoogooooooo", "oyoogyyyyyyo", "oyoogggogogo", "oyyggoooooo.".replace("oooooo", "ooogogo").slice(0, 12), ".oooo..o.o.."]));
reg("hud_jar", S(["..oooooo..", "..oKKkko..", ".oCccccBo.", "oCcLLLLcBo", "oCLELLELBo", "oCLELLELBo", "oCLLLLLLBo", ".oCLlLlBo.", "..oooooo.."], { C: "#e8fbff", c: "#7fb8c8", B: "#4a7a98", L: "#8dffc0", l: "#4fd894", E: "#12443c" }));
// the jar in the spirit-jar revival scene: glass, cork, and the spirit inside
reg("jar_big", [0, 1, 2, 3].map(k => {
  const b = new Buf(40, 48), G = ramp("#2c4a6c #3f6c8c #5f98ac #9fd4dc #e8fbff"), prof = y => (y < 15 ? 9 : y < 21 ? 9 + (y - 15) * 1.35 : y < 38 ? 17 : 17 - ((y - 38) / 8) ** 2 * 5);
  b.each((x, y) => { if (y < 12 || y > 45) return; const w = prof(y), u = (x - 19.5) / w; if (Math.abs(u) >= 1) return; const e = 1 - Math.abs(u); b.set(x, y, e < .14 ? (u < 0 ? G[3] : G[1]) : y > 43 ? G[1] : mix(rgb("#12243c"), G[1], .3 + (y - 12) / 90)); });
  const L = ramp("#1f8a6c #4fd894 #8dffc0 #d8ffe8"), sw = [0, 1, 0, -1][k];                    // the spirit
  b.each((x, y) => { const cy = 28 + (k & 1), d = Math.hypot((x - 19.5) / 9.6, (y - cy) / 9), tail = y > cy + 4 && y < 42 + Math.sin(x * .9 + k * 1.57) * 2.4 && Math.abs(x - 19.5 - sw) < 9.6 - Math.abs(y - cy - 6) * .3; if (d < 1 || tail) b.set(x, y, pick(L, clamp(.72 - (x - 15) / 34 - (y - 20) / 48 + bay(x, y) * .12, 0, .99))); });
  for (const x of [14, 22]) { b.rect(x, 26 + (k & 1), 3, 5, rgb("#12443c")); b.rect(x + 1, 26 + (k & 1), 1, 2, rgb("#ffffff")); } b.rect(18, 33 + (k & 1), 3, 2, rgb("#12443c"));
  b.rect(7, 21, 2, 12, G[4]); b.rect(9, 19, 2, 3, G[4]); b.rect(7, 35, 2, 2, G[4]);             // shine on the glass
  b.rect(9, 11, 22, 3, G[3]); b.rect(9, 13, 22, 1, G[1]); b.rect(12, 4, 16, 8, rgb("#a86c42")); b.rect(12, 4, 16, 2, rgb("#d79a5c")); b.rect(25, 6, 3, 6, rgb("#7d4d32")); for (const [x, y] of [[15, 8], [20, 9], [18, 7], [23, 10]]) b.set(x, y, rgb("#6b3f2a"));
  return b.outline(rgb("#0b2038"));
}));

// ---- chest, tombstone (drawn at tile origin) ----
const CP = { h: "#b06a3a", H: "#d9975a", d: "#6e3a2c", y: "#ffd76a", g: "#c08a3a", Y: "#fff3c4", n: "#24172e" };
reg("chest_closed", S(["..oooooooooooo..", ".oyHHHHHHHHHHyo.", "oyHhhhhhhhhhhhgo", "oyHhhhhhhhhhhhgo", "oyddddddddddddgo", "oyyyyyoooooyyyyo", "oggggoYYyygogggo", "oooooYynnygooooo", "oyHHHoynnygoHhgo", "oyhhhoyyngohhdgo".slice(0, 16), "oyhhhhoooohhhdgo", "ogddddddddddddGo", ".oooooooooooooo."], CP), { ax: 0, ay: 1 });
// lid thrown back, empty inside
reg("chest_open", S(["..oooooooooooo..", ".oydddddddddddyo".slice(0, 15) + "o", "oydddddddddddddo".slice(0, 14) + "go", "oydhhhhhhhhhhdgo", "oydhhhhhhhhhhdgo", "ogyyyyyyyyyyyyGo", ".oooooooooooooo.", "oynnnnnnnnnnnngo", "oynnnnnnnnnnnngo", "oydnnnnnnnnnndgo", "oyyyyyyyyyyyyyyo", "ogggggggggggggGo", "oyHHHHHHHHHHHhgo", "oyhhhhhhhhhhhdgo", "oyhhhhhhhhhhhdgo", "ogddddddddddddGo", ".oooooooooooooo."], CP), { ax: 0, ay: -3 });
reg("tombstone", S(["....oooooooo....", "..ooWWWWwwwwoo..", ".oWWWwwwwwwwvvo.", ".oWwwwwddWwwvvo.", "oWWwwwwddWwwvvvo", "oWwwddddddddWvvo", "oWwwddddddddWvvo", "oWwwwWWddWWWvvvo", "oWwwwwwddWwwvvvo", "oWwwwwwddWwwvvvo", "oWwwwwwwWWwwvvvo", "oWlwwwwwwwwvvvlo", "ollllwwwwvvvllio", "oooooooooooooooo"], { W: "#e4e0ea", w: "#b4afc4", v: "#857f9c", d: "#5d5674", l: "#6db352", i: "#3f8a4b" }), { ax: 0, ay: 1 });

// ---- sword in hand (blade pointing down; other directions are rotations) ----
{
  const mk = n => { const r = ["oyyyyyyo", ".oogyoo.", "..oWmo.."]; for (let i = 0; i < n; i++) r.push("..oWmo.."); r.push("..oWmo..", "..oWo...", "...o...."); return S(r, { W: "#ffffff", m: "#a3b4dc" }); };
  const D = [mk(4), mk(8)], all = {};
  all.down = D; all.left = D.map(b => b.rot()); all.up = D.map(b => b.rot().rot().flip()); all.right = all.left.map(b => b.flip());   // mirrored, so the light stays top-left
  for (const d in all) reg("sword_" + d, all[d]);
}
// ---- slash arc: 4 frames, facing right; engine rotates ----
reg("slash", [0, 1, 2, 3].map(k => { const b = new Buf(28, 36); b.each((x, y) => { const dx = x + 2, dy = y - 17.5, r = Math.hypot(dx, dy), a = Math.atan2(dy, dx), head = [-.25, .7, 1.25, 1.3][k], tail = [-1.3, -1.25, -.7, .1][k]; if (a > head || a < tail) return; const u = (a - tail) / (head - tail), w = 6.5 * u * (1 - k * .14) * Math.min(1, (1 - u) * 5 + .3); if (r < 23 && r > 23 - w) b.set(x, y, r > 21.6 - (1 - u) ? rgb("#ffffff") : r > 23 - w * .65 ? rgb("#c4f0ff") : rgb("#6fb4f0")); }); return b; }));

// ---- projectile orb: greyscale, tinted by the engine ----
reg("orb", [0, 1, 2, 3].map(k => { const b = new Buf(15, 15); b.each((x, y) => { const d = Math.hypot(x - 7, y - 7); if (d < 5.2) b.set(x, y, d < 1.9 ? rgb("#ffffff") : d < 3.4 ? rgb("#e0e0e0") : d < 4.4 ? rgb("#a0a0a0") : rgb("#484848")); }); for (let i = 0; i < 4; i++) { const a = i * 1.57 + k * .39, r = 6.4; b.set(7 + Math.cos(a) * r, 7 + Math.sin(a) * r, rgb("#e0e0e0")); } b.set(5, 5, rgb("#ffffff")); return b; }));
// ---- telegraph tiles, 4 pulse frames each. The engine draws the bright border around the whole danger area.
const tele = (c, a) => [0, 1, 2, 3].map(k => { const b = new Buf(16, 16); b.each((x, y) => b.set(x, y, rgb(c), (x + y + k * 2) % 8 < 3 ? a : a * .5)); return b; });
reg("warn", tele("#ff7a2e", 170)); reg("warn_hot", tele("#ffe07a", 215));
// charge lane: chevrons running the way the charge will go; frames are direction (right, down, left, up) * 4 + pulse
{ const f = [0, 1, 2, 3].map(k => { const b = new Buf(16, 16); b.each((x, y) => { const v = (((x + Math.abs(y - 7.5) - k * 2) % 8) + 8) % 8; b.set(x, y, v < 2.5 ? rgb("#ffc0a0") : rgb("#ff3a4c"), v < 2.5 ? 210 : 100); }); return b; }); reg("lane", [f, f.map(b => b.rot()), f.map(b => b.rot().rot()), f.map(b => b.rot().rot().rot())].flat()); }
reg("trail", [0, 1, 2, 3].map(k => { const b = new Buf(16, 16), P = [[4, 10, 3.4], [10, 8, 3], [7, 5, 2.4], [13, 12, 2]]; P.forEach(([x, y, r], i) => { r -= k * .75; const cy = y - k * 1.2, cx = x + (i & 1 ? k : -k) * .6; if (r > .4) b.each((u, v) => { const d = Math.hypot(u - cx, v - cy); if (d < r) b.set(u, v, rgb((u - cx) + (v - cy) < -r * .3 ? "#fff3dc" : (u - cx) + (v - cy) > r * .7 ? "#b99a78" : "#e4cda8"), 235 - k * 40); }); }); return b; }));
reg("impact", [0, 1, 2, 3].map(k => { const b = new Buf(24, 24); b.each((x, y) => { const dx = x - 11.5, dy = y - 11.5, r = Math.hypot(dx, dy), a = (Math.atan2(dy, dx) + 6.283) % .7854 - .3927, big = Math.floor((Math.atan2(dy, dx) + 6.283) / .7854) & 1, R = (big ? 11.5 : 8) * [.62, 1, 1, 1][k], in0 = [0, 2.5, 6, 8.5][k]; const w = .34 * (1 - r / R) + (k === 0 ? .06 : 0); if (r < R && r >= in0 && Math.abs(a) < w * (3.4 / Math.max(1.5, r * .32)) || k === 0 && r < 4.2) b.set(x, y, rgb(k < 2 ? (r < R * .7 ? "#ffffff" : "#ffe07a") : r < R * .8 ? "#ffe07a" : "#ff9a4a")); }); return b; }));
reg("ripple", [0, 1, 2, 3].map(k => { const b = new Buf(24, 12), rx = 6 + k * 1.8, ry = 2.2 + k * .75; for (let a = 0; a < 6.283; a += .04) { if (k > 1 && Math.floor(a * 3) % 3 === 0) continue; b.set(11.5 + Math.cos(a) * rx, 5.5 + Math.sin(a) * ry, rgb(Math.sin(a) > 0 ? "#eafffb" : "#a4e2ee"), 235 - k * 50); } return b; }));
reg("sparkle", [["..f..", "..f..", "ffyff", "..f..", "..f.."], ["f...f", ".f.f.", "..y..", ".f.f.", "f...f"], [".....", "..f..", ".fyf.", "..f..", "....."], [".....", ".....", "..f..", ".....", "....."]].map(r => S(r, { f: "#ffffff", y: "#fff3a8" })));
reg("shadow", (() => { const f = []; for (const [w, h] of [[12, 5], [16, 6], [24, 8], [34, 11]]) { const b = new Buf(w, h); b.each((x, y) => { if (((x + .5 - w / 2) / (w / 2)) ** 2 + ((y + .5 - h / 2) / (h / 2)) ** 2 < (w > 20 && (x + y) & 1 ? .8 : 1)) b.set(x, y, rgb("#1c1038"), 96); }); f.push(b); } return f; })());
// ---- UI ----
{ // one arrow per direction (north, east, south, west), each lit from the top left
  const base = S(["....oo....", "...owwo...", "..owwwwo..", ".owwwwwwo.", "owwwwwwwwo", "ooowwwwooo", "..owwwwo..", "..owwwwo..", "..oooooo.."].concat([".........."]), { w: "#c8c8c8" });
  let b = base; const f = []; for (let i = 0; i < 4; i++) { const src = b.clone(), out = b.clone(); out.map((c, x, y) => { if (c[0] < 100) return c; const o = (i2, j) => !src.has(i2, j) || src.get(i2, j)[0] < 100; return rgb(o(x - 1, y) || o(x, y - 1) ? "#ffffff" : o(x + 1, y) || o(x, y + 1) ? "#8a8a8a" : "#c8c8c8"); }); f.push(out); b = b.rot(); } reg("arrow", f);
}
reg("skull", S(["..ooooooo..", ".oWWWWWwwo.", "oWWWWWWWwwo", "oWooWWoowwo", "oWooWWoowwo", "oWWWooWWwwo", ".oWWWWWwwo.", "..oWoWowo..", "..ooooooo.."], { W: "#ffffff", w: "#c8c8c8" }));
reg("bubble", S([".oooooooo.", "oWWWWWWWWo", "oWWWWWWWWo", "oWWWWWWWWo", "oWWWWWWWWo", "oWWWWWWWWo", "oWWWWWWWWo", "owwwwwwwwo", "oooooooooo", ".oooooooo."], { W: "#fffaf0", w: "#dfd2cc" }));
reg("bubble_tail", S([".wwwwwww.", "oWWWWWWWo", ".oWWWWWo.", "..oWWWo..", "..oWWo...", "..oWo....", "..oo....."], { W: "#fffaf0", w: "#fffaf0" }));
reg("panel", S(["..oooooooooooo..", ".oyyyyyyyyyyyyo.", "oyYyggggggggyYyo", "oyyoooooooooogyo", "oygoNNNNNNNNoGyo", "oygoNNNNNNNNoGyo", "oygoNNNNNNNNoGyo", "oygoNNNNNNNNoGyo", "oygoNNNNNNNNoGyo", "oygoNNNNNNNNoGyo", "oygoNNNNNNNNoGyo", "oygoNNNNNNNNoGyo", "oyyoooooooooogyo", "oyYyGGGGGGGGyYgo", ".oggggggggggggo.", "..oooooooooooo.."], { N: "#2a1f45", y: "#e6b04a", g: "#b0703a", G: "#8a4f34", Y: "#fff0b8" }));
reg("tag", S([".oooooo.", "oLLLLLLo", "oNNNNNNo", "oNNNNNNo", "oNNNNNNo", "oNNNNNNo", "onnnnnno", ".oooooo."], { N: "#3a2c5c", n: "#2a1f45", L: "#5b4a92" }));
reg("icon_sword", I.item_sword.frames[0]); reg("icon_chat", S(["..oooooooooo..", ".oWWWWWWWWWWo.", "oWWWWWWWWWWWWo", "oWWooWooWooWWo", "oWWooWooWooWWo", "oWWWWWWWWWWWWo", "oWWWWWWWWWWWwo", ".owwwwwwwwwwo.", "..oowwwooooo..", "...oWwo.......", "...owo........", "...oo........."], { W: "#fffaf0", w: "#cfc0d0" }));

// ---- title screen: the sword in its stone, big enough to be a landmark ----
{
  const r = [".....ooooo.....", "....oYyyygo....", "....oyCcygo....", "....oygggGo....", ".....ooooo.....", ".....oKKko.....", ".....okkKo.....", ".....oKKko.....", ".....okkKo.....", ".oyoooooooooyo.", "oyYyyyyCcyyyggo", ".ogoggcBggogoo.", "...o.ooooo.o..."];
  for (let i = 0; i < 19; i++) r.push(i % 6 === 4 && i < 16 ? "....oWwCmno...." : "....oWWwmno....");
  const sw = S(r.map(q => q.padEnd(15, ".")), { W: "#ffffff", w: "#dbe6ff", m: "#a3b4dc", n: "#6d7cb4", C: "#a8ecf4", c: "#4fb0cf", B: "#2566a8" });
  reg("title_sword", sw);
  const K = ramp("#3b3050 #5b5273 #7f7594 #aba2b8 #d8cfd6"), st = sculpt(46, 24, [
    { x: 23, y: 16, rx: 21, ry: 8, c: K, z: 0, h: 4, p: 2.6 }, { x: 22, y: 10, rx: 14, ry: 7, c: K, z: 3, h: 4, p: 2.8 },
    { x: 36, y: 17, rx: 7, ry: 5, c: K, z: 4, h: 3, p: 2.6 }, { x: 9, y: 18, rx: 7, ry: 4.4, c: K, z: 4, h: 3, p: 2.6 }]);
  st.each((x, y) => { if (!st.has(x, y)) return; const n = noise(x / 4, y / 3, 61); if (y > 13 && n > .62) st.set(x, y, pick(ramp("#1f5f49 #2c7a4a #56a84f"), clamp(n + bay(x, y) * .1 - .1, 0, .99))); });
  st.rect(17, 3, 11, 2, rgb("#2b2344")); st.rect(18, 5, 9, 1, rgb("#5b5273"));   // the slot the blade sits in
  reg("title_stone", st);
}
reg("ripple_big", [0, 1, 2, 3].map(k => { const b = new Buf(60, 18); for (const [rx, ry, a] of [[22 + k * 2, 5 + k * .7, 235 - k * 45], [16 + k * 2, 3.4 + k * .7, 160 - k * 35]]) for (let t = 0; t < 6.283; t += .012) { if (Math.floor(t * 4 + k) % 5 === 0) continue; b.set(29.5 + Math.cos(t) * rx, 8.5 + Math.sin(t) * ry, rgb(Math.sin(t) > 0 ? "#eafffb" : "#a4e2ee"), a); } return b; }));
module.exports = { I };
