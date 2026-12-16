// LAN pairing and session renewal, end to end over loopback, against
// lan_renewal_fixture.ts (bun). Offline; synthetic codes, keys and accounts
// made by this run only.
//
//   real app code:      lan_proof.h (Origin, DeviceKey, Signer) makes every
//                       proof sent here.
//   real upstream code: the fixture checks every proof with upstream
//                       verifyDpopProof from the pinned commit.
//   modelled:           the fixture's session store (pairing, renewal window,
//                       revoke), re-written from upstream EnvironmentAuth.ts and
//                       SessionStore.ts at that commit.
//   reference only:     RefSession below, the client's renewal policy. The app
//                       has none yet (direct.js pairs with Bearer and never
//                       renews); it awaits integration and is here so the
//                       server half can be driven the way the official client
//                       drives it (packages/client-runtime directDpopToken).
//
// Run from the port root: build/lan-renewal-fixture-test [lan_renewal_fixture.ts]
#include "lan_proof.h"
#include <arpa/inet.h>
#include <csignal>
#include <cstdio>
#include <cstdlib>
#include <netinet/in.h>
#include <string>
#include <sys/socket.h>
#include <sys/wait.h>
#include <unistd.h>
#include <vector>

using namespace lanproof;

static int failures;
static const char *section = "";
#define CHECK(x)                                                               \
  do {                                                                         \
    if (!(x)) {                                                                \
      fprintf(stderr, "%s:%d [%s]: %s\n", __FILE__, __LINE__, section, #x);    \
      failures++;                                                              \
    }                                                                          \
  } while (0)

// The value of "key" in flat JSON with no escapes ("" when absent).
static std::string field(const std::string &json, const char *key) {
  std::string k = std::string("\"") + key + "\":";
  size_t at = json.find(k);
  if (at == std::string::npos)
    return {};
  at += k.size();
  if (json[at] == '"') {
    size_t end = json.find('"', at + 1);
    return json.substr(at + 1, end - at - 1);
  }
  size_t end = json.find_first_of(",}]", at);
  return json.substr(at, end - at);
}

// ---- loopback HTTP/1.1, one request per connection
struct Reply {
  int status = 0; // 0: no connection or no reply
  std::string body;
};
static Reply http(int port, const std::string &method, const std::string &path,
                  const std::string &host,
                  std::vector<std::pair<std::string, std::string>> headers = {},
                  const std::string &body = {}) {
  Reply r;
  int fd = socket(AF_INET, SOCK_STREAM, 0);
  sockaddr_in a{};
  a.sin_family = AF_INET;
  a.sin_port = htons(port);
  a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  if (fd < 0 || connect(fd, (sockaddr *)&a, sizeof a)) {
    if (fd >= 0)
      close(fd);
    return r;
  }
  std::string req = method + " " + path + " HTTP/1.1\r\nHost: " + host +
                    "\r\nConnection: close\r\n";
  for (auto &[k, v] : headers)
    req += k + ": " + v + "\r\n";
  if (!body.empty() || method == "POST")
    req += "Content-Length: " + std::to_string(body.size()) + "\r\n";
  req += "\r\n" + body;
  for (size_t sent = 0; sent < req.size();) {
    ssize_t n = send(fd, req.data() + sent, req.size() - sent, MSG_NOSIGNAL);
    if (n <= 0)
      break;
    sent += n;
  }
  std::string raw;
  char buf[4096];
  for (ssize_t n; (n = recv(fd, buf, sizeof buf, 0)) > 0;)
    raw.append(buf, n);
  close(fd);
  size_t sp = raw.find(' '), split = raw.find("\r\n\r\n");
  if (!raw.starts_with("HTTP/1.1 ") || split == std::string::npos)
    return r;
  r.status = atoi(raw.c_str() + sp + 1);
  r.body = raw.substr(split + 4);
  return r;
}

// ---- the fixture process
struct Fixture {
  pid_t pid = -1;
  FILE *in = nullptr;
  int port = 0;
  int64_t now = 0, accessTtl = 0, window = 0, skew = 0;
  std::vector<std::string> codes;
  std::string revision;

  bool start(const char *script, int64_t at) {
    int up[2], down[2];
    if (pipe(up) || pipe(down))
      return false;
    pid = fork();
    if (pid == 0) {
      dup2(down[0], 0), dup2(up[1], 1);
      close(up[0]), close(up[1]), close(down[0]), close(down[1]);
      std::string t = std::to_string(at);
      execlp("bun", "bun", script, t.c_str(), (char *)nullptr);
      _exit(127);
    }
    close(up[1]), close(down[0]);
    in = fdopen(down[1], "w");
    FILE *out = fdopen(up[0], "r");
    char line[4096];
    if (!out || !fgets(line, sizeof line, out))
      return false;
    std::string j = line;
    port = atoi(field(j, "port").c_str());
    now = atoll(field(j, "now").c_str());
    accessTtl = atoll(field(j, "accessTtl").c_str());
    window = atoll(field(j, "renewalWindow").c_str());
    skew = atoll(field(j, "refreshSkew").c_str());
    revision = field(j, "revision");
    size_t at2 = j.find("\"pairingCodes\":[");
    for (size_t p = j.find('"', at2 + 16); p < j.find(']', at2); p = j.find('"', p + 1)) {
      size_t e = j.find('"', p + 1);
      codes.push_back(j.substr(p + 1, e - p - 1));
      p = e;
    }
    return port > 0 && codes.size() == 3;
  }
  std::string host() const { return "127.0.0.1:" + std::to_string(port); }
  std::string origin() const { return "http://" + host(); }
  Reply control(const char *what, const std::string &body = "{}") {
    Reply r = http(port, "POST", std::string("/_fixture/") + what, host(),
                   {{"content-type", "application/json"}}, body);
    now = atoll(field(r.body, "now").c_str());
    return r;
  }
  void advance(int64_t seconds) {
    control("advance", "{\"seconds\":" + std::to_string(seconds) + "}");
  }
  ~Fixture() {
    if (in)
      fclose(in); // the fixture exits when its stdin closes
    if (pid > 0)
      waitpid(pid, nullptr, 0);
  }
};

static const char *SCOPE =
    "orchestration:read orchestration:operate diagnostics:read source-control:write";
static std::string pairBody(const std::string &code) {
  return "grant_type=urn:ietf:params:oauth:grant-type:token-exchange"
         "&subject_token_type=urn:t3:params:oauth:token-type:environment-bootstrap"
         "&subject_token=" + code +
         "&requested_token_type=urn:ietf:params:oauth:token-type:access_token"
         "&client_label=FruitBasket+PS5+LAN&scope=orchestration%3Aread+"
         "orchestration%3Aoperate+diagnostics%3Aread+source-control%3Awrite";
}
static std::string renewBody(const std::string &token) {
  return "grant_type=urn:ietf:params:oauth:grant-type:token-exchange"
         "&subject_token_type=urn:ietf:params:oauth:token-type:access_token"
         "&subject_token=" + token +
         "&requested_token_type=urn:ietf:params:oauth:token-type:access_token";
}
static const std::pair<std::string, std::string> FORM{
    "content-type", "application/x-www-form-urlencoded"};

// Reference client renewal policy (test code, awaiting integration):
//  - renew when the token is within the refresh skew of expiry, like
//    directDpopToken (DPOP_ACCESS_TOKEN_REFRESH_SKEW_MS);
//  - no reply or a 5xx keeps everything (offline, T3 restarting);
//  - a 401 that blames the proof (dpopFailureReason: clock, address) keeps
//    it too: that is this console's mistake, not a refused grant;
//  - only T3 refusing the grant (any other 401 from /oauth/token) ends the
//    sign-in, as direct.js already does for Bearer.
struct RefSession {
  enum Outcome { Fresh, Renewed, Kept, Ended };
  std::string token;
  int64_t expiresAt = 0;
  bool signedIn() const { return !token.empty(); }
  Outcome ensureFresh(Fixture &f, const Signer &s, const std::string &host,
                      int64_t skew) {
    if (!signedIn())
      return Ended;
    if (expiresAt - skew > f.now)
      return Fresh;
    std::string proof = s.tokenExchange(f.now);
    if (proof.empty())
      return Kept;
    Reply r = http(f.port, "POST", "/oauth/token", host,
                   {FORM, {"DPoP", proof}}, renewBody(token));
    last = r;
    if (r.status == 200 && field(r.body, "token_type") == "DPoP" &&
        !field(r.body, "access_token").empty()) {
      token = field(r.body, "access_token");
      expiresAt = f.now + atoll(field(r.body, "expires_in").c_str());
      return Renewed;
    }
    if (r.status == 401 && field(r.body, "dpopFailureReason").empty()) {
      token.clear(), expiresAt = 0;
      return Ended;
    }
    return Kept;
  }
  Reply last;
};

static Reply read(Fixture &f, const Signer &s, const std::string &token,
                  const char *path = "/api/auth/session") {
  return http(f.port, "GET", path, f.host(),
              {{"Authorization", "DPoP " + token},
               {"DPoP", s.authorized("GET", path, token, f.now)}});
}

int main(int argc, char **argv) {
  signal(SIGPIPE, SIG_IGN);
  Fixture f;
  if (!f.start(argc > 1 ? argv[1] : "lan_renewal_fixture.ts", 1765800000)) {
    fprintf(stderr, "lan_renewal_fixture: could not start the fixture (bun, "
                    "pinned T3 source, mobile-deps)\n");
    return 2;
  }
  auto origin = Origin::parse(f.origin());
  CHECK(origin);
  CHECK(f.accessTtl == 3600 && f.window == 30 * 86400 && f.skew == 60);
  DeviceKey key;
  CHECK(key.generate());
  Signer signer(key, *origin);
  RefSession session;

  section = "one-time pairing";
  {
    Reply r = http(f.port, "POST", "/oauth/token", f.host(),
                   {FORM, {"DPoP", signer.tokenExchange(f.now)}},
                   pairBody(f.codes[0]));
    CHECK(r.status == 200);
    CHECK(field(r.body, "token_type") == "DPoP");
    CHECK(field(r.body, "issued_token_type") ==
          "urn:ietf:params:oauth:token-type:access_token");
    CHECK(atoll(field(r.body, "expires_in").c_str()) == f.accessTtl);
    CHECK(field(r.body, "scope") == SCOPE);
    session.token = field(r.body, "access_token");
    session.expiresAt = f.now + atoll(field(r.body, "expires_in").c_str());
    CHECK(session.signedIn());
    Reply st = f.control("state");
    CHECK(st.body.find("\"jkt\":\"" + key.thumbprint() + "\"") != std::string::npos);
    CHECK(field(st.body, "renewable") == "true");
    // The same code a second time, even with a fresh proof, is refused.
    Reply again = http(f.port, "POST", "/oauth/token", f.host(),
                       {FORM, {"DPoP", signer.tokenExchange(f.now)}},
                       pairBody(f.codes[0]));
    CHECK(again.status == 401);
    CHECK(field(f.control("state").body, "usedCodes") == "1");
  }

  section = "authenticated read and ticket";
  {
    Reply r = read(f, signer, session.token);
    CHECK(r.status == 200 && field(r.body, "authenticated") == "true");
    CHECK(field(r.body, "sessionMethod") == "dpop-access-token");
    // Query strings are not part of htu (lan_proof drops them, upstream too).
    std::string shell = "/api/orchestration/shell?omitIdleSubagents=1&omitOlderSettled=1";
    Reply s = read(f, signer, session.token, shell.c_str());
    CHECK(s.status == 200 && s.body.find("p-synthetic") != std::string::npos);
    // A DPoP-bound token is not accepted as a plain Bearer token.
    Reply bearer = http(f.port, "GET", "/api/auth/session", f.host(),
                        {{"Authorization", "Bearer " + session.token}});
    CHECK(bearer.status == 401);
    Reply t = http(f.port, "POST", "/api/auth/websocket-ticket/rpc", f.host(),
                   {{"Authorization", "DPoP " + session.token},
                    {"DPoP", signer.webSocketTicket(session.token, true, f.now)}});
    std::string ticket = field(t.body, "ticket");
    CHECK(t.status == 200 && !ticket.empty());
    Reply ws = http(f.port, "GET",
                    "/ws?wsTicket=" + ticket + "&dpop=" +
                        signer.webSocketUpgrade(ticket, f.now),
                    f.host());
    CHECK(ws.status == 200 && field(ws.body, "upgrade") == "checked");
    // A proof whose signature does not match is refused by upstream's check.
    std::string bad = signer.authorized("GET", "/api/auth/session", session.token, f.now);
    CHECK(!bad.empty());
    if (!bad.empty()) {
      char &c = bad[bad.rfind('.') + 3];
      c = c == 'A' ? 'B' : 'A';
    }
    Reply forged = http(f.port, "GET", "/api/auth/session", f.host(),
                        {{"Authorization", "DPoP " + session.token}, {"DPoP", bad}});
    CHECK(forged.status == 401 && field(forged.body, "dpopFailureReason") == "invalid_proof");
    // The proof clock matters: 10 minutes behind is outside upstream's 300 s.
    Reply stale = http(f.port, "GET", "/api/auth/session", f.host(),
                       {{"Authorization", "DPoP " + session.token},
                        {"DPoP", signer.authorized("GET", "/api/auth/session",
                                                   session.token, f.now - 600)}});
    CHECK(stale.status == 401 && field(stale.body, "dpopFailureReason") == "time_window");
    // Every request so far went through upstream verifyDpopProof.
    std::string log = f.control("state").body;
    CHECK(log.find("dpop GET /api/auth/session ok") != std::string::npos);
    CHECK(log.find("dpop POST /api/auth/websocket-ticket/rpc ok") != std::string::npos);
    CHECK(log.find("dpop GET /ws ok") != std::string::npos);
    CHECK(log.find("dpop GET /api/auth/session invalid_signature") != std::string::npos);
  }

  section = "renewal before expiry";
  {
    CHECK(session.ensureFresh(f, signer, f.host(), f.skew) == RefSession::Fresh);
    f.advance(f.accessTtl - 30); // inside the refresh skew
    std::string before = session.token;
    CHECK(session.ensureFresh(f, signer, f.host(), f.skew) == RefSession::Renewed);
    CHECK(session.token != before);
    CHECK(session.expiresAt == f.now + f.accessTtl);
    CHECK(read(f, signer, session.token).status == 200);
  }

  section = "renewal across an idle period";
  {
    f.advance(3 * 86400); // console asleep for 3 days: token long expired
    Reply r = read(f, signer, session.token);
    CHECK(r.status == 401 && field(r.body, "credentialFailureReason") == "session_expired");
    // The expired token still renews: only the session window counts.
    CHECK(session.ensureFresh(f, signer, f.host(), f.skew) == RefSession::Renewed);
    CHECK(read(f, signer, session.token).status == 200);
    // Each renewal moves the window: 29 more idle days (32 since pairing).
    f.advance(29 * 86400);
    CHECK(session.ensureFresh(f, signer, f.host(), f.skew) == RefSession::Renewed);
    CHECK(read(f, signer, session.token).status == 200);
  }

  section = "wrong origin";
  {
    // Proofs signed for another address of T3 do not count here.
    auto otherOrigin = Origin::parse("http://127.0.0.2:" + std::to_string(f.port));
    CHECK(otherOrigin);
    Signer wrong(key, *otherOrigin);
    f.advance(f.accessTtl);
    RefSession copy = session;
    CHECK(copy.ensureFresh(f, wrong, f.host(), f.skew) == RefSession::Kept);
    CHECK(copy.last.status == 401);
    CHECK(field(copy.last.body, "dpopFailureReason") == "request_mismatch");
    CHECK(copy.token == session.token);
    Reply r = read(f, wrong, session.token);
    CHECK(r.status == 401);
    // Another device key cannot renew this device's session.
    DeviceKey otherKey;
    CHECK(otherKey.generate());
    Signer otherDevice(otherKey, *origin);
    RefSession copy2 = session;
    CHECK(copy2.ensureFresh(f, otherDevice, f.host(), f.skew) == RefSession::Ended);
    // Neither attempt touched the real session.
    CHECK(session.ensureFresh(f, signer, f.host(), f.skew) == RefSession::Renewed);
  }

  section = "offline and transient startup";
  {
    // Stand-in for a restart: a new client over the same remembered token
    // and the same key. lan_proof.h keeps the key in memory only, so a real
    // restart needs the key saved with the sign-in (awaits vault.h).
    f.advance(2 * 86400);
    RefSession restarted = session;
    // T3 not running at all: nothing listens on that port.
    int dead = socket(AF_INET, SOCK_STREAM, 0);
    sockaddr_in a{};
    a.sin_family = AF_INET;
    a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    socklen_t len = sizeof a;
    bind(dead, (sockaddr *)&a, sizeof a);
    getsockname(dead, (sockaddr *)&a, &len);
    close(dead);
    Fixture offline;
    offline.port = ntohs(a.sin_port);
    offline.now = f.now;
    CHECK(restarted.ensureFresh(offline, signer, offline.host(), f.skew) == RefSession::Kept);
    CHECK(restarted.last.status == 0 && restarted.token == session.token);
    // T3 answering 503 while it starts.
    f.control("mode", "{\"mode\":\"503\"}");
    CHECK(restarted.ensureFresh(f, signer, f.host(), f.skew) == RefSession::Kept);
    CHECK(restarted.last.status == 503 && restarted.token == session.token);
    f.control("mode", "{\"mode\":\"up\"}");
    CHECK(restarted.ensureFresh(f, signer, f.host(), f.skew) == RefSession::Renewed);
    CHECK(read(f, signer, restarted.token).status == 200);
    session = restarted;
  }

  section = "explicit expiration";
  {
    f.advance(f.window + 1); // idle past the whole window
    CHECK(session.ensureFresh(f, signer, f.host(), f.skew) == RefSession::Ended);
    CHECK(field(session.last.body, "credentialFailureReason") == "session_expired");
    CHECK(!session.signedIn());
    // Pairing again, with a new key, is the way back.
    CHECK(key.generate());
    Reply r = http(f.port, "POST", "/oauth/token", f.host(),
                   {FORM, {"DPoP", signer.tokenExchange(f.now)}},
                   pairBody(f.codes[1]));
    CHECK(r.status == 200 && field(r.body, "token_type") == "DPoP");
    session.token = field(r.body, "access_token");
    session.expiresAt = f.now + atoll(field(r.body, "expires_in").c_str());
    CHECK(read(f, signer, session.token).status == 200);
  }

  section = "revoke";
  {
    f.control("revoke");
    Reply r = read(f, signer, session.token);
    CHECK(r.status == 401 && field(r.body, "credentialFailureReason") == "session_revoked");
    f.advance(f.accessTtl);
    CHECK(session.ensureFresh(f, signer, f.host(), f.skew) == RefSession::Ended);
    CHECK(field(session.last.body, "credentialFailureReason") == "session_revoked");
    CHECK(!session.signedIn());
  }

  section = "pairing without a proof";
  {
    // What direct.js does today: no DPoP header, so T3 hands out a plain
    // Bearer token that cannot renew.
    Reply r = http(f.port, "POST", "/oauth/token", f.host(), {FORM},
                   pairBody(f.codes[2]));
    CHECK(r.status == 200 && field(r.body, "token_type") == "Bearer");
    Reply renew = http(f.port, "POST", "/oauth/token", f.host(),
                       {FORM, {"DPoP", signer.tokenExchange(f.now)}},
                       renewBody(field(r.body, "access_token")));
    CHECK(renew.status == 401);
  }

  if (failures) {
    fprintf(stderr, "lan_renewal_fixture: %d failed\n", failures);
    return 1;
  }
  printf("lan_renewal_fixture: ok (T3 %s)\n", f.revision.substr(0, 12).c_str());
}
