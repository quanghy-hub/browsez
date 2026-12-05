#!/usr/bin/env node
/**
 * Browsez end-to-end suite: drives the *real* Helium (Chromium) browser with the
 * built extensions loaded. Not part of `npm test` — it needs a browser binary
 * (and currently macOS + Helium; CI has no GUI browser).
 *
 *   npm run build:all && npm run e2e
 *
 * Exit codes: 0 = all tests passed (or Helium is absent, which prints SKIP),
 * 1 = at least one test failed.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { cleanupBrowsers, heliumStatus, killAllBrowsers, REPO_ROOT } from './e2e/cdp.mjs';
import { tests as homepageTests } from './e2e/homepage.e2e.mjs';
import { tests as popupTests } from './e2e/popup.e2e.mjs';
import { tests as gestureTests } from './e2e/gesture.e2e.mjs';

const REQUIRED_BUILDS = [
  'dist/chromez/homepage',
  'dist/chromez/session',
  'dist/firefoxz/pacs',
  'dist/chromez/gesture'
];

const RULE = '='.repeat(72);

async function preflight() {
  const status = await heliumStatus();
  if (!status.ok) {
    console.log(RULE);
    console.log('SKIP browsez e2e — no browser binary to drive.');
    console.log(`  ${status.reason}`);
    console.log('  Set HELIUM_BIN=/path/to/Helium (or Chromium) and run again:');
    console.log('    HELIUM_BIN=/Applications/Helium.app/Contents/MacOS/Helium npm run e2e');
    console.log(RULE);
    return { skip: true };
  }

  const missing = [];
  for (const rel of REQUIRED_BUILDS) {
    try {
      const stat = await fs.stat(path.join(REPO_ROOT, rel));
      if (!stat.isDirectory()) missing.push(rel);
    } catch {
      missing.push(rel);
    }
  }
  if (missing.length) {
    console.error('FAIL e2e preflight: extensions are not built.');
    for (const rel of missing) console.error(`      missing ${rel}`);
    console.error('      Run `npm run build:all` first (helped by `npm ci` in shared/apps/<app>).');
    return { skip: false, ok: false };
  }

  return { skip: false, ok: true, bin: status.bin };
}

function formatDuration(ms) {
  return `${(ms / 1000).toFixed(1)}s`;
}

async function main() {
  const started = Date.now();
  const pre = await preflight();
  if (pre.skip) return 0;
  if (!pre.ok) return 1;

  console.log('Browsez end-to-end (real Helium browser)');
  console.log(`  binary:   ${pre.bin}`);
  console.log(`  repo:     ${REPO_ROOT}`);
  console.log(`  profile:  fresh temporary --user-data-dir per test`);
  console.log('');

  const all = [...homepageTests, ...popupTests, ...gestureTests];
  let passed = 0;
  const failures = [];
  const skipped = [];

  for (const [index, test] of all.entries()) {
    const label = `[${index + 1}/${all.length}] ${test.name}`;
    const testStart = Date.now();
    const log = (message) => console.log(`        ${message}`);
    try {
      await test.run({ log });
      passed += 1;
      console.log(`PASS    ${label} (${formatDuration(Date.now() - testStart)})`);
    } catch (error) {
      const duration = formatDuration(Date.now() - testStart);
      if (test.bestEffort) {
        skipped.push(test.name);
        console.log(`SKIP    ${label} (${duration}) — best-effort test did not settle`);
        console.log(`        ${String(error?.message || error).split('\n')[0]}`);
        continue;
      }
      failures.push({ name: test.name, error });
      console.log(`FAIL    ${label} (${duration})`);
      const details = String(error?.stack || error?.message || error);
      for (const line of details.split('\n')) console.log(`        ${line}`);
    } finally {
      // Nothing may leak into the next test: kill anything still running and drop
      // the temporary profile, even when the test threw halfway through.
      await cleanupBrowsers();
    }
  }

  console.log('');
  console.log(
    `${passed} passed, ${failures.length} failed, ${skipped.length} skipped` +
      ` in ${formatDuration(Date.now() - started)}`
  );
  if (failures.length) {
    for (const failure of failures) console.log(`  FAILED: ${failure.name}`);
    return 1;
  }
  return 0;
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    killAllBrowsers();
    process.exit(1);
  });
}

main()
  .then(async (code) => {
    await cleanupBrowsers();
    process.exitCode = code;
  })
  .catch(async (error) => {
    killAllBrowsers();
    console.error('e2e runner crashed:');
    console.error(error?.stack || error);
    process.exitCode = 1;
  });
