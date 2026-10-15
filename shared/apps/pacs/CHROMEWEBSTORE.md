# Chrome Web Store Listing — Session Switcher

> Last Updated: 2026-07-26

## Store Listing

**Extension Name**
Session Switcher

**Short Description**
Save and switch cookie-based login sessions, customize tab audio volume, and manage web browsing contexts.

**Detailed Description**
Session Switcher helps you organize, save, and switch login sessions for multiple accounts on your configured websites.

Key Features:
- Easily save and restore multiple session profiles (cookies, local storage, and session storage) per site.
- Switch between session slots instantly on the current tab, a new tab, or an incognito window.
- Independent volume booster and audio level management for domain and active tabs.
- Custom browsing context support for specialized web viewers (such as PACS image viewers).
- Optional Cloudflare Worker synchronization for backing up sessions across devices. Session data is end-to-end encrypted (AES-GCM) on your device before upload; the Worker only stores opaque ciphertext and never sees raw session data.

How to Use:
1. Open any configured website and click the Session Switcher extension icon.
2. Save your current login state into a session slot.
3. Switch between saved sessions with a single click.

Privacy & Trust:
Your saved sessions and session credentials stay strictly local on your browser storage unless you choose to enable cloud synchronization.

Support:
For issues, feature requests, or documentation, please contact support or check the repository.

**Category**
Productivity

**Single Purpose**
Save and switch cookie-based login sessions for configured web applications while managing site volume levels.

**Primary Language**
English

## Graphics & Assets

| Asset | Dimensions | Status | Filename |
|-------|-----------|--------|----------|
| Store Icon [REQUIRED] | 128×128 PNG | ✅ Ready | `assets/icon-128.png` |
| Store Icon 48x48 | 48×48 PNG | ✅ Ready | `assets/icon-48.png` |
| Store Icon 32x32 | 32×32 PNG | ✅ Ready | `assets/icon-32.png` |
| Store Icon 16x16 | 16×16 PNG | ✅ Ready | `assets/icon-16.png` |
| Screenshot 1 [REQUIRED] | 1280×800 or 640×400 | ⬜ Not created | |
| Screenshot 2 [RECOMMENDED] | 1280×800 or 640×400 | ⬜ Not created | |

## Permissions Justification

| Permission | Type | Justification |
|------------|------|---------------|
| `activeTab` | permissions | Access the active tab details (URL and origin) when user opens popup to match configured site sessions, and to inject the audio helper script into that tab. |
| `cookies` | permissions | Save and restore session cookies for target domains during session slot switches. |
| `offscreen` | permissions | Create an offscreen HTML document to host Web Audio API nodes for volume amplification. |
| `scripting` | permissions | Read and restore localStorage/sessionStorage snapshots inside page contexts, and programmatically inject helper content scripts into sites whose access the user granted. |
| `storage` | permissions | Persist saved sessions, site configurations, and user profile preferences locally. |
| `unlimitedStorage` | permissions | Allow large multi-site session snapshots (cookies plus web storage copies across profiles) without hitting the default extension storage quota. |
| `tabCapture` | permissions | Capture tab audio streams to apply gain/volume amplification via offscreen audio processor. |
| `tabs` | permissions | Query active tab URLs and open new or incognito tabs when switching sessions. |
| `http://*/*`, `https://*/*` | optional_host_permissions | Requested one host at a time (via the browser permission prompt) only when the user adds a site; used for cookies, web storage snapshots, and helper script injection on that site. No broad grant is installed by default. |
| `https://*.workers.dev/*` | optional_host_permissions | Connect to the user-configured Cloudflare Worker endpoint for cross-device profile sync. |

## Privacy & Data Use

### Data Collection

**Does the extension collect user data?** No (Data stored locally in `chrome.storage.local` / `chrome.storage.session`, with optional self-hosted Cloudflare Worker sync — payloads are end-to-end encrypted with AES-GCM before leaving the browser; multi-device sync shares a PBKDF2-derived key via a user passphrase, and no endpoint is pre-configured).

| Data Type | Collected? | Transmitted Off-Device? | Purpose | Shared with Third Parties? |
|-----------|-----------|------------------------|---------|---------------------------|
| Authentication info | Yes (Local) | Optional (AES-GCM encrypted, to user Worker) | Local session switching between user-configured slots. | No |
| User activity | No | No | N/A | No |
| Website content | No | No | N/A | No |

### Data Use Certification
- [x] Data is NOT sold to third parties
- [x] Data is NOT used for purposes unrelated to the extension's core functionality
- [x] Data is NOT used for creditworthiness or lending purposes

## Privacy Policy

**Privacy Policy URL**: `https://github.com/quanghy-hub/session/blob/chrome/PRIVACY.md`

## Version History

| Version | Date | Changes | Status |
|---------|------|---------|--------|
| 0.2.0 | 2026-08-22 | Passphrase-based multi-device sync (PBKDF2 + AES-GCM v2 envelopes); per-site optional permissions with programmatic content script injection; no pre-configured sync endpoint | Draft |
| 0.1.0 | 2026-07-26 | Initial version with session management, audio control, and worker sync | Draft |
