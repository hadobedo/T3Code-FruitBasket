"""Long sessions on Chats stay inside the 64 MB JS heap.

Runs this build folder's renderer (T3_RN_TEST, RN_SETTLE_TEST or
RN_NATIVE_TEST, else build/rn-test) against direct_fixture.py: 400 Up/Down
presses over the chat list, then 400 tab switches (R1/L1 and Right/Left
between Chats and Pulls). Before the SDK's runtime.cpp collected between
frames, Hermes stopped the app with "Max heap size was exceeded" after
about 120 presses or 180 switches, though nothing was kept alive. Every
press must still change the screen, so the presses are real. Loopback
fixture and synthetic data only; the renderer's errors go to
$TMPDIR/t3-heap-*/renderer.stderr."""

import os
import socket
import struct
import subprocess
import sys
import tempfile
import time
from pathlib import Path

KEYS = {"open": "open", "up": "up", "down": "down", "left": "left",
        "right": "right", "l1": "pageUp", "r1": "pageDown"}
ROWS = 9  # direct_fixture.py's chats
PRESSES = 400
here = Path(__file__).resolve().parent
native = os.environ.get("RN_NATIVE_TEST")
binary = str(
    Path(
        native
        or os.environ.get("RN_SETTLE_TEST")
        or os.environ.get("T3_RN_TEST")
        or here.parent / "build/rn-test"
    ).resolve()
)
frame_bytes = 512 * 1024 if native else 384 * 640
work = Path(tempfile.mkdtemp(prefix="t3-heap-"))
(work / "build").mkdir()


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


os.environ["T3_TEST_PORT"] = str(free_port())
os.environ["T3_FOLLOW_SOON"] = "1"
os.environ.setdefault("T3_TEST_UPLOADS", str(work))
presses = 0


def key(name):
    global presses
    presses += 1
    renderer.stdin.write(struct.pack("16s768s", KEYS[name].encode(), b""))
    renderer.stdin.flush()
    raw = renderer.stdout.read(frame_bytes)
    if len(raw) != frame_bytes:
        err.flush()
        tail = (work / "renderer.stderr").read_text(errors="replace")[-400:]
        sys.exit("renderer stopped at press %d (%s): %s" % (presses, name, tail))
    return raw


proxy = subprocess.Popen([sys.executable, str(here / "direct_fixture.py")], cwd=here)
err = open(work / "renderer.stderr", "wb")
renderer = subprocess.Popen(
    [binary], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=err, cwd=work
)
try:
    time.sleep(0.3)
    assert proxy.poll() is None and renderer.poll() is None
    key("open")
    key("down")  # Down: past Type with PS5 keyboard to the first group
    for _ in range(12):
        key("right")
        key("right")
    key("right")
    chats = key("right")  # Keep sign-in? Not now
    # On Chats: R1 leaves it and L1 comes back to the same screen.
    assert key("r1") != chats and key("l1") == chats, "not on Chats after pairing"

    # Up and Down over the chat list, top to bottom and back.
    previous = chats
    for i in range(PRESSES):
        shown = key("down" if i // (ROWS - 1) % 2 == 0 else "up")
        assert shown != previous, "press %d did not move the highlight" % presses
        previous = shown
    assert previous == chats, "Up/Down did not end on the first chat"
    print("%d Up/Down presses on Chats passed" % PRESSES)

    # Chats and Pulls, by R1/L1 and by Right/Left.
    for i in range(PRESSES):
        forward, back = ("r1", "l1") if i < PRESSES // 2 else ("right", "left")
        shown = key(forward if i % 2 == 0 else back)
        assert (shown == chats) == (i % 2 == 1), "switch %d went elsewhere" % (i + 1)
    print("%d tab switches passed" % PRESSES)
finally:
    renderer.kill()
    proxy.kill()
