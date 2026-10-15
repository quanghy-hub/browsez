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
- `npm run install:firefox`: build the Firefox apps and install them into the Firefox Developer Edition profile (`-- --profile all` for every profile).
- `npm test`: shared core, worker, and every app target. Each app suite runs inside its own `dist/<p>/<app>`.
- `npm run lint`, `npm run typecheck`: per app.
- `npm run check:manifests`: manifests reference existing files (run `build:all` first).
- `npm run build:mobile`: Android zips into `dist-mobile/`.

## Editing rules

- Edit `shared/apps/<app>/`. Never edit `dist/`.
- A platform difference goes into `platforms/<p>/<app>/platform.json` or `files/`, not into a copy of the app.
- Base tests live in `shared/apps/<app>/tests`. A platform variant goes in `platforms/<p>/<app>/tests` under the same file name.

## Quality gate

`.github/workflows/quality.yml` runs on pull requests and pushes to `main`: install per-app dependencies, build every target, check built manifests, lint, typecheck, all tests, and the mobile build. `release-mobile.yml` reuses this gate and only publishes when it passes.

## Git hooks

None are active. Set one `core.hooksPath` per clone if you want hooks.
