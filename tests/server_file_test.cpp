// server_file.h: what a store build accepts in server.txt, and that anything
// else leaves it unconfigured ("missing" or "invalid", never an address).
#include "server_file.h"
#include <cassert>
#include <cstdio>
#include <cstdlib>
#include <string>
#include <sys/stat.h>
#include <unistd.h>

static void good(const std::string &text, const char *host, int port) {
  auto s = serverfile::parse(text);
  if (!s.ok() || s.host != host || s.port != port) {
    fprintf(stderr, "rejected or misread: [%s]\n", text.c_str());
    abort();
  }
}
static void bad(const std::string &text) {
  auto s = serverfile::parse(text);
  if (s.ok() || s.problem != "invalid" || !s.host.empty() || s.port) {
    fprintf(stderr, "accepted: [%s]\n", text.c_str());
    abort();
  }
}

int main() {
  good("192.168.1.50:3773", "192.168.1.50", 3773);
  good("192.168.1.50:3773\n", "192.168.1.50", 3773);
  good("  10.0.0.2:1\r\n", "10.0.0.2", 1);
  good("\xEF\xBB\xBF" "172.16.4.9:65535\r\n\r\n", "172.16.4.9", 65535);
  good("100.64.1.1:443", "100.64.1.1", 443);
  good("127.0.0.1:43774", "127.0.0.1", 43774);
  good("223.255.255.254:3773", "223.255.255.254", 3773);
  for (auto text : {"", "\n", "   ", "192.168.1.50", "192.168.1.50:",
                    ":3773", "192.168.1.50:0", "192.168.1.50:65536",
                    "192.168.1.50:03773", "192.168.1.50:37 73",
                    "192.168.1.50:3773:1", "192.168.1.50:+3773",
                    "192.168.1.50:-1", "192.168.1.50:99999999999",
                    "192.168.1:3773", "192.168.1.50.1:3773", "192.168.01.50:3773",
                    "192.168.1.256:3773", "1.2.3.4a:3773", "192.168.1.50 :3773",
                    "0.0.0.0:3773", "0.1.2.3:3773", "224.0.0.1:3773",
                    "239.1.1.1:3773", "255.255.255.255:3773",
                    "http://192.168.1.50:3773", "192.168.1.50:3773/",
                    "my-pc.local:3773", "[::1]:3773", "fe80::1:3773",
                    "192.168.1.50:3773\n10.0.0.1:3773",
                    "192.168.1.50:3773 # pc", "\"192.168.1.50:3773\""})
    bad(text);
  bad(std::string("192.168.1.50:3773") + '\0');
  bad("192.168.1.50:3773" + std::string(serverfile::maxBytes, ' '));

  // Files: none, empty, oversized, a folder, a good one.
  char dir[] = "server-file-XXXXXX";
  assert(mkdtemp(dir));
  std::string base = dir, file = base + "/server.txt";
  assert(serverfile::load(file.c_str()).problem == "missing");
  assert(serverfile::load(nullptr).problem == "missing");
  auto put = [&](const std::string &text) {
    FILE *f = fopen(file.c_str(), "wb");
    assert(f && fwrite(text.data(), 1, text.size(), f) == text.size());
    fclose(f);
  };
  put("");
  assert(serverfile::load(file.c_str()).problem == "invalid");
  put(std::string(4096, '1'));
  assert(serverfile::load(file.c_str()).problem == "invalid");
  put("192.168.1.50:3773" + std::string(serverfile::maxBytes, '\n'));
  assert(serverfile::load(file.c_str()).problem == "invalid");
  put("192.168.1.50:3773\n");
  auto s = serverfile::load(file.c_str());
  assert(s.ok() && s.host == "192.168.1.50" && s.port == 3773);
  unlink(file.c_str());
  assert(!mkdir(file.c_str(), 0700));
  assert(!serverfile::load(file.c_str()).ok());
  rmdir(file.c_str());
  rmdir(dir);
  puts("server.txt takes one LAN IPv4:port, everything else stays unconfigured");
}
