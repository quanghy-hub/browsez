# Homepage Extension

Customizable new tab dashboard with grouped quicklinks and Cloudflare sync.

## Entry Points
- New Tab Page: `src/newtab/index.html`, `src/newtab/newtab.js`
- Popup UI: `src/popup/popup.html`, `src/popup/popup.js`
- Cloudflare Sync Worker: `worker/src/index.js`
- Manifest: `manifest.json` (MV3, ID: `homepage-extension@quanghy.hub`)

## Key Directories
- `src/newtab/`: New tab page layout, components, quicklink management, styles.
- `src/popup/`: Quick actions popup interface.
- `src/shared/`: Storage helpers, constants, and shared utilities.
- `worker/`: Cloudflare Worker sync backend (`wrangler.toml`).
- `tests/`: Unit test suite (`*.test.mjs`).

## Essential Commands
- `npm test`: Run test suite (`node --test tests/*.test.mjs`).
- `npm run lint`: Run ESLint across `src`, `worker`, `scripts`, and `tests`.
- `npm run build:firefox`: Build extension `.xpi` using `web-ext`.
- `npm run install:dev`: Install development dependencies/manifest.
