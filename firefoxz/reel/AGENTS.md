# Reel Extension

Video downloader (YouTube, TikTok, Facebook) via macOS Native Messaging and `yt-dlp`.

## Entry Points
- Extension Popup: `popup/popup.html`, `popup/index.js`
- Background Script: `background/service-worker.js`
- Native Host: `host/yt_dlp_host.py` (App ID: `com.best.ytdlp`)
- Manifest: `manifest.json` (MV3, ID: `reel@quanghy.hub`)

## Key Directories
- `popup/`: UI controls, download controller, status display.
- `background/`: Service worker routing requests to native messaging host.
- `host/`: Python native messaging host scripts and `yt-dlp` dispatchers.
- `tests/`: Python unit tests (`test_*.py`).
- `scripts/`: Linting, formatting, and validation shell scripts.

## Essential Commands
- `npm run build`: Setup dev environment via `scripts/install-dev.mjs`.
- `npm run install:host`: Register native messaging host manifest (`./install.sh`).
- `npm test`: Run Python tests (`python3 -m unittest discover -s tests`).
- `npm run lint`: Run `./scripts/lint.sh`.
- `npm run build:firefox`: Package XPI with `web-ext`.
