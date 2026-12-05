#!/usr/bin/env node
/**
 * Build a real-file copy of a platform app into dist/.
 *
 * Usage:
 *   node shared/scripts/build-platform.mjs --platform=<chromez|firefoxz|mobile> --app=<name> [--watch] [--clean]
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_PLATFORMS } from './platform-apps.mjs';
import { copyKitsForApp, copySharedDirsForApp, kitsForApp, sharedDirsForApp } from './kit-copy.mjs';
import { expandShells } from './html-shell.mjs';

const EXCLUDED = new Set([
  'node_modules', 'dist', 'dist-zip', 'dist-mobile',
  'web-ext-artifacts', 'tests', '.github', '.husky', '.vscode',
]);

const args = process.argv.slice(2);
let platform = '';
let app = '';
let watch = false;
let clean = false;

for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg === '--watch') watch = true;
  else if (arg === '--clean') clean = true;
  else if (arg.startsWith('--platform=')) platform = arg.slice(11);
  else if (arg === '--platform') platform = args[++i] || '';
  else if (arg.startsWith('--app=')) app = arg.slice(6);
  else if (arg === '--app') app = args[++i] || '';
}


if (!APP_PLATFORMS[app]?.includes(platform)) {
  const allowed = Object.entries(APP_PLATFORMS).map(([a, ps]) => `${a}: ${ps.join('|')}`).join('; ');
  console.error(`unsupported target: platform="${platform}", app="${app}" (supported: ${allowed})`);
  process.exit(1);
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '../..');

const target = `${platform}/${app}`;
const baseDir = path.resolve(repoRoot, 'shared', 'apps', app);
const platformDir = path.resolve(repoRoot, 'platforms', platform, app);
const outDir = path.resolve(repoRoot, 'dist', platform, app);

function loadPlatformConfig() {
  const cfgPath = path.join(platformDir, 'platform.json');
  if (!fs.existsSync(cfgPath)) throw new Error(`missing ${path.relative(repoRoot, cfgPath)}`);
  return JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
}

if (clean) {
  try {
    fs.rmSync(outDir, { recursive: true, force: true });
    process.exit(0);
  } catch (err) {
    console.error(`clean failed: ${err.message || err}`);
    process.exit(1);
  }
}

function inspectDir(dir) {
  let fileCount = 0;
  let totalSize = 0;
  let symlinkCount = 0;

  function walk(currentDir) {
    for (const ent of fs.readdirSync(currentDir, { withFileTypes: true })) {
      const fullPath = path.join(currentDir, ent.name);
      const lstat = fs.lstatSync(fullPath);
      if (lstat.isSymbolicLink()) symlinkCount++;
      else if (lstat.isDirectory()) walk(fullPath);
      else if (lstat.isFile()) {
        fileCount++;
        totalSize += lstat.size;
      }
    }
  }

  walk(dir);
  return { fileCount, totalSize, symlinkCount };
}

function buildTarget() {
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.cpSync(baseDir, outDir, {
    recursive: true,
    dereference: true,
    filter: (srcPath) => !EXCLUDED.has(path.basename(srcPath)),
  });

  const config = loadPlatformConfig();
  for (const rel of config.remove) {
    fs.rmSync(path.join(outDir, rel), { force: true });
  }

  // Shared code lives once in shared/: copy the kits and shared dirs this app
  // imports into the paths it has always used, before the bundler runs
  // (gesture's build.js concatenates shared/foundation-kit/index.global.js and
  // friends; session/pacs load shared/sync-core/crypto.global.js).
  copyKitsForApp(app, outDir);
  copySharedDirsForApp(app, outDir);

  const overlayDir = path.join(platformDir, 'files');
  if (fs.existsSync(overlayDir)) {
    fs.cpSync(overlayDir, outDir, { recursive: true });
  }
  const manifestPath = path.join(outDir, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  for (const key of config.deleteKeys) delete manifest[key];
  Object.assign(manifest, config.manifestPatch);
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');

  // Pages that share one shell (session/pacs popup) are expanded here, after
  // the platform overlay had its chance to replace them.
  expandShells(outDir);

  // Apps without a bundler (no scripts/build.js) are plain copies.
  if (fs.existsSync(path.join(outDir, 'scripts', 'build.js'))) {
    // The package has no "type": "module", so Node warns on every rebuild for this ESM bundler.
    const buildResult = spawnSync('node', ['--no-warnings=MODULE_TYPELESS_PACKAGE_JSON', 'scripts/build.js'], {
      cwd: outDir,
      stdio: 'inherit',
      env: process.env,
    });

    if (buildResult.error) throw buildResult.error;
    if (buildResult.status !== 0) {
      throw new Error(`bundler exited with code ${buildResult.status}`);
    }
  }

  const { fileCount, totalSize, symlinkCount } = inspectDir(outDir);
  if (symlinkCount !== 0) {
    throw new Error(`output contains ${symlinkCount} symlinks`);
  }
  console.log(`[build-platform] ${target}: ${fileCount} files, ${totalSize} bytes, ${symlinkCount} symlinks`);
}

function getDirSignature(dir) {
  const visitedRealPaths = new Set();
  try {
    visitedRealPaths.add(fs.realpathSync(dir));
  } catch {}
  const entries = [];

  function walk(currentDir, relPrefix) {
    let names;
    try {
      names = fs.readdirSync(currentDir);
    } catch {
      return;
    }
    for (const name of names) {
      if (EXCLUDED.has(name)) continue;
      const entryPath = path.join(currentDir, name);
      const relPath = relPrefix ? `${relPrefix}/${name}` : name;
      let realPath;
      try {
        realPath = fs.realpathSync(entryPath);
      } catch {
        continue;
      }
      if (visitedRealPaths.has(realPath)) continue;
      visitedRealPaths.add(realPath);

      let stat;
      try {
        stat = fs.statSync(realPath);
      } catch {
        continue;
      }

      if (stat.isDirectory()) {
        walk(realPath, relPath);
      } else if (stat.isFile()) {
        entries.push(`${relPath}:${stat.mtimeMs}:${stat.size}`);
      }
    }
  }

  walk(dir, '');
  entries.sort();
  return entries.join('\n');
}

function executeBuild(isRebuild = false) {
  const start = Date.now();
  try {
    buildTarget();
    if (isRebuild) {
      console.log(`[build-platform] rebuilt ${target} in ${Date.now() - start} ms`);
    }
  } catch (err) {
    console.error(`build failed: ${err.message || err}`);
    if (!watch) process.exit(1);
  }
}

executeBuild(false);

function sourceSignature() {
  const kitSources = Object.keys(kitsForApp(app))
    .map((kit) => getDirSignature(path.resolve(repoRoot, 'shared', kit)))
    .join('\n');
  const sharedDirSources = Object.keys(sharedDirsForApp(app))
    .map((name) => getDirSignature(path.resolve(repoRoot, 'shared', name)))
    .join('\n');
  return (
    getDirSignature(baseDir) +
    '\n' +
    getDirSignature(platformDir) +
    '\n' +
    kitSources +
    '\n' +
    sharedDirSources
  );
}

if (watch) {
  let lastSig = sourceSignature();
  let debounceTimer = null;
  let isBuilding = false;

  const pollTimer = setInterval(() => {
    if (isBuilding) return;
    const currentSig = sourceSignature();
    if (currentSig !== lastSig) {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        isBuilding = true;
        executeBuild(true);
        lastSig = sourceSignature();
        isBuilding = false;
      }, 300);
    }
  }, 800);

  process.on('SIGINT', () => {
    clearInterval(pollTimer);
    if (debounceTimer) clearTimeout(debounceTimer);
    process.exit(0);
  });
}
