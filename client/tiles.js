// ---------------------------------------------------------------------------
// Tile registry. Rooms are painted by SCENE (scene.js); this file keeps the
// server-sent tile data and the per-tile icons used by the draw palette,
// debug views and the content viewer.
// ---------------------------------------------------------------------------

// Tile registry — populated from server data on room enter
const customTiles = {};

// Pre-rendered icon cache (cleared per id when a recipe changes)
const tileCanvases = {};

function getTileCanvas(tileId, TS) {
  if (!ART.isReady() || !customTiles[tileId]) {
    // Not cached: art or recipe may still arrive. Magenta marks an unknown ID.
    const tc = ART.makeCanvas(TS, TS), c = tc.getContext("2d");
    c.fillStyle = customTiles[tileId] ? "#2a1f45" : "#ff00ff";
    c.fillRect(0, 0, TS, TS);
    return tc;
  }
  if (!tileCanvases[tileId]) tileCanvases[tileId] = SCENE.icon(tileId, TS);
  return tileCanvases[tileId];
}

// Draw one rect recipe (AI-generated tile) with the automatic shading pass
function runTileRecipe(ctx, TS, TILE, SCALE, recipe) {
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(ART.shadeTile(recipe), 0, 0, TS, TS);
}
