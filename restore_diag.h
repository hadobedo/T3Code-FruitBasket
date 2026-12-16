#pragma once
// Opt-in, off by default (make RESTORE_DIAG=1, -DT3_RESTORE_DIAG): one line in
// the app's own log (phone_log, t3reader.log) for each step of restoring a
// saved sign-in at start, saying why it stopped or that it worked:
//
//   t3 restore [keep]: no file (errno 2)
//   t3 restore [vault]: other address
//   t3 restore [session]: restored
//
// Only the fixed labels below and an errno number are ever written. Never a
// path, grant, token, code, key, file contents, address or anything typed.
// Nothing here changes what is accepted or refused, and it writes no file of
// its own. Without the flag every RESTORE_DIAG_ONLY(...) is empty.
#ifdef T3_RESTORE_DIAG
#include <cerrno>
#include <cstdio>
#include <string>
#include <sys/stat.h>
#include <unistd.h>
#if defined(__PROSPERO__) && !defined(RN_TEST)
extern "C" void phone_log(const char *fmt, ...)
    __attribute__((format(printf, 1, 2)));
#endif
#define RESTORE_DIAG_ONLY(...) __VA_ARGS__

namespace restorediag {
enum Source { Keep, Vault, Session };
enum Why {
  Missing,      // no saved file (ENOENT)
  OpenFailed,   // open refused: a link (O_NOFOLLOW), not a directory, ...
  Permissions,  // EACCES/EPERM, or loose mode that could not be tightened
  StatFailed,
  NotPlainFile,
  OwnerMismatch,
  Length,       // empty, too big, or shorter than its header says
  ReadFailed,
  Header,       // wrong magic
  OtherAddress, // saved for another T3 address
  Grant,        // not a grant this kind of file may hold
  CodeFormat,   // the local code is not 12 characters (never logged itself)
  Decrypt,      // wrong local code, or the file was changed
  KeyRestore,   // the saved proof key is not a valid P-256 key
  GrantParse,   // JS: the grant is not JSON
  GrantScope,   // JS: permissions changed, or no token
  GrantType,    // JS: stay signed in held a non-DPoP grant
  KeyNotReady,  // JS: DPoP grant but no proof key loaded
  EffectiveOwner, // keep file owned by the effective id, not the real one
  Found,        // a file for this address is there (start-up check)
  Restored,
  Unknown,
};
inline const char *source(Source s) {
  switch (s) {
  case Keep: return "keep";
  case Vault: return "vault";
  case Session: return "session";
  }
  return "?";
}
inline const char *label(Why w) {
  switch (w) {
  case Missing: return "no file";
  case OpenFailed: return "open failed";
  case Permissions: return "permissions";
  case StatFailed: return "stat failed";
  case NotPlainFile: return "not a plain file";
  case OwnerMismatch: return "owner mismatch";
  case Length: return "length";
  case ReadFailed: return "read failed";
  case Header: return "header";
  case OtherAddress: return "other address";
  case Grant: return "grant";
  case CodeFormat: return "code format";
  case Decrypt: return "decrypt failed";
  case KeyRestore: return "key restore failed";
  case GrantParse: return "grant parse";
  case GrantScope: return "grant scope";
  case GrantType: return "grant type";
  case KeyNotReady: return "key not ready";
  case EffectiveOwner: return "effective owner";
  case Found: return "found";
  case Restored: return "restored";
  case Unknown: break;
  }
  return "unknown";
}
// Start-up checks ("kept", "exists") also run from Settings: only the first
// of each is logged.
inline bool muted = false;
struct Mute {
  bool was;
  explicit Mute(bool on) : was(muted) { muted = muted || on; }
  ~Mute() { muted = was; }
};
// Tests swap the sink; the line is already fixed text plus a number.
inline void (*sink)(const char *line) = nullptr;
inline void note(Source s, Why w, int err = 0) {
  if (muted)
    return;
  char line[96];
  if (err > 0)
    snprintf(line, sizeof line, "t3 restore [%s]: %s (errno %d)", source(s),
             label(w), err);
  else
    snprintf(line, sizeof line, "t3 restore [%s]: %s", source(s), label(w));
  if (sink)
    return sink(line);
#if defined(__PROSPERO__) && !defined(RN_TEST)
  phone_log("%s", line);
#else
  fprintf(stderr, "%s\n", line);
#endif
}
inline Why openError(int err) {
  return err == ENOENT                   ? Missing
         : err == EACCES || err == EPERM ? Permissions
                                         : OpenFailed;
}
// Why the keep file's checks refused it. Runs only after they did, on the
// same descriptor; it decides nothing.
inline void keepStat(int fd, size_t limit) {
  struct stat st;
  if (fstat(fd, &st))
    return note(Keep, StatFailed, errno);
  note(Keep,
       !S_ISREG(st.st_mode)                                ? NotPlainFile
       : st.st_uid != geteuid()                            ? OwnerMismatch
       : st.st_size <= 0 || size_t(st.st_size) > limit ? Length
                                                           : Unknown);
}
// For JS (direct.js restore()): a fixed name in, a fixed label out.
inline void js(const std::string &step) {
  note(Session, step == "parse"      ? GrantParse
                : step == "scope"    ? GrantScope
                : step == "type"     ? GrantType
                : step == "key"      ? KeyNotReady
                : step == "restored" ? Restored
                                     : Unknown);
}
} // namespace restorediag
#else
#define RESTORE_DIAG_ONLY(...)
#endif
