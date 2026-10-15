#!/usr/bin/env node
/**
 * Run each app's tests on the build output of every platform it ships to.
 * Base tests: shared/apps/<app>/tests. Platform variants: platforms/<p>/<app>/tests replace same-named files.
 * Tests run inside dist/<p>/<app>, so they see exactly what the browser loads.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_PLATFORMS, TEST_COMMANDS } from './platform-apps.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');
const onlyArg = process.argv.find((a) => a.startsWith('--app='))?.slice(6);

let failures = 0;
for (const [app, platforms] of Object.entries(APP_PLATFORMS)) {
  if (onlyArg && onlyArg !== app) continue;
  for (const platform of platforms) {
    const started = Date.now();
    const build = spawnSync('node', ['shared/scripts/build-platform.mjs', `--platform=${platform}`, `--app=${app}`], {
      cwd: repoRoot,
      encoding: 'utf8',
    });
    const label = `${app}/${platform}`;
    if (build.status !== 0) {
      failures++;
      console.log(`FAIL  ${label}  build failed\n${build.stderr || build.stdout}`);
      continue;
    }

    const outDir = path.join(repoRoot, 'dist', platform, app);
    const testsDir = path.join(outDir, 'tests');
    fs.rmSync(testsDir, { recursive: true, force: true });
    fs.cpSync(path.join(repoRoot, 'shared', 'apps', app, 'tests'), testsDir, { recursive: true });
    const variantDir = path.join(repoRoot, 'platforms', platform, app, 'tests');
    if (fs.existsSync(variantDir)) fs.cpSync(variantDir, testsDir, { recursive: true });

    const run = spawnSync(TEST_COMMANDS[app], { cwd: outDir, shell: true, encoding: 'utf8' });
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    if (run.status === 0) {
      console.log(`PASS  ${label}  (${seconds}s)`);
    } else {
      failures++;
      const tail = `${run.stdout || ''}${run.stderr || ''}`.trimEnd().split('\n').slice(-30).join('\n');
      console.log(`FAIL  ${label}  (${seconds}s)\n${tail}`);
    }
  }
}

if (failures > 0) {
  console.log(`\n${failures} app target(s) failed`);
  process.exit(1);
}
console.log('\nAll app targets passed');
