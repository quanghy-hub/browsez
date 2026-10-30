#!/usr/bin/env node
/**
 * Mobile Extensions Packaging Script for Android (Quetta, Kiwi, Lemur)
 *
 * Compiles bundles and creates Android-optimized zip + CRX3 packages for:
 *   - mobile-gesture.zip / .crx
 *   - mobile-homepage.zip / .crx
 *   - mobile-session.zip / .crx
 *
 * Each CRX is signed with its own private key kept outside the repo (BROWSEZ_CRX_KEY_DIR, default
 * ~/.config/browsez/<name>.pem; generated on first run). Same key = same extension ID.
 *
 * Output: dist-mobile/ (or custom directory passed as argv[2])
 */

import { execSync } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { packZip, resolveBuildDate } from './pack-zip.mjs';
import { loadOrCreateKey, packCrx } from './pack-crx.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..', '..');
const DEFAULT_OUT_DIR = path.join(ROOT_DIR, 'dist-mobile');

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
    excludes: new Set(['.DS_Store', 'Thumbs.db', 'node_modules']),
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

export async function buildMobilePackages(outDir = DEFAULT_OUT_DIR) {
  console.log('================================================================');
  console.log('📦 BROWSEZ MOBILE EXTENSIONS PACKAGER (ANDROID CHROMIUM)');
  console.log('================================================================');
  console.log(`Output Directory: ${outDir}\n`);

  await mkdir(outDir, { recursive: true });

  const results = [];
  const checksums = [];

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
    const { key, keyPath, created } = await loadOrCreateKey(ext.name);
    console.log(`  🔑 CRX key: ${keyPath}${created ? ' (mới tạo, hãy sao lưu)' : ''}`);
    const crxResult = await packCrx({ zipPath, crxPath, privateKey: key });
    checksums.push(`${crypto.createHash('sha256').update(await readFile(crxPath)).digest('hex')}  ${crxFileName}`);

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
