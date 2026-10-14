#!/usr/bin/env node
/**
 * Shared Modules Symlinker for browsez
 * Replaces copied shared directories in consumer extensions with relative symlinks.
 *
 * Usage:
 *   node scripts/symlink.mjs          # Create symlinks
 *   node scripts/symlink.mjs --unlink # Restore regular directories via sync
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SHARED_ROOT = path.resolve(__dirname, '..');
const CONFIG_PATH = path.resolve(__dirname, 'sync-config.json');

const isUnlinkMode = process.argv.includes('--unlink');

async function runSymlink() {
  if (!fs.existsSync(CONFIG_PATH)) {
    console.error(`✘ Không tìm thấy file cấu hình: ${CONFIG_PATH}`);
    process.exit(1);
  }

  const config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));

  if (isUnlinkMode) {
    console.log('🔄 Đang gỡ bỏ symlink và khôi phục thư mục thông thường...');
    for (const mapping of config.mappings) {
      for (const targetRelPath of mapping.targets) {
        const destDir = path.resolve(SHARED_ROOT, targetRelPath);
        if (fs.existsSync(destDir)) {
          const lstat = fs.lstatSync(destDir);
          if (lstat.isSymbolicLink()) {
            fs.unlinkSync(destDir);
            console.log(`  ➔ Đã gỡ symlink: ${targetRelPath}`);
          }
        }
      }
    }
    console.log('Đang chạy sync để khôi phục file...');
    // sync.mjs only self-runs when invoked directly, so call its export.
    const { runSync } = await import('./sync.mjs');
    runSync();
    return;
  }

  console.log('🔗 [symlink] Bắt đầu chuyển đổi các module shared sang Symlink...');
  let symlinkCount = 0;

  for (const mapping of config.mappings) {
    const srcModuleDir = path.resolve(SHARED_ROOT, mapping.module);
    if (!fs.existsSync(srcModuleDir)) {
      console.warn(`⚠ Bỏ qua module không tồn tại: ${mapping.module}`);
      continue;
    }

    console.log(`\n📦 Module: ${mapping.module}`);
    for (const targetRelPath of mapping.targets) {
      const destDir = path.resolve(SHARED_ROOT, targetRelPath);
      const parentDir = path.dirname(destDir);

      if (!fs.existsSync(parentDir)) {
        fs.mkdirSync(parentDir, { recursive: true });
      }

      // Calculate relative path from parentDir to srcModuleDir
      const relativeSource = path.relative(parentDir, srcModuleDir);

      if (fs.existsSync(destDir)) {
        const lstat = fs.lstatSync(destDir);
        if (lstat.isSymbolicLink()) {
          const currentTarget = fs.readlinkSync(destDir);
          if (currentTarget === relativeSource) {
            console.log(`  ✔ Đã là symlink đúng: ${targetRelPath}`);
            continue;
          }
          fs.unlinkSync(destDir);
        } else {
          fs.rmSync(destDir, { recursive: true, force: true });
        }
      }

      const stat = fs.statSync(srcModuleDir);
      const symlinkType = stat.isDirectory() ? 'dir' : 'file';
      fs.symlinkSync(relativeSource, destDir, symlinkType);
      console.log(`  ➔ Linked ${targetRelPath} -> ${relativeSource}`);
      symlinkCount++;
    }
  }

  console.log(`\n🎉 Hoàn thành chuyển đổi! Đã tạo/cập nhật ${symlinkCount} symlink(s).`);
}

runSymlink().catch((error) => {
  console.error(`✘ ${error.message}`);
  process.exitCode = 1;
});
