// The off-renderer transport (async.h) against a loopback stand-in for T3.
// Synthetic data only.
//
// Only the WebSocket ticket POST, the Pulls list read, one pull request's
// detail read and its refresh (pullRequests.invalidate) may start, each in the
// exact shape direct.js and mobile/pages.jsx build; anything else (comments,
// reviews, replies, merges, other reads) is refused before any connection. Proofs are made before the worker
// starts (clearing the key or moving the clock afterwards changes nothing it
// sends). A slow ticket or list leaves the caller free, the reply comes back
// once, exactly as directT3 would return it. Lost connections, silence and a
// server that trickles bytes all end within the job's bounds. Dropping a job
// stops its worker at once and its late reply never reaches the next job.
// Returning from main with a job in flight exits cleanly.
//
// Run: build/direct-async-test
#include "async.h"
#include <chrono>
#include <cstdio>
#include <netinet/in.h>
#include <sys/wait.h>
#include <thread>

static int failures;
#define CHECK(x)                                                               \
  do {                                                                         \
    if (!(x)) {                                                                \
      fprintf(stderr, "%s:%d: %s\n", __FILE__, __LINE__, #x);                  \
      failures++;                                                              \
    }                                                                          \
  } while (0)

using Clock = std::chrono::steady_clock;
static double since(Clock::time_point t) {
  return std::chrono::duration<double>(Clock::now() - t).count();
}
static void nap(int ms) { std::this_thread::sleep_for(std::chrono::milliseconds(ms)); }

static int listener = -1;

static bool readUntil(int fd, std::string &got, const std::string &end) {
  char buf[4096];
  while (got.find(end) == std::string::npos) {
    auto n = recv(fd, buf, sizeof buf, 0);
    if (n <= 0)
      return false;
    got.append(buf, n);
  }
  return true;
}
static void sendText(int fd, const std::string &s) {
  send(fd, s.data(), s.size(), MSG_NOSIGNAL);
}
// Waits up to `ms` for the client to hang up; the time it took, or -1.
static double hangup(int fd, int ms) {
  auto begin = Clock::now();
  pollfd p{fd, POLLIN, 0};
  char c;
  while (since(begin) * 1000 < ms) {
    if (poll(&p, 1, 20) > 0 && recv(fd, &c, 1, MSG_DONTWAIT) <= 0)
      return since(begin);
  }
  return -1;
}

static std::string serverFrame(const std::string &body) {
  std::string wire(1, char(0x81));
  if (body.size() < 126)
    wire += char(body.size());
  else if (body.size() < 65536) {
    wire += char(126);
    wire += char(body.size() >> 8);
    wire += char(body.size());
  } else {
    wire += char(127);
    for (int i = 7; i >= 0; i--)
      wire += char(uint64_t(body.size()) >> (8 * i));
  }
  return wire + body;
}

// What one connection saw and did.
struct Seen {
  std::string head, payload;
  double hungUp = -1; // set by Hold/Ticket waits: seconds until the client left
};

enum class Ticket { Reply, Hold };
// The ticket mint: optionally late, then a JSON ticket.
static void serveTicket(Seen *seen, int delayMs, std::string body, Ticket how) {
  int fd = accept(listener, nullptr, nullptr);
  if (fd < 0)
    return;
  readUntil(fd, seen->head, "\r\n\r\n");
  if (how == Ticket::Hold) {
    seen->hungUp = hangup(fd, delayMs);
  } else {
    nap(delayMs);
    sendText(fd, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n"
                 "Content-Length: " + std::to_string(body.size()) + "\r\n\r\n" + body);
    hangup(fd, 2000);
  }
  close(fd);
}

enum class Ws { Reply, Silent, Close, Trickle, Hold };
static void serveWs(Seen *seen, Ws how, int delayMs, std::string reply) {
  int fd = accept(listener, nullptr, nullptr);
  if (fd < 0)
    return;
  std::string got;
  if (!readUntil(fd, got, "\r\n\r\n")) {
    close(fd);
    return;
  }
  seen->head = got.substr(0, got.find("\r\n\r\n") + 4);
  auto at = got.find("Sec-WebSocket-Key: ") + 19;
  auto key = got.substr(at, got.find("\r\n", at) - at) +
             "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
  unsigned char digest[20];
  mbedtls_sha1((const unsigned char *)key.data(), key.size(), digest);
  sendText(fd, "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n"
               "Connection: Upgrade\r\nSec-WebSocket-Accept: " +
                   reader::base64(digest, 20) + "\r\n\r\n");
  got.erase(0, got.find("\r\n\r\n") + 4);
  size_t length = 0, mask = 2;
  auto complete = [&] {
    if (got.size() < 2)
      return false;
    length = (unsigned char)got[1] & 127;
    mask = 2;
    if (length == 126) {
      if (got.size() < 4)
        return false;
      length = (size_t((unsigned char)got[2]) << 8) | (unsigned char)got[3];
      mask = 4;
    }
    return got.size() >= mask + 4 + length;
  };
  char buf[4096];
  ssize_t n;
  while (!complete() && (n = recv(fd, buf, sizeof buf, 0)) > 0)
    got.append(buf, n);
  if (complete())
    for (size_t i = 0; i < length; i++)
      seen->payload += char(got[mask + 4 + i] ^ got[mask + i % 4]);
  switch (how) {
  case Ws::Close:
    break;
  case Ws::Hold:
    seen->hungUp = hangup(fd, delayMs);
    break;
  case Ws::Trickle: {
    // A frame that says 1000 bytes, then one byte at a time: each read
    // succeeds, so only the job's deadline ends it.
    std::string start = "\x81\x7e\x03\xe8";
    sendText(fd, start);
    auto begin = Clock::now();
    while (since(begin) * 1000 < delayMs && send(fd, "x", 1, MSG_NOSIGNAL) == 1)
      nap(200);
    break;
  }
  default:
    nap(delayMs);
    if (how == Ws::Reply)
      sendText(fd, serverFrame(reply));
    hangup(fd, 3000);
  }
  close(fd);
}

// No connection is waiting: nothing was sent.
static bool noConnection(int ms = 200) {
  pollfd p{listener, POLLIN, 0};
  return poll(&p, 1, ms) == 0;
}

// Payloads exactly as direct.js request() builds them.
static std::string payload(const std::string &tag, const std::string &body = "{}") {
  return "{\"_tag\":\"Request\",\"id\":\"1\",\"tag\":\"" + tag +
         "\",\"headers\":[],\"payload\":" + body + "}";
}
static const std::string pullsList = payload(
    "pullRequests.list", "{\"state\":\"open\",\"involvement\":\"all\",\"limit\":20}");
static const std::string listExit =
    "{\"_tag\":\"Exit\",\"requestId\":\"1\",\"exit\":{\"_tag\":\"Success\","
    "\"value\":{\"entries\":[{\"number\":7,\"title\":\"synthetic\"}],\"errors\":[]}}}";
// Opening a pull request (mobile/pages.jsx loadDetail): the detail read, and
// on refresh the invalidate before it.
static const std::string prRef =
    "{\"projectId\":\"project-1\",\"host\":\"github.com\",\"repository\":\"o/r\",\"number\":7}";
static const std::string prDetail = payload("pullRequests.detail", prRef);
static const std::string prInvalidate =
    payload("pullRequests.invalidate", "{\"reference\":" + prRef + "}");
static const std::string detailExit =
    "{\"_tag\":\"Exit\",\"requestId\":\"1\",\"exit\":{\"_tag\":\"Success\","
    "\"value\":{\"number\":7,\"title\":\"synthetic\",\"state\":\"open\"}}}";
static const std::string invalidateExit =
    "{\"_tag\":\"Exit\",\"requestId\":\"1\",\"exit\":{\"_tag\":\"Success\",\"value\":null}}";
static const std::string ticketPath = "/api/auth/websocket-ticket/rpc";
static const std::string ticketJson = "{\"ticket\":\"synthetic-ticket.1\"}";

// Polls like the renderer would between frames until the job answers.
static std::optional<std::string> await(double seconds, int *frames = nullptr) {
  auto begin = Clock::now();
  while (since(begin) < seconds) {
    if (auto got = reader::async::poll())
      return got;
    if (frames)
      ++*frames;
    nap(10);
  }
  return std::nullopt;
}
static bool settle(double seconds) {
  auto begin = Clock::now();
  while (reader::async::running.load() && since(begin) < seconds)
    nap(10);
  return reader::async::running.load() == 0;
}

static std::string base64UrlDecode(std::string s) {
  for (char &c : s)
    c = c == '-' ? '+' : c == '_' ? '/' : c;
  while (s.size() % 4)
    s += '=';
  unsigned char out[4096];
  size_t n = 0;
  if (mbedtls_base64_decode(out, sizeof out, &n, (const unsigned char *)s.data(), s.size()))
    return {};
  return std::string((char *)out, n);
}
// The "DPoP: <jwt>" header, or ?dpop=<jwt> in the upgrade.
static std::string proofIn(const std::string &head, const std::string &marker) {
  auto at = head.find(marker);
  if (at == std::string::npos)
    return {};
  at += marker.size();
  return head.substr(at, head.find_first_of("\r\n &", at) - at);
}

// Child for the exit checks: a job in flight, then main returns.
static int exitWhilePending(int waitMs) {
  reader::replyWait = 30;
  reader::pullsListWait = 60;
  if (!reader::async::start("ws", "ticket", pullsList, "Bearer"))
    return 3;
  nap(waitMs);
  return 0; // static destructors run with the worker still reading
}

int main(int argc, char **argv) {
  if (argc == 3 && !strcmp(argv[1], "exit-pending") && getenv("T3_TEST_PORT"))
    return exitWhilePending(atoi(argv[2]));
  // direct.h reads T3_TEST_PORT once at start: bind first, then run again.
  if (!getenv("T3_TEST_PORT")) {
    int fd = socket(AF_INET, SOCK_STREAM, 0);
    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    socklen_t length = sizeof addr;
    int on = 1; // (the port is bound again after "nobody listening")
    setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &on, sizeof on);
    if (fd < 0 || bind(fd, (sockaddr *)&addr, sizeof addr) || listen(fd, 16) ||
        getsockname(fd, (sockaddr *)&addr, &length))
      return 1;
    setenv("T3_TEST_PORT", std::to_string(ntohs(addr.sin_port)).c_str(), 1);
    setenv("T3_TEST_LISTENER", std::to_string(fd).c_str(), 1);
    execv("/proc/self/exe", argv);
    return 1;
  }
  listener = atoi(getenv("T3_TEST_LISTENER"));
  namespace async = reader::async;

  // Idle: nothing to poll, dropping nothing is harmless.
  CHECK(!async::poll());
  async::drop();
  CHECK(!async::poll());

  // Only the ticket mint, the Pulls list read, the detail read and its
  // refresh: no other writes, no other reads, no look-alikes. Refused before
  // any connection.
  for (auto &[path, body] : std::initializer_list<std::pair<std::string, std::string>>{
           {"/oauth/token", "grant_type=x"},
           {"/api/orchestration/shell", ""},
           {"/api/pull-requests/diff", "{}"},
           {ticketPath, "{}"},
           {ticketPath + "?x", ""},
           {"/api/auth/websocket-ticket", ""},
           {"ws", payload("orchestration.dispatchCommand",
                          "{\"threadId\":\"thread:a\",\"type\":\"message.dispatch\"}")},
           {"ws", payload("pullRequests.listAll")},
           {"ws", payload("pullRequests.detail", "{\"tag\":\"pullRequests.list\"}")},
           {"ws", payload("pullRequests.merge")},
           {"ws", pullsList.substr(0, pullsList.size() - 1) + ",\"tag\":\"pullRequests.merge\"}"},
           {"ws", pullsList + " "},
           {"ws", pullsList.substr(0, pullsList.size() - 2)},
           {"ws", payload("pullRequests.list", "[]")},
           {"ws", payload("pullRequests.list", "{\"a\":\"}\"}") + "x"},
           {"ws", "{\"_tag\":\"Request\",\"id\":\"2\",\"tag\":\"pullRequests.list\","
                  "\"headers\":[],\"payload\":{}}"},
           {"ws", payload("pullRequests.list", "{\"q\":\"" + std::string(9000, 'x') + "\"}")},
           // Pull request writes and other reads, with the very same reference.
           {"ws", payload("pullRequests.comment", prRef.substr(0, prRef.size() - 1) + ",\"body\":\"x\"}")},
           {"ws", payload("pullRequests.submitReview", prRef.substr(0, prRef.size() - 1) +
                          ",\"verdict\":\"approve\",\"expectedHeadSha\":\"a\",\"body\":\"\",\"comments\":[]}")},
           {"ws", payload("pullRequests.replyToThread", prRef.substr(0, prRef.size() - 1) +
                          ",\"threadId\":\"t\",\"body\":\"x\"}")},
           {"ws", payload("pullRequests.merge", prRef)},
           {"ws", payload("pullRequests.merge", "{\"reference\":" + prRef + "}")},
           {"ws", payload("pullRequests.activity", prRef)},
           {"ws", payload("pullRequests.comment", prRef)},
           {"ws", payload("pullRequests.detailX", prRef)},
           {"ws", payload("pullRequests.invalidateAll", "{\"reference\":" + prRef + "}")},
           {"ws", payload("issues.detail", prRef)},
           // Look-alike details: extra, missing, reordered, nested or smuggled fields.
           {"ws", payload("pullRequests.detail", prRef.substr(0, prRef.size() - 1) + ",\"body\":\"x\"}")},
           {"ws", payload("pullRequests.detail", "{\"projectId\":\"p\",\"host\":\"h\",\"repository\":\"r\"}")},
           {"ws", payload("pullRequests.detail", "{\"host\":\"h\",\"projectId\":\"p\",\"repository\":\"r\",\"number\":1}")},
           {"ws", payload("pullRequests.detail", "{\"projectId\":{\"tag\":\"pullRequests.merge\"},\"host\":\"h\",\"repository\":\"r\",\"number\":1}")},
           {"ws", payload("pullRequests.detail", "{\"projectId\":\"p\",\"host\":\"h\",\"repository\":\"r\",\"number\":[1]}")},
           {"ws", payload("pullRequests.detail", "{\"projectId\":\"p\",\"host\":\"h\",\"repository\":\"r\",\"number\":}")},
           {"ws", payload("pullRequests.detail", "{\"projectId\":\"p\\\",\"host\":\"h\",\"repository\":\"r\",\"number\":1}")},
           {"ws", payload("pullRequests.detail", "{\"projectId\":\"p\n\",\"host\":\"h\",\"repository\":\"r\",\"number\":1}")},
           {"ws", payload("pullRequests.detail", "{\"reference\":" + prRef + "}")},
           {"ws", payload("pullRequests.detail", prRef) + " "},
           {"ws", payload("pullRequests.detail", prRef + ",\"tag\":\"pullRequests.merge\"")},
           {"ws", "{\"_tag\":\"Request\",\"id\":\"2\",\"tag\":\"pullRequests.detail\","
                  "\"headers\":[],\"payload\":" + prRef + "}"},
           {"ws", payload("pullRequests.detail", "{\"projectId\":\"" + std::string(9000, 'x') +
                          "\",\"host\":\"h\",\"repository\":\"r\",\"number\":1}")},
           // Look-alike refreshes.
           {"ws", payload("pullRequests.invalidate", prRef)},
           {"ws", payload("pullRequests.invalidate", "{}")},
           {"ws", payload("pullRequests.invalidate", "{\"reference\":" + prRef + ",\"all\":true}")},
           {"ws", payload("pullRequests.invalidate", "{\"all\":true,\"reference\":" + prRef + "}")},
           {"ws", payload("pullRequests.invalidate", "{\"reference\":" + prRef + "}") + "x"},
           {"ws", "{\"_tag\":\"Request\",\"id\":\"1\",\"tag\":\"pullRequests.invalidate\","
                  "\"headers\":[\"x\"],\"payload\":{\"reference\":" + prRef + "}}"},
           {ticketPath, prDetail},
           {"/api/pull-requests/detail", prRef},
       }) {
    CHECK(!async::start(path, "token", body, "Bearer"));
    CHECK(!async::poll());
  }
  CHECK(async::allowed("ws", payload("pullRequests.list", "{\"q\":\"}\\\"{\",\"n\":[1,{}]}")));
  CHECK(async::allowed("ws", prDetail));
  CHECK(async::allowed("ws", prInvalidate));
  CHECK(async::allowed("ws", payload("pullRequests.detail",
      "{\"projectId\":\"p\\\"}{\",\"host\":null,\"repository\":\"o/r\",\"number\":12}")));
  CHECK(!async::allowed(ticketPath, prDetail) && !async::allowed("ws", ""));
  CHECK(noConnection());

  // A slow ticket: start returns at once, the caller keeps going, the slot
  // is busy, the reply comes once and equals what directT3 returns.
  {
    Seen seen;
    std::thread server(serveTicket, &seen, 1500, ticketJson, Ticket::Reply);
    auto begin = Clock::now();
    CHECK(async::start(ticketPath, "token-a", "", "Bearer"));
    CHECK(since(begin) < 0.1);
    CHECK(!async::poll());
    CHECK(!async::start("ws", "ticket", pullsList, "Bearer")); // busy
    int frames = 0;
    auto got = await(5, &frames);
    CHECK(got && *got == ticketJson);
    CHECK(frames > 50); // ~1.5 s of 10 ms frames went on meanwhile
    CHECK(since(begin) >= 1.4);
    CHECK(!async::poll()); // consumed
    server.join();
    CHECK(seen.head.starts_with("POST " + ticketPath + " HTTP/1.0\r\n"));
    CHECK(seen.head.find("Authorization: Bearer token-a\r\n") != std::string::npos);
    CHECK(seen.head.find("Content-Length: 0\r\n") != std::string::npos);
    CHECK(settle(1));

    Seen again;
    std::thread second(serveTicket, &again, 0, ticketJson, Ticket::Reply);
    reader::Socket socket;
    CHECK(socket.http(ticketPath, "token-a", "", "Bearer") == *got);
    second.join();
    CHECK(again.head == seen.head); // the same request, sync or not
  }

  // DPoP: the proof is made before the worker starts. Clearing the key and
  // moving the clock right after start changes nothing that is sent.
  {
    CHECK(reader::deviceKey.generate());
    auto header = lanproof::detail::base64Url(
        R"({"typ":"dpop+jwt","alg":"ES256","jwk":)" + reader::deviceKey.publicJwk() + "}");
    int64_t iat = time(nullptr) + reader::testClock;
    Seen seen;
    std::thread server(serveTicket, &seen, 300, ticketJson, Ticket::Reply);
    CHECK(async::start(ticketPath, "token-d", "", "DPoP"));
    reader::deviceKey.clear();
    reader::testClock += 100000;
    auto got = await(5);
    CHECK(got && *got == ticketJson);
    server.join();
    auto proof = proofIn(seen.head, "DPoP: ");
    CHECK(proof.starts_with(header + "."));
    auto claims = base64UrlDecode(proof.substr(header.size() + 1, proof.find('.', header.size() + 1) - header.size() - 1));
    CHECK(claims.find("\"htm\":\"POST\"") != std::string::npos);
    CHECK(claims.find("\"iat\":" + std::to_string(iat)) != std::string::npos ||
          claims.find("\"iat\":" + std::to_string(iat + 1)) != std::string::npos);
    CHECK(seen.head.find("Authorization: DPoP token-d\r\n") != std::string::npos);
    // Without a key, start answers "invalid" itself, like directT3: no
    // connection, no worker.
    CHECK(async::start(ticketPath, "token-d", "", "DPoP"));
    CHECK(reader::async::running.load() == 0);
    auto none = async::poll();
    CHECK(none && *none == "invalid");
    CHECK(noConnection());
    reader::testClock -= 100000;
  }

  // The Pulls list: slow, waited for off the caller; the upgrade proof is
  // bound to the raw ticket and made up front.
  reader::replyWait = 1;
  reader::pullsListWait = 3;
  {
    CHECK(reader::deviceKey.generate());
    auto header = lanproof::detail::base64Url(
        R"({"typ":"dpop+jwt","alg":"ES256","jwk":)" + reader::deviceKey.publicJwk() + "}");
    Seen seen;
    std::thread server(serveWs, &seen, Ws::Reply, 2000, listExit);
    auto begin = Clock::now();
    CHECK(async::start("ws", "synthetic-ticket.1%7E", pullsList, "DPoP"));
    CHECK(since(begin) < 0.1);
    reader::deviceKey.clear();
    reader::pullsListWait = 1; // changing the waits later changes nothing either
    int frames = 0;
    auto got = await(8, &frames);
    CHECK(got && *got == listExit);
    CHECK(since(begin) >= 1.9 && frames > 100);
    server.join();
    CHECK(seen.payload == pullsList);
    CHECK(seen.head.starts_with("GET /ws?orchestrationProtocol=2&wsTicket=synthetic-ticket.1%7E&dpop=" + header + "."));
    auto jwt = proofIn(seen.head, "&dpop=");
    auto claims = base64UrlDecode(jwt.substr(header.size() + 1, jwt.find('.', header.size() + 1) - header.size() - 1));
    CHECK(claims.find("\"htm\":\"GET\"") != std::string::npos);
    CHECK(settle(1));
    reader::pullsListWait = 3;
  }

  // The same reply as the synchronous dispatch.
  {
    Seen a, b;
    std::thread server(serveWs, &a, Ws::Reply, 200, listExit);
    CHECK(async::start("ws", "ticket", pullsList, "Bearer"));
    auto got = await(5);
    server.join();
    std::thread again(serveWs, &b, Ws::Reply, 200, listExit);
    std::string sync;
    {
      reader::Socket socket;
      sync = socket.dispatch("ticket", pullsList);
    }
    again.join();
    CHECK(got && *got == sync && sync == listExit);
    CHECK(a.payload == b.payload);
  }

  // Opening a pull request: a slow detail read leaves the caller free, the
  // slot stays busy (no second request while it runs), the reply comes once,
  // the same as the synchronous dispatch, and the request is sent only once.
  {
    Seen seen;
    std::thread server(serveWs, &seen, Ws::Reply, 800, detailExit);
    auto begin = Clock::now();
    CHECK(async::start("ws", "ticket", prDetail, "Bearer"));
    CHECK(since(begin) < 0.1);
    CHECK(!async::poll());
    CHECK(!async::start("ws", "ticket", prDetail, "Bearer"));     // busy: not sent twice
    CHECK(!async::start("ws", "ticket", prInvalidate, "Bearer")); // busy
    int frames = 0;
    auto got = await(5, &frames);
    CHECK(got && *got == detailExit);
    CHECK(since(begin) >= 0.7 && frames > 40);
    CHECK(!async::poll()); // consumed
    server.join();
    CHECK(seen.payload == prDetail);
    CHECK(noConnection()); // sent once
    CHECK(settle(1));
    Seen sync;
    std::thread again(serveWs, &sync, Ws::Reply, 100, detailExit);
    std::string direct;
    {
      reader::Socket socket;
      direct = socket.dispatch("ticket", prDetail);
    }
    again.join();
    CHECK(direct == *got && sync.payload == seen.payload);
  }
  // The refresh, then the detail read, one after the other through the slot.
  {
    Seen first, second;
    std::thread server(serveWs, &first, Ws::Reply, 300, invalidateExit);
    CHECK(async::start("ws", "ticket", prInvalidate, "Bearer"));
    auto cleared = await(5);
    CHECK(cleared && *cleared == invalidateExit);
    server.join();
    CHECK(first.payload == prInvalidate);
    std::thread next(serveWs, &second, Ws::Reply, 300, detailExit);
    CHECK(async::start("ws", "ticket", prDetail, "Bearer"));
    auto got = await(5);
    CHECK(got && *got == detailExit);
    next.join();
    CHECK(second.payload == prDetail);
    CHECK(noConnection());
    CHECK(settle(1));
  }
  // Silence on a detail read or a refresh: "timeout" after the ordinary reply
  // wait (1 s here), not the Pulls list's minute (3 s here); sent once.
  for (auto &body : {prDetail, prInvalidate}) {
    Seen seen;
    std::thread server(serveWs, &seen, Ws::Silent, 4000, "");
    auto begin = Clock::now();
    CHECK(async::start("ws", "ticket", body, "Bearer"));
    auto got = await(10);
    CHECK(got && *got == "timeout");
    CHECK(since(begin) >= 0.8 && since(begin) < 2.2);
    server.join();
    CHECK(seen.payload == body);
    CHECK(noConnection());
    CHECK(settle(1));
  }
  // Leaving a pull request while it loads: dropping stops the worker at
  // once, the next one opened gets only its own reply, nothing is resent.
  {
    Seen held, next;
    std::thread server(serveWs, &held, Ws::Hold, 3000, "");
    CHECK(async::start("ws", "ticket", prDetail, "Bearer"));
    nap(300);
    auto dropped = Clock::now();
    async::drop();
    CHECK(!async::poll());
    auto other = payload("pullRequests.detail",
        "{\"projectId\":\"project-1\",\"host\":\"github.com\",\"repository\":\"o/r\",\"number\":8}");
    std::thread second(serveWs, &next, Ws::Reply, 200, detailExit);
    CHECK(async::start("ws", "ticket", other, "Bearer"));
    auto got = await(5);
    CHECK(got && *got == detailExit);
    CHECK(!async::poll());
    server.join();
    second.join();
    CHECK(held.payload == prDetail && next.payload == other);
    CHECK(held.hungUp >= 0 && held.hungUp < 3);
    CHECK(since(dropped) < 2.5);
    CHECK(noConnection());
    CHECK(settle(1));
  }

  // A lost connection says so at once.
  {
    Seen seen;
    std::thread server(serveWs, &seen, Ws::Close, 0, "");
    auto begin = Clock::now();
    CHECK(async::start("ws", "ticket", pullsList, "Bearer"));
    auto got = await(5);
    CHECK(got && *got == "offline");
    CHECK(since(begin) < 1);
    server.join();
  }
  // Nobody listening at all: refused at once.
  {
    close(listener);
    CHECK(async::start(ticketPath, "token", "", "Bearer"));
    auto got = await(12);
    CHECK(got && *got == "offline");
    int fresh = socket(AF_INET, SOCK_STREAM, 0), on = 1;
    setsockopt(fresh, SOL_SOCKET, SO_REUSEADDR, &on, sizeof on);
    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    addr.sin_port = htons(reader::port);
    CHECK(!bind(fresh, (sockaddr *)&addr, sizeof addr) && !listen(fresh, 16));
    listener = fresh;
  }

  // Silence: "timeout" after the Pulls list wait, not before, not much after.
  {
    Seen seen;
    std::thread server(serveWs, &seen, Ws::Silent, 6000, "");
    auto begin = Clock::now();
    CHECK(async::start("ws", "ticket", pullsList, "Bearer"));
    auto got = await(10);
    CHECK(got && *got == "timeout");
    CHECK(since(begin) >= 2.8 && since(begin) < 4.5);
    server.join();
    CHECK(noConnection()); // sent once
  }

  // A server that trickles one byte at a time: every read succeeds, so only
  // the job's deadline ends it (Pulls list wait + 3 x reply wait = 6 s).
  {
    Seen seen;
    std::thread server(serveWs, &seen, Ws::Trickle, 9000, "");
    auto begin = Clock::now();
    CHECK(async::start("ws", "ticket", pullsList, "Bearer"));
    auto got = await(12);
    CHECK(got && *got == "timeout");
    CHECK(since(begin) >= 5.8 && since(begin) < 7);
    CHECK(settle(1));
    server.join();
  }

  // Drop while pending: the worker hangs up at once and is gone; the next
  // job starts straight away and gets only its own reply.
  {
    Seen held;
    std::thread server(serveWs, &held, Ws::Hold, 3000, "");
    CHECK(async::start("ws", "ticket", pullsList, "Bearer"));
    nap(300); // well into waiting for the reply
    auto dropped = Clock::now();
    async::drop();
    CHECK(!async::poll());
    Seen next;
    std::thread second(serveTicket, &next, 200, ticketJson, Ticket::Reply);
    CHECK(async::start(ticketPath, "token-b", "", "Bearer"));
    auto got = await(5);
    CHECK(got && *got == ticketJson);
    CHECK(!async::poll());
    server.join();
    second.join();
    CHECK(held.hungUp >= 0 && held.hungUp < 3);
    CHECK(since(dropped) < 2.5);
    CHECK(settle(1));
  }

  // A late reply to a dropped job never reaches the next one. The dropped
  // ticket is still being answered while the next job runs.
  {
    Seen late, next;
    std::thread first(serveTicket, &late, 400, "{\"ticket\":\"stale\"}", Ticket::Reply);
    CHECK(async::start(ticketPath, "token-a", "", "Bearer"));
    nap(50);
    async::drop();
    std::thread second(serveTicket, &next, 800, ticketJson, Ticket::Reply);
    CHECK(async::start(ticketPath, "token-b", "", "Bearer"));
    auto got = await(5);
    CHECK(got && *got == ticketJson);
    CHECK(!async::poll());
    first.join();
    second.join();
    CHECK(settle(1));
  }

  // A finished but unread job dropped: its reply is gone, the slot is free.
  {
    Seen seen;
    std::thread server(serveTicket, &seen, 0, "{\"ticket\":\"unread\"}", Ticket::Reply);
    CHECK(async::start(ticketPath, "token", "", "Bearer"));
    server.join();
    CHECK(settle(2));
    async::drop();
    CHECK(!async::poll());
    Seen next;
    std::thread again(serveTicket, &next, 0, ticketJson, Ticket::Reply);
    CHECK(async::start(ticketPath, "token", "", "Bearer"));
    auto got = await(5);
    CHECK(got && *got == ticketJson);
    again.join();
  }

  // Start and drop over and over: never more than maxRunning workers, all
  // gone soon after.
  {
    std::atomic<bool> stop{false};
    std::thread sink([&] {
      while (!stop) {
        pollfd p{listener, POLLIN, 0};
        if (poll(&p, 1, 20) > 0) {
          int fd = accept(listener, nullptr, nullptr);
          if (fd >= 0) {
            hangup(fd, 3000);
            close(fd);
          }
        }
      }
    });
    int started = 0, most = 0;
    for (int i = 0; i < 40; i++) {
      started += async::start("ws", "ticket", pullsList, "Bearer");
      most = std::max(most, async::running.load());
      async::drop();
      nap(5);
    }
    CHECK(started >= 30);
    CHECK(most <= async::maxRunning);
    CHECK(settle(2));
    stop = true;
    sink.join();
  }

  // Leaving with a job in flight (main returns, static destructors run while
  // its worker reads): a clean exit, at once, every time.
  {
    std::atomic<bool> stop{false};
    std::thread sink([&] {
      while (!stop) {
        pollfd p{listener, POLLIN, 0};
        if (poll(&p, 1, 20) > 0) {
          int fd = accept(listener, nullptr, nullptr);
          if (fd >= 0)
            std::thread([fd] { hangup(fd, 3000); close(fd); }).detach();
        }
      }
    });
    for (int i = 0; i < 20; i++) {
      auto begin = Clock::now();
      pid_t child = fork();
      if (!child) {
        auto wait = std::to_string(i % 4 * 50);
        execl("/proc/self/exe", "direct-async-test", "exit-pending", wait.c_str(), nullptr);
        _exit(9);
      }
      int status = 0;
      waitpid(child, &status, 0);
      CHECK(WIFEXITED(status) && WEXITSTATUS(status) == 0);
      CHECK(since(begin) < 1.5);
    }
    stop = true;
    sink.join();
    nap(100);
  }

  if (failures)
    return 1;
  puts("direct_async_test: ok");
  return 0;
}
