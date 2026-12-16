#pragma once
// RFC 9449 DPoP proofs for one fixed T3 LAN server, matching upstream
// packages/client-runtime/src/relay/dpopProof.ts (createProof) and
// packages/shared/src/dpop.ts (verifyDpopProof):
//   header  {"typ":"dpop+jwt","alg":"ES256","jwk":{"kty":"EC","crv":"P-256","x":..,"y":..}}
//   payload {"htm":..,"htu":..,"jti":<uuid v4>,"iat":<seconds>[,"ath":b64url(sha256(token))]}
//   signature: raw r||s (64 bytes), base64url without padding.
// Only the requests the official client signs are offered:
//   tokenExchange    POST <origin>/oauth/token                (pairing and renewal, no ath)
//   authorized       <METHOD> <origin><path>                   (ath = access token)
//   webSocketTicket  POST <origin>/api/auth/websocket-ticket/rpc (or the bare path, ath = access token)
//   webSocketUpgrade GET  <origin>/ws                           (ath = ticket, sent as ?dpop=)
// The private scalar never leaves DeviceKey except through exportScalar(),
// which only signin.h calls, to keep a sign-in the user opted in to (in the
// local-code vault or the stay-signed-in file). Never logged.
#include "random-bytes.h"
#include <cstdint>
#include <cstring>
#include <ctime>
#include <mbedtls/ecdsa.h>
#include <mbedtls/ecp.h>
#include <mbedtls/platform_util.h>
#include <mbedtls/sha256.h>
#include <optional>
#include <string>
#include <string_view>

namespace lanproof {

namespace detail {
inline std::string base64Url(const unsigned char *p, size_t n) {
  static const char a[] =
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  std::string out;
  out.reserve((n * 4 + 2) / 3);
  size_t i = 0;
  for (; i + 2 < n; i += 3) {
    uint32_t v = p[i] << 16 | p[i + 1] << 8 | p[i + 2];
    out += a[v >> 18 & 63], out += a[v >> 12 & 63], out += a[v >> 6 & 63],
        out += a[v & 63];
  }
  if (n - i == 1) {
    uint32_t v = p[i] << 16;
    out += a[v >> 18 & 63], out += a[v >> 12 & 63];
  } else if (n - i == 2) {
    uint32_t v = p[i] << 16 | p[i + 1] << 8;
    out += a[v >> 18 & 63], out += a[v >> 12 & 63], out += a[v >> 6 & 63];
  }
  return out;
}
inline std::string base64Url(std::string_view s) {
  return base64Url((const unsigned char *)s.data(), s.size());
}
inline bool sha256(std::string_view s, unsigned char out[32]) {
  return mbedtls_sha256((const unsigned char *)s.data(), s.size(), out, 0) == 0;
}
inline int rng(void *, unsigned char *p, size_t n) {
  return rn::randomBytes(nullptr, p, n) ? MBEDTLS_ERR_ECP_RANDOM_FAILED : 0;
}
// A random UUID v4, as random.uuidV4() gives the official client.
inline std::string uuidV4() {
  unsigned char b[16];
  if (rn::randomBytes(nullptr, b, sizeof b))
    return {};
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  std::string s;
  for (int i = 0; i < 16; i++) {
    if (i == 4 || i == 6 || i == 8 || i == 10)
      s += '-';
    s += "0123456789abcdef"[b[i] >> 4];
    s += "0123456789abcdef"[b[i] & 15];
  }
  return s;
}
inline bool digits(std::string_view s, unsigned max, unsigned &value) {
  if (s.empty() || s.size() > 5 || (s.size() > 1 && s[0] == '0'))
    return false;
  value = 0;
  for (char c : s) {
    if (c < '0' || c > '9')
      return false;
    value = value * 10 + (c - '0');
  }
  return value <= max;
}
inline bool ipv4(std::string_view h) {
  int parts = 0;
  while (true) {
    size_t dot = h.find('.');
    unsigned v;
    if (!digits(h.substr(0, dot), 255, v))
      return false;
    parts++;
    if (dot == std::string_view::npos)
      return parts == 4;
    h.remove_prefix(dot + 1);
  }
}
// Lowercase LDH labels; the last one must not be numeric (WHATWG would read
// the name as an IPv4 address).
inline bool dnsName(std::string_view h) {
  if (h.empty() || h.size() > 253)
    return false;
  bool lastHasLetter = false;
  while (true) {
    size_t dot = h.find('.');
    std::string_view label = h.substr(0, dot);
    if (label.empty() || label.size() > 63 || label.front() == '-' ||
        label.back() == '-')
      return false;
    lastHasLetter = false;
    for (char c : label) {
      bool letter = c >= 'a' && c <= 'z';
      if (!letter && !(c >= '0' && c <= '9') && c != '-')
        return false;
      lastHasLetter |= letter;
    }
    if (dot == std::string_view::npos)
      return lastHasLetter;
    h.remove_prefix(dot + 1);
  }
}
inline bool hex(char c) {
  return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') ||
         (c >= 'A' && c <= 'F');
}
// An absolute path that WHATWG URL parsing keeps byte for byte: no dot
// segments, no characters it would percent-encode, well-formed escapes.
inline bool canonicalPath(std::string_view p) {
  if (p.empty() || p[0] != '/' || p.size() > 2048)
    return false;
  for (size_t i = 0; i < p.size(); i++) {
    char c = p[i];
    if (c == '%') {
      if (i + 2 >= p.size() || !hex(p[i + 1]) || !hex(p[i + 2]))
        return false;
      i += 2;
      continue;
    }
    bool ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') ||
              (c >= '0' && c <= '9') || strchr("/-._~!$&'()*+,;=:@", c);
    if (!ok)
      return false;
  }
  size_t start = 1;
  while (start <= p.size()) {
    size_t end = p.find('/', start);
    if (end == std::string_view::npos)
      end = p.size();
    std::string seg(p.substr(start, end - start));
    for (auto &c : seg)
      if (c >= 'A' && c <= 'Z')
        c += 32;
    for (size_t at; (at = seg.find("%2e")) != std::string::npos;)
      seg.replace(at, 3, ".");
    if (seg == "." || seg == "..")
      return false;
    start = end + 1;
  }
  return true;
}
} // namespace detail

// The server the device is paired with: http(s)://host[:port], host a dotted
// IPv4 address or a lowercase DNS name. Stored the way WHATWG URL serializes
// it (default port dropped), so every htu equals upstream normalizeDpopHtu.
class Origin {
public:
  static std::optional<Origin> parse(std::string_view s) {
    Origin o;
    if (s.starts_with("http://"))
      o.https = false, s.remove_prefix(7);
    else if (s.starts_with("https://"))
      o.https = true, s.remove_prefix(8);
    else
      return std::nullopt;
    if (s.ends_with('/'))
      s.remove_suffix(1);
    size_t colon = s.find(':');
    std::string_view host = s.substr(0, colon);
    if (!detail::ipv4(host) && !detail::dnsName(host))
      return std::nullopt;
    unsigned port = 0;
    if (colon != std::string_view::npos &&
        (!detail::digits(s.substr(colon + 1), 65535, port) || port == 0))
      return std::nullopt;
    o.authority = std::string(host);
    if (port && port != (o.https ? 443u : 80u))
      o.authority += ":" + std::to_string(port);
    return o;
  }
  std::string http() const {
    return (https ? "https://" : "http://") + authority;
  }

private:
  Origin() = default;
  bool https = false;
  std::string authority;
};

// The device's P-256 proof key. Lives only in memory, wiped on destruction.
class DeviceKey {
public:
  DeviceKey() = default;
  DeviceKey(const DeviceKey &) = delete;
  DeviceKey &operator=(const DeviceKey &) = delete;
  ~DeviceKey() { mbedtls_platform_zeroize(d, sizeof d); }

  // A fresh key from the platform random source (sceRandom on PS5).
  bool generate() {
    mbedtls_platform_zeroize(d, sizeof d);
    ready = false;
    mbedtls_ecp_keypair kp;
    mbedtls_ecp_keypair_init(&kp);
    size_t qn = 0;
    bool ok =
        !mbedtls_ecp_gen_key(MBEDTLS_ECP_DP_SECP256R1, &kp, detail::rng,
                             nullptr) &&
        !mbedtls_ecp_write_key_ext(&kp, &qn, d, sizeof d) && qn == sizeof d &&
        !mbedtls_ecp_write_public_key(&kp, MBEDTLS_ECP_PF_UNCOMPRESSED, &qn, q,
                                      sizeof q) &&
        qn == sizeof q && q[0] == 0x04;
    mbedtls_ecp_keypair_free(&kp);
    if (!ok) {
      mbedtls_platform_zeroize(d, sizeof d);
      return false;
    }
    x = detail::base64Url(q + 1, 32);
    y = detail::base64Url(q + 33, 32);
    return ready = true;
  }
  // The same key again from a saved scalar (signin.h). The public point is
  // recomputed, so a scalar that is not a valid P-256 key is refused.
  bool restore(const unsigned char scalar[32]) {
    clear();
    mbedtls_ecp_keypair kp;
    mbedtls_ecp_keypair_init(&kp);
    size_t qn = 0;
    bool ok = !mbedtls_ecp_read_key(MBEDTLS_ECP_DP_SECP256R1, &kp, scalar, 32) &&
              !mbedtls_ecp_keypair_calc_public(&kp, detail::rng, nullptr) &&
              !mbedtls_ecp_write_public_key(&kp, MBEDTLS_ECP_PF_UNCOMPRESSED,
                                            &qn, q, sizeof q) &&
              qn == sizeof q && q[0] == 0x04;
    mbedtls_ecp_keypair_free(&kp);
    if (!ok)
      return false;
    memcpy(d, scalar, sizeof d);
    x = detail::base64Url(q + 1, 32);
    y = detail::base64Url(q + 33, 32);
    return ready = true;
  }
  // For signin.h only: the caller wipes the copy after storing it.
  bool exportScalar(unsigned char out[32]) const {
    if (!ready)
      return false;
    memcpy(out, d, sizeof d);
    return true;
  }
  void clear() {
    mbedtls_platform_zeroize(d, sizeof d);
    ready = false;
    x.clear(), y.clear();
  }
  bool valid() const { return ready; }
  // As the official client's publicJwkFromUncompressedPublicKey orders it.
  std::string publicJwk() const {
    return ready ? R"({"kty":"EC","crv":"P-256","x":")" + x + R"(","y":")" + y +
                       R"("})"
                 : std::string();
  }
  // RFC 7638 thumbprint: the server's proofKeyThumbprint for this device.
  std::string thumbprint() const {
    unsigned char h[32];
    if (!ready || !detail::sha256(R"({"crv":"P-256","kty":"EC","x":")" + x +
                                      R"(","y":")" + y + R"("})",
                                  h))
      return {};
    return detail::base64Url(h, 32);
  }

private:
  friend class Signer;
  // Raw r||s over SHA-256(input). Deterministic k (RFC 6979), blinded with
  // the platform random source.
  bool sign(std::string_view input, unsigned char sig[64]) const {
    unsigned char h[32];
    if (!ready || !detail::sha256(input, h))
      return false;
    mbedtls_ecp_group g;
    mbedtls_mpi priv, r, s;
    mbedtls_ecp_group_init(&g);
    mbedtls_mpi_init(&priv), mbedtls_mpi_init(&r), mbedtls_mpi_init(&s);
    bool ok = !mbedtls_ecp_group_load(&g, MBEDTLS_ECP_DP_SECP256R1) &&
              !mbedtls_mpi_read_binary(&priv, d, sizeof d) &&
              !mbedtls_ecdsa_sign_det_ext(&g, &r, &s, &priv, h, sizeof h,
                                          MBEDTLS_MD_SHA256, detail::rng,
                                          nullptr) &&
              !mbedtls_mpi_write_binary(&r, sig, 32) &&
              !mbedtls_mpi_write_binary(&s, sig + 32, 32);
    mbedtls_mpi_free(&priv), mbedtls_mpi_free(&r), mbedtls_mpi_free(&s);
    mbedtls_ecp_group_free(&g);
    if (!ok)
      mbedtls_platform_zeroize(sig, 64);
    return ok;
  }
  unsigned char d[32] = {};
  unsigned char q[65] = {};
  std::string x, y;
  bool ready = false;
};

// Signs the four kinds of request above for one key and one origin. Every
// call makes a new proof (new jti, current iat); an empty string means
// failure and nothing should be sent.
class Signer {
public:
  Signer(const DeviceKey &key, Origin origin)
      : key(key), origin(std::move(origin)) {}

  // Pairing-link exchange and access-token renewal (no ath, like the client).
  std::string tokenExchange(int64_t now = time(nullptr)) const {
    return proof("POST", origin.http() + "/oauth/token", {}, now);
  }
  // A request with Authorization: DPoP <accessToken>. Query and fragment
  // are not part of htu and are dropped from path.
  std::string authorized(std::string_view method, std::string_view path,
                         std::string_view accessToken,
                         int64_t now = time(nullptr)) const {
    std::string m;
    for (char c : method)
      m += c >= 'a' && c <= 'z' ? c - 32 : c;
    if (m != "GET" && m != "POST" && m != "PUT" && m != "PATCH" &&
        m != "DELETE")
      return {};
    path = path.substr(0, path.find_first_of("?#"));
    if (!detail::canonicalPath(path) || accessToken.empty())
      return {};
    return proof(m, origin.http() + std::string(path), accessToken, now);
  }
  // POST /api/auth/websocket-ticket/rpc, or the bare path older servers serve.
  std::string webSocketTicket(std::string_view accessToken, bool rpc = true,
                              int64_t now = time(nullptr)) const {
    if (accessToken.empty())
      return {};
    return proof("POST",
                 origin.http() + (rpc ? "/api/auth/websocket-ticket/rpc"
                                      : "/api/auth/websocket-ticket"),
                 accessToken, now);
  }
  // The /ws upgrade proof, bound to the ticket; it travels as ?dpop=.
  std::string webSocketUpgrade(std::string_view ticket,
                               int64_t now = time(nullptr)) const {
    if (ticket.empty())
      return {};
    return proof("GET", origin.http() + "/ws", ticket, now);
  }

private:
  std::string proof(std::string_view htm, const std::string &htu,
                    std::string_view token, int64_t now) const {
    if (!key.valid() || now <= 0)
      return {};
    std::string jti = detail::uuidV4();
    if (jti.empty())
      return {};
    std::string payload = R"({"htm":")" + std::string(htm) + R"(","htu":")" +
                          htu + R"(","jti":")" + jti +
                          R"(","iat":)" + std::to_string(now);
    if (!token.empty()) {
      unsigned char h[32];
      if (!detail::sha256(token, h))
        return {};
      payload += R"(,"ath":")" + detail::base64Url(h, 32) + '"';
    }
    payload += '}';
    std::string input =
        detail::base64Url(R"({"typ":"dpop+jwt","alg":"ES256","jwk":)" +
                          key.publicJwk() + '}') +
        '.' + detail::base64Url(payload);
    unsigned char sig[64];
    if (!key.sign(input, sig))
      return {};
    return input + '.' + detail::base64Url(sig, 64);
  }
  const DeviceKey &key;
  Origin origin;
};

} // namespace lanproof
