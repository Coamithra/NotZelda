/* Input handling — keyboard, chat, login, mobile joystick. */

const DIR_KEY_MAP = {
  ArrowUp: "up", KeyW: "up",
  ArrowDown: "down", KeyS: "down",
  ArrowLeft: "left", KeyA: "left",
  ArrowRight: "right", KeyD: "right",
};

// ---------------------------------------------------------------------------
// Keyboard
// ---------------------------------------------------------------------------
document.addEventListener("keydown", (e) => {
  if (e.target === G.ui.nameInput || e.target === G.ui.descInput) return;
  if (typeof TITLE !== "undefined" && TITLE.phase !== "done") return;

  G.player.keysDown[e.code] = true;

  // Track direction key press order so most-recent direction wins
  const dir = DIR_KEY_MAP[e.code];
  if (dir && !G.ui.chatFocused && !e.repeat) {
    G.player.dirStack = G.player.dirStack.filter(d => d !== dir);
    G.player.dirStack.push(dir);
  }

  if (e.key === "Enter" && !G.ui.chatFocused) {
    e.preventDefault();
    G.ui.chatInput.focus();
    G.ui.chatFocused = true;
    G.ui.chatBar.classList.add("focused");
    return;
  }

  if (e.key === "Escape" && G.ui.chatFocused) {
    e.preventDefault();
    G.ui.chatInput.blur();
    G.ui.chatFocused = false;
    G.ui.chatBar.classList.remove("focused");
    return;
  }

  if (e.key === "m" && !G.ui.chatFocused) {
    const on = AudioSettings.toggleMusic();
    refreshAudioPopover();
    G.ui.infoMessages.push({ text: on ? "Music on" : "Music off", expires: Date.now() + 2000 });
    return;
  }

  if (e.key === "`" && !G.ui.chatFocused && G.debug.debugMode) {
    G.debug.showDebug = !G.debug.showDebug;
    G.debug.debugCollision = !G.debug.debugCollision;
    return;
  }

  if (e.code === "Space" && !e.repeat && !G.ui.chatFocused && !G.player.spiritJarRevive && G.player.state !== "attacking" && G.player.state !== "dying") {
    e.preventDefault();
    if (G.player.knockbackSlide) return;
    if (!G.player.playerFlags.has("has_sword")) {
      G.ui.infoMessages.push({ text: "You don't have a weapon.", expires: Date.now() + 2000 });
      return;
    }
    if (G.player.state === "idle") {
      SfxPlayer.play("sword_slash");
      startAttack(G.player.myName, G.player.myPlayer.direction);
      spawnSlashArc(G.player.myPlayer.direction);
      setState("attacking", { startTime: performance.now() });
      _lastSyncTime = 0; // force immediate state sync
    }
    return;
  }

  if (["ArrowUp","ArrowDown","ArrowLeft","ArrowRight"].includes(e.key) && !G.ui.chatFocused) {
    e.preventDefault();
  }
});

document.addEventListener("keyup", (e) => {
  delete G.player.keysDown[e.code];

  // Remove direction from stack if no other key for the same direction is held
  const dir = DIR_KEY_MAP[e.code];
  if (dir) {
    const stillHeld = Object.entries(DIR_KEY_MAP).some(
      ([k, d]) => d === dir && k !== e.code && G.player.keysDown[k]
    );
    if (!stillHeld) {
      G.player.dirStack = G.player.dirStack.filter(d => d !== dir);
    }
  }
});

// ---------------------------------------------------------------------------
// Chat input
// ---------------------------------------------------------------------------
G.ui.chatInput.addEventListener("focus", () => {
  G.ui.chatFocused = true;
  G.ui.chatBar.classList.add("focused");
});

G.ui.chatInput.addEventListener("blur", () => {
  G.ui.chatFocused = false;
  G.ui.chatBar.classList.remove("focused");
});

const CHAT_HISTORY_MAX = 20;

function rememberChatLine(text) {
  const h = G.ui.chatHistory;
  if (h[h.length - 1] !== text) h.push(text);
  if (h.length > CHAT_HISTORY_MAX) h.shift();
}

// step -1 = older, +1 = newer; one past the newest line is the unsent draft
function browseChatHistory(step) {
  const h = G.ui.chatHistory, input = G.ui.chatInput;
  const pos = Math.max(0, Math.min(h.length, G.ui.chatHistoryPos + step));
  if (pos === G.ui.chatHistoryPos) return;
  if (G.ui.chatHistoryPos === h.length) G.ui.chatDraft = input.value;
  G.ui.chatHistoryPos = pos;
  input.value = pos === h.length ? G.ui.chatDraft : h[pos];
  input.setSelectionRange(input.value.length, input.value.length);
}

G.ui.chatInput.addEventListener("keydown", (e) => {
  // While an IME is composing, the arrows pick a candidate
  if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !e.isComposing) {
    e.preventDefault();
    browseChatHistory(e.key === "ArrowUp" ? -1 : 1);
  }
  if (e.key === "Enter") {
    const text = G.ui.chatInput.value.trim();
    // Client-side commands
    if (text === "/networklog") {
      rememberChatLine(text);
      G.ui.chatHistoryPos = G.ui.chatHistory.length;
      G.conn.networkLog = !G.conn.networkLog;
      G.ui.infoMessages.push({ text: `Network log: ${G.conn.networkLog ? "ON" : "OFF"}`, expires: Date.now() + 2000 });
      G.ui.chatInput.value = "";
      G.ui.chatInput.blur();
      G.ui.chatFocused = false;
      G.ui.chatBar.classList.remove("focused");
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (text && G.conn.ws && G.conn.ws.readyState === WebSocket.OPEN) {
      G.conn.ws.send(JSON.stringify({ type: "chat", text }));
      rememberChatLine(text);
    }
    G.ui.chatHistoryPos = G.ui.chatHistory.length;
    G.ui.chatInput.value = "";
    G.ui.chatInput.blur();
    G.ui.chatFocused = false;
    G.ui.chatBar.classList.remove("focused");
    e.preventDefault();
  }
  if (e.key === "Escape") {
    G.ui.chatInput.blur();
    G.ui.chatFocused = false;
    G.ui.chatBar.classList.remove("focused");
    e.preventDefault();
  }
  e.stopPropagation();
});

// ---------------------------------------------------------------------------
// Audio settings popover
// ---------------------------------------------------------------------------
const audioPopover = document.getElementById("audio-popover");
const audioButtons = [...document.querySelectorAll(".audio-btn")];
const musicSlider = document.getElementById("music-volume");
const sfxSlider = document.getElementById("sfx-volume");
const musicToggle = document.getElementById("music-toggle");

function refreshAudioPopover() {
  for (const [slider, volume] of [[musicSlider, MusicPlayer.getVolume()], [sfxSlider, SfxPlayer.getVolume()]]) {
    slider.value = Math.round(volume * 100);
    slider.nextElementSibling.textContent = slider.value + "%";
  }
  musicToggle.textContent = MusicPlayer.isEnabled() ? "Music: on" : "Music: off";
}

function openAudioPopover(btn) {
  // Next to the button that opened it, so the layout's CSS can place it
  btn.after(audioPopover);
  refreshAudioPopover();
  audioPopover.classList.add("open");
  btn.setAttribute("aria-expanded", "true");
  // A direction held right now would keep walking while its repeats move the slider.
  // On phones the joystick owns this state.
  if (!G.ui.isMobile) {
    G.player.keysDown = {};
    G.player.dirStack = [];
  }
  musicSlider.focus();
}

function closeAudioPopover() {
  if (!audioPopover.classList.contains("open")) return;
  audioPopover.classList.remove("open");
  for (const btn of audioButtons) btn.setAttribute("aria-expanded", "false");
  // Hand the keyboard back to the game
  if (_inAudioUI(document.activeElement)) document.activeElement.blur();
}

function _inAudioUI(el) {
  return audioPopover.contains(el) || audioButtons.includes(el);
}

for (const btn of audioButtons) {
  btn.addEventListener("click", () => {
    if (audioPopover.classList.contains("open")) closeAudioPopover(); else openAudioPopover(btn);
  });
}

document.addEventListener("pointerdown", (e) => {
  if (!_inAudioUI(e.target)) closeAudioPopover();
}, true);

let _audioKey = null;  // last fresh key press that began in the audio UI

// Capturing, so these keys never reach the game or the title screen. The controls
// still get them: stopping an event does not cancel what the browser does with it.
document.addEventListener("keydown", (e) => {
  const inside = _inAudioUI(e.target);
  // A held key stays with whoever got its first press
  if (!e.repeat) _audioKey = inside ? e.code : null;
  else if (inside !== (e.code === _audioKey)) {
    e.preventDefault();
    e.stopPropagation();
    return;
  }
  if (!audioPopover.classList.contains("open")) {
    if (inside && (e.key === " " || e.key === "Enter")) e.stopPropagation();
    return;
  }
  if (e.key === "Escape") closeAudioPopover();
  if (inside && e.key !== "m") e.stopPropagation();
}, true);

musicSlider.addEventListener("input", () => {
  AudioSettings.setMusicVolume(musicSlider.value / 100);
  refreshAudioPopover();
});

sfxSlider.addEventListener("input", () => {
  AudioSettings.setSfxVolume(sfxSlider.value / 100);
  refreshAudioPopover();
});

// "change" fires on release, but also on every repeat of a held arrow key: play once, after the last
let _sfxPreviewTimer = null;
sfxSlider.addEventListener("change", () => {
  clearTimeout(_sfxPreviewTimer);
  _sfxPreviewTimer = setTimeout(() => SfxPlayer.play("item_pickup"), 100);
});

musicToggle.addEventListener("click", () => {
  AudioSettings.toggleMusic();
  refreshAudioPopover();
});

// ---------------------------------------------------------------------------
// Login
// ---------------------------------------------------------------------------
G.ui.connectBtn.addEventListener("click", () => {
  const name = G.ui.nameInput.value.trim();
  if (!name) {
    G.ui.loginError.textContent = "Please enter a name.";
    return;
  }
  G.player.myName = name;
  G.ui.loginError.textContent = "";
  MusicPlayer.start();
  connect(name, G.ui.descInput.value.trim());
});

[G.ui.nameInput, G.ui.descInput].forEach(el => {
  el.addEventListener("keydown", (e) => {
    if (e.key === "Enter") G.ui.connectBtn.click();
    e.stopPropagation();
  });
});

// ---------------------------------------------------------------------------
// Debug auto-login: skip title screen, connect with empty name (server assigns debugN)
// ---------------------------------------------------------------------------
if (window.SERVER_DEBUG) {
  MusicPlayer.start();
  connect("", "");
}

// ---------------------------------------------------------------------------
// Visibility change (reconnect on tab resume)
// ---------------------------------------------------------------------------
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && G.ui.loginScreen.classList.contains("hidden")) {
    G.player.keysDown = {};
    G.player.dirStack = [];
    dbg(`Tab visible, ws.readyState=${G.conn.ws ? G.conn.ws.readyState : 'null'}`);
    // Treat CONNECTING as alive — only reconnect when the socket is gone or closing/closed.
    const rs = G.conn.ws ? G.conn.ws.readyState : null;
    if (rs === null || rs === WebSocket.CLOSING || rs === WebSocket.CLOSED) {
      dbg(`Connection dead on resume, reconnecting`);
      G.ui.infoMessages.push({ text: "Reconnecting...", expires: Date.now() + 3000 });
      connect(G.conn.lastLoginName, G.conn.lastLoginDesc);
    }
  }
});

// ---------------------------------------------------------------------------
// Mobile virtual joystick
// ---------------------------------------------------------------------------
if (G.ui.isMobile) {
  let activeDir = null;
  let activeTouchId = null;
  const DPAD_KEY_MAP = { up: "ArrowUp", down: "ArrowDown", left: "ArrowLeft", right: "ArrowRight" };
  const JOYSTICK_DEADZONE = 0.25;    // fraction of max radius before input registers
  const JOYSTICK_MAX_OFFSET = 45;    // knob travel in px (base radius 75 - knob radius 30)

  const joystick = document.getElementById("joystick");
  const joystickKnob = document.getElementById("joystick-knob");

  function setActiveDir(dir) {
    if (activeDir === dir) return;
    if (activeDir) delete G.player.keysDown[DPAD_KEY_MAP[activeDir]];
    activeDir = dir;
    if (dir) {
      stopDance(G.player.myName);
      G.player.keysDown[DPAD_KEY_MAP[dir]] = true;
      G.player.dirStack = [dir];
    } else {
      G.player.dirStack = [];
    }
  }

  function updateJoystick(touch) {
    const rect = joystick.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    let dx = touch.clientX - cx;
    let dy = touch.clientY - cy;
    const dist = Math.hypot(dx, dy);
    const clamped = Math.min(dist, JOYSTICK_MAX_OFFSET);
    if (dist > 0) {
      dx = (dx / dist) * clamped;
      dy = (dy / dist) * clamped;
    }
    joystickKnob.style.transform = `translate(${dx}px, ${dy}px)`;

    if (clamped / JOYSTICK_MAX_OFFSET < JOYSTICK_DEADZONE) {
      setActiveDir(null);
      return;
    }
    // Map angle to nearest cardinal: horizontal vs vertical wins by absolute magnitude
    const dir = Math.abs(dx) > Math.abs(dy)
      ? (dx > 0 ? "right" : "left")
      : (dy > 0 ? "down" : "up");
    setActiveDir(dir);
  }

  function resetJoystick() {
    activeTouchId = null;
    setActiveDir(null);
    joystickKnob.style.transform = "";
    joystick.classList.remove("active");
  }

  joystick.addEventListener("touchstart", (e) => {
    e.preventDefault();
    if (activeTouchId !== null) return;
    const touch = e.changedTouches[0];
    activeTouchId = touch.identifier;
    joystick.classList.add("active");
    updateJoystick(touch);
  }, { passive: false });

  joystick.addEventListener("touchmove", (e) => {
    e.preventDefault();
    for (const t of e.changedTouches) {
      if (t.identifier === activeTouchId) { updateJoystick(t); break; }
    }
  }, { passive: false });

  const endJoystick = (e) => {
    for (const t of e.changedTouches) {
      if (t.identifier === activeTouchId) { e.preventDefault(); resetJoystick(); break; }
    }
  };
  joystick.addEventListener("touchend", endJoystick, { passive: false });
  joystick.addEventListener("touchcancel", endJoystick, { passive: false });

  document.getElementById("mobile-chat-btn").addEventListener("click", () => {
    G.ui.chatInput.focus();
    G.ui.chatFocused = true;
    G.ui.chatBar.classList.add("focused");
  });

  document.getElementById("mobile-sword-btn").addEventListener("touchstart", (e) => {
    e.preventDefault();
    if (!G.conn.ws || !G.player.myName || G.room.attackingPlayers[G.player.myName]) return;
    if (G.player.knockbackSlide) return;
    if (!G.player.playerFlags.has("has_sword")) return;
    if (G.player.state !== "idle" && G.player.state !== "attacking") return;
    SfxPlayer.play("sword_slash");
    startAttack(G.player.myName, G.player.myPlayer.direction);
    spawnSlashArc(G.player.myPlayer.direction);
    setState("attacking", { startTime: performance.now() });
    _lastSyncTime = 0; // force immediate state sync
  });

  // Re-scale when login completes and game screen appears
  const origHandleMsg = handleMessage;
  handleMessage = function(msg) {
    origHandleMsg(msg);
    if (msg.type === "login_ok") {
      setTimeout(scaleForMobile, 50);
    }
  };
}

// Debug overlay toggle (only works when server has DEBUG_MODE on)
document.getElementById("debug-btn").addEventListener("click", () => {
  // Toggle the same pair as the backtick key so they can't get inverted.
  if (G.debug.debugMode) {
    G.debug.showDebug = !G.debug.showDebug;
    G.debug.debugCollision = !G.debug.debugCollision;
  }
});

// ---------------------------------------------------------------------------
// Revival — Respawn button click handling
// ---------------------------------------------------------------------------

function _canvasCoords(e) {
  const canvas = G.ui.canvas;
  const rect = canvas.getBoundingClientRect();
  return {
    x: (e.clientX - rect.left) * (canvas.width / rect.width),
    y: (e.clientY - rect.top) * (canvas.height / rect.height),
  };
}

function _isInRespawnBtn(cx, cy) {
  if (typeof RESPAWN_BTN === "undefined") return false;
  const btn = RESPAWN_BTN;
  return cx >= btn.x && cx <= btn.x + btn.w && cy >= btn.y && cy <= btn.y + btn.h;
}

G.ui.canvas.addEventListener("mousemove", (e) => {
  const { x, y } = _canvasCoords(e);
  // Draw mode hover tracking
  if (G.debug.drawMode) {
    G.ui.canvas.style.cursor = "crosshair";
    const col = Math.floor(x / TS);
    const row = Math.floor(y / TS);
    if (col >= 0 && col < COLS && row >= 0 && row < ROWS) {
      G.debug.drawHover = { row, col };
    } else {
      G.debug.drawHover = null;
    }
  } else if (G.ui.canvas.style.cursor === "crosshair") {
    G.ui.canvas.style.cursor = "";
  }
  // Respawn button hover
  if (!G.player.waitingForRevival) { G.player._respawnBtnHover = false; return; }
  G.player._respawnBtnHover = _isInRespawnBtn(x, y);
});

function _drawCanvasPlace(e, button) {
  if (!G.debug.drawMode || !G.room.currentRoom) return false;
  const tile = button === 0 ? G.debug.drawLMB : G.debug.drawRMB;
  if (!tile) return true; // draw mode active but no binding — swallow the click
  const { x, y } = _canvasCoords(e);
  const col = Math.floor(x / TS);
  const row = Math.floor(y / TS);
  if (col >= 0 && col < COLS && row >= 0 && row < ROWS) {
    sendToServer({ type: "draw_tile", row, col, tile });
  }
  return true;
}

G.ui.canvas.addEventListener("click", (e) => {
  if (_drawCanvasPlace(e, 0)) return;
  // Respawn button
  if (!G.player.waitingForRevival) return;
  const { x, y } = _canvasCoords(e);
  if (_isInRespawnBtn(x, y)) {
    sendToServer({ type: "respawn_request" });
  }
});

G.ui.canvas.addEventListener("contextmenu", (e) => {
  if (G.debug.drawMode) {
    e.preventDefault();
    _drawCanvasPlace(e, 2);
  }
});

G.ui.canvas.addEventListener("touchstart", (e) => {
  if (!G.player.waitingForRevival) return;
  const touch = e.touches[0];
  const { x, y } = _canvasCoords(touch);
  if (_isInRespawnBtn(x, y)) {
    e.preventDefault();
    sendToServer({ type: "respawn_request" });
  }
}, { passive: false });
