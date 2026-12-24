"""
AI Room Generator — Claude integration for procedural dungeon content.

Generates dungeon rooms via multiple focused AI calls:
  1. generate_monster_sprite() — kind, tags, stats, sprite frames
  2. generate_monster_behavior() — behavior rules + attacks
  3. generate_tiles() — custom tile definitions
  4. generate_layout() — room name + tilemap + monster placements

The orchestrator generate_room() rolls for 0-2 new monsters and 0-2 new
tiles (based on library fullness + random chance), generates them first,
then calls generate_layout() with the full inventory — flagging newly
created content as preferred.
"""

import json
import os
import random
import time
import asyncio
import re as _re
from collections import deque
from server.constants import ROOM_COLS, ROOM_ROWS, ALL_DOORWAY_TILES, bfs_reachable, DEBUG_MODE
from server import log
from pathlib import Path
from dataclasses import dataclass, field

# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------

_debug = os.environ.get("DEBUG_MODE", "").lower() in ("1", "true")
ANTHROPIC_MODEL = os.environ.get("ANTHROPIC_MODEL", "claude-haiku-5-5")
GENERATION_TIMEOUT = 90.0       # seconds before giving up on API call (includes thinking)
API_MAX_TOKENS = 16000          # thinking counts toward this as well as the JSON
CLI_TIMEOUT = 600.0             # CLI is much slower than API
MAX_API_CALLS_PER_MINUTE = 15   # higher limit: one room = multiple calls
MAX_API_CALLS_PER_DAY = 600
MAX_RETRIES = 1                 # single retry on validation failure per step

# Backend: "api" uses Anthropic SDK (needs ANTHROPIC_API_KEY),
#          "cli" shells out to local `claude` CLI (uses your subscription)
AI_BACKEND = os.environ.get("AI_BACKEND", "cli").lower()


def _backend_unavailable() -> str | None:
    """Return why content can't be generated right now, or None if it can.

    AI_BACKEND may hold a value that only NPC chat supports (e.g. "llamacpp").
    That must never fall through to the paid API.
    """
    if AI_BACKEND == "cli":
        return None
    if AI_BACKEND == "api":
        return None if os.environ.get("ANTHROPIC_API_KEY") else "No ANTHROPIC_API_KEY set"
    return f"AI_BACKEND={AI_BACKEND} can't generate content"


DATA_DIR = Path(__file__).parent.parent / "data"

# ---------------------------------------------------------------------------
# Rate limiter
# ---------------------------------------------------------------------------

class RateLimiter:
    """Simple sliding-window rate limiter for API calls."""

    def __init__(self, per_minute: int = MAX_API_CALLS_PER_MINUTE,
                 per_day: int = MAX_API_CALLS_PER_DAY):
        self.per_minute = per_minute
        self.per_day = per_day
        self._minute_timestamps: list[float] = []
        self._day_count = 0
        self._day_start = time.time()

    def can_call(self) -> bool:
        now = time.time()
        if now - self._day_start > 86400:
            self._day_count = 0
            self._day_start = now
        self._minute_timestamps = [t for t in self._minute_timestamps if now - t < 60]
        return (len(self._minute_timestamps) < self.per_minute and
                self._day_count < self.per_day)

    def record_call(self):
        self._minute_timestamps.append(time.time())
        self._day_count += 1

    @property
    def daily_calls(self) -> int:
        return self._day_count


# ---------------------------------------------------------------------------
# Token usage tracking
# ---------------------------------------------------------------------------

MODEL_PRICING = {
    # (input $/MTok, output $/MTok)
    "claude-haiku-5-5":  (0.10, 0.50),   # prompts up to 100K tokens
    "claude-sonnet-5-6": (2.00, 10.00),
    "claude-opus-5-6":   (4.00, 20.00),
}
# Prompt caching price multipliers (relative to base input price)
CACHE_WRITE_MULTIPLIER = 1.25   # 25% more expensive than base input
CACHE_READ_MULTIPLIER = 0.10    # 90% cheaper than base input


@dataclass
class UsageTracker:
    """Tracks API token usage and cost (all-time persisted + per-session)."""
    total_input_tokens: int = 0
    total_output_tokens: int = 0
    total_cache_write_tokens: int = 0
    total_cache_read_tokens: int = 0
    total_calls: int = 0
    session_input_tokens: int = 0
    session_output_tokens: int = 0
    session_cache_write_tokens: int = 0
    session_cache_read_tokens: int = 0
    session_calls: int = 0
    _file: Path = field(default_factory=lambda: DATA_DIR / "api_usage.json")

    def record(self, input_tokens: int, output_tokens: int,
               cache_write_tokens: int = 0, cache_read_tokens: int = 0):
        self.total_input_tokens += input_tokens
        self.total_output_tokens += output_tokens
        self.total_cache_write_tokens += cache_write_tokens
        self.total_cache_read_tokens += cache_read_tokens
        self.total_calls += 1
        self.session_input_tokens += input_tokens
        self.session_output_tokens += output_tokens
        self.session_cache_write_tokens += cache_write_tokens
        self.session_cache_read_tokens += cache_read_tokens
        self.session_calls += 1
        self._save()

    def _cost(self, input_tokens: int, output_tokens: int,
              cache_write_tokens: int = 0, cache_read_tokens: int = 0) -> float:
        price_in, price_out = MODEL_PRICING.get(ANTHROPIC_MODEL, (1.00, 5.00))
        return (input_tokens * price_in / 1_000_000 +
                output_tokens * price_out / 1_000_000 +
                cache_write_tokens * price_in * CACHE_WRITE_MULTIPLIER / 1_000_000 +
                cache_read_tokens * price_in * CACHE_READ_MULTIPLIER / 1_000_000)

    def estimated_cost(self) -> float:
        return self._cost(self.total_input_tokens, self.total_output_tokens,
                          self.total_cache_write_tokens, self.total_cache_read_tokens)

    def session_cost(self) -> float:
        return self._cost(self.session_input_tokens, self.session_output_tokens,
                          self.session_cache_write_tokens, self.session_cache_read_tokens)

    def _save(self):
        self._file.parent.mkdir(parents=True, exist_ok=True)
        self._file.write_text(json.dumps({
            "input_tokens": self.total_input_tokens,
            "output_tokens": self.total_output_tokens,
            "cache_write_tokens": self.total_cache_write_tokens,
            "cache_read_tokens": self.total_cache_read_tokens,
            "calls": self.total_calls,
            "estimated_cost_usd": round(self.estimated_cost(), 4),
        }, indent=2))

    def load(self):
        if self._file.exists():
            data = json.loads(self._file.read_text())
            self.total_input_tokens = data.get("input_tokens", 0)
            self.total_output_tokens = data.get("output_tokens", 0)
            self.total_cache_write_tokens = data.get("cache_write_tokens", 0)
            self.total_cache_read_tokens = data.get("cache_read_tokens", 0)
            self.total_calls = data.get("calls", 0)


# ---------------------------------------------------------------------------
# Module-level instances
# ---------------------------------------------------------------------------

rate_limiter = RateLimiter()
usage_tracker = UsageTracker()


# ---------------------------------------------------------------------------
# Prompt loading — templates live in server/prompts/*.txt
# ---------------------------------------------------------------------------

_PROMPTS_DIR = Path(__file__).parent / "prompts"

def _load_prompt(filename: str, **kwargs: str) -> str:
    """Load a prompt template from the prompts directory.

    Placeholders use {{name}} syntax (double curly braces) to avoid
    collisions with JSON examples in the prompt text.  Pass values as
    keyword arguments: _load_prompt("file.txt", theme="fire").
    """
    filepath = _PROMPTS_DIR / filename
    text = filepath.read_text(encoding="utf-8").strip()
    for key, value in kwargs.items():
        text = text.replace("{{" + key + "}}", str(value))
    return text

# System prompts (loaded once at import time)
SYSTEM_PROMPT_MONSTER_DESIGN = _load_prompt("monster_design_system.txt")
SYSTEM_PROMPT_MONSTER_SPRITE = _load_prompt("monster_sprite_system.txt")
SYSTEM_PROMPT_TILES = _load_prompt("tiles_system.txt")
SYSTEM_PROMPT_LAYOUT = _load_prompt("layout_system.txt")
SYSTEM_PROMPT_RENAME = _load_prompt("rename_system.txt")


# ---------------------------------------------------------------------------
# Validation constants
# ---------------------------------------------------------------------------

BUILTIN_TILES = {"DW", "DF", "PL", "SC", "BZ", "MF", "CF", "TW", "TF", "CR"}
NON_WALKABLE = {"DW", "PL", "SC", "BZ", "TW", "CR"}

VALID_BEHAVIOR_CONDITIONS = {
    "player_within", "player_beyond", "player_in_range_line",
    "hp_below", "hp_above", "random_chance", "always",
}
VALID_BEHAVIOR_ACTIONS = {"move", "hold", "projectile", "charge", "teleport", "area"}
VALID_DIRECTIONS = {"up", "down", "left", "right", "player", "away", "random", "patrol"}
VALID_TELEPORT_TARGETS = {"player", "random", "away"}
_BUILTIN_KINDS = {"slime", "bat", "scorpion", "skeleton", "swamp_blob",
                   "dungeon_slime", "phantom", "water_serpent", "drowned_one"}


def _is_hex_color(v: str) -> bool:
    return isinstance(v, str) and bool(_re.match(r'^#[0-9a-fA-F]{6}$', v))


# ---------------------------------------------------------------------------
# Focused validators
# ---------------------------------------------------------------------------

def validate_tile_definition(tile: dict, index: int = 0) -> list[str]:
    """Validate a single custom tile definition. Returns list of errors."""
    errors = []
    prefix = f"tile[{index}]"

    if not isinstance(tile, dict):
        return [f"{prefix} must be a dict"]

    tid = tile.get("id")
    if not isinstance(tid, str) or not _re.match(r'^[a-z][a-z0-9_]*$', tid):
        errors.append(f"{prefix}.id must be lowercase_snake_case")

    walkable = tile.get("walkable")
    if walkable is not None and not isinstance(walkable, bool):
        errors.append(f"{prefix}.walkable must be a boolean")

    colors = tile.get("colors")
    if not isinstance(colors, dict):
        errors.append(f"{prefix}.colors must be a dict")
    else:
        for k, v in colors.items():
            if not _is_hex_color(v):
                errors.append(f"{prefix}.colors.{k} invalid hex: {v!r}")

    layers = tile.get("layers")
    if not isinstance(layers, list):
        errors.append(f"{prefix}.layers must be a list")
    else:
        for li, layer in enumerate(layers):
            if not isinstance(layer, list) or len(layer) != 5:
                errors.append(f"{prefix}.layers[{li}] must be [colorKey, x, y, w, h]")
                continue
            _, x, y, w, h = layer
            if any(not isinstance(v, (int, float)) for v in (x, y, w, h)):
                errors.append(f"{prefix}.layers[{li}] coords must be numbers")
            elif x < 0 or y < 0 or x + w > 16 or y + h > 16:
                errors.append(f"{prefix}.layers[{li}] out of bounds")
    return errors


def validate_monster_design(monster: dict, index: int = 0) -> list[str]:
    """Validate a monster's kind, tags, stats, and behavior. Returns errors."""
    errors = []
    prefix = f"monster[{index}]"

    if not isinstance(monster, dict):
        return [f"{prefix} must be a dict"]

    kind = monster.get("kind")
    if not isinstance(kind, str) or not _re.match(r'^[a-z][a-z0-9_]*$', kind):
        errors.append(f"{prefix}.kind must be lowercase_snake_case")

    # Stats
    stats = monster.get("stats")
    if not isinstance(stats, dict):
        errors.append(f"{prefix}.stats must be a dict")
    else:
        hp = stats.get("hp")
        if not isinstance(hp, (int, float)) or hp < 1 or hp > 100:
            errors.append(f"{prefix}.stats.hp must be 1-100")
        # Migrate old tick_rate → decision_time + default walk_time
        if "tick_rate" in stats and "decision_time" not in stats:
            tr = stats.pop("tick_rate")
            if isinstance(tr, (int, float)) and tr > 0:
                stats["decision_time"] = max(0.2, min(10.0, round(1.0 / tr, 2)))
            if "walk_time" not in stats:
                stats["walk_time"] = 0.25
        wt = stats.get("walk_time")
        if not isinstance(wt, (int, float)) or wt < 0.1 or wt > 5.0:
            errors.append(f"{prefix}.stats.walk_time must be 0.1-5.0")
        dt = stats.get("decision_time")
        if not isinstance(dt, (int, float)) or dt < 0.2 or dt > 10.0:
            errors.append(f"{prefix}.stats.decision_time must be 0.2-10.0")
        dmg = stats.get("damage")
        if not isinstance(dmg, (int, float)) or dmg < 1 or dmg > 20:
            errors.append(f"{prefix}.stats.damage must be 1-20")
        kb = stats.get("knockback")
        if kb is not None and not isinstance(kb, bool):
            errors.append(f"{prefix}.stats.knockback must be a bool")

    # Behavior
    behavior = monster.get("behavior")
    if behavior is not None:
        errors.extend(validate_monster_behavior(behavior))

    return errors


def validate_monster_sprite(sprite_data: dict) -> list[str]:
    """Validate a sprite-only response: {"sprite": {colors, frames}, "death_sprite"?: {...}}. Returns errors."""
    errors = []

    sprite = sprite_data.get("sprite")
    if not isinstance(sprite, dict):
        return ["sprite must be a dict"]

    colors = sprite.get("colors")
    if not isinstance(colors, dict):
        errors.append("sprite.colors must be a dict")
    else:
        for k, v in colors.items():
            if not _is_hex_color(v):
                errors.append(f"sprite.colors.{k} invalid: {v!r}")

    frames = sprite.get("frames")
    if not isinstance(frames, list) or len(frames) < 1:
        errors.append("sprite.frames must be non-empty")
    else:
        for fi, frame in enumerate(frames):
            if not isinstance(frame, list):
                continue
            for li, layer in enumerate(frame):
                if not isinstance(layer, list) or len(layer) != 5:
                    errors.append(f"sprite.frames[{fi}][{li}] must be [colorKey, x, y, w, h]")
                    continue
                _, x, y, w, h = layer
                if not all(isinstance(v, (int, float)) for v in (x, y, w, h)):
                    errors.append(f"sprite.frames[{fi}][{li}] coords must be numbers")
                elif x < 0 or y < 0 or x + w > 16 or y + h > 16:
                    errors.append(f"sprite.frames[{fi}][{li}] out of 16x16 bounds")

    # death_sprite is optional — validate if present but don't fail the whole
    # sprite if it's malformed (we have a generic fallback)
    death_sprite = sprite_data.get("death_sprite")
    if death_sprite is not None:
        if not isinstance(death_sprite, dict):
            log.server("[VALIDATE] death_sprite not a dict, ignoring")
            del sprite_data["death_sprite"]
        else:
            dcolors = death_sprite.get("colors")
            dframes = death_sprite.get("frames")
            if not isinstance(dcolors, dict) or not isinstance(dframes, list) or len(dframes) < 1:
                log.server("[VALIDATE] death_sprite malformed, ignoring")
                del sprite_data["death_sprite"]
            else:
                # Validate color hex values
                for k, v in list(dcolors.items()):
                    if not _is_hex_color(v):
                        log.server(f"[VALIDATE] death_sprite.colors.{k} invalid: {v!r}, ignoring death_sprite")
                        del sprite_data["death_sprite"]
                        break

    return errors


def validate_monster_behavior(behavior: dict) -> list[str]:
    """Validate a monster's behavior rules (attacks are inline in rules). Returns errors."""
    errors = []

    if not isinstance(behavior, dict):
        return ["behavior must be a dict"]

    rules = behavior.get("rules", [])
    for ri, rule in enumerate(rules):
        if not isinstance(rule, dict):
            continue
        cond = rule.get("if")
        if not cond:
            errors.append(f"behavior.rules[{ri}] missing 'if' condition")
            continue
        if cond not in VALID_BEHAVIOR_CONDITIONS:
            errors.append(f"behavior.rules[{ri}] unknown condition: {cond}")
        action = rule.get("do")
        if not isinstance(action, str):
            errors.append(f"behavior.rules[{ri}] missing 'do' action")
            continue
        if action not in VALID_BEHAVIOR_ACTIONS:
            errors.append(f"behavior.rules[{ri}] unknown action: {action}")
        direction = rule.get("direction")
        if direction is not None and direction not in VALID_DIRECTIONS:
            errors.append(f"behavior.rules[{ri}] unknown direction: {direction}")
        warmup = rule.get("warmup")
        if warmup is not None and (not isinstance(warmup, (int, float)) or warmup < 0):
            errors.append(f"behavior.rules[{ri}] warmup must be >= 0")
        cooldown = rule.get("cooldown")
        if cooldown is not None and (not isinstance(cooldown, (int, float)) or cooldown < 0):
            errors.append(f"behavior.rules[{ri}] cooldown must be >= 0")

    return errors


def validate_layout(data: dict, valid_tile_ids: set[str],
                    walkable_tiles: set[str],
                    valid_monster_kinds: set[str]) -> list[str]:
    """Validate room layout: tilemap, doorways, monster placements. Returns errors."""
    errors = []

    # -- name --
    name = data.get("name")
    if not isinstance(name, str) or not name.strip():
        errors.append("name must be a non-empty string")

    # -- tilemap --
    tilemap = data.get("tilemap")
    if not isinstance(tilemap, list) or len(tilemap) != 11:
        errors.append(f"tilemap must be 11 rows, got {len(tilemap) if isinstance(tilemap, list) else 'non-list'}")
        return errors

    for row_idx, row in enumerate(tilemap):
        if not isinstance(row, list) or len(row) != 15:
            errors.append(f"tilemap[{row_idx}] must be 15 columns, got {len(row) if isinstance(row, list) else 'non-list'}")
            continue
        for col_idx, tile in enumerate(row):
            if tile not in valid_tile_ids:
                errors.append(f"tilemap[{row_idx}][{col_idx}] unknown tile: {tile!r}")

    if not all(isinstance(r, list) and len(r) == 15 for r in tilemap):
        return errors

    # Doorway constraints
    for row_idx in (0, 10):
        for col_idx in range(15):
            actual = tilemap[row_idx][col_idx]
            if 6 <= col_idx <= 8:
                if actual not in walkable_tiles:
                    errors.append(f"tilemap[{row_idx}][{col_idx}] must be walkable (doorway), got {actual!r}")
            else:
                if actual in walkable_tiles:
                    errors.append(f"tilemap[{row_idx}][{col_idx}] must be non-walkable (border), got {actual!r}")
    for col_idx in (0, 14):
        for row_idx in range(11):
            actual = tilemap[row_idx][col_idx]
            if 4 <= row_idx <= 6:
                if actual not in walkable_tiles:
                    errors.append(f"tilemap[{row_idx}][{col_idx}] must be walkable (doorway), got {actual!r}")
            else:
                if actual in walkable_tiles:
                    errors.append(f"tilemap[{row_idx}][{col_idx}] must be non-walkable (border), got {actual!r}")

    # Doorway reachability
    reachable = bfs_reachable(tilemap, lambda t: t in walkable_tiles)
    unreachable = [f"({r},{c})" for r, c in ALL_DOORWAY_TILES if (r, c) not in reachable]
    if unreachable:
        errors.append(f"Doorways not connected — unreachable: {', '.join(unreachable)}")

    # -- monster_groups (pack fractions) --
    groups = data.get("monster_groups", [])
    if not isinstance(groups, list):
        errors.append("monster_groups must be a list")
    else:
        fraction_sum = 0.0
        for gi, g in enumerate(groups):
            if not isinstance(g, dict):
                errors.append(f"monster_groups[{gi}] must be a dict")
                continue
            k = g.get("kind")
            if not isinstance(k, str) or not k:
                errors.append(f"monster_groups[{gi}] missing 'kind'")
            elif k not in valid_monster_kinds:
                errors.append(f"monster_groups[{gi}].kind {k!r} not in available monsters")
            frac = g.get("fraction")
            if not isinstance(frac, (int, float)) or frac <= 0:
                errors.append(f"monster_groups[{gi}].fraction must be a positive number")
            else:
                fraction_sum += frac
        if groups and abs(fraction_sum - 1.0) > 0.15:
            errors.append(f"monster_groups fractions sum to {fraction_sum:.2f}, should be ~1.0 (will be auto-normalized)")

    if len(errors) > 15:
        errors = errors[:15] + [f"... and {len(errors) - 15} more errors"]

    return errors


def validate_room_response(data: dict, existing_tile_ids: set[str] | None = None,
                           existing_walkable_tiles: set[str] | None = None) -> list[str]:
    """Validate a complete room response (backward compatibility wrapper).
    Returns list of error strings."""
    existing_tile_ids = existing_tile_ids or set()
    existing_walkable_tiles = existing_walkable_tiles or set()

    errors = []

    # Validate new tiles
    new_tile_ids = set()
    new_walkable = set()
    for ti, tile in enumerate(data.get("new_tiles", [])):
        errors.extend(validate_tile_definition(tile, ti))
        if isinstance(tile, dict) and isinstance(tile.get("id"), str):
            new_tile_ids.add(tile["id"])
            if tile.get("walkable", False):
                new_walkable.add(tile["id"])

    # Validate new monsters (design + sprite)
    for mi, mon in enumerate(data.get("new_monsters", [])):
        errors.extend(validate_monster_design(mon, mi))
        if isinstance(mon, dict) and isinstance(mon.get("sprite"), dict):
            errors.extend(validate_monster_sprite(mon))

    # Validate layout
    all_tile_ids = BUILTIN_TILES | new_tile_ids | existing_tile_ids
    all_walkable = {"DF"} | new_walkable | existing_walkable_tiles

    existing_kinds = set()  # caller would need to pass these for full validation
    new_kinds = set()
    for m in data.get("new_monsters", []):
        if isinstance(m, dict) and isinstance(m.get("kind"), str):
            new_kinds.add(m["kind"])
    all_kinds = existing_kinds | new_kinds | _BUILTIN_KINDS

    errors.extend(validate_layout(data, all_tile_ids, all_walkable, all_kinds))

    return errors


# ---------------------------------------------------------------------------
# Auto-patching — fix common AI mistakes locally to avoid costly retries
# ---------------------------------------------------------------------------

def _build_walkability_set(data: dict, existing_walkable: set[str]) -> set[str]:
    """Build the set of all walkable tile codes for this room."""
    walkable = {"DF"} | existing_walkable
    for t in data.get("new_tiles", []):
        if isinstance(t, dict) and t.get("walkable", False):
            walkable.add(t.get("id", ""))
    return walkable


def patch_monster_groups(data: dict) -> list[str]:
    """Normalize monster_groups fractions to sum to 1.0.
    Returns list of patch descriptions."""
    patches = []
    groups = data.get("monster_groups")
    if not groups or not isinstance(groups, list):
        return patches

    # Remove invalid entries
    valid = [g for g in groups if isinstance(g, dict)
             and isinstance(g.get("fraction"), (int, float)) and g["fraction"] > 0]
    if len(valid) != len(groups):
        patches.append(f"Removed {len(groups) - len(valid)} invalid monster_groups entries")
        groups = valid
        data["monster_groups"] = groups

    if not groups:
        return patches

    total = sum(g["fraction"] for g in groups)
    if total <= 0:
        return patches

    if abs(total - 1.0) > 0.01:
        patches.append(f"Normalized monster_groups fractions from {total:.2f} to 1.0")
        for g in groups:
            g["fraction"] = round(g["fraction"] / total, 2)
        # Fix rounding drift on the largest fraction
        new_total = sum(g["fraction"] for g in groups)
        diff = round(1.0 - new_total, 2)
        if diff != 0:
            largest = max(groups, key=lambda g: g["fraction"])
            largest["fraction"] = round(largest["fraction"] + diff, 2)

    return patches


def patch_monster_placements(data: dict, walkable: set[str]) -> list[str]:
    """Move monsters to reachable walkable tiles (connected to doorways).
    Returns list of patch descriptions."""
    patches = []
    tilemap = data.get("tilemap")
    placements = data.get("monster_placements")
    if not tilemap or not placements or len(tilemap) != 11:
        return patches
    if not all(isinstance(r, list) and len(r) == 15 for r in tilemap):
        return patches

    reachable = bfs_reachable(tilemap, lambda t: t in walkable)

    occupied = set()

    for pi, p in enumerate(placements):
        if not isinstance(p, dict):
            continue
        x, y = int(p.get("x", 0)), int(p.get("y", 0))

        if (y, x) in reachable and (y, x) not in occupied:
            occupied.add((y, x))
            continue

        if y < 0 or y > 10 or x < 0 or x > 14:
            reason = "out_of_bounds"
        else:
            reason = "non-walkable" if tilemap[y][x] not in walkable else "unreachable"

        visited = set()
        queue = deque([(y, x)])
        found = None
        while queue:
            ry, rx = queue.popleft()
            if (ry, rx) in visited:
                continue
            visited.add((ry, rx))
            if (ry, rx) in reachable and (ry, rx) not in occupied:
                found = (ry, rx)
                break
            for dy, dx in [(-1,0),(1,0),(0,-1),(0,1)]:
                ny, nx = ry+dy, rx+dx
                if 0 <= ny <= 10 and 0 <= nx <= 14 and (ny, nx) not in visited:
                    queue.append((ny, nx))

        if found:
            patches.append(f"Moved {p.get('kind','?')} from ({x},{y}) [{reason}] to ({found[1]},{found[0]})")
            p["x"] = found[1]
            p["y"] = found[0]
            occupied.add(found)
        else:
            patches.append(f"Removed {p.get('kind','?')} at ({x},{y}) — {reason}, no reachable tile found")
            placements[pi] = None

    data["monster_placements"] = [p for p in placements if p is not None]
    return patches


def patch_unreachable_doorways(data: dict, walkable: set[str], doorways: list[tuple[int, int]] | None = None) -> list[str]:
    """Carve walkable paths to connect unreachable doorways.
    doorways: list of (row, col) positions to check. Defaults to ALL_DOORWAY_TILES.
    Returns list of patch descriptions."""
    patches = []
    tilemap = data.get("tilemap")
    if not tilemap or len(tilemap) != 11:
        return patches
    if not all(isinstance(r, list) and len(r) == 15 for r in tilemap):
        return patches

    if doorways is None:
        doorways = list(ALL_DOORWAY_TILES)

    is_walk = lambda t: t in walkable
    reachable = bfs_reachable(tilemap, is_walk)

    # Find dominant walkable tile for carving
    walkable_counts = {}
    for row in tilemap:
        for cell in row:
            if cell in walkable:
                walkable_counts[cell] = walkable_counts.get(cell, 0) + 1
    carve_tile = max(walkable_counts, key=walkable_counts.get) if walkable_counts else "DF"

    unreachable = [(r, c) for r, c in doorways if (r, c) not in reachable]
    if not unreachable:
        return patches

    for dr, dc in unreachable:
        visited_bfs = {}
        queue = deque([(dr, dc, None)])
        target = None

        while queue:
            r, c, parent = queue.popleft()
            if (r, c) in visited_bfs:
                continue
            if r < 0 or r > 10 or c < 0 or c > 14:
                continue
            visited_bfs[(r, c)] = parent
            if (r, c) in reachable:
                target = (r, c)
                break
            for dy, dx in [(-1,0),(1,0),(0,-1),(0,1)]:
                queue.append((r+dy, c+dx, (r, c)))

        if target:
            carved = []
            pos = target
            while pos is not None:
                r, c = pos
                if tilemap[r][c] not in walkable:
                    tilemap[r][c] = carve_tile
                    carved.append(f"({c},{r})")
                pos = visited_bfs.get(pos)
            if carved:
                patches.append(f"Carved path to doorway ({dc},{dr}): {', '.join(carved)}")
                reachable = bfs_reachable(tilemap, is_walk)

    return patches


def patch_duplicate_name(data: dict, existing_names: list[str]) -> list[str]:
    """Append roman numeral suffix if room name is already taken."""
    if not existing_names:
        return []
    name = data.get("name", "")
    if not name or name not in existing_names:
        return []

    numerals = ["II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X",
                "XI", "XII", "XIII", "XIV", "XV", "XVI", "XVII", "XVIII", "XIX", "XX"]
    taken = set(existing_names)
    for num in numerals:
        candidate = f"{name} {num}"
        if candidate not in taken:
            data["name"] = candidate
            return [f"Renamed \"{name}\" to \"{candidate}\" (duplicate)"]
    suffix = random.randint(100, 999)
    data["name"] = f"{name} #{suffix}"
    return [f"Renamed \"{name}\" to \"{data['name']}\" (duplicate)"]


# Longest gap allowed between two uses of the same attack rule. Cooldowns are
# counted in decisions, so the same number means different times per monster.
MAX_ATTACK_COOLDOWN_SECONDS = 12.0


def patch_monster_rules(monster: dict) -> list[str]:
    """Clamp out-of-range rule params in a monster's behavior to valid bounds."""
    behavior = monster.get("behavior")
    if not isinstance(behavior, dict):
        return []
    stats = monster.get("stats")
    decision_time = stats.get("decision_time") if isinstance(stats, dict) else None
    patches = []
    for ri, rule in enumerate(behavior.get("rules", [])):
        if not isinstance(rule, dict):
            continue
        action = rule.get("do")
        if action in ("projectile", "charge", "teleport", "area"):
            dmg = rule.get("damage")
            if isinstance(dmg, (int, float)) and (dmg < 1 or dmg > 20):
                clamped = max(1, min(20, int(dmg)))
                patches.append(f"Clamped rule[{ri}] damage {dmg} -> {clamped}")
                rule["damage"] = clamped
            rng = rule.get("range")
            if isinstance(rng, (int, float)) and (rng < 1 or rng > 15):
                clamped = max(1, min(15, int(rng)))
                patches.append(f"Clamped rule[{ri}] range {rng} -> {clamped}")
                rule["range"] = clamped
        cd = rule.get("cooldown")
        if isinstance(cd, (int, float)) and cd < 0:
            patches.append(f"Clamped rule[{ri}] cooldown {cd} -> 0")
            rule["cooldown"] = 0
        elif (isinstance(cd, (int, float)) and action in ("projectile", "charge", "teleport", "area")
                and isinstance(decision_time, (int, float)) and decision_time > 0):
            longest = max(2, int(MAX_ATTACK_COOLDOWN_SECONDS / decision_time))
            if cd > longest:
                patches.append(f"Clamped rule[{ri}] cooldown {cd} -> {longest}")
                rule["cooldown"] = longest
        warmup = rule.get("warmup")
        if isinstance(warmup, (int, float)) and warmup < 0:
            patches.append(f"Clamped rule[{ri}] warmup {warmup} -> 0")
            rule["warmup"] = 0
    return patches


def patch_doorway_tiles(data: dict, walkable: set[str]) -> list[str]:
    """Fix non-walkable tiles in doorway positions.

    For each doorway tile that isn't walkable, pick the best replacement:
    1. Look at adjacent interior tiles — if any are walkable, use the most common one
    2. Otherwise use the room's dominant walkable tile
    3. Last resort: "DF"
    """
    patches = []
    tilemap = data.get("tilemap")
    if not tilemap or len(tilemap) != 11:
        return patches
    if not all(isinstance(r, list) and len(r) == 15 for r in tilemap):
        return patches

    # Gather doorway positions
    doorway_positions = []
    for c in range(6, 9):
        doorway_positions.append((0, c))
        doorway_positions.append((10, c))
    for r in range(4, 7):
        doorway_positions.append((r, 0))
        doorway_positions.append((r, 14))

    # Find dominant walkable tile as fallback
    walkable_counts: dict[str, int] = {}
    for row in tilemap:
        for cell in row:
            if cell in walkable:
                walkable_counts[cell] = walkable_counts.get(cell, 0) + 1
    dominant = max(walkable_counts, key=walkable_counts.get) if walkable_counts else "DF"

    for r, c in doorway_positions:
        tile = tilemap[r][c]
        if tile in walkable:
            continue

        # Look at neighbors for a nearby walkable tile
        neighbors: list[str] = []
        for dr, dc in [(-1, 0), (1, 0), (0, -1), (0, 1)]:
            nr, nc = r + dr, c + dc
            if 0 <= nr <= 10 and 0 <= nc <= 14:
                ntile = tilemap[nr][nc]
                if ntile in walkable:
                    neighbors.append(ntile)

        if neighbors:
            # Pick the most common neighbor walkable tile
            from collections import Counter
            replacement = Counter(neighbors).most_common(1)[0][0]
        else:
            replacement = dominant

        tilemap[r][c] = replacement
        patches.append(f"[PATCH] Doorway ({c},{r}): {tile} -> {replacement}")

    return patches


def auto_patch(data: dict, existing_walkable: set[str],
               existing_room_names: list[str] | None = None) -> list[str]:
    """Apply all auto-patches to a complete room. Backward compat wrapper."""
    walkable = _build_walkability_set(data, existing_walkable)
    patches = []
    patches.extend(patch_duplicate_name(data, existing_room_names or []))
    patches.extend(patch_doorway_tiles(data, walkable))
    patches.extend(patch_unreachable_doorways(data, walkable))
    patches.extend(patch_monster_placements(data, walkable))
    patches.extend(patch_monster_groups(data))
    for m in data.get("new_monsters", []):
        if isinstance(m, dict):
            patches.extend(patch_monster_rules(m))
    return patches


# ---------------------------------------------------------------------------
# Debug helpers
# ---------------------------------------------------------------------------

_PROMPT_DIR = Path(__file__).parent.parent / "tmp_prompts"
_DUMP_MAX_AGE_SECS = 7 * 86400   # prune dumps older than 7 days
_pruned_dumps = False


def _prune_old_dumps() -> None:
    """Delete dump files older than 7 days. Cheap, best-effort — ignores errors."""
    global _pruned_dumps
    if _pruned_dumps:
        return
    _pruned_dumps = True
    try:
        if not _PROMPT_DIR.exists():
            return
        cutoff = time.time() - _DUMP_MAX_AGE_SECS
        for f in _PROMPT_DIR.glob("*.txt"):
            try:
                if f.stat().st_mtime < cutoff:
                    f.unlink()
            except OSError:
                pass
    except OSError:
        pass


def _dump_text(text: str, prefix: str, label: str = "") -> str:
    """Save text to a timestamped file in tmp_prompts/. Returns the filename."""
    from datetime import datetime
    _prune_old_dumps()
    _PROMPT_DIR.mkdir(exist_ok=True)
    ts = datetime.now().strftime("%Y%m%d_%H%M%S")
    filename = f"{prefix}_{ts}.txt"
    filepath = _PROMPT_DIR / filename
    filepath.write_text(text, encoding="utf-8")
    suffix = f" ({label})" if label else ""
    log.server(f"[GEN] Saved {filepath.name}{suffix}")
    return filename


def _dump_ai_output(raw_text: str, label: str = "failed") -> str:
    return _dump_text(raw_text, "response", label)


def _dump_prompt(system: str, user_prompt: str, label: str = "") -> str:
    parts = [f"=== SYSTEM PROMPT ===\n{system}\n",
             f"=== USER ===\n{user_prompt}\n"]
    return _dump_text("\n".join(parts), "prompt", label)


# ---------------------------------------------------------------------------
# Backend callers (API + CLI)
# ---------------------------------------------------------------------------

_client = None

def _get_client():
    """Lazy-initialize the Anthropic client."""
    global _client
    if _client is None:
        import anthropic
        api_key = os.environ.get("ANTHROPIC_API_KEY")
        if not api_key:
            raise RuntimeError("ANTHROPIC_API_KEY environment variable not set")
        _client = anthropic.Anthropic(api_key=api_key)
    return _client


async def _call_cli(system_prompt: str, user_prompt: str) -> tuple[str, int, int]:
    """Call the local Claude CLI. Returns (response_text, input_tokens, output_tokens)."""
    import subprocess

    combined_prompt = f"{system_prompt}\n\nUser: {user_prompt}"

    log.server(f"[GEN] Calling Claude CLI ({len(combined_prompt)} chars)...")

    env = {k: v for k, v in os.environ.items() if k not in ("CLAUDECODE", "ANTHROPIC_API_KEY")}

    proc = await asyncio.wait_for(
        asyncio.get_running_loop().run_in_executor(
            None,
            lambda: subprocess.run(
                ["claude", "-p", combined_prompt, "--output-format", "json", "--model", ANTHROPIC_MODEL],
                capture_output=True, text=True, timeout=int(CLI_TIMEOUT),
                env=env,
            )
        ),
        timeout=CLI_TIMEOUT + 5,
    )

    if proc.returncode != 0:
        raise RuntimeError(f"Claude CLI exited with code {proc.returncode}: {proc.stderr[:500]}")

    input_tokens = output_tokens = 0
    try:
        cli_output = json.loads(proc.stdout)
        usage = cli_output.get("usage", {})
        input_tokens = usage.get("input_tokens", 0) + usage.get("cache_creation_input_tokens", 0) + usage.get("cache_read_input_tokens", 0)
        output_tokens = usage.get("output_tokens", 0)
        if input_tokens or output_tokens:
            log.server(f"[GEN] CLI tokens: {input_tokens} in + {output_tokens} out (cost: ${cli_output.get('total_cost_usd', 0):.4f})")
        text = cli_output.get("result", proc.stdout)
    except json.JSONDecodeError:
        text = proc.stdout

    return text, input_tokens, output_tokens


async def _call_api(system_prompt: str, user_prompt: str) -> tuple[str, int, int, int, int]:
    """Call the Anthropic API with prompt caching.

    Returns (response_text, input_tokens, output_tokens,
             cache_creation_input_tokens, cache_read_input_tokens).
    """
    client = _get_client()
    response = await asyncio.wait_for(
        asyncio.get_running_loop().run_in_executor(
            None,
            lambda: client.messages.create(
                model=ANTHROPIC_MODEL,
                max_tokens=API_MAX_TOKENS,
                system=[{
                    "type": "text",
                    "text": system_prompt,
                    "cache_control": {"type": "ephemeral"},
                }],
                messages=[{"role": "user", "content": user_prompt}],
                metadata={"user_id": "notzelda-content-gen"},
            )
        ),
        timeout=GENERATION_TIMEOUT,
    )
    usage = response.usage
    cache_write = getattr(usage, "cache_creation_input_tokens", 0) or 0
    cache_read = getattr(usage, "cache_read_input_tokens", 0) or 0
    if cache_read:
        log.server(f"[GEN] Cache hit: {cache_read} tokens read from cache")
    elif cache_write:
        log.server(f"[GEN] Cache miss: {cache_write} tokens written to cache")
    # A reply can start with thinking blocks, so pick text by type, not position.
    text = "".join(b.text for b in response.content if b.type == "text").strip()
    if response.stop_reason == "refusal" or not text:
        raise RuntimeError(f"API reply had no usable text (stop_reason={response.stop_reason})")
    return (text,
            usage.input_tokens,
            usage.output_tokens,
            cache_write,
            cache_read)


# ---------------------------------------------------------------------------
# Generic AI call helper with retry
# ---------------------------------------------------------------------------

async def _call_ai(
    system_prompt: str,
    user_prompt: str,
    validate_fn,
    patch_fn=None,
    label: str = "ai_call",
    max_retries: int = MAX_RETRIES,
) -> dict | None:
    """Make an AI call, parse JSON, validate, retry on failure.

    Args:
        system_prompt: The system prompt for this step.
        user_prompt: The user prompt for this step.
        validate_fn: callable(data) -> list[str] of errors.
        patch_fn: optional callable(data) -> list[str] of patch descriptions.
        label: label for debug output files.
        max_retries: number of retries on validation failure.

    Returns the validated dict, or None on failure.
    """
    if not rate_limiter.can_call():
        log.debug(f"[GEN] Rate limit reached — skipping {label}")
        return None

    validation_error = None
    total_attempts = 1 + max_retries

    for attempt in range(total_attempts):
        log.server(f"[GEN] {label} try {attempt + 1}/{total_attempts}...")

        prompt = user_prompt
        if validation_error:
            prompt += f"\n\nYour previous response had validation errors. Fix them:\n{validation_error}"

        if DEBUG_MODE:
            _dump_prompt(system_prompt, prompt, f"{label} attempt {attempt + 1}")

        raw_text = None
        try:
            rate_limiter.record_call()
            start_time = time.time()

            cache_write_tokens = cache_read_tokens = 0
            if AI_BACKEND == "cli":
                raw_text, input_tokens, output_tokens = await _call_cli(system_prompt, prompt)
            elif AI_BACKEND == "api":
                raw_text, input_tokens, output_tokens, cache_write_tokens, cache_read_tokens = await _call_api(system_prompt, prompt)
            else:
                raise RuntimeError(_backend_unavailable())

            if input_tokens or output_tokens:
                usage_tracker.record(input_tokens, output_tokens,
                                     cache_write_tokens, cache_read_tokens)

            elapsed = time.time() - start_time
            raw_text = raw_text.strip()
            log.server(f"[GEN] {label} responded in {elapsed:.1f}s ({len(raw_text)} chars)")

            # Strip markdown code fences if present
            if raw_text.startswith("```"):
                raw_lines = raw_text.split("\n")
                if raw_lines[-1].strip() == "```":
                    raw_lines = raw_lines[1:-1]
                else:
                    raw_lines = raw_lines[1:]
                raw_text = "\n".join(raw_lines)

            data = json.loads(raw_text)
            if DEBUG_MODE:
                _dump_ai_output(raw_text, f"{label} raw")

            # Auto-patch
            if patch_fn:
                patch_log = patch_fn(data)
                if patch_log:
                    log.server(f"[GEN] {label} auto-patched {len(patch_log)} issues:")
                    for p in patch_log:
                        log.server(f"[GEN]   {p}")

            # Validate
            errors = validate_fn(data)
            if errors:
                validation_error = "\n".join(f"- {e}" for e in errors)
                log.debug(f"[GEN] {label} try {attempt + 1} FAILED — {len(errors)} errors:")
                for e in errors:
                    log.server(f"[GEN]   {e}")
                _dump_ai_output(raw_text, f"{label} validation failed")
                if attempt < max_retries:
                    log.server(f"[GEN] Retrying {label}...")
                    continue
                return None

            log.server(f"[GEN] {label} try {attempt + 1} SUCCESS ({elapsed:.1f}s)")
            return data

        except asyncio.TimeoutError:
            timeout_val = CLI_TIMEOUT if AI_BACKEND == "cli" else GENERATION_TIMEOUT
            log.debug(f"[GEN] {label} FAILED — timeout after {timeout_val}s")
            return None
        except json.JSONDecodeError as e:
            log.debug(f"[GEN] {label} FAILED — parse error: {e}")
            if raw_text:
                _dump_ai_output(raw_text, f"{label} JSON parse error")
            if attempt < max_retries:
                validation_error = f"Response was not valid JSON: {e}. Return ONLY a JSON object, no markdown or explanation."
                continue
            return None
        except Exception as e:
            log.debug(f"[GEN] {label} FAILED — {type(e).__name__}: {e}")
            if raw_text:
                _dump_ai_output(raw_text, f"{label} {type(e).__name__}")
            return None

    return None


# ---------------------------------------------------------------------------
# Step 1: Generate monster design (kind, tags, stats, behavior)
# ---------------------------------------------------------------------------

def _build_monster_design_prompt(theme: str, difficulty: int,
                                 existing_monsters: list[dict]) -> str:
    existing_section = ""
    if existing_monsters:
        summaries = ", ".join(
            f"{m.get('kind', '?')} [{', '.join(m.get('tags', []))}]"
            for m in existing_monsters[:20]
        )
        existing_section = f"\nExisting monsters (avoid duplicating these): {summaries}"

    return _load_prompt("monster_design_user.txt",
        theme=theme,
        difficulty=difficulty,
        existing_monsters_section=existing_section,
    )


async def generate_monster_design(
    theme: str = "dungeon",
    difficulty: int = 5,
    existing_monsters: list[dict] | None = None,
) -> dict | None:
    """Generate a monster's kind, tags, stats, and behavior. No sprite yet.

    Returns: {"kind", "tags", "stats", "behavior"} or None.
    """
    if (reason := _backend_unavailable()):
        log.debug(f"[GEN] {reason} — skipping monster design generation")
        return None

    prompt = _build_monster_design_prompt(theme, difficulty, existing_monsters or [])

    def _validate(data):
        return validate_monster_design(data)

    return await _call_ai(
        system_prompt=SYSTEM_PROMPT_MONSTER_DESIGN,
        user_prompt=prompt,
        validate_fn=_validate,
        patch_fn=patch_monster_rules,
        label="monster_design",
    )


# ---------------------------------------------------------------------------
# Step 2: Generate monster sprite
# ---------------------------------------------------------------------------

def _build_monster_sprite_prompt(kind: str, tags: list[str],
                                 attack_types: list[str],
                                 theme: str) -> str:
    tags_line = f"Tags: {', '.join(tags)}" if tags else ""
    attacks_line = f"Attack types: {', '.join(attack_types)}" if attack_types else ""

    return _load_prompt("monster_sprite_user.txt",
        kind=kind,
        tags_line=tags_line,
        attacks_line=attacks_line,
        theme=theme,
    )


async def generate_monster_sprite(
    kind: str,
    tags: list[str] | None = None,
    attack_types: list[str] | None = None,
    theme: str = "dungeon",
) -> dict | None:
    """Generate a sprite for a monster, given its design context.

    Returns: {"sprite": {"colors": {...}, "frames": [...]}} or None.
    """
    if (reason := _backend_unavailable()):
        log.debug(f"[GEN] {reason} — skipping monster sprite generation")
        return None

    prompt = _build_monster_sprite_prompt(kind, tags or [], attack_types or [], theme)

    return await _call_ai(
        system_prompt=SYSTEM_PROMPT_MONSTER_SPRITE,
        user_prompt=prompt,
        validate_fn=lambda d: validate_monster_sprite(d),
        label=f"monster_sprite({kind})",
    )


# ---------------------------------------------------------------------------
# Step 3: Generate tiles
# ---------------------------------------------------------------------------

def _build_tiles_prompt(theme: str, difficulty: int,
                        existing_tiles: list[dict],
                        count: int) -> str:
    existing_section = ""
    if existing_tiles:
        tile_summary = ", ".join(
            f"{t.get('id', '?')} ({'walkable' if t.get('walkable') else 'non-walkable'}, tags: {', '.join(t.get('tags', []))})"
            for t in existing_tiles[:20]
        )
        existing_section = f"\nExisting custom tiles (avoid duplicating): {tile_summary}"

    return _load_prompt("tiles_user.txt",
        theme=theme,
        difficulty=difficulty,
        count=count,
        existing_tiles_section=existing_section,
    )


async def generate_tiles(
    theme: str = "dungeon",
    difficulty: int = 5,
    existing_tiles: list[dict] | None = None,
    count: int = 2,
) -> list[dict] | None:
    """Generate custom tile definitions.

    Returns: list of tile dicts [{id, walkable, tags, colors, layers}], or None.
    """
    if (reason := _backend_unavailable()):
        log.debug(f"[GEN] {reason} — skipping tile generation")
        return None

    prompt = _build_tiles_prompt(theme, difficulty, existing_tiles or [], count)

    def _validate(data):
        tiles = data.get("tiles")
        if not isinstance(tiles, list) or len(tiles) < 1:
            return ["response must contain a non-empty 'tiles' array"]
        errors = []
        for i, t in enumerate(tiles):
            errors.extend(validate_tile_definition(t, i))
        return errors

    result = await _call_ai(
        system_prompt=SYSTEM_PROMPT_TILES,
        user_prompt=prompt,
        validate_fn=_validate,
        label="tiles",
    )
    if result:
        return result.get("tiles", [])
    return None


# ---------------------------------------------------------------------------
# Step 4: Generate layout
# ---------------------------------------------------------------------------

def _build_layout_prompt(theme: str, difficulty: int,
                         available_tiles: list[dict],
                         available_monsters: list[dict],
                         new_tile_ids: list[str],
                         new_monster_kinds: list[str],
                         existing_room_names: list[str] | None = None) -> str:
    existing_names_section = ""
    if existing_room_names:
        existing_names_section = f"\nDo NOT reuse these room names (already taken): {', '.join(existing_room_names[:30])}"

    # Tiles — flat list from libraries (no hardcoded builtins)
    all_tiles = [
        f"{t.get('id', '?')} ({'walkable' if t.get('walkable') else 'non-walkable'}, tags: {', '.join(t.get('tags', []))})"
        for t in available_tiles[:30]
    ]
    tile_summary = ", ".join(all_tiles) if all_tiles else "(none available)"

    prefer_tiles_line = ""
    if new_tile_ids:
        prefer_tiles_line = f"PREFER using these newly created tiles: {', '.join(new_tile_ids)}"

    # Monsters — include pack sizes so the AI knows relative difficulty
    all_monsters = []
    for m in available_monsters[:30]:
        kind = m.get('kind', '?')
        tags = ', '.join(m.get('tags', []))
        pack_min = m.get('pack_min')
        pack_max = m.get('pack_max')
        if pack_min and pack_max:
            all_monsters.append(f"{kind} (pack: {pack_min}-{pack_max}, tags: {tags})")
        else:
            all_monsters.append(f"{kind} (tags: {tags})")
    monster_summary = ", ".join(all_monsters) if all_monsters else "(none available)"

    prefer_monsters_line = ""
    if new_monster_kinds:
        prefer_monsters_line = f"PREFER placing these newly created monsters: {', '.join(new_monster_kinds)}"

    return _load_prompt("layout_user.txt",
        theme=theme,
        difficulty=difficulty,
        existing_names_section=existing_names_section,
        tile_summary=tile_summary,
        prefer_tiles_line=prefer_tiles_line,
        monster_summary=monster_summary,
        prefer_monsters_line=prefer_monsters_line,
    )


async def generate_layout(
    theme: str = "dungeon",
    difficulty: int = 5,
    available_tiles: list[dict] | None = None,
    available_monsters: list[dict] | None = None,
    new_tile_ids: list[str] | None = None,
    new_monster_kinds: list[str] | None = None,
    existing_room_names: list[str] | None = None,
) -> dict | None:
    """Generate a room layout: name, tilemap, monster groups.

    Returns: {"name", "tilemap", "monster_groups"} or None.
    """
    if (reason := _backend_unavailable()):
        log.debug(f"[GEN] {reason} — skipping layout generation")
        return None

    available_tiles = available_tiles or []
    available_monsters = available_monsters or []

    prompt = _build_layout_prompt(
        theme, difficulty, available_tiles, available_monsters,
        new_tile_ids or [], new_monster_kinds or [],
        existing_room_names,
    )

    # Build tile/monster ID sets for validation from available lists
    # (includes both permanent/precreated and custom entries)
    all_tile_ids = set(BUILTIN_TILES)  # always valid as fallback
    all_walkable = set()
    for t in available_tiles:
        tid = t.get("id", "")
        all_tile_ids.add(tid)
        if t.get("walkable", False):
            all_walkable.add(tid)

    all_monster_kinds = set(_BUILTIN_KINDS)  # always valid as fallback
    for m in available_monsters:
        all_monster_kinds.add(m.get("kind", ""))

    def _validate(data):
        return validate_layout(data, all_tile_ids, all_walkable, all_monster_kinds)

    def _patch(data):
        patches = []
        patches.extend(patch_duplicate_name(data, existing_room_names or []))
        patches.extend(patch_doorway_tiles(data, all_walkable))
        patches.extend(patch_unreachable_doorways(data, all_walkable))
        patches.extend(patch_monster_groups(data))
        return patches

    return await _call_ai(
        system_prompt=SYSTEM_PROMPT_LAYOUT,
        user_prompt=prompt,
        validate_fn=_validate,
        patch_fn=_patch,
        label="layout",
    )


# ---------------------------------------------------------------------------
# Orchestrator: generate_room()
# ---------------------------------------------------------------------------

def _roll_new_count(library_full: bool, library_count: int, library_capacity: int) -> int:
    """Decide how many new items to generate (0, 1, or 2).
    Empty libraries get more new content. Full libraries get none."""
    if library_full:
        return 0
    fullness = library_count / max(library_capacity, 1)
    if fullness < 0.25:
        # Sparse library: always create, likely 2
        return 2 if random.random() < 0.7 else 1
    elif fullness < 0.75:
        # Medium library: usually 1, sometimes 2
        r = random.random()
        if r < 0.3:
            return 2
        elif r < 0.8:
            return 1
        else:
            return 0
    else:
        # Nearly full: usually 0-1
        return 1 if random.random() < 0.4 else 0


async def _rename_monster_kind(old_kind: str, taken_names: set[str],
                               theme: str) -> str | None:
    """Ask the AI for a new unique monster kind name.

    Returns the new kind string, or None if all attempts collide.
    """
    for attempt in range(3):
        taken_list = ", ".join(sorted(taken_names))
        prompt = _load_prompt("rename_kind_user.txt",
                              old_kind=old_kind, theme=theme,
                              taken_names=taken_list)
        result = await _call_ai(
            system_prompt=SYSTEM_PROMPT_RENAME,
            user_prompt=prompt,
            validate_fn=lambda d: (
                [] if isinstance(d.get("kind"), str)
                       and _re.match(r'^[a-z][a-z0-9_]*$', d["kind"])
                else ["must return {\"kind\": \"lowercase_snake_case\"}"]
            ),
            label=f"rename_kind_{old_kind}",
            max_retries=0,
        )
        if result and result["kind"] not in taken_names:
            return result["kind"]
        if result:
            taken_names.add(result["kind"])
            log.server(f"[GEN] Rename attempt {attempt+1} for '{old_kind}' "
                       f"returned '{result['kind']}' which is also taken")
    return None


async def _rename_tile_id(old_id: str, taken_ids: set[str],
                          theme: str) -> str | None:
    """Ask the AI for a new unique tile id.

    Returns the new id string, or None if all attempts collide.
    """
    for attempt in range(3):
        taken_list = ", ".join(sorted(taken_ids))
        prompt = _load_prompt("rename_tile_id_user.txt",
                              old_id=old_id, theme=theme,
                              taken_ids=taken_list)
        result = await _call_ai(
            system_prompt=SYSTEM_PROMPT_RENAME,
            user_prompt=prompt,
            validate_fn=lambda d: (
                [] if isinstance(d.get("id"), str)
                       and _re.match(r'^[a-z][a-z0-9_]*$', d["id"])
                else ["must return {\"id\": \"lowercase_snake_case\"}"]
            ),
            label=f"rename_tile_{old_id}",
            max_retries=0,
        )
        if result and result["id"] not in taken_ids:
            return result["id"]
        if result:
            taken_ids.add(result["id"])
            log.server(f"[GEN] Rename attempt {attempt+1} for '{old_id}' "
                       f"returned '{result['id']}' which is also taken")
    return None


async def generate_room(
    theme: str = "dungeon",
    difficulty: int = 5,
    existing_monsters: list[dict] | None = None,
    existing_tiles: list[dict] | None = None,
    monster_library_full: bool = False,
    tile_library_full: bool = False,
    existing_room_names: list[str] | None = None,
    monster_library_count: int = 0,
    monster_library_capacity: int = 20,
    tile_library_count: int = 0,
    tile_library_capacity: int = 20,
    progress=None,
    taken_monster_kinds: set[str] | None = None,
    taken_tile_ids: set[str] | None = None,
) -> dict | None:
    """Generate a complete dungeon room via multiple focused AI calls.

    Rolls for 0-2 new monsters and 0-2 new tiles, generates them first,
    then generates the layout with the full inventory.

    progress: optional async callback(step: str, detail: str) called at each step.
    taken_monster_kinds: all currently registered monster kinds (for collision detection).
    taken_tile_ids: all currently registered tile IDs (for collision detection).

    Returns the validated room dict, or None on failure.
    Each dict has: name, tilemap, new_tiles, new_monsters, monster_groups.
    """
    async def _progress(step, detail=""):
        if progress:
            await progress(step, detail)

    if (reason := _backend_unavailable()):
        log.debug(f"[GEN] {reason} — skipping generation")
        return None

    if not rate_limiter.can_call():
        log.debug("[GEN] Rate limit reached — skipping generation")
        return None

    existing_monsters = existing_monsters or []
    existing_tiles = existing_tiles or []

    # --- Step 1: Roll and generate new monsters ---
    num_new_monsters = _roll_new_count(
        monster_library_full, monster_library_count, monster_library_capacity)
    log.server(f"[GEN] Rolling {num_new_monsters} new monster(s) for theme \"{theme}\", difficulty {difficulty}")

    new_monsters = []
    for i in range(num_new_monsters):
        # Step 1: Generate design (kind, tags, stats, behavior)
        await _progress("monster_design", f"Designing monster {i+1}/{num_new_monsters}...")
        design = await generate_monster_design(
            theme, difficulty,
            existing_monsters + [{"kind": m["kind"], "tags": m.get("tags", [])} for m in new_monsters],
        )
        if design is None:
            log.debug(f"[GEN] Monster design {i+1}/{num_new_monsters} failed, continuing...")
            continue

        # Step 2: Generate sprite for this design
        await _progress("monster_sprite", f"Drawing {design['kind']}...")
        attack_types = [r.get("do") for r in design.get("behavior", {}).get("rules", [])
                        if r.get("do") in {"projectile", "charge", "teleport", "area"}]
        sprite_data = await generate_monster_sprite(
            design["kind"],
            tags=design.get("tags"),
            attack_types=attack_types,
            theme=theme,
        )
        if sprite_data and isinstance(sprite_data.get("sprite"), dict):
            design["sprite"] = sprite_data["sprite"]
            if isinstance(sprite_data.get("death_sprite"), dict):
                design["death_sprite"] = sprite_data["death_sprite"]
                log.server(f"[GEN] Death sprite included for {design['kind']}")
        else:
            log.debug(f"[GEN] Sprite generation failed for {design['kind']}, skipping monster")
            continue

        new_monsters.append(design)
        log.server(f"[GEN] Created monster: {design['kind']}")

    # --- Step 2: Roll and generate new tiles ---
    num_new_tiles = _roll_new_count(
        tile_library_full, tile_library_count, tile_library_capacity)
    log.server(f"[GEN] Rolling {num_new_tiles} new tile(s)")

    new_tiles = []
    if num_new_tiles > 0:
        await _progress("tiles", f"Crafting {num_new_tiles} tile(s)...")
        tile_result = await generate_tiles(
            theme, difficulty, existing_tiles, count=num_new_tiles)
        if tile_result:
            new_tiles = tile_result
            log.server(f"[GEN] Created {len(new_tiles)} tile(s): {[t.get('id') for t in new_tiles]}")
        else:
            log.debug("[GEN] Tile generation failed, continuing with existing tiles only")

    # --- Step 2b: Resolve name collisions before layout sees the names ---
    if taken_monster_kinds is not None:
        for m in list(new_monsters):
            if m["kind"] in taken_monster_kinds:
                old = m["kind"]
                await _progress("rename", f"Renaming monster '{old}' (name taken)...")
                new_kind = await _rename_monster_kind(old, taken_monster_kinds, theme)
                if new_kind:
                    log.server(f"[GEN] Renamed monster '{old}' -> '{new_kind}'")
                    m["kind"] = new_kind
                else:
                    log.debug(f"[GEN] Could not rename monster '{old}', "
                              "room will reuse existing definition")
                    new_monsters.remove(m)
                    continue
            taken_monster_kinds.add(m["kind"])

    if taken_tile_ids is not None:
        for t in list(new_tiles):
            if t["id"] in taken_tile_ids:
                old = t["id"]
                await _progress("rename", f"Renaming tile '{old}' (id taken)...")
                new_id = await _rename_tile_id(old, taken_tile_ids, theme)
                if new_id:
                    log.server(f"[GEN] Renamed tile '{old}' -> '{new_id}'")
                    t["id"] = new_id
                else:
                    log.debug(f"[GEN] Could not rename tile '{old}', "
                              "room will reuse existing definition")
                    new_tiles.remove(t)
                    continue
            taken_tile_ids.add(t["id"])

    # --- Step 3: Generate layout ---
    await _progress("layout", "Designing room layout...")
    all_monsters = existing_monsters + [
        {"kind": m["kind"], "tags": m.get("tags", []),
         **({"pack_min": m["stats"]["pack_min"], "pack_max": m["stats"]["pack_max"]}
            if "stats" in m and "pack_min" in m.get("stats", {}) else {})}
        for m in new_monsters
    ]
    all_tiles = existing_tiles + [
        {"id": t["id"], "walkable": t.get("walkable", False), "tags": t.get("tags", [])}
        for t in new_tiles
    ]
    new_tile_ids = [t["id"] for t in new_tiles]
    new_monster_kinds = [m["kind"] for m in new_monsters]

    layout = await generate_layout(
        theme, difficulty,
        available_tiles=all_tiles,
        available_monsters=all_monsters,
        new_tile_ids=new_tile_ids,
        new_monster_kinds=new_monster_kinds,
        existing_room_names=existing_room_names,
    )
    if layout is None:
        log.debug("[GEN] Layout generation failed — giving up")
        return None

    # Assemble final result — monster_groups use pack fractions
    # Convert AI's {"kind", "fraction"} to runtime {"kind", "count"} format
    ai_groups = layout.get("monster_groups", [])
    monster_groups = [
        {"kind": g["kind"], "count": g["fraction"]}
        for g in ai_groups
        if isinstance(g, dict) and g.get("kind") and "fraction" in g
    ]
    result = {
        "name": layout["name"],
        "tilemap": layout["tilemap"],
        "new_tiles": new_tiles,
        "new_monsters": new_monsters,
        "monster_groups": monster_groups,
    }
    await _progress("done", f"Room complete: \"{result['name']}\"")
    log.debug(f"[GEN] Room complete: \"{result['name']}\" "
               f"({len(new_monsters)} new monsters, {len(new_tiles)} new tiles, "
               f"{len(monster_groups)} monster groups)")
    return result


# ---------------------------------------------------------------------------
# Init
# ---------------------------------------------------------------------------

def init():
    """Load persisted usage data on startup."""
    usage_tracker.load()
    label = {"cli": "Claude CLI — uses subscription", "api": "Anthropic API"}.get(
        AI_BACKEND, "generation disabled")
    log.server(f"[GEN] Backend: {AI_BACKEND} ({label})")


# ---------------------------------------------------------------------------
# Standalone test
# ---------------------------------------------------------------------------

async def _test_standalone():
    """Run a standalone test of each generation step."""
    print("=" * 60)
    print("AI Generator — Standalone Test (multi-step)")
    print("=" * 60)

    # Test 1: Monster design (kind, tags, stats, behavior)
    print("\n--- Test 1: Monster design (fire theme, difficulty 5) ---")
    design = await generate_monster_design("fire", 5, [])
    if design:
        print(f"  Kind: {design['kind']}")
        print(f"  Tags: {design.get('tags', [])}")
        print(f"  Stats: {design.get('stats', {})}")
        b = design.get("behavior", {})
        print(f"  Rules: {len(b.get('rules', []))}")
    else:
        print("  FAILED")

    # Test 2: Monster sprite (given design)
    if design:
        print(f"\n--- Test 2: Monster sprite for {design['kind']} ---")
        attack_types = [r.get("do") for r in design.get("behavior", {}).get("rules", [])
                        if r.get("do") in {"projectile", "charge", "teleport", "area"}]
        sprite_result = await generate_monster_sprite(
            design["kind"], tags=design.get("tags"), attack_types=attack_types, theme="fire")
        if sprite_result:
            frames = sprite_result.get("sprite", {}).get("frames", [])
            colors = sprite_result.get("sprite", {}).get("colors", {})
            print(f"  Frames: {len(frames)}, Colors: {list(colors.keys())}")
        else:
            print("  FAILED")

    # Test 3: Tiles
    print("\n--- Test 3: Generate 2 tiles (shadow theme) ---")
    tiles = await generate_tiles("shadow", 5, [], count=2)
    if tiles:
        for t in tiles:
            print(f"  {t.get('id')}: walkable={t.get('walkable')}, tags={t.get('tags', [])}")
    else:
        print("  FAILED")

    # Test 4: Layout
    print("\n--- Test 4: Layout (fire theme, difficulty 5) ---")
    available_monsters = [{"kind": design["kind"], "tags": design.get("tags", [])}] if design else []
    available_tiles = [{"id": t["id"], "walkable": t.get("walkable", False), "tags": t.get("tags", [])} for t in (tiles or [])]

    layout = await generate_layout(
        "fire", 5,
        available_tiles=available_tiles,
        available_monsters=available_monsters,
        new_tile_ids=[t["id"] for t in (tiles or [])],
        new_monster_kinds=[design["kind"]] if design else [],
    )
    if layout:
        print(f"  Name: {layout['name']}")
        print(f"  Tilemap: {len(layout['tilemap'])} rows")
        print(f"  Monster groups: {layout.get('monster_groups', [])}")
    else:
        print("  FAILED")

    # Test 5: Full orchestrated generate_room
    print("\n--- Test 5: Full generate_room orchestration ---")
    result = await generate_room(theme="ice", difficulty=6)
    if result:
        print(f"  Name: {result['name']}")
        print(f"  New monsters: {[m['kind'] for m in result.get('new_monsters', [])]}")
        print(f"  New tiles: {[t['id'] for t in result.get('new_tiles', [])]}")
        print(f"  Monster groups: {result.get('monster_groups', [])}")
    else:
        print("  FAILED")

    print(f"\n--- Usage stats ---")
    print(f"  Total calls: {usage_tracker.total_calls}")
    print(f"  Input tokens: {usage_tracker.total_input_tokens}")
    print(f"  Output tokens: {usage_tracker.total_output_tokens}")
    print(f"  Cache write tokens: {usage_tracker.total_cache_write_tokens}")
    print(f"  Cache read tokens: {usage_tracker.total_cache_read_tokens}")
    print(f"  Estimated cost: ${usage_tracker.estimated_cost():.4f}")


if __name__ == "__main__":
    asyncio.run(_test_standalone())
