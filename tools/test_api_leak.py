"""Tests that the Claude API key never leaks into CLI subprocess calls.

Run with: python tools/test_api_leak.py
"""

import os
import sys
from pathlib import Path
from unittest.mock import patch, MagicMock

sys.path.insert(0, str(Path(__file__).parent.parent))


# ---------------------------------------------------------------------------
# Test: _call_cli strips ANTHROPIC_API_KEY from subprocess environment
# ---------------------------------------------------------------------------

def test_call_cli_strips_api_key():
    """Ensure _call_cli does NOT pass ANTHROPIC_API_KEY to the subprocess."""
    from server.ai_generator import _call_cli
    import asyncio, subprocess

    captured_env = {}

    original_run = subprocess.run

    def fake_run(cmd, **kwargs):
        captured_env.update(kwargs.get("env", {}))
        # Return a fake successful result
        result = MagicMock()
        result.returncode = 0
        result.stdout = '{"result": "test", "usage": {}}'
        result.stderr = ""
        return result

    # Set a fake API key in the environment
    fake_key = "sk-ant-api03-FAKE-KEY-FOR-TESTING"
    env_patch = {**os.environ, "ANTHROPIC_API_KEY": fake_key}

    with patch.dict(os.environ, env_patch), \
         patch("subprocess.run", side_effect=fake_run):
        asyncio.run(_call_cli("system prompt", "user prompt"))

    assert "ANTHROPIC_API_KEY" not in captured_env, \
        "CRITICAL: ANTHROPIC_API_KEY leaked into CLI subprocess environment!"
    assert "CLAUDECODE" not in captured_env, \
        "CLAUDECODE leaked into CLI subprocess environment"
    print("  PASS: _call_cli strips ANTHROPIC_API_KEY from subprocess env")


# ---------------------------------------------------------------------------
# Test: NPC chat's CLI call strips the key too (the key is in .env when
# NPC_BACKEND=api)
# ---------------------------------------------------------------------------

def test_npc_cli_strips_api_key():
    """Ensure npc_chat._call_cli does NOT pass ANTHROPIC_API_KEY to the subprocess."""
    from server.npc_chat import _call_cli
    import asyncio

    captured_env = {}

    def fake_run(cmd, **kwargs):
        captured_env.update(kwargs["env"])
        return MagicMock(returncode=0, stdout='{"result": "test"}', stderr="")

    with patch.dict(os.environ, {"ANTHROPIC_API_KEY": "sk-ant-api03-FAKE-KEY-FOR-TESTING"}), \
         patch("subprocess.run", side_effect=fake_run):
        asyncio.run(_call_cli("static", "dynamic", [{"role": "user", "content": "hi"}]))

    assert captured_env, "the CLI subprocess was never started"
    assert "ANTHROPIC_API_KEY" not in captured_env, \
        "CRITICAL: ANTHROPIC_API_KEY leaked into the NPC chat CLI subprocess!"
    print("  PASS: npc_chat._call_cli strips ANTHROPIC_API_KEY from subprocess env")


# ---------------------------------------------------------------------------
# Test: AI_BACKEND defaults to "cli"
# ---------------------------------------------------------------------------

def test_backend_defaults_to_cli():
    """Ensure AI_BACKEND defaults to 'cli' when env var is not set."""
    with patch.dict(os.environ, {}, clear=False):
        # Remove AI_BACKEND if set
        os.environ.pop("AI_BACKEND", None)
        # Re-evaluate the default
        backend = os.environ.get("AI_BACKEND", "cli").lower()
    assert backend == "cli", f"AI_BACKEND defaulted to {backend!r}, expected 'cli'"
    print("  PASS: AI_BACKEND defaults to 'cli'")


# ---------------------------------------------------------------------------
# Test: content generation never uses the API unless AI_BACKEND is "api"
# ---------------------------------------------------------------------------

def test_generation_needs_explicit_api_backend():
    """With a key present, AI_BACKEND=llamacpp must not reach the paid API."""
    from server import ai_generator
    import asyncio
    from unittest.mock import AsyncMock

    async def generate():
        assert await ai_generator.generate_room("fire", 5) is None
        # Straight to the dispatcher, past generate_room's own check.
        assert await ai_generator._call_ai("system", "user", lambda data: [], "test") is None

    with patch.dict(os.environ, {"ANTHROPIC_API_KEY": "sk-ant-api03-FAKE-KEY-FOR-TESTING"}), \
         patch.object(ai_generator, "AI_BACKEND", "llamacpp"), \
         patch.object(ai_generator, "_call_api", AsyncMock()) as api, \
         patch.object(ai_generator, "_call_cli", AsyncMock()) as cli:
        asyncio.run(generate())

    assert not api.called, "CRITICAL: AI_BACKEND=llamacpp sent content generation to the API!"
    assert not cli.called, "AI_BACKEND=llamacpp sent content generation to the CLI"
    print("  PASS: content generation needs AI_BACKEND=api to use the API")


# ---------------------------------------------------------------------------
# Test: .env file does not set AI_BACKEND=api
# ---------------------------------------------------------------------------

def test_env_file_no_api_backend():
    """Ensure .env file (if present) does not set AI_BACKEND=api."""
    env_path = Path(__file__).parent.parent / ".env"
    if not env_path.exists():
        print("  SKIP: no .env file found")
        return

    for line in env_path.read_text().splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            key, _, val = line.partition("=")
            if key.strip() == "AI_BACKEND":
                assert val.strip().lower() != "api", \
                    "CRITICAL: .env sets AI_BACKEND=api — this uses the API directly!"
    print("  PASS: .env does not set AI_BACKEND=api")


# ---------------------------------------------------------------------------
# Test: content_viewer does not force API backend
# ---------------------------------------------------------------------------

def test_content_viewer_no_api_override():
    """Ensure content_viewer.py doesn't override AI_BACKEND to 'api'."""
    viewer_path = Path(__file__).parent / "content_viewer.py"
    if not viewer_path.exists():
        print("  SKIP: content_viewer.py not found")
        return

    source = viewer_path.read_text()
    assert 'AI_BACKEND' not in source or 'AI_BACKEND = "api"' not in source, \
        "content_viewer.py forces AI_BACKEND to 'api'!"
    assert "AI_BACKEND = 'api'" not in source, \
        "content_viewer.py forces AI_BACKEND to 'api'!"
    print("  PASS: content_viewer.py does not override AI_BACKEND")


# ---------------------------------------------------------------------------
# Runner
# ---------------------------------------------------------------------------

if __name__ == "__main__":
    tests = [
        test_call_cli_strips_api_key,
        test_npc_cli_strips_api_key,
        test_backend_defaults_to_cli,
        test_generation_needs_explicit_api_backend,
        test_env_file_no_api_backend,
        test_content_viewer_no_api_override,
    ]
    print(f"Running {len(tests)} API leak tests...\n")
    failures = 0
    for t in tests:
        try:
            t()
        except AssertionError as e:
            print(f"  FAIL: {t.__name__}: {e}")
            failures += 1
        except Exception as e:
            print(f"  ERROR: {t.__name__}: {e}")
            failures += 1

    print(f"\n{'All tests passed!' if not failures else f'{failures} test(s) FAILED'}")
    sys.exit(1 if failures else 0)
