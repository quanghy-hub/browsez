# Gesture Extension

Forum layout enhancement and mouse/touch gesture navigation for Firefox/Floorp.

## Entry Points
- Background: `background/service-worker.js`
- Content script: `content/bootstrap.js`
- Popup UI: `ui/popup/index.html`, `ui/popup/index.js`
- Manifest: `manifest.json` (MV3, ID: `gesture-extension@quanghy.hub`)

## Key Directories
- `background/`: Service worker, message handlers, offline TTS/translation APIs.
- `content/`: Gesture engines (`gestures/`), forum tweaks (`forum/`), video floating/screenshots.
- `ui/`: Popup and configuration UI.
- `shared/`: Common utility functions, constants, and settings.
- `tests/`: Automated test suite.

## Essential Commands
- `npm run build`: Development build via `scripts/install-dev.js`.
- `npm test`: Run tests with `node tests/run.js`.
- `npm run lint`: Lint with ESLint (`eslint .`).
- `npm run build:firefox`: Package XPI with `web-ext`.
