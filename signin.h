#pragma once
// The opt-in ways to keep a sign-in on this console. Nothing is saved unless
// the user picks one after pairing or in Settings.
//
//   Local code (vault.h): encrypted with a key made from a 12-character code
//     the user chooses and types again on every start. Never unlocked without
//     that code.
//   Stay signed in (the keep file here): only for sessions T3 issued to this
//     device's DPoP key, which T3 renews. The access token and the device's
//     proof key sit in an app-local file (0600, written atomically, bound to
//     this build's T3 address). There is no code, so anyone who can copy the
//     console's files can copy the sign-in, and there is no per-user lock.
//     The app says so before the user opts in.
//
// Never: plaintext Bearer tokens in the keep file, keys built into the app,
// or secrets in logs. Saving one kind removes the other.
#include "direct.h"
#include "restore_diag.h"
#include "vault.h"
#include <fcntl.h>
#include <mbedtls/platform_util.h>
#include <sys/stat.h>

namespace signin {
#ifdef __PROSPERO__
constexpr auto keepPath = "/data/fruitbasket/apps/t3reader/signin.bin";
#else
constexpr auto keepPath = "build/test-signin.bin";
#endif
// "T3K1" | origin length | origin | 32-byte proof key | grant JSON
constexpr char keepMagic[4] = {'T', '3', 'K', '1'};
constexpr size_t keepLimit = 5 + 255 + 32 + 8192;
// Vault plaintext of a DPoP grant: 0x01 | proof key | grant JSON. Vaults from
// before this hold the JSON alone (it starts with '{') and stay Bearer.
constexpr char vaultKeyed = 1;

static bool dpopGrant(const std::string &json) {
  return !json.empty() && json.size() <= 8192 && json[0] == '{' &&
         json.find("\"type\":\"DPoP\"") != std::string::npos;
}

// Also a .new left by a keep that stopped before its rename.
static bool forgetKeep() {
  auto tmp = std::string(keepPath) + ".new";
  bool gone = !unlink(keepPath) || errno == ENOENT;
  bool tmpGone = !unlink(tmp.c_str()) || errno == ENOENT;
  return gone && tmpGone;
}

// Reads the keep file. Refuses links, other owners and anything that is not
// a plain file; tightens loose permissions or refuses when it cannot. The
// owner must be the effective user id: that is who writeKeep's open(O_CREAT)
// makes the file as, and on the console it differs from the real one.
static bool readKeep(std::string &out) {
  int fd = open(keepPath, O_RDONLY | O_NOFOLLOW | O_CLOEXEC);
  if (fd < 0) {
    RESTORE_DIAG_ONLY(restorediag::note(restorediag::Keep,
                                        restorediag::openError(errno), errno));
    return false;
  }
  struct stat st;
  bool ok = !fstat(fd, &st) && S_ISREG(st.st_mode) && st.st_uid == geteuid() &&
            st.st_size > 0 && size_t(st.st_size) <= keepLimit;
  RESTORE_DIAG_ONLY(if (!ok) restorediag::keepStat(fd, keepLimit));
  // Fixed label only: accepted by effective owner where a real-id check
  // would have refused it.
  RESTORE_DIAG_ONLY(if (ok && st.st_uid != getuid()) restorediag::note(
                        restorediag::Keep, restorediag::EffectiveOwner));
  if (ok && (st.st_mode & 077)) {
    RESTORE_DIAG_ONLY(errno = 0);
    ok = !fchmod(fd, 0600) && !fstat(fd, &st) && !(st.st_mode & 077);
    RESTORE_DIAG_ONLY(if (!ok) restorediag::note(restorediag::Keep,
                                                 restorediag::Permissions, errno));
  }
  if (ok) {
    out.assign(size_t(st.st_size), 0);
    size_t got = 0;
    RESTORE_DIAG_ONLY(errno = 0);
    while (got < out.size()) {
      ssize_t n = read(fd, out.data() + got, out.size() - got);
      if (n <= 0)
        break;
      got += size_t(n);
    }
    ok = got == out.size();
    RESTORE_DIAG_ONLY(if (!ok) restorediag::note(restorediag::Keep,
                                                 restorediag::ReadFailed, errno));
  }
  close(fd);
  if (!ok)
    mbedtls_platform_zeroize(out.data(), out.size()), out.clear();
  return ok;
}

// "ok", "other" (saved for another T3 address; never used here) or "".
static std::string keepState(std::string *json, unsigned char *key) {
  std::string raw;
  if (!readKeep(raw))
    return {};
  std::string result;
  size_t length = raw.size() > 4 ? (unsigned char)raw[4] : 0;
  if (raw.size() < 5 || memcmp(raw.data(), keepMagic, 4) ||
      raw.size() < 5 + length + 32 + 2) {
    result = "";
    RESTORE_DIAG_ONLY(restorediag::note(
        restorediag::Keep, raw.size() >= 5 && !memcmp(raw.data(), keepMagic, 4)
                               ? restorediag::Length
                               : restorediag::Header));
  } else if (raw.compare(5, length, reader::origin)) {
    result = "other";
    RESTORE_DIAG_ONLY(restorediag::note(restorediag::Keep,
                                        restorediag::OtherAddress));
  } else {
    std::string grant = raw.substr(5 + length + 32);
    if (dpopGrant(grant)) {
      result = "ok";
      RESTORE_DIAG_ONLY(if (!json) restorediag::note(restorediag::Keep,
                                                     restorediag::Found));
      if (key)
        memcpy(key, raw.data() + 5 + length, 32);
      if (json)
        *json = std::move(grant);
    }
    RESTORE_DIAG_ONLY(else restorediag::note(restorediag::Keep,
                                             restorediag::Grant));
    mbedtls_platform_zeroize(grant.data(), grant.size());
  }
  mbedtls_platform_zeroize(raw.data(), raw.size());
  return result;
}

static bool writeKeep(const std::string &json) {
  unsigned char key[32];
  if (!dpopGrant(json) || reader::origin.size() > 255 ||
      !reader::deviceKey.exportScalar(key))
    return false;
  std::string record(keepMagic, 4);
  record += char(reader::origin.size());
  record += reader::origin;
  record.append((const char *)key, 32);
  record += json;
  mbedtls_platform_zeroize(key, sizeof key);
  auto tmp = std::string(keepPath) + ".new";
  unlink(tmp.c_str());
  int fd = open(tmp.c_str(), O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC,
                0600);
  bool ok = fd >= 0;
  if (ok) {
    ok = !fchmod(fd, 0600) &&
         write(fd, record.data(), record.size()) == ssize_t(record.size()) &&
         !fsync(fd);
    ok = !close(fd) && ok && !rename(tmp.c_str(), keepPath);
  }
  mbedtls_platform_zeroize(record.data(), record.size());
  if (!ok)
    unlink(tmp.c_str());
  return ok;
}

// localSession(op, ...) for direct.js.
//   exists                 local-code vault: "ok", "other" or ""
//   save  code grant type  lock the grant with a local code (removes keep)
//   load  code             unlock it; a keyed vault restores the proof key
//   kept                   stay-signed-in file: "ok", "other" or ""
//   keep  grant "DPoP"     stay signed in (removes the vault); DPoP only
//   resume                 read the kept grant and restore the proof key
//   forget                 remove both
static std::string local(const std::string &op, const std::string &a,
                         const std::string &b, const std::string &c) {
  const auto &origin = reader::origin;
  if (op == "exists") {
    RESTORE_DIAG_ONLY(static int seen; restorediag::Mute mute(seen++ > 0));
    return vault::session("exists", "", "", origin);
  }
  if (op == "kept") {
    RESTORE_DIAG_ONLY(static int seen; restorediag::Mute mute(seen++ > 0));
    return keepState(nullptr, nullptr);
  }
  if (op == "forget") {
    bool keep = forgetKeep();
    return vault::session("forget", "", "", origin) == "ok" && keep ? "ok" : "";
  }
  if (op == "keep") {
    if (b != "DPoP" || !writeKeep(a))
      return {};
    vault::session("forget", "", "", origin);
    return "ok";
  }
  if (op == "resume") {
    std::string json;
    unsigned char key[32];
    bool ok = keepState(&json, key) == "ok" && reader::deviceKey.restore(key);
    RESTORE_DIAG_ONLY(if (!json.empty()) restorediag::note(
                          restorediag::Keep, ok ? restorediag::Restored
                                                : restorediag::KeyRestore));
    mbedtls_platform_zeroize(key, sizeof key);
    if (!ok)
      mbedtls_platform_zeroize(json.data(), json.size()), json.clear();
    return json;
  }
  if (op == "save") {
    std::string plain;
    if (c == "DPoP") {
      unsigned char key[32];
      if (!dpopGrant(b) || !reader::deviceKey.exportScalar(key))
        return {};
      plain = std::string(1, vaultKeyed) + std::string((const char *)key, 32) + b;
      mbedtls_platform_zeroize(key, sizeof key);
    } else if (dpopGrant(b))
      return {};
    else
      plain = b;
    auto result = vault::session("save", a, plain, origin);
    mbedtls_platform_zeroize(plain.data(), plain.size());
    if (result == "ok")
      forgetKeep();
    return result;
  }
  if (op == "load") {
    auto plain = vault::session("load", a, "", origin);
    std::string json;
    if (plain.size() > 33 && plain[0] == vaultKeyed) {
      if (reader::deviceKey.restore((const unsigned char *)plain.data() + 1))
        json = plain.substr(33);
      RESTORE_DIAG_ONLY(restorediag::note(
          restorediag::Vault, json.empty() ? restorediag::KeyRestore
                                           : restorediag::Restored));
    } else if (!plain.empty() && plain[0] == '{') {
      reader::deviceKey.clear();
      json = plain;
      RESTORE_DIAG_ONLY(restorediag::note(restorediag::Vault,
                                          restorediag::Restored));
    }
    RESTORE_DIAG_ONLY(else if (!plain.empty()) restorediag::note(
        restorediag::Vault, restorediag::Grant));
    mbedtls_platform_zeroize(plain.data(), plain.size());
    return json;
  }
  return {};
}

// t3Key(op): "new" makes a fresh proof key before pairing, "drop" wipes it,
// "ready" says whether one is loaded. The key itself never reaches JS.
static std::string key(const std::string &op) {
  if (op == "new")
    return reader::deviceKey.generate() ? "ok" : "";
  if (op == "drop") {
    reader::deviceKey.clear();
    return "ok";
  }
  if (op == "ready")
    return reader::deviceKey.valid() ? "ok" : "";
  return {};
}
} // namespace signin
