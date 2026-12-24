"""
Content Viewer — Standalone dev tool for browsing/generating AI dungeon content.

Lightweight async HTTP server on port 8081. Serves a single-page app that can:
- Browse monster, tile, and room libraries as rendered thumbnails
- Inspect items (tags, stats, behavior, sprite data)
- Generate new rooms on demand with theme/difficulty controls
- Delete library items

Usage: python content_viewer.py
"""

import asyncio
import json
import os
import sys
from pathlib import Path

# Add project root to path
_PROJECT_ROOT = Path(__file__).parent.parent
sys.path.insert(0, str(_PROJECT_ROOT))

# Load .env file if present
_env_path = _PROJECT_ROOT / ".env"
if _env_path.exists():
    for line in _env_path.read_text().splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            key, _, val = line.partition("=")
            os.environ.setdefault(key.strip(), val.strip())

from server import ai_generator
from server.content_library import ContentLibrary, LibraryEntry

# ---------------------------------------------------------------------------
# Server log capture — ring buffer that the frontend can poll
# ---------------------------------------------------------------------------

import builtins
import time as _time
import traceback as _traceback
from collections import deque

_log_buffer: deque[dict] = deque(maxlen=200)
_log_id = 0
_real_print = builtins.print


def _add_log(level: str, msg: str):
    global _log_id
    _log_id += 1
    _log_buffer.append({
        "id": _log_id,
        "ts": _time.time(),
        "level": level,
        "msg": msg.rstrip(),
    })


def server_log(msg: str, level: str = "info"):
    """Log a message to both console and the web log buffer."""
    _add_log(level, msg)
    _real_print(msg)  # bypasses _patched_print, no double-log


def _patched_print(*args, **kwargs):
    """Intercept all print() calls and tee them to the log buffer."""
    # Determine if this is going to stderr
    file = kwargs.get("file", None)
    level = "error" if file is sys.stderr or file is sys.__stderr__ else "info"
    # Build the message the same way print would
    sep = kwargs.get("sep", " ")
    msg = sep.join(str(a) for a in args)
    if msg.strip():
        _add_log(level, msg)
    # Call real print
    _real_print(*args, **kwargs)


# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------

PORT = 8081
DATA_DIR = Path(__file__).parent.parent / "data"
PROJECT_ROOT = Path(__file__).parent.parent

from server.content_library import (
    MONSTER_LIBRARY_CAPACITY, TILE_LIBRARY_CAPACITY, ROOM_LIBRARY_CAPACITY,
)

MONSTER_CAPACITY = MONSTER_LIBRARY_CAPACITY
TILE_CAPACITY = TILE_LIBRARY_CAPACITY
ROOM_CAPACITY = ROOM_LIBRARY_CAPACITY

# ---------------------------------------------------------------------------
# Libraries — stored in game.content_libraries["d1"] (multi-dungeon structure)
# ---------------------------------------------------------------------------

from server.state import game

# Dungeon type this viewer operates on
DUNGEON_TYPE = "d1"

generate_lock = asyncio.Lock()


def _get_libs():
    """Return (monster_lib, tile_lib, room_lib) for the active dungeon type."""
    libs = game.content_libraries[DUNGEON_TYPE]
    return libs["monsters"], libs["tiles"], libs["rooms"]


def _get_deprecated():
    """Return the deprecated content dict for the active dungeon type."""
    return game.deprecated_content.setdefault(DUNGEON_TYPE, {"monsters": set(), "tiles": set()})


def load_libraries():
    from server.dungeon_content import load_precreated_content
    from server.rooms import load_dungeon_templates

    # Initialize libraries on the shared GameState singleton
    monster_lib = ContentLibrary("monster", MONSTER_CAPACITY)
    tile_lib = ContentLibrary("tile", TILE_CAPACITY)
    room_lib = ContentLibrary("room", ROOM_CAPACITY)
    game.content_libraries[DUNGEON_TYPE] = {
        "monsters": monster_lib,
        "tiles": tile_lib,
        "rooms": room_lib,
    }

    # Initialize deprecated content tracking
    game.deprecated_content.setdefault(DUNGEON_TYPE, {"monsters": set(), "tiles": set()})

    # Load dungeon templates (needed for room library entries)
    load_dungeon_templates("rooms/dungeon1", DUNGEON_TYPE)

    # Add permanent precreated content first
    load_precreated_content(
        monster_lib, tile_lib, room_lib,
        game.dungeon_templates.get(DUNGEON_TYPE, {}),
        special_rooms={"d1_boss", "d1_treasure"},
    )

    # Then load custom entries from JSON into remaining slots
    # Try d1-prefixed paths first, fall back to legacy paths
    for lib, d1_name, legacy_name in [
        (monster_lib, "d1_monster_library.json", "monster_library.json"),
        (tile_lib, "d1_tile_library.json", "tile_library.json"),
        (room_lib, "d1_room_library.json", "room_library.json"),
    ]:
        d1_path = DATA_DIR / d1_name
        legacy_path = DATA_DIR / legacy_name
        lib.load_custom(d1_path if d1_path.exists() else legacy_path)


def save_libraries():
    monster_lib, tile_lib, room_lib = _get_libs()
    monster_lib.save(DATA_DIR / "d1_monster_library.json")
    tile_lib.save(DATA_DIR / "d1_tile_library.json")
    room_lib.save(DATA_DIR / "d1_room_library.json")


# ---------------------------------------------------------------------------
# Route handlers
# ---------------------------------------------------------------------------

def handle_libraries():
    """Return JSON with stats + all real entries per library."""
    monster_lib, tile_lib, room_lib = _get_libs()
    deprecated = _get_deprecated()

    def lib_json(lib):
        return {
            "capacity": lib.capacity,
            "real_count": lib.real_count,
            "permanent_count": lib.permanent_count,
            "placeholder_count": lib.placeholder_count,
            "entries": [
                {
                    "id": e.id,
                    "tags": e.tags,
                    "created_at": e.created_at,
                    "data": e.data,
                    "permanent": e.permanent,
                }
                for e in lib.real_entries
            ],
        }

    # Build deprecated entries with ref counts
    dep_monsters = []
    for mid in deprecated["monsters"]:
        dep_monsters.append({
            "id": mid,
            "deprecated": True,
            "ref_count": _count_room_references(mid, "monster"),
        })

    dep_tiles = []
    for tid in deprecated["tiles"]:
        dep_tiles.append({
            "id": tid,
            "deprecated": True,
            "ref_count": _count_room_references(tid, "tile"),
        })

    result = {
        "monsters": lib_json(monster_lib),
        "tiles": lib_json(tile_lib),
        "rooms": lib_json(room_lib),
    }
    result["deprecated_monsters"] = dep_monsters
    result["deprecated_tiles"] = dep_tiles

    return json.dumps(result)


async def handle_generate(body: bytes) -> tuple[str, int]:
    """Generate a new room via AI and register results into libraries."""
    try:
        async with generate_lock:
            monster_lib, tile_lib, room_lib = _get_libs()
            deprecated = _get_deprecated()
            params = json.loads(body)
            theme = params.get("theme", "dungeon")
            difficulty = int(params.get("difficulty", 5))

            # Build existing content summaries (exclude deprecated)
            existing_monsters = [
                {"kind": e.id, "tags": e.tags}
                for e in monster_lib.real_entries
                if e.id not in deprecated["monsters"]
            ]
            existing_tiles = [
                {"id": e.id, "walkable": e.data.get("walkable", False), "tags": e.tags}
                for e in tile_lib.real_entries
                if e.id not in deprecated["tiles"]
            ]

            existing_room_names = [
                e.data.get("name", e.id) for e in room_lib.real_entries
            ]

            try:
                result = await ai_generator.generate_room(
                    theme=theme,
                    difficulty=difficulty,
                    existing_monsters=existing_monsters,
                    existing_tiles=existing_tiles,
                    monster_library_full=monster_lib.is_full,
                    tile_library_full=tile_lib.is_full,
                    existing_room_names=existing_room_names,
                    monster_library_count=monster_lib.real_count,
                    monster_library_capacity=monster_lib.capacity,
                    tile_library_count=tile_lib.real_count,
                    tile_library_capacity=tile_lib.capacity,
                )
            except Exception as e:
                tb = _traceback.format_exc()
                server_log(f"[VIEWER] Generation exception: {e}\n{tb}", "error")
                return json.dumps({"error": f"Exception: {e}"}), 500

            if result is None:
                server_log("[VIEWER] Generation returned None", "error")
                return json.dumps({"error": "Generation failed. See server log for details."}), 500

            # Register new monsters
            import time
            for m in result.get("new_monsters", []):
                entry = LibraryEntry(
                    id=m["kind"],
                    content_type="monster",
                    tags=m.get("tags", []),
                    created_at=time.time(),
                    data=m,
                )
                monster_lib.add(entry)

            # Register new tiles
            for t in result.get("new_tiles", []):
                entry = LibraryEntry(
                    id=t["id"],
                    content_type="tile",
                    tags=t.get("tags", []),
                    created_at=time.time(),
                    data=t,
                )
                tile_lib.add(entry)

            # Register the room itself
            room_name = result.get("name", "Unknown Room")
            room_id = room_name.lower().replace(" ", "_")
            # Deduplicate room ID
            base_id = room_id
            counter = 1
            while room_lib.get_by_id(room_id):
                counter += 1
                room_id = f"{base_id}_{counter}"

            room_entry = LibraryEntry(
                id=room_id,
                content_type="room",
                tags=[theme, f"difficulty_{difficulty}"],
                created_at=time.time(),
                data=result,
            )
            room_lib.add(room_entry)

            save_libraries()
            return json.dumps(result), 200
    except Exception as e:
        tb = _traceback.format_exc()
        server_log(f"[VIEWER] Unexpected error in handle_generate: {e}\n{tb}", "error")
        return json.dumps({"error": f"Unexpected error: {e}"}), 500


async def handle_generate_monster(body: bytes) -> tuple[str, int]:
    """Generate a single monster (sprite + behavior) and register it."""
    try:
        async with generate_lock:
            monster_lib, _, _ = _get_libs()
            deprecated = _get_deprecated()
            params = json.loads(body)
            theme = params.get("theme", "dungeon")
            difficulty = int(params.get("difficulty", 5))

            existing_monsters = [
                {"kind": e.id, "tags": e.tags}
                for e in monster_lib.real_entries
                if e.id not in deprecated["monsters"]
            ]

            # Step 1: Generate design (kind, tags, stats, behavior)
            design = await ai_generator.generate_monster_design(
                theme, difficulty, existing_monsters)
            if design is None:
                return json.dumps({"error": "Monster design generation failed"}), 500

            # Step 2: Generate sprite
            attack_types = [a.get("type", "") for a in design.get("behavior", {}).get("attacks", [])]
            sprite_data = await ai_generator.generate_monster_sprite(
                design["kind"],
                tags=design.get("tags"),
                attack_types=attack_types,
                theme=theme,
            )
            if sprite_data and isinstance(sprite_data.get("sprite"), dict):
                design["sprite"] = sprite_data["sprite"]
            else:
                return json.dumps({"error": f"Sprite generation failed for {design['kind']}"}), 500

            # Register
            import time
            entry = LibraryEntry(
                id=design["kind"],
                content_type="monster",
                tags=design.get("tags", []),
                created_at=time.time(),
                data=design,
            )
            monster_lib.add(entry)
            save_libraries()
            return json.dumps(design), 200
    except Exception as e:
        tb = _traceback.format_exc()
        server_log(f"[VIEWER] Monster generation error: {e}\n{tb}", "error")
        return json.dumps({"error": f"Exception: {e}"}), 500


async def handle_generate_layout(body: bytes) -> tuple[str, int]:
    """Generate just a layout using existing library content."""
    try:
        async with generate_lock:
            monster_lib, tile_lib, room_lib = _get_libs()
            deprecated = _get_deprecated()
            params = json.loads(body)
            theme = params.get("theme", "dungeon")
            difficulty = int(params.get("difficulty", 5))

            available_monsters = [
                {"kind": e.id, "tags": e.tags}
                for e in monster_lib.real_entries
                if e.id not in deprecated["monsters"]
            ]
            available_tiles = [
                {"id": e.id, "walkable": e.data.get("walkable", False), "tags": e.tags}
                for e in tile_lib.real_entries
                if e.id not in deprecated["tiles"]
            ]
            existing_room_names = [
                e.data.get("name", e.id) for e in room_lib.real_entries
            ]

            layout = await ai_generator.generate_layout(
                theme=theme,
                difficulty=difficulty,
                available_tiles=available_tiles,
                available_monsters=available_monsters,
                existing_room_names=existing_room_names,
            )
            if layout is None:
                return json.dumps({"error": "Layout generation failed"}), 500

            # Wrap as a room result for the preview to work
            # Convert AI's {"kind", "fraction"} to runtime {"kind", "count"}
            ai_groups = layout.get("monster_groups", [])
            monster_groups = [
                {"kind": g["kind"], "count": g["fraction"]}
                for g in ai_groups if isinstance(g, dict)
            ]
            result = {
                "name": layout["name"],
                "tilemap": layout["tilemap"],
                "new_tiles": [],
                "new_monsters": [],
                "monster_groups": monster_groups,
            }

            # Register as a room
            import time
            room_name = layout.get("name", "Unknown Room")
            room_id = room_name.lower().replace(" ", "_")
            base_id = room_id
            counter = 1
            while room_lib.get_by_id(room_id):
                counter += 1
                room_id = f"{base_id}_{counter}"

            room_entry = LibraryEntry(
                id=room_id,
                content_type="room",
                tags=[theme, f"difficulty_{difficulty}"],
                created_at=time.time(),
                data=result,
            )
            room_lib.add(room_entry)
            save_libraries()
            return json.dumps(result), 200
    except Exception as e:
        tb = _traceback.format_exc()
        server_log(f"[VIEWER] Layout generation error: {e}\n{tb}", "error")
        return json.dumps({"error": f"Exception: {e}"}), 500


async def handle_generate_tiles(body: bytes) -> tuple[str, int]:
    """Generate custom tiles and register them."""
    try:
        async with generate_lock:
            _, tile_lib, _ = _get_libs()
            deprecated = _get_deprecated()
            params = json.loads(body)
            theme = params.get("theme", "dungeon")
            difficulty = int(params.get("difficulty", 5))
            count = int(params.get("count", 2))

            existing_tiles = [
                {"id": e.id, "walkable": e.data.get("walkable", False), "tags": e.tags}
                for e in tile_lib.real_entries
                if e.id not in deprecated["tiles"]
            ]

            tiles = await ai_generator.generate_tiles(
                theme, difficulty, existing_tiles, count=count)
            if tiles is None:
                return json.dumps({"error": "Tile generation failed"}), 500

            import time
            for t in tiles:
                entry = LibraryEntry(
                    id=t["id"],
                    content_type="tile",
                    tags=t.get("tags", []),
                    created_at=time.time(),
                    data=t,
                )
                tile_lib.add(entry)
            save_libraries()
            return json.dumps({"tiles": tiles}), 200
    except Exception as e:
        tb = _traceback.format_exc()
        server_log(f"[VIEWER] Tile generation error: {e}\n{tb}", "error")
        return json.dumps({"error": f"Exception: {e}"}), 500


def _count_room_references(item_id: str, item_type: str) -> int:
    """Count how many rooms in the library reference a monster kind or tile ID."""
    _, _, room_lib = _get_libs()
    count = 0
    for entry in room_lib.real_entries:
        data = entry.data
        if item_type == "monster":
            found = False
            for p in data.get("monster_placements", []):
                if p["kind"] == item_id:
                    found = True
                    break
            if not found:
                for g in data.get("monster_groups", []):
                    if g["kind"] == item_id:
                        found = True
                        break
            if found:
                count += 1
        elif item_type == "tile":
            for row in data.get("tilemap", []):
                if item_id in row:
                    count += 1
                    break
    return count


def _cleanup_deprecated():
    """Remove any deprecated monsters/tiles that are no longer referenced."""
    deprecated = _get_deprecated()
    for mid in list(deprecated["monsters"]):
        if _count_room_references(mid, "monster") == 0:
            deprecated["monsters"].discard(mid)
            server_log(f"[VIEWER] Cleaned up deprecated monster '{mid}'")
    for tid in list(deprecated["tiles"]):
        if _count_room_references(tid, "tile") == 0:
            deprecated["tiles"].discard(tid)
            server_log(f"[VIEWER] Cleaned up deprecated tile '{tid}'")


def handle_delete(lib_type: str, item_id: str):
    """Delete an item from a library.

    Monsters/tiles: deprecated if still referenced by rooms, deleted if not.
    Rooms: deleted immediately, then deprecated monsters/tiles are cleaned up.
    Permanent items cannot be deleted.
    """
    monster_lib, tile_lib, room_lib = _get_libs()
    deprecated = _get_deprecated()
    lib_map = {"monster": monster_lib, "tile": tile_lib, "room": room_lib}
    lib = lib_map.get(lib_type)
    if not lib:
        return json.dumps({"error": f"Unknown library type: {lib_type}"}), 404

    entry = lib.get_by_id(item_id)
    if not entry:
        return json.dumps({"error": f"Item not found: {item_id}"}), 404
    if entry.permanent:
        return json.dumps({"error": f"Cannot delete permanent item: {item_id}"}), 403

    if lib_type in ("monster", "tile"):
        ref_count = _count_room_references(item_id, lib_type)
        deprecated_set = deprecated["monsters"] if lib_type == "monster" else deprecated["tiles"]
        lib.remove(item_id)
        if ref_count > 0:
            deprecated_set.add(item_id)
            server_log(f"[VIEWER] Deprecated {lib_type} '{item_id}' ({ref_count} room refs)")
        else:
            server_log(f"[VIEWER] Deleted {lib_type} '{item_id}'")
        save_libraries()
        return json.dumps({"ok": True, "deprecated": ref_count > 0, "ref_count": ref_count}), 200

    else:  # room
        lib.remove(item_id)
        save_libraries()
        _cleanup_deprecated()
        server_log(f"[VIEWER] Deleted room '{item_id}'")
        return json.dumps({"ok": True}), 200


def handle_usage():
    """Return API usage stats."""
    tracker = ai_generator.usage_tracker
    return json.dumps({
        "total_calls": tracker.total_calls,
        "input_tokens": tracker.total_input_tokens,
        "output_tokens": tracker.total_output_tokens,
        "estimated_cost_usd": round(tracker.estimated_cost(), 4),
        "session_calls": tracker.session_calls,
        "session_cost_usd": round(tracker.session_cost(), 4),
        "daily_calls": ai_generator.rate_limiter.daily_calls,
    })


def handle_logs(since_id: int = 0):
    """Return log entries newer than since_id."""
    snapshot = list(_log_buffer)
    entries = [e for e in snapshot if e["id"] > since_id]
    return json.dumps({"logs": entries})


def handle_get_settings():
    """Return current AI backend and model settings."""
    has_key = bool(os.environ.get("ANTHROPIC_API_KEY"))
    return json.dumps({
        "backend": ai_generator.AI_BACKEND,
        "model": ai_generator.ANTHROPIC_MODEL,
        "has_api_key": has_key,
    })


def handle_set_settings(body: bytes) -> tuple[str, int]:
    """Update AI backend and/or model settings."""
    try:
        params = json.loads(body)
    except json.JSONDecodeError:
        return json.dumps({"error": "Invalid JSON"}), 400

    VALID_MODELS = {
        "claude-haiku-5-5",
        "claude-sonnet-5-6",
        "claude-opus-5-6",
    }
    VALID_BACKENDS = {"cli", "api"}

    model = params.get("model")
    backend = params.get("backend")

    if model and model not in VALID_MODELS:
        return json.dumps({"error": f"Unknown model: {model}"}), 400
    if backend and backend not in VALID_BACKENDS:
        return json.dumps({"error": f"Unknown backend: {backend}"}), 400

    if backend == "api" and not os.environ.get("ANTHROPIC_API_KEY"):
        return json.dumps({"error": "Cannot use API backend — no ANTHROPIC_API_KEY set"}), 400

    if model:
        ai_generator.ANTHROPIC_MODEL = model
        server_log(f"[VIEWER] Model changed to {model}")
    if backend:
        ai_generator.AI_BACKEND = backend
        label = "CLI (subscription)" if backend == "cli" else "API (paid)"
        server_log(f"[VIEWER] Backend changed to {label}")

    return json.dumps({"ok": True, "model": ai_generator.ANTHROPIC_MODEL, "backend": ai_generator.AI_BACKEND}), 200


# ---------------------------------------------------------------------------
# Static file serving
# ---------------------------------------------------------------------------

STATIC_FILES = {
    "/tiles.js": ("client/tiles.js", "application/javascript"),
    "/sprites.js": ("client/sprites.js", "application/javascript"),
    "/sprite_data.js": ("client/sprite_data.js", "application/javascript"),
    "/art_data.js": ("client/art_data.js", "application/javascript"),
    "/art.js": ("client/art.js", "application/javascript"),
    "/sculpt.js": ("client/sculpt.js", "application/javascript"),
    "/scene.js": ("client/scene.js", "application/javascript"),
    "/art/characters.png": ("client/art/characters.png", "image/png"),
    "/art/monsters.png": ("client/art/monsters.png", "image/png"),
    "/art/textures.png": ("client/art/textures.png", "image/png"),
    "/art/scenery.png": ("client/art/scenery.png", "image/png"),
    "/art/items.png": ("client/art/items.png", "image/png"),
}

CONTENT_TYPES = {
    ".html": "text/html",
    ".js": "application/javascript",
    ".css": "text/css",
    ".json": "application/json",
}


def serve_file(path: str):
    """Read and return a static file."""
    path = path.split("?", 1)[0]  # sheets are requested with a ?v= cache tag
    if path in STATIC_FILES:
        filename, ctype = STATIC_FILES[path]
        filepath = PROJECT_ROOT / filename
    elif path == "/" or path == "":
        filepath = Path(__file__).parent / "content_viewer.html"
        ctype = "text/html"
    else:
        return None, None

    if filepath.exists():
        return filepath.read_bytes(), ctype
    return None, None


# ---------------------------------------------------------------------------
# HTTP server
# ---------------------------------------------------------------------------

async def handle_request(reader: asyncio.StreamReader, writer: asyncio.StreamWriter):
    """Minimal HTTP/1.1 request handler."""
    try:
        # Read request line
        request_line = await asyncio.wait_for(reader.readline(), timeout=5.0)
        if not request_line:
            writer.close()
            return

        request_line = request_line.decode("utf-8", errors="replace").strip()
        parts = request_line.split(" ")
        if len(parts) < 2:
            writer.close()
            return

        method = parts[0]
        path = parts[1]

        # Read headers
        content_length = 0
        while True:
            line = await asyncio.wait_for(reader.readline(), timeout=5.0)
            line = line.decode("utf-8", errors="replace").strip()
            if not line:
                break
            if line.lower().startswith("content-length:"):
                content_length = int(line.split(":", 1)[1].strip())

        # Read body if present
        body = b""
        if content_length > 0:
            body = await asyncio.wait_for(reader.readexactly(content_length), timeout=10.0)

        # Route dispatch
        status = 200
        content_type = "application/json"
        response_body = b""

        if method == "GET" and (path == "/" or path.split("?", 1)[0] in STATIC_FILES):
            data, ctype = serve_file(path)
            if data:
                content_type = ctype
                response_body = data
            else:
                status = 404
                response_body = b"Not Found"
                content_type = "text/plain"

        elif method == "GET" and path == "/api/libraries":
            response_body = handle_libraries().encode("utf-8")

        elif method == "GET" and path == "/api/usage":
            response_body = handle_usage().encode("utf-8")

        elif method == "GET" and path == "/api/settings":
            response_body = handle_get_settings().encode("utf-8")

        elif method == "POST" and path == "/api/settings":
            result, status = handle_set_settings(body)
            response_body = result.encode("utf-8")

        elif method == "GET" and path.startswith("/api/logs"):
            # Parse ?since=N query param
            since_id = 0
            if "?" in path:
                from urllib.parse import parse_qs, urlparse
                qs = parse_qs(urlparse(path).query)
                since_id = int(qs.get("since", [0])[0])
            response_body = handle_logs(since_id).encode("utf-8")

        elif method == "POST" and path == "/api/generate":
            result, status = await handle_generate(body)
            response_body = result.encode("utf-8")

        elif method == "POST" and path == "/api/generate/layout":
            result, status = await handle_generate_layout(body)
            response_body = result.encode("utf-8")

        elif method == "POST" and path == "/api/generate/monster":
            result, status = await handle_generate_monster(body)
            response_body = result.encode("utf-8")

        elif method == "POST" and path == "/api/generate/tiles":
            result, status = await handle_generate_tiles(body)
            response_body = result.encode("utf-8")

        elif method == "DELETE" and path.startswith("/api/"):
            # Parse /api/{type}/{id}
            api_parts = path[5:].split("/", 1)
            if len(api_parts) == 2:
                lib_type, item_id = api_parts
                # URL-decode the item_id
                from urllib.parse import unquote
                item_id = unquote(item_id)
                result, status = handle_delete(lib_type, item_id)
                response_body = result.encode("utf-8")
            else:
                status = 400
                response_body = b'{"error": "Bad request"}'

        elif method == "OPTIONS":
            status = 204
            response_body = b""
            content_type = "text/plain"

        else:
            status = 404
            response_body = b'{"error": "Not found"}'

        # Build response
        status_text = {200: "OK", 204: "No Content", 400: "Bad Request", 404: "Not Found", 500: "Internal Server Error"}.get(status, "OK")
        header = (
            f"HTTP/1.1 {status} {status_text}\r\n"
            f"Content-Type: {content_type}\r\n"
            f"Content-Length: {len(response_body)}\r\n"
            f"Access-Control-Allow-Origin: *\r\n"
            f"Access-Control-Allow-Methods: GET, POST, DELETE, OPTIONS\r\n"
            f"Access-Control-Allow-Headers: Content-Type\r\n"
            f"Connection: close\r\n"
            f"\r\n"
        )
        writer.write(header.encode("utf-8"))
        writer.write(response_body)
        await writer.drain()

    except Exception as e:
        print(f"[VIEWER] Request error: {e}")
    finally:
        writer.close()


async def main():
    builtins.print = _patched_print
    load_libraries()
    ai_generator.init()

    monster_lib, tile_lib, room_lib = _get_libs()
    print(f"Content Viewer starting on http://localhost:{PORT}")
    print(f"  Monster library: {monster_lib.real_count}/{monster_lib.capacity}")
    print(f"  Tile library:    {tile_lib.real_count}/{tile_lib.capacity}")
    print(f"  Room library:    {room_lib.real_count}/{room_lib.capacity}")

    backend = ai_generator.AI_BACKEND
    if backend == "cli":
        print(f"  Backend: CLI (uses your Claude subscription)")
    elif backend != "api":
        print(f"  Backend: {backend} (can't generate content — generation disabled)")
    else:
        has_key = bool(os.environ.get("ANTHROPIC_API_KEY"))
        print(f"  Backend: API ({'key set' if has_key else 'NO KEY — generation disabled'})")
    print()

    server = await asyncio.start_server(handle_request, "127.0.0.1", PORT)
    async with server:
        await server.serve_forever()


if __name__ == "__main__":
    asyncio.run(main())
