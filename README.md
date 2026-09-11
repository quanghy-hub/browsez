# Browsez Monorepo

Unified Monorepo for Chrome and Firefox extensions with a shared core library on macOS/Chromium/Gecko.

## Architecture

- **`shared/`**: Single source of truth for shared kits (`foundation-kit`, `popup-kit`, `platform-mac`, `media-detector`, `sync-core`, `toast-kit`, `storage-kit`, `offscreen-runtime`, `url-kit`, `browser-compat`, `test-kit`) and Cloudflare sync worker.
- **`chromez/`**: Chromium extensions (`homepage`, `session`, `gesture`, `Reel`).
- **`firefoxz/`**: Firefox extensions (`homepage`, `session`, `gesture`, `reel`).
- **`mobile/`**: Android Chromium extensions (`homepage`, `session`, `gesture`) optimized for mobile browsers like Quetta, Kiwi, Lemur.

## Symlink Architecture
All shared kits inside `chromez/`, `firefoxz/`, and `mobile/` are relative symlinks pointing directly back to `shared/`. Any change made inside `shared/` is immediately active across all extensions without rebuilding or copying.

## Quick Commands

- **Run all test suites**:
  ```bash
  npm test
  ```
- **Build mobile zip packages for Android**:
  ```bash
  npm run build:mobile
  ```
- **Re-create or verify all symlinks**:
  ```bash
  npm run symlink
  ```
- **Revert symlinks back to copied files** (if needed for standalone publishing):
  ```bash
  npm run symlink:unlink
  ```
