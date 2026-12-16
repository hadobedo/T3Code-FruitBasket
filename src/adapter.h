#pragma once
#include "bridge.h"
#include "signin.h"
#include "recover_diag.h"

// Browsing history suspends live follow until Right returns to the latest turn.
struct Adapter {
  bool follow = false;
  void install(jsi::Runtime &rt) {
    installReader(rt);
    rt.global().setProperty(rt, "t3Origin", jsi::String::createFromUtf8(rt, reader::origin));
    // Store build: the address is typed in on the phone (reader.jsx's
    // ServerSetup). Without a usable server.txt t3ServerSetup says why
    // ("missing" or "invalid") and nothing connects until t3SetServer
    // takes an address. The typed text is not kept or logged here.
    if (reader::portable) {
      rt.global().setProperty(rt, "t3Portable", true);
      if (!reader::configured)
        rt.global().setProperty(rt, "t3ServerSetup",
                                jsi::String::createFromUtf8(rt, reader::startSetting.problem));
      rt.global().setProperty(
          rt, "t3SetServer",
          jsi::Function::createFromHostFunction(
              rt, jsi::PropNameID::forAscii(rt, "t3SetServer"), 1,
              [](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *args,
                 size_t n) -> jsi::Value {
                auto result = reader::setServer(
                    n && args[0].isString() ? args[0].asString(rt).utf8(rt) : std::string());
                if (result == "ok")
                  rt.global().setProperty(
                      rt, "t3Origin", jsi::String::createFromUtf8(rt, reader::origin));
                return jsi::String::createFromAscii(rt, result);
              }));
    }
#ifdef RN_RAW_KEYS
    // The SDK's keys.h (runtime.cpp includes it first) hands Cross to the app
    // as Right without padButtons, so the hints can show Cross.
    rt.global().setProperty(rt, "readerCross", true);
#endif
#ifdef RN_PAD_CROSS
    // The SDK takes padCross (Cross alone, as "cross"): the bottom bar moves
    // with Left/Right and opens with Cross (reader.jsx's barCross).
    rt.global().setProperty(rt, "readerBarCross", true);
#endif
#if defined(RN_TEST) || defined(T3_WORKSPACE)
    rt.global().setProperty(rt, "workspaceAccess", true);
#endif
    rt.global().setProperty(
        rt, "localSession",
        jsi::Function::createFromHostFunction(
            rt, jsi::PropNameID::forAscii(rt, "localSession"), 4,
            [](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *args,
               size_t n) -> jsi::Value {
              auto arg = [&](size_t i) {
                return i < n && args[i].isString()
                           ? args[i].asString(rt).utf8(rt)
                           : std::string();
              };
              return jsi::String::createFromUtf8(
                  rt, signin::local(arg(0), arg(1), arg(2), arg(3)));
            }));
#ifdef T3_RESTORE_DIAG
    // Opt-in (restore_diag.h): direct.js names the step a saved sign-in
    // stopped at; only fixed labels reach the log.
    rt.global().setProperty(
        rt, "t3RestoreNote",
        jsi::Function::createFromHostFunction(
            rt, jsi::PropNameID::forAscii(rt, "t3RestoreNote"), 1,
            [](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *args,
               size_t n) -> jsi::Value {
              restorediag::js(n && args[0].isString()
                                  ? args[0].asString(rt).utf8(rt)
                                  : std::string());
              return jsi::Value::undefined();
            }));
#endif
    // recover.jsx names what broke when it shows "This screen stopped
    // working": fixed names only, checked again by recover_diag.h.
    rt.global().setProperty(
        rt, "t3RecoverNote",
        jsi::Function::createFromHostFunction(
            rt, jsi::PropNameID::forAscii(rt, "t3RecoverNote"), 4,
            [](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *args,
               size_t n) -> jsi::Value {
              auto arg = [&](size_t i) {
                return i < n && args[i].isString()
                           ? args[i].asString(rt).utf8(rt)
                           : std::string();
              };
              recoverdiag::note(arg(0), arg(1), arg(2),
                                n > 3 && args[3].isNumber() ? args[3].getNumber()
                                                            : 0);
              return jsi::Value::undefined();
            }));
    rt.global().setProperty(
        rt, "t3Key",
        jsi::Function::createFromHostFunction(
            rt, jsi::PropNameID::forAscii(rt, "t3Key"), 1,
            [](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *args,
               size_t n) -> jsi::Value {
              return jsi::String::createFromUtf8(
                  rt, signin::key(n && args[0].isString()
                                      ? args[0].asString(rt).utf8(rt)
                                      : std::string()));
            }));
  }
  // Flags that may not be there yet (or in a build without ahead.js).
  static bool set(jsi::Runtime &rt, const char *name) {
    auto value = rt.global().getProperty(rt, name);
    return value.isBool() && value.getBool();
  }
  // ahead.js's readerPump: true once a background read has landed. It never
  // throws (ahead.js catches) and never waits: async.h does the network.
  static bool pump(jsi::Runtime &rt) {
    auto fn = rt.global().getProperty(rt, "readerPump");
    if (!fn.isObject() || !fn.getObject(rt).isFunction(rt))
      return false;
    auto landed = fn.getObject(rt).getFunction(rt).call(rt);
    return landed.isBool() && landed.getBool();
  }
  const char *action(jsi::Runtime &rt, std::string_view key, int &offset) {
    auto flag = [&](const char *name) {
      return rt.global().getProperty(rt, name).getBool();
    };
    bool chat = flag("readerScroll");
    // A tab showing Loading reads its list in the next frame (reader.jsx's
    // frameSoon brings it at once): an idle frame carries "load".
    if (key.empty()) {
      if (flag("readerLoad"))
        return "load";
      // ahead.js: a Pulls list read in the background. readerPump moves it
      // on without a frame; once it has landed a frame with "async" shows it.
      bool ahead = set(rt, "readerAhead");
      if (ahead && pump(rt))
        return "async";
      if (set(rt, "readerChats")) return "chatsPoll";
      if (follow && flag("readerLive"))
        return "poll";
      // Pulls' Loading waiting for that read (frameSoon): no JS frame and no
      // layout, only the runtime's repaint of the same tree for "", which
      // keeps frameSoon, so the next tick (about 0.1 s) asks again. Otherwise
      // the idle wait (3 s with RN_PAGING) paces it.
      return ahead && set(rt, "frameSoon") ? "" : nullptr;
    }
    bool up = key == "up" || key == "pageUp" || key == "fastUp";
    bool down = key == "down" || key == "pageDown" || key == "fastDown";
    if (up || down) {
      if (chat && up) {
        follow = false;
        if (!offset && flag("readerOlder"))
          return "up";
      }
      if (chat || flag("readerDetail")) {
        // L1/R1 page by the body height less a fixed overlap. The header,
        // captions and composer keep their height, so RN_ASPECT's shorter
        // page (HEIGHT 455, runtime.cpp) comes off the body alone.
        int step = key.starts_with("page")   ? 324 - (512 - HEIGHT)
                   : key.starts_with("fast") ? 108
                                             : 36;
        offset += up ? -step : step;
        return "";
      }
      if (key.starts_with("fast"))
        return up ? "up" : "down";
    }
    // Cross reaches here as "right" unless the app set padButtons or
    // padCross (the SDK's keys.h; reader.jsx sets padCross only in the bottom
    // bar); either way it returns to the latest turn like Right.
    bool activate = key == "right" || key == "cross";
    return chat && !follow && activate ? "latest" : key.data();
  }
  int position(jsi::Runtime &rt) {
    follow = rt.global().getProperty(rt, "readerLive").getBool();
    return rt.global().getProperty(rt, "readerScroll").getBool() ? 10000000 : 0;
  }
};
