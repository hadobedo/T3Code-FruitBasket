// Store builds carry no T3 address. They keep it in one small text file on
// the console: one line, "<LAN IPv4>:<port>", e.g. 192.168.1.50:3773. The app
// writes it when the user types the address in (save), or the user copies it
// there by hand. Anything else (no file, unreadable, too long, a name, a
// hostname, IPv6, a missing or bad port) leaves the app unconfigured: it shows
// the setup steps and never opens a connection.
#pragma once
#include <cerrno>
#include <cstdio>
#include <fcntl.h>
#include <string>
#include <sys/stat.h>
#include <unistd.h>

namespace serverfile {
constexpr auto path = "/data/fruitbasket/apps/t3reader/server.txt";
constexpr size_t maxBytes = 128;

struct Setting {
  std::string host; // dotted IPv4, normalized
  int port = 0;
  std::string problem; // empty: usable. Else "missing" or "invalid".
  bool ok() const { return problem.empty(); }
};

// Strict dotted-decimal IPv4: four parts 0-255, no leading zeros, no
// shorthand. 0.x, 224.x and above (multicast, reserved, broadcast) are never a
// T3 server.
static bool ipv4(const std::string &s, std::string &out) {
  unsigned parts[4];
  size_t at = 0;
  for (int i = 0; i < 4; i++) {
    if (i) {
      if (at >= s.size() || s[at] != '.')
        return false;
      at++;
    }
    size_t start = at;
    unsigned value = 0;
    while (at < s.size() && s[at] >= '0' && s[at] <= '9' && at - start < 3)
      value = value * 10 + unsigned(s[at++] - '0');
    size_t digits = at - start;
    if (!digits || (digits > 1 && s[start] == '0') || value > 255)
      return false;
    parts[i] = value;
  }
  if (at != s.size() || parts[0] == 0 || parts[0] >= 224)
    return false;
  out = std::to_string(parts[0]) + "." + std::to_string(parts[1]) + "." +
        std::to_string(parts[2]) + "." + std::to_string(parts[3]);
  return true;
}

// The file's text. Surrounding spaces, tabs and line ends are fine, and a
// UTF-8 byte order mark (some editors add one). One address only.
static Setting parse(std::string text) {
  Setting s;
  s.problem = "invalid";
  if (text.size() > maxBytes)
    return s;
  if (text.starts_with("\xEF\xBB\xBF"))
    text.erase(0, 3);
  auto blank = " \t\r\n";
  auto first = text.find_first_not_of(blank);
  if (first == std::string::npos)
    return s;
  text = text.substr(first, text.find_last_not_of(blank) - first + 1);
  auto colon = text.find(':');
  if (colon == std::string::npos || text.find(':', colon + 1) != std::string::npos)
    return s;
  std::string host, digits = text.substr(colon + 1);
  if (!ipv4(text.substr(0, colon), host) || digits.empty() || digits.size() > 5 ||
      digits.find_first_not_of("0123456789") != std::string::npos ||
      (digits.size() > 1 && digits[0] == '0'))
    return s;
  int port = std::stoi(digits);
  if (port < 1 || port > 65535)
    return s;
  s.host = host;
  s.port = port;
  s.problem.clear();
  return s;
}

static Setting load(const char *file) {
  Setting s;
  s.problem = "missing";
  FILE *f = file ? fopen(file, "rb") : nullptr;
  if (!f)
    return s;
  char buf[maxBytes + 1];
  size_t n = fread(buf, 1, sizeof buf, f);
  bool error = ferror(f);
  fclose(f);
  if (error) {
    s.problem = "invalid";
    return s;
  }
  return parse(std::string(buf, n)); // over maxBytes: invalid
}
// Writes "<host>:<port>\n" atomically (a .new file, then rename), 0600, never
// through a link. Only a usable setting is written.
static bool save(const char *file, const Setting &s) {
  if (!file || !s.ok())
    return false;
  auto line = s.host + ":" + std::to_string(s.port) + "\n";
  auto tmp = std::string(file) + ".new";
  if (unlink(tmp.c_str()) && errno != ENOENT)
    return false;
  int fd = open(tmp.c_str(), O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0600);
  if (fd < 0)
    return false;
  bool ok = !fchmod(fd, 0600) &&
            write(fd, line.data(), line.size()) == ssize_t(line.size()) && !fsync(fd);
  ok = !close(fd) && ok && !rename(tmp.c_str(), file);
  if (!ok)
    unlink(tmp.c_str());
  return ok;
}
} // namespace serverfile
