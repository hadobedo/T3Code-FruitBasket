// Loopback T3 for lan_restart_test.py: pairing with a DPoP key, renewal,
// the shell read, WebSocket tickets and a real WebSocket that answers two
// harmless reads: server.getConfig, and pullRequests.list for the list Pulls
// opens on (an empty one), which the app reads by itself once Chats shows.
// Run with bun. Binds 127.0.0.1 only and talks to nothing else. All data is
// made up and gone when it exits.
//
// DPoP proofs go through upstream verifyDpopProof, staged from the pinned
// commit by lan_renewal_fixture_upstream.ts. Lifetimes come from the same
// pinned sources. The session rules are the same model as
// lan_renewal_fixture.ts (not upstream code), cut down to what the app uses.
// The clock is real time, since the app signs with the real clock.
//
// stdout: one JSON line at start {"port","code","revision","accessTtl"},
// then one JSON line per stdin command:
//   offline   stop listening (connections are refused)
//   online    listen again on the same port, sessions kept
//   revoke    revoke every session, as desktop T3 does
//   state     sessions and the request log since the last command (shell,
//             ticket, ws <tag>, paired, renewed, ...: each with its session)
// Exits when stdin closes.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { constant, loadUpstream, opensslAgrees } from "./lan_renewal_fixture_upstream.ts";

const work = mkdtempSync(join(process.env.TMPDIR || join(process.env.HOME!, ".cache/tmp"), "lan-restart-fixture-"));
process.on("exit", () => rmSync(work, { recursive: true, force: true }));
const up = await loadUpstream(work);
const { verifyDpopProof } = up.dpop;

function durationSeconds(expr: string): number {
  const m = expr.match(/^Duration\.(hours|days|minutes)\((\d+)\)$/);
  if (!m) throw Error("unexpected upstream duration " + expr);
  return Number(m[2]) * { minutes: 60, hours: 3600, days: 86400 }[m[1] as "hours"];
}
const envAuth = up.sources["apps/server/src/auth/EnvironmentAuth.ts"];
const ACCESS_TTL = durationSeconds(constant(envAuth, "RENEWABLE_ACCESS_TOKEN_TTL"));
const RENEWAL_WINDOW = durationSeconds(constant(envAuth, "RENEWABLE_SESSION_WINDOW"));
const TICKET_TTL = durationSeconds(constant(up.sources["apps/server/src/auth/SessionStore.ts"], "DEFAULT_WEBSOCKET_TOKEN_TTL"));
const auth = up.sources["packages/contracts/src/auth.ts"];
const literal = (name: string) => {
  const m = auth.match(new RegExp(`export const ${name} =\\s*"([^"]+)"`));
  if (!m) throw Error("upstream constant " + name + " not found");
  return m[1];
};
const GRANT = literal("AuthTokenExchangeGrantType");
const ACCESS_TYPE = literal("AuthAccessTokenType");
const BOOTSTRAP_TYPE = literal("AuthEnvironmentBootstrapTokenType");

const now = () => Math.floor(Date.now() / 1000);
const SCOPES = ["orchestration:read", "orchestration:operate", "diagnostics:read", "source-control:write"];
// Desktop builds also ask for the workspace scopes (WORKSPACE features are on in tests).
const OPTIONAL = ["filesystem:read", "terminal:read", "terminal:operate"];
// Synthetic, matches the keys the test presses (12 x A). Works once per run
// unless the test asks for another pairing after a revoke.
const CODE = "AAAAAAAAAAAA";
let codeUsed = false;
const secret = randomBytes(32);
type Session = { jkt: string; scope: string; expiresAt: number; revoked: boolean };
const sessions = new Map<string, Session>();
const consumed = new Set<string>();
const tickets = new Map<string, { sid: string; jkt: string; exp: number }>();
const log: string[] = [];

const b64 = (s: string) => Buffer.from(s).toString("base64url");
const mac = (s: string) => createHmac("sha256", secret).update(s).digest("base64url");
const signToken = (claims: object) => { const body = b64(JSON.stringify(claims)); return body + "." + mac(body); };
function readToken(token: string): any | null {
  const [body, sig, extra] = token.split(".");
  if (!body || !sig || extra !== undefined) return null;
  const want = Buffer.from(mac(body)), got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  try { return JSON.parse(Buffer.from(body, "base64url").toString()); } catch { return null; }
}
const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers } });
function invalid(reason: string, extra: Record<string, string> = {}, challenge = false) {
  return json(401, { _tag: "EnvironmentAuthInvalidError", code: "auth_invalid", reason, ...extra },
    challenge ? { "www-authenticate": "DPoP" } : {});
}
const DPOP_REASON: Record<string, string> = {
  time_window: "time_window", key_mismatch: "key_mismatch", method_mismatch: "request_mismatch",
  url_mismatch: "request_mismatch", access_token_hash_mismatch: "token_mismatch",
};

function checkProof(req: Request, url: URL, proof: string | null, expect: { jkt?: string; token?: string } = {}) {
  const r = verifyDpopProof({
    proof, method: req.method, url: `http://${req.headers.get("host")}${url.pathname}`, nowEpochSeconds: now(),
    ...(expect.jkt ? { expectedThumbprint: expect.jkt } : {}),
    ...(expect.token ? { expectedAccessToken: expect.token } : {}),
  });
  if (r.ok && !opensslAgrees(proof!)) throw Error("p256 substitute disagrees with OpenSSL");
  if (!r.ok) {
    log.push(`dpop-fail ${req.method} ${url.pathname} ${r.code}`);
    return { fail: invalid("invalid_credential", { dpopFailureReason: DPOP_REASON[r.code] ?? "invalid_proof" }, true) };
  }
  const key = `${r.thumbprint}:${r.jti}`;
  if (consumed.has(key)) return { fail: invalid("invalid_credential", { dpopFailureReason: "replay" }) };
  consumed.add(key);
  return { thumbprint: r.thumbprint as string };
}

function grant(token: string, s: Session, exp: number) {
  return { access_token: token, issued_token_type: ACCESS_TYPE, token_type: "DPoP", expires_in: exp - now(), scope: s.scope };
}

async function tokenEndpoint(req: Request, url: URL) {
  const p = Object.fromEntries(new URLSearchParams(await req.text()));
  if (p.grant_type !== GRANT || p.requested_token_type !== ACCESS_TYPE || !p.subject_token)
    return json(400, { code: "invalid_request" });
  // Stay signed in needs a key-bound session: no proof, no session.
  const proof = checkProof(req, url, req.headers.get("dpop"));
  if ("fail" in proof) return proof.fail;
  if (p.subject_token_type === ACCESS_TYPE) {
    const claims = readToken(p.subject_token);
    const s = claims && sessions.get(claims.sid);
    if (!s || claims.rnw !== 1 || claims.jkt !== proof.thumbprint) return invalid("invalid_credential");
    if (s.revoked) { log.push(`renew-refused ${claims.sid} revoked`); return invalid("invalid_credential", { credentialFailureReason: "session_revoked" }); }
    if (s.expiresAt <= now()) return invalid("invalid_credential", { credentialFailureReason: "session_expired" });
    s.expiresAt = now() + RENEWAL_WINDOW;
    const exp = now() + ACCESS_TTL;
    log.push(`renewed ${claims.sid}`);
    // A new token every time, even within the same second as the last one.
    return json(200, grant(signToken({ ...claims, iat: now(), exp, jti: randomBytes(9).toString("base64url") }), s, exp));
  }
  if (p.subject_token_type !== BOOTSTRAP_TYPE || p.subject_token !== CODE || codeUsed) return invalid("invalid_credential");
  const asked = (p.scope ?? "").split(" ");
  if (!SCOPES.every((x) => asked.includes(x)) || !asked.every((x) => SCOPES.includes(x) || OPTIONAL.includes(x)))
    return json(403, { code: "scope_not_granted" });
  codeUsed = true;
  const sid = randomBytes(9).toString("base64url");
  const s = { jkt: proof.thumbprint, scope: asked.join(" "), expiresAt: now() + RENEWAL_WINDOW, revoked: false };
  sessions.set(sid, s);
  const exp = now() + ACCESS_TTL;
  log.push(`paired ${sid}`);
  return json(200, grant(signToken({ sid, iat: now(), exp, jkt: proof.thumbprint, rnw: 1, jti: randomBytes(9).toString("base64url") }), s, exp));
}

function authenticate(req: Request, url: URL) {
  const m = (req.headers.get("authorization") || "").match(/^DPoP (.+)$/);
  if (!m) return { fail: invalid("missing_credential", {}, true) };
  const claims = readToken(m[1]);
  const s = claims && sessions.get(claims.sid);
  if (!s) return { fail: invalid("invalid_credential") };
  if (s.revoked) return { fail: invalid("invalid_credential", { credentialFailureReason: "session_revoked" }) };
  if (claims.exp <= now() || s.expiresAt <= now()) return { fail: invalid("invalid_credential", { credentialFailureReason: "session_expired" }) };
  const proof = checkProof(req, url, req.headers.get("dpop"), { jkt: s.jkt, token: m[1] });
  if ("fail" in proof) return proof;
  return { sid: claims.sid as string, s };
}

const shell = {
  environment: { name: "lan-restart-fixture" },
  projects: [{ id: "p", title: "Synthetic project" }],
  threads: [{ id: "t1", title: "Synthetic thread", projectId: "p", updatedAt: "2026-12-01" }],
};
// What the app asks for first (ahead.js listPayload()), and an empty answer.
const OPEN_LIST = JSON.stringify({ state: "open", involvement: "all", limit: 20 });
const emptyList = { viewers: {}, providers: [], entries: [], errors: [], truncated: false, nextCursors: {} };
const config = {
  providers: [{ driver: "codex", instanceId: "codex", displayName: "Synthetic provider", enabled: true, installed: true,
    auth: { status: "authenticated" }, models: [{ slug: "m1", name: "Model one" }] }],
};

type WsData = { sid: string };
async function fetch(req: Request, server: any) {
  const url = new URL(req.url);
  if (url.pathname === "/oauth/token" && req.method === "POST") return tokenEndpoint(req, url);
  if (url.pathname === "/api/orchestration/shell" && req.method === "GET") {
    const a = authenticate(req, url);
    if ("fail" in a) return a.fail;
    log.push(`shell ${a.sid}`);
    return json(200, shell);
  }
  if (url.pathname === "/api/auth/websocket-ticket/rpc" && req.method === "POST") {
    const a = authenticate(req, url);
    if ("fail" in a) return a.fail;
    const ticket = randomBytes(24).toString("base64url");
    log.push(`ticket ${a.sid}`);
    tickets.set(ticket, { sid: a.sid, jkt: a.s.jkt, exp: now() + TICKET_TTL });
    return json(200, { ticket, expiresAt: new Date((now() + TICKET_TTL) * 1000).toISOString() });
  }
  if (url.pathname === "/ws" && req.method === "GET") {
    const raw = url.searchParams.get("wsTicket") || "";
    const t = tickets.get(raw);
    if (!t || t.exp <= now() || sessions.get(t.sid)?.revoked) return invalid("invalid_credential");
    const proof = checkProof(req, url, url.searchParams.get("dpop"), { jkt: t.jkt, token: raw });
    if ("fail" in proof) return proof.fail;
    tickets.delete(raw);
    if (server.upgrade(req, { data: { sid: t.sid } satisfies WsData })) return undefined;
    return json(400, { code: "upgrade_failed" });
  }
  log.push(`unhandled ${req.method} ${url.pathname}`);
  return json(404, {});
}
const websocket = {
  message(ws: any, message: string | Buffer) {
    let packet: any;
    try { packet = JSON.parse(String(message)); } catch { ws.close(1003); return; }
    // Only the harmless reads the test triggers. Anything else is a test failure.
    const list = packet?.tag === "pullRequests.list" && JSON.stringify(packet.payload) === OPEN_LIST;
    if (packet?._tag !== "Request" || (packet.tag !== "server.getConfig" && !list)) {
      log.push(`ws-unexpected ${packet?.tag} ${JSON.stringify(packet?.payload)}`);
      ws.close(1008);
      return;
    }
    log.push(`ws ${packet.tag} ${(ws.data as WsData).sid}`);
    ws.send(JSON.stringify({ _tag: "Exit", requestId: packet.id, exit: { _tag: "Success", value: list ? emptyList : config } }));
  },
};

let port = 0;
let server: any = null;
const listen = () => { server = Bun.serve({ hostname: "127.0.0.1", port, fetch, websocket }); port = server.port; };
listen();
const say = (o: object) => process.stdout.write(JSON.stringify(o) + "\n");
say({ port, code: CODE, revision: up.revision, accessTtl: ACCESS_TTL });

let buffered = "";
for await (const chunk of Bun.stdin.stream()) {
  buffered += Buffer.from(chunk).toString();
  let nl;
  while ((nl = buffered.indexOf("\n")) >= 0) {
    const cmd = buffered.slice(0, nl).trim();
    buffered = buffered.slice(nl + 1);
    if (cmd === "offline" && server) { server.stop(true); server = null; }
    else if (cmd === "online" && !server) listen();
    else if (cmd === "revoke") for (const s of sessions.values()) s.revoked = true;
    else if (cmd !== "state") { say({ error: "unknown command " + cmd }); continue; }
    say({ listening: !!server, sessions: [...sessions.values()], log: log.splice(0) });
  }
}
server?.stop(true);
rmSync(work, { recursive: true, force: true });
process.exit(0);
