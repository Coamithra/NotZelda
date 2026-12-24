// ---------------------------------------------------------------------------
// SCULPT — turns a sculpted sprite recipe (AI-generated monsters) into pixels.
// Same technique as tools/art/monsters.js: shaded ellipsoids with dithered
// colour ramps, contours between overlapping parts, small hand-drawn pixel
// maps on top, and a dark outline. Pure functions, so Node can run it too.
//
// Recipe: { style: "sculpt", ink, faces, ramps: {name: [dark..light]}, colors: {char: hex},
//   parts:   [{name, ramp, x, y, rx, ry, z, h, angle, square, bands, mirror, step: [dx, dy]}],
//   details: [{on, x, y, rows: ["..o"], eye, mirror}] }
// Canvas is SCULPT.W x SCULPT.H; the creature stands on y = SCULPT.GROUND, centred on x = W / 2.
// ---------------------------------------------------------------------------
const SCULPT = (() => {
  const W = 32, H = 30, GROUND = 28, WALK = 2, DEATH = 4;
  const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map(v => (v + .5) / 16 - .5);
  const LIGHT = [-.52, -.68, .52];   // top left
  const DEAD_EYE = ["o.o", ".o.", "o.o"];
  const rgb = h => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
  const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
  const num = (v, d) => (typeof v === "number" && Number.isFinite(v) ? v : d);

  /** Parts and details placed for one frame. pose: walk frame 0-1; dead: undefined or 0-3. */
  function place(s, pose, dead) {
    const q = dead === undefined ? 1 : [.86, .62, .42, .42][dead];   // the dying slump towards the floor
    const wide = 1 + (1 - q) * .3, fy = v => GROUND - (GROUND - v) * q, fx = v => W / 2 + (v - W / 2) * wide;
    const parts = [], moved = {};
    (s.parts || []).forEach(p => {
      const [sx, sy] = Array.isArray(p.step) && dead === undefined ? p.step : [0, 0];
      const add = (side, on) => {
        const x = num(p.x, W / 2) + (on ? sx : 0), y = num(p.y, 20) + (on ? sy : 0);
        parts.push({
          x: fx(side < 0 ? W - x : x), y: fy(y), rx: num(p.rx, 3) * wide, ry: Math.max(1, num(p.ry, 3) * q), z: num(p.z, 0), h: num(p.h, 3),
          a: num(p.angle, 0) * Math.PI / 180 * side, p: num(p.square, 2), bands: num(p.bands, 0), c: s.ramps[p.ramp].map(rgb),
        });
      };
      add(1, pose === 1);
      if (p.mirror) add(-1, p.mirror === "walk" ? pose === 0 : pose === 1);   // "walk": the two sides take turns
      if (p.name) moved[p.name] = pose === 1 ? [sx, sy] : [0, 0];
    });
    const details = [];
    (s.details || []).forEach(d => {
      const [mx, my] = moved[d.on] || [0, 0], w = Math.max(...d.rows.map(r => r.length)), h = d.rows.length;
      const add = flip => {
        let rows = flip ? d.rows.map(r => [...r.padEnd(w, ".")].reverse().join("")) : d.rows;
        let x = flip ? W - (num(d.x, 0) + mx) - w : num(d.x, 0) + mx, y = num(d.y, 0) + my;
        if (dead !== undefined) {
          let cx = fx(x + w / 2);
          const cy = fy(y + h / 2);
          if (d.eye && d.mirror) cx = W / 2 + Math.max(2.5, Math.abs(cx - W / 2)) * (cx < W / 2 ? -1 : 1);   // keep the two X's apart
          if (d.eye) rows = DEAD_EYE;
          else if (q < 1) rows = rows.filter((_, i) => i === 0 || Math.floor(i * q) !== Math.floor((i - 1) * q));
          x = cx - (d.eye ? 3 : w) / 2; y = cy - rows.length / 2;
        }
        details.push({ x: Math.round(x), y: Math.round(y), rows });
      };
      add(false);
      if (d.mirror) add(true);
    });
    return { parts, details };
  }

  /** Returns a W*H array of [r, g, b] or null. */
  function render(s, pose, dead) {
    const { parts, details } = place(s, pose, dead), px = new Array(W * H).fill(null), ink = rgb(s.ink || "#2b1a33");
    const D = new Float32Array(W * H).fill(-99), I = new Int16Array(W * H).fill(-1);
    parts.forEach((q, id) => {
      const ca = Math.cos(q.a), sa = Math.sin(q.a);
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const ox = x + .5 - q.x, oy = y + .5 - q.y, dx = (ox * ca + oy * sa) / q.rx, dy = (-ox * sa + oy * ca) / q.ry;
        const d = Math.abs(dx) ** q.p + Math.abs(dy) ** q.p;
        if (d >= 1) continue;
        const nz = Math.sqrt(1 - d), z = q.z + nz * q.h, i = y * W + x;
        if (z <= D[i]) continue;
        D[i] = z; I[i] = id;
        const l = (dx * ca - dy * sa) * LIGHT[0] + (dx * sa + dy * ca) * LIGHT[1] + nz * LIGHT[2];
        const v = .46 + l * .52 + BAYER[(y & 3) * 4 + (x & 3)] * .06 - (q.bands > 1 && y % Math.round(q.bands) === 0 ? .16 : 0);
        px[i] = q.c[Math.min(q.c.length - 1, Math.max(0, Math.floor(v * q.c.length)))];
      }
    });
    const marks = [];   // contour where a nearer part overlaps a farther one
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (I[i] < 0) continue;
      for (const [a, b] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) {
        const X = x + a, Y = y + b, j = Y * W + X;
        if (X < 0 || Y < 0 || X >= W || Y >= H || I[j] < 0 || I[j] === I[i]) continue;
        if (D[j] - D[i] > 1.2) { marks.push(i); break; }
      }
    }
    marks.forEach(i => { px[i] = parts[I[i]].c[0]; });
    const pal = { o: ink };
    for (const k in s.colors || {}) if (k !== "o") pal[k] = rgb(s.colors[k]);
    details.forEach(d => d.rows.forEach((r, j) => [...r].forEach((ch, i) => {
      const X = d.x + i, Y = d.y + j;
      if (pal[ch] && X >= 0 && Y >= 0 && X < W && Y < H) px[Y * W + X] = pal[ch];
    })));
    const edge = [], has = (x, y) => x >= 0 && y >= 0 && x < W && y < H && !!px[y * W + x];
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++)
      if (!has(x, y) && (has(x - 1, y) || has(x + 1, y) || has(x, y - 1) || has(x, y + 1))) edge.push(y * W + x);
    edge.forEach(i => { px[i] = ink; });
    // Remains: darker and greyer, so they never compete with live monsters or pickups
    if (dead === DEATH - 1) return px.map(c => c && ((c[0] + c[1] + c[2]) / 3 < 50 ? mix(c, [96, 80, 108], .4) : mix(c, [84, 70, 96], .3)));
    return px;
  }

  return { W, H, GROUND, WALK, DEATH, render };
})();
if (typeof module !== "undefined") module.exports = SCULPT;
