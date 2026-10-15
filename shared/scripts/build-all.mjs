#!/usr/bin/env node
/**
 * Build every app for every platform it ships to (list in platform-apps.mjs).
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_PLATFORMS } from './platform-apps.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
let failures = 0;
for (const [app, platforms] of Object.entries(APP_PLATFORMS)) {
  for (const platform of platforms) {
    const run = spawnSync('node', ['shared/scripts/build-platform.mjs', `--platform=${platform}`, `--app=${app}`], {
      cwd: repoRoot,
      stdio: 'inherit',
    });
    if (run.status !== 0) failures++;
  }
}
if (failures > 0) {
  console.error(`${failures} target(s) failed to build`);
  process.exit(1);
}
console.log('All app targets built');
