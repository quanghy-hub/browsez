# @browsez/shared — Unified Core Architecture (Chrome & Firefox on macOS)

Single source of truth for modules shared across all 8 browsez extension repos.

## Directory Roles
- `sync-core/`: Cloudflare sync, E2EE AES-GCM-256 + PBKDF2, LWW conflict resolver.
- `platform-mac/`: macOS keys (⌘/⌥), trackpad inertia filter, Apple HIG CSS tokens.
- `browser-compat/`: Universal cross-browser API wrapper (`browser || chrome`).
- `firefox-dev/`: Profile detection, native host registration, hot .xpi installer.
- `test-kit/`: Universal mocks (storage, fetch, tabs, runtime).
- `popup-kit/`: Apple HIG popup styling, macOS switches, status badges, tab/host utilities.
- `scripts/`: `sync.mjs` (distributor) and `test-all.mjs` (universal 9-suite runner).

## Essential Commands
- Run all 9 test suites: `npm run test:all`
- Run shared core tests: `npm test`
- Distribute all modules: `npm run sync`
