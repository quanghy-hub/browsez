#!/usr/bin/env node
/**
 * Mobile Extensions Packaging Script for Android (Quetta, Kiwi, Lemur)
 *
 * Compiles bundles and creates Android-optimized zip + CRX3 packages for:
 *   - mobile-gesture.zip / .crx
 *   - mobile-homepage.zip / .crx
 *   - mobile-session.zip / .crx
 *
 * Each CRX is signed with its own private key kept outside the repo: env BROWSEZ_CRX_KEY_<NAME> (CI secret),
 * else BROWSEZ_CRX_KEY_DIR/<name>.pem (default ~/.config/browsez). Same key = same extension ID, and the ID
 * must match platforms/mobile/crx-ids.json or the build fails.
 * BROWSEZ_CRX_EPHEMERAL=1 signs with a throwaway key and skips the pin check (smoke test only, never released).
 *
 * Android only installs over an existing extension when the manifest version is strictly higher, so every
 * build is checked against the last published map in platforms/mobile/versions.json (see assertVersionBumped).
 *
 * Output: dist-mobile/ (or custom directory passed as argv[2]): zip, crx, SHA256SUMS.txt, release.json
 */

import { execSync } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { packZip, resolveBuildDate } from './pack-zip.mjs';
import { assertPinnedId, loadPinnedIds, loadSigningKey, packCrx } from './pack-crx.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..', '..');
const DEFAULT_OUT_DIR = path.join(ROOT_DIR, 'dist-mobile');
const PINNED_IDS_FILE = path.join(ROOT_DIR, 'platforms', 'mobile', 'crx-ids.json');
const VERSIONS_FILE = path.join(ROOT_DIR, 'platforms', 'mobile', 'versions.json');

/**
 * Env handed to the per-app prebuild. An explicit whitelist, not `...process.env`:
 * the release workflow exports BROWSEZ_CRX_KEY_* signing keys, and child build
 * scripts (bundlers, third-party CLIs) have no business seeing them.
 *
 * @returns {Record<string, string>}
 */
export function prebuildEnv(source = process.env, epochSeconds) {
  const env = {};
  for (const key of ['PATH', 'HOME', 'TMPDIR']) {
    if (source[key] !== undefined) env[key] = source[key];
  }
  // Prebuilds get the same commit-based epoch as the zips, so a build step can stamp
  // a deterministic time instead of `new Date()` (SHA256SUMS then stays stable).
  if (source.SOURCE_DATE_EPOCH !== undefined) {
    env.SOURCE_DATE_EPOCH = source.SOURCE_DATE_EPOCH;
  } else if (epochSeconds !== undefined) {
    env.SOURCE_DATE_EPOCH = String(epochSeconds);
  }
  return env;
}

/**
 * Numeric dotted-version compare: returns <0, 0 or >0. Chrome refuses to install
 * a package whose version equals the installed one, so equality is a failure too.
 *
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
export function compareVersions(a, b) {
  const left = String(a ?? '').split('.');
  const right = String(b ?? '').split('.');
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i += 1) {
    const l = Number.parseInt(left[i] ?? '0', 10);
    const r = Number.parseInt(right[i] ?? '0', 10);
    const ln = Number.isFinite(l) ? l : 0;
    const rn = Number.isFinite(r) ? r : 0;
    if (ln !== rn) return ln < rn ? -1 : 1;
  }
  return 0;
}

/** @param {string} version */
export function nextPatchVersion(version) {
  const parts = String(version ?? '').split('.');
  while (parts.length < 3) parts.push('0');
  const last = Number.parseInt(parts[parts.length - 1], 10);
  parts[parts.length - 1] = String(Number.isFinite(last) ? last + 1 : 1);
  return parts.join('.');
}

/**
 * Fails unless the manifest version is strictly newer than the last published one.
 *
 * @param {string} name extension name (matches a key of platforms/mobile/versions.json)
 * @param {string} version manifest version being built
 * @param {Record<string, string>} versions last-published map
 * @param {string} [appDir] app folder under shared/apps, for the message
 * @returns {{ recorded: string, version: string }}
 */
export function assertVersionBumped(name, version, versions, appDir = name) {
  const recorded = versions?.[name];
  if (typeof recorded !== 'string' || !recorded) {
    throw new Error(
      `Bump version: "${name}" is missing from platforms/mobile/versions.json — add "${version}" there and in shared/apps/${appDir}/manifest.json.`,
    );
  }
  if (compareVersions(version, recorded) <= 0) {
    throw new Error(
      `Bump version: ${name} manifest says ${version} but platforms/mobile/versions.json records ${recorded} as published — set both to ${nextPatchVersion(recorded)} or higher (Android refuses to install over an equal version).`,
    );
  }
  return { recorded, version };
}

/**
 * @param {string} file
 * @returns {Promise<Record<string, string>>}
 */
export async function loadPublishedVersions(file = VERSIONS_FILE) {
  if (!existsSync(file)) {
    throw new Error(`missing ${path.relative(ROOT_DIR, file)}: it records the last published mobile version of every extension.`);
  }
  let parsed;
  try {
    parsed = JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    throw new Error(`${path.relative(ROOT_DIR, file)} is not valid JSON: ${error.message}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${path.relative(ROOT_DIR, file)} must be an object mapping extension name to published version.`);
  }
  return parsed;
}


export const MOBILE_EXTENSIONS = [
  {
    id: 'gesture',
    name: 'mobile-gesture',
    zipFileName: 'mobile-gesture.zip',
    dir: path.join(ROOT_DIR, 'dist', 'mobile', 'gesture'),
    prebuild: 'node shared/scripts/build-platform.mjs --platform=mobile --app=gesture',
    includes: ['manifest.json', 'background', 'content', 'dist', 'icons', 'shared', 'ui', 'offscreen', 'types'],
    // The mobile build leaves the forum layout out of the bundle, so its sources must not ship either.
    excludes: new Set(['.DS_Store', 'Thumbs.db', 'node_modules', 'forum']),
  },
  {
    id: 'homepage',
    name: 'mobile-homepage',
    zipFileName: 'mobile-homepage.zip',
    dir: path.join(ROOT_DIR, 'dist', 'mobile', 'homepage'),
    prebuild: 'node shared/scripts/build-platform.mjs --platform=mobile --app=homepage',
    includes: ['manifest.json', 'src', 'assets'],
    excludes: new Set(['.DS_Store', 'Thumbs.db', 'node_modules']),
  },
  {
    id: 'session',
    name: 'mobile-session',
    zipFileName: 'mobile-session.zip',
    dir: path.join(ROOT_DIR, 'dist', 'mobile', 'session'),
    prebuild: 'node shared/scripts/build-platform.mjs --platform=mobile --app=session',
    includes: ['manifest.json', 'src', 'assets'],
    excludes: new Set(['.DS_Store', 'Thumbs.db', 'node_modules']),
  },
  {
    id: 'clipsync',
    name: 'mobile-clipsync',
    zipFileName: 'mobile-clipsync.zip',
    dir: path.join(ROOT_DIR, 'dist', 'mobile', 'clipsync'),
    prebuild: 'node shared/scripts/build-platform.mjs --platform=mobile --app=clipsync',
    includes: ['manifest.json', 'src'],
    excludes: new Set(['.DS_Store', 'Thumbs.db', 'node_modules']),
  },
];

// CI không bao giờ tự tạo khoá: khoá mới sẽ đổi ID. Máy local chỉ tạo khi extension chưa ghim ID.
async function resolveSigningKey(name, pins) {
  if (process.env.BROWSEZ_CRX_EPHEMERAL === '1') {
    const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    return { key: privateKey, source: 'khoá tạm (BROWSEZ_CRX_EPHEMERAL)', created: false, ephemeral: true };
  }
  const allowCreate = process.env.CI !== 'true' && !pins[name];
  return { ...(await loadSigningKey(name, { allowCreate })), ephemeral: false };
}

export async function buildMobilePackages(outDir = DEFAULT_OUT_DIR) {
  console.log('================================================================');
  console.log('📦 BROWSEZ MOBILE EXTENSIONS PACKAGER (ANDROID CHROMIUM)');
  console.log('================================================================');
  console.log(`Output Directory: ${outDir}\n`);

  await mkdir(outDir, { recursive: true });

  const results = [];
  const checksums = [];
  const manifest = [];
  const pins = await loadPinnedIds(PINNED_IDS_FILE);
  const publishedVersions = await loadPublishedVersions();
  const ephemeralBuild = process.env.BROWSEZ_CRX_EPHEMERAL === '1';
  const buildEnv = prebuildEnv(process.env, Math.floor(resolveBuildDate(ROOT_DIR).getTime() / 1000));

  for (const ext of MOBILE_EXTENSIONS) {
    console.log(`▶ Processing [${ext.name}]...`);

    if (ext.prebuild) {
      console.log(`  🔨 Running prebuild: ${ext.prebuild}`);
      execSync(ext.prebuild, { cwd: ROOT_DIR, stdio: 'inherit', env: buildEnv });
    }

    const { version } = JSON.parse(await readFile(path.join(ext.dir, 'manifest.json'), 'utf8'));
    try {
      assertVersionBumped(ext.id, version, publishedVersions, ext.id);
    } catch (error) {
      // BROWSEZ_CRX_EPHEMERAL builds are throwaway smoke tests (quality gate) and are never published.
      if (!ephemeralBuild) throw error;
      console.warn(`  ⚠ ${error.message}\n    (ephemeral smoke build: nothing is published, version gate skipped)`);
    }

    const zipPath = path.join(outDir, ext.zipFileName);
    if (existsSync(zipPath)) {
      await rm(zipPath, { force: true });
    }

    const packResult = await packZip({
      rootDir: ext.dir,
      zipPath,
      includes: ext.includes,
      excludes: ext.excludes,
    });

    // A zip without manifest.json is uninstallable, whatever else it holds.
    if (!packResult.names.includes('manifest.json')) {
      throw new Error(`${ext.name}: packaged zip has no manifest.json (includes: ${ext.includes.join(', ')})`);
    }

    const fileBuffer = await readFile(zipPath);
    const sha256 = crypto.createHash('sha256').update(fileBuffer).digest('hex');
    checksums.push(`${sha256}  ${ext.zipFileName}`);

    const crxFileName = ext.zipFileName.replace(/\.zip$/, '.crx');
    const crxPath = path.join(outDir, crxFileName);
    const signing = await resolveSigningKey(ext.name, pins);
    console.log(`  🔑 CRX key: ${signing.source}${signing.created ? ' (mới tạo, hãy sao lưu và ghim ID)' : ''}`);
    const crxResult = await packCrx({ zipPath, crxPath, privateKey: signing.key });
    if (!signing.ephemeral) assertPinnedId(ext.name, crxResult.extensionId, pins);
    const crxSha256 = crypto.createHash('sha256').update(await readFile(crxPath)).digest('hex');
    checksums.push(`${crxSha256}  ${crxFileName}`);

    manifest.push({
      name: ext.name,
      version,
      extensionId: crxResult.extensionId,
      zip: { file: ext.zipFileName, sha256, bytes: packResult.byteSize },
      crx: { file: crxFileName, sha256: crxSha256, bytes: crxResult.byteSize },
    });

    results.push({
      ...ext,
      zipPath,
      crxFileName,
      extensionId: crxResult.extensionId,
      byteSize: packResult.byteSize,
      entryCount: packResult.entryCount,
      sha256,
    });

    console.log(
      `  \x1b[32m✔ Built ${ext.zipFileName}\x1b[0m (${packResult.entryCount} entries, ${(packResult.byteSize / 1024).toFixed(1)} KB)`,
    );
    console.log(
      `  \x1b[32m✔ Built ${crxFileName}\x1b[0m (${(crxResult.byteSize / 1024).toFixed(1)} KB, id ${crxResult.extensionId})`,
    );
    console.log(`    SHA256: ${sha256}\n`);
  }

  // Write SHA256SUMS.txt
  const checksumPath = path.join(outDir, 'SHA256SUMS.txt');
  await writeFile(checksumPath, checksums.join('\n') + '\n', 'utf8');
  console.log(`✔ Generated checksums at: ${checksumPath}`);

  const releaseInfo = {
    commit: process.env.GITHUB_SHA ?? null,
    builtAt: resolveBuildDate(ROOT_DIR).toISOString(),
    extensions: manifest,
  };
  await writeFile(path.join(outDir, 'release.json'), JSON.stringify(releaseInfo, null, 2) + '\n', 'utf8');
  console.log('✔ Generated release.json');

  console.log('\n================================================================');
  console.log(`🎉 TẤT CẢ ${results.length} EXTENSION MOBILE ĐÃ ĐƯỢC ĐÓNG GÓI THÀNH CÔNG!`);
  console.log('================================================================');
  for (const res of results) {
    console.log(
      `- ${res.zipFileName.padEnd(22)}: ${(res.byteSize / 1024).toFixed(1).padStart(7)} KB (${res.entryCount} files) | ${res.crxFileName} id ${res.extensionId}`,
    );
  }

  return results;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const customOut = process.argv[2] ? path.resolve(process.argv[2]) : DEFAULT_OUT_DIR;
  buildMobilePackages(customOut).catch((err) => {
    console.error('Packaging failed:', err);
    process.exit(1);
  });
}
