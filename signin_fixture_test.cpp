// Stay signed in, end to end over loopback: the app's own request code
// (direct.h Socket, lan_proof.h proofs, signin.h storage) against
// lan_renewal_fixture.ts, which checks every proof with upstream
// verifyDpopProof from the pinned commit. Offline; the fixture makes up its
// own pairing codes and accounts. direct.js's renewal rules are checked in
// session.test.mjs with the replies seen here.
//
// Run from the port root: build/signin-fixture-test [lan_renewal_fixture.ts]
#include <cstdio>
#include <cstdlib>
#include <ctime>
#include <string>
#include <sys/wait.h>
#include <unistd.h>
#include <vector>

static int failures;
#define CHECK(x)                                                               \
  do {                                                                         \
    if (!(x)) {                                                                \
      fprintf(stderr, "%s:%d: %s\n", __FILE__, __LINE__, #x);                  \
      failures++;                                                              \
    }                                                                          \
  } while (0)

static std::string field(const std::string &json, const char *key) {
  std::string k = std::string("\"") + key + "\":";
  size_t at = json.find(k);
  if (at == std::string::npos)
    return {};
  at += k.size();
  if (json[at] == '"')
    return json.substr(at + 1, json.find('"', at + 1) - at - 1);
  return json.substr(at, json.find_first_of(",}]", at) - at);
}

// The parent starts the fixture and runs this binary again with
// T3_TEST_PORT set, since direct.h reads the port once at start.
static int parent(int argc, char **argv) {
  int up[2], down[2];
  if (pipe(up) || pipe(down))
    return 1;
  std::string now = std::to_string(time(nullptr));
  pid_t fixture = fork();
  if (!fixture) {
    dup2(down[0], 0), dup2(up[1], 1);
    close(up[0]), close(up[1]), close(down[0]), close(down[1]);
    execlp("bun", "bun", argc > 1 ? argv[1] : "lan_renewal_fixture.ts",
           now.c_str(), (char *)nullptr);
    _exit(127);
  }
  close(up[1]), close(down[0]);
  FILE *out = fdopen(up[0], "r");
  char line[4096];
  if (!out || !fgets(line, sizeof line, out)) {
    fprintf(stderr, "signin_fixture: no fixture (bun and the pinned T3 source are needed)\n");
    return 1;
  }
  std::string j = line, codes;
  size_t list = j.find("\"pairingCodes\":[");
  for (size_t p = j.find('"', list + 16); p < j.find(']', list);
       p = j.find('"', p + 1)) {
    size_t e = j.find('"', p + 1);
    codes += j.substr(p + 1, e - p - 1) + " ";
    p = e;
  }
  setenv("T3_TEST_PORT", field(j, "port").c_str(), 1);
  setenv("T3_TEST_CODES", codes.c_str(), 1);
  setenv("T3_TEST_ACCESS_TTL", field(j, "accessTtl").c_str(), 1);
  pid_t child = fork();
  if (!child) {
    close(down[1]);
    execl("/proc/self/exe", argv[0], (char *)nullptr);
    _exit(127);
  }
  int status = 1;
  waitpid(child, &status, 0);
  close(down[1]); // the fixture exits when its stdin closes
  waitpid(fixture, nullptr, 0);
  return WIFEXITED(status) ? WEXITSTATUS(status) : 1;
}

#include "signin.h"

// The fixture's /_fixture/* controls, through a plain socket.
static std::string control(const char *path, const std::string &body = "{}") {
  rn::Socket s(reader::server, reader::port);
  if (s.start(std::string("POST ") + path + " HTTP/1.0\r\nHost: " +
              reader::origin + "\r\nContent-Type: application/json\r\n" +
              "Content-Length: " + std::to_string(body.size()) + "\r\n\r\n" +
              body) != "200")
    return {};
  return s.readBody(1 << 20);
}
static std::string http(const std::string &path, const std::string &token,
                        const std::string &body = "", const char *scheme = "DPoP") {
  reader::Socket s;
  return s.http(path, token, body, scheme);
}
static const std::string exchange =
    "grant_type=urn:ietf:params:oauth:grant-type:token-exchange"
    "&requested_token_type=urn:ietf:params:oauth:token-type:access_token";
static const std::string shell =
    "/api/orchestration/shell?omitIdleSubagents=1&omitOlderSettled=1";
static std::string renew(const std::string &token) {
  return http("/oauth/token", "",
              exchange +
                  "&subject_token_type=urn:ietf:params:oauth:token-type:"
                  "access_token&subject_token=" +
                  token);
}
static void advance(long seconds) {
  control("/_fixture/advance", "{\"seconds\":" + std::to_string(seconds) + "}");
  reader::testClock += seconds;
}

static int child() {
  std::vector<std::string> codes;
  for (std::string all = getenv("T3_TEST_CODES"); !all.empty();) {
    codes.push_back(all.substr(0, all.find(' ')));
    all.erase(0, all.find(' ') + 1);
  }
  long ttl = atol(getenv("T3_TEST_ACCESS_TTL"));
  CHECK(codes.size() == 3 && ttl > 120);
  signin::local("forget", "", "", "");

  // Pair with a fresh key: T3 binds the session to it and says DPoP.
  CHECK(signin::key("new") == "ok");
  auto grant = http("/oauth/token", "",
                    exchange +
                        "&subject_token_type=urn:t3:params:oauth:token-type:"
                        "environment-bootstrap&subject_token=" +
                        codes[0] +
                        "&client_label=FruitBasket+PS5+LAN&scope=orchestration%"
                        "3Aread%20orchestration%3Aoperate");
  CHECK(field(grant, "token_type") == "DPoP");
  auto token = field(grant, "access_token");
  CHECK(!token.empty());
  CHECK(http(shell, token).starts_with("{"));
  // The same token without a proof, as Bearer, is refused.
  CHECK(http(shell, token, "", "Bearer").starts_with("401"));
  // WebSocket: a ticket minted with a proof, then an upgrade proof over it.
  auto ticket = field(http("/api/auth/websocket-ticket/rpc", token), "ticket");
  CHECK(!ticket.empty());
  {
    reader::Socket s;
    CHECK(s.dispatch(ticket, "{}", "DPoP") == "200"); // the fixture checks, never upgrades
  }
  auto log = control("/_fixture/state");
  CHECK(log.find("dpop GET /ws ok") != std::string::npos);
  CHECK(log.find("dpop POST /api/auth/websocket-ticket/rpc ok") != std::string::npos);

  // Opt in, then a restart: the key leaves memory, the file brings it back.
  std::string saved = R"({"scope":"s","token":")" + token + R"(","type":"DPoP"})";
  CHECK(signin::local("keep", saved, "DPoP", "") == "ok");
  CHECK(signin::key("drop") == "ok");
  CHECK(http(shell, token) == "invalid"); // nothing is sent without a key
  CHECK(signin::local("resume", "", "", "") == saved);

  // Two hours later the token has run out. T3 refuses it with a plain 401,
  // and renewing with the kept key brings a fresh one on the same session.
  advance(2 * 3600);
  CHECK(http(shell, token) == "401");
  auto renewed = renew(token);
  CHECK(field(renewed, "token_type") == "DPoP");
  auto fresh = field(renewed, "access_token");
  CHECK(!fresh.empty() && fresh != token);
  CHECK(http(shell, fresh).starts_with("{"));
  // A lost renewal reply loses nothing: the old token still renews.
  CHECK(field(renew(token), "token_type") == "DPoP");

  // A wrong console clock is a proof problem, not a revoked session.
  reader::testClock += 600;
  CHECK(http(shell, fresh) == "401:dpop:time_window");
  CHECK(renew(fresh) == "401:dpop:time_window");
  reader::testClock -= 600;

  // Another key cannot renew this session (a copied token alone is useless).
  signin::key("new");
  CHECK(renew(fresh) == "401");
  CHECK(signin::local("resume", "", "", "") == saved);

  // T3 down: a status, never a refusal; nothing is forgotten here.
  control("/_fixture/mode", R"({"mode":"503"})");
  CHECK(renew(fresh) == "503");
  control("/_fixture/mode", R"({"mode":"up"})");

  // Revoked in desktop T3: renewal gets a plain 401.
  control("/_fixture/revoke");
  CHECK(renew(fresh) == "401");
  CHECK(http(shell, fresh) == "401");

  // Idle past the renewal window: pair again.
  signin::key("new");
  auto second = http("/oauth/token", "",
                     exchange +
                         "&subject_token_type=urn:t3:params:oauth:token-type:"
                         "environment-bootstrap&subject_token=" +
                         codes[1] + "&scope=orchestration%3Aread");
  auto old = field(second, "access_token");
  CHECK(!old.empty());
  advance(31L * 86400);
  CHECK(renew(old) == "401");

  signin::local("forget", "", "", "");
  if (failures) {
    fprintf(stderr, "signin_fixture: %d failed\n", failures);
    return 1;
  }
  puts("signin_fixture: ok");
  return 0;
}

int main(int argc, char **argv) {
  return getenv("T3_TEST_PORT") ? child() : parent(argc, argv);
}
