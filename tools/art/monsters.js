// Monsters and bosses. Forms are sculpted from shaded volumes, then detailed by hand with pixel maps.
"use strict";
const { Buf, spr, mir, ramp, rgb, pick, bay, clamp, hash, sculpt, INK, noise, mix } = require("./lib");
const C = {
  slime: ramp("#1c6b52 #2d9a55 #55c45a #93e36c #d3f79a"), swamp: ramp("#2f3f2c #4c6134 #75853a #a3a94a #d6cf72"), ooze: ramp("#33204f #54347c #7d52ab #a97bd0 #dcb2f0"),
  tan: ramp("#5a3230 #8a5238 #b87c4a #dba868 #f6d69a"), fur: ramp("#3c3350 #5c5272 #857d98 #b2abbd #dfdadd"), red: ramp("#6e1f3c #a82f42 #dc5244 #f58a5e"),
  chit: ramp("#2a1c38 #43305a #634a7e #8c6fa6"), teal: ramp("#113c52 #17626e #26928c #53c2a4 #a9ebc4"), belly: ramp("#7a9a5a #b3c46a #e0e09a #fbf6cc"),
  toad: ramp("#143a3a #1c5c44 #2f8848 #63b050 #a8d868"), toadb: ramp("#8a8a48 #c0b85c #e8dc86 #fbf5c4"), steel: ramp("#221a3c #3a3058 #5a4f80 #857cab #bdb6d6"),
  gold: ramp("#6e3f2c #b0703a #e6b04a #ffe08a"), cape: ramp("#3a1030 #6e1c40 #a52f4c #d4555a"), ghost: ramp("#3e3f86 #5f66b4 #8c98dc #c3d0fb #f3f7ff"), drown: ramp("#1f3f48 #356a64 #569680 #8cc4a0 #c8ecc4"),
  bone: ramp("#8b7c8c #c9bdb4 #ede3d2 #fffaf0"), weed: ramp("#17444a #1f6b50 #3c9a54 #86cc62"),
};
const put = (b, rows, x, y, pal) => b.blit(spr(rows, pal), x, y);
const M = {}, D = {};
const reg = (k, frames, ax, ay, o = {}) => { M[k] = { frames, ax, ay, ...o }; };

// ---- helpers for deaths: every death starts from the living sprite, so the creature stays recognisable
const drop = (b, rows) => { // take rows out of a sprite and let everything above settle down
  const o = new Buf(b.w, b.h), keep = []; for (let y = b.h - 1; y >= 0; y--) if (!rows.includes(y)) keep.push(y);
  keep.forEach((y, i) => { for (let x = 0; x < b.w; x++) { const a = b.a(x, y); if (a) o.set(x, b.h - 1 - i, b.get(x, y), a); } }); return o;
};
const span = (a, n) => Array.from({ length: n }, (_, i) => a + i);
const vflip = b => b.rot().rot().flip();
const lean = (b, k) => { const o = new Buf(b.w, b.h); b.each((x, y) => { const a = b.a(x, y); if (a) o.set(x + Math.round((b.h - 1 - y) * k), y, b.get(x, y), a); }); return o; };
// Remains: a step darker and greyer with a soft outline, so they never compete with live monsters or pickups
const mute = b => b.map(c => { const l = (c[0] + c[1] + c[2]) / 3; return l < 50 ? mix(c, [96, 80, 108], .4) : mix(c, [84, 70, 96], .3); });
const rim = (b, col, y0, y1, ok) => { for (let y = y0; y < y1; y++) for (let x = 1; x < b.w; x++) if (b.has(x, y) && !b.has(x - 2, y)) { if (ok(b.get(x, y))) b.set(x, y, rgb(col)); break; } return b; };
const XEYE = ["o.o", ".o.", "o.o"];

// ---- blobs ----------------------------------------------------------------
function blob(R, phase, o = {}) {
  const w = o.w || 24, h = o.h || 24, s = Math.sin(phase * Math.PI * 2), rx = (o.rx || 8.6) - s * 1.3, ry = (o.ry || 6.7) + s * 1.5, b = new Buf(w, h), cx = w / 2 - .5, by = h - 3, my = by - ry * .9;
  b.each((x, y) => {
    if (y > by) return; const dx = (x - cx) / rx, dy = (y - my) / (y < my ? ry * 1.1 : ry * .9), q = Math.abs(dx) ** 2.3 + Math.abs(dy) ** 2.3;
    if (q < 1) { let v = .62 - dx * .28 - dy * .42 + bay(x, y) * .08; if (dy > .55) v += .16; b.set(x, y, pick(R, clamp(v, 0, .79))); }
  });
  for (let y = 0; y < h; y++) for (const e of [-1, 1]) { const X = e < 0 ? b.d.length && [...Array(w).keys()].find(x => b.has(x, y)) : [...Array(w).keys()].reverse().find(x => b.has(x, y)); if (X !== undefined && !b.has(X, y - 1) && !b.has(X, y + 1)) b.clear(X, y); }
  if (o.core) o.core(b, cx, my, s);
  b.outline(rgb(o.ink || INK));
  const ey = Math.round(by - ry * .98), hy = Math.round(by - ry * 1.62);
  o.face(b, Math.round(cx), ey, s);
  put(b, [".fff", "ff..", "f..."], Math.round(cx) - 5, hy);
  if (o.top) o.top(b, Math.round(cx), Math.round(by - ry * 1.95), s);
  return b;
}
const hops = [0, .25].concat([0, .08, .16, .08, 0, -.08, -.16, -.08]);
const eyes = (c, gl) => (b, x, y) => { b.set(x, y + 4, rgb("#1c6b52")); b.set(x + 1, y + 4, rgb("#1c6b52")); for (const e of [x - 3, x + 3]) { b.rect(e, y, 2, 4, rgb(c)); b.set(e, y, rgb(gl)); } };
reg("slime", hops.map(p => blob(C.slime, p, { ink: "#123f45", face: eyes("#15303a", "#ffffff") })), -4, -6, { loop: 2 });
reg("swamp_blob", hops.map(p => blob(C.swamp, p, {
  ink: "#1f2a28", rx: 9.2, ry: 6.4,
  face: (b, x, y) => { for (const e of [x - 4, x + 2]) { b.rect(e, y, 3, 3, rgb("#ffe45c")); b.set(e + 1, y + 1, rgb("#1f2a28")); b.set(e + 1, y + 2, rgb("#1f2a28")); } b.rect(x - 3, y + 5, 7, 1, rgb("#1f2a28")); b.set(x - 4, y + 4, rgb("#1f2a28")); b.set(x + 4, y + 4, rgb("#1f2a28")); },
  core: (b, x, y, s) => { // clots and mud drips breaking the outline
    for (const [i, j] of [[5, 3], [-6, 2], [2, 5]]) if (b.has(Math.round(x + i), Math.round(y + j))) { b.set(x + i, y + j, C.swamp[1]); b.set(x + i + 1, y + j, C.swamp[1]); }
    const w = Math.round(9 - s * 1.3); for (const [q, n] of [[-w + 1, 3], [w - 3, 2], [w - 7, 2]]) b.rect(Math.round(x) + q, 21 - (n > 2 ? 2 : 1), 2, n, C.swamp[1]);
    for (let q = -7; q < -1; q++) if (b.has(Math.round(x + q), Math.round(y - 4))) b.set(Math.round(x + q), Math.round(y - 4), C.swamp[4]);
  },
  top: (b, x, y, s) => put(b, ["....ooo.", "..ooLLlo", ".oLloolo", ".olo..o.", "oilo....", "oio.....", ".o......"], x - 6, y - 3, { o: "#1f2a28", L: "#a8cf62", l: "#5f9a48", i: "#3a6b40" }),
})), -4, -6, { loop: 2 });
reg("dungeon_slime", hops.map(p => blob(C.ooze, p, {
  ink: "#1d1233", rx: 9.4, ry: 7.4,
  core: (b, x) => { for (const q of [-6, 4]) b.rect(Math.round(x) + q, 20, 3, 2, rgb("#54347c")); },
  face: (b, x, y) => put(b, ["oo....oo", "xoo..oox", "xxoooxxx".slice(0, 8), "xx....xx"], x - 3, y - 1, { o: "#1d1233", x: "#ff6a5c" }),
})), -4, -6, { loop: 2 });
const splat = (R, ink, o, extra) => [0, 1, 2, 3].map(k => {
  const hurt = (b, x, y) => { put(b, ["o..", ".o.", "o.."], x - 4, y, { o: ink }); put(b, ["..o", ".o.", "..o"], x + 2, y, { o: ink }); };
  if (k === 0) { const b = blob(R, -.25, { ...o, ink, face: hurt }); return b; }
  const b = new Buf(24, 24), rx = [0, 9, 10.4, 9.4][k], ry = [0, 4.6, 3, 2.4][k], cy = 21 - ry;
  b.each((x, y) => { const dx = (x - 11.5) / (rx + (noise(x / 2.4, y / 1.6, k + 3) - .5) * 3.6), dy = (y - cy) / (ry + (noise(x / 2.2, 2, k) - .5) * 1.8); if (dx * dx + dy * dy < 1) b.set(x, y, pick(R, clamp((k === 3 ? .5 : .62) - dx * .18 - dy * .34 + bay(x, y) * .08, 0, .79))); });
  const fly = k === 1 ? [[2, 9], [20, 8], [7, 5], [15, 4]] : k === 2 ? [[0, 14], [22, 13], [5, 11], [17, 10]] : [[0, 21], [21, 20]];
  for (const [x, y] of fly) { b.rect(x, y, 2, 2, R[2]); b.set(x, y, R[3]); }
  b.outline(k === 3 ? R[0] : rgb(ink)); put(b, ["ff"], 7, Math.round(cy - 1)); if (k === 1) hurt(b, 11, 15); if (extra) extra(b, k); return b;
});
D.slime = splat(C.slime, "#123f45", {});
D.swamp_blob = splat(C.swamp, "#1f2a28", { rx: 9.2, ry: 6.4 }, (b, k) => { put(b, ["ooo...", "oLlooo", ".oollo", "...oo."], 9 + k, [0, 10, 14, 17][k], { o: "#1f2a28", L: "#a8cf62", l: "#5f9a48" }); if (k < 3) for (const [x, y] of [[8, 19], [17, 18]]) b.set(x, y, C.swamp[4]); });
D.dungeon_slime = splat(C.ooze, "#1d1233", { rx: 9.4, ry: 7.4 });
[D.slime, D.swamp_blob, D.dungeon_slime].forEach(d => mute(d[3]));

// ---- bat -------------------------------------------------------------------
const BP = { W: "#b07fc6", w: "#74488f", b: "#4d2c66", B: "#8d5aae", f: "#ffffff", x: "#ff5148" };
const bat0 = mir(["oo.........", "oWoo.......", "oWWWo..oo..", "oWwWWo.oBo.", "owWwWWoBBoo", "owwWwwWBBBB", ".owwwwWBxxB", ".owowwwBxfB", "..o.owoBBBB", "....o.oobBf", "......oobBB", ".......oooo"], { W: "w" });
const bat1 = mir(["...........", ".......oo..", "...ooo.oBo.", "..oWWWoBBoo", ".oWWWwWBBBB", "oWWwWwWBxxB", "oWwwwwwBxfB", "owwowwoBBBB", "owo.owoobBf", "oo...oooobB", "........ooo"], { W: "w" });
const batX = r => r.map(q => q.replace(/x/g, "o").replace(/f/g, "B"));
reg("bat", [spr(bat0, BP), new Buf(22, 14).blit(spr(bat1, BP), 0, 2)], -3, -6, { fly: 1 });
D.bat = [[spr(batX(bat0), BP), 1], [vflip(spr(batX(bat1), BP)), 6], [vflip(spr(batX(bat1), BP)), 12],
  [mute(spr(["....o............o....", "..ooWo..oooooo..oWoo..", ".oWWWwoobBBBBboowWWWo.", "owwWwwWobWBBWbowwWwwwo", "owowwwwobBBBBbowwwwowo", ".o.owowoBoBBoBowowo.o.", "....o.ooBBooBBoo.o....", ".......oo.oo.oo......."], BP)), 14]].map(([b, y]) => new Buf(22, 24).blit(b, 0, y));

// ---- scorpion --------------------------------------------------------------
C.rust = ramp("#4a2030 #7a3a34 #a8583a #d0854c #f3c283");
const limb = (b, pts, c) => { for (let i = 0; i < pts.length - 1; i++) { const [x0, y0] = pts[i], [x1, y1] = pts[i + 1], n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1); for (let q = 0; q <= n; q++) { b.set(x0 + (x1 - x0) * q / n, y0 + (y1 - y0) * q / n, c); b.set(x0 + (x1 - x0) * q / n, y0 + (y1 - y0) * q / n + 1, c); } } };
const claw = (b, x, y, s, open) => put(b, (s < 0 ? r => r : r => r.map(q => [...q].reverse().join("")))(open ? [".oo.oo.", "oLloolo", "oLo..lo", "oLlo.lo", "oLlllro", ".olllo.", "..ooo.."] : ["..ooo..", ".oLloo.", "oLlolo.", "oLlolro", "oLlllro", ".olllo.", "..ooo.."]), x - 3, y - 3, { o: INK, L: "#f3c283", l: "#d0854c", r: "#a8583a" });
const scorp = (k, tail = 0) => { // tail: 0 raised, 1 falling
  const R = C.rust, b = new Buf(28, 30);
  for (const s of [-1, 1]) for (let a = 0; a < 3; a++) { const u = (a + k + (s > 0 ? 1 : 0)) & 1, x0 = 14 + s * 5, y0 = 21 + a * 1.6; limb(b, [[x0, y0], [x0 + s * (4 + (a === 1 ? 1 : 0)), y0 - 2 + a - u], [x0 + s * (6 + (a === 1 ? 1 : 0)), y0 + 1.4 + a * .8 - u]], R[1]); }
  for (const s of [-1, 1]) limb(b, [[14 + s * 5, 20], [14 + s * 9, 18 - k]], R[2]);
  b.outline(rgb(INK));
  const T = tail ? [[18, 15, 2.6], [21, 13, 2.4], [23.6, 15, 2.2], [25, 18, 2]] : [[15.5, 15, 2.8], [18, 12.4, 2.6], [19.4, 9, 2.4], [18, 6 - k * .5, 2.2], [15, 4.4 - k * .5, 2]];
  b.blit(sculpt(28, 30, T.map(([x, y, r], i) => ({ x, y, rx: r, ry: r * .92, c: R, z: i * 3, h: 2, amb: .5 })), { gap: .4 }), 0, 0);
  b.blit(sculpt(28, 30, [{ x: 14, y: 21, rx: 7, ry: 4.6, c: R, z: 2, h: 3 }, { x: 14, y: 18, rx: 5.4, ry: 3, c: R, z: 1, h: 3 }, { x: 14, y: 23.6, rx: 4.6, ry: 2.8, c: R, z: 5, h: 2.6, amb: .52 }], {}), 0, 0);
  if (tail) put(b, [".oo.", "orro", "oqro", ".oqo", "..o."], 23, 19, { r: "#dc5244", q: "#6e1f3c" }); else put(b, ["..ooo", ".orRo", "orRro", "orro.", "oqo..", "oq...", ".o..."], 9, 3 - k, { R: "#ff9d6e", r: "#dc5244", q: "#6e1f3c" });
  claw(b, 4, 16 - k, -1, k); claw(b, 23, 16 - (1 - k), 1, !k);
  put(b, ["xo..ox", "oo..oo"], 11, 22, { x: "#ffe45c" }); return b;
};
reg("scorpion", [scorp(0), scorp(1)], -6, -13);
D.scorpion = [scorp(0), scorp(1, 1), 0, 1].map((q, k) => { if (k < 2) { put(q, ["oo..oo", "oo..oo"], 11, 22); return q; }
  const R = C.rust, b = new Buf(28, 30); for (const x of [6, 10, 14]) for (const s of [0, 1]) limb(b, [[x + s * 2, 23], [x - 1 + s * 4, 18 + (k - 2)], [x + s * 2, 17 + (k - 2)]], R[1]); b.outline(rgb(INK));
  b.blit(sculpt(28, 30, [{ x: 11, y: 24.4, rx: 7, ry: 3.4, c: ramp("#7a3a34 #b87350 #dba878 #f6d6a4"), z: 3, h: 3, t: (X, Y) => (X % 4 === 0 ? -.16 : 0) }, { x: 18, y: 25, rx: 2.4, ry: 2, c: R, z: 1, h: 2 }, { x: 21.4, y: 25.4, rx: 2.1, ry: 1.8, c: R, z: 0, h: 2 }], {}), 0, 0);
  put(b, [".oo..", "oqqoo", ".oqqo", "..oo."], 23, 23, { q: "#6e1f3c" }); claw(b, 3, 25, -1, 1); return k === 3 ? mute(b) : b; });

// ---- skeleton --------------------------------------------------------------
const SK = ["....oooooooo....", "...oWWWWWWwwo...", "..oWWWWWWWwwwo..", "..oWWWWWWWWwwo..", "..oWoooWWoooWo..", "..oWoxoWWoxowo..", "..owwooWWoowwo..", "...owwwoowwwo...", "....oWoWwowo....", "....ovovvovo....", ".....oooooo.....", "..oowwoWWowwoo..", ".oWooWWwwWWoowo.", ".owo.oovvoo.owo.", ".owooWWwwWWoowo.", ".owo.oovvoo.owo.", ".oWWo.oWwo.oWWo.", "..oo.oWWwwo.oo..", "....oWwoowwo....", "....owo..owo....", "....oWoo.oWoo...", "....oWWo.oWWo...", "....oooo.oooo..."];
const SKR = ["..oo.oWWwwo.oo..", "...oWwoooowwo...", "...owo...owwo...", "...oWoo..oooo...", "...oWWo.........", "...oooo........."], SKL = SKR.map(r => [...r].reverse().join("")); SKL[0] = SKR[0];
const stepped = legs => SK.slice(0, 17).concat(legs);
const sword = ["..o", ".oMo", ".oMo", ".oMo", ".oMo", ".oMo", ".omo", ".omo", ".omo", "ooooo", "oyyyo", ".oko", ".oo"], SWP = { M: "#eef2ff", m: "#9aa6c8", y: "#e6b04a", k: "#6b3f2a" };
reg("skeleton", [SKL, SKR].map((legs, k) => new Buf(24, 26).blit(spr(stepped(legs)), 3, 3).blit(spr(sword, SWP), 16, 6 - k)), -3, -11);
{
  const skull = ["..oooooo..", ".oWWWWwwo.", "oWWWWWWwwo", "oWooWWoowo", "oWooWWoowo", "owwWoowwwo", ".owwwwwwo.", "..owowoo..", "...o.o...."], bones = ["oo..........oo", "oWoo......ooWo", "oWwWoo..ooWWwo", ".oowWWooWWwoo.", "...ooWWwwoo...", ".ooWWwoowwwoo.", "oWWwoo..oowwWo", "owoo......oowo", "oo..........oo"].slice(1, 8), lying = spr(sword, SWP).rot();
  D.skeleton = [0, 1, 2, 3].map(k => { const b = new Buf(24, 26);
    if (k === 0) { b.blit(drop(new Buf(24, 26).blit(spr(stepped(SKR)), 3, 3), span(15, 5)), 0, 0); b.blit(spr(sword, SWP), 17, 12); return b; }
    b.blit(lying, 11, 21); b.blit(spr(bones), 3, 18); b.blit(spr(skull), [0, 5, 3, 2][k], [0, 10, 12, 13][k]); return k === 3 ? mute(b) : b; });
}

// ---- phantom / drowned one ---------------------------------------------------
const wraith = (R, k, o) => {
  const b = new Buf(24, 28), t = k * 2.8;
  for (let y = 2; y < 27; y++) for (let x = 0; x < 24; x++) {
    const u = (y - 2) / 24, sway = Math.sin(u * 5 + t) * u * 1.8, hw = y < 11 ? Math.sqrt(Math.max(0, 1 - ((y - 10.5) / 8.6) ** 2)) * 7.3 : 7.3 + (y - 11) * .1 - Math.max(0, y - 20) * .45, dx = (x - 11.5 - sway) / hw;
    if (Math.abs(dx) >= 1) continue; if (y > 20 && ((x + (k ? 2 : 0)) % 5 < (y - 20) * .8 - .4)) continue;
    b.set(x, y, pick(R, clamp(.74 - dx * .26 - u * .44 + bay(x, y) * .1 + (Math.sin(dx * 9 + t) > .75 && y > 12 ? -.14 : 0), 0, .99)));
  }
  b.outline(rgb(o.ink)); if (o.rim) rim(b, o.rim, 3, 21, c => c[2] > 120); o.face(b, k); return b;
};
reg("phantom", [0, 1].map(k => wraith(C.ghost, k, {
  ink: "#26235c", rim: "#e4ecff", face: (b, k) => {
    put(b, ["..oooooo..", ".oooooooo.", "ooooooooooo".slice(0, 10), "offoooofPo".slice(0, 10), "oPfooooPfo", "oooooooooo", ".oooooooo.", "..oooooo.."], 7, 6, { o: "#26235c", f: "#ffffff", P: "#a8f0ff" });
    put(b, [".oo..", "oWWoo", "oWwwo", ".ooo."], 2, 15 + k, { o: "#26235c", W: "#e4ecff", w: "#a9b6ec" }); put(b, ["..oo", "ooWWo", "owwWo", ".ooo"], 17, 15 - k, { o: "#26235c", W: "#c3d0fb", w: "#8c98dc" });
  }
})), -4, -14, { fly: 1, alpha: .92 });
D.phantom = [0, 1, 2, 3].map(k => {
  if (k === 3) return mute(new Buf(24, 28).blit(spr(["....oo...oo...", "..oowwooowwo..", ".owWWwwvvwwvo.", "owWwvvowwvvvvo", "oovvooovvoovoo"], { o: "#26235c", W: "#8c98dc", w: "#5f66b4", v: "#3e3f86" }), 5, 22));
  const src = M.phantom.frames[k & 1].clone(), b = new Buf(24, 28); put(src, k < 2 ? ["ff..ff", "fP..Pf", "ff..ff"] : ["P....P"], 9, 8 + (k > 1 ? 1 : 0), { P: "#a8f0ff" });
  src.each((x, y) => { const a = src.a(x, y); if (!a) return; const lim = [28, 19, 13][k]; if (y > lim || (y > lim - 6 && noise(x / 1.8, y / 1.8, 9) < (y - lim + 6) / 6)) return; b.set(x, y - k, src.get(x, y), a - k * 60); });
  for (let i = 0; i < k * 5; i++) b.set(4 + hash(i, k, 3) * 16, [0, 18, 12][k] + hash(i, k, 4) * 7, rgb("#c3d0fb"), 200); return b; });
const DR = [".....oooooo.....", "...ooliilliloo..", "..oliilliiillo..", ".oillissssiilio.", ".oilSSssssssiio.", ".oilSoossoossio.", ".osoLfossoLfoso.", ".osoLLossoLLoso.", ".otsoossssoosto.", ".oitsssttsssilo.", "..otsoeeeosto.i.", ".i.oottttttoo...", "..oqqrRRrrqqoo..", ".osqrRRrrrrqsso.", "ossoqRrorrqotsso", "otsorrroorrqoto.".slice(0, 16), "osooqrrrrqoosto.", "ooo.oqrroqqo.oo.", "....oqroorqo....", "....osoo.oso....", "....osso.osso...", "....oooo.oooo..."];
const DRP = { S: "#c8ecc4", s: "#86c4a4", t: "#4f8f80", R: "#7d7f9c", r: "#5a5c80", q: "#3b3a5e", L: "#f6ffb0", f: "#ffffff", e: "#1f3f48", l: "#5fae55", i: "#256b52" };
const drowned = k => {
  let b = new Buf(24, 26).blit(spr(DR, DRP), 4, 3); const [fx, fw] = k ? [12, 5] : [8, 4], foot = b.crop(fx, 22, fw, 4);
  for (let y = 22; y < 26; y++) for (let x = fx; x < fx + fw; x++) b.clear(x, y); b.blit(foot, fx, 20); // one foot drags, the other steps
  b = b.shift(k ? 1 : 0, 0, 0, 14); put(b, ["l", "i", "l", "i"], k ? 7 : 6, 12, { l: "#5fae55", i: "#256b52" });
  put(b, k ? ["C", "", "", "c"] : [".", "C", "", ".", "", "c"], 2, 19, { C: "#bff4ff", c: "#8fdce0" }); return b;
};
reg("drowned_one", [drowned(0), drowned(1)], -4, -11);
D.drowned_one = [0, 1, 2, 3].map(k => {
  if (k < 2) { const b = drop(drowned(k), k ? span(14, 9) : span(18, 4)); put(b, ["oo.oo"], 9, k ? 19 : 14); return b; }
  const b = new Buf(24, 26); b.each((x, y) => { if (((x - 12) / 11.6) ** 2 + ((y - 23.6) / 2.4) ** 2 < 1) b.set(x, y, rgb("#1f3f58"), 120); });
  b.blit(sculpt(24, 26, [{ x: 12.6, y: 21.4, rx: 5.6, ry: 2.9, c: ramp("#3b3a5e #5a5c80 #7d7f9c"), z: 2, h: 2, t: (X, Y) => (X % 3 === 0 ? -.2 : 0) }, { x: 19.4, y: 22.4, rx: 3.6, ry: 1.6, c: C.drown, z: 1, h: 2 }, { x: 10, y: 24, rx: 3.6, ry: 1.2, c: C.drown, z: 4, h: 1, amb: .6 }, { x: 5, y: 21, rx: 4, ry: 3.4, c: C.weed, z: 4, h: 3 }], { outline: "#17303c" }), 0, k === 2 ? -1 : 0);
  put(b, ["l.i", "il.", ".li"], 7, 22, { l: "#5fae55", i: "#256b52" }); return k === 3 ? mute(b) : b; });

// ---- water serpent (faces right; engine flips it) -----------------------------
const serpent = k => {
  const j = k ? 1 : 0, P = []; const path = [[4, 23 - j * 2, 3], [7, 24 - j * .6, 3.4], [11, 23.5, 3.8], [14, 21.5, 4], [15 - j * .4, 18.5, 4], [13 - j, 15.5, 3.9], [11 - j, 12.5, 3.8], [11.5 - j, 9.5, 3.7]];
  path.forEach(([x, y, r], i) => P.push({ x, y, rx: r, ry: r * .92, c: C.teal, z: i * .9, h: 2.4 }));
  P.push({ x: 15 - j, y: 7, rx: 5.6, ry: 4.4, c: C.teal, z: 10, h: 3 }, { x: 19.5 - j, y: 8.6, rx: 3.6, ry: 2.6, c: C.teal, z: 11, h: 2.6, amb: .5 });
  path.slice(3, 8).forEach(([x, y, r], i) => P.push({ x: x + r * .5, y: y + .4, rx: r * .5, ry: r * .62, c: C.belly, z: 3.4 + i * .9 + 2, h: .6, nl: 1 }));
  const b = sculpt(30, 28, P, { outline: null, gap: 1.6 });
  const fin = rgb("#ff9d6e"), fd = rgb("#d4565a");
  for (const [x, y] of [[12 - j, 1], [11 - j, 2], [12 - j, 2], [10 - j, 3], [11 - j, 3], [9 - j, 4], [8 - j, 5], [9 - j, 5], [7 - j, 8], [6 - j, 9], [7 - j, 9], [7 - j, 13], [8 - j, 14], [7 - j, 14], [9 - j, 18], [10 - j, 18], [2, 20], [1, 19], [2, 21], [1, 20]]) b.has(x, y) || b.set(x, y, (x + y) % 3 ? fin : fd);
  b.outline(rgb("#0f2b3e"));
  put(b, ["ooo", "oYy", "oYo"], 15 - j, 4, { o: "#0f2b3e", y: "#ffc83a", Y: "#fff08a" }); b.rect(18 - j, 9, 5, 1, rgb("#0f2b3e")); put(b, ["W.W"], 19 - j, 10); b.set(22 - j, 7, rgb("#0f2b3e"));
  if (k) put(b, ["..x", "xx.", "..x"], 23 - j, 9);
  return b;
};
reg("water_serpent", [serpent(0), serpent(1)], -5, -12, { face: 1 });
D.water_serpent = [0, 1, 2, 3].map(k => {
  const ink = { o: "#0f2b3e" }; if (k < 2) { let b = serpent(0); put(b, ["ooo", "ooo", "ooo"], 15, 4, { o: "#26928c" }); put(b, XEYE, 15, 4, ink); return k ? lean(drop(b, span(12, 7)), .12) : lean(b, -.12); }
  const P = [[3.4, 23.4, 2], [7, 22, 2.6], [11, 23, 2.8], [15, 21.8, 2.8], [19, 22.4, 2.8]].map(([x, y, r], i) => ({ x, y, rx: r + .8, ry: r, c: C.teal, z: i * .5, h: 2, nl: 1 }));
  [[7, 23.8], [11, 24.8], [15, 23.8], [19, 24.2]].forEach(([x, y]) => P.push({ x, y, rx: 2.8, ry: 1.2, c: C.belly, z: 6, h: .6, nl: 1 }));
  P.push({ x: 23, y: 20.6, rx: 4.4, ry: 3.6, c: C.teal, z: 9, h: 3 }, { x: 26.4, y: 21.6, rx: 2.8, ry: 1.7, c: C.teal, z: 10, h: 2, amb: .52 }, { x: 25.6, y: 24.4, rx: 2.8, ry: 1.1, c: C.teal, z: 5, h: 1 });
  const b = sculpt(30, 28, P, { outline: null }); for (const [x, y] of [[8, 19], [9, 19], [14, 18], [15, 18], [15, 19], [20, 17], [19, 17], [20, 18]]) b.has(x, y) || b.set(x, y, rgb((x + y) % 2 ? "#ff9d6e" : "#d4565a")); b.outline(rgb("#0f2b3e")); put(b, XEYE, 22, 18, ink); put(b, ["x.", ".x"], 28, 23);
  return k === 3 ? mute(b) : new Buf(30, 28).blit(b, 0, -1); });

// ---- swift wolf (faces right) -------------------------------------------------
const wolf = k => {
  const y = k ? -1 : 0, F = C.fur, leg = (x, a, dark, z) => [{ x: x, y: 18.5 + y, rx: 2.4, ry: 3, c: F, z, h: 1.5, amb: dark ? .2 : .42 }, { x: x + a, y: 22 + (k ? -.6 : 0), rx: 1.6, ry: 3, a: -a * .12, c: F, z: z - .2, h: 1.4, amb: dark ? .18 : .42 }];
  const P = [...leg(9, k ? -3 : 1, 1, -2), ...leg(19, k ? 3 : -1, 1, -2), { x: 13, y: 15 + y, rx: 8, ry: 4.4, c: F, z: 2, h: 3 }, { x: 18.5, y: 13.5 + y, rx: 5, ry: 5, c: F, z: 3, h: 3, amb: .5 }, ...leg(7.5, k ? -4 : 0, 0, 3.4), ...leg(20.5, k ? 4 : 0, 0, 3.6),
  { x: 23.5, y: 9.5 + y, rx: 4.6, ry: 4.2, c: F, z: 7, h: 3 }, { x: 28, y: 11.2 + y, rx: 3, ry: 2.1, c: ramp("#857d98 #b2abbd #dfdadd #ffffff"), z: 8.4, h: 2 },
  { x: 3.6, y: (k ? 12 : 14) + y, rx: 4.8, ry: 2.4, a: k ? .1 : .55, c: F, z: 1, h: 2.4, amb: .5 }];
  P.forEach(p => { p.x += 3; });
  if (k) for (const [x, z] of [[4.5, 4], [27.4, 4.2], [6.8, -1], [25, -1]]) P.push({ x: x + 1, y: 23.2, rx: 2.2, ry: 1.2, c: F, z, h: 1.4, amb: z < 0 ? .2 : .5 });
  const raw = sculpt(38, 26, P, { outline: null }), b = new Buf(38, 26).blit(raw, 0, 0);
  for (let x = 9; x < 22; x++) { let q = 0; while (q < 25 && !b.has(x, q)) q++; b.set(x, q, F[1]); if (x % 3) b.set(x, q + 1, F[1]); if (x % 3 === 1) b.set(x, q + 2, F[1]); }
  for (const [X, Y, r] of [[23, 2 + y, ["..F.", ".FF.", ".FdF", "FFdF"]], [27, 2 + y, [".F..", ".FF.", "FdF.", "FdFF"]]]) put(b, r, X, Y, { F: "#857d98", d: "#5c5272" });
  b.outline(rgb("#241c36"));
  put(b, ["ooo.", ".oyo", "..oo"], 25, 8 + y, { y: "#ffd23a", o: "#241c36" }); put(b, ["oo", "oo"], 33, 9 + y, { o: "#241c36" }); put(b, ["oofofo"], 28, 13 + y, { o: "#241c36" }); return b;
};
reg("swift_wolf", [wolf(0), wolf(1)], -12, -10, { face: 1 });
D.swift_wolf = [0, 1, 2, 3].map(k => {
  const F = C.fur, ink = { o: "#241c36" }; if (k < 2) { const b = drop(wolf(0), k ? span(17, 6) : span(19, 3)); return b; }
  const leg = (x, l, d) => ({ x, y: 23 + l * .2, rx: 1.7, ry: l * .5, a: d, c: F, z: 4, h: 1.6, amb: .5 });
  const P = [{ x: 15, y: 19.6, rx: 9, ry: 3.8, c: F, z: 2, h: 3 }, { x: 4.6, y: 21.6, rx: 4.4, ry: 1.7, a: -.2, c: F, z: 1, h: 2, amb: .5 }, leg(9, 4.6, .3), leg(12.4, 4.2, .1), leg(18.6, 4.6, -.1), leg(22, 4.2, -.4), { x: 27, y: 20.4, rx: 4.6, ry: 3.4, c: F, z: 6, h: 3 }, { x: 31.8, y: 21.6, rx: 3, ry: 1.8, c: ramp("#857d98 #b2abbd #dfdadd #ffffff"), z: 7, h: 2 }];
  const b = sculpt(38, 26, P, { outline: null }); for (const [X, Y, r] of [[22, 14, ["F..", "FF.", "dFF", ".dF"]], [26, 13, [".F.", "FF.", "FdF", "FdF"]]]) put(b, r, X, Y, { F: "#857d98", d: "#5c5272" });
  for (let x = 8; x < 21; x++) { let q = 0; while (q < 25 && !b.has(x, q)) q++; b.set(x, q, F[1]); if (x % 3 === 1) b.set(x, q + 1, F[1]); }
  b.outline(rgb("#241c36")); put(b, ["o..", ".oo"], 27, 19, ink); put(b, ["oo", "oo"], 33, 20, ink); b.rect(30, 23, 3, 1, rgb("#241c36")); return k === 3 ? mute(b) : new Buf(38, 26).blit(b, 0, -1); });

// ---- cave spider --------------------------------------------------------------
const line = (b, pts, cols) => { for (let i = 0; i < pts.length - 1; i++) { const [x0, y0] = pts[i], [x1, y1] = pts[i + 1], n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)); for (let q = 0; q <= n; q++) b.set(x0 + (x1 - x0) * q / n, y0 + (y1 - y0) * q / n, cols[i]); } };
const spider = k => {
  const b = new Buf(34, 26), hi = C.chit[3], lo = C.chit[1];
  for (let i = 0; i < 4; i++) { const u = (i + k) & 1, ys = [6, 9, 13, 16][i] + 1, ye = [11, 16, 20, 22][i] - u * 2 + 1, xe = [4, 2, 4, 7][i] + (u ? 1 : 0), xk = [7, 5, 6, 9][i]; line(b, [[13, 13 + i * .6], [xk, ys - u], [xe, ye]], [hi, lo]); line(b, [[20, 13 + i * .6], [33 - xk, ys - u], [33 - xe, ye]], [C.chit[2], lo]); }
  const c = sculpt(34, 26, [{ x: 17, y: 10.5 - k * .5, rx: 6.6, ry: 6, c: C.chit, z: 1, h: 4 }, { x: 17, y: 17 - k * .5, rx: 4.6, ry: 3.8, c: C.chit, z: 4, h: 3, amb: .5 }], { outline: null });
  b.outline(rgb("#160e22")); b.blit(c.clone().outline(rgb("#160e22")), 0, 0);
  put(b, ["xxxx", ".rr.", ".xx.", "xrrx"], 15, 6 - k, { x: "#ff5a48", r: "#ffb05c" }); put(b, ["x.ff.x", ".xoox.", "......", ".W..W.", ".W..W."], 14, 16 - k, { f: "#ff8a6a" });
  return b;
};
reg("cave_spider", [spider(0), spider(1)], -9, -9);
D.cave_spider = [0, 1, 2, 3].map(k => {
  if (k < 2) { const b = drop(spider(k), k ? span(14, 4) : [15, 16]); return b; }
  const b = new Buf(34, 26); for (const s of [-1, 1]) for (let i = 0; i < 3; i++) { const x = 17 + s * (1.5 + i * 2.6), top = 10 + i * 2.4 + (k - 2); line(b, [[x, 19], [x + s * (1 + i * 1.6), top], [x - s * (1.4 - i * .4), top + 2]], [C.chit[3], C.chit[2]]); }
  b.outline(rgb("#160e22")); b.blit(sculpt(34, 26, [{ x: 17, y: 20, rx: 7, ry: 4, c: ramp("#43305a #634a7e #8c6fa6 #ab90bd"), z: 1, h: 3 }], { outline: "#160e22" }), 0, 0);
  put(b, ["qqqq", ".qq.", "qqqq"], 15, 19, { q: "#6e1f3c" }); return k === 3 ? mute(b) : b; });

// ---- bosses (2x2 tiles) --------------------------------------------------------
const AXE = () => {
  const ax = new Buf(18, 44), S = C.steel; ax.rect(8, 2, 2, 40, rgb("#6b3f2a")); ax.rect(8, 2, 1, 40, rgb("#a0673c"));
  ax.each((x, yy) => { const e = Math.hypot(x - 8.5, yy - 9); if (Math.abs(x - 8.5) > 1 && e < 8 && Math.abs(yy - 9) < 3 + Math.abs(x - 8.5) * .75) ax.set(x, yy, e > 6.4 ? rgb("#f3f0ff") : pick(S, .75 - (yy - 9) * .05)); });
  ax.rect(7, 7, 4, 5, rgb("#e6b04a")); return ax.outline(rgb("#160e28"));
};
const warden = (k, o = {}) => { // o: axe, eyes ("dead"), only: "head"
  const y = k ? 0 : 1, S = C.steel, w = 48, h = 52, up = [k ? 0 : 2, k ? 2 : 0];
  const P = [
    { x: 24, y: 34, rx: 17, ry: 17, p: 2.6, c: ramp("#6e1c40 #a52f4c #c94a58 #e06a66"), z: -6, h: 3, clip: (X, Y) => Y < 47 + (((X + k * 2) * 7) % 5 > 2 ? 2 : 0), t: X => (X % 6 < 2 ? -.18 : 0) },
    { x: 17.5, y: 44 - up[0] * .5, rx: 4.8, ry: 6, p: 3, c: S, z: 1, h: 3 }, { x: 30.5, y: 44 - up[1] * .5, rx: 4.8, ry: 6, p: 3, c: S, z: 1, h: 3 },
    { x: 17, y: 48.4 - up[0], rx: 5.4, ry: 2.8, p: 3, c: S, z: 3, h: 3 }, { x: 31, y: 48.4 - up[1], rx: 5.4, ry: 2.8, p: 3, c: S, z: 3, h: 3 },
    { x: 24, y: 29 + y, rx: 11, ry: 10, p: 2.6, c: S, z: 4, h: 5 }, { x: 24, y: 38.6 + y, rx: 9.4, ry: 4, p: 3, c: S, z: 5, h: 3 },
    { x: 8.4, y: 33 + y, rx: 4.2, ry: 6.4, c: S, z: 5, h: 3 }, { x: 39.6, y: 33 + y, rx: 4.2, ry: 6.4, c: S, z: 5, h: 3 }, { x: 7.8, y: 39 + y, rx: 4, ry: 3.6, c: S, z: 7, h: 3 }, { x: 40.2, y: 39 + y, rx: 4, ry: 3.6, c: S, z: 7, h: 3 },
    { x: 9.5, y: 23.5 + y, rx: 8, ry: 6.6, c: S, z: 8, h: 5, amb: .48 }, { x: 38.5, y: 23.5 + y, rx: 8, ry: 6.6, c: S, z: 8, h: 5, amb: .48 },
    { x: 24, y: 14 + y, rx: 9.4, ry: 9.4, p: 2.5, c: S, z: 12, h: 5, amb: .48 }];
  const head = o.only === "head", b = sculpt(w, h, head ? P.slice(-1) : P, { outline: null, gap: 1.6 });
  // horns
  for (const s of o.snapped ? [-1] : [-1, 1]) [[9, 11, 3], [11, 10, 3], [12.5, 8, 3], [13.6, 5.6, 2.4], [13.8, 3.2, 1.8], [13, 1.4, 1.2]].forEach(([a, yy, r]) => { for (let j = -r; j <= r; j++) for (let i = -r; i <= r; i++) if (i * i + j * j < r * r * .8) b.set(24 + s * a + i - (s < 0 ? 1 : 0), yy + y + j, pick(C.bone, .75 - (i + j) / r * .22 - (yy > 9 ? .2 : 0))); });
  b.outline(rgb("#160e28")); rim(b, "#dcd8f0", 6, 44, c => c[2] > c[0] + 20);
  // visor, plate trims, runes
  put(b, ["oooooooooooooo", "oxxooooooooxxo", "oXYxooooooxYXo", "ooxXoooooooXxoo".slice(0, 14), ".oooooooooooo.", "..oo.oo.oo.o..", "..oo.oo.oo.o.."], 17, 13 + y, { o: "#160e28", x: o.eyes ? "#2a1c38" : "#e63a2e", X: o.eyes ? "#43305a" : "#ff8a3c", Y: o.eyes ? "#43305a" : "#fff0a0" });
  put(b, ["yy", "Yy", "yg", "yy", "yg", "yg", "gg"], 23, 4 + y, { y: "#e6b04a", Y: "#ffe08a", g: "#b0703a" });
  if (head) return b;
  for (const x of [3, 32]) put(b, ["yyyyyyyyyyyyy", "gggggggggggGg"].map(r => r), x, 27 + y, { y: "#e6b04a", g: "#b0703a", G: "#6e3f2c" });
  for (const x of [8, 38]) put(b, [".W", "WW", "wW"], x, 17 + y - 1);
  put(b, ["..oooooooo..", ".oyyyyyyyyo.", "oyxxXYYXxxyo", ".oyxxXXxxyo.", "..oyyxxyyo..", "...oyyyyo...", "....oyyo....", ".....oo....."], 18, 25 + y, { o: "#160e28", y: "#e6b04a", x: "#b32a34", X: "#ff6a3c", Y: "#fff0a0" });
  put(b, ["gyyyyyyyyyyyyyyyyyg", "GgggggoyyyogggggggG".slice(0, 19), ".......oyo"], 15, 38 + y, { y: "#e6b04a", g: "#b0703a", G: "#6e3f2c", o: "#160e28" });
  // greataxe in the right hand
  const out = new Buf(58, 54); out.blit(b, 4, 2); if (o.axe === false) return out;
  out.blit(AXE(), 37, 8 + y); put(out, ["oWWWo", "owwwo", "oWWWo", "owwwo", "ooooo"], 43, 38 + y, { o: "#3a3058", W: "#bdb6d6", w: "#857cab" }); return out;
};
reg("dungeon_warden", [warden(0), warden(1)], -12, -23, { boss: 1 });
D.dungeon_warden = [0, 1, 2, 3].map(k => {
  const out = new Buf(58, 54), O = "#160e28";
  if (k === 0) { out.blit(lean(AXE(), .1), 34, 10); out.blit(drop(warden(0, { axe: false }), span(43, 6)), 0, 0); return out; } // to his knees
  if (k === 1) { out.blit(lean(AXE(), .16), 33, 11); const body = drop(warden(1, { axe: false, snapped: 1, eyes: 1 }), span(38, 12)); out.blit(body.shift(-2, 3, 0, 31), 0, 0); put(out, ["ox", "Xo"], 21, 32, { x: "#e63a2e", X: "#ff8a3c", o: O }); return out; }
  const S = C.steel, f = k === 3 ? 2 : 0, plate = sculpt(58, 54, [
    { x: 29, y: 47, rx: 25, ry: 4.6, c: C.cape, z: 0, h: 2, t: X => (X % 7 < 2 ? -.2 : 0) }, { x: 34, y: 39 + f, rx: 12, ry: 9 - f, p: 2.6, c: S, z: 3, h: 4 }, { x: 48, y: 42.4 + f * .5, rx: 7, ry: 5.6, c: S, z: 5, h: 4, amb: .48 }, { x: 25, y: 45.4, rx: 6.4, ry: 4, c: S, z: 6, h: 3 }], { outline: O });
  if (k === 3) out.blit(AXE().rot(), 13, 24); else out.blit(lean(AXE(), .55), 32, 12);
  out.blit(plate, 0, 0); put(out, ["yyyyyyyyyyy", "gggggggGggg"], 43, 45 + f * .5 | 0, { y: "#c08a3a", g: "#8a5a2c", G: "#5a3428" }); put(out, [".oooooo.", "oyxxoxyo", ".oyxoyo.", "..oyyo.."], 31, 37 + f, { o: O, y: "#b0703a", x: "#6e1f3c" });
  const hd = warden(0, { only: "head", snapped: 1, eyes: 1 }); out.blit(hd, k === 3 ? -6 : -4, k === 3 ? 25 : 20); return k === 3 ? mute(out) : out; });
const toad = (k, q = 1, dead = 0) => { // q flattens him towards the floor, dead: 1 dazed, 2 out cold
  const y = k ? 0 : 1, T = C.toad, wart = (X, Y) => (hash(Math.floor(X / 3), Math.floor(Y / 3), 7) > .86 ? -.2 : 0), F = v => 47 - (47 - v) * q, wide = 1 + (1 - q) * .28, spread = (1 - q) * 9, breathe = k && !dead ? 1 : 0;
  const eye = ramp(dead ? "#1c5c44 #2f8848 #63b050 #a8d868" : "#c98a2a #f2c238 #ffe85a #fffbc0"), P = [
    { x: 9, y: 37, rx: 9, ry: 7.6, c: T, z: 0, h: 4, t: wart }, { x: 43, y: 37, rx: 9, ry: 7.6, c: T, z: 0, h: 4, t: wart },
    { x: 26, y: 29 + y, rx: 20, ry: 15.5 - y * .4, p: 2.3, c: T, z: 2, h: 8, t: wart }, { x: 26, y: 35 + y * .5 - breathe, rx: 13 + breathe * 1.6, ry: 9.6 + breathe, c: C.toadb, z: 8.6, h: 2, amb: .5, t: (X, Y) => (Y % 4 === 0 ? -.13 : 0) },
    { x: 26, y: 20 + y, rx: 18, ry: 9.4, p: 2.4, c: T, z: 8, h: 5, amb: .46, t: wart },
    { x: 14, y: 10 + y, rx: 6.8, ry: 6.6, c: T, z: 13, h: 5, amb: .5 }, { x: 38, y: 10 + y, rx: 6.8, ry: 6.6, c: T, z: 13, h: 5, amb: .5 },
    { x: 14, y: 10 + y, rx: 4.6, ry: 4.6, c: eye, z: 19, h: 2, amb: .6, eye: 1 }, { x: 38, y: 10 + y, rx: 4.6, ry: 4.6, c: eye, z: 19, h: 2, amb: .6, eye: 1 },
    { x: 13 - spread, y: 40, rx: 4.4, ry: 5.4, c: T, z: 12, h: 3 }, { x: 39 + spread, y: 40, rx: 4.4, ry: 5.4, c: T, z: 12, h: 3 }, { x: 12 - spread, y: 44.4, rx: 6.4, ry: 2.6, c: T, z: 14, h: 2, amb: .52 }, { x: 40 + spread, y: 44.4, rx: 6.4, ry: 2.6, c: T, z: 14, h: 2, amb: .52 }];
  P.forEach((p, i) => { p.x += 5; p.y = i > 10 ? p.y : F(p.y); if (i < 5) { p.ry *= q; p.rx *= wide; p.x = 31 + (p.x - 31) * wide; } });
  if (q < 1) P.forEach((p, i) => { p.x = clamp(p.x, p.rx + 1, 61 - p.rx); });
  const b = sculpt(62, 48, P, { outline: "#0d2430", gap: 1.6 }), ink = { o: "#0d2430" }, ey = Math.round(F(10 + y));
  if (!dead) { for (const x of [18, 41]) { put(b, [".oo.", "oooo", "oooo", "oooo", "oooo", ".oo."], x, 7 + y, ink); put(b, ["ff", "f."], x, 8 + y); } if (k) for (const x of [15, 39]) put(b, [".LlllliL".slice(0, 8), "Llllllii"], x, 5 + y, { L: "#a8d868", l: "#63b050", i: "#2f8848" }); }
  else for (const x of [17, 41]) put(b, dead === 1 ? [".ooo.", "o...o", "o.o.o", "o...o", ".ooo."] : ["o...o", ".o.o.", "..o..", ".o.o.", "o...o"], x, ey - 2, ink);
  const lip = x => Math.round(F(23 + y + Math.abs(x - 31) ** 2 * -.012 * q + 2.6)), open = dead ? 3 : k ? 3 : 0;
  for (let x = 15; x < 48; x++) { const my = lip(x); b.set(x, my, rgb("#0d2430")); if (open && Math.abs(x - 31) < 15) { const n = Math.abs(x - 31) < 12 ? open : 1; for (let i = 1; i <= n; i++) b.set(x, my + i, rgb(i > 1 && Math.abs(x - 31) < 8 ? "#d4555a" : "#7a1f42")); b.set(x, my + n + 1, rgb("#0d2430")); } }
  put(b, ["o..o"], 29, Math.round(F(17 + y)), ink); put(b, ["W", "W"], 19, lip(19) + 1); put(b, ["W", "W"], 42, lip(42) + 1);
  for (const x of [13 - spread, 16 - spread, 19 - spread, 42 + spread, 45 + spread, 48 + spread]) b.set(clamp(x, 1, 60), 45, rgb("#fbf5c4"));
  for (const [x, yy] of [[26, 13], [35, 12], [31, 15], [11, 33], [50, 32], [14, 27], [48, 26]]) if (b.has(x, Math.round(F(yy + y)))) put(b, [".LL", "Lll", ".i."], x, Math.round(F(yy + y)), { L: "#c8ea7a", l: "#7cc255", i: "#1c5c44" });
  if (dead > 1) { const ty = lip(38) + 1; for (let i = 0; i < 47 - ty; i++) put(b, [i === 46 - ty ? ".oooo." : "oXxxqo"], 37 + (i > 5 ? 1 : 0), ty + i, { o: "#4a1230", X: "#e8787a", x: "#d4555a", q: "#a82f42" }); }
  return b;
};
reg("abyssal_toad", [toad(0), toad(1)], -15, -17, { boss: 1 });
D.abyssal_toad = [toad(1, .9, 1), toad(0, .74, 1), toad(0, .58, 2), mute(toad(0, .52, 2))];

module.exports = { M, D };
