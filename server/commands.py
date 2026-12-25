"""Command processing — drains player command queues during game_tick."""

import math
import random
import re

from server.state import game
from server.constants import (
    DEBUG_MODE,
    DIRECTIONS, ROOM_COLS, ROOM_ROWS, DOORWAY_TILES,
    ATTACK_COOLDOWN, TICK_INTERVAL, HEART_DROP_CHANCE, HEART_RESTORE_HP,
    MAX_MOVE_PER_UPDATE, PLAYER_SPEED, DT_CLAMP, MAX_INPUTS_PER_TICK,
    MAX_COMMANDS_PER_TICK, MAX_COMMAND_QUEUE,
    COLLISION_GRACE_PERIOD, ITEM_PICKUP_FREEZE_DURATION,
    SEAL_FRAGMENT_HP_BONUS, SWORD_PERP_WIDTH, PLAYER_COLLISION_MARGIN,
    KNOCKBACK_DURATION, SWORD_DAMAGE, KNOCKBACK_TILES,
    NPC_PROXIMITY_DISTANCE,
    ROLL_MAX_DICE, ROLL_MIN_SIDES, ROLL_MAX_SIDES, ROLL_DEFAULT_SIDES,
)
from server import log
from server.lifecycle import (
    do_room_transition, get_room_monsters,
    broadcast_choir_start, broadcast_choir_stop,
    unlock_room, set_monster_idle,
)
from server.dungeons import get_dungeon_for_room, is_dungeon_room, _run_content_deprecation, start_background_regen, broadcast_to_dungeon
from server.net import set_afk
from server.npc_chat import find_adjacent_npc

from server.constants import GHOST_ELIGIBLE


def _is_activity(cmd_type, data) -> bool:
    """True if a command means somebody is at the keyboard.

    Idle clients keep sending ``player_input`` ~30 times a second with no
    inputs, so receiving one says nothing by itself.
    """
    if cmd_type == "player_input":
        return bool(data.get("inputs") or data.get("atk"))
    return True


def process_player_commands(player, now, msgs):
    """Drain and process queued commands for a player.

    Caps work per tick (``MAX_COMMANDS_PER_TICK``) so a flooding client can't
    claim N× the per-frame movement/attack budget in a single tick, and bounds
    the backlog (``MAX_COMMAND_QUEUE``) so the queue can't grow unboundedly
    between ticks.
    """
    queue = player.command_queue
    # Drop the oldest excess so a flood can't grow the backlog without limit.
    dropped = 0
    while len(queue) > MAX_COMMAND_QUEUE:
        queue.popleft()
        dropped += 1
    if dropped:
        log.debug(f"[FLOOD] {player.name}: dropped {dropped} queued command(s) "
                  f"(backlog > {MAX_COMMAND_QUEUE})")

    processed = 0
    while queue and processed < MAX_COMMANDS_PER_TICK:
        cmd_type, data = queue.popleft()
        processed += 1
        # Before dispatch: the command may move the player to another room, and
        # the room they were AFK in is the one that has to hear they're back.
        if _is_activity(cmd_type, data):
            player.last_active_time = now
            set_afk(player, False, msgs)
        if cmd_type == "player_input":
            _process_player_input(player, data, now, msgs)
        elif cmd_type == "player_state":
            _process_player_state(player, data, now, msgs)
        elif cmd_type == "chat":
            _process_chat(player, data, msgs)
        elif cmd_type == "unlock_door":
            _process_unlock_door(player, data, msgs)
        elif cmd_type == "draw_tile":
            _process_draw_tile(player, data, msgs)
        elif cmd_type == "tweak":
            _process_tweak(player, data, msgs)
        elif cmd_type == "tweak_monster":
            _process_tweak_monster(player, data, msgs)


# ---------------------------------------------------------------------------
# Reconcile helper
# ---------------------------------------------------------------------------

def _send_reconcile(player, msgs, reason=""):
    """Append a reconcile message for the player."""
    a = player.avatar
    if reason:
        log.server(f"[RECONCILE] {player.name}: {reason} -> snap to ({a.x}, {a.y})")
    msgs.append(("send", player, {
        "type": "reconcile",
        "x": a.x,
        "y": a.y,
        "direction": a.direction,
    }))


# ---------------------------------------------------------------------------
# Server-authoritative movement simulation
# ---------------------------------------------------------------------------

def _hits_guard(x, y, room_id):
    """Check if 1x1 hitbox at (x,y) overlaps any guard in the room."""
    for guard in game.guards.get(room_id, []):
        if (x < guard["x"] + 1 and x + 1 > guard["x"] and
            y < guard["y"] + 1 and y + 1 > guard["y"]):
            return True
    return False


def _simulate_player_move(avatar, direction, dt, room, room_id, player=None):
    """Server-side movement simulation — must exactly match client logic.

    Applies speed, half-tile axis snapping, and collision with fallback.
    Mutates avatar.x, avatar.y, avatar.direction in place.
    """
    speed = PLAYER_SPEED * dt
    dx, dy = DIRECTIONS[direction]
    new_x = avatar.x + dx * speed
    new_y = avatar.y + dy * speed
    is_horizontal = direction in ("left", "right")

    # Half-tile axis snapping on perpendicular axis
    if is_horizontal:
        target_y = round(avatar.y * 2) / 2
        if abs(avatar.y - target_y) > 0.01:
            align = min(speed, abs(avatar.y - target_y))
            new_y = avatar.y + math.copysign(align, target_y - avatar.y)
    else:
        target_x = round(avatar.x * 2) / 2
        if abs(avatar.x - target_x) > 0.01:
            align = min(speed, abs(avatar.x - target_x))
            new_x = avatar.x + math.copysign(align, target_x - avatar.x)

    # Collision with fallback (same logic as client canMoveToPosition)
    check_x = new_x if is_horizontal else round(avatar.x * 2) / 2
    check_y = round(avatar.y * 2) / 2 if is_horizontal else new_y

    if _is_position_walkable(check_x, check_y, room, player) and not _hits_guard(check_x, check_y, room_id):
        avatar.x = new_x
        avatar.y = new_y
    elif is_horizontal and _is_position_walkable(new_x, avatar.y, room, player) and not _hits_guard(new_x, avatar.y, room_id):
        avatar.x = new_x
    elif not is_horizontal and _is_position_walkable(avatar.x, new_y, room, player) and not _hits_guard(avatar.x, new_y, room_id):
        avatar.y = new_y

    avatar.direction = direction


LAG_COMP_WINDOW = 0.200  # max rewind for lag compensation (seconds)


def _process_player_input(player, data, now, msgs):
    """Process a batch of client input frames (server-authoritative movement)."""
    # Store client-reported RTT (capped at LAG_COMP_WINDOW)
    client_rtt = data.get("rtt", 0)
    if isinstance(client_rtt, (int, float)) and client_rtt > 0:
        player.rtt = min(client_rtt / 1000, LAG_COMP_WINDOW)  # ms → seconds, capped

    a = player.avatar
    if a is None or player.hp <= 0:
        return

    inputs = data.get("inputs", [])
    if len(inputs) > MAX_INPUTS_PER_TICK:
        inputs = inputs[:MAX_INPUTS_PER_TICK]

    room = game.rooms.get(player.room)
    if not room:
        return

    last_seq = a.last_acked_seq
    prev_x, prev_y = a.x, a.y
    transitioned = False

    for inp in inputs:
        seq = inp.get("seq", 0)
        direction = inp.get("dir")
        dt = min(inp.get("dt", 0), DT_CLAMP)

        if direction and direction in DIRECTIONS and dt > 0:
            a.dancing = False  # movement cancels dance
            _simulate_player_move(a, direction, dt, room, player.room, player)

            # Edge exit detection (room transition)
            exit_dir = _check_edge_exit_float(a.x, a.y, direction, room, player.room)
            if exit_dir:
                do_room_transition(player, exit_dir, msgs)
                transitioned = True
                last_seq = seq
                break

            # Stair detection (check reveal tilemap for hidden stairs when player has lantern)
            center_tx, center_ty = int(round(a.x)), int(round(a.y))
            if 0 <= center_tx < ROOM_COLS and 0 <= center_ty < ROOM_ROWS:
                tile = room["tilemap"][center_ty][center_tx]
                reveal = room.get("reveal_tilemap")
                if reveal and player.has_flag("has_lantern"):
                    tile = reveal[center_ty][center_tx]
                on_stair = tile in ("SU", "SD", "PO")
                spawn_stair = getattr(a, "spawn_stair", None)
                if on_stair and spawn_stair == (center_tx, center_ty):
                    pass
                else:
                    if spawn_stair is not None:
                        a.spawn_stair = None
                    if tile == "SU" and "up" in room["exits"]:
                        do_room_transition(player, "up", msgs)
                        transitioned = True
                        last_seq = seq
                        break
                    if tile == "SD" and "down" in room["exits"]:
                        do_room_transition(player, "down", msgs)
                        transitioned = True
                        last_seq = seq
                        break
                    if tile == "PO" and "portal" in room["exits"]:
                        do_room_transition(player, "portal", msgs)
                        transitioned = True
                        last_seq = seq
                        break

        elif direction and direction in DIRECTIONS:
            a.direction = direction  # face-only (dt == 0)

        last_seq = seq

    a.last_acked_seq = last_seq

    # Attack edge detection — top-level flag, checked after all movement
    attacking = bool(data.get("atk", False))
    if attacking and not a.last_reported_attacking:
        _initiate_attack(player, {"direction": a.direction}, now, msgs)
    a.last_reported_attacking = attacking

    if transitioned:
        return  # room_enter will send full state; no correction needed

    # Send correction to originating player (skip for idle frames with no inputs)
    if inputs:
        msgs.append(("send", player, {
            "type": "state_correction",
            "ack_seq": last_seq,
            "x": a.x,
            "y": a.y,
        }))

    # Broadcast to other players (unchanged format)
    if (a.x != a.last_reported_x or a.y != a.last_reported_y
            or a.direction != a.last_reported_dir
            or a.dancing != a.last_reported_dancing
            or a.last_reported_attacking):
        state_msg = {
            "type": "player_state_update",
            "name": player.name,
            "x": a.x, "y": a.y,
            "direction": a.direction,
        }
        if a.dancing:
            state_msg["dancing"] = True
        if a.last_reported_attacking and player.active_attack:
            state_msg["attacking"] = {"direction": player.active_attack["direction"]}
        msgs.append(("broadcast", player.room, state_msg, player.ws))
        a.last_reported_x = a.x
        a.last_reported_y = a.y
        a.last_reported_dir = a.direction
        a.last_reported_dancing = a.dancing

    # Collision checks (monster contact, hearts, dungeon items, guard proximity)
    _check_position_collisions(player, now, msgs, prev_x, prev_y)


# ---------------------------------------------------------------------------
# Movement — continuous free movement (legacy position-based validation)
# ---------------------------------------------------------------------------

# Exit zone ranges derived from DOORWAY_TILES (± 0.5 for hitbox overlap margin).
# North/south share columns; west/east share rows (standard room layout).
_ns_cols = [c for _, c in DOORWAY_TILES["north"]]
_ew_rows = [r for r, _ in DOORWAY_TILES["west"]]
_EXIT_X_MIN, _EXIT_X_MAX = min(_ns_cols) - 0.5, max(_ns_cols) + 0.5
_EXIT_Y_MIN, _EXIT_Y_MAX = min(_ew_rows) - 0.5, max(_ew_rows) + 0.5


def _check_edge_exit_float(x, y, direction, room, room_id):
    """Check if a float position at room edge corresponds to an exit.

    Overworld rooms allow exit along the full edge (any walkable tile).
    Dungeon/gauntlet rooms restrict exits to the standard 3-tile doorway.
    """
    exits = room["exits"]
    restrict = is_dungeon_room(room_id) or room_id.startswith("gauntlet_")
    if direction == "up" and y < 0 and "north" in exits:
        if not restrict or _EXIT_X_MIN <= x <= _EXIT_X_MAX:
            return "north"
    if direction == "down" and y > ROOM_ROWS - 1 and "south" in exits:
        if not restrict or _EXIT_X_MIN <= x <= _EXIT_X_MAX:
            return "south"
    if direction == "left" and x < 0 and "west" in exits:
        if not restrict or _EXIT_Y_MIN <= y <= _EXIT_Y_MAX:
            return "west"
    if direction == "right" and x > ROOM_COLS - 1 and "east" in exits:
        if not restrict or _EXIT_Y_MIN <= y <= _EXIT_Y_MAX:
            return "east"
    return None


def _is_position_walkable(x, y, room, player=None):
    """Check if a 1x1 hitbox at (x,y) is walkable.
    Only checks the bottom half (y+0.5 to y+1) so the sprite's top half
    can overlap walls — NES Zelda style, regardless of direction.
    If player is provided, water tiles are walkable when they have the Tide Medallion.
    If room has a reveal_tilemap and player has the lantern, uses revealed terrain."""
    tilemap = room["tilemap"]
    reveal = room.get("reveal_tilemap")
    has_lantern = player is not None and player.has_flag("has_lantern") and reveal is not None
    check_y_start = y + 0.5
    has_medallion = player is not None and player.has_flag("has_tide_medallion")

    min_tx = int(math.floor(x + 0.001))
    max_tx = int(math.floor(x + 1.0 - 0.001))
    min_ty = int(math.floor(check_y_start + 0.001))
    max_ty = int(math.floor(y + 1.0 - 0.001))

    exits = room.get("exits", {})
    for ty in range(min_ty, max_ty + 1):
        for tx in range(min_tx, max_tx + 1):
            if tx < 0 or tx >= ROOM_COLS or ty < 0 or ty >= ROOM_ROWS:
                # Block off-grid movement when there's no exit in that direction
                if (tx < 0 and "west" not in exits) or \
                   (tx >= ROOM_COLS and "east" not in exits) or \
                   (ty < 0 and "north" not in exits) or \
                   (ty >= ROOM_ROWS and "south" not in exits):
                    return False
                continue
            tile = reveal[ty][tx] if has_lantern else tilemap[ty][tx]
            if not game.is_walkable_tile(tile):
                if has_medallion and game.custom_tile_recipes.get(tile, {}).get("water"):
                    continue
                return False
    return True


def _process_player_state(player, data, now, msgs):
    """Validate a client state frame (position, direction, dancing, attacking) and relay."""
    a = player.avatar
    if a is None:
        return
    new_x = data.get("x")
    new_y = data.get("y")
    direction = data.get("direction", a.direction)

    if player.hp <= 0:
        return
    if not isinstance(new_x, (int, float)) or not isinstance(new_y, (int, float)):
        return

    new_x = float(new_x)
    new_y = float(new_y)

    # Anti-cheat: distance check
    dist = abs(new_x - a.x) + abs(new_y - a.y)
    if dist > MAX_MOVE_PER_UPDATE:
        a.last_reported_attacking = False
        _send_reconcile(player, msgs, f"too far: dist={dist:.2f} from ({a.x},{a.y}) to ({new_x},{new_y})")
        return

    # Direction
    if direction in DIRECTIONS:
        a.direction = direction

    # Dance state from client frame
    a.dancing = bool(data.get("dancing", False))

    # Attack edge detection — rising edge triggers the attack.
    # Only a dict payload counts as an attack; a truthy non-dict (e.g. `true`)
    # is ignored rather than raising AttributeError in _initiate_attack.
    is_attacking = isinstance(data.get("attacking"), dict)
    if is_attacking and not a.last_reported_attacking:
        _initiate_attack(player, data["attacking"], now, msgs)
        a.last_reported_attacking = True
    elif not is_attacking and a.last_reported_attacking:
        a.last_reported_attacking = False

    # Edge detection (room transition)
    room = game.rooms[player.room]
    exit_dir = _check_edge_exit_float(new_x, new_y, direction, room, player.room)
    if exit_dir:
        do_room_transition(player, exit_dir, msgs)
        return

    # Stairs — skip if player just spawned on this stair tile
    # Check reveal tilemap for hidden stairs when player has lantern
    center_tx, center_ty = int(round(new_x)), int(round(new_y))
    if 0 <= center_tx < ROOM_COLS and 0 <= center_ty < ROOM_ROWS:
        tile = room["tilemap"][center_ty][center_tx]
        reveal = room.get("reveal_tilemap")
        if reveal and player.has_flag("has_lantern"):
            tile = reveal[center_ty][center_tx]
        on_stair = tile in ("SU", "SD", "PO")
        spawn_stair = getattr(a, "spawn_stair", None)
        if on_stair and spawn_stair == (center_tx, center_ty):
            pass  # still on the stair we spawned on — ignore
        else:
            if spawn_stair is not None:
                a.spawn_stair = None  # moved off spawn stair
            if tile == "SU" and "up" in room["exits"]:
                do_room_transition(player, "up", msgs)
                return
            if tile == "SD" and "down" in room["exits"]:
                do_room_transition(player, "down", msgs)
                return
            if tile == "PO" and "portal" in room["exits"]:
                do_room_transition(player, "portal", msgs)
                return

    # Walkability — check all tiles the 1x1 hitbox overlaps
    if not _is_position_walkable(new_x, new_y, room, player):
        _send_reconcile(player, msgs, f"unwalkable at ({new_x}, {new_y})")
        return

    # Guard collision (AABB)
    for guard in game.guards.get(player.room, []):
        if (new_x < guard["x"] + 1 and new_x + 1 > guard["x"] and
            new_y < guard["y"] + 1 and new_y + 1 > guard["y"]):
            _send_reconcile(player, msgs, f"guard collision at ({new_x}, {new_y}) vs guard ({guard['x']}, {guard['y']})")
            return

    # Accept — update position
    prev_x, prev_y = a.x, a.y
    a.x = new_x
    a.y = new_y
    # Relay to other players — unified state update
    if (new_x != a.last_reported_x or new_y != a.last_reported_y
            or a.direction != a.last_reported_dir
            or a.dancing != a.last_reported_dancing
            or a.last_reported_attacking):
        state_msg = {
            "type": "player_state_update",
            "name": player.name,
            "x": new_x, "y": new_y,
            "direction": a.direction,
        }
        if a.dancing:
            state_msg["dancing"] = True
        if a.last_reported_attacking and player.active_attack:
            state_msg["attacking"] = {"direction": player.active_attack["direction"]}
        msgs.append(("broadcast", player.room, state_msg, player.ws))
        a.last_reported_x = new_x
        a.last_reported_y = new_y
        a.last_reported_dir = a.direction
        a.last_reported_dancing = a.dancing

    # Collision checks (monster contact, hearts, dungeon items, guard proximity)
    _check_position_collisions(player, now, msgs, prev_x, prev_y)


def _get_monster_visual_pos(monster, now):
    """Get interpolated monster position during walks, actual position otherwise."""
    if monster.state == "walking":
        sd = monster.state_data
        elapsed = now - sd.start_time
        progress = min(elapsed / sd.walk_time, 1.0)
        fx = sd.from_x
        fy = sd.from_y
        return fx + (sd.to_x - fx) * progress, fy + (sd.to_y - fy) * progress
    return monster.x, monster.y


def _spawn_treasure_exit(dinst, room_id, msgs):
    """Spawn an exit stairwell in the treasure room when the Seal Fragment is picked up."""
    from server.dungeon_types import DUNGEON_TYPES
    room = game.rooms.get(room_id)
    if not room:
        return
    type_config = DUNGEON_TYPES.get(dinst.dungeon_id, {})
    exit_room = type_config.get("exit_room", "clearing")

    # Place stairs in a corner (top-left walkable area)
    stair_col, stair_row = 2, 2
    tilemap = room.get("tilemap", [])
    if stair_row < len(tilemap) and stair_col < len(tilemap[stair_row]):
        tilemap[stair_row][stair_col] = "SU"
    room.setdefault("exits", {})["up"] = exit_room
    room.setdefault("spawn_points", {})["down"] = (stair_col, stair_row)

    msgs.append(("broadcast", room_id, {
        "type": "tile_change",
        "changes": [[stair_row, stair_col, "SU"]],
    }, None))
    log.debug(f"[DUNGEON] Spawned exit stairwell in {room_id} at ({stair_col},{stair_row})")


def _check_position_collisions(player, now, msgs, prev_player_x=None, prev_player_y=None):
    """Check monster contact, heart pickup, dungeon items at player position."""
    a = player.avatar
    if prev_player_x is None:
        prev_player_x = a.x
    if prev_player_y is None:
        prev_player_y = a.y
    # Monster contact damage (AABB: player hitbox vs monster footprint)
    # Player hitbox is 20% smaller (PLAYER_COLLISION_MARGIN inset per side)
    # monster.x/y is continuously interpolated during walks, so no visual pos needed
    if player.hp > 0:
        m = PLAYER_COLLISION_MARGIN
        overlapping = set()
        for monster in get_room_monsters(player.room):
            if monster.alive and not monster.intangible:
                mx, my = monster.x, monster.y
                if (a.x + m < mx + monster.width and a.x + 1 - m > mx and
                    a.y + m < my + monster.height and a.y + 1 - m > my):
                    mid = id(monster)
                    overlapping.add(mid)
                    if mid not in a.pending_collisions:
                        a.pending_collisions[mid] = {
                            "monster": monster, "room_id": player.room, "time": now,
                            "prev_player_x": prev_player_x, "prev_player_y": prev_player_y,
                            "prev_source_x": mx, "prev_source_y": my,
                        }
        # Clear pending for monsters no longer overlapping
        for mid in list(a.pending_collisions):
            if mid not in overlapping:
                del a.pending_collisions[mid]

    # Heart pickup (proximity)
    if player.hp > 0:
        hearts = game.room_hearts.get(player.room, [])
        for heart in hearts:
            if (abs(a.x - heart["x"]) < 0.75 and
                abs(a.y - heart["y"]) < 0.75 and player.hp < player.max_hp):
                player.hp = min(player.max_hp, player.hp + HEART_RESTORE_HP)
                hearts.remove(heart)
                msgs.append(("send", player, {"type": "hp_update", "hp": player.hp, "max_hp": player.max_hp}))
                msgs.append(("broadcast", player.room, {"type": "heart_collected", "id": heart["id"]}, None))
                break

    # Dungeon item pickup (proximity) — hidden during trap room lockdown
    if player.hp > 0:
        dinst = get_dungeon_for_room(player.room)
        if dinst and player.room not in game.locked_rooms:
            items = dinst.dungeon_items.get(player.room, [])
            for item in list(items):
                if abs(a.x - item["x"]) < 0.75 and abs(a.y - item["y"]) < 0.75:
                    item_type = item["item_type"]
                    items.remove(item)
                    if item_type == "key":
                        # Keys go to the player, not to collected_items
                        player.keys += 1
                        item_name = "Small Key"
                    else:
                        dinst.collected_items.add(item_type)
                        item_name = {"map": "Dungeon Map", "compass": "Compass"}.get(item_type, item_type)
                    msgs.append(("send", player, {
                        "type": "item_obtained",
                        "item_type": item_type,
                        "item_name": item_name,
                    }))
                    msgs.append(("broadcast", player.room, {
                        "type": "item_effect",
                        "item_type": item_type,
                        "item_name": item_name,
                        "name": player.name,
                    }, player.ws))
                    collect_msg = {
                        "type": "dungeon_item_collected",
                        "item_type": item_type,
                        "collected_by": player.name,
                    }
                    # Include position for keys (multiple can exist, need precise removal)
                    if item_type == "key":
                        collect_msg["x"] = item["x"]
                        collect_msg["y"] = item["y"]
                        collect_msg["room_id"] = player.room
                    broadcast_to_dungeon(dinst, collect_msg, msgs)
                    # Freeze monsters in the room during item pickup animation
                    freeze_end = now + ITEM_PICKUP_FREEZE_DURATION
                    existing = game.room_pickup_freeze.get(player.room)
                    if not existing:
                        game.room_pickup_freeze[player.room] = {
                            "start": now, "end": freeze_end,
                        }
                    elif freeze_end > existing["end"]:
                        existing["end"] = freeze_end  # extend without resetting start
                    # Clear pending contact collisions (grace periods go stale during freeze)
                    for p in game.players.values():
                        if p.room == player.room and p.avatar:
                            p.avatar.pending_collisions.clear()
                    msgs.append(("broadcast", player.room, {
                        "type": "room_freeze",
                        "duration": ITEM_PICKUP_FREEZE_DURATION,
                    }, None))
                    break

    # Per-player dungeon items (lantern, seal_fragment, spirit_jar) — stay on ground for others
    if player.hp > 0:
        dinst = get_dungeon_for_room(player.room)
        if dinst and player.room not in game.locked_rooms:
            pp_items = dinst.per_player_items.get(player.room, [])
            for item in pp_items:
                if abs(a.x - item["x"]) < 0.75 and abs(a.y - item["y"]) < 0.75:
                    item_type = item["item_type"]
                    # Use item-specific flag if present (spirit_jar uses position-specific),
                    # otherwise fall back to has_{item_type}
                    flag_name = item.get("flag", f"has_{item_type}")
                    if player.has_flag(flag_name):
                        continue  # already collected by this player
                    player.grant_flag(flag_name)
                    if item_type == "lantern":
                        item_name = "Magic Lantern"
                    elif item_type == "tide_medallion":
                        item_name = "Tide Medallion"
                    elif item_type == "seal_fragment":
                        item_name = "Seal Fragment"
                        # +1 heart container
                        player.max_hp += SEAL_FRAGMENT_HP_BONUS
                        player.hp = player.max_hp
                        msgs.append(("send", player, {
                            "type": "hp_update", "hp": player.hp, "max_hp": player.max_hp,
                        }))
                        # Only spawn exit once (first player to pick up)
                        room = game.rooms.get(player.room, {})
                        if "up" not in room.get("exits", {}):
                            _spawn_treasure_exit(dinst, player.room, msgs)
                    elif item_type == "spirit_jar":
                        item_name = "Spirit Jar"
                        player.spirit_jar_count += 1
                    else:
                        item_name = item_type.replace("_", " ").title()
                    msgs.append(("send", player, {
                        "type": "item_obtained",
                        "item_type": item_type,
                        "item_name": item_name,
                    }))
                    msgs.append(("broadcast", player.room, {
                        "type": "item_effect",
                        "item_type": item_type,
                        "item_name": item_name,
                        "name": player.name,
                    }, player.ws))
                    # Ghost removal: if all dungeon players now have this item, remove ghosts
                    if item_type in GHOST_ELIGIBLE:
                        dungeon_players = [p for p in game.players.values()
                                           if p.room and get_dungeon_for_room(p.room) is dinst]
                        all_have = all(p.has_flag(flag_name) for p in dungeon_players)
                        if all_have:
                            msgs.append(("broadcast", player.room, {
                                "type": "ghost_remove",
                                "item_type": item_type,
                                "x": item["x"],
                                "y": item["y"],
                            }, None))
                    # Freeze monsters during pickup animation
                    freeze_end = now + ITEM_PICKUP_FREEZE_DURATION
                    existing = game.room_pickup_freeze.get(player.room)
                    if not existing:
                        game.room_pickup_freeze[player.room] = {
                            "start": now, "end": freeze_end,
                        }
                    elif freeze_end > existing["end"]:
                        existing["end"] = freeze_end
                    for p in game.players.values():
                        if p.room == player.room and p.avatar:
                            p.avatar.pending_collisions.clear()
                    msgs.append(("broadcast", player.room, {
                        "type": "room_freeze",
                        "duration": ITEM_PICKUP_FREEZE_DURATION,
                    }, None))
                    break

    # Overworld item pickup (per-player, stays on ground for others)
    if player.hp > 0:
        ow_items = game.overworld_items.get(player.room, [])
        for item in ow_items:
            if player.has_flag(item["flag"]):
                continue
            if abs(a.x - item["x"]) < 0.75 and abs(a.y - item["y"]) < 0.75:
                player.grant_flag(item["flag"])
                item_type = item["item_type"]
                if item_type == "heart_container":
                    item_name = "Heart Container"
                    player.max_hp += SEAL_FRAGMENT_HP_BONUS
                    player.hp = player.max_hp
                    msgs.append(("send", player, {
                        "type": "hp_update", "hp": player.hp, "max_hp": player.max_hp,
                    }))
                elif item_type == "spirit_jar":
                    item_name = "Spirit Jar"
                    player.spirit_jar_count += 1
                else:
                    item_name = item_type.replace("_", " ").title()
                msgs.append(("send", player, {
                    "type": "item_obtained",
                    "item_type": item_type,
                    "item_name": item_name,
                }))
                msgs.append(("broadcast", player.room, {
                    "type": "item_effect",
                    "item_type": item_type,
                    "item_name": item_name,
                    "name": player.name,
                }, player.ws))
                # Ghost removal: if all players now have this overworld item, remove ghosts
                if item_type in GHOST_ELIGIBLE:
                    flag = item["flag"]
                    all_have = all(p.has_flag(flag)
                                  for p in game.players.values() if p is not player)
                    if all_have:
                        msgs.append(("broadcast", player.room, {
                            "type": "ghost_remove",
                            "item_type": item_type,
                            "x": item["x"],
                            "y": item["y"],
                        }, None))
                # Freeze monsters during pickup animation
                freeze_end = now + ITEM_PICKUP_FREEZE_DURATION
                existing = game.room_pickup_freeze.get(player.room)
                if not existing:
                    game.room_pickup_freeze[player.room] = {
                        "start": now, "end": freeze_end,
                    }
                elif freeze_end > existing["end"]:
                    existing["end"] = freeze_end
                for p in game.players.values():
                    if p.room == player.room and p.avatar:
                        p.avatar.pending_collisions.clear()
                msgs.append(("broadcast", player.room, {
                    "type": "room_freeze",
                    "duration": ITEM_PICKUP_FREEZE_DURATION,
                }, None))
                break

    # Guard proximity chat (float-aware)
    if player.hp > 0:
        _check_guard_proximity_sync(player, now, msgs)


def _check_guard_proximity_sync(player, now, msgs):
    """If near a guard and not yet greeted this visit, queue guard dialog."""
    from server.npc_chat import is_npc_thinking
    a = player.avatar
    for guard in game.guards.get(player.room, []):
        dx = abs(a.x - guard["x"])
        dy = abs(a.y - guard["y"])
        if dx + dy <= NPC_PROXIMITY_DISTANCE:
            # Skip proximity dialog if the NPC is still generating an LLM response
            if is_npc_thinking(player.name, guard["name"]):
                continue
            key = f"{player.room}:{guard['name']}:{guard['x']},{guard['y']}"
            if key not in player.guard_greeted:
                player.guard_greeted.add(key)
                player.guard_cooldowns[key] = now  # keep timestamp for LLM seeding
                msgs.append(("guard_chat", player, guard))


# ---------------------------------------------------------------------------
# Attack
# ---------------------------------------------------------------------------

def sword_hitbox(px, py, direction):
    """Compute sword AABB from player position + direction. Single source of truth."""
    dx, dy = DIRECTIONS.get(direction, (0, 0))
    # Forward: starts at player edge, extends 0.75 ahead (no backswing into player)
    # Perpendicular: SWORD_PERP_WIDTH centered on player body
    perp_off = (1.0 - SWORD_PERP_WIDTH) / 2  # centering offset
    return (
        px + (1.0 if dx > 0 else -0.75 if dx < 0 else perp_off),
        py + (1.0 if dy > 0 else -0.75 if dy < 0 else perp_off),
        0.75 if dx != 0 else SWORD_PERP_WIDTH,
        SWORD_PERP_WIDTH if dx != 0 else 0.75,
    )


def _get_rewound_pos(monster, target_time):
    """Look up monster position at a past time from its position history.

    Returns (x, y) at the time closest to target_time.
    Falls back to current position if no history is available.
    """
    history = monster.position_history
    if not history:
        return monster.x, monster.y
    # Find the entry closest to target_time (history is chronological)
    best_x, best_y = history[0][1], history[0][2]
    for t, hx, hy in history:
        if t <= target_time:
            best_x, best_y = hx, hy
        else:
            break
    return best_x, best_y


def sword_hit_scan(player, direction, room_id, hit_monsters, now, msgs, *, anchor_x=None, anchor_y=None):
    """Check sword AABB against all monsters in the room, damaging new targets.

    Called on the initial attack tick and on each subsequent tick while the
    sword is active.  ``hit_monsters`` is a *set* of monster object IDs already
    damaged by this swing — updated in-place so each monster is only hit once.

    If ``anchor_x``/``anchor_y`` are provided, the hitbox is computed from that
    position (client-supplied) instead of the server-side avatar position.

    Uses lag compensation: monster positions are rewound by the player's RTT
    so hits register where the client perceived the monster.
    """
    a = player.avatar
    if a is None:
        return
    px = anchor_x if anchor_x is not None else a.x
    py = anchor_y if anchor_y is not None else a.y
    dx, dy = DIRECTIONS.get(direction, (0, 0))
    sword_x, sword_y, sword_w, sword_h = sword_hitbox(px, py, direction)
    # Rewind time = now minus player's full RTT (compensate both network legs)
    rewind_time = now - player.rtt if player.rtt > 0 else 0
    for i, monster in enumerate(get_room_monsters(room_id)):
        mid = id(monster)
        if mid in hit_monsters:
            continue
        # Use rewound position for hit detection, current position for damage/knockback
        if rewind_time > 0:
            mx, my = _get_rewound_pos(monster, rewind_time)
        else:
            mx, my = monster.x, monster.y
        if monster.alive and not monster.intangible and (
            sword_x < mx + monster.width and sword_x + sword_w > mx and
            sword_y < my + monster.height and sword_y + sword_h > my):
            hit_monsters.add(mid)
            monster.hp -= SWORD_DAMAGE
            # Knockback: push surviving non-boss monster in attack direction
            knock_x = None
            knock_y = None
            knock_from_x = monster.x
            knock_from_y = monster.y
            if monster.hp > 0 and monster.knockbackable:
                room = game.rooms.get(room_id)
                if room:
                    # Knockback N tiles, snap to integer grid
                    kx = round(monster.x + dx * KNOCKBACK_TILES)
                    ky = round(monster.y + dy * KNOCKBACK_TILES)
                    can_knock = True
                    # Check all tiles covered by the knocked-back footprint
                    min_tx = math.floor(kx)
                    max_tx = math.ceil(kx + monster.width) - 1
                    min_ty = math.floor(ky)
                    max_ty = math.ceil(ky + monster.height) - 1
                    for cy in range(min_ty, max_ty + 1):
                        for cx in range(min_tx, max_tx + 1):
                            if cx < 0 or cx >= ROOM_COLS or cy < 0 or cy >= ROOM_ROWS:
                                can_knock = False
                            elif not _is_position_walkable(cx, cy, room):
                                can_knock = False
                    if can_knock:
                        # Server-side knockback: set state, tick loop interpolates
                        knock_from_x = monster.x
                        knock_from_y = monster.y
                        knock_x = kx
                        knock_y = ky
                        monster.move_seq += 1
                        monster.state = "knockback"
                        monster.state_data = {
                            "from_x": knock_from_x, "from_y": knock_from_y,
                            "to_x": kx, "to_y": ky,
                            "start_time": now, "duration": KNOCKBACK_DURATION,
                        }
                        monster.x = knock_from_x
                        monster.y = knock_from_y
                    elif monster.state == "walking":
                        # Can't knock back but snap from fractional walk coords
                        monster.x = round(monster.x)
                        monster.y = round(monster.y)
                        monster.move_seq += 1
            # Interrupt current action on hit — but non-knockbackable monsters
            # (bosses, heavy monsters) continue their behavior uninterrupted.
            # Knockback state is already set above — don't override it.
            if monster.hp > 0 and monster.knockbackable:
                if monster.state == "knockback":
                    monster.last_action_time = now
                elif monster.state != "idle":
                    set_monster_idle(monster, room_id, i, msgs)
                else:
                    monster.last_action_time = now
            # Boss engagement — start choir overlay if boss survives this hit
            dinst = get_dungeon_for_room(room_id)
            is_boss = monster.is_boss and dinst is not None
            if (monster.hp > 0
                    and is_boss
                    and dinst
                    and not dinst.boss_engaged):
                dinst.boss_engaged = True
                broadcast_choir_start(room_id, msgs)
            if monster.hp <= 0:
                set_monster_idle(monster, room_id, i, msgs)
                monster.alive = False
                from server.quests import quest_event
                quest_event("monster_killed", player, msgs,
                            kind=monster.kind, room=room_id)
                msg_killed = {
                    "type": "monster_killed",
                    "id": i,
                    "x": monster.x,
                    "y": monster.y,
                }
                if knock_x is not None:
                    msg_killed["knock_x"] = knock_x
                    msg_killed["knock_y"] = knock_y
                    msg_killed["knock_from_x"] = knock_from_x
                    msg_killed["knock_from_y"] = knock_from_y
                    msg_killed["knock_duration"] = KNOCKBACK_DURATION
                msgs.append(("broadcast", room_id, msg_killed, None))
                # Kill message (chat log only, no popup)
                monster_name = monster.kind.replace("_", " ").title()
                if monster.is_boss:
                    # Boss kill — dramatic wording, broadcast to entire dungeon
                    # Note: uses monster.is_boss (not the compound `is_boss` which
                    # requires dinst) so non-dungeon bosses still get dramatic text.
                    msgs.append(("send", player, {
                        "type": "log",
                        "text": f"\u2694 You vanquished the mighty {monster_name}!",
                        "boss": True,
                    }))
                    if dinst:
                        broadcast_to_dungeon(dinst, {
                            "type": "log",
                            "text": f"\u2694 {player.name} has vanquished the mighty {monster_name}!",
                            "boss": True,
                        }, msgs, exclude=player.ws)
                    else:
                        msgs.append(("broadcast", room_id, {
                            "type": "log",
                            "text": f"\u2694 {player.name} has vanquished the mighty {monster_name}!",
                            "boss": True,
                        }, player.ws))
                else:
                    msgs.append(("send", player, {
                        "type": "log", "text": f"You defeated the {monster_name}!",
                    }))
                    msgs.append(("broadcast", room_id, {
                        "type": "log", "text": f"{player.name} defeated the {monster_name}!",
                    }, player.ws))
                # Heart drop (disabled in gauntlet for clean damage tracking)
                if not room_id.startswith("gauntlet_") and random.random() < HEART_DROP_CHANCE:
                    hid = game.next_heart_id
                    game.next_heart_id += 1
                    heart = {"x": monster.x, "y": monster.y, "id": hid}
                    game.room_hearts.setdefault(room_id, []).append(heart)
                    msgs.append(("broadcast", room_id, {
                        "type": "heart_spawned",
                        "id": hid,
                        "x": monster.x,
                        "y": monster.y,
                    }, None))
                # Unlock trap room doors if all monsters dead (dungeon or overworld)
                alive = [m for m in game.room_monsters[room_id] if m.alive]
                if not alive:
                    if room_id in game.locked_rooms:
                        unlock_room(room_id, msgs)
                    # Gauntlet: log results + create next room
                    if room_id.startswith("gauntlet_"):
                        from server.gauntlet import on_gauntlet_room_cleared
                        on_gauntlet_room_cleared(player, room_id, msgs)
                # Mark dungeon room as cleared if all monsters dead
                if dinst and not alive:
                    dinst.cleared_rooms.add(room_id)
                    # Boss defeated — silence music + stop choir
                    if is_boss:
                        log.debug(f"[BOSS] Boss defeated in {room_id}, silencing music")
                        dinst.boss_engaged = False
                        msgs.append(("broadcast", room_id, {
                            "type": "music_change", "music": None,
                        }, None))
                        broadcast_choir_stop(room_id, msgs)
                        # Spawn seal fragment in sanctum (center of room)
                        sanctum_room_id = f"{dinst.dungeon_id}_{dinst.sanctum_cell[0]}_{dinst.sanctum_cell[1]}"
                        # Ensure sanctum room is resolved (it's lazily loaded)
                        if sanctum_room_id not in game.rooms:
                            from server.dungeons import resolve_dungeon_room
                            resolve_dungeon_room(dinst, dinst.sanctum_cell)
                        dinst.per_player_items.setdefault(sanctum_room_id, []).append(
                            {"x": 7, "y": 5, "item_type": "seal_fragment"}
                        )
                        log.debug(f"[BOSS] Seal Fragment spawned in {sanctum_room_id} at (7,5)")
            else:
                msg_hit = {
                    "type": "monster_hit",
                    "id": i,
                    "x": monster.x,
                    "y": monster.y,
                    "hp": monster.hp,
                    "seq": monster.move_seq,
                }
                if knock_x is not None:
                    msg_hit["knock_x"] = knock_x
                    msg_hit["knock_y"] = knock_y
                    msg_hit["knock_from_x"] = knock_from_x
                    msg_hit["knock_from_y"] = knock_from_y
                    msg_hit["knock_duration"] = KNOCKBACK_DURATION
                msgs.append(("broadcast", room_id, msg_hit, None))


def _initiate_attack(player, attack_data, now, msgs):
    """Handle a player's sword attack — initiate swing + first hit scan.

    Called on the rising edge when player_state frame includes attacking.
    attack_data is the attacking dict from the client: {direction, x, y}.
    """
    if player.hp <= 0:
        return
    if not player.has_flag("has_sword"):
        return
    if now - player.last_attack_time < ATTACK_COOLDOWN - TICK_INTERVAL:
        return
    player.last_attack_time = now
    a = player.avatar
    a.dancing = False

    # Use client-supplied direction so quick turn+attack works without waiting
    # for the server to process the direction change first
    direction = attack_data.get("direction")
    if direction in DIRECTIONS:
        a.direction = direction

    # Use client-supplied position for precise hitbox placement (the server
    # may not have the latest position yet). Harden types (non-numeric must
    # not raise) and clamp the anchor to near the server-side avatar so a
    # cheating client can't hit monsters from across the room — a legit anchor
    # is the client's own position, which is already within MAX_MOVE_PER_UPDATE
    # of the avatar; allow a small epsilon of slop on top of that.
    anchor_x = attack_data.get("x")
    anchor_y = attack_data.get("y")
    if isinstance(anchor_x, (int, float)) and isinstance(anchor_y, (int, float)):
        max_off = MAX_MOVE_PER_UPDATE + 0.1
        anchor_x = min(max(float(anchor_x), a.x - max_off), a.x + max_off)
        anchor_y = min(max(float(anchor_y), a.y - max_off), a.y + max_off)
    else:
        anchor_x = a.x
        anchor_y = a.y

    # Set up active attack for multi-frame hit detection
    hit_monsters = set()
    player.active_attack = {
        "direction": a.direction,
        "start_time": now,
        "room": player.room,
        "hit_monsters": hit_monsters,
        "anchor_x": anchor_x,
        "anchor_y": anchor_y,
    }

    # First hit scan — instant hits still register with zero delay
    sword_hit_scan(player, a.direction, player.room, hit_monsters, now, msgs,
                   anchor_x=anchor_x, anchor_y=anchor_y)


# ---------------------------------------------------------------------------
# Chat
# ---------------------------------------------------------------------------

def _process_chat(player, data, msgs):
    """Handle chat message — slash commands and normal chat."""
    text = data.get("text", "")
    if not isinstance(text, str):
        return
    # Cap length (mirrors login name [:20] / description [:80]) so a client
    # can't broadcast/log/feed-to-LLM a multi-KB frame.
    text = text.strip()[:300]
    if not text:
        return

    if text.startswith("/"):
        _process_slash_command(player, text, msgs)
        return

    # Normal chat — broadcast to room
    room_name = game.rooms[player.room]["name"]
    log.event("CHAT", f"{player.name} ({room_name}): {text}")
    msgs.append(("broadcast", player.room, {
        "type": "chat",
        "from": player.name,
        "text": text,
    }, None))

    # Check if player is adjacent to an NPC — trigger LLM conversation
    guard = find_adjacent_npc(player.room, player.avatar)
    if guard:
        msgs.append(("npc_chat", player, guard, text))


def _cmd_who(player, args, msgs):
    lines = ["Players online:"]
    for p in game.players.values():
        room_name = game.rooms[p.room]["name"]
        afk = " [AFK]" if p.afk else ""
        lines.append(f"  {p.name}{afk} — {p.description} (in {room_name})")
    msgs.append(("send", player, {"type": "info", "text": "\n".join(lines)}))


def _cmd_help(player, args, msgs):
    msgs.append(("send", player, {"type": "info", "text": (
        "Arrow keys / WASD — Move\n"
        "Space — Attack\n"
        "Enter — Open chat\n"
        "Escape — Close chat\n"
        "M — Toggle music\n"
        "/who — List online players\n"
        "/w <name> <message> — Whisper to one player\n"
        "/r <message> — Answer the last whisper\n"
        "/me <action> — Describe what you do\n"
        "/roll — Roll 1-100 (or /roll 20, /roll 2d6)\n"
        "/dance — Bust a move\n"
        "/help — Show this message"
    )}))


def _cmd_dance(player, args, msgs):
    a = player.avatar
    a.dancing = True
    # Broadcast immediately so other players see it without waiting for next state frame
    state_msg = {
        "type": "player_state_update",
        "name": player.name,
        "x": a.x, "y": a.y,
        "direction": a.direction,
        "dancing": True,
    }
    msgs.append(("broadcast", player.room, state_msg, None))  # include sender for dance confirmation
    a.last_reported_dancing = True


def _cmd_me(player, args, msgs):
    if args:
        msgs.append(("broadcast", player.room, {
            "type": "chat", "from": player.name, "text": f"*{args}*",
        }, None))


_ROLL_RE = re.compile(r"(?:(\d{1,4})?d)?(\d{1,4})", re.ASCII | re.IGNORECASE)


def _cmd_roll(player, args, msgs):
    """/roll, /roll M, /roll dM, /roll NdM — the server rolls and tells the room.

    Sent as info rather than chat: a player could type a fake result as chat.
    """
    match = _ROLL_RE.fullmatch(args or str(ROLL_DEFAULT_SIDES))
    count = int(match[1] or 1) if match else 0
    sides = int(match[2]) if match else 0
    if not (1 <= count <= ROLL_MAX_DICE and ROLL_MIN_SIDES <= sides <= ROLL_MAX_SIDES):
        msgs.append(("send", player, {"type": "info", "text": (
            f"Usage: /roll, /roll 20 or /roll 2d6 "
            f"(1-{ROLL_MAX_DICE} dice, {ROLL_MIN_SIDES}-{ROLL_MAX_SIDES} sides)"
        )}))
        return
    rolls = [random.randint(1, sides) for _ in range(count)]
    if count == 1:
        result = f"1-{sides}: {rolls[0]}"
    else:
        result = f"{count}d{sides}: {' + '.join(map(str, rolls))} = {sum(rolls)}"
    msgs.append(("broadcast", player.room, {
        "type": "info", "text": f"{player.name} rolls {result}",
    }, None))


# Whispers are private: never pass their text to log.* or to NPC chat.

def _split_whisper_target(args):
    """Split "<name> <message>" into (Player or None, message).

    Names may contain spaces, so take the longest online name that starts the
    arguments: with Mary and Mary Jane online, "Mary Jane hi" is for Mary Jane.
    """
    target = None
    for p in game.players.values():
        n = len(p.name)
        if args[:n].lower() == p.name.lower() and (len(args) == n or args[n].isspace()):
            if target is None or n > len(target.name):
                target = p
    return target, args[len(target.name):].strip() if target else ""


def _send_whisper(player, target, text, msgs):
    msgs.append(("send", player, {"type": "whisper", "to": target.name, "text": text}))
    msgs.append(("send", target, {"type": "whisper", "from": player.name, "text": text}))
    target.last_whisper_from = player.name


def _cmd_whisper(player, args, msgs):
    words = args.split()
    target, text = _split_whisper_target(args)
    if len(words) < 2 or (target and not text):
        reply = "Usage: /w <name> <message>"
    elif target is None:
        reply = f"No player named {words[0]} is online."
    elif target is player:
        reply = "You can't whisper to yourself."
    else:
        _send_whisper(player, target, text, msgs)
        return
    msgs.append(("send", player, {"type": "info", "text": reply}))


def _cmd_reply(player, args, msgs):
    name = player.last_whisper_from
    target = next((p for p in game.players.values()
                   if name and p.name.lower() == name.lower()), None)
    if name is None:
        reply = "Nobody has whispered to you yet."
    elif not args:
        reply = "Usage: /r <message>"
    elif target is None:
        reply = f"No player named {name} is online."
    else:
        _send_whisper(player, target, args, msgs)
        return
    msgs.append(("send", player, {"type": "info", "text": reply}))


def _cmd_cheat(player, args, msgs):
    if player.has_flag("invulnerable"):
        player.flags.discard("invulnerable")
        msgs.append(("send", player, {"type": "info", "text": "Cheat mode off: vulnerable again"}))
    else:
        player.grant_flag("has_sword")
        player.grant_flag("has_lantern")
        player.grant_flag("has_tide_medallion")
        player.grant_flag("invulnerable")
        player.hp = player.max_hp
        msgs.append(("send", player, {"type": "item_obtained", "item_type": "sword", "item_name": "Sword"}))
        msgs.append(("send", player, {"type": "item_obtained", "item_type": "lantern", "item_name": "Magic Lantern"}))
        msgs.append(("send", player, {"type": "item_obtained", "item_type": "tide_medallion", "item_name": "Tide Medallion"}))
        msgs.append(("send", player, {"type": "hp_update", "hp": player.hp, "max_hp": player.max_hp}))
        msgs.append(("send", player, {"type": "info", "text": "Cheat mode: sword + lantern + medallion + invulnerability"}))


def _cmd_lantern(player, args, msgs):
    if player.has_flag("has_lantern"):
        player.flags.discard("has_lantern")
        msgs.append(("send", player, {"type": "flag_removed", "flag": "has_lantern"}))
        msgs.append(("broadcast", player.room, {
            "type": "lantern_removed", "name": player.name,
        }, None))
        msgs.append(("send", player, {"type": "info", "text": "Lantern removed"}))
    else:
        player.grant_flag("has_lantern")
        msgs.append(("send", player, {"type": "item_obtained", "item_type": "lantern", "item_name": "Magic Lantern"}))
        msgs.append(("send", player, {"type": "info", "text": "Lantern granted"}))


def _cmd_debug_spawn(player, args, msgs):
    msgs.append(("debug_spawn", player, args))


def _cmd_deprecate(player, args, msgs):
    for _tid in list(game.content_libraries.keys()):
        _run_content_deprecation(_tid)
    msgs.append(("send", player, {"type": "info", "text": "Forced deprecation pass — see ~ debug log"}))


def _cmd_regen(player, args, msgs):
    regen_inst = get_dungeon_for_room(player.room)
    regen_type = regen_inst.dungeon_id if regen_inst else "d1"
    regen_libs = game.content_libraries.get(regen_type, {})
    regen_room_lib = regen_libs.get("rooms")
    count = int(args) if args and args.isdigit() else (regen_room_lib.placeholder_count if regen_room_lib else 0)
    if count <= 0:
        msgs.append(("send", player, {"type": "info", "text": f"No {regen_type} room library slots to fill"}))
    else:
        start_background_regen(count, regen_type)
        msgs.append(("send", player, {"type": "info", "text": f"Regen started: {count} {regen_type} room(s) — see ~ debug log"}))


def _cmd_viewserver(player, args, msgs):
    enabled = not getattr(player, '_viewserver', False)
    player._viewserver = enabled
    msgs.append(("send", player, {"type": "viewserver_toggle", "enabled": enabled}))


def _cmd_choir(player, args, msgs):
    debug_on = getattr(player, '_debug_choir', False)
    choir_inst = get_dungeon_for_room(player.room)
    if debug_on:
        player._debug_choir = False
        if choir_inst:
            choir_inst.boss_engaged = False
        msgs.append(("send", player, {"type": "boss_choir_stop"}))
        msgs.append(("send", player, {"type": "info", "text": "Choir overlay OFF"}))
    else:
        dist = int(args) if args and args.isdigit() else 2
        player._debug_choir = True
        if choir_inst:
            choir_inst.boss_engaged = True
        msgs.append(("send", player, {"type": "boss_choir_start", "distance": dist}))
        msgs.append(("send", player, {"type": "info", "text": f"Choir overlay ON (distance={dist})"}))


def _cmd_key(player, args, msgs):
    player.keys += 1
    msgs.append(("send", player, {"type": "key_update", "keys": player.keys}))
    msgs.append(("send", player, {"type": "info", "text": f"Granted key (total: {player.keys})"}))


def _cmd_keylayout(player, args, msgs):
    from collections import Counter
    dinst = get_dungeon_for_room(player.room)
    if not dinst or not dinst.zone_cells:
        msgs.append(("send", player, {"type": "info", "text": "Not in a dungeon with locked doors"}))
    else:
        key_counts = Counter(dinst.key_cells)
        zone_data = []
        for zid, cells in dinst.zone_cells.items():
            keys_in_zone = sum(key_counts.get(c, 0) for c in cells)
            zone_data.append({
                "zone_id": zid,
                "cells": [[c[0], c[1]] for c in cells],
                "keys": keys_in_zone,
            })
        msgs.append(("send", player, {
            "type": "keylayout",
            "zones": zone_data,
        }))
        msgs.append(("send", player, {"type": "info",
            "text": f"Key layout: {len(dinst.zone_cells)} zones, "
                    f"{len(dinst.locked_doors)} doors, {len(dinst.key_cells)} keys"}))


# ---------------------------------------------------------------------------
# Tweak console — runtime constant editing
# ---------------------------------------------------------------------------

import sys
import server.constants as _constants_module

# Modules that import from server.constants via `from server.constants import X`.
# setattr on the module alone doesn't update those local bindings, so we propagate.
_CONSTANTS_CONSUMERS = [
    "server.commands", "server.combat", "server.lifecycle",
    "server.dungeons", "server.behavior_engine", "server.models",
    "server.net", "mud_server",
    # from-import tweakable constants too: npc_chat (NPC_*/GUARD_SPAWN_*),
    # gauntlet (GAUNTLET_*), variants (VARIANT_MIN_*).
    "server.npc_chat", "server.gauntlet", "server.variants",
]

# Server constants exposed to the tweak console (name -> {min, max, step, type, group, label})
TWEAKABLE_SERVER_CONSTANTS = {
    # Combat
    "ATTACK_COOLDOWN":       {"group": "Combat", "label": "Attack Cooldown (s)", "min": 0.05, "max": 2, "step": 0.01},
    "SWORD_ACTIVE_DURATION": {"group": "Combat", "label": "Sword Active (s)", "min": 0.05, "max": 1, "step": 0.01},
    "SWORD_DAMAGE":          {"group": "Combat", "label": "Sword Damage", "min": 1, "max": 20, "step": 1, "type": "int"},
    "SWORD_PERP_WIDTH":      {"group": "Combat", "label": "Sword Width (tiles)", "min": 0.1, "max": 2, "step": 0.1},
    "PLAYER_COLLISION_MARGIN":{"group": "Combat", "label": "Player Collision Margin", "min": 0, "max": 0.5, "step": 0.025},
    "KNOCKBACK_TILES":       {"group": "Combat", "label": "Knockback Distance (tiles)", "min": 0, "max": 5, "step": 1, "type": "int"},
    "KNOCKBACK_DURATION":    {"group": "Combat", "label": "Knockback Duration (s)", "min": 0, "max": 1, "step": 0.05},
    "INVINCIBILITY_DURATION":{"group": "Combat", "label": "Invincibility (s)", "min": 0, "max": 5, "step": 0.25},
    "COLLISION_GRACE_PERIOD":{"group": "Combat", "label": "Collision Grace (s)", "min": 0, "max": 2, "step": 0.1},
    # HP & Items
    "PLAYER_MAX_HP":         {"group": "HP & Items", "label": "Player Max HP", "min": 1, "max": 40, "step": 1, "type": "int"},
    "HEART_RESTORE_HP":      {"group": "HP & Items", "label": "Heart Restore HP", "min": 1, "max": 20, "step": 1, "type": "int"},
    "HEART_DROP_CHANCE":     {"group": "HP & Items", "label": "Heart Drop Chance", "min": 0, "max": 1, "step": 0.05},
    "SEAL_FRAGMENT_HP_BONUS":{"group": "HP & Items", "label": "Seal Fragment HP Bonus", "min": 0, "max": 10, "step": 1, "type": "int"},
    "ITEM_PICKUP_FREEZE_DURATION": {"group": "HP & Items", "label": "Pickup Freeze (s)", "min": 0, "max": 10, "step": 0.5},
    # Monsters
    "ROOM_RESET_COOLDOWN":   {"group": "Monsters (Global)", "label": "Room Reset Cooldown (s)", "min": 0, "max": 600, "step": 30},
    "PROJECTILE_TICK_RATE":  {"group": "Monsters (Global)", "label": "Projectile Tick Rate (s)", "min": 0.01, "max": 1, "step": 0.05},
    "MONSTER_SPAWN_DELAY":   {"group": "Monsters (Global)", "label": "Spawn Delay (s)", "min": 0, "max": 5, "step": 0.25},
    "MONSTER_SPAWN_STAGGER": {"group": "Monsters (Global)", "label": "Spawn Stagger (s)", "min": 0, "max": 5, "step": 0.25},
    "SWIM_WATER_PREFERENCE": {"group": "Monsters (Global)", "label": "Swim Water Preference", "min": 0, "max": 1, "step": 0.05},
    # Movement
    "PLAYER_SPEED":          {"group": "Movement (Server)", "label": "Player Speed (tiles/s)", "min": 0.5, "max": 20, "step": 0.5},
    "MAX_MOVE_PER_UPDATE":   {"group": "Movement (Server)", "label": "Max Move/Update (tiles)", "min": 0.5, "max": 5, "step": 0.25},
    "DT_CLAMP":              {"group": "Movement (Server)", "label": "DT Clamp (s)", "min": 0.01, "max": 0.2, "step": 0.01},
    "MAX_INPUTS_PER_TICK":   {"group": "Movement (Server)", "label": "Max Inputs/Tick", "min": 1, "max": 20, "step": 1, "type": "int"},
    # Dungeon
    "DARK_ROOM_FRACTION":    {"group": "Dungeon", "label": "Dark Room Fraction (d1)", "min": 0, "max": 1, "step": 0.05},
    "DEFAULT_DARK_FRACTION": {"group": "Dungeon", "label": "Dark Room Fraction (other)", "min": 0, "max": 1, "step": 0.05},
    "LANTERN_RADIUS":        {"group": "Dungeon", "label": "Lantern Radius (srv)", "min": 0.5, "max": 10, "step": 0.5},
    "NO_LANTERN_RADIUS":     {"group": "Dungeon", "label": "No Lantern Radius (srv)", "min": 0, "max": 5, "step": 0.25},
    "BRIGHT_TILE_RADIUS":    {"group": "Dungeon", "label": "Bright Tile Radius (srv)", "min": 0.5, "max": 10, "step": 0.5},
    # Lifecycle
    "PLAYER_RESPAWN_DELAY":  {"group": "Lifecycle", "label": "Respawn Delay (s)", "min": 0, "max": 20, "step": 0.5},
    "REVIVAL_DURATION":      {"group": "Lifecycle", "label": "Revival Duration (s)", "min": 1, "max": 30, "step": 0.5},
    "REVIVAL_PROXIMITY":     {"group": "Lifecycle", "label": "Revival Proximity (tiles)", "min": 0.5, "max": 5, "step": 0.5},
    "REVIVAL_HP":            {"group": "Lifecycle", "label": "Revival HP", "min": 1, "max": 40, "step": 1, "type": "int"},
    # Guards
    "GUARD_COOLDOWN":        {"group": "Lifecycle", "label": "Guard Cooldown (s)", "min": 0, "max": 60, "step": 5, "type": "int"},
    "GUARD_DESPAWN_TIMEOUT": {"group": "Lifecycle", "label": "Guard Despawn Timeout (s)", "min": 5, "max": 120, "step": 5},
    "GUARD_DESPAWN_DISTANCE":{"group": "Lifecycle", "label": "Guard Despawn Distance", "min": 1, "max": 15, "step": 1, "type": "int"},
    "GUARD_DESPAWN_GRACE":   {"group": "Lifecycle", "label": "Guard Despawn Grace (s)", "min": 0, "max": 10, "step": 0.5},
    # Gauntlet
    "GAUNTLET_STARTING_HP":  {"group": "Gauntlet", "label": "Starting HP", "min": 1, "max": 40, "step": 1, "type": "int"},
    "GAUNTLET_SPIRIT_JARS":  {"group": "Gauntlet", "label": "Spirit Jars/Wave", "min": 0, "max": 10, "step": 1, "type": "int"},
    "GAUNTLET_HARD_HP_THRESHOLD": {"group": "Gauntlet", "label": "HARD HP Lost Threshold", "min": 1, "max": 20, "step": 1, "type": "int"},
    "GAUNTLET_GOOD_HP_THRESHOLD": {"group": "Gauntlet", "label": "GOOD HP Lost Threshold", "min": 1, "max": 20, "step": 1, "type": "int"},
    "GAUNTLET_GOOD_STREAK_RESET": {"group": "Gauntlet", "label": "GOOD Streak Reset", "min": 1, "max": 10, "step": 1, "type": "int"},
    # NPC & Guards
    "NPC_RESPONSE_DELAY":    {"group": "NPC & Guards", "label": "Response Delay (s)", "min": 0, "max": 5, "step": 0.25},
    "NPC_MAX_RESPONSE_LENGTH":{"group": "NPC & Guards", "label": "Max Response Length", "min": 50, "max": 500, "step": 25, "type": "int"},
    "NPC_DETECTION_DISTANCE":{"group": "NPC & Guards", "label": "Detection Distance (tiles)", "min": 0.5, "max": 5, "step": 0.25},
    "NPC_PROXIMITY_DISTANCE":{"group": "NPC & Guards", "label": "Proximity Distance (tiles)", "min": 0.5, "max": 5, "step": 0.25},
    "GUARD_SPAWN_COUNT_MIN": {"group": "NPC & Guards", "label": "Guard Spawn Min", "min": 1, "max": 10, "step": 1, "type": "int"},
    "GUARD_SPAWN_COUNT_MAX": {"group": "NPC & Guards", "label": "Guard Spawn Max", "min": 1, "max": 15, "step": 1, "type": "int"},
    # Variants
    "VARIANT_MIN_WALK_TIME": {"group": "Variants", "label": "Min Walk Time (s)", "min": 0.01, "max": 1, "step": 0.01},
    "VARIANT_MIN_DECISION_TIME": {"group": "Variants", "label": "Min Decision Time (s)", "min": 0.01, "max": 2, "step": 0.05},
}


def _cmd_tweak(player, args, msgs):
    """Toggle tweak console for the player (debug only)."""
    player._tweak_mode = not getattr(player, '_tweak_mode', False)
    mode = "ON" if player._tweak_mode else "OFF"
    tweak_msg = {"type": "tweak_mode", "active": player._tweak_mode}
    if player._tweak_mode:
        # Send current server constant values
        constants = {}
        for name, meta in TWEAKABLE_SERVER_CONSTANTS.items():
            val = getattr(_constants_module, name, None)
            if val is not None:
                constants[name] = {"value": val, **meta}
        tweak_msg["constants"] = constants

        # Send monster registry (only built-in, not AI-generated)
        monster_data = {}
        for kind in sorted(game.builtin_monster_ids):
            stats = game.monster_stats[kind]
            behavior = game.monster_behaviors.get(kind) or {"rules": []}
            rules_data = []
            for rule in behavior.get("rules", []):
                rule_entry = {}
                for k in ("if", "do", "range", "cooldown", "warmup", "damage",
                          "drift", "speed", "damage_radius", "count", "value",
                          "direction", "los"):
                    if k in rule:
                        rule_entry[k] = rule[k]
                rules_data.append(rule_entry)
            monster_data[kind] = {
                "stats": {
                    "hp": stats.get("hp", 1),
                    "walk_time": stats.get("walk_time", 0.25),
                    "decision_time": stats.get("decision_time", 2.0),
                    "damage": stats.get("damage", 1),
                },
                "rules": rules_data,
            }
        tweak_msg["monsters"] = monster_data
    msgs.append(("send", player, tweak_msg))
    msgs.append(("send", player, {"type": "info", "text": f"Tweak console {mode}"}))


def _process_tweak(player, data, msgs):
    """Handle tweak message - update a server constant at runtime."""
    if not DEBUG_MODE or not getattr(player, '_tweak_mode', False):
        return
    name = data.get("name")
    value = data.get("value")
    if name not in TWEAKABLE_SERVER_CONSTANTS or value is None:
        return
    if not isinstance(value, (int, float)):
        return
    meta = TWEAKABLE_SERVER_CONSTANTS[name]
    try:
        if meta.get("type") == "int":
            value = int(round(value))
        else:
            value = float(value)
    except (TypeError, ValueError):
        return
    # Clamp
    if meta.get("min") is not None and value < meta["min"]:
        value = meta["min"]
    if meta.get("max") is not None and value > meta["max"]:
        value = meta["max"]
    # Update the module attribute AND propagate to all modules that
    # imported this name via `from server.constants import X`
    setattr(_constants_module, name, value)
    for mod_name in _CONSTANTS_CONSUMERS:
        mod = sys.modules.get(mod_name)
        if mod and name in mod.__dict__:
            setattr(mod, name, value)
    log.event("tweak", f"{player.name} set {name} = {value}")


def _process_tweak_monster(player, data, msgs):
    """Handle tweak_monster message - update monster stats/behavior at runtime."""
    if not DEBUG_MODE or not getattr(player, '_tweak_mode', False):
        return
    kind = data.get("kind")
    tweak_type = data.get("tweak_type")
    key = data.get("key")
    value = data.get("value")
    if not kind or kind not in game.monster_stats:
        return
    if value is None or not isinstance(value, (int, float)):
        return

    if tweak_type == "stat":
        if key not in ("hp", "walk_time", "decision_time", "damage"):
            return
        try:
            if key in ("hp", "damage"):
                value = int(round(value))
            else:
                value = float(value)
        except (TypeError, ValueError):
            return
        game.monster_stats[kind][key] = value
        # Patch all existing instances of this kind
        for room_id, monsters in game.room_monsters.items():
            for m in monsters:
                if m.kind == kind and m.alive:
                    if key == "hp":
                        m.max_hp = value
                        m.hp = min(m.hp, value)  # clamp, don't fully heal
                    else:
                        setattr(m, key, value)
        log.event("tweak", f"{player.name} set {kind}.{key} = {value}")

    elif tweak_type == "rule":
        # key format: "0.range" (rule_index.param_name)
        parts = key.split(".", 1)
        if len(parts) != 2:
            return
        try:
            rule_idx = int(parts[0])
        except ValueError:
            return
        param = parts[1]
        behavior = game.monster_behaviors.get(kind)
        if not behavior:
            return
        rules = behavior.get("rules", [])
        if rule_idx < 0 or rule_idx >= len(rules):
            return
        if param not in rules[rule_idx]:
            return
        # Type match to original
        original = rules[rule_idx][param]
        if isinstance(original, int):
            value = int(round(value))
        else:
            value = float(value)
        rules[rule_idx][param] = value
        # Also patch existing monster instances that share this behavior reference
        for room_id, monsters in game.room_monsters.items():
            for m in monsters:
                if m.kind == kind and m.alive and m.behavior:
                    m_rules = m.behavior.get("rules", [])
                    if rule_idx < len(m_rules) and param in m_rules[rule_idx]:
                        m_rules[rule_idx][param] = value
        log.event("tweak", f"{player.name} set {kind}.rule{rule_idx}.{param} = {value}")


# ---------------------------------------------------------------------------
# Draw mode — debug tile editing
# ---------------------------------------------------------------------------

def _cmd_draw(player, args, msgs):
    """Toggle draw mode for the player (debug only)."""
    player._draw_mode = not getattr(player, '_draw_mode', False)
    mode = "ON" if player._draw_mode else "OFF"
    draw_msg = {"type": "draw_mode", "active": player._draw_mode}
    if player._draw_mode:
        # Send all built-in tile recipes so the palette can render every tile
        all_tiles = {tid: game.custom_tile_recipes[tid]
                     for tid in game.builtin_tile_ids
                     if tid in game.custom_tile_recipes}
        draw_msg["all_tiles"] = all_tiles
    msgs.append(("send", player, draw_msg))
    msgs.append(("send", player, {"type": "info", "text": f"Draw mode {mode}"}))



def _get_edge_neighbor(room, row, col):
    """If (row, col) is on the room edge with an exit, return (neighbor_room_id, neighbor_row, neighbor_col)."""
    exits = room.get("exits", {})
    if row == 0 and "north" in exits:
        return (exits["north"], ROOM_ROWS - 1, col)
    if row == ROOM_ROWS - 1 and "south" in exits:
        return (exits["south"], 0, col)
    if col == 0 and "west" in exits:
        return (exits["west"], row, ROOM_COLS - 1)
    if col == ROOM_COLS - 1 and "east" in exits:
        return (exits["east"], row, 0)
    return None


def _process_draw_tile(player, data, msgs):
    """Handle draw_tile — place a specific tile with smart undo and edge sync.

    Protocol: {type: "draw_tile", row, col, tile: "TR"}
    Smart undo: placing same tile twice on an overridden pos restores the original.
    Edge sync: placing on the room edge auto-updates the neighbor room's corresponding tile.
    """
    if not DEBUG_MODE or not getattr(player, '_draw_mode', False):
        return
    from server.rooms import save_room_tilemap

    row, col = data.get("row"), data.get("col")
    tile = data.get("tile")
    if row is None or col is None or not tile:
        return
    if not (0 <= row < ROOM_ROWS and 0 <= col < ROOM_COLS):
        return

    room_id = player.room
    room = game.rooms.get(room_id)
    if not room:
        return

    tilemap = room["tilemap"]
    current = tilemap[row][col]
    key = (room_id, row, col)

    # Smart undo: placing same tile that's already there on an overridden position
    if key in game.draw_overrides and current == tile:
        override = game.draw_overrides.pop(key)
        tilemap[row][col] = override["original"]
        msgs.append(("broadcast", room_id, {
            "type": "tile_drawn", "changes": [[row, col, override["original"]]],
        }, None))
        save_room_tilemap(room_id)
        # Undo linked neighbor
        linked = override.get("linked")
        if linked:
            _undo_linked_neighbor(linked, msgs, save_room_tilemap)
        return

    # No-op: tile is already there and never overridden
    if current == tile and key not in game.draw_overrides:
        return

    # --- Place the tile ---
    if key not in game.draw_overrides:
        game.draw_overrides[key] = {"original": current, "linked": None}
    else:
        # Already overridden — clean up old neighbor link before re-syncing
        old_linked = game.draw_overrides[key].get("linked")
        if old_linked:
            _undo_linked_neighbor(old_linked, msgs, save_room_tilemap)
            game.draw_overrides[key]["linked"] = None

    tilemap[row][col] = tile
    msgs.append(("broadcast", room_id, {
        "type": "tile_drawn", "changes": [[row, col, tile]],
    }, None))
    save_room_tilemap(room_id)

    # Edge sync: smart-select a matching tile type in the neighbor room
    neighbor_info = _get_edge_neighbor(room, row, col)
    if neighbor_info:
        n_room_id, n_row, n_col = neighbor_info
        n_room = game.rooms.get(n_room_id)
        if n_room:
            _sync_edge_neighbor(key, n_room_id, n_row, n_col, n_room,
                                tile, msgs, save_room_tilemap)


def _undo_linked_neighbor(linked_key, msgs, save_fn):
    """Restore a linked neighbor tile to its original state."""
    if linked_key not in game.draw_overrides:
        return
    n_override = game.draw_overrides.pop(linked_key)
    n_room_id, n_row, n_col = linked_key
    n_room = game.rooms.get(n_room_id)
    if not n_room:
        return
    n_room["tilemap"][n_row][n_col] = n_override["original"]
    msgs.append(("broadcast", n_room_id, {
        "type": "tile_drawn", "changes": [[n_row, n_col, n_override["original"]]],
    }, None))
    save_fn(n_room_id)


def _sync_edge_neighbor(source_key, n_room_id, n_row, n_col, n_room,
                        placed_tile, msgs, save_fn):
    """Smart-sync the neighbor room's edge tile based on what was placed."""
    n_key = (n_room_id, n_row, n_col)
    n_current = n_room["tilemap"][n_row][n_col]
    is_walkable = game.is_walkable_tile(placed_tile)

    # Skip if the neighbor tile already matches walkability (wall↔wall, walkable↔walkable)
    if game.is_walkable_tile(n_current) == is_walkable:
        return  # neighbor already has the right type

    # Mirror the placed tile directly rather than using room's predominant tile
    n_new = placed_tile

    if n_current == n_new:
        return  # neighbor already has the exact tile

    if n_key not in game.draw_overrides:
        game.draw_overrides[n_key] = {"original": n_current, "linked": source_key}
    else:
        game.draw_overrides[n_key]["linked"] = source_key
    game.draw_overrides[source_key]["linked"] = n_key

    n_room["tilemap"][n_row][n_col] = n_new
    msgs.append(("broadcast", n_room_id, {
        "type": "tile_drawn", "changes": [[n_row, n_col, n_new]],
    }, None))
    save_fn(n_room_id)


# ---------------------------------------------------------------------------
# Command registry
# ---------------------------------------------------------------------------

SLASH_COMMANDS = {
    "who": _cmd_who,
    "help": _cmd_help,
    "dance": _cmd_dance,
    "me": _cmd_me,
    "roll": _cmd_roll,
    "w": _cmd_whisper,
    "whisper": _cmd_whisper,
    "r": _cmd_reply,
}

DEBUG_COMMANDS = {
    "cheat": _cmd_cheat,
    "lantern": _cmd_lantern,
    "debug_spawn": _cmd_debug_spawn,
    "deprecate": _cmd_deprecate,
    "regen": _cmd_regen,
    "viewserver": _cmd_viewserver,
    "choir": _cmd_choir,
    "key": _cmd_key,
    "keylayout": _cmd_keylayout,
    "draw": _cmd_draw,
    "tweak": _cmd_tweak,
    "gauntlet": lambda p, a, m: __import__("server.gauntlet", fromlist=["cmd_gauntlet"]).cmd_gauntlet(p, a, m),
    "gt": lambda p, a, m: __import__("server.gauntlet", fromlist=["cmd_gt"]).cmd_gt(p, a, m),
    "rmgauntlet": lambda p, a, m: __import__("server.gauntlet", fromlist=["cmd_rmgauntlet"]).cmd_rmgauntlet(p, a, m),
}


def _process_slash_command(player, text, msgs):
    """Handle a slash command via registry lookup."""
    parts = text[1:].split(None, 1)
    cmd = parts[0].lower() if parts else ""
    args = parts[1] if len(parts) > 1 else ""

    handler = SLASH_COMMANDS.get(cmd)
    if not handler and DEBUG_MODE:
        handler = DEBUG_COMMANDS.get(cmd)
    if handler:
        handler(player, args, msgs)
    else:
        msgs.append(("send", player, {"type": "info", "text": "Unknown command. Try /help"}))


# ---------------------------------------------------------------------------
# Locked door unlock
# ---------------------------------------------------------------------------

_UNLOCK_DIR_OFFSETS = {"north": (0, -1), "south": (0, 1), "west": (-1, 0), "east": (1, 0)}
_OPPOSITE = {"north": "south", "south": "north", "east": "west", "west": "east"}


def _process_unlock_door(player, data, msgs):
    """Handle player walking into a locked door — consume key and open it."""
    if player.keys <= 0 or player.hp <= 0:
        return
    direction = data.get("direction")
    if direction not in DOORWAY_TILES:
        return

    dinst = get_dungeon_for_room(player.room)
    if not dinst:
        return

    # Map room_id back to cell
    cell = _room_id_to_cell(player.room, dinst)
    if not cell:
        return

    # Check if there's a locked door in this direction
    dc, dr = _UNLOCK_DIR_OFFSETS[direction]
    neighbor = (cell[0] + dc, cell[1] + dr)
    edge = frozenset((cell, neighbor))
    if edge not in dinst.locked_doors or edge in dinst.unlocked_doors:
        return

    # Consume key and unlock
    player.keys -= 1
    dinst.unlocked_doors.add(edge)

    # Edge data for client minimap update
    unlocked_edge = [list(cell), list(neighbor)]

    # Restore tiles in this room
    _unlock_locked_door(player.room, direction, dinst, msgs, unlocked_edge)

    # Restore tiles in neighbor room (if resolved)
    neighbor_room_id = f"{dinst.dungeon_id}_{neighbor[0]}_{neighbor[1]}"
    opposite = _OPPOSITE[direction]
    if neighbor_room_id in game.rooms:
        _unlock_locked_door(neighbor_room_id, opposite, dinst, msgs, unlocked_edge)

    # Send key count update
    msgs.append(("send", player, {"type": "key_update", "keys": player.keys}))
    msgs.append(("send", player, {"type": "info", "text": "Used a Small Key!"}))

    log.debug(f"[DUNGEON] {player.name} unlocked door {direction} in {player.room} "
              f"(keys remaining: {player.keys})")


def _room_id_to_cell(room_id, dinst):
    """Convert a room_id like 'd1_3_2' back to a (col, row) cell tuple."""
    for cell, rid in dinst.room_map.items():
        if rid == room_id:
            return cell
    return None


def _unlock_locked_door(room_id, direction, dinst, msgs, unlocked_edge=None):
    """Restore original tiles for a locked doorway in one room."""
    room = game.rooms.get(room_id)
    if not room:
        return
    tilemap = room["tilemap"]
    originals = dinst.locked_door_originals.get(room_id, {})
    tile_changes = []
    for r, c in DOORWAY_TILES[direction]:
        original = originals.get((r, c), "DF")
        tilemap[r][c] = original
        tile_changes.append([r, c, original])
    if tile_changes:
        unlock_msg = {
            "type": "doors_unlocked",
            "tile_changes": tile_changes,
        }
        if unlocked_edge:
            unlock_msg["unlocked_edge"] = unlocked_edge
        msgs.append(("broadcast", room_id, unlock_msg, None))
