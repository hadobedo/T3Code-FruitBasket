#include <cassert>
#include <cstdint>
#define STBI_ONLY_PNG
#define STB_IMAGE_IMPLEMENTATION
#include <stb_image.h>

#include "attachment-preview.h"

std::string word(uint32_t n) {
  return {char(n >> 24), char(n >> 16), char(n >> 8), char(n)};
}
std::string box(std::string type, std::string data) {
  return word(data.size() + 8) + type + data;
}
int main() {
  std::string doc = "%PDF-1.7\n<<>>stream\r\nBT (Hello \\(1\\)) Tj [(a) -12 "
                    "(b)] TJ ET\nendstream";
  assert(preview::pdf(doc) == "Hello (1)\nab\n");
  assert(preview::pdf(doc + "/Encrypt").empty());
  assert(preview::pdf(doc.substr(0, doc.size() - 1)).empty());
  std::string packed = "BT (Compressed) Tj ET";
  auto count = packed.size();
  auto flate = std::string("\x78\x01\x01", 3) +
               std::string{char(count), 0, char(~count), char(255)} + packed;
  assert(preview::pdf("%PDF-1.4\n<</Filter /FlateDecode>>stream\n" + flate +
                      "\nendstream") == "Compressed\n");
  std::string track =
      box("trak", box("tkhd", std::string(76, 0) + word(1920 << 16) +
                                  word(1080 << 16)));
  std::string duration =
      box("mvhd", std::string(12, 0) + word(1000) + word(97000));
  std::string artwork = box("covr", box("data", std::string(8, 0) + "poster"));
  auto movie = box("ftyp", "mp42") + box("moov", duration + track + artwork);
  preview::Movie m;
  m.boxes(movie);
  assert(m.info() == "1920 x 1080 / 97 s" && m.cover == "poster");
  preview::Movie truncated;
  truncated.boxes(movie.substr(0, movie.size() - 1));
  assert(truncated.info().empty());
}
