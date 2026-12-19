// How long the app's own WebSocket code (direct.h dispatch) waits for an RPC
// reply, against a loopback stand-in for T3. Synthetic data only.
//
// A cold Pulls list makes T3 read every repository from its forge (CLI calls
// may take up to a minute upstream), so only that read-only request
// (pullRequests.list) waits a minute for its reply. Every other request,
// writes included, and connecting and the upgrade keep 10 seconds. A reply
// that never comes says so ("timeout", not "offline"), a request is sent once,
// and the existing size and frame bounds hold.
//
// Run: build/direct-wait-test
// direct_wait.test.mjs also runs it as `direct-wait-test dispatch <reply wait>
// <Pulls list wait> <ticket> <payload>` against its own loopback fixture
// (T3_TEST_PORT), so direct.js reaches this real dispatch.
#include "direct.h"
#include <chrono>
#include <cstdio>
#include <netinet/in.h>
#include <poll.h>
#include <thread>

static int failures;
#define CHECK(x)                                                               \
  do {                                                                         \
    if (!(x)) {                                                                \
      fprintf(stderr, "%s:%d: %s\n", __FILE__, __LINE__, #x);                  \
      failures++;                                                              \
    }                                                                          \
  } while (0)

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

// A synthetic pullRequests.list Exit, about `bytes` long.
static std::string listReply(size_t bytes) {
  std::string entries;
  for (int i = 0; entries.size() < bytes; i++)
    entries += std::string(i ? "," : "") + "{\"number\":" + std::to_string(i) +
               ",\"title\":\"" + std::string(900, 'x') + "\"}";
  return "{\"_tag\":\"Exit\",\"requestId\":\"1\",\"exit\":{\"_tag\":\"Success\","
         "\"value\":{\"entries\":[" + entries + "],\"errors\":[]}}}";
}

enum class Reply { Delayed, Silent, Close, TooLarge, NoUpgrade };

static std::string lastPayload; // what the fixture unmasked from the request

// One connection: the upgrade, the client's request frame, then `reply`.
static void serve(Reply reply, int delaySeconds, size_t bytes) {
  lastPayload.clear();
  int fd = accept(listener, nullptr, nullptr);
  if (fd < 0)
    return;
  std::string got;
  if (!readUntil(fd, got, "\r\n\r\n")) {
    close(fd);
    return;
  }
  if (reply == Reply::NoUpgrade) {
    // Never answer the upgrade; wait for the client to give up.
    char c;
    recv(fd, &c, 1, 0);
    close(fd);
    return;
  }
  auto at = got.find("Sec-WebSocket-Key: ") + 19;
  auto key = got.substr(at, got.find("\r\n", at) - at) +
             "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
  unsigned char digest[20];
  mbedtls_sha1((const unsigned char *)key.data(), key.size(), digest);
  std::string head = "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n"
                     "Connection: Upgrade\r\nSec-WebSocket-Accept: " +
                     reader::base64(digest, 20) + "\r\n\r\n";
  send(fd, head.data(), head.size(), MSG_NOSIGNAL);
  got.erase(0, got.find("\r\n\r\n") + 4);
  // The masked request frame: two header bytes, a 16-bit length when the
  // payload is 126 bytes or more, the mask, then the payload.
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
      lastPayload += char(got[mask + 4 + i] ^ got[mask + i % 4]);
  if (reply == Reply::Close) {
    close(fd);
    return;
  }
  std::this_thread::sleep_for(std::chrono::seconds(delaySeconds));
  if (reply != Reply::Silent) {
    auto wire = serverFrame(listReply(bytes));
    send(fd, wire.data(), wire.size(), MSG_NOSIGNAL);
  }
  // Hold the socket open until the client is done with it.
  char c;
  recv(fd, &c, 1, 0);
  close(fd);
}

// Payloads exactly as direct.js request() builds them.
static std::string payload(const std::string &tag, const std::string &body = "{}") {
  return "{\"_tag\":\"Request\",\"id\":\"1\",\"tag\":\"" + tag +
         "\",\"headers\":[],\"payload\":" + body + "}";
}
static const std::string pullsList =
    payload("pullRequests.list", "{\"state\":\"open\",\"involvement\":\"all\",\"limit\":20}");

static std::string ask(Reply reply, int delaySeconds, size_t bytes, double *took = nullptr,
                       const std::string &request = pullsList) {
  std::thread server(serve, reply, delaySeconds, bytes);
  auto begin = std::chrono::steady_clock::now();
  std::string got;
  {
    reader::Socket socket;
    got = socket.dispatch("ticket", request);
  }
  if (took)
    *took = std::chrono::duration<double>(std::chrono::steady_clock::now() - begin).count();
  server.join();
  return got;
}

// No second connection is waiting: the request was not sent again.
static bool noRetry() {
  pollfd p{listener, POLLIN, 0};
  return poll(&p, 1, 200) == 0;
}

// HTTP: one request answered after `delay` seconds with a small JSON body
// (silent: never answered, held open until the app gives up; close_: closed
// at once). Times socket.http().
static std::string askHttp(const std::string &path, double delay, double *took,
                           bool silent = false, bool close_ = false) {
  std::thread server([&] {
    int fd = accept(listener, nullptr, nullptr);
    if (fd < 0)
      return;
    std::string got;
    if (!close_ && readUntil(fd, got, "\r\n\r\n")) {
      if (silent) {
        char b;
        while (recv(fd, &b, 1, 0) > 0) {}   // until the app closes its end
      } else {
        std::this_thread::sleep_for(std::chrono::milliseconds(int(delay * 1000)));
        std::string body = "{\"projects\":[],\"threads\":[]}";
        std::string reply = "HTTP/1.0 200 OK\r\nContent-Length: " +
                            std::to_string(body.size()) + "\r\n\r\n" + body;
        send(fd, reply.data(), reply.size(), MSG_NOSIGNAL);
      }
    }
    close(fd);
  });
  std::string result;
  auto start = std::chrono::steady_clock::now();
  {
    reader::Socket socket;
    result = socket.http(path, "sample-token", "");
    *took = std::chrono::duration<double>(std::chrono::steady_clock::now() - start).count();
  }
  server.join();
  return result;
}

int main(int argc, char **argv) {
  // Helper for direct_wait.test.mjs: one real dispatch, result on stdout.
  if (argc == 6 && !strcmp(argv[1], "dispatch") && getenv("T3_TEST_PORT")) {
    reader::replyWait = atoi(argv[2]);
    reader::pullsListWait = atoi(argv[3]);
    reader::Socket socket;
    fputs(socket.dispatch(argv[4], argv[5]).c_str(), stdout);
    return 0;
  }
  // direct.h reads T3_TEST_PORT once at start: bind first, then run again.
  if (!getenv("T3_TEST_PORT")) {
    int fd = socket(AF_INET, SOCK_STREAM, 0);
    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    socklen_t length = sizeof addr;
    if (fd < 0 || bind(fd, (sockaddr *)&addr, sizeof addr) || listen(fd, 4) ||
        getsockname(fd, (sockaddr *)&addr, &length))
      return 1;
    setenv("T3_TEST_PORT", std::to_string(ntohs(addr.sin_port)).c_str(), 1);
    setenv("T3_TEST_LISTENER", std::to_string(fd).c_str(), 1);
    execv("/proc/self/exe", argv);
    return 1;
  }
  listener = atoi(getenv("T3_TEST_LISTENER"));
  CHECK(reader::replyWait == 10 && reader::pullsListWait == 60);
  double took = 0;

  // A slow, large Pulls list: past 10 s, in a 64-bit length frame. Read whole.
  auto list = ask(Reply::Delayed, 12, 1536 * 1024, &took);
  CHECK(lastPayload == pullsList);
  CHECK(list.rfind("{\"_tag\":\"Exit\"", 0) == 0);
  CHECK(list.size() > 1536 * 1024 && list.size() < 1600 * 1024);
  CHECK(took >= 11.5);

  // Any other read still gives up after 10 s, and says it timed out.
  auto config = ask(Reply::Delayed, 12, 64, &took, payload("server.getConfig"));
  CHECK(lastPayload == payload("server.getConfig"));
  CHECK(config == "timeout");
  CHECK(took >= 9.5 && took < 11.5);
  CHECK(noRetry());

  // A write too: 10 s, sent once, never repeated.
  auto write = payload("orchestration.dispatchCommand",
                       "{\"threadId\":\"thread:a\",\"type\":\"message.dispatch\"}");
  auto sent = ask(Reply::Silent, 0, 0, &took, write);
  CHECK(lastPayload == write);
  CHECK(sent == "timeout");
  CHECK(took >= 9.5 && took < 11.5);
  CHECK(noRetry());

  // Connecting and the upgrade keep 10 s, even for the Pulls list.
  auto upgrade = ask(Reply::NoUpgrade, 0, 0, &took);
  CHECK(upgrade == "offline");
  CHECK(took >= 9.5 && took < 11.5);

  // Shortened waits: the Pulls list wait is bounded too.
  reader::replyWait = 1;
  reader::pullsListWait = 2;
  auto silent = ask(Reply::Silent, 0, 0, &took);
  CHECK(silent == "timeout");
  CHECK(took >= 1.5 && took < 4);

  // Only the exact Pulls list method gets the longer wait: not a similar
  // name, not another method whose payload mentions it.
  reader::pullsListWait = 30;
  for (auto &other :
       {payload("pullRequests.listAll"), payload("pullRequests.lis"),
        payload("pullRequests.detail", "{\"tag\":\"pullRequests.list\"}"),
        std::string("{\"_tag\":\"Request\",\"id\":\"2\",\"tag\":\"pullRequests.list\","
                    "\"headers\":[],\"payload\":{}}")}) {
    auto got = ask(Reply::Delayed, 3, 64, &took, other);
    CHECK(got == "timeout");
    CHECK(took < 2.5);
  }
  auto quick = ask(Reply::Delayed, 3, 64, &took);
  CHECK(quick.rfind("{\"_tag\":\"Exit\"", 0) == 0);
  CHECK(took >= 2.5 && took < 6);

  // A dropped connection is still a lost connection, at once.
  reader::replyWait = 10;
  reader::pullsListWait = 60;
  auto closed = ask(Reply::Close, 0, 0, &took);
  CHECK(closed == "offline");
  CHECK(took < 5);

  // HTTP: the Chats list (the shell snapshot) waits its own longer wait, as
  // a large T3 history takes T3 9 s or more to read; other reads keep the
  // reply wait. Running out says "timeout", a closed connection "offline".
  CHECK(reader::shellWait == 60);
  reader::replyWait = 1;
  reader::shellWait = 3;
  const std::string shellPath = "/api/orchestration/shell?omitIdleSubagents=1&omitOlderSettled=1";
  auto slowShell = askHttp(shellPath, 2, &took);
  CHECK(slowShell.rfind("{\"projects\"", 0) == 0);
  CHECK(took >= 1.8 && took < 3);
  auto silentShell = askHttp(shellPath, 0, &took, true);
  CHECK(silentShell == "timeout");
  CHECK(took >= 2.8 && took < 4.5);
  auto slowThread = askHttp("/api/orchestration/threads/a/bounded", 2, &took);
  CHECK(slowThread == "timeout");
  CHECK(took >= 0.8 && took < 1.8);
  auto closedShell = askHttp(shellPath, 0, &took, false, true);
  CHECK(closedShell == "offline");
  CHECK(took < 0.8);
  reader::replyWait = 10;
  reader::shellWait = 60;

  // Bounds kept: over 4 MiB is refused before reading it.
  auto big = ask(Reply::TooLarge, 0, 4 * 1024 * 1024 + 64);
  CHECK(big == "413");

  if (failures)
    return 1;
  puts("direct_wait_test: ok");
  return 0;
}
