// Checks signin.h: the opt-in stay-signed-in file and the local-code vault
// carrying this device's proof key. Fake grants and keys made here only; files
// under build/. Run from the port root.
#include "signin.h"
#include <cassert>
#include <cstdio>
#include <fstream>
#include <iterator>

static std::string bytes(const char *path) {
  std::ifstream f(path, std::ios::binary);
  return {std::istreambuf_iterator<char>(f), {}};
}
static void put(const char *path, const std::string &s) {
  unlink(path);
  int fd = open(path, O_WRONLY | O_CREAT | O_TRUNC, 0600);
  assert(fd >= 0);
  assert(write(fd, s.data(), s.size()) == ssize_t(s.size()));
  close(fd);
}
static mode_t mode(const char *path) {
  struct stat st;
  return stat(path, &st) ? 0 : st.st_mode & 0777;
}
static bool exists(const char *path) { return access(path, F_OK) == 0; }

int main() {
  using signin::local;
  auto &key = reader::deviceKey;
  const char *keep = signin::keepPath, *locked = vault::path;
  const std::string dpop = R"({"scope":"s","token":"fake-dpop-token","type":"DPoP"})";
  const std::string bearer = R"({"scope":"s","token":"fake-bearer-token","type":"Bearer"})";
  const std::string legacy = R"({"scope":"s","token":"fake-legacy-token"})";
  const char *pass = "SAMPLECODE23";
  local("forget", "", "", "");
  assert(local("kept", "", "", "").empty() && local("resume", "", "", "").empty());

  // Nothing to keep without a key, and never a Bearer grant.
  key.clear();
  assert(local("keep", dpop, "DPoP", "").empty() && !exists(keep));
  assert(signin::key("new") == "ok" && signin::key("ready") == "ok");
  auto thumb = key.thumbprint();
  assert(local("keep", bearer, "DPoP", "").empty());
  assert(local("keep", bearer, "Bearer", "").empty());
  assert(local("keep", legacy, "DPoP", "").empty());
  assert(local("keep", dpop, "Bearer", "").empty() && !exists(keep));

  // Stay signed in: one 0600 file, written whole, bound to this address.
  put((std::string(keep) + ".new").c_str(), "stale");
  assert(local("keep", dpop, "DPoP", "") == "ok");
  assert(mode(keep) == 0600 && !exists((std::string(keep) + ".new").c_str()));
  auto file = bytes(keep);
  assert(file.starts_with("T3K1") &&
         file.compare(5, reader::origin.size(), reader::origin) == 0);
  assert(local("kept", "", "", "") == "ok" && local("exists", "", "", "").empty());
  // A restart: the key is gone from memory until the file is read again.
  assert(signin::key("drop") == "ok" && signin::key("ready").empty());
  assert(local("resume", "", "", "") == dpop && key.thumbprint() == thumb);

  // Loose permissions are tightened before use; links are never followed.
  chmod(keep, 0644);
  key.clear();
  assert(local("resume", "", "", "") == dpop && mode(keep) == 0600);
  rename(keep, "build/test-signin-target.bin");
  assert(!symlink("test-signin-target.bin", keep));
  key.clear();
  assert(local("kept", "", "", "").empty() && local("resume", "", "", "").empty());
  assert(!key.valid());
  unlink(keep);
  rename("build/test-signin-target.bin", keep);

  // Another T3 address: reported, never used, kept for pairing to replace.
  auto moved = file;
  moved[5 + reader::origin.size() - 1] ^= 1;
  put(keep, moved);
  assert(local("kept", "", "", "") == "other" && local("resume", "", "", "").empty());
  assert(!key.valid() && exists(keep));
  // Damaged files are unreadable, not partly used.
  put(keep, file.substr(0, file.size() - 1 - dpop.size() + 2));
  assert(local("kept", "", "", "").empty() && local("resume", "", "", "").empty());
  put(keep, std::string("T3K1") + char(200));
  assert(local("kept", "", "", "").empty());
  put(keep, file);

  // Locking with a local code replaces stay signed in, and carries the key.
  assert(local("resume", "", "", "") == dpop);
  assert(local("save", pass, dpop, "Bearer").empty()); // a keyed grant needs its key
  assert(local("save", pass, dpop, "DPoP") == "ok" && !exists(keep));
  auto sealed = bytes(locked);
  assert(sealed.find("fake-dpop-token") == std::string::npos);
  assert(local("kept", "", "", "").empty() && local("exists", "", "", "") == "ok");
  key.clear();
  assert(local("load", "WRONGCODE234", "", "").empty() && !key.valid());
  assert(local("load", pass, "", "") == dpop && key.thumbprint() == thumb);
  // Choosing stay signed in later removes the locked copy.
  assert(local("keep", dpop, "DPoP", "") == "ok" && !exists(locked));

  // Vaults saved before keys (Bearer JSON only) still unlock, without a key.
  assert(local("save", pass, legacy, "") == "ok" && !exists(keep));
  assert(local("load", pass, "", "") == legacy && !key.valid());
  assert(vault::session("save", pass, legacy, reader::origin) == "ok");
  assert(local("load", pass, "", "") == legacy);

  // Forget removes both kinds.
  signin::key("new");
  assert(local("keep", dpop, "DPoP", "") == "ok");
  assert(vault::session("save", pass, legacy, reader::origin) == "ok");
  assert(local("forget", "", "", "") == "ok" && !exists(keep) && !exists(locked));
  assert(local("forget", "", "", "") == "ok");
  unlink("build/test-signin-target.bin");
  puts("signin: ok");
}
