"""direct_fixture.py with a Pulls list as slow as a real T3 reading many
GitHub repositories, for pulls_speed_check.py. Synthetic data only, loopback
only.

pullRequests.list waits PULLS_COLD seconds (the host fan-out) unless T3 answered
the same request less than PULLS_SERVER_TTL seconds ago (T3's own list cache,
LIST_CACHE_TTL upstream), then PULLS_WARM. pullRequests.invalidate empties that
cache, as upstream's does. The first Closed list has one repository T3 could not
read (a partial answer); later ones are whole. pullRequests.detail waits
PULLS_DETAIL seconds (default PULLS_WARM) and answers for any row here.

When the file PULLS_FAIL names a state ("merged"), the next list read of that
state waits as usual, then fails with T3's operation failure ("GitHub did not
answer.") and the file is removed: one failure per write.

The server answers each connection on its own thread (as T3 does), so a slow
list never holds back Chats, a ticket or another read.

Logged to PULLS_LOG, one line each:
  "list <state> start"          a list read arrived
  "list <state> cold|warm"      it was answered
  "list <state> failed"         it was answered with a failure (PULLS_FAIL)
  "detail <number> start"       a pull request read arrived
  "detail <number>"             it was answered
  "invalidate"                  pullRequests.invalidate
PULLS_TIMES, if set, gets the same lines, each after its time.monotonic()
(the same clock as the check's) and a tab."""

import http.server
import json
import os
import runpy
import socketserver
import sys
import threading
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
LOG = os.environ["PULLS_LOG"]
TIMES = os.environ.get("PULLS_TIMES")
FAIL = os.environ.get("PULLS_FAIL")
COLD = float(os.environ.get("PULLS_COLD") or 11)
WARM = float(os.environ.get("PULLS_WARM") or 0.15)
TTL = float(os.environ.get("PULLS_SERVER_TTL") or 30)
DETAIL = float(os.environ.get("PULLS_DETAIL") or WARM)
lock = threading.Lock()


def note(line):
    with lock:
        with open(LOG, "a") as f:
            f.write(line + "\n")
        if TIMES:
            with open(TIMES, "a") as f:
                f.write("%.6f\t%s\n" % (time.monotonic(), line))


def pull(number, state, title):
    return {
        "projectId": "p",
        "repository": "studio/app",
        "host": "github.com",
        "provider": "github",
        "number": number,
        "title": title,
        "state": state,
        "labels": [],
        "author": {"login": "dev"},
        "checksState": "passing",
        "updatedAt": "2026-12-0%dT00:00:00Z" % (number % 9 + 1),
        "isDraft": False,
        "mergeability": "mergeable",
        "additions": number,
        "deletions": 1,
        "baseBranch": "main",
        "headBranch": "fix-%d" % number,
        "reviewDecision": "approved",
    }


ROWS = {
    "open": [pull(42, "open", "Improve controller support"), pull(41, "open", "Faster menus")],
    "closed": [pull(30, "closed", "Old radio fix"), pull(29, "closed", "Drop legacy saves")],
    "merged": [pull(20, "merged", "Map markers"), pull(19, "merged", "Phone themes")],
}
BY_NUMBER = {row["number"]: row for rows in ROWS.values() for row in rows}


def failing(state):
    """True once when PULLS_FAIL names this state (and removes it)."""
    if not FAIL:
        return False
    with lock:
        try:
            wanted = Path(FAIL).read_text().strip()
        except OSError:
            return False
        if wanted != state:
            return False
        Path(FAIL).unlink()
        return True


class Server(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True

    def __init__(self, address, handler):
        server = self

        class Slow(handler):
            def exit(self, packet, value):
                if isinstance(value, dict) and "__failure__" in value:
                    return {
                        "_tag": "Failure",
                        "cause": [{"_tag": "Fail", "error": value["__failure__"]}],
                    }
                return super().exit(packet, value)

            def rpc(self, packet):
                tag, args = packet["tag"], packet["payload"]
                if tag == "pullRequests.invalidate":
                    note("invalidate")
                    with lock:
                        server.answered.clear()
                    return None
                if tag == "pullRequests.detail":
                    number = args["number"]
                    note("detail %d start" % number)
                    time.sleep(DETAIL)
                    # direct_fixture.py answers #42: the same answer, this row's.
                    value = super().rpc({**packet, "payload": {**args, "number": 42}})
                    row = BY_NUMBER.get(number, {})
                    value = {**value, **row, "state": row.get("state", value["state"])}
                    note("detail %d" % number)
                    return value
                if tag != "pullRequests.list":
                    return super().rpc(packet)
                state = args["state"]
                note("list %s start" % state)
                key = json.dumps(args, sort_keys=True)
                with lock:
                    warm = time.monotonic() - server.answered.get(key, -1e9) < TTL
                time.sleep(WARM if warm else COLD)
                if failing(state):
                    note("list %s failed" % state)
                    return {"__failure__": {"_tag": "PullRequestOperationError",
                                            "operation": "list", "detail": "GitHub did not answer."}}
                rows = ROWS["open"] + ROWS["closed"] + ROWS["merged"] if state == "all" else ROWS[state]
                result = {
                    "viewers": {"github.com": "dev"},
                    "providers": [{"host": "github.com", "kind": "github", "searchesOnHost": True,
                                   "projectCount": 59, "configured": True, "detail": None}],
                    "entries": rows,
                    "errors": [],
                    "truncated": False,
                    "nextCursors": {},
                }
                with lock:
                    if state == "closed":
                        server.closed_reads += 1
                        if server.closed_reads == 1:
                            result["entries"] = rows[:1]
                            result["errors"] = [{"projectId": "q", "projectTitle": "tools",
                                                 "message": "studio/tools could not be read."}]
                    # T3 keeps a partial answer for no time (upstream timeToLive).
                    if result["errors"]:
                        server.answered.pop(key, None)
                    else:
                        server.answered[key] = time.monotonic()
                note("list %s %s" % (state, "warm" if warm else "cold"))
                return result

        server.answered = {}
        server.closed_reads = 0
        port = int(os.environ.get("T3_TEST_PORT", address[1]))
        super().__init__((address[0], port), Slow)


if __name__ == "__main__":
    http.server.HTTPServer = Server
    sys.argv[0] = str(HERE / "direct_fixture.py")
    runpy.run_path(sys.argv[0], run_name="__main__")
