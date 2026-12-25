"""Tests for chat history and the audio popover's keyboard handling: the real client/input.js, run in Node with a small fake DOM."""

import os
import re
import shutil
import subprocess
from pathlib import Path

ROOT = Path(__file__).parent.parent
HTML = (ROOT / "client/client.html").read_text(encoding="utf-8")

# The title screen's key handler sits in client.html's inline script; the popover has to coexist with it.
TITLE_KEYS = re.search(r'document\.addEventListener\("keydown", function titleKey.*?\n\}\);',
                       HTML, re.S).group(0)

HARNESS = """
const fs = require("fs"), vm = require("vm"), assert = require("assert");

// Elements know their parent, and events run capture -> target -> bubble like in a browser
class El {
  constructor(id, parent) { Object.assign(this, { id, parent, value: "", on: [], classes: new Set(), style: {} }); }
  get classList() {
    const c = this.classes;
    return { add: n => c.add(n), remove: n => c.delete(n), contains: n => c.has(n), toggle: n => c.has(n) ? c.delete(n) : c.add(n) };
  }
  get nextElementSibling() { return this.out ||= {}; }
  addEventListener(type, f, capture) { this.on.push({ type, f, capture: !!capture }); }
  contains(el) { for (; el; el = el.parent) if (el === this) return true; return false; }
  after(el) { el.parent = this.parent; }
  setAttribute(k, v) { this[k] = v; }
  setSelectionRange(a, b) { this.selection = [a, b]; }
  focus() { if (doc.activeElement !== this) { doc.activeElement?.blur?.(); doc.activeElement = this; fire(this, "focus", {}, true); } }
  blur() { if (doc.activeElement === this) { doc.activeElement = body; fire(this, "blur", {}, true); } }
}
function fire(target, type, props = {}, direct = false) {
  const e = { type, target, defaultPrevented: false, stopped: false, ...props,
    preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; } };
  const path = []; for (let el = target; el; el = el.parent) path.push(el);
  for (const [els, capture] of direct ? [[[target], false]] : [[[...path].reverse(), true], [path, false]])
    for (const el of els) {
      for (const l of [...el.on]) if (l.type === type && l.capture === capture) l.f(e);
      if (e.stopped) return e;
    }
  return e;
}

const doc = new El("document"), body = new El("body", doc), els = {};
const el = (id, parent = body) => els[id] ||= new El(id, parent);
const button = new El("speaker", body), popover = el("audio-popover");
for (const id of ["music-volume", "sfx-volume", "music-toggle"]) el(id, popover);
Object.assign(doc, { activeElement: body, visibilityState: "visible", getElementById: id => el(id), querySelectorAll: () => [button] });

const sent = [], played = [], timers = [];
const audio = { on: true, music: 0.4, sfx: 0.5 };
const ctx = {
  console, document: doc, window: {}, performance, WebSocket: { OPEN: 1 },
  setTimeout: f => timers.push(f), clearTimeout: n => { timers[n - 1] = null; },
  TITLE: { phase: "done", advanced: 0, showLogin() { this.advanced++; } },
  MusicPlayer: { start() {}, getVolume: () => audio.music, isEnabled: () => audio.on },
  SfxPlayer: { play: n => played.push(n), getVolume: () => audio.sfx },
  AudioSettings: { toggleMusic: () => audio.on = !audio.on, setMusicVolume: v => { audio.music = v; }, setSfxVolume: v => { audio.sfx = v; } },
  startAttack() {}, spawnSlashArc() {}, setState(s) { G.player.state = s; }, _lastSyncTime: 0,
};
vm.createContext(ctx);
vm.runInContext(fs.readFileSync("client/game_state.js", "utf8"), ctx);
const G = vm.runInContext("G", ctx);
for (const k of ["chatInput", "chatBar", "nameInput", "descInput", "connectBtn", "canvas", "loginScreen", "loginError"]) G.ui[k] = el(k);
G.conn.ws = { readyState: 1, send: s => sent.push(JSON.parse(s).text) };
G.player.myPlayer = { direction: "down" };
G.player.playerFlags.add("has_sword");
vm.runInContext(process.env.TITLE_KEYS, ctx);
vm.runInContext(fs.readFileSync("client/input.js", "utf8"), ctx);

// A key press on whatever has the focus, with the browser's own reaction for buttons
const CODES = { " ": "Space", m: "KeyM" };
function down(key, props) {
  const t = doc.activeElement, e = fire(t, "keydown", { key, code: CODES[key] || key, repeat: false, ...props });
  if (key === "Enter" && !e.defaultPrevented && (t === button || t === els["music-toggle"])) fire(t, "click");
  return e;
}
function up(key) {
  const t = doc.activeElement;
  fire(t, "keyup", { key, code: CODES[key] || key });
  if (key === " " && (t === button || t === els["music-toggle"])) fire(t, "click");
}
const press = key => { const e = down(key); up(key); return e; };
const isOpen = () => popover.classes.has("open");
const chat = G.ui.chatInput;
function say(text) { chat.focus(); chat.value = text; press("Enter"); }
"""


def _node(script: str):
    run = subprocess.run(["node", "-e", HARNESS + script], capture_output=True, text=True, encoding="utf-8", cwd=ROOT,
                         env={**os.environ, "TITLE_KEYS": TITLE_KEYS})
    assert run.returncode == 0, run.stderr


def test_history_up_and_down():
    _node("""
say("one"); say("two"); say("/networklog"); say("three");
assert.deepEqual(sent, ["one", "two", "three"]);
chat.focus(); chat.value = "half a sent";
const seen = [];
for (const k of ["Up", "Up", "Up", "Up", "Up", "Down", "Down", "Down", "Down", "Down"]) {
  assert(press("Arrow" + k).defaultPrevented);
  seen.push(chat.value);
  assert.deepEqual(chat.selection, [chat.value.length, chat.value.length]);
}
assert.deepEqual(seen, ["three", "/networklog", "two", "one", "one", "two", "/networklog", "three", "half a sent", "half a sent"]);
assert.equal(G.player.dirStack.length, 0);
""")
    print("  PASS: Up goes back to the oldest line, Down returns to the unsent draft")


def test_history_limits():
    _node("""
for (let i = 1; i <= 25; i++) say("line " + i);
say("line 25"); say("line 25"); say("   ");
assert.equal(G.ui.chatHistory.length, 20);
assert.equal(G.ui.chatHistory[0], "line 6");
chat.focus(); press("ArrowUp"); assert.equal(chat.value, "line 25");
press("ArrowUp"); assert.equal(chat.value, "line 24");
press("Enter"); assert.equal(sent.at(-1), "line 24");       // sending starts over at the newest line
chat.focus(); assert.equal(chat.value, "");
press("ArrowUp"); assert.equal(chat.value, "line 24");
press("ArrowUp"); assert.equal(chat.value, "line 25");
""")
    print("  PASS: 20 lines are kept, repeats and blanks aren't, sending resets the position")


def test_history_leaves_the_game_alone():
    _node("""
say("one");
down("ArrowUp"); assert.deepEqual([...G.player.dirStack], ["up"]); up("ArrowUp");
assert.equal(chat.value, "");
chat.focus();
assert(!down("ArrowUp", { isComposing: true }).defaultPrevented);
assert.equal(chat.value, "");
""")
    print("  PASS: without chat focus the arrows walk, and an IME keeps its arrows")


def test_popover_keys_stay_out_of_the_game():
    _node("""
down("ArrowRight"); assert.deepEqual([...G.player.dirStack], ["right"]);
fire(button, "click");
assert(isOpen()); assert.equal(doc.activeElement, els["music-volume"]);
assert.equal(G.player.dirStack.length, 0, "still walking");
for (const k of ["ArrowRight", "ArrowLeft", " ", "Enter", "KeyW"]) {
  assert(!down(k).defaultPrevented, k + " was taken from the slider");
  assert.deepEqual(Object.keys(G.player.keysDown), []); assert.equal(G.player.dirStack.length, 0);
  up(k);
}
assert.equal(G.player.state, "idle"); assert(!G.ui.chatFocused);
// M does the same as the button in the popover
press("m"); assert.equal(audio.on, false); assert.equal(els["music-toggle"].textContent, "Music: off");
els["music-toggle"].focus(); press(" "); assert.equal(audio.on, true); assert.equal(els["music-toggle"].textContent, "Music: on");
assert.equal(G.player.state, "idle");
// Escape gives the keyboard back
press("Escape"); assert(!isOpen()); assert.equal(doc.activeElement, body);
down("ArrowLeft"); assert.deepEqual([...G.player.dirStack], ["left"]); up("ArrowLeft");
assert.deepEqual(Object.keys(G.player.keysDown), []); assert.equal(G.player.dirStack.length, 0);
""")
    print("  PASS: sliders and buttons keep their keys, and Escape hands the keyboard back")


def test_held_keys_stay_where_they_began():
    _node("""
const held = { repeat: true };
// Walking right while clicking the button: the slider must not run off with the key
down("ArrowRight"); fire(button, "click");
let e = down("ArrowRight", held); assert(e.defaultPrevented, "a held walking key moves the slider");
up("ArrowRight");
// Pressed on the slider, it keeps moving the slider and not the player
down("ArrowRight"); e = down("ArrowRight", held);
assert(!e.defaultPrevented); assert(e.stopped); assert.equal(G.player.dirStack.length, 0);
up("ArrowRight");
// Enter held on the button closes the popover; its repeats mean nothing to the game or the title screen
button.focus(); down("Enter"); assert(!isOpen()); assert.equal(doc.activeElement, body);
down("Enter", held); assert(!G.ui.chatFocused, "the held Enter opened the chat"); up("Enter");
ctx.TITLE.phase = "title";
fire(button, "click"); button.focus(); down("Enter"); assert(!isOpen());
down("Enter", held); assert.equal(ctx.TITLE.advanced, 0, "the held Enter opened the login card"); up("Enter");
// Other held keys are left alone
ctx.TITLE.phase = "done";
down("ArrowUp"); down("ArrowUp", held); assert.deepEqual([...G.player.dirStack], ["up"]);
""")
    print("  PASS: a held key stays with the game or the popover, wherever it was first pressed")


def test_popover_keeps_focus_on_its_padding():
    # Without tabindex, a click on the padding or a readout moves the focus to <body>,
    # and the next Enter, Space or arrow goes to the game or the title screen.
    assert re.search(r'<div id="audio-popover"[^>]* tabindex="-1"', HTML)
    print("  PASS: a click between the controls keeps the focus in the popover")


def test_popover_open_and_close():
    _node("""
button.focus(); press(" ");
assert(isOpen()); assert.equal(G.player.state, "idle", "Space on the button swung the sword");
button.focus(); press("Enter"); assert(!isOpen()); assert(!G.ui.chatFocused, "Enter on the button opened the chat");
assert.equal(doc.activeElement, body);
fire(button, "click"); fire(els["sfx-volume"], "pointerdown"); assert(isOpen());
fire(G.ui.canvas, "pointerdown"); assert(!isOpen()); assert.equal(doc.activeElement, body);
// A focused but closed button doesn't hold on to the walking keys
button.focus(); down("ArrowUp"); assert.deepEqual([...G.player.dirStack], ["up"]);
""")
    print("  PASS: the button, Escape and a click outside close it")


def test_popover_on_the_title_screen():
    _node("""
ctx.TITLE.phase = "title";
fire(button, "click"); assert(isOpen()); fire(button, "click"); assert(!isOpen());
for (const k of ["Enter", " "]) {
  button.focus(); assert(!down(k).defaultPrevented); up(k); assert(isOpen());
  els["music-toggle"].focus(); const was = audio.on;
  assert(!down(k).defaultPrevented); up(k); assert.equal(audio.on, !was);
  press("Escape"); assert(!isOpen());
}
assert.equal(ctx.TITLE.advanced, 0, "a key for the popover opened the login card");
press("Enter"); assert.equal(ctx.TITLE.advanced, 1);
""")
    print("  PASS: Enter and Space work the controls without leaving the title screen")


def test_sliders():
    _node("""
fire(button, "click");
assert.equal(els["music-volume"].value, 40); assert.equal(els["sfx-volume"].value, 50);
els["music-volume"].value = "70"; fire(els["music-volume"], "input"); assert.equal(audio.music, 0.7);
for (const v of ["55", "60", "65"]) { els["sfx-volume"].value = v; fire(els["sfx-volume"], "input"); fire(els["sfx-volume"], "change"); }
assert.equal(audio.sfx, 0.65); assert.equal(played.length, 0);
for (const f of timers) f?.();
assert.deepEqual(played, ["item_pickup"]);
""")
    print("  PASS: sliders set the volumes, and the preview plays once")


if __name__ == "__main__":
    if not shutil.which("node"):
        print("SKIP: node is not installed")
        raise SystemExit
    tests = [v for k, v in list(globals().items()) if k.startswith("test_")]
    for test in tests:
        test()
    print(f"\nAll {len(tests)} tests passed.")
