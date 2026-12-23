// Player and townsfolk. Everything is a hand-placed pixel map, 16px wide body, feet on row 21.
"use strict";
const { Buf, spr, rgb } = require("./lib");
const W = 28, H = 30, OX = 6, OY = 7;           // frame size; body origin inside the frame
// anchor: frame top-left relative to the tile's top-left (body stands on tile row 14)
const AX = -OX, AY = -(OY + 21) + 14;

const FACE = [".....oooooo.....", "...oohHHHHhoo...", "..ohhHHHHHhhho..", "..ohHHhhhHHhho..", ".ohhhhhhhhhhhho.", ".ohhdhhddhhdhho.", ".ohdssdssdssdho.", ".odssssssssssdo.", ".otssessssessto.", ".otssessssessto.", "..otcssssssc" + "to..", "...oottttttoo..."];
const BACK = [".....oooooo.....", "...oohHHHHhoo...", "..ohhHHHHHhhho..", "..ohHHHHHHhhho..", ".ohhhHHHhhhhhho.", ".ohhhhhhhhhhhho.", ".ohhhhhhhhhhhho.", ".ohhdhhhhhhdhho.", ".otdhhdhhdhhdto.", ".otddhdhhdhddto.", "..oodddddddd" + "oo..", "...oottttttoo..."];
const SIDEHEAD = [".....oooooo.....", "...oohhHHHhoo...", "..ohhhHHHHHhho..", "..ohhhhHHHhhho..", ".ohhhhhhhhhhhho.", ".ohhhhhhhdhhhdo.", ".ohhhhhddssdsso.", ".odhhhtssssssso.", ".odhhtsssssesso.", "..odhttssssesso.", "..oddttsssscso..", "...ooottttttoo.."];
// torso rows 12-17
const TORSO = ["..oqrrRRRRrrqo..", ".oqrqrRRRRrqrqo.", ".orrorrRRrrorro.", ".ossobbyybbosso.", "..ooqrrrrrrqoo..", "...oqqrqqrqqo..."];
const TORSO_BACK = ["..oqrrRRRRrrqo..", ".oqrqrRRRRrqrqo.", ".orrorrRRrrorro.", ".ossobbbbbbosso.", "..ooqrrrrrrqoo..", "...oqqrqqrqqo..."];
const TORSO_BARE = ["...orrRRRRrro...", "...orrRRRRrro...", "...oqrrRRrrqo...", "...obbbyybbbo...", "...oqrrrrrrqo...", "...oqqrqqrqqo..."];
// side view: light comes from the left; rest, arm forward, arm back
const TORSO_SIDE = ["....oRRrrrqo....", "....oRrqrrqo....", "....oRorrqqo....", "....obossobo....", "....oroorrqo....", "....oqrrrqqo...."];
const TORSO_SIDE_FWD = ["....oRRrrrqo....", "....oRrrqrro....", "....oRrrrorro...", "....obbbboosso..", "....orrrrqooo...", "....oqrrrqqo...."];
const TORSO_SIDE_BACK = ["....oRRrrrqo....", "...oRqrrrrqo....", "...orrorrrqo....", "..ossoobbbbo....", "...ooorrrrqo....", "....oqrrrqqo...."];
const LEGS = ["...oppPooPppo...", "...okKkookKko...", "...okkkookkko...", "....ooo..ooo...."];
const SLEG0 = [".....oppPpo.....", ".....okkKko.....", ".....okkkkko....", "......ooooo....."];
// near leg lit, far leg one step darker (u, j) so left and right steps read as different legs
const SLEG1 = ["....ouuoopPo....", "...ojjoookKko...", "...ojjo..okkko..", "....oo....ooo..."];
const SLEG3 = ["....oPpoouuo....", "...okKoojjjo....", "...okko..ojjjo..", "....oo....ooo..."];
const SLUNGE = ["....ouuoo.pPo...", "...ojjo..okKko..", "...ojo....okkko.", "....o......ooo.."];
const SLEG2 = ["....opppPpo.....", "....okkoKko.....", ".....ookkkko....", ".......oooo....."];
const ATK_DOWN = ["..oqrrRRRRrrqo..", ".oqrqrRRRRrqrqo.", ".orrqrrRRrrqrro.", "..oqrrosssrrqo..", "...oorossorroo..", "...oqqroorqqo..."];
const ATK_DOWN0 = ["..oqrrRRRRrrqo..", ".oqrqrossorqrqo.", ".orrqrossorqrro.", "..oqrrrrrrrrqo..", "...obbbyybbbo...", "...oqqrqqrqqo..."];
const ATK_UP = ["..oqrrRRRRrrqo..", ".oqrrrRRRRrrro..", ".orrorRRrrqqo...", ".ossobbbbbbbo...", "..ooqrrrrrrqo...", "...oqqrqqrqqo..."];
const ATK_SIDE0 = ["....oRRrrrqo....", "....oRrqqrqo....", "....orrrrssoo...", "....obbboosso...", "....orrrroo.....", "....oqrrrqqo...."];
const ATK_SIDE = ["....oRRrrrqo....", "....oRrrrrroooo.", "....orrrrrrrrsso", "....obbbbboooooo", "....orrrrrqo....", "....oqrrrqqo...."];
const ARM_UP_R = ["..oo.", ".osso", ".osto", ".orro", ".orro", "orrqo", "orrqo", "orqo.", "oqo.."], ARM_UP_L = [".oo..", "osso.", "osto.", "oRro.", "oRro.", "oRrro", "oRrro", ".orro", "..oro"];
const LONG_L = [...ARM_UP_L.slice(0, 4), "oRro.", "oRro.", "oRro.", "oRro.", "oRro.", ...ARM_UP_L.slice(4)], LONG_R = [...ARM_UP_R.slice(0, 4), ".orro", ".orro", ".orro", ".orro", ".orro", ...ARM_UP_R.slice(4)];
// arm swing for the front and back walk: one sleeve rides up a pixel, the other hangs lower
const swing = (t, leftUp) => { const o = t.slice(), up = [".orro", ".osso", "..ooo"], dn = [".oqrq", ".orro", ".osso", "...oq"], L = (i, a) => { o[i] = a + o[i].slice(5); }, Rt = (i, a) => { o[i] = o[i].slice(0, 11) + [...a].reverse().join(""); };
  up.forEach((a, i) => (leftUp ? L : Rt)(i + 1, a)); [".oqrq", ".orro", ".orro", ".osso", "..ooq"].forEach((a, i) => (leftUp ? Rt : L)(i + 1, a)); return o; };
const lift = (legs, left) => { const o = legs.map(r => [...r]); for (let y = 0; y < 4; y++) for (let x = left ? 0 : 8; x < (left ? 8 : 16); x++) o[y][x] = y < 3 ? legs[y + 1][x] : "."; return o.map(r => r.join("")); };

const frame = (...layers) => { const f = new Buf(W, H); for (const [b, x = 0, y = 0] of layers) f.blit(b, OX + x, OY + y); return f; };
const SHIRTS = [ // light, mid, dark — same order as SHIRT_COLORS in sprites.js
  ["#f7836a", "#d23c48", "#8f2347"], ["#6fa8f0", "#3f72cc", "#2c4690"], ["#b4e65c", "#5aa834", "#2b6a3a"],
  ["#ffe07a", "#d9a63a", "#84502a"], ["#d886e6", "#a14bc0", "#552a72"], ["#7fe6dc", "#2fb5a0", "#1f6e6c"],
];

const EXTRA = { 1: { p: "#6b4a5e", P: "#8f6a78" }, 3: { y: "#fbf4e0" } };   // trousers / buckle that would vanish into the shirt
// join raised or hanging sleeves to the shoulder instead of cutting them off with outline
function joinSleeves(b, r, q) {
  const shirt = [r, q].map(rgb).concat([rgb("#000000")]), is = (x, y) => { if (!b.has(x, y)) return false; const c = b.get(x, y); return shirt.some(s => s[0] === c[0] && s[1] === c[1] && s[2] === c[2]) || (c[0] + c[1] + c[2] > 330 && y >= OY + 12); }, fill = [];
  for (let y = OY + 12; y < OY + 14; y++) for (let x = 2; x < W - 3; x++) for (const n of [1, 2]) { let ink = is(x - 1, y) && is(x + n, y); for (let k = 0; k < n; k++) ink = ink && b.has(x + k, y) && !is(x + k, y); if (ink) for (let k = 0; k < n; k++) fill.push([x + k, y]); }
  fill.forEach(([x, y]) => b.set(x, y, rgb(x < W / 2 ? r : q))); return b;
}
const despeckle = b => { const p = []; b.each((x, y) => { if (b.has(x, y) && b.has(x - 1, y) + b.has(x + 1, y) + b.has(x, y - 1) + b.has(x, y + 1) < 2) p.push([x, y]); }); p.forEach(q => b.clear(...q)); return b; };

function player(i) {
  const [R, r, q] = SHIRTS[i], pal = { R, r, q, u: i === 1 ? "#4a3244" : "#2e4184", j: "#3a2028", ...EXTRA[i] };
  const S = rows => spr(rows, pal);
  const out = {};
  const hair = BACK.slice(); hair[8] = ".othdhhdhhdhdto."; hair[9] = ".otdhddhdhhddto.";
  const walk4 = (head, torso, stepHead) => {
    const l = [LEGS, lift(LEGS, 1), LEGS, lift(LEGS, 0)], t = [torso, swing(torso, true), torso, swing(torso, false)];
    return l.map((g, k) => frame([S(g), 0, 18], [S(t[k]), 0, 12], [S(k % 2 ? stepHead : head), 0, k % 2 ? 1 : 0]));
  };
  out.down = walk4(FACE, TORSO, FACE); out.up = walk4(BACK, TORSO_BACK, hair);
  // left view: mirrored drawing, but the shirt is relit so the light still falls from the left
  const relit = rows => rows.map(t => [...t].reverse().join("").replace(/^(\.*o)(q+)/, (_, a, b) => a + "R".repeat(b.length)).replace(/(R+)(o+\.*)$/, (_, a, b) => "q".repeat(a.length) + b));
  const side = (torso, legs, tx, ty, hx, hy) => [frame([S(legs), 0, 18], [S(torso), tx, 12 + ty], [S(SIDEHEAD), hx, hy]), (() => { const f = new Buf(W, H), F = S(SIDEHEAD).flip(); return f.blit(S(legs).flip(), OX, OY + 18).blit(S(relit(torso)), OX - tx, OY + 12 + ty).blit(F, OX - hx, OY + hy); })()];
  const steps = [side(TORSO_SIDE, SLEG0, 0, 0, 0, 0), side(TORSO_SIDE_BACK, SLEG1, 0, 1, 0, 1), side(TORSO_SIDE, SLEG2, 0, 0, 0, 0), side(TORSO_SIDE_FWD, SLEG3, 0, 1, 0, 1)];
  out.right = steps.map(f => f[0]); out.left = steps.map(f => f[1]);
  // attacks: wind-up, then lunge
  out.atk_down = [frame([S(LEGS), 0, 18], [S(ATK_DOWN0), 0, 12], [S(FACE), 0, 0]), frame([S(LEGS), 0, 18], [S(ATK_DOWN), 0, 13], [S(FACE), 0, 1])];
  out.atk_up = [frame([S(LEGS), 0, 18], [S(ARM_UP_R), 12, 6], [S(ATK_UP), 0, 12], [S(BACK), 0, 0]), frame([S(LEGS), 0, 18], [S(LONG_R.slice(0, 11)), 12, 3], [S(ATK_UP), 0, 12], [S(BACK), 0, 0])];
  const thrust = [side(ATK_SIDE0, SLEG1, -1, 0, -1, 0), side(ATK_SIDE, SLUNGE, 2, 0, 2, 0)];
  out.atk_right = thrust.map(f => f[0]); out.atk_left = thrust.map(f => f[1]);
  const aL = S(ARM_UP_L), aR = S(ARM_UP_R), bare = S(TORSO_BARE), face = S(FACE), legs = S(LEGS);
  const armD = S([".oq", "oqr", "orr", "oss", ".oo"]), armDR = armD.flip();
  out.dance = [
    frame([S(lift(LEGS, 1)), 0, 18], [armD, -1, 12], [aR, 12, 5], [bare, -1, 12], [face, -1, 0]),
    frame([S(lift(LEGS, 0)), 0, 18], [aL, -1, 5], [armDR, 14, 12], [bare, 1, 12], [face, 1, 0]),
    frame([legs, 0, 18], [aL, -2, 7], [aR, 13, 7], [bare, 0, 12], [face, 0, 2]),
    frame([legs, 0, 18], [S(["..oqrrRRRRrrqo..", ".oqrrrRRRRrrrqo.", ".orrssrrrrssrro.", "..oosbbyybbsoo..", "...oqrrrrrrqo...", "...oqqrqqrqqo..."]), 0, 12], [face, 0, 0]),
  ];
  for (const k of [0, 1, 2]) joinSleeves(out.dance[k], r, q);
  const glad = FACE.slice(); glad[9] = ".otsesessesesto."; // eyes closed in a smile
  out.hold = [joinSleeves(frame([legs, 0, 18], [S(LONG_L), -2, 0], [S(LONG_R), 13, 0], [bare, 0, 12], [S(glad), 0, 0]), r, q)];
  // falling: stagger, then flat on the ground with eyes shut
  const shut = FACE.slice(); shut[8] = ".otssssssssssto."; shut[9] = ".otseessssee" + "sto.".slice(0, 4);
  const stand = frame([legs, 0, 18], [S(TORSO), 0, 12], [S(shut), 0, 0]);
  // turned on the side, a tall eye becomes a closed dash
  const flatFace = FACE.slice(); flatFace[7] = ".odssessssessdo.";
  const lying = (arms, y) => { const body = new Buf(20, 22); body.blit(legs, 2, 18); if (arms) { body.blit(S(["ooo", "osr", "osr", "ooo"]), 0, 12); body.blit(S(["ooo", "rso", "rso", "ooo"]), 17, 12); } body.blit(S(TORSO), 2, 12).blit(S(flatFace), 2, 0); return new Buf(W, H).blit(body.rot().flip(), 3, y); };
  const impact = lying(true, 10); for (const [x, y] of [[1, 27], [26, 26], [0, 24], [27, 23]]) impact.rect(x, y, 1, 2, rgb("#e4cda8"));
  out.fall = [(() => { const f = new Buf(W, H); stand.each((x, y) => { const a = stand.a(x, y); if (a) f.set(x + Math.round((OY + 21 - y) * .22) - 1, y + (y < OY + 18 ? 1 : 0), stand.get(x, y), a); }); return despeckle(f); })(), impact, lying(false, 12)];
  return out;
}
// ---- townsfolk -------------------------------------------------------------
const ROBE = ["..oqrrrRRrrrqo..", "..oqrrrRRrrrqo..", "..oqrrrrrrrrqo..", "..oqqrrrrrrqqo..", "..oqqqqqqqqqqo..", "...oooooooooo..."];
const BALD = [".....oooooo.....", "...oosssssSoo...".replace("S", "s"), "..ossssssssssto.".slice(0, 16), "..osssssssssto..", ".ohsssssssssdho.", ".ohsssssssssdho.", ".ohdssssssssdho.", ".odssssssssssdo.", ".otssessssessto.", ".otssessssessto.", "..otcssssssc" + "to..", "...oottttttoo..."];
BALD[2] = "..osssssssssto..";
const LONGHAIR = [".....oooooo.....", "...oohHHHHhoo...", "..ohhHHHHHhhho..", ".ohhHHhhhHHhhho.", ".ohhhhhhhhhhhho.", ".ohhdhhddhhdhho.", ".ohdssdssdssdho.", ".ohssssssssssho.", ".ohssessssessho.", ".ohssessssessho.", ".ohdcssssssc" + "dho.", ".ohhottttttohho."];
const PLAIN = { h: "#6a5040", H: "#8f7059", d: "#46322f" };
const def = (o) => {
  const S = (rows, pal) => spr(rows, { ...o.pal, ...pal });
  const lay = [];
  (o.behind || []).forEach(([r, x, y]) => lay.push([S(r), x, y]));
  if (!o.robe) lay.push([S(o.legs || LEGS), 0, 18]);
  lay.push([S(o.torso || TORSO), 0, 12]);
  if (o.robe) lay.push([S(o.robe), 0, 16]);
  lay.push([S(o.head || FACE, o.headPal), 0, 0]);
  (o.over || []).forEach(([r, x, y]) => lay.push([S(r), x, y]));
  const a = frame(...lay);
  // breathing idle: head and shoulders settle 1px; held props stay put
  const up = lay.slice(0, lay.length - (o.over || []).length).map((l, k) => l);
  const b = new Buf(W, H);
  const cut = OY + 14; // rows above the hands and belt move
  const body = frame(...up), moved = new Buf(W, H);
  body.each((x, y) => { const al = body.a(x, y); if (!al) return; if (y < cut) moved.set(x, y + 1, body.get(x, y), al); });
  body.each((x, y) => { const al = body.a(x, y); if (al && y >= cut && !(y === cut && moved.has(x, y))) b.set(x, y, body.get(x, y), al); });
  b.blit(moved, 0, 0);
  (o.over || []).forEach(([r, x, y, fixed]) => b.blit(S(r, o.pal2), OX + x, OY + y + (fixed ? 0 : 1)));
  return [a, b];
};
const NPC = {};
NPC.guard = def({
  pal: { R: "#e8eefb", r: "#aab4d2", q: "#6a7199", h: "#8f97b4", H: "#dfe6f6", d: "#5b5f82" },
  over: [
    [["......oxxo......", ".....oxxRxo.....".replace("R", "x"), "....oohxxHoo....", "..oohHHHHhhdoo..", ".ohhHHHHHhhhddo.", ".ohHHHHHhhhhddo.", ".odddddddddddd" + "o.", ".odsoooooooosdo."], 0, -2],
    [[".o.", "oMo", "oMMo", "oMMo", "omno", ".oo.", ".GGo", ".gGo", ".gGo", ".gGo", ".gGo", ".gGo", ".gGo", ".gGo", ".gGo", ".gGo", ".gGo", ".gGo", ".gGo", ".oo"], 14, 2, true],
    [["yyyy"], 6, 13], [["osso", "otto", ".oo."], 14, 14, true]],
});
NPC.smith = def({
  head: BALD, pal: { h: "#5a3a2a", H: "#7d5238", d: "#3d2522", R: "#6d6a80", r: "#514d66", q: "#35304c", s: "#eab98a", t: "#c4855f" },
  torso: ["..oqrbKKKKbrqo..", ".oqrqKKKKKKqrqo.", ".osrobKKKKboRso.".replace("R", "r"), ".ossobbyybbosso.", "..ooKKKKKKKKoo..", "...oKKKKKKbKo..."],
  over: [[["dhhhhhhhhd", "ddhhWWhhdd", ".dhhhhhhd.", "..dhhhhd..", "...dddd..."], 3, 10], [["dd....dd"], 4, 7],
    [["oooooo", "omMMmo", "omMMmo", "ommnno", "oogGoo", ".ogGo", ".ogGo", ".ogGo", "..oo"], 12, 11, true]],
});
NPC.priest = def({
  head: BALD, pal: { h: "#8d7a6c", H: "#b5a190", d: "#5f4d4a", R: "#ffffff", r: "#efe4d2", q: "#b9a79c" }, robe: ROBE,
  torso: ["..oqrrRRRRrrqo..", ".oqrqrRRRRrqrqo.", ".orrorrRRrrorro.", ".ossoorrrroosso.", "..oqryryyryrqo..", "..oqryrRRryrqo.."],
  over: [[["y", "y"], 5, 18, true], [["y", "y"], 10, 18, true], [[".yq", "yyyq", ".yq.", ".yq.", ".yq."], 6, 12], [["tt..tt"], 5, 7]],
});
NPC.barmaid = def({
  head: LONGHAIR, pal: { h: "#a83c2a", H: "#dd6a3c", d: "#6e2430", R: "#74c267", r: "#3f9355", q: "#235f4a", x: "#c9584e" }, robe: ["..oqrWWWWWWrqo..", ".oqrrWWWWWWrrqo.", ".oqrrWWWWWWrrqo.", ".oqqrrWWWWrrqqo.", ".oqqqqqqqqqqqqo.", "..oooooooooooo.."],
  torso: ["..ohrsssssrrho..".slice(0, 16), ".oWWqrWWWWrqWWo.", ".osWoWWWWWWoWso.", ".ossoWWWWWWosso.", "..ooqWWWWWWqoo..", "...oqWWWWWWqo..."],
  over: [[["....xx...."], 3, 10], [["oooo.", "oWWWo", "oyyyoo", "ogyygo", "ogyyo.", "oooo."], 12, 13, true], [["W", "s", "t"], 12, 14, true]],
});
NPC.witch = def({
  pal: { h: "#3b2a55", H: "#5c3f86", d: "#241a38", R: "#8a56b8", r: "#5b3387", q: "#371f58", s: "#bfd68a", t: "#87a464", c: "#a9c878", e: "#6b2a9c" }, headPal: { h: "#5a3558", H: "#7d5074", d: "#341f3a" }, pal2: { L: "#eaffb0" }, robe: ROBE,
  over: [[["...........oo...", "........oooHo...", ".......ohHHo....", "......ohHHho....", ".....ohhHhho....", ".....ohhhhhdo...", "....oyyygyyyo...", "..oohhHHHHhhdoo.", "oohhhhhhhhhhhddoo", ".oooooooooooooo."], 0, -6],
    [["...tt..."], 4, 9], [["..oo.", ".ofLo", ".oLLo", "..oo.", "..gG", "..gG", "..gG", "..gG", "..gG", "..gG", "..gG", "..gG", "..oo"], 13, 8, true]],
});
NPC.ghost = (() => {
  const f = k => {
    const b = spr([".....oooooo.....", "...ooWWWWWwoo...", "..oWWWWWWWwwwo..", "..oWWWWWWWwwwo..", ".oWWWWWWWWwwwwo.", ".oWWoooWWooowwo.", ".oWWoeoWWoeowwo.", ".oWWoeoWWoeowwo.", ".oWWWoWWWWowwwo.", ".oWWWWWooWwwwwo.", ".oWWWWWooWwwwwo.", "ooWWWWWWWwwwwwoo", "oWoWWWWWWwwwwowo", "oWWWWWWWWwwwwwwo", ".ooWWWWWWwwwwoo.", "..oWWWWWwwwwwo..", "..oWWWWWwwwwvo..", "..oWWWwwwwwvvo..", k ? "..oWwowwwowvvo.." : "...oWwwowwwovo..", k ? "...oo.ovvo.oo..." : "....oo.ooo.oo...", "................"],
      { o: "#4a5a8c", W: "#f2f8ff", w: "#c3d3f0", v: "#93a5d4", e: "#1f2450" });
    const g = new Buf(W, H).blit(b, OX, OY); return k ? g.shift(1, 0, OY + 16) : g;
  }; return [f(0), f(1)];
})();
NPC.ghost_knight = (() => {
  const f = k => {
    const b = spr(["......oxxo......", ".....oxxxxo.....", "...oohhxxHoo....".padEnd(16, "."), "..ohhHHHHhhdoo..", ".ohhHHHHHhhhddo.", ".ohHHHHHhhhhddo.", ".ohhhhhhhhhhddo.", ".ohoooooooooodo.", ".ohooEEooEEoodo.", ".ohoooooooooodo.", ".odhhhohohohddo.", "..odddododoooo..".padEnd(16, "."), ".oohhHHHHhhdoo..", "ohHhoHHHhhdohhdo", "ohhdohHyyhdohddo", "ohddohhyyhhdoddo", "ohhoohhhhhddohdo", ".oo.odhhhhddo.o.", "....odhddhddo...", k ? "...odd.oddo.oo.." : "....odd.odddo...", k ? "...oo...oo......" : ".....oo..ooo...."],
      { o: "#3a4478", H: "#eaf2ff", h: "#a9bbe2", d: "#7283b8", x: "#ff5a62", y: "#ffe6a0", E: "#9fe8ff" });
    const sw = spr([".oo", "oMo", "oMo", "oMo", "oMo", "oMo", "oMo", "oMo", "omo", "ooooo", ".oyo", ".oo"], { o: "#3a4478", M: "#dfe8ff", m: "#a9bbe2" });
    const g = new Buf(W, H); return g.blit(sw, OX + 14, OY + 4).blit(b, OX, OY).blit(spr(["ohdo", "ohdo", ".oo."], { o: "#3a4478", h: "#a9bbe2", d: "#7283b8" }), OX + 13, OY + 14);
  }; return [f(0), f(1)];
})();
NPC.ranger = def({
  pal: { h: "#b06a3a", H: "#d08c4e", d: "#73402d", R: "#86b85a", r: "#4f8a47", q: "#2d5c42", p: "#7a5a3c", P: "#a07c52" },
  behind: [[["...oo", "..ogo", ".ogo", "ogo", "ogo", "ogo", "ogo", "ogo", "ogo", ".ogo", "..ogo", "...oo"], -2, 6], [["M", "M", "M", "M"], 0, 10]],
  over: [[[".....oooooo.....", "...ooRRRRRroo...", "..oRRRRRrrrrqo..", ".oRRRRrrrrrrrqo.", ".oRRrrrrrrrrrqo.", ".oRrqqqqqqqqrqo.", ".oRq........qqo.", ".oRq........qqo.", ".orq........qqo.", ".orrq......qqqo.", "..orrq....qqqo..", "..oorrqqqqqqoo.."], 0, 0], [["oo.", "oxo", "oxo", "oWo", ".gG", "..g"], 13, -2]],
});
NPC.farmer = def({
  pal: { ...PLAIN, s: "#eebd88", t: "#c98c63", R: "#ffffff", r: "#e6d8c4", q: "#ac9688", p: "#4a6ea8", P: "#6f94cc" },
  torso: ["..oqrPrrrrPrqo..", ".oqrqPrrrrPqrqo.", ".orroPPPPPPorro.", ".ossoPyPPyPosso.", "..ooppPPPPppoo..", "...oppPPPPppo..."],
  over: [[["....oooooooo....", "...oYyyyyyygo...", "...oyyyyyyygo...", "...oxxxxxxxqo...", ".oooyyyyyyygooo.", "oYYyyyyyyyyyyggo", ".oooooooooooooo."], 0, -2], [["yy.", "..y"], 9, 10],
    [["o.o.o", "m.m.m", "m.m.m", "mmmmm", ".oMo.", "..go", "..go", "..go", "..go", "..go", "..go", "..go", "..go", "..go", "..o"], 14, 6, true], [["osso", "otto", ".oo."], 14, 14, true]],
});
const TURBAN = FACE.slice(); TURBAN[2] = "..ohhHHHdHhhho.."; TURBAN[3] = "..ohHHhdHHHhho.."; TURBAN[4] = ".ohhhhdhhhhdhho."; TURBAN[5] = ".ohhhdhhhhdhhho."; TURBAN[6] = ".oddddddddddddo."; TURBAN[7] = ".otssssssssssto.";
NPC.nomad = def({ head: TURBAN, pal: { h: "#e9dcc0", H: "#fff8e4", d: "#b98f6a", s: "#c98f63", t: "#9c6246", c: "#c47a55", R: "#4fb5a8", r: "#2f8a8c", q: "#1f5a6b", b: "#c9503f" }, robe: ROBE, over: [[["gg", "xy", "gg"], 7, 3], [["oHho", "ohdo", ".ohd", ".oo."], 11, 10]] });
NPC.merchant = def({
  pal: { h: "#6a4028", H: "#8d5a38", d: "#452822", R: "#e0605a", r: "#a8323f", q: "#6e2038", p: "#3f3f66", P: "#5d5d8c" },
  behind: [[["..oooooo..", ".oKKKKKKo.", "oKgggggGKo", "oKKKKKKKKo", "okKKyyKKko", "okkKKKKkko", "okkkkkkkko", ".oooooooo."], 9, 6]],
  torso: ["..oWrRRWWRrWWo..".slice(0, 16), ".oWWqrRWWRrqWWo.", ".oWWorRyyRroWWo.", ".ossorRyyRrosso.", "..ooqrryyrrqoo..", "...oqqrWWrqqo..."],
  over: [[[".....oooooo.....", "....orRRRrqo....", "....orRRrrqo....", "...oyyyyyygyo...", ".oorRRRRRrrrqoo.", "..oddddddddddo.."], 0, -2], [["..k", ".k.", "k.."], 9, 12], [[".ddd.ddd.", "dd.dd..dd"].map(r => r.slice(0, 8)), 4, 10]],
});
NPC.elder = def({
  head: BALD, pal: { h: "#cfc6c6", H: "#f2ecec", d: "#958a98", s: "#e8bd90", t: "#c08c6c", R: "#a88462", r: "#7a5a48", q: "#4f3838" }, robe: ROBE,
  over: [[["HH....HH"], 4, 7], [["hhhtthhh", "HHHHHHhh", "HHHHHHhh", ".HHHHhh.", ".HHHhhh.", "..HHhd..", "..HHhd..", "...Hd..."], 4, 10],
    [[".ooo.", "ogggo", "ogogo", ".oogo", "..ogGo", "..ogGo", "..ogGo", "..ogGo", "..ogGo", "..ogGo", "..ogGo", "..oo."], 13, 10, true], [["osso", "otto", ".oo."], 14, 14, true]],
});
const ROD = Array.from({ length: 17 }, (_, k) => { const a = Array(8).fill("."), x = Math.round((16 - k) * 6 / 16); a[x] = "g"; a[x + 1] = "o"; if (k > 0 && k < 11) a[7] = "M"; if (k === 11) a[6] = "M"; return a.join(""); });
NPC.fisher = def({
  pal: { h: "#5a4a40", H: "#7a6656", d: "#3f3230", s: "#e5b07c", t: "#b97f5b", R: "#ffd27a", r: "#d99a3a", q: "#94602c", p: "#5a6488", P: "#7d89b0" },
  over: [[[".....oooooo.....", "....oPPPpppo....", "...oPPPPpppno...", "...oPPPppppno...", "..onnnnnnnnnno..", ".oPPPPPPppppnno.", ".ooooooooooooo.."], 0, -2], [["d.dddd.d", ".d.dd.d."], 4, 10], [ROD, 14, -1, true], [["osso", "otto", ".oo."], 13, 14, true]],
});
NPC.amara = (() => { // the cursed princess, asleep on her altar
  const f = k => {
    const b = spr([k ? "......oooooo.oooooo....." : "......oooooo............", k ? "....oooHHHHooPffPPPooo.." : "....oooHHHHooooooooooo..", "...oyoHHhhHHoPPPPPPPPoo.", "..oyyHyyxyyhPPPPPPPPPPpo", "..oyyHssssssPPfPPPPPPPpo", "..oyyHseesscPPPssssPPppo", "...oyHsssssPPPPttstPPppo", "...ohHhsscsPPPPPPPPPpppo", "..oWWhHhhhPPPPPPPPPppppo", "..oWWWWWWWWWWWWWWWWWWwwo", ".oooooooooooooooooooooooo", "oMMMMMMMMMMMMMMMMMMMMMmmo", "ommmmmmmmmmmmmmmmmmmmmnno", ".onmmymmmmmymmmmmymmmnno.", ".onmyxymmmyxymmmyxymmnno.", ".onmmymmmmmymmmmmymmmnno.", ".onnnnnnnnnnnnnnnnnnnnno.", "oommmmmmmmmmmmmmmmmmmnnoo", "ooooooooooooooooooooooooo"],
      { H: k ? "#ffe9a0" : "#ffe08a", h: "#d99a3a", P: "#c3d8ff", p: "#8ea6e0", y: "#ffd76a", x: "#b98cff", e: "#8a6a86" });
    const g = new Buf(W, H + 0); return g.blit(b, 1, 9);
  }; return [f(0), f(1)];
})();

module.exports = { player, NPC, SHIRTS, AX, AY, W, H };
