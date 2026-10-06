# Gesture Extension — Agent Guidelines

## 1. Operational Commands (Single Source of Truth)
- **Run Tests**: `npm test` (Runs `node tests/run.js` — 71/71 tests must pass)
- **Build Bundles**: `npm run build` (Runs `node scripts/build.js` — bundles into `dist/`)
- **Lint Check**: `npm run lint`

## 2. Architecture & Subsystems
Before modifying complex logic or adding features, read the Living Master Tree:
- **Architecture Master**: `docs/ARCHITECTURE.md` (Symlinked to `/Users/huy/data/note/concepts/gesture-extension-master-tree.md`)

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
