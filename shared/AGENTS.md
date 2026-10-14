# @browsez/shared — Unified Core Architecture (Chrome & Firefox on macOS)

Single source of truth for modules shared across the 11 extension packages in `chromez/`, `firefoxz/` and `mobile/`.

## Directory Roles

- `sync-core/`: Cloudflare sync client (`client.js`: fetch and push remote state, endpoint and header helpers). E2EE (AES-GCM-256, PBKDF2) is in `session-core/background.crypto.js`. The last-write-wins merge is in each homepage's `src/newtab`.
- `platform-mac/`: macOS keys (⌘/⌥), trackpad inertia filter, Apple HIG CSS tokens.
- `browser-compat/`: Universal cross-browser API wrapper (`browser || chrome`).
- `firefox-dev/`: Profile detection, native host registration, hot .xpi installer.
- `test-kit/`: Universal mocks (storage, fetch, tabs, runtime).
- `popup-kit/`: Apple HIG popup styling, macOS switches, status badges, tab/host utilities.
- `scripts/`: `sync.mjs` (refresh and verify listed copies), `symlink.mjs` (kit symlinks), `test-all.mjs` (test runner), `check-manifests.mjs`, `check-duplicates.mjs`, and the `pack-*.mjs` packagers.

## How packages get shared code

- Kits are relative symlinks from each package back to `shared/`. An edit in `shared/` is live in every package at once.
- The copies listed in `scripts/sync-config.json` are regular files, for example `gesture-core/background/imports.js` in `chromez/gesture`, `firefoxz/gesture` and `mobile/gesture`. `npm run sync` rewrites them from `shared/`. Never edit a listed copy directly.
- `npm run sync:verify` is read-only and runs in CI. It fails when a listed copy differs from its source or a target is missing.

## Essential Commands

- Run all test suites (13 suites): `npm run test:all`
- Run shared core tests: `npm test`
- Refresh listed copies from `shared/`: `npm run sync`
- Verify listed copies (read-only): `npm run sync:verify`
- Create the kit symlinks: `npm run symlink`. Restore regular copies: `npm run symlink:unlink`
