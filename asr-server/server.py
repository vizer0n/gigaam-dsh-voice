"""GigaAM-v4 streaming ASR server for the DSH voice-input plugin.

Wire protocol (WebSocket, ``ws://127.0.0.1:8765/asr``):

  server -> client  {"type": "ready", "model": "v4_rnnt", "contextMs": 320}
  client -> server  {"type": "start"}
  server -> client  {"type": "started"}
  client -> server  <binary>  raw little-endian int16 PCM, 16 kHz mono, 320 ms
  server -> client  {"type": "partial", "text": "<new text only>"}
  client -> server  {"type": "stop"}
  server -> client  {"type": "final", "text": "...", "mode": "streaming",
                     "audioS": 12.3, "finalMs": 0}
  client -> server  {"type": "cancel"}
  server -> client  {"type": "cancelled"}

Streaming partials are RNN-T greedy deltas: every ``partial`` carries only the
text that became final since the previous one, so the client can append it to
the composer without rewriting. ``stop`` publishes the tail token and returns
the concatenation of everything the stream produced — one model, kept warm,
nothing is re-decoded.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import threading
import time

import torch

THREADS = int(os.environ.get("ASR_THREADS", "0")) or min(8, os.cpu_count() or 4)
torch.set_num_threads(THREADS)

import numpy as np  # noqa: E402
from websockets.asyncio.server import serve  # noqa: E402
from websockets.exceptions import ConnectionClosed  # noqa: E402

import gigaam  # noqa: E402

SAMPLE_RATE = 16_000
CONTEXT_MS = 320
MAX_SESSION_SECONDS = 600.0


def _pick(result):
    """Text of a dual-head result (``e2e`` carries punctuation and casing)."""
    if isinstance(result, dict):
        head = result.get("e2e")
        if head is None:
            head = next(iter(result.values()), None)
        return getattr(head, "text", "") if head is not None else ""
    return getattr(result, "text", "")


def _watch_parent(parent_pid: int, interval: float = 5.0) -> None:
    """Exit when the process that launched us is gone.

    On Windows the venv ``python.exe`` is a launcher stub that stays alive as
    our parent, so terminating it from the Harness would otherwise leave this
    process (with the model, ~1.2 GB) orphaned. When started by hand the
    parent is the shell that ran the script, which has the same meaning.
    """

    def loop():
        try:
            import psutil
        except ImportError:
            return
        while True:
            time.sleep(interval)
            if not psutil.pid_exists(parent_pid):
                print("[asr] launcher is gone, exiting", flush=True)
                os._exit(0)

    threading.Thread(target=loop, daemon=True, name="parent-watch").start()


class Engine:
    """One streaming model, kept warm for the whole process."""

    def __init__(self, context_ms: int = CONTEXT_MS):
        t0 = time.perf_counter()
        self.stream = gigaam.load_model(
            "v4_rnnt", streaming=True, future_context_ms=context_ms
        )
        self.load_ms = (time.perf_counter() - t0) * 1000

    def warmup(self):
        self.stream.transcribe_partial(torch.zeros(SAMPLE_RATE // 2))
        self.stream.flush()
        self.stream.reset_state()


class Session:
    def __init__(self, engine: Engine):
        self.engine = engine
        self.reset()

    def reset(self):
        self.engine.stream.reset_state()
        self.samples = 0
        self.streamed = ""
        self.active = False
        self.started_at = 0.0

    # -- streaming -----------------------------------------------------------
    def feed(self, pcm: bytes) -> str:
        audio = np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768.0
        if audio.size == 0:
            return ""
        self.samples += audio.size
        if self.samples > MAX_SESSION_SECONDS * SAMPLE_RATE:
            return ""
        delta = _pick(self.engine.stream.transcribe_partial(torch.from_numpy(audio)))
        self.streamed += delta
        return delta

    def flush(self) -> str:
        delta = _pick(self.engine.stream.flush())
        self.streamed += delta
        return delta

    # -- final ---------------------------------------------------------------
    @property
    def duration(self) -> float:
        return self.samples / SAMPLE_RATE

    def final_text(self) -> tuple[str, str, float]:
        """Return (text, mode, elapsed_ms).

        Only the streaming model is loaded, so the final text is what the
        stream produced, tail token included — nothing is decoded again. The
        text is returned untrimmed: a leading space belongs to the sentence and
        the client may be appending right after the previous one.
        """
        return self.streamed, "streaming", 0.0


LOCK = asyncio.Lock()


async def handle(ws, engine: Engine):
    session = Session(engine)
    await ws.send(
        json.dumps({"type": "ready", "model": "v4_rnnt", "contextMs": CONTEXT_MS})
    )
    try:
        async for message in ws:
            if isinstance(message, (bytes, bytearray)):
                if not session.active:
                    continue
                async with LOCK:
                    delta = await asyncio.to_thread(session.feed, bytes(message))
                if delta:
                    await ws.send(json.dumps({"type": "partial", "text": delta}))
                continue

            try:
                data = json.loads(message)
            except ValueError:
                continue
            kind = data.get("type")

            if kind == "start":
                session.reset()
                session.active = True
                session.started_at = time.perf_counter()
                await ws.send(json.dumps({"type": "started"}))
            elif kind == "stop":
                if not session.active:
                    await ws.send(json.dumps({"type": "cancelled"}))
                    continue
                session.active = False
                async with LOCK:
                    tail = await asyncio.to_thread(session.flush)
                    if tail:
                        await ws.send(json.dumps({"type": "partial", "text": tail}))
                    text, mode, elapsed = await asyncio.to_thread(session.final_text)
                await ws.send(
                    json.dumps(
                        {
                            "type": "final",
                            "text": text,
                            "mode": mode,
                            "audioS": round(session.duration, 2),
                            "finalMs": round(elapsed),
                        }
                    )
                )
                print(
                    f"[asr] final {session.duration:.1f}s audio, {mode}, "
                    f"{elapsed:.0f} ms, {len(text)} chars",
                    flush=True,
                )
                session.reset()
            elif kind == "cancel":
                session.reset()
                await ws.send(json.dumps({"type": "cancelled"}))
            elif kind == "ping":
                await ws.send(json.dumps({"type": "pong"}))
    except ConnectionClosed:
        pass


async def main(host: str, port: int, context_ms: int):
    _watch_parent(os.getppid())
    print(f"[asr] torch {torch.__version__}, threads={THREADS}, loading model...", flush=True)
    engine = Engine(context_ms)
    print(f"[asr] model ready in {engine.load_ms:.0f} ms", flush=True)
    engine.warmup()
    try:
        import psutil

        rss = psutil.Process().memory_info().rss / 1024**2
        print(f"[asr] warmup done, rss {rss:.0f} MB", flush=True)
    except Exception:
        print("[asr] warmup done", flush=True)

    async with serve(
        lambda ws: handle(ws, engine),
        host,
        port,
        max_size=2**24,
        ping_interval=20,
        ping_timeout=20,
    ):
        print(f"[asr] listening on ws://{host}:{port}/asr", flush=True)
        await asyncio.Future()


def cli():
    parser = argparse.ArgumentParser(description="GigaAM-v4 streaming ASR server")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=int(os.environ.get("ASR_PORT", "8765")))
    parser.add_argument(
        "--context-ms",
        type=int,
        default=int(os.environ.get("ASR_CONTEXT_MS", str(CONTEXT_MS))),
    )
    args = parser.parse_args()
    try:
        asyncio.run(main(args.host, args.port, args.context_ms))
    except KeyboardInterrupt:
        print("[asr] stopped", flush=True)


if __name__ == "__main__":
    cli()
