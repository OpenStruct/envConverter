# envConverter: Wails v2 app for macOS and Windows, built with plain `go build`.
#
# The Wails CLI isn't needed (our frontend is static files, so there's nothing to bundle) and
# doesn't install on Go 1.26+. Build tags `desktop,production` are what `wails build` would pass.
#
#   make test          engine tests (Node) + go vet
#   make mac           build/bin/envConverter.app (universal, ad-hoc signed)
#   make run           build the Mac app and open it
#   make windows       build/bin/envConverter.exe (cross-compiled; no cgo needed on Windows)
#   make dmg           build/bin/envConverter.dmg
#   make web           docs/app/ (the browser version on GitHub Pages)

VERSION := $(shell cat VERSION)
OUT     := build/bin
APP     := $(OUT)/envConverter.app
TAGS    := desktop,production
LDFLAGS := -s -w -X main.Version=$(VERSION)
# Wails references UTType without linking its framework.
MAC_CGO := -framework UniformTypeIdentifiers
GOWINRES := github.com/tc-hib/go-winres@v0.3.3

.PHONY: test mac run windows dmg web clean

test:
	node engine/env-formats.test.mjs
	go vet -tags $(TAGS) ./...

$(OUT)/envConverter-%:
	mkdir -p $(OUT)
	CGO_ENABLED=1 GOOS=darwin GOARCH=$* CGO_LDFLAGS="$(MAC_CGO)" MACOSX_DEPLOYMENT_TARGET=11.0 \
		go build -tags $(TAGS) -trimpath -ldflags "$(LDFLAGS)" -o $@ .

mac: $(OUT)/envConverter-arm64 $(OUT)/envConverter-amd64
	rm -rf "$(APP)"
	mkdir -p "$(APP)/Contents/MacOS" "$(APP)/Contents/Resources"
	lipo -create -output "$(APP)/Contents/MacOS/envConverter" $^
	sed 's/__VERSION__/$(VERSION)/g' build/darwin/Info.plist > "$(APP)/Contents/Info.plist"
	cp build/darwin/icon.icns "$(APP)/Contents/Resources/icon.icns"
	codesign --force --options runtime --timestamp=none --sign - "$(APP)"
	rm -f $^
	@echo "built $(APP)"

run: mac
	open "$(APP)"

windows:
	mkdir -p $(OUT)
	sed 's/__VERSION__/$(VERSION)/g' build/windows/winres.json > build/windows/winres.gen.json
	cd build/windows && go run $(GOWINRES) make --in winres.gen.json --out ../../rsrc --arch amd64,arm64
	rm -f build/windows/winres.gen.json
	GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build -tags $(TAGS) -trimpath \
		-ldflags "$(LDFLAGS) -H windowsgui" -o $(OUT)/envConverter.exe .
	GOOS=windows GOARCH=arm64 CGO_ENABLED=0 go build -tags $(TAGS) -trimpath \
		-ldflags "$(LDFLAGS) -H windowsgui" -o $(OUT)/envConverter-arm64.exe .
	rm -f rsrc_windows_*.syso
	@echo "built $(OUT)/envConverter.exe and envConverter-arm64.exe"

dmg: mac
	rm -rf $(OUT)/dmg $(OUT)/envConverter.dmg
	mkdir -p $(OUT)/dmg
	cp -R "$(APP)" $(OUT)/dmg/
	ln -s /Applications $(OUT)/dmg/Applications
	hdiutil create -volname envConverter -srcfolder $(OUT)/dmg -ov -format UDZO $(OUT)/envConverter.dmg
	rm -rf $(OUT)/dmg

web:
	rm -rf docs/app && mkdir -p docs/app
	cp frontend/index.html frontend/app.css frontend/app.js frontend/env-formats.js frontend/icon.png docs/app/

clean:
	rm -rf build/bin rsrc_windows_*.syso
