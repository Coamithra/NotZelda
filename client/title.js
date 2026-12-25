// title.js — title screen for "Legends of Amara".
// Painted at 240x176 art px and scaled 3x: a dusk lake, a far castle, and three
// heroes at the sword in the stone. Static layers are painted once; only the
// stars, clouds, water glints, sword and logo shimmer move.

const TITLE = {
  off: null,       // offscreen canvas (240x176)
  oc: null,        // offscreen context
  phase: "title",  // "title" | "login" | "done"
  t0: 0,
  animId: null,
  titleMusic: null,
  musicStarted: false,
  musicLevel: 0,   // fade position of the title music, 0..1
  loginFadeStart: 0,
  W: 240,
  H: 176,
  HORIZON: 112,
};

// ---------------------------------------------------------------------------
// Init
// ---------------------------------------------------------------------------
TITLE.init = function () {
  this.off = ART.makeCanvas(this.W, this.H);
  this.oc = this.off.getContext("2d");
  this.t0 = performance.now();
  this._tick();

  // Attempt autoplay immediately — falls back to first interaction if blocked
  this.startMusic();
};

// ---------------------------------------------------------------------------
// Pixel helpers
// ---------------------------------------------------------------------------
TITLE._layer = function (shade) {
  const c = ART.makeCanvas(this.W, this.H), g = c.getContext("2d"), id = g.createImageData(this.W, this.H);
  for (let y = 0; y < this.H; y++) for (let x = 0; x < this.W; x++) {
    const p = shade(x, y);
    if (!p) continue;
    const n = parseInt(p.slice(1), 16), i = (y * this.W + x) * 4;
    id.data[i] = n >> 16; id.data[i + 1] = n >> 8 & 255; id.data[i + 2] = n & 255; id.data[i + 3] = 255;
  }
  g.putImageData(id, 0, 0);
  return c;
};
TITLE._bayer = (x, y) => ([0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5][(y & 3) * 4 + (x & 3)] + .5) / 16 - .5;
TITLE._ramp = function (colors, v, x, y) {   // ordered dither between neighbouring ramp steps
  const f = Math.max(0, Math.min(.999, v)) * (colors.length - 1);
  return colors[Math.min(colors.length - 1, Math.floor(f + .5 + this._bayer(x, y) * .8))];
};
TITLE._noise = function (x, y, s) {
  const a = Math.floor(x), b = Math.floor(y), k = t => t * t * (3 - 2 * t), u = k(x - a), v = k(y - b), h = SCENE.hash;
  return (h(a, b, s) * (1 - u) + h(a + 1, b, s) * u) * (1 - v) + (h(a, b + 1, s) * (1 - u) + h(a + 1, b + 1, s) * u) * v;
};

// ---------------------------------------------------------------------------
// Static layers (painted once, when the sheets are in)
// ---------------------------------------------------------------------------
const TITLE_SKY = ["#1b1440", "#2a1b56", "#43246b", "#65307a", "#8e3f82", "#b95583", "#dd7580", "#f39b7e", "#fcc389", "#ffe2a4"];
const TITLE_SUN = { x: 158, y: 100, r: 15 };

TITLE._paint = function () {
  const HZ = this.HORIZON, W = this.W, n = (x, y, s) => this._noise(x, y, s), sun = TITLE_SUN;

  this.sky = this._layer((x, y) => {
    if (y > HZ + 2) return null;
    const d = Math.hypot(x - sun.x, (y - sun.y) * 1.25);
    if (d < sun.r) return this._ramp(["#fff6d0", "#ffeeb0", "#ffd98c"], (y - sun.y + sun.r) / (sun.r * 2), x, y);
    const glow = Math.max(0, 1 - d / 95) * .2;
    return this._ramp(TITLE_SKY, Math.pow(y / HZ, 1.15) * .9 + glow, x, y);
  });

  // Long low clouds, drawn on a wrapping strip so they can drift
  this.clouds = this._layer((x, y) => {
    if (y < 52 || y > 104) return null;
    const wrap = s => { const k = x / W; return n(x / 30, y / 4.2, s) * (1 - k) + n((x - W) / 30, y / 4.2, s) * k; };
    const v = wrap(31) * .75 + n(x / 9, y / 2.5, 33) * .25 - Math.abs(y - 80) / 90;
    if (v < .5) return null;
    const lit = Math.min(1, (v - .5) * 5) * .5 + (y - 52) / 104;
    return this._ramp(["#a34f86", "#cf6b86", "#f09482", "#ffc795", "#ffe6b0"], lit, x, y);
  });

  const ridge = (x, seed, amp, step) => (n(x / step, 0, seed) * .7 + n(x / (step / 3), 0, seed + 1) * .3) * amp;
  this.far = this._layer((x, y) => {
    const top = 104 - ridge(x, 11, 34, 26) - 16 * Math.exp(-(((x - 62) / 26) ** 2));
    if (y < top || y > HZ) return null;
    // Broad facets: each ridge line wanders down from its peak and splits sun side from shade side
    const X = x + (n(x / 5, y / 7, 16) - .5) * 7, slope = ridge(X + 5, 11, 34, 26) - ridge(X - 5, 11, 34, 26);
    const snow = y < 80 + n(x / 3, 0, 14) * 10 - Math.abs(slope) * .6;
    if (snow) return slope > 0 ? (slope > 5 ? "#e8a9ac" : "#f9cdb6") : slope < -5 ? "#b67aa2" : "#d596ac";
    return this._ramp(["#a4588c", "#8a4c86", "#6f417e", "#5d3a78"], (y - top) / 40 + (slope > 0 ? 0 : .34) + n(x / 4, y / 5, 15) * .2, x, y);
  });

  // Nearer hills with the castle of Amara
  const hill = x => 106 - ridge(x, 21, 12, 22) - 13 * Math.exp(-(((x - 216) / 26) ** 2)) - 5 * Math.exp(-(((x - 20) / 40) ** 2));
  const tower = (x0, w, top, cone) => ({ x0, w, top, cone });
  const towers = [tower(204, 6, 74, 8), tower(213, 9, 62, 12), tower(224, 6, 71, 9), tower(232, 5, 82, 6)];
  this.near = this._layer((x, y) => {
    const top = hill(x);
    for (const t of towers) {
      const mid = t.x0 + t.w / 2, dx = Math.abs(x + .5 - mid);
      if (y < t.top && y >= t.top - t.cone && dx <= (y - t.top + t.cone + 1) / t.cone * (t.w / 2 + 1)) return x < mid ? "#e0637a" : "#7a2f62";
      if (y >= t.top && y < top + 4 && x >= t.x0 && x < t.x0 + t.w) {
        if ((y - t.top) % 9 === 4 && x === Math.floor(mid)) return "#ffe28a";
        if (y === t.top) return "#8a5a94";
        return x < t.x0 + 2 ? "#a86a92" : x < t.x0 + t.w - 2 ? "#6e4482" : "#4a2f68";
      }
    }
    if (x >= 204 && x < 237 && y >= 84 && y < top + 4) return y < 86 && (x >> 1) % 2 ? null : y < 87 ? "#7d5190" : "#553672";
    if (y < top || y > HZ) return null;
    if (y < top + 1.2) return "#8c4a80";
    return this._ramp(["#5f3a78", "#4a2f6c", "#3a275f", "#2f2154"], (y - top) / 14 + n(x / 5, y / 3, 24) * .4 - .1, x, y);
  });
  // Tree line on the far shore
  this.shore = this._layer((x, y) => {
    const top = HZ - 2 - n(x / 3.5, 0, 41) * 6 - n(x / 14, 0, 42) * 3;
    return y < top || y > HZ + 1 ? null : y < top + 1 ? "#4c2f66" : "#2a1c4c";
  });

  // Foreground knoll
  const ground = this.ground = x => 141 - 9 * Math.exp(-(((x - 120) / 50) ** 2)) + (n(x / 9, 3, 51) - .5) * 3 + Math.pow(Math.abs(x - 120) / 120, 3) * -6;
  const tex = ART.frameCanvas("tex_grass_forest", 0).getContext("2d").getImageData(0, 0, 64, 64).data;
  this.land = this._layer((x, y) => {
    const top = ground(x), d = y - top;
    const blade = n(x / 1.3, 0, 52) * 3.4;
    if (d < -blade) return null;
    if (d < 0) return n(x / 2, 1, 53) > .5 ? "#6aa653" : "#4a8a4e";
    const i = ((y & 63) * 64 + (x & 63)) * 4;
    const path = Math.abs(x - 120 - Math.sin(y / 9) * 5) - (3 + (y - 140) * .42) + n(x / 3, y / 3, 54) * 3;
    const k = Math.max(.42, 1.02 - d * .014) * (d < 3 ? 1.12 : 1);
    let c = [tex[i], tex[i + 1], tex[i + 2]];
    if (path < 0 && y > 143) { const q = n(x / 3, y / 2, 55); c = q > .6 ? [190, 146, 118] : q > .3 ? [166, 121, 104] : [141, 99, 94]; }
    c = [c[0] * k * .92 + 14, c[1] * k * .74 + 8, c[2] * k * .86 + 30];
    return "#" + c.map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("");
  });
  // Scenery standing on it, painted at dusk
  const props = ART.makeCanvas(this.W, this.H), g = props.getContext("2d");
  const put = (key, i, x, y) => ART.draw(g, "obj_" + key, i, x, y - 16, 1);
  const trees = [["pine", 0, 22, 134], ["tree_forest", 1, 38, 138], ["pine", 1, 196, 133], ["tree", 0, 178, 138], ["tree_forest", 0, 4, 140], ["pine", 0, 214, 139], ["tree", 1, 20, 148], ["tree_forest", 1, 202, 149], ["pine", 1, -4, 158], ["tree", 0, 222, 160], ["tree_forest", 0, 6, 172], ["pine", 0, 208, 176]];
  for (const [k, i, x, y] of trees) put(k, i, x, y);
  for (const [i, x, y] of [[0, 64, 158], [1, 156, 160], [2, 48, 170], [0, 178, 172], [3, 84, 172]]) put("flowers", i, x, y);
  g.globalCompositeOperation = "source-atop";
  g.fillStyle = "rgba(56,20,86,.34)"; g.fillRect(0, 0, this.W, this.H);
  this.props = props;

  this.stars = [];
  for (let i = 0; i < 70; i++) this.stars.push({ x: Math.floor(SCENE.hash(i, 1, 60) * W), y: Math.floor(SCENE.hash(i, 2, 60) ** 1.6 * 74), p: SCENE.hash(i, 3, 60) * 6.3, s: .6 + SCENE.hash(i, 4, 60) * 1.8, big: i % 9 === 0 });
  this.logo = null;
};

/** The logo is set in the UI font, thresholded to hard pixels, then given a gold gradient, rim and drop. */
TITLE._buildLogo = function () {
  const W = 200, H = 72, src = ART.makeCanvas(W, H), g = src.getContext("2d");
  g.fillStyle = "#fff";
  g.textAlign = "center";
  g.textBaseline = "alphabetic";
  // "LEGENDS OF" is lettered by hand; the big word is the UI font, stretched
  const ABC = { L: ["##...", "##...", "##...", "##...", "##...", "##...", "##..#", "##..#", "#####"], E: ["#####", "##..#", "##...", "##.#.", "####.", "##.#.", "##...", "##..#", "#####"], G: [".####.", "##..##", "##....", "##....", "##.###", "##..##", "##..##", "##..##", ".####."], N: ["##..##", "###.##", "###.##", "######", "######", "##.###", "##.###", "##..##", "##..##"], D: ["#####.", "##..##", "##..##", "##..##", "##..##", "##..##", "##..##", "##..##", "#####."], S: [".####.", "##..##", "##....", "###...", ".####.", "...###", "....##", "##..##", ".####."], O: [".####.", "##..##", "##..##", "##..##", "##..##", "##..##", "##..##", "##..##", ".####."], F: ["#####", "##..#", "##...", "##.#.", "####.", "##.#.", "##...", "##...", "##..."] };
  const word = [..."LEGENDS OF"], wide = word.reduce((q, ch) => q + (ABC[ch] ? ABC[ch][0].length + 2 : 7), -2);
  let lx = Math.round((W - wide) / 2);
  for (const ch of word) {
    if (ABC[ch]) ABC[ch].forEach((row, y) => [...row].forEach((q, x) => { if (q === "#") g.fillRect(lx + x, 4 + y, 1, 1); }));
    lx += ABC[ch] ? ABC[ch][0].length + 2 : 7;
  }
  g.save();
  g.translate(W / 2, 58);
  g.scale(1.25, 1);
  g.font = `60px ${UI_FONT}`;
  g.fillText("AMARA", 0, 0);
  g.restore();
  const a = g.getImageData(0, 0, W, H).data, on = (x, y) => x >= 0 && y >= 0 && x < W && y < H && a[(y * W + x) * 4 + 3] > 120;
  const cv = ART.makeCanvas(W, H), o = cv.getContext("2d"), dot = (x, y, c) => { o.fillStyle = c; o.fillRect(x, y, 1, 1); };
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const small = y < 18;
    if (on(x, y)) {
      const top = !on(x, y - 1), left = !on(x - 1, y), bottom = !on(x, y + 1), right = !on(x + 1, y);
      if (small) dot(x, y, top ? "#fffbe6" : "#ffe08a");
      else dot(x, y, top || left ? "#fff6c8" : bottom || right ? "#b45f2e" : this._ramp(["#ffe88a", "#ffd45c", "#f7b23f", "#e88b36", "#d06a34"], (y - 20) / 40, x, y));
      continue;
    }
    let near = 0;
    const R = small ? 1 : 2;
    for (let j = -R - (small ? 1 : 3); j <= R; j++) for (let i = -R; i <= R; i++) if ((y + j < 18) === small && on(x + i, y + j)) near = Math.max(near, j >= -R ? 2 : 1);
    if (near) dot(x, y, near === 2 ? "#3a1440" : "#1c0d30");
  }
  return cv;
};

// ---------------------------------------------------------------------------
// Main render loop
// ---------------------------------------------------------------------------
TITLE._tick = function () {
  if (this.phase === "done") return;
  this.animId = requestAnimationFrame(() => this._tick());
  const dst = document.getElementById("title-canvas");
  if (!dst) return;
  const dc = dst.getContext("2d"), c = this.oc, t = performance.now() - this.t0, W = this.W, HZ = this.HORIZON;
  if (!ART.isReady()) {
    dc.fillStyle = "#1b1440";
    dc.fillRect(0, 0, dst.width, dst.height);
    return;
  }
  if (!this.sky) this._paint();

  c.imageSmoothingEnabled = false;
  c.drawImage(this.sky, 0, 0);
  for (const s of this.stars) {
    const a = Math.sin(t * .001 * s.s + s.p) * .5 + .5;
    if (a < .25) continue;
    c.globalAlpha = (1 - s.y / 80) * (a > .7 ? 1 : .6);
    c.fillStyle = "#fff6dc";
    c.fillRect(s.x, s.y, 1, 1);
    if (s.big && a > .7) { c.globalAlpha *= .5; c.fillRect(s.x - 1, s.y, 3, 1); c.fillRect(s.x, s.y - 1, 1, 3); }
  }
  c.globalAlpha = 1;
  const drift = Math.floor(t / 320) % W;
  c.drawImage(this.clouds, drift, 0);
  c.drawImage(this.clouds, drift - W, 0);
  c.drawImage(this.far, 0, 0);
  c.drawImage(this.near, 0, 0);
  c.drawImage(this.shore, 0, 0);
  this._drawLake(c, t);
  c.drawImage(this.land, 0, 0);
  c.drawImage(this.props, 0, 0);
  this._drawSword(c, t);
  this._drawHeroes(c, t);

  // Fireflies
  for (let i = 0; i < 9; i++) {
    const x = 120 + Math.sin(t * .00021 * (i % 4 + 1) + i * 2.1) * (30 + i * 9), y = 146 + Math.sin(t * .0005 * (i % 3 + 1) + i * 1.3) * 16;
    const a = Math.sin(t * .002 + i * 1.9);
    if (a < 0) continue;
    c.fillStyle = "#fff3a0"; c.fillRect(Math.round(x), Math.round(y), 1, 1);
    c.globalAlpha = a * .4; c.fillStyle = "#ffd65c"; c.fillRect(Math.round(x) - 1, Math.round(y), 3, 1); c.fillRect(Math.round(x), Math.round(y) - 1, 1, 3); c.globalAlpha = 1;
  }

  if (this.phase === "title") this._drawTitle(c, t);   // the login card carries its own heading

  dc.imageSmoothingEnabled = false;
  dc.drawImage(this.off, 0, 0, dst.width, dst.height);
  this._drawText(dc, t);

  // Dim overlay when login form is shown
  if (this.phase === "login" && this.loginFadeStart) {
    const alpha = Math.min(0.5, (performance.now() - this.loginFadeStart) / 600 * 0.5);
    dc.fillStyle = "rgba(24, 12, 48, " + alpha + ")";
    dc.fillRect(0, 0, dst.width, dst.height);
  }
};

// ---------------------------------------------------------------------------
// Moving parts
// ---------------------------------------------------------------------------
TITLE._drawLake = function (c, t) {
  const HZ = this.HORIZON, phase = Math.floor(t / 170);
  if (!this._lake || this._lakePhase !== phase) {
    this._lakePhase = phase;
    this._lake = this._layer((x, y) => {
      if (y <= HZ || y > 146) return null;
      const d = y - HZ, wob = Math.round(Math.sin(y * 1.7 + phase * .5) * (1 + d * .08));
      const band = this._noise((x + wob) / (6 + d * .7), y * .9 + phase * .035, 71);
      const inSun = Math.abs(x + wob - TITLE_SUN.x) < TITLE_SUN.r * .8 + d * .2;
      if (inSun && band > .4) return band > .62 ? "#fff0bc" : "#ffc98c";
      if (band > .74) return "#f39b88";
      return this._ramp(["#c4607f", "#93478a", "#653a84", "#46307a", "#34286a"], d / 34 + (band < .3 ? .16 : 0), x, y);
    });
  }
  c.drawImage(this._lake, 0, 0);
};

TITLE._drawSword = function (c, t) {
  const x = 120, y = Math.round(this.ground(120)), sw = ART_ATLAS.title_sword, st = ART_ATLAS.title_stone;
  // Shaft of light, in stepped widths
  const pulse = .5 + .5 * Math.sin(t * .0016);
  c.globalCompositeOperation = "lighter";
  for (const [w, a] of [[34, .05], [22, .07], [12, .09]]) {
    c.fillStyle = `rgba(190,200,255,${a * (.7 + pulse * .5)})`;
    for (let r = 74; r < y + 4; r += 2) {   // widens on its way down
      const k = Math.round(w * (.45 + .55 * (r - 74) / (y - 70)) / 2);
      c.fillRect(x - k, r, k * 2, 2);
    }
  }
  c.globalCompositeOperation = "source-over";
  const base = y + 13, sy = base - st.h - sw.h + 9;
  ART.draw(c, "title_sword", 0, x - 7, sy, 1);
  ART.draw(c, "title_stone", 0, x - 23, base - st.h, 1);
  // Gleam running down the blade
  const p = (t % 4200) / 4200;
  if (p < .14) {
    const gy = sy + 11 + Math.floor(p / .14 * 17);
    c.fillStyle = "#ffffff"; c.fillRect(x - 2, gy, 4, 2);
  }
  const k = Math.floor(t / 130) % 24;
  if (k < 3) ART.draw(c, "sparkle", k, x - 3, sy - 1, 1);
};

/** A player frame with different hair, so the three heroes read as three people. */
TITLE._hero = function (key, hair) {
  return ART.cached(`hero#${key}#${hair}`, () => {
    const src = ART.frameCanvas(key, 0), c = ART.makeCanvas(src.width, src.height), g = c.getContext("2d");
    g.drawImage(src, 0, 0);
    const id = g.getImageData(0, 0, c.width, c.height), d = id.data, to = hair.split(" ").map(h => parseInt(h, 16));
    const from = [0x5c3027, 0x8a5230, 0xb87842];   // dark, mid, light brown of the player sheet
    for (let i = 0; i < d.length; i += 4) {
      const k = from.indexOf(d[i] << 16 | d[i + 1] << 8 | d[i + 2]);
      if (k >= 0 && i / 4 / c.width < 17) { d[i] = to[k] >> 16; d[i + 1] = to[k] >> 8 & 255; d[i + 2] = to[k] & 255; }
    }
    g.putImageData(id, 0, 0);
    return c;
  });
};

TITLE._drawHeroes = function (c, t) {
  const y = Math.round(this.ground(120));
  const heroes = [[0, 76, y + 13, "up", "5c3027 8a5230 b87842"], [1, 148, y + 12, "up", "a8743a dba648 f7d67c"], [2, 60, y + 2, "right", "2a1f3e 40305a 5e4a7c"]];
  heroes.forEach(([color, x, hy, dir, hair], i) => {
    ART.draw(c, "shadow", 1, x, hy + 11, 1);
    const key = `player${color}_${dir}`, e = ART_ATLAS[key];
    c.drawImage(this._hero(key, hair), x + (e.ax || 0), hy + (e.ay || 0) - (Math.sin(t * .002 + i * 2) > .8 ? 1 : 0));
  });
};

TITLE._drawTitle = function (c, t) {
  // The font may land after the art; rebuild once it does
  const fontReady = !document.fonts || document.fonts.check(`20px "Jersey 10"`);
  if (!this.logo || (fontReady && !this._logoFinal)) { this.logo = this._buildLogo(); this._logoFinal = fontReady; }
  const x = this.W / 2 - this.logo.width / 2, y = 8;
  c.drawImage(this.logo, x, y);
  // Shine sweeping across the letters
  const p = (t % 5200) / 5200;
  if (p < .22) {
    if (!this._shine) this._shine = ART.makeCanvas(this.logo.width, this.logo.height);
    const g = this._shine.getContext("2d");
    g.globalCompositeOperation = "source-over";
    g.clearRect(0, 0, this._shine.width, this._shine.height);
    g.drawImage(this.logo, 0, 0);
    g.globalCompositeOperation = "source-in";
    g.fillStyle = "rgba(255,255,240,.75)";
    const sx = Math.floor(p / .22 * (this.logo.width + 60)) - 40;
    g.beginPath(); g.moveTo(sx + 24, 0); g.lineTo(sx + 34, 0); g.lineTo(sx + 10, 72); g.lineTo(sx, 72); g.closePath(); g.fill();
    c.globalAlpha = .55; c.drawImage(this._shine, x, y); c.globalAlpha = 1;
  }
};

TITLE._drawText = function (dc, t) {
  const S = 3, mid = this.W / 2 * S;
  dc.textAlign = "center";
  dc.textBaseline = "middle";
  if (this.phase !== "title") return;
  dc.font = `18px ${UI_FONT}`;
  dc.fillStyle = "rgba(255,255,255,.45)";
  dc.fillText("v0.7", this.W * S - 24, this.H * S - 14);
  dc.font = `30px ${UI_FONT}`;
  ART.outlined(dc, "A Multiplayer Adventure", mid, 78 * S, "#ffe9d0", "#3a1440", 7);
  if (Math.sin(t * .005) > -.55) {
    dc.font = `39px ${UI_FONT}`;
    const mobile = typeof G !== "undefined" && G.ui.isMobile;
    ART.outlined(dc, mobile ? "Tap to start" : "Press Enter", mid, 167 * S, "#ffffff", "#2a1040", 8);
  }
};

// ---------------------------------------------------------------------------
// Title music (dedicated menu theme)
// ---------------------------------------------------------------------------
// Each start has its own Audio. Fades and unlock listeners left over from an
// earlier start see that theirs is no longer the current one and do nothing.
TITLE.startMusic = function () {
  if (this.musicStarted || !MusicPlayer.isEnabled()) return;
  this.musicStarted = true;
  this.musicLevel = 0;
  const audio = new Audio("music_menu.mp3");
  this.titleMusic = audio;
  audio.loop = true;
  audio.volume = 0;
  var self = this;

  function beginFade() {
    var startTime = performance.now();
    var FADE = 2500;
    function fadeStep() {
      if (self.titleMusic !== audio) return;
      var elapsed = performance.now() - startTime;
      var prog = Math.min(1, elapsed / FADE);
      self.musicLevel = prog;
      self.applyMusicVolume();
      if (prog < 1) requestAnimationFrame(fadeStep);
    }
    requestAnimationFrame(fadeStep);
  }

  var p = audio.play();
  if (p) {
    p.then(function () {
      beginFade();
    }).catch(function () {
      // Autoplay blocked — retry on first user interaction
      function unlock() {
        if (self.titleMusic === audio) {
          var r = audio.play();
          if (r) r.catch(function () {});
          beginFade();
        }
        document.removeEventListener("keydown", unlock);
        document.removeEventListener("click", unlock);
        document.removeEventListener("touchstart", unlock);
      }
      document.addEventListener("keydown", unlock);
      document.addEventListener("click", unlock);
      document.addEventListener("touchstart", unlock);
    });
  } else {
    beginFade();
  }
};

// Follows the music volume; 0.3 at the default setting
TITLE.applyMusicVolume = function () {
  if (this.titleMusic) this.titleMusic.volume = this.musicLevel * Math.min(1, 0.3 * MusicPlayer.getVolumeScale());
};

// Music was switched on or off, possibly before login
TITLE.applyMusicEnabled = function () {
  if (this.phase === "done") return;
  if (MusicPlayer.isEnabled()) this.startMusic(); else this.stopMusic();
};

TITLE.stopMusic = function () {
  this.musicStarted = false;
  if (!this.titleMusic) return;
  var audio = this.titleMusic;
  var startVol = audio.volume;
  var startTime = performance.now();
  var FADE = 800;
  function fadeStep() {
    var elapsed = performance.now() - startTime;
    var prog = Math.min(1, elapsed / FADE);
    audio.volume = startVol * (1 - prog);
    if (prog < 1) {
      requestAnimationFrame(fadeStep);
    } else {
      audio.pause();
      audio.src = "";
    }
  }
  requestAnimationFrame(fadeStep);
  this.titleMusic = null;
};

// ---------------------------------------------------------------------------
// Phase transitions
// ---------------------------------------------------------------------------
TITLE.showLogin = function () {
  if (this.phase !== "title") return;
  this.phase = "login";
  this.loginFadeStart = performance.now();
  this.startMusic();

  var card = document.getElementById("login-card");
  if (card) {
    card.classList.remove("hidden");
    setTimeout(function () {
      card.classList.add("visible");
      G.ui.nameInput.focus();
    }, 50);
  }
};

TITLE.hide = function () {
  if (this.phase !== "done") closeAudioPopover();  // it may be open on the login screen
  this.phase = "done";
  if (this.animId) {
    cancelAnimationFrame(this.animId);
    this.animId = null;
  }
  this.stopMusic();
};
