#pragma once
// One line in the app's own log (phone_log, t3reader.log) each time the
// "This screen stopped working" screen (recover.jsx) catches a drawing error:
//
//   t3 recover: TypeError in Detail (screen detail, attempt 1)
//
// Only the fixed words below and a small number are ever written. Never the
// error's message, a stack, a path, thread text, an address or anything
// typed: recover.jsx sends fixed names, and anything not on these lists is
// written as "other" or "unknown". Always on, since it writes nothing until
// the app has already failed.
#include <cstdio>
#include <string>
#include <string_view>
#if defined(__PROSPERO__) && !defined(RN_TEST)
extern "C" void phone_log(const char *fmt, ...)
    __attribute__((format(printf, 1, 2)));
#endif

namespace recoverdiag {
// Error types worth telling apart. A thrown Error('...') with a message is
// "Error"; anything else (a thrown string, a custom class) is "other".
inline constexpr std::string_view kinds[] = {
    "TypeError", "RangeError", "ReferenceError", "SyntaxError", "Error",
};
// The innermost of these in the component stack: the app's own screens and
// the upstream T3 mobile pieces it mounts. Deeper upstream rows report as
// the T3 piece that holds them.
inline constexpr std::string_view places[] = {
    "App", "Chats", "Chat", "Menu", "Hints", "Glyph", "Review", "Pad",
    "PairScreen", "Section", "Detail", "AttachmentPreview", "Markdown",
    "Home", "HomeScreen", "Feed", "FeedFixture", "ThreadFeed", "Composer",
    "ThreadComposer", "AppTextInput", "MenuPopupItems", "PhoneNavigation",
    "AndroidWorkspaceNavigation", "PullRequestListRow", "IssueListRow",
    "SymbolView", "Dot",
};
// What the app was showing (reader.jsx's screenName), as of its last frame.
inline constexpr std::string_view screens[] = {
    "pair", "connect", "chats", "section", "loading", "chat", "older",
    "error", "menu", "pad", "editing", "compose", "preview", "detail",
    "review", "bar", "filters",
};
template <size_t N>
inline const char *pick(const std::string_view (&list)[N],
                        std::string_view value, const char *other) {
  for (auto &item : list)
    if (item == value)
      return item.data();   // literals: NUL-terminated
  return other;
}
// Tests swap the sink.
inline void (*sink)(const char *line) = nullptr;
inline void note(std::string_view kind, std::string_view place,
                 std::string_view screen, double attempt) {
  int n = attempt >= 0 && attempt < 1000 ? int(attempt) : 999;
  char line[112];
  snprintf(line, sizeof line, "t3 recover: %s in %s (screen %s, attempt %d)",
           pick(kinds, kind, "other"), pick(places, place, "unknown"),
           pick(screens, screen, "unknown"), n);
  if (sink)
    return sink(line);
#if defined(__PROSPERO__) && !defined(RN_TEST)
  phone_log("%s", line);
#else
  fprintf(stderr, "%s\n", line);
#endif
}
} // namespace recoverdiag
