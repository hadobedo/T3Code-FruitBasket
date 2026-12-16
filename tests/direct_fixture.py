"""Loopback T3 fixture. No live endpoints, pairing grants or external network."""

import base64
from datetime import date, timedelta
import hashlib
import io
import json
import os
import struct
import urllib.parse
from http.server import BaseHTTPRequestHandler, HTTPServer

from PIL import Image

PR_REF = {
    "projectId": "p",
    "host": "github.com",
    "repository": "studio/app",
    "number": 42,
}


def links(state, count):
    return [{"number": n, "host": "github.com", "repository": "studio/app",
             "url": f"https://github.com/studio/app/pull/{n}", "stack": None,
             "linkedAt": "2026-12-01T00:00:00Z", "source": "manual",
             "snapshot": {"state": state, "headBranch": f"feature-{n}", "baseBranch": "main"}}
            for n in range(1, count + 1)]


class T3(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, data):
        settled = os.environ.get("T3_TEST_SETTLED")
        if settled and self.path.startswith("/api/orchestration/shell?") and os.path.exists(settled):
            data["threads"][0]["settledOverride"] = "settled"
        raw = json.dumps(data).encode()
        self.send_response(200)
        if "bounded" not in self.path:
            self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def revoked(self):
        # session_check.py creates this file to act as T3 after the client was
        # revoked or its session expired: every bearer request gets 401.
        flag = os.environ.get("T3_TEST_REVOKED")
        if "Authorization" not in self.headers or not flag or not os.path.exists(flag):
            return False
        self.send_response(401)
        self.send_header("Content-Length", "0")
        self.end_headers()
        return True

    def auth(self):
        if self.server.dpop:
            # T3_TEST_DPOP=1: a T3 that binds sessions to the device key. The
            # proofs themselves are checked against upstream code by
            # signin_fixture_test.cpp; here only their presence.
            scheme, token = self.headers["Authorization"].split(" ")
            assert scheme == "DPoP" and token == self.server.token
            assert self.headers["DPoP"].count(".") == 2
        else:
            assert self.headers["Authorization"] == "Bearer fixture"
        assert self.headers["x-t3-orchestration-protocol"] == "2"

    def renewal(self, data):
        # Renewal trades the current (or an older) token of the same session.
        assert self.server.dpop and self.headers["DPoP"].count(".") == 2
        assert "scope" not in data and data["subject_token"][0].startswith("fixture-dpop-")
        flag = os.environ.get("T3_TEST_REVOKED")
        if flag and os.path.exists(flag):
            raw = b'{"code":"auth_invalid","reason":"invalid_credential","credentialFailureReason":"session_revoked"}'
            self.send_response(401)
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)
            return
        self.server.renewals += 1
        self.server.token = "fixture-dpop-%d" % self.server.renewals
        self.reply(
            {
                "access_token": self.server.token,
                "issued_token_type": "urn:ietf:params:oauth:token-type:access_token",
                "token_type": "DPoP",
                "expires_in": 3600,
                "scope": self.server.scope,
            }
        )

    def do_POST(self):
        if self.revoked():
            return
        if self.path.startswith("/api/attachments/upload/"):
            assert "Authorization" not in self.headers
            name = self.server.pending["name"]
            assert self.path == "/api/attachments/upload/" + name
            assert self.headers["Content-Type"] == self.server.pending["mimeType"]
            assert (
                self.rfile.read(int(self.headers["Content-Length"]))
                == self.server.expected
            )
            self.server.uploaded = dict(self.server.pending, id="id-" + name)
            self.send_response(204)
            self.end_headers()
            return
        if self.path == "/api/pull-requests/diff":
            self.auth()
            assert self.headers["Content-Type"] == "application/json"
            assert (
                json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                == PR_REF
            )
            self.reply(
                {
                    "patch": "diff --git a/app.js b/app.js\n--- a/app.js\n+++ b/app.js\n@@ -1 +1 @@\n-before\n+after",
                    "truncated": False,
                    "nextCursor": None,
                }
            )
            return
        if self.path == "/oauth/token":
            data = urllib.parse.parse_qs(
                self.rfile.read(int(self.headers["Content-Length"])).decode()
            )
            if data["subject_token_type"] == [
                "urn:ietf:params:oauth:token-type:access_token"
            ]:
                return self.renewal(data)
            assert data["subject_token"] in (["A" * 12], ["B" * 12])
            extra = " settings:write" if data["subject_token"] == ["B" * 12] else ""
            base = "orchestration:read orchestration:operate diagnostics:read source-control:write"
            assert data["scope"] in (
                [base],
                [base + " filesystem:read terminal:read terminal:operate"],
            )
            # The app always offers a proof; older T3 ignores it and
            # issues Bearer, which is what this fixture does by default.
            assert self.headers["DPoP"].count(".") == 2
            dpop = self.server.dpop and not extra
            if dpop:
                self.server.renewals = 0
                self.server.token = "fixture-dpop-0"
                self.server.scope = data["scope"][0]
            self.reply(
                {
                    "access_token": "wrong" if extra else self.server.token if dpop else "fixture",
                    "token_type": "DPoP" if dpop else "Bearer",
                    "expires_in": 3600,
                    "scope": data["scope"][0] + extra,
                }
            )
        else:
            self.auth()
            assert self.path == "/api/auth/websocket-ticket/rpc"
            self.reply({"ticket": "sample ticket"})

    def do_GET(self):
        if self.revoked():
            return
        if self.path == "/api/assets/test/readme.md":
            assert "Authorization" not in self.headers
            body = (
                b"# Notes\n| Key | Value |\n| --- | --- |\n| Type | Text |\n---\n- [x] Done\n"
                + b"details\n" * 400
            )
            self.send_response(200)
            self.send_header("Content-Type", "text/markdown")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if self.path == "/api/assets/test/flag.png":
            assert "Authorization" not in self.headers
            png = io.BytesIO()
            Image.new("RGB", (100, 64), "cyan").save(png, "PNG")
            self.send_response(200)
            self.send_header("Content-Type", "image/png")
            self.send_header("Content-Length", str(png.tell()))
            self.end_headers()
            self.wfile.write(png.getvalue())
            return
        if self.path.startswith("/ws?"):
            self.operation()
            return
        self.auth()
        if self.path.startswith("/api/orchestration/shell?"):
            self.reply(
                {
                    "environment": {"name": "studio-archlinux-pc"},
                    "projects": [
                        {"id": "p", "title": "FruitBasket"},
                        {"id": "q", "title": "Canvas"},
                    ],
                    "threads": [
                        {
                            "id": "first:1",
                            "title": "Phone layout",
                            "pullRequests": links("open", 4),
                            "pinnedAt": "2026-12-01",
                            "modelSelection": {"model": "gpt-6", "provider": "codex"},
                            "status": "running",
                            "projectId": "p",
                            "updatedAt": "2026-12-01",
                        },
                        {
                            "id": "next",
                            "title": "Release checklist",
                            "pullRequests": links("merged", 13),
                            "modelSelection": {"instanceId": "claudeAgent", "model": "sonnet"},
                            "projectId": "q",
                            "pendingRuntimeRequest": {"id": "demo"},
                        },
                        {
                            "id": "third",
                            "title": "Verify that very long titles wrap and truncate after the second line without hiding the next chat",
                            "projectId": "p",
                            "status": "failed",
                        },
                        *[
                            {
                                "id": str(i),
                                "title": title,
                                "projectId": "q" if i % 2 else "p",
                            }
                            for i, title in enumerate(
                                [
                                    "Keyboard focus",
                                    "Music controls",
                                    "Thread history",
                                    "Build notes",
                                    "Audio checks",
                                    "List navigation",
                                ]
                            )
                        ],
                    ],
                }
            )
            return
        if self.server.created:
            tid = urllib.parse.quote(self.server.created, safe="")
            if (
                self.path
                == f"/api/orchestration/threads/{tid}/bounded?deferWork=1&pruneOffWindowMessages=1"
            ):
                self.reply(
                    {
                        "items": [
                            {"item": {"type": "user_message", "text": "Fixture launch"}}
                        ]
                    }
                )
                return
        prefix = "/api/orchestration/threads/first%3A1/"
        if self.path == prefix + "history?cursor=old&view=conversation":
            self.reply(
                {
                    "items": [
                        {
                            "item": {
                                "type": "user_message",
                                "text": "Oldest message\n![flag.png](t3-context://v1/image/flag)",
                                "attachments": [
                                    {
                                        "type": "image",
                                        "name": "flag.png",
                                        "id": "flag",
                                        "mimeType": "image/png",
                                        "sizeBytes": 200,
                                    }
                                ],
                            }
                        }
                    ]
                }
            )
            return
        assert self.path == prefix + "bounded?deferWork=1&pruneOffWindowMessages=1"
        # fold_check.py: the first chat's page from a JSON file instead.
        if os.environ.get("T3_TEST_THREAD"):
            with open(os.environ["T3_TEST_THREAD"]) as f:
                self.reply(json.load(f))
            return
        s = self.server
        s.reads += 1
        items = [
            {
                "type": "user_message",
                "text": "Can you check this?",
                "attachments": [
                    {
                        "type": "image",
                        "name": "flag.png",
                        "id": "flag",
                        "mimeType": "image/png",
                        "sizeBytes": 200,
                    },
                    {
                        "type": "file",
                        "name": "readme.md",
                        "id": "readme",
                        "mimeType": "text/markdown",
                        "sizeBytes": 3268,
                    },
                ],
                "startedAt": "2026-12-01T20:12:00Z",
            },
            {
                "type": "assistant_message",
                "text": "## Results\n" + "Testing **markdown** and history. " * 9,
            },
            {"type": "file_search", "title": "README.md"},
            {"type": "command_execution", "exitCode": 0},
            {
                "type": "assistant_message",
                "text": "Working" if s.reads == 1 else "Ready for review.",
            },
        ]
        requests = []
        if not s.approved:
            items.append(
                {
                    "type": "approval_request",
                    "requestKind": "file-read",
                    "requestId": "demo",
                    "prompt": "Read README.md",
                }
            )
            requests.append(
                {
                    "id": "demo",
                    "kind": "file-read",
                    "status": "pending",
                    "responseCapability": {"type": "live"},
                }
            )
        if s.sent:
            items.append({"type": "user_message", "text": s.sent})
        self.reply(
            {
                "projection": {
                    "thread": {"worktreePath": "/workspace/demo"},
                    "checkpoints": [
                        {"status": "ready", "appRunOrdinal": 3},
                        {"status": "stale", "appRunOrdinal": 4},
                    ],
                    "visibleTurnItems": [{"item": x} for x in items],
                    "runtimeRequests": requests,
                },
                "historyCursor": "old",
            }
        )

    def operation(self):
        ws = "/ws?orchestrationProtocol=2&wsTicket=sample%20ticket"
        if self.server.dpop:
            assert self.path.startswith(ws + "&dpop=") and self.path.count(".") == 2
        else:
            assert self.path == ws
        key = self.headers["Sec-WebSocket-Key"]
        digest = hashlib.sha1(
            (key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode()
        ).digest()
        self.protocol_version = "HTTP/1.1"
        self.send_response(101)
        self.send_header("Connection", "Upgrade")
        self.send_header("Upgrade", "websocket")
        self.send_header("Sec-WebSocket-Accept", base64.b64encode(digest).decode())
        self.end_headers()
        op, n = self.rfile.read(2)
        assert op == 129 and 128 <= n <= 254
        size = struct.unpack("!H", self.rfile.read(2))[0] if n == 254 else n - 128
        mask = self.rfile.read(4)
        packet = json.loads(
            bytes(c ^ mask[i % 4] for i, c in enumerate(self.rfile.read(size)))
        )
        value = self.rpc(packet)
        result = json.dumps(
            {
                "_tag": "Exit",
                "requestId": "1",
                "exit": self.exit(packet, value),
            }
        ).encode()
        if packet["tag"] == "terminal.observe":
            assert packet["payload"]["maxHistoryBytes"] == 8192
            result = json.dumps(
                {
                    "_tag": "Chunk",
                    "requestId": "1",
                    "values": [{"type": "snapshot", "snapshot": value}],
                }
            ).encode()
        # Exercise ping, fragmented responses and all three payload sizes.
        size = len(result) - 10
        if size < 126:
            length = bytes([size])
        elif size <= 65535:
            length = b"\x7e" + struct.pack("!H", size)
        else:
            length = b"\x7f" + struct.pack("!Q", size)
        self.wfile.write(
            b"\x89\x00" + bytes([1, 10]) + result[:10] + b"\x80" + length + result[10:]
        )
        self.rfile.read(12)
        self.close_connection = True

    def exit(self, packet, value):
        # tabs_fixture.py swaps in T3's typed failures.
        return {"_tag": "Success", "value": value}

    def rpc(self, packet):
        args = packet["payload"]
        if packet["tag"] == "attachments.createUploadUrl":
            assert not getattr(self.server, "pending", None)
            if self.server.sent:
                image = io.BytesIO()
                Image.new("RGB", (9, 5), "cyan").save(image, "PNG")
                self.server.expected = image.getvalue()
                name, kind, mime = "test.png", "image", "image/png"
            else:
                self.server.expected = b"Draft notes"
                name, kind, mime = "notes.txt", "file", "text/plain"
            assert args == {
                "name": name,
                "type": kind,
                "mimeType": mime,
                "sizeBytes": len(self.server.expected),
            }
            self.server.pending = args
            return {
                "relativeUrl": "/api/attachments/upload/" + name,
                "attachmentId": "id-" + name,
                "expiresAt": 9999999999999,
            }
        if packet["tag"] == "orchestration.getFullThreadDiff":
            assert args == {"threadId": "first:1", "toTurnCount": 3}
            return {
                "threadId": "first:1",
                "fromTurnCount": 0,
                "toTurnCount": 3,
                "diff": "-before\n+after",
                "repositories": [{"name": "nested", "diff": "+added"}],
            }
        if packet["tag"] == "projects.listEntries":
            assert args["cwd"] == "/workspace/demo"
            if args["directoryPath"] == "":
                return {
                    "entries": [{"path": "docs", "kind": "directory"}],
                    "truncated": False,
                }
            assert args["directoryPath"] == "docs"
            return {
                "entries": [{"path": "docs/guide.md", "kind": "file"}],
                "truncated": False,
            }
        if packet["tag"] == "projects.readFile":
            assert args == {"cwd": "/workspace/demo", "relativePath": "docs/guide.md"}
            return {
                "relativePath": "docs/guide.md",
                "contents": "## Guide\n" + "More text\n" * 310,
                "truncated": False,
                "byteLength": 3109,
            }
        if packet["tag"] in ("terminal.open", "terminal.observe", "terminal.write"):
            assert args["threadId"] == "first:1" and args["terminalId"] == "fruitbasket"
            if packet["tag"] == "terminal.write":
                assert (
                    args["data"] in ("echo fixture\r", "\x03")
                    and args["expectedPid"] == 27
                )
                T3.written = True
                return None
            return {
                "pid": 27,
                "status": "running",
                "history": "fixture" if getattr(T3, "written", False) else "$ ",
                "supportsConditionalWrites": True,
            }
        if packet["tag"] == "server.getUsageSummary":
            assert args["resolution"] == "day" and args["timeZone"] == "UTC"
            return {
                "contractVersion": 6,
                "sources": [
                    {
                        "status": "ok",
                        "distinctSessions": 1,
                        "fingerprint": {
                            "provider": provider,
                            "hostId": "pc",
                            "resolvedHomePath": "home",
                        },
                    }
                    for provider in ("codex", "claude", "opencode")
                ],
                "buckets": [
                    {
                        "provider": provider,
                        "model": model,
                        "day": (date.fromisoformat(args["untilDay"]) - timedelta(days=offset)).isoformat(),
                        "totals": {
                            "uncachedInputTokens": units * 1000,
                            "cachedInputTokens": 500,
                            "cacheCreationTokens": 0,
                            "outputTokens": 200,
                            "reasoningTokens": 100,
                        },
                        "records": 1,
                        "sessions": 1,
                        "costUsd": price * units,
                        "cacheSavingsUsd": 0,
                        "costSource": "providerReported",
                        "unpricedRecords": int(provider == "opencode"),
                    }
                    for provider, model, price, counts in [
                        ("codex", "gpt-6", 1.25, [4, 2, 6, 2, 4, 3, 1]),
                        ("claude", "sonnet", 2.5, [1, 3, 2, 1, 1, 2, 2]),
                        ("opencode", "local", 0.45, [3, 1, 2, 3, 1, 2, 1]),
                    ]
                    for offset, units in enumerate(counts)
                    if offset <= (date.fromisoformat(args["untilDay"]) - date.fromisoformat(args["sinceDay"])).days
                ],
            }
        if packet["tag"] == "pullRequests.activity":
            assert args == PR_REF
            return {
                "comments": [],
                "reviewThreads": [
                    {
                        "id": "tr1",
                        "path": "app.js",
                        "line": 1,
                        "comments": [{"author": {"login": "demo"}, "body": "Feedback"}],
                    }
                ],
            }
        if packet["tag"] == "pullRequests.replyToThread":
            assert args == {**PR_REF, "threadId": "tr1", "body": "Thread feedback"}
            assert not getattr(self.server, "replied", False)
            self.server.replied = True
            return None
        if packet["tag"] == "pullRequests.runAction":
            assert args == {
                **PR_REF,
                "action": "merge",
                "mergeMethod": "squash",
                "expectedHeadSha": "abc123",
            }
            assert self.server.replied and self.server.inline and self.server.reviewed
            assert not getattr(self.server, "merged", False)
            self.server.merged = True
            return None
        if packet["tag"] == "pullRequests.comment":
            assert args == {**PR_REF, "body": "PR feedback"}
            assert not self.server.pr_comment
            self.server.pr_comment = True
            return None
        if (
            packet["tag"] == "pullRequests.submitReview"
            and args["verdict"] == "comment"
        ):
            assert args == {
                **PR_REF,
                "verdict": "comment",
                "body": "",
                "expectedHeadSha": "abc123",
                "comments": [
                    {
                        "body": "Inline feedback",
                        "path": "app.js",
                        "oldPath": "app.js",
                        "position": {"kind": "added", "newLine": 1},
                    }
                ],
            }
            assert not getattr(self.server, "inline", False)
            self.server.inline = True
            return None
        if packet["tag"] == "pullRequests.submitReview":
            assert args == {
                **PR_REF,
                "body": "Review feedback",
                "verdict": "request-changes",
                "comments": [],
                "expectedHeadSha": "abc123",
            }
            assert not self.server.reviewed
            self.server.reviewed = True
            return None
        if packet["tag"] == "pullRequests.invalidate":
            assert args == {"reference": PR_REF}
            return None
        if packet["tag"] == "issues.setState":
            assert args == {
                "projectId": "p",
                "scope": "studio/app",
                "key": "12",
                "tracker": "github",
                "state": "Completed",
            }
            assert not self.server.closed
            self.server.closed = True
            return None
        if packet["tag"] in ("pullRequests.list", "pullRequests.detail"):
            pr = {
                "projectId": "p",
                "repository": "studio/app",
                "host": "github.com",
                "provider": "github",
                "number": 42,
                "title": "Improve controller support",
                "state": "open",
                "labels": [],
                "author": {"login": "dev"},
                "checksState": "passing",
                "updatedAt": "2026-12-01T00:00:00Z",
                "isDraft": False,
                "mergeability": "mergeable",
                "additions": 23,
                "deletions": 4,
                "baseBranch": "main",
                "headBranch": "fix",
                "reviewDecision": "approved",
            }
            if packet["tag"] == "pullRequests.list":
                assert args["state"] == "open"
                return {"entries": [pr], "errors": [], "nextCursors": {}}
            assert args == {
                "projectId": "p",
                "repository": "studio/app",
                "host": "github.com",
                "number": 42,
            }
            return {
                **pr,
                "body": "## Ready\nTests **passed**",
                "changedFiles": 3,
                "headSha": "abc123",
                "state": "merged" if getattr(self.server, "merged", False) else "open",
                "viewerPermissions": {
                    "comment": True,
                    "verdicts": ["request-changes", "comment"],
                    "actions": ["merge"],
                },
                "mergeCapabilities": {"merge": False, "squash": True, "rebase": False},
                "capabilities": {
                    "comment": True,
                    "review": {
                        "verdicts": ["request-changes", "comment"],
                        "reply": True,
                        "inlineComment": True,
                    },
                    "actions": ["merge"],
                    "mergeMethods": ["merge", "squash"],
                },
                "checks": [{"name": "Build", "status": "success"}],
            }
        if packet["tag"] == "issues.comment":
            assert not self.server.commented
            assert args == {
                "projectId": "p",
                "scope": "studio/app",
                "tracker": "github",
                "key": "12",
                "body": "**Works**",
            }
            self.server.commented = True
            return None
        if packet["tag"] in ("issues.list", "issues.detail"):
            issue = {
                "projectId": "p",
                "tracker": "github",
                "scope": "studio/app",
                "key": "12",
                "displayKey": "#12",
                "title": "Fix keyboard focus",
                "labels": [{"name": "bug"}],
                "state": {"category": "closed", "name": "Completed"}
                if self.server.closed
                else {"category": "open", "name": "Open"},
                "commentCount": 1,
                "updatedAt": "2026-12-01T00:00:00Z",
            }
            if packet["tag"] == "issues.detail":
                assert args["key"] == "12" and args["projectId"] == "p"
                return dict(
                    **issue,
                    body="## Repro steps\n**Focus** the `keyboard`.",
                    writable=True,
                    capabilities={"comment": True},
                    viewerPermissions={"comment": True, "setState": True},
                    states=[{"name": "Open"}, {"name": "Completed"}],
                    comments=[
                        {"body": "**Works**" if self.server.commented else "Confirmed"}
                    ],
                )
            return {
                "entries": [issue] if args["state"] == "open" else [],
                "trackers": [{"configured": True}],
                "errors": [],
                "nextCursors": {},
            }
        if packet["tag"] == "server.getConfig":
            assert packet["payload"] == {}
            return {
                "providers": [
                    {
                        "usageLimits": {"windows": [
                            {"label": "Session", "usedPercent": 26},
                            {"label": "Weekly · Fable", "usedPercent": 77,
                             "resetsAt": (date.today() + timedelta(days=6)).isoformat() + "T00:00:00Z"},
                            {"label": "Code review", "usedPercent": 96},
                        ]},
                        "driver": "codex",
                        "instanceId": "codex",
                        "enabled": True,
                        "installed": True,
                        "auth": {"status": "authenticated"},
                        "models": [
                            {"slug": "gpt-6", "name": "GPT-6"},
                            {"slug": "gpt-6-mini", "name": "GPT-6 Mini"},
                        ],
                    }
                ],
                "padding": " " * 65536,
            }
        if packet["tag"] == "assets.createUrl":
            return {
                "relativeUrl": "/api/assets/test/"
                + packet["payload"]["resource"]["fileName"],
                "expiresAt": 9999999999999,
            }
        if packet["tag"] == "orchestration.launchThread":
            cmd = packet["payload"]
            assert not self.server.created
            assert cmd["creationSource"] == "mobile" and cmd["projectId"] == "q"
            assert cmd["workspaceStrategy"] == {"type": "root"}
            assert cmd["runtimeMode"] == "approval-required"
            assert cmd["interactionMode"] == "default"
            assert cmd["modelSelection"] == {
                "instanceId": "codex",
                "model": "gpt-6-mini",
            }
            assert cmd["initialMessage"]["text"] == cmd["title"] == "Fixture launch"
            assert cmd["initialMessage"]["attachments"] == [self.server.uploaded]
            assert cmd["commandId"] and cmd["initialMessage"]["messageId"]
            self.server.created = cmd["threadId"]
            return {
                "threadId": self.server.created,
                "projection": {"thread": {"title": "Fixture launch"}},
                "resumed": False,
                "sequence": 43,
            }
        assert packet["tag"] == "orchestration.dispatchCommand"
        cmd = packet["payload"]
        assert cmd["threadId"] == "first:1"
        if cmd["type"] == "message.dispatch":
            assert not self.server.sent and cmd["text"] == "Hello from the phone"
            assert cmd["modelSelection"] == {
                "instanceId": "codex",
                "model": "gpt-6-mini",
            }
            assert cmd["attachments"] == [self.server.uploaded]
            self.server.pending = self.server.uploaded = None
            self.server.sent = cmd["text"]
        else:
            assert (
                cmd["type"] == "runtime-request.respond" and cmd["requestId"] == "demo"
            )
            assert cmd["decision"] == "accept" and not self.server.approved
            self.server.approved = True
        return {"sequence": 42}


# T3_TEST_PORT moves it (the checks pick a free port; the app reads the same).
with HTTPServer(("127.0.0.1", int(os.environ.get("T3_TEST_PORT", 43774))), T3) as server:
    server.closed = server.reviewed = server.pr_comment = False
    server.commented = False
    server.created = None
    server.reads = 0
    server.approved = False
    server.sent = ""
    server.dpop = os.environ.get("T3_TEST_DPOP") == "1"
    server.token, server.renewals = "fixture", 0
    # What the paired session was granted; a restarted fixture assumes the
    # desktop test build's scopes (workspace access on).
    server.scope = (
        "orchestration:read orchestration:operate diagnostics:read source-control:write"
        " filesystem:read terminal:read terminal:operate"
    )
    server.serve_forever()
