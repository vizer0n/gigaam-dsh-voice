# Changelog

## 1.2.1

- The descriptions say what the plugin is for: Russian speech. GigaAM-v4 is a
  Russian model, and a listing that only says "voice input" makes people try it
  on the wrong language.

## 1.2.0

- The bundle lives at the repository root, so it installs straight from the
  repository URL: `dsh plugin add github:vizer0n/gigaam-dsh-voice`.
- First-run provisioning: an installed bundle copies `asr-server/` into
  `%LOCALAPPDATA%\gigaam-voice\asr-server` and uses that copy, because the
  package directory is replaced on every update. A checkout keeps using
  `asr-server/` in place, with its `.venv` beside the sources.
- The microphone button offers to prepare the environment when it is missing:
  `POST /gigaam-voice/setup` runs `setup.ps1` in the background and
  `GET /gigaam-voice/status` reports its progress, which the button shows as a
  hint. The server starts by itself once the interpreter appears.
- The settings file now holds overrides only; `serverDir` is no longer baked
  into it, so a machine path cannot leak into a copy of the file.
- Package renamed from `@local/gigaam-voice` to `dsh-gigaam-voice`, with
  `repository`, `homepage` and `bugs` metadata.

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
