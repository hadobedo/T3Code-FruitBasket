// Forgetting after a save that stopped part-way: the .new it left behind goes
// too, for both the local-code vault (session.bin) and the stay-signed-in file
// (signin.bin). Fake grants and keys made here only; files under build/. Run
// from the port root.
#include "signin.h"
#include <cassert>
#include <cstdio>
#include <sys/stat.h>

static void put(const std::string &path, const std::string &s) {
  unlink(path.c_str());
  int fd = open(path.c_str(), O_WRONLY | O_CREAT | O_TRUNC, 0600);
  assert(fd >= 0);
  assert(write(fd, s.data(), s.size()) == ssize_t(s.size()));
  close(fd);
}
static bool exists(const std::string &path) {
  return access(path.c_str(), F_OK) == 0;
}
static mode_t mode(const char *path) {
  struct stat st;
  return stat(path, &st) ? 0 : st.st_mode & 0777;
}

int main() {
  using signin::local;
  const std::string locked = vault::path, keep = signin::keepPath;
  const std::string lockedNew = locked + ".new", keepNew = keep + ".new";
  const std::string dpop =
      R"({"scope":"s","token":"fake-forget-token","type":"DPoP"})";
  const char *pass = "SAMPLECODE23";
  local("forget", "", "", "");

  // Vault: a save cut off before its rename leaves only session.bin.new.
  put(lockedNew, "half-written fake grant");
  assert(!exists(locked) && vault::session("forget", "", "", "") == "ok");
  assert(!exists(lockedNew));
  // ...or leaves it next to an older finished save.
  assert(vault::session("save", pass, "fake grant", reader::origin) == "ok");
  put(lockedNew, "half-written fake grant");
  assert(vault::session("forget", "", "", "") == "ok");
  assert(!exists(locked) && !exists(lockedNew));
  // Forget says so when a leftover cannot be removed.
  assert(!mkdir(lockedNew.c_str(), 0700));
  assert(vault::session("forget", "", "", "").empty());
  rmdir(lockedNew.c_str());
  assert(vault::session("forget", "", "", "") == "ok");

  // Locked saves are 0600 whatever the umask, and leave no .new.
  mode_t old = umask(0);
  put(lockedNew, "stale");
  assert(vault::session("save", pass, "fake grant", reader::origin) == "ok");
  umask(old);
  assert(mode(locked.c_str()) == 0600 && !exists(lockedNew));
  assert(vault::session("load", pass, "", reader::origin) == "fake grant");

  // Stay signed in: a keep cut off before its rename leaves signin.bin.new.
  assert(signin::key("new") == "ok");
  put(keepNew, "half-written fake keep");
  assert(local("forget", "", "", "") == "ok");
  assert(!exists(keep) && !exists(keepNew) && !exists(locked));
  assert(local("keep", dpop, "DPoP", "") == "ok");
  put(keepNew, "half-written fake keep");
  put(lockedNew, "half-written fake grant");
  assert(local("forget", "", "", "") == "ok");
  assert(!exists(keep) && !exists(keepNew));
  assert(!exists(locked) && !exists(lockedNew));
  assert(local("kept", "", "", "").empty() && local("exists", "", "", "").empty());
  // A leftover that cannot be removed is reported, not hidden.
  assert(!mkdir(keepNew.c_str(), 0700));
  assert(local("forget", "", "", "").empty());
  rmdir(keepNew.c_str());
  assert(local("forget", "", "", "") == "ok");
  signin::key("drop");
  puts("forget: ok");
}
