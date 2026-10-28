# Privacy Policy — Session Switcher

_Last updated: August 2026_

Session Switcher is a browser extension that saves and switches cookie-based
login sessions for the sites you configure, controls tab/domain audio volume,
and can optionally synchronize sessions across your own devices through a
Cloudflare Worker that you deploy and control.

## Data we collect

**None.** The extension contains no analytics, no tracking, no telemetry, and
no remote logging. The developer does not receive any data from users.

## Data the extension stores

All data lives in your browser's local extension storage
(`chrome.storage.local` / `chrome.storage.session`):

- Saved session snapshots for sites you add: cookies (including HttpOnly),
  `localStorage`, and `sessionStorage` entries.
- Site configuration (hosts, session names, feature toggles).
- Per-domain audio volume preferences.
- Sync settings: your Worker URL and profile selection.
- Encryption key material for cloud sync (see below).

The sync API code is kept in the extension's local storage with your other
sync settings, so sync keeps working after a browser restart. It only
authorizes requests to your own Worker; it cannot decrypt synced data.

When you switch sessions, the login being replaced is kept in memory-only
storage (`chrome.storage.session`) so you can restore it; it is cleared when
the browser restarts.

## When you enable optional cloud sync

Sync is **off by default** and only talks to a Cloudflare Worker endpoint that
you configure yourself. Before anything leaves your device:

1. Session data is serialized and encrypted locally with AES-GCM.
2. Only the opaque ciphertext is uploaded to your Worker / R2 bucket.
3. Your Worker compares the API code using a timing-safe comparison.

**Passphrase protection:** you choose a sync passphrase; the AES key is
derived from it with PBKDF2 (600,000 iterations for new data, 310,000 for data
written by older builds; SHA-256). A random salt is
stored inside the encrypted envelope, so every device where you enter the same
passphrase can decrypt the data. The Worker operator cannot read your data;
neither can anyone who gains access to the bucket without the passphrase.

## Permissions

The extension requests access per site, on demand:

| Permission | Why |
|------------|-----|
| `activeTab`, `tabs` | Read the current tab's URL to match configured sites; open tabs/windows when switching sessions. |
| `cookies` | Save/restore session cookies for sites you explicitly added. |
| `scripting` | Snapshot/restore web storage inside pages of configured sites; inject helper content scripts on sites you granted access. |
| `storage` | Persist saved sessions and settings locally. |
| `tabCapture`, `offscreen` | Boost tab audio above 100% via an offscreen Web Audio processor. |
| Host permissions (optional) | Requested one site at a time when you add it, plus `*.workers.dev` if you use cloud sync with a Worker on that domain. |

You can revoke a site's access anytime from Chrome's site permissions settings.

## Data sharing

Your data is never sold, shared, or transmitted to the developer or any third
party. With cloud sync enabled, ciphertext goes only to the Worker endpoint
you configured.

## Data retention

Local session data stays until you delete it in the extension or remove the
site. Cloud data lives in your own R2 bucket until you delete it there or
overwrite it with an empty push. Uninstalling the extension removes all local
data.

## Contact

Open an issue at <https://github.com/quanghy-hub/session/issues> for privacy
questions.
