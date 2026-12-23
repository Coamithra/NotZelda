// ---------------------------------------------------------------------------
// Sprite data for content that arrives from the server at runtime.
// Built-in art lives in client/art/*.png (see art.js). AI-generated monsters,
// tiles and NPCs are still arrays of [colorKey, x, y, w, h] rect layers; ART
// gives them an outline and shading before they are drawn.
// Color keys resolve as: sprite local colors > PALETTE globals > literal hex.
// ---------------------------------------------------------------------------

const PALETTE = {
  SKIN: "#f6cf9f", HAIR: "#8a5230", PANTS: "#3f55a8", BOOTS: "#5a3428",
};

const customMonsterSprites = {};
const customDeathSprites = {};
const customNPCSprites = {};
