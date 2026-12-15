#include "direct.h"
#include "upload.h"
#include "attachment-preview.h"
static void installReader(facebook::jsi::Runtime &rt) {
  namespace js = facebook::jsi;
  auto request = js::Function::createFromHostFunction(
      rt, js::PropNameID::forAscii(rt, "directT3"), 3,
      [](js::Runtime &rt, const js::Value &, const js::Value *args,
         size_t n) -> js::Value {
        if (n != 3 || !args[0].isString() || !args[1].isString() ||
            !args[2].isString())
          return js::Value::undefined();
        auto path = args[0].asString(rt).utf8(rt),
             key = args[1].asString(rt).utf8(rt),
             body = args[2].asString(rt).utf8(rt);
        reader::Socket socket;
        return js::String::createFromUtf8(
            rt, path == "ws" ? socket.dispatch(key, body)
                             : socket.http(path, key, body));
      });
  rt.global().setProperty(rt, "directT3", std::move(request));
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
