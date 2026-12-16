"""A store build's T3 address and the PS5 keyboard, through the real renderer
with synthetic input only (desktop: T3_TEST_SERVER_FILE stands in for
server.txt, 'draft' / 'cancel' / 'failed' for what the keyboard sends back).

- No file, or a bad one: the address screen, and nothing ever connects.
- Bad typed addresses are refused and nothing is written.
- A typed address (keyboard or controller) is saved and used at once, then
  the pairing code from the keyboard (spaces, dashes, lower case) pairs.
- Change address on a running app saves for the next start only.
- Cancel and a keyboard that won't open leave the controller path working."""

import os
import socket
import stat
import struct
import subprocess
import sys
import tempfile
import time
from pathlib import Path

here = Path(__file__).resolve().parent
binary = str(Path(os.environ.get("T3_RN_TEST") or here.parent / "build/rn-test").resolve())
frame_bytes = 512 * 1024 if os.environ.get("RN_NATIVE_TEST") else 384 * 640
KEYS = ["open", "up", "down", "left", "right", ""]
OPEN, UP, DOWN, LEFT, RIGHT, TICK = 0, 1, 2, 3, 4, 5
CIRCLE, CROSS, DRAFT, CANCEL, FAILED = "circle", "cross", "draft", "cancel", "failed"


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class App:
    def __init__(self, work, server_file, port):
        env = dict(os.environ, T3_TEST_PORT=str(port))
        env.pop("T3_TEST_SERVER_FILE", None)
        if server_file is not None:
            env["T3_TEST_SERVER_FILE"] = str(server_file)
        self.process = subprocess.Popen([binary], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                        cwd=work, env=env)

    def key(self, k, text=""):
        name = k if isinstance(k, str) else KEYS[k]
        self.process.stdin.write(struct.pack("16s768s", name.encode(), text.encode()))
        self.process.stdin.flush()
        raw = self.process.stdout.read(frame_bytes)
        assert len(raw) == frame_bytes, "the renderer stopped"
        return raw

    def keys(self, ks):
        for k in ks:
            raw = self.key(k)
        return raw

    def close(self):
        if self.process.poll() is None:
            self.process.terminate()
        self.process.wait()


def controller_address(text):
    """Keys for the address screen's groups: rows are the keyboard (0), 12345,
    67890 and .: (1-3), then Save (4). Starts on the keyboard."""
    groups = ["12345", "67890", ".:"]
    keys, at = [], 0
    for c in text:
        g = next(i for i, s in enumerate(groups) if c in s)
        keys += [DOWN if g + 1 > at else UP] * abs(g + 1 - at) + [RIGHT]
        keys += [DOWN] * groups[g].index(c) + [RIGHT]
        at = g + 1
    return keys + [DOWN] * (4 - at) + [RIGHT]


if __name__ == "__main__":
    root = tempfile.TemporaryDirectory(prefix="t3-server-setup-")
    base = Path(root.name)
    uploads = tempfile.TemporaryDirectory(dir=root.name)
    os.environ["T3_TEST_UPLOADS"] = uploads.name
    # A listener on the port the bad input names: it must never see a connection.
    trap = socket.socket()
    trap.bind(("127.0.0.1", 0))
    trap.listen(8)
    trap.setblocking(False)
    trap_port = trap.getsockname()[1]
    settled = base / "settled"
    fixture_port = free_port()
    good = "127.0.0.1:%d" % fixture_port
    runs, fixture = 0, None
    apps = []

    def start(server_file, port=trap_port):
        global runs
        runs += 1
        work = base / ("run%d" % runs)
        (work / "build").mkdir(parents=True)
        app = App(work, server_file, port)
        apps.append(app)
        return app

    def untouched():
        try:
            trap.accept()
            raise AssertionError("something connected to the trap")
        except BlockingIOError:
            pass

    try:
        fixture = subprocess.Popen([sys.executable, here / "direct_fixture.py"], cwd=here,
                                   env=dict(os.environ, T3_TEST_PORT=str(fixture_port), T3_TEST_SETTLED=str(settled)))
        time.sleep(0.3)
        assert fixture.poll() is None

        # The developer path (no server file): the pairing code, no Change address.
        normal = start(None, fixture_port)
        baked = normal.key(OPEN)
        normal.close()

        # No file: the address screen. Keys move around it, Cancel changes
        # nothing, bad typed addresses are refused, nothing is written.
        missing = base / "missing.txt"
        app = start(missing)
        empty = app.key(OPEN)
        assert empty != baked
        assert app.key(CANCEL) == empty and app.key(TICK) == empty
        for text in ["", "hello", "localhost:%d" % trap_port, "http://127.0.0.1:%d/" % trap_port,
                     "127.0.0.1", "127.0.0.1:0", "127.0.0.1:%d/" % trap_port, "0.0.0.0:%d" % trap_port,
                     "127.0.0.1:%d 127.0.0.1:%d" % (trap_port, trap_port), "x" * 700]:
            refused = app.key(DRAFT, text)
            assert refused != empty and not missing.exists(), text
            assert app.key(TICK) == refused
        # Save with nothing typed, from the controller: refused too.
        app.keys([UP, RIGHT])
        assert not missing.exists()
        # A keyboard that won't open: the groups are selected instead.
        app.key(UP)
        assert app.key(FAILED) != empty
        untouched()
        app.close()

        # A bad file: its own message, still nothing connects.
        bad = base / "bad.txt"
        bad.write_text("my-pc:%d\n" % trap_port)
        app = start(bad)
        invalid = app.key(OPEN)
        assert invalid not in (empty, baked)
        for k in [RIGHT, CROSS, DOWN, RIGHT, RIGHT, LEFT, CIRCLE, LEFT, TICK]:
            app.key(k)
        assert bad.read_text() == "my-pc:%d\n" % trap_port
        untouched()
        app.close()

        # Typed with the keyboard: saved (0600, normalized) and used at once.
        # Then the pairing code from the keyboard: lower case, dashes, spaces.
        app = start(bad)
        app.key(OPEN)
        pairing = app.key(DRAFT, "  %s\n" % good)
        assert pairing not in (invalid, empty, baked)
        assert bad.read_text() == good + "\n"
        assert stat.S_IMODE(bad.stat().st_mode) == 0o600
        assert app.key(CANCEL) == pairing
        wrong = app.key(DRAFT, "abcd-1234-efgh")   # 0 and 1 are never in a code
        assert wrong != pairing
        assert app.key(DRAFT, "AAAAAAAAAAA") == wrong   # 11
        prompt = app.key(DRAFT, "aaaa-aaaa aaaa")
        assert prompt not in (pairing, wrong)
        chats = app.key(RIGHT)   # Not now to Keep sign-in
        assert chats != prompt and app.key(DOWN) != chats
        # Settle the first row remotely. The selected second thread moves to
        # the top and stays selected when the first thread becomes active again.
        settled.touch()
        for _ in range(4):
            app.key(TICK)
            time.sleep(.05)
        settled.unlink()
        time.sleep(2.55)
        changed = app.key(TICK)
        assert changed != chats and app.key(UP) != changed
        app.key(DOWN)
        time.sleep(2.55)
        restored = app.key(TICK)
        assert restored != changed and app.key(UP) == chats, "live Chats lost the highlighted thread"
        untouched()
        app.close()

        # The same start from a good file: the pairing screen matches.
        app = start(bad)
        assert app.key(OPEN) == pairing
        # Change address: saved for the next start, this run keeps its own.
        on_change = app.key(UP)   # Up from the keyboard: Change address, the last row
        change = app.key(RIGHT)
        assert change not in (pairing, empty, on_change)
        assert app.key(LEFT) == on_change   # back, nothing typed
        assert app.key(RIGHT) == change
        assert app.key(DRAFT, "nope") != change and bad.read_text() == good + "\n"
        saved = app.key(DRAFT, "127.0.0.1:%d" % trap_port)
        assert saved != change and bad.read_text() == "127.0.0.1:%d\n" % trap_port
        assert app.keys([RIGHT, LEFT, DRAFT, TICK]) == saved
        untouched()
        app.close()

        # The controller alone: type it with the groups and Save.
        missing.unlink(missing_ok=True)
        app = start(missing)
        assert app.key(OPEN) == empty
        assert app.keys(controller_address(good)) == pairing
        assert missing.read_text() == good + "\n"
        # The controller's code still pairs: Down past the keyboard, A x 12.
        app.keys([DOWN] + [RIGHT, RIGHT] * 12)
        assert app.key(RIGHT) == prompt
        untouched()
        app.close()

        # A keyboard that won't open on pairing: the letters are selected.
        app = start(missing)
        app.key(OPEN)
        fallback = app.key(FAILED)
        assert fallback != pairing
        assert app.key(UP) != fallback
        untouched()
        app.close()
        print("T3 address and pairing code: PS5 keyboard first, controller still works, "
              "bad input refused, nothing connects until an address is set")
    finally:
        for app in apps:
            app.close()
        if fixture:
            fixture.terminate()
            fixture.wait()
        trap.close()
        uploads.cleanup()
        root.cleanup()
