"""
MUD Server — Zelda-style multiplayer online dungeon.

Run with: python mud_server.py
Then open http://localhost:8080 in your browser.
"""

import asyncio
import base64
import hmac
import json
import os
import re
import time
import sys
import traceback
from http import HTTPStatus
from pathlib import Path

# Load .env file if present (before any server imports that read env vars)
_env_path = Path(__file__).parent / ".env"
if _env_path.exists():
    for _line in _env_path.read_text().splitlines():
        _line = _line.strip()
        if _line and not _line.startswith("#") and "=" in _line:
            _key, _, _val = _line.partition("=")
            os.environ.setdefault(_key.strip(), _val.strip())

import websockets
from websockets.asyncio.server import serve
from websockets.datastructures import Headers
from websockets.http11 import Response
import websockets.http11 as _http11

# websockets >= 13 hard-rejects any HTTP method other than GET inside
# http11.Request.parse() — before our process_request() callback ever runs.
# The game muxes a small admin HTTP API onto the WebSocket port, and
# /clear-log is intentionally POST-only (destructive, admin-auth gated). We
# install a lenient request parser that also accepts POST and stashes the
# method on the Request so process_request() can enforce POST where needed.
# (Replaces the websockets-12 read_http_request() override on the old
# _GameServerProtocol subclass.)
def _parse_request_allowing_post(cls, read_line):
    request_line = yield from _http11.parse_line(read_line)
    try:
        method, raw_path, protocol = request_line.split(b" ", 2)
    except ValueError:
        raise ValueError(f"invalid HTTP request line: {request_line!r}") from None
    if protocol != b"HTTP/1.1":
        raise ValueError(f"unsupported protocol; expected HTTP/1.1: {request_line!r}")
    if method not in (b"GET", b"POST"):
        raise ValueError(f"unsupported HTTP method; expected GET or POST; got {method!r}")
    path = raw_path.decode("ascii", "surrogateescape")
    headers = yield from _http11.parse_headers(read_line)
    # Unlike the stock GET-only parser, we don't reject request bodies: a POST
    # (e.g. /clear-log) may carry one. process_request() always responds and the
    # connection is then closed, so any unread body is discarded harmlessly.
    request = cls(path, headers)
    request.method = method.decode()
    return request

_http11.Request.parse = classmethod(_parse_request_allowing_post)

from server import behavior_engine
from server.state import game
from server.constants import DEBUG_MODE, STARTING_ROOM, PLAYER_MAX_HP
from server.models import Player
from server import log
from server.net import send_to, player_info
from server.rooms import load_room_files, load_dungeon_templates
from server.lifecycle import (
    on_player_enter_room, on_player_leave_room, send_room_enter,
    broadcast_dungeon_player_positions,
)
from server.combat import game_tick, flush_messages
from server.debug_monsters import auto_register_debug_monsters
from server.npc_chat import clear_player_history, register_town_guard, warmup_npc_model
from server.dungeon_content import register_precreated_types, load_precreated_content
from server.dungeons import load_deprecation_timestamp, load_deprecated_sets, get_dungeon_for_room
from server.dungeon_types import DUNGEON_TYPES
from server.content_library import ContentLibrary, MONSTER_LIBRARY_CAPACITY, TILE_LIBRARY_CAPACITY, ROOM_LIBRARY_CAPACITY
from server.validation import register_monster_type, register_tile_type
from server.ai_generator import rate_limiter, usage_tracker, AI_BACKEND, ANTHROPIC_MODEL


# ---------------------------------------------------------------------------
# Stdout capture — safety net for stray print() from libraries/tracebacks.
# All intentional logging goes through server.log; this catches the rest.
# ---------------------------------------------------------------------------

_log_tasks = set()  # prevent GC of fire-and-forget log-broadcast tasks


async def _safe_log_send(ws, msg):
    """Send a log message to a single websocket, swallowing errors."""
    try:
        await ws.send(msg)
    except Exception:
        pass


class _LogBroadcaster:
    """Wraps sys.stdout to broadcast stray print() output to debug clients
    and write it to the server log file."""

    def __init__(self, original):
        self._original = original
        self._buf = ""

    def write(self, text):
        self._original.write(text)
        self._buf += text
        while "\n" in self._buf:
            line, self._buf = self._buf.split("\n", 1)
            if line.strip():
                self._broadcast(line)
                self._write_file(line)

    def _write_file(self, line):
        """Append stray stdout lines to the server log file."""
        try:
            log._write_file(f"[{log._timestamp()}] [STDOUT] {line}")
        except Exception:
            pass

    def _broadcast(self, line):
        if not game.players:
            return
        try:
            loop = asyncio.get_event_loop()
            if loop.is_running():
                msg = json.dumps({"type": "server_log", "text": line})
                for p in list(game.players.values()):
                    try:
                        task = asyncio.ensure_future(_safe_log_send(p.ws, msg))
                        _log_tasks.add(task)
                        task.add_done_callback(_log_tasks.discard)
                    except Exception:
                        pass
        except RuntimeError:
            pass

    def flush(self):
        self._original.flush()

    def __getattr__(self, name):
        return getattr(self._original, name)

if DEBUG_MODE:
    sys.stdout = _LogBroadcaster(sys.stdout)


# ---------------------------------------------------------------------------
# Login name validation
# ---------------------------------------------------------------------------

# Allow unicode letters, digits, underscores, spaces, hyphens, apostrophes.
# Reject control chars, HTML-special chars, emoji, and other symbols.
_VALID_NAME_RE = re.compile(r"^[\w '-]+$", re.UNICODE)
# \w matches [a-zA-Z0-9_] plus unicode letters/digits.
# We also allow space, apostrophe, and hyphen for names like "O'Brien" or "Mary Jane".

def _validate_login_name(name: str) -> str | None:
    """Return an error message if the name is invalid, or None if it's OK."""
    if not name:
        return "Name cannot be empty."
    if not _VALID_NAME_RE.match(name):
        return "Name can only contain letters, numbers, spaces, hyphens, apostrophes, and underscores."
    if name.startswith((" ", "-", "'")) or name.endswith((" ", "-", "'")):
        return "Name cannot start or end with a space, hyphen, or apostrophe."
    if "  " in name:
        return "Name cannot contain consecutive spaces."
    return None

# ---------------------------------------------------------------------------
# Connection lifecycle
# ---------------------------------------------------------------------------

async def handle_connection(websocket):
    player = None
    connect_time = time.time()
    remote = websocket.remote_address
    addr = f"{remote[0]}:{remote[1]}" if remote else "unknown"
    # Clients connect directly to Python (the WebSocket bypasses nginx), so the
    # socket peer address is the authoritative source IP. X-Forwarded-For is
    # attacker-controlled here — log it only, clearly labeled as unverified.
    headers = websocket.request.headers if websocket.request is not None else {}
    real_ip = addr
    xff = headers.get("X-Forwarded-For", "")
    user_agent = headers.get("User-Agent", "unknown")
    ua_short = user_agent[:80]
    xff_note = f" XFF(unverified): {xff}" if xff else ""
    log.debug(f"[CONN] New connection from {real_ip}{xff_note} (UA: {ua_short})")
    try:
        raw = await websocket.recv()
        data = json.loads(raw)
        if data.get("type") != "login":
            log.debug(f"[CONN] {addr} sent non-login first message, dropping")
            return

        name = data.get("name", "").strip()[:20]
        desc = data.get("description", "").strip()[:80]

        # Debug auto-login: assign debugN name if none provided
        if DEBUG_MODE and not name:
            existing = {p.name for p in game.players.values()}
            n = 1
            while f"debug{n}" in existing:
                n += 1
            name = f"debug{n}"

        name_error = _validate_login_name(name)
        if name_error:
            await websocket.send(json.dumps({"type": "error", "text": name_error}))
            return

        if any(p.name.lower() == name.lower() for p in game.players.values()):
            await websocket.send(json.dumps({"type": "error", "text": "That name is already taken."}))
            return

        color_index = game.next_color_index
        game.next_color_index = (game.next_color_index + 1) % 6

        player = Player(websocket, name, desc or "A mysterious stranger.", color_index)
        spawn = game.rooms[STARTING_ROOM]["spawn_points"]["default"]
        player.avatar.x, player.avatar.y = float(spawn[0]), float(spawn[1])
        player.avatar.last_reported_x = player.avatar.x
        player.avatar.last_reported_y = player.avatar.y
        game.players[websocket] = player
        log.event("JOIN", f"{name} ({player.description}) from {addr}")
        warmup_npc_model()

        login_msg = {"type": "login_ok", "name": name, "color_index": color_index, "hp": PLAYER_MAX_HP, "max_hp": PLAYER_MAX_HP}
        if DEBUG_MODE:
            login_msg["debug_mode"] = True
            login_msg["builtin_tile_ids"] = sorted(game.builtin_tile_ids)
            player.grant_flag("has_sword")
            player.grant_flag("has_lantern")
            player.grant_flag("invulnerable")
        await send_to(player, login_msg)
        if DEBUG_MODE:
            await send_to(player, {"type": "item_obtained", "item_type": "sword", "item_name": "Sword"})
            await send_to(player, {"type": "item_obtained", "item_type": "lantern", "item_name": "Magic Lantern"})

        # Room entry — use sync lifecycle with message batching
        on_player_enter_room(player.room)
        login_msgs = []
        send_room_enter(player, login_msgs)
        login_msgs.append(("broadcast", player.room,
                           {"type": "player_entered", **player_info(player)}, websocket))
        await flush_messages(login_msgs)

        # Message loop — all game logic is queued for the tick loop
        async for raw in websocket:
            try:
                data = json.loads(raw)
                msg_type = data.get("type")
                if msg_type == "ping":
                    pong = {"type": "pong"}
                    if "ct" in data:
                        pong["ct"] = data["ct"]  # echo client timestamp for RTT measurement
                    await player.ws.send(json.dumps(pong))
                elif msg_type in ("player_input", "player_state", "chat", "unlock_door", "respawn_request", "draw_tile", "tweak", "tweak_monster"):
                    player.command_queue.append((msg_type, data))
            except json.JSONDecodeError:
                log.debug(f"[WARN] {name}: bad JSON: {raw[:200]}")
            except websockets.ConnectionClosed:
                raise  # re-raise so the outer handler logs it
            except Exception as e:
                log.debug(f"[ERROR] {name}: message handler error: {type(e).__name__}: {e}")

    except websockets.ConnectionClosed as e:
        reason = (f"code={e.rcvd.code} reason='{e.rcvd.reason}'"
                  if e.rcvd is not None else "no close frame")
        who = player.name if player else addr
        duration = time.time() - connect_time
        log.event("DISCONNECT", f"{who} — {reason} — {duration:.0f}s (IP: {real_ip}, UA: {ua_short})")
    except Exception as e:
        who = player.name if player else addr
        duration = time.time() - connect_time
        log.event("ERROR", f"{who} — {type(e).__name__}: {e} — {duration:.0f}s")
    finally:
        if player and websocket in game.players:
            leaving_room = player.room
            del game.players[websocket]
            log.event("LEAVE", player.name)
            clear_player_history(player.name)
            disc_msgs = []

            # Clean up tombstone if this player had one
            if player.name in game.tombstones:
                ts = game.tombstones.pop(player.name)
                if ts.reviver:
                    disc_msgs.append(("send", ts.reviver, {"type": "revival_cancelled"}))
                disc_msgs.append(("broadcast", ts.room_id, {
                    "type": "tombstone_removed", "name": player.name,
                }, None))

            # Clean up spectate state if this player was spectating
            from server.combat import _stop_spectating
            _stop_spectating(player)
            # If anyone was spectating this player, re-evaluate their target
            from server.combat import _check_spectate_needed
            for sp in list(game.players.values()):
                if sp.dead and sp.spectating == player.name:
                    _check_spectate_needed(sp, disc_msgs)

            # Cancel any revival this player was channeling
            for ts in game.tombstones.values():
                if ts.reviver is player:
                    ts.reviver = None
                    ts.revival_start_time = 0.0
                    disc_msgs.append(("send", ts.player, {"type": "revival_cancelled"}))
                    disc_msgs.append(("broadcast", ts.room_id, {
                        "type": "revival_cancelled", "target": ts.name,
                    }, None))
                    break

            # Clean up gauntlet session if player was in one
            if leaving_room.startswith("gauntlet_"):
                from server.gauntlet import on_gauntlet_exit
                on_gauntlet_exit(player.name)

            disc_msgs.append(("broadcast", leaving_room,
                              {"type": "player_left", "name": player.name}, None))
            on_player_leave_room(leaving_room, disc_msgs)
            # Update compass minimap for remaining dungeon players
            dungeon_inst = get_dungeon_for_room(leaving_room)
            if dungeon_inst:
                broadcast_dungeon_player_positions(dungeon_inst, player, disc_msgs)
            await flush_messages(disc_msgs)


# ---------------------------------------------------------------------------
# HTTP server for client files
# ---------------------------------------------------------------------------

ROOT_DIR = Path(__file__).parent

STATIC_FILES = {
    "/":            ("client/client.html", "text/html; charset=utf-8"),
    "/index.html":  ("client/client.html", "text/html; charset=utf-8"),
    "/ost":         ("client/ost.html",    "text/html; charset=utf-8"),
    # OST PWA (offline "Store locally") assets
    "/sw.js":       ("client/sw.js",       "application/javascript; charset=utf-8"),
    "/manifest.json": ("client/manifest.json", "application/manifest+json"),
    "/icon-192.png": ("client/icon-192.png", "image/png"),
    "/icon-512.png": ("client/icon-512.png", "image/png"),
    "/apple-touch-icon.png": ("client/apple-touch-icon.png", "image/png"),
    "/game_state.js": ("client/game_state.js", "application/javascript; charset=utf-8"),
    "/tweak.js":    ("client/tweak.js",    "application/javascript; charset=utf-8"),
    # Sprite sheets, atlas and scene painter (see tools/art/)
    "/art_data.js": ("client/art_data.js", "application/javascript; charset=utf-8"),
    "/art.js":      ("client/art.js",      "application/javascript; charset=utf-8"),
    "/sculpt.js":   ("client/sculpt.js",   "application/javascript; charset=utf-8"),
    "/scene.js":    ("client/scene.js",    "application/javascript; charset=utf-8"),
    "/art/characters.png": ("client/art/characters.png", "image/png"),
    "/art/monsters.png":   ("client/art/monsters.png",   "image/png"),
    "/art/textures.png":   ("client/art/textures.png",   "image/png"),
    "/art/scenery.png":    ("client/art/scenery.png",    "image/png"),
    "/art/items.png":      ("client/art/items.png",      "image/png"),
    "/art/jersey10.woff2":     ("client/art/jersey10.woff2",     "font/woff2"),
    "/art/jersey10-ext.woff2": ("client/art/jersey10-ext.woff2", "font/woff2"),
    "/title.js":    ("client/title.js",    "application/javascript; charset=utf-8"),
    "/sprite_data.js": ("client/sprite_data.js", "application/javascript; charset=utf-8"),
    "/sprites.js":  ("client/sprites.js",  "application/javascript; charset=utf-8"),
    "/tiles.js":    ("client/tiles.js",    "application/javascript; charset=utf-8"),
    "/music.js":    ("client/music.js",    "application/javascript; charset=utf-8"),
    "/renderer.js": ("client/renderer.js", "application/javascript; charset=utf-8"),
    "/fx.js":       ("client/fx.js",       "application/javascript; charset=utf-8"),
    "/net.js":      ("client/net.js",      "application/javascript; charset=utf-8"),
    "/input.js":    ("client/input.js",    "application/javascript; charset=utf-8"),
    # Menu music
    "/music_menu.mp3":         ("audio/music/other/menu.mp3", "audio/mpeg"),
    # Overworld music
    "/music.mp3":              ("audio/music/overworld/village.mp3", "audio/mpeg"),
    "/music_tavern.mp3":       ("audio/music/overworld/tavern.mp3", "audio/mpeg"),
    "/music_chapel.mp3":       ("audio/music/overworld/chapel.mp3", "audio/mpeg"),
    "/music_overworld.mp3":    ("audio/music/overworld/overworld.mp3", "audio/mpeg"),
    "/music_cave_marbles.mp3": ("audio/music/overworld/cave_marbles.mp3", "audio/mpeg"),
    "/music_castle_ruins.mp3": ("audio/music/overworld/castle_ruins.mp3", "audio/mpeg"),
    # Dungeon 1 music
    "/music_dungeon2.mp3":     ("audio/music/dungeon1/dungeon_b.mp3", "audio/mpeg"),
    "/music_dungeon4.mp3":     ("audio/music/dungeon1/dungeon_d.mp3", "audio/mpeg"),
    "/music_dungeon5.mp3":     ("audio/music/dungeon1/dungeon_e.mp3", "audio/mpeg"),
    "/music_dungeon6.mp3":     ("audio/music/dungeon1/dungeon_f.mp3", "audio/mpeg"),
    "/music_boss1.mp3":        ("audio/music/dungeon1/boss1.mp3", "audio/mpeg"),
    "/music_boss1_choir.mp3":  ("audio/music/dungeon1/boss1_choir.mp3", "audio/mpeg"),
    "/music_boss2.mp3":        ("audio/music/dungeon1/boss2.mp3", "audio/mpeg"),
    "/music_boss2_choir.mp3":  ("audio/music/dungeon1/boss2_choir.mp3", "audio/mpeg"),
    "/music_boss3.mp3":        ("audio/music/dungeon1/boss3.mp3", "audio/mpeg"),
    "/music_boss3_choir.mp3":  ("audio/music/dungeon1/boss3_choir.mp3", "audio/mpeg"),
    # Dungeon 2 (water temple) music
    "/music_watertemple1.mp3":       ("audio/music/dungeon2/watertemple_a.mp3", "audio/mpeg"),
    "/music_watertemple2.mp3":       ("audio/music/dungeon2/watertemple_b.mp3", "audio/mpeg"),
    "/music_watertemple3.mp3":       ("audio/music/dungeon2/watertemple_c.mp3", "audio/mpeg"),
    "/music_watertemple_boss1.mp3":  ("audio/music/dungeon2/watertemple_boss1.mp3", "audio/mpeg"),
    "/music_watertemple_boss1_choir.mp3": ("audio/music/dungeon2/watertemple_boss1_choir.mp3", "audio/mpeg"),
    "/music_watertemple_boss2.mp3":  ("audio/music/dungeon2/watertemple_boss2.mp3", "audio/mpeg"),
    "/music_watertemple_boss2_choir.mp3": ("audio/music/dungeon2/watertemple_boss2_choir.mp3", "audio/mpeg"),
    # Dungeon 3 (desert tomb) music
    "/music_desert_a.mp3":     ("audio/music/dungeon3/desert_a.mp3", "audio/mpeg"),
    "/music_desert_b.mp3":     ("audio/music/dungeon3/desert_b.mp3", "audio/mpeg"),
    "/music_desert_c.mp3":     ("audio/music/dungeon3/desert_c.mp3", "audio/mpeg"),
    "/music_desert_d.mp3":     ("audio/music/dungeon3/desert_d.mp3", "audio/mpeg"),
    "/music_desert_boss1.mp3":       ("audio/music/dungeon3/desert_boss1.mp3", "audio/mpeg"),
    "/music_desert_boss1_choir.mp3": ("audio/music/dungeon3/desert_boss1_choir.mp3", "audio/mpeg"),
    "/music_desert_boss2.mp3":       ("audio/music/dungeon3/desert_boss2.mp3", "audio/mpeg"),
    "/music_desert_boss2_choir.mp3": ("audio/music/dungeon3/desert_boss2_choir.mp3", "audio/mpeg"),
    # Sound effects (AI-generated WAV)
    "/sfx_sword_slash.wav":     ("audio/sfx/combat/sword_slash.wav", "audio/wav"),
    "/sfx_sword_hit.wav":       ("audio/sfx/combat/sword_hit.wav", "audio/wav"),
    "/sfx_sword_hit_flesh.wav": ("audio/sfx/combat/sword_hit_flesh.wav", "audio/wav"),
    "/sfx_player_hurt.wav":     ("audio/sfx/combat/player_hurt.wav", "audio/wav"),
    "/sfx_monster_death.wav":   ("audio/sfx/combat/monster_death.wav", "audio/wav"),
    "/sfx_boss_roar.wav":       ("audio/sfx/combat/boss_roar.wav", "audio/wav"),
    "/sfx_player_death.wav":    ("audio/sfx/combat/player_death.wav", "audio/wav"),
    "/sfx_revival_success.wav": ("audio/sfx/combat/revival_success.wav", "audio/wav"),
    "/sfx_door_open.wav":       ("audio/sfx/environment/door_open.wav", "audio/wav"),
    "/sfx_door_locked.wav":     ("audio/sfx/environment/door_locked.wav", "audio/wav"),
    "/sfx_footstep_grass.wav":  ("audio/sfx/environment/footstep_grass.wav", "audio/wav"),
    "/sfx_footstep_stone.wav":  ("audio/sfx/environment/footstep_stone.wav", "audio/wav"),
    "/sfx_water_splash.wav":    ("audio/sfx/environment/water_splash.wav", "audio/wav"),
    "/sfx_portal_enter.wav":    ("audio/sfx/environment/portal_enter.wav", "audio/wav"),
    "/sfx_chest_open.wav":      ("audio/sfx/items/chest_open.wav", "audio/wav"),
    "/sfx_key_pickup.wav":      ("audio/sfx/items/key_pickup.wav", "audio/wav"),
    "/sfx_item_pickup.wav":     ("audio/sfx/items/item_pickup.wav", "audio/wav"),
    "/sfx_npc_chat_open.wav":   ("audio/sfx/ui/npc_chat_open.wav", "audio/wav"),
    "/sfx_stairs_up.wav":       ("audio/sfx/environment/stairs_up.wav", "audio/wav"),
    "/sfx_stairs_down.wav":     ("audio/sfx/environment/stairs_down.wav", "audio/wav"),
}


# Captured at module load — slightly earlier than actual server listen, but close enough for debug
_server_start_time = time.time()


def _build_library_stats() -> dict:
    """Assemble a JSON-serializable snapshot of library composition and API usage."""
    # -- Server info --
    server_info = {
        "uptime_seconds": round(time.time() - _server_start_time),
        "players_online": len(game.players),
        "active_dungeons": sorted(game.active_dungeons.keys()),
        "debug_mode": DEBUG_MODE,
    }

    # -- Per-dungeon library composition --
    libraries = {}
    for type_id, libs in sorted(game.content_libraries.items()):
        type_libs = {}
        for lib_name in ("rooms", "monsters", "tiles"):
            lib = libs.get(lib_name)
            if lib:
                type_libs[lib_name] = {
                    "capacity": lib.capacity,
                    "real": lib.real_count,
                    "permanent": lib.permanent_count,
                    "custom": lib.custom_count,
                    "placeholders": lib.placeholder_count,
                }
        libraries[type_id] = type_libs

    # -- Deprecated content counts --
    deprecated = {}
    for type_id, dep in sorted(game.deprecated_content.items()):
        deprecated[type_id] = {
            "monsters": len(dep.get("monsters", set())),
            "tiles": len(dep.get("tiles", set())),
        }

    # -- API usage --
    api_usage = {
        "backend": AI_BACKEND,
        "model": ANTHROPIC_MODEL,
        "rate_limit": {
            "per_minute": rate_limiter.per_minute,
            "per_day": rate_limiter.per_day,
            "daily_calls_used": rate_limiter.daily_calls,
        },
        "tokens": {
            "total_input": usage_tracker.total_input_tokens,
            "total_output": usage_tracker.total_output_tokens,
            "total_cache_write": usage_tracker.total_cache_write_tokens,
            "total_cache_read": usage_tracker.total_cache_read_tokens,
            "total_calls": usage_tracker.total_calls,
            "estimated_cost_usd": round(usage_tracker.estimated_cost(), 4),
        },
        "session": {
            "input": usage_tracker.session_input_tokens,
            "output": usage_tracker.session_output_tokens,
            "cache_write": usage_tracker.session_cache_write_tokens,
            "cache_read": usage_tracker.session_cache_read_tokens,
            "calls": usage_tracker.session_calls,
            "estimated_cost_usd": round(usage_tracker.session_cost(), 4),
        },
    }

    return {
        "server": server_info,
        "libraries": libraries,
        "deprecated": deprecated,
        "api_usage": api_usage,
    }


def _http_response(status, body: bytes | str = b"", content_type="text/plain; charset=utf-8", extra_headers=None):
    """Build a websockets HTTP Response (used by process_request to serve files
    and admin endpoints instead of upgrading to a WebSocket)."""
    if isinstance(body, str):
        body = body.encode()
    status = HTTPStatus(status)
    headers = Headers()
    headers["Content-Type"] = content_type
    headers["Content-Length"] = str(len(body))
    for key, value in (extra_headers or []):
        headers[key] = value
    return Response(status.value, status.phrase, headers, body)


def _parse_range(range_header: str, total: int):
    """Parse a single-range 'Range: bytes=' header per RFC 7233.

    Returns a (start, end) inclusive tuple, ``None`` if the range is
    syntactically valid but unsatisfiable (caller should 416), or the string
    ``"invalid"`` if the header is malformed / unsupported (caller should
    ignore it and serve the full 200 body).
    """
    spec = range_header[6:].strip()  # strip "bytes="
    # Multi-range and syntactically broken specs: ignore, serve full body.
    if "," in spec or "-" not in spec:
        return "invalid"
    start_str, _, end_str = spec.partition("-")
    start_str, end_str = start_str.strip(), end_str.strip()
    try:
        if not start_str:
            # Suffix range: "bytes=-N" -> last N bytes.
            if not end_str:
                return "invalid"
            suffix = int(end_str)
            if suffix <= 0:
                return None  # unsatisfiable
            start = max(0, total - suffix)
            end = total - 1
        else:
            start = int(start_str)
            end = int(end_str) if end_str else total - 1
            end = min(end, total - 1)
    except ValueError:
        return "invalid"
    if total == 0 or start < 0 or start > end or start >= total:
        return None  # unsatisfiable
    return (start, end)


def _check_admin_auth(request_headers):
    """Validate Basic Auth against ADMIN_PASSWORD. Returns None on success, or an HTTP error Response."""
    admin_pw = os.environ.get("ADMIN_PASSWORD", "")
    if not admin_pw:
        return _http_response(HTTPStatus.NOT_FOUND, "Not Found")
    auth = request_headers.get("Authorization", "")
    unauthorized = lambda: _http_response(
        HTTPStatus.UNAUTHORIZED, "Unauthorized",
        extra_headers=[("WWW-Authenticate", 'Basic realm="Admin"')])
    if not auth.startswith("Basic "):
        return unauthorized()
    try:
        provided = base64.b64decode(auth[6:]).decode()
    except Exception:
        return unauthorized()
    if not hmac.compare_digest(provided, f"admin:{admin_pw}"):
        return unauthorized()
    return None


def process_request(connection, request):
    """Route HTTP requests during the opening handshake (websockets asyncio API).

    Returning a Response serves plain HTTP (static files + admin endpoints);
    returning None lets the WebSocket handshake proceed. The request method is
    stashed on the Request by our lenient parser above (GET fallback is safe).
    """
    path = request.path.split("?")[0]  # strip query string (cache-busting support)
    request_headers = request.headers
    method = getattr(request, "method", "GET")
    if path == "/ws":
        return None  # proceed with the WebSocket handshake
    if path == "/get-log":
        auth_err = _check_admin_auth(request_headers)
        if auth_err:
            return auth_err
        body = game.log_file.read_bytes() if game.log_file.exists() else b""
        return _http_response(HTTPStatus.OK, body)
    if path == "/clear-log":
        if method != "POST":
            return _http_response(HTTPStatus.METHOD_NOT_ALLOWED, "Use POST for /clear-log",
                                  extra_headers=[("Allow", "POST")])
        auth_err = _check_admin_auth(request_headers)
        if auth_err:
            return auth_err
        game.log_file.write_text("", encoding="utf-8")
        return _http_response(HTTPStatus.OK, "Log cleared.")
    if path == "/admin/library-stats":
        auth_err = _check_admin_auth(request_headers)
        if auth_err:
            return auth_err
        try:
            body = json.dumps(_build_library_stats(), indent=2).encode()
        except Exception as e:
            body = json.dumps({"error": str(e)}).encode()
        return _http_response(HTTPStatus.OK, body, "application/json")
    if path in STATIC_FILES:
        filename, content_type = STATIC_FILES[path]
        file_path = ROOT_DIR / filename
        is_audio = content_type.startswith("audio/")
        range_header = request_headers.get("Range", "")

        # Range requests (audio seeking): read only the requested slice off disk
        # instead of loading the whole (multi-MB) file into memory.
        if is_audio and range_header.startswith("bytes="):
            try:
                total = file_path.stat().st_size
            except OSError:
                return _http_response(HTTPStatus.NOT_FOUND, "Not Found")
            parsed = _parse_range(range_header, total)
            if parsed is None:
                return _http_response(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE, b"",
                                      extra_headers=[("Content-Range", f"bytes */{total}")])
            if parsed != "invalid":
                start, end = parsed
                try:
                    with open(file_path, "rb") as f:
                        f.seek(start)
                        chunk = f.read(end - start + 1)
                except OSError:
                    return _http_response(HTTPStatus.NOT_FOUND, "Not Found")
                return _http_response(HTTPStatus.PARTIAL_CONTENT, chunk, content_type, extra_headers=[
                    ("Accept-Ranges", "bytes"),
                    ("Content-Range", f"bytes {start}-{end}/{total}"),
                ])
            # Malformed Range header — fall through and serve the full body.

        try:
            body = file_path.read_bytes()
        except OSError:
            return _http_response(HTTPStatus.NOT_FOUND, "Not Found")
        # Inject debug flag into HTML so client can auto-login
        if DEBUG_MODE and filename.endswith(".html"):
            body = body.replace(b"</head>", b"<script>window.SERVER_DEBUG=true</script></head>")
        extra = [("Accept-Ranges", "bytes")] if is_audio else None
        return _http_response(HTTPStatus.OK, body, content_type, extra_headers=extra)
    return _http_response(HTTPStatus.NOT_FOUND, "Not Found")


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

async def main():
    game.load_tiles()
    game.load_monsters()
    game.load_npc_sprites()
    load_room_files()
    register_precreated_types()
    register_town_guard()
    auto_register_debug_monsters()
    warmup_npc_model()

    # Initialize per-type dungeon templates and content libraries
    data_dir = ROOT_DIR / "data"

    for type_id, type_config in DUNGEON_TYPES.items():
        # Load dungeon room templates for this type
        load_dungeon_templates(type_config["template_dir"], type_id)

        # Create content libraries (use per-type capacities if defined)
        m_cap = type_config.get("monster_capacity", MONSTER_LIBRARY_CAPACITY)
        t_cap = type_config.get("tile_capacity", TILE_LIBRARY_CAPACITY)
        r_cap = type_config.get("room_capacity", ROOM_LIBRARY_CAPACITY)
        monster_lib = ContentLibrary("monster", m_cap)
        tile_lib = ContentLibrary("tile", t_cap)
        room_lib = ContentLibrary("room", r_cap)

        # Load precreated content into libraries
        templates = game.dungeon_templates.get(type_id, {})
        special_rooms = {type_config["boss_template"], type_config["treasure_template"]}
        load_precreated_content(monster_lib, tile_lib, room_lib, templates,
                                special_rooms=special_rooms, type_id=type_id)

        # Load custom (AI-generated) entries from disk
        # Try new per-type path first, fall back to old path for d1 backward compat
        for lib_name, lib, old_name in [
            ("monster", monster_lib, "monster_library.json"),
            ("tile", tile_lib, "tile_library.json"),
            ("room", room_lib, "room_library.json"),
        ]:
            new_path = data_dir / f"{type_id}_{old_name}"
            old_path = data_dir / old_name
            if new_path.exists():
                lib.load_custom(new_path)
            elif old_path.exists() and type_id == "d1":
                lib.load_custom(old_path)

        game.content_libraries[type_id] = {
            "rooms": room_lib,
            "monsters": monster_lib,
            "tiles": tile_lib,
        }
        game.deprecated_content.setdefault(type_id, {"monsters": set(), "tiles": set()})

    # Register custom library entries into game registries so send_room_enter()
    # can send sprites/tile recipes and monsters can spawn correctly
    for type_id, libs in game.content_libraries.items():
        monster_lib = libs.get("monsters")
        tile_lib = libs.get("tiles")
        if monster_lib:
            for entry in monster_lib.real_entries:
                if not entry.permanent and entry.id not in game.custom_sprites:
                    ok, errors = register_monster_type(entry.data)
                    if not ok:
                        log.debug(f"[LIBS] WARNING: Failed to register monster {entry.id}: {errors}")
        if tile_lib:
            for entry in tile_lib.real_entries:
                if not entry.permanent and entry.id not in game.custom_tile_recipes:
                    ok, errors = register_tile_type(entry.data)
                    if not ok:
                        log.debug(f"[LIBS] WARNING: Failed to register tile {entry.id}: {errors}")

    for type_id, libs in game.content_libraries.items():
        m = libs.get("monsters")
        t = libs.get("tiles")
        r = libs.get("rooms")
        log.debug(f"[LIBS] {type_id}: monster {m.real_count}/{m.capacity}, "
                  f"tile {t.real_count}/{t.capacity}, room {r.real_count}/{r.capacity}")

    from server.combat import _apply_damage
    behavior_engine.init(_apply_damage)
    port = int(os.environ.get("PORT", 8080))
    server = await serve(
        handle_connection, "0.0.0.0", port,
        process_request=process_request,
        compression=None,
        ping_interval=15,
        ping_timeout=120,
    )

    # TLS WebSocket on port 8443 — bypasses nginx to avoid iOS Safari 30s disconnect
    tls_port = 8443
    cert_path = Path("/etc/letsencrypt/live/notzelda.haraldmaassen.com")
    if cert_path.exists():
        import ssl
        ssl_ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ssl_ctx.load_cert_chain(cert_path / "fullchain.pem", cert_path / "privkey.pem")
        tls_server = await serve(
            handle_connection, "0.0.0.0", tls_port,
            process_request=process_request,
            ssl=ssl_ctx,
            compression=None,
            ping_interval=15,
            ping_timeout=120,
        )
        log.debug(f"TLS WebSocket on port {tls_port}")
    else:
        log.debug(f"No TLS cert found at {cert_path} — TLS WebSocket disabled")

    _tick_task = asyncio.create_task(game_tick())

    def _on_game_tick_done(task):
        # The tick loop is `while True` and should never finish. If it ever
        # does, log loudly — the game has silently stopped ticking for everyone.
        try:
            exc = task.exception()
        except asyncio.CancelledError:
            log.server("[game_tick] task was CANCELLED — game loop has stopped!")
            return
        if exc is not None:
            tb = "".join(traceback.format_exception(type(exc), exc, exc.__traceback__))
            log.server(f"[game_tick] task EXITED with exception — game loop has stopped!\n{tb}")
        else:
            log.server("[game_tick] task EXITED unexpectedly — game loop has stopped!")

    _tick_task.add_done_callback(_on_game_tick_done)
    load_deprecation_timestamp()
    load_deprecated_sets()
    log.debug("MUD server running!")
    log.debug(f"Local:  http://localhost:{port}")

    try:
        from pyngrok import ngrok
        tunnel = ngrok.connect(port, "http")
        log.debug(f"Public: {tunnel.public_url}")
        log.debug("Share the public URL with your friends!")
    except Exception as e:
        log.debug(f"ngrok not available ({e})")
        log.debug("Friends can still join on your local network.")

    await asyncio.Future()


if __name__ == "__main__":
    asyncio.run(main())
