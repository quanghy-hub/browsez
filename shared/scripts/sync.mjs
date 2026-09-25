#!/usr/bin/env node
/**
 * Shared module synchronizer for standalone extension packages.
 *
 * `sync` copies shared sources into regular files/directories. `sync --verify`
 * is read-only and accepts targets that are symlinks to the shared source.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SHARED_ROOT = path.resolve(__dirname, '..');
const CONFIG_PATH = path.resolve(__dirname, 'sync-config.json');

function isSkipped(entryName) {
  return entryName.endsWith('.test.js') || entryName.endsWith('.test.mjs') || entryName === 'demo.html';
}

function isSameLocation(sourcePath, destinationPath) {
  try {
    return fs.realpathSync(sourcePath) === fs.realpathSync(destinationPath);
  } catch {
    return false;
  }
}

function ensureWritableDestination(destinationPath, sourceIsDirectory) {
  if (!fs.existsSync(destinationPath)) {
    fs.mkdirSync(path.dirname(destinationPath), { recursive: true });
    return;
  }

  const destinationStat = fs.lstatSync(destinationPath);
  if (destinationStat.isSymbolicLink()) {
    throw new Error(`Refusing to write through symlink target: ${destinationPath}`);
  }
  if (destinationStat.isDirectory() !== sourceIsDirectory) {
    throw new Error(`Source and destination types differ: ${destinationPath}`);
  }
}

function filesMatch(sourcePath, destinationPath) {
  if (!fs.existsSync(destinationPath)) return false;
  const destinationStat = fs.lstatSync(destinationPath);
  return destinationStat.isFile() && fs.readFileSync(sourcePath).equals(fs.readFileSync(destinationPath));
}

function syncDirectory(sourcePath, destinationPath) {
  if (!fs.existsSync(destinationPath)) {
    fs.mkdirSync(destinationPath, { recursive: true });
  }

  let updated = 0;
  for (const entry of fs.readdirSync(sourcePath, { withFileTypes: true })) {
    if (isSkipped(entry.name)) continue;
    updated += syncEntry(path.join(sourcePath, entry.name), path.join(destinationPath, entry.name));
  }
  return updated;
}

/**
 * Copy one shared file or directory to a regular destination. A target that
 * resolves to the source is already current and is intentionally left alone.
 */
export function syncEntry(sourcePath, destinationPath) {
  if (isSameLocation(sourcePath, destinationPath)) return 0;

  const sourceStat = fs.statSync(sourcePath);
  ensureWritableDestination(destinationPath, sourceStat.isDirectory());

  if (sourceStat.isDirectory()) {
    return syncDirectory(sourcePath, destinationPath);
  }

  if (filesMatch(sourcePath, destinationPath)) return 0;
  fs.copyFileSync(sourcePath, destinationPath);
  return 1;
}

function verifyDirectory(sourcePath, destinationPath, mismatches) {
  if (!fs.existsSync(destinationPath)) {
    mismatches.push(`${destinationPath} is missing`);
    return;
  }
  const destinationStat = fs.lstatSync(destinationPath);
  if (!destinationStat.isDirectory()) {
    mismatches.push(`${destinationPath} is not a directory`);
    return;
  }

  for (const entry of fs.readdirSync(sourcePath, { withFileTypes: true })) {
    if (isSkipped(entry.name)) continue;
    verifyEntry(path.join(sourcePath, entry.name), path.join(destinationPath, entry.name), mismatches);
  }
}

/**
 * Check one mapping without writing. Extra files in a target are ignored: only
 * files owned by the configured shared source are verified.
 */
export function verifyEntry(sourcePath, destinationPath, mismatches = []) {
  if (isSameLocation(sourcePath, destinationPath)) return mismatches;

  if (!fs.existsSync(destinationPath)) {
    mismatches.push(`${destinationPath} is missing`);
    return mismatches;
  }

  const sourceStat = fs.statSync(sourcePath);
  const destinationStat = fs.lstatSync(destinationPath);
  if (destinationStat.isSymbolicLink()) {
    mismatches.push(`${destinationPath} points to a different source`);
    return mismatches;
  }
  if (sourceStat.isDirectory()) {
    verifyDirectory(sourcePath, destinationPath, mismatches);
  } else if (!filesMatch(sourcePath, destinationPath)) {
    mismatches.push(`${destinationPath} differs from ${sourcePath}`);
  }
  return mismatches;
}

function readConfig(configPath = CONFIG_PATH) {
  if (!fs.existsSync(configPath)) {
    throw new Error(`Không tìm thấy file cấu hình: ${configPath}`);
  }
  return JSON.parse(fs.readFileSync(configPath, 'utf8'));
}

/**
 * Synchronize or verify every mapping. Verify mode is strictly read-only.
 */
export function runSync({ verify = false, configPath = CONFIG_PATH } = {}) {
  const config = readConfig(configPath);
  let updated = 0;
  const mismatches = [];

  console.log(`🔄 [sync] ${verify ? 'Đang kiểm tra' : 'Bắt đầu đồng bộ'} các module từ browsez/shared...`);
  for (const mapping of config.mappings) {
    const sourcePath = path.resolve(SHARED_ROOT, mapping.module);
    if (!fs.existsSync(sourcePath)) {
      const message = `Module không tồn tại: ${mapping.module}`;
      if (verify) mismatches.push(message);
      else console.warn(`⚠ ${message}`);
      continue;
    }

    console.log(`\n📦 Module: ${mapping.module}`);
    for (const targetRelPath of mapping.targets) {
      const destinationPath = path.resolve(SHARED_ROOT, targetRelPath);
      if (verify) {
        const targetMismatches = verifyEntry(sourcePath, destinationPath);
        if (targetMismatches.length) {
          mismatches.push(...targetMismatches);
          console.log(`  ✘ ${targetRelPath}`);
        } else {
          console.log(`  ✔ ${targetRelPath}`);
        }
      } else {
        const changed = syncEntry(sourcePath, destinationPath);
        updated += changed;
        console.log(`  ➔ ${targetRelPath} (${changed} file(s) cập nhật)`);
      }
    }
  }

  if (verify) {
    if (mismatches.length) {
      throw new Error(`Sync verification failed:\n- ${mismatches.join('\n- ')}`);
    }
    console.log('\n✔ Tất cả mapping shared đều khớp; không có file nào được ghi.');
    return { updated: 0, mismatches: [] };
  }

  console.log(`\n✔ Hoàn thành đồng bộ! Tổng số file cập nhật: ${updated}`);
  return { updated, mismatches: [] };
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  try {
    runSync({ verify: process.argv.includes('--verify') });
  } catch (error) {
    console.error(`✘ ${error.message}`);
    process.exitCode = 1;
  }
}
