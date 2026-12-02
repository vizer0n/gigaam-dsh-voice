"""Tests for the recognition server that need no model and no network.

Run:  .\\.venv\\Scripts\\python.exe -m unittest -v test_session.py
"""

from __future__ import annotations

import asyncio
import json
import unittest
from types import SimpleNamespace

import numpy as np
import torch

import server


class FakeStream:
    """Stands in for GigaAMStreaming: publishes fixed deltas, one per packet."""

    def __init__(self, parts):
        self.parts = list(parts)
        self.index = 0
        self.resets = 0

    def reset_state(self):
        self.index = 0
        self.resets += 1

    def transcribe_partial(self, waveform):
        if self.index >= len(self.parts):
            return {"e2e": SimpleNamespace(text="")}
        text = self.parts[self.index]
        self.index += 1
        return {"e2e": SimpleNamespace(text=text)}

    def flush(self):
        return {"e2e": SimpleNamespace(text="!")}


class FakeEngine:
    def __init__(self, parts=("При", "вет")):
        self.stream = FakeStream(parts)


def packet(samples=5120):
    return (np.zeros(samples, dtype="<i2")).tobytes()


class PickTests(unittest.TestCase):
    def test_dual_head_prefers_e2e(self):
        result = {
            "e2e": SimpleNamespace(text="Привет, мир."),
            "raw": SimpleNamespace(text="привет мир"),
        }
        self.assertEqual(server._pick(result), "Привет, мир.")

    def test_single_head_and_empty(self):
        self.assertEqual(server._pick(SimpleNamespace(text="ok")), "ok")
        self.assertEqual(server._pick({}), "")


class SessionTests(unittest.TestCase):
    def setUp(self):
        self.session = server.Session(FakeEngine())

    def test_feed_returns_deltas_and_accumulates(self):
        self.assertEqual(self.session.feed(packet()), "При")
        self.assertEqual(self.session.feed(packet()), "вет")
        self.assertEqual(self.session.streamed, "Привет")
        self.assertAlmostEqual(self.session.duration, 0.64, places=2)

    def test_flush_publishes_the_tail(self):
        self.session.feed(packet())
        self.assertEqual(self.session.flush(), "!")
        self.assertEqual(self.session.streamed, "При!")

    def test_final_text_is_the_stream_verbatim(self):
        self.session.feed(packet())
        self.session.feed(packet())
        self.session.flush()
        text, mode, elapsed = self.session.final_text()
        self.assertEqual(text, "Привет!")
        self.assertEqual(mode, "streaming")
        self.assertEqual(elapsed, 0.0)

    def test_final_text_keeps_leading_space(self):
        session = server.Session(FakeEngine(parts=(" Привет",)))
        session.feed(packet())
        text, _, _ = session.final_text()
        self.assertEqual(text, " Привет")

    def test_empty_session(self):
        self.assertEqual(self.session.final_text(), ("", "streaming", 0.0))

    def test_reset_clears_audio_and_state(self):
        self.session.feed(packet())
        self.session.reset()
        self.assertEqual(self.session.streamed, "")
        self.assertEqual(self.session.samples, 0)
        self.assertFalse(self.session.active)


class FakeSocket:
    """Minimal stand-in for a websockets connection: scripted inbox, recorded outbox."""

    def __init__(self, messages):
        self.inbox = list(messages)
        self.sent = []

    async def send(self, payload):
        self.sent.append(json.loads(payload))

    def __aiter__(self):
        return self

    async def __anext__(self):
        if not self.inbox:
            raise StopAsyncIteration
        return self.inbox.pop(0)

    @property
    def kinds(self):
        return [message["type"] for message in self.sent]


class HandlerTests(unittest.TestCase):
    def run_script(self, messages, parts=("При", "вет")):
        socket = FakeSocket(messages)
        asyncio.run(server.handle(socket, FakeEngine(parts)))
        return socket

    def test_start_stream_stop(self):
        socket = self.run_script(
            [
                json.dumps({"type": "start"}),
                packet(),
                packet(),
                json.dumps({"type": "stop"}),
            ]
        )
        self.assertEqual(socket.kinds, ["ready", "started", "partial", "partial", "partial", "final"])
        self.assertEqual(socket.sent[-1]["text"], "Привет!")
        self.assertEqual(socket.sent[-1]["mode"], "streaming")
        self.assertAlmostEqual(socket.sent[-1]["audioS"], 0.64, places=2)

    def test_audio_before_start_is_ignored(self):
        socket = self.run_script([packet(), json.dumps({"type": "stop"})])
        self.assertEqual(socket.kinds, ["ready", "cancelled"])

    def test_cancel_discards(self):
        socket = self.run_script([json.dumps({"type": "start"}), packet(), json.dumps({"type": "cancel"})])
        self.assertEqual(socket.kinds, ["ready", "started", "partial", "cancelled"])

    def test_ping(self):
        socket = self.run_script([json.dumps({"type": "ping"})])
        self.assertEqual(socket.kinds, ["ready", "pong"])

    def test_garbage_is_ignored(self):
        socket = self.run_script(["not json", json.dumps({"type": "unknown"})])
        self.assertEqual(socket.kinds, ["ready"])


if __name__ == "__main__":
    unittest.main()
