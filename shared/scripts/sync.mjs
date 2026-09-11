#!/usr/bin/env node
/**
 * Shared Modules Distributor for browsez
 * Automatically distributes shared modules to consumer extensions in chromez and firefoxz.
 *
 * Usage:
 *   node scripts/sync.mjs
 *   node scripts/sync.mjs --verify
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SHARED_ROOT = path.resolve(__dirname, '..');

const CONFIG_PATH = path.resolve(__dirname, 'sync-config.json');
const isVerifyMode = process.argv.includes('--verify');

const BANNER_JS = '/* AUTO-GENERATED FROM browsez/shared - DO NOT EDIT DIRECTLY */\n';
const BANNER_CSS = '/* AUTO-GENERATED FROM browsez/shared - DO NOT EDIT DIRECTLY */\n';

function sha256(content) {
  return crypto.createHash('sha256').update(content).digest('hex');
}

function copyDirectory(srcDir, destDir) {
  if (!fs.existsSync(destDir)) {
    fs.mkdirSync(destDir, { recursive: true });
  }

  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  let copiedCount = 0;

  for (const entry of entries) {
    if (entry.name.endsWith(".test.js") || entry.name.endsWith(".test.mjs") || entry.name === "demo.html") continue;
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);

    if (entry.isDirectory()) {
      copiedCount += copyDirectory(srcPath, destPath);
    } else if (entry.isFile()) {
      let content = fs.readFileSync(srcPath, 'utf8');

      // Add auto-generated banner if not present
      if (entry.name.endsWith('.js') && !content.startsWith(BANNER_JS)) {
        content = BANNER_JS + content;
      } else if (entry.name.endsWith('.css') && !content.startsWith(BANNER_CSS)) {
        content = BANNER_CSS + content;
      }

      const contentHash = sha256(content);
      let needsWrite = true;

      if (fs.existsSync(destPath)) {
        const existingContent = fs.readFileSync(destPath, 'utf8');
        if (sha256(existingContent) === contentHash) {
          needsWrite = false;
        }
      }

      if (needsWrite) {
        fs.writeFileSync(destPath, content, 'utf8');
        copiedCount++;
      }
    }
  }

  return copiedCount;
}

function runSync() {
  console.log('🔄 [sync] Bắt đầu đồng bộ các plugin từ browsez/shared...');

  if (!fs.existsSync(CONFIG_PATH)) {
    console.error(`✘ Không tìm thấy file cấu hình: ${CONFIG_PATH}`);
    process.exit(1);
  }

  const config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  let totalFilesUpdated = 0;

  for (const mapping of config.mappings) {
    const srcModuleDir = path.resolve(SHARED_ROOT, mapping.module);
    if (!fs.existsSync(srcModuleDir)) {
      console.warn(`⚠ Bỏ qua module không tồn tại: ${mapping.module}`);
      continue;
    }

    console.log(`\n📦 Module: ${mapping.module}`);
    for (const targetRelPath of mapping.targets) {
      const destDir = path.resolve(SHARED_ROOT, targetRelPath);
      const updated = copyDirectory(srcModuleDir, destDir);
      console.log(`  ➔ ${targetRelPath} (${updated} file(s) cập nhật)`);
      totalFilesUpdated += updated;
    }
  }

  console.log(`\n✔ Hoàn thành đồng bộ! Tổng số file cập nhật: ${totalFilesUpdated}`);

  if (isVerifyMode) {
    console.log('\n🧪 [verify] Đang chạy kiểm thử xác minh trong các repo đích...');
    const testDirs = [
      { name: 'shared', dir: SHARED_ROOT, cmd: 'npm test' },
      // Chrome extensions
      { name: 'chromez/session', dir: path.resolve(SHARED_ROOT, '../chromez/session'), cmd: 'npm test' },
      { name: 'chromez/homepage', dir: path.resolve(SHARED_ROOT, '../chromez/homepage'), cmd: 'npm test' },
      { name: 'chromez/gesture', dir: path.resolve(SHARED_ROOT, '../chromez/gesture'), cmd: 'npm test' },
      { name: 'chromez/Reel', dir: path.resolve(SHARED_ROOT, '../chromez/Reel'), cmd: 'python3 -m unittest discover -s tests' },
      // Firefox extensions
      { name: 'firefoxz/homepage', dir: path.resolve(SHARED_ROOT, '../firefoxz/homepage'), cmd: 'npm test' },
      { name: 'firefoxz/gesture', dir: path.resolve(SHARED_ROOT, '../firefoxz/gesture'), cmd: 'npm test' },
      { name: 'firefoxz/session', dir: path.resolve(SHARED_ROOT, '../firefoxz/session'), cmd: 'npm test' },
    ];

    for (const item of testDirs) {
      if (fs.existsSync(item.dir)) {
        console.log(`\n▶ Đang test [${item.name}]...`);
        try {
          execSync(item.cmd, { cwd: item.dir, stdio: 'inherit' });
          console.log(`✔ [${item.name}] PASSED`);
        } catch (err) {
          console.error(`✘ [${item.name}] FAILED`);
          process.exit(1);
        }
      }
    }
    console.log('\n🎉 Toàn bộ test suites cả Chrome lẫn Firefox đều đạt 100%!');
  }
}

runSync();
