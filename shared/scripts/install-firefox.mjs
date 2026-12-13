#!/usr/bin/env node
/**
 * Build each Firefox app from dist/firefoxz/<app>, zip it into an .xpi, and install it
 * into the Firefox profile(s). Replaces the per-package install-dev scripts.
 *
 * The .xpi is packed from an explicit include whitelist (like pack-mobile), never from
 * the whole app root: dist/ still holds package.json, lockfiles, tests, .gitignore and
 * a machine-local worker-config.local.js, and packing those made the same commit hash
 * differently on a dev machine and on CI.
 *
 *   node shared/scripts/install-firefox.mjs              # every Firefox profile
 *   node shared/scripts/install-firefox.mjs --profile dev-edition
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getFirefoxProfiles } from '../firefox-dev/installer.mjs';
import { packZip, RELEASE_EXCLUDES } from './pack-zip.mjs';
import { APP_PLATFORMS, FIREFOX_XPI_INCLUDES } from './platform-apps.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const XPI_EXCLUDES = new Set([
  ...RELEASE_EXCLUDES,
  'AGENTS.md',
  'README.md',
  'CHANGELOG.md',
  'CHROMEWEBSTORE.md',
  'PRIVACY.md',
]);

const profileArg = process.argv.indexOf('--profile');
// Default is every profile: the daily Firefox is usually `default-release`,
// not Developer Edition, and a dev-edition-only default silently left it on
// stale .xpi files while Chrome (unpacked + Reload) always showed the latest.
const profileFilter =
  profileArg !== -1 && process.argv[profileArg + 1] ? process.argv[profileArg + 1] : 'all';
const xpiDir = path.join(repoRoot, 'dist', 'xpi');

const profiles = getFirefoxProfiles(profileFilter);
if (profiles.length === 0) {
  console.error(`no Firefox profile matches "${profileFilter}"`);
  process.exit(1);
}

const apps = Object.entries(APP_PLATFORMS).filter(([, platforms]) => platforms.includes('firefoxz')).map(([app]) => app);
for (const app of apps) {
  const includes = FIREFOX_XPI_INCLUDES[app];
  if (!includes) {
    throw new Error(
      `no include whitelist for "${app}": add FIREFOX_XPI_INCLUDES.${app} in shared/scripts/platform-apps.mjs so the .xpi ships only runtime files`
    );
  }

  const build = spawnSync('node', ['shared/scripts/build-platform.mjs', '--platform=firefoxz', `--app=${app}`], {
    cwd: repoRoot,
    stdio: 'inherit',
  });
  if (build.status !== 0) process.exit(build.status ?? 1);

  const rootDir = path.join(repoRoot, 'dist', 'firefoxz', app);
  const manifest = JSON.parse(fs.readFileSync(path.join(rootDir, 'manifest.json'), 'utf8'));
  const geckoId = manifest.browser_specific_settings?.gecko?.id;
  if (!geckoId) throw new Error(`no gecko id in ${rootDir}/manifest.json`);

  fs.mkdirSync(xpiDir, { recursive: true });
  const xpiPath = path.join(xpiDir, `${app}-${manifest.version}.xpi`);
  fs.rmSync(xpiPath, { force: true });
  const packed = await packZip({
    rootDir,
    zipPath: xpiPath,
    includes,
    excludes: XPI_EXCLUDES,
  });
  if (!packed.names.includes('manifest.json')) {
    throw new Error(`${app}: packed .xpi has no manifest.json (includes: ${includes.join(', ')})`);
  }

  for (const profile of profiles) {
    fs.mkdirSync(profile.extensionsDir, { recursive: true });
    // Temp file + rename: a profile Firefox may be running while we install,
    // and an in-place overwrite could leave it reading a half-written .xpi.
    const tmpXpiPath = path.join(profile.extensionsDir, `${geckoId}.xpi.tmp`);
    fs.copyFileSync(xpiPath, tmpXpiPath);
    fs.renameSync(tmpXpiPath, path.join(profile.extensionsDir, `${geckoId}.xpi`));
    console.log(`✔ ${app} ${manifest.version} -> ${profile.name} (${packed.entryCount} entries)`);
  }
}
console.log(`Installed ${apps.length} Firefox apps into ${profiles.length} profile(s). Restart Firefox to load them.`);
