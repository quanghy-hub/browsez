# Chrome Web Store Listing — Reel

> Last Updated: 2026-07-27

## Store Listing

**Extension Name**
Reel

**Short Description**
Send video, audio, and image gallery URLs to a local downloader on macOS.

**Detailed Description**
Reel is a helper extension for macOS users that lets you send video, audio, or image gallery links from your browser directly to popular local CLI downloaders (like yt-dlp, gallery-dl, aria2c, spotdl, or subliminal).

By clicking the extension icon or using the on-page floating overlay buttons, you can easily queue up media files to download. Reel launches a macOS Terminal window to execute the command so you can see real-time download progress.

Key Features:

- Send URLs to yt-dlp, gallery-dl, aria2c, or spotdl.
- Open media directly in mpv player.
- Floating overlay controls on supported video websites.
- Terminal-based execution showing live download progress.

How to Use:

1. Ensure the native messaging host and your preferred download tools (e.g. yt-dlp) are installed on your Mac.
2. Click the Reel icon in your browser toolbar or the overlay button on a supported video page.
3. Choose your format options and click "Download".
4. A macOS Terminal window will open to execute the download command.

**Category**
Developer Tools

**Single Purpose**
Sends media URLs from the browser to a local macOS companion script to execute CLI downloaders.

**Primary Language**
English

## Graphics & Assets

| Asset        | Dimensions          | Status         | Filename           |
| ------------ | ------------------- | -------------- | ------------------ |
| Store Icon   | 128×128 PNG         | ✅ Ready       | `reel/icon128.png` |
| Screenshot 1 | 1280×800 or 640×400 | ⬜ Not created |                    |
| Screenshot 2 | 1280×800 or 640×400 | ⬜ Not created |                    |

## Permissions Justification

| Permission        | Type             | Justification                                                                                       |
| ----------------- | ---------------- | --------------------------------------------------------------------------------------------------- |
| `nativeMessaging` | permissions      | Communicates with the local helper application (`yt_dlp_host.py`) to launch Terminal commands.      |
| `activeTab`       | permissions      | Allows the extension to extract the URL and title of the currently active tab for download options. |
| `clipboardRead`   | permissions      | Reads the clipboard to auto-fill the URL field when opening the popup.                              |
| `tabs`            | permissions      | Queries active tabs to overlay custom buttons and show floating download options on media pages.    |
| `webRequest`      | permissions      | Detects direct media streaming links and network resource locations for download dispatch.          |
| `<all_urls>`      | host_permissions | Inject overlays and detect media links on all target domains.                                       |

## Privacy & Data Use

### Data Collection

**Does the extension collect user data?** No

### Data Use Certification

- [x] Data is NOT sold to third parties
- [x] Data is NOT used for purposes unrelated to the extension's core functionality
- [x] Data is NOT used for creditworthiness or lending purposes

## Privacy Policy

**Privacy Policy URL**
https://github.com/quanghy-hub/reel/blob/main/PRIVACY.md

## Distribution

**Visibility**: Public
**Regions**: All regions

## Developer Info

**Developer Name**
Best Developer

**Contact Email**
developer@example.com

**Homepage URL**
https://github.com/quanghy-hub/reel

## Version History

| Version | Date       | Changes                                                            | Status |
| ------- | ---------- | ------------------------------------------------------------------ | ------ |
| 1.1     | 2026-07-27 | Integrated automated Linter and Formatter for JS, Python, JSON, SH | Draft  |
| 1.0     | 2026-06-19 | Initial package with native messenger integration                  | Draft  |

## Review Notes

### Known Issues / Limitations

- Requires native Python script and CLI downloaders installed on macOS.
