/**
 * Single list of which platforms each app ships to, and how its tests run.
 * Used by build-platform.mjs (what to build) and test-apps.mjs (what to test).
 * pacs is the Firefox audio controller (it was firefoxz/session).
 */
export const APP_PLATFORMS = {
  gesture: ['chromez', 'firefoxz', 'mobile'],
  homepage: ['chromez', 'firefoxz', 'mobile'],
  session: ['chromez', 'mobile'],
  pacs: ['firefoxz'],
  reel: ['chromez', 'firefoxz'],
  clipsync: ['chromez', 'firefoxz', 'mobile'],
};

/**
 * The shared kits that live once, in shared/<kit>/. Apps do not hold copies:
 * build-platform.mjs copies them in with copyKitsForApp() (shared/scripts/kit-copy.mjs).
 */
export const KIT_NAMES = [
  'foundation-kit',
  'popup-kit',
  'storage-kit',
  'test-kit',
  'toast-kit',
  'ui-kit',
  'url-kit',
];

/**
 * Where each app expects a kit inside its own folder (and therefore inside
 * dist/<platform>/<app>/). Only kits an app actually imports are listed. The
 * target paths are the ones the (now deleted) vendored copies used, so every
 * manifest, script tag and import statement keeps working unchanged.
 *
 * ui-kit (shared/ui-kit/) is the UI foundation: CSS only, tokens -> base ->
 * primitives. No app consumes it yet (Wave 1 ships the kit), so its target is
 * the app's usual shared-code directory and every app receives it now.
 *
 * @type {Record<string, Record<string, string>>}
 */
export const KIT_TARGETS = {
  gesture: {
    'foundation-kit': 'shared/foundation-kit',
    'popup-kit': 'shared/popup-kit',
    'toast-kit': 'shared/toast-kit',
    'ui-kit': 'shared/ui-kit',
    'url-kit': 'shared/url-kit',
  },
  homepage: {
    'foundation-kit': 'src/shared/foundation-kit',
    'ui-kit': 'src/shared/ui-kit',
    'url-kit': 'src/shared/url-kit',
  },
  session: {
    'foundation-kit': 'src/shared/foundation-kit',
    'popup-kit': 'src/shared/popup-kit',
    'ui-kit': 'src/shared/ui-kit',
    'url-kit': 'src/shared/url-kit',
  },
  pacs: {
    'foundation-kit': 'src/shared/foundation-kit',
    'popup-kit': 'src/shared/popup-kit',
    'storage-kit': 'src/shared/storage-kit',
    'test-kit': 'src/shared/test-kit',
    'toast-kit': 'src/shared/toast-kit',
    'ui-kit': 'src/shared/ui-kit',
    'url-kit': 'src/shared/url-kit',
  },
  reel: {
    'foundation-kit': 'popup/foundation-kit',
    'popup-kit': 'popup/popup-kit',
    'ui-kit': 'popup/ui-kit',
    'url-kit': 'popup/url-kit',
    'toast-kit': 'shared/toast-kit',
  },
  clipsync: {
    'foundation-kit': 'src/shared/foundation-kit',
    'ui-kit': 'src/shared/ui-kit',
  },
};

/**
 * Non-kit shared directories that live once, in shared/<dir>/: sync-core (cloud
 * sync client plus the classic-script crypto module), browser-compat (browser ||
 * chrome wrapper), platform-mac (⌘/⌥ keys, trackpad inertia),
 * offscreen-runtime (offscreen document lifecycle) and media-detector (media
 * classification/scoring). They are copied with copySharedDirsForApp() next to
 * the kits; none of the names ends in "-kit", so KIT_NAMES/KIT_TARGETS do not
 * cover them. platform-mac no longer ships CSS (its dead `tokens.css` was removed
 * when shared/ui-kit/tokens.css became the single token source) and no app imports
 * it, so it is no longer vendored into pacs; the directory stays for its keys and
 * trackpad modules.
 */
export const SHARED_DIR_NAMES = ['browser-compat', 'media-detector', 'offscreen-runtime', 'platform-mac', 'sync-core'];

/**
 * Where each app expects a shared directory inside its own folder (and
 * therefore inside dist/<platform>/<app>/). The target paths are the ones the
 * deleted vendored copies used, so importScripts(), manifest script lists and
 * test loaders keep working. Apps that do not use any shared directory list an
 * empty object (reel lists only media-detector), so the map still covers every
 * app.
 *
 * @type {Record<string, Record<string, string>>}
 */
export const SHARED_DIR_TARGETS = {
  gesture: { 'offscreen-runtime': 'shared/offscreen-runtime', 'sync-core': 'shared/sync-core' },
  homepage: { 'sync-core': 'src/shared/sync-core' },
  session: { 'offscreen-runtime': 'src/shared/offscreen-runtime', 'sync-core': 'src/shared/sync-core' },
  pacs: {
    'browser-compat': 'src/shared/browser-compat',
    'offscreen-runtime': 'src/shared/offscreen-runtime',
    'sync-core': 'src/shared/sync-core',
  },
  reel: { 'media-detector': 'popup/media-detector' },
  clipsync: {},
};

export const TEST_COMMANDS = {
  gesture: 'node tests/run.js',
  homepage: 'node --test tests/*.test.mjs',
  session: 'node scripts/run-tests.mjs',
  pacs: 'node scripts/run-tests.mjs',
  reel: "node --test tests/*.test.mjs && python3 -m unittest discover -s tests -p 'test_*.py'",
  clipsync: 'node scripts/run-tests.mjs',
};

/**
 * npm scripts every app must define. app-scripts.mjs fails when one is missing
 * instead of skipping that app, so dropping a lint script cannot turn
 * `npm run lint` green. Only apps that actually typecheck declare it (only gesture
 * has a typecheck script today; add it here when another app gains one).
 */
export const REQUIRED_APP_SCRIPTS = {
  gesture: ['lint', 'typecheck', 'test'],
  homepage: ['lint', 'test'],
  session: ['lint', 'test'],
  pacs: ['lint', 'test'],
  reel: ['lint', 'test'],
  clipsync: ['lint', 'test'],
};

/**
 * Runtime files each Firefox app ships in its .xpi. pack-zip treats a missing
 * include root as an error, so a renamed folder cannot ship an .xpi without its
 * content script, and the .xpi never carries package.json, tests or lockfiles.
 */
export const FIREFOX_XPI_INCLUDES = {
  gesture: ['manifest.json', 'background', 'content', 'dist', 'icons', 'offscreen', 'shared', 'ui', 'types'],
  homepage: ['manifest.json', 'assets', 'src'],
  pacs: ['manifest.json', 'assets', 'src'],
  reel: [
    'manifest.json',
    'background',
    'content',
    'popup',
    'popup.css',
    'popup.html',
    'icon16.png',
    'icon48.png',
    'icon128.png',
    'shared',
  ],
  clipsync: ['manifest.json', 'src'],
};
