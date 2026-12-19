// Off-renderer transport for Chats and Pulls: the WebSocket
// ticket POST, the read-only Pulls list, opening one pull request (its detail
// read) and the refresh that comes before it (pullRequests.invalidate). Nothing
// else, and no other writes, ever leave the renderer this way (direct.h stays
// the only path).
//
// The renderer builds each request whole (direct.h prepareHttp /
// prepareDispatch: proofs, nonces, masks, waits) before the worker starts. The
// worker gets copies only: it never reads deviceKey, the session, the clock
// offset, origin, the wait settings or Hermes.
//
// Separate slots for Chats and Pulls. start() fills it, poll() empties it once the reply is in, drop()
// empties it at any time. Each job is its own heap object that its worker
// shares, so a dropped job finishes into an object nobody reads again: a late
// reply never reaches a later job. drop() also shuts the dropped job's socket,
// so its worker ends at once.
//
// Lifetime: a worker always ends by its job's deadline (every read waits at
// most until then) or sooner when dropped. At most `maxRunning` workers live,
// dropped ones included. The app is one process whose code stays loaded until
// it exits (the SDK's client.c returns from main; no unloading). At exit the
// slot's destructor shuts the live job's socket; a worker that outlives the
// static destructors touches only its own job and a stack socket, never a
// global, and ends with the process.
#pragma once
#include "direct.h"
#include <atomic>
#include <chrono>
#include <memory>
#include <mutex>
#include <optional>
#include <poll.h>
#include <pthread.h>

namespace reader::async {
constexpr std::string_view ticketPath = "/api/auth/websocket-ticket/rpc";
// Exactly what direct.js request() builds, with nothing after the payload: no
// second "tag" can follow. The payload of `tag`, or nothing.
inline std::optional<std::string_view> envelope(std::string_view body, std::string_view tag) {
  constexpr std::string_view head = R"({"_tag":"Request","id":"1","tag":")",
                             tail = R"(","headers":[],"payload":)";
  if (body.size() > 8192 || !body.starts_with(head))
    return std::nullopt;
  body.remove_prefix(head.size());
  if (!body.starts_with(tag) || !body.substr(tag.size()).starts_with(tail) ||
      !body.ends_with("}"))
    return std::nullopt;
  return body.substr(tag.size() + tail.size(),
                     body.size() - tag.size() - tail.size() - 1);
}
// One JSON object, any content, and nothing after it.
inline bool wholeObject(std::string_view s) {
  if (!s.starts_with("{"))
    return false;
  int depth = 0;
  bool text = false, escape = false;
  for (size_t i = 0; i < s.size(); i++) {
    char c = s[i];
    if (text) {
      if (escape)
        escape = false;
      else if (c == '\\')
        escape = true;
      else if (c == '"')
        text = false;
    } else if (c == '"')
      text = true;
    else if (c == '{' || c == '[')
      depth++;
    else if ((c == '}' || c == ']') && --depth == 0)
      return i + 1 == s.size();
    if (depth < 0)
      return false;
  }
  return false;
}
inline bool pullsList(const std::string &body) {
  auto payload = envelope(body, "pullRequests.list");
  return payload && wholeObject(*payload);
}
// A pull request as mobile/pages.jsx loadDetail() names it, as JSON.stringify
// writes it: exactly these keys in this order, each a string, number or null,
// nothing nested.
inline bool pullRef(std::string_view s) {
  size_t i = 0;
  auto take = [&](std::string_view text) {
    if (!s.substr(i).starts_with(text))
      return false;
    i += text.size();
    return true;
  };
  bool first = true;
  for (std::string_view key : {"projectId", "host", "repository", "number"}) {
    if (!take(first ? "{\"" : ",\"") || !take(key) || !take("\":"))
      return false;
    first = false;
    if (take("\"")) {
      for (bool escape = false;; i++) {
        if (i >= s.size() || (unsigned char)s[i] < 0x20)
          return false;
        if (escape)
          escape = false;
        else if (s[i] == '\\')
          escape = true;
        else if (s[i] == '"')
          break;
      }
      i++;
    } else if (!take("null")) {
      size_t begin = i;
      while (i < s.size() && std::string_view("-+.0123456789eE").find(s[i]) != std::string_view::npos)
        i++;
      if (i == begin)
        return false;
    }
  }
  return take("}") && i == s.size();
}
// Opening a pull request: its detail read, and the refresh before it.
inline bool pullDetail(const std::string &body) {
  auto payload = envelope(body, "pullRequests.detail");
  return payload && pullRef(*payload);
}
inline bool pullInvalidate(const std::string &body) {
  auto payload = envelope(body, "pullRequests.invalidate");
  constexpr std::string_view head = R"({"reference":)";
  return payload && payload->starts_with(head) && payload->ends_with("}") &&
         pullRef(payload->substr(head.size(), payload->size() - head.size() - 1));
}
// The Pulls slot allows the ticket mint (POST, no body), the
// Pulls list read, one pull request's detail read and its refresh. Pairing,
// renewal, comments, reviews, replies and merges stay
// synchronous. Each keeps its own wait (direct.h replyWaitFor: a minute for
// the list, 10 s for the rest).
inline bool allowed(const std::string &path, const std::string &body) {
  return (path == ticketPath && body.empty()) ||
         (path == "ws" && (pullsList(body) || pullDetail(body) || pullInvalidate(body)));
}

struct Job {
  Prepared prepared;
  std::chrono::steady_clock::time_point deadline;
  std::string result;
  std::atomic<bool> done{false}, cancelled{false};
  std::mutex lock; // guards fd
  int fd = -1;     // the connected socket while the worker holds it open
  void cancel() {
    cancelled.store(true);
    std::lock_guard hold(lock);
    if (fd >= 0)
      shutdown(fd, SHUT_RDWR);
  }
};

// direct.h's Socket, with every read bounded by the job's deadline and
// stopped when the job is dropped.
struct JobSocket : Socket {
  Job &job;
  explicit JobSocket(Job &job) : job(job) {}
  ~JobSocket() override {
    std::lock_guard hold(job.lock);
    job.fd = -1; // before rn::Socket closes it: drop() never shuts a reused fd
  }
  bool handshake() override {
    std::lock_guard hold(job.lock);
    job.fd = fd;
    return !job.cancelled.load();
  }
  // Waits as the request says (HTTP: readWait, a minute for Chats) or the
  // socket's own receive timeout (10 s, or the WebSocket reply wait), never
  // past the deadline. Running out is EAGAIN, as a timed-out recv, and sets
  // timedOut: direct.h tells "timeout" from "offline" by them.
  int readBytes(char *p, size_t n) override {
    int64_t left = std::chrono::duration_cast<std::chrono::milliseconds>(
                       job.deadline - std::chrono::steady_clock::now())
                       .count();
    timeval own{};
    socklen_t size = sizeof own;
    if (readWait > 0)   // HTTP: the request's own wait (a minute for Chats)
      left = std::min<int64_t>(left, int64_t(readWait) * 1000);
    else if (!getsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &own, &size) &&
        (own.tv_sec || own.tv_usec))
      left = std::min<int64_t>(left, int64_t(own.tv_sec) * 1000 + (own.tv_usec + 999) / 1000);
    pollfd ready{fd, POLLIN, 0};
    if (job.cancelled.load() || left <= 0 ||
        ::poll(&ready, 1, int(std::min<int64_t>(left, 1 << 30))) == 0) {
      errno = job.cancelled.load() ? ECONNABORTED : EAGAIN;
      if (!job.cancelled.load())
        timedOut = true;
      return -1;
    }
    return rn::Socket::readBytes(p, n);
  }
  int writeBytes(const char *p, size_t n) override {
    if (job.cancelled.load()) {
      errno = ECONNABORTED;
      return -1;
    }
    return Socket::writeBytes(p, n);
  }
};

// Workers alive now, dropped ones included (trivially destructible: safe to
// touch even after the static destructors ran).
inline std::atomic<int> running{0};
constexpr int maxRunning = 3;
// A worker's whole run: the connect and upgrade waits (10 s each) and the
// reply wait, with room for the reply to arrive.
inline int deadlineSeconds(const Prepared &p) {
  return (p.ws ? p.wait : std::max(0, p.wait - replyWait)) + 3 * replyWait;
}

inline void *work(void *arg) {
  std::unique_ptr<std::shared_ptr<Job>> owner(static_cast<std::shared_ptr<Job> *>(arg));
  auto &job = **owner;
  try {
    JobSocket socket(job);
    job.result = socket.send(job.prepared);
  } catch (...) {
    job.result = "offline";
  }
  job.done.store(true, std::memory_order_release);
  owner.reset();
  running.fetch_sub(1);
  return nullptr;
}

struct Slot {
  std::shared_ptr<Job> job;
  ~Slot() {
    if (job)
      job->cancel();
  }
};
inline Slot slot, chats;
constexpr std::string_view chatsPath = "/api/orchestration/shell?omitIdleSubagents=1&omitOlderSettled=1";

// Renderer thread only. True once the request is under way (or already
// answered without any network I/O, as directT3 would: "invalid"...).
inline bool start(const std::string &path, const std::string &key,
                  const std::string &body, const std::string &scheme, Slot &slot = reader::async::slot) {
  if (slot.job || (&slot == &chats ? path != chatsPath || !body.empty() : !allowed(path, body)))
    return false;
  auto job = std::make_shared<Job>();
  job->prepared = path == "ws" ? Socket::prepareDispatch(key, body, scheme)
                               : prepareHttp(path, key, body, scheme);
  if (!job->prepared.fail.empty()) {
    job->result = job->prepared.fail;
    job->done.store(true);
    slot.job = std::move(job);
    return true;
  }
  if (running.fetch_add(1) >= maxRunning) {
    running.fetch_sub(1);
    return false;
  }
  job->deadline = std::chrono::steady_clock::now() +
                  std::chrono::seconds(deadlineSeconds(job->prepared));
  pthread_attr_t attr;
  if (pthread_attr_init(&attr)) {
    running.fetch_sub(1);
    return false;
  }
  auto owner = new std::shared_ptr<Job>(job);
  pthread_t thread;
  int failed = pthread_attr_setstacksize(&attr, 256 * 1024) ||
               pthread_attr_setdetachstate(&attr, PTHREAD_CREATE_DETACHED) ||
               pthread_create(&thread, &attr, work, owner);
  pthread_attr_destroy(&attr);
  if (failed) {
    delete owner;
    running.fetch_sub(1);
    return false;
  }
  slot.job = std::move(job);
  return true;
}
// Renderer thread only. Nothing while idle or pending; else the reply, once.
inline std::optional<std::string> poll(Slot &slot = reader::async::slot) {
  if (!slot.job || !slot.job->done.load(std::memory_order_acquire))
    return std::nullopt;
  auto result = std::move(slot.job->result);
  slot.job.reset();
  return result;
}
// Renderer thread only. Forgets the job, pending or answered, and stops it.
inline void drop(Slot &slot = reader::async::slot) {
  if (slot.job)
    slot.job->cancel();
  slot.job.reset();
}
} // namespace reader::async
