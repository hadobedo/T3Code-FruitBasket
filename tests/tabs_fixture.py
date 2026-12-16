"""direct_fixture.py with Pulls lists that fail the ways a real T3 can, for
tabs_check.py. Synthetic data only, loopback only. pullRequests.list answers,
in turn: a dropped connection for the read Pulls starts by itself behind
Chats (ahead.js), a dropped connection again (Connection lost), T3's typed
failure for a host it can't read (with its empty listResult), an empty list
with no repositories, then the usual one pull request. The first two pullRequests.detail
reads are T3's operation failure. Every list, detail and chat list read is logged, one line
each, to T3_TABS_LOG (a chat list read with the time it came in). T3_TABS_DELAY (seconds, default 0) holds every list answer back
that long, like a slow T3 host."""

import http.server
import os
import runpy
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
LOG = os.environ["T3_TABS_LOG"]
DELAY = float(os.environ.get("T3_TABS_DELAY") or 0)
EMPTY = {
    "viewers": {},
    "providers": [],
    "entries": [],
    "errors": [],
    "truncated": False,
    "nextCursors": {},
}


def note(line):
    with open(LOG, "a") as f:
        f.write(line + "\n")


class Server(http.server.HTTPServer):
    def __init__(self, address, handler):
        server = self

        class Tabs(handler):
            def do_GET(self):
                if self.path.startswith("/api/orchestration/shell?"):
                    # When: tabs_check.py tells Chats' live refresh apart.
                    note("shell %.3f" % time.monotonic())
                return super().do_GET()

            def exit(self, packet, value):
                if isinstance(value, dict) and "__failure__" in value:
                    return {
                        "_tag": "Failure",
                        "cause": [{"_tag": "Fail", "error": value["__failure__"]}],
                    }
                return super().exit(packet, value)

            def rpc(self, packet):
                tag = packet["tag"]
                if tag.endswith(".list"):
                    time.sleep(DELAY)
                if tag == "issues.list":
                    note("issues")
                if tag == "pullRequests.list":
                    server.lists += 1
                    note("list %d" % server.lists)
                    if server.lists <= 2:
                        raise ConnectionAbortedError("fixture: drop the list")
                    if server.lists == 3:
                        return {
                            "__failure__": {
                                "_tag": "PullRequestUnavailableError",
                                "reason": "cli-unauthenticated",
                                "requirement": "Sign in to GitHub on the T3 PC.",
                                "listResult": EMPTY,
                            }
                        }
                    if server.lists == 4:
                        return EMPTY
                if tag == "pullRequests.detail":
                    server.details += 1
                    note("detail %d" % server.details)
                    if server.details <= 2:
                        return {
                            "__failure__": {
                                "_tag": "PullRequestOperationError",
                                "operation": "detail",
                                "detail": "GitHub did not answer.",
                            }
                        }
                return super().rpc(packet)

        server.lists = server.details = 0
        port = int(os.environ.get("T3_TEST_PORT", address[1]))
        super().__init__((address[0], port), Tabs)

    def handle_error(self, request, client_address):
        if sys.exc_info()[0] is not ConnectionAbortedError:
            super().handle_error(request, client_address)


if __name__ == "__main__":
    http.server.HTTPServer = Server
    sys.argv[0] = str(HERE / "direct_fixture.py")
    runpy.run_path(sys.argv[0], run_name="__main__")
