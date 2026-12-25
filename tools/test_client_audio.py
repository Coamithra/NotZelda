"""Tests for the audio settings: the real client/music.js and client/title.js, run in Node with a fake Audio, clock and localStorage."""

import shutil
import subprocess
from pathlib import Path

ROOT = Path(__file__).parent.parent

# load(saved) builds a fresh "page" in its own context; the test script then drives it.
HARNESS = """
const fs = require("fs"), vm = require("vm"), assert = require("assert");

function load(saved = {}, opts = {}) {
  const page = { audios: [], saved: { ...saved }, autoplay: opts.autoplay !== false, now: 0, frames: [], listeners: {} };
  class Audio {
    constructor(url) { this.url = url; this.volume = 1; this.paused = true; this.readyState = 4; this.plays = 0; page.audios.push(this); }
    play() {
      if (!page.autoplay) return { then() { return this; }, catch(f) { f(); return this; } };
      this.paused = false; this.plays++;
      return { then(f) { f(); return this; }, catch() { return this; } };
    }
    pause() { this.paused = true; }
    cloneNode() { return new Audio(this.url); }
    addEventListener() {}
    removeEventListener() {}
  }
  const fail = () => { throw new Error("storage is blocked"); };
  const ctx = {
    Audio, console,
    performance: { now: () => page.now },
    requestAnimationFrame(f) { page.frames.push(f); return f; },
    cancelAnimationFrame(f) { page.frames = page.frames.filter(g => g !== f); },
    localStorage: opts.blocked ? { getItem: fail, setItem: fail } : {
      getItem: k => k in page.saved ? page.saved[k] : null,
      setItem: (k, v) => { page.saved[k] = v; },
    },
    document: {
      getElementById: () => null,
      addEventListener(type, f) { (page.listeners[type] ||= new Set()).add(f); },
      removeEventListener(type, f) { page.listeners[type]?.delete(f); },
    },
    setInterval() {}, closeAudioPopover() {},
  };
  vm.createContext(ctx);
  for (const f of ["game_state", "tweak", "title", "music"]) vm.runInContext(fs.readFileSync(`client/${f}.js`, "utf8"), ctx, f);
  Object.assign(page, vm.runInContext("({ MusicPlayer, SfxPlayer, AudioSettings, TITLE, TWEAK_REGISTRY })", ctx));
  page.run = ms => {
    for (const end = page.now + ms; page.now < end;) {
      page.now += 16;
      for (const f of page.frames.splice(0)) f(page.now);
    }
  };
  page.gesture = type => { for (const f of [...page.listeners[type] || []]) f({}); };
  page.find = url => page.audios.filter(a => a.url === url);
  page.playing = url => page.find(url).filter(a => !a.paused);
  return page;
}
const near = (a, b) => assert(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);
const TRACK = "music_tavern.mp3", CHOIR = "music_boss1_choir.mp3", MENU = "music_menu.mp3";
const inGame = p => { p.MusicPlayer.start(); p.MusicPlayer.setRoom("tavern", null, "tavern"); p.run(1000); };
"""


def _node(script: str):
    run = subprocess.run(["node", "-e", HARNESS + script], capture_output=True, text=True, encoding="utf-8", cwd=ROOT)
    assert run.returncode == 0, run.stderr
    return run.stdout


def test_defaults_sound_as_before():
    _node("""
const p = load();
p.TITLE.startMusic(); p.run(3000);
near(p.find(MENU)[0].volume, 0.3);
p.TITLE.hide(); inGame(p);
near(p.find(TRACK)[0].volume, 0.4);
p.MusicPlayer.startChoir(1); p.run(1000); near(p.find(CHOIR)[0].volume, 0.7);
p.MusicPlayer.startChoir(2); p.run(1000); near(p.find(CHOIR)[0].volume, 0.35);
p.MusicPlayer.startChoir(50); p.run(1000); near(p.find(CHOIR)[0].volume, 0.1);
p.SfxPlayer.play("item_pickup"); near(p.find("sfx_item_pickup.wav")[0].volume, 0.5);
""")
    print("  PASS: title, track, choir and effects have their old levels at the defaults")


def test_restore():
    _node("""
const p = load({ amara_audio_music_on: "0", amara_audio_music_volume: "0.8", amara_audio_sfx_volume: "0" });
near(p.MusicPlayer.getVolume(), 0.8); near(p.SfxPlayer.getVolume(), 0);
assert.equal(p.MusicPlayer.isEnabled(), false);
p.TITLE.startMusic(); assert.equal(p.audios.length, 0, "title music made a sound");
p.SfxPlayer.play("item_pickup"); assert.equal(p.audios.length, 0, "an effect played at volume 0");
// /tweak still knows the real defaults
near(p.TWEAK_REGISTRY.MUSIC_VOLUME.default, 0.4); near(p.TWEAK_REGISTRY.SFX_VOLUME.default, 0.5);
""")
    print("  PASS: saved settings are back before the title music, and /tweak keeps its defaults")


def test_bad_values_fall_back():
    _node("""
for (const bad of ["", " ", "loud", "NaN", "Infinity", "-0.1", "1.01", "null", "{}"]) {
  const p = load({ amara_audio_music_on: bad, amara_audio_music_volume: bad, amara_audio_sfx_volume: bad });
  near(p.MusicPlayer.getVolume(), 0.4); near(p.SfxPlayer.getVolume(), 0.5);
  assert.equal(p.MusicPlayer.isEnabled(), true, bad);
}
""")
    print("  PASS: unusable saved values give the defaults")


def test_blocked_storage():
    _node("""
const p = load({}, { blocked: true });
near(p.MusicPlayer.getVolume(), 0.4);
p.AudioSettings.setMusicVolume(0.2); near(p.MusicPlayer.getVolume(), 0.2);
p.AudioSettings.setSfxVolume(0.3); near(p.SfxPlayer.getVolume(), 0.3);
assert.equal(p.AudioSettings.toggleMusic(), false);
""")
    print("  PASS: storage that throws only costs the saving")


def test_saves_only_what_changed():
    _node("""
const p = load();
p.TWEAK_REGISTRY.SFX_VOLUME.set(0.9);
p.AudioSettings.setMusicVolume(0.25);
assert.deepEqual(p.saved, { amara_audio_music_volume: "0.25" });
p.AudioSettings.toggleMusic(); assert.equal(p.saved.amara_audio_music_on, "0");
p.AudioSettings.toggleMusic(); assert.equal(p.saved.amara_audio_music_on, "1");
assert.equal(p.saved.amara_audio_sfx_volume, undefined, "a /tweak value was saved");
""")
    print("  PASS: each setting is saved when the player changes it, /tweak values are not")


def test_mute_survives_start():
    _node("""
const p = load({ amara_audio_music_on: "0" });
inGame(p); p.MusicPlayer.start();  // Connect, login_ok, and login_ok again after a reconnect
p.MusicPlayer.startChoir(1); p.run(1000);
assert.equal(p.audios.filter(a => !a.paused).length, 0, "muted music came back");
p.AudioSettings.toggleMusic(); p.run(1000);
near(p.playing(TRACK)[0].volume, 0.4); near(p.playing(CHOIR)[0].volume, 0.7);
p.AudioSettings.toggleMusic(); p.run(1000); p.MusicPlayer.start(); p.run(1000);
assert.equal(p.audios.filter(a => !a.paused).length, 0, "start() undid the mute");
""")
    print("  PASS: start() doesn't undo a mute, and switching on resumes track and choir")


def test_silence_while_muted():
    _node("""
const p = load();
p.TITLE.hide(); p.MusicPlayer.start(); p.MusicPlayer.setRoom("d1_3_3", "dungeon", "boss1"); p.MusicPlayer.startChoir(1); p.run(1000);
p.AudioSettings.toggleMusic(); p.run(1000);
p.MusicPlayer.silence(); p.MusicPlayer.stopChoir(); p.run(1000);   // the boss dies
p.AudioSettings.toggleMusic(); p.run(1000);
assert.equal(p.audios.filter(a => !a.paused).length, 0, "the dead boss's music came back");
p.MusicPlayer.setRoom("clearing", "forest", "overworld"); p.run(1000);
near(p.playing("music_overworld.mp3")[0].volume, 0.4);
""")
    print("  PASS: a boss that dies while music is off leaves the room silent")


def test_toggle_before_login():
    _node("""
const p = load();
p.TITLE.startMusic(); p.run(3000);
assert.equal(p.AudioSettings.toggleMusic(), false);
assert.equal(p.AudioSettings.toggleMusic(), true);
p.TITLE.hide(); p.run(1000); inGame(p);
assert.equal(p.playing(MENU).length, 0, "title music in the game");
assert.equal(p.playing(TRACK).length, 1); near(p.playing(TRACK)[0].volume, 0.4);
""")
    print("  PASS: after switching off and on before login, the first room's music fades in")


def test_live_volume():
    _node("""
const p = load(); inGame(p); p.MusicPlayer.startChoir(2); p.run(1000);
const track = p.find(TRACK)[0], choir = p.find(CHOIR)[0];
p.AudioSettings.setMusicVolume(0.2); near(track.volume, 0.2); near(choir.volume, 0.175);
p.AudioSettings.setMusicVolume(0); near(track.volume, 0); near(choir.volume, 0);
p.AudioSettings.setMusicVolume(1); near(track.volume, 1); near(choir.volume, 0.875);
// The choir never asks for more than the browser allows
p.MusicPlayer.startChoir(1); p.run(1000); near(choir.volume, 1);
p.AudioSettings.setMusicVolume(0.4); p.MusicPlayer.stopChoir(); p.run(1000);
p.MusicPlayer.startChoir(1); p.run(400);
const mid = choir.volume; assert(mid > 0 && mid < 0.7);
p.AudioSettings.setMusicVolume(0.2); near(choir.volume, mid);
p.run(1000); near(choir.volume, 0.35);
// During a fade the change is followed without a jump, and the fade ends on it
p.AudioSettings.setMusicVolume(0.4); p.MusicPlayer.setRoom("chapel", null, "chapel"); p.run(400);
const next = p.find("music_chapel.mp3")[0], before = next.volume, old = track.volume;
p.AudioSettings.setMusicVolume(0.8);
near(next.volume, before); near(track.volume, old);
p.run(1000); near(next.volume, 0.8); assert(track.paused, "the old track is still playing");
""")
    print("  PASS: track and choir follow the volume at once, fades run on undisturbed")


def test_title_volume():
    _node("""
const p = load();
p.TITLE.startMusic(); p.run(1000);
p.AudioSettings.setMusicVolume(0.2); p.run(2000);
const a = p.find(MENU)[0];
near(a.volume, 0.15);
p.AudioSettings.setMusicVolume(1); near(a.volume, 0.75);
p.AudioSettings.setMusicVolume(0); near(a.volume, 0);
""")
    print("  PASS: title music follows the volume, during its fade and after")


def test_title_mute_beats_autoplay_unlock():
    _node("""
// The browser blocks autoplay; the player switches the music off before anything unlocked it
let p = load({}, { autoplay: false });
p.TITLE.startMusic();
p.autoplay = true;
p.AudioSettings.toggleMusic();
p.run(1000);  // past the fade-out, which would pause it again
for (const g of ["click", "keydown", "touchstart"]) p.gesture(g);
assert.equal(p.playing(MENU).length, 0, "an old unlock listener started muted music");
p.run(3000);
assert.equal(p.playing(MENU).length, 0, "an old unlock listener started muted music");
// On again: one new element, played once, one fade
const made = p.audios.length;
p.AudioSettings.toggleMusic(); p.gesture("click"); p.gesture("keydown");
assert.equal(p.audios.length, made + 1);
assert.equal(p.audios.at(-1).plays, 1);
assert.equal(p.frames.length, 1, "more than one fade");
p.run(3000);
assert.equal(p.playing(MENU).length, 1); near(p.playing(MENU)[0].volume, 0.3);

// Off and on inside one click: the first start's unlock listener is still pending when that click reaches the document
p = load({}, { autoplay: false });
p.TITLE.startMusic();
p.autoplay = true;
p.AudioSettings.toggleMusic(); p.AudioSettings.toggleMusic(); p.gesture("click");
p.run(3000);
assert.equal(p.playing(MENU).length, 1); assert.equal(p.playing(MENU)[0].plays, 1);

// The first gesture is a click on the speaker button: it unlocks, and "off" then stops it for good
p = load({}, { autoplay: false });
p.TITLE.startMusic();
p.autoplay = true;
p.gesture("click"); p.run(3000);
assert.equal(p.playing(MENU).length, 1);
p.AudioSettings.toggleMusic(); p.gesture("keydown"); p.run(3000);
assert.equal(p.playing(MENU).length, 0);
""")
    print("  PASS: muted title music stays silent, and comes back exactly once")


if __name__ == "__main__":
    if not shutil.which("node"):
        print("SKIP: node is not installed")
        raise SystemExit
    tests = [v for k, v in list(globals().items()) if k.startswith("test_")]
    for test in tests:
        test()
    print(f"\nAll {len(tests)} tests passed.")
