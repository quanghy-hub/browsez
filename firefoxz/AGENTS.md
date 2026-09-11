# Firefoxz Workspace

Monorepo for Firefox MV3 extensions workspace.

## Directory Roles
- `gesture/`: Mouse and touch gesture navigation with forum layout tweaks.
- `homepage/`: Custom new tab dashboard with grouped quicklinks.
- `reel/`: Video downloader via macOS Native Messaging and `yt-dlp`.
- `session/`: Multi-account cookie session switcher and manager.

## Key Commands
- Build all: `npm run build`
- Run all tests: `npm test`
- Lint all: `npm run lint`
- Dev/watch in Firefox: `npm run dev:<gesture|homepage|reel|session>`
- Build specific: `npm run build:<gesture|homepage|reel|session>`
