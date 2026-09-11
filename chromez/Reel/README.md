# Reel

Reel is a Chrome/Chromium extension that sends video, gallery, direct-file,
Spotify, and subtitle download commands to a local native host. The native host
opens Terminal and runs the selected CLI tool.

## What Runs

- `reel/`: browser extension source.
- `host/`: native messaging host and download command dispatcher.
- `install.sh`: registers the native host JSON for Chrome, Chromium, and Helium.
- `update_id.sh`: updates allowed Chrome extension IDs in the native host config.

`host/com.best.ytdlp.json` is the source template. The installer writes an
absolute host path into each browser's installed copy.

There is no Xcode/macOS app build step in this workflow.

## Requirements

- macOS with Chrome, Chromium, or Helium.
- Python 3.
- One or more CLI tools, depending on the downloader you use:
  - `yt-dlp`
  - `gallery-dl`
  - `aria2c`
  - `spotdl`
  - `subliminal`
  - `mpv` for play-in-MPV.

## Install

```bash
./install.sh
```

Load `reel/` as an unpacked extension in `chrome://extensions`.

If Chrome assigns a new extension ID, run:

```bash
./update_id.sh <EXTENSION_ID>
```

Then reload the extension.

## Code Quality & Validation

Run static logic checks across Python, JavaScript, JSON, and Shell scripts:

```bash
./scripts/lint.sh
```

Auto-format source code (Python, JS, HTML, CSS, JSON, Markdown, Shell):

```bash
./scripts/format.sh
```

Run repeatable repository validation (lint + unit tests):

```bash
./scripts/validate.sh
```

## Structure

- `reel/background/`: native messaging bridge and media candidate cache.
- `reel/content/`: page overlay buttons, media extraction, download modal.
- `reel/popup/`: extension popup state, CLI status, form controls, downloads.
- `host/yt_dlp_host.py`: small native host entrypoint.
- `host/download_dispatcher.py`: downloader-specific Terminal command builders.
- `host/video_info.py`: yt-dlp metadata and format discovery.
- `host/runtime.py`: native messaging IO, paths, and binary configuration.
- `scripts/lint.sh`: AST & logic linter for Python, JS, JSON, and Shell.
- `scripts/format.sh`: code formatter powered by Prettier and Python formatter.
- `scripts/validate.sh`: repeatable repository validation entrypoint.
- `tests/`: native-host unit tests and the browser overlay smoke fixture.
