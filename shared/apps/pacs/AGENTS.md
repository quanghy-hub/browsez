# Session Switcher Extension

Cookie-based login session manager and tab audio booster for Firefox.

## Entry Points
- Popup UI: `src/popup.html`, `src/popup.js`
- Background: `src/background.js`, `src/background.session.js`
- Audio Offscreen/Content: `src/shared/pacs-core/audio.offscreen.html`, `src/shared/pacs-core/content.audio.js` (source: `shared/pacs-core/`)
- Manifest: `manifest.json` (MV3, ID: `session-switcher@quanghy.hub`)

## Key Directories
- `src/`: Popup UI, background session/cookie handlers, crypto, and audio boosters.
- `worker/`: Cloudflare Worker sync backend (`wrangler.toml`).
- `tests/`: Unit test suite.
- `scripts/`: Build and test runners (`run-tests.mjs`, `zip.mjs`).

## Essential Commands
- `npm run build`: Run `scripts/install-dev.mjs`.
- `npm test`: Run tests with `node scripts/run-tests.mjs`.
- `npm run lint`: Lint codebase (`eslint .`).
- `npm run build:firefox`: Build extension `.xpi` via `web-ext`.
