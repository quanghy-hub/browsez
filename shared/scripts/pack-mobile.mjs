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

// Prebuilds get the same commit-based epoch as the zips, so a build step can stamp
// a deterministic time instead of `new Date()` (SHA256SUMS then stays stable).
const PREBUILD_ENV = {
  ...process.env,
  SOURCE_DATE_EPOCH: process.env.SOURCE_DATE_EPOCH ?? String(Math.floor(resolveBuildDate(ROOT_DIR).getTime() / 1000)),
};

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
    includes: ['manifest.json', 'src', 'assets', 'README.md'],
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

  for (const ext of MOBILE_EXTENSIONS) {
    console.log(`▶ Processing [${ext.name}]...`);

    if (ext.prebuild) {
      console.log(`  🔨 Running prebuild: ${ext.prebuild}`);
      execSync(ext.prebuild, { cwd: ROOT_DIR, stdio: 'inherit', env: PREBUILD_ENV });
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

    const { version } = JSON.parse(await readFile(path.join(ext.dir, 'manifest.json'), 'utf8'));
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
  console.log('🎉 TẤT CẢ 3 EXTENSION MOBILE ĐÃ ĐƯỢC ĐÓNG GÓI THÀNH CÔNG!');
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
