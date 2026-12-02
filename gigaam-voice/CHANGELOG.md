# Changelog

## 1.1.0

- Display metadata for Plugin Manager: `meta.title`, `meta.description` and a
  detail document in Russian and English.
- Settings file `~/.dsh/gigaam-voice.json` (port, threads, context, server
  directory, interpreter, autostart); the client learns the port from the page.
- Recording level indicator and localized UI strings.
- `asr-server/setup.ps1` and `requirements.txt` for a reproducible environment.
- Server tests for the protocol and for transcript assembly.

## 1.0.0

- First working version: microphone button in `conversation.input.right`,
  16 kHz AudioWorklet capture, 320 ms streaming packets, pause/resume,
  keyboard control, transcript continuation.
