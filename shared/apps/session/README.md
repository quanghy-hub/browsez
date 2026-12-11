# Session Switcher

Chrome extension (Manifest V3) that saves and switches cookie-based login
sessions per site, controls per-tab/domain audio volume (including boost
above 100%), and optionally syncs sessions across devices through your own
Cloudflare Worker.

## Features

- **Multi-account sessions** — save and restore cookies, `localStorage`, and
  `sessionStorage` per site, per session slot.
- **Three switch modes** — apply a session to the current tab, a new normal
  tab, or a new incognito window.
- **Audio volume control** — independent tab and domain volumes, boost up to
  400% effective via `tabCapture` + an offscreen Web Audio processor.
- **PACS viewer support** — optional per-site handling for specialized web
  viewers (opens viewer cases in isolated named tabs).
- **Multi-profile sync** — `window`, `macos`, and `mobile` profiles synced to
  a Cloudflare Worker (R2) with end-to-end AES-GCM encryption and revision
  conflict detection.

## Install (development)

1. Open `chrome://extensions`, enable **Developer mode**.
2. Click **Load unpacked** and select this folder.
3. For the popup to work on a site, add the site and grant the on-demand
   permission prompt.

To build the Web Store package:

```bash
npm run build:zip   # → dist/session-switcher.zip
```

## Cloud sync setup (optional)

Sync requires your own Cloudflare Worker. The Worker is shared by every
browsez extension and lives in `shared/worker` at the repo root:

```bash
cd shared/worker
npm install
npx wrangler r2 bucket create extension-sync
npx wrangler secret put SYNC_API_KEY
npm run deploy
```

Then enter the Worker URL and the API code in the extension's settings, and
pick a **sync passphrase** (see below).

**Encryption**: before anything is uploaded, session data is encrypted
client-side with AES-GCM. The key is derived from your sync passphrase with
PBKDF2; the random salt is stored inside the encrypted envelope itself. The
Worker and the R2 bucket only ever see opaque ciphertext — they cannot read
your session cookies. Enter the same passphrase on each device you want to
sync; no key files need to be copied between machines.

**Safety**: automatic sync never overwrites local session data. Pulling is
blocked with a confirmation when this device holds local sessions that differ
from the cloud profile.

## Development

```bash
npm test            # run all unit tests (no dependencies)
npm run lint        # ESLint (flat config, ESLint 9)
npm run build:zip   # package the extension
```

Tests use `node:test` with `node:vm` harnesses that mock the `chrome` API —
no test framework or browser automation is required.

## Architecture

| Path | Responsibility |
|------|----------------|
| `src/background*.js` | Service worker modules: state, sessions, cookies, tabs, audio, PACS, sync, crypto |
| `src/popup*.js` | Popup UI (vanilla JS, no framework) |
| `src/content.*.js` | Content scripts (audio volume, PACS viewer tabs) |
| `src/shared/pacs-core/audio.offscreen.*` | Offscreen document hosting the Web Audio processor (shared source: `shared/pacs-core/`) |
| `src/shared.js` | Helpers shared between background, popup, and offscreen |
| `../../worker/` (`shared/worker`) | Cloudflare Worker + R2 storage for cross-device sync, shared by all browsez apps |
| `tests/` | Unit tests for all core logic |

## Security model

- Session cookies are stored locally in `chrome.storage.local` and never
  leave the device unless you configure your own sync Worker — in which case
  they are transmitted end-to-end encrypted.
- **Multi-device sync uses a shared passphrase.** The AES-GCM key is derived
  from it with PBKDF2 (600k iterations for new data; data written with 310k
  by older builds still opens). The salt travels inside the
  encrypted envelope, so every device where you enter the same passphrase in
  the extension settings can decrypt the cloud profile — no key files to
  copy. Use *Rotate* in settings to force new key material (other devices
  must then re-enter the passphrase before pulling).
- The sync API code is kept in `chrome.storage.local` so auto-sync keeps
  working after a browser restart, and is compared with
  `crypto.subtle.timingSafeEqual` on the Worker. It only lets a device talk to
  the Worker: the data stays end-to-end encrypted, and the keys that open it
  are local to each device anyway.
- Site permissions cover the site's host and its parent domains (for
  `www.example.com` also `example.com`), because many sites keep the login
  cookie on the parent domain. Public suffixes such as `co.uk` or `com.vn`
  are never requested.
- Removing a site with saved sessions takes two clicks and can be undone;
  saving over a slot can be undone; every Switch keeps the login it replaced
  (in memory until the browser restarts) so it can be restored from the
  popup. Settings can also restore the profile from the Worker's backups A
  (daily) and B (the state before a recent change).
- Site permissions are requested on demand per site via optional host
  permissions, and helper content scripts are injected programmatically only
  into sites you granted access to — the manifest grants no broad origins
  and declares no content scripts upfront.

## License

[MIT](LICENSE)
