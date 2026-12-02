# GigaAM voice input

A microphone button in the composer toolbar, right before Send.

## How it works

Clicking the button starts recording. The browser feeds the microphone into an
`AudioContext` at 16 kHz, an `AudioWorklet` cuts it into 320 ms packets, and the
packets go to the local recognition server at `ws://127.0.0.1:8765/asr`. The
server keeps **GigaAM-v4 RNN-T** (Sber, MIT, 238M parameters) in memory and
returns text as it recognizes it.

- **While recording**, every server reply carries only the new fragment (RNN-T
  greedy does not rewrite what was already said), so it is appended to the
  composer at the plugin's own cursor. You see the text appear as you speak.
- **Pause** stops sending audio without resetting the model: the continuation
  is appended exactly where you stopped. `Space` pauses and resumes, `Enter`
  stops and finishes, `Escape` cancels and removes what was typed.
- **The next recording** continues after the previous transcript instead of
  starting over: the insertion point is tracked by the plugin itself, because
  an unfocused composer's selection does not follow programmatic insertions.

Transcription stays on this machine: the model runs locally.

## Requirements

- The `asr-server` package with its `.venv` and the model in `~/.cache/gigaam`.
  The plugin starts it together with the Harness; by hand —
  `asr-server\start-asr.ps1`, one-time setup — `asr-server\setup.ps1`.
- A microphone allowed for `127.0.0.1:3080` in the browser.
- CPU speed (i5-12450H, 8 threads): streaming recognition ~0.6x realtime, packet
  latency 190–210 ms against a 320 ms budget. One model instance, ~1.3 GB RSS,
  ~5 s to load.
