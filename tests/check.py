"""Run the real renderer against synthetic T3 responses."""

import os
import socket
import struct
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(os.environ["FRUITBASKET"]) / "sdk/layout"))
from phonekit.portrait import decode_frame as portrait

here = Path(__file__).resolve().parent
# The renderer of the build folder make runs these checks for (T3_RN_TEST,
# any B). make B=$TMPDIR/<folder> RN_NATIVE=1 check-reader also sets
# RN_NATIVE_TEST: that renderer sends the whole 512 x 1024 paint buffer and
# pictures go to native-preview/. make owned-check (RN_SETTLE=1, its own build
# folder) sets RN_SETTLE_TEST: the same checks on that folder's renderer (the
# owned layout keeps the 384 x 640 pictures). Without make: build/rn-test.
native = os.environ.get("RN_NATIVE_TEST")
settle = os.environ.get("RN_SETTLE_TEST")
binary = str(
    Path(
        native or settle or os.environ.get("T3_RN_TEST") or here.parent / "build/rn-test"
    ).resolve()
)
frame_bytes = 512 * 1024 if native else 384 * 640
# Pictures go next to the renderer.
shots = os.path.dirname(binary) + ("/native-preview/" if native else "/")
# The app keeps its fake saved sign-in in ./build/test-session.bin: it runs in
# a scratch folder of its own (never ./build), with the loopback fixture on a
# free port, so parallel runs and other build folders never meet.
work = tempfile.TemporaryDirectory(prefix="t3-check-")
build = work.name + "/build/"


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


os.environ.setdefault("T3_TEST_PORT", str(free_port()))
# A tab that reads its list shows Loading first and reads in the next frame,
# which the client sends at once: the renderer sends that frame itself here
# and hands back the list (driver.h). tabs_check.py checks Loading itself.
os.environ["T3_FOLLOW_SOON"] = "1"

def above_bar(raw):
    """The screen above the bottom bar (whose shared slot says Pulls or
    Issues, whichever was picked last)."""
    image = np.asarray(portrait(raw))
    return image[: len(image) * 9 // 10].tobytes()


def frame(seq, action, text=b"", scroll=0):
    keys = ["open", "up", "down", "left", "right", "", "draft", "cancel", "failed", "cross", "circle"]
    if scroll:
        keys[1:3] = ["pageUp", "pageDown"] if scroll == 2 else ["fastUp", "fastDown"]
    renderer.stdin.write(struct.pack("16s768s", keys[action].encode(), text))
    renderer.stdin.flush()
    raw = renderer.stdout.read(frame_bytes)
    assert len(raw) == frame_bytes
    return raw


if __name__ == "__main__":
    Path(shots).mkdir(parents=True, exist_ok=True)
    Path(build).mkdir()
    fixture = tempfile.TemporaryDirectory(dir=build)
    uploads = Path(fixture.name)
    (uploads / "notes.txt").write_bytes(b"Draft notes")
    (uploads / "0-link.txt").symlink_to("notes.txt")
    (uploads / "0-empty.txt").touch()
    (uploads / "0-large").write_bytes(bytes(2 * 1024 * 1024 + 1))
    Image.new("RGB", (9, 5), "cyan").save(uploads / "test.png")
    os.environ["T3_TEST_UPLOADS"] = fixture.name
    proxy = subprocess.Popen([sys.executable, here / "direct_fixture.py"], cwd=here)
    renderer = subprocess.Popen(
        [binary], stdin=subprocess.PIPE, stdout=subprocess.PIPE, cwd=work.name
    )
    try:
        time.sleep(0.3)
        assert proxy.poll() is None and renderer.poll() is None
        # Cross (9) opens the first chat: Right on the list switches tabs.
        # The last Left (3) twice on Chats stays put: Chats is the first tab.
        keys = [0, 2, 1, 9, 5, 1, 5] + [1] * 25 + [4, 3, 3, 3]
        offset = 0
        # B x 12 receives an excessive grant. The phone must stay on pairing
        # until A x 12 receives the exact requested scopes. The last Right
        # answers Not now to Remember this console.
        # Down (2) first each time: past Type with PS5 keyboard to the groups.
        for key in [0, 2] + [4, 2, 4] * 12 + [4] + [2] + [4, 4] * 12 + [4, 4]:
            offset += 1
            frame(offset, key)
        frames = [frame(offset + i + 1, key) for i, key in enumerate(keys)]
        for label, i in zip(
            ["threads", "messages", "updated", "history"], [0, 3, 4, -5]
        ):
            portrait(frames[i]).save(shots + label + ".png")
        # Linked PR counts on the right of the first two chats.
        chats = np.asarray(portrait(frames[0])).astype(int)
        h, w = chats.shape[:2]
        badges = chats[:h // 3, w * 2 // 3:]
        for rgb in ([0, 212, 146], [166, 132, 255]):
            assert np.count_nonzero(np.max(abs(badges - rgb), axis=2) < 38) > 5, rgb
        # The tab bar sits below the controller hints.
        assert np.any(np.all(chats[int(h * .93):int(h * .97), :w // 6] > 190, axis=2))
        r, g, b = np.asarray(portrait(frames[-5])).transpose(2, 0, 1)
        assert np.count_nonzero((r < 40) & (g > 215) & (b > 215)) > 3000
        assert frames[0] == frames[2] == frames[-3] != frames[1]
        assert frames[0] == frames[-2] == frames[-1]
        assert frames[3] != frames[4] == frames[-4]
        assert frames[5] == frames[6]
        assert frames[-5] != frames[4]
        print("Live updates, scroll, history and navigation passed")
        seq = offset + len(keys)

        def step(key, label=None, text=b"", scroll=0):
            global seq
            seq += 1
            raw = frame(seq, key, text, scroll)
            if label:
                portrait(raw).save(shots + label + ".png")
            return raw

        # R1 and L1 switch the main tabs from the list, and so do Right and
        # Left. Chats keeps its row; Chats is the first tab, so L1 and Left
        # stay put there (no wrap).
        pulls_tab = step(2, scroll=2)
        assert pulls_tab != frames[0]
        assert step(1, scroll=2) == frames[0]
        assert step(4) == pulls_tab and step(3) == frames[0]
        assert step(3) == frames[0] and step(1, scroll=2) == frames[0]
        # Up on the first chat focuses New thread (the blue button above
        # the rows), Up again the filter button in the header, where Up
        # stays. Down goes back the same way.
        new_thread = step(1, "new-thread-focus")
        header = step(1, "header-focus")
        assert len({frames[0], new_thread, header}) == 3
        assert step(1) == header
        assert step(2) == new_thread and step(2) == frames[0]
        # Cross on the filter button opens the filters once (a second press
        # would pick Search); Left closes them, back to the list.
        step(1)
        step(1)
        filters = step(9, "filters")
        assert filters not in (header, frames[0])
        assert step(3) == frames[0]
        # Left/Right on New thread or the header switch tabs too, and leave
        # them for the list.
        step(1)
        assert step(4) == pulls_tab and step(3) == frames[0]
        step(1)
        step(1)
        assert step(2, scroll=2) == pulls_tab and step(1, scroll=2) == frames[0]
        # Circle from New thread and the header goes back to the list.
        step(1)
        assert step(10) == frames[0]
        step(1)
        step(1)
        assert step(10) == frames[0]
        # Cross on New thread starts one: its project menu, once (Left goes
        # straight back to the list).
        step(1)
        draft_projects = step(9, "new-thread-cross")
        assert draft_projects not in (new_thread, filters, frames[0])
        assert step(3) == frames[0]
        # Filters (Up, Up, Cross), Down x 4 to Projects.
        step(1)
        step(1)
        assert step(9) == filters
        for _ in range(3):
            step(2)
        project_filter = step(2)
        projects = step(4, "projects")
        assert projects != frames[0]
        assert step(3) == project_filter
        assert step(4) == projects
        assert step(4) != frames[0]
        # Menus wrap: Up on the first item is the last, All chats / refresh.
        step(1)
        step(1)
        step(9)
        step(1)
        assert step(4) == frames[0]
        for _ in range(7):
            step(2)
        last = step(2, "last")
        assert last != frames[0]
        # Down on the last chat focuses the bottom bar (on Chats) instead of
        # wrapping. There Down stays, Left stops at Chats, and Up or Circle
        # go back to the row it came from.
        bar = step(2, "bar-focus")
        assert bar != last
        assert step(2) == bar and step(3) == bar
        assert step(1) == last
        assert step(2) == bar and step(10) == last
        for _ in range(7):
            step(1)
        assert step(1) == frames[0]
        assert frames[4] != frames[5]
        for key in (1, 1, 9):
            step(key)
        step(4, "search")
        result = step(6, "filtered", b"Phone layout")
        assert result != frames[0]
        for key in (1, 1, 9):
            step(key)
        for _ in range(5):
            step(2)
        assert step(4) == frames[0]
        # Cross opens the chat (Right on the list would switch tabs).
        chat = step(9)
        menu = step(4, "actions")
        assert menu != chat
        for _ in range(3):
            diff_action = step(2)
        assert step(4, "thread-diff") != diff_action and step(3) == diff_action
        files_action = step(2)
        root = step(4, "workspace")
        folder = step(4, "directory")
        document = step(4, "workspace-file")
        assert (
            len({files_action, root, folder, document, step(4, "workspace-next")}) == 5
        )
        assert step(3) == folder and step(3) == root and step(3) == files_action
        assert step(3) == chat and step(4) == menu
        print("Thread diff, workspace browsing and paged file passed")
        for _ in range(5):
            step(2)
        shell = step(4, "terminal")
        step(4)
        step(2)
        step(4)
        step(6, "command-review", b"echo fixture")
        step(4)
        step(2)
        output = step(4, "terminal-output")
        assert output != shell and step(5) == output
        for key in (4, 2, 2, 4, 2):
            step(key)
        assert step(4) == output
        step(3)
        step(3)
        assert step(4) == menu
        for _ in range(6):
            step(2)
        files = step(4, "attachments")
        first = step(4, "markdown-file")
        following = step(4, "markdown-file-next")
        # The last part stays put: Left is the way back.
        assert following != first and step(4) == following
        assert step(3) == files
        step(2)
        image = step(4, "image-file")
        r, g, b = np.asarray(portrait(image)).transpose(2, 0, 1)
        assert np.count_nonzero((r < 40) & (g > 215) & (b > 215)) > 20000
        step(3)
        step(3)
        step(3)
        assert step(4) == menu
        print("Attachment list, paginated Markdown and image preview passed")
        step(2)
        step(2)
        expanded = step(4, "expanded")
        assert expanded != chat
        step(4)
        step(2)
        step(2)
        assert step(4) == chat
        step(4)
        step(4)
        assert step(7) == chat
        step(4)
        step(4)
        step(8, "keyboard")
        for key in [2, 2, 2, 4, 4]:
            typed = step(key)
        # Left with text shows the preview first, then Left again drops it.
        draft = step(3, "pad-left")
        assert draft not in (typed, chat)
        assert step(3) == chat
        # Done shows the same preview.
        step(4)
        step(4)
        step(8)
        for key in [2, 2, 2, 4, 4]:
            step(key)
        step(2, scroll=2)
        step(1, scroll=2)
        assert step(4) == draft
        assert step(3) == chat
        step(4)
        step(4)
        assert step(7) == chat
        step(4)
        for _ in range(7):
            step(2)
        picker = step(4, "models")
        assert picker != chat
        assert step(2) != picker
        previous = chat
        chat = step(4, "chosen")
        assert chat != previous
        assert step(5) == chat
        step(4)
        step(4)
        preview = step(6, "draft", b"Hello from the phone")
        cancel = step(4, "confirm")
        # Left on the confirmation goes back to the preview, not out.
        assert step(3) == preview and step(4) == cancel
        assert step(4) == chat
        step(4)
        step(4)
        assert step(6, text=b"Hello from the phone") == preview
        assert step(4) == cancel
        step(2)
        step(2)
        step(4)
        assert step(7) == preview
        assert step(4) == cancel
        assert step(2, scroll=2) == cancel
        # Up on Cancel stays on Cancel: the actions sit below it.
        assert step(1) == cancel
        for _ in range(3):
            step(2)
        picker = step(4, "upload-picker")
        attached = step(4, "upload-review")
        assert attached not in (preview, picker)
        step(4)
        for _ in range(3):
            step(2)
        assert step(4) == preview
        step(4)
        for _ in range(3):
            step(2)
        assert step(4) == picker
        assert step(4) == attached
        (uploads / "notes.txt").write_bytes(b"Changed data")
        step(4)
        step(2)
        sent = step(4, "sent")
        assert frame(seq, 5) == sent
        assert sent != chat and sent == step(5)
        step(4)
        request = step(2)
        review = step(4, "review")
        # Left from the request returns to Thread actions on the same row.
        assert step(3) == request
        assert step(4) == review
        step(4)
        step(2)
        step(2, "allow")
        approved = step(4, "approved")
        assert frame(seq, 5) == approved
        assert approved != sent and approved == step(5)
        print("Draft, cancel, simulated send and one-time approval passed")
        home = step(3)
        # Up, Up: New thread, then the header's filter button; Down, Down back.
        assert step(1) == new_thread and step(1) == header
        assert step(2) == new_thread and step(2) == home
        # R1 to Pulls, R1 to Usage; R1 or Right past Usage, the last list,
        # opens Settings, where R1 stays and L1 comes back (no wrap to
        # Chats). L1 and Left walk back.
        tab_refs = [step(2, scroll=2) for _ in range(2)]
        assert len({home, *tab_refs}) == 3
        past_usage = step(2, scroll=2)
        assert past_usage not in (home, *tab_refs) and step(2, scroll=2) == past_usage
        assert step(1, scroll=2) == tab_refs[1]
        assert step(4) == past_usage and step(1, scroll=2) == tab_refs[1]
        assert step(1, scroll=2) == tab_refs[0] and step(3) == home

        # The bar: Down past the last chat (Down stays there). Right walks
        # Chats, Pulls, Usage, Settings and stops on Settings, Left walks
        # back and stops on Chats: Right never opens anything there.
        for _ in range(8):
            step(2)
        rows_last = step(10)
        assert rows_last == step(10)
        items = [step(2, "navigation")] + [step(4) for _ in range(3)]
        assert len(set(items)) == 4 and rows_last not in items
        assert step(4) == items[-1] and step(2) == items[-1]
        for item in reversed(items[:-1]):
            assert step(3) == item
        assert step(3) == items[0] and step(1) == rows_last

        # Cross opens Pulls and Usage: each the same list R1 shows, so the
        # press ran once (twice would open the first row). L1 back to Chats:
        # on the row it was left on.
        step(2)
        step(4)
        assert step(9) == tab_refs[0]
        assert step(1, scroll=2) == rows_last
        step(2)
        step(4)
        step(4)
        assert step(9) == tab_refs[1]
        assert step(1, scroll=2) == tab_refs[0] and step(1, scroll=2) == rows_last
        # Settings with Cross, once: Left goes straight back to the list (a
        # second press would be inside the menu).
        step(2)
        for _ in range(3):
            step(4)
        assert step(9, "settings-cross") not in (*tab_refs, rows_last)
        assert step(3) == rows_last
        # Cross on the active tab (Chats) reads it again from the top.
        step(2)
        step(4)
        step(3)
        assert step(9) == home
        print("Bottom bar: Left/Right move and stop at the ends, Down stays, Up and Circle return, Cross opens once")
        # Chats, Pulls, Usage: R1 twice.
        step(2, scroll=2)
        usage = step(2, "usage", scroll=2)
        assert usage != home
        # A pricing notice leaves room for one provider. Keep selection visible.
        second_provider = step(2, "usage-second")
        pixels = np.asarray(portrait(second_provider)).astype(int)
        rows = pixels[len(pixels)//2:len(pixels)*4//5]
        assert np.count_nonzero(np.max(abs(rows - [36,57,86]), axis=2) < 10) > 1000
        assert step(1) == usage
        step(1)
        step(4)
        tokens = step(9, "usage-tokens")
        assert tokens != usage
        step(1)
        step(4)
        step(4)
        limits = step(9, "usage-limits")
        assert limits not in (usage, tokens)
        step(1)
        assert step(9) == usage
        # Right past Usage, the last list, opens Settings (as R1): R1 stays,
        # L1 comes back to Usage on the same row. Cross on a provider opens
        # its models.
        on_settings = step(4, "usage-settings")
        assert on_settings != usage and step(2, scroll=2) == on_settings
        assert step(1, scroll=2) == usage
        assert step(9, "usage-models") != usage
        assert step(3) == usage
        # The period chip (Up, Right x 3, Cross): Last 30 days.
        step(1)
        for _ in range(3):
            step(4)
        step(9)
        step(2)
        month = step(4, "usage-month")
        assert month != usage
        # Each tab keeps its list, row and period: R1 opens Settings, L1
        # comes back to Usage as it was.
        assert step(2, scroll=2) == on_settings
        assert step(1, scroll=2) == month
        step(1, scroll=2)
        assert step(1, scroll=2) == home
        second = step(2)
        assert second != home
        step(2, scroll=2)
        assert step(2, scroll=2) == month
        step(3)
        assert step(3) == second
        # In the bar, L1/R1 switch tabs at once, like on the list. (Cross on
        # the active Chats reads it from the top: the first row again.)
        for _ in range(7):
            step(2)
        step(2)
        step(2, scroll=2)
        assert step(2, scroll=2) == month
        assert step(1, scroll=2) != month
        step(1, scroll=2)
        step(2)
        assert step(9) == home
        print("Shoulder switching, retained selection and Usage period passed")
        # Issues shares Pulls' slot: R1 to Pulls, Up to the chips, Up to the
        # header picker, Cross opens Pulls / Issues, Down, Right picks Issues.
        step(2, scroll=2)
        step(1)
        step(1, "picker-focus")
        picker = step(9, "picker")
        step(2)
        issues = step(4, "issues")
        assert issues != picker
        # Cross opens the issue (once: a second press would be its actions).
        detail = step(9, "issue-detail")
        assert detail != issues
        actions = step(4, "issue-actions")
        step(4)
        preview = step(6, "comment-preview", b"**Works**")
        confirm = step(4, "comment-confirm")
        assert step(4) == detail
        assert step(4) == actions
        step(4)
        assert step(6, text=b"**Works**") == preview
        assert step(4) == confirm
        step(2)
        posted = step(4, "comment-posted")
        assert posted != detail and posted == frame(seq, 5)
        step(4)
        step(2)
        assert step(4, "comment-body") != posted
        step(4)
        step(2)
        step(2)
        step(4, "issue-states")
        step(4, "issue-confirm")
        step(2)
        changed = step(4, "issue-completed")
        assert changed != detail
        assert step(3) == issues
        # Issues' filters (Up to the chips, Cross on Filters), Down to Closed.
        step(1)
        step(9)
        step(2)
        assert step(4, "closed") != issues
        # The slot keeps Issues: L1 to Chats (as it was, with Issues in the
        # bar) and R1 come back to it.
        closed = step(5)
        chats_issues = step(1, scroll=2)
        assert above_bar(chats_issues) == above_bar(home) and chats_issues != home
        assert step(2, scroll=2) == closed
        # Back to Pulls with the picker (Up, Up, Cross: it opens on the list
        # shown, Issues; Up to Pull requests, Right): the Pulls it kept.
        for key in (1, 1, 9, 1):
            step(key)
        pulls = step(4, "pulls")
        assert pulls not in (closed, issues)
        step(1)
        step(4)
        step(4)
        step(4, "pulls-labels")
        step(4, "pulls-author")
        step(4)
        assert step(9) == pulls
        pr = step(9, "pull-detail")
        assert pulls != home and pr != pulls
        step(4)
        step(2)
        assert step(4, "discussion") != pr
        step(4)
        step(2)
        step(2)
        assert step(4, "changes") != pr
        assert step(3) == pulls
        assert step(9) == pr
        for action, body in [(0, b"PR feedback"), (3, b"Review feedback")]:
            step(4)
            for _ in range(action):
                step(2)
            step(4)
            step(6, text=body)
            step(4)
            step(2)
            saved = step(4, "pr-posted-" + str(action))
            assert saved != pr

        def pr_action(index):
            step(4)
            for _ in range(index):
                step(2)
            return step(4)

        def post_feedback(body):
            step(6, text=body)
            step(4)
            step(2)
            assert step(4) == saved

        pr_action(1)
        pr_action(4)
        post_feedback(b"Thread feedback")
        pr_action(2)
        pr_action(0)
        step(2)
        step(4, "inline-editor")
        post_feedback(b"Inline feedback")
        pr_action(4)
        step(4, "merge-confirm")
        assert step(4) == saved
        pr_action(4)
        step(4)
        step(2)
        merged = step(4, "merged")
        assert merged not in (saved, pr)
        step(4)
        assert step(3) == merged
        print(
            "Provider usage, issue states, PR discussion, inline review, replies and merge passed"
        )
        assert step(3) == pulls
        assert step(1, scroll=2) == home
        # Down past the last chat (the ninth) to the bar, Right x 3 to
        # Settings.
        for _ in range(9):
            step(2)
        for _ in range(2):
            step(4)
        step(4, label="settings-focus")
        settings = step(9, "settings")
        assert settings != home
        for _ in range(4):
            step(2)
        assert step(4, "providers") != settings
        step(3)
        step(2)
        step(4, "connection")
        step(3)
        step(2)
        # Remember this console: Off (checked), Lock with a local code. Stay
        # signed in is not offered for this fixture's Bearer session.
        assert step(4, "remember-menu") != settings
        step(2)
        step(4, "save-sign-in")
        for key in ([2] + [4, 4] * 12 + [4]) * 2:
            step(key)
        saved = Path(build, "test-session.bin")
        assert saved.exists() and b"fixture" not in saved.read_bytes()
        renderer.terminate()
        renderer.wait()
        renderer = subprocess.Popen(
            [binary], stdin=subprocess.PIPE, stdout=subprocess.PIPE, cwd=work.name
        )
        assert step(0, "unlock") != home
        for key in [2] + [4, 4] * 12:
            step(key)
        assert step(4, "restored") == home
        print("Encrypted sign-in restored in fresh process")

        def start_draft():
            # Up on the first chat to New thread, Cross.
            step(1)
            assert step(9, "new-project") != home
            step(2)
            providers = step(4, "new-provider")
            models = step(4, "new-model")
            assert providers != models and step(3) == providers
            assert step(4) == models
            step(2)
            step(4, "new-editor")
            return step(6, "new-review", b"Fixture launch")

        first = start_draft()
        step(4)
        assert step(4) == home
        assert start_draft() == first
        confirm = step(4, "new-confirm")
        step(2)
        step(2)
        step(4)
        assert step(7) == first
        assert step(4) == confirm
        for _ in range(3):
            step(2)
        step(4)
        step(2)
        assert step(4, "image-review") != first
        step(4)
        step(2)
        created = step(4, "created")
        assert created != home and created == frame(seq, 5) == step(5)
        assert step(3, "created-home") != home
        assert step(9) == created
        print("Attachment removal, text snapshot and new-thread PNG upload passed")
        print("Workspace tabs, draft cancellation, edit and single launch passed")
        # Cross opens a row on the list (padCross: Right switches tabs
        # there); in chats and menus Cross is Right.
        out = step(3)
        inside = step(9, "cross-open")
        assert inside != out and step(3) == out and step(9) == inside
        # Cross counts once wherever it lands, matching a single Right: the
        # thread's actions, a menu's highlighted row (Write a message), the
        # way back from history and a submenu on the list's filters.
        actions = step(9, "cross-actions")
        assert actions != inside and step(3) == inside and step(4) == actions
        write = step(4)
        assert write != actions and step(7) == inside
        step(9)
        assert step(9, "cross-write") == write and step(7) == inside
        # Up leaves live follow. Cross then only returns to the latest reply,
        # with no actions menu on top.
        step(1)
        assert step(9) == inside
        step(1)
        assert step(4) == inside
        assert step(3) == out
        # The list's filters: Up to New thread, Up to the filter button, Cross.
        step(1)
        step(1)
        menu = step(9)
        for _ in range(4):
            step(2)
        submenu = step(9, "cross-submenu")
        assert submenu != menu
        highlighted = step(3)
        assert step(4) == submenu and step(3) == highlighted
        step(3)
        assert step(9) == inside
        print("Cross opens the selection once, in rows, menus and history")
        # Chats, the bar's Settings (Down to the bar, Right x 3, Cross), then
        # Up to the last item, Sign out, and its confirmation (Cancel first,
        # Down, Right).
        # (Ten chats now, with the one created.)
        step(3)
        for _ in range(10):
            step(2)
        for _ in range(3):
            step(4)
        for key in (9, 1, 4, 1, 2, 4):
            step(key)
        assert not saved.exists()
        print("Sign-out cleared the saved session")
    finally:
        for child in [proxy, renderer]:
            child.terminate()
            child.wait()
        fixture.cleanup()
        work.cleanup()
