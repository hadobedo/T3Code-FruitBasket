#pragma once
#include <algorithm>
#include <string>
#include <string_view>

namespace preview {
using View = std::string_view;

// Only ordinary ASCII text operators. Never run document actions or follow
// references. Unsupported encodings, encrypted files and scans need a viewer.
inline void textOperators(View stream, std::string &out) {
  bool inText = false, array = false;
  std::string line;
  for (size_t i = 0; i < stream.size() && out.size() < 65536;) {
    char c = stream[i++];
    if (c == '(') {
      int depth = 1;
      while (i < stream.size() && depth) {
        c = stream[i++];
        if (c == '\\' && i < stream.size()) {
          c = stream[i++];
          if (c == 'n' || c == 'r' || c == 't')
            c = ' ';
        } else if (c == '(')
          ++depth;
        else if (c == ')' && !--depth)
          break;
        if (inText && line.size() < 4096 && c >= 32 && c <= 126)
          line += c;
      }
    } else if (c == '[')
      array = true;
    else if (c == ']')
      array = false;
    else if (!array && c > ' ') {
      auto token = stream.substr(i - 1, 2);
      if (token == "BT")
        inText = true;
      if (token == "ET")
        inText = false;
      if (inText && (token == "Tj" || token == "TJ" || c == '\'') &&
          !line.empty())
        out += line + "\n";
      line.clear();
    }
  }
}

inline std::string pdf(View bytes) {
  if (!bytes.starts_with("%PDF-") || bytes.find("/Encrypt") != View::npos)
    return {};
  std::string out, buffer;
  // Cap work across compressed streams and bound individual expansion.
  size_t remaining = 4 << 20;
  for (int count = 0; count < 128 && out.size() < 65536; ++count) {
    auto begin = bytes.find("stream");
    if (begin == View::npos)
      break;
    auto dict = bytes.substr(0, begin);
    auto start = dict.rfind("<<");
    bytes.remove_prefix(begin + 6);
    if (bytes.starts_with("\r"))
      bytes.remove_prefix(1);
    if (!bytes.starts_with("\n"))
      continue;
    bytes.remove_prefix(1);
    auto end = bytes.find("endstream");
    if (end == View::npos)
      break;
    auto content = bytes.substr(0, end);
    bytes.remove_prefix(end + 9);
    if (start == View::npos)
      continue;
    dict.remove_prefix(start);
    if (dict.find("/Image") != View::npos)
      continue;
    if (dict.find("/Filter") != View::npos) {
      if (dict.find("/FlateDecode") == View::npos)
        continue;
      if (remaining < 524288)
        break;
      buffer.resize(524288);
      int size = stbi_zlib_decode_buffer(buffer.data(), buffer.size(),
                                         content.data(), content.size());
      remaining -= size < 0 ? buffer.size() : size;
      if (size <= 0)
        continue;
      content = View(buffer.data(), size);
    }
    textOperators(content, out);
  }
  return out.substr(0, 65536);
}

struct Movie {
  unsigned width = 0, height = 0;
  uint64_t seconds = 0;
  View cover;
  static uint32_t word(View b, size_t pos) {
    auto p = reinterpret_cast<const unsigned char *>(b.data() + pos);
    return uint32_t(p[0]) << 24 | uint32_t(p[1]) << 16 | uint32_t(p[2]) << 8 |
           p[3];
  }
  // Inspect bounded ISO media boxes. Skip payloads and unsupported box sizes.
  void boxes(View bytes, int depth = 0, bool artwork = false) {
    if (depth > 8)
      return;
    while (bytes.size() >= 8) {
      auto n = word(bytes, 0);
      if (n < 8 || n > bytes.size())
        return;
      auto kind = bytes.substr(4, 4), data = bytes.substr(8, n - 8);
      bytes.remove_prefix(n);
      if (kind == "mvhd" && data.size() >= 20) {
        if (data[0] == 0 && word(data, 12))
          seconds = word(data, 16) / word(data, 12);
        if (data[0] == 1 && data.size() >= 32 && word(data, 20))
          seconds = ((uint64_t(word(data, 24)) << 32) | word(data, 28)) /
                    word(data, 20);
      } else if (kind == "tkhd" && data.size() >= 84) {
        auto w = word(data, data.size() - 8) >> 16,
             h = word(data, data.size() - 4) >> 16;
        if (w && h) {
          width = w;
          height = h;
        }
      } else if (kind == "data" && artwork && data.size() > 8)
        cover = data.substr(8);
      else if (kind == "meta" && data.size() >= 4)
        boxes(data.substr(4), depth + 1);
      else if (kind == "moov" || kind == "trak" || kind == "udta" ||
               kind == "ilst" || kind == "covr")
        boxes(data, depth + 1, kind == "covr");
    }
  }
  std::string info() const {
    std::string result;
    if (width)
      result = std::to_string(width) + " x " + std::to_string(height);
    if (seconds)
      result += (width ? " / " : "") + std::to_string(seconds) + " s";
    return result;
  }
};
} // namespace preview
