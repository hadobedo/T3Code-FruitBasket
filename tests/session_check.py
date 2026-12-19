"""Remembered sign-in against the loopback fixture: fresh process, wrong local
code, offline start and recovery, revoked session, another T3 address and
sign out. Then stay signed in (T3_TEST_DPOP=1 fixture): opt-in with its
warning, no code after a restart, offline start, renewal, revocation and
sign out. make check-reader runs it on the renderer of its build folder
(T3_RN_TEST, RN_NATIVE_TEST or RN_SETTLE_TEST); by hand it runs build/rn-test.
The app runs in a scratch folder of its own under $TMPDIR (its fake saved
sign-ins land in that folder's build/, never ./build) against the loopback
fixture on a free port (or T3_TEST_PORT). Synthetic data only. Screenshots go
to $TMPDIR/t3-session-check-*."""

import os
import socket
import struct
import subprocess
import sys
import tempfile
import time
from pathlib import Path

sys.path.insert(0, str(Path(os.environ["FRUITBASKET"]) / "sdk/layout"))
from phonekit.portrait import decode_frame as portrait

KEYS = ["open", "up", "down", "left", "right", "", "pageUp", "cross"]
L1, CROSS = 6, 7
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
frame_bytes = 512 * 1024 if native else 384 * 640
work = Path(tempfile.mkdtemp(prefix="t3-session-check-"))
storage = work / "app"  # the app's working folder: it writes build/ here
(storage / "build").mkdir(parents=True)
saved = storage / "build/test-session.bin"
kept = storage / "build/test-signin.bin"


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


port = int(os.environ.setdefault("T3_TEST_PORT", str(free_port())))
revoked = work / "revoked"
os.environ["T3_TEST_REVOKED"] = str(revoked)
# Loading frames are followed at once, as the client does (Chats loads in the frame after Loading)
os.environ["T3_FOLLOW_SOON"] = "1"
os.environ.setdefault("T3_TEST_UPLOADS", str(work))
children = []


def start(args):
    child = subprocess.Popen(
        args, stdin=subprocess.PIPE, stdout=subprocess.PIPE, cwd=storage
    )
    children.append(child)
    return child


def stop(child):
    child.terminate()
    child.wait()
    children.remove(child)


class App:
    def __init__(self):
        self.proc = start([binary])

    def key(self, action, label=None):
        self.proc.stdin.write(struct.pack("16s768s", KEYS[action].encode(), b""))
        self.proc.stdin.flush()
        raw = self.proc.stdout.read(frame_bytes)
        assert len(raw) == frame_bytes
        if label:
            portrait(raw).save(work / (label + ".png"))
        return raw

    def keys(self, actions, label=None):
        for action in actions[:-1]:
            self.key(action)
        return self.key(actions[-1], label)

    def close(self):
        stop(self.proc)


def fixture(dpop=False):
    os.environ["T3_TEST_DPOP"] = "1" if dpop else "0"
    proxy = start([sys.executable, str(here / "direct_fixture.py")])
    time.sleep(0.3)
    assert proxy.poll() is None
    return proxy


def settings(app):
    # Down past the last chat (the fixture's ninth) to the bar (Chats; Down
    # stays there), Right x 3 to Settings, Cross opens it.
    return app.keys([DOWN] * 40 + [RIGHT] * 3 + [CROSS])


# The Chats filters (Up to New thread, Up to the filter button, Cross), then
# Up to the last one (menus wrap), All chats / refresh, and Right (Cross is
# Right in menus) refreshes.
REFRESH = [UP, UP, CROSS, UP]


try:
    saved.unlink(missing_ok=True)
    proxy = fixture()

    app = App()
    fresh = app.key(OPEN, "pair")
    prompt = app.keys(PAIR_A, "remember-prompt")
    assert prompt != fresh and not saved.exists()
    app.key(DOWN)
    assert app.key(RIGHT, "local-code") not in (fresh, prompt)
    for _ in range(2):
        home = app.keys(LOCAL_G)
    portrait(home).save(work / "home.png")
    data = saved.read_bytes()
    assert data.startswith(b"T3S1") and b"fixture" not in data
    app.close()
    print("Opt-in remember after pairing saved an encrypted, address-bound sign-in")

    app = App()
    unlock = app.key(OPEN, "unlock")
    assert unlock not in (fresh, home)
    wrong = app.keys(PAIR_A, "wrong-code")
    assert wrong not in (unlock, home) and saved.read_bytes() == data
    assert app.keys(LOCAL_G) == home
    app.close()
    print("Fresh process unlocks with the local code; a wrong code keeps the file")

    stop(proxy)
    app = App()
    assert app.key(OPEN) == unlock
    offline = app.keys(LOCAL_G, "offline")
    assert offline not in (unlock, home, fresh)
    assert saved.read_bytes() == data
    proxy = fixture()
    assert app.key(RIGHT) == home
    print("Offline start keeps the sign-in; Right reconnects without pairing")

    revoked.touch()
    app.keys(REFRESH)
    expired = app.key(RIGHT, "revoked")
    assert expired not in (fresh, home) and not saved.exists()
    revoked.unlink()
    app.close()
    app = App()
    assert app.key(OPEN) == fresh
    app.close()
    print("A revoked session clears the saved sign-in and asks to pair again")

    app = App()
    app.key(OPEN)
    app.keys(PAIR_A)
    app.keys([DOWN, RIGHT])
    app.keys(LOCAL_G)
    app.keys(LOCAL_G)
    app.close()
    address = b"127.0.0.1:%d" % port
    assert address in saved.read_bytes()
    moved = saved.read_bytes().replace(address, b"127.0.0.2:%d" % port, 1)
    assert moved != saved.read_bytes()
    saved.write_bytes(moved)
    app = App()
    other = app.key(OPEN, "other-address")
    assert other not in (fresh, unlock, home) and saved.exists()
    assert app.keys(PAIR_A) == prompt and not saved.exists()
    assert app.key(RIGHT) == home and not saved.exists()
    print("A sign-in saved for another address is never unlocked; pairing replaces it")

    settings(app)
    app.keys([UP, UP, RIGHT, DOWN, RIGHT])
    app.keys(LOCAL_G)
    app.keys(LOCAL_G)
    # Settings went through the last chat: Up x 8 back to the first.
    assert app.keys([UP] * 8) == home and saved.exists()
    settings(app)
    app.keys([UP, RIGHT, DOWN])
    assert app.key(RIGHT, "signed-out") == fresh and not saved.exists()
    app.close()
    app = App()
    assert app.key(OPEN) == fresh
    app.close()
    print("Sign out forgets this console; the next start asks to pair")

    # Stay signed in needs a session T3 renews for this device's key.
    stop(proxy)
    proxy = fixture(dpop=True)
    app = App()
    app.key(OPEN)
    offer = app.keys(PAIR_A, "stay-offer")
    assert offer != prompt  # a third option: Stay signed in on this PS5
    stay = app.keys([DOWN, DOWN])
    warning = app.key(RIGHT, "stay-warning")
    assert warning not in (offer, home) and not kept.exists()
    # Cancel is first and goes back to Not now, so Right Right never loops
    # through the warning. Left does the same.
    assert app.key(RIGHT) == offer and not kept.exists()
    assert app.keys([DOWN, DOWN, RIGHT]) == warning
    assert app.key(LEFT) == offer and not kept.exists()
    assert app.keys([DOWN, DOWN, RIGHT]) == warning
    assert app.key(DOWN, "stay-warning-picked") not in (warning, stay)
    dpop_home = app.key(RIGHT)
    assert kept.exists() and not saved.exists()
    assert kept.stat().st_mode & 0o777 == 0o600
    data = kept.read_bytes()
    assert data.startswith(b"T3K1") and b'"type":"DPoP"' in data
    assert b"Bearer" not in data
    app.close()
    print("Stay signed in is opt-in behind its warning; Cancel saves nothing")

    app = App()
    resumed = app.key(OPEN, "stay-resumed")
    assert resumed == dpop_home and resumed not in (fresh, unlock)
    assert b"fixture-dpop-1" in kept.read_bytes()  # renewed and kept
    app.close()
    print("A fresh process reconnects without a code and keeps the renewed sign-in")

    stop(proxy)
    app = App()
    offline = app.key(OPEN, "stay-offline")
    assert offline not in (fresh, unlock, dpop_home) and kept.exists()
    proxy = fixture(dpop=True)
    assert app.key(RIGHT) == dpop_home and kept.exists()
    print("Offline start keeps the kept sign-in; Right reconnects")

    revoked.touch()
    app.keys(REFRESH)
    expired = app.key(RIGHT, "stay-revoked")
    assert expired not in (fresh, dpop_home) and not kept.exists()
    revoked.unlink()
    app.close()
    app = App()
    assert app.key(OPEN) == fresh
    app.close()
    print("A revoked session deletes the kept sign-in")

    app = App()
    app.key(OPEN)
    app.keys(PAIR_A)
    app.keys([DOWN, DOWN, RIGHT, DOWN, RIGHT])
    assert kept.exists()
    settings(app)
    app.keys([UP, RIGHT, DOWN])
    assert app.key(RIGHT) == fresh and not kept.exists() and not saved.exists()
    app.close()
    app = App()
    assert app.key(OPEN) == fresh
    app.close()
    print("Sign out deletes the kept sign-in too")
finally:
    saved.unlink(missing_ok=True)
    kept.unlink(missing_ok=True)
    for child in list(children):
        stop(child)
