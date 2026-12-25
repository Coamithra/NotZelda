# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

**Legends of Amara** — a browser-based multiplayer Zelda-style top-down visual game. Players connect via browser, log in with a name/description, walk around tile-based rooms with arrow keys/WASD, chat via speech bubbles, fight monsters and gain treasures.

For detailed module descriptions and game system documentation, see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

**Project tracking:** [Trello — Legends of Amara](https://trello.com/b/FEqdR6QL/legends-of-amara). Bugs, features, and refactoring are tracked there. Use the `trello` CLI (installed from `C:\Programming\TrelloCLI`) with subcommand groups — `trello card ls <list>`, `trello card show <id>`, `trello card move <id> <list>`, `trello comment add <id> <text>`, etc. Config in `~/.trello-cli.json`. **Use real newlines in card descriptions, not `\n` escape sequences** — the CLI passes strings literally.

**Contributing workflow:** Follow `~/.claude/CONTRIBUTING.md` plus the **Contributing workflow** section below for the step-by-step runbook for tackling any Trello card (pick up → worktree → research → design → implement → verify → review & ship). All feature work happens in git worktrees under `.trees/` — the root checkout stays on `master`.

## Contributing workflow

Card -> worktree -> PR runbook: follow `~/.claude/CONTRIBUTING.md` (the global generic runbook). Legends of Amara specifics:

- **Board:** Legends of Amara (https://trello.com/b/FEqdR6QL/legends-of-amara), id `69c1b01b`, remote `trello` backend. **No single "To Do" list** - work is bucketed into **Bugs**, **Future Features**, **Refactoring**; in-progress list is **Features (In Progress)**, then **Done**. Atomic pickup (pick the bucket): `trello --board 69c1b01b grab --from "Bugs" --to "Features (In Progress)"` (swap `--from` for "Future Features" / "Refactoring").
- **Default branch:** `master`. **GitHub:** solo public repo (unprotected `master` -> PR + self-merge, no approval needed). Deploy target is the Hetzner VPS (`/opt/NotZelda`) - see the Hosting section.
- **Worktrees:** `.trees/<branch>` (branch-named, gitignored). Tracker doc goes in `docs/`. Bootstrap: copy `.env` into the worktree (gitignored, doesn't carry over) so the server picks up `DEBUG_MODE` / `AI_BACKEND` / etc - `copy_env.sh <branch>`.
- **Verification gate:** smoke `python -c "import mud_server"`; run the `tools/` test suites (`python tools/test_api_leak.py` - all 6 must pass - plus the others). If `ai_generator.py` / `npc_chat.py` / `content_viewer.py` / `.env` were touched, the API-leak test is mandatory. **NEVER run `worldgen.py`** without explicit permission (it overwrites hand-edited `.room` files). Flag in-browser checks for the user.

## General Rules

When pushing to git make sure to update CLAUDE.md first!

**NEVER run `python worldgen.py` without explicit user permission.** The overworld `.room` files in `rooms/` contain hand-edited changes that worldgen will overwrite. Running it will destroy manual edits. Always warn the user that data will be lost before re-running.

**After any changes to `server/ai_generator.py`, `server/npc_chat.py`, `tools/content_viewer.py`, or `.env`, run `python tools/test_api_leak.py` to verify the Anthropic API key cannot leak into CLI subprocess calls.** AI content generation uses the Claude CLI (subscription-based) and must never call the API directly; NPC chat is the one exception (`NPC_BACKEND=api`). All 6 tests must pass.

**Test suites** in `tools/`: `test_api_leak.py` (6 tests — API key safety), `test_npc_api.py` (7 tests — NPC chat over the API, against a local stand-in, nothing billed), `test_content_library.py` (23 tests — library CRUD/persistence), `test_npc_prompts.py` (NPC prompt generation), `test_treasure_trap.py` (10 tests — trap room lock/unlock, item hiding during lockdown, treasure cell eligibility, challenging tier randomness), `test_monster_sprites.py` (5 tests — sculpt recipe validation, prompt examples, rendering through Node), `test_client_audio.py` (11 tests — volumes, saved settings, muting; client JS in Node), `test_client_input.py` (9 tests — chat history, audio popover keyboard; client JS in Node). Run all with `python tools/test_<name>.py`.

**Integration tests** in `tools/`: `test_movement.py` (7 tests — spawn, walk, wall collision, room exit), `test_combat.py` (7 tests — sword hit, cooldown, kill, contact damage, knockback, projectile), `test_monster_scripts.py` (7 tests — wander, timing, projectile, charge, patrol, all-behaviors sweep), `test_multiplayer.py` (17 tests — presence, enter/leave, chat, combat visibility, revival, /roll, whispers, AFK), `test_reachability.py` (7 tests — BFS, dungeon generation across all types, boss/item reachability, key solvability with exploration simulation, disconnected room detection). Run all with `python tools/run_integration_tests.py` or individually. Uses `test_harness.py` (MockWebSocket, GameClock, headless tick simulation). Dungeon tests iterate all `DUNGEON_TYPES` automatically.

**Avoid calling the Anthropic API directly unless expressly permitted by the user.** If you must call it (e.g. for testing), always set `metadata={"user_id": "claude-code"}` so the call is identifiable in the Console. Claude API docs: https://platform.claude.com/docs/en/api/overview

**All AI prompt text must live in `server/prompts/*.txt` files**, loaded at runtime via `_load_prompt()`. Never inline prompt strings in Python code. Use `{{placeholder}}` syntax for template variables.

## Directory Structure

```
├── mud_server.py          # Main entry point
├── worldgen.py            # Offline world generator (DO NOT run without permission)
├── client/                # Browser-served HTML + JS
│   └── art/               # Sprite sheets (PNG) + UI font, atlas in client/art_data.js
├── server/                # Python modules imported by mud_server
│   └── prompts/           # AI prompt templates ({{placeholder}} syntax)
├── audio/                 # All game audio
│   ├── music/             # MP3 tracks by area (overworld, dungeon1-3, other)
│   └── sfx/               # AI-generated WAV sound effects by category
├── rooms/                 # .room data files + dungeon template subdirs
├── data/                  # tiles.json, monsters.json, npc_sprites.json
├── tools/                 # Dev utilities (renderers, content viewer, tests)
│   └── art/               # Sprite sheet sources (Node, no deps) -> `node tools/art/build.js`
├── docs/                  # Architecture docs, system references, planning docs
├── deploy/                # Nginx config, redirect page, llama-server install scripts + systemd unit
└── local_ignore/          # Local-only files (SSH keys, archives) — gitignored
```

## Key Conventions

- **Client state**: all mutable state on shared `G` namespace (`game_state.js`) — sub-objects: `G.conn`, `G.player`, `G.room`, `G.ui`, `G.fx`, `G.debug`.
- **Server state**: all mutable state on `GameState` singleton (`from server.state import game`).
- **Player vs Avatar**: `Player` = session/identity (name, hp, room). `Avatar` = physical presence (x, y, direction). `player.avatar` is `None` during room transitions. Use `avatars_in_room()` for combat/targeting, `players_in_room()` for broadcasting.
- **Data-driven**: tiles, monsters, NPC sprites loaded from JSON in `data/`. Tilemaps use 2-char codes (`"GR"`, `"DW"`). AI-generated tiles use `[colorKey, x, y, w, h]` rect layers; AI-generated monsters use sculpt recipes (see Art). All rooms from `.room` files.
- **Art**: built-in art is PNG sprite sheets in `client/art/`, looked up by key in `client/art_data.js` (`mon_slime`, `obj_tree`, `item_key`…). `tools/art/*.js` generate them: run `node tools/art/build.js` after editing (`--check` reports drift, `--only=<sheet>` rebuilds one). Repainting a PNG by hand is fine, but a later full rebuild overwrites it. AI-generated monsters are recipes of shaded ellipsoids plus small pixel maps (`"style": "sculpt"`), drawn by `client/sculpt.js` with the same technique as `tools/art/monsters.js`; it derives the walk and death frames itself. The recipe format is described in `server/prompts/monster_sprite_system.txt` and checked by `validate_sculpt_sprite()`. The rect recipes in `data/*.json` are still sent to clients but only drawn for AI-generated kinds, with an automatic outline/shading pass. `scene.js` paints rooms from the tilemap; a new built-in tile id must be added there. New static files need a `STATIC_FILES` entry in `mud_server.py` (and in `tools/content_viewer.py` if the viewer uses them).
- **Light**: `renderDarkness()` covers torches, dark rooms and time of day. Outdoor rooms (`ow_*`, `town_square`, `clearing`, `forest_path`) follow a shared clock (24 real minutes per day, mostly daylight); it is visual only. Pin it with `/tweak` → Camera & Light.
- **AI backend**: Claude CLI by default (`AI_BACKEND=cli`). `.env` must NOT set `AI_BACKEND=api`. NPC chat reads `NPC_BACKEND` first and falls back to `AI_BACKEND`; `NPC_BACKEND=api` (Claude Haiku, billed to the key in `ANTHROPIC_API_KEY`) is allowed. Content generation runs only on `cli` or `api`; any other value turns it off. Its model is `claude-haiku-5-5` unless `ANTHROPIC_MODEL` is set. Monster `cooldown`/`warmup` count decisions (× `decision_time` = seconds), and generated attack cooldowns are capped at 12 seconds. NPC chat supports `cli`, `api`, `llamacpp` (local llama.cpp via [LLMFacade](https://github.com/Coamithra/LLMFacade) — formerly `ollama`, which is still accepted as a deprecated alias). Local-model knobs: `LLAMACPP_BASE_URL` (default `http://localhost:8080/v1`) and `LLAMACPP_MODEL`.
- **Logging** via `server/log.py` — never use bare `print()`:
  - `log.debug(msg)` → sidebar + file + stdout
  - `log.server(msg)` → file + stdout only
  - `log.event(kind, text)` → sidebar + file + stdout (structured)
- **DEBUG_MODE**: `from server.constants import DEBUG_MODE` — evaluated at import from env.
- **Boss monsters**: use `monster.is_boss` — never hardcode boss checks to a kind.

### System References

Detailed implementation notes for each game system:

- [Combat & Netcode](docs/SYSTEMS_COMBAT.md) — sword hitbox, knockback, collision, server-auth movement, entity interpolation, lag compensation, dead reckoning, monster movement, debug tools
- [Dungeons](docs/SYSTEMS_DUNGEONS.md) — topology, item/key placement, difficulty tiers, trap rooms, locked doors, dark rooms, dungeon map/compass
- [NPCs](docs/SYSTEMS_NPC.md) — chat backends, prompt tuning, gifts, guards, conversation seeding, quest events
- [Items & Player](docs/SYSTEMS_ITEMS.md) — lantern, tide medallion, spirit jar, treasure chest, seal fragment, revival, item pickup, reveal tilemap, portal tiles
- [Audio & SFX](docs/SYSTEMS_AUDIO.md) — AudioGen SFX pipeline, manifest format, generation tool, prompt tips

A full-codebase correctness/quality review (July 2026) lives in [docs/CODE_REVIEW_2026-07.md](docs/CODE_REVIEW_2026-07.md) — findings by severity with verified line references. All High/Medium findings and nearly all Lows were implemented in July 2026 (line numbers in the doc predate those fixes); intentionally skipped: the `_build_spectate_room_msg`/`send_room_enter` dedup refactor, the admin-endpoint plaintext-listener exposure (deployment topology), and the `WalkState.room_id`/`monster_idx` write-only fields.

## Key Gotchas

- **Client script load order**: `game_state.js` → `tweak.js` → `art_data.js` → `art.js` → `sculpt.js` → `scene.js` → `title.js` → `tiles.js` → `sprite_data.js` → `sprites.js` → `music.js` → `renderer.js` → `fx.js` → `net.js` → inline init/gameLoop → `input.js`
- **Import order** avoids circular deps: `constants` → `state` → `log` → `models` → `net` → `rooms` → `validation` → `dungeon_types` → `dungeon_topology` → `dungeons` → `quests` → `lifecycle` → `behavior_engine` → `commands` → `combat` → `debug_monsters` → `mud_server`.
- **Command queue**: websocket messages append to `player.command_queue`, drained by `game_tick()`. Only `ping` handled directly.
- **game_tick() is synchronous** — no `await` mid-tick. Messages batched as tuples, flushed after tick.
- **Room transitions**: avatar set to `None` during `do_room_transition()`. `avatars_in_room()` excludes avatar-less players.
- **Dungeon room resolution is synchronous** — no JIT AI generation. Custom rooms from library pool or precreated fallback.
- **Tile properties** in `custom_tile_recipes[tile_id]` — no separate walkability sets.
- **`websockets` is pinned at 16.0** (modern `asyncio` API). HTTP routing lives in the standalone `process_request(connection, request)` callback passed to `websockets.asyncio.server.serve()` — it returns a `websockets.http11.Response` to serve files/admin endpoints, or `None` to let `/ws` upgrade. The handshake is GET-only and v16's `http11.Request.parse()` rejects non-GET *before* `process_request` runs, so a module-level shim (`_parse_request_allowing_post`) monkeypatches `Request.parse` to also accept POST (stashing the method on the request) — this keeps the POST-only `/clear-log` endpoint working. (Pre-16 used a `_GameServerProtocol(WebSocketServerProtocol)` subclass overriding `read_http_request()`; that legacy API was removed in v13+.)
- **WebSocket bypasses nginx** — client connects `wss://` directly to Python on port 8443 (TLS via Python `ssl`). nginx only serves static files.
- **Mobile layout**: `scaleForMobile()` in `client/client.html` toggles `body.landscape` on orientationchange/resize. Portrait reserves 180px for bottom controls (virtual joystick bottom-left, action buttons stacked right). Landscape overlays the joystick bottom-left and action buttons bottom-right on the canvas corners (no vertical reserve), so the canvas can use the full viewport height.

### Debug Draw Mode

`/draw` (debug only) enables in-game tile editing:

- **Tile palette** appears below chat bar: room tiles + expandable "All Tiles" (56 built-in)
- **LMB/RMB** click palette tiles to bind, then click canvas to place
- **Smart undo**: placing same tile twice restores the original; placing on an identical tile is a no-op
- **Edge sync**: placing on room border auto-updates neighbor room's corresponding tile (walkable→predominant walkable, wall→predominant wall)
- **Instant persistence**: `.room` files saved to disk on every edit
- **Server state**: `game.draw_overrides` tracks originals + linked neighbor overrides for undo
- **Key files**: `server/commands.py` (`_cmd_draw`, `_process_draw_tile`), `server/rooms.py` (`save_room_tilemap`), `client/client.html` (palette HTML/CSS/JS), `client/input.js` (canvas click/contextmenu), `client/renderer.js` (`renderDrawMode`)

### Debug Tweak Console

`/tweak` (debug only) opens a runtime parameter tweaking panel to the right of the game canvas:

- **Panel layout**: right sidebar (380px), coexists with `/draw` palette, collapsible groups with filter bar
- **Client constants**: `const` changed to `let` in game_state.js, fx.js, renderer.js, music.js; registered via `registerTweak()` getter/setter pattern in `client/tweak.js`
- **Server constants**: whitelist in `TWEAKABLE_SERVER_CONSTANTS` dict in `server/commands.py` (49 constants across 9 groups: Combat, HP & Items, Monsters, Movement, Dungeon, Lifecycle, Gauntlet, NPC & Guards, Variants); updates via `setattr()` on constants module; sent to client on `/tweak` toggle
- **Monster scripts**: per-kind stats + behavior rule params; server sends built-in monster registry (excludes AI-generated); patches existing instances on change
- **Controls**: direct input field + slider (when min/max defined) + -/+ buttons + reset per param
- **Export**: copies all non-default values to clipboard as readable text
- **Key files**: `client/tweak.js` (registry + UI), `client/client.html` (panel HTML/CSS), `server/commands.py` (`_cmd_tweak`, `_process_tweak`, `_process_tweak_monster`)
- **Script load order**: `game_state.js` -> `tweak.js` -> `art_data.js` -> `art.js` -> `sculpt.js` -> `scene.js` -> `title.js` -> ... (tweak.js must load after game_state.js but before other scripts that call `registerTweak()`)

## Workflow Preferences

- **Prefer self-hosted/local tools** over cloud APIs when quality is comparable. The user has an RTX 4070 Ti (12GB) and prefers owning the toolchain. Lead with open-source options first; suggest cloud APIs only as fallback.
- **Preserve client-side feel.** When there's a client/server mismatch, adjust the server to match what feels good on the client — not the other way around. Only change client feel if the user explicitly asks.
- **Don't time client UI on server messages.** Client should hold its current visual state (overlays, death screens, transitions) until the actual WebSocket message arrives. Never use `setTimeout` to anticipate server responses.

## Running

```
python mud_server.py
```

Opens on http://localhost:8080.

## OST Site (`/ost`)

Standalone soundtrack player (`client/ost.html`) served at `/ost`. It's an installable, offline-capable PWA: a "Store locally" button caches all tracks via the Cache API, served back offline by `client/sw.js`. The service worker is root-scoped (the audio/icons live at `/`) but only ever *handles* a fixed allowlist of OST assets — every other request, including the game, passes straight through. `client/manifest.json` + `icon-*.png` provide install metadata; regenerate the icons (ported from the canvas album art) with `python tools/gen_ost_icons.py`. Asset routes live in `STATIC_FILES` in `mud_server.py`. Offline support requires a secure context (prod HTTPS is fine; `localhost` is exempt). **When adding/removing a track, update the list in BOTH `ost.html` (`TRACKS`) and `sw.js` (`TRACK_URLS`).**

## Hosting (Hetzner Cloud VPS)

- **Server:** Hetzner CX22, Ubuntu 24.04 — IP `46.225.218.207`
- **SSH:** `ssh root@46.225.218.207` — Code at `/opt/NotZelda/`
- **Services:** `notzelda` (game) + `notzelda-llama` (llama-server for NPC chat).
  - `systemctl restart notzelda` / `journalctl -u notzelda -f`
  - `systemctl restart notzelda-llama` / `journalctl -u notzelda-llama -f`
- **NPC chat backend:** `NPC_BACKEND=api` in `.env` uses Claude Haiku over the API; without it, NPC chat uses the local model described here. `llama-server` (llama.cpp) reached via [LLMFacade](https://github.com/Coamithra/LLMFacade) external mode. Hetzner runs it on port **8081** (port 8080 is the game server); local dev typically uses 8080. `.env` sets `AI_BACKEND=llamacpp` (`ollama` is a deprecated alias). Model + URL come from `LLAMACPP_MODEL` / `LLAMACPP_BASE_URL`. CPU-only — keep `--parallel` low and `--ctx-size` matched to `MAX_HISTORY * avg-msg-len + system prompt + max_tokens`.
- **Deploy:** `cd /opt/NotZelda && git pull && venv/bin/pip install -r requirements.txt && bash deploy/setup_llamacpp.sh && systemctl restart notzelda`. The pip step matters: a deploy that bumps a pinned dependency crashes the game on restart without it. The setup script is idempotent — it only installs/updates llama.cpp + the GGUF when something is missing or the `LLAMACPP_VERSION` pinned in the script changed; to upgrade llama.cpp, bump that pin. Full first-time setup (including Ollama removal) is documented in `deploy/README.md`.

## Dependencies

- Python 3.12+
- `websockets` (16.0 — pinned; modern `asyncio` API — the pre-13 legacy `process_request`/`WebSocketServerProtocol` API was removed. See the websockets gotcha under Key Gotchas.)
- `llmfacade[llamacpp]` (for local NPC chat against `llama-server`)
- `pyngrok` (optional, for local dev tunneling)
