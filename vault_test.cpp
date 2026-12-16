#include "vault.h"
#include <cassert>
#include <fstream>
#include <iterator>
static std::string bytes() {
  std::ifstream f(vault::path, std::ios::binary);
  return {std::istreambuf_iterator<char>(f), {}};
}
static void put(const std::string &s) {
  std::ofstream(vault::path, std::ios::binary | std::ios::trunc) << s;
}
int main() {
  using vault::session;
  const char *pass = "SAMPLECODE23";
  assert(session("exists", "", "", "host").empty());
  assert(session("save", pass, "fixture grant", "host") == "ok");
  assert(bytes().find("fixture grant") == std::string::npos);
  assert(session("exists", "", "", "host") == "ok");
  assert(session("load", pass, "", "host") == "fixture grant");
  assert(session("load", "WRONGCODE234", "", "host").empty());
  // Origin mismatch: reported before any code is asked, never decrypted,
  // and the file is kept for the user to replace by pairing.
  assert(session("exists", "", "", "other") == "other");
  assert(session("load", pass, "", "other").empty());
  assert(session("exists", "", "", "host") == "ok");
  // A file saved before the origin header still unlocks for its server.
  auto current = bytes();
  put(current.substr(5 + 4));
  assert(session("exists", "", "", "host") == "ok");
  assert(session("load", pass, "", "host") == "fixture grant");
  assert(session("load", pass, "", "other").empty());
  put(current);
  // Rewriting the clear origin does not move the grant to another server.
  auto moved = current;
  moved.replace(5, 4, "evil");
  put(moved);
  assert(session("exists", "", "", "evil") == "ok");
  assert(session("load", pass, "", "evil").empty());
  put(current);
  auto flipped = current;
  flipped[flipped.size() - 1] ^= 1;
  put(flipped);
  assert(session("load", pass, "", "host").empty());
  assert(session("exists", "", "", "host") == "ok");
  assert(session("forget", "", "", "") == "ok");
  assert(session("exists", "", "", "host").empty());
  assert(session("forget", "", "", "") == "ok");
}
