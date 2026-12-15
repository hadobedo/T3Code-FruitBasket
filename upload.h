#pragma once
#include <dirent.h>
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>

// Only the dedicated outbox is selectable. Keep the exact approved bytes
// in the draft so replacing a file after review never changes what is sent.
namespace reader {
#ifdef __PROSPERO__
constexpr auto outbox = "/data/fruitbasket/apps/t3reader/uploads";
#else
static const char *outbox = std::getenv("T3_TEST_UPLOADS");
#endif

static bool allowedName(const std::string &name) {
  return !name.empty() && name.size() <= 100 && name.front() != '.' &&
         name.front() != ' ' && name.back() != ' ' &&
         std::all_of(name.begin(), name.end(), [](unsigned char c) {
           return c >= 32 && c <= 126 && c != '/' && c != '\\';
         });
}
static std::string files() {
  if (!outbox)
    return {};
  mkdir(outbox, 0700);
  struct stat st{};
  if (lstat(outbox, &st) || !S_ISDIR(st.st_mode))
    return {};
  auto dir = opendir(outbox);
  if (!dir)
    return {};
  std::string names;
  while (auto e = readdir(dir)) {
    std::string name = e->d_name;
    if (allowedName(name) &&
        !lstat((std::string(outbox) + "/" + name).c_str(), &st) &&
        S_ISREG(st.st_mode) && st.st_nlink == 1 && st.st_size > 0 &&
        st.st_size <= 2097152)
      names += name + "\n";
    if (names.size() > 16384)
      break;
  }
  closedir(dir);
  return names;
}
static std::string snapshot(const std::string &name) {
  if (!outbox || !allowedName(name))
    return {};
  int folder = open(outbox, O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
  if (folder < 0)
    return {};
  int fd = openat(folder, name.c_str(), O_RDONLY | O_NONBLOCK | O_NOFOLLOW);
  close(folder);
  if (fd < 0)
    return {};
  struct stat st{};
  std::string bytes;
  if (!fstat(fd, &st) && S_ISREG(st.st_mode) && st.st_nlink == 1 &&
      st.st_size > 0 && st.st_size <= 2097152) {
    bytes.resize(st.st_size);
    size_t pos = 0;
    while (pos < bytes.size()) {
      auto n = read(fd, bytes.data() + pos, bytes.size() - pos);
      if (n <= 0) {
        bytes.clear();
        break;
      }
      pos += n;
    }
  }
  close(fd);
  return bytes;
}
static void installUploads(facebook::jsi::Runtime &rt) {
  namespace js = facebook::jsi;
  auto pick = js::Function::createFromHostFunction(
      rt, js::PropNameID::forAscii(rt, "t3Pick"), 1,
      [](js::Runtime &rt, const js::Value &, const js::Value *args,
         size_t count) -> js::Value {
        if (!count)
          return js::String::createFromUtf8(rt, files());
        if (!args[0].isString())
          return false;
        auto bytes = snapshot(args[0].asString(rt).utf8(rt));
        if (bytes.empty())
          return false;
        js::Object draft(rt);
        draft.setProperty(rt, "sizeBytes", double(bytes.size()));
        draft.setProperty(
            rt, "upload",
            js::Function::createFromHostFunction(
                rt, js::PropNameID::forAscii(rt, "upload"), 2,
                [bytes = std::make_shared<std::string>(std::move(bytes))](
                    js::Runtime &rt, const js::Value &, const js::Value *args,
                    size_t n) -> js::Value {
                  if (n != 2 || !args[0].isString() || !args[1].isString() ||
                      bytes->empty())
                    return false;
                  return Socket().upload(args[0].asString(rt).utf8(rt),
                                         args[1].asString(rt).utf8(rt),
                                         std::move(*bytes));
                }));
        return draft;
      });
  rt.global().setProperty(rt, "t3Pick", std::move(pick));
}
} // namespace reader
