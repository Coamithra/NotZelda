"""Tests for sculpted monster sprites: the recipe format Haiku writes and client/sculpt.js draws."""

import copy
import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).parent.parent
sys.path.insert(0, str(ROOT))

from server.ai_generator import validate_monster_sprite
from server.validation import validate_monster
from server.variants import _shift_sprite_colors

PROMPT = (ROOT / "server/prompts/monster_sprite_system.txt").read_text(encoding="utf-8")
EXAMPLES = [json.loads(block) for block in re.findall(r"```\n(\{.*?\})\n```", PROMPT, re.S)]


def _broken(change) -> list[str]:
    data = copy.deepcopy(EXAMPLES[0])
    change(data["sprite"])
    return validate_monster_sprite(data)


def test_prompt_examples_are_valid():
    assert len(EXAMPLES) == 3
    for example in EXAMPLES:
        assert validate_monster_sprite(example) == []
    print("  PASS: the examples in the prompt are valid recipes")


def test_bad_recipes_are_rejected():
    cases = {
        "unknown ramp": lambda s: s["parts"][0].update(ramp="nope"),
        "ramp is not a string": lambda s: s["parts"][0].update(ramp=["steel"]),
        "bad ramp color": lambda s: s["ramps"].update(extra=["#fff", "#000000", "#111111"]),
        "part off canvas": lambda s: s["parts"][0].update(x=99),
        "missing radius": lambda s: s["parts"][0].pop("rx"),
        "bad step": lambda s: s["parts"][0].update(step=[1]),
        "detail on unknown part": lambda s: s["details"][0].update(on="nope"),
        "undefined pixel color": lambda s: s["details"][0].update(rows=["?"]),
        "empty pixel map": lambda s: s["details"][0].update(rows=[""]),
        "bad ink": lambda s: s.update(ink="black"),
        "bad facing": lambda s: s.update(faces="left"),
        "old rect sprite": lambda s: s.pop("style"),
    }
    for name, change in cases.items():
        assert _broken(change), f"accepted: {name}"
    print(f"  PASS: {len(cases)} kinds of broken recipe are rejected")


def test_registration_accepts_both_formats():
    base = {"kind": "test_thing", "stats": {"hp": 3, "walk_time": 0.3, "decision_time": 1.0, "damage": 1}}
    rects = {"colors": {"a": "#112233"}, "frames": [[["a", 0, 0, 4, 4]]]}
    assert validate_monster({**base, "sprite": EXAMPLES[0]["sprite"]}) == []
    assert validate_monster({**base, "sprite": rects}) == []
    print("  PASS: sculpted sprites and saved rect sprites both validate")


def test_variant_recolors_ramps():
    sprite = EXAMPLES[1]["sprite"]
    before = copy.deepcopy(sprite)
    shifted = _shift_sprite_colors(sprite, 0.3)
    assert sprite == before
    assert shifted["ramps"] != sprite["ramps"]
    assert validate_monster_sprite({"sprite": shifted}) == []
    print("  PASS: variants get recolored ramps")


def test_renderer_draws_examples():
    if not shutil.which("node"):
        print("  SKIP: node is not installed")
        return
    script = """
const S = require("./client/sculpt.js"), out = [];
for (const e of JSON.parse(require("fs").readFileSync(0, "utf8")))
  for (const [p, d] of [[0], [1], [0, 0], [0, 1], [0, 2], [0, 3]]) out.push(S.render(e.sprite, p, d).filter(Boolean).length);
console.log(JSON.stringify(out));
"""
    run = subprocess.run(["node", "-e", script], input=json.dumps(EXAMPLES), capture_output=True, text=True, cwd=ROOT)
    assert run.returncode == 0, run.stderr
    counts = json.loads(run.stdout)
    assert len(counts) == 18 and min(counts) > 60, counts
    print("  PASS: every walk and death frame draws")


if __name__ == "__main__":
    tests = [v for k, v in list(globals().items()) if k.startswith("test_")]
    for test in tests:
        test()
    print(f"\nAll {len(tests)} tests passed.")
