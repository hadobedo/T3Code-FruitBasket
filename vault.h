#pragma once
#include "random-bytes.h"
#include "restore_diag.h"
#include <cerrno>
#include <cstdio>
#include <cstring>
#include <fcntl.h>
#include <mbedtls/gcm.h>
#include <mbedtls/pkcs5.h>
#include <mbedtls/platform_util.h>
#include <sys/stat.h>
#include <unistd.h>

namespace vault {
#ifdef __PROSPERO__
constexpr auto path = "/data/fruitbasket/apps/t3reader/session.bin";
#else
constexpr auto path = "build/test-session.bin";
#endif
// "T3S1" | origin length | origin | salt | nonce | GCM tag | encrypted grant.
// The origin is also the GCM associated data, so a grant only decrypts for the
// server it was issued by. Files from before the header (salt first) still load.
// Nothing here works without the local code: there is no unattended key.
constexpr char magic[4] = {'T', '3', 'S', '1'};
static size_t header(const unsigned char *record, size_t n,
                     std::string *saved) {
  if (n < 5 || memcmp(record, magic, 4))
    return 0;
  size_t length = record[4];
  if (n < 5 + length)
    return 0;
  *saved = std::string((const char *)record + 5, length);
  return 5 + length;
}
static std::string session(const std::string &op, const std::string &pass,
                           const std::string &grant,
                           const std::string &origin) {
  if (op == "forget") {
    // Also a .new left by a save that stopped before its rename.
    auto tmp = std::string(path) + ".new";
    bool gone = !unlink(path) || errno == ENOENT;
    bool tmpGone = !unlink(tmp.c_str()) || errno == ENOENT;
    return gone && tmpGone ? "ok" : "";
  }
  unsigned char record[5 + 255 + 44 + 8192];
  size_t n = grant.size(), skip = 0;
  bool save = op == "save";
  if (save) {
    if (pass.size() != 12 || origin.empty() || origin.size() > 255)
      return {};
    memcpy(record, magic, 4);
    record[4] = (unsigned char)origin.size();
    memcpy(record + 5, origin.data(), origin.size());
    skip = 5 + origin.size();
    if (!n || n > sizeof(record) - skip - 44 ||
        rn::randomBytes(nullptr, record + skip, 28))
      return {};
  } else {
    if (op != "load" && op != "exists")
      return {};
    FILE *f = fopen(path, "rb");
    if (!f) {
      RESTORE_DIAG_ONLY(restorediag::note(restorediag::Vault,
                                          restorediag::openError(errno), errno));
      return {};
    }
    n = fread(record, 1, sizeof record, f);
    bool valid = fgetc(f) == EOF && !ferror(f);
    fclose(f);
    std::string saved;
    skip = header(record, n, &saved);
    // "other": saved for a different T3 address. Keep the file; pairing
    // replaces it. Never try the grant against this build's server.
    if (skip && saved != origin) {
      RESTORE_DIAG_ONLY(restorediag::note(restorediag::Vault,
                                          restorediag::OtherAddress));
      return op == "exists" ? "other" : "";
    }
    if (op == "exists") {
      RESTORE_DIAG_ONLY(restorediag::note(restorediag::Vault,
                                          restorediag::Found));
      return "ok";
    }
    if (!valid || n <= skip + 44 || pass.size() != 12) {
      RESTORE_DIAG_ONLY(restorediag::note(
          restorediag::Vault, !valid || n <= skip + 44
                                  ? restorediag::Length
                                  : restorediag::CodeFormat));
      return {};
    }
    n -= skip + 44;
  }
  unsigned char *salt = record + skip, key[32];
  mbedtls_gcm_context ctx;
  mbedtls_gcm_init(&ctx);
  int err = mbedtls_pkcs5_pbkdf2_hmac_ext(
                MBEDTLS_MD_SHA256, (const unsigned char *)pass.data(),
                pass.size(), salt, 16, 600000, sizeof key, key) ||
            mbedtls_gcm_setkey(&ctx, MBEDTLS_CIPHER_ID_AES, key, 256);
  mbedtls_platform_zeroize(key, sizeof key);
  std::string result(n, 0);
  auto aad = (const unsigned char *)origin.data();
  if (!err)
    err = save ? mbedtls_gcm_crypt_and_tag(&ctx, MBEDTLS_GCM_ENCRYPT, n,
                                           salt + 16, 12, aad, origin.size(),
                                           (const unsigned char *)grant.data(),
                                           salt + 44, 16, salt + 28)
               : mbedtls_gcm_auth_decrypt(
                     &ctx, n, salt + 16, 12, aad, origin.size(), salt + 28,
                     16, salt + 44, (unsigned char *)result.data());
  mbedtls_gcm_free(&ctx);
  if (!save)
    mbedtls_platform_zeroize(record, sizeof record);
  if (err) {
    mbedtls_platform_zeroize(result.data(), result.size());
    RESTORE_DIAG_ONLY(if (!save) restorediag::note(restorediag::Vault,
                                                   restorediag::Decrypt));
    return {};
  }
  if (!save)
    return result;
  auto tmp = std::string(path) + ".new";
  unlink(tmp.c_str());
  int fd = open(tmp.c_str(), O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC,
                0600);
  size_t total = skip + 44 + n;
  if (fd < 0)
    return {};
  // Whole and on disk before it replaces the old file.
  bool ok = !fchmod(fd, 0600) && write(fd, record, total) == ssize_t(total) &&
            !fsync(fd);
  if (close(fd) || !ok || rename(tmp.c_str(), path)) {
    unlink(tmp.c_str());
    return {};
  }
  return "ok";
}
} // namespace vault
