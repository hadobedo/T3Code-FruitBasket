// Checks restore_diag.h (built with -DT3_RESTORE_DIAG): each way a saved
// sign-in can stop at start leaves one fixed line, and no line ever carries the
// fake token, code, key, address or path. Fake files under build/ only. Run from
// a folder of its own (the Makefile's RN_STATE).
#include "signin.h"
#include <cassert>
#include <cstdio>
#include <fstream>
#include <iterator>
#include <vector>

static std::vector<std::string> lines;
static void capture(const char *line) { lines.emplace_back(line); }
static std::string bytes(const char *path) {
  std::ifstream f(path, std::ios::binary);
  return {std::istreambuf_iterator<char>(f), {}};
}
static void put(const char *path, const std::string &s, mode_t m = 0600) {
  unlink(path);
  int fd = open(path, O_WRONLY | O_CREAT | O_TRUNC, 0600);
  assert(fd >= 0);
  assert(write(fd, s.data(), s.size()) == ssize_t(s.size()));
  fchmod(fd, m);
  close(fd);
}
// Runs one step and returns its lines, joined.
template <class F> static std::string run(F f) {
  lines.clear();
  f();
  std::string all;
  for (auto &l : lines)
    all += (all.empty() ? "" : "|") + l;
  return all;
}
static void expect(const std::string &got, const std::string &want) {
  if (got != want) {
    fprintf(stderr, "restore_diag: got \"%s\", want \"%s\"\n", got.c_str(),
            want.c_str());
    assert(false);
  }
}

int main() {
  using signin::local;
  restorediag::sink = capture;
  auto &key = reader::deviceKey;
  const char *keep = signin::keepPath, *locked = vault::path;
  const std::string token = "fake-diag-token-7f3a";
  const std::string dpop =
      R"({"scope":"s","token":")" + token + R"(","type":"DPoP"})";
  const char *pass = "DIAGCODE2345";
  std::vector<std::string> all;
  auto keepAll = [&](std::string s) { all.push_back(s); return s; };
  mkdir("build", 0700);
  local("forget", "", "", "");

  // Nothing saved: both start-up checks say so, once each.
  expect(keepAll(run([&] { local("exists", "", "", ""); })),
         "t3 restore [vault]: no file (errno 2)");
  expect(keepAll(run([&] { local("kept", "", "", ""); })),
         "t3 restore [keep]: no file (errno 2)");
  // Later checks (Settings) stay quiet; resume still reports.
  expect(run([&] { local("kept", "", "", ""); local("exists", "", "", ""); }), "");
  expect(keepAll(run([&] { local("resume", "", "", ""); })),
         "t3 restore [keep]: no file (errno 2)");

  // A good keep file.
  assert(signin::key("new") == "ok");
  assert(local("keep", dpop, "DPoP", "") == "ok");
  auto file = bytes(keep);
  key.clear();
  expect(keepAll(run([&] { assert(local("resume", "", "", "") == dpop); })),
         "t3 restore [keep]: restored");

  // Loose permissions are still tightened and still work, quietly.
  chmod(keep, 0644);
  key.clear();
  expect(run([&] { assert(local("resume", "", "", "") == dpop); }),
         "t3 restore [keep]: restored");

  // A link is never followed.
  rename(keep, "build/test-signin-target.bin");
  assert(!symlink("test-signin-target.bin", keep));
  key.clear();
  expect(keepAll(run([&] { assert(local("resume", "", "", "").empty()); })),
         "t3 restore [keep]: open failed (errno " + std::to_string(ELOOP) + ")");
  unlink(keep);
  rename("build/test-signin-target.bin", keep);

  // No read permission (as root this cannot fail, so it is skipped).
  if (getuid()) {
    chmod(keep, 0);
    expect(keepAll(run([&] { assert(local("resume", "", "", "").empty()); })),
           "t3 restore [keep]: permissions (errno " + std::to_string(EACCES) + ")");
    chmod(keep, 0600);
  }

  // Not a plain file.
  unlink(keep);
  assert(!mkfifo(keep, 0600));
  int hold = open(keep, O_RDWR | O_NONBLOCK); // so open(O_RDONLY) won't wait
  expect(keepAll(run([&] { assert(local("resume", "", "", "").empty()); })),
         "t3 restore [keep]: not a plain file");
  close(hold);
  unlink(keep);

  // Empty, damaged header, short body, another address, not a DPoP grant.
  put(keep, "");
  expect(keepAll(run([&] { local("resume", "", "", ""); })),
         "t3 restore [keep]: length");
  put(keep, "XXXX" + file.substr(4));
  expect(keepAll(run([&] { local("resume", "", "", ""); })),
         "t3 restore [keep]: header");
  put(keep, file.substr(0, 5 + reader::origin.size() + 32 + 1));
  expect(keepAll(run([&] { local("resume", "", "", ""); })),
         "t3 restore [keep]: length");
  auto moved = file;
  moved[5 + reader::origin.size() - 1] ^= 1;
  put(keep, moved);
  expect(keepAll(run([&] { assert(local("resume", "", "", "").empty()); })),
         "t3 restore [keep]: other address");
  auto bearer = file.substr(0, 5 + reader::origin.size() + 32) +
                R"({"scope":"s","token":")" + token + R"(","type":"Bearer"})";
  put(keep, bearer);
  expect(keepAll(run([&] { assert(local("resume", "", "", "").empty()); })),
         "t3 restore [keep]: grant");
  // A proof key that is not a P-256 scalar (all ones is above the order).
  auto badKey = file;
  memset(badKey.data() + 5 + reader::origin.size(), 0xff, 32);
  put(keep, badKey);
  expect(keepAll(run([&] { assert(local("resume", "", "", "").empty()); })),
         "t3 restore [keep]: key restore failed");
  assert(!key.valid());

  // Local-code vault: found, wrong code, code format, restored, damaged.
  put(keep, file);
  key.clear();
  assert(local("resume", "", "", "") == dpop);
  assert(local("save", pass, dpop, "DPoP") == "ok");
  expect(keepAll(run([&] { local("exists", "", "", ""); })), ""); // muted
  key.clear();
  expect(keepAll(run([&] { assert(local("load", "WRONGCODE234", "", "").empty()); })),
         "t3 restore [vault]: decrypt failed");
  expect(keepAll(run([&] { assert(local("load", "short", "", "").empty()); })),
         "t3 restore [vault]: code format");
  expect(keepAll(run([&] { assert(local("load", pass, "", "") == dpop); })),
         "t3 restore [vault]: restored");
  auto sealed = bytes(locked);
  put(locked, sealed.substr(0, 5 + reader::origin.size() + 44));
  expect(keepAll(run([&] { assert(local("load", pass, "", "").empty()); })),
         "t3 restore [vault]: length");
  auto other = sealed;
  other[5 + reader::origin.size() - 1] ^= 1;
  put(locked, other);
  expect(keepAll(run([&] { assert(local("load", pass, "", "").empty()); })),
         "t3 restore [vault]: other address");

  // The JS steps map to fixed labels; anything else is "unknown".
  for (auto [step, want] : std::vector<std::pair<std::string, std::string>>{
           {"parse", "grant parse"},
           {"scope", "grant scope"},
           {"type", "grant type"},
           {"key", "key not ready"},
           {"restored", "restored"},
           {token, "unknown"},
           {"", "unknown"}})
    expect(keepAll(run([&] { restorediag::js(step); })),
           "t3 restore [session]: " + want);

  // Nothing secret or identifying in any line.
  std::string scalar = file.substr(5 + reader::origin.size(), 32);
  for (auto &l : all)
    for (auto &bad : std::vector<std::string>{token, pass, "WRONGCODE234", reader::origin,
                                              "127.0.0.1", "build/", ".bin", "{", scalar})
      if (l.find(bad) != std::string::npos) {
        fprintf(stderr, "restore_diag: line carries something it must not\n");
        return 1;
      }

  local("forget", "", "", "");
  unlink("build/test-signin-target.bin");
  printf("restore_diag: ok (%zu lines checked)\n", all.size());
}
