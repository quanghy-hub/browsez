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
};

export const TEST_COMMANDS = {
  gesture: 'node tests/run.js',
  homepage: 'node --test tests/*.test.mjs',
  session: 'node scripts/run-tests.mjs',
  pacs: 'node scripts/run-tests.mjs',
};
