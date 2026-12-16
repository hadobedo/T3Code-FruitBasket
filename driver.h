// Feed the same fixture actions through the standalone app without a UDP
// renderer. One frame out per key in. With T3_FOLLOW_SOON=1 a frame that set
// frameSoon (a tab's Loading) is followed by the idle frames the client would
// send at once, and only the last one goes out; without it every frame is the
// caller's to ask for (tabs_check.py sends those idle keys itself).
#include <cstdlib>
int main() {
  static unsigned char frame[frameBytes];
  char key[16], text[768], message[1024];
  const char *soon = getenv("T3_FOLLOW_SOON");
  bool follow = soon && !strcmp(soon, "1");
  while (fread(key, sizeof key, 1, stdin) &&
         fread(text, sizeof text, 1, stdin)) {
    int result = rn_render(key, text, frame, message, sizeof message);
    for (int i = 0; result >= 0 && follow && rn_frame_soon() && i < 4; i++)
      result = rn_render("", "", frame, message, sizeof message);
    if (result < 0) {
      fprintf(stderr, "%s\n", message);
      return 1;
    }
    fwrite(frame, 1, sizeof frame, stdout);
    fflush(stdout);
  }
}
