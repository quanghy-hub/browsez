# @browsez/shared — Unified Core Architecture (Chrome & Firefox on macOS)

Single source of truth for modules shared across the 11 extension packages in `chromez/`, `firefoxz/` and `mobile/`.

## Directory Roles

- `sync-core/`: Cloudflare sync client (`client.js`: fetch and push remote state, endpoint and header helpers). E2EE (AES-GCM-256, PBKDF2) is in `session-core/background.crypto.js`. The last-write-wins merge is in each homepage's `src/newtab`.
- `platform-mac/`: macOS keys (⌘/⌥), trackpad inertia filter, Apple HIG CSS tokens.
- `browser-compat/`: Universal cross-browser API wrapper (`browser || chrome`).
- `firefox-dev/`: Profile detection, native host registration, hot .xpi installer.
- `test-kit/`: Universal mocks (storage, fetch, tabs, runtime).
- `popup-kit/`: Apple HIG popup styling, macOS switches, status badges, tab/host utilities.
- `scripts/`: `build-platform.mjs` (build one target), `build-all.mjs`, `test-apps.mjs` and `test-all.mjs` (tests), `check-manifests.mjs`, `install-firefox.mjs`, and the `pack-*.mjs` packagers.

## How apps get shared code

- Each app is a real-file copy in `shared/apps/<app>/` (no symlinks). Shared kits are copied in at the time of the move; edit the app copy.
- Platform differences are in `platforms/<platform>/<app>/platform.json` and `files/`. `build-platform.mjs` applies them.
- Tests: `shared/scripts/test-apps.mjs` builds each target and runs its suite inside `dist/<p>/<app>`.

## Essential Commands

- Run all test suites: `npm test`
- Run shared core tests: `npm test`
