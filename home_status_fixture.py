"""direct_fixture.py with a shell of everyday thread statuses: idle chats
(with and without background work the agent waits on), every run status, a
pending approval and an open question. Synthetic data only, loopback only.
Everything else (pairing, Stay signed in, renewal) is direct_fixture.py,
unchanged: this only swaps the server class it starts."""

import http.server
import os
import runpy
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
PROJECTS = [
    {"id": "p", "title": "FruitBasket", "workspaceRoot": "/work/fruitbasket"},
    {"id": "q", "title": "Canvas", "workspaceRoot": "/work/canvas"},
]


def thread(n, title, status, **extra):
    stamp = "2026-12-%02dT1%d:00:00.000Z" % (14 - n // 6, n % 10)
    return {
        "id": "status-%d" % n,
        "projectId": "q" if n % 2 else "p",
        "title": title,
        "status": status,
        "providerInstanceId": "codex",
        "modelSelection": {"instanceId": "codex", "model": "gpt-6"},
        "runtimeMode": "approval-required",
        "interactionMode": "default",
        "branch": None,
        "worktreePath": None,
        "latestRunId": None if status == "idle" and n == 0 else "run-%d" % n,
        "activeRunId": None,
        "pendingRuntimeRequest": None,
        "hasActionableProposedPlan": False,
        "lineage": {"relationshipToParent": None},
        "itemCount": 12,
        "visibleItemCount": 12,
        "archivedAt": None,
        "deletedAt": None,
        "createdAt": "2026-12-01T09:00:00.000Z",
        "updatedAt": stamp,
        **extra,
    }


def command(task, **extra):
    return {"kind": "command", "taskId": task, "description": "npm run dev", **extra}


THREADS = [
    thread(0, "Fresh idle chat", "idle"),
    thread(1, "Idle after a finished run", "idle"),
    thread(
        2,
        "Idle, waiting on a build it started",
        "idle",
        pendingBackgroundTasks=[command("build", awaited=True)],
    ),
    thread(
        3,
        "Idle, dev server left running",
        "idle",
        pendingBackgroundTasks=[command("dev")],
    ),
    thread(
        4,
        "Idle, subagent still working",
        "idle",
        pendingBackgroundTasks=[{"kind": "subagent", "taskId": "sub"}],
        runningSubagentCount=1,
    ),
    thread(
        5,
        "Idle, needs you to sign in",
        "idle",
        pendingBackgroundTasks=[
            command(
                "login",
                awaited=True,
                needsUserAction=True,
                needsUserActionAt="2026-12-14T10:00:00.000Z",
            )
        ],
    ),
    *[
        thread(6 + i, "Run " + status.replace("_", " "), status)
        for i, status in enumerate(
            [
                "preparing",
                "queued",
                "starting",
                "running",
                "waiting",
                "completed",
                "interrupted",
                "failed",
                "cancelled",
                "rolled_back",
            ]
        )
    ],
    thread(
        16,
        "Approval pending",
        "waiting",
        hasPendingApprovals=True,
        pendingRuntimeRequest={
            "id": "approve",
            "kind": "command_approval",
            "createdAt": "2026-12-14T10:00:00.000Z",
        },
    ),
    thread(
        17,
        "Question for you",
        "waiting",
        hasPendingUserInput=True,
        pendingRuntimeRequest={
            "id": "ask",
            "kind": "user_input",
            "createdAt": "2026-12-14T10:00:00.000Z",
        },
    ),
]
for t in THREADS:
    if t["status"] in ("running", "waiting", "starting", "queued", "preparing"):
        t["activeRunId"] = t["latestRunId"]
        t["activityRunStatus"] = t["status"]


class Server(http.server.HTTPServer):
    def __init__(self, address, handler):
        class Statuses(handler):
            def do_GET(self):
                if not self.path.startswith("/api/orchestration/shell?"):
                    return super().do_GET()
                if not self.revoked():
                    self.auth()
                    self.reply(
                        {
                            "environment": {"name": "studio-pc"},
                            "projects": PROJECTS,
                            "threads": THREADS,
                        }
                    )

        # Older direct_fixture.py copies always listen on 43774.
        port = int(os.environ.get("T3_TEST_PORT", address[1]))
        super().__init__((address[0], port), Statuses)


if __name__ == "__main__":
    http.server.HTTPServer = Server
    sys.argv[0] = str(HERE / "direct_fixture.py")
    runpy.run_path(sys.argv[0], run_name="__main__")
