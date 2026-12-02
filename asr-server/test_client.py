"""End-to-end check of the ASR server without a browser.

Usage:  python test_client.py ..\asr-bench\example.wav [--realtime]
"""

from __future__ import annotations

import argparse
import asyncio
import json
import time

import numpy as np
import soundfile as sf
import websockets

PACKET_MS = 320


async def run(path: str, realtime: bool, url: str):
    wav, sr = sf.read(path, dtype="float32", always_2d=True)
    wav = wav.mean(axis=1)
    assert sr == 16000, f"expected 16 kHz, got {sr}"
    pcm = np.clip(wav, -1, 1)
    pcm = (pcm * 32767.0).astype("<i2")
    step = int(16000 * PACKET_MS / 1000)

    async with websockets.connect(url, max_size=2**24) as ws:
        print("ready:", await ws.recv())
        await ws.send(json.dumps({"type": "start"}))
        print("started:", await ws.recv())

        async def reader():
            async for raw in ws:
                msg = json.loads(raw)
                if msg["type"] == "partial":
                    print(f"  partial: {msg['text']!r}")
                elif msg["type"] == "final":
                    print(f"final ({msg['mode']}, {msg['audioS']}s audio, {msg['finalMs']} ms):")
                    print(f"  {msg['text']!r}")
                    return msg

        task = asyncio.create_task(reader())
        t0 = time.perf_counter()
        for i in range(0, len(pcm), step):
            await ws.send(pcm[i : i + step].tobytes())
            if realtime:
                target = t0 + (i + step) / 16000
                await asyncio.sleep(max(0.0, target - time.perf_counter()))
        await ws.send(json.dumps({"type": "stop"}))
        await task


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("wav")
    ap.add_argument("--realtime", action="store_true")
    ap.add_argument("--url", default="ws://127.0.0.1:8765/asr")
    a = ap.parse_args()
    asyncio.run(run(a.wav, a.realtime, a.url))
