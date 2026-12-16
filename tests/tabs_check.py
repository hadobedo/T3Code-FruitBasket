"""Pulls opens as Pulls even when its list fails, and Back still works.

Runs this build folder's renderer (T3_RN_TEST, RN_SETTLE_TEST or
RN_NATIVE_TEST, else build/rn-test) against tabs_fixture.py: the read Pulls
starts by itself behind Chats drops (Chats stays as it was, its frames quick,
and that read is not tried again there), then Pulls itself sees a dropped
connection, T3's failure for a host it can't read, an empty list with no
repositories, then one pull request, and a failed pull request detail.

Each time R1 from the list or Cross on the bar's Pulls must show the Pulls
header and bar (the same as a working Pulls), Cross must read the list again,
Circle must go back without a request, Left/Right switch tabs as on any list
(stopping at Chats; past Usage only Settings, no wrap), and every press must read the list at
most once. Issues shares the bar's slot with Pulls: the header picker swaps
them and the slot keeps the one picked.

Every list answer is held back (T3_TABS_DELAY): a press that reads a list
must come back at once with the tab's header, bar and Loading (Refreshing over
a list it keeps) and no request, then do the one read, in the idle frame after
it or off the renderer with idle frames staying quick, and end on the answer.
A pull request detail is read once per Cross, the same way. The header picker
opens on the current list.

Chats refreshes itself while it shows (direct.js's pollChats): idle frames on
Chats read the chat list off the renderer, at most once every 2.5 s, and
Chats looks the same while they run. Those reads are counted apart from the
Pulls reads above: none while another tab shows, and a refresh from Chats'
filters is one read. Synthetic data only; screenshots go to
$TMPDIR/t3-tabs-*."""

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

KEYS = ["open", "up", "down", "left", "right", "", "pageUp", "pageDown", "cross", "circle"]
OPEN, UP, DOWN, LEFT, RIGHT, IDLE, L1, R1, CROSS, CIRCLE = range(10)
ROWS = 9  # direct_fixture.py's chats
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
work = Path(tempfile.mkdtemp(prefix="t3-tabs-"))
log = work / "requests.log"
log.touch()
children = []


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


os.environ["T3_TEST_PORT"] = str(free_port())
os.environ["T3_TEST_REVOKED"] = str(work / "never-revoked")
os.environ["T3_TEST_DPOP"] = "0"
os.environ["T3_TABS_LOG"] = str(log)
DELAY = 0.8
os.environ["T3_TABS_DELAY"] = str(DELAY)
os.environ.setdefault("T3_TEST_UPLOADS", str(work))


def requests():
    """Pulls' list and detail reads, in order."""
    return [r for r in log.read_text().split("\n")[:-1] if r != "issues" and not r.startswith("shell")]


def shells():
    """When each chat list read came in (time.monotonic, shared with the fixture)."""
    return [float(r.split()[1]) for r in log.read_text().split("\n")[:-1] if r.startswith("shell ")]


def issue_reads():
    return log.read_text().split("\n").count("issues")


class App:
    def __init__(self, storage):
        self.err = open(work / "renderer.stderr", "wb")
        self.proc = subprocess.Popen(
            [binary], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            stderr=self.err, cwd=storage,
        )
        children.append(self.proc)
        self.n = 0

    def key(self, action, label=None):
        start = time.monotonic()
        self.proc.stdin.write(struct.pack("16s768s", KEYS[action].encode(), b""))
        self.proc.stdin.flush()
        raw = self.proc.stdout.read(frame_bytes)
        # The renderer's time only: decoding a native frame here takes longer.
        self.took = time.monotonic() - start
        assert len(raw) == frame_bytes, "renderer stopped at " + (label or KEYS[action])
        self.n += 1
        image = portrait(raw).convert("RGB")
        if label:
            image.save(work / ("%02d-%s.png" % (self.n, label)))
        return image

    def timed(self, action, label=None):
        image = self.key(action, label)
        return image, self.took

    def settle(self, loading, before, label):
        """Idle frames until the one read lands: each frame quick (the read
        runs off the renderer) and still Loading until the answer shows (the hints may
        come a frame after Loading). An
        older renderer that reads inside the idle frame also passes, as long
        as that frame does the read."""
        deadline = time.monotonic() + 10 * DELAY
        while True:
            shown, took = self.timed(IDLE)
            # The list area: the hints row under it can show a frame later.
            if band(shown, 0.075, 0.8) != band(loading, 0.075, 0.8):
                break
            assert took < DELAY / 2, "%s: an idle frame waited %.2f s on Loading" % (label, took)
            assert time.monotonic() < deadline, "%s: the read never finished" % label
            time.sleep(0.05)
        shown.save(work / ("%02d-%s.png" % (self.n, label)))
        assert len(requests()) == before + 1, requests()
        return shown

    def detail(self, label):
        """Cross on a pull request: its one detail read, off the renderer
        (idle frames quick) or in the press itself; the frame once it lands."""
        before = len(requests())
        shown = self.key(CROSS)
        deadline = time.monotonic() + 10 * DELAY
        while len(requests()) == before:
            assert self.took < DELAY / 2, "%s: a frame waited %.2f s on the detail" % (label, self.took)
            assert time.monotonic() < deadline, "%s: the detail was never read" % label
            time.sleep(0.05)
            shown = self.key(IDLE)
        # The answer reaches the screen within a few quick frames.
        for _ in range(5):
            time.sleep(0.05)
            again = self.key(IDLE)
            if again.tobytes() == shown.tobytes():
                break
            shown = again
        shown.save(work / ("%02d-%s.png" % (self.n, label)))
        assert len(requests()) == before + 1, requests()
        return shown

    def opens(self, action, label, kept=None):
        """A press that reads a list: Loading at once with no request, then
        one slow read that ends on the tab's list or its reason. kept: a list
        already shown, which a reload keeps on screen (Refreshing) instead of
        Loading."""
        before = len(requests())
        loading, quick = self.timed(action, label + "-loading")
        assert quick < DELAY / 2, "%s took %.2f s before Loading" % (label, quick)
        assert len(requests()) == before, "%s read before Loading: %s" % (label, requests())
        if kept is not None:
            assert header(loading) == header(kept) and bar(loading) == bar(kept), label + ": the reload left the list"
            assert band(loading, 0.075, 0.8) != band(kept, 0.075, 0.8), label + ": no Refreshing on the kept list"
        else:
            assert loading.tobytes() == app.loading_frame or app.loading_frame is None or \
                header(loading) != app.loading_header, label + ": Loading looks different"
            app.loading_frame, app.loading_header = loading.tobytes(), header(loading)
        shown = self.settle(loading, before, label)
        assert header(shown) == header(loading), label + ": the header changed after Loading"
        assert bar(shown) == bar(loading), label + ": the bar changed after Loading"
        assert shown.tobytes() != loading.tobytes(), label + ": the read changed nothing"
        # Done: the next idle frame reads nothing and changes nothing.
        again, idle = self.timed(IDLE)
        assert idle < DELAY / 2 and len(requests()) == before + 1, requests()
        assert again.tobytes() == shown.tobytes(), label + ": an idle frame changed the list"
        return shown


def band(image, top, bottom):
    """Rows top..bottom (fractions of the height), full width."""
    w, h = image.size
    return image.crop((0, int(h * top), w, int(h * bottom))).tobytes()


# The header title (left part, without the row counter) and the tab bar.
def header(image):
    w, h = image.size
    return image.crop((0, 0, int(w * 0.7), int(h * 0.075))).tobytes()


# The start of the title ("T3 Code Issues /"): a row counter can shorten the rest.
def title_start(image):
    w, h = image.size
    return image.crop((0, 0, int(w * 0.45), int(h * 0.075))).tobytes()


def bar(image):
    return band(image, 0.91, 0.98)


try:
    proxy = subprocess.Popen([sys.executable, str(here / "tabs_fixture.py")])
    children.append(proxy)
    time.sleep(0.3)
    assert proxy.poll() is None
    (work / "app/build").mkdir(parents=True)
    app = App(work / "app")
    app.key(OPEN)
    app.key(DOWN)  # Down: past Type with PS5 keyboard to the first group
    for _ in range(12):
        app.key(RIGHT)
        app.key(RIGHT)
    app.key(RIGHT)
    chats = app.key(RIGHT, "chats")  # Keep sign-in? Not now
    assert requests() in ([], ["list 1"]), requests()
    assert len(shells()) == 1, "sign-in read the chat list %d times" % len(shells())

    # 0. Once Chats shows, Pulls' open list starts reading by itself, off the
    # renderer (ahead.js): idle frames stay quick and show Chats as it was
    # while T3 holds the list back. This read's connection drops: nothing
    # shows, and it is never retried behind Chats. Chats' own refresh reads
    # the chat list on those idle frames too, just as quietly.
    deadline = time.monotonic() + 10 * DELAY
    while "list 1" not in requests():
        assert time.monotonic() < deadline, "Pulls did not start reading behind Chats"
        frame, took = app.timed(IDLE)
        assert took < DELAY / 2, "an idle frame waited %.2f s on the read behind Chats" % took
        assert frame.tobytes() == chats.tobytes(), "the read behind Chats changed Chats"
        time.sleep(0.05)
    time.sleep(DELAY / 2)  # the drop reaches the app
    for _ in range(3):
        frame, took = app.timed(IDLE)
        assert took < DELAY / 2 and frame.tobytes() == chats.tobytes(), "the dropped read changed Chats"
    assert requests() == ["list 1"], requests()
    live = shells()[1:]
    assert live, "Chats did not refresh itself on idle frames"
    # The fixture answers one request at a time, so a chat list read that
    # came in behind a held-back Pulls list is logged up to DELAY late.
    gaps = [b - a for a, b in zip(live, live[1:])]
    assert all(g > 2.5 - DELAY - 0.3 for g in gaps), "Chats refreshed faster than every 2.5 s: %s" % gaps

    app.loading_frame = app.loading_header = None
    # Chats is the first tab: L1 and Left stay put, with no request.
    assert app.key(L1).tobytes() == chats.tobytes() and app.key(LEFT).tobytes() == chats.tobytes()
    assert requests() == ["list 1"], requests()

    # 1. R1 from the list (the read behind Chats failed, so Pulls reads in
    # front), the connection drops: still Pulls, with the reason.
    lost = app.opens(R1, "pulls-lost")
    assert requests()[1:] == ["list 2"], requests()
    assert header(lost) != header(chats), "R1 kept the Chats header"
    assert bar(lost) != bar(chats), "R1 left Chats selected in the bar"

    # 2. Cross retries the same list: T3 can't read the host.
    unreadable = app.opens(CROSS, "pulls-unreadable")
    assert requests()[2:] == ["list 3"], requests()
    assert header(unreadable) == header(lost) and bar(unreadable) == bar(lost)
    assert unreadable.tobytes() != lost.tobytes(), "the retry showed the same notice"

    # 3. Circle goes back to Chats as it was, with no request.
    back = app.key(CIRCLE, "back")
    assert back.tobytes() == chats.tobytes(), "Circle did not return to Chats"
    assert len(requests()) == 3, requests()

    # 4. Right (like R1) again: no repositories. A failed Pulls is read again,
    # never reused. Left from it is Chats, with no request.
    empty = app.opens(RIGHT, "pulls-empty")
    assert requests()[3:] == ["list 4"], requests()
    assert header(empty) == header(lost) and bar(empty) == bar(lost)
    assert empty.tobytes() not in (lost.tobytes(), unreadable.tobytes())
    assert app.key(LEFT).tobytes() == chats.tobytes()
    assert len(requests()) == 4, requests()

    # 5. Through the bar: Down past the last chat reaches it (on Chats); Down
    # stays, Up goes back to that row. Right to Pulls, Cross opens it: the
    # Pulls it remembers, with no request. Down on the empty list is the bar
    # on Pulls, and Cross on the active tab reads it again, once.
    for _ in range(ROWS - 1):
        app.key(DOWN)
    last = app.key(IDLE, "chats-last")
    bar_chats = app.key(DOWN, "bar-chats")
    assert bar_chats.tobytes() != last.tobytes()
    assert app.key(DOWN).tobytes() == bar_chats.tobytes(), "Down left the bar"
    assert app.key(UP).tobytes() == last.tobytes(), "Up did not return to the last chat"
    assert app.key(DOWN).tobytes() == bar_chats.tobytes()
    app.key(RIGHT, "bar-pulls")
    assert app.key(CROSS).tobytes() == empty.tobytes()
    assert len(requests()) == 4, requests()
    app.key(DOWN, "bar-active")
    pulls = app.opens(CROSS, "pulls")
    assert requests()[4:] == ["list 5"], requests()
    assert header(pulls) == header(lost) and bar(pulls) == bar(lost)

    # 6. A working Pulls is kept: Chats (on the row it was left on) and back
    # again reads nothing. From here to 11 Chats only shows between presses,
    # never for an idle frame, and no other tab refreshes it: no chat list
    # read at all.
    chat_reads = len(shells())
    assert app.key(L1).tobytes() == last.tobytes()
    assert app.key(R1).tobytes() == pulls.tobytes()
    assert len(requests()) == 5, requests()

    # 7. The pull request fails to open (Cross, once): Left returns to Pulls
    # (not Chats) with no request; Right on the error reloads the list (a
    # read, never a write).
    failed = app.detail("detail-failed")
    assert requests()[5:] == ["detail 1"], requests()
    assert failed.tobytes() != pulls.tobytes()
    assert app.key(LEFT, "detail-back").tobytes() == pulls.tobytes()
    assert len(requests()) == 6, requests()
    app.detail("detail-failed-again")
    assert requests()[6:] == ["detail 2"], requests()
    assert app.opens(RIGHT, "detail-retry", kept=pulls).tobytes() == pulls.tobytes()
    assert requests()[7:] == ["list 6"], requests()
    app.detail("detail")
    assert requests()[8:] == ["detail 3"], requests()
    assert app.key(LEFT).tobytes() == pulls.tobytes()
    assert app.key(L1).tobytes() == last.tobytes()

    # 8. Usage is the last list: R1 or Right past it opens Settings, where
    # R1 stays and L1 comes back to Usage. No wrap to Chats, no reads.
    lists = len(requests())
    assert app.key(R1).tobytes() == pulls.tobytes()
    app.key(R1)  # Usage: Loading, then its read
    usage = app.key(IDLE, "usage")
    settings = app.key(R1, "settings")
    assert settings.tobytes() != usage.tobytes(), "R1 past Usage did not open Settings"
    assert app.key(R1).tobytes() == settings.tobytes(), "R1 moved past Settings"
    assert app.key(L1).tobytes() == usage.tobytes(), "L1 from Settings did not return to Usage"
    assert app.key(RIGHT).tobytes() == settings.tobytes(), "Right past Usage did not open Settings"
    assert app.key(L1).tobytes() == usage.tobytes()
    assert app.key(L1).tobytes() == pulls.tobytes()
    assert len(requests()) == lists, requests()

    # 9. The header picker (Up to the chips, Up to the picker, Cross): Issues.
    # A second press that lands on Issues' Loading (before its idle frame):
    # Issues is read once and shown, then that R1 moves on to Usage, which
    # it remembers (no read). Issues' answer never replaces Usage.
    issues = issue_reads()
    app.key(UP, "chips")
    picker = app.key(UP, "picker")
    switch = app.key(CROSS, "switch-list")
    assert switch.tobytes() not in (picker.tobytes(), pulls.tobytes())
    assert app.key(CIRCLE).tobytes() == pulls.tobytes(), "Circle did not close the picker"
    app.key(UP)
    app.key(UP)
    app.key(CROSS)
    app.key(DOWN)
    loading = app.key(RIGHT, "queued-loading")
    assert issue_reads() == issues and header(loading) not in (header(pulls), header(usage))
    early, slow = app.timed(R1, "queued-issues")
    assert slow >= DELAY * 0.9 and issue_reads() == issues + 1, "Loading's read did not run first"
    assert title_start(early) == title_start(loading) and bar(early) == bar(loading)
    assert early.tobytes() != loading.tobytes(), "Issues still shows Loading"
    moved = app.key(IDLE, "queued-usage")
    # Usage as it was; only the bar's shared slot now says Issues.
    assert band(moved, 0, 0.9) == band(usage, 0, 0.9), "the kept R1 did not move on to Usage"
    assert bar(moved) != bar(usage), "the bar's shared slot still says Pulls"
    assert app.key(IDLE).tobytes() == moved.tobytes()
    assert issue_reads() == issues + 1 and len(requests()) == lists, requests()

    # 10. The slot remembers Issues: L1 and the bar both bring Issues back,
    # with no read; R1 from Chats goes to Issues, not Pulls.
    # (Chats as it was above the bar; its slot says Issues now.)
    assert app.key(L1).tobytes() == early.tobytes(), "L1 from Usage did not keep Issues"
    assert band(app.key(L1), 0, 0.9) == band(last, 0, 0.9)
    assert app.key(R1).tobytes() == early.tobytes(), "R1 from Chats did not keep Issues"
    assert band(app.key(LEFT), 0, 0.9) == band(last, 0, 0.9)
    app.key(DOWN)
    app.key(RIGHT, "bar-issues")
    assert app.key(CROSS).tobytes() == early.tobytes(), "the bar's slot did not keep Issues"
    assert issue_reads() == issues + 1 and len(requests()) == lists, requests()
    # The picker opens on the current list (Issues): Cross there keeps Issues,
    # with no read.
    app.key(UP)
    app.key(UP)
    on_issues = app.key(CROSS, "picker-on-issues")
    assert on_issues.tobytes() != switch.tobytes(), "the picker on Issues looks like the one on Pulls"
    assert app.key(CROSS).tobytes() == early.tobytes(), "the picker did not open on Issues"
    assert issue_reads() == issues + 1 and len(requests()) == lists, requests()
    # The picker back to Pulls (Up from Issues): the kept list, with no read.
    app.key(UP)
    app.key(UP)
    assert app.key(CROSS).tobytes() == on_issues.tobytes()
    app.key(UP, "picker-pulls")
    assert app.key(CROSS).tobytes() == pulls.tobytes(), "the picker did not return to the kept Pulls"
    assert issue_reads() == issues + 1 and len(requests()) == lists, requests()
    assert len(shells()) == chat_reads, "the chat list was read away from Chats"

    # 11. Refreshing Chats should not throw away a successful, recent Pulls
    # list. Chats' filters: Up to New thread, Up to the filter button, Cross,
    # Up (menus wrap) to All chats / refresh, Cross.
    app.key(L1)
    for _ in range(ROWS - 1):
        app.key(UP)
    for k in (UP, UP, CROSS, UP, CROSS):
        app.key(k)
    assert len(shells()) == chat_reads + 1, "the refresh read the chat list %d times" % (len(shells()) - chat_reads)
    assert len(requests()) == lists, requests()
    assert app.key(R1).tobytes() == pulls.tobytes()
    assert len(requests()) == lists, requests()
    # Pulls' filters (Up to the chips, Cross on Filters), Up to Refresh.
    app.key(UP)
    app.key(CROSS)
    app.key(UP)
    assert app.opens(CROSS, "pulls-refresh", kept=pulls).tobytes() == pulls.tobytes()
    assert requests()[lists:] == ["list 7"], requests()
    assert len(shells()) == chat_reads + 1, "Pulls' refresh read the chat list"
    print("Pulls tabs: lost, unreadable, empty and failed detail all keep Pulls; Circle and Left go back;"
          " Loading shows at once, one read per press, a press on Loading waits for it;"
          " tabs stop at Chats and go past Usage only to Settings; the shared slot keeps Issues once picked;"
          " Chats refreshes itself only while it shows, at most every 2.5 s")
finally:
    for child in children:
        child.kill()
        child.wait()
    print("Screenshots in", work)
