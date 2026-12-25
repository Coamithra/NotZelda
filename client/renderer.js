/* Rendering — all render* and update* functions for the game loop. */

let DANCE_FRAME_MS = 200;
let DYING_MONSTER_FRAME_MS = 150;
let ATTACK_FRAME_MS = 150;
let ATTACK_FRAMES = 2;
let ATTACK_GAP_MS = 90;  // vulnerability gap = 0.5 * sword active time (180ms)
let DYING_PLAYER_FRAME_MS = 200;

// Advance a frame-based animation: returns true if the frame advanced
function advanceFrame(obj, duration, now) {
  if (now >= obj.nextTime) {
    obj.frame++;
    obj.nextTime = now + duration;
    return true;
  }
  return false;
}

// Tile-to-screen: center of a tile
function tileCenterX(x) { return x * TS + TS / 2; }
function tileCenterY(y) { return y * TS + TS / 2; }

// Walkable set — populated from server tile data on room enter
const WALKABLE = new Set();
// Water tiles — tiles with "water": true, walkable only with Tide Medallion
const WATER_TILES = new Set();

// Water mist cache (renderer-internal, not part of G namespace)
let _mistStrength;
let _mistRoom;

// Rooms open to the sky: these follow the time of day
const OUTDOOR_ROOMS = new Set(["town_square", "clearing", "forest_path"]);
function isOutdoors() {
  const id = (G.room.currentRoom && G.room.currentRoom.room_id) || "";
  return id.startsWith("ow_") || OUTDOOR_ROOMS.has(id);
}

function _roomScene(tilemap) {
  const room = G.room.currentRoom;
  return SCENE.get(tilemap, { biome: room.biome, dungeonType: room.dungeon_type, outdoor: isOutdoors() });
}

function currentScene() {
  const room = G.room.currentRoom;
  return room && room.tilemap && ART.isReady() ? _roomScene(room.tilemap) : null;
}

function renderRoom() {
  const scene = currentScene();
  if (!scene) return;
  const ctx = G.ui.ctx, now = performance.now();
  SCENE.drawGround(ctx, scene, SCALE, now);

  // Lantern light uncovers the hidden layout beneath the water
  if (!G.room.revealTilemap) return;
  const lights = [];
  if (G.player.playerFlags.has("has_lantern")) lights.push([G.player.displayX, G.player.displayY]);
  for (const name of G.room.lanternHolders) {
    const op = name !== G.player.myName && G.room.otherPlayers[name];
    if (op) lights.push([op.displayX, op.displayY]);
  }
  if (!lights.length) return;
  ctx.save();
  ctx.beginPath();
  // Circle built from whole art pixels, so its edge matches the rest of the scene
  const r = Math.round(LANTERN_RADIUS * TILE);
  for (const [x, y] of lights) {
    const cx = Math.round(x * TILE + TILE / 2), cy = Math.round(y * TILE + TILE / 2);
    for (let dy = -r; dy < r; dy++) {
      const half = Math.round(Math.sqrt(r * r - (dy + .5) * (dy + .5)));
      ctx.rect((cx - half) * SCALE, (cy + dy) * SCALE, half * 2 * SCALE, SCALE);
    }
  }
  ctx.clip();
  SCENE.drawGround(ctx, _roomScene(G.room.revealTilemap), SCALE, now);
  ctx.restore();
}

function renderWaterMist() {
  if (!G.room.currentRoom || !G.room.currentRoom.tilemap || G.room.currentRoom.dungeon_type !== "d2") return;
  // Count water tiles: WA = 1 point, SH = 0.5 points, max 40 = full strength
  if (_mistStrength === undefined || _mistRoom !== G.room.currentRoom) {
    let score = 0;
    for (const row of G.room.currentRoom.tilemap) {
      for (const t of row) {
        if (t === "WA") score += 1;
        else if (t === "SH") score += 0.5;
      }
    }
    _mistStrength = Math.min(score / 40, 1.0);
    _mistRoom = G.room.currentRoom;
  }
  const s = _mistStrength;
  if (s <= 0) return;
  const t = performance.now() / 1000;
  const ctx = G.ui.ctx;
  ctx.save();
  // Drifting mist wisps — more wisps with more water, opacity stays constant
  const wispCount = Math.round(8 + 72 * s);
  for (let i = 0; i < wispCount; i++) {
    const speed = 0.3 + (i % 3) * 0.15;
    const baseX = ((i * 97 + t * speed * 40) % (CW + 120)) - 60;
    const baseY = (i * 67) % CH;
    const wobble = Math.sin(t * 0.8 + i * 1.7) * 20;
    const alpha = 0.04 + 0.03 * Math.sin(t * 1.2 + i * 2.3);
    const w = 100 + 40 * Math.sin(t * 0.5 + i);
    const h = 20 + 10 * Math.sin(t * 0.7 + i * 1.1);
    const cv = ART.cached("mist", () => {
      const c = ART.makeCanvas(48, 14), g = c.getContext("2d");
      for (let y = 0; y < 14; y++) for (let x = 0; x < 48; x++) {
        const q = ((x - 23.5) / 24) ** 2 + ((y - 6.5) / 7) ** 2;
        if (q < 1 && (q < .35 || ((x + y) & 1))) { g.fillStyle = q < .35 ? "rgba(205,232,240,1)" : "rgba(170,210,228,.8)"; g.fillRect(x, y, 1, 1); }
      }
      return c;
    });
    ctx.globalAlpha = alpha;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(cv, Math.round((baseX - w / 2) / SCALE) * SCALE, Math.round((baseY + wobble - h) / SCALE) * SCALE, 48 * SCALE, 14 * SCALE);
  }
  ctx.globalAlpha = 1;
  // Subtle overall blue tint
  const tintAlpha = 0.03 + 0.01 * Math.sin(t * 0.6);
  ctx.fillStyle = `rgba(100, 160, 220, ${tintAlpha})`;
  ctx.fillRect(0, 0, CW, CH);
  ctx.restore();
}

// --- Water-walk ripple effect ---
function renderWaterWalkEffect() {
  if (!G.room.currentRoom || !G.room.currentRoom.tilemap) return;
  const tm = G.room.currentRoom.tilemap;
  const ctx = G.ui.ctx;
  const t = performance.now() / 1000;

  // Collect all water-walking players in this room
  const walkers = [];
  if (G.player.playerFlags.has("has_tide_medallion")) {
    walkers.push({ x: G.player.displayX, y: G.player.displayY });
  }
  for (const [name, op] of Object.entries(G.room.otherPlayers)) {
    // Names are the dict keys, not a property on the player object.
    if (G.room.medallionHolders.has(name)) {
      walkers.push({ x: op.displayX, y: op.displayY });
    }
  }
  if (walkers.length === 0) return;

  ctx.save();
  for (const w of walkers) {
    // Check if standing on a water tile (bottom-half hitbox, foot tile)
    const footTy = Math.floor(w.y + 0.75);
    const footTx = Math.floor(w.x + 0.5);
    if (footTy < 0 || footTy >= ROWS || footTx < 0 || footTx >= COLS) continue;
    if (!WATER_TILES.has(tm[footTy][footTx])) continue;

    // Expanding ripple rings at the feet
    for (let ring = 0; ring < 2; ring++) {
      const frame = Math.floor((t * 5 + ring * 2) % 4);
      ART.draw(ctx, "ripple", frame, (w.x * 16 - 4) * SCALE, (w.y * 16 + 8) * SCALE, SCALE);
    }
  }
  ctx.restore();
}

// --- Light: torches, darkness and time of day ---
let LANTERN_RADIUS = 3.5;
let NO_LANTERN_RADIUS = 0.75;
let BRIGHT_TILE_RADIUS = 3.0;
let DAY_LENGTH_MIN = 24;      // real minutes per in-game day (shared: driven by the wall clock)
let TIME_OF_DAY = -1;         // 0..1 pins the clock (tweak panel); -1 = running

// [time, ambient rgb, low-sun slant]
const DAY_KEYS = [
  [0.00, [1.0, .82, .78], .8], [0.06, [1, 1, 1], 0], [0.60, [1, 1, 1], 0], [0.69, [1.0, .78, .70], 1],
  [0.76, [.62, .54, .78], .2], [0.80, [.42, .50, .86], 0], [0.93, [.42, .50, .86], 0], [1.00, [1.0, .82, .78], .8],
];
function daylight() {
  const t = TIME_OF_DAY >= 0 ? Math.min(TIME_OF_DAY, .9999) : (Date.now() / 60000 / DAY_LENGTH_MIN) % 1;
  let i = 0;
  while (i < DAY_KEYS.length - 2 && DAY_KEYS[i + 1][0] <= t) i++;
  const [t0, a, s0] = DAY_KEYS[i], [t1, b, s1] = DAY_KEYS[i + 1], k = (t - t0) / (t1 - t0);
  return { amb: a.map((v, n) => v + (b[n] - v) * k), slant: s0 + (s1 - s0) * k };
}

const LIGHT_RADIUS = { fire: 52, algae: 40, shell: 54, portal: 52 };  // art px
const FLICKER_AMP = 0.12;     // tiles of radius variation

function renderDarkness() {
  _renderLight();
  renderNameTags();
}

function _renderLight() {
  const scene = currentScene();
  if (!scene) return;
  const ctx = G.ui.ctx, now = performance.now(), t = now / 1000, room = G.room.currentRoom;
  const dark = G.room.dark ? (typeof G.room.dark === "number" ? G.room.dark : 0.93) : 0;
  const outdoor = isOutdoors(), lights = [];
  let amb = [1, 1, 1], slant = 0, clouds = 0, vignette = false;
  if (dark) {
    amb = [1 - dark * .985, 1 - dark * .99, 1 - dark * .93];
  } else if (outdoor) {
    ({ amb, slant } = daylight());
    clouds = room.biome === "town" ? .7 : 1;
  } else if (room.biome === "dungeon") {
    vignette = true;
    amb = room.dungeon_type === "d2" ? [.60, .72, .86] : [.60, .56, .78];
  } else {
    amb = room.biome === "cave" ? [.62, .58, .76] : [.84, .77, .76];
  }
  const level = (amb[0] + amb[1] + amb[2]) / 3;

  // Lanterns (and the faint glow everyone has without one)
  const carry = (x, y, lantern, phase) => {
    const flick = Math.sin(t * 2.3 + phase) * FLICKER_AMP + Math.sin(t * 5.7 + phase) * (FLICKER_AMP * 0.3);
    const cx = x * 16 + 8, cy = y * 16 + 8 - (lantern ? 0 : 4);   // the faint glow sits on the face, not the feet
    if (dark) lights.push({ x: cx, y: cy, r: Math.max(.1, (lantern ? LANTERN_RADIUS : NO_LANTERN_RADIUS) + flick) * 16, kind: lantern ? "lantern" : "self", hard: true });
    else if (level < .85) lights.push({ x: cx, y: cy, r: (lantern ? 3.6 : 2.8) * 16, kind: lantern ? "lantern" : "self", k: lantern ? .8 : .5 });
  };
  if (G.player.myPlayer) carry(G.player.displayX, G.player.displayY, G.player.playerFlags.has("has_lantern"), 0);
  for (const [name, op] of Object.entries(G.room.otherPlayers)) {
    const lantern = G.room.lanternHolders.has(name);
    if (lantern || !dark) carry(op.displayX, op.displayY, lantern, name.charCodeAt(0) * 0.7);
  }

  // Fixed lights. In dark rooms the server's list decides, at the original reach.
  if (dark) {
    G.room.lightSources.forEach(([col, row], i) => {
      const s = scene.lights.find(l => l.c === col && l.r === row);
      const flick = Math.sin(t * 3.1 + i * 2.0) * FLICKER_AMP + Math.sin(t * 7.3 + i * 1.3) * (FLICKER_AMP * 0.4);
      lights.push({ x: col * 16 + 8, y: row * 16 + 8, r: (BRIGHT_TILE_RADIUS + flick) * 16, kind: s ? s.kind : "fire", hard: true });
    });
  } else if (level < .97) {
    scene.lights.forEach((l, i) => {
      const flick = l.kind === "fire" ? 1 + .045 * Math.sin(t * 3.1 + i * 2) + .03 * Math.sin(t * 7.3 + i) : 1 + .05 * Math.sin(t * 1.6 + i);
      lights.push({ x: l.x, y: l.y, r: (l.big ? 66 : LIGHT_RADIUS[l.kind]) * flick, kind: l.kind });
    });
    // Danger zones light themselves, so telegraphs are as clear in a dungeon as in a field
    for (const m of G.room.monsters) {
      const a = m.action;
      if (!a) continue;
      if (a.type === "area_warmup") lights.push({ x: (a.x + (a.areaWidth || 1) / 2) * 16, y: (a.y + (a.areaHeight || 1) / 2) * 16, r: (a.range + 1.5) * 20, kind: "warn" });
      else if (a.type === "teleport_warmup" && a.damageRadius > 0 && a.targetX !== undefined) lights.push({ x: a.targetX * 16 + 8, y: a.targetY * 16 + 8, r: (a.damageRadius + 1.5) * 20, kind: "warn" });
      else if (a.type === "charge_warmup") for (const [tx, ty] of a.lane) lights.push({ x: tx * 16 + 8, y: ty * 16 + 8, r: 22, kind: "warn" });
    }
    // Loot catches the light, so it never reads as part of the floor
    for (const it of G.room.dungeonGroundItems) lights.push({ x: it.x * 16 + 8, y: it.y * 16 + 8, r: 24, kind: "loot" });
    for (const hp of G.room.heartPickups) lights.push({ x: hp.x * 16 + 8, y: hp.y * 16 + 8, r: 22, kind: "loot" });
    for (const p of G.fx.projectiles) lights.push({ x: p.displayX * 16 + 8, y: p.displayY * 16 + 8, r: 24, kind: "shot", k: .8 });
  }
  if (level < .97 || clouds || slant) SCENE.renderLight(ctx, CW, CH, { amb, clouds: clouds * Math.min(1, level), slant, vignette, lights }, now);

  // A little bloom on the flames themselves
  const glow = { fire: "255,150,60", algae: "90,255,190", shell: "120,255,225", portal: "190,110,255" };
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  scene.lights.forEach((l, i) => drawGlow(ctx, l.x * SCALE, (l.y - (l.kind === "fire" ? 4 : 0)) * SCALE, (l.big ? 17 : 13) * SCALE, glow[l.kind], .15 + .05 * Math.sin(t * 6 + i * 2)));
  ctx.restore();
}

function startDance(name) {
  G.room.dancingPlayers[name] = { frame: 0, nextTime: Date.now() };
  G.room.speechBubbles.push({
    from: name,
    text: "* dances *",
    expires: Date.now() + 3000,
  });
}

function stopDance(name) {
  delete G.room.dancingPlayers[name];
}

function updateDances() {
  const now = Date.now();
  for (const d of Object.values(G.room.dancingPlayers)) {
    advanceFrame(d, DANCE_FRAME_MS, now);
  }
}

function updateDyingMonsters() {
  const now = Date.now();
  G.room.dyingMonsters = G.room.dyingMonsters.filter(dm => {
    const isBoss = dm.is_boss != null ? dm.is_boss : ((dm.width || 1) > 1 || (dm.height || 1) > 1);
    advanceFrame(dm, isBoss ? 400 : DYING_MONSTER_FRAME_MS, now);
    // Death sprites have up to 4 frames; last frame lingers as a corpse (rendered by renderCorpses)
    if (dm.frame < monsterDeathFrames(dm.kind)) return true;
    addCorpse(dm.kind, dm.x, dm.y, dm.width, dm.height, dm.flip);
    return false;
  });
}

function updateProjectiles(dt) {
  // Frame-rate independent smoothing: identical to the old 0.4 lerp at 60Hz.
  const f = 1 - Math.pow(1 - 0.4, dt / 16.67);
  for (const p of G.fx.projectiles) {
    p.displayX += (p.x - p.displayX) * f;
    p.displayY += (p.y - p.displayY) * f;
    if (Math.abs(p.x - p.displayX) < 0.05) p.displayX = p.x;
    if (Math.abs(p.y - p.displayY) < 0.05) p.displayY = p.y;
  }
}

function updateAttackEffects() {
  const now = Date.now();
  G.fx.chargeTrails = G.fx.chargeTrails.filter(t => now - t.startTime < 400);
  G.fx.monsterAttackFlashes = G.fx.monsterAttackFlashes.filter(f => now - f.startTime < 200);
}

function renderProjectiles() {
  const ctx = G.ui.ctx, frame = Math.floor(performance.now() / 70);
  for (const p of G.fx.projectiles) {
    const px = tileCenterX(p.displayX), py = tileCenterY(p.displayY);
    drawGroundShadow(ctx, px, py + 6 * SCALE, 0, SCALE);
    const [r, g, b] = [1, 3, 5].map(i => parseInt((p.color || "#ffffff").slice(i, i + 2), 16) || 0);
    drawGlow(ctx, px, py, 11 * SCALE, `${r},${g},${b}`, .4);
    const c = ART.isReady() && ART.tinted("orb", frame % 4, p.color || "#ffffff");
    if (!c) continue;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(c, Math.round(px - c.width * SCALE / 2), Math.round(py - c.height * SCALE / 2), c.width * SCALE, c.height * SCALE);
    ctx.globalAlpha = .9;   // white-hot centre stays readable on any colour
    ctx.fillStyle = "#fff";
    ctx.fillRect(Math.round(px) - SCALE, Math.round(py) - SCALE, 2 * SCALE, 2 * SCALE);
    ctx.globalAlpha = 1;
  }
}

// Danger tiles share one bright outline, so the area reads as a single shape
function _drawDanger(tiles, key, frame, line) {
  const ctx = G.ui.ctx, inside = new Set(tiles.map(([x, y]) => x + "," + y));
  for (const [x, y] of tiles) ART.draw(ctx, key, frame, x * TS, y * TS, SCALE);
  ctx.fillStyle = line;
  for (const [x, y] of tiles) {
    if (!inside.has(`${x},${y - 1}`)) ctx.fillRect(x * TS, y * TS, TS, SCALE);
    if (!inside.has(`${x},${y + 1}`)) ctx.fillRect(x * TS, (y + 1) * TS - SCALE, TS, SCALE);
    if (!inside.has(`${x - 1},${y}`)) ctx.fillRect(x * TS, y * TS, SCALE, TS);
    if (!inside.has(`${x + 1},${y}`)) ctx.fillRect((x + 1) * TS - SCALE, y * TS, SCALE, TS);
  }
}

function _renderWarningCircle(x, y, range, aw, ah, progress, elapsed) {
  const hot = progress > 0.85, tiles = [];
  for (let dy = -range; dy <= range + ah - 1; dy++) {
    for (let dx = -range; dx <= range + aw - 1; dx++) {
      const nearX = Math.max(0, Math.min(dx, aw - 1));
      const nearY = Math.max(0, Math.min(dy, ah - 1));
      const tx = x + dx, ty = y + dy;
      if (Math.abs(dx - nearX) + Math.abs(dy - nearY) <= range && tx >= 0 && tx < COLS && ty >= 0 && ty < ROWS) tiles.push([tx, ty]);
    }
  }
  G.ui.ctx.globalAlpha = 0.8 + 0.2 * Math.sin(elapsed / 80);
  _drawDanger(tiles, hot ? "warn_hot" : "warn", Math.floor(elapsed / 80) % 4, hot ? "#ffffff" : "#ffe07a");
  G.ui.ctx.globalAlpha = 1;
}

function renderAreaWarnings() {
  const now = performance.now();
  for (const m of G.room.monsters) {
    if (!m.action) continue;
    const a = m.action;
    if (a.type === "area_warmup") {
      const elapsed = now - a.startTime;
      const progress = a.effectiveDuration > 0 ? Math.min(elapsed / a.effectiveDuration, 1.0) : 1.0;
      _renderWarningCircle(a.x, a.y, a.range, a.areaWidth, a.areaHeight, progress, elapsed);
    } else if (a.type === "teleport_warmup" && a.damageRadius > 0 && a.targetX !== undefined) {
      const elapsed = now - a.startTime;
      const progress = a.effectiveDuration > 0 ? Math.min(elapsed / a.effectiveDuration, 1.0) : 1.0;
      _renderWarningCircle(a.targetX, a.targetY, a.damageRadius, 1, 1, progress, elapsed);
    }
  }
}

function renderChargePreps() {
  const now = performance.now();
  for (const m of G.room.monsters) {
    if (!m.action || m.action.type !== "charge_warmup") continue;
    const a = m.action;
    const age = now - a.startTime;
    G.ui.ctx.globalAlpha = 0.75 + 0.25 * Math.sin(age / 80);
    if (a.lane.length) {
      const [ex, ey] = a.lane[a.lane.length - 1], dx = ex - m.displayX, dy = ey - m.displayY;
      const dir = Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? 0 : 2) : dy >= 0 ? 1 : 3;
      _drawDanger(a.lane, "lane", dir * 4 + Math.floor(age / 80) % 4, "#ffc0a0");
    }
    G.ui.ctx.globalAlpha = 1;
  }
}

function renderChargeTrails() {
  const now = Date.now();
  for (const t of G.fx.chargeTrails) {
    const age = now - t.startTime;
    for (const [tx, ty] of t.path) ART.draw(G.ui.ctx, "trail", Math.min(3, Math.floor(age / 100)), tx * TS, ty * TS, SCALE);
  }
}

function renderMonsterAttackFlashes() {
  const now = Date.now();
  for (const f of G.fx.monsterAttackFlashes) {
    const age = now - f.startTime;
    const frame = Math.min(3, Math.floor(age / 50));
    const hit = (x, y) => ART.draw(G.ui.ctx, "impact", frame, x * TS - 4 * SCALE, y * TS - 4 * SCALE, SCALE);
    if (f.range != null) {
      // Area attack flash — render the same footprint-aware diamond as the warning
      const aw = f.width || 1, ah = f.height || 1;
      for (let dy = -f.range; dy <= f.range + ah - 1; dy++) {
        for (let dx = -f.range; dx <= f.range + aw - 1; dx++) {
          const nearX = Math.max(0, Math.min(dx, aw - 1));
          const nearY = Math.max(0, Math.min(dy, ah - 1));
          if (Math.abs(dx - nearX) + Math.abs(dy - nearY) <= f.range) {
            const tx = f.x + dx, ty = f.y + dy;
            if (tx >= 0 && tx < COLS && ty >= 0 && ty < ROWS) {
              hit(tx, ty);
            }
          }
        }
      }
    } else {
      hit(f.x, f.y);
    }
  }
}

function updateDyingOtherPlayers() {
  const now = Date.now();
  for (const [name, dp] of Object.entries(G.room.dyingOtherPlayers)) {
    advanceFrame(dp, DYING_PLAYER_FRAME_MS, now);
    if (dp.frame > 5) {
      // If a tombstone exists for this player, keep the dying entry
      // (stops advancing but stays so tombstone can take over rendering)
      if (!G.room.tombstones[name]) {
        delete G.room.dyingOtherPlayers[name];
      }
    }
  }
}

function renderHeartPickups() {
  for (const h of G.room.heartPickups) {
    const bounceFrame = Math.floor(Date.now() / 400) % 2;
    drawHeartPickup(G.ui.ctx, h.x * TS, h.y * TS, bounceFrame, SCALE);
  }
}

let ITEM_PICKUP_DURATION = 2500;

function renderDungeonGroundItems() {
  for (const item of G.room.dungeonGroundItems) {
    if (item.item_type === "lantern" || item.item_type === "tide_medallion") {
      // Treasure items live inside a chest — draw closed chest
      drawGroundChest(G.ui.ctx, item.x * TS, item.y * TS, false, SCALE);
    } else {
      drawGroundItem(G.ui.ctx, item.x * TS, item.y * TS, item.item_type, SCALE);
    }
  }
  // Opened chests persist visually after pickup (client-local state)
  for (const ch of G.room.openedChests) {
    drawGroundChest(G.ui.ctx, ch.x * TS, ch.y * TS, true, SCALE);
  }
  // Ghost items: collected by this player, but others still need them
  for (const item of G.room.ghostItems) {
    G.ui.ctx.save();
    G.ui.ctx.globalAlpha = 0.35;
    G.ui.ctx.filter = "grayscale(1)";
    drawGroundItem(G.ui.ctx, item.x * TS, item.y * TS, item.item_type, SCALE);
    G.ui.ctx.filter = "none";
    G.ui.ctx.globalAlpha = 1;
    G.ui.ctx.restore();
  }
}

function updateItemPickups() {
  const now = Date.now();
  if (G.player.itemPickupActive && now - G.player.itemPickupActive.startTime >= ITEM_PICKUP_DURATION) {
    G.player.itemPickupActive = null;
  }
  for (const [name, eff] of Object.entries(G.player.itemPickupEffects)) {
    if (now - eff.startTime >= ITEM_PICKUP_DURATION) {
      delete G.player.itemPickupEffects[name];
    }
  }
}

function renderItemPickups() {
  const now = Date.now();
  if (G.player.itemPickupActive) {
    const pu = G.player.itemPickupActive;
    const progress = Math.min((now - pu.startTime) / ITEM_PICKUP_DURATION, 1.0);
    drawItemPickupOverlay(G.ui.ctx, pu.x * TS, pu.y * TS, pu.item_type, progress, SCALE);
  }
  for (const [name, eff] of Object.entries(G.player.itemPickupEffects)) {
    const progress = Math.min((now - eff.startTime) / ITEM_PICKUP_DURATION, 1.0);
    drawItemPickupOverlay(G.ui.ctx, eff.x * TS, eff.y * TS, eff.item_type, progress, SCALE);
  }
}

function _drawDiedText(ctx) {
  ctx.font = `54px ${UI_FONT}`;
  const txt = "You died!";
  ART.outlined(ctx, txt, CW / 2 - ctx.measureText(txt).width / 2, CH / 2, "#f2505a", "#4a1230", 9);
}

function renderDeathAnimation() {
  if (!G.player.dyingPlayerSelf) return;
  const elapsed = Date.now() - G.player.dyingPlayerSelf.startTime;
  const duration = 5000;

  // After death animation: hold black + "You died!" until server sends
  // waiting_for_revival (tombstone path) or room_enter (auto-respawn path).
  // No gap — client stays dark regardless of network timing.
  if (elapsed >= duration) {
    if (G.player.waitingForRevival) {
      renderRevivalWaiting();
    } else {
      G.ui.ctx.fillStyle = "rgba(0,0,0,1)";
      G.ui.ctx.fillRect(0, 0, CW, CH);
      _drawDiedText(G.ui.ctx);
    }
    return;
  }

  const px = G.player.dyingPlayerSelf.x * TS;
  const py = G.player.dyingPlayerSelf.y * TS;

  if (elapsed < 2000) {
    // Spin phase — 2s with ease-in darkening so you can watch the spin
    const dirs = ["down", "left", "up", "right"];
    const spinDir = dirs[Math.floor(elapsed / 80) % 4];
    const t = elapsed / 2000;
    const easeIn = t * t;  // quadratic ease-in
    const playerAlpha = Math.max(0, 1 - easeIn);
    G.ui.ctx.globalAlpha = playerAlpha;
    drawPlayer(G.ui.ctx, px, py, spinDir, G.player.myColorIndex, 0, SCALE);
    G.ui.ctx.globalAlpha = 1;
    G.ui.ctx.fillStyle = `rgba(0,0,0,${easeIn * 0.7})`;
    G.ui.ctx.fillRect(0, 0, CW, CH);
  } else if (elapsed < 2500) {
    // Transition to full black
    const blackAlpha = 0.7 + 0.3 * ((elapsed - 2000) / 500);
    G.ui.ctx.fillStyle = `rgba(0,0,0,${blackAlpha})`;
    G.ui.ctx.fillRect(0, 0, CW, CH);
  } else {
    G.ui.ctx.fillStyle = "rgba(0,0,0,1)";
    G.ui.ctx.fillRect(0, 0, CW, CH);
  }

  if (elapsed > 1600) {
    const textAlpha = Math.min(1, (elapsed - 1600) / 500);
    G.ui.ctx.globalAlpha = textAlpha;
    _drawDiedText(G.ui.ctx);
    G.ui.ctx.globalAlpha = 1;
  }
}

// Respawn button dimensions (canvas coordinates) — shared between render and input
const RESPAWN_BTN = {
  w: 160, h: 42,
  get x() { return CW / 2 - this.w / 2; },
  get y() { return CH / 2 + 80; },
};

function renderRevivalWaiting() {
  const ctx = G.ui.ctx;
  const now = Date.now();

  const waitStart = G.player._revivalWaitStart || (G.player._revivalWaitStart = now);
  const elapsed = now - waitStart;

  // Smoothstep: overlay fades from 1.0 (fully black, matching death screen)
  // down to 0.20 over 5 seconds so the dead player can watch the action
  const FADE_DURATION = 5000;
  const t = Math.min(elapsed / FADE_DURATION, 1.0);
  const smooth = t * t * (3 - 2 * t);
  const overlayAlpha = 1.0 - (1.0 - 0.20) * smooth;
  ctx.fillStyle = `rgba(0, 0, 0, ${overlayAlpha})`;
  ctx.fillRect(0, 0, CW, CH);

  // "You died!" fades out over first 1.5s, "Waiting for revival..." fades in
  const TEXT_CROSSFADE = 1500;
  const crossfade = Math.min(elapsed / TEXT_CROSSFADE, 1.0);

  if (crossfade < 1.0) {
    // "You died!" text fading out
    ctx.globalAlpha = 1.0 - crossfade;
    _drawDiedText(ctx);
    ctx.globalAlpha = 1;
  }

  // "Waiting for revival..." fades in, then pulses
  const waitAlpha = crossfade < 1.0
    ? crossfade
    : 0.75 + 0.25 * Math.sin(now / 600);
  ctx.globalAlpha = waitAlpha;
  ctx.font = `30px ${UI_FONT}`;
  const waitTxt = "Waiting for revival...";
  ART.outlined(ctx, waitTxt, CW / 2 - ctx.measureText(waitTxt).width / 2, CH / 2 - 10, "#ffe9b0", "#1c1230", 6);
  ctx.globalAlpha = 1;

  // Revival progress bar (when someone is channeling)
  if (G.player.revivalProgress) {
    const rp = G.player.revivalProgress;
    const progress = Math.min((now - rp.startTime) / rp.duration, 1.0);

    const barW = 200, barH = 16;
    const barX = CW / 2 - barW / 2;
    const barY = CH / 2 + 20;

    ctx.fillStyle = "#1c1230";
    ctx.fillRect(barX - 3, barY - 3, barW + 6, barH + 6);
    ctx.fillStyle = "#4a3a68";
    ctx.fillRect(barX, barY, barW, barH);
    const fillW = Math.round(barW * progress / SCALE) * SCALE;
    ctx.fillStyle = "#e6a83a";
    ctx.fillRect(barX, barY, fillW, barH);
    ctx.fillStyle = "#ffe38a";
    ctx.fillRect(barX, barY, fillW, 6);

    ctx.font = `22px ${UI_FONT}`;
    const revTxt = `Being revived by ${rp.reviverName}...`;
    ART.outlined(ctx, revTxt, CW / 2 - ctx.measureText(revTxt).width / 2, barY + barH + 24, "#ffffff", "#1c1230", 5);
  }

  // "Watching: PlayerName" label when spectating another room
  if (G.player.spectateData) {
    ctx.font = `20px ${UI_FONT}`;
    const watchTxt = `Watching: ${G.player.spectateData.target_name}`;
    ART.outlined(ctx, watchTxt, CW / 2 - ctx.measureText(watchTxt).width / 2, CH / 2 - 44, "#e4dcf0", "#1c1230", 5);
  }

  // Respawn button — fade in with the waiting text
  const btnAlpha = Math.min(crossfade, 1.0);
  ctx.globalAlpha = btnAlpha;
  const btn = RESPAWN_BTN;
  const hover = G.player._respawnBtnHover;
  ART.nine(ctx, "panel", btn.x, btn.y, btn.w, btn.h, 5, 2);
  ctx.font = `26px ${UI_FONT}`;
  ctx.fillStyle = hover ? "#fff3c4" : "#e6b04a";
  const btnTxt = "Respawn";
  ctx.fillText(btnTxt, CW / 2 - ctx.measureText(btnTxt).width / 2, btn.y + 28);
  ctx.globalAlpha = 1;
}

let SPIRIT_JAR_ANIM_DURATION = 2500; // ms — spirit jar revival overlay

function renderSpiritJarRevive() {
  const sj = G.player.spiritJarRevive;
  if (!sj) return;
  const ctx = G.ui.ctx;
  const elapsed = Date.now() - sj.startTime;
  const t = Math.min(elapsed / SPIRIT_JAR_ANIM_DURATION, 1.0);

  if (t >= 1.0) {
    G.player.spiritJarRevive = null;
    return;
  }

  // Phase 1 (0-40%): black screen, jar fades in rising from center
  // Phase 2 (40-70%): jar visible, glow pulses, text appears
  // Phase 3 (70-100%): everything fades out, revealing the room

  // Overlay opacity: fully black → transparent
  let overlayAlpha;
  if (t < 0.4) {
    overlayAlpha = 1.0;
  } else {
    overlayAlpha = 1.0 - ((t - 0.4) / 0.6);
  }
  ctx.fillStyle = `rgba(0, 0, 0, ${overlayAlpha})`;
  ctx.fillRect(0, 0, CW, CH);

  // Jar sprite — fades in and rises
  const jarAlpha = t < 0.1 ? t / 0.1 : (t > 0.7 ? 1.0 - (t - 0.7) / 0.3 : 1.0);
  const riseY = (1.0 - t) * 20 * SCALE;
  const jarY = CH / 2 - 5 * SCALE + riseY;

  // Ghostly glow behind jar
  if (jarAlpha > 0) {
    const glowT = elapsed / 1000;
    const glowR = (46 + 8 * Math.sin(glowT * 4)) * SCALE;
    drawGlow(ctx, CW / 2, jarY + 8 * SCALE, Math.round(glowR / SCALE / 4) * 4 * SCALE, "102,255,170", jarAlpha * 0.45);
    ctx.globalAlpha = jarAlpha;
    ART.draw(ctx, "jar_big", Math.floor(glowT * 5) % 4, CW / 2 - 20 * SCALE, jarY - 16 * SCALE, SCALE);
    ctx.globalAlpha = 1;
  }

  // Ghostly particles rising from jar
  if (t > 0.15 && t < 0.85) {
    const partAlpha = jarAlpha * 0.7;
    ctx.globalAlpha = partAlpha;
    const partCount = 6;
    for (let i = 0; i < partCount; i++) {
      const seed = i * 137.5;
      const px = CW / 2 + Math.sin(seed + elapsed / 300) * 15 * SCALE;
      const py = jarY - (elapsed / 8 + seed * 2) % (40 * SCALE);
      const size = (1 + (i % 2)) * SCALE;
      ctx.fillStyle = i % 2 === 0 ? "#aaffcc" : "#66ffaa";
      ctx.fillRect(px, py, size, size);
    }
    ctx.globalAlpha = 1;
  }

  // Text: "Spirit Jar!" — fades in at 25%, out at 75%
  const textAlpha = t < 0.25 ? 0 : (t < 0.4 ? (t - 0.25) / 0.15 : (t > 0.75 ? 1.0 - (t - 0.75) / 0.25 : 1.0));
  if (textAlpha > 0) {
    ctx.globalAlpha = textAlpha;
    ctx.font = `42px ${UI_FONT}`;
    const txt = "Spirit Jar!";
    ART.outlined(ctx, txt, CW / 2 - ctx.measureText(txt).width / 2, CH / 2 + 50 * SCALE, "#b8ffd8", "#12443c", 7);
    ctx.globalAlpha = 1;
  }
}

function renderTombstones() {
  const ctx = G.ui.ctx;
  const now = Date.now();
  for (const [name, ts] of Object.entries(G.room.tombstones)) {
    const px = ts.x * TS;
    const py = ts.y * TS;

    // Draw tombstone sprite
    drawTombstone(ctx, px, py, SCALE);

    // Player name label below
    ctx.font = `18px ${UI_FONT}`;
    ART.outlined(ctx, name, px + TS / 2 - ctx.measureText(name).width / 2, py + TS + 14, "#cfc6dc", "#1c1230", 4);

    // Revival progress ring (for the reviver looking at it)
    if (G.room.activeRevival && G.room.activeRevival.targetName === name) {
      const ar = G.room.activeRevival;
      const progress = Math.min((now - ar.startTime) / ar.duration, 1.0);
      const cx = px + TS / 2;
      const cy = py + TS / 2;
      const radius = TS * 0.75;

      // Ring of pixel pips, lit clockwise from the top
      const PIPS = 20;
      for (let i = 0; i < PIPS; i++) {
        const a = -Math.PI / 2 + i / PIPS * Math.PI * 2;
        const x = Math.round((cx + Math.cos(a) * radius) / SCALE) * SCALE, y = Math.round((cy + Math.sin(a) * radius) / SCALE) * SCALE;
        ctx.fillStyle = "#1c1230";
        ctx.fillRect(x - 6, y - 6, 12, 12);
        ctx.fillStyle = i < progress * PIPS ? "#ffd76a" : "#5a4a6e";
        ctx.fillRect(x - 3, y - 3, 6, 6);
      }
    }
  }
}

function renderReviverGlow() {
  if (!G.room.activeRevival || !G.player.myPlayer) return;
  const ctx = G.ui.ctx;
  const now = performance.now() / 1000;
  const pulse = 0.3 + 0.15 * Math.sin(now * 4);
  const cx = G.player.displayX * TS + TS / 2;
  const cy = G.player.displayY * TS + TS / 2;
  drawGlow(ctx, cx, cy, TS * 0.95, "255,206,84", pulse);
}

function startAttack(name, direction) {
  stopDance(name);
  G.room.attackingPlayers[name] = { direction, frame: 0, nextTime: Date.now() + ATTACK_FRAME_MS };
}

function updateAttacks() {
  const now = Date.now();
  for (const [name, a] of Object.entries(G.room.attackingPlayers)) {
    if (advanceFrame(a, ATTACK_FRAME_MS, now) && a.frame >= ATTACK_FRAMES) {
      delete G.room.attackingPlayers[name];
    }
  }
}

function renderPlayers() {
  if (!G.player.myPlayer) return;

  const all = [];
  if (!G.player.dyingPlayerSelf) {
    let skipSelf = false;
    if (Date.now() < G.player.invincibleUntil) {
      skipSelf = Math.floor(Date.now() / 100) % 2 === 1;
    }
    if (!skipSelf) {
      all.push({
        name: G.player.myName,
        x: G.player.displayX,
        y: G.player.displayY,
        direction: G.player.myPlayer.direction,
        color_index: G.player.myPlayer.color_index,
        hurtFlash: Date.now() < G.player.hurtFlash,
      });
    }
  }
  for (const [name, p] of Object.entries(G.room.otherPlayers)) {
    all.push({
      name: name,
      x: p.displayX,
      y: p.displayY,
      direction: p.direction,
      color_index: p.color_index,
      hurtFlash: p.hurtFlash && Date.now() < p.hurtFlash,
    });
  }

  for (const g of G.room.guards) {
    all.push({ name: g.name, x: g.x, y: g.y, isGuard: true, sprite: g.sprite || "guard" });
  }

  for (const m of G.room.monsters) {
    // Derive teleportAlpha and chargePrep from unified action for rendering
    const isTpWarmup = m.action && m.action.type === "teleport_warmup";
    const tpAlpha = isTpWarmup
      ? Math.max(0, 1 - Math.min((performance.now() - m.action.startTime) / m.action.effectiveDuration, 1.0))
      : undefined;
    const cpPrep = (m.action && m.action.type === "charge_warmup") ? m.action.startTime : null;
    // Side-view monsters face the way they last moved
    if (m._lastX !== undefined && Math.abs(m.displayX - m._lastX) > 0.002) m._facesLeft = m.displayX < m._lastX;
    m._lastX = m.displayX;
    all.push({
      x: m.displayX, y: m.displayY, isMonster: true, kind: m.kind, hitFlash: m.hitFlash,
      teleportAlpha: tpAlpha, chargePrep: cpPrep, width: m.width || 1, height: m.height || 1,
      walkHop: m.walkHop, walkT: m.walkT, spawnTime: m.spawnTime, flip: m._facesLeft, phase: (m.id ? SCENE.hash(String(m.id).length, String(m.id).charCodeAt(String(m.id).length - 1), 1) : 0) * 8,
    });
  }
  for (const dm of G.room.dyingMonsters) {
    all.push({ x: dm.x, y: dm.y, isDyingMonster: true, kind: dm.kind, frame: dm.frame, width: dm.width || 1, height: dm.height || 1, flip: dm.flip, onFloor: true });
  }
  for (const [name, dp] of Object.entries(G.room.dyingOtherPlayers)) {
    all.push({ name, x: dp.x, y: dp.y, isDyingPlayer: true, color_index: dp.color_index, frame: dp.frame, onFloor: true });
  }

  // Interleave with the scenery so people walk behind trees and in front of walls
  const ctx = G.ui.ctx, now = performance.now(), scene = currentScene();
  const layers = scene ? SCENE.layers(scene) : [];
  for (const p of all) p.base = (p.y + (p.height || 1)) * TILE - (p.onFloor ? 6 : 1);
  all.sort((a, b) => a.base - b.base);
  let li = 0;
  for (const p of all) {
    while (li < layers.length && layers[li].base <= p.base) SCENE.drawLayer(ctx, layers[li++], SCALE, now);
    _drawActor(ctx, p, now);
  }
  while (li < layers.length) SCENE.drawLayer(ctx, layers[li++], SCALE, now);

  // Anyone hidden behind a tall object shows through it, so nothing can ambush you unseen
  if (scene) {
    for (const p of all) {
      if (p.onFloor || !_isBehindTall(scene.tm, p)) continue;
      ctx.globalAlpha = 0.45;
      _drawActor(ctx, p, now, true);
      ctx.globalAlpha = 1;
    }
  }
  // Name tags stay legible at dusk and by torchlight, but darkness hides them (see renderDarkness)
  // A raised item or an upward swing would be hidden behind the tag
  G.ui.nameTags = all.filter(p => p.name && !p.isDyingPlayer && !_isHoldingItem(p.name) && !(G.room.attackingPlayers[p.name] && G.room.attackingPlayers[p.name].direction === "up"));
  if (G.room.dark) renderNameTags();
}

function _isHoldingItem(name) {
  return (name === G.player.myName && G.player.itemPickupActive) || G.player.itemPickupEffects[name];
}

function renderNameTags() {
  for (const p of G.ui.nameTags || []) _drawNameTag(G.ui.ctx, p);
  G.ui.nameTags = [];
}

function _isBehindTall(tm, p) {
  const row = Math.floor(p.y + (p.height || 1) - 0.01) + 1;
  if (row >= ROWS) return false;
  for (let c = Math.floor(p.x + 0.1); c <= Math.floor(p.x + (p.width || 1) - 0.1); c++) {
    if (tm[row] && SCENE.TALL.has(tm[row][c])) return true;
  }
  return false;
}

function _inWater(p) {
  // Lantern carriers walk on the layout their light uncovers
  const lit = G.room.revealTilemap && (p.name === G.player.myName ? G.player.playerFlags.has("has_lantern") : G.room.lanternHolders.has(p.name));
  const tm = lit ? G.room.revealTilemap : G.room.currentRoom.tilemap, r = Math.floor(p.y + (p.height || 1) - 0.25), c = Math.floor(p.x + (p.width || 1) / 2);
  const t = tm[r] && tm[r][c];
  return t === "SH" || t === "WA";
}

function _drawActor(ctx, p, now, ghost) {
  const px = p.x * TS, py = p.y * TS, mw = p.width || 1, mh = p.height || 1;
  if (p.isDyingMonster) {
    drawMonsterDeath(ctx, px, py, p.kind, p.frame, SCALE * Math.max(mw, mh), p.flip);
    return;
  }
  if (p.isDyingPlayer) {
    drawPlayerFallOver(ctx, px, py, p.color_index, p.frame, SCALE);
    return;
  }

  const art = p.isMonster && ART_ATLAS["mon_" + p.kind];
  const floats = (art && art.fly) || (p.isGuard && (p.sprite === "ghost" || p.sprite === "ghost_knight"));
  const wading = !floats && !(p.isGuard && p.sprite === "amara") && _inWater(p);
  const footX = px + mw * TS / 2, footY = py + mh * TS;
  const baseAlpha = ctx.globalAlpha;
  const vanish = p.teleportAlpha !== undefined ? Math.max(0, p.teleportAlpha) : 1;
  ctx.globalAlpha = baseAlpha * vanish;

  if (!ghost && !(p.isGuard && p.sprite === "amara")) {
    if (wading && mw > 1) ART.draw(ctx, "ripple_big", Math.floor(now / 260) % 2, footX - 30 * SCALE, footY - 13 * SCALE, SCALE);
    else if (wading) ART.draw(ctx, "ripple", Math.floor(now / 260) % 2, footX - 12 * SCALE, footY - 9 * SCALE, SCALE);
    else drawGroundShadow(ctx, footX, footY - (mw > 1 ? 8 : 5) * SCALE, mw > 1 ? 3 : 1, SCALE);
  }
  if (wading) {   // water hides the feet
    ctx.save();
    ctx.beginPath();
    ctx.rect(px - TS, py - TS * 2, mw * TS + 2 * TS, footY - 4 * SCALE - (py - TS * 2));
    ctx.clip();
  }

  if (p.isMonster) {
    const shakeX = p.chargePrep ? Math.round(Math.sin(Date.now() / 30) * 2) * SCALE : 0;
    const popScale = getSpawnPopScale(p.spawnTime);
    if (popScale !== 1) {
      ctx.save();
      ctx.translate(footX, footY);
      ctx.scale(popScale, popScale);
      ctx.translate(-footX, -footY);
    }
    const hopFrame = p.walkHop !== undefined ? p.walkHop : G.room.monsterHopFrame;
    const hop = art && art.loop && p.walkT !== undefined ? Math.round(Math.sin(p.walkT * Math.PI) * 4) * SCALE : 0;
    drawMonsterSprite(ctx, px + shakeX, py - hop, p.kind, hopFrame, SCALE * Math.max(mw, mh),
      { flip: p.flip, phase: p.phase, walkT: p.walkT, flash: p.hitFlash && Date.now() < p.hitFlash });
    if (popScale !== 1) ctx.restore();
  } else if (p.isGuard) {
    drawNPC(ctx, px, py, p.sprite, SCALE);
  } else {
    const draw = c => _drawPlayerPose(c, p, px, py);
    draw(ctx);
    if (p.hurtFlash) _tintPass(ctx, px, py, "#ff3040", 0.55, draw);
  }

  if (wading) ctx.restore();
  ctx.globalAlpha = baseAlpha;
}

function _drawPlayerPose(ctx, p, px, py) {
  const atk = G.room.attackingPlayers[p.name], dance = G.room.dancingPlayers[p.name];
  if (_isHoldingItem(p.name)) {
    drawGlow(ctx, px + 8 * SCALE, py - 18 * SCALE, 17 * SCALE, "255,214,92", 0.65);   // light from the raised item, behind the player
    drawPlayerHoldItem(ctx, px, py, p.color_index, SCALE);
  } else if (atk) {
    drawPlayerAttack(ctx, px, py, atk.direction, p.color_index, atk.frame, SCALE);
    drawSwordAttack(ctx, px, py, atk.direction, atk.frame, SCALE);
  } else if (dance) {
    drawPlayerDance(ctx, px, py, p.color_index, dance.frame, SCALE);
  } else {
    const moving = (p.name === G.player.myName) ? G.player.isMoving : (G.room.otherPlayers[p.name]?.moving || false);
    drawPlayer(ctx, px, py, p.direction, p.color_index, moving ? G.player.animFrame : 0, SCALE);
  }
}

// Recolour whatever `draw` paints around a tile, keeping its silhouette
let _tintCanvas = null;
function _tintPass(ctx, px, py, color, alpha, draw) {
  const size = TS * 3;
  if (!_tintCanvas) _tintCanvas = ART.makeCanvas(size, size);
  const g = _tintCanvas.getContext("2d");
  g.globalCompositeOperation = "source-over";
  g.clearRect(0, 0, size, size);
  g.save();
  g.translate(TS - Math.round(px), TS - Math.round(py));
  draw(g);
  g.restore();
  g.globalCompositeOperation = "source-in";
  g.fillStyle = color;
  g.fillRect(0, 0, size, size);
  const prev = ctx.globalAlpha;
  ctx.globalAlpha = prev * alpha;
  ctx.drawImage(_tintCanvas, Math.round(px) - TS, Math.round(py) - TS);
  ctx.globalAlpha = prev;
}

const TALL_HATS = { witch: 5, guard: 2, farmer: 2, merchant: 2, fisher: 2 };
function _drawNameTag(ctx, p) {
  const mob = G.ui.isMobile;
  ctx.font = `${mob ? 24 : 18}px ${UI_FONT}`;
  const y = (p.isGuard && p.sprite === "amara") ? 0 : -9 - ((p.isGuard && TALL_HATS[p.sprite]) || 0);
  const labelX = Math.round(p.x * TS + TS / 2 - ctx.measureText(p.name).width / 2);
  ART.outlined(ctx, p.name, labelX, Math.round(p.y * TS + y * SCALE), p.isGuard ? "#ffe9a8" : "#ffffff", "#1c1230", mob ? 5 : 4);
}

// Where speech and thought bubbles point: just above the name tag (screen px)
function _headTop(y, sprite) {
  return y * TS - (9 + (TALL_HATS[sprite] || 0)) * SCALE - (G.ui.isMobile ? 20 : 15);
}

function renderSpeechBubbles() {
  const now = Date.now();
  G.room.speechBubbles = G.room.speechBubbles.filter(b => now < b.expires);

  for (const bubble of G.room.speechBubbles) {
    let px, py;
    if (bubble.from === G.player.myName) {
      px = tileCenterX(G.player.displayX);
      py = _headTop(G.player.displayY);
    } else if (G.room.otherPlayers[bubble.from]) {
      const p = G.room.otherPlayers[bubble.from];
      px = tileCenterX(p.displayX);
      py = _headTop(p.displayY);
    } else {
      const guard = G.room.guards.find(g => g.name === bubble.from);
      if (guard) {
        px = tileCenterX(guard.x);
        py = _headTop(guard.y, guard.sprite || "guard");
      } else {
        continue;
      }
    }

    const timeLeft = bubble.expires - now;
    const alpha = timeLeft < 500 ? timeLeft / 500 : 1;
    G.ui.ctx.globalAlpha = alpha;

    const mob = G.ui.isMobile;
    G.ui.ctx.font = `${mob ? 26 : 20}px ${UI_FONT}`;
    const maxWidth = mob ? 300 : 230;
    const maxLines = 3;
    const words = bubble.text.split(" ");
    const lines = [];
    let line = "";
    for (const word of words) {
      const test = line ? line + " " + word : word;
      if (G.ui.ctx.measureText(test).width > maxWidth) {
        if (line) lines.push(line);
        line = word;
      } else {
        line = test;
      }
    }
    if (line) lines.push(line);
    if (lines.length > maxLines) {
      lines.length = maxLines;
      const last = lines[maxLines - 1];
      if (G.ui.ctx.measureText(last + "...").width > maxWidth) {
        // Trim words until "..." fits
        const words2 = last.split(" ");
        while (words2.length > 1 && G.ui.ctx.measureText(words2.join(" ") + "...").width > maxWidth) words2.pop();
        lines[maxLines - 1] = words2.join(" ") + "...";
      } else {
        lines[maxLines - 1] = last + "...";
      }
    }

    const lineHeight = mob ? 23 : 18;
    const pad = mob ? 14 : 12;
    const bw = Math.min(maxWidth, Math.max(...lines.map(l => G.ui.ctx.measureText(l).width))) + pad * 2;
    const bh = lines.length * lineHeight + pad + 8;
    const { x: bx, y: by } = _drawBubble(px, py, bw, bh);

    G.ui.ctx.fillStyle = "#2b1a33";
    const textBaseline = mob ? 18 : 14;
    for (let i = 0; i < lines.length; i++) {
      G.ui.ctx.fillText(lines[i], bx + pad, by + pad / 2 + textBaseline + i * lineHeight);
    }

    G.ui.ctx.globalAlpha = 1;
  }
}

// Pixel speech bubble whose tail points at (px, py). Kept inside the canvas.
function _drawBubble(px, py, bw, bh, S = SCALE) {
  const ctx = G.ui.ctx;
  bw = Math.round(bw); bh = Math.round(bh);
  const x = Math.round(Math.max(4, Math.min(CW - bw - 4, px - bw / 2)));
  const y = Math.round(Math.max(4, py - bh - 4 * S));
  ART.nine(ctx, "bubble", x, y, bw, bh, 3, S);
  ART.draw(ctx, "bubble_tail", 0, Math.max(x + 3 * S, Math.min(x + bw - 10 * S, px - 3.5 * S)), y + bh - 3 * S, S);   // the tail opens out of the lower border
  return { x, y };
}

function renderNpcListening() {
  if (G.player.waitingForRevival || G.player.itemPickupActive) return;
  const now = Date.now();
  const bob = Math.sin(now / 750) * 2;
  const alpha = 0.65 + 0.15 * Math.sin(now / 900);

  for (const guard of G.room.guards) {
    const dx = Math.abs(G.player.displayX - guard.x);
    const dy = Math.abs(G.player.displayY - guard.y);
    if (dx + dy > 2.25) continue;

    if (G.room.speechBubbles.some(b => b.from === guard.name)) continue;
    if (G.room.npcThinking[guard.name]) continue;

    const mob = G.ui.isMobile, S = mob ? 3 : 2, ctx = G.ui.ctx;
    ctx.globalAlpha = Math.min(1, alpha + 0.2);
    const { x, y } = _drawBubble(tileCenterX(guard.x), _headTop(guard.y, guard.sprite || "guard") + Math.round(bob), 15 * S, 11 * S, S);
    ctx.fillStyle = "#7a6a8a";
    for (let d = 0; d < 3; d++) ctx.fillRect(x + (3 + d * 3.5) * S, y + 4 * S, 2 * S, 2 * S);
    ctx.globalAlpha = 1;
  }
}

function renderNpcThinking() {
  const now = Date.now();
  for (const [name, startTime] of Object.entries(G.room.npcThinking)) {
    // Timeout after 60s in case server never clears it
    if (now - startTime > 60000) { delete G.room.npcThinking[name]; continue; }
    // Don't show thinking bubble if there's already a speech bubble from this NPC
    if (G.room.speechBubbles.some(b => b.from === name)) continue;

    const guard = G.room.guards.find(g => g.name === name);
    if (!guard) continue;

    // Dots hop one after the other
    const S = SCALE, ctx = G.ui.ctx, step = Math.floor((now - startTime) / 180) % 6;
    const { x, y } = _drawBubble(tileCenterX(guard.x), _headTop(guard.y, guard.sprite || "guard"), 18 * S, 13 * S, S);
    ctx.fillStyle = "#5a4a6e";
    for (let d = 0; d < 3; d++) ctx.fillRect(x + (4 + d * 4) * S, y + (step === d ? 4 : 6) * S, 2 * S, 2 * S);
  }
}

// "zzz" over players who haven't touched the controls for a while, ourselves included
function renderAfkBubbles() {
  const S = SCALE, ctx = G.ui.ctx, step = Math.floor(Date.now() / 400) % 6;
  const idle = Object.entries(G.room.otherPlayers).filter(([, p]) => p.afk);
  if (G.player.afk) idle.push([G.player.myName, G.player]);
  for (const [name, p] of idle) {
    if (G.room.speechBubbles.some(b => b.from === name)) continue;

    // The z's hop one after the other
    const { x, y } = _drawBubble(tileCenterX(p.displayX), _headTop(p.displayY), 20 * S, 13 * S, S);
    ctx.fillStyle = "#5a4a6e";
    for (let d = 0; d < 3; d++) {
      const zx = x + (3 + d * 5) * S, zy = y + (step === d ? 3 : 5) * S;
      ctx.fillRect(zx, zy, 4 * S, S);
      ctx.fillRect(zx + 2 * S, zy + S, S, S);
      ctx.fillRect(zx + S, zy + 2 * S, S, S);
      ctx.fillRect(zx, zy + 3 * S, 4 * S, S);
    }
  }
}

// Split text into lines that fit maxWidth in the current font. Breaks inside a
// word only when that word is wider than a whole line.
function _wrapText(ctx, text, maxWidth) {
  const fits = s => ctx.measureText(s).width <= maxWidth;
  if (fits(text)) return [text];
  const lines = [];
  let line = null;
  for (const word of text.split(" ")) {
    const test = line === null ? word : line + " " + word;
    if (fits(test)) { line = test; continue; }
    if (line !== null && line.trim()) lines.push(line);
    let chars = [...word];  // whole characters, so a break can't split an emoji
    while (chars.length > 1 && !fits(chars.join(""))) {
      let n = chars.length - 1;
      while (n > 1 && !fits(chars.slice(0, n).join(""))) n--;
      lines.push(chars.slice(0, n).join(""));
      chars = chars.slice(n);
    }
    line = chars.join("");
  }
  lines.push(line);
  return lines;
}

function renderUI() {
  if (!G.room.currentRoom) return;

  const ctx = G.ui.ctx, mob = G.ui.isMobile;
  ctx.font = `${mob ? 28 : 22}px ${UI_FONT}`;
  const name = G.room.currentRoom.name, h = mob ? 34 : 28;
  _drawTag(8, 8, ctx.measureText(name).width + 22, h);
  ctx.fillStyle = "#ffd76a";
  ctx.fillText(name, 19, 8 + h - (mob ? 10 : 8));

  const now = Date.now();
  G.ui.infoMessages = G.ui.infoMessages.filter(m => now < m.expires);
  ctx.font = `${mob ? 26 : 20}px ${UI_FONT}`;
  const lh = mob ? 34 : 28;
  let row = 0;  // messages stack upwards; the lines of one message still read downwards
  for (const msg of G.ui.infoMessages) {
    const lines = msg.lines || (msg.lines = _wrapText(ctx, msg.text, CW - 40));
    const widths = lines.map(l => ctx.measureText(l).width), mw = Math.max(...widths);
    ctx.globalAlpha = Math.max(0, Math.min(1, (msg.expires - now) / 1000));
    // Lower left, clear of the south doorway (phones have the joystick there)
    const y = CH - (mob ? 62 : 38) - (row + lines.length - 1) * lh;
    _drawTag((mob ? CW / 2 - mw / 2 : 20) - 12, y, mw + 24, lines.length * lh - 2);
    ctx.fillStyle = "#bfe4ff";
    lines.forEach((l, i) => ctx.fillText(l, mob ? CW / 2 - widths[i] / 2 : 20, y + (i + 1) * lh - (mob ? 12 : 10)));
    ctx.globalAlpha = 1;
    row += lines.length;
  }
}

function _drawTag(x, y, w, h) {
  ART.nine(G.ui.ctx, "tag", x, y, w, h, 2, SCALE);
}

function renderDrawMode() {
  if (!G.debug.drawMode || !G.room.currentRoom) return;
  const ctx = G.ui.ctx;
  const tm = G.room.currentRoom.tilemap;

  // Semi-transparent grid overlay
  ctx.strokeStyle = "rgba(255, 255, 255, 0.15)";
  ctx.lineWidth = 1;
  for (let c = 0; c <= COLS; c++) {
    ctx.beginPath(); ctx.moveTo(c * TS, 0); ctx.lineTo(c * TS, CH); ctx.stroke();
  }
  for (let r = 0; r <= ROWS; r++) {
    ctx.beginPath(); ctx.moveTo(0, r * TS); ctx.lineTo(CW, r * TS); ctx.stroke();
  }

  // Highlight tile under cursor — show preview of LMB tile
  const h = G.debug.drawHover;
  if (h) {
    const lmb = G.debug.drawLMB;
    const rmb = G.debug.drawRMB;
    // Blue outline for LMB, orange for RMB (show LMB by default)
    ctx.strokeStyle = lmb ? "#58a6ff" : "#8b949e";
    ctx.lineWidth = 2;
    ctx.strokeRect(h.col * TS + 1, h.row * TS + 1, TS - 2, TS - 2);
    // Preview the LMB tile semi-transparently if bound
    if (lmb) {
      ctx.globalAlpha = 0.45;
      ctx.drawImage(getTileCanvas(lmb, TS, TILE, SCALE), h.col * TS, h.row * TS);
      ctx.globalAlpha = 1.0;
    }
  }

  // DRAW MODE indicator + bound tiles
  ctx.font = `20px ${UI_FONT}`;
  _drawTag(CW - 116, 40, 108, 26);
  ctx.fillStyle = "#ffe25a";
  ctx.textAlign = "right";
  ctx.fillText("DRAW MODE", CW - 20, 58);
  ctx.textAlign = "left";
}

function renderCollisionDebug() {
  if (!G.debug.debugCollision) return;
  const ctx = G.ui.ctx;

  // Draw player AABB (bottom-half hitbox: y+0.5 to y+1)
  if (G.player.myPlayer) {
    ctx.strokeStyle = "lime";
    ctx.lineWidth = 2;
    ctx.strokeRect(G.player.myPlayer.x * TS, (G.player.myPlayer.y + 0.5) * TS, TS, 0.5 * TS);
    // Full tile outline (dimmer)
    ctx.strokeStyle = "rgba(0,255,0,0.3)";
    ctx.strokeRect(G.player.myPlayer.x * TS, G.player.myPlayer.y * TS, TS, TS);
  }

  // Draw monster AABBs
  ctx.strokeStyle = "red";
  ctx.lineWidth = 2;
  for (const m of G.room.monsters) {
    const w = m.width || 1;
    const h = m.height || 1;
    ctx.strokeRect(m.displayX * TS, m.displayY * TS, w * TS, h * TS);
  }

  // Draw hit ghosts (fade out over 5 seconds)
  const now = Date.now();
  G.debug.debugGhosts = G.debug.debugGhosts.filter(g => now - g.time < 5000);
  for (const g of G.debug.debugGhosts) {
    const alpha = 1 - (now - g.time) / 5000;
    // Player ghost box (pre-knockback)
    ctx.strokeStyle = `rgba(0,255,255,${alpha})`;
    ctx.lineWidth = 2;
    ctx.strokeRect(g.playerX * TS, g.playerY * TS, TS, TS);
    // Source AABB (current monster pos at hit time)
    ctx.strokeStyle = `rgba(255,0,0,${alpha})`;
    ctx.lineWidth = 2;
    ctx.strokeRect(g.sourceX * TS, g.sourceY * TS, g.sourceW * TS, g.sourceH * TS);
    // Previous source AABB (where monster was before — used for knockback calc)
    if (g.prevSourceX != null && (g.prevSourceX !== g.sourceX || g.prevSourceY !== g.sourceY)) {
      ctx.strokeStyle = `rgba(255,0,0,${alpha * 0.5})`;
      ctx.setLineDash([4, 4]);
      ctx.strokeRect(g.prevSourceX * TS, g.prevSourceY * TS, g.sourceW * TS, g.sourceH * TS);
      ctx.setLineDash([]);
    }
    // Knockback destination
    ctx.strokeStyle = `rgba(255,255,0,${alpha})`;
    ctx.setLineDash([4, 4]);
    ctx.strokeRect(g.knockX * TS, g.knockY * TS, TS, TS);
    ctx.setLineDash([]);
    // Arrow from prev source to prev player (the delta knockback is based on)
    const psx = g.prevSourceX != null ? g.prevSourceX : g.sourceX;
    const psy = g.prevSourceY != null ? g.prevSourceY : g.sourceY;
    const ppx = g.prevPlayerX != null ? g.prevPlayerX : g.playerX;
    const ppy = g.prevPlayerY != null ? g.prevPlayerY : g.playerY;
    const fromX = tileCenterX(psx);
    const fromY = tileCenterY(psy);
    const toX = tileCenterX(ppx);
    const toY = tileCenterY(ppy);
    ctx.strokeStyle = `rgba(255,128,0,${alpha})`;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(fromX, fromY);
    ctx.lineTo(toX, toY);
    ctx.stroke();
    // Arrowhead
    const angle = Math.atan2(toY - fromY, toX - fromX);
    ctx.beginPath();
    ctx.moveTo(toX, toY);
    ctx.lineTo(toX - 10 * Math.cos(angle - 0.4), toY - 10 * Math.sin(angle - 0.4));
    ctx.lineTo(toX - 10 * Math.cos(angle + 0.4), toY - 10 * Math.sin(angle + 0.4));
    ctx.closePath();
    ctx.fillStyle = `rgba(255,128,0,${alpha})`;
    ctx.fill();
  }
}

function renderServerDebug() {
  if (!G.debug.viewServer || !G.debug.serverState) return;
  const ctx = G.ui.ctx;
  const s = G.debug.serverState;
  ctx.globalAlpha = 0.45;

  // Players — full tile (faint red) + collision box (bright red)
  for (const p of s.players) {
    ctx.fillStyle = "#ff0000";
    ctx.globalAlpha = 0.2;
    ctx.fillRect(p.x * TS, p.y * TS, TS, TS);
    const cm = p.cm || 0;
    ctx.globalAlpha = 0.45;
    ctx.fillRect((p.x + cm) * TS, (p.y + cm) * TS, (1 - cm * 2) * TS, (1 - cm * 2) * TS);
  }
  ctx.globalAlpha = 0.45;

  // Monsters — red (darker for dead)
  for (const m of s.monsters) {
    ctx.fillStyle = m.alive ? "#ff0000" : "#660000";
    ctx.fillRect(m.x * TS, m.y * TS, (m.w || 1) * TS, (m.h || 1) * TS);
  }

  // Projectiles — orange
  ctx.fillStyle = "#ff6600";
  for (const p of s.projectiles) {
    ctx.fillRect(p.x * TS + TS * 0.25, p.y * TS + TS * 0.25, TS * 0.5, TS * 0.5);
  }

  // Hearts — pink
  ctx.fillStyle = "#ff66aa";
  for (const h of s.hearts) {
    ctx.fillRect(h.x * TS + TS * 0.2, h.y * TS + TS * 0.2, TS * 0.6, TS * 0.6);
  }

  // Ground items — yellow
  ctx.fillStyle = "#ffcc00";
  for (const it of s.items) {
    ctx.fillRect(it.x * TS + TS * 0.15, it.y * TS + TS * 0.15, TS * 0.7, TS * 0.7);
  }

  // Active sword hitboxes — cyan
  ctx.fillStyle = "#00ffff";
  for (const sw of (s.swords || [])) {
    ctx.fillRect(sw.x * TS, sw.y * TS, sw.w * TS, sw.h * TS);
  }

  ctx.globalAlpha = 1;

  // Labels (fully opaque, small text)
  ctx.font = "10px monospace";
  ctx.fillStyle = "#ff4444";
  for (const p of s.players) {
    ctx.fillText(p.name, p.x * TS + 2, p.y * TS - 2);
  }
  for (const m of s.monsters) {
    if (m.alive) ctx.fillText(m.kind, m.x * TS + 2, m.y * TS - 2);
  }
}

function renderHeartsHUD() {
  const S = 2, heartW = 12 * S, heartH = 11 * S;
  const totalHearts = Math.ceil(G.player.myMaxHp / 2);
  const maxPerRow = 10;
  // Last heart throbs when you're nearly out
  if (totalHearts > 0) _drawTag(CW - Math.min(maxPerRow, totalHearts) * heartW - 18, 4, Math.min(maxPerRow, totalHearts) * heartW + 12, Math.ceil(totalHearts / maxPerRow) * heartH + 11);
  const low = G.player.myHp > 0 && G.player.myHp <= 2 && totalHearts > 1;
  for (let i = 0; i < totalHearts; i++) {
    const row = Math.floor(i / maxPerRow), col = i % maxPerRow;
    const heartsInRow = Math.min(maxPerRow, totalHearts - row * maxPerRow);
    const x = CW - heartsInRow * heartW - 11 + col * heartW;
    const hpForHeart = G.player.myHp - i * 2;
    const state = hpForHeart >= 2 ? "full" : hpForHeart === 1 ? "half" : "empty";
    const beat = low && i === 0 && Math.floor(Date.now() / 260) % 2 ? -S : 0;
    drawHeart(G.ui.ctx, x, 10 + row * heartH + beat, state, S);
  }
}

function renderKeyHUD() {
  if (!G.room.dungeonState || G.player.keyCount <= 0) return;
  _drawCounter("hud_key", G.player.keyCount, 42);
}

function _drawCounter(icon, count, y) {
  const ctx = G.ui.ctx, w = ART_ATLAS[icon].w * 2;
  ctx.font = `22px ${UI_FONT}`;
  const txt = "x" + count;
  _drawTag(8, y, w + ctx.measureText(txt).width + 24, 28);
  ART.draw(ctx, icon, 0, 17, y + Math.round((26 - ART_ATLAS[icon].h * 2) / 2), 2);
  ctx.fillStyle = "#ffd76a";
  ctx.fillText(txt, 21 + w, y + 20);
}

function renderSpiritJarHUD() {
  const count = G.player.spiritJarCount || 0;
  if (count <= 0) return;
  // Below the key counter when there is one
  const hasKeys = G.room.dungeonState && G.player.keyCount > 0;
  _drawCounter("hud_jar", count, hasKeys ? 74 : 42);
}

function renderTransition(now) {
  if (!G.ui.transition) return;
  const elapsed = now - G.ui.transition.startTime;
  const progress = Math.min(1, elapsed / G.ui.transition.duration);

  if (G.ui.transition.type === "fade") {
    if (progress < 0.5) {
      G.ui.ctx.drawImage(G.ui.transition.oldCanvas, 0, 0);
      G.ui.ctx.fillStyle = `rgba(0,0,0,${progress * 2})`;
      G.ui.ctx.fillRect(0, 0, CW, CH);
    } else {
      renderRoom();
      renderPlayers();
      renderDarkness();
      renderUI();
      G.ui.ctx.fillStyle = `rgba(0,0,0,${(1 - progress) * 2})`;
      G.ui.ctx.fillRect(0, 0, CW, CH);
    }
  } else {
    const dir = G.ui.transition.direction;
    let ox = 0, oy = 0;
    if (dir === "north") oy =  CH * progress;
    if (dir === "south") oy = -CH * progress;
    if (dir === "west")  ox =  CW * progress;
    if (dir === "east")  ox = -CW * progress;

    G.ui.ctx.save();
    if (dir === "north") G.ui.ctx.translate(0, oy - CH);
    if (dir === "south") G.ui.ctx.translate(0, oy + CH);
    if (dir === "west")  G.ui.ctx.translate(ox - CW, 0);
    if (dir === "east")  G.ui.ctx.translate(ox + CW, 0);
    renderRoom();
    renderPlayers();
    renderDarkness();
    renderUI();
    G.ui.ctx.restore();

    G.ui.ctx.drawImage(G.ui.transition.oldCanvas, ox, oy);
  }

  if (progress >= 1) {
    G.ui.transition = null;
  }
}

const CONJURE_TEXTS = [
  "The dungeon shifts...",
  "Dark forces stir...",
  "Ancient stones rearrange...",
  "Shadows coalesce...",
  "The air grows heavy...",
];

function renderConjuring(now) {
  if (!G.ui.conjuring) return false;
  const elapsed = now - G.ui.conjuring.startTime;
  const t = elapsed / 1000; // seconds

  // Fade from previous room into the conjuring screen over 500ms
  const FADE_IN_MS = 500;
  if (elapsed < FADE_IN_MS && G.ui.conjuring.oldCanvas) {
    G.ui.ctx.drawImage(G.ui.conjuring.oldCanvas, 0, 0);
    G.ui.ctx.fillStyle = `rgba(18, 12, 34, ${elapsed / FADE_IN_MS})`;
    G.ui.ctx.fillRect(0, 0, CW, CH);
    return true;
  }

  // Dark background
  G.ui.ctx.fillStyle = "#120c22";
  G.ui.ctx.fillRect(0, 0, CW, CH);

  // A dungeon archway with something stirring beyond it
  const arch = ART.cached("conjure_arch", () => {
    const c = ART.makeCanvas(96, 88), g = c.getContext("2d"), put = (x, y, col) => { g.fillStyle = col; g.fillRect(x, y, 1, 1); };
    for (let y = 0; y < 88; y++) for (let x = 0; x < 96; x++) {
      const dx = x - 47.5, dy = y - 42, r = y < 42 ? Math.hypot(dx, dy) : Math.abs(dx), a = Math.atan2(dy, dx);
      if (r < 29) {
        const v = 1 - Math.hypot(dx / 29, (y - 60) / 46) + ((x + y) & 1 ? .04 : -.04);
        put(x, y, v > .55 ? "#4a2a68" : v > .3 ? "#321d50" : v > .1 ? "#22143c" : "#170f2b");
      } else if (r < 41) {
        const seg = y < 42 ? (a + Math.PI) / Math.PI * 9 : (y - 42) / 8, f = seg - Math.floor(seg), lit = SCENE.hash(Math.floor(seg), dx < 0 ? 1 : 2, 9);
        put(x, y, r < 30 || r > 40 || f < .1 ? "#171029" : r > 38.5 && dx - dy * .3 < 14 ? "#9a8fc8" : r < 31.5 ? "#3a3058" : lit > .6 ? "#6a5f8e" : lit > .3 ? "#5a4f7c" : "#4d4370");
      }
    }
    return c;
  });
  G.ui.ctx.imageSmoothingEnabled = false;
  G.ui.ctx.drawImage(arch, CW / 2 - 48 * SCALE, CH * 0.57 - 88 * SCALE, 96 * SCALE, 88 * SCALE);

  // Flickering torchlight — two torch sources
  const torches = [
    { x: CW * 0.25, y: CH * 0.4 },
    { x: CW * 0.75, y: CH * 0.4 },
  ];
  for (const torch of torches) {
    const flicker = 0.42 + 0.06 * Math.sin(t * 8.3) + 0.04 * Math.sin(t * 13.7);
    drawGlow(G.ui.ctx, torch.x, torch.y, 34 * SCALE, "255,150,60", flicker * 0.55);
    drawGlow(G.ui.ctx, torch.x, torch.y, 18 * SCALE, "255,190,90", flicker * 0.6);
    ART.draw(G.ui.ctx, "obj_brazier", 0, torch.x - 8 * SCALE, torch.y, SCALE);
    ART.draw(G.ui.ctx, "obj_flame", Math.floor(t * 9 + torch.x) % 4, torch.x - 9 * SCALE, torch.y - 16 * SCALE, SCALE);
  }

  // Drifting particles
  const seed = G.ui.conjuring.startTime;
  for (let i = 0; i < 12; i++) {
    const px = ((seed * 7 + i * 137) % CW);
    const py = CH - ((t * 30 + i * 50) % CH);
    const alpha = 0.2 + 0.3 * Math.sin(t * 2 + i);
    const size = SCALE * (1 + (i % 2));
    G.ui.ctx.fillStyle = `rgba(180, 160, 120, ${alpha})`;
    G.ui.ctx.fillRect(px + Math.sin(t * 1.5 + i * 0.7) * 10, py, size, size);
  }

  // Atmospheric text
  const textIdx = Math.floor(t / 2) % CONJURE_TEXTS.length;
  const textAlpha = 0.85 + 0.15 * Math.sin(t * 2);
  G.ui.ctx.font = `32px ${UI_FONT}`;
  G.ui.ctx.textAlign = "center";
  G.ui.ctx.globalAlpha = textAlpha;
  ART.outlined(G.ui.ctx, CONJURE_TEXTS[textIdx], CW / 2, CH * 0.68, "#ffe9b0", "#1c1230", 6);
  G.ui.ctx.globalAlpha = 1;

  // Debug progress steps (sent when DEBUG_MODE is on)
  const steps = G.ui.conjuring.progressSteps;
  if (steps && steps.length > 0) {
    // Backend/model header (from "init" step) — persistent dim text
    const initStep = steps.find(s => s.step === "init");
    if (initStep) {
      G.ui.ctx.font = "10px monospace";
      G.ui.ctx.fillStyle = "rgba(120, 120, 100, 0.5)";
      G.ui.ctx.fillText(initStep.detail, CW / 2, CH * 0.73);
    }

    // Generation steps (skip "init")
    G.ui.ctx.font = "12px monospace";
    const work = steps.filter(s => s.step !== "init");
    const visible = work.slice(-5);
    for (let i = 0; i < visible.length; i++) {
      const s = visible[i];
      const age = (Date.now() - s.time) / 1000;
      const isLatest = i === visible.length - 1;
      // Latest step pulses, older steps are dim
      const a = isLatest ? 0.5 + 0.3 * Math.sin(t * 3) : Math.max(0.15, 0.4 - age * 0.03);
      const prefix = isLatest ? "> " : "  ";
      G.ui.ctx.fillStyle = isLatest
        ? `rgba(120, 220, 160, ${a})`
        : `rgba(140, 140, 120, ${a})`;
      G.ui.ctx.fillText(prefix + s.detail, CW / 2, CH * 0.77 + i * 16);
    }
  }

  G.ui.ctx.textAlign = "start";

  return true; // signal that conjuring is active
}

function renderDungeonDebug() {
  if (!G.debug.showDebug) return;
  const d = G.debug.dungeonDebug;
  const hasLog = G.debug.debugLog.length > 0;
  const lines = [];
  if (d) {
    if (d.room_source) lines.push("src: " + d.room_source);
    if (d.lib_rooms) lines.push("rooms: " + d.lib_rooms);
    if (d.lib_monsters) lines.push("monsters: " + d.lib_monsters);
    if (d.lib_tiles) lines.push("tiles: " + d.lib_tiles);
  }
  if (lines.length === 0 && !hasLog) return;

  G.ui.ctx.font = "9px monospace";
  const lineH = 12;
  const padding = 4;
  const boxW = 200;

  // Dungeon info lines + separator + debugLog lines
  const logLines = hasLog ? G.debug.debugLog : [];
  const totalLines = lines.length + (lines.length > 0 && hasLog ? 1 : 0) + logLines.length;
  const boxH = totalLines * lineH + padding * 2;
  const boxX = CW - boxW - 4;
  const boxY = 24;

  G.ui.ctx.fillStyle = "rgba(0,0,0,0.75)";
  G.ui.ctx.fillRect(boxX, boxY, boxW, boxH);
  G.ui.ctx.fillStyle = "#8af";
  let row = 0;
  for (let i = 0; i < lines.length; i++, row++) {
    G.ui.ctx.fillText(lines[i], boxX + padding, boxY + padding + (row + 1) * lineH - 2);
  }
  if (lines.length > 0 && hasLog) {
    // Dim separator line
    G.ui.ctx.fillStyle = "rgba(255,255,255,0.15)";
    const sepY = boxY + padding + row * lineH + 2;
    G.ui.ctx.fillRect(boxX + padding, sepY, boxW - padding * 2, 1);
    row++;
  }
  G.ui.ctx.fillStyle = "#0f0";
  for (let i = 0; i < logLines.length; i++, row++) {
    G.ui.ctx.fillText(logLines[i], boxX + padding, boxY + padding + (row + 1) * lineH - 2);
  }

  // Library icons with actual sprites/tiles (just below the room name)
  const libs = d && d.libraries;
  if (libs) {
    const iconS = 16;   // icon size (matches 16x16 sprite grid at S=1)
    const iconG = 2;    // gap between icons
    const rowG = 12;    // gap between rows (label + spacing)
    const perRow = 5;   // max icons per row
    const lx = 4, ly = 32;
    const statusBorder = {
      pre: "#58a0f0",  // blue — precreated
      cus: "#50d878",  // green — custom
      dep: "#e05040",  // red — deprecated
    };

    let nextY = ly;

    // Helper: draw a grid of icons with wrapping at perRow
    function drawIconGrid(items, emptyCount, label, drawIcon) {
      const total = items.length + emptyCount;
      if (total === 0) return;
      G.ui.ctx.font = "8px monospace";
      G.ui.ctx.fillStyle = "rgba(180, 180, 160, 0.7)";
      G.ui.ctx.fillText(label, lx, nextY);
      nextY += 3;
      let idx = 0;
      for (let i = 0; i < items.length; i++, idx++) {
        const col = idx % perRow, row = Math.floor(idx / perRow);
        const ix = lx + (iconS + iconG) * col;
        const iy = nextY + (iconS + iconG) * row;
        G.ui.ctx.fillStyle = "#0a0a12";
        G.ui.ctx.fillRect(ix, iy, iconS, iconS);
        drawIcon(items[i], ix, iy);
        G.ui.ctx.strokeStyle = statusBorder[items[i].s] || "#888";
        G.ui.ctx.lineWidth = 1.5;
        G.ui.ctx.strokeRect(ix + 0.5, iy + 0.5, iconS - 1, iconS - 1);
      }
      for (let i = 0; i < emptyCount; i++, idx++) {
        const col = idx % perRow, row = Math.floor(idx / perRow);
        const ix = lx + (iconS + iconG) * col;
        const iy = nextY + (iconS + iconG) * row;
        G.ui.ctx.fillStyle = "#0a0a12";
        G.ui.ctx.fillRect(ix, iy, iconS, iconS);
        G.ui.ctx.strokeStyle = "#333";
        G.ui.ctx.lineWidth = 1;
        G.ui.ctx.setLineDash([2, 2]);
        G.ui.ctx.strokeRect(ix + 0.5, iy + 0.5, iconS - 1, iconS - 1);
        G.ui.ctx.setLineDash([]);
      }
      G.ui.ctx.lineWidth = 1;
      const rows = Math.ceil((items.length + emptyCount) / perRow);
      nextY += rows * (iconS + iconG) + rowG - iconG;
    }

    // Monster icons
    drawIconGrid(libs.monsters || [], libs.monster_empty || 0, "monsters", (m, ix, iy) => {
      drawMonsterSprite(G.ui.ctx, ix, iy, m.id, 0, 1);
    });

    // Tile icons
    drawIconGrid(libs.tiles || [], libs.tile_empty || 0, "tiles", (ti, ix, iy) => {
      const tc = getTileCanvas(ti.id, TS, TILE, SCALE);
      if (tc) {
        G.ui.ctx.imageSmoothingEnabled = false;
        G.ui.ctx.drawImage(tc, 0, 0, tc.width, tc.height, ix, iy, iconS, iconS);
        G.ui.ctx.imageSmoothingEnabled = true;
      } else {
        G.ui.ctx.fillStyle = ti.color;
        G.ui.ctx.fillRect(ix, iy, iconS, iconS);
      }
    });
  }
}

function renderBossDeathEffect() {
  if (!G.fx.bossDeathEffect) return;
  const elapsed = Date.now() - G.fx.bossDeathEffect.startTime;
  if (elapsed > G.fx.bossDeathEffect.duration) {
    G.fx.bossDeathEffect = null;
    return;
  }

  // Phase 1 (0-400ms): bright white flash
  if (elapsed < 400) {
    const flashAlpha = Math.max(0, 0.7 * (1 - elapsed / 400));
    G.ui.ctx.fillStyle = `rgba(255, 255, 255, ${flashAlpha})`;
    G.ui.ctx.fillRect(0, 0, CW, CH);
  }

  // Phase 2: screen shake now handled by triggerShake() in net.js monster_killed handler

  // Phase 3 (400-2000ms): particle explosion from center
  if (elapsed > 400) {
    const t = (elapsed - 400) / 1600;
    const numParticles = 20;
    for (let i = 0; i < numParticles; i++) {
      const angle = (i / numParticles) * Math.PI * 2 + elapsed * 0.001;
      const dist = t * 200 * (0.5 + (i % 3) * 0.3);
      const px = CW / 2 + Math.cos(angle) * dist;
      const py = CH / 2 + Math.sin(angle) * dist;
      const alpha = Math.max(0, 1 - t);
      const size = (3 - (i % 3)) * SCALE;
      const colors = ["#ff6644", "#cc33ff", "#ffcc33", "#ff2200"];
      G.ui.ctx.fillStyle = colors[i % colors.length];
      G.ui.ctx.globalAlpha = alpha * 0.8;
      G.ui.ctx.fillRect(px - size / 2, py - size / 2, size, size);
    }
    G.ui.ctx.globalAlpha = 1;
  }
}

function renderDungeonMinimap() {
  const mm = G.debug.dungeonDebug && G.debug.dungeonDebug.minimap;
  if (!mm || !mm.cells || mm.cells.length === 0) return;

  const ds = G.room.dungeonState;
  const hasMap = ds && ds.collected.has("map");
  const hasCompass = ds && ds.collected.has("compass");
  const isDebug = G.debug.showDebug;

  // In non-debug mode, minimap shows when map or compass is collected
  if (!isDebug && !hasMap && !hasCompass) return;

  const cells = mm.cells;
  const pc = mm.player; // [col, row] of player's current cell
  const conns = mm.connections || [];

  // Find grid bounds
  let minC = Infinity, maxC = -Infinity, minR = Infinity, maxR = -Infinity;
  for (const cell of cells) {
    if (cell.c < minC) minC = cell.c;
    if (cell.c > maxC) maxC = cell.c;
    if (cell.r < minR) minR = cell.r;
    if (cell.r > maxR) maxR = cell.r;
  }
  const gridW = maxC - minC + 1;
  const gridH = maxR - minR + 1;

  const cellSize = 12;
  const gap = 2;
  const step = cellSize + gap;
  const pad = 14;

  const mapW = gridW * step - gap + pad * 2;
  const mapH = gridH * step - gap + pad * 2;
  const mapX = CW - mapW - 6;
  const mapY = CH - mapH - 6;

  ART.nine(G.ui.ctx, "panel", mapX, mapY, mapW, mapH, 5, 2);

  // Helper: get center of a cell on the minimap
  const cellCenter = (c, r) => ({
    x: mapX + pad + (c - minC) * step + cellSize / 2,
    y: mapY + pad + (r - minR) * step + cellSize / 2,
  });

  // Draw connections between cells (debug only)
  if (isDebug) {
    G.ui.ctx.strokeStyle = "rgba(160, 160, 160, 0.5)";
    G.ui.ctx.lineWidth = 2;
    for (const conn of conns) {
      const a = cellCenter(conn[0], conn[1]);
      const b = cellCenter(conn[2], conn[3]);
      G.ui.ctx.beginPath();
      G.ui.ctx.moveTo(a.x, a.y);
      G.ui.ctx.lineTo(b.x, b.y);
      G.ui.ctx.stroke();
    }
    G.ui.ctx.lineWidth = 1;
  }

  // Draw locked door indicators (debug only — hidden from player map)
  const lockedEdges = (ds && ds.lockedEdges) || [];
  if (isDebug && lockedEdges.length > 0) {
    G.ui.ctx.strokeStyle = "#cc3333";
    G.ui.ctx.lineWidth = 3;
    for (const edge of lockedEdges) {
      // edge = [[c1,r1], [c2,r2]]
      const a = cellCenter(edge[0][0], edge[0][1]);
      const b = cellCenter(edge[1][0], edge[1][1]);
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      // Draw a short perpendicular bar at the midpoint
      const dx = b.x - a.x, dy = b.y - a.y;
      const len = 4;
      if (Math.abs(dx) > Math.abs(dy)) {
        // Horizontal connection — vertical bar
        G.ui.ctx.beginPath();
        G.ui.ctx.moveTo(mx, my - len);
        G.ui.ctx.lineTo(mx, my + len);
        G.ui.ctx.stroke();
      } else {
        // Vertical connection — horizontal bar
        G.ui.ctx.beginPath();
        G.ui.ctx.moveTo(mx - len, my);
        G.ui.ctx.lineTo(mx + len, my);
        G.ui.ctx.stroke();
      }
    }
    G.ui.ctx.lineWidth = 1;
  }

  // Compass-only: fill entire bounding box so layout is hidden
  if (!isDebug && hasCompass && !hasMap) {
    for (let r = minR; r <= maxR; r++) {
      for (let c = minC; c <= maxC; c++) {
        const cx = mapX + pad + (c - minC) * step;
        const cy = mapY + pad + (r - minR) * step;
        G.ui.ctx.fillStyle = "#3d3160";
        G.ui.ctx.fillRect(cx, cy, cellSize, cellSize);
      }
    }
  }

  // Key layout debug overlay (from /keylayout command)
  const keyLayout = ds && ds.keyLayout;
  if (keyLayout) {
    const zoneColors = [
      "rgba(220, 80, 80, 0.7)",   "rgba(80, 180, 220, 0.7)",
      "rgba(80, 220, 120, 0.7)",  "rgba(220, 180, 40, 0.7)",
      "rgba(180, 80, 220, 0.7)",  "rgba(220, 140, 60, 0.7)",
      "rgba(60, 220, 200, 0.7)",  "rgba(220, 80, 180, 0.7)",
      "rgba(140, 220, 60, 0.7)",  "rgba(100, 100, 220, 0.7)",
      "rgba(220, 220, 80, 0.7)",  "rgba(80, 140, 140, 0.7)",
    ];
    // Build cell→zone lookup
    const cellZone = {};
    for (const zone of keyLayout) {
      for (const [c, r] of zone.cells) {
        cellZone[c + "," + r] = zone;
      }
    }
    // Draw zone-colored cells
    for (const cell of cells) {
      const cx = mapX + pad + (cell.c - minC) * step;
      const cy = mapY + pad + (cell.r - minR) * step;
      const zone = cellZone[cell.c + "," + cell.r];
      if (zone) {
        G.ui.ctx.fillStyle = zoneColors[zone.zone_id % zoneColors.length];
        G.ui.ctx.fillRect(cx, cy, cellSize, cellSize);
      }
    }
    // Draw key count on the first cell of each zone
    G.ui.ctx.font = "bold 8px monospace";
    G.ui.ctx.textAlign = "center";
    G.ui.ctx.textBaseline = "middle";
    for (const zone of keyLayout) {
      if (zone.cells.length === 0) continue;
      const [fc, fr] = zone.cells[0];
      const cx = mapX + pad + (fc - minC) * step + cellSize / 2;
      const cy = mapY + pad + (fr - minR) * step + cellSize / 2;
      G.ui.ctx.fillStyle = "#fff";
      G.ui.ctx.fillText(String(zone.keys), cx, cy);
    }
    G.ui.ctx.textAlign = "start";
    G.ui.ctx.textBaseline = "alphabetic";
  }

  // Draw each cell
  for (const cell of cells) {
    const cx = mapX + pad + (cell.c - minC) * step;
    const cy = mapY + pad + (cell.r - minR) * step;

    if (keyLayout) {
      // Skip normal cell rendering when keylayout overlay is active
    } else if (isDebug) {
      // Debug mode — color by room type and state
      if (cell.boss) {
        G.ui.ctx.fillStyle = cell.res ? "rgba(220, 60, 60, 0.8)" : "rgba(220, 60, 60, 0.3)";
        G.ui.ctx.fillRect(cx, cy, cellSize, cellSize);
      } else if (cell.treasure) {
        G.ui.ctx.fillStyle = cell.res ? "rgba(255, 200, 40, 0.8)" : "rgba(255, 200, 40, 0.3)";
        G.ui.ctx.fillRect(cx, cy, cellSize, cellSize);
      } else if (!cell.res && !cell.gen) {
        G.ui.ctx.strokeStyle = "rgba(100, 100, 100, 0.6)";
        G.ui.ctx.setLineDash([2, 2]);
        G.ui.ctx.strokeRect(cx + 0.5, cy + 0.5, cellSize - 1, cellSize - 1);
        G.ui.ctx.setLineDash([]);
      } else if (!cell.res) {
        G.ui.ctx.strokeStyle = "rgba(140, 140, 100, 0.7)";
        G.ui.ctx.strokeRect(cx + 0.5, cy + 0.5, cellSize - 1, cellSize - 1);
      } else if (cell.src === "precreated") {
        G.ui.ctx.fillStyle = "rgba(80, 140, 220, 0.7)";
        G.ui.ctx.fillRect(cx, cy, cellSize, cellSize);
      } else {
        G.ui.ctx.fillStyle = "rgba(80, 200, 120, 0.7)";
        G.ui.ctx.fillRect(cx, cy, cellSize, cellSize);
      }
    } else if (hasMap) {
      // Map — reveals which cells are actual rooms
      G.ui.ctx.fillStyle = "#6a5f9c";
      G.ui.ctx.fillRect(cx, cy, cellSize, cellSize);
      G.ui.ctx.fillStyle = "#9a8fc8";
      G.ui.ctx.fillRect(cx, cy, cellSize, 2);
      G.ui.ctx.fillRect(cx, cy, 2, cellSize);
    }
    // Compass-only: cells already drawn as full grid above

    // Debug item icons (tiny text labels on cells)
    if (isDebug && cell.items && cell.items.length > 0) {
      G.ui.ctx.font = "bold 7px monospace";
      G.ui.ctx.textAlign = "center";
      G.ui.ctx.textBaseline = "middle";
      const iconMap = {map: "M", compass: "C", lantern: "T"};
      const label = cell.items.map(i => iconMap[i] || "?").join("");
      // White text with dark outline for readability
      const tx = cx + cellSize / 2, ty = cy + cellSize / 2;
      G.ui.ctx.fillStyle = "rgba(0,0,0,0.7)";
      G.ui.ctx.fillText(label, tx + 0.5, ty + 0.5);
      G.ui.ctx.fillStyle = "#fff";
      G.ui.ctx.fillText(label, tx, ty);
      G.ui.ctx.textAlign = "start";
      G.ui.ctx.textBaseline = "alphabetic";
    }

    // Entrance marker (map only, non-debug)
    if (cell.ent && (isDebug || hasMap)) {
      G.ui.ctx.fillStyle = "#7fe07a";
      G.ui.ctx.fillRect(cx + 4, cy + 4, 4, 4);
    }

    // Boss room marker (compass collected, non-debug only)
    if (!isDebug && hasCompass && ds.bossCell &&
        cell.c === ds.bossCell[0] && cell.r === ds.bossCell[1]) {
      ART.draw(G.ui.ctx, "skull", 0, cx, cy + 1, 1);
    }
    // Treasure chest marker (compass collected, treasure not yet picked up)
    if (!isDebug && hasCompass && ds.treasureCell &&
        cell.c === ds.treasureCell[0] && cell.r === ds.treasureCell[1]) {
      G.ui.ctx.globalAlpha = 0.75 + 0.25 * Math.sin(Date.now() / 400);
      G.ui.ctx.fillStyle = "#2b1a33";
      G.ui.ctx.fillRect(cx + 1, cy + 2, 10, 8);
      G.ui.ctx.fillStyle = "#e6b04a";
      G.ui.ctx.fillRect(cx + 2, cy + 3, 8, 6);
      G.ui.ctx.fillStyle = "#fff3c4";
      G.ui.ctx.fillRect(cx + 5, cy + 5, 2, 2);
      G.ui.ctx.globalAlpha = 1;
    }
  }

  // Other players — colored blinking dots (compass or debug only)
  const otherPlayers = (hasCompass || isDebug) && ds ? ds.otherPlayers : null;
  if (otherPlayers && otherPlayers.length > 0) {
    const blink = Math.sin(Date.now() / 300) > 0; // slightly slower blink than self
    if (blink) {
      for (const op of otherPlayers) {
        const opx = mapX + pad + (op.c - minC) * step + cellSize / 2;
        const opy = mapY + pad + (op.r - minR) * step + cellSize / 2;
        const color = SHIRT_COLORS[op.color_index % SHIRT_COLORS.length];
        G.ui.ctx.fillStyle = "#1c1230";
        G.ui.ctx.fillRect(opx - 4, opy - 4, 8, 8);
        G.ui.ctx.fillStyle = color;
        G.ui.ctx.fillRect(opx - 3, opy - 3, 6, 6);
      }
    }
  }

  // Player position — pulsing indicator
  if (pc) {
    const px = mapX + pad + (pc[0] - minC) * step;
    const py = mapY + pad + (pc[1] - minR) * step;
    if (hasCompass || isDebug) {
      // Compass/debug: blinking yellow dot showing current room
      const blink = Math.sin(Date.now() / 200) > 0;
      if (blink) {
        G.ui.ctx.fillStyle = "#2b1a33";
        G.ui.ctx.fillRect(px + 2, py + 2, 8, 8);
        G.ui.ctx.fillStyle = "#ffe25a";
        G.ui.ctx.fillRect(px + 3, py + 3, 6, 6);
      }
    }
  }

  // Layout name (debug only)
  if (isDebug && mm.layout) {
    G.ui.ctx.font = "7px monospace";
    G.ui.ctx.fillStyle = "rgba(180, 180, 180, 0.6)";
    G.ui.ctx.fillText(mm.layout, mapX + pad, mapY + mapH + 8);
  }
}

// ---------------------------------------------------------------------------
// Edge arrows — directional indicators for players in other rooms
// ---------------------------------------------------------------------------

function _drawArrowIcon(ctx, cx, cy, direction, color) {
  const c = ART.tinted("arrow", { north: 0, east: 1, south: 2, west: 3 }[direction], color), S = 2;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(c, Math.round(cx - c.width * S / 2), Math.round(cy - c.height * S / 2), c.width * S, c.height * S);
}

function _drawSkullIcon(ctx, cx, cy, color) {
  const c = ART.tinted("skull", 0, color), S = 2;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(c, Math.round(cx - c.width * S / 2), Math.round(cy - c.height * S / 2), c.width * S, c.height * S);
}

function _getDirectionToCell(myCell, theirCell) {
  const dc = theirCell[0] - myCell[0]; // positive = east
  const dr = theirCell[1] - myCell[1]; // positive = south
  const dirs = [];
  if (dr < 0) dirs.push("north");
  if (dr > 0) dirs.push("south");
  if (dc < 0) dirs.push("west");
  if (dc > 0) dirs.push("east");
  return dirs;
}

function renderPlayerArrows() {
  // Skip when dead or in death animation
  if (G.player.waitingForRevival || G.player.dyingPlayerSelf) return;
  if (!G.room.currentRoom) return;

  const ctx = G.ui.ctx;
  const spacing = 26;

  // Collect arrows by direction: { north: [{color, dead}], ... }
  const dirArrows = { north: [], south: [], east: [], west: [] };

  const isDungeon = !!G.room.dungeonState;

  if (isDungeon) {
    // Dungeon mode: compare cell coords
    const mm = G.debug.dungeonDebug && G.debug.dungeonDebug.minimap;
    const ds = G.room.dungeonState;
    const otherPlayers = ds ? ds.otherPlayers : null;
    if (!otherPlayers || otherPlayers.length === 0) return;
    const myCell = mm && mm.player;
    if (!myCell) return;

    for (const op of otherPlayers) {
      const dirs = _getDirectionToCell(myCell, [op.c, op.r]);
      if (dirs.length === 0) continue;
      const color = SHIRT_COLORS[op.color_index % SHIRT_COLORS.length];
      // For diagonal, add to each direction component
      for (const d of dirs) {
        dirArrows[d].push({ color, dead: op.dead, name: op.name });
      }
    }
  } else {
    // Overworld mode: use nearbyPlayers with pre-computed direction
    const nearby = G.room.nearbyPlayers;
    if (!nearby || nearby.length === 0) return;

    for (const np of nearby) {
      const d = np.direction;
      if (!dirArrows[d]) continue;
      const color = SHIRT_COLORS[np.color_index % SHIRT_COLORS.length];
      dirArrows[d].push({ color, dead: np.dead, name: np.name });
    }
  }

  // Check if there's anything to draw
  const totalArrows = dirArrows.north.length + dirArrows.south.length +
                      dirArrows.east.length + dirArrows.west.length;
  if (totalArrows === 0 || !ART.isReady()) return;

  // Gentle pulse for visibility
  const pulse = 0.875 + 0.125 * Math.sin(Date.now() / 500);
  ctx.globalAlpha = pulse;

  // Draw arrows for each direction
  // North: y=30, centered horizontally, stack left-to-right
  if (dirArrows.north.length > 0) {
    const arr = dirArrows.north;
    const totalW = arr.length * spacing;
    const startX = CW / 2 - totalW / 2 + spacing / 2;
    for (let i = 0; i < arr.length; i++) {
      const x = startX + i * spacing;
      const y = 24;
      if (arr[i].dead) {
        _drawSkullIcon(ctx, x, y, arr[i].color);
      } else {
        _drawArrowIcon(ctx, x, y, "north", arr[i].color);
      }
    }
  }

  // South: y=CH-20, centered horizontally
  if (dirArrows.south.length > 0) {
    const arr = dirArrows.south;
    const totalW = arr.length * spacing;
    const startX = CW / 2 - totalW / 2 + spacing / 2;
    for (let i = 0; i < arr.length; i++) {
      const x = startX + i * spacing;
      const y = CH - 20;
      if (arr[i].dead) {
        _drawSkullIcon(ctx, x, y, arr[i].color);
      } else {
        _drawArrowIcon(ctx, x, y, "south", arr[i].color);
      }
    }
  }

  // West: x=20, centered vertically, stack top-to-bottom
  if (dirArrows.west.length > 0) {
    const arr = dirArrows.west;
    const totalH = arr.length * spacing;
    const startY = CH / 2 - totalH / 2 + spacing / 2;
    for (let i = 0; i < arr.length; i++) {
      const x = 20;
      const y = startY + i * spacing;
      if (arr[i].dead) {
        _drawSkullIcon(ctx, x, y, arr[i].color);
      } else {
        _drawArrowIcon(ctx, x, y, "west", arr[i].color);
      }
    }
  }

  // East: x=CW-30, centered vertically
  if (dirArrows.east.length > 0) {
    const arr = dirArrows.east;
    const totalH = arr.length * spacing;
    const startY = CH / 2 - totalH / 2 + spacing / 2;
    for (let i = 0; i < arr.length; i++) {
      const x = CW - 20;
      const y = startY + i * spacing;
      if (arr[i].dead) {
        _drawSkullIcon(ctx, x, y, arr[i].color);
      } else {
        _drawArrowIcon(ctx, x, y, "east", arr[i].color);
      }
    }
  }

  ctx.globalAlpha = 1.0;
}

// ---------------------------------------------------------------------------
// Tweak registrations
// ---------------------------------------------------------------------------

registerTweak("DANCE_FRAME_MS", {
  get: () => DANCE_FRAME_MS, set: v => { DANCE_FRAME_MS = v; },
  group: "Animation", label: "Dance Frame (ms)",
  type: "int", min: 50, max: 500, step: 25,
});
registerTweak("DYING_MONSTER_FRAME_MS", {
  get: () => DYING_MONSTER_FRAME_MS, set: v => { DYING_MONSTER_FRAME_MS = v; },
  group: "Animation", label: "Monster Death Frame (ms)",
  type: "int", min: 50, max: 500, step: 25,
});
registerTweak("ATTACK_FRAME_MS", {
  get: () => ATTACK_FRAME_MS, set: v => { ATTACK_FRAME_MS = v; },
  group: "Animation", label: "Attack Frame (ms)",
  type: "int", min: 50, max: 500, step: 25,
});
registerTweak("ATTACK_FRAMES", {
  get: () => ATTACK_FRAMES, set: v => { ATTACK_FRAMES = v; },
  group: "Animation", label: "Attack Frame Count",
  type: "int", min: 1, max: 6, step: 1,
});
registerTweak("ATTACK_GAP_MS", {
  get: () => ATTACK_GAP_MS, set: v => { ATTACK_GAP_MS = v; },
  group: "Animation", label: "Attack Gap (ms)",
  type: "int", min: 0, max: 300, step: 10,
});
registerTweak("DYING_PLAYER_FRAME_MS", {
  get: () => DYING_PLAYER_FRAME_MS, set: v => { DYING_PLAYER_FRAME_MS = v; },
  group: "Animation", label: "Player Death Frame (ms)",
  type: "int", min: 50, max: 500, step: 25,
});
registerTweak("LANTERN_RADIUS", {
  get: () => LANTERN_RADIUS, set: v => { LANTERN_RADIUS = v; },
  group: "Camera & Light", label: "Lantern Radius (tiles)",
  min: 0.5, max: 10, step: 0.5,
});
registerTweak("NO_LANTERN_RADIUS", {
  get: () => NO_LANTERN_RADIUS, set: v => { NO_LANTERN_RADIUS = v; },
  group: "Camera & Light", label: "No Lantern Radius (tiles)",
  min: 0, max: 5, step: 0.25,
});
registerTweak("BRIGHT_TILE_RADIUS", {
  get: () => BRIGHT_TILE_RADIUS, set: v => { BRIGHT_TILE_RADIUS = v; },
  group: "Camera & Light", label: "Bright Tile Radius (tiles)",
  min: 0.5, max: 10, step: 0.5,
});
registerTweak("DAY_LENGTH_MIN", {
  get: () => DAY_LENGTH_MIN, set: v => { DAY_LENGTH_MIN = v; },
  group: "Camera & Light", label: "Day Length (min)",
  min: 1, max: 120, step: 1,
});
registerTweak("TIME_OF_DAY", {
  get: () => TIME_OF_DAY, set: v => { TIME_OF_DAY = v; },
  group: "Camera & Light", label: "Pin Time of Day (-1 = clock)",
  min: -1, max: 1, step: 0.05,
});
registerTweak("ITEM_PICKUP_DURATION", {
  get: () => ITEM_PICKUP_DURATION, set: v => { ITEM_PICKUP_DURATION = v; },
  group: "Animation", label: "Item Pickup Duration (ms)",
  type: "int", min: 500, max: 5000, step: 250,
});
registerTweak("SPIRIT_JAR_ANIM_DURATION", {
  get: () => SPIRIT_JAR_ANIM_DURATION, set: v => { SPIRIT_JAR_ANIM_DURATION = v; },
  group: "Animation", label: "Spirit Jar Anim (ms)",
  type: "int", min: 500, max: 5000, step: 250,
});
