// envConverter: paste environment variables in one platform's format, get them in another's.
//
// The conversion engine is plain JavaScript in frontend/ and runs entirely inside the window.
// This Go side only opens the window and offers native Open and Save dialogs. Nothing is sent
// over the network and nothing is stored unless you save a file.
package main

import (
	"context"
	"embed"
	"errors"
	"fmt"
	"io"
	"log"
	"os"
	"path/filepath"
	goruntime "runtime"
	"unicode/utf8"

	"github.com/wailsapp/wails/v2"
	"github.com/wailsapp/wails/v2/pkg/menu"
	"github.com/wailsapp/wails/v2/pkg/menu/keys"
	"github.com/wailsapp/wails/v2/pkg/options"
	"github.com/wailsapp/wails/v2/pkg/options/assetserver"
	"github.com/wailsapp/wails/v2/pkg/options/mac"
	"github.com/wailsapp/wails/v2/pkg/options/windows"
	"github.com/wailsapp/wails/v2/pkg/runtime"
)

// Version is set at build time with -ldflags "-X main.Version=…".
var Version = "dev"

//go:embed all:frontend
var assets embed.FS

// MaxFile is the largest file Open will read. Env configs are small; this stops a wrong pick
// (a video, a disk image) from freezing the window.
const MaxFile = 5 << 20

// App is bound to the frontend as window.go.main.App.
type App struct{ ctx context.Context }

// File is what Open returns.
type File struct {
	Name string `json:"name"`
	Text string `json:"text"`
}

func (a *App) startup(ctx context.Context) { a.ctx = ctx }

// Version reports the app version to the About text.
func (a *App) Version() string { return Version }

// Open shows the native Open dialog and returns the chosen file's text ("" name if cancelled).
func (a *App) Open() (File, error) {
	path, err := runtime.OpenFileDialog(a.ctx, runtime.OpenDialogOptions{
		Title:                "Open environment file",
		ShowHiddenFiles:      true, // .env files are hidden
		CanCreateDirectories: false,
	})
	if err != nil || path == "" {
		return File{}, err
	}
	return readText(path)
}

// ReadPath reads a file dropped onto the window.
func (a *App) ReadPath(path string) (File, error) { return readText(path) }

// Save shows the native Save dialog and writes text there (returns "" if cancelled).
// The file is created readable only by you, since env files usually hold secrets.
func (a *App) Save(suggested, text string) (string, error) {
	path, err := runtime.SaveFileDialog(a.ctx, runtime.SaveDialogOptions{
		Title:                "Save converted variables",
		DefaultFilename:      filepath.Base(suggested),
		ShowHiddenFiles:      true,
		CanCreateDirectories: true,
	})
	if err != nil || path == "" {
		return "", err
	}
	if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
		return "", err
	}
	return path, nil
}

func readText(path string) (File, error) {
	f, err := os.Open(path)
	if err != nil {
		return File{}, err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return File{}, err
	}
	if st.IsDir() {
		return File{}, errors.New("that's a folder; pick a file")
	}
	data, err := io.ReadAll(io.LimitReader(f, MaxFile+1))
	if err != nil {
		return File{}, err
	}
	if len(data) > MaxFile {
		return File{}, fmt.Errorf("that file is over %d MB; env files are much smaller", MaxFile>>20)
	}
	if !utf8.Valid(data) {
		return File{}, errors.New("that file isn't text")
	}
	return File{Name: filepath.Base(path), Text: string(data)}, nil
}

func main() {
	app := &App{}

	emit := func(action string) menu.Callback {
		return func(*menu.CallbackData) { runtime.EventsEmit(app.ctx, "menu", action) }
	}
	file := menu.SubMenu("File", menu.NewMenuFromItems(
		menu.Text("Open…", keys.CmdOrCtrl("o"), emit("open")),
		menu.Text("Save Output…", keys.CmdOrCtrl("s"), emit("save")),
		menu.Separator(),
		menu.Text("Copy Output", keys.Combo("c", keys.CmdOrCtrlKey, keys.ShiftKey), emit("copy")),
		menu.Text("Swap Input and Output", keys.CmdOrCtrl("e"), emit("swap")),
		menu.Text("Clear", keys.CmdOrCtrl("k"), emit("clear")),
	))
	var appMenu *menu.Menu
	if goruntime.GOOS == "darwin" {
		appMenu = menu.NewMenuFromItems(menu.AppMenu(), file, menu.EditMenu(), menu.WindowMenu())
	} else {
		appMenu = menu.NewMenuFromItems(file)
	}

	err := wails.Run(&options.App{
		Title:            "envConverter",
		Width:            1180,
		Height:           760,
		MinWidth:         720,
		MinHeight:        480,
		Menu:             appMenu,
		AssetServer:      &assetserver.Options{Assets: assets},
		BackgroundColour: &options.RGBA{R: 0x16, G: 0x18, B: 0x1d, A: 1},
		OnStartup:        app.startup,
		Bind:             []interface{}{app},
		DragAndDrop:      &options.DragAndDrop{EnableFileDrop: true, DisableWebViewDrop: true},
		Mac: &mac.Options{
			TitleBar: mac.TitleBarHiddenInset(),
			About:    &mac.AboutInfo{Title: "envConverter", Message: "Convert environment variables between platforms.\nEverything stays on this computer."},
		},
		Windows: &windows.Options{Theme: windows.SystemDefault},
	})
	if err != nil {
		log.Fatal(err)
	}
}
