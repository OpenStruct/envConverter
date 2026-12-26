# envConverter

Paste environment variables in one platform's format and get them in another's: a `.env` file into Azure App Settings, an ECS task definition into a Kubernetes env block, Heroku config into GitHub Actions, and so on. A small desktop app for **macOS and Windows**, with the same thing [in your browser](https://openstruct.github.io/envConverter/app/).

![envConverter converting Azure App Settings into a Kubernetes env block](docs/screenshot-dark.png)

**Everything stays on your computer.** Conversion runs inside the window: nothing is uploaded, there's no telemetry, and the app never connects to the network. What you paste is never stored; only the output format you last picked is remembered. Saved files are created readable only by you.

## Download

- **macOS 11 or later** (Apple silicon and Intel): [envConverter-mac.dmg](https://github.com/OpenStruct/envConverter/releases/latest/download/envConverter-mac.dmg). Open it and drag envConverter to Applications.
- **Windows 10 or 11**: [x64](https://github.com/OpenStruct/envConverter/releases/latest/download/envConverter-windows-x64.zip) or [ARM64](https://github.com/OpenStruct/envConverter/releases/latest/download/envConverter-windows-arm64.zip). Unzip and run `envConverter.exe`; there's nothing to install.
- **Homebrew**: `brew install --cask openstruct/tap/envconverter`

The builds aren't signed with paid certificates yet. On a Mac, the first time, right-click the app and choose **Open** (or **Open Anyway** in System Settings → Privacy & Security). On Windows, if SmartScreen says "Windows protected your PC", click **More info** → **Run anyway**. Checksums are in each release's `SHA256SUMS.txt`.

## Formats

It detects what you pasted, or you can pick it under **From**.

| Format | Looks like |
|---|---|
| dotenv | `KEY=value` lines, `.env` files |
| Shell | `export KEY="value"` |
| JSON | `{"KEY": "value"}` |
| Azure App Service | Advanced Edit: `[{"name": …, "value": …, "slotSetting": …}]` |
| Azure CLI | `az webapp config appsettings set --settings …` |
| AWS ECS | task definition `environment` array |
| AWS Lambda | `{"Variables": {…}}` |
| Kubernetes | container `env:` list, or a ConfigMap |
| Docker Compose | `environment:` block |
| Google Cloud Run | `gcloud … --set-env-vars` |
| GitHub Actions | `env:` block |
| Terraform | `environment { variables = { … } }` (Lambda-style block) |
| systemd | `Environment=` lines |
| Heroku | `heroku config:set …` |

When the target can't express something (say, Azure's slot settings, or values with newlines on a command line), a note in the status bar says what was dropped or changed.

## Also

- **Variables tab:** untick keys to leave them out (handy before sharing), and peek at values, which are masked by default.
- **Values → empty:** writes a template such as a `.env.example`, with the keys and no secrets.
- **Swap** (⌘E / Ctrl+E) feeds the output back in as input.
- **Open** (⌘O), **Save** (⌘S) and drag-and-drop of files.

## Build

You need Go 1.26 and, for the tests, Node. On a Mac, Xcode's command line tools.

```bash
make test       # engine tests + go vet
make run        # build the universal Mac app and open it
make windows    # cross-compile envConverter.exe (x64) and envConverter-arm64.exe
make dmg        # build/bin/envConverter.dmg
make web        # refresh the browser version in docs/app
```

It's a [Wails](https://wails.io) v2 app built with plain `go build` (the Wails CLI isn't needed: the frontend is static files). The conversion engine, `frontend/env-formats.js`, is dependency-free JavaScript that came from DevNoEngine Studio; `engine/env-formats.test.mjs` covers it.

Tag `vX.Y.Z` (matching `VERSION` and a `CHANGELOG.md` entry) to release: CI builds the Mac DMG and both Windows zips, checks that each one launches (on a real Windows machine for the `.exe`), and publishes them.

## License

MIT
