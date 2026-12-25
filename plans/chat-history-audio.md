# Chat history and audio settings

Cards 6ab51d14 (chat history), 6ab51d19 (volume sliders), 6ab51d1c (saved audio settings). Client only.

## Context

Chat has no recall. Audio has only the M key: `setVolume()` changes a variable that the next fade reads, the choir and the title music ignore it, and three callers of `MusicPlayer.start()` (Connect, debug auto-login, `login_ok`) turn muted music back on. Nothing survives a reload.

## Changes

- `client/game_state.js` ~164: `G.ui.chatHistory`, `chatHistoryPos`, `chatDraft` (state lives on `G`).
- `client/input.js` ~116-155: Enter records the line (sent lines and `/networklog`), Up/Down walk the history. Ignored during IME composition, where the arrows pick a candidate. ~43: M goes through `AudioSettings`. New section for the popover (open, close, keyboard, sliders).
- `client/music.js`
  - `SfxPlayer.play()` ~36: nothing at volume 0.
  - `MusicPlayer`: an `enabled` preference next to `playing`. `start()` does nothing while disabled, so all three callers respect a mute without being changed. `toggle()` flips the preference.
  - `setVolume()` also sets the current track and the choir when no fade is running on them; a running fade already reads the volume every frame. `_fadeChoir()` works out its target every frame for the same reason.
  - Choir target = distance volume x (music volume / 0.4), at most 1.
  - `AudioSettings`, after the `registerTweak` calls because tweak.js takes a parameter's default from its value at registration. Keys `amara_audio_music_on`, `amara_audio_music_volume`, `amara_audio_sfx_volume`. Each is written only when the player changes that one, so a `/tweak` value is never saved along with another setting.
- `client/title.js` ~364-460: title music has a 0..1 fade level times a target of 0.3 x (music volume / 0.4). Not started while music is off; can start and stop from the popover before login. `hide()` closes a popover opened on the login screen.
- `client/client.html`: CSS, three speaker buttons, one popover, `?v=` bumps for game_state, title, music, input.
- `tools/test_client_audio.py` (music.js and title music in Node), `tools/test_client_input.py` (input.js in Node with a small fake DOM: history and popover keyboard).
- `docs/SYSTEMS_AUDIO.md`, `docs/ARCHITECTURE.md`, `README.md`, test list in `CLAUDE.md`. `/help` stays: its "M - Toggle music" line is still right.

## Where the button and the popover sit

One popover element, moved next to whichever button opened it, so each layout positions it with plain CSS. It is 82 px high and at most 300 px wide: two slider rows with the "Music: on/off" button beside them.

| Layout | Button | Popover | Why it is free |
|---|---|---|---|
| Login, all sizes | top right corner of the screen | under the button | the card is centred, the version text is bottom right |
| Desktop game | right end of the chat bar | over the chat log (120 px) | outside the canvas, so no HUD; the pi button is in the window's corner |
| Phone portrait | bottom 20, right 90, 44 px | top of the screen, over the chat log | the joystick ends 180 px from the left, sword/chat/pi end 74 px from the right, so it fits even at 320 px wide. The log (90 px) is above the canvas |
| Phone landscape | right 12, bottom 138: above the sword button (ends at 130) | centre of the screen | hearts end near the top; joystick, buttons and minimap are in the lower corners |
| Landscape, narrow side strips | left 12, bottom 152: above the joystick (ends at 144) | centre | on near-square screens the minimap reaches up the right side; the chat log is at the bottom there, and key and jar counters stay in the top 102 canvas px |

## Keyboard

While the popover is open, keys pressed inside it stop before the game's handlers, except M. Opening clears held keys, as the tab-resume handler does (not on phones, where the joystick owns that state). Keyup always gets through. Closing blurs the control. On a closed button only Space and Enter are kept from the game.

## Verification

Smoke import, integration tests, sprite tests, the two new files, `node --check`. In a browser: placement in all five layouts, the feel of the sliders, reload while muted.

## Out of scope

Web Audio for iPhone (Safari ignores `audio.volume`), saving `/tweak` values, saving chat history, `SfxPlayer` on/off.
