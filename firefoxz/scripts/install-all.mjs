#!/usr/bin/env node
/**
 * All-In-One Firefox Extensions Installer
 * Builds and installs all 4 extensions into Firefox Developer Edition on macOS.
 *
 * Usage:
 *   node scripts/install-all.mjs
 *   node scripts/install-all.mjs --profile all
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildAndInstallExtension } from '../../shared/firefox-dev/installer.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FIREFOXZ_ROOT = path.resolve(__dirname, '..');

const isAllProfiles = process.argv.includes('--profile') && process.argv[process.argv.indexOf('--profile') + 1] === 'all';
const profileFilter = isAllProfiles ? 'all' : 'dev-edition';

console.log(`\n======================================================`);
console.log(`🦊 BROWSEZ FIREFOX SUITE INSTALLER (macOS)`);
console.log(`Target Profiles: ${profileFilter}`);
console.log(`======================================================`);

const apps = [
  {
    name: 'homepage',
    rootDir: path.join(FIREFOXZ_ROOT, 'homepage')
  },
  {
    name: 'gesture',
    rootDir: path.join(FIREFOXZ_ROOT, 'gesture'),
    preBuild: 'node scripts/build.js'
  },
  {
    name: 'session',
    rootDir: path.join(FIREFOXZ_ROOT, 'session')
  },
  {
    name: 'reel',
    rootDir: path.join(FIREFOXZ_ROOT, 'reel'),
    nativeHost: {
      name: 'com.best.ytdlp',
      description: 'Reel Native Messaging Host for Firefox',
      scriptPath: path.join(FIREFOXZ_ROOT, 'reel', 'host', 'yt_dlp_host.py')
    }
  }
];

const results = [];

for (const app of apps) {
  try {
    const res = buildAndInstallExtension({
      rootDir: app.rootDir,
      preBuild: app.preBuild,
      profileFilter,
      nativeHost: app.nativeHost
    });
    results.push({ ...app, success: true, ...res });
  } catch (error) {
    console.error(`\x1b[31m✘ Lỗi cài đặt [${app.name}]:\x1b[0m`, error.message);
    results.push({ ...app, success: false, error: error.message });
  }
}

console.log(`\n======================================================`);
console.log(`📊 BÁO CÁO CÀI ĐẶT TOÀN BỘ EXTENSION`);
console.log(`======================================================`);
for (const r of results) {
  if (r.success) {
    console.log(`  ✅ [${r.name}] -> Cài đặt thành công (${r.installedCount} profiles)`);
  } else {
    console.log(`  ❌ [${r.name}] -> Thất bại: ${r.error}`);
  }
}
console.log(`======================================================\n`);
