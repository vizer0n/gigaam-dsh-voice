# GigaAM voice input for DeepSeek Harness

A microphone button in the composer toolbar that turns speech into text with a
local [GigaAM-v4](https://github.com/salute-developers/GigaAM) RNN-T model. No
audio leaves the machine and no cloud API key is involved.

[Русская версия](README.ru.md)

## What it does

- **Live dictation.** Click the microphone; the recognized text appears in the
  composer while you speak, appended in place, never rewritten behind you.
- **Pause and resume.** Space pauses and resumes without dropping the model
  state, so the continuation lands exactly where you stopped.
- **Keys.** `Space` — pause/resume, `Enter` — stop and finish, `Escape` — cancel
  and remove what was dictated.
- **Continues previous text.** A new recording appends after the previous
  transcript instead of starting over.
- **Local.** Audio goes to `ws://127.0.0.1:8765` and nowhere else.

## Requirements

- DeepSeek Harness `>= 0.2.0`.
- A local recognition server: the Python package in [`asr-server`](../asr-server/README.md)
  with its `.venv` and the GigaAM-v4 weights (~464 MB, cached in `~/.cache/gigaam`).
  `asr-server/setup.ps1` creates the environment and downloads the model once.
- CPU-only works: streaming runs at roughly 0.6x realtime on a 12th-gen i5 with
  8 threads, ~1.3 GB RSS.

The bundle starts the server together with the Harness and stops it on exit. If
a server already listens on the configured port, it is left alone.

## Install

```text
Plugins -> Add plugin -> path to this directory
```

or, once published:

```text
plugin_manager install_bundle target="dsh-gigaam-voice@1.1.0"
```

## Settings

`%USERPROFILE%\.dsh\gigaam-voice.json` is created on first start with:

```json
{
  "port": 8765,
  "threads": 8,
  "contextMs": 320,
  "serverDir": "C:\\Users\\<you>\\Documents\\deepseek-harness\\default-workspace\\asr-server",
  "pythonPath": "",
  "autostart": true
}
```

| Field | Meaning |
|---|---|
| `port` | Port of the recognition server; the client learns it from the page. |
| `threads` | Torch threads for the server (`ASR_THREADS`). |
| `contextMs` | Streaming right context: 160, 320 or 640 ms. |
| `serverDir` | Directory holding `server.py` and `.venv`. |
| `pythonPath` | Explicit interpreter; empty means `<serverDir>\.venv\Scripts\python.exe`. |
| `autostart` | Start the server with the Harness. |

## Layout

```text
gigaam-voice/     the DSH bundle: host half, client half, locales, docs
asr-server/       the Python WebSocket server and its tests
```

## Limitations

- Windows is the supported host for the bundled server script; the protocol
  itself is platform-neutral.
- The final text is the streaming result: there is no second full-context pass,
  so punctuation and casing are the streaming model's.
- The client half ships as a plain browser script, not as a compiled bundle.

## License

MIT. GigaAM-v4 is MIT as well; see its repository for the weights' terms.
