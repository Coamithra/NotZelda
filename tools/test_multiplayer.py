"""Integration tests — multiplayer and networking.

Tests multi-player interactions: presence in same room, enter/leave broadcasts,
broadcast exclusion, chat, combat visibility, revival, /roll, whispers and AFK.
"""

import asyncio
import json
import re
import sys
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).parent.parent))

from test_harness import (
    create_player, simulate_ticks, inject_input, make_test_room,
    find_broadcasts, find_sends, run_tests, FLOOR,
)
from server.state import game
from server.models import Monster, Tombstone
from server.constants import (
    TICK_INTERVAL, PLAYER_RESPAWN_DELAY, REVIVAL_DURATION,
    PLAYER_MAX_HP, AFK_TIMEOUT, STARTING_ROOM,
)


# ---------------------------------------------------------------------------
# Tests
# ---------------------------------------------------------------------------

def test_two_players_in_room(clock):
    """Two players in the same room — both returned by players_in_room."""
    make_test_room("shared_room")
    p1 = create_player("Alice", room_id="shared_room", x=3.0, y=5.0)
    p2 = create_player("Bob", room_id="shared_room", x=10.0, y=5.0)

    from server.net import players_in_room, avatars_in_room
    players = players_in_room("shared_room")
    assert len(players) == 2, f"Expected 2 players in room, got {len(players)}"

    avatars = avatars_in_room("shared_room")
    assert len(avatars) == 2, f"Expected 2 avatars in room, got {len(avatars)}"


def test_player_enter_broadcast(clock):
    """When player A enters B's room, B gets player_entered broadcast."""
    # Room A connects east to Room B
    make_test_room("enter_a", exits={"east": "enter_b"})
    room_a = game.rooms["enter_a"]
    for r in [4, 5, 6]:
        room_a["tilemap"][r][14] = FLOOR
    room_a["spawn_points"]["east"] = (14, 5)

    make_test_room("enter_b", exits={"west": "enter_a"})
    room_b = game.rooms["enter_b"]
    for r in [4, 5, 6]:
        room_b["tilemap"][r][0] = FLOOR
    room_b["spawn_points"]["west"] = (0, 5)

    # Bob is already in room B
    bob = create_player("Bob", room_id="enter_b", x=7.0, y=5.0)
    # Alice starts in room A near the east exit
    alice = create_player("Alice", room_id="enter_a", x=12.0, y=5.0)

    # Walk Alice east until she transitions
    all_msgs = []
    for _ in range(100):
        if alice.room != "enter_a":
            break
        inject_input(alice, "right", clock)
        msgs = simulate_ticks(1, clock)
        all_msgs.extend(msgs)

    assert alice.room == "enter_b", f"Alice should be in enter_b, got {alice.room}"

    # Check for player_entered broadcast (sent to room_b, excluding alice)
    entered_msgs = find_broadcasts(all_msgs, "player_entered")
    alice_entered = [m for m in entered_msgs
                     if m[1] == "enter_b" and m[2].get("name") == "Alice"]
    assert len(alice_entered) >= 1, (
        f"Bob should see Alice's player_entered, got {[m[2] for m in entered_msgs]}"
    )
    # Verify exclusion — Alice's ws should be excluded
    assert alice_entered[0][3] == alice.ws, "Alice should be excluded from her own entry broadcast"


def test_player_leave_broadcast(clock):
    """When player A leaves B's room, B gets player_left broadcast."""
    make_test_room("leave_a", exits={"east": "leave_b"})
    room_a = game.rooms["leave_a"]
    for r in [4, 5, 6]:
        room_a["tilemap"][r][14] = FLOOR
    room_a["spawn_points"]["east"] = (14, 5)

    make_test_room("leave_b", exits={"west": "leave_a"})
    room_b = game.rooms["leave_b"]
    for r in [4, 5, 6]:
        room_b["tilemap"][r][0] = FLOOR
    room_b["spawn_points"]["west"] = (0, 5)

    bob = create_player("Bob", room_id="leave_a", x=3.0, y=5.0)
    alice = create_player("Alice", room_id="leave_a", x=12.0, y=5.0)

    # Walk Alice east until she transitions
    all_msgs = []
    for _ in range(100):
        if alice.room != "leave_a":
            break
        inject_input(alice, "right", clock)
        msgs = simulate_ticks(1, clock)
        all_msgs.extend(msgs)

    assert alice.room == "leave_b"

    left_msgs = find_broadcasts(all_msgs, "player_left")
    alice_left = [m for m in left_msgs
                  if m[1] == "leave_a" and m[2].get("name") == "Alice"]
    assert len(alice_left) >= 1, "Bob should see Alice's player_left"
    # Alice's ws should be excluded from the departure broadcast
    assert alice_left[0][3] == alice.ws, "Alice excluded from her own leave broadcast"


def test_broadcast_exclusion(clock):
    """Broadcast tuple correctly marks the acting player's ws as excluded."""
    make_test_room("excl_room")
    alice = create_player("Alice", room_id="excl_room", x=5.0, y=5.0, flags=["has_sword"])
    bob = create_player("Bob", room_id="excl_room", x=10.0, y=5.0)

    # Alice attacks — check that log broadcast excludes alice
    monster = Monster(6.0, 5.0, "slime")
    monster.hp = 1
    monster.max_hp = 1
    game.room_monsters["excl_room"] = [monster]

    from server.commands import sword_hit_scan
    msgs = []
    hit_monsters = set()
    sword_hit_scan(alice, "right", "excl_room", hit_monsters, clock.now, msgs)

    # The log message "Alice defeated the Slime!" should exclude alice's ws
    log_msgs = [m for m in msgs if m[0] == "broadcast" and m[2].get("type") == "log"]
    excluded_msgs = [m for m in log_msgs if m[3] == alice.ws]
    assert len(excluded_msgs) >= 1, (
        "Kill log broadcast should exclude the killer's ws"
    )


def test_chat_broadcast(clock):
    """Chat message broadcasts to the room."""
    make_test_room("chat_room")
    alice = create_player("Alice", room_id="chat_room", x=5.0, y=5.0)
    bob = create_player("Bob", room_id="chat_room", x=10.0, y=5.0)

    # Alice sends a chat message
    alice.command_queue.append(("chat", {"text": "Hello Bob!"}))
    msgs = simulate_ticks(1, clock)

    chat_msgs = find_broadcasts(msgs, "chat")
    assert len(chat_msgs) >= 1, "Chat should broadcast"
    assert chat_msgs[0][2]["from"] == "Alice"
    assert chat_msgs[0][2]["text"] == "Hello Bob!"
    # Chat has exclude=None (everyone sees it, including sender)
    assert chat_msgs[0][3] is None, "Chat broadcasts to everyone (no exclusion)"


def test_combat_visibility(clock):
    """When Alice kills a monster, Bob sees the monster_killed broadcast."""
    make_test_room("vis_room")
    alice = create_player("Alice", room_id="vis_room", x=4.0, y=5.0, flags=["has_sword"])
    bob = create_player("Bob", room_id="vis_room", x=10.0, y=5.0)

    monster = Monster(5.0, 5.0, "slime")
    monster.hp = 1
    monster.max_hp = 1
    game.room_monsters["vis_room"] = [monster]

    from server.commands import sword_hit_scan
    msgs = []
    hit_monsters = set()
    sword_hit_scan(alice, "right", "vis_room", hit_monsters, clock.now, msgs)

    # monster_killed broadcasts with exclude=None — both players see it
    killed_msgs = find_broadcasts(msgs, "monster_killed")
    assert len(killed_msgs) >= 1, "Both players should see monster_killed"
    assert killed_msgs[0][3] is None, "monster_killed should broadcast to everyone"
    assert killed_msgs[0][1] == "vis_room"


def test_revival_flow(clock):
    """Player A dies, B walks near tombstone, revival completes."""
    make_test_room("revive_room")
    alice = create_player("Alice", room_id="revive_room", x=5.0, y=5.0)
    bob = create_player("Bob", room_id="revive_room", x=5.0, y=5.5)

    # Kill Alice via direct damage
    from server.combat import _apply_damage
    alice.hp = 1
    msgs = []
    _apply_damage(alice, 1, "revive_room", msgs, source_x=4.0, source_y=5.0)

    # Process death entry (simulate what flush_messages does)
    for entry in msgs:
        if entry[0] == "death":
            _, player, old_room_id, dx, dy = entry
            player.dead = True
            player.death_time = clock.now
            player.death_room = old_room_id
            player.death_x = dx
            player.death_y = dy
            player.avatar = None

    assert alice.dead, "Alice should be dead"

    # Advance past respawn delay so tombstone placement triggers
    respawn_ticks = int((PLAYER_RESPAWN_DELAY + 0.5) / TICK_INTERVAL)
    msgs2 = simulate_ticks(respawn_ticks, clock)

    assert alice.name in game.tombstones, (
        f"Tombstone should be placed for Alice, tombstones={list(game.tombstones.keys())}"
    )

    # Bob is adjacent — revival should auto-start
    ts = game.tombstones[alice.name]
    revival_msgs = find_broadcasts(msgs2, "revival_started")
    assert len(revival_msgs) >= 1, "Revival should start (Bob is near tombstone)"

    # Advance past revival duration
    revival_ticks = int((REVIVAL_DURATION + 0.5) / TICK_INTERVAL)
    msgs3 = simulate_ticks(revival_ticks, clock)

    # Alice should be revived
    assert not alice.dead, "Alice should be revived"
    assert alice.avatar is not None, "Alice should have an avatar after revival"
    complete_msgs = find_broadcasts(msgs3, "revival_complete")
    assert len(complete_msgs) >= 1, "revival_complete should broadcast"


# ---------------------------------------------------------------------------
# Chat commands: /roll, whispers
# ---------------------------------------------------------------------------

def _say(player, text, clock):
    """Type a line into chat and run one tick. Returns the batched messages."""
    player.command_queue.append(("chat", {"text": text}))
    return simulate_ticks(1, clock)


def _info_to(player, msgs):
    """Texts of the info lines sent to this player alone."""
    return [m[2]["text"] for m in find_sends(msgs, "info", player)]


def _deliver(msgs):
    """Flush for real, so spectator and room routing is exercised."""
    from server.combat import flush_messages
    asyncio.run(flush_messages(list(msgs)))


def _received(player, msg_type):
    return [m for m in map(json.loads, player.ws.sent) if m["type"] == msg_type]


def test_roll_forms(clock):
    """/roll, /roll M, /roll dM and /roll NdM broadcast one info line in the card's form."""
    make_test_room("roll_room")
    harald = create_player("Harald", room_id="roll_room")
    create_player("Bob", room_id="roll_room", x=3.0)

    single = {"/roll": 100, "/roll 20": 20, "/roll d20": 20, "/ROLL 1D20": 20, "/roll 2": 2, "/roll 1000": 1000}
    for text, sides in single.items():
        rolls = find_broadcasts(_say(harald, text, clock), "info")
        assert len(rolls) == 1, f"{text}: expected one broadcast, got {rolls}"
        _, room_id, msg, exclude = rolls[0]
        assert room_id == "roll_room" and exclude is None, "Everyone in the room sees the roll"
        m = re.fullmatch(rf"Harald rolls 1-{sides}: (\d+)", msg["text"])
        assert m and 1 <= int(m[1]) <= sides, f"{text}: {msg['text']}"

    for text, count, sides in (("/roll 2d6", 2, 6), ("/roll 10D1000", 10, 1000)):
        line = find_broadcasts(_say(harald, text, clock), "info")[0][2]["text"]
        m = re.fullmatch(rf"Harald rolls {count}d{sides}: ([\d +]+) = (\d+)", line)
        assert m, f"{text}: {line}"
        dice = [int(d) for d in m[1].split(" + ")]
        assert len(dice) == count and all(1 <= d <= sides for d in dice), line
        assert sum(dice) == int(m[2]), line


def test_roll_exact_text(clock):
    """The line reads exactly like the example on the card."""
    make_test_room("roll_room")
    harald = create_player("Harald", room_id="roll_room")
    with patch("server.commands.random.randint", side_effect=[4, 5]):
        msgs = _say(harald, "/roll 2d6", clock)
    assert find_broadcasts(msgs, "info")[0][2]["text"] == "Harald rolls 2d6: 4 + 5 = 9"


def test_roll_rejects_silly_input(clock):
    """Anything outside the limits gets a usage hint that only the roller sees."""
    make_test_room("roll_room")
    harald = create_player("Harald", room_id="roll_room")
    for args in ("0", "1", "1001", "0d6", "11d6", "2d1", "1000d1000", "2d", "d", "-5", "2d6+1",
                 "2 d 6", "six", "9" * 200, "\u0662d6"):
        msgs = _say(harald, f"/roll {args}", clock)
        assert not find_broadcasts(msgs, "info"), f"/roll {args} must not reach the room"
        hints = _info_to(harald, msgs)
        assert len(hints) == 1 and hints[0].startswith("Usage: /roll"), f"/roll {args}: {hints}"


def test_whisper_is_private(clock):
    """Only sender and recipient get a whisper: no bystander, spectator, log or NPC."""
    make_test_room("whisper_a")
    make_test_room("whisper_b")
    alice = create_player("Alice", room_id="whisper_a")
    bob = create_player("Bob", room_id="whisper_b")
    eve = create_player("Eve", room_id="whisper_a", x=3.0)
    ghost = create_player("Ghost", room_id="whisper_b", x=3.0)
    ghost.dead, ghost.avatar, ghost.death_time = True, None, clock.now
    game.spectators["whisper_a"] = {ghost}
    # An NPC next to Alice would answer ordinary chat
    game.guards["whisper_a"] = [{"name": "Guard", "x": 8, "y": 6, "dialog": "Halt"}]

    try:
        with patch("server.log._write_file") as to_file, \
                patch("server.log._to_stdout") as to_stdout, \
                patch("server.log._broadcast_sidebar") as to_sidebar:
            msgs = _say(alice, "/w bob the secret word", clock)
            msgs += _say(bob, "/r another secret", clock)
            _deliver(msgs)
        logged = str(to_file.mock_calls + to_stdout.mock_calls + to_sidebar.mock_calls)
    finally:
        del game.spectators["whisper_a"], game.guards["whisper_a"]

    assert _received(alice, "whisper") == [
        {"type": "whisper", "to": "Bob", "text": "the secret word"},
        {"type": "whisper", "from": "Bob", "text": "another secret"},
    ]
    assert _received(bob, "whisper") == [
        {"type": "whisper", "from": "Alice", "text": "the secret word"},
        {"type": "whisper", "to": "Alice", "text": "another secret"},
    ]
    for other in (eve, ghost):
        assert "secret" not in "".join(other.ws.sent), f"{other.name} saw a whisper"
    assert "secret" not in logged, "Whisper text must not be logged"
    assert not [m for m in msgs if m[0] == "npc_chat"], "Whispers don't reach NPC chat"
    assert not find_broadcasts(msgs, "chat"), "Whispers make no speech bubble"


def test_whisper_names_with_spaces(clock):
    """The longest online name wins, and a bare name is never taken as a message."""
    make_test_room("whisper_a")
    alice = create_player("Alice", room_id="whisper_a")
    mary = create_player("Mary", room_id="whisper_a")
    mary_jane = create_player("Mary Jane", room_id="whisper_a")

    def whispered(text):
        msgs = _say(alice, text, clock)
        return [(m[1], m[2]["text"]) for m in find_sends(msgs, "whisper") if m[1] is not alice], _info_to(alice, msgs)

    assert whispered("/w Mary Jane hello there") == ([(mary_jane, "hello there")], [])
    assert whispered("/whisper mary jane  hi") == ([(mary_jane, "hi")], [])
    assert whispered("/w MARY hello") == ([(mary, "hello")], [])
    assert whispered("/w Mary Janet is here") == ([(mary, "Janet is here")], [])

    usage = ["Usage: /w <name> <message>"]
    for text in ("/w", "/w Mary", "/w Mary Jane", "/w Bob"):
        assert whispered(text) == ([], usage), text
    assert whispered("/w Maryann hello") == ([], ["No player named Maryann is online."])
    assert whispered("/w Bob Smith hello") == ([], ["No player named Bob is online."])
    assert whispered("/w alice hello me") == ([], ["You can't whisper to yourself."])


def test_whisper_reply(clock):
    """/r answers the last whisperer, also after they reconnect, and says when they're gone."""
    make_test_room("whisper_a")
    alice = create_player("Alice", room_id="whisper_a")
    bob = create_player("Bob Smith", room_id="whisper_a")
    carol = create_player("Carol", room_id="whisper_a")

    assert _info_to(alice, _say(alice, "/r hi", clock)) == ["Nobody has whispered to you yet."]
    _say(alice, "/w Carol hi", clock)
    assert alice.last_whisper_from is None, "Whispering somebody doesn't make them your last whisperer"

    _say(carol, "/w Alice one", clock)
    _say(bob, "/w Alice two", clock)
    assert _info_to(alice, _say(alice, "/r", clock)) == ["Usage: /r <message>"]
    assert find_sends(_say(alice, "/r three", clock), "whisper", bob), "Bob whispered last"

    del game.players[bob.ws]
    assert _info_to(alice, _say(alice, "/r four", clock)) == ["No player named Bob Smith is online."]
    bob2 = create_player("Bob Smith", room_id="whisper_a")
    assert find_sends(_say(alice, "/r five", clock), "whisper", bob2), "/r survives a reconnect"


# ---------------------------------------------------------------------------
# AFK
# ---------------------------------------------------------------------------

_IDLE_FRAME = ("player_input", {"inputs": [], "atk": False, "rtt": 0})


def _idle(seconds, clock, *players):
    """Let time pass while these players' clients send their usual empty frames."""
    msgs = []
    for _ in range(int(seconds / TICK_INTERVAL) + 2):
        for p in players:
            p.command_queue.append(_IDLE_FRAME)
        msgs += simulate_ticks(1, clock)
    return msgs


def _afk_changes(msgs):
    return [(m[1], m[2]["name"], m[2]["afk"]) for m in find_broadcasts(msgs, "player_afk")]


def test_afk_one_broadcast_per_change(clock):
    """Empty input frames don't count as activity, and each change is announced once."""
    make_test_room("afk_room")
    alice = create_player("Alice", room_id="afk_room", flags=["has_sword"])
    create_player("Bob", room_id="afk_room", x=3.0)

    assert _afk_changes(_idle(AFK_TIMEOUT - 1, clock, alice)) == []
    both = _afk_changes(_idle(10, clock, alice))
    assert sorted(both) == [("afk_room", "Alice", True), ("afk_room", "Bob", True)], both
    assert _afk_changes(_idle(AFK_TIMEOUT, clock, alice)) == [], "No repeats while AFK"

    wake_ups = {
        "moving": ("player_input", {"inputs": [{"seq": 1, "dir": "left", "dt": TICK_INTERVAL}], "atk": False}),
        "attacking": ("player_input", {"inputs": [], "atk": True}),
        "chatting": ("chat", {"text": "back"}),
        "unlocking": ("unlock_door", {"direction": "north"}),
    }
    for what, command in wake_ups.items():
        alice.afk, alice.last_active_time = True, clock.now - AFK_TIMEOUT
        alice.command_queue.append(command)
        msgs = simulate_ticks(1, clock)
        assert _afk_changes(msgs) == [("afk_room", "Alice", False)], f"{what}: {_afk_changes(msgs)}"
        assert find_broadcasts(msgs, "player_afk")[0][3] is None, "The player hears it too"
        assert _afk_changes(_idle(1, clock, alice)) == [], f"{what}: stays awake"


def test_afk_state_travels(clock):
    """Newcomers and spectators learn who is AFK, and /who marks them."""
    from server.combat import _build_spectate_room_msg
    from server.lifecycle import send_room_enter
    from server.net import player_info
    make_test_room("afk_room")
    alice = create_player("Alice", room_id="afk_room")
    bob = create_player("Bob", room_id="afk_room", x=3.0)

    def seen():
        msgs = []
        send_room_enter(bob, msgs)
        send_room_enter(alice, msgs)
        to_bob, to_alice = (find_sends(msgs, "room_enter", p)[0][2] for p in (bob, alice))
        spectated = _build_spectate_room_msg("afk_room", "Alice")["players"]
        return [to_bob["players"][0].get("afk"), to_alice.get("afk"), to_bob.get("afk"),
                player_info(alice).get("afk"),
                next(p for p in spectated if p["name"] == "Alice").get("afk")]

    assert seen() == [None] * 5
    alice.afk = True
    assert seen() == [True, True, None, True, True]

    who = _info_to(bob, _say(bob, "/who", clock))[0]
    assert "  Alice [AFK] — " in who and "  Bob — " in who, who


def test_afk_cleared_in_the_room_being_left(clock):
    """Walking out of the room while AFK tells the old room, before player_left."""
    make_test_room("afk_a", exits={"east": "afk_b"})
    make_test_room("afk_b", exits={"west": "afk_a"})
    for r in (4, 5, 6):
        game.rooms["afk_a"]["tilemap"][r][14] = FLOOR
        game.rooms["afk_b"]["tilemap"][r][0] = FLOOR
    alice = create_player("Alice", room_id="afk_a", x=14.45, y=5.0)
    alice.afk = True

    msgs = []
    for _ in range(10):
        if alice.room == "afk_b":
            break
        inject_input(alice, "right", clock)
        msgs += simulate_ticks(1, clock)
    assert alice.room == "afk_b"
    order = [(m[1], m[2]["type"]) for m in msgs
             if m[0] == "broadcast" and m[2]["type"] in ("player_afk", "player_left", "player_entered")]
    assert order == [("afk_a", "player_afk"), ("afk_a", "player_left"), ("afk_b", "player_entered")], order
    assert "afk" not in find_broadcasts(msgs, "player_entered")[0][2]


def _die_while_afk(player, clock):
    """Kill an AFK player. Returns the messages of the death itself."""
    from server.combat import _apply_damage
    player.afk, player.last_active_time = True, clock.now - AFK_TIMEOUT
    player.hp, player.last_damage_time = 1, 0.0
    msgs = []
    x, y = player.avatar.x, player.avatar.y
    _apply_damage(player, 1, player.room, msgs, source_x=x, source_y=y)
    player.dead, player.death_time, player.death_room = True, clock.now, player.room
    player.death_x, player.death_y, player.avatar = x, y, None
    return msgs


def test_afk_dead_players(clock):
    """Dying clears AFK, however long you lie there, and no revive path brings it back."""
    from server import gauntlet
    make_test_room("afk_room")
    make_test_room("gauntlet_afk")

    def check(player, die_msgs, wait):
        kinds = [m[2]["type"] for m in die_msgs if m[0] == "broadcast"]
        assert kinds == ["player_afk", "player_died"], kinds
        assert not player.afk
        msgs = _idle(wait, clock)
        assert not player.dead, f"{player.name} should be alive again"
        mine = [c for c in _afk_changes(msgs) if c[1] == player.name]
        assert mine == [], f"{player.name} came back AFK: {mine}"
        return msgs

    # Respawn in town
    alice = create_player("Alice", room_id="afk_room")
    msgs = check(alice, _die_while_afk(alice, clock), PLAYER_RESPAWN_DELAY + 1)
    assert alice.room == STARTING_ROOM
    assert "afk" not in find_sends(msgs, "room_enter", alice)[0][2]

    # Spirit jar
    alice.spirit_jar_count = 1
    check(alice, _die_while_afk(alice, clock), PLAYER_RESPAWN_DELAY + 1)
    assert alice.spirit_jar_count == 0

    # Gauntlet
    alice.room = "gauntlet_afk"
    gauntlet._sessions["Alice"] = gauntlet.GauntletSession("Alice", STARTING_ROOM)
    try:
        check(alice, _die_while_afk(alice, clock), PLAYER_RESPAWN_DELAY + 1)
        assert gauntlet._sessions["Alice"].deaths == 1
    finally:
        del gauntlet._sessions["Alice"]

    # Tombstone: waits longer than the AFK timeout before a friend comes along
    alice.room, alice.spirit_jar_count = "afk_room", 0  # the gauntlet hands out jars
    alice.avatar.x, alice.avatar.y = 5.0, 5.0
    bob = create_player("Bob", room_id="afk_room", x=10.0, y=5.0)
    dead_msgs = _die_while_afk(alice, clock)
    waited = _idle(AFK_TIMEOUT + 10, clock)
    assert "Alice" in game.tombstones and alice.dead
    assert not [c for c in _afk_changes(waited) if c[1] == "Alice"], "Dead players are never AFK"
    bob.avatar.x = 5.0
    check(alice, dead_msgs, REVIVAL_DURATION + 1)

    # The idle clock started again at the revive, so it can still run out
    later = _afk_changes(_idle(AFK_TIMEOUT, clock))
    assert ("afk_room", "Alice", True) in later


# ---------------------------------------------------------------------------
# Runner
# ---------------------------------------------------------------------------

if __name__ == "__main__":
    sys.exit(run_tests(globals()))
