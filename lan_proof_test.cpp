// Checks lan_proof.h against upstream verifyDpopProof semantics with keys made
// here and synthetic tokens. Decoding, JSON checks and the RFC 7638 input are
// written independently of the header. Set LAN_PROOF_FIXTURE=<file> to also
// write public proofs for an outside verifier (never the private key).
#include "lan_proof.h"
#include <cstdio>
#include <cstdlib>
#include <set>
#include <vector>

using namespace lanproof;

static int failures;
#define CHECK(x)                                                               \
  do {                                                                         \
    if (!(x)) {                                                                \
      fprintf(stderr, "%s:%d: %s\n", __FILE__, __LINE__, #x);                  \
      failures++;                                                              \
    }                                                                          \
  } while (0)

// Strict base64url: alphabet only, no padding, unused bits zero (canonical,
// as upstream's canonicalBase64UrlToBytes demands).
static bool unb64(std::string_view s, std::string &out) {
  auto val = [](char c) -> int {
    if (c >= 'A' && c <= 'Z') return c - 'A';
    if (c >= 'a' && c <= 'z') return c - 'a' + 26;
    if (c >= '0' && c <= '9') return c - '0' + 52;
    if (c == '-') return 62;
    if (c == '_') return 63;
    return -1;
  };
  if (s.size() % 4 == 1)
    return false;
  out.clear();
  uint32_t acc = 0;
  int bits = 0;
  for (char c : s) {
    int v = val(c);
    if (v < 0)
      return false;
    acc = acc << 6 | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out += char(acc >> bits & 0xff);
    }
  }
  return (acc & ((1u << bits) - 1)) == 0;
}

static std::string sha256b64(std::string_view s) {
  unsigned char h[32];
  mbedtls_sha256((const unsigned char *)s.data(), s.size(), h, 0);
  static const char a[] =
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  std::string out;
  for (int i = 0; i < 32; i += 3) {
    uint32_t v = h[i] << 16 | (i + 1 < 32 ? h[i + 1] << 8 : 0) |
                 (i + 2 < 32 ? h[i + 2] : 0);
    out += a[v >> 18 & 63];
    out += a[v >> 12 & 63];
    if (i + 1 < 32) out += a[v >> 6 & 63];
    if (i + 2 < 32) out += a[v & 63];
  }
  return out;
}

// The string value of "key" in a flat JSON object with no escapes.
static std::string field(const std::string &json, const char *key) {
  std::string k = std::string("\"") + key + "\":";
  size_t at = json.find(k);
  if (at == std::string::npos)
    return {};
  at += k.size();
  if (json[at] == '"') {
    size_t end = json.find('"', at + 1);
    return json.substr(at + 1, end - at - 1);
  }
  size_t end = json.find_first_of(",}", at);
  return json.substr(at, end - at);
}

struct Decoded {
  bool ok = false;
  std::string header, payload, jwkX, jwkY;
};

// verifyDpopProof, step by step: shape, typ/alg/jwk without d, payload
// fields, htm, htu, ath, ES256 signature with the header's own key.
static Decoded verify(const std::string &proof, const char *method,
                      const std::string &htu, const std::string *token,
                      int64_t iat, const std::string &thumbprint) {
  Decoded r;
  size_t a = proof.find('.'), b = proof.find('.', a + 1);
  if (a == std::string::npos || b == std::string::npos ||
      proof.find('.', b + 1) != std::string::npos)
    return r;
  std::string sig;
  if (!unb64(proof.substr(0, a), r.header) ||
      !unb64(proof.substr(a + 1, b - a - 1), r.payload) ||
      !unb64(proof.substr(b + 1), sig) || sig.size() != 64)
    return r;
  if (r.header.find(R"({"typ":"dpop+jwt","alg":"ES256","jwk":{"kty":"EC","crv":"P-256","x":")") != 0 ||
      r.header.find("\"d\"") != std::string::npos)
    return r;
  r.jwkX = field(r.header, "x");
  r.jwkY = field(r.header, "y");
  std::string x, y;
  if (!unb64(r.jwkX, x) || !unb64(r.jwkY, y) || x.size() != 32 ||
      y.size() != 32)
    return r;
  // RFC 7638: required members, lexicographic, no whitespace.
  if (sha256b64(R"({"crv":"P-256","kty":"EC","x":")" + r.jwkX + R"(","y":")" +
                r.jwkY + R"("})") != thumbprint)
    return r;
  if (field(r.payload, "htm") != method || field(r.payload, "htu") != htu ||
      field(r.payload, "iat") != std::to_string(iat))
    return r;
  std::string jti = field(r.payload, "jti");
  if (jti.size() != 36 || jti[14] != '4' || !strchr("89ab", jti[19]))
    return r;
  std::string ath = field(r.payload, "ath");
  if (token ? ath != sha256b64(*token)
            : r.payload.find("\"ath\"") != std::string::npos)
    return r;
  unsigned char h[32], q[65] = {0x04};
  memcpy(q + 1, x.data(), 32);
  memcpy(q + 33, y.data(), 32);
  mbedtls_sha256((const unsigned char *)proof.data(), b, h, 0);
  mbedtls_ecp_group g;
  mbedtls_ecp_point Q;
  mbedtls_mpi R, S;
  mbedtls_ecp_group_init(&g);
  mbedtls_ecp_point_init(&Q);
  mbedtls_mpi_init(&R), mbedtls_mpi_init(&S);
  r.ok = !mbedtls_ecp_group_load(&g, MBEDTLS_ECP_DP_SECP256R1) &&
         !mbedtls_ecp_point_read_binary(&g, &Q, q, 65) &&
         !mbedtls_ecp_check_pubkey(&g, &Q) &&
         !mbedtls_mpi_read_binary(&R, (const unsigned char *)sig.data(), 32) &&
         !mbedtls_mpi_read_binary(&S, (const unsigned char *)sig.data() + 32,
                                  32) &&
         !mbedtls_ecdsa_verify(&g, h, 32, &Q, &R, &S);
  mbedtls_mpi_free(&R), mbedtls_mpi_free(&S);
  mbedtls_ecp_point_free(&Q);
  mbedtls_ecp_group_free(&g);
  return r;
}

static std::string randomToken() {
  unsigned char b[24];
  CHECK(!rn::randomBytes(nullptr, b, sizeof b));
  return detail::base64Url(b, sizeof b);
}

int main() {
  const int64_t now = 1765800000;

  // Origins: what WHATWG URL serializes, or nothing.
  struct { const char *in, *out; } good[] = {
      {"http://192.168.1.111:3773", "http://192.168.1.111:3773"},
      {"http://192.168.1.111:3773/", "http://192.168.1.111:3773"},
      {"http://10.0.0.2:80", "http://10.0.0.2"},
      {"https://t3.lan:443", "https://t3.lan"},
      {"https://t3-box.home.arpa:8443", "https://t3-box.home.arpa:8443"},
  };
  for (auto &g : good) {
    auto o = Origin::parse(g.in);
    CHECK(o && o->http() == g.out);
  }
  const char *bad[] = {
      "", "192.168.1.111:3773", "ws://192.168.1.111", "ftp://1.2.3.4",
      "HTTP://1.2.3.4", "http://1.2.3.4:0", "http://1.2.3.4:65536",
      "http://1.2.3.4:03773", "http://1.2.3.256", "http://1.2.3",
      "http://01.2.3.4", "http://host.123", "http://Host.lan",
      "http://user@1.2.3.4", "http://1.2.3.4/api", "http://[::1]:3773",
      "http://-x.lan", "http://a..lan", "http://1.2.3.4:", "http://1.2.3.4?x",
      "http://1.2.3.4#x", "http://1.2.3.4:80:80"};
  for (auto s : bad)
    CHECK(!Origin::parse(s));

  // Without a key nothing is signed.
  DeviceKey none;
  CHECK(!none.valid() && none.publicJwk().empty() && none.thumbprint().empty());
  CHECK(Signer(none, *Origin::parse("http://1.2.3.4")).tokenExchange(now).empty());

  DeviceKey key, other;
  CHECK(key.generate() && other.generate());
  CHECK(key.thumbprint() != other.thumbprint());
  CHECK(key.thumbprint().size() == 43);
  CHECK(key.publicJwk().find("\"d\"") == std::string::npos);

  auto origin = *Origin::parse("http://192.168.1.111:3773");
  Signer signer(key, origin);
  std::string tp = key.thumbprint(), access = randomToken(),
              ticket = randomToken();
  std::string base = "http://192.168.1.111:3773";

  struct Case {
    std::string proof;
    const char *method;
    std::string htu;
    const std::string *token;
  };
  std::vector<Case> cases = {
      {signer.tokenExchange(now), "POST", base + "/oauth/token", nullptr},
      {signer.authorized("get", "/api/auth/session", access, now), "GET",
       base + "/api/auth/session", &access},
      {signer.authorized("POST", "/api/attachments?x=1#y", access, now),
       "POST", base + "/api/attachments", &access},
      {signer.authorized("DELETE", "/api/a%2Fb/c~d", access, now), "DELETE",
       base + "/api/a%2Fb/c~d", &access},
      {signer.webSocketTicket(access, true, now), "POST",
       base + "/api/auth/websocket-ticket/rpc", &access},
      {signer.webSocketTicket(access, false, now), "POST",
       base + "/api/auth/websocket-ticket", &access},
      {signer.webSocketUpgrade(ticket, now), "GET", base + "/ws", &ticket},
  };
  std::set<std::string> jtis;
  for (auto &c : cases) {
    auto d = verify(c.proof, c.method, c.htu, c.token, now, tp);
    CHECK(d.ok);
    jtis.insert(field(d.payload, "jti"));
    // A proof for one request is not a proof for another (upstream
    // method_mismatch, url_mismatch, access_token_hash_mismatch, key_mismatch).
    CHECK(!verify(c.proof, strcmp(c.method, "GET") ? "GET" : "POST", c.htu,
                  c.token, now, tp).ok);
    CHECK(!verify(c.proof, c.method, c.htu + "x", c.token, now, tp).ok);
    std::string wrong = randomToken();
    CHECK(!verify(c.proof, c.method, c.htu, c.token ? &wrong : &access, now, tp)
               .ok);
    CHECK(!verify(c.proof, c.method, c.htu, c.token, now, other.thumbprint()).ok);
    // A changed signature byte must not verify.
    std::string t = c.proof;
    char &last = t[t.rfind('.') + 5];
    last = last == 'A' ? 'B' : 'A';
    CHECK(!verify(t, c.method, c.htu, c.token, now, tp).ok);
  }
  CHECK(jtis.size() == cases.size());

  // Fresh every time: the same request never repeats its jti or bytes.
  for (int i = 0; i < 200; i++) {
    std::string p = signer.tokenExchange(now);
    auto d = verify(p, "POST", base + "/oauth/token", nullptr, now, tp);
    CHECK(d.ok);
    CHECK(jtis.insert(field(d.payload, "jti")).second);
  }
  // The default iat is the current clock (upstream allows 300 s of skew).
  {
    int64_t before = time(nullptr);
    std::string p = signer.tokenExchange(), payload;
    int64_t after = time(nullptr);
    size_t a = p.find('.');
    CHECK(unb64(p.substr(a + 1, p.find('.', a + 1) - a - 1), payload));
    int64_t iat = std::stoll("0" + field(payload, "iat"));
    CHECK(iat >= before && iat <= after);
    CHECK(verify(p, "POST", base + "/oauth/token", nullptr, iat, tp).ok);
  }

  // Only the requests the client makes, with paths WHATWG keeps as they are.
  const char *badPaths[] = {"",        "api",        "/a/../b", "/a/./b",
                            "/a/%2e/b", "/a/%2E%2e", "/a b",    "/a\\b",
                            "/a\"b",   "/a%zz",      "/a%2",    "/a{b}",
                            "/a^b",    "/a`b",       "/a<b>"};
  for (auto p : badPaths)
    CHECK(signer.authorized("GET", p, access, now).empty());
  CHECK(signer.authorized("HEAD", "/api/x", access, now).empty());
  CHECK(signer.authorized("CONNECT", "/api/x", access, now).empty());
  CHECK(signer.authorized("GET", "/api/x", "", now).empty());
  CHECK(signer.webSocketTicket("", true, now).empty());
  CHECK(signer.webSocketUpgrade("", now).empty());
  CHECK(signer.tokenExchange(0).empty());

  // https origins sign https htu, and the upgrade names https like the
  // client does for wss.
  {
    Signer s(key, *Origin::parse("https://t3.lan:443"));
    CHECK(verify(s.webSocketUpgrade(ticket, now), "GET", "https://t3.lan/ws",
                 &ticket, now, tp).ok);
  }

  // A new key replaces the old one completely.
  {
    DeviceKey k;
    CHECK(k.generate());
    std::string first = k.thumbprint();
    CHECK(k.generate() && k.thumbprint() != first);
    Signer s(k, origin);
    CHECK(verify(s.tokenExchange(now), "POST", base + "/oauth/token", nullptr,
                 now, k.thumbprint()).ok);
  }

  if (const char *path = getenv("LAN_PROOF_FIXTURE")) {
    FILE *f = fopen(path, "w");
    CHECK(f);
    if (f) {
      fprintf(f, "{\"now\":%lld,\"thumbprint\":\"%s\",\"cases\":[",
              (long long)now, tp.c_str());
      for (size_t i = 0; i < cases.size(); i++)
        fprintf(f, "%s{\"proof\":\"%s\",\"method\":\"%s\",\"url\":\"%s\",\"token\":\"%s\"}",
                i ? "," : "", cases[i].proof.c_str(), cases[i].method,
                cases[i].htu.c_str(),
                cases[i].token ? cases[i].token->c_str() : "");
      fputs("]}\n", f);
      fclose(f);
    }
  }

  if (failures) {
    fprintf(stderr, "lan_proof: %d failed\n", failures);
    return 1;
  }
  puts("lan_proof: ok");
}
