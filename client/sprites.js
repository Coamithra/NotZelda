// ---------------------------------------------------------------------------
// Sprite drawing — every function takes the tile's top-left corner in screen
// px and S = screen px per art px. Built-in art comes from the sheets (ART);
// server-sent rect sprites go through ART.shadeSprite first.
// ---------------------------------------------------------------------------
const SHIRT_COLORS = ["#e2404c", "#4a80dc", "#4faf55", "#e6b440", "#b45ad2", "#42c2c4"];

// Raw rect renderer (content viewer thumbnails and other flat previews)
function drawLayers(ctx, px, py, layers, S, colorMap) {
  for (const layer of layers) {
    const [key, x, y, w, h] = layer;
    ctx.fillStyle = colorMap[key] || PALETTE[key] || key;
    ctx.fillRect(px + x * S, py + y * S, w * S, h * S);
  }
}

// Rect sprite -> outlined, shaded canvas. Cached on the layers array itself.
const _shadedSprites = new WeakMap();
function drawShadedLayers(ctx, px, py, layers, colors, resolution, S) {
  let c = _shadedSprites.get(layers);
  if (!c) {
    c = ART.shadeSprite(layers, colors, 16 * (resolution || 1));
    _shadedSprites.set(layers, c);
  }
  const m = ART.SPRITE_MARGIN * S;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(c, Math.round(px - m), Math.round(py - m), c.width * S, c.height * S);
}

// Sculpted sprite (see sculpt.js) -> canvas, cached on the recipe itself.
const _sculpted = new WeakMap();
function sculptCanvas(sprite, pose, dead) {
  let frames = _sculpted.get(sprite);
  if (!frames) _sculpted.set(sprite, frames = {});
  const id = dead === undefined ? pose : "d" + dead;
  if (!frames[id]) {
    const c = frames[id] = ART.makeCanvas(SCULPT.W, SCULPT.H), g = c.getContext("2d"), im = g.createImageData(c.width, c.height);
    SCULPT.render(sprite, pose, dead).forEach((p, i) => { if (p) im.data.set([p[0], p[1], p[2], 255], i * 4); });
    g.putImageData(im, 0, 0);
  }
  return frames[id];
}
function drawSculpted(ctx, px, py, c, S, flip) {
  const x = Math.round(px - (SCULPT.W - 16) / 2 * S), y = Math.round(py - (SCULPT.H - 16) * S), w = c.width * S;
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.translate(flip ? x + w : x, y);
  if (flip) ctx.scale(-1, 1);
  ctx.drawImage(c, 0, 0, w, c.height * S);
  ctx.restore();
}
const isSculpted = sprite => !!sprite && sprite.style === "sculpt";
const spriteFrameCount = sprite => (isSculpted(sprite) ? SCULPT.WALK : ((sprite && sprite.frames) || []).length);

function _withAlpha(ctx, alpha, fn) {
  const prev = ctx.globalAlpha;
  ctx.globalAlpha = prev * alpha;
  fn();
  ctx.globalAlpha = prev;
}

// ---------------------------------------------------------------------------
// NPCs
// ---------------------------------------------------------------------------
function drawNPC(ctx, px, py, sprite, S) {
  let key = sprite || "guard";
  if (!ART.has("npc_" + key) && !customNPCSprites[key]) key = "guard";
  const data = customNPCSprites[key], effects = (data && data.effects) || {};
  const now = Date.now();
  let y = py;
  if (effects.bob) y += Math.round(Math.sin(now / effects.bob) * 1.5) * S;

  if (effects.pulse) {  // amara: soft stepped halo
    const p = effects.pulse, k = p.baseAlpha + (Math.sin(now / p.speed) + 1) / 2 * p.range;
    drawGlow(ctx, px + 8 * S, y + 4 * S, 15 * S, p.color.join(","), k * 2.4);
  }
  const alpha = effects.alpha != null ? Math.min(1, effects.alpha + .25) : 1;
  _withAlpha(ctx, alpha, () => {
    if (ART.has("npc_" + key)) ART.draw(ctx, "npc_" + key, Math.floor((now + px * 7) / 640) % 2, px, y, S);
    else drawShadedLayers(ctx, px, y, data.layers, data.colors, 1, S);
  });
}

// ---------------------------------------------------------------------------
// Monsters
// ---------------------------------------------------------------------------
// S is SCALE * footprint, so 2x2 bosses arrive with a doubled S; their art is
// drawn at native resolution (32 px across), like server sprites with resolution 2.
function _monsterFrame(kind, hopFrame, phase, walkT) {
  const e = ART_ATLAS["mon_" + kind];
  if (e.loop && walkT !== undefined) return walkT > .15 && walkT < .8 ? 1 : 0;   // stretch in the air, squash on landing
  // Blobs wobble on their own clock; everything else alternates with the hop frame
  return e.loop ? e.loop + Math.floor(Date.now() / 105 + phase) % (e.f.length - e.loop) : hopFrame % e.f.length;
}

function drawMonsterSprite(ctx, px, py, kind, hopFrame, S, opts) {
  const flip = !!(opts && opts.flip), flash = opts && opts.flash;
  if (ART.has("mon_" + kind)) {
    const e = ART_ATLAS["mon_" + kind], eS = e.boss ? S / 2 : S, span = e.boss ? 32 : 16;
    const i = _monsterFrame(kind, hopFrame, (opts && opts.phase) || 0, opts && opts.walkT);
    if (flash) {
      const c = ART.silhouette(ART.frameCanvas("mon_" + kind, i), kind + i, "#ffffff");
      ctx.imageSmoothingEnabled = false;
      const f = flip && e.face;
      const x = f ? px + (span - e.ax - c.width) * eS : px + e.ax * eS;
      ctx.save();
      ctx.translate(Math.round(x) + (f ? c.width * eS : 0), Math.round(py + e.ay * eS));
      if (f) ctx.scale(-1, 1);
      ctx.drawImage(c, 0, 0, c.width * eS, c.height * eS);
      ctx.restore();
      return;
    }
    _withAlpha(ctx, e.alpha || 1, () => ART.draw(ctx, "mon_" + kind, i, px, py, eS, flip && e.face ? { flip: true, span } : null));
    return;
  }
  const sprite = customMonsterSprites[kind];
  if (!sprite) return;
  if (isSculpted(sprite)) {
    const pose = hopFrame % SCULPT.WALK, c = sculptCanvas(sprite, pose);
    drawSculpted(ctx, px, py, flash ? ART.silhouette(c, kind + "*" + pose, "#ffffff") : c, S, flip && sprite.faces === "right");
    return;
  }
  const res = sprite.resolution || 1, eS = S / res, frame = hopFrame % sprite.frames.length;
  const y = py + (sprite.yOff ? sprite.yOff[frame] * eS : 0);
  drawShadedLayers(ctx, px, y, sprite.frames[frame], sprite.colors, res, eS);
  if (flash) {
    const c = _shadedSprites.get(sprite.frames[frame]), m = ART.SPRITE_MARGIN * eS;
    ctx.drawImage(ART.silhouette(c, kind + "*" + frame, "#ffffff"), Math.round(px - m), Math.round(y - m), c.width * eS, c.height * eS);
  }
}

// Number of death frames; the last one stays behind as the corpse
function monsterDeathFrames(kind) {
  if (ART.has("dead_" + kind)) return ART.frames("dead_" + kind);
  if (isSculpted(customMonsterSprites[kind])) return SCULPT.DEATH;
  const d = customDeathSprites[kind];
  return d && d.frames ? d.frames.length : 3;
}

const _genericDeath = {};
function drawMonsterDeath(ctx, px, py, kind, deathFrame, S, flip) {
  if (ART.has("dead_" + kind)) {
    const e = ART_ATLAS["mon_" + kind];
    ART.draw(ctx, "dead_" + kind, Math.min(deathFrame, ART.frames("dead_" + kind) - 1), px, py, e.boss ? S / 2 : S, flip && e.face ? { flip: true } : null);
    return;
  }
  const main = customMonsterSprites[kind], sprite = customDeathSprites[kind];
  if (isSculpted(main)) {
    drawSculpted(ctx, px, py, sculptCanvas(main, 0, Math.min(deathFrame, SCULPT.DEATH - 1)), S, flip && main.faces === "right");
    return;
  }
  let frame, colors, res = (main && main.resolution) || 1;
  if (sprite && sprite.frames && sprite.frames.length) {
    frame = sprite.frames[Math.min(deathFrame, sprite.frames.length - 1)];
    colors = sprite.colors;
  } else {
    // Generic splat in the monster's main colour
    if (!main) return;
    if (!_genericDeath[kind]) {
      _genericDeath[kind] = [
        [["c", 2, 11, 12, 4], ["c", 4, 9, 8, 3]],
        [["c", 1, 12, 14, 3], ["c", 5, 10, 5, 2]],
        { alpha: .8, layers: [["c", 2, 13, 12, 2], ["c", 5, 12, 5, 1]] },
      ];
    }
    frame = _genericDeath[kind][Math.min(deathFrame, 2)];
    colors = { c: Object.values(main.colors)[0] || "#888888" };
    res = 1;
  }
  const layers = frame.layers || frame;
  _withAlpha(ctx, frame.alpha != null ? frame.alpha : 1, () => drawShadedLayers(ctx, px, py, layers, colors, res, S / res));
}

// ---------------------------------------------------------------------------
// Player
// ---------------------------------------------------------------------------
const _pk = (colorIndex, pose) => `player${(((colorIndex || 0) % 6) + 6) % 6}_${pose}`;

function drawPlayer(ctx, px, py, direction, colorIndex, animFrame, S) {
  ART.draw(ctx, _pk(colorIndex, ART.has("player0_" + direction) ? direction : "down"), animFrame, px, py, S);
}

function drawPlayerDance(ctx, px, py, colorIndex, danceFrame, S) {
  ART.draw(ctx, _pk(colorIndex, "dance"), danceFrame, px, py, S);
}

function drawPlayerFallOver(ctx, px, py, colorIndex, frame, S) {
  const alpha = frame >= 2 ? Math.max(0, 1 - (frame - 2) * 0.3) : 1;
  _withAlpha(ctx, alpha, () => ART.draw(ctx, _pk(colorIndex, "fall"), Math.min(frame, 2), px, py, S));
}

function drawPlayerAttack(ctx, px, py, direction, colorIndex, attackFrame, S) {
  ART.draw(ctx, _pk(colorIndex, "atk_" + direction), Math.min(attackFrame, 1), px, py, S);
}

function drawPlayerHoldItem(ctx, px, py, colorIndex, S) {
  ART.draw(ctx, _pk(colorIndex, "hold"), 0, px, py, S);
}

function drawSwordAttack(ctx, px, py, direction, attackFrame, S) {
  const i = Math.min(attackFrame, 1), key = "sword_" + direction;
  if (!ART.has(key)) return;
  const [, , w, h] = ART_ATLAS[key].f[i];
  const [x, y] = { down: [4, i ? 10 : 7], up: [11, (i ? -1 : 2) - h], right: [i ? 16 : 11, 3], left: [(i ? 0 : 5) - w, 3] }[direction];
  ART.draw(ctx, key, i, px + x * S, py + y * S, S);
}

// ---------------------------------------------------------------------------
// Glows — flat stepped discs instead of smooth gradients
// ---------------------------------------------------------------------------
function drawGlow(ctx, cx, cy, radius, rgb, alpha) {
  const px = SCALE, r = Math.round(radius / px), id = `glow${r}#${rgb}`;
  const c = ART.cached(id, () => {
    const cv = ART.makeCanvas(r * 2 + 1, r * 2 + 1), g = cv.getContext("2d");
    for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) {
      const q = Math.hypot(x, y) / (r + .5);
      if (q >= 1) continue;
      const step = Math.ceil((1 - q) * 4 + (((x + y) & 1) ? .22 : -.22));
      if (step <= 0) continue;
      g.fillStyle = `rgba(${rgb},${Math.min(4, step) / 4})`;
      g.fillRect(x + r, y + r, 1, 1);
    }
    return cv;
  });
  _withAlpha(ctx, Math.min(1, alpha), () => {
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(c, Math.round(cx - c.width * px / 2), Math.round(cy - c.height * px / 2), c.width * px, c.height * px);
  });
}

// ---------------------------------------------------------------------------
// Hearts, items, chests, tombstones
// ---------------------------------------------------------------------------
function drawHeart(ctx, px, py, state, S) {
  ART.draw(ctx, "heart_" + state, 0, px, py, S);
}

function drawItem(ctx, itemType, px, py, S) {
  ART.draw(ctx, "item_" + itemType, 0, px, py, S);
}

function drawGroundShadow(ctx, px, py, size, S) {
  const [, , w] = ART_ATLAS.shadow.f[size];
  ART.draw(ctx, "shadow", size, px - w * S / 2, py, S);
}

function drawGroundChest(ctx, px, py, opened, S) {
  const t = performance.now() / 1000;
  if (!opened) drawGlow(ctx, px + 8 * S, py + 7 * S, 15 * S, "255,214,92", 0.45 + 0.1 * Math.sin(t * 3));
  drawGroundShadow(ctx, px + 8 * S, py + 11 * S, 1, S);
  ART.draw(ctx, opened ? "chest_open" : "chest_closed", 0, px, py, S);
}

function drawTombstone(ctx, px, py, S) {
  drawGroundShadow(ctx, px + 9 * S, py + 11 * S, 1, S);
  ART.draw(ctx, "tombstone", 0, px, py, S);
}

function drawGroundItem(ctx, px, py, itemType, S) {
  if (!ART.has("item_" + itemType)) return;
  const t = performance.now() / 1000, bounce = Math.round(Math.sin(Date.now() / 300) * 2) * S;
  drawGlow(ctx, px + 8 * S, py + 7 * S + bounce, 13 * S, "255,214,92", 0.42 + 0.12 * Math.sin(t * 6.2));
  drawGroundShadow(ctx, px + 8 * S, py + 12 * S, 0, S);
  drawItem(ctx, itemType, px, py - S + bounce, S);
}

function drawItemPickupOverlay(ctx, px, py, itemType, progress, S) {
  if (!ART.has("item_" + itemType)) return;
  const t = performance.now() / 1000;
  const y = py - 26 * S;   // resting on the raised fists
  drawItem(ctx, itemType, px, y, S);
  for (let i = 0; i < 6; i++) {
    const angle = (i / 6) * Math.PI * 2 + t * 2, dist = 12 + 2 * Math.sin(t * 2 + i);
    ART.draw(ctx, "sparkle", Math.floor(t * 7 + i) % ART.frames("sparkle"),
      px + Math.round(5.5 + Math.cos(angle) * dist) * S, y + Math.round(5.5 + Math.sin(angle) * dist) * S, S);
  }
}

function drawHeartPickup(ctx, px, py, bounceFrame, S) {
  drawGroundShadow(ctx, px + 8 * S, py + 11 * S, 0, S);
  drawHeart(ctx, px + 2.5 * S, py + (bounceFrame % 2 === 0 ? 3 : 1) * S, "full", S);
}
