// Checks recover_diag.h: what t3reader.log says when "This screen stopped
// working" catches a drawing error. Names off its lists become other or
// unknown, so whatever reaches t3RecoverNote, no line carries it.
#include "recover_diag.h"
#include <cassert>
#include <cstdio>
#include <string>

static std::string last;
static void capture(const char *line) { last = line; }
static void expect(const std::string &want) {
  if (last != want) {
    fprintf(stderr, "recover_diag: got \"%s\", want \"%s\"\n", last.c_str(),
            want.c_str());
    assert(false);
  }
}
int main() {
  recoverdiag::sink = capture;
  recoverdiag::note("TypeError", "Detail", "detail", 1);
  expect("t3 recover: TypeError in Detail (screen detail, attempt 1)");
  recoverdiag::note("Error", "ThreadFeed", "chat", 3);
  expect("t3 recover: Error in ThreadFeed (screen chat, attempt 3)");
  const std::string secret = "/data/secret/path thread text token-9f2c";
  recoverdiag::note(secret, secret, secret, 2);
  expect("t3 recover: other in unknown (screen unknown, attempt 2)");
  // Near misses, an embedded NUL and a huge value are still off the lists.
  recoverdiag::note("TypeErrorX", std::string("Chat\0x", 6), "chat ", 1e300);
  expect("t3 recover: other in unknown (screen unknown, attempt 999)");
  recoverdiag::note("", "", "", -5);
  expect("t3 recover: other in unknown (screen unknown, attempt 999)");
  recoverdiag::note("RangeError", "Menu", "menu", 0.0 / 0.0);
  expect("t3 recover: RangeError in Menu (screen menu, attempt 999)");
  // Every listed name fits the line whole.
  for (auto kind : recoverdiag::kinds)
    for (auto place : recoverdiag::places)
      for (auto screen : recoverdiag::screens) {
        recoverdiag::note(kind, place, screen, 999);
        expect("t3 recover: " + std::string(kind) + " in " + std::string(place) +
               " (screen " + std::string(screen) + ", attempt 999)");
      }
  printf("recover_diag: ok\n");
}
