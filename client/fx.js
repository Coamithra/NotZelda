/* fx.js — Juice/game-feel effects system.
   Particle system, screen shake, slash arcs, floating texts,
   corpses, damage vignette, camera lead.
   Loaded between renderer.js and net.js. */

let PARTICLE_CAP = 100;
let SLASH_ARC_DURATION = 150;
let FLOATING_TEXT_DURATION = 600;
let FLOATING_TEXT_RISE = 30;
let VIGNETTE_DURATION = 300;
let CORPSE_CAP = 20;
let SPAWN_POP_DURATION = 300;

// Direction vectors for camera lead
const DIR_VECTORS = {
  up:    { x:  0, y: -1 },
  down:  { x:  0, y:  1 },
  left:  { x: -1, y:  0 },
  right: { x:  1, y:  0 },
};

// ── Particle System ──────────────────────────────────────────────

function spawnParticle(x, y, vx, vy, life, color, size, opts) {
  if (G.fx.particles.length >= PARTICLE_CAP) G.fx.particles.shift();
  G.fx.particles.push({
    x, y, vx, vy,
    life, maxLife: life,
    color, size,
    gravity: (opts && opts.gravity) || 0,
    shrink: (opts && opts.shrink) || false,
  });
}

function spawnBurst(cx, cy, count, speed, life, colors, sizeRange, opts) {
  for (let i = 0; i < count; i++) {
    const angle = (Math.PI * 2 * i / count) + (Math.random() - 0.5) * 0.8;
    const spd = speed * (0.5 + Math.random() * 0.5);
    const color = colors[Math.floor(Math.random() * colors.length)];
    const size = sizeRange[0] + Math.random() * (sizeRange[1] - sizeRange[0]);
    spawnParticle(cx, cy, Math.cos(angle) * spd, Math.sin(angle) * spd,
      life, color, size, opts);
  }
}

function updateParticles(dt) {
  const scale = dt / 16.67; // frame-rate independence: 1.0 at 60Hz reference
  for (let i = G.fx.particles.length - 1; i >= 0; i--) {
    const p = G.fx.particles[i];
    p.x += p.vx * scale;
    p.y += p.vy * scale;
    if (p.gravity) p.vy += p.gravity * scale;
    p.life -= dt;
    if (p.life <= 0) {
      G.fx.particles.splice(i, 1);
    }
  }
}

function renderParticles() {
  const ctx = G.ui.ctx;
  for (const p of G.fx.particles) {
    const alpha = Math.max(0, p.life / p.maxLife);
    // Whole art pixels only, so particles sit on the same grid as the sprites
    const size = Math.max(1, Math.round((p.shrink ? p.size * alpha : p.size) / SCALE)) * SCALE;
    ctx.globalAlpha = Math.min(1, alpha * 1.6);
    ctx.fillStyle = p.color;
    ctx.fillRect(Math.round(p.x - size / 2), Math.round(p.y - size / 2), size, size);
  }
  ctx.globalAlpha = 1;
}

// ── Screen Shake ─────────────────────────────────────────────────

function triggerShake(intensity, durationMs) {
  // Only override if new shake is stronger or current is done
  if (G.fx.screenShake) {
    const elapsed = Date.now() - G.fx.screenShake.startTime;
    const remaining = G.fx.screenShake.duration - elapsed;
    const currentIntensity = G.fx.screenShake.intensity * Math.max(0, 1 - elapsed / G.fx.screenShake.duration);
    if (remaining > 0 && currentIntensity >= intensity) return;
  }
  G.fx.screenShake = { startTime: Date.now(), duration: durationMs, intensity };
}

function applyScreenShake() {
  if (!G.fx.screenShake) {
    G.ui.canvas.style.transform = "";
    return;
  }
  const elapsed = Date.now() - G.fx.screenShake.startTime;
  if (elapsed > G.fx.screenShake.duration) {
    G.fx.screenShake = null;
    G.ui.canvas.style.transform = "";
    return;
  }
  const decay = 1 - elapsed / G.fx.screenShake.duration;
  const intensity = G.fx.screenShake.intensity * decay;
  const sx = Math.round(Math.sin(elapsed * 0.05) * intensity) * SCALE;
  const sy = Math.round(Math.cos(elapsed * 0.07) * intensity) * SCALE;
  G.ui.canvas.style.transform = `translate(${sx}px, ${sy}px)`;
}

// ── Sword Slash Arc ──────────────────────────────────────────────

function spawnSlashArc(direction) {
  if (!G.player.myPlayer) return;
  const dx = DIR_VECTORS[direction] ? DIR_VECTORS[direction].x : 0;
  const dy = DIR_VECTORS[direction] ? DIR_VECTORS[direction].y : 0;
  G.fx.slashArcs.push({
    x: G.player.displayX + dx,
    y: G.player.displayY + dy,
    direction,
    startTime: Date.now(),
  });
}

const SLASH_TURN = { right: 0, down: 1, left: 2, up: 3 };  // quarter turns clockwise

function renderSlashArcs() {
  const now = Date.now();
  G.fx.slashArcs = G.fx.slashArcs.filter(s => now - s.startTime < SLASH_ARC_DURATION);
  const ctx = G.ui.ctx, e = ART_ATLAS.slash;
  for (const s of G.fx.slashArcs) {
    const frame = Math.min(e.f.length - 1, Math.floor((now - s.startTime) / SLASH_ARC_DURATION * e.f.length));
    const vec = DIR_VECTORS[s.direction] || DIR_VECTORS.down;
    // s.x/s.y is the tile in front; the arc sweeps around the swordsman's centre
    ctx.save();
    ctx.translate(Math.round(tileCenterX(s.x - vec.x)), Math.round(tileCenterY(s.y - vec.y)));
    ctx.rotate((SLASH_TURN[s.direction] || 0) * Math.PI / 2);
    ART.draw(ctx, "slash", frame, 2 * SCALE, -e.h / 2 * SCALE, SCALE);
    ctx.restore();
  }
}

// ── Floating Damage Numbers ──────────────────────────────────────

function spawnFloatingText(x, y, text, color) {
  if (G.fx.floatingTexts.length > 10) G.fx.floatingTexts.shift();
  G.fx.floatingTexts.push({ x, y, text, startTime: Date.now(), color: color || "#fff" });
}

function renderFloatingTexts() {
  const now = Date.now();
  G.fx.floatingTexts = G.fx.floatingTexts.filter(t => now - t.startTime < FLOATING_TEXT_DURATION);
  const ctx = G.ui.ctx;
  ctx.font = `${10 * SCALE}px ${UI_FONT}`;
  ctx.textAlign = "center";
  for (const t of G.fx.floatingTexts) {
    const progress = (now - t.startTime) / FLOATING_TEXT_DURATION;
    const alpha = 1 - progress;
    const rise = progress * FLOATING_TEXT_RISE;
    const drawY = t.y - rise;
    ctx.globalAlpha = alpha;
    ART.outlined(ctx, t.text, t.x, drawY, t.color, "#1c1230", 6);
  }
  ctx.globalAlpha = 1;
  ctx.textAlign = "start";
}

// ── Monster Death Persistence (Corpses) ──────────────────────────

// Called when a death animation finishes; its last frame stays on the floor
function addCorpse(kind, x, y, width, height, flip) {
  if (G.room.roomCorpses.length >= CORPSE_CAP) G.room.roomCorpses.shift();
  G.room.roomCorpses.push({ kind, x, y, width: width || 1, height: height || 1, flip });
}

function clearCorpses() {
  G.room.roomCorpses = [];
}

function renderCorpses() {
  if (G.room.roomCorpses.length === 0) return;
  const ctx = G.ui.ctx;
  for (const c of G.room.roomCorpses) {
    drawMonsterDeath(ctx, c.x * TS, c.y * TS, c.kind, monsterDeathFrames(c.kind) - 1, SCALE * Math.max(c.width, c.height), c.flip);
  }
}

// ── Damage Vignette ──────────────────────────────────────────────

function renderDamageVignette() {
  if (!G.fx.damageVignette || Date.now() > G.fx.damageVignette) return;
  const remaining = G.fx.damageVignette - Date.now();
  const ctx = G.ui.ctx;
  const cv = ART.cached("vignette", () => {
    const w = CW / 6, h = CH / 6, c = ART.makeCanvas(w, h), g = c.getContext("2d");
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const q = Math.hypot((x + .5) / w * 2 - 1, (y + .5) / h * 2 - 1);
      const step = Math.floor(Math.max(0, q - .62) * 7 + ((x + y) & 1 ? .3 : 0));
      if (step > 0) { g.fillStyle = `rgba(200,16,48,${Math.min(5, step) / 5})`; g.fillRect(x, y, 1, 1); }
    }
    return c;
  });
  ctx.globalAlpha = Math.min(1, remaining / VIGNETTE_DURATION) * 0.6;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(cv, 0, 0, CW, CH);
  ctx.globalAlpha = 1;
}

// ── Monster Spawn Pop ────────────────────────────────────────────

function getSpawnPopScale(spawnTime) {
  if (!spawnTime) return 1;
  const age = Date.now() - spawnTime;
  if (age < 0) return 0; // not yet spawned (staggered delay)
  if (age >= SPAWN_POP_DURATION) return 1;
  const t = age / SPAWN_POP_DURATION;
  // Overshoot ease-out: rises to ~1.15 at 70%, settles to 1.0
  if (t < 0.7) {
    return 0.5 + (t / 0.7) * 0.65; // 0.5 → 1.15
  }
  return 1.15 - ((t - 0.7) / 0.3) * 0.15; // 1.15 → 1.0
}

// ── Dust Puffs ───────────────────────────────────────────────────

function spawnDustPuff(px, py, dir) {
  const vec = DIR_VECTORS[dir] || { x: 0, y: 0 };
  const cx = tileCenterX(px) - vec.x * TS * 0.3;
  const cy = tileCenterY(py + 0.5) - vec.y * TS * 0.3;
  const dustColors = ["#e4cda8", "#b99a78", "#fff3dc"];
  spawnBurst(cx, cy, 2, 1.2, 200, dustColors, [2 * SCALE, 3 * SCALE], { shrink: true });
}

// ---------------------------------------------------------------------------
// Tweak registrations
// ---------------------------------------------------------------------------

registerTweak("PARTICLE_CAP", {
  get: () => PARTICLE_CAP, set: v => { PARTICLE_CAP = v; },
  group: "FX", label: "Particle Cap",
  type: "int", min: 10, max: 500, step: 10,
});
registerTweak("SLASH_ARC_DURATION", {
  get: () => SLASH_ARC_DURATION, set: v => { SLASH_ARC_DURATION = v; },
  group: "FX", label: "Slash Arc Duration (ms)",
  type: "int", min: 50, max: 500, step: 25,
});
registerTweak("FLOATING_TEXT_DURATION", {
  get: () => FLOATING_TEXT_DURATION, set: v => { FLOATING_TEXT_DURATION = v; },
  group: "FX", label: "Floating Text Duration (ms)",
  type: "int", min: 100, max: 2000, step: 50,
});
registerTweak("FLOATING_TEXT_RISE", {
  get: () => FLOATING_TEXT_RISE, set: v => { FLOATING_TEXT_RISE = v; },
  group: "FX", label: "Floating Text Rise (px)",
  type: "int", min: 5, max: 100, step: 5,
});
registerTweak("VIGNETTE_DURATION", {
  get: () => VIGNETTE_DURATION, set: v => { VIGNETTE_DURATION = v; },
  group: "FX", label: "Damage Vignette Duration (ms)",
  type: "int", min: 50, max: 1000, step: 50,
});
registerTweak("CORPSE_CAP", {
  get: () => CORPSE_CAP, set: v => { CORPSE_CAP = v; },
  group: "FX", label: "Corpse Cap",
  type: "int", min: 0, max: 100, step: 5,
});
registerTweak("SPAWN_POP_DURATION", {
  get: () => SPAWN_POP_DURATION, set: v => { SPAWN_POP_DURATION = v; },
  group: "FX", label: "Spawn Pop Duration (ms)",
  type: "int", min: 50, max: 1000, step: 50,
});
