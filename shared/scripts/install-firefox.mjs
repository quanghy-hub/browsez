#!/usr/bin/env node
/**
 * Build each Firefox app from dist/firefoxz/<app>, zip it into an .xpi, and install it
 * into the Firefox profile(s). Replaces the per-package install-dev scripts.
 *
 *   node shared/scripts/install-firefox.mjs              # dev-edition profiles
 *   node shared/scripts/install-firefox.mjs --profile all
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getFirefoxProfiles } from '../firefox-dev/installer.mjs';
import { packZip } from './pack-zip.mjs';
import { APP_PLATFORMS } from './platform-apps.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const profileArg = process.argv.indexOf('--profile');
const profileFilter = profileArg !== -1 && process.argv[profileArg + 1] === 'all' ? 'all' : 'dev-edition';
const xpiDir = path.join(repoRoot, 'dist', 'xpi');

const profiles = getFirefoxProfiles(profileFilter);
if (profiles.length === 0) {
  console.error(`no Firefox profile matches "${profileFilter}"`);
  process.exit(1);
}

const apps = Object.entries(APP_PLATFORMS).filter(([, platforms]) => platforms.includes('firefoxz')).map(([app]) => app);
for (const app of apps) {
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
  await packZip({
    rootDir,
    zipPath: xpiPath,
    includes: fs.readdirSync(rootDir),
    excludes: new Set(['.DS_Store', 'Thumbs.db', 'node_modules', 'AGENTS.md', 'README.md', 'CHANGELOG.md', 'CHROMEWEBSTORE.md', 'PRIVACY.md']),
  });

  for (const profile of profiles) {
    fs.mkdirSync(profile.extensionsDir, { recursive: true });
    fs.copyFileSync(xpiPath, path.join(profile.extensionsDir, `${geckoId}.xpi`));
    console.log(`✔ ${app} ${manifest.version} -> ${profile.name}`);
  }
}
console.log(`Installed ${apps.length} Firefox apps into ${profiles.length} profile(s). Restart Firefox to load them.`);
