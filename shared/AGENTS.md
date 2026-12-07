# @browsez/shared — Unified Core Architecture (Chrome & Firefox on macOS)

Single source of truth for modules shared across the 11 extension packages in `chromez/`, `firefoxz/` and `mobile/`.

## Directory Roles

- `sync-core/`: Cloudflare sync client (`client.js`: fetch and push remote state, endpoint and header helpers). E2EE (AES-GCM-256, PBKDF2) is in `sync-core/crypto.global.js`. The last-write-wins merge is in each homepage's `src/newtab`.
- `platform-mac/`: macOS keys (⌘/⌥), trackpad inertia filter. Its `tokens.css` was deleted (no consumer); `shared/ui-kit/tokens.css` is the only token source.
- `browser-compat/`: Universal cross-browser API wrapper (`browser || chrome`).
- `offscreen-runtime/`: Offscreen document lifecycle (`index.js` ESM plus `index.global.js` for `importScripts()`).
- `media-detector/`: Media classification and scoring (element → candidate list), used by reel.
- `firefox-dev/`: Profile detection, native host registration, hot .xpi installer.
- `test-kit/`: Universal mocks (storage, fetch, tabs, runtime).
- `foundation-kit/`, `popup-kit/`, `storage-kit/`, `test-kit/`, `toast-kit/`, `url-kit/`: the only copies of the shared kits. `build-platform.mjs` copies the ones each app uses into `dist/` (see below).
- `popup-kit/`: Apple HIG popup styling, macOS switches, status badges, tab/host utilities.
- `scripts/`: `build-platform.mjs` (build one target), `build-all.mjs`, `test-apps.mjs` and `test-all.mjs` (tests), `check-manifests.mjs`, `install-firefox.mjs`, and the `pack-*.mjs` packagers.

## How apps get shared code

- Each app is a real-file copy in `shared/apps/<app>/` (no symlinks).
- Kits (`foundation-kit`, `popup-kit`, `storage-kit`, `test-kit`, `toast-kit`, `ui-kit`, `url-kit`) exist only in `shared/<kit>/`. Apps never hold copies: `shared/scripts/kit-copy.mjs` copies the kits an app uses into `dist/<p>/<app>/` at the path that app expects (`KIT_TARGETS` in `shared/scripts/platform-apps.mjs`: gesture `shared/<kit>/`, homepage/session/pacs `src/shared/<kit>/`, reel `popup/<kit>/` and `shared/toast-kit/`; `ui-kit` is `shared/ui-kit` for gesture, `src/shared/ui-kit` for homepage/session/pacs and `popup/ui-kit` for reel). Edit `shared/<kit>/`; `shared/tests/kit-vendor.test.mjs` fails if a `*-kit` directory reappears under `shared/apps/`.
- `ui-kit/`: the CSS-only UI foundation (`tokens.css` → `base.css` → primitives `button/field/surface/dialog/feedback`). Native HTML elements first, no JS, no build step. No app consumes it yet; `shared/ui-kit/README.md` holds the layer map, the native-first rule and the mapping from today's class names. Guarded by `shared/tests/ui-kit.test.mjs`.
- Non-kit shared dirs (`browser-compat`, `media-detector`, `offscreen-runtime`, `platform-mac`, `sync-core`) obey the same rule via `SHARED_DIR_NAMES`/`SHARED_DIR_TARGETS`: they exist only in `shared/<dir>/`, keep the exact target paths their vendored copies had (gesture `shared/offscreen-runtime` + `shared/sync-core`, session `src/shared/offscreen-runtime` + `src/shared/sync-core`, pacs `src/shared/{browser-compat,offscreen-runtime,sync-core}`, homepage `src/shared/sync-core`, reel `popup/media-detector`), and `kit-vendor.test.mjs` fails if any of those directory names reappears under `shared/apps/`.
- Platform differences are in `platforms/<platform>/<app>/platform.json` and `files/`. `build-platform.mjs` applies them.
- Tests: `shared/scripts/test-apps.mjs` builds each target and runs its suite inside `dist/<p>/<app>`.

## Essential Commands

- Run all test suites: `npm test`
- Run shared core tests: `npm test`
