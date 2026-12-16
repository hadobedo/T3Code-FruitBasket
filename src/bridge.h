#include "direct.h"
#include "async.h"
#include "upload.h"
#include "attachment-preview.h"
static void installReader(facebook::jsi::Runtime &rt) {
  namespace js = facebook::jsi;
  auto request = js::Function::createFromHostFunction(
      rt, js::PropNameID::forAscii(rt, "directT3"), 4,
      [](js::Runtime &rt, const js::Value &, const js::Value *args,
         size_t n) -> js::Value {
        // The optional fourth argument is the session's scheme: "DPoP" signs
        // the request with this device's key, anything else is Bearer.
        if (n < 3 || n > 4 || !args[0].isString() || !args[1].isString() ||
            !args[2].isString() || (n == 4 && !args[3].isString()))
          return js::Value::undefined();
        auto path = args[0].asString(rt).utf8(rt),
             key = args[1].asString(rt).utf8(rt),
             body = args[2].asString(rt).utf8(rt),
             scheme = n == 4 ? args[3].asString(rt).utf8(rt) : std::string();
        reader::Socket socket;
        return js::String::createFromUtf8(
            rt, path == "ws" ? socket.dispatch(key, body, scheme)
                             : socket.http(path, key, body, scheme));
      });
  rt.global().setProperty(rt, "directT3", std::move(request));
  // A pending Pulls read must never delay a Chats refresh or consume its reply.
  rt.global().setProperty(rt, "t3Chats", js::Function::createFromHostFunction(
      rt, js::PropNameID::forAscii(rt, "t3Chats"), 2,
      [](js::Runtime &rt, const js::Value &, const js::Value *args, size_t n) -> js::Value {
        using namespace reader::async;
        if (!n) { drop(chats); return js::Value::undefined(); }
        if (n != 2 || !args[0].isString() || !args[1].isString()) return js::Value::null();
        auto result = poll(chats);
        if (!chats.job)
          start(std::string(chatsPath), args[0].asString(rt).utf8(rt), "",
                args[1].asString(rt).utf8(rt), chats);
        if (result) return js::String::createFromUtf8(rt, *result);
        return js::Value::null();
      }));
  // async.h: the ticket POST and the Pulls list read, off the renderer.
  // t3AsyncStart takes directT3's arguments: true once started, false when
  // the request may not go this way or a job is already in the slot.
  // t3AsyncPoll: null until done, then directT3's raw string, once.
  // t3AsyncDrop: forgets the job, pending or done, and stops it.
  auto asyncStart = js::Function::createFromHostFunction(
      rt, js::PropNameID::forAscii(rt, "t3AsyncStart"), 4,
      [](js::Runtime &rt, const js::Value &, const js::Value *args,
         size_t n) -> js::Value {
        if (n != 4 ||
            !std::all_of(args, args + n, [](auto &a) { return a.isString(); }))
          return false;
        auto arg = [&](size_t i) { return args[i].asString(rt).utf8(rt); };
        return reader::async::start(arg(0), arg(1), arg(2), arg(3));
      });
  rt.global().setProperty(rt, "t3AsyncStart", std::move(asyncStart));
  auto asyncPoll = js::Function::createFromHostFunction(
      rt, js::PropNameID::forAscii(rt, "t3AsyncPoll"), 0,
      [](js::Runtime &rt, const js::Value &, const js::Value *,
         size_t) -> js::Value {
        auto result = reader::async::poll();
        if (!result)
          return js::Value::null();
        return js::String::createFromUtf8(rt, *result);
      });
  rt.global().setProperty(rt, "t3AsyncPoll", std::move(asyncPoll));
  auto asyncDrop = js::Function::createFromHostFunction(
      rt, js::PropNameID::forAscii(rt, "t3AsyncDrop"), 0,
      [](js::Runtime &, const js::Value &, const js::Value *,
         size_t) -> js::Value {
        reader::async::drop();
        return js::Value::undefined();
      });
  rt.global().setProperty(rt, "t3AsyncDrop", std::move(asyncDrop));
#ifdef RN_THUMBNAILS
  auto document = js::Function::createFromHostFunction(
      rt, js::PropNameID::forAscii(rt, "t3Document"), 2,
      [](js::Runtime &rt, const js::Value &, const js::Value *args,
         size_t n) -> js::Value {
        if (n != 2 || !args[0].isString() || !args[1].isBool())
          return js::Value::undefined();
        reader::Socket socket;
        auto bytes = socket.asset(args[0].asString(rt).utf8(rt));
        if (args[1].getBool())
          return js::String::createFromUtf8(rt, preview::pdf(bytes));
        preview::Movie movie;
        movie.boxes(bytes);
        js::Object result(rt);
        result.setProperty(rt, "info", js::String::createFromUtf8(rt, movie.info()));
        if (!movie.cover.empty() && thumbnails[7].load(std::string(movie.cover)))
          result.setProperty(rt, "cover", true);
        return result;
      });
  rt.global().setProperty(rt, "t3Document", std::move(document));
  auto textAsset = js::Function::createFromHostFunction(
      rt, js::PropNameID::forAscii(rt, "t3TextAsset"), 1,
      [](js::Runtime &rt, const js::Value &, const js::Value *args,
         size_t n) -> js::Value {
        if (n != 1 || !args[0].isString())
          return js::Value::undefined();
        reader::Socket socket;
        auto body = socket.asset(args[0].asString(rt).utf8(rt), true);
        if (body.empty() || body.find(char(0)) != std::string::npos)
          return js::Value::undefined();
        return js::String::createFromUtf8(rt, body);
      });
  rt.global().setProperty(rt, "t3TextAsset", std::move(textAsset));
  auto thumbnail = js::Function::createFromHostFunction(
      rt, js::PropNameID::forAscii(rt, "t3Thumbnail"), 2,
      [](js::Runtime &rt, const js::Value &, const js::Value *args,
         size_t n) -> js::Value {
        if (n != 2 || !args[0].isString() || !args[1].isNumber())
          return js::Value::undefined();
        double slot = args[1].asNumber();
        if (!(slot >= 0 && slot < std::size(thumbnails)))
          return js::Value::undefined();
        auto &image = thumbnails[size_t(slot)];
        reader::Socket socket;
        if (!image.load(socket.asset(args[0].asString(rt).utf8(rt))))
          return js::Value::undefined();
        return js::Value(double(image.width) / image.height);
      });
  rt.global().setProperty(rt, "t3Thumbnail", std::move(thumbnail));
#endif
  reader::installUploads(rt);
  auto id = js::Function::createFromHostFunction(
      rt, js::PropNameID::forAscii(rt, "newT3RequestId"), 0,
      [](js::Runtime &rt, const js::Value &, const js::Value *, size_t) {
        return js::String::createFromUtf8(rt, reader::randomHex<16>());
      });
  rt.global().setProperty(rt, "newT3RequestId", std::move(id));
}
