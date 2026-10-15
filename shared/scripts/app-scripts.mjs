#!/usr/bin/env node
/**
 * Run an npm script in every app that defines it, e.g. `node shared/scripts/app-scripts.mjs lint`.
 * Each app keeps its own package.json, lockfile and eslint config under shared/apps/<app>.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_PLATFORMS } from './platform-apps.mjs';

const script = process.argv[2];
if (!script) {
  console.error('usage: node shared/scripts/app-scripts.mjs <script>');
  process.exit(2);
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
let ran = 0;
let failures = 0;
for (const app of Object.keys(APP_PLATFORMS)) {
  const dir = path.join(repoRoot, 'shared', 'apps', app);
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  if (!pkg.scripts?.[script]) continue;
  ran++;
  console.log(`▶ ${app}: npm run ${script}`);
  const run = spawnSync('npm', ['run', script], { cwd: dir, stdio: 'inherit' });
  if (run.status !== 0) failures++;
}
if (ran === 0) console.log(`no app defines "${script}"`);
process.exit(failures > 0 ? 1 : 0);
