"""The "This screen stopped working" screen (recover.jsx) through the real
renderer and the loopback fixture. A component made to throw (testBreak, desktop
test builds only) shows the screen with a fixed line naming the error type,
component and screen, writes the same line to the app's log (here stderr) and
never the error's message. Reopening the phone, Circle and other buttons keep
it on screen; Right starts the app again. Reopening the phone over and over on
working screens never shows it."""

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
work = tempfile.TemporaryDirectory(prefix="t3-recover-")
build = work.name + "/build/"
KEYS = ["open", "up", "down", "left", "right", ""]
OPEN, UP, DOWN, LEFT, RIGHT, TICK, CIRCLE = 0, 1, 2, 3, 4, 5, "circle"
# testBreak's message: none of it may reach the log.
SECRETS = ["synthetic", "secret", "thread text", "token-9f2c"]


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


os.environ.setdefault("T3_TEST_PORT", str(free_port()))
# Loading frames are followed at once, as the client does (Chats loads in the frame after Loading)
os.environ["T3_FOLLOW_SOON"] = "1"


def key(k, text=b""):
    name = k if isinstance(k, str) else KEYS[k]
    renderer.stdin.write(struct.pack("16s768s", name.encode(), text))
    renderer.stdin.flush()
    raw = renderer.stdout.read(frame_bytes)
    assert len(raw) == frame_bytes, "renderer stopped"
    return raw


def notes():
    log.seek(0)
    text = log.read()
    for s in SECRETS:
        assert s not in text, "the log carries part of the error message"
    return [line for line in text.splitlines() if line.startswith("t3 recover")]


def broken_screen_holds(broken):
    # Reopening the phone, Circle, Left and Up change nothing on it.
    for k in [OPEN, OPEN, CIRCLE, LEFT, UP, DOWN, TICK, OPEN]:
        assert key(k) == broken


if __name__ == "__main__":
    Path(build).mkdir()
    fixture = tempfile.TemporaryDirectory(dir=build)
    os.environ["T3_TEST_UPLOADS"] = fixture.name
    log = open(work.name + "/stderr.log", "w+")
    proxy = subprocess.Popen([sys.executable, here / "direct_fixture.py"], cwd=here)
    renderer = subprocess.Popen(
        [binary], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=log, cwd=work.name
    )
    try:
        time.sleep(0.3)
        assert proxy.poll() is None and renderer.poll() is None
        key(OPEN)
        # Pair (as check.py), then Not now to Remember this console.
        for k in [DOWN] + [RIGHT, DOWN, RIGHT] * 12 + [RIGHT] + [DOWN] + [RIGHT, RIGHT] * 12 + [RIGHT, RIGHT]:
            key(k)
        chats = key(TICK)
        # Reopening the phone again and again on Chats, a menu (the filters:
        # Up, Up, Cross) and the bar (Down past the last chat).
        for _ in range(25):
            assert key(OPEN) == chats
        for k in (UP, UP, "cross"):
            key(k)
        assert key(OPEN) == chats
        for _ in range(9):
            key(DOWN)
        key(OPEN)
        for _ in range(8):
            key(UP)
        assert key(TICK) == chats and notes() == []

        # A component inside the list breaks.
        key("t3break", b"Hints")
        broken = key(DOWN)
        assert broken != chats
        assert notes() == ["t3 recover: TypeError in Hints (screen chats, attempt 1)"]
        broken_screen_holds(broken)
        assert len(notes()) == 1
        # Right starts the app again, on the same pairing.
        restarted = key(RIGHT)
        assert restarted != broken
        if restarted != chats:
            assert key(RIGHT) == chats
        assert len(notes()) == 1
        print("A broken list shows the screen and one fixed log line; Right restarts")

        # A conversation breaks when the phone is opened again (Cross opens
        # it; Right on the list switches tabs).
        chat = key("cross")
        assert chat != chats
        for _ in range(10):
            key(OPEN)
        assert len(notes()) == 1
        key("t3break", b"Chat")
        broken = key(OPEN)
        assert broken != chat
        assert notes()[1:] == ["t3 recover: TypeError in Chat (screen chat, attempt 2)"]
        broken_screen_holds(broken)
        restarted = key(RIGHT)
        if restarted != chats:
            assert key(RIGHT) == chats
        print("A conversation that breaks on reopening names Chat, screen chat, attempt 2")

        # The app itself breaks in a menu (the filters: Up, Up, Cross): Cross
        # (as Right) still restarts it.
        for k in (UP, UP, "cross"):
            key(k)
        key("t3break", b"App")
        broken = key(DOWN)
        assert notes()[2:] == ["t3 recover: TypeError in App (screen menu, attempt 3)"]
        broken_screen_holds(broken)
        restarted = key("cross")
        if restarted != chats:
            assert key(RIGHT) == chats
        assert len(notes()) == 3
        print("Recovery screen checks passed")
    finally:
        for child in [proxy, renderer]:
            child.terminate()
            child.wait()
        log.close()
        fixture.cleanup()
        work.cleanup()
