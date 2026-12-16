// Loopback stand-in for the T3 server's LAN pairing and session renewal, for
// lan_renewal_fixture_test.cpp. Run with bun. Binds 127.0.0.1 only, makes up
// its own pairing codes and accounts, and talks to nothing else.
//
// What runs here, and what is a copy of upstream rules:
//   * DPoP checks call upstream verifyDpopProof itself, staged byte for byte
//     from the commit in upstream.rev (lan_renewal_fixture_upstream.ts).
//   * Lifetimes are read from the same pinned sources (RENEWABLE_ACCESS_TOKEN_TTL,
//     RENEWABLE_SESSION_WINDOW, DPOP_ACCESS_TOKEN_REFRESH_SKEW_MS).
//   * The session rules below are re-written from EnvironmentAuth.ts
//     (exchangeBootstrapCredentialForAccessToken, renewAccessToken,
//     toAccessTokenResult) and SessionStore.ts (renew): they are a model, not
//     upstream code, since the real stores need SQL and server layers.
//
// stdout, one JSON line: {"port","now","pairingCodes":[...],"revision",...}.
// Clock and failures are driven through /_fixture/* (loopback, this run only).
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { constant, loadUpstream, opensslAgrees } from "./lan_renewal_fixture_upstream.ts";

const work = mkdtempSync(join(process.env.TMPDIR || join(process.env.HOME!, ".cache/tmp"), "lan-renewal-fixture-"));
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
const REFRESH_SKEW = Number(constant(up.sources["packages/client-runtime/src/connection/model.ts"], "DPOP_ACCESS_TOKEN_REFRESH_SKEW_MS").replace(/_/g, "")) / 1000;
const auth = up.sources["packages/contracts/src/auth.ts"];
const literal = (name: string) => {
  const m = auth.match(new RegExp(`export const ${name} =\\s*"([^"]+)"`));
  if (!m) throw Error("upstream constant " + name + " not found");
  return m[1];
};
const GRANT = literal("AuthTokenExchangeGrantType");
const ACCESS_TYPE = literal("AuthAccessTokenType");
const BOOTSTRAP_TYPE = literal("AuthEnvironmentBootstrapTokenType");

// ---- state (all synthetic, gone when the process exits)
let now = Number(process.argv[2] || 1765800000);
let mode: "up" | "503" = "up";
const secret = randomBytes(32);
const SCOPES = ["orchestration:read", "orchestration:operate", "diagnostics:read", "source-control:write"];
const codeChars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const newCode = () => Array.from(randomBytes(12), (b) => codeChars[b % codeChars.length]).join("");
const pairingCodes = new Map<string, { used: boolean; scopes: string[] }>();
for (let i = 0; i < 3; i++) pairingCodes.set(newCode(), { used: false, scopes: SCOPES });
type Session = { jkt: string | null; scopes: string[]; expiresAt: number; revoked: boolean; renewable: boolean };
const sessions = new Map<string, Session>();
const consumed = new Set<string>();
const tickets = new Map<string, { sid: string; jkt: string | null; exp: number }>();
const log: string[] = [];

const b64 = (s: string | Buffer) => Buffer.from(s).toString("base64url");
const mac = (s: string) => createHmac("sha256", secret).update(s).digest("base64url");
// Signed like SessionStore's tokens: claims.signature, renewable ones carry rnw:1 and jkt.
function signToken(claims: object) {
  const body = b64(JSON.stringify(claims));
  return body + "." + mac(body);
}
function readToken(token: string): any | null {
  const [body, sig, extra] = token.split(".");
  if (!body || !sig || extra !== undefined) return null;
  const want = Buffer.from(mac(body)), got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  try { return JSON.parse(Buffer.from(body, "base64url").toString()); } catch { return null; }
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers } });
const traceId = () => randomBytes(8).toString("hex");
function invalid(reason: "missing_credential" | "invalid_credential", extra: Record<string, string> = {}, challenge = false) {
  return json(401, { _tag: "EnvironmentAuthInvalidError", code: "auth_invalid", reason, ...extra, traceId: traceId() },
    challenge ? { "www-authenticate": "DPoP" } : {});
}
const badRequest = (reason: string) => json(400, { code: "invalid_request", reason, traceId: traceId() });
const DPOP_REASON: Record<string, string> = {
  time_window: "time_window", key_mismatch: "key_mismatch", method_mismatch: "request_mismatch",
  url_mismatch: "request_mismatch", access_token_hash_mismatch: "token_mismatch",
};

// checkRequestDpopProof: upstream verify on the URL the request arrived at
// (Host header, like HttpServerRequest.toURL), then consume() records the jti.
function checkProof(req: Request, url: URL, proof: string | null, expect: { jkt?: string; token?: string } = {}) {
  const r = verifyDpopProof({
    proof, method: req.method, url: `http://${req.headers.get("host")}${url.pathname}`, nowEpochSeconds: now,
    ...(expect.jkt ? { expectedThumbprint: expect.jkt } : {}),
    ...(expect.token ? { expectedAccessToken: expect.token } : {}),
  });
  if (r.ok && !opensslAgrees(proof!)) throw Error("p256 substitute disagrees with OpenSSL");
  log.push(`dpop ${req.method} ${url.pathname} ${r.ok ? "ok" : r.code}`);
  if (!r.ok) return { fail: invalid("invalid_credential", { dpopFailureReason: DPOP_REASON[r.code] ?? "invalid_proof" }, true) };
  return {
    thumbprint: r.thumbprint as string,
    consume: () => {
      const key = `${r.thumbprint}:${r.jti}`;
      if (consumed.has(key)) return invalid("invalid_credential", { dpopFailureReason: "replay" });
      consumed.add(key);
      return null;
    },
  };
}

function accessResult(token: string, s: Session, exp: number) {
  return {
    access_token: token, issued_token_type: ACCESS_TYPE, token_type: s.jkt ? "DPoP" : "Bearer",
    expires_in: Math.max(0, exp - now), scope: s.scopes.join(" "),
  };
}

async function form(req: Request): Promise<Record<string, string>> {
  const text = await req.text();
  if ((req.headers.get("content-type") || "").includes("json")) return JSON.parse(text);
  return Object.fromEntries(new URLSearchParams(text));
}

async function token(req: Request, url: URL) {
  const p = await form(req);
  if (p.grant_type !== GRANT || p.requested_token_type !== ACCESS_TYPE || !p.subject_token) return badRequest("invalid_request");
  const requested = p.scope === undefined ? undefined : p.scope.split(" ").filter((s) => SCOPES.includes(s));
  if (requested?.length === 0) return badRequest("invalid_scope");
  const dpop = req.headers.get("dpop");
  const proof = dpop !== null ? checkProof(req, url, dpop) : undefined;
  if (proof && "fail" in proof) return proof.fail;

  if (p.subject_token_type === ACCESS_TYPE) {
    // renewAccessToken -> SessionStore.renew. The token's own exp is ignored;
    // the session's renewal window decides.
    if (requested !== undefined) return badRequest("invalid_scope");
    if (!proof) return invalid("invalid_credential", {}, true);
    const claims = readToken(p.subject_token);
    if (!claims) return invalid("invalid_credential");
    if (claims.rnw !== 1 || claims.jkt !== proof.thumbprint) return invalid("invalid_credential");
    const s = sessions.get(claims.sid);
    if (!s) return invalid("invalid_credential");
    if (s.revoked) return invalid("invalid_credential", { credentialFailureReason: "session_revoked" });
    if (s.expiresAt <= now) return invalid("invalid_credential", { credentialFailureReason: "session_expired" });
    const replay = proof.consume();
    if (replay) return replay;
    s.expiresAt = now + RENEWAL_WINDOW;
    const exp = now + ACCESS_TTL;
    log.push(`renewed ${claims.sid}`);
    return json(200, accessResult(signToken({ ...claims, iat: now, exp }), s, exp));
  }
  if (p.subject_token_type !== BOOTSTRAP_TYPE) return badRequest("invalid_request");
  // exchangeBootstrapCredentialForAccessToken: a pairing code works once.
  const grant = pairingCodes.get(p.subject_token);
  if (!grant || grant.used) return invalid("invalid_credential");
  const scopes = requested === undefined ? grant.scopes : [...new Set(requested)].filter((s) => grant.scopes.includes(s));
  if (scopes.length === 0) return json(403, { code: "scope_not_granted", traceId: traceId() });
  if (proof) {
    const replay = proof.consume();
    if (replay) return replay;
  }
  grant.used = true;
  const sid = randomBytes(9).toString("base64url");
  const renewable = !!proof;
  const s: Session = { jkt: proof?.thumbprint ?? null, scopes, revoked: false, renewable,
    expiresAt: now + (renewable ? RENEWAL_WINDOW : ACCESS_TTL) };
  sessions.set(sid, s);
  const exp = now + ACCESS_TTL;
  log.push(`paired ${sid} ${renewable ? "dpop" : "bearer"}`);
  return json(200, accessResult(signToken({ sid, iat: now, exp, ...(proof ? { jkt: proof.thumbprint, rnw: 1 } : {}) }), s, exp));
}

// An API request: Authorization: DPoP <token> with a proof bound to the
// session key and the token (ath).
function authenticate(req: Request, url: URL) {
  const h = req.headers.get("authorization") || "";
  const m = h.match(/^(DPoP|Bearer) (.+)$/i);
  if (!m) return { fail: invalid("missing_credential", {}, true) };
  const claims = readToken(m[2]);
  const s = claims && sessions.get(claims.sid);
  if (!s) return { fail: invalid("invalid_credential") };
  if (s.revoked) return { fail: invalid("invalid_credential", { credentialFailureReason: "session_revoked" }) };
  if (claims.exp <= now || s.expiresAt <= now) return { fail: invalid("invalid_credential", { credentialFailureReason: "session_expired" }) };
  if (s.jkt) {
    if (m[1] !== "DPoP") return { fail: invalid("invalid_credential", {}, true) };
    const proof = checkProof(req, url, req.headers.get("dpop"), { jkt: s.jkt, token: m[2] });
    if ("fail" in proof) return proof;
    const replay = proof.consume();
    if (replay) return { fail: replay };
  }
  return { sid: claims.sid as string, s, exp: claims.exp as number };
}

async function control(req: Request, url: URL) {
  const body = req.method === "POST" ? await req.json().catch(() => ({})) : {};
  switch (url.pathname) {
    case "/_fixture/advance": now += Number(body.seconds) || 0; break;
    case "/_fixture/revoke": for (const s of sessions.values()) s.revoked = true; break;
    case "/_fixture/mode": mode = body.mode === "503" ? "503" : "up"; break;
    case "/_fixture/state": break;
    default: return json(404, {});
  }
  return json(200, {
    now, mode, sessions: [...sessions.values()].map(({ jkt, expiresAt, revoked, renewable }) => ({ jkt, expiresAt, revoked, renewable })),
    usedCodes: [...pairingCodes.values()].filter((c) => c.used).length, log: log.splice(0),
  });
}

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname.startsWith("/_fixture/")) return control(req, url);
    if (mode === "503") return new Response("", { status: 503 });
    if (url.pathname === "/oauth/token" && req.method === "POST") return token(req, url);
    if (url.pathname === "/api/auth/session" && req.method === "GET") {
      const a = authenticate(req, url);
      if ("fail" in a) return a.fail;
      return json(200, { authenticated: true, scopes: a.s.scopes, sessionMethod: a.s.jkt ? "dpop-access-token" : "bearer-access-token",
        sessionId: a.sid, expiresAt: new Date(a.exp * 1000).toISOString() });
    }
    if (url.pathname === "/api/orchestration/shell" && req.method === "GET") {
      const a = authenticate(req, url);
      if ("fail" in a) return a.fail;
      return json(200, { projects: [{ id: "p-synthetic", title: "Synthetic project" }], threads: [] });
    }
    if (url.pathname === "/api/auth/websocket-ticket/rpc" && req.method === "POST") {
      const a = authenticate(req, url);
      if ("fail" in a) return a.fail;
      const ticket = randomBytes(24).toString("base64url");
      tickets.set(ticket, { sid: a.sid, jkt: a.s.jkt, exp: now + TICKET_TTL });
      return json(200, { ticket, expiresAt: new Date((now + TICKET_TTL) * 1000).toISOString() });
    }
    // The upgrade's checks only (?wsTicket=&dpop=); no socket is opened.
    if (url.pathname === "/ws" && req.method === "GET") {
      const t = tickets.get(url.searchParams.get("wsTicket") || "");
      if (!t || t.exp <= now || sessions.get(t.sid)?.revoked) return invalid("invalid_credential");
      const proof = checkProof(req, url, url.searchParams.get("dpop"), { ...(t.jkt ? { jkt: t.jkt } : {}), token: url.searchParams.get("wsTicket")! });
      if ("fail" in proof) return proof.fail;
      const replay = proof.consume();
      if (replay) return replay;
      tickets.delete(url.searchParams.get("wsTicket")!);
      return json(200, { upgrade: "checked" });
    }
    return json(404, {});
  },
});

console.log(JSON.stringify({
  port: server.port, now, pairingCodes: [...pairingCodes.keys()], revision: up.revision,
  accessTtl: ACCESS_TTL, renewalWindow: RENEWAL_WINDOW, refreshSkew: REFRESH_SKEW, ticketTtl: TICKET_TTL,
}));
// Ends with its parent: stdin closes when the test exits.
for await (const _ of Bun.stdin.stream()) void _;
rmSync(work, { recursive: true, force: true });
process.exit(0);
