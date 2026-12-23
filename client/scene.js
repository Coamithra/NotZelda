// ---------------------------------------------------------------------------
// SCENE — turns a room's tilemap into a painted scene.
//   * ground: terrain classes blend into each other with organic edges
//   * water: banks, foam and 8 animation frames, built lazily
//   * walls: autotiled caps + front faces; trees, rocks etc. stand up and are
//     depth-sorted with players and monsters (one strip per row)
//   * light: low-res stepped lightmap — torches, darkness, time of day
// The tilemap, collision and hitboxes are untouched; this is drawing only.
// ---------------------------------------------------------------------------
const SCENE = (() => {
  const T = 16;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const hash = (x, y, s) => {
    let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(s | 0, 1274126177);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };
  const smooth = t => t * t * (3 - 2 * t);
  const noise = (x, y, s) => {
    const a = Math.floor(x), b = Math.floor(y), u = smooth(x - a), v = smooth(y - b);
    return (hash(a, b, s) * (1 - u) + hash(a + 1, b, s) * u) * (1 - v) + (hash(a, b + 1, s) * (1 - u) + hash(a + 1, b + 1, s) * u) * v;
  };
  const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map(v => (v + .5) / 16 - .5);

  // --- Tile vocabulary -----------------------------------------------------
  const WALLS = { WS: "stone", WW: "wood", DW: "dungeon", SC: "dungeon", TW: "temple", AL: "temple", RW: "ruins", MT: "rock", CL: "cliff" };
  const FLOOR = { SA: "sand", SM: "swamp", DT: "dirt", RD: "road", CV: "cave", WD: "wood", RF: "ruins",
    DF: "dungeon", MF: "dungeon", CF: "dungeon", PL: "dungeon", BZ: "dungeon",
    TF: "temple", MR: "temple", EF: "temple", TP: "temple", KP: "temple", SL: "temple", FN: "temple", CR: "temple" };
  // Tiles that take whatever ground surrounds them
  const BORROW = new Set(["TR", "DK", "CC", "BO", "GS", "IF", "AN", "FP", "TB", "PW", "DR", "SU", "SD", "PO", "BR", "CD", "LD", "KD", "BD"]);
  const GRASSY = new Set(["GR", "FL", "TG", "MB"]);
  const TALL = new Set(["TR", "DK", "CC", "PL", "KP", "FN", "CR"]);  // can hide someone standing behind
  const DOORS = { CD: "closed", LD: "locked", KD: "key", BD: "boss" };
  // Soft ground: blends with noise-warped edges. rank = who grows over whom
  const SOFT = { sand: 1, cave: 1, rock: 1, sandstone: 1, dirt: 2, road: 2, swamp: 3, grass: 4 };
  const BANK = { grass: ["#a97b57", "#8a5e4c", "#6b4648"], sand: ["#d9ad72", "#bd8d5c", "#96694c"], swamp: ["#5c5a48", "#48483f", "#363a3a"],
    dirt: ["#a97b57", "#8a5e4c", "#6b4648"], road: ["#a98a68", "#8a6c56", "#6b5048"], cave: ["#6d5a74", "#55455f", "#40344c"], rock: ["#9a92a3", "#7a7190", "#5b5273"], sandstone: ["#c29a6e", "#a5794f", "#7f5a42"],
    cobble: ["#c6bfc2", "#928da3", "#625b7c"], flag: ["#aba2ac", "#857c94", "#5b5273"], ruins: ["#c4bcbf", "#8f889b", "#625b72"], wood: ["#c08750", "#8a5236", "#5a3430"],
    dungeon: ["#7e77a0", "#554e70", "#332b4f"], temple: ["#74b9ba", "#3e8196", "#1f5a74"] };
  const GRASS_RIM = { grass: "#2c7a4a", grass_forest: "#1f5f49", grass_grave: "#3a5555", grass_dry: "#61834c", grass_swamp: "#3c5236" };
  // Small ground marks scattered per room: sprite, chance per cell, and whether they grow in clumps
  const SCATTER = { grass: ["grass", .62, 1], swamp: ["swamp", .42, 1], dirt: ["pebbles_road", .1], road: ["pebbles_road", .08], rock: ["pebbles_rock", .13], cave: ["pebbles_cave", .12],
    sandstone: ["pebbles_sand", .12], sand: ["pebbles_sand", .06], ruins: ["ruins", .22], dungeon: ["dungeon", .06], temple: ["temple", .1] };
  const RIM = ["#efe8e4", "#d3cbce", "#a69db0", "#5f567a"];
  const hex = h => { const n = parseInt(h.slice(1), 16); return [n >> 16, n >> 8 & 255, n & 255]; };
  for (const k in BANK) BANK[k] = BANK[k].map(hex);
  RIM.forEach((c, i) => { RIM[i] = hex(c); });
  for (const k in GRASS_RIM) GRASS_RIM[k] = hex(GRASS_RIM[k]);

  function theme(biome, dungeonType) {
    const t = { grass: "grass", water: "clear", stone: "cobble", rock: "rock", tree: ["tree"], pine: .12, boulder: "boulder", tall: "tall", flowers: "flowers", base: "grass" };
    if (biome === "forest") Object.assign(t, { grass: "grass_forest", tree: ["tree_forest"], pine: .4 });
    else if (biome === "graveyard") Object.assign(t, { grass: "grass_grave", water: "murky", tree: ["tree_forest"], pine: .5, tall: "tall_grave", flowers: "flowers_cool", boulder: "boulder_grey" });
    else if (biome === "swamp") Object.assign(t, { grass: "grass_swamp", water: "murky", tree: ["tree_forest"], tall: "reeds", flowers: "flowers_cool", base: "swamp" });
    else if (biome === "desert") Object.assign(t, { grass: "grass_dry", boulder: "boulder_sand", tall: "tall_dry", base: "sand", stone: "sandstone" });
    else if (biome === "castle" || biome === "ruins") Object.assign(t, { grass: "grass_dry", tree: ["tree_autumn", "tree"], tall: "tall_dry" });
    else if (biome === "mountain") Object.assign(t, { stone: "rock", pine: .7, boulder: "boulder_grey", flowers: "flowers_cool", base: "rock" });
    else if (biome === "cave") Object.assign(t, { stone: "cave", rock: "cave", boulder: "boulder_cave", base: "cave" });
    else if (biome === "dungeon") Object.assign(t, { water: "temple", base: dungeonType === "d2" ? "temple" : "dungeon", stone: "flag" });
    return t;
  }

  // --- Texture access (64x64 seamless) ------------------------------------
  const texData = {};
  function pixels(key, i) {
    const id = key + "#" + i;
    if (!texData[id]) {
      const c = ART.frameCanvas(key, i);
      texData[id] = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
    }
    return texData[id];
  }

  // --- Scene builder --------------------------------------------------------
  function build(tm, info) {
    const R = tm.length, C = tm[0].length, W = C * T, H = R * T;
    const th = theme(info.biome, info.dungeonType);
    const cell = (c, r) => (r >= 0 && c >= 0 && r < R && c < C ? tm[r][c] : null);
    const recipeOf = id => (typeof customTiles !== "undefined" ? customTiles[id] : null);
    const known = id => WALLS[id] || FLOOR[id] || GRASSY.has(id) || BORROW.has(id) || id === "ST" || id === "SH" || id === "WA";
    const material = id => { const m = WALLS[id]; return m === "rock" ? th.rock : m === "cliff" && info.biome === "mountain" ? "rock" : m; };
    // Rooms differ even where their layouts match: every prop choice is salted with the tilemap itself
    let salt = 0;
    for (let r = 0; r < R; r++) for (let c = 0; c < C; c++) { const q = tm[r][c]; salt = (Math.imul(salt, 31) + q.charCodeAt(0) * 7 + (q.charCodeAt(1) || 0)) | 0; }
    salt = (salt >>> 4) & 0xffff;
    const rnd = (c, r, n) => hash(c, r, n + salt);
    const indoor = !info.outdoor && info.biome === "town";
    const stone = indoor ? "flag" : th.stone;

    const direct = id => (id === null ? null : GRASSY.has(id) ? "grass" : id === "ST" ? stone : id === "SH" || id === "WA" ? "water" : FLOOR[id] || null);
    // Ground class for every cell; borrowed ones vote over their neighbours
    const ground = [];
    for (let r = 0; r < R; r++) { ground.push([]); for (let c = 0; c < C; c++) ground[r].push(direct(tm[r][c])); }
    const vote = (c, r, id) => {
      const n = {};
      for (let ring = 1; ring < 3; ring++) {
        for (let dr = -ring; dr <= ring; dr++) for (let dc = -ring; dc <= ring; dc++) {
          const g = direct(cell(c + dc, r + dr));
          if (!g || (g === "water" && id !== "BR")) continue;
          n[g] = (n[g] || 0) + (dr === 0 || dc === 0 ? 2 : 1) * (id === "BR" && g === "water" ? 3 : 1) * (SOFT[g] === 4 && (id === "TR" || id === "BO") ? 1.6 : 1);
        }
        const best = Object.keys(n).sort((a, b) => n[b] - n[a])[0];
        if (best) return best;
      }
      return id === "DR" ? "cobble" : th.base;
    };
    const plinths = [];
    for (let r = 0; r < R; r++) for (let c = 0; c < C; c++) {
      const id = tm[r][c], around = [[0, -1], [1, 0], [0, 1], [-1, 0]].map(([a, b]) => cell(c + a, r + b));
      if ((id === "SU" || id === "SD") && around.every(q => q && direct(q) === "water")) { ground[r][c] = "water"; plinths.push([c, r]); }  // stairs standing in a pool
      else if (id === "ST" && (info.biome === "ruins" || info.biome === "castle") && !around.includes("ST")) ground[r][c] = "ruins";   // a lone paving stone is just another slab
      else if (!ground[r][c]) ground[r][c] = vote(c, r, id);
    }

    // Coverage fields for soft classes and water: blurred occupancy + noise = organic borders
    const classes = [...new Set(ground.flat())], soft = classes.filter(k => SOFT[k] || k === "water");
    const field = (test, amp, seed) => {
      let a = new Float32Array(W * H);
      const RAD = 4, N = RAD * 2 + 1;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) a[y * W + x] = test(x >> 4, y >> 4) ? 1 : 0;
      for (let pass = 0; pass < 2; pass++) {
        let b = new Float32Array(W * H);
        for (let y = 0; y < H; y++) { let s = 0; for (let i = -RAD; i <= RAD; i++) s += a[y * W + clamp(i, 0, W - 1)]; for (let x = 0; x < W; x++) { b[y * W + x] = s / N; s += a[y * W + Math.min(W - 1, x + RAD + 1)] - a[y * W + Math.max(0, x - RAD)]; } }
        a = b; b = new Float32Array(W * H);
        for (let x = 0; x < W; x++) { let s = 0; for (let i = -RAD; i <= RAD; i++) s += a[clamp(i, 0, H - 1) * W + x]; for (let y = 0; y < H; y++) { b[y * W + x] = s / N; s += a[Math.min(H - 1, y + RAD + 1) * W + x] - a[Math.max(0, y - RAD) * W + x]; } }
        a = b;
      }
      if (amp) for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) a[y * W + x] += ((noise(x / 11, y / 11, seed) - .5) * .62 + (noise(x / 4, y / 4, seed + 1) - .5) * .38) * amp * 2;
      return a;
    };
    const F = {};
    soft.forEach((k, i) => { F[k] = field((c, r) => ground[r][c] === k, k === "water" ? .26 : .34, 7 + i * 13 + (salt & 255)); });
    const hasWater = classes.includes("water");
    const deepF = hasWater ? field((c, r) => tm[r][c] === "WA", .14, 4) : null;

    // Per-pixel class
    const cls = new Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const own = ground[y >> 4][x >> 4], i = y * W + x;
      let best = own;
      const u = x & 15, v0 = y & 15, core = u > 3 && u < 12 && v0 > 3 && v0 < 12;   // the middle of a tile always shows what it is
      if (core) best = own;
      else if (soft.includes(own)) {
        let bv = -9;
        for (const k of soft) { const v = F[k][i] + (k === own ? .001 : 0); if (v > bv) { bv = v; best = k; } }
        if (best === "water" && own !== "water" && !nearWater(x >> 4, y >> 4)) best = own;
        // worn slabs poke through roads and sand
        if (F[own][i] < .56 && own !== "water" && own !== "grass" && noise(x / 3, y / 3, 78) > F[own][i] + .06) {
          const du = Math.min(u, 15 - u), dv = Math.min(v0, 15 - v0), n = du < dv ? [u < 8 ? -1 : 1, 0] : [0, v0 < 8 ? -1 : 1], q = ground[(y >> 4) + n[1]] && ground[(y >> 4) + n[1]][(x >> 4) + n[0]];
          if (q === "ruins") best = q;
        }
      } else if (own === "ruins" && ["road", "sand", "dirt"].some(k => F[k] && F[k][i] > .3 + noise(x / 3, y / 3, 79) * .4 && (best = k))) { /* road spills over the slabs */ } else if (F.grass && (own === "cobble" || own === "ruins" || own === "rock") && F.grass[i] > .36 + noise(x / 2.5, y / 2.5, 77) * .2) best = "grass";
      cls[i] = best;
    }
    function nearWater(c, r) { for (let a = -1; a < 2; a++) for (let b = -1; b < 2; b++) if (cell(c + b, r + a) && direct(cell(c + b, r + a)) === "water") return true; return false; }

    // Blades of grass hang over whatever lies below or beside a meadow
    if (F.grass) for (let y = H - 4; y > 0; y--) for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (cls[i] !== "grass" || cls[i + W] === "grass" || cls[i + W] === "water" || hash(x >> 1, y >> 2, 55) < .66) continue;
      cls[i + W] = "grass"; if (hash(x, y, 56) > .45 && cls[i + 2 * W] !== "water") cls[i + 2 * W] = "grass";
    }

    // Paint the static ground
    const wet = (x, y) => x >= 0 && y >= 0 && x < W && y < H && cls[y * W + x] === "water";
    const rimDist = (x, y) => {   // Chebyshev distance to water, 1..4, or 9
      if (!nearWater(x >> 4, y >> 4)) return 9;
      for (let q = 1; q <= 4; q++) for (let p = -q; p <= q; p++) if (wet(x + p, y - q) || wet(x + p, y + q) || wet(x - q, y + p) || wet(x + q, y + p)) return q;
      return 9;
    };
    const texOf = {};
    for (const k of classes) if (k !== "water") texOf[k] = pixels("tex_" + (k === "grass" ? th.grass : k), 0);
    const land = ART.makeCanvas(W, H), lg = land.getContext("2d"), id = lg.createImageData(W, H), d = id.data;
    const put = (i, c, m) => { d[i * 4] = c[0] * m; d[i * 4 + 1] = c[1] * m; d[i * 4 + 2] = c[2] * m; d[i * 4 + 3] = 255; };
    const rim = GRASS_RIM[th.grass];
    const water = [];   // [pixel index, kind] kind: 0 deep, 1 shallow, 2 foam, 3 foam (pulsing), 4 waterline shadow, 5 light line before a drop-off, 6 dark step, 7 shaded pool rim
    const seeStone = info.biome === "dungeon";
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = y * W + x, k = cls[i];
      if (k === "water") {
        let up = 9;
        for (let q = 1; q < 7 && y - q >= 0; q++) if (cls[i - q * W] !== "water") { up = q; break; }
        const bankK = up < 9 ? cls[i - up * W] : null, dv = deepF[i];
        const own = tm[y >> 4][x >> 4], mid = (x & 15) > 2 && (x & 15) < 13 && (y & 15) > 2 && (y & 15) < 13;
        // deep water blocks, shallows do not: dither the line, and never let either swallow the other's tile
        const deep = mid ? own === "WA" : (dv - .36) / .28 > BAYER[(y & 3) * 4 + (x & 3)] + .5;
        const bh = bankK && !SOFT[bankK] ? 3 : 4;
        const jog = up <= bh && (cls[i - up * W - 1] === "water" || cls[i - up * W + 1] === "water");   // no stray stubs on vertical banks
        if (up <= bh && !jog) { put(i, BANK[bankK][clamp(up - 1 - (hash(x >> 1, y, 5) > .6 ? 1 : 0) - (bh === 3 ? 0 : 1), 0, 2)], up === bh ? .8 : 1); continue; }
        const side = (x > 0 && cls[i - 1] !== "water") || (x < W - 1 && cls[i + 1] !== "water") || (y < H - 1 && cls[i + W] !== "water");
        const side2 = (x > 1 && cls[i - 2] !== "water") || (x < W - 2 && cls[i + 2] !== "water") || (y < H - 2 && cls[i + 2 * W] !== "water");
        water.push([i, up === bh + 1 ? 4 : up === bh + 2 || side ? (seeStone && !(y > 0 && cls[i - W] !== "water") && !(x > 0 && cls[i - 1] !== "water") ? 7 : hash(x >> 2, y >> 2, 57) > .82 ? 3 : 2) : side2 ? 3 : deep ? (seeStone && dv < .74 && y > 2 && deepF[i - 3 * W] < .5 ? 6 : 0) : (dv > .3 && dv < .36 && hash(x >> 2, y >> 2, 58) > .4 ? 5 : 1)]);
        continue;
      }
      const t = texOf[k], ti = ((y & 63) * 64 + (x & 63)) * 4;
      let m = 1, col = [t[ti], t[ti + 1], t[ti + 2]];
      if (SOFT[k]) {
        const nb = [x > 0 ? cls[i - 1] : k, x < W - 1 ? cls[i + 1] : k, y > 0 ? cls[i - W] : k, y < H - 1 ? cls[i + W] : k];
        if (k === "grass" && nb.some(q => q !== "grass")) col = rim;
        else if (nb.includes("water")) m = .84;
        else if (y > 0 && k !== "grass" && (SOFT[nb[2]] || 0) > SOFT[k]) m = .8;
        else if ((k === "road" || k === "dirt") && nb.some(q => q !== k)) m = .88;
        if (m === 1) m = 1 + (Math.floor((noise(x / 45, y / 40, salt) + BAYER[(y & 3) * 4 + (x & 3)] * .12) * 3) - 1) * .035;   // slow drift of light over open ground
      } else if (y > 0 && cls[i - W] === "grass") m = .8;
      if (hasWater && (k === "cobble" || k === "flag")) {   // paved ground gets a raised stone rim: fountains, quays
        const near = rimDist(x, y);
        if (near < 9) col = near === 4 ? RIM[3] : near === 3 ? RIM[0] : near === 1 ? RIM[2] : x % 12 === 0 || y % 12 === 0 ? RIM[2] : RIM[1];
      }
      // contact shadow from walls above and to the left
      const c = x >> 4, r = y >> 4, isW = (a, b) => { const q = cell(a, b); return q !== null && !!WALLS[q]; };
      if (!isW(c, r)) {
        const v = y & 15, u = x & 15;
        let ao = 1;
        const over = isW(c, r - 1), shade = [.55, .6, .7, .78, .87, .94][v];
        if (over && v < 6 && (u > 1 - (v >> 1) || isW(c - 1, r - 1))) ao = shade;
        else if (!over && isW(c - 1, r - 1) && !isW(c - 1, r) && v < 6 && u < 3 + (v >> 1)) ao = shade;   // light falls from the top left
        if (isW(c - 1, r) && u < 4) ao = Math.min(ao, [.7, .78, .86, .94][u]);
        if (ao < 1) { m *= ao; col = [col[0], col[1], col[2] * (1 + (1 - ao) * .25)]; }
      }
      put(i, col, m);
    }
    // Object shadows, painted into the ground (each pixel darkened once)
    const shaded = new Uint8Array(W * H);
    const shadow = (cx, cy, rx, ry) => {
      for (let y = Math.max(0, Math.floor(cy - ry)); y <= Math.min(H - 1, cy + ry); y++) for (let x = Math.max(0, Math.floor(cx - rx)); x <= Math.min(W - 1, cx + rx); x++) {
        const i = y * W + x;
        if (shaded[i] || !d[i * 4 + 3] || ((x + .5 - cx) / rx) ** 2 + ((y + .5 - cy) / ry) ** 2 > 1) continue;
        shaded[i] = 1; d[i * 4] *= .66; d[i * 4 + 1] *= .70; d[i * 4 + 2] *= .84;
      }
    };

    // --- Objects ---
    const strips = [], anims = [], lights = [], flat = [], ends = [];
    const rowObjs = Array.from({ length: R }, () => []);
    const at = (key, c, r, i, dx, dy) => rowObjs[r].push({ key, i, x: c * T + (dx || 0), y: r * T + (dy || 0) });
    const deco = (key, c, r, i, dx, dy) => flat.push({ key, i, x: c * T + (dx || 0), y: r * T + (dy || 0) });
    const anim = (key, c, r, base, count, base0, fps, dx, dy, isFlat) => anims.push({ key, x: c * T + (dx || 0), y: r * T + (dy || 0), base, count, base0, fps, phase: hash(c, r, 40) * 8, flat: isFlat });
    const wallAt = (c, r) => { const q = cell(c, r); return q === null || !!WALLS[q] || !!DOORS[q]; };
    const same = (c, r, f) => { const q = cell(c, r); return q === null || f(q); };
    const swampy = info.biome === "swamp";
    for (let r = 0; r < R; r++) for (let c = 0; c < C; c++) {
      const id0 = tm[r][c], h = rnd(c, r, 90), h2 = rnd(c, r, 91), h3 = rnd(c, r, 92), x = c * T, y = r * T;
      const g = ground[r][c];
      const sh = (key, dx) => { const s = ART_ATLAS["obj_" + key].sh; if (s) shadow(x + s[0] + (dx || 0), y + s[1], s[2], s[3]); };
      if (WALLS[id0]) {
        const m = material(id0), e = ART_ATLAS["cap_" + m];
        const joined = (a, b) => same(a, b, q => (WALLS[q] && material(q) === m) || !!DOORS[q]);
        const mask = (joined(c, r - 1) ? 1 : 0) | (joined(c + 1, r) ? 2 : 0) | (joined(c, r + 1) ? 4 : 0) | (joined(c - 1, r) ? 8 : 0);
        // a cap that runs on southward beside this face: draw the inner corner
        const cornerL = !(mask & 4) && (mask & 8) && joined(c - 1, r + 1) && cell(c - 1, r) !== null, cornerR = !(mask & 4) && (mask & 2) && joined(c + 1, r + 1) && cell(c + 1, r) !== null;
        rowObjs[r].push({ wall: m, mask, x, y, v: (c + r) & 3, last: r === R - 1, cornerL, cornerR });
        if (id0 === "MT" && m === "rock" && info.biome === "mountain" && mask === 15 && h > .78 && c > 0 && c < C - 1 && r > 0) at("obj_peak", c, r, h2 > .5 ? 1 : 0, 0, 2);
        if (id0 === "SC" || id0 === "AL") {
          const open = (a, b) => cell(a, b) !== null && !wallAt(a, b), S = open(c, r + 1), E = open(c + 1, r), Wd = open(c - 1, r), N = open(c, r - 1);
          const v = S ? 0 : E ? 2 : Wd ? 1 : N ? 3 : 0, [ox, oy, fx, fy] = [[0, 2, 2, -9], [-1, 1, -1, -8], [5, 1, 5, -8], [0, -8, 2, -9]][v];
          if (id0 === "SC") { at("obj_sconce", c, r, v, ox, oy); anim("obj_flame_small", c, r, y + T, 4, 0, 9, fx + (v ? 0 : ox), oy + fy); lights.push({ x: x + 8 + (v === 1 ? -3 : v === 2 ? 3 : 0), y: y + 2 + oy, kind: "fire", c, r }); }
          else { anim("obj_algae", c, r, y + T, 2, 0, 1.4, v === 1 ? -4 : v === 2 ? 4 : 0, S ? 0 : -6); lights.push({ x: x + 8, y: y + 8 - (S ? 0 : 6), kind: "algae", c, r }); }
        }
        continue;
      }
      if (!known(id0)) {  // AI-generated tile
        const rec = recipeOf(id0), solid = rec && !rec.walkable;
        if (rec) rowObjs[r].push({ custom: id0, solid, x, y, flat: !solid });
        if (solid) shadow(x + 9, y + 14, 9, 4);
        if (rec && rec.bright) lights.push({ x: x + 8, y: y + 8, kind: "fire", c, r });
        continue;
      }
      switch (id0) {
        case "TR": {
          const isPine = h2 < th.pine, set = th.tree[Math.floor(h3 * th.tree.length * .999)], key = isPine ? "pine" : set, j = Math.floor(h * 5) - 2;
          sh(key, j + 2); at("obj_" + key, c, r, Math.floor(rnd(c, r, 93) * ART.frames("obj_" + key)), j, Math.floor(rnd(c, r, 94) * 3)); break;
        }
        case "DK": sh("dead", 2); at("obj_dead", c, r, Math.floor(h * 4), Math.floor(h2 * 5) - 2, Math.floor(h3 * 3)); break;
        case "CC": sh("cactus", 1); at("obj_cactus", c, r, Math.floor(h * ART.frames("obj_cactus")), Math.floor(h2 * 5) - 2, Math.floor(h3 * 2)); break;
        case "BO": { const k = g === "sand" ? "boulder_sand" : g === "cave" ? "boulder_cave" : th.boulder; sh(k); at("obj_" + k, c, r, Math.floor(h * 4), Math.floor(h2 * 3) - 1, Math.floor(h3 * 2)); break; }
        case "GS": sh("grave"); at("obj_grave", c, r, Math.floor(h * 3)); break;
        case "FL": deco("obj_" + th.flowers, c, r, Math.floor(h * ART.frames("obj_" + th.flowers))); break;
        case "TG": {
          const ends = q => q !== null && q !== "TG", cutM = (ends(cell(c - 1, r)) ? 1 : 0) | (ends(cell(c + 1, r)) ? 2 : 0), v = Math.floor(h * 3);
          const reeds = th.tall === "reeds";
          for (const j of reeds ? [1] : [0, 1]) anim("obj_" + th.tall, c, r, y + 8 + j * 8, 4, cutM * 12 + ((v + j) % 3) * 4, 2.2, 0, j * 8 - 3);
          break;
        }
        case "IF": { const f = q => q === "IF" || !!WALLS[q], ns = f(cell(c, r - 1)) || f(cell(c, r + 1)), ew = f(cell(c - 1, r)) || f(cell(c + 1, r)), on = (a, b, along) => (cell(a, b) === null ? along : f(cell(a, b))); const m = (on(c, r - 1, ns) ? 1 : 0) | (on(c + 1, r, ew || !ns) ? 2 : 0) | (on(c, r + 1, ns) ? 4 : 0) | (on(c - 1, r, ew || !ns) ? 8 : 0); at("obj_fence", c, r, m); break; }
        case "AN": sh("anvil"); at("obj_anvil", c, r, 0); break;
        case "TB": sh("table"); at("obj_table", c, r, Math.floor(h * 3) + 3 * ((cell(c - 1, r) === "TB" ? 1 : 0) | (cell(c + 1, r) === "TB" ? 2 : 0))); break;
        case "PW": sh("pew"); at("obj_pew", c, r, (cell(c - 1, r) === "PW" ? 1 : 0) | (cell(c + 1, r) === "PW" ? 2 : 0)); break;
        case "FP": anim("obj_hearth", c, r, y + T, 4, 4 * ((cell(c - 1, r) === "FP" ? 1 : 0) | (cell(c + 1, r) === "FP" ? 2 : 0)), 8); if ((c + r) % 2 === 0 || cell(c - 1, r) !== "FP") lights.push({ x: x + 8, y: y + 10, kind: "fire", c, r }); break;
        case "PL": sh("pillar"); at("obj_pillar", c, r, h < .6 ? 0 : h < .82 ? 1 : 2); break;
        case "BZ": sh("brazier"); at("obj_brazier", c, r, 0); anim("obj_flame", c, r, y + T, 4, 0, 9, -1, -16); lights.push({ x: x + 8, y: y, kind: "fire", big: true, c, r }); break;
        case "CR": sh("coral"); at("obj_coral", c, r, Math.floor(h * 6)); break;
        case "SL": sh("shell"); at("obj_shell", c, r, 0); lights.push({ x: x + 8, y: y + 6, kind: "shell", c, r }); break;
        case "KP": sh("kelp"); anim("obj_kelp", c, r, y + T, 4, Math.floor(h * 3) * 4, 2.4); break;
        case "FN": sh("fountain"); anim("obj_fountain", c, r, y + T, 4, 0, 8); break;
        case "TP": anim("obj_tidepool", c, r, y, 4, Math.floor(h * 3) * 4, 3, 0, 0, true); break;
        case "PO": anim("obj_portal", c, r, y, 8, 0, 9, 0, 0, true); lights.push({ x: x + 8, y: y + 8, kind: "portal", c, r }); break;
        case "MF": deco("obj_mosaic", c, r, h < .84 ? 0 : h < .92 ? 1 : 2); break;
        case "MR": deco("obj_reef", c, r, Math.floor(h * 4)); break;
        case "CF": deco("obj_cracks", c, r, Math.floor(h * 3)); break;
        case "EF": deco("obj_eroded", c, r, Math.floor(h * 3)); break;
        case "SU": case "SD": { const m = info.dungeonType === "d2" ? "temple" : g === "wood" ? "wood" : "stone"; deco(`obj_stairs_${id0 === "SU" ? "up" : "down"}_${m}`, c, r, 0); break; }
        case "DR": if (indoor && g === "flag" || g === "wood") {   // one runner per doorway, laid along it
          const D = (a, b) => cell(a, b) === "DR", vert = D(c, r - 1) || D(c, r + 1) || (c === 0 || c === C - 1), a = vert ? D(c, r - 1) : D(c - 1, r), b = vert ? D(c, r + 1) : D(c + 1, r);
          deco("obj_mat", c, r, a || b ? (vert ? 3 : 0) + (a && b ? 1 : a ? 2 : 0) : vert ? 7 : 6);
        } break;
        case "BR": {
          const f = q => q === "BR", dry = (a, b) => { const q = cell(a, b); return q !== null && !f(q) && q !== "WA" ? 1 : 0; };
          let u = r, v = r, l = c, e = c; while (same(c, u - 1, f) && u > 0) u--; while (same(c, v + 1, f) && v < R - 1) v++; while (same(l - 1, r, f) && l > 0) l--; while (same(e + 1, r, f) && e < C - 1) e++;
          const ns = dry(c, u - 1) + dry(c, v + 1), ew = dry(l - 1, r) + dry(e + 1, r), vert = ns !== ew ? ns > ew : v - u >= e - l;
          deco("obj_bridge", c, r, vert ? (l === c ? 1 : 0) | (e === c ? 2 : 0) : 4 + ((u === r ? 1 : 0) | (v === r ? 2 : 0)));
          if (vert ? e === c : v === r) flat.push(vert ? { shade: [x + 16, y, 3, 16] } : { shade: [x, y + 17, 16, 3] });
          if (vert) { if (u === r && r > 0) ends.push([c, r, 0]); if (v === r && r < R - 1) ends.push([c, r, 1]); } else { if (l === c && c > 0) ends.push([c, r, 2]); if (e === c && c < C - 1) ends.push([c, r, 3]); } break;
        }
        case "CD": case "LD": case "KD": case "BD": { const side = r === 0 ? 0 : c === C - 1 ? 1 : r === R - 1 ? 2 : c === 0 ? 3 : 0; // one gate across all its tiles: the lock or skull sits on the middle one
          const v = side === 1 || side === 3, a = (v ? cell(c, r - 1) : cell(c - 1, r)) === id0, b = (v ? cell(c, r + 1) : cell(c + 1, r)) === id0;
          at("obj_door_" + DOORS[id0], c, r, side + (a === b ? 0 : b ? 4 : 8)); break; }
        default: {  // sparse, purely decorative variety on open ground
          if (h > .965 && g === "sand") deco(h2 > .6 ? "obj_bones" : "obj_shells", c, r, Math.floor(h3 * 2));
          else if (g === "cave" && h > (wallAt(c, r - 1) || wallAt(c - 1, r) || wallAt(c + 1, r) ? .84 : .95)) deco("obj_crystal", c, r, Math.floor(h3 * 2));
          if (swampy && id0 === "SH" && h2 > .55 && [[-1, 0], [1, 0], [0, -1], [0, 1]].every(([a, b]) => { const q = cell(c + a, r + b); return q === null || direct(q) === "water"; })) deco("obj_lily", c, r, Math.floor(h * 3));
        }
      }
    }
    lg.putImageData(id, 0, 0);
    // Scattered ground marks: only where the whole mark lands on its own kind of ground
    for (let r = 0; r < R; r++) for (let c = 0; c < C; c++) for (let n = 0; n < 3; n++) {
      const x = c * T + Math.floor(rnd(c * 3 + n, r, 101) * 15), y = r * T + Math.floor(rnd(c * 3 + n, r, 102) * 15), k = cls[y * W + x], sc = SCATTER[k];
      if (!sc || rnd(c * 3 + n, r, 103) > sc[1] * (sc[2] ? (noise(c / 1.9, r / 1.9, salt + 5) > .47 ? 1.3 : .28) : .34)) continue;
      const pebble = sc[0].startsWith("pebbles"), key = "obj_" + (pebble ? sc[0] : "dec_" + (k === "grass" ? th.grass : sc[0]));
      if (pebble && n) continue;
      const i = Math.floor(rnd(c * 3 + n, r, 104) * ART.frames(key)), [, , w, h] = ART_ATLAS[key].f[i];
      if ([[0, 0], [w - 1, 0], [0, h - 1], [w - 1, h - 1]].every(([a, b]) => x + a < W && y + b < H && cls[(y + b) * W + x + a] === k)) ART.draw(lg, key, i, x, y, 1);
    }
    if (th.tree.includes("tree_autumn")) for (let r = 0; r < R; r++) for (let c = 0; c < C; c++) if (SOFT[ground[r][c]] && rnd(c, r, 105) > .8 && !WALLS[tm[r][c]]) ART.draw(lg, "obj_dec_leaves", Math.floor(rnd(c, r, 106) * 3), c * T + 2 + rnd(c, r, 107) * 10 | 0, r * T + 2 + rnd(c, r, 108) * 10 | 0, 1);
    for (const [c, r] of plinths) ART.draw(lg, "obj_plinth", 0, c * T, r * T, 1);
    for (const o of flat) {
      if (o.shade) { lg.fillStyle = "rgba(16,26,60,.35)"; lg.fillRect(...o.shade); } else ART.draw(lg, o.key, o.i, o.x, o.y, 1);
    }
    for (const [c, r, i] of ends) ART.draw(lg, "obj_bridge_end", i, c * T, r * T, 1);
    for (let r = 0; r < R; r++) for (const o of rowObjs[r]) if (o.custom && o.flat) lg.drawImage(tile16(o.custom), o.x, o.y);

    // Everything standing in a row is baked into one strip: rises up to 40 px above its row
    const RISE = 40;
    for (let r = 0; r < R; r++) {
      const list = rowObjs[r].filter(o => !o.flat);
      if (!list.length) continue;
      const cv = ART.makeCanvas(W + 32, T + RISE + 4), g = cv.getContext("2d");
      g.translate(16, RISE - r * T);
      for (const o of list) if (o.wall) drawWall(g, o);
      for (const o of list) {
        if (o.custom) drawBlock(g, o);
        else if (!o.wall) ART.draw(g, o.key, o.i, o.x, o.y, 1);
      }
      strips.push({ canvas: cv, y: r * T - RISE, base: (r + 1) * T - 2 });
    }
    return { W, H, C, R, land, water, frames: [], strips, anims, lights, theme: th, seeStone, tm };
  }

  function drawWall(g, o) {
    const cap = ART_ATLAS["cap_" + o.wall], f = cap.f[o.v * 16 + o.mask], im = ART.img[cap.s], south = o.mask & 4, fh = cap.fh, up = cap.raise;
    const h = south ? T : T - fh + up;       // exposed walls show less cap, then the face
    g.drawImage(im, f[0], f[1], T, h, o.x, o.y - up, T, h);
    if (south) {   // the lifted cap must still reach the bottom of the room
      if (o.last) g.drawImage(im, f[0], f[1] + 4, T, up, o.x, o.y + T - up, T, up);
      return;
    }
    const e = (o.mask & 8 ? 0 : 1) | (o.mask & 2 ? 0 : 2), q = ART_ATLAS["face_" + o.wall].f[e * 4 + o.v], top = o.y + T - fh;
    g.drawImage(im, q[0], q[1], T, fh, o.x, top, T, fh);
    // bright edge where the top turns into the face, with its dark crease below
    const l = o.x + (e & 1 ? 1 : 0), w = T - (e & 1 ? 1 : 0) - (e & 2 ? 1 : 0);
    g.fillStyle = cap.lip; g.fillRect(l, top - 1, w, 1);
    g.fillStyle = cap.ink; g.globalAlpha = .75; g.fillRect(l, top, w, 1);
    for (const [on, x, d] of [[o.cornerL, o.x, 1], [o.cornerR, o.x + T - 1, -1]]) if (on) {
      g.globalAlpha = 1; g.fillRect(x, top, 1, fh);
      g.globalAlpha = .3; g.fillRect(d > 0 ? x + 1 : x - 2, top, 2, fh);
    }
    g.globalAlpha = 1;
  }
  const tileCache = {};
  function tile16(tileId) {
    const rec = customTiles[tileId];
    if (!tileCache[tileId] || tileCache[tileId].rec !== rec) tileCache[tileId] = { rec, cv: ART.shadeTile(rec) };
    return tileCache[tileId].cv;
  }
  function drawBlock(g, o) {  // solid AI tile: lift it and give it a front face
    const cv = tile16(o.custom);
    g.drawImage(cv, o.x, o.y - 4);
    g.drawImage(cv, 0, 12, T, 4, o.x, o.y + 12, T, 4);
    g.fillStyle = "rgba(28,16,56,.5)"; g.fillRect(o.x, o.y + 12, T, 4);
    g.fillStyle = "rgba(255,244,214,.35)"; g.fillRect(o.x, o.y - 4, T, 1);
    g.fillStyle = "rgba(28,16,56,.8)"; g.fillRect(o.x, o.y + 15, T, 1);
  }

  const FOAM = { clear: ["#dff7f1", "#1f5590"], murky: ["#b9c79a", "#2b4040"], temple: ["#b6f0e4", "#123a5c"] };
  function waterFrame(s, n) {
    if (s.frames[n]) return s.frames[n];
    const k = s.theme.water, deep = pixels(`water_${k}_deep`, n), shal = pixels(`water_${k}_shallow`, n);
    const slab = s.seeStone ? pixels("tex_temple", 0) : null, foam = hex(FOAM[k][0]), line = hex(FOAM[k][1]);
    const cv = ART.makeCanvas(s.W, s.H), g = cv.getContext("2d"), id = g.createImageData(s.W, s.H), d = id.data, ph = n / 8 * Math.PI * 2;
    for (const [i, kind] of s.water) {
      const x = i % s.W, y = (i / s.W) | 0, ti = ((y & 63) * 64 + (x & 63)) * 4;
      let r, gg, b;
      const isFoam = kind === 2 || (kind === 3 && Math.sin(ph + x * .45 + y * .38) > .35);
      if (kind === 4) [r, gg, b] = line;
      else if (kind === 6) [r, gg, b] = [12, 38, 72];
      else if (kind === 7) [r, gg, b] = [63, 147, 184];
      else if (isFoam) [r, gg, b] = foam;
      else {
        const t = kind === 0 ? deep : shal;
        r = t[ti]; gg = t[ti + 1]; b = t[ti + 2];
        if (slab && kind !== 0) { r = r * .72 + slab[ti] * .28; gg = gg * .72 + slab[ti + 1] * .28; b = b * .72 + slab[ti + 2] * .28; }
        if (kind === 5) { r += (foam[0] - r) * .45; gg += (foam[1] - gg) * .45; b += (foam[2] - b) * .45; }
      }
      d[i * 4] = r; d[i * 4 + 1] = gg; d[i * 4 + 2] = b; d[i * 4 + 3] = 255;
    }
    g.putImageData(id, 0, 0);
    s.frames[n] = cv;
    return cv;
  }

  // --- Cache -----------------------------------------------------------------
  const scenes = new Map();
  function get(tm, info) {
    const key = `${info.biome}|${info.dungeonType || ""}|${info.outdoor ? 1 : 0}|${tm.map(r => r.join("")).join("/")}`;
    let s = scenes.get(key);
    if (s) { scenes.delete(key); scenes.set(key, s); return s; }
    s = build(tm, info);
    scenes.set(key, s);
    if (scenes.size > 8) scenes.delete(scenes.keys().next().value);
    return s;
  }
  const invalidate = () => { scenes.clear(); for (const k in tileCache) delete tileCache[k]; };

  function drawGround(ctx, s, S, now) {
    ctx.imageSmoothingEnabled = false;
    if (s.water.length) ctx.drawImage(waterFrame(s, Math.floor(now / 190) % 8), 0, 0, s.W * S, s.H * S);
    ctx.drawImage(s.land, 0, 0, s.W * S, s.H * S);
    for (const a of s.anims) if (a.flat) drawAnim(ctx, a, S, now);
  }
  function drawAnim(ctx, a, S, now) {
    ART.draw(ctx, a.key, a.base0 + Math.floor(now / 1000 * a.fps + a.phase) % a.count, a.x * S, a.y * S, S);
  }
  /** Depth-sortable pieces: [{base (art px), draw(ctx)}] */
  function layers(s, S, now) {
    if (!s.sorted) {
      s.sorted = s.strips.map(p => ({ base: p.base, p })).concat(s.anims.filter(a => !a.flat).map(a => ({ base: a.base - .5, a }))).sort((x, y) => x.base - y.base);
    }
    return s.sorted;
  }
  function drawLayer(ctx, l, S, now) {
    if (l.p) { ctx.imageSmoothingEnabled = false; ctx.drawImage(l.p.canvas, -16 * S, l.p.y * S, l.p.canvas.width * S, l.p.canvas.height * S); }
    else drawAnim(ctx, l.a, S, now);
  }

  /** Whole room without actors (content viewer, icons). */
  function paint(ctx, tm, info, S, now) {
    const s = get(tm, info);
    drawGround(ctx, s, S, now || 0);
    for (const l of layers(s, S)) drawLayer(ctx, l, S, now || 0);
    return s;
  }

  /** 48px-style icon of one tile for the draw palette and debug views. */
  function icon(tileId, size, biome) {
    const cv = ART.makeCanvas(size, size), g = cv.getContext("2d");
    const surround = { WS: "ST", WW: "WD", DW: "DF", SC: "DF", TW: "TF", AL: "TF", RW: "RF", MT: "ST", CL: "DT", CC: "SA", DK: "SM", AN: "ST", FP: "ST", TB: "WD", PW: "ST", PL: "DF", BZ: "DF", CR: "TF", SL: "TF", KP: "TF", FN: "TF", TP: "TF", MF: "DF", CF: "DF", MR: "TF", EF: "TF", CD: "DF", LD: "DF", KD: "DF", BD: "DF", BR: "WA", SU: "WD", SD: "WD", PO: "GR", TR: "GR", BO: "GR", GS: "GR", IF: "GR", TG: "GR", FL: "GR" }[tileId] || tileId;
    const spread = new Set(["IF", "MF", "MR", "BR", "FP"]);
    const tm = Array.from({ length: 5 }, (_, r) => Array.from({ length: 5 }, (_, c) => ((r === 2 && c === 2) || (spread.has(tileId) && r === 2) ? tileId : surround)));
    const s = build(tm, { biome: biome || ({ DK: "swamp", CC: "desert", MT: "mountain" }[tileId] || (FLOOR[surround] === "dungeon" || FLOOR[surround] === "temple" ? "dungeon" : "plains")), outdoor: true });
    const tall = TALL.has(tileId) ? 34 : WALLS[tileId] ? 22 : 16, full = ART.makeCanvas(80, 80), fg = full.getContext("2d");
    drawGround(fg, s, 1, 0);
    for (const l of layers(s, 1)) drawLayer(fg, l, 1, 0);
    g.imageSmoothingEnabled = false;
    g.drawImage(full, 40 - tall / 2, 49 - tall, tall, tall, 0, 0, size, size);
    return cv;
  }

  // --- Light -------------------------------------------------------------------
  const LW = 120, LH = 88;       // lightmap: 2 art px per texel
  let lcv = null, lctx = null, lid = null, cloudKey = "";
  const cloud = new Float32Array(LW * LH), acc = new Float32Array(LW * LH * 4);
  const COLOR = { fire: [1.0, .87, .68], algae: [.80, 1.0, .94], shell: [.88, 1.0, .98], portal: [.92, .70, 1.0], lantern: [1.0, .92, .76], self: [1.0, .92, .76], loot: [1.0, .97, .88], shot: [1.1, .95, .85], warn: [1.15, .9, .82] };
  /** opts: amb [r,g,b]; clouds 0..1; slant 0..1 (low sun); lights [{x,y (art px), r (art px), kind, k strength, hard}] */
  function renderLight(ctx, w, h, opts, now) {
    if (!lcv) { lcv = ART.makeCanvas(LW, LH); lctx = lcv.getContext("2d"); lid = lctx.createImageData(LW, LH); }
    const t = now / 1000, a = opts.amb, d = lid.data;
    if (opts.clouds) {
      const ck = "" + Math.floor(t * 6);
      if (ck !== cloudKey) {
        cloudKey = ck;
        for (let y = 0; y < LH; y++) for (let x = 0; x < LW; x++) {
          const X = x * 1.73 + y, Y = y * 1.73 - x;   // drifts at an angle to the grid
          const wx = X / 62 + t * .05 + noise(X / 40 + t * .02, Y / 30, 202) * .9, wy = Y / 44 + t * .018 + noise(X / 34, Y / 34 + 9, 203) * .9;
          cloud[y * LW + x] = clamp(Math.floor((.36 - noise(wx, wy, 200) * .88 - noise(wx * 2.7, wy * 2.7, 201) * .12) * 26 + BAYER[(y & 3) * 4 + (x & 3)] * .9 + 1) / 2, 0, 1);
        }
      }
    }
    acc.fill(0);
    for (const l of opts.lights) {
      const R = l.r / 2, x0 = l.x / 2, y0 = l.y / 2, col = COLOR[l.kind] || COLOR.fire, k = l.k === undefined ? 1 : l.k;
      for (let y = Math.max(0, Math.floor(y0 - R)); y < Math.min(LH, y0 + R); y++) for (let x = Math.max(0, Math.floor(x0 - R)); x < Math.min(LW, x0 + R); x++) {
        const q = Math.hypot(x + .5 - x0, y + .5 - y0) / R;
        if (q >= 1) continue;
        // "hard" keeps the old fog-of-war falloff so darkness reveals exactly as much as before
        const v = (l.hard ? (q < .7 ? 1 - q * .2857 : .8 * (1 - (q - .7) / .3)) : (1 - q) * (1 - q * .35) * 1.35) * k, i = (y * LW + x) * 4;
        acc[i] += v; acc[i + 1] += v * col[0]; acc[i + 2] += v * col[1]; acc[i + 3] += v * col[2];
      }
    }
    for (let y = 0; y < LH; y++) for (let x = 0; x < LW; x++) {
      const p = y * LW + x, i = p * 4, s = acc[i];
      let r = a[0], g = a[1], b = a[2];
      if (opts.slant) { const z = (LW - x) / LW * .16 * opts.slant; r += z * .6; g += z; b -= z * .2; }
      if (opts.clouds && cloud[p]) { const z = opts.clouds * cloud[p]; r *= 1 - .13 * z; g *= 1 - .16 * z; b *= 1 - .10 * z; }
      if (opts.vignette) { const e = Math.min(x, y, LW - 1 - x, LH - 1 - y) + BAYER[(y & 3) * 4 + (x & 3)] * 4, z = e < 6 ? .11 : e < 13 ? .055 : 0; r *= 1 - z; g *= 1 - z; b *= 1 - z; }
      if (s > 0) {
        const v = clamp(Math.floor(Math.min(1, s) * 7 + BAYER[(y & 3) * 4 + (x & 3)] * .9 + .5) / 7, 0, 1);
        r += Math.max(0, acc[i + 1] / s - r) * v; g += Math.max(0, acc[i + 2] / s - g) * v; b += Math.max(0, acc[i + 3] / s - b) * v;
      }
      d[i] = clamp(r, 0, 1) * 255; d[i + 1] = clamp(g, 0, 1) * 255; d[i + 2] = clamp(b, 0, 1) * 255; d[i + 3] = 255;
    }
    lctx.putImageData(lid, 0, 0);
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.globalCompositeOperation = "multiply";
    ctx.drawImage(lcv, 0, 0, w, h);
    ctx.restore();
  }

  return { get, build, paint, icon, invalidate, drawGround, layers, drawLayer, renderLight, TALL, WALLS, tile16, hash };
})();
