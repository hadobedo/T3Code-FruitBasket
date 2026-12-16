// Checks who may own the stay-signed-in file (signin.h readKeep): it must be
// the effective user id, the one writeKeep creates it as. On the console the
// app runs with a real id that differs, so a real-id check refused every
// saved sign-in. Both ways round are tried with simulated ids (no privilege
// needed), plus links, directories and loose modes. Built twice by the
// Makefile: plain, and with -DT3_RESTORE_DIAG to check the fixed log labels.
// Fake grants and keys only; files under build/ of the RN_STATE folder.
#include <unistd.h>
static long mock_ruid = -1, mock_euid = -1;
static uid_t mock_getuid() { return mock_ruid >= 0 ? uid_t(mock_ruid) : ::getuid(); }
static uid_t mock_geteuid() { return mock_euid >= 0 ? uid_t(mock_euid) : ::geteuid(); }
#define getuid mock_getuid
#define geteuid mock_geteuid
#include "signin.h"
#include <cstdio>
#include <vector>

static int fails = 0;
static void check(const char *name, bool ok) {
  if (!ok)
    fprintf(stderr, "signin_owner: FAIL %s\n", name);
  fails += !ok;
}
static mode_t mode(const char *p) {
  struct stat s;
  return lstat(p, &s) ? 0 : s.st_mode & 0777;
}
#ifdef T3_RESTORE_DIAG
static std::vector<std::string> lines, all;
static void capture(const char *line) {
  lines.emplace_back(line);
  all.emplace_back(line);
}
static bool logged(const std::string &want) {
  for (auto &l : lines)
    if (l == want)
      return true;
  return false;
}
#endif
// A restart: no key in memory, then the start-up check and the resume.
static bool accepted(const std::string &dpop) {
  reader::deviceKey.clear();
#ifdef T3_RESTORE_DIAG
  lines.clear();
#endif
  bool kept = signin::local("kept", "", "", "") == "ok";
  bool resumed = signin::local("resume", "", "", "") == dpop;
  return kept && resumed && reader::deviceKey.valid();
}

int main() {
  using signin::local;
#ifdef T3_RESTORE_DIAG
  restorediag::sink = capture;
  const std::string effective = "t3 restore [keep]: effective owner",
                    mismatch = "t3 restore [keep]: owner mismatch",
                    restored = "t3 restore [keep]: restored";
#endif
  const char *keep = signin::keepPath;
  const std::string token = "fake-owner-token-51c2";
  const std::string dpop = R"({"scope":"s","token":")" + token + R"(","type":"DPoP"})";
  uid_t me = ::geteuid(), other = me + 4242;
  mkdir("build", 0700);
  mode_t was = umask(0);
  local("forget", "", "", "");
  if (signin::key("new") != "ok" || local("keep", dpop, "DPoP", "") != "ok") {
    fprintf(stderr, "signin_owner: could not write the keep file\n");
    return 1;
  }
  struct stat st;
  check("written 0600 even with umask 0, owned by the writer's effective id",
        !lstat(keep, &st) && (st.st_mode & 0777) == 0600 && st.st_uid == me);

  check("real = effective = owner: accepted", accepted(dpop));
#ifdef T3_RESTORE_DIAG
  check("  logs restored, no effective-owner label",
        logged(restored) && !logged(effective));
#endif

  // The console case: real id differs, effective id made the file.
  mock_ruid = other, mock_euid = me;
  check("real != owner, effective = owner: accepted", accepted(dpop));
#ifdef T3_RESTORE_DIAG
  check("  logs effective owner, then restored",
        logged(effective) && logged(restored) && !logged(mismatch));
#endif

  // The other way round: owned by the real id only. Must stay refused.
  mock_ruid = me, mock_euid = other;
  check("real = owner, effective != owner: refused",
        !accepted(dpop) && !reader::deviceKey.valid());
#ifdef T3_RESTORE_DIAG
  check("  logs owner mismatch", logged(mismatch) && !logged(effective));
#endif
  mock_ruid = other, mock_euid = other;
  check("neither id owns it: refused", !accepted(dpop) && !reader::deviceKey.valid());
#ifdef T3_RESTORE_DIAG
  check("  logs owner mismatch", logged(mismatch) && !logged(effective));
#endif

  // Loose modes: tightened only when the effective id owns it.
  mock_ruid = other, mock_euid = me;
  chmod(keep, 0644);
  check("0644 owned by effective id: tightened to 0600, accepted",
        accepted(dpop) && mode(keep) == 0600);
  chmod(keep, 0666);
  mock_euid = other;
  check("0666 not owned by effective id: refused, mode left alone",
        !accepted(dpop) && mode(keep) == 0666);
  mock_euid = me;
  chmod(keep, 0600);

  // Links and directories are refused whoever the ids are.
  rename(keep, "build/test-owner-target.bin");
  if (symlink("test-owner-target.bin", keep))
    check("make symlink", false);
  check("symlink to an own valid file: refused",
        !accepted(dpop) && !reader::deviceKey.valid());
  unlink(keep);
  mkdir(keep, 0700);
  check("directory at the keep path: refused", !accepted(dpop));
  rmdir(keep);
  rename("build/test-owner-target.bin", keep);
  check("the file put back is accepted again", accepted(dpop));

#ifdef T3_RESTORE_DIAG
  // The new label is fixed text: nothing identifying or secret in any line.
  std::vector<std::string> secret{token, reader::origin, "build/", ".bin", "{",
                                  std::to_string(other)};
  if (me >= 1000)
    secret.push_back(std::to_string(me));
  for (auto &l : all)
    for (auto &bad : secret)
      check("no secret or id in a log line", l.find(bad) == std::string::npos);
  check("some lines were logged", all.size() >= 8);
#endif

  mock_ruid = mock_euid = -1;
  local("forget", "", "", "");
  umask(was);
  if (fails)
    return 1;
#ifdef T3_RESTORE_DIAG
  printf("signin_owner (diag): ok\n");
#else
  printf("signin_owner: ok\n");
#endif
}
