"""direct_fixture.py with a slow WebSocket ticket and a slow Pulls list, for
pulls_preload_check.py. Synthetic data only, loopback only.

Every POST /api/auth/websocket-ticket/rpc waits PRELOAD_TICKET_DELAY seconds
before the usual ticket, and every pullRequests.list and pullRequests.detail
waits PRELOAD_PULLS_DELAY seconds before the usual answer. The server answers
each connection on its own thread, so a read that is held back never holds
back the chat list or another read.

Each request is logged to PRELOAD_LOG as "<monotonic seconds> <what> start"
when it arrives and "<monotonic seconds> <what> done" just before the answer,
where <what> is ticket, list-<state>, detail or shell."""

import http.server
import os
import runpy
import socketserver
import sys
import threading
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
LOG = os.environ["PRELOAD_LOG"]
TICKET = float(os.environ.get("PRELOAD_TICKET_DELAY") or 1.5)
PULLS = float(os.environ.get("PRELOAD_PULLS_DELAY") or 3)
TICKET_PATH = "/api/auth/websocket-ticket/rpc"
lock = threading.Lock()


def note(what):
    with lock, open(LOG, "a") as f:
        f.write("%.3f %s\n" % (time.monotonic(), what))


class Server(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True

    def __init__(self, address, handler):
        class Slow(handler):
            def do_POST(self):
                if self.path != TICKET_PATH:
                    return super().do_POST()
                note("ticket start")
                time.sleep(TICKET)
                note("ticket done")
                return super().do_POST()

            def do_GET(self):
                shell = self.path.startswith("/api/orchestration/shell?")
                if shell:
                    note("shell start")
                result = super().do_GET()
                if shell:
                    note("shell done")
                return result

            def rpc(self, packet):
                tag = packet["tag"]
                if tag == "pullRequests.list":
                    what = "list-%s" % packet["payload"].get("state")
                elif tag == "pullRequests.detail":
                    what = "detail"
                else:
                    return super().rpc(packet)
                note(what + " start")
                time.sleep(PULLS)
                result = super().rpc(packet)
                note(what + " done")
                return result

        port = int(os.environ.get("T3_TEST_PORT", address[1]))
        super().__init__((address[0], port), Slow)


if __name__ == "__main__":
    http.server.HTTPServer = Server
    sys.argv[0] = str(HERE / "direct_fixture.py")
    runpy.run_path(sys.argv[0], run_name="__main__")
