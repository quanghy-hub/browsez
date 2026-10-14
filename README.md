# Browsez Monorepo

Unified monorepo for Chrome, Firefox and Android Chromium extensions, with a shared core library on macOS/Chromium/Gecko.

## Architecture

- **`shared/`**: Single source of truth for shared kits (`foundation-kit`, `popup-kit`, `platform-mac`, `media-detector`, `sync-core`, `toast-kit`, `storage-kit`, `offscreen-runtime`, `url-kit`, `browser-compat`, `test-kit`) and the Cloudflare sync worker (`shared/worker`).
- **`chromez/`**: Chromium extensions (`homepage`, `session`, `gesture`, `Reel`).
- **`firefoxz/`**: Firefox extensions (`homepage`, `session`, `gesture`, `reel`).
- **`mobile/`**: Android Chromium extensions (`homepage`, `session`, `gesture`) for mobile browsers like Quetta, Kiwi and Lemur.

That makes 11 extension packages in total.

## Shared code model

- **Symlinked kits:** shared kits inside `chromez/`, `firefoxz/` and `mobile/` are relative symlinks back to `shared/`. An edit in `shared/` is live in every package at once, with no build or copy step.
- **Listed copies:** some targets must be regular files. They are listed in `shared/scripts/sync-config.json`. Edit the source in `shared/`, then run `npm run sync` to refresh the copies. Do not edit a listed copy directly.
- `npm run sync:verify` is read-only. It fails when a listed copy differs from its source or a target is missing.

## Commands

- `npm test`: all 13 test suites (shared, worker and the 11 extensions).
- `npm run lint` and `npm run typecheck`: lint and type check.
- `npm run sync` and `npm run sync:verify`: refresh or verify the listed copies.
- `npm run symlink`: create the symlinks. This replaces the listed copies with symlinks.
- `npm run symlink:unlink`: replace the symlinks with regular copies, for standalone publishing.
- `npm run check:manifests`: every file a manifest references exists, and the Firefox settings are valid.
- `npm run check:duplicates`: fails on new byte-identical duplicate files. Known duplicates are listed in `shared/scripts/duplicate-allowlist.json`.
- `npm run build:mobile`: build the Android zip packages into `dist-mobile/`.

## Quality gate

`.github/workflows/quality.yml` runs on pull requests and pushes to `main`. It checks sync, manifests and duplicates, then runs lint, typecheck, all test suites and the mobile build. `release-mobile.yml` reuses this gate and publishes only when it passes.

## Git hooks

Not active. Each sub-package has a husky `pre-commit` hook (`lint-staged`), but git uses a single `core.hooksPath` per clone and none is set, so these hooks never run. Choose one hook setup (one package's `.husky` directory, or a root hook) before relying on pre-commit checks.
