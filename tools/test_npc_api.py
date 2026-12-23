"""Tests for the "api" NPC chat backend, against a local stand-in for the API.

The real Anthropic SDK is used, pointed at an HTTP server on localhost, so no
request leaves the machine and nothing is billed.

Run with: python tools/test_npc_api.py
"""

import asyncio
import json
import os
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

ROOT = Path(__file__).parent.parent
sys.path.insert(0, str(ROOT))

FAKE_KEY = "sk-ant-api03-FAKE-KEY-FOR-TESTING"

requests_seen = []   # (headers, body) of every request the stand-in received
next_reply = {}      # {"status", "stop_reason", "content"} for the next replies


class FakeApi(BaseHTTPRequestHandler):
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        requests_seen.append((dict(self.headers), body))
        status = next_reply.get("status", 200)
        # The real API rejects a conversation that does not open with the user.
        if status == 200 and body["messages"][0]["role"] != "user":
            status = 400
        if status == 200:
            payload = {
                "id": "msg_test", "type": "message", "role": "assistant",
                "model": body["model"], "stop_sequence": None,
                "stop_reason": next_reply.get("stop_reason", "end_turn"),
                "content": next_reply["content"],
                "usage": {"input_tokens": 1, "output_tokens": 1},
            }
        else:
            payload = {"type": "error",
                       "error": {"type": "invalid_request_error", "message": "test error"}}
        data = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *args):
        pass


THINKING = {"type": "thinking", "thinking": "", "signature": "sig"}


def text(value):
    return {"type": "text", "text": value}


def reply_with(content, **kwargs):
    next_reply.clear()
    next_reply.update(content=content, **kwargs)
    requests_seen.clear()


GUARD = {"name": "Tester", "sprite": "guard", "x": 5, "y": 5,
         "dialog": "Static line.", "personality": "A cheerful test guard."}


def chat(messages, player_name):
    """Send each message through handle_npc_chat; return the NPC's spoken lines."""
    from server import npc_chat
    spoken = []

    async def capture(room, msg, exclude=None):
        if msg["type"] == "chat":
            spoken.append(msg["text"])

    async def run():
        # The client is tied to its event loop, and each chat() has its own.
        npc_chat._api_client = None
        player = SimpleNamespace(name=player_name, description="", room="town_square",
                                 flags=set(), has_flag=lambda flag: False)
        for message in messages:
            await npc_chat.handle_npc_chat(player, GUARD, message)
        if npc_chat._api_client is not None:
            await npc_chat._api_client.close()

    with patch.object(npc_chat, "broadcast_to_room", capture), \
         patch.object(npc_chat, "NPC_RESPONSE_DELAY", 0), \
         patch.object(npc_chat, "NPC_CHAT_COOLDOWN", 0), \
         patch.object(npc_chat, "DEBUG_MODE", False), \
         patch.object(npc_chat.log, "debug"), \
         patch.object(npc_chat.log, "event"), \
         patch.object(npc_chat.log, "server"):
        asyncio.run(run())
    return spoken


# ---------------------------------------------------------------------------
# Tests
# ---------------------------------------------------------------------------

def test_reply_after_thinking_block():
    """The spoken line is the text block, even when a thinking block comes first."""
    reply_with([THINKING, text("[FRIENDLY] Well met, traveler!")])
    assert chat(["hello"], "p_thinking") == ["Well met, traveler!"]


def test_request_shape():
    """Requests carry the model, low effort, the tag and no caching or sampling fields."""
    from server import npc_chat
    reply_with([text("[FRIENDLY] Aye.")])
    chat(["hello"], "p_shape")
    headers, body = requests_seen[0]
    headers = {k.lower(): v for k, v in headers.items()}
    # Newer SDKs send an API key as a bearer token instead of x-api-key.
    assert headers.get("x-api-key") == FAKE_KEY or \
        headers.get("authorization") == f"Bearer {FAKE_KEY}"
    assert body["model"] == npc_chat.NPC_MODEL
    assert body["output_config"] == {"effort": "low"}
    assert body["max_tokens"] == npc_chat.NPC_API_MAX_TOKENS
    assert body["metadata"] == {"user_id": "notzelda-npc-chat"}
    assert "A cheerful test guard." in body["system"] and "p_shape" in body["system"]
    assert not {"temperature", "top_p", "top_k"} & set(body)


def test_long_chat_keeps_working():
    """Trimmed history still opens with the player, so long chats are not rejected."""
    from server import npc_chat
    reply_with([text("[FRIENDLY] Indeed.")])
    messages = [f"message {i}" for i in range(12)]
    assert chat(messages, "p_long") == ["Indeed."] * 12
    assert len(requests_seen) == 12, "a request was rejected and retried"
    for i, (_, body) in enumerate(requests_seen):
        assert body["messages"][0]["role"] == "user"
        assert body["messages"][-1] == {"role": "user", "content": f"message {i}"}
        assert len(body["messages"]) <= npc_chat.MAX_HISTORY * 2


def test_unusable_replies_use_static_dialog():
    """Refusals, empty replies and API errors all fall back to the static line."""
    for name, kwargs in [
        ("refusal", {"content": [text("partial")], "stop_reason": "refusal"}),
        ("no_text", {"content": [THINKING], "stop_reason": "max_tokens"}),
        ("bad_key", {"content": [], "status": 401}),
        ("no_credit", {"content": [], "status": 400}),
    ]:
        reply_with(**kwargs)
        spoken = chat(["hello"], f"p_{name}")
        assert spoken == ["Static line."], f"{name}: {spoken}"


def test_tags_still_drive_the_game():
    """[ANGRY] twice in a row still summons guards, [GIVE_ITEM] still grants."""
    from server import npc_chat
    calls = []

    async def fake_spawn(*args):
        calls.append("guards")

    async def fake_gift(*args):
        calls.append("gift")

    with patch.object(npc_chat, "_spawn_summoned_guards", fake_spawn), \
         patch.object(npc_chat, "_grant_npc_gift", fake_gift):
        reply_with([THINKING, text("[ANGRY] Begone!")])
        assert chat(["a", "b"], "p_angry") == ["Begone!", "Begone!"]
        assert calls == ["guards"]
        reply_with([THINKING, text("[GIVE_ITEM] Take this.")])
        assert chat(["please"], "p_gift") == ["Take this."]
        assert calls == ["guards", "gift"]


def test_startup_prepares_client():
    """The client is built at startup; a missing key is logged, not raised."""
    from server import npc_chat
    with patch.object(npc_chat, "_api_client", None), patch.object(npc_chat.log, "debug") as log:
        npc_chat.warmup_npc_model()
        assert npc_chat._api_client is not None and not log.called
        npc_chat._api_client = None
        with patch.dict(os.environ, {"ANTHROPIC_API_KEY": ""}):
            npc_chat.warmup_npc_model()
        assert npc_chat._api_client is None and log.called


def test_backend_selection():
    """NPC_BACKEND wins for NPC chat, falls back to AI_BACKEND, and never leaks into it."""
    code = ("from server import npc_chat, ai_generator; "
            "print(npc_chat.NPC_BACKEND, ai_generator.AI_BACKEND)")
    for settings, expected in [
        ({}, "cli cli"),
        ({"NPC_BACKEND": "api"}, "api cli"),
        ({"NPC_BACKEND": "api", "AI_BACKEND": "llamacpp"}, "api llamacpp"),
        ({"NPC_BACKEND": "", "AI_BACKEND": "llamacpp"}, "llamacpp llamacpp"),
        ({"NPC_BACKEND": "ollama"}, "llamacpp cli"),
    ]:
        env = {k: v for k, v in os.environ.items() if k not in ("NPC_BACKEND", "AI_BACKEND")}
        out = subprocess.run([sys.executable, "-c", code], cwd=ROOT, env={**env, **settings},
                             capture_output=True, text=True)
        assert out.returncode == 0, out.stderr
        assert out.stdout.split("\n")[-2].strip() == expected, f"{settings}: {out.stdout!r}"


# ---------------------------------------------------------------------------
# Runner
# ---------------------------------------------------------------------------

if __name__ == "__main__":
    server = ThreadingHTTPServer(("127.0.0.1", 0), FakeApi)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    os.environ["ANTHROPIC_API_KEY"] = FAKE_KEY
    os.environ["ANTHROPIC_BASE_URL"] = f"http://127.0.0.1:{server.server_port}"
    os.environ["NPC_BACKEND"] = "api"

    tests = [
        test_reply_after_thinking_block,
        test_request_shape,
        test_long_chat_keeps_working,
        test_unusable_replies_use_static_dialog,
        test_tags_still_drive_the_game,
        test_startup_prepares_client,
        test_backend_selection,
    ]
    print(f"Running {len(tests)} NPC API tests...\n")
    failures = 0
    for t in tests:
        try:
            t()
            print(f"  PASS: {t.__name__}")
        except Exception as e:
            print(f"  FAIL: {t.__name__}: {type(e).__name__}: {e}")
            failures += 1

    print(f"\n{'All tests passed!' if not failures else f'{failures} test(s) FAILED'}")
    sys.exit(1 if failures else 0)
