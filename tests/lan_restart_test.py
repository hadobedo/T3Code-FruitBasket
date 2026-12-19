"""Stay signed in, end to end across real restarts of the desktop app.

Each step is a new build/rn-test process. The app runs in its own scratch
folder under $TMPDIR, so its saved sign-in (build/test-signin.bin, relative to
the working folder) is fake and isolated. lan_restart_fixture.ts (bun) is the
loopback T3: DPoP pairing and renewal through upstream verifyDpopProof, the
shell read and a real WebSocket answering server.getConfig and the Pulls list
(empty). Synthetic codes and keys only, 127.0.0.1 only.

Once Chats shows, the app reads the list Pulls opens on by itself (one
ticket, one pullRequests.list, off the renderer). Each step waits for that
read on idle frames, with Chats unchanged, and counts it exactly. Chats
also refreshes itself on those idle frames (the same shell read, at most every
2.5 s): those reads are kept apart from the log and must use the current
session, so every other request is still counted exactly.

  1. pair, choose Stay signed in: the file is written, 0600, no pairing code;
     Pulls' one read behind Chats
  2. new process: no prompt, renews, reads chats and Pulls' one read, then
     Providers over a WebSocket
  3. new process while T3 is offline: Connection lost, file kept; Right
     reconnects once T3 is back (and Pulls is read once again)
  4. revoked in T3: the next start deletes the file and asks to pair
  5. new process after that: plain pairing screen

Run from the port root after building rn-test and ./setup.sh (for the pinned
upstream checkout the fixture stages):
  python3 -B tests/lan_restart_test.py [path/to/rn-test]
LAN_RESTART_FRAME_BYTES overrides the frame size (default 384 x 640).
"""

import json
import os
import signal
import stat
import struct
import subprocess
import sys
import tempfile
import time
from pathlib import Path

here = Path(__file__).resolve().parent
app_binary = Path(sys.argv[1] if len(sys.argv) > 1 else here.parent / "build/rn-test").resolve()
frame_bytes = int(os.environ.get("LAN_RESTART_FRAME_BYTES", 384 * 640))
scratch_root = os.environ.get("TMPDIR") or str(Path.home() / ".cache/tmp")
assert not scratch_root.startswith("/tmp"), "set TMPDIR to an on-disk folder"
work = Path(tempfile.mkdtemp(prefix="lan-restart-test-", dir=scratch_root))
storage = work / "app"  # the app's fake storage; it writes build/ under here
(storage / "build").mkdir(parents=True)
kept = storage / "build/test-signin.bin"
vault = storage / "build/test-session.bin"

try:
    sys.path.insert(0, str(Path(os.environ["FRUITBASKET"]) / "sdk/layout"))
    from phonekit.portrait import decode_frame as portrait
except Exception:  # pictures are a debugging aid only
    portrait = None

KEYS = ["open", "up", "down", "left", "right", "pageUp", "cross", ""]
OPEN, UP, DOWN, LEFT, RIGHT, L1, CROSS, IDLE = range(8)
PAIR = [DOWN] + [RIGHT, RIGHT] * 12 + [RIGHT]  # 12 x A, the fixture's synthetic code  # Down: past Type with PS5 keyboard to the first group
# The menus as reader.jsx draws them (rememberMenu, stayMenu, settings()):
STAY = [DOWN, DOWN, RIGHT]  # Keep sign-in?: Not now, Lock..., Stay signed in
CONFIRM_STAY = [DOWN, RIGHT]  # Stay signed in?: Cancel, Stay signed in
SETTINGS = [DOWN] * 40 + [RIGHT] * 3 + [CROSS]  # Down to the bar (Chats; Down stays), Right x 3 to Settings, Cross opens
PROVIDERS = [DOWN] * 4 + [RIGHT]  # Settings row 4, read over the WebSocket

children = []
signal.signal(signal.SIGALRM, lambda *_: (_ for _ in ()).throw(TimeoutError("lan_restart_test timed out")))
signal.alarm(300)


class Fixture:
    def __init__(self):
        self.proc = subprocess.Popen(
            ["bun", str(here / "lan_restart_fixture.ts")],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, cwd=here,
        )
        children.append(self.proc)
        line = self.proc.stdout.readline()
        assert line, "the fixture did not start (bun, ./setup.sh, RNPS5/T3_SOURCE)"
        info = json.loads(line)
        self.port, self.code = info["port"], info["code"]
        self.seen = []  # log lines read but not yet handed out by state()
        self.idle = False  # Chats sits on idle frames: its own refresh may read
        self.live = []  # those refreshes' sessions, since the app started
        print(f"fixture on 127.0.0.1:{self.port} (T3 {info['revision'][:12]})")

    def send(self, cmd):
        """Any command; its log lines wait for the next state()."""
        self.proc.stdin.write(cmd + "\n")
        self.proc.stdin.flush()
        reply = json.loads(self.proc.stdout.readline())
        assert "error" not in reply, reply
        for line in reply["log"]:
            (self.live if self.idle and line.startswith("shell ") else self.seen).append(line)
        reply["log"] = []
        return reply

    def state(self):
        """The request log since the last state(), all of it."""
        reply = self.send("state")
        reply["log"], self.seen = self.seen, []
        assert not [l for l in reply["log"] if l.split()[0] in ("dpop-fail", "unhandled", "ws-unexpected")], reply
        return reply

    def app(self):
        """A new process of the app. Chats' refreshes of the last one are done."""
        self.send("state")
        self.idle, self.live = False, []
        return App(self.port)

    def refreshed(self, sid):
        """Chats refreshed itself while it sat idle, with this session."""
        assert self.live, "Chats did not refresh itself on idle frames"
        assert set(self.live) == {f"shell {sid}"}, self.live

    def behind(self, app, home, label):
        """Idle frames, each still home, until Pulls' read behind Chats has
        reached T3 (its list answered), then two more for it to land. From
        the first idle frame on, Chats' own refresh reads are self.live."""
        self.send("state")
        self.idle = True
        for _ in range(100):
            assert app.key(IDLE) == home, label + ": the read behind Chats changed Chats"
            self.send("state")
            if any(l.startswith("ws pullRequests.list ") for l in self.seen):
                break
            time.sleep(0.1)
        else:
            raise AssertionError(label + ": Pulls was not read behind Chats")
        time.sleep(0.3)
        assert app.key(IDLE) == home and app.key(IDLE, label) == home, label + ": Pulls' empty list changed Chats"


class App:
    """One real process of the app, with the fake storage as its folder."""

    def __init__(self, port):
        # (T3_FOLLOW_SOON: Loading frames are followed at once, as the client does: Chats loads in the frame after Loading)
        env = dict(os.environ, T3_TEST_PORT=str(port), T3_TEST_UPLOADS=str(work / "uploads"), T3_FOLLOW_SOON="1")
        env.pop("T3_TEST_REVOKED", None)
        self.proc = subprocess.Popen(
            [str(app_binary)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, cwd=storage, env=env,
        )
        children.append(self.proc)

    def key(self, action, label=None):
        self.proc.stdin.write(struct.pack("16s768s", KEYS[action].encode(), b""))
        self.proc.stdin.flush()
        raw = self.proc.stdout.read(frame_bytes)
        assert len(raw) == frame_bytes, "the app stopped (see its error above)"
        if label and portrait:
            portrait(raw).save(work / (label + ".png"))
        return raw

    def keys(self, actions, label=None):
        for action in actions[:-1]:
            self.key(action)
        return self.key(actions[-1], label)

    def close(self):
        self.proc.stdin.close()
        self.proc.wait(10)
        children.remove(self.proc)


def entries(state, kind):
    return [line.split()[1] for line in state["log"] if line.startswith(kind + " ")]


def check_file(port):
    st = kept.stat()
    assert stat.S_ISREG(st.st_mode) and stat.S_IMODE(st.st_mode) == 0o600, oct(st.st_mode)
    data = kept.read_bytes()
    assert data.startswith(b"T3K1") and f"127.0.0.1:{port}".encode() in data
    assert b"AAAAAAAAAAAA" not in data, "the pairing code must not be saved"
    assert not vault.exists(), "Stay signed in replaces any local-code vault"
    return data


ok = False
try:
    t3 = Fixture()

    app = t3.app()
    fresh = app.key(OPEN, "1-pair")
    prompt = app.keys(PAIR, "1-keep-prompt")
    assert prompt != fresh and not kept.exists(), "nothing is saved before the user opts in"
    state = t3.state()
    (sid,) = entries(state, "paired")
    assert entries(state, "shell") == [sid], state
    warning = app.keys(STAY, "1-stay-warning")
    assert warning not in (fresh, prompt) and not kept.exists()
    home = app.keys(CONFIRM_STAY, "1-home")
    first = check_file(t3.port)
    t3.behind(app, home, "1-pulls-behind")
    app.close()
    # Choosing Stay signed in needs no request: only Pulls' one read behind Chats.
    assert t3.state()["log"] == [f"ticket {sid}", f"ws pullRequests.list {sid}"]
    t3.refreshed(sid)
    print("1. Paired and chose Stay signed in: one 0600 file, bound to this address; Pulls read once behind Chats")

    app = t3.app()
    assert app.key(OPEN, "2-home") == home, "a new process should open straight to chats"
    t3.behind(app, home, "2-pulls-behind")
    state = t3.state()
    assert not entries(state, "paired"), "no second pairing"
    assert entries(state, "renewed") == [sid] and entries(state, "shell") == [sid], state
    assert state["log"][-2:] == [f"ticket {sid}", f"ws pullRequests.list {sid}"], state
    assert len(state["log"]) == 4, state
    t3.refreshed(sid)
    renewed = check_file(t3.port)
    assert renewed != first, "the renewed token should be saved"
    app.keys(SETTINGS, "2-settings")
    providers = app.keys(PROVIDERS, "2-providers")
    assert providers != home
    state = t3.state()
    assert state["log"] == [f"ticket {sid}", f"ws server.getConfig {sid}"], state
    app.close()
    print("2. New process: signed in without a code, renewed, read chats, Pulls once behind them,"
          " and Providers over a WebSocket")

    assert not t3.send("offline")["listening"]
    app = t3.app()
    offline = app.key(OPEN, "3-offline")
    assert offline not in (home, fresh), "T3 offline should show Connection lost, not pairing"
    assert check_file(t3.port) == renewed, "offline must keep the saved sign-in"
    assert t3.send("online")["listening"]
    assert app.key(RIGHT, "3-back") == home
    t3.behind(app, home, "3-pulls-behind")
    state = t3.state()
    assert entries(state, "renewed") == [sid] and entries(state, "shell") == [sid], state
    assert state["log"][-2:] == [f"ticket {sid}", f"ws pullRequests.list {sid}"] and len(state["log"]) == 4, state
    t3.refreshed(sid)
    check_file(t3.port)
    app.close()
    print("3. Offline start kept the sign-in; Right reconnected once T3 was back and read Pulls once behind Chats")

    t3.send("revoke")
    app = t3.app()
    refused = app.key(OPEN, "4-revoked")
    assert refused not in (home, fresh, offline)
    assert not kept.exists() and not vault.exists(), "a revoked session deletes the saved sign-in"
    state = t3.state()
    assert entries(state, "renew-refused") == [sid] and not entries(state, "shell"), state
    assert not entries(state, "ticket") and not entries(state, "ws"), state
    app.close()
    print("4. Revoked in T3: the next start deleted the saved sign-in and asked to pair")

    app = t3.app()
    assert app.key(OPEN, "5-fresh") == fresh
    assert not t3.state()["log"], "a plain start sends nothing"
    app.close()
    print("5. The start after that is the plain pairing screen")
    ok = True
finally:
    for child in children:  # stdin closing ends both the app and the fixture
        try:
            child.stdin.close()
            child.wait(5)
        except Exception:
            child.kill()
            child.wait()
    if ok:
        import shutil

        shutil.rmtree(work, ignore_errors=True)
        print("lan_restart_test: ok")
    else:
        print(f"lan_restart_test: failed, pictures and app storage kept in {work}", file=sys.stderr)
