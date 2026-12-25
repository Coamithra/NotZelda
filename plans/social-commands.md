# /roll, whispers and the AFK bubble

Cards 6ab51c78, 6ab51d10, 6ab51d1f. Branch `feat/social-commands`.

## Context

Three small social features. Players can settle arguments with dice, talk privately across rooms, and see who has walked away from the keyboard. The rulings in the group brief are taken as given; this plan says where each one lands.

## Open question: the longest /roll line doesn't fit the overlay

Measured with the real advance widths from `client/art/jersey10.woff2`. The overlay draws at 20 px on desktop and 26 px on phones, and has about 690 px to use.

| Line | Desktop | Phone |
|---|---|---|
| `Harald rolls 10d6`, all sixes | 382 | 497 |
| `Harald rolls 10d1000`, all 1000 | 601 | 781 |
| 20-letter name (`Christopher Robinson`), 10d100, all 100 | 616 | 801 |
| same name, 10d1000, all 1000 | 706 | 918 |
| widest possible name (20 x W), 10d1000 | 792 | 1029 |

Recommended: word-wrap overlay lines in `renderUI`. The message, the limits and the card's form stay as ruled. It also repairs `/who`, whose lines (name + 80-character description + room) already run off the canvas. It is not in the brief, hence the question.

Alternatives: lower the limits (on a phone the widest name overflows even with 10d6, at 745 px, so the cap would have to drop below 10 dice), or drop the separate dice from long results (breaks the card's form).

## Server

**`server/constants.py`** (Gameplay block, ~line 56)
- `ROLL_MAX_DICE = 10`, `ROLL_MIN_SIDES = 2`, `ROLL_MAX_SIDES = 1000`, `ROLL_DEFAULT_SIDES = 100`, `AFK_TIMEOUT = 120.0`.

**`server/models.py`** `Player.__init__` (~line 53)
- `last_active_time = time.monotonic()`, `afk = False`, `last_whisper_from = None` (a name, not a Player).

**`server/net.py`**
- `player_info` (line 43): `"afk": True` when set. This covers `room_enter` and every `player_entered`.
- New `set_afk(player, afk, msgs)`: does nothing if unchanged, else sets the flag and appends one broadcast `{"type": "player_afk", "name", "afk"}` to the player's room, with nobody excluded because the bubble also shows over your own character. It lives here because `commands` and `combat` both need it and both may import `net`.

**`server/commands.py`**
- `process_player_commands` (line 30): before dispatching a command, `_is_activity(cmd_type, data)`; if true, restart the idle clock and `set_afk(False)`. For `player_input` that means non-empty `inputs` or `atk`; everything else counts. It runs before dispatch so the "off" goes to the old room when the input is the one that leaves it.
- `_cmd_roll`: `[N]dM` or `M`, any case, ASCII digits only. Broadcast `info`. One die reads `1-M`. Bad input sends `Usage: /roll, /roll 20 or /roll 2d6 (1-10 dice, 2-1000 sides)` to the roller only.
- `_split_whisper_target(args)`: the longest online name that is a prefix of the arguments (ignoring case) and is followed by whitespace. `_cmd_whisper`, `_cmd_reply` and a shared `_send_whisper` that appends two direct sends: `{"type": "whisper", "to", "text"}` to the sender, `{"type": "whisper", "from", "text"}` to the recipient. No log call of any kind.
  - Following the ruling literally, `/w Mary Jane` with both Mary and Mary Jane online sends "Jane" to Mary.
  - A bare online name without text is the usage hint.
- `_cmd_who` (line 1074): `[AFK]` after the name.
- `_cmd_help` (line 1082): `/me`, `/roll`, `/w`, `/r`. That makes 12 lines; the overlay holds 17 on desktop and 13 on phones.
- `SLASH_COMMANDS` (line 1607): `roll`, `w`, `whisper`, `r`.

**`server/combat.py`**
- `_tick_players` (line 576): for a living player with an avatar, `set_afk(True)` once the clock passes `AFK_TIMEOUT`. For a dead player, restart the clock every tick. That one line covers all four revive paths (respawn, tombstone, spirit jar, gauntlet) and any added later, so nobody comes back AFK. No new tick function, so the test harness's copy of the loop still matches.
- `_apply_damage`, death branch (~line 111): `set_afk(False)` before `player_died`. It is the only place that kills a player.
- `_build_spectate_room_msg` (line 284) builds its own player dicts instead of using `player_info`: add `afk` there.

## Client

The flag sits on the player objects themselves (`otherPlayers[name].afk`, `spectateData.players[name].afk`, `G.player.afk`), so leaving, dying, changing room and the death camera's room swap clean it up without extra code.

**`client/net.js`**
- `player_afk`: set the flag on yourself, or on that player in `spectateData.players` and `otherPlayers`.
- `room_enter` (line 383), `player_entered` (577-581), `spectate_room` (1463): copy `p.afk`. `room_enter` also clears your own flag: every way into a room is either an input or a revive.
- `room_enter` old-room snapshot (line 279): draw the AFK bubbles next to the thinking bubbles, so they don't blink out when the transition starts.
- `whisper`: one chat-log line, `escHtml` on name and text, no bubble and no overlay.

**`client/renderer.js`**
- `renderAfkBubbles()` after `renderNpcThinking` (line 1101): `_drawBubble` with three pixel z's that hop in turn, slower than the thinking dots. Skipped while that player has a speech bubble.
- `renderUI` (line 1120): the word wrap above, if approved. The overlay stacks upwards from the bottom, so a wrapped message is laid out as one block that still reads top to bottom.

**`client/game_state.js`**: `afk: false` in `G.player`.

**`client/client.html`**: `.chat-whisper` colour (mint `#8fe6c0`; existing ones are gold, lilac and muted violet), the `renderAfkBubbles()` call after `renderNpcThinking()`, `?v=` bumps for game_state, renderer and net.

## Docs

`docs/ARCHITECTURE.md` (Protocol list, Emotes section), README feature list, and the `test_multiplayer.py` count in CLAUDE.md.

## Verification

- `tools/test_multiplayer.py`:
  - roll: forms and case, limits and junk, hint only to the roller, result as an `info` broadcast
  - whisper: names with spaces, Mary versus Mary Jane, case, unknown name, self, missing text; after a real flush no third player, spectator or log call sees the text; `/r` across the other player's reconnect and after they leave
  - AFK: on after the timeout, idle `player_input` neither prevents nor clears it, exactly one broadcast per change, input/attack/chat clear it, clears in the old room when leaving, death clears it, not AFK after respawn, tombstone, spirit jar and gauntlet revives, present in `room_enter`, `player_entered` and spectate payloads, `/who` marker
- `python -c "import mud_server"`, `python tools/run_integration_tests.py`, `python tools/test_monster_sprites.py`, `node --check` on each changed JS file.
- Browser, by the overseer: bubble look and position (own and other players), whisper colour, overlay wrapping, `/help` height on a phone.

## Out of scope

- Raising AFK from anything but time (no `/afk` command, no hidden-tab detection).
- Telling a whisperer that the other player is AFK.
- A sound or overlay for incoming whispers.
- Commands from dead players: they stay dropped, so a dead player can read whispers but not send them.
