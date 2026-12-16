"""A long user message in the open chat, through the real renderer and the
loopback fixture. Upstream folds user messages 352 px or taller behind an SVG
fade; the phone has no react-native-svg, so opening such a chat showed "This
screen stopped working" (on the PS5: "Error in RCTView"). feed/collapsible.jsx
keeps them whole. The page mixes what a long, active thread has: a pasted
multi-paragraph prompt, a code block, inline code and links, tool rows and a
streaming reply."""

import json
import os
import socket
import struct
import subprocess
import sys
import tempfile
import time
from pathlib import Path

here = Path(__file__).resolve().parent
binary = str(Path(os.environ.get("T3_RN_TEST") or here.parent / "build/rn-test").resolve())
frame_bytes = 512 * 1024 if os.environ.get("RN_NATIVE_TEST") else 384 * 640
work = tempfile.TemporaryDirectory(prefix="t3-fold-")
build = work.name + "/build/"
KEYS = ["open", "up", "down", "left", "right", "", "cross"]
OPEN, UP, DOWN, LEFT, RIGHT, TICK, CROSS = 0, 1, 2, 3, 4, 5, 6


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def page(user_text):
    prompt = "\n\n".join(
        [
            "Fresh hardware evidence: Chats loads and Up/Down works.",
            "Investigate the actual cause in `reader.jsx` and [ThreadFeed](https://example.com/ThreadFeed.tsx).",
            "```sh\nmake test check release\n```",
            "- one\n- **two**\n- three",
        ]
    )
    items = [
        {"type": "user_message", "text": "Earlier question", "startedAt": "2026-12-15T06:00:00Z"},
        {"type": "assistant_message", "text": "## Plan\nI will look at `direct.js` first."},
        {"type": "command_execution", "exitCode": 0, "status": "completed"},
        {"type": "file_change", "additions": 3, "deletions": 1, "fileName": "feed/index.jsx"},
        {"type": "user_message", "text": user_text or "\n\n".join([prompt] * 3), "startedAt": "2026-12-15T06:01:00Z"},
        {"type": "assistant_message", "text": "Working on it", "streaming": True},
    ]
    return {
        "projection": {
            "thread": {"worktreePath": "/workspace/demo"},
            "checkpoints": [],
            "visibleTurnItems": [{"item": x} for x in items],
            "runtimeRequests": [],
            "runs": [{"status": "running"}],
        },
        "historyCursor": "old",
    }


def run(user_text, label):
    data = Path(work.name) / (label + ".json")
    data.write_text(json.dumps(page(user_text)))
    env = dict(os.environ, T3_TEST_PORT=str(free_port()), T3_TEST_THREAD=str(data))
    proxy = subprocess.Popen([sys.executable, here / "direct_fixture.py"], cwd=here, env=env)
    renderer = subprocess.Popen(
        [binary],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        cwd=work.name,
        env=env,
    )

    def key(k):
        renderer.stdin.write(struct.pack("16s768s", KEYS[k].encode(), b""))
        renderer.stdin.flush()
        raw = renderer.stdout.read(frame_bytes)
        assert len(raw) == frame_bytes, label + ": the renderer stopped"
        return raw

    try:
        time.sleep(0.3)
        assert proxy.poll() is None and renderer.poll() is None
        # Pair (as check.py), then Not now to Remember this console.
        for k in [OPEN, DOWN] + [RIGHT, DOWN, RIGHT] * 12 + [RIGHT] + [DOWN] + [RIGHT, RIGHT] * 12 + [RIGHT, RIGHT]:
            key(k)
        chats = key(TICK)
        # Cross opens the chat (Right on the list switches tabs).
        chat = key(CROSS)
        assert chat != chats
        # Scroll through the message; Left goes back to Chats (the "stopped
        # working" screen takes only Right).
        assert key(UP) != chat, label + ": Up did not scroll"
        for k in [UP] * 5 + [DOWN] * 5:
            key(k)
        assert key(DOWN) == chat, label + ": scrolling back lost the latest reply"
        assert key(LEFT) == chats, label + ": Left did not return to Chats"
    finally:
        renderer.stdin.close()
        err = renderer.stderr.read().decode(errors="replace")
        renderer.wait(10)
        proxy.kill()
        proxy.wait()
    assert "t3 recover" not in err, label + ": " + err


if __name__ == "__main__":
    Path(build).mkdir()
    fixture = tempfile.TemporaryDirectory(dir=build)
    os.environ["T3_TEST_UPLOADS"] = fixture.name
    run("\n".join("Step %d: check the next screen on the PS5." % i for i in range(40)), "many-lines")
    run("word " * 300, "one-paragraph")
    run(None, "mixed")
    print("Long user messages open without a drawing error and Left returns to Chats")
