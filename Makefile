APP_TEST := check-reader
APP := t3reader
ENTRY := src/reader.jsx
# Opt-in, off by default: RN_ASPECT=1 lays the app out on 256 x 455, the phone
# screen's own 9:16, for the normal and the owned builds (the SDK's app.mk).
# RN_ASPECT=0 or empty is the default 256 x 512.
ifeq ($(strip $(RN_ASPECT)),0)
override RN_ASPECT :=
endif
FRUITBASKET ?= $(abspath ../FruitBasket)
override FRUITBASKET := $(realpath $(FRUITBASKET))
export FRUITBASKET
include $(FRUITBASKET)/sdk/react-native/app.mk
export RNPS5

T3_SOURCE ?= $(RNPS5)/src/t3code
export T3_SOURCE
$(LAYOUT_OUTPUTS): $(T3_SOURCE)/assets/prod/black-ios-1024.png
SYMBOLS := $(T3_SOURCE)/apps/mobile/src/components/ui/AppSymbol.android.tsx
$(B)/icons.h $(B)/icons.json &: $(RN)/icons.py $(SYMBOLS) src/provider_icons.py upstream.rev $(T3_SOURCE)/apps/mobile/src/components/ProviderIcon.tsx $(T3_SOURCE)/packages/client-runtime/src/providerClients.ts
	mkdir -p $(B)
	python3 $< $(SYMBOLS) $(RNPS5)/mobile-deps/node_modules/@tabler/icons $(B)/icons.h
	python3 src/provider_icons.py $(T3_SOURCE) $(B)/icons.h
$(B)/app.js: $(B)/icons.json
RN_BUNDLE_ARGS = "$(abspath src/mobile/profile.cjs)" "$(abspath $(T3_SOURCE))" "$(abspath $(B)/icons.json)"
RN_FLAGS += -Isrc -DRN_ADAPTER='"adapter.h"' -DRN_ICONS -DT3_DIRECT
$(B)/runtime.o $(B)/rn-test: src/adapter.h src/recover_diag.h src/bridge.h src/direct.h src/upload.h src/random.h $(B)/icons.h
$(B)/rn-test: RN_FLAGS += -DRN_TEST_DRIVER='"driver.h"'
$(B)/rn-test: src/driver.h
CFLAGS += -DRN_PAGING
.PHONY: check-reader
# check.py and session_check.py run this build folder's renderer (any B), each
# in a scratch folder of its own with the fixture on a free port.
export T3_RN_TEST = $(abspath $(B)/rn-test)
check-reader: $(B)/rn-test
	node --test tests/models.test.mjs tests/session.test.mjs
	python3 -B tests/check.py
	python3 -B tests/session_check.py
	python3 -B tests/circle_check.py
	python3 -B tests/recover_check.py
$(B)/runtime.o $(B)/rn-test: src/vault.h
$(B)/vault-test: tests/vault_test.cpp src/vault.h
	mkdir -p $(B)
	c++ -std=c++20 -Isrc -I$(RN) $< $(call RN_TLS,host) -o $@
check-reader: check-vault
.PHONY: check-vault
check-vault: $(B)/vault-test
	$(RN_STATE) $(abspath $(B))/vault-test
# Stay signed in (signin.h): storage checks with fake grants, and an opt-in
# end-to-end run against lan_renewal_fixture.ts (needs bun and the pinned T3
# source in upstream.rev).
$(B)/runtime.o $(B)/rn-test: src/signin.h src/lan_proof.h
$(B)/signin-test: tests/signin_test.cpp
$(B)/signin-fixture-test: tests/signin_fixture_test.cpp
$(B)/forget-test: tests/forget_test.cpp
$(B)/signin-test $(B)/signin-fixture-test $(B)/forget-test: src/signin.h src/vault.h src/direct.h src/lan_proof.h
	mkdir -p $(B)
	c++ -std=c++20 -Isrc -I$(RN) $(filter %.cpp,$^) $(call RN_TLS,host) -o $@
# These tests keep their fake files in ./build/test-*.bin: run them from a
# folder of this build's own, so an out-of-tree B never touches ./build.
RN_STATE = mkdir -p $(B)/state/build && cd $(B)/state &&
check-reader: check-signin
.PHONY: check-signin check-signin-fixture
check-signin: $(B)/signin-test $(B)/forget-test $(B)/signin-owner-test $(B)/signin-owner-diag-test
	$(RN_STATE) $(abspath $(B))/signin-test
	$(RN_STATE) $(abspath $(B))/forget-test
	$(RN_STATE) $(abspath $(B))/signin-owner-test
	$(RN_STATE) $(abspath $(B))/signin-owner-diag-test
# Who may own the keep file, with simulated real/effective ids (both ways
# round), built plain and with the opt-in restore log.
$(B)/signin-owner-test $(B)/signin-owner-diag-test: tests/signin_owner_test.cpp src/signin.h src/restore_diag.h src/vault.h src/direct.h src/lan_proof.h
	mkdir -p $(B)
	c++ -std=c++20 $(if $(findstring diag,$(notdir $@)),-DT3_RESTORE_DIAG) -Isrc -I$(RN) $< $(call RN_TLS,host) -o $@
check-signin-fixture: $(B)/signin-fixture-test
	$(RN_STATE) $(abspath $(B))/signin-fixture-test $(CURDIR)/tests/lan_renewal_fixture.ts
# LAN proofs (lan_proof.h), and the opt-in pairing/renewal run against
# lan_renewal_fixture.ts plus lan_restart_test.py (this build's renderer across
# real restarts, lan_restart_fixture.ts). check-reader runs those two only when
# bun, the T3 checkout at upstream.rev and mobile-deps are all there, else says
# it skipped.
$(B)/lan-proof-test: tests/lan_proof_test.cpp
$(B)/lan-renewal-fixture-test: tests/lan_renewal_fixture_test.cpp
$(B)/lan-proof-test $(B)/lan-renewal-fixture-test: src/lan_proof.h
	mkdir -p $(B)
	c++ -std=c++20 -Isrc -I$(RN) $(filter %.cpp,$^) $(call RN_TLS,host) -o $@
check-reader: check-lan-proof check-lan-renewal-if-ready
.PHONY: check-lan-proof check-lan-renewal check-lan-restart check-lan-renewal-if-ready
check-lan-proof: $(B)/lan-proof-test
	$(B)/lan-proof-test
check-lan-renewal: $(B)/lan-renewal-fixture-test
	$(B)/lan-renewal-fixture-test $(CURDIR)/tests/lan_renewal_fixture.ts
check-lan-restart: $(B)/rn-test
	LAN_RESTART_FRAME_BYTES=$(if $(RN_NATIVE),524288,245760) python3 -B tests/lan_restart_test.py $(abspath $(B)/rn-test)
check-lan-renewal-if-ready:
	@if ! command -v bun >/dev/null; then echo "check-lan-renewal skipped: no bun"; \
	elif [ "$$(git -C "$(T3_SOURCE)" rev-parse HEAD 2>/dev/null)" != "$$(cat upstream.rev)" ]; then \
	  echo "check-lan-renewal skipped: $(T3_SOURCE) is not at upstream.rev"; \
	elif [ ! -d "$(RNPS5)/mobile-deps/node_modules" ]; then echo "check-lan-renewal skipped: no mobile-deps"; \
	else $(MAKE) --no-print-directory check-lan-renewal check-lan-restart; fi
# Extra permissions are opt-in on hardware. Desktop tests use loopback fixtures.
# No T3_HOST (the default, and the store build): no address inside. The app
# reads /data/fruitbasket/apps/t3reader/server.txt ("<LAN IPv4>:<port>") at
# start, and shows the setup steps without connecting if it's missing or bad
# (server_file.h). T3_HOST=<IPv4> T3_PORT=<port> bakes one address in instead.
T3_HOST ?=
T3_PORT ?= 3773
WORKSPACE ?= 0
export T3_HOST T3_PORT WORKSPACE
ifeq ($(abspath $(B)),$(abspath build))
$(B)/origin.h: FORCE src/config.py
	mkdir -p $(B)
	python3 src/config.py
else
# (config.py writes build/origin.h: another build folder runs it in a folder of its own)
$(B)/origin.h: FORCE src/config.py
	mkdir -p $(B)/config/build
	cd $(B)/config && python3 $(CURDIR)/src/config.py
	cmp -s $(B)/config/build/origin.h $@ || cp $(B)/config/build/origin.h $@
endif
$(B)/runtime.o: $(B)/origin.h

# The store build's T3 address (server_file.h): what server.txt accepts; the
# address and pairing code typed with the PS5 keyboard or the controller,
# nothing connecting until an address is set (server_setup_check.py, synthetic
# keyboard results, loopback only). config_check.py: no T3_HOST bakes no
# address, T3_HOST still does.
$(B)/runtime.o $(B)/rn-test: src/server_file.h
$(B)/signin-test $(B)/signin-fixture-test $(B)/forget-test $(B)/signin-owner-test $(B)/signin-owner-diag-test $(B)/restore-diag-test $(B)/direct-wait-test $(B)/direct-async-test: src/server_file.h
$(B)/server-file-test: tests/server_file_test.cpp src/server_file.h
	mkdir -p $(B)
	c++ -std=c++20 -Isrc $< -o $@
check-reader: check-server-file
.PHONY: check-server-file
check-server-file: $(B)/server-file-test $(B)/rn-test
	$(RN_STATE) $(abspath $(B))/server-file-test
	python3 -B tests/config_check.py
	python3 -B tests/server_setup_check.py

$(B)/runtime.o $(B)/rn-test: src/attachment-preview.h
$(B)/preview-test: tests/preview_test.cpp src/attachment-preview.h
	mkdir -p $(B)
	c++ -std=c++20 -Isrc -isystem $(HERMES)/benchmarks/lib/libgui/stb $< -o $@
check-reader: check-preview
.PHONY: check-preview
check-preview: $(B)/preview-test
	$(B)/preview-test

# Experimental, opt-in: static 512 x 1024 snapshots in the owned squares once the
# screen is quiet, sent to phoned through the SDK (RN_SETTLE=1 with
# FB_OWNED_PORTRAIT=1, screen(app, owned=True)). Its own build folder; the
# default build and RN_NATIVE=1 previews are untouched. Shows only on a phoned
# with PH_CAP_OWNED, else the usual 384 x 640 pictures (the app's log says which).
#   make owned        build OWNED_B/t3reader.elf
#   make owned-check  the desktop checks on that folder's renderer
OWNED_B ?= $(or $(TMPDIR),$(HOME)/.cache/tmp)/t3-owned
export T3_OWNED := $(if $(RN_SETTLE),1,)
ifneq ($(RN_SETTLE),)
$(LAYOUT_OUTPUTS): $(B)/rn-mode
endif
.PHONY: owned owned-check
owned:
	$(MAKE) B=$(OWNED_B) RN_SETTLE=1 FB_OWNED_PORTRAIT=1
owned-check:
	$(MAKE) B=$(OWNED_B) RN_SETTLE=1 FB_OWNED_PORTRAIT=1 check-reader

# Chats with every thread status after a remembered or kept sign-in, plus a
# look at this build's bundle: the status code must be upstream's, not a
# placeholder (home_status_check.py, loopback fixture only).
check-reader: check-home-status
.PHONY: check-home-status
check-home-status: $(B)/rn-test
	python3 -B tests/home_status_check.py

# Pulls opens as Pulls when its list fails, is empty or a pull request won't
# open, with Retry and Back, and shows Loading before each slow list read
# (tabs_check.py, loopback fixture only).
check-reader: check-tabs
.PHONY: check-tabs
check-tabs: $(B)/rn-test
	python3 -B tests/tabs_check.py

# A chat with long user messages opens without "This screen stopped working"
# (upstream folds them behind an SVG fade the phone can't draw; the phone keeps
# them whole, feed/collapsible.jsx). Loopback fixture only.
check-reader: check-fold
.PHONY: check-fold
check-fold: $(B)/rn-test
	python3 -B tests/fold_check.py

# Opt-in, off by default: RESTORE_DIAG=1 adds one line per step of restoring a
# saved sign-in at start to the app's log (restore_diag.h): fixed labels and
# errno numbers only. check-restore-diag runs it with fake files either way.
ifeq ($(strip $(RESTORE_DIAG)),1)
RN_FLAGS += -DT3_RESTORE_DIAG
endif
$(B)/restore-diag: FORCE
	@mkdir -p $(B)
	@echo 'restore_diag=$(RESTORE_DIAG)' > $@.new; cmp -s $@.new $@ || mv $@.new $@; rm -f $@.new
$(B)/runtime.o $(B)/rn-test: src/restore_diag.h $(B)/restore-diag
$(B)/restore-diag-test: tests/restore_diag_test.cpp src/restore_diag.h src/signin.h src/vault.h src/direct.h src/lan_proof.h
	mkdir -p $(B)
	c++ -std=c++20 -DT3_RESTORE_DIAG -Isrc -I$(RN) $< $(call RN_TLS,host) -o $@
check-reader: check-restore-diag
.PHONY: check-restore-diag
check-restore-diag: $(B)/restore-diag-test
	$(RN_STATE) $(abspath $(B))/restore-diag-test
	node --test tests/restore_diag.test.mjs

# What t3reader.log says when "This screen stopped working" shows
# (recover_diag.h, recover_note.js): fixed names only, either side.
$(B)/recover-diag-test: tests/recover_diag_test.cpp src/recover_diag.h
	mkdir -p $(B)
	c++ -std=c++20 -Isrc $< -o $@
check-reader: check-recover-diag
.PHONY: check-recover-diag
check-recover-diag: $(B)/recover-diag-test
	$(abspath $(B))/recover-diag-test
	node --test tests/recover.test.mjs

# How long direct.h waits for a WebSocket reply: a slow, large Pulls list is
# still read, everything else keeps 10 s, a reply that never comes says so,
# bounds hold (loopback only).
$(B)/direct-wait-test: tests/direct_wait_test.cpp src/direct.h src/lan_proof.h
	mkdir -p $(B)
	c++ -std=c++20 -Isrc -I$(RN) $< $(call RN_TLS,host) -pthread -o $@
check-reader: check-direct-wait
.PHONY: check-direct-wait
check-direct-wait: $(B)/direct-wait-test
	$(B)/direct-wait-test
	DIRECT_WAIT_BIN=$(abspath $(B))/direct-wait-test node --test tests/direct_wait.test.mjs

# The ticket and Pulls list reads off the renderer (async.h): only those two,
# proofs made before the worker starts, slow/lost/silent/trickling servers,
# drop and late replies, exit with a job in flight (loopback only).
$(B)/runtime.o $(B)/rn-test: src/async.h
$(B)/direct-async-test: tests/direct_async_test.cpp src/async.h src/direct.h src/lan_proof.h
	mkdir -p $(B)
	c++ -std=c++20 -Isrc -I$(RN) $< $(call RN_TLS,host) -pthread -o $@
check-reader: check-direct-async
.PHONY: check-direct-async
check-direct-async: $(B)/direct-async-test
	$(B)/direct-async-test

# Pulls reads in the background (ahead.js): the warm-up after Chats, waits,
# kept and stale lists, Refresh, opening a pull request (and its invalidate),
# one read at a time and what drops a read, against a fake native side.
check-reader: check-ahead
.PHONY: check-ahead
check-ahead:
	node --test tests/ahead.test.mjs tests/pulls_async.test.mjs

# Pulls loads behind Chats (ahead.js, async.h): Chats stays quick, an early
# visit joins the one read, leaving early never switches back, kept lists show
# at once (pulls_preload_check.py). How long Pulls takes cold, kept, after T3's
# cache runs out, on Refresh and after a write (pulls_speed_check.py, short
# delays here). Loopback fixtures only.
check-reader: check-pulls-preload check-pulls-speed
.PHONY: check-pulls-preload check-pulls-speed
check-pulls-preload: $(B)/rn-test
	python3 -B tests/pulls_preload_check.py
check-pulls-speed: $(B)/rn-test
	PULLS_COLD=3 PULLS_SERVER_TTL=6 python3 -B tests/pulls_speed_check.py

# 400 Up/Down presses on Chats and 400 tab switches stay inside the 64 MB JS
# heap (heap_check.py; the SDK's runtime.cpp collects between frames when it
# runs low). Loopback fixture only.
check-reader: check-heap
.PHONY: check-heap
check-heap: $(B)/rn-test
	python3 -B tests/heap_check.py
