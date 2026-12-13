# Browsez Monorepo

## Layout

- `shared/apps/<app>/`: the single source of each app (real files, no symlinks): `gesture`, `homepage`, `session`, `pacs`, `reel`. Each has its own package.json, lockfile, eslint config and tests.
- `platforms/<platform>/<app>/`: only what differs for a platform: `platform.json` (manifest patch, deleted manifest keys, files to drop), `files/` (overlay files), and `tests/` (test variants that replace same-named files).
- `dist/<platform>/<app>/`: generated output (not committed). Load this folder in the browser.
- `shared/`: kits and tooling. `shared/scripts/` (build, test, pack, CI helpers), `shared/worker` (Cloudflare sync worker), `shared/native-host-reel` (Reel native host, used by Chromium and Firefox), kit libraries tested in `shared/tests`.

| App | Platforms |
|---|---|
| gesture | chromez, firefoxz, mobile |
| homepage | chromez, firefoxz, mobile |
| session | chromez, mobile |
| pacs (Firefox audio controller, was firefoxz/session) | firefoxz |
| reel | chromez, firefoxz |

The list lives in `shared/scripts/platform-apps.mjs`.

## Commands

- `npm run build:all`: build every app for every platform into `dist/`.
- `node shared/scripts/build-platform.mjs --platform=<p> --app=<a> [--watch] [--clean]`: one target. `--watch` rebuilds on save.
- `npm run dev:chromez`: watch gesture for Helium (load `dist/chromez/gesture`).
- `npm run install:firefox`: build the Firefox apps and install them into every Firefox profile (`-- --profile <name>` to limit to one profile, e.g. `dev-edition`).
- `npm test`: shared core, worker, and every app target. Each app suite runs inside its own `dist/<p>/<app>`.
- `npm run test:coverage`: shared + worker line-coverage floor (70% / 87%, Node's built-in coverage).
- `npm run setup`: install per-app dev dependencies; needed before `lint` / `typecheck` on a fresh clone.
- `npm run lint`, `npm run typecheck`: per app.
- `npm run check:manifests`: manifests reference existing files (run `build:all` first).
- `npm run check:reproducible`: pack the mobile zips twice and fail if the bytes differ.
- `npm run build:mobile`: Android zips into `dist-mobile/`.
- `npm run e2e`: end-to-end tests in a real Helium browser (see below). Not part of `npm test`.

## Editing rules

- Edit `shared/apps/<app>/`. Never edit `dist/`.
- A platform difference goes into `platforms/<p>/<app>/platform.json` or `files/`, not into a copy of the app.
- Base tests live in `shared/apps/<app>/tests`. A platform variant goes in `platforms/<p>/<app>/tests` under the same file name.

## Quality gate

`.github/workflows/quality.yml` runs on pull requests and pushes to `main`: install per-app dependencies, build every target, check built manifests, lint, typecheck, all tests, and the mobile build. `release-mobile.yml` reuses this gate and only publishes when it passes.

## E2E (real browser)

`npm run e2e` drives a real Helium (Chromium 158) with the built extensions loaded and
checks them through the DevTools protocol. Zero dependencies: only Node built-ins
(`node:child_process`, global `fetch`, global `WebSocket`).

- Requirements: macOS + Helium at `/Applications/Helium.app/Contents/MacOS/Helium`, and
  `npm run build:all` first (the suite fails fast with a clear message when `dist/` is missing).
- Another Chromium-like binary: `HELIUM_BIN=/path/to/browser npm run e2e`. Without a binary the
  suite prints a loud `SKIP` line and exits 0, so it stays safe to call anywhere.
- Every test gets a fresh temporary `--user-data-dir` (headless, deleted afterwards, also when a
  test fails).

Run: `npm run build:all && npm run e2e`

What it covers (`shared/scripts/e2e/`):

- `homepage.e2e.mjs`: two new-tab pages add a link through the real UI and must keep each
  other's links in `chrome.storage.local` (the two-tab data-loss regression), plus a stale
  snapshot save that proves the merge-before-write invariant.
- `popup.e2e.mjs`: the session popup renders with its sync controls and its session-only
  controls, the pacs popup renders without them.
- `gesture.e2e.mjs`: the gesture content script injects its floating-video trigger into a page
  served from a local `node:http` server (best-effort: reported as `SKIP`, never `FAIL`).

Each test prints `PASS`/`FAIL` and the process exits 1 when any test fails. Not wired into the
CI workflow: GitHub runners have no GUI browser.

## Git hooks

None are active. Set one `core.hooksPath` per clone if you want hooks.
