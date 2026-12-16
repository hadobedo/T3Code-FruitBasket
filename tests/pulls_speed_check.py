"""How long Pulls takes to open, first time and again, against a T3 as slow as
one reading ~59 GitHub repositories (pulls_speed_fixture.py, loopback only,
synthetic data), and that no Pulls read ever freezes the controller.

Runs this build folder's renderer (RN_NATIVE_TEST, T3_RN_TEST or
RN_SETTLE_TEST, else build/rn-test). Every press is followed by idle frames
(sent at once, as the client does) until the read it asked for has been
answered and the screen holds still: each press reports how long its own
frame took, the slowest frame after it and how long until the result showed.

Pulls' open list starts reading in the background once Chats shows
(ahead.js, async.h), so:
  - a Pulls press while that read is going shows Loading at once, keeps
    frames quick and shows the list when the read lands, with no second read
    (cold: ~one host read after sign-in);
  - a Pulls press after it landed shows the list at once with no request.
A list this sign-in already read whole shows again with no request, even
after T3's own 30 second cache has run out. A partial list (a repository T3
could not read) is always read again. Refresh in Pulls' filters and Cross on
the active Pulls tab always read again. A pull request write (Refresh in a
pull request sends pullRequests.invalidate) forgets every kept list, so the
next Open reads again.

Every list read runs behind the screen, never in a frame:
  - a list this sign-in hasn't kept (Closed, Merged...) shows Loading at once
    and every frame stays quick until it lands;
  - Refresh keeps the rows on screen (and Up/Down working) while it reads,
    then shows the new rows; a failed Refresh keeps the rows and says why;
  - leaving Pulls while a list loads never brings Pulls back when it lands,
    and the landed list then shows with no second read;
  - coming back to the same list while it still loads joins that read;
  - a pull request opens without freezing frames, and Circle (Back) while it
    loads goes back to the list at once and stays there.

Every check runs and the summary lists each result; it exits 1 if any failed.
PULLS_COLD (default 11 s) is T3's host fan-out and PULLS_SERVER_TTL (default
30 s) its list cache; make check-pulls-speed uses short ones. PULLS_FAST
(default 0.6 s) is the slowest frame that still counts as quick.
PULLS_EXPECT_CACHE=0 only reports the timings (for a build from before the
phone kept lists). Screenshots go to $TMPDIR/t3-pulls-*."""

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
from PIL import ImageChops

KEYS = ["open", "up", "down", "left", "right", "", "pageUp", "pageDown", "cross", "circle"]
OPEN, UP, DOWN, LEFT, RIGHT, IDLE, L1, R1, CROSS, CIRCLE = range(10)
here = Path(__file__).resolve().parent
native = os.environ.get("RN_NATIVE_TEST")
binary = str(
    Path(
        native
        or os.environ.get("T3_RN_TEST")
        or os.environ.get("RN_SETTLE_TEST")
        or here.parent / "build/rn-test"
    ).resolve()
)
frame_bytes = 512 * 1024 if native else 384 * 640
work = Path(tempfile.mkdtemp(prefix="t3-pulls-"))
log = work / "requests.log"
log.touch()
fail_file = work / "fail"
children = []
COLD = float(os.environ.setdefault("PULLS_COLD", "11"))
TTL = float(os.environ.setdefault("PULLS_SERVER_TTL", "30"))
os.environ.setdefault("PULLS_WARM", "0.15")
FAST = float(os.environ.get("PULLS_FAST") or 0.6)
EXPECT = os.environ.get("PULLS_EXPECT_CACHE") != "0"
# Filters menu on a Pulls list with no next page.
MENU = ["Open", "Closed", "All", "Merged", "Search", "Authored", "Reviewing", "Refresh"]
STILL = 4      # identical frames in a row that count as settled
# After the fixture logs an answer the renderer still has to take it (the
# async ticket, then a frame): settled counts only frames drawn at least
# STILL frames and AFTER seconds past the first frame that saw the answer.
AFTER = 0.3
GAP = 0.02     # between idle frames, so a reply has time to arrive


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


os.environ["T3_TEST_PORT"] = str(free_port())
os.environ["T3_TEST_REVOKED"] = str(work / "never-revoked")
os.environ["T3_TEST_DPOP"] = "0"
os.environ["PULLS_LOG"] = str(log)
os.environ["PULLS_FAIL"] = str(fail_file)
times = work / "times.log"
os.environ["PULLS_TIMES"] = str(times)
os.environ.setdefault("T3_TEST_UPLOADS", str(work))
# The idle frames that follow Loading are ours to send (tabs_check.py's way).
os.environ.pop("T3_FOLLOW_SOON", None)


def events():
    return log.read_text().split("\n")[:-1]


def logged_at(line, since=0.0):
    """When the fixture first logged `line` at or after `since` (its own
    clock, time.monotonic(), not a frame's), or None."""
    try:
        text = times.read_text()
    except OSError:
        return None
    for entry in text.split("\n")[:-1]:
        at, _, what = entry.partition("\t")
        if what == line and float(at) >= since:
            return float(at)
    return None


def lists():
    """Answered list reads and writes, as "list <state> cold|warm|failed"."""
    return [e for e in events() if not e.endswith(" start") and not e.startswith("detail ")]


def band(image, top, bottom):
    w, h = image.size
    return image.crop((0, int(h * top), w, int(h * bottom))).tobytes()


def rows(image):
    """The top of the list (chips and first rows), below the header: the same
    "Loading..." on every list's Loading."""
    return band(image, 0.08, 0.35)


def header(image):
    """The start of the header title: the rest can change with a row counter."""
    w, h = image.size
    return image.crop((0, 0, int(w * 0.45), int(h * 0.075))).tobytes()


def bar(image):
    return band(image, 0.91, 0.98)


def card(image):
    """The first row of a list (with its highlight if selected)."""
    w, h = image.size
    return image.crop((0, int(h * 0.17), w, int(h * 0.31)))


def shows(image, template):
    """True when `template` (a card()) is on the image at its place or moved
    up to 160 pixels down (a notice above the rows) or 40 up. A moved row is
    scaled again (RN_ASPECT), so it is close, not exact: under 1.2% of its
    pixels differ by more than a quarter (another row's text differs in 3% or
    more)."""
    w, h = image.size
    top = int(h * 0.17)
    want = template.convert("L")
    gray = image.convert("L")
    limit = 0.012 * want.size[0] * want.size[1]
    for dy in range(-40, 161):
        y = top + dy
        if 0 <= y and y + want.size[1] <= h:
            diff = ImageChops.difference(gray.crop((0, y, w, y + want.size[1])), want)
            if diff.point(lambda v: 255 if v > 64 else 0).histogram()[255] < limit:
                return True
    return False


results = []


def check(name, ok, detail=""):
    results.append((name, bool(ok), detail))
    print("  %s  %s%s" % ("ok  " if ok else "FAIL", name, " (%s)" % detail if detail else ""))
    return ok


class App:
    def __init__(self, name):
        storage = work / name
        (storage / "build").mkdir(parents=True)
        self.name = name
        self.err = open(work / (name + ".stderr"), "wb")
        self.proc = subprocess.Popen([binary], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                     stderr=self.err, cwd=storage)
        children.append(self.proc)
        self.n = 0

    def key(self, action, label=None):
        """One key, one frame: (image, seconds the frame took)."""
        start = time.monotonic()
        self.proc.stdin.write(struct.pack("16s768s", KEYS[action].encode(), b""))
        self.proc.stdin.flush()
        raw = self.proc.stdout.read(frame_bytes)
        took = time.monotonic() - start
        assert len(raw) == frame_bytes, "%s: renderer stopped at %s" % (self.name, label or KEYS[action])
        self.n += 1
        image = portrait(raw).convert("RGB")
        if label:
            image.save(work / ("%s-%02d-%s.png" % (self.name, self.n, label)))
        return image, took

    def sign_in(self):
        self.key(OPEN)
        self.key(DOWN)  # Down: past Type with PS5 keyboard to the first group
        for _ in range(12):
            self.key(RIGHT)
            self.key(RIGHT)
        self.key(RIGHT)
        return self.key(RIGHT, "chats")  # Keep sign-in? Not now

    def settle(self, action, label, loading, done=lambda new: True, limit=None, keys=()):
        """A press, then idle frames until done(the events logged since the
        press), then until the screen held still for STILL frames all drawn
        after that (and AFTER seconds on), not on Loading: frames that held
        still before the answer (Refreshing...) never count.
        keys: {frame number after the press: key} to press on the way.
        Returns a Press (p.answered: frames surely drawn before done() held)."""
        before = len(events())
        start = time.monotonic()
        image, took = self.key(action, label + "-press")
        p = Press(label, start, image, took, before)
        limit = limit or 2 * COLD + 5
        n = 0
        seen = None  # (frames so far, when) the first time done() held
        while time.monotonic() - start < limit:
            new = events()[before:]
            if p.sent is None and any(e.endswith(" start") for e in new):
                p.sent = len(p.frames) - 1  # frames that went by before a read arrived
            if seen is None and done(new):
                seen = (len(p.frames), time.monotonic())
                # The fixture logs an answer before it sends it, so the last
                # frame drawn may already show it: only the ones before that
                # surely came before the answer.
                p.answered = seen[0] - 1
            if seen and rows(image) != loading and len(p.frames) - seen[0] >= STILL and \
                    time.monotonic() - seen[1] >= AFTER and \
                    all(f[0].tobytes() == image.tobytes() for f in p.frames[-STILL:]):
                break
            time.sleep(GAP)
            n += 1
            image, took = self.key(keys.get(n, IDLE) if keys else IDLE,
                                   "%s-key%d" % (label, n) if n in keys else None)
            p.add(image, took)
        p.finish(work / ("%s-%02d-%s.png" % (self.name, self.n, label)))
        return p


class Press:
    """A press and the frames after it: each (image, seconds, when)."""

    def __init__(self, label, start, image, took, before):
        self.label, self.start, self.before = label, start, before
        self.press = image
        self.took = took
        self.frames = [(image, took, time.monotonic())]
        self.answered = None
        self.sent = None

    def pending(self):
        """The last frame drawn before the answer was logged (or None)."""
        return self.frames[self.answered - 1][0] if self.answered else None

    def add(self, image, took):
        self.frames.append((image, took, time.monotonic()))

    def finish(self, path):
        self.image = self.frames[-1][0]
        self.image.save(path)
        final = self.image.tobytes()
        first = len(self.frames) - 1
        while first > 0 and self.frames[first - 1][0].tobytes() == final:
            first -= 1
        # From the press to the first frame showing the result.
        self.first = first
        self.shown = self.frames[first][2] - self.start
        self.slowest = max(f[1] for f in self.frames)
        self.events = events()[self.before:]
        self.reads = [e for e in self.events if not e.endswith(" start") and not e.startswith("detail ")]
        # The renderer's own time over the frames up to the result: decoding
        # and saving frames between them doesn't count.
        self.busy = sum(f[1] for f in self.frames[:first + 1])

    def lag(self):
        """Frames from the last one surely drawn before the answer to the
        first showing the result (None if it never held): 1 is the next frame,
        2 the one after it (the async ticket lands between frames)."""
        return None if self.answered is None else self.first - (self.answered - 1)

    def shown_after(self, at):
        """Like lag(), from a time: frames from the last one finished before
        `at` to the first showing the result (from the press if none was)."""
        before = [i for i, f in enumerate(self.frames) if f[2] < at]
        return self.first - (before[-1] if before else -1)

    def times(self):
        return " ".join("%.2f" % f[1] for f in self.frames[:12]) + (" ..." if len(self.frames) > 12 else "")


timings = []


def answered(count=1, what="list "):
    return lambda new: sum(1 for e in new if e.startswith(what) and not e.endswith(" start")) >= count


def inflight(what, since=0):
    """Reads of `what` that arrived since `since` and aren't answered yet."""
    new = [e for e in events()[since:] if e.startswith(what)]
    return sum(1 for e in new if e.endswith(" start")) - sum(1 for e in new if not e.endswith(" start"))


def measure(app, name, action, loading, prepare=(), reads=None, **kw):
    """Prepare keys, then a press that settles (reads: list reads it must wait for)."""
    for k in prepare:
        app.key(k)
    p = app.settle(action, name.split(" (")[0].replace(" ", "-"), loading,
                   answered(reads) if reads else lambda new: True, **kw)
    took = p.shown if reads else p.busy
    timings.append((name, took, p.reads))
    print("  %-38s %6.2f s  %s  [press %.2f s, slowest %.2f s, %d frames%s: %s]" % (
        name, took, ", ".join(p.reads) or "no request", p.took, p.slowest, len(p.frames),
        "" if p.lag() is None else ", shown %d after the answer" % p.lag(), p.times()))
    return p


# A result that waits on nothing but its read shows in the frame after the
# answer, or the one after that (the async ticket lands between frames); one
# more for a slow runner. Counted in frames, not seconds: each frame here also
# decodes the picture in Python, ~0.3-0.5 s on CI, which a wall clock would
# count against the app.
LAG = 3


def read_landed(p):
    """(ok, detail): p sent its read at once and showed the result once the
    read landed."""
    return (p.sent is not None and p.sent <= LAG and p.lag() is not None and p.lag() <= LAG,
            "read sent %s frame(s) after the press, shown %s after the answer, %.2f s"
            % (p.sent, p.lag(), p.shown))


def quick(name, p):
    """The press frame and every frame after it stayed quick."""
    check(name + ": the press answers at once", p.took < FAST, "%.2f s" % p.took)
    check(name + ": every frame stays quick until it shows", p.slowest < FAST,
          "slowest frame %.2f s of %d" % (p.slowest, len(p.frames)))


def menu(choice):
    """Up to the chips, Cross on Filters, then Down to the choice."""
    return [UP, CROSS] + [DOWN] * MENU.index(choice)


REFRESH = [UP, CROSS, UP]  # the menu wraps: Up from Open is Refresh


def fixture(**env):
    for child in [c for c in children if getattr(c, "fixture", False)]:
        child.kill()
        child.wait()
        children.remove(child)
    proxy = subprocess.Popen([sys.executable, str(here / "pulls_speed_fixture.py")],
                             env={**os.environ, **env})
    proxy.fixture = True
    children.append(proxy)
    for _ in range(50):
        time.sleep(0.05)
        with socket.socket() as s:
            if s.connect_ex(("127.0.0.1", int(os.environ["T3_TEST_PORT"]))) == 0:
                break
    assert proxy.poll() is None, "the fixture did not start"


def wait_warm_up(app):
    """Idle on Chats until the warm-up read of Open is answered."""
    before = len(lists())
    signed = time.monotonic()
    slowest = 0.0
    while len(lists()) == before and time.monotonic() - signed < 2 * COLD + 5:
        _, took = app.key(IDLE)
        slowest = max(slowest, took)
        time.sleep(0.05)
    return lists()[before:], time.monotonic() - signed, slowest


try:
    fixture()
    print("Pulls with a %.1f s host read and a %.1f s T3 cache, frames under %.1f s (%s):"
          % (COLD, TTL, FAST, binary))

    # ---- Run 1: Pulls right after sign-in joins the warm-up ----
    app = App("one")
    chats, t_chats = app.sign_in()
    check("Chats paints without waiting for Pulls", t_chats < FAST, "%.2f s" % t_chats)
    signed = time.monotonic()
    # The press frame is Loading (the warm-up is still going): its rows are
    # what Loading looks like on every list.
    pressed, t_press = app.key(R1, "first-press")
    pressed_at = time.monotonic()
    loading = rows(pressed)
    first = app.settle(IDLE, "first-open", loading, answered())
    opened = first.image
    took = time.monotonic() - signed
    timings.append(("first open (R1, joins the warm-up)", first.shown, first.reads))
    print("  %-38s %6.2f s  %s  [%d frames, slowest %.2f s]" % (
        "first open (R1, joins the warm-up)", first.shown, ", ".join(first.reads) or "no request",
        len(first.frames) + 1, max(first.slowest, t_press)))
    check("R1 shows Pulls' Loading at once", t_press < FAST, "%.2f s" % t_press)
    check("frames stay quick while the first list loads", max(first.slowest, t_press) < FAST,
          "slowest frame %.2f s" % max(first.slowest, t_press))
    check("the first list is one cold read (the warm-up, joined)", lists() == ["list open cold"], str(lists()))
    # Counted by the fixture's clock and in frames, not seconds after Chats:
    # the app sends and takes answers between frames, and decoding each frame
    # here takes ~0.4 s on CI. The read went out by the R1 frame (the
    # warm-up), and the list showed within LAG frames of its answer.
    sent = logged_at("list open start")
    check("the first list shows within one host read of sign-in", sent is not None and sent <= pressed_at
          and first.lag() is not None and first.lag() <= LAG,
          "read sent %s the R1 frame, shown %s frame(s) after its answer, %.2f s after Chats"
          % ("by" if sent is not None and sent <= pressed_at else "after", first.lag(), took))

    p = measure(app, "Closed (partial answer)", CROSS, loading, menu("Closed"), reads=1)
    closed = p.image
    check("Closed reads once", p.reads == ["list closed cold"], str(p.reads))
    quick("Closed (not kept)", p)
    check("Closed shows once its read lands", *read_landed(p))
    p = measure(app, "Merged", CROSS, loading, menu("Merged"), reads=1)
    merged = p.image
    check("Merged reads once", p.reads == ["list merged cold"], str(p.reads))
    quick("Merged (not kept)", p)

    # Reading the list for a while: T3's own cache runs out.
    time.sleep(TTL + 1)
    p = measure(app, "Open again after %.0f s" % (TTL + 1), CROSS, loading, menu("Open"))
    check("Open again looks the same", p.image.tobytes() == opened.tobytes())
    if EXPECT:
        check("Open again is kept: no request, quick", p.reads == [] and p.busy < COLD / 4,
              "%.2f s, %s" % (p.busy, p.reads))
    p = measure(app, "Closed again (was partial)", CROSS, loading, menu("Closed"), reads=1)
    check("a partial list is read again", len(p.reads) == 1, str(p.reads))
    check("the whole Closed list differs from the partial one", p.image.tobytes() != closed.tobytes())
    quick("Closed again (read again)", p)
    p = measure(app, "Merged again", CROSS, loading, menu("Merged"))
    check("Merged again looks the same", p.image.tobytes() == merged.tobytes())
    if EXPECT:
        check("Merged again is kept: no request", p.reads == [], str(p.reads))
    # Refresh keeps the Merged rows on screen while it reads.
    row = card(merged)
    p = measure(app, "Refresh on Merged", CROSS, loading, REFRESH, reads=1)
    check("Refresh reads again", len(p.reads) == 1 and p.reads[0].startswith("list merged"), str(p.reads))
    check("Refresh shows the same Merged list", p.image.tobytes() == merged.tobytes())
    quick("Refresh on Merged", p)
    gone = [i for i, (f, _, _) in enumerate(p.frames) if rows(f) == loading or not shows(f, row)]
    check("Refresh keeps the Merged rows on screen while it reads", not gone,
          "%d of %d frames without them (first: frame %s)" % (len(gone), len(p.frames), gone[:1]))
    # Down past both rows to the bar (on Pulls), Cross on the active tab: Open, read again.
    p = measure(app, "Cross on the active Pulls tab", CROSS, loading, [DOWN, DOWN], reads=1)
    check("the active tab reads Open again", len(p.reads) == 1 and p.reads[0].startswith("list open"), str(p.reads))
    check("the active tab shows the Open list", p.image.tobytes() == opened.tobytes())
    check("Cross on the active tab opens no pull request", not [e for e in p.events if e.startswith("detail ")],
          str(p.events))
    quick("Cross on the active tab", p)

    # A write forgets kept lists: Refresh in a pull request sends
    # pullRequests.invalidate. Cross opens the first row (once its detail
    # landed), Right its actions, Refresh is the last one.
    d = app.settle(CROSS, "detail", loading, answered(1, "detail "))
    check("Cross opens the first pull request", d.image.tobytes() != opened.tobytes()
          and "detail 42" in d.events, str(d.events))
    app.key(RIGHT, "detail-actions")
    app.key(UP, "detail-refresh-selected")  # the list wraps: Up from the top is Refresh
    before = len(lists())
    since = len(events())
    app.key(RIGHT, "detail-refresh")
    # The invalidate, then the pull request read again, both go behind the
    # screen (ahead.js, async.h): idle frames until both were answered.
    wrote_at = time.monotonic()
    while time.monotonic() - wrote_at < 2 * COLD + 5:
        after = events()[since:]
        if "invalidate" in after and answered(1, "detail ")(after[after.index("invalidate"):]):
            break
        app.key(IDLE)
        time.sleep(0.05)
    wrote = lists()[before:]
    after = events()[since:]
    check("Refresh in a pull request sends pullRequests.invalidate", wrote == ["invalidate"], str(wrote))
    check("then reads the pull request again, once", "invalidate" in after
          and sum(1 for e in after[after.index("invalidate"):] if e.startswith("detail ") and e.endswith(" start")) == 1
          and answered(1, "detail ")(after[after.index("invalidate"):]) and not inflight("detail ", since),
          str(after))
    back, _ = app.key(LEFT, "detail-left")
    if back.tobytes() != opened.tobytes():
        back = app.settle(IDLE, "detail-left-settle", loading, limit=2).image
    check("Left goes back to the Open list", back.tobytes() == opened.tobytes())
    p = measure(app, "Open after a write", CROSS, loading, menu("Open"), reads=1)
    check("a write forgets the kept Open list: it reads again", len(p.reads) == 1
          and p.reads[0].startswith("list open"), "%.2f s, %s" % (p.shown, p.reads))
    check("and it is a cold read (T3's cache was emptied too)", p.reads == ["list open cold"], str(p.reads))
    check("Open after a write looks the same", p.image.tobytes() == opened.tobytes())
    quick("Open after a write", p)
    app.proc.kill()

    # ---- Run 2: Pulls after the warm-up landed ----
    app = App("two")
    app.sign_in()
    warmed, after, _ = wait_warm_up(app)
    print("  warm-up after sign-in                  %6.2f s  %s" % (after, ", ".join(warmed)))
    check("the warm-up reads Open once by itself", len(warmed) == 1 and warmed[0].startswith("list open"),
          str(warmed))
    app.key(IDLE)  # the frame that takes the landed read
    p = measure(app, "open after the warm-up landed (R1)", R1, loading)
    # The press frame is Loading and the frame right after it (sent at once)
    # takes the landed list.
    check("Pulls shows the landed list at once, with no request", p.busy < FAST and p.reads == [],
          "%.2f s, %s" % (p.busy, p.reads))
    check("the landed list is the Open list", p.image.tobytes() == opened.tobytes())
    app.proc.kill()

    # ---- Run 3: every read behind the screen (a T3 with no list cache) ----
    # Long enough reads that several presses (each ~0.4 s here with decoding)
    # fit inside one.
    C3 = max(COLD, 6.0)
    fixture(PULLS_SERVER_TTL="0", PULLS_COLD=str(C3), PULLS_DETAIL=str(C3))
    print("Pulls reads behind the screen (no T3 cache, %.1f s lists and pull requests):" % C3)
    app = App("three")
    chats3, _ = app.sign_in()
    wait_warm_up(app)
    app.key(IDLE)
    p = measure(app, "Open (warm-up landed)", R1, loading)
    open3 = p.image
    down3, _ = app.key(DOWN, "open-down")
    app.key(UP, "open-up")
    top = card(open3)
    second = card(down3)   # the first row, not selected
    check("the Open rows are found on the Open list, not on Loading or Merged",
          shows(open3, top) and shows(down3, second) and not shows(open3, card(merged))
          and not shows(pressed, top))

    def kept_rows(frames):
        return [i for i, (f, _, _) in enumerate(frames)
                if rows(f) == loading or not (shows(f, top) or shows(f, second))]

    # a. Merged, then L1 to Chats before it lands: Chats stays, and Merged
    # then shows from what landed, with no second read.
    for k in menu("Merged"):
        app.key(k)
    before = len(events())
    m, t_m = app.key(CROSS, "merged-press")
    check("a. Merged (not kept) answers at once", t_m < FAST and rows(m) == loading,
          "%.2f s, %s" % (t_m, "Loading" if rows(m) == loading else "not Loading"))
    away, t_away = app.key(L1, "merged-away")
    if header(away) != header(chats3):  # a press kept for the frame after
        away, t_next = app.key(IDLE, "merged-away-next")
        t_away += t_next
    check("a. L1 while Merged loads switches to Chats at once", t_away < FAST
          and header(away) == header(chats3) and bar(away) == bar(chats3), "%.2f s" % t_away)
    landed = time.monotonic()
    still = app.settle(IDLE, "merged-landed-away", loading, answered(1, "list merged"))
    moved = [f for f, _, _ in still.frames if header(f) != header(chats3) or bar(f) != bar(chats3)]
    check("a. Chats stays put when Merged lands (no surprise switch to Pulls)",
          not moved and "list merged cold" in events()[before:],
          "%d of %d frames left Chats, %s" % (len(moved), len(still.frames), events()[before:]))
    check("a. frames stay quick on Chats while Merged loads", still.slowest < FAST,
          "slowest %.2f s" % still.slowest)
    back = measure(app, "back to Pulls (R1)", R1, loading)
    check("a. R1 back to Pulls answers at once and reads nothing", back.took < FAST and back.reads == [],
          "%.2f s, %s" % (back.took, back.reads))
    if back.image.tobytes() == open3.tobytes():  # back on the kept Open list: ask for Merged
        p = measure(app, "Merged after it landed", CROSS, loading, menu("Merged"))
    else:
        p = back
    check("a. the Merged list that landed while away shows with no second read",
          p.reads == [] and sum(1 for e in events()[before:] if e == "list merged start") == 1
          and p.image.tobytes() == merged.tobytes(),
          "%s, %d Merged read(s)" % (p.reads, sum(1 for e in events()[before:] if e == "list merged start")))

    # b. Closed, away and back while it still loads, then Closed again: one read.
    for k in menu("Closed"):
        app.key(k)
    before = len(events())
    first_press = time.monotonic()
    joining = True
    c, t_c = app.key(CROSS, "closed-press")
    away, t_away = app.key(L1, "closed-away")
    if header(away) != header(chats3):
        away, _ = app.key(IDLE)
    app.key(IDLE)
    back_at = time.monotonic()
    back, t_back = app.key(R1, "closed-back")
    check("b. Closed, L1 away and R1 back all answer at once", max(t_c, t_away, t_back) < FAST,
          "%.2f / %.2f / %.2f s" % (t_c, t_away, t_back))
    if rows(back) == loading:
        p = app.settle(IDLE, "closed-rejoined", loading, answered(1, "list closed"))
    else:
        # The kept Open list: Closed again, while the first read still goes.
        for k in menu("Closed"):
            app.key(k)
        joining = inflight("list closed", before) > 0
        p = measure(app, "Closed again while it loads", CROSS, loading, limit=C3 + 5)
        if rows(p.image) == loading or not answered(1, "list closed")(events()[before:]):
            p = app.settle(IDLE, "closed-joined", loading, answered(1, "list closed"))
    starts = sum(1 for e in events()[before:] if e == "list closed start")
    wait = p.start + p.shown - first_press
    sent = logged_at("list closed start", first_press)
    at = logged_at("list closed cold", first_press)
    lag = p.shown_after(at) if at else None
    check("b. coming back to Closed while it loads joins that read (one read)", starts == 1,
          "%d Closed read(s)%s: %s" % (starts, "" if rows(back) == loading else
                                       ", the first still going at the second press" if joining
                                       else ", the first landed before the second press", events()[before:]))
    # Counted by the fixture's clock and in frames (each takes ~0.4 s to
    # decode on CI): the read went out before R1 back, and Closed showed
    # within LAG frames of its answer.
    check("b. Closed shows within one read of the first press", sent is not None and sent < back_at
          and lag is not None and lag <= LAG and rows(p.image) != loading
          and p.image.tobytes() != open3.tobytes(),
          "read sent %s R1 back, shown %s frame(s) after its answer, %.2f s"
          % ("before" if sent is not None and sent < back_at else "after", lag, wait))
    check("b. frames stay quick all the while", p.slowest < FAST, "slowest %.2f s" % p.slowest)

    def ready(section):
        """Back on the kept Open list (selected first row) before a section:
        an earlier section can leave another screen."""
        image, _ = app.key(IDLE)
        if image.tobytes() != open3.tobytes():
            # Out of a menu or pull request, to Chats (tabs stop there), Pulls, Open.
            for k in [CIRCLE, CIRCLE, L1, L1, L1, R1] + [IDLE] * 3 + menu("Open"):
                app.key(k)
            image = app.settle(CROSS, section + "-ready", loading, limit=C3 + 5).image
        return check(section + ". starts on the kept Open list", image.tobytes() == open3.tobytes(),
                     "" if image.tobytes() == open3.tobytes() else "the section is skipped")

    # c. Refresh on Open: the rows stay and Up/Down keep working while it reads.
    p = measure(app, "Open again", CROSS, loading, menu("Open"))
    check("c. Open is kept", p.reads == [] and p.image.tobytes() == open3.tobytes(), str(p.reads))
    if ready("c"):
        p = measure(app, "Refresh on Open (Down, Up on the way)", CROSS, loading, REFRESH, reads=1,
                    keys={3: DOWN, 6: UP})
        check("c. Refresh reads Open once", p.reads == ["list open cold"], str(p.reads))
        quick("c. Refresh on Open", p)
        check("c. the rows stay on screen while Refresh reads", not kept_rows(p.frames),
              "%d of %d frames without them" % (len(kept_rows(p.frames)), len(p.frames)))
        # Down came in frame 3 (Up in 6): it changed the screen while the read went on.
        lands = next((i for i, f in enumerate(p.frames) if f[2] >= p.start + p.shown), len(p.frames))
        moved = len(p.frames) > 3 and p.frames[3][0].tobytes() != p.frames[2][0].tobytes()
        check("c. Down moves the highlight while Refresh reads", moved and lands > 3,
              "Down %s, %s" % ("moved it" if moved else "changed nothing",
                               "before the list landed" if lands > 3 else "after the list landed"))
        ok, detail = read_landed(p)
        check("c. the refreshed list shows when it lands, as before", p.image.tobytes() == open3.tobytes()
              and ok, detail)

    # d. A failed Refresh keeps the rows and says why.
    if ready("d"):
        fail_file.write_text("open")
        p = measure(app, "Refresh on Open (fails)", CROSS, loading, REFRESH, reads=1)
        check("d. the failing Refresh reads once", p.reads == ["list open failed"], str(p.reads))
        quick("d. failing Refresh", p)
        check("d. the rows stay on screen while it reads and after it fails", not kept_rows(p.frames),
              "%d of %d frames without them" % (len(kept_rows(p.frames)), len(p.frames)))
        check("d. the failure shows over the kept rows", p.image.tobytes() != open3.tobytes()
              and shows(p.image, top))
        check("d. the failure replaces Refreshing once the read lands", p.pending() is not None
              and p.image.tobytes() != p.pending().tobytes() and p.answered < len(p.frames))
        nav, t_nav = app.key(DOWN, "failed-down")
        check("d. the kept rows still move", t_nav < FAST and nav.tobytes() != p.image.tobytes())
        app.key(UP)
        p = measure(app, "Refresh on Open (works again)", CROSS, loading, REFRESH, reads=1)
        check("d. Refresh after a failure clears it", p.reads == ["list open cold"]
              and p.image.tobytes() == open3.tobytes(), str(p.reads))
    fail_file.unlink(missing_ok=True)

    # e. A slow pull request: Cross answers at once, Circle (Back on its
    # Loading) while it loads goes back to the list and stays there when it
    # lands, and Cross then opens it.
    if ready("e"):
        before = len(events())
        d, t_d = app.key(CROSS, "pr-press")
        l, t_l = app.key(CIRCLE, "pr-back")
        if l.tobytes() != open3.tobytes():
            l, t_next = app.key(IDLE, "pr-back-next")
            t_l += t_next
        check("e. Cross on a slow pull request, then Circle, both answer at once", max(t_d, t_l) < FAST,
              "%.2f / %.2f s" % (t_d, t_l))
        check("e. Circle while the pull request loads goes back to the list", l.tobytes() == open3.tobytes())
        stay = app.settle(IDLE, "pr-landed-away", loading, answered(1, "detail "))
        moved = [f for f, _, _ in stay.frames if f.tobytes() != open3.tobytes()]
        check("e. the list stays when the pull request lands", not moved,
              "%d of %d frames changed" % (len(moved), len(stay.frames)))
        check("e. frames stay quick while it loads", stay.slowest < FAST, "slowest %.2f s" % stay.slowest)
        p = app.settle(CROSS, "pr-open", loading, answered(1, "detail "))
        starts = sum(1 for e in events()[before:] if e == "detail 42 start")
        check("e. Cross then opens the pull request", p.image.tobytes() != open3.tobytes()
              and header(p.image) != header(open3), "%d read(s) of #42" % starts)
        quick("e. opening a slow pull request", p)
        check("e. at most one read of it per Cross", starts <= 2, "%d read(s): %s" % (starts, events()[before:]))
    app.proc.kill()
finally:
    for child in children:
        child.kill()
        child.wait()
    print("Screenshots and request log in", work)

print("Pulls timings:")
for name, took, reads in timings:
    print("  %-38s %6.2f s  %s" % (name, took, ", ".join(reads) or "no request"))
failed = [name for name, ok, _ in results if not ok]
print("pulls_speed_check: %d of %d checks passed" % (len(results) - len(failed), len(results)))
sys.exit(1 if failed else 0)
