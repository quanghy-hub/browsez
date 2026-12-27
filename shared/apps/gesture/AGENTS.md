# Gesture Extension — Agent Guidelines

## 1. Operational Commands (Single Source of Truth)

- **Run Tests** (from repo root): `node shared/scripts/test-apps.mjs --app=gesture` — builds each platform into `dist/<platform>/gesture/` and runs tests there; in-source `npm test` cannot work because tests only exist/run against the `dist/` copy the shared kits are copied into
- **Build Bundles** (from repo root): `node shared/scripts/build-platform.mjs --platform=chromez --app=gesture` — copies source + shared kits into `dist/chromez/gesture/` and bundles there (in-source `node scripts/build.js` only works on that `dist/` copy)
- **Lint Check**: `npm run lint`

## 2. Architecture & Subsystems

Before modifying complex logic or adding features, read the Living Master Tree:

- **Architecture Master**: `docs/ARCHITECTURE.md` (regular file in this repo)

## 3. Core Invariants (Non-Negotiable)

1. **Zero Runtime Dependencies**: Keep extension bundle zero-dependency; do not introduce heavy npm packages into content bundles.
2. **Dual-World Isolation**:
    - `dist/content-bundle.js` runs in `ISOLATED` world.
    - `dist/page-api-bundle.js` runs in `MAIN` world (page context).
    - Cross-world IPC strictly uses `postMessage` with source whitelist (`fvp-page-bridge`).
3. **YouTube Subtitles Integrity**:
    - Never mutate `mode` on HTML5 `video.textTracks` (breaks native ASR pacing).
    - Prefer Timedtext full transcript cues over streaming segment cues.
    - Always retain fallback to `video.textTracks` if Timedtext is unavailable.
