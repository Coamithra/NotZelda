"""NPC Chat — LLM-powered NPC conversations.

Players can talk to NPCs by sending chat messages while adjacent.
Each NPC has a personality defined in their .room file.
Conversation history is kept per (player, npc) pair in memory.
"""

import asyncio
import json
import os
import random
import re
import subprocess
import time
from collections import defaultdict

from pathlib import Path

from server.state import game
from server.constants import (
    DEBUG_MODE,
    NPC_RESPONSE_DELAY, NPC_MAX_RESPONSE_LENGTH, NPC_DETECTION_DISTANCE,
    GUARD_SPAWN_COUNT_MIN, GUARD_SPAWN_COUNT_MAX,
)
from server.net import broadcast_to_room, avatars_in_room, send_to
from server import log

# ---------------------------------------------------------------------------
# Prompt loading — templates live in server/prompts/*.txt
# ---------------------------------------------------------------------------

_PROMPTS_DIR = Path(__file__).parent / "prompts"


def _load_prompt(filename: str, **kwargs: str) -> str:
    """Load a prompt template, replacing {{key}} placeholders."""
    text = (_PROMPTS_DIR / filename).read_text(encoding="utf-8").strip()
    for key, value in kwargs.items():
        text = text.replace("{{" + key + "}}", str(value))
    return text

# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------

# Backend: "cli" (Claude CLI), "api" (Anthropic API), "llamacpp" (local llama.cpp via llmfacade).
# NPC_BACKEND applies to NPC chat only and defaults to AI_BACKEND. It is separate because
# AI_BACKEND also drives content generation (ai_generator.py), which must never use the API.
# "ollama" is accepted as a deprecated alias for "llamacpp" so .env files from the previous
# Ollama-based deployment still work; the request goes through llmfacade either way.
NPC_BACKEND = (os.environ.get("NPC_BACKEND") or os.environ.get("AI_BACKEND") or "cli").lower()
if NPC_BACKEND == "ollama":
    NPC_BACKEND = "llamacpp"
NPC_MODEL = "claude-haiku-5-5"
NPC_TIMEOUT = 30.0          # seconds — shorter than content gen
NPC_API_TIMEOUT = 10.0      # API is faster
NPC_API_MAX_TOKENS = 1024   # covers the model's thinking plus the one-sentence reply
NPC_LOCAL_TIMEOUT = 45.0    # seconds — CPU-only inference on CX22 is slow
# Conversation turns per player-NPC pair. Keep small to fit inside the
# llama-server context window — match it to your `--ctx-size` launch flag.
MAX_HISTORY = 4
NPC_CHAT_COOLDOWN = 3.0     # seconds between NPC chat messages per player
GUARD_SUMMON_COOLDOWN = 60.0  # seconds between guard summons per room
NPC_CHATS_PER_HOUR = 150    # server-wide hourly LLM call budget (ignored for llamacpp)

# llama.cpp configuration — talks to a `llama-server` (or `llama-swap`) you run
# yourself, via llmfacade's external mode. Knobs that affect the loaded model
# (context size, KV-cache quantization, GPU offload) live on the llama-server CLI.
LLAMACPP_BASE_URL = os.environ.get("LLAMACPP_BASE_URL", "http://localhost:8080/v1")
LLAMACPP_MODEL = os.environ.get("LLAMACPP_MODEL", "gemma-2-2b-it-q4_k_m")
NPC_LOCAL_MAX_TOKENS = 80   # ~200 chars max output; caps CPU inference time

# Lazy llmfacade handles — built on first use so the import is optional when
# NPC_BACKEND != "llamacpp".
_llamacpp_model = None
# Cached AsyncAnthropic client, built on the first "api" call.
_api_client = None


def _get_llamacpp_model():
    """Return a cached llmfacade Model bound to the configured llama-server."""
    global _llamacpp_model
    if _llamacpp_model is not None:
        return _llamacpp_model
    # Lazy import — keeps llmfacade optional when NPC_BACKEND != "llamacpp".
    from llmfacade import LLM
    llm = LLM.default()
    provider = llm.new_provider(
        "llamacpp",
        base_url=LLAMACPP_BASE_URL,
        log_dir=False,  # NPC chat is high-volume; skip per-convo JSONL logs
    )
    _llamacpp_model = provider.new_model(LLAMACPP_MODEL, max_tokens=NPC_LOCAL_MAX_TOKENS)
    return _llamacpp_model


# Hold strong refs to in-flight warmup tasks so the GC can't drop them mid-ping.
_warmup_tasks: set[asyncio.Task] = set()


def warmup_npc_model():
    """Get the NPC chat backend ready at startup, before players connect.

    llamacpp: fire-and-forget ping to preload the model into memory.
    api: import the SDK and build the client now, because doing it on the first
    chat would stall the game loop. Also reports a missing key early.
    """
    if NPC_BACKEND == "api":
        try:
            _get_api_client()
        except Exception as e:
            log.debug(f"[NPC_CHAT] API client setup failed, NPCs will use static dialog: {e}")
        return
    if NPC_BACKEND != "llamacpp":
        return

    async def _ping():
        from server import npc_kv_cache
        try:
            # This ping runs through slot 0 too — hold the lock and mark the
            # slot cold so a KV-enabled chat doesn't trust a stale "warm" claim.
            async with npc_kv_cache.slot_lock:
                npc_kv_cache.invalidate()
                convo = _get_llamacpp_model().new_conversation(log_dir=False)
                await convo.asend("hi", max_tokens=1)
            log.debug("[NPC_CHAT] llama-server model warmed up")
        except Exception as e:
            log.debug(f"[NPC_CHAT] llama-server warmup failed: {e}")

    loop = asyncio.get_running_loop()
    task = loop.create_task(_ping())
    _warmup_tasks.add(task)
    task.add_done_callback(_warmup_tasks.discard)



# ---------------------------------------------------------------------------
# NPC gift item effects — server-side logic keyed by display name.
# Gift definitions (display_name, condition) are data-driven from .room files.
# The gift tracking flag is auto-generated as gift_{room}_{npc}_{item}.
# "flag" below is the *gameplay* flag (checked by combat, input, etc).
# ---------------------------------------------------------------------------

GIFT_EFFECTS = {
    "Sword": {"effect": "sword", "flag": "has_sword"},
    "Barmaid's Heart Container": {"effect": "heart"},
    "Ghost's Spirit Jar": {"effect": "spirit_jar", "flag": "has_spirit_jar"},
    "Hermit's Spirit Jar": {"effect": "spirit_jar", "flag": "has_spirit_jar"},
    # Items without an entry here get a generic "You obtained X!" message.
}

# ---------------------------------------------------------------------------
# Conversation history — maps (player_name, npc_name) -> list of messages
# ---------------------------------------------------------------------------

_conversations: dict[tuple[str, str], list[dict]] = defaultdict(list)
_last_chat_time: dict[str, float] = {}  # player_name -> last npc chat time
_last_guard_summon: dict[str, float] = {}  # room_id -> last summon time
_angry_streak: dict[tuple[str, str], int] = defaultdict(int)  # (player, npc) -> consecutive angry count
_active_npc_calls: set[tuple[str, str]] = set()  # (player, npc) — NPC is thinking for this player
_last_proximity_dialog: dict[tuple[str, str], str] = {}  # (player, npc) -> last proximity dialog text
_npc_greeting_overrides: dict[tuple[str, str], object] = {}  # (npc_name, room_id) -> callable(player, guard) -> str
ANGRY_STREAK_THRESHOLD = 2  # require N consecutive [ANGRY] before summoning guards


def set_npc_greeting(npc_name: str, room_id: str, fn):
    """Register a dynamic greeting function for an NPC.

    ``fn(player, guard) -> str`` is called each time the NPC is approached.
    This lets quest logic override the static room-file dialog based on
    current game state (e.g. slime alive/dead, player has sword).
    """
    _npc_greeting_overrides[(npc_name, room_id)] = fn


def reset_npc_greeting_for_player(player, npc_name: str, room_id: str):
    """Reset a player's greeting tracker for a specific NPC so the next
    proximity approach triggers dialog again.  Call this from quest code
    when an NPC's greeting text changes (e.g. after quest state advance).
    """
    guards = game.guards.get(room_id, [])
    for guard in guards:
        if guard["name"] == npc_name:
            key = f"{room_id}:{npc_name}:{guard['x']},{guard['y']}"
            player.guard_greeted.discard(key)


def get_npc_greeting(npc_name: str, room_id: str, player, guard) -> str | None:
    """Get the dynamic greeting for an NPC, or None to use the default."""
    fn = _npc_greeting_overrides.get((npc_name, room_id))
    if fn:
        return fn(player, guard)
    return None


def is_npc_thinking(player_name: str, npc_name: str) -> bool:
    """Check if an NPC is currently processing an LLM response for this player."""
    return (player_name, npc_name) in _active_npc_calls


# ---------------------------------------------------------------------------
# Server-wide hourly budget tracking
# ---------------------------------------------------------------------------

_hourly_chat_count = 0
_hourly_reset_time = 0.0  # monotonic — resets every hour

# ---------------------------------------------------------------------------
# Town guard monster — spawned when NPCs call for help
# ---------------------------------------------------------------------------

TOWN_GUARD_MONSTER = {
    "kind": "town_guard",
    "stats": {"hp": 3, "walk_time": 0.25, "decision_time": 1.67, "damage": 2},
    "behavior": {"rules": [
        {"if": "player_within", "range": 6, "do": "move", "direction": "player"},
        {"if": "always", "do": "move", "direction": "random"},
    ]},
    "sprite": {
        "colors": {
            "helmet": "#8090a0", "helmet_dark": "#606e7a", "armor": "#9aa8b8",
            "skin": "#e8c898", "eyes": "#222222", "pants": "#3a4a8a", "boots": "#3a2a1a",
        },
        "yOff": [0, -1],
        "frames": [
            [
                ["helmet",      4, 0, 8, 2],
                ["helmet_dark", 4, 2, 8, 1],
                ["skin",        5, 3, 6, 3],
                ["eyes",        6, 3, 1, 1],
                ["eyes",        9, 3, 1, 1],
                ["armor",       4, 6, 8, 5],
                ["armor",       3, 6, 1, 4],
                ["armor",      12, 6, 1, 4],
                ["skin",        3,10, 1, 1],
                ["skin",       12,10, 1, 1],
                ["pants",       5,11, 6, 2],
                ["boots",       5,13, 2, 2],
                ["boots",       9,13, 2, 2],
            ],
            [
                ["helmet",      4, 0, 8, 2],
                ["helmet_dark", 4, 2, 8, 1],
                ["skin",        5, 2, 6, 3],
                ["eyes",        6, 2, 1, 1],
                ["eyes",        9, 2, 1, 1],
                ["armor",       4, 5, 8, 5],
                ["armor",       3, 5, 1, 4],
                ["armor",      12, 5, 1, 4],
                ["skin",        3, 9, 1, 1],
                ["skin",       12, 9, 1, 1],
                ["pants",       5,10, 6, 2],
                ["boots",       5,12, 2, 2],
                ["boots",       9,12, 2, 2],
            ],
        ],
    },
    "death_sprite": {
        "colors": {"clr": "#9aa8b8"},
        "frames": [
            [["clr", 3, 11, 10, 3], ["clr", 5, 10, 6, 1]],
            [["clr", 1, 12, 3, 2], ["clr", 5, 13, 2, 1], ["clr", 8, 11, 3, 2], ["clr", 12, 13, 3, 1]],
            {"alpha": 0.4, "layers": [["clr", 0, 13, 2, 1], ["clr", 6, 14, 2, 1], ["clr", 13, 13, 2, 1]]},
        ],
    },
}


def register_town_guard():
    """Register the town_guard monster type at startup."""
    from server.validation import register_monster_type
    ok, errors = register_monster_type(TOWN_GUARD_MONSTER)
    if ok:
        game.builtin_monster_ids.add("town_guard")
        log.debug("[CONTENT] Registered monster type: town_guard")
    else:
        log.debug(f"[CONTENT] WARNING: Failed to register town_guard: {errors}")

# ---------------------------------------------------------------------------
# World context (shared across all NPCs)
# ---------------------------------------------------------------------------

def _build_situation_context(guard: dict, room_id: str, player) -> str:
    """Build situational context lines for an NPC's AI prompt.

    Checks room state (alive monsters) and player state (flags, quests) to give
    the NPC awareness of what's happening around them.
    """
    lines = []

    # Equipment awareness
    if player.has_flag("has_sword"):
        lines.append("The adventurer carries a sword.")
    else:
        lines.append("The adventurer is unarmed. You should tell them to visit the Smith in town for a weapon.")

    # Room monster awareness — build conditionally to avoid contradictions
    room_monsters = game.room_monsters.get(room_id, [])
    killed_clearing_slime = (player.has_flag("clearing_slime_killed")
                             and room_id == "clearing")
    for m in room_monsters:
        if m.alive:
            # Skip slime line if this player already killed it (it respawned)
            if killed_clearing_slime and m.kind == "slime":
                continue
            # Clarify monster type for small models
            lines.append(f"There is a monster (a {m.kind}) lurking nearby. You keep a nervous eye on it.")

    if killed_clearing_slime:
        lines.append("This adventurer slew the slime monster that once lurked here. You are grateful and impressed.")
    elif room_monsters and all(not m.alive for m in room_monsters):
        lines.append("The monsters that lurked here have been slain.")

    return "\n".join(lines)


def _build_system_prompt(guard: dict, room_id: str, player_name: str, player_desc: str,
                         player_flags: set | None = None,
                         situation_context: str = "") -> tuple[str, str]:
    """Build a system prompt for NPC conversation.

    Returns (static_prompt, dynamic_prompt) — split so the llamacpp backend can
    reuse a saved KV cache of the static part (see npc_kv_cache.py).
    The static part is per-NPC (the same for all players talking to this NPC).
    The dynamic part is per-player (small, changes per conversation).
    """
    room = game.rooms.get(room_id, {})
    room_name = room.get("name", room_id)
    biome = room.get("biome", "unknown")

    personality = guard.get("personality", "")
    if not personality:
        personality = f"A {guard['sprite']} who lives in this area."

    world_context = _load_prompt("npc_world_context.txt")
    static = _load_prompt("npc_system_static.txt",
                          npc_name=guard['name'],
                          room_name=room_name,
                          biome=biome,
                          personality=personality,
                          world_context=world_context)

    # Dynamic part — player-specific context (kept small to preserve cache hits)
    gift_section = ""
    gift = guard.get("gift")
    if gift:
        prompt_name = "a " + gift["display_name"].lower()
        # Check the gift tracking flag (and gameplay flag for non-stackable items)
        already_has = bool(player_flags and gift["flag"] in player_flags)
        if not already_has and player_flags:
            effect_info = GIFT_EFFECTS.get(gift["display_name"], {})
            gameplay_flag = effect_info.get("flag") if isinstance(effect_info, dict) else None
            # Spirit jars are stackable — don't block based on gameplay flag
            if gameplay_flag and gameplay_flag != "has_spirit_jar" and gameplay_flag in player_flags:
                already_has = True
        if already_has:
            gift_section = "\n\n" + _load_prompt("npc_gift_already_given.txt",
                                                  item_name=prompt_name)
        else:
            gift_section = "\n\n" + _load_prompt("npc_gift_available.txt",
                                                  item_name=prompt_name,
                                                  condition=gift["condition"])

    dynamic = _load_prompt("npc_system_dynamic.txt",
                           player_name=player_name,
                           player_desc=player_desc) + gift_section

    if situation_context:
        dynamic += "\n\n" + _load_prompt("npc_situation_context.txt",
                                          situation_lines=situation_context)

    return static, dynamic


# ---------------------------------------------------------------------------
# LLM call (simplified — no JSON parsing needed, just text)
# ---------------------------------------------------------------------------

def _active_backend_and_model() -> tuple[str, str]:
    """Resolve NPC_BACKEND to a concrete (backend, model_id) pair.

    Anything other than ``llamacpp``/``api`` falls back to the Claude CLI.
    """
    if NPC_BACKEND == "llamacpp":
        return "llamacpp", LLAMACPP_MODEL
    if NPC_BACKEND == "api":
        return "api", NPC_MODEL
    return "cli", NPC_MODEL


async def _call_npc_llm(static_prompt: str, dynamic_prompt: str,
                        messages: list[dict],
                        npc_name: str = "", room_id: str = "") -> tuple[str | None, str]:
    """Call the LLM for NPC conversation. Returns (text, kv_status).

    `kv_status` is one of "off"/"warm"/"restore"/"warmup"/"fail" for the
    llamacpp backend (used to tag log lines for cold-vs-warm latency
    inspection); always "n/a" for cli/api backends.
    """
    backend, _ = _active_backend_and_model()
    try:
        if backend == "llamacpp":
            return await _call_llamacpp(static_prompt, dynamic_prompt, messages,
                                        npc_name, room_id)
        elif backend == "api":
            return await _call_api(static_prompt, dynamic_prompt, messages), "n/a"
        else:
            return await _call_cli(static_prompt, dynamic_prompt, messages), "n/a"
    except asyncio.TimeoutError:
        log.debug("[NPC_CHAT] Timeout waiting for LLM response")
        return None, "n/a"
    except Exception as e:
        log.debug(f"[NPC_CHAT] LLM call failed: {type(e).__name__}: {e}")
        return None, "n/a"


async def _call_cli(static_prompt: str, dynamic_prompt: str,
                    messages: list[dict]) -> str:
    """Call the local Claude CLI for NPC chat."""
    system_prompt = static_prompt + "\n\n" + dynamic_prompt

    # Build a conversation prompt from history
    parts = [system_prompt, ""]
    for msg in messages:
        role = "Player" if msg["role"] == "user" else "You"
        parts.append(f"{role}: {msg['content']}")

    combined = "\n".join(parts)
    env = {k: v for k, v in os.environ.items()
           if k not in ("CLAUDECODE", "ANTHROPIC_API_KEY")}

    proc = await asyncio.wait_for(
        asyncio.get_running_loop().run_in_executor(
            None,
            lambda: subprocess.run(
                ["claude", "-p", combined, "--output-format", "json",
                 "--model", NPC_MODEL],
                capture_output=True, text=True, encoding="utf-8",
                timeout=int(NPC_TIMEOUT), env=env,
            )
        ),
        timeout=NPC_TIMEOUT + 5,
    )

    if proc.returncode != 0:
        raise RuntimeError(f"Claude CLI exited {proc.returncode}: {proc.stderr[:300]}")

    # Parse CLI JSON output
    try:
        cli_output = json.loads(proc.stdout)
        text = cli_output.get("result", proc.stdout)
    except json.JSONDecodeError:
        text = proc.stdout

    return text.strip()


def _get_api_client():
    """Return a cached async Anthropic client for NPC chat."""
    global _api_client
    if _api_client is not None:
        return _api_client
    # Lazy import — only the "api" backend needs the SDK.
    import anthropic

    api_key = os.environ.get("ANTHROPIC_API_KEY")
    if not api_key:
        raise RuntimeError("ANTHROPIC_API_KEY not set")
    _api_client = anthropic.AsyncAnthropic(
        api_key=api_key, timeout=NPC_API_TIMEOUT, max_retries=1)
    return _api_client


async def _call_api(static_prompt: str, dynamic_prompt: str,
                    messages: list[dict]) -> str | None:
    """Call the Anthropic API for NPC chat.

    Returns None when there is no usable line (declined, or cut off before any
    text), so the caller falls back to the NPC's static dialog.

    The prompt is not marked for caching: it is shorter than the model's
    minimum cacheable prefix, so a marker would do nothing.
    """
    client = _get_api_client()
    # The outer timeout covers the SDK's retry as well as the first attempt.
    response = await asyncio.wait_for(
        client.messages.create(
            model=NPC_MODEL,
            max_tokens=NPC_API_MAX_TOKENS,
            output_config={"effort": "low"},
            system=static_prompt + "\n\n" + dynamic_prompt,
            messages=messages,
            metadata={"user_id": "notzelda-npc-chat"},
        ),
        timeout=NPC_API_TIMEOUT,
    )
    if response.stop_reason == "refusal":
        log.debug("[NPC_CHAT] API declined to answer, using static dialog")
        return None
    # A reply can start with thinking blocks, so pick text by type, not position.
    text = "".join(b.text for b in response.content if b.type == "text").strip()
    if not text:
        log.debug(f"[NPC_CHAT] API reply had no text (stop_reason={response.stop_reason})")
        return None
    return text


async def _call_llamacpp(static_prompt: str, dynamic_prompt: str,
                         messages: list[dict],
                         npc_name: str = "", room_id: str = "") -> tuple[str, str]:
    """Call a local llama.cpp server (`llama-server`) via llmfacade.

    Context size, KV-cache quantization, and GPU offload are server-launch
    flags on `llama-server`, not handled here — we just hand it the system
    prompt and conversation history through llmfacade's external mode.

    For NPCs in `npc_kv_cache.ENABLED_KEYS`, restores the saved static-prompt
    KV into slot 0 before the chat completion so prefill skips the static
    portion. The slot lock covers prepare + chat so two concurrent calls
    don't clobber each other's restored state.

    Returns (response_text, kv_status) — kv_status one of off/warm/restore/warmup/fail.
    """
    from server import npc_kv_cache

    async def _do_chat() -> str:
        convo = _get_llamacpp_model().new_conversation(
            system_blocks=[static_prompt + "\n\n" + dynamic_prompt],
            log_dir=False,
        )
        for msg in messages[:-1]:
            if msg["role"] == "user":
                convo.add_user_message(msg["content"])
            else:
                convo.add_assistant_message(msg["content"])
        last_user = messages[-1]["content"] if messages and messages[-1]["role"] == "user" else None
        resp = await asyncio.wait_for(convo.asend(last_user), timeout=NPC_LOCAL_TIMEOUT)
        return resp.text.strip()

    if npc_kv_cache.is_enabled(room_id, npc_name):
        async with npc_kv_cache.slot_lock:
            kv_status = await npc_kv_cache.prepare(static_prompt, room_id, npc_name)
            text = await _do_chat()
        return text, kv_status

    # Non-KV-enabled chats still run through slot 0 — take the same lock and
    # invalidate _active_slot so this completion can't clobber a warm KV cache
    # while it still reports "warm". The next enabled chat re-restores.
    async with npc_kv_cache.slot_lock:
        npc_kv_cache.invalidate()
        text = await _do_chat()
    return text, "off"


# ---------------------------------------------------------------------------
# Public API
# ---------------------------------------------------------------------------

def find_adjacent_npc(room_id, avatar) -> dict | None:
    """Find an NPC adjacent to the avatar (Manhattan distance, float-aware)."""
    if avatar is None:
        return None
    for guard in game.guards.get(room_id, []):
        dx = abs(avatar.x - guard["x"])
        dy = abs(avatar.y - guard["y"])
        if dx + dy <= NPC_DETECTION_DISTANCE:
            return guard
    return None


async def handle_npc_chat(player, guard: dict, text: str):
    """Handle a player chatting with an NPC via LLM.

    1. Broadcast the player's message so everyone sees it
    2. Send a 'thinking' indicator
    3. Call LLM with conversation history
    4. Broadcast the NPC's response
    """
    global _hourly_chat_count, _hourly_reset_time

    # Rate limit — cooldown starts from when NPC last responded
    now = time.monotonic()
    last = _last_chat_time.get(player.name, 0)
    if now - last < NPC_CHAT_COOLDOWN:
        return
    _last_chat_time[player.name] = now  # prevent dupes during LLM call

    npc_name = guard["name"]
    conv_key = (player.name, npc_name)

    # Don't start a new LLM call if this NPC is already thinking for this player
    if conv_key in _active_npc_calls:
        return

    # --- Server-wide hourly budget (skipped for llamacpp — it's free) ---
    if NPC_BACKEND != "llamacpp":
        if now - _hourly_reset_time >= 3600:
            _hourly_chat_count = 0
            _hourly_reset_time = now

        if _hourly_chat_count >= NPC_CHATS_PER_HOUR:
            # Budget exhausted — fall back to static dialog
            response = guard.get("dialog") or "..."
            log.event("NPC_CHAT", f"BUDGET — {npc_name} used static dialog for {player.name}")
            await asyncio.sleep(1.0)
            _last_chat_time[player.name] = time.monotonic()
            await broadcast_to_room(player.room, {
                "type": "chat",
                "from": npc_name,
                "text": response,
            })
            return

        _hourly_chat_count += 1

    # Seed conversation with NPC's proximity greeting so the AI knows what it said.
    # Use the stored dynamic dialog if available (from quest handlers), fall back to static.
    if not _conversations[conv_key]:
        greeting = _last_proximity_dialog.pop(conv_key, "") or guard.get("dialog", "")
        if greeting:
            _conversations[conv_key].append({"role": "user", "content": "(approaches)"})
            _conversations[conv_key].append({"role": "assistant", "content": greeting})

    # Add player message to history
    _conversations[conv_key].append({"role": "user", "content": text})

    # Trim history
    if len(_conversations[conv_key]) > MAX_HISTORY * 2:
        trimmed = _conversations[conv_key][-MAX_HISTORY * 2:]
        # The API rejects a history that opens with the NPC's own line.
        while trimmed[0]["role"] != "user":
            trimmed.pop(0)
        _conversations[conv_key] = trimmed

    # Build system prompt (static is per-NPC, dynamic is per-player)
    situation = _build_situation_context(guard, player.room, player)
    static_prompt, dynamic_prompt = _build_system_prompt(
        guard, player.room, player.name,
        player.description or "a wandering adventurer",
        player.flags,
        situation_context=situation)

    # Dump full chatlog to guard.txt for debugging (debug mode only)
    if DEBUG_MODE:
        try:
            system_prompt = static_prompt + "\n\n" + dynamic_prompt
            with open("guard.txt", "a", encoding="utf-8") as gf:
                gf.write(f"\n{'='*60}\n")
                gf.write(f"[{time.strftime('%Y-%m-%d %H:%M:%S')}] {npc_name} -> {player.name}\n")
                gf.write(f"{'='*60}\n\n")
                gf.write(f"--- SYSTEM ---\n{system_prompt}\n\n")
                for msg in _conversations[conv_key]:
                    role = "USER" if msg["role"] == "user" else "ASSISTANT"
                    gf.write(f"--- {role} ---\n{msg['content']}\n\n")
        except Exception:
            pass

    # Show thinking indicator to all players in the room
    _active_npc_calls.add(conv_key)
    await broadcast_to_room(player.room, {
        "type": "npc_thinking", "name": npc_name,
    })

    # Call LLM — wrapped in try/finally to guarantee thinking bubble cleanup.
    # handle_npc_chat runs via ensure_future, so uncaught exceptions are silent.
    response = None
    kv_status = "n/a"
    llm_elapsed = 0.0
    try:
        t0 = time.monotonic()
        response, kv_status = await _call_npc_llm(static_prompt, dynamic_prompt,
                                                  _conversations[conv_key],
                                                  npc_name=npc_name,
                                                  room_id=player.room)
        llm_elapsed = time.monotonic() - t0

        # NPCs should pause before responding (feels more natural)
        if llm_elapsed < NPC_RESPONSE_DELAY:
            await asyncio.sleep(NPC_RESPONSE_DELAY - llm_elapsed)
    except Exception as e:
        log.debug(f"[NPC_CHAT] LLM call failed for {npc_name}: {type(e).__name__}: {e}")

    try:
        if not response:
            # Fallback to static dialog
            response = guard.get("dialog", "...")
            if not response:
                response = "..."

        # Clean up response — remove quotes, truncate
        raw_response = response  # keep original for debug log
        response = response.strip('"\'')

        # Check for special tags before cleanup — forced-choice classification tags
        is_angry = "[ANGRY]" in response
        give_item = "[GIVE_ITEM]" in response

        # Consecutive-angry filter: only summon guards after N angry responses in a row
        if is_angry:
            _angry_streak[conv_key] += 1
            summon_guards = _angry_streak[conv_key] >= ANGRY_STREAK_THRESHOLD
        else:
            _angry_streak[conv_key] = 0
            summon_guards = False

        # Also support legacy [CALL_GUARDS] tag (e.g. from CLI/API backends)
        if "[CALL_GUARDS]" in response:
            summon_guards = True

        # Strip all classification tags from the response
        response = re.sub(r'\[(FRIENDLY|NEUTRAL|ANGRY|CALL_GUARDS|GIVE_ITEM)\]', '', response).strip()

        # Strip emojis and *actions* — small models love these
        response = re.sub(r'\*[^*]+\*', '', response)  # *winks*, *laughs*, etc.
        response = re.sub(
            r'[\U0001F600-\U0001F64F\U0001F300-\U0001F5FF\U0001F680-\U0001F6FF'
            r'\U0001F900-\U0001F9FF\U00002702-\U000027B0\U0000FE00-\U0000FE0F'
            r'\U0001FA00-\U0001FA6F\U0001FA70-\U0001FAFF\U00002600-\U000026FF'
            r'\U0000200D\U00002B50]+', '', response)
        response = re.sub(r'\s{2,}', ' ', response).strip()

        # Trim trailing incomplete sentence (small models hard-stop at token limit)
        if response and response[-1] not in '.!?':
            last_sentence = max(response.rfind('.'), response.rfind('!'), response.rfind('?'))
            if last_sentence > 20:  # only if we keep a reasonable chunk
                response = response[:last_sentence + 1]

        if len(response) > NPC_MAX_RESPONSE_LENGTH:
            # Truncate at last sentence boundary, fall back to hard cut
            truncated = response[:NPC_MAX_RESPONSE_LENGTH]
            last_sentence = max(truncated.rfind('.'), truncated.rfind('!'), truncated.rfind('?'))
            if last_sentence > 40:
                response = truncated[:last_sentence + 1]
            else:
                response = response[:NPC_MAX_RESPONSE_LENGTH - 3] + "..."

        # Add NPC response to history (without tags)
        _conversations[conv_key].append({"role": "assistant", "content": response})

        # Cooldown starts from when the NPC finishes responding
        _last_chat_time[player.name] = time.monotonic()

        # Log and broadcast NPC response
        room_name = game.rooms.get(player.room, {}).get("name", player.room)
        _backend, _model = _active_backend_and_model()
        kv_tag = f" kv={kv_status}" if kv_status != "n/a" else ""
        log.event("NPC_CHAT",
                  f"[{_backend}:{_model}{kv_tag} {llm_elapsed:.2f}s] "
                  f"{npc_name} -> {player.name} ({room_name}): {response}")
        if raw_response != response:
            log.event("NPC_RAW", f"{npc_name}: {raw_response}")
        # Print raw response to sidelog (encode-safe for Windows cp1252 console)
        safe_raw = raw_response.encode("ascii", errors="replace").decode("ascii")
        log.server(f"[NPC_RAW] [{_backend}:{_model}] {npc_name}: {safe_raw}")
        await broadcast_to_room(player.room, {
            "type": "chat",
            "from": npc_name,
            "text": response,
        })

        # Spawn guards if the NPC called for them
        if summon_guards:
            await _spawn_summoned_guards(player.room, guard["x"], guard["y"], npc_name, player.name)

        # Grant item if the NPC decided to give one
        if give_item:
            await _grant_npc_gift(player, guard)
    except Exception as e:
        log.debug(f"[NPC_CHAT] Response processing failed for {npc_name}: {type(e).__name__}: {e}")
    finally:
        _active_npc_calls.discard(conv_key)


async def _grant_npc_gift(player, guard: dict):
    """Grant an NPC's special item to the player (gift defined in .room file)."""
    gift = guard.get("gift")
    if not gift:
        return
    flag = gift["flag"]  # auto-generated gift tracking flag
    if player.has_flag(flag):
        return  # Already received this NPC's gift

    display_name = gift["display_name"]
    effect_info = GIFT_EFFECTS.get(display_name, {})
    effect = effect_info.get("effect") if isinstance(effect_info, dict) else None
    gameplay_flag = effect_info.get("flag") if isinstance(effect_info, dict) else None

    # Check gameplay flag too (player may have gotten the item another way)
    # Spirit jars are stackable — skip this block for them
    if gameplay_flag and gameplay_flag != "has_spirit_jar" and player.has_flag(gameplay_flag):
        player.grant_flag(flag)  # Mark gift as given so NPC won't try again
        return

    player.grant_flag(flag)
    if gameplay_flag == "has_spirit_jar":
        player.spirit_jar_count += 1
    elif gameplay_flag:
        player.grant_flag(gameplay_flag)
    log.event("NPC_GIFT", f"{guard['name']} gave {display_name} to {player.name}")

    if effect in ("sword", "heart", "spirit_jar"):
        # Use item pickup animation (golden glow + sparkles + hold pose)
        await send_to(player, {"type": "item_obtained", "item_type": effect, "item_name": display_name})
        await broadcast_to_room(player.room, {
            "type": "item_effect", "item_type": effect, "name": player.name,
        }, exclude=player.ws)
    else:
        # Generic item obtained message. Client (client/net.js) keys the pickup
        # animation off item_type/item_name — mirror the GIFT_EFFECTS shape so
        # generic gifts get client feedback too; keep item/name for compatibility.
        item_key = display_name.lower().replace(" ", "_")
        await send_to(player, {
            "type": "item_obtained",
            "item_type": item_key,
            "item_name": display_name,
            "item": item_key,
            "name": display_name,
        })

    if effect == "heart":
        # +1 heart (2 HP), heal to new max
        player.max_hp += 2
        player.hp = player.max_hp
        await send_to(player, {
            "type": "hp_update",
            "hp": player.hp,
            "max_hp": player.max_hp,
        })


async def _spawn_summoned_guards(room_id: str, npc_x: int, npc_y: int, npc_name: str, target_player: str):
    """Spawn 3-5 town guard monsters near an NPC who called for help."""
    from server.constants import ROOM_COLS, ROOM_ROWS
    from server.models import Monster

    # Cooldown — don't spam guards
    now = time.monotonic()
    last = _last_guard_summon.get(room_id, 0)
    if now - last < GUARD_SUMMON_COOLDOWN:
        return
    _last_guard_summon[room_id] = now

    # Don't spawn if there are already summoned guards in this room
    existing = game.room_monsters.get(room_id, [])
    if any(m.kind == "town_guard" and m.alive for m in existing):
        return

    room = game.rooms.get(room_id)
    if not room:
        return
    tilemap = room["tilemap"]
    guards = game.guards.get(room_id, [])
    player_positions = {(a.x, a.y) for _p, a in avatars_in_room(room_id)}

    # Find walkable tiles near the NPC (expanding Manhattan distance rings)
    candidates = []
    for dist in range(1, 6):
        for dx in range(-dist, dist + 1):
            for dy in range(-dist, dist + 1):
                if abs(dx) + abs(dy) != dist:
                    continue
                nx, ny = npc_x + dx, npc_y + dy
                if 0 <= nx < ROOM_COLS and 0 <= ny < ROOM_ROWS:
                    if game.is_walkable_tile(tilemap[ny][nx]):
                        if not any(g["x"] == nx and g["y"] == ny for g in guards):
                            if (nx, ny) not in player_positions:
                                candidates.append((nx, ny))

    if not candidates:
        return

    count = random.randint(GUARD_SPAWN_COUNT_MIN, GUARD_SPAWN_COUNT_MAX)
    random.shuffle(candidates)
    spawn_points = candidates[:count]

    if room_id not in game.room_monsters:
        game.room_monsters[room_id] = []
    monster_list = game.room_monsters[room_id]

    log.event("GUARD_SUMMON", f"{npc_name} called {len(spawn_points)} guards in {room_id}")
    log.debug(f"[GUARDS] {npc_name} summoned {len(spawn_points)} town guards in {room_id}")

    for sx, sy in spawn_points:
        monster = Monster(sx, sy, "town_guard")
        monster.last_action_time = time.monotonic()
        monster._guard_spawn_time = time.monotonic()
        monster._guard_target = target_player
        monster_id = len(monster_list)
        monster_list.append(monster)

        spawn_msg = {
            "type": "monster_spawned",
            "id": monster_id,
            "kind": "town_guard",
            "x": sx,
            "y": sy,
        }
        if "town_guard" in game.custom_sprites:
            spawn_msg["custom_sprites"] = {"town_guard": game.custom_sprites["town_guard"]}
        if "town_guard" in game.custom_death_sprites:
            spawn_msg["custom_death_sprites"] = {"town_guard": game.custom_death_sprites["town_guard"]}

        await broadcast_to_room(room_id, spawn_msg)


def clear_player_history(player_name: str):
    """Clear conversation history for a player (call on disconnect)."""
    keys_to_remove = [k for k in _conversations if k[0] == player_name]
    for k in keys_to_remove:
        del _conversations[k]
    streak_keys = [k for k in _angry_streak if k[0] == player_name]
    for k in streak_keys:
        del _angry_streak[k]
    _active_npc_calls.difference_update(
        {k for k in _active_npc_calls if k[0] == player_name})
    # Purge proximity-dialog entries (keyed by (player, npc), otherwise only
    # popped on an actual chat) so approach-and-leave players don't leak.
    proximity_keys = [k for k in _last_proximity_dialog if k[0] == player_name]
    for k in proximity_keys:
        del _last_proximity_dialog[k]
    _last_chat_time.pop(player_name, None)
