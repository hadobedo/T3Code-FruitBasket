"""Circle (layout.py's circle=True, reader.jsx's circleBack) through the real
renderer and the loopback fixture: where Circle reaches the app it does what
Left does, and where it shouldn't (the chat list, the pairing code) it changes
nothing, so on the phone it leaves the app. The SDK's
tests/rn_circle_test.py covers who gets Circle and when."""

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
work = tempfile.TemporaryDirectory(prefix="t3-circle-")
build = work.name + "/build/"
KEYS = ["open", "up", "down", "left", "right", ""]
OPEN, UP, DOWN, LEFT, RIGHT, TICK, CIRCLE, CROSS = 0, 1, 2, 3, 4, 5, "circle", "cross"


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


os.environ.setdefault("T3_TEST_PORT", str(free_port()))


def key(k):
    name = k if isinstance(k, str) else KEYS[k]
    renderer.stdin.write(struct.pack("16s768s", name.encode(), b""))
    renderer.stdin.flush()
    raw = renderer.stdout.read(frame_bytes)
    assert len(raw) == frame_bytes
    return raw


if __name__ == "__main__":
    Path(build).mkdir()
    fixture = tempfile.TemporaryDirectory(dir=build)
    os.environ["T3_TEST_UPLOADS"] = fixture.name
    proxy = subprocess.Popen([sys.executable, here / "direct_fixture.py"], cwd=here)
    renderer = subprocess.Popen(
        [binary], stdin=subprocess.PIPE, stdout=subprocess.PIPE, cwd=work.name
    )
    try:
        time.sleep(0.3)
        assert proxy.poll() is None and renderer.poll() is None
        # The pairing code is the first screen: Circle leaves the app there.
        start = key(OPEN)
        assert key(CIRCLE) == start == key(TICK)
        # In a group Circle backs out to the groups like Left (Down first:
        # past Type with PS5 keyboard to the first group).
        first = key(DOWN)
        group = key(RIGHT)
        assert first != start and group != first and key(CIRCLE) == first
        key(RIGHT)
        moved = key(DOWN)
        assert moved != group and key(CIRCLE) == first
        # Pair (as check.py), then Not now to Remember this console.
        for k in [RIGHT, DOWN, RIGHT] * 12 + [RIGHT] + [DOWN] + [RIGHT, RIGHT] * 12 + [RIGHT, RIGHT]:
            key(k)
        chats = key(TICK)
        # The chat list: Circle changes nothing (it's the game's: it leaves
        # the app), and neither does Left (Chats is the first tab, no wrap).
        assert key(CIRCLE) == chats and key(CIRCLE) == chats
        assert key(LEFT) == chats
        # New thread above the first row, the header's filter button and the
        # filters menu: Circle goes back to the list from each.
        new = key(UP)
        assert new != chats and key(CIRCLE) == chats
        key(UP)
        header = key(UP)
        assert header not in (chats, new) and key(CIRCLE) == chats
        key(UP)
        key(UP)
        filters = key(CROSS)
        assert filters not in (chats, new, header)
        assert key(CIRCLE) == chats
        for _ in range(7):
            key(DOWN)
        last = key(DOWN)
        bar = key(DOWN)
        # Right moves along the bar (to Pulls), Down stays; Circle goes back
        # to the row it left.
        assert bar != last
        pulls = key(RIGHT)
        assert pulls != bar and key(DOWN) == pulls and key(CIRCLE) == last
        for _ in range(8):
            key(UP)
        assert key(TICK) == chats
        # A chat (Cross opens it): Circle is back to Chats, from its actions
        # menu back to the chat.
        chat = key(CROSS)
        assert chat != chats
        menu = key(RIGHT)
        assert menu != chat and key(CIRCLE) == chat
        assert key(CIRCLE) == chats and key(CIRCLE) == chats
        # The same steps with Left end in the same place. (The chat itself can
        # move on between visits: the fixture's thread updates.)
        chat = key(CROSS)
        assert key(RIGHT) != chat and key(LEFT) == chat and key(LEFT) == chats
        print("Circle goes back like Left, and stays the game's on Chats and pairing")
    finally:
        for child in [proxy, renderer]:
            child.terminate()
            child.wait()
        fixture.cleanup()
        work.cleanup()
