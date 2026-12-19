// Trusted LAN only. HTTP and WebSocket share the same T3 origin, fixed for
// the app's run: baked into a build with T3_HOST, or read once at start from
// server.txt in a store build (server_file.h). No usable address: nothing
// connects at all.
// No redirects, proxy, cookie jar or automatic write retries.
// Sessions paired with this device's key (DPoP) send a fresh proof from
// lan_proof.h on every request; older Bearer sessions still work.
#pragma once
#include "random.h"
#include "http.h"
#include "lan_proof.h"
#include "server_file.h"
#include <algorithm>
#include <arpa/inet.h>
#include <cctype>
#include <cerrno>
#include <cstring>
#include <mbedtls/base64.h>
#include <mbedtls/sha1.h>
#include <poll.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <unistd.h>

namespace reader {
#ifdef __PROSPERO__
#include "origin.h"
#ifdef T3_PORTABLE
static const char *const serverFile = serverfile::path;
static const serverfile::Setting startSetting = serverfile::load(serverFile);
#else
static const char *const serverFile = nullptr;
static const serverfile::Setting startSetting{bakedServer, bakedPort, {}};
#endif
#else
// Desktop tests only: T3_TEST_PORT points the app at a loopback fixture on
// another port, and testClock moves the proof clock with the fixture's.
// T3_TEST_SERVER_FILE makes it a store build with that file as server.txt.
static const char *const serverFile = getenv("T3_TEST_SERVER_FILE");
static const serverfile::Setting startSetting =
    serverFile ? serverfile::load(serverFile)
               : serverfile::Setting{
                     "127.0.0.1",
                     getenv("T3_TEST_PORT") ? atoi(getenv("T3_TEST_PORT")) : 43774, {}};
inline int64_t testClock = 0;
#endif
// The address can change once per run at most: from unconfigured (nothing has
// ever connected, no saved sign-in was read) to the one the user typed in.
// Unconfigured: an empty address, port 0 and an empty origin. Socket refuses
// to start, and signin.h / vault.h match no saved sign-in to an empty origin.
static const bool portable = serverFile != nullptr;
static bool configured = false;
static std::string serverHost;
static const char *server = "";
static int port = 0;
static std::string origin;
// This device's proof key for the current DPoP session. Memory only, except
// when the user opts in to keeping the sign-in (signin.h).
inline lanproof::DeviceKey deviceKey;
static std::optional<lanproof::Origin> proofOrigin;
static bool useServer(const serverfile::Setting &s) {
  if (configured || !s.ok())
    return false;
  serverHost = s.host;
  server = serverHost.c_str();
  port = s.port;
  origin = serverHost + ":" + std::to_string(port);
  proofOrigin = lanproof::Origin::parse("http://" + origin);
  configured = true;
  return true;
}
static const bool startConfigured = useServer(startSetting);
// The address the user typed in (store builds only): "invalid", "fixed" (a
// build with T3_HOST), "unsaved" (server.txt couldn't be written), "ok"
// (saved and in use now) or "restart" (saved, used from the next start: an
// address already in use never changes under a running app).
static std::string setServer(const std::string &text) {
  auto s = serverfile::parse(text);
  if (!s.ok())
    return "invalid";
  if (!portable)
    return "fixed";
  if (!serverfile::save(serverFile, s))
    return "unsaved";
  if (configured)
    return "restart";
  useServer(s);
  return "ok";
}
// Seconds to wait for a WebSocket RPC reply once the request is sent: 10,
// like connecting and the upgrade. Only the read-only Pulls list waits a
// minute: T3 answers a cold one only after reading every repository from its
// forge (each CLI call may take up to a minute upstream). direct.js request()
// builds every payload with these exact leading bytes, so any other method,
// writes included, keeps 10 s. Tests shorten them.
inline int replyWait = 10;
inline int pullsListWait = 60;
// The Chats list (the shell snapshot) waits a minute for T3's answer too: on a
// large T3 history T3 takes 9 s or more to read it (seen on a 15 GB state
// database), and with the sign-in check and the network that ran past 10 s.
inline int shellWait = 60;
constexpr std::string_view shellPath = "/api/orchestration/shell";
constexpr std::string_view pullsListRequest =
    R"({"_tag":"Request","id":"1","tag":"pullRequests.list",)";
static int replyWaitFor(const std::string &payload) {
  return payload.starts_with(pullsListRequest) ? pullsListWait : replyWait;
}
static int64_t proofTime() {
#ifdef __PROSPERO__
  return time(nullptr);
#else
  return time(nullptr) + testClock;
#endif
}
static std::string percentDecode(const std::string &s) {
  std::string out;
  for (size_t i = 0; i < s.size(); i++) {
    if (s[i] == '%' && i + 2 < s.size() && isxdigit((unsigned char)s[i + 1]) &&
        isxdigit((unsigned char)s[i + 2])) {
      out += char(strtol(s.substr(i + 1, 2).c_str(), nullptr, 16));
      i += 2;
    } else
      out += s[i];
  }
  return out;
}
static std::string base64(const unsigned char *bytes, size_t n) {
  unsigned char out[64];
  size_t length;
  if (mbedtls_base64_encode(out, sizeof out, &length, bytes, n))
    return {};
  return std::string((char *)out, length);
}
// One request, built whole on the renderer (proofs, nonces, masks, waits) so
// that sending it reads nothing shared: not deviceKey, the proof clock, origin
// or the wait settings. send() may then run on any thread (async.h).
struct Prepared {
  std::string fail;    // set: the raw result, with no network I/O at all
  bool ws = false, dpop = false;
  std::string request; // the HTTP request, or the WebSocket upgrade
  std::string accept;  // the expected Sec-WebSocket-Accept
  std::string frame;   // the masked request frame (empty: too large)
  std::string masks;   // 4 bytes for each later client frame (pong, close)
  int wait = 10;       // seconds to wait for the reply (WebSocket, or HTTP)
};
// One mask per frame the reply loop may send (at most 32 pongs, one close).
constexpr size_t maskCount = 33;
static std::string maskedFrame(unsigned opcode, const std::string &body,
                               const unsigned char mask[4]) {
  std::string wire(1, char(128 | opcode));
  if (body.size() < 126)
    wire += char(128 | body.size());
  else {
    wire += char(254);
    wire += char(body.size() >> 8);
    wire += char(body.size());
  }
  wire.append((const char *)mask, 4);
  for (size_t i = 0; i < body.size(); i++)
    wire += char(body[i] ^ mask[i % 4]);
  return wire;
}
// scheme "DPoP": sign with deviceKey. Pairing and renewal go to
// /oauth/token with a token-exchange proof; everything else carries
// Authorization: DPoP and a proof bound to the token.
static Prepared prepareHttp(const std::string &path, const std::string &token,
                            const std::string &body,
                            const std::string &scheme = "Bearer") {
  Prepared p;
  bool pairing = path == "/oauth/token";
  p.dpop = scheme == "DPoP";
  bool diff = path == "/api/pull-requests/diff";
  bool post = pairing || diff || path == "/api/auth/websocket-ticket/rpc";
  if ((!post && path.rfind("/api/orchestration/", 0) != 0) ||
      path.find_first_of("\r\n ") != std::string::npos ||
      token.find_first_of("\r\n") != std::string::npos || body.size() > 2048) {
    p.fail = "invalid";
    return p;
  }
  p.wait = path.starts_with(shellPath) ? shellWait : replyWait;
  std::string req = (post ? "POST " : "GET ") + path +
                    " HTTP/1.0\r\nHost: " + origin +
                    "\r\nConnection: close\r\nAccept: "
                    "application/json\r\nx-t3-orchestration-protocol: 2\r\n";
  if (p.dpop) {
    std::string proof;
    if (deviceKey.valid() && proofOrigin) {
      lanproof::Signer signer(deviceKey, *proofOrigin);
      proof = pairing ? signer.tokenExchange(proofTime())
                      : signer.authorized(post ? "POST" : "GET", path, token,
                                          proofTime());
    }
    if (proof.empty()) {
      p.fail = "invalid";
      return p;
    }
    req += "DPoP: " + proof + "\r\n";
  }
  if (!pairing)
    req += std::string("Authorization: ") + (p.dpop ? "DPoP " : "Bearer ") +
           token + "\r\n";
  if (pairing)
    req += "Content-Type: application/x-www-form-urlencoded\r\n";
  if (diff)
    req += "Content-Type: application/json\r\n";
  if (post)
    req += "Content-Length: " + std::to_string(body.size()) + "\r\n";
  p.request = req + "\r\n" + body;
  return p;
}
struct Socket : rn::Socket {
  Socket():rn::Socket(reader::server,reader::port){}
  // HTTP: each read waits up to readWait seconds (0: the socket's own 10 s).
  // A read that runs out sets timedOut: T3 is slow, not unreachable.
  int readWait = 0;
  bool timedOut = false;
  int readBytes(char *p, size_t n) override {
    if (readWait > 0) {
      pollfd ready{fd, POLLIN, 0};
      if (::poll(&ready, 1, readWait * 1000) == 0) {
        timedOut = true;
        errno = EAGAIN;
        return -1;
      }
    }
    int got = rn::Socket::readBytes(p, n);
    if (got < 0 && (errno == EAGAIN || errno == EWOULDBLOCK))
      timedOut = true;
    return got;
  }
  // Fails closed before any socket when no T3 address is set.
  std::string start(const std::string &request) {
    if (!configured)
      return "offline";
    return rn::Socket::start(request);
  }
  std::string masks; // dispatch: the prepared masks, used up front to back
  std::string http(const std::string &path, const std::string &token,
                   const std::string &body, const std::string &scheme = "Bearer") {
    return send(prepareHttp(path, token, body, scheme));
  }
  // Sends a prepared request. Reads only `p` and this socket.
  std::string send(const Prepared &p) {
    if (!p.fail.empty())
      return p.fail;
    return p.ws ? sendDispatch(p) : sendHttp(p);
  }
  std::string sendHttp(const Prepared &p) {
    readWait = p.wait;
    timedOut = false;
    auto status = start(p.request);
    if (status == "offline" && timedOut)
      return "timeout";
    if (status == "401" && p.dpop)
      return refusal();
    if (status != "200")
      return status;
    auto body = readBody(6 * 1024 * 1024);
    return body == "offline" && timedOut ? "timeout" : body;
  }
  // A DPoP 401 that names a proof problem (clock, replay, key) says nothing
  // about the session itself: "401:dpop:<reason>". Plain "401" means T3
  // refused the token or the session.
  std::string refusal() {
    auto body = readBody(4096);
    auto at = body.find("\"dpopFailureReason\":\"");
    if (at == std::string::npos)
      return "401";
    at += 21;
    auto end = body.find('"', at);
    auto reason = body.substr(at, end == std::string::npos ? 0 : end - at);
    if (reason.empty() || reason.size() > 32 ||
        reason.find_first_not_of("abcdefghijklmnopqrstuvwxyz_") != std::string::npos)
      reason = "invalid_proof";
    return "401:dpop:" + reason;
  }
  bool upload(const std::string &path, const std::string &mime, std::string bytes) {
    constexpr std::string_view prefix = "/api/attachments/upload/";
    if (!path.starts_with(prefix) || path.size() > 4096 ||
        path.size() == prefix.size() || path.substr(prefix.size()) == "." ||
        path.substr(prefix.size()) == ".." ||
        path.find_first_not_of("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_.-", prefix.size()) != std::string::npos ||
        mime.empty() || mime.find_first_not_of("abcdefghijklmnopqrstuvwxyz0123456789/.-") != std::string::npos)
      return false;
    // The signed path grants this upload only. Do not attach the session.
    auto status = start("POST " + path + " HTTP/1.0\r\nHost: " + origin +
                        "\r\nConnection: close\r\nContent-Type: " + mime +
                        "\r\nContent-Length: " + std::to_string(bytes.size()) +
                        "\r\n\r\n" + bytes);
    return status.size() == 3 && status[0] == '2';
  }
  std::string asset(const std::string &path, bool text = false) {
    // T3 signed assets use /api/assets/<signature>/<filename>. No bearer,
    // redirects or external URLs. Reject path traversal and control bytes.
    if (path.size() > 16384 || !path.starts_with("/api/assets/") ||
        path.find_first_of("\\?#") != std::string::npos ||
        std::any_of(path.begin(), path.end(),
                    [](unsigned char c) { return c <= 32 || c >= 127; }))
      return {};
    auto slash = path.find('/', 12);
    if (slash == std::string::npos || slash == 12 || slash + 1 == path.size() ||
        path.find('/', slash + 1) != std::string::npos ||
        path.find_first_not_of(
            "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_.-",
            12) != slash)
      return {};
    auto file = path.substr(slash + 1);
    if (path.substr(12, slash - 12) == "." ||
        path.substr(12, slash - 12) == ".." || file == "." || file == "..")
      return {};
    if (start(
            "GET " + path + " HTTP/1.0\r\nHost: " + origin +
            "\r\nConnection: close\r\nAccept: " + (text ? "text/*, application/json" : "image/jpeg, image/png, application/pdf, video/mp4, video/quicktime") + "\r\n\r\n") !=
        "200")
      return {};
    bool ok = false;
    auto bytes = readBody(text ? 65536 : 2 * 1024 * 1024, &ok);
    return ok ? bytes : std::string{};
  }
  // Control frames only (pong, close): each takes the next prepared mask.
  bool frame(unsigned opcode, const std::string &body) {
    if (masks.size() < 4 || body.size() > 125)
      return false;
    auto wire = maskedFrame(opcode, body, (const unsigned char *)masks.data());
    masks.erase(0, 4);
    return sendAll(wire);
  }
  // Builds the upgrade, its proof and every frame's mask up front.
  static Prepared prepareDispatch(const std::string &ticket,
                                  const std::string &payload,
                                  const std::string &scheme = "Bearer") {
    Prepared p;
    p.ws = true;
    if (ticket.empty() || ticket.size() > 4096 ||
        ticket.find_first_not_of("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRS"
                                 "TUVWXYZ0123456789-_.~%") != std::string::npos) {
      p.fail = "invalid";
      return p;
    }
    unsigned char nonce[16], digest[20], mask[4 * (maskCount + 1)];
    if (randomBytes(nullptr, nonce, sizeof nonce) ||
        randomBytes(nullptr, mask, sizeof mask)) {
      p.fail = "offline";
      return p;
    }
    auto key = base64(nonce, sizeof nonce);
    auto challenge = key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
    if (mbedtls_sha1((unsigned char *)challenge.data(), challenge.size(),
                     digest)) {
      p.fail = "offline";
      return p;
    }
    p.accept = base64(digest, sizeof digest);
    // A DPoP session's ticket is bound to its key: the upgrade carries a
    // proof over the raw ticket as ?dpop= (a WebSocket cannot set headers).
    std::string upgrade;
    if (scheme == "DPoP") {
      if (deviceKey.valid() && proofOrigin)
        upgrade = lanproof::Signer(deviceKey, *proofOrigin)
                      .webSocketUpgrade(percentDecode(ticket), proofTime());
      if (upgrade.empty()) {
        p.fail = "invalid";
        return p;
      }
      upgrade = "&dpop=" + upgrade;
    }
    p.request = "GET /ws?orchestrationProtocol=2&wsTicket=" + ticket + upgrade +
                " HTTP/1.1\r\nHost: " + origin +
                "\r\nConnection: Upgrade\r\nUpgrade: "
                "websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: " +
                key + "\r\n\r\n";
    // Too large a request is still found only after the upgrade, as before.
    if (payload.size() <= 8192)
      p.frame = maskedFrame(1, payload, mask + 4 * maskCount);
    p.masks.assign((const char *)mask, 4 * maskCount);
    p.wait = replyWaitFor(payload);
    return p;
  }
  std::string dispatch(const std::string &ticket, const std::string &payload,
                       const std::string &scheme = "Bearer") {
    return send(prepareDispatch(ticket, payload, scheme));
  }
  std::string sendDispatch(const Prepared &p) {
    masks = p.masks;
    auto status = start(p.request);
    if (status != "101")
      return status;
    if (header("sec-websocket-accept") != p.accept)
      return "format";
    if (p.frame.empty() || !sendAll(p.frame))
      return "offline";
    timeval wait{p.wait, 0};
    if (setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &wait, sizeof wait))
      return "offline";
    // A closed or reset socket is "offline"; no reply in time is "timeout".
    auto lost = [] {
      return errno == EAGAIN || errno == EWOULDBLOCK ? "timeout" : "offline";
    };
    std::string response, part;
    auto get = [&](size_t n) {
      errno = 0;
      return take(n, part);
    };
    bool first = true;
    for (int i = 0; i < 32; i++) {
      if (!get(2))
        return lost();
      constexpr size_t limit = 4 * 1024 * 1024;
      unsigned a = (unsigned char)part[0], op = a & 15;
      uint64_t n = (unsigned char)part[1];
      if ((a & 112) || n > 127 || (op >= 8 && (!(a & 128) || n > 125)))
        return "format";
      if (n == 126 || n == 127) {
        if (!get(n == 127 ? 8 : 2))
          return lost();
        n = 0;
        for (unsigned char byte : part)
          n = (n << 8) | byte;
      }
      if (op < 8 && n > limit - response.size())
        return "413";
      if (!get(n))
        return lost();
      if (op == 9) {
        if (n > 125 || !frame(10, part))
          return "offline";
        continue;
      }
      if (op == 10)
        continue;
      if (op != (first ? 1u : 0u))
        return "format";
      first = false;
      response += part;
      if (a & 128) {
        frame(8, "");
        return response;
      }
    }
    return "format";
  }
};
} // namespace reader
