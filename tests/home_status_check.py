"""Chats after a saved sign-in, with the thread statuses a real T3 sends.

The loopback fixture (home_status_fixture.py) lists idle chats, idle chats
holding background work, every run status, an approval and a question. Two
paths, each in a fresh scratch folder under $TMPDIR:

  * Remember with a local code: pair, confirm the code, then a fresh process
    unlocks with it.
  * Stay signed in: pair, confirm the warning, then a fresh process resumes
    without a code.

Each time the confirmation and the reopen must show the real HomeScreen (a
new frame, not the frame before it, and not a flat placeholder), the renderer
must stay up while the selection walks every chat, and nothing may reach an
"Unavailable: ..." module the bundle left out. Runs this build folder's
renderer (T3_RN_TEST, RN_SETTLE_TEST or RN_NATIVE_TEST, else build/rn-test).
Synthetic data only; screenshots go to $TMPDIR/t3-home-status-*."""

import os
import re
import socket
import struct
import subprocess
import sys
import tempfile
import time
from pathlib import Path

sys.path.insert(0, str(Path(os.environ["FRUITBASKET"]) / "sdk/layout"))
from phonekit.portrait import decode_frame as portrait

sys.path.insert(0, str(Path(__file__).resolve().parent))
from home_status_fixture import THREADS

KEYS = ["open", "up", "down", "left", "right", ""]
OPEN, UP, DOWN, LEFT, RIGHT = range(5)
PAIR_A = [DOWN] + [RIGHT, RIGHT] * 12 + [RIGHT]  # pairing code AAAAAAAAAAAA  # Down: past Type with PS5 keyboard to the first group
LOCAL_G = [DOWN] + [DOWN, RIGHT, RIGHT] * 12 + [RIGHT]  # local code GGGGGGGGGGGG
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
STATUS_MODULES = [
    "@t3tools/shared/orchestrationV2PendingBackgroundWork",
    "packages/shared/src/t3McpToolPresentation.ts",
    "packages/client-runtime/src/state/threadStatus.ts",
]
STATUS_FILES = [
    "packages/shared/src/orchestrationV2PendingBackgroundWork.ts",
    "packages/client-runtime/src/state/models.ts",
    "packages/client-runtime/src/state/threadStatus.ts",
]
frame_bytes = 512 * 1024 if native else 384 * 640
work = Path(tempfile.mkdtemp(prefix="t3-home-status-"))
children = []


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


os.environ["T3_TEST_PORT"] = str(free_port())
os.environ["T3_TEST_REVOKED"] = str(work / "never-revoked")
os.environ.setdefault("T3_TEST_UPLOADS", str(work))
# Loading frames are followed at once, as the client does (Chats loads in the frame after Loading)
os.environ["T3_FOLLOW_SOON"] = "1"


class Crash(AssertionError):
    pass


class App:
    def __init__(self, storage, name):
        self.log = work / (name + ".stderr")
        self.name = name
        self.err = open(self.log, "wb")
        self.proc = subprocess.Popen(
            [binary],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=self.err,
            cwd=storage,
        )
        children.append(self.proc)

    def errors(self):
        if not self.err.closed:
            self.err.flush()
        return self.log.read_text(errors="replace")

    def key(self, action, label=None):
        try:
            self.proc.stdin.write(struct.pack("16s768s", KEYS[action].encode(), b""))
            self.proc.stdin.flush()
            raw = self.proc.stdout.read(frame_bytes)
        except BrokenPipeError:
            raw = b""
        if len(raw) != frame_bytes:
            self.proc.wait(5)
            raise Crash(
                "%s: renderer stopped at %s:\n%s"
                % (self.name, label or KEYS[action], self.errors().strip())
            )
        if label:
            portrait(raw).save(work / ("%s-%s.png" % (self.name, label)))
        return raw

    def keys(self, actions, label=None):
        for action in actions[:-1]:
            self.key(action)
        return self.key(actions[-1], label)

    def close(self):
        self.proc.terminate()
        self.proc.wait()
        children.remove(self.proc)
        self.err.close()
        assert "Unavailable:" not in self.errors(), self.errors()


def fixture(dpop):
    os.environ["T3_TEST_DPOP"] = "1" if dpop else "0"
    proxy = subprocess.Popen([sys.executable, str(here / "home_status_fixture.py")])
    children.append(proxy)
    time.sleep(0.3)
    assert proxy.poll() is None
    return proxy


def colors(raw):
    return len(portrait(raw).convert("RGB").getcolors(1 << 20) or [])


def home_screen(app, frame, before, what):
    """frame is a live HomeScreen: new, not flat, and it follows the selection
    through every chat."""
    assert frame not in before, what + ": the confirmation left the previous frame"
    assert colors(frame) > 8, what + ": a flat placeholder instead of Chats"
    seen = {frame}
    for i in range(len(THREADS) - 1):
        seen.add(app.key(DOWN, "%s-row%02d" % (what, i + 1)))
    # Five chats show at a time; a moving selection gives a new frame for
    # (nearly) every row. A frozen screen gives one.
    assert len(seen) > len(THREADS) // 2, what + ": the list did not follow the selection"
    for _ in range(len(THREADS) - 1):
        app.key(UP)


def check_bundle(bundle):
    """The renderer's own bundle: the status code is upstream's, and no module
    is both bundled and left out as a placeholder under another name."""
    text = bundle.read_text(errors="replace")
    left_out = set(re.findall(r"^// unavailable:(.+)$", text, re.M))
    # Real modules are commented with their path from the codegen folder,
    # e.g. "// ../src/t3code/packages/...": keep the part from the T3 root.
    real = {
        m.group(1)
        for line in re.findall(r"^// (?!unavailable:)(.+)$", text, re.M)
        if "node_modules" not in line
        and (m := re.search(r"(?:^|/)((?:packages|apps)/.+)$", line))
    }
    for module in STATUS_MODULES:
        assert module not in left_out, "%s is a placeholder in %s" % (module, bundle)
    for name in STATUS_FILES:
        assert name in real, "%s is missing from %s" % (name, bundle)
    twice = sorted(left_out & real)
    assert not twice, "bundled but also a placeholder: %s" % ", ".join(twice)


def storage(name):
    folder = work / name
    (folder / "build").mkdir(parents=True)
    return folder


try:
    print("Chats with %d thread statuses" % len(THREADS))

    proxy = fixture(dpop=False)
    folder = storage("remember")
    app = App(folder, "remember")
    fresh = app.key(OPEN, "pair")
    prompt = app.keys(PAIR_A, "prompt")
    app.key(DOWN)
    code = app.key(RIGHT, "local-code")
    app.keys(LOCAL_G)
    confirm = app.keys(LOCAL_G[:-1], "confirm-code")
    home = app.key(LOCAL_G[-1], "home")
    home_screen(app, home, (fresh, prompt, code, confirm), "remember")
    assert (folder / "build/test-session.bin").exists()
    app.close()
    app = App(folder, "remember-reopen")
    unlock = app.key(OPEN, "unlock")
    confirm = app.keys(LOCAL_G[:-1])
    reopened = app.key(LOCAL_G[-1], "reopened")
    assert reopened == home, "remember: reopening did not draw the same Chats"
    home_screen(app, reopened, (unlock, confirm), "remember-reopen")
    app.close()
    proxy.terminate()
    proxy.wait()
    children.remove(proxy)
    print("Remembered sign-in: Chats render after the code and after a restart")

    proxy = fixture(dpop=True)
    folder = storage("stay")
    app = App(folder, "stay")
    app.key(OPEN)
    offer = app.keys(PAIR_A, "offer")
    app.keys([DOWN, DOWN])
    warning = app.key(RIGHT, "warning")
    picked = app.key(DOWN, "warning-picked")
    home = app.key(RIGHT, "home")
    home_screen(app, home, (offer, warning, picked), "stay")
    assert (folder / "build/test-signin.bin").exists()
    app.close()
    app = App(folder, "stay-reopen")
    resumed = app.key(OPEN, "resumed")
    assert resumed == home, "stay: reopening did not draw the same Chats"
    home_screen(app, resumed, (), "stay-reopen")
    app.close()
    print("Stay signed in: Chats render after the last confirmation and on reopen")
    bundle = Path(binary).parent / "app.js"
    if bundle.exists():
        check_bundle(bundle)
        print("Thread status code in", bundle, "is upstream's, with no placeholders")
finally:
    for child in children:
        child.kill()
        child.wait()
    print("Screenshots in", work)
