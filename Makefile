APP_TEST := check-reader
APP := t3reader
ENTRY := reader.jsx
FRUITBASKET ?= $(abspath ../FruitBasket)
override FRUITBASKET := $(realpath $(FRUITBASKET))
export FRUITBASKET
include $(FRUITBASKET)/sdk/react-native/app.mk
export RNPS5

T3_SOURCE ?= $(RNPS5)/src/t3code
export T3_SOURCE
$(LAYOUT_OUTPUTS): $(T3_SOURCE)/assets/prod/black-ios-1024.png
SYMBOLS := $(T3_SOURCE)/apps/mobile/src/components/ui/AppSymbol.android.tsx
$(B)/icons.h $(B)/icons.json &: $(RN)/icons.py $(SYMBOLS)
	mkdir -p $(B)
	python3 $< $(SYMBOLS) $(RNPS5)/mobile-deps/node_modules/@tabler/icons $(B)/icons.h
$(B)/app.js: $(B)/icons.json
RN_BUNDLE_ARGS = "$(abspath mobile/profile.cjs)" "$(abspath $(T3_SOURCE))" "$(abspath $(B)/icons.json)"
RN_FLAGS += -I. -DRN_ADAPTER='"adapter.h"' -DRN_ICONS -DT3_DIRECT
$(B)/runtime.o $(B)/rn-test: adapter.h bridge.h direct.h upload.h random.h $(B)/icons.h
$(B)/rn-test: RN_FLAGS += -DRN_TEST_DRIVER='"driver.h"'
$(B)/rn-test: driver.h
CFLAGS += -DRN_PAGING
.PHONY: check-reader
check-reader: $(B)/rn-test
	node --test models.test.mjs
	python3 -B check.py
$(B)/runtime.o $(B)/rn-test: vault.h
$(B)/vault-test: vault_test.cpp vault.h
	mkdir -p $(B)
	c++ -std=c++20 -I$(RN) $< $(call RN_TLS,host) -o $@
check-reader: check-vault
.PHONY: check-vault
check-vault: $(B)/vault-test
	$(B)/vault-test
# Extra permissions are opt-in on hardware. Desktop tests use loopback fixtures.
T3_HOST ?= 192.168.1.111
T3_PORT ?= 3773
WORKSPACE ?= 0
export T3_HOST T3_PORT WORKSPACE
$(B)/origin.h: FORCE config.py
	mkdir -p $(B)
	python3 config.py
$(B)/runtime.o: $(B)/origin.h

$(B)/runtime.o $(B)/rn-test: attachment-preview.h
$(B)/preview-test: preview_test.cpp attachment-preview.h
	mkdir -p $(B)
	c++ -std=c++20 -isystem $(HERMES)/benchmarks/lib/libgui/stb $< -o $@
check-reader: check-preview
.PHONY: check-preview
check-preview: $(B)/preview-test
	$(B)/preview-test
