"""Chats paints first and Pulls loads behind it, against a T3 whose WebSocket
ticket and Pulls list are both slow (pulls_preload_fixture.py, loopback only,
synthetic data).

Runs this build folder's renderer (RN_NATIVE_TEST, T3_RN_TEST or
RN_SETTLE_TEST, else build/rn-test) twice, each a fresh sign-in, and times
every frame from the key that asks for it to the frame coming back.

Run 1:
  1. Chats paints after sign-in without waiting for the ticket or Pulls.
  2. With nothing pressed, the phone starts reading Pulls (one ticket, one
     list) while Chats stays responsive: Down and Up move the highlight at once.
  3. Right while that read is still going switches to Pulls at once (Loading),
     joins the same read (no second ticket or list) and the list shows by
     itself on idle frames, every one of them quick.
  4. Cross opens the pull request at once (its read runs behind the screen,
     every frame quick), Left comes back to the same list, and the list is
     not read again. Cross, then Circle (Back) while the pull request loads,
     come back to the list at once; Cross again then joins that read (one
     read).
  5. Left goes back to Chats as it was.
  6. Right shows the kept list again at once, with no request.
Run 2:
  7. Right, then Left before the read finishes: back on Chats at once (a Left
     on the frame that runs Loading works in the frame after, which the client
     sends at once), and
     Chats stays put (header and bar) while the read finishes, with no
     surprise switch to Pulls.
  8. Right then shows the finished list at once, with no second read.

Every check runs and the summary lists each result; it exits 1 if any
failed. PRELOAD_TICKET_DELAY (default 1.5 s) and PRELOAD_PULLS_DELAY (default
3 s) set the fixture's delays and PRELOAD_FAST (default 0.6 s) the slowest
frame that still counts as responsive. Screenshots go to
$TMPDIR/t3-preload-*."""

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
work = Path(tempfile.mkdtemp(prefix="t3-preload-"))
log = work / "requests.log"
log.touch()
children = []
TICKET = float(os.environ.setdefault("PRELOAD_TICKET_DELAY", "1.5"))
PULLS = float(os.environ.setdefault("PRELOAD_PULLS_DELAY", "3"))
FAST = float(os.environ.get("PRELOAD_FAST") or 0.6)
SLOW = TICKET + PULLS  # one whole Pulls read: ticket, then the list


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


os.environ["T3_TEST_PORT"] = str(free_port())
os.environ["T3_TEST_REVOKED"] = str(work / "never-revoked")
os.environ["T3_TEST_DPOP"] = "0"
os.environ["PRELOAD_LOG"] = str(log)
os.environ.setdefault("T3_TEST_UPLOADS", str(work))


def events():
    """(seconds, what) for every logged request event."""
    out = []
    for line in log.read_text().split("\n"):
        if line:
            at, what = line.split(" ", 1)
            out.append((float(at), what))
    return out


def count(what, since=0):
    return sum(1 for _, w in events()[since:] if w == what)


def band(image, top, bottom):
    w, h = image.size
    return image.crop((0, int(h * top), w, int(h * bottom))).tobytes()


def header(image):
    """The start of the header title ("T3 Code Pulls"): the rest can shorten
    once a row counter shows."""
    w, h = image.size
    return image.crop((0, 0, int(w * 0.45), int(h * 0.075))).tobytes()


def rows(image):
    """The top of the list (chips and first rows), below the header."""
    return band(image, 0.08, 0.35)


def bar(image):
    return band(image, 0.91, 0.98)


results = []


def check(name, ok, detail="", note=False):
    """A result; a note is reported but never fails the run."""
    results.append((name, bool(ok) or note, detail))
    mark = "ok  " if ok else "note" if note else "FAIL"
    print("  %s  %s%s" % (mark, name, " (%s)" % detail if detail else ""))
    return ok


def finished(what, since=0):
    """When each logged `what` event happened."""
    return [at for at, w in events()[since:] if w == what]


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
        self.last = None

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
        self.last = image
        return image, took

    def idle(self, seconds, until=None, gap=0.05):
        """Idle frames for up to `seconds` (or until until(image) is true):
        (frames, slowest frame, when the last frame came back)."""
        start = time.monotonic()
        frames, slowest, at = [], 0.0, start
        while time.monotonic() - start < seconds:
            image, took = self.key(IDLE)
            at = time.monotonic()
            frames.append(image)
            slowest = max(slowest, took)
            if until and until(image):
                break
            time.sleep(gap)
        return frames, slowest, at

    def sign_in(self):
        self.key(OPEN)
        self.key(DOWN)  # Down: past Type with PS5 keyboard to the first group
        for _ in range(12):
            self.key(RIGHT)
            self.key(RIGHT)
        self.key(RIGHT)
        return self.key(RIGHT, "chats")  # Keep sign-in? Not now


def settled(app, seconds):
    """Idle until two frames in a row match: (that frame, slowest frame)."""
    previous = [None]

    def same(image):
        hit = previous[0] is not None and image.tobytes() == previous[0]
        previous[0] = image.tobytes()
        return hit

    frames, slowest, _ = app.idle(seconds, same)
    return frames[-1], slowest


try:
    proxy = subprocess.Popen([sys.executable, str(here / "pulls_preload_fixture.py")])
    children.append(proxy)
    time.sleep(0.4)
    assert proxy.poll() is None, "the fixture did not start"
    print("Pulls preload with a %.1f s ticket and a %.1f s list, frames under %.1f s (%s):"
          % (TICKET, PULLS, FAST, binary))

    # ---- Run 1 ----
    app = App("one")
    chats, took = app.sign_in()
    painted = time.monotonic()
    print("  first Chats frame %.2f s" % took)
    check("1. Chats paints without waiting for Pulls", took < FAST,
          "%.2f s, ticket and list not read yet" % took if count("list-open done") == 0
          else "%.2f s, after a whole Pulls read" % took)
    check("1. no Pulls read finished before Chats painted", count("list-open done") == 0, str(events()))

    # 2. Idle on Chats for most of the ticket's delay, plus Down and Up.
    frames, slowest, _ = app.idle(TICKET * 0.4)
    moved, t_down = app.key(DOWN, "chats-down")
    back, t_up = app.key(UP, "chats-up")
    more, slowest2, _ = app.idle(TICKET * 0.2)
    slowest = max(slowest, slowest2, t_down, t_up)
    check("2. Chats stays responsive while the ticket is slow", slowest < FAST, "slowest frame %.2f s" % slowest)
    check("2. Down and Up move the highlight on Chats", moved.tobytes() != chats.tobytes()
          and back.tobytes() == chats.tobytes())
    started = count("ticket start")
    check("2. Pulls starts loading by itself after Chats paints", started == 1,
          "%d ticket(s) %.2f s after Chats" % (started, time.monotonic() - painted))
    preloading = started == 1 and count("list-open done") == 0
    check("2. the preload is still going when Right is pressed", preloading)

    # 3. Right while the read is going: Pulls at once, then the same read.
    pressed = time.monotonic()
    loading, t_right = app.key(RIGHT, "pulls-loading")
    check("3. Right switches to Pulls at once", t_right < FAST, "%.2f s" % t_right)
    check("3. Right shows the Pulls header and bar", header(loading) != header(chats)
          and bar(loading) != bar(chats))
    frames, slowest, shown = app.idle(SLOW + 3, lambda image: rows(image) != rows(loading))
    first = frames[-1]
    pulls, slowest2 = settled(app, 3)
    slowest = max(slowest, slowest2)
    pulls.save(work / "one-pulls.png")
    check("3. idle frames stay quick while Pulls loads", slowest < FAST, "slowest frame %.2f s" % slowest)
    check("3. the list shows by itself on idle frames", rows(first) != rows(loading)
          and header(pulls) == header(loading) and bar(pulls) == bar(loading))
    check("3. opening Pulls early joins the preload (one ticket, one list)",
          preloading and count("ticket start") == 1 and count("list-open start") == 1,
          "%d ticket(s), %d list read(s), %s" % (count("ticket start"), count("list-open start"),
                                                 "preload going" if preloading else "no preload to join"))
    wait = shown - pressed
    check("3. the list arrived sooner than a new read would", wait < SLOW - 0.3,
          "%.2f s after Right, a whole read is %.2f s" % (wait, SLOW))
    print("  Chats to Pulls list %.2f s; Right to list %.2f s" % (shown - painted, wait))

    # 4. Cross opens the pull request without freezing frames (its read runs
    # behind the screen too); Left returns to the same list.
    reads = len(events())
    opened, t_cross = app.key(CROSS, "detail-press")
    frames, slowest, _ = app.idle(SLOW + 3, lambda image: bool(finished("detail done", reads)))
    detail, slowest2 = settled(app, 3)
    slowest = max(slowest, slowest2)
    detail.save(work / "one-detail.png")
    check("4. Cross opens the pull request", count("detail start", reads) == 1
          and detail.tobytes() != pulls.tobytes())
    check("4. Cross answers at once while the pull request loads", t_cross < FAST, "%.2f s" % t_cross)
    check("4. idle frames stay quick while the pull request loads", slowest < FAST,
          "slowest frame %.2f s" % slowest)
    left, t_left = app.key(LEFT, "detail-left")
    check("4. Left goes back to the same Pulls list", left.tobytes() == pulls.tobytes(), "%.2f s" % t_left)

    # 4b. Cross, Circle (Back on the pull request's Loading) while it loads,
    # Cross again: back on the list at once, then one read of the pull
    # request between both Crosses.
    reads = len(events())
    _, t_a = app.key(CROSS, "detail2-press")
    back, t_b = app.key(CIRCLE, "detail2-back-early")
    if back.tobytes() != pulls.tobytes():  # a press kept for the frame after
        back, t_next = app.key(IDLE, "detail2-back-early-next")
        t_b += t_next
    inflight = count("detail start", reads) - count("detail done", reads)
    check("4b. Cross, then Circle while the pull request loads, both answer at once", max(t_a, t_b) < FAST,
          "%.2f / %.2f s" % (t_a, t_b))
    check("4b. Circle while it loads goes back to the same list", back.tobytes() == pulls.tobytes())
    again, t_c = app.key(CROSS, "detail2-again")
    frames, slowest, _ = app.idle(SLOW + 3, lambda image: count("detail start", reads)
                                  == count("detail done", reads) and image.tobytes() == detail.tobytes())
    shown, slowest2 = settled(app, 2)
    check("4b. Cross again opens the same pull request", shown.tobytes() == detail.tobytes())
    check("4b. frames stay quick all the while", max(t_c, slowest, slowest2) < FAST,
          "slowest frame %.2f s" % max(t_c, slowest, slowest2))
    check("4b. Cross again while it loads joins that read (one read)", count("detail start", reads) <= 1,
          "%d read(s) of the pull request, %s" % (count("detail start", reads),
                                                 "the first still going at Cross again" if inflight
                                                 else "none going at Cross again"))
    left, t_left = app.key(LEFT, "detail2-back")
    check("4b. Left then goes back to the same list", left.tobytes() == pulls.tobytes(), "%.2f s" % t_left)
    check("4. the list is not read again", count("list-open start") == 1)

    # 5. Left to Chats.
    home, t_home = app.key(LEFT, "chats-again")
    check("5. Left goes back to Chats as it was", home.tobytes() == chats.tobytes() and t_home < FAST,
          "%.2f s" % t_home)

    # 6. Right again: the kept list at once.
    reads = len(events())
    again, t_again = app.key(RIGHT, "pulls-again")
    if again.tobytes() != pulls.tobytes():
        frames, _, _ = app.idle(FAST, lambda image: image.tobytes() == pulls.tobytes())
        again = frames[-1]
    check("6. revisiting Pulls shows the kept list at once", again.tobytes() == pulls.tobytes()
          and t_again < FAST, "%.2f s" % t_again)
    check("6. revisiting Pulls reads nothing", len(events()) == reads, str(events()[reads:]))
    print("  revisit %.2f s" % t_again)
    app.proc.kill()

    # ---- Run 2 ----
    before = len(events())
    app = App("two")
    chats2, took = app.sign_in()
    check("7. Chats paints again for a fresh sign-in", took < FAST, "%.2f s" % took)
    loading2, t_right = app.key(RIGHT, "early-right")
    left2, t_left = app.key(LEFT, "early-left")
    # Left can land on the frame that runs Pulls' Loading (it finds the
    # warm-up under way and waits on it): that frame keeps the press and sets
    # frameSoon, so the client sends the next frame at once and Left works
    # there. One such frame at most, still within FAST all told.
    deferred = 0
    if left2.tobytes() != chats2.tobytes():
        left2, t_next = app.key(IDLE, "early-left-next")
        t_left += t_next
        deferred = 1
    check("7. Right then Left before the read finishes come back at once",
          max(t_right, t_left) < FAST, "Right %.2f s, Left %.2f s%s" % (
              t_right, t_left, " (Left kept for the next frame, which comes at once)" if deferred else ""))
    left_back = time.monotonic()
    check("7. Left is back on Chats", left2.tobytes() == chats2.tobytes(),
          "after %d follow-up frame(s)" % deferred)
    done = finished("list-open done", before)
    check("7. the read was still going after Left came back", not done or done[0] > left_back,
          "it finished %.2f s %s Left came back" % (abs(done[0] - left_back), "after" if done[0] > left_back
                                                  else "before") if done else "")
    frames, slowest, _ = app.idle(SLOW + 1.5)
    moved = [f for f in frames if header(f) != header(chats2) or bar(f) != bar(chats2)]
    landed = finished("list-open done", before)
    check("7. Chats stays put while the read finishes (no surprise tab change)", not moved and landed,
          "%d of %d idle frames left Chats, %s" % (
              len(moved), len(frames), "the read landed %.2f s after Left" % (landed[0] - left_back)
              if landed else "the read never landed"))
    check("7. idle frames stay quick while the read finishes", slowest < FAST, "slowest frame %.2f s" % slowest)
    check("7. the read ran once", count("list-open done", before) == 1
          and count("list-open start", before) == 1,
          "%d list read(s) started, %d finished" % (count("list-open start", before),
                                                   count("list-open done", before)))
    reads = len(events())
    kept, t_kept = app.key(RIGHT, "pulls-kept")
    if kept.tobytes() != pulls.tobytes():
        kept = settled(app, 1)[0]
    kept.save(work / "two-pulls.png")
    check("8. Right then shows the finished list at once", kept.tobytes() == pulls.tobytes()
          and t_kept < FAST, "%.2f s" % t_kept)
    check("8. with no second read", len(events()) == reads, str(events()[reads:]))
finally:
    for child in children:
        child.kill()
        child.wait()
    print("Screenshots and request log in", work)

failed = [name for name, ok, _ in results if not ok]
print("pulls_preload_check: %d of %d checks passed" % (len(results) - len(failed), len(results)))
sys.exit(1 if failed else 0)
