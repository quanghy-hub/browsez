#!/usr/bin/env node
/**
 * Duplicate-file check (read-only, except with --update).
 *
 * Finds groups of byte-identical regular files in the working tree: tracked files
 * plus untracked files that git does not ignore. Symlinks, empty files and the
 * sync-config targets are skipped. A target is a deliberate copy, and
 * `sync:verify` keeps it identical to its source.
 *
 * duplicate-allowlist.json lists the files in the duplicate groups that existed
 * when it was last written. The check fails only when a group contains a file
 * that is not listed, so existing duplicates can be removed over time without
 * turning the quality gate red.
 *
 * Usage:
 *   node shared/scripts/check-duplicates.mjs           # check (used by CI)
 *   node shared/scripts/check-duplicates.mjs --update  # rewrite the allowlist
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const SCRIPTS_DIR = path.dirname(__filename);
const SHARED_ROOT = path.resolve(SCRIPTS_DIR, '..');
const ROOT_DIR = path.resolve(SHARED_ROOT, '..');
const SYNC_CONFIG_PATH = path.join(SCRIPTS_DIR, 'sync-config.json');
const ALLOWLIST_PATH = path.join(SCRIPTS_DIR, 'duplicate-allowlist.json');

function compareText(a, b) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function toRepoPath(absPath) {
  return path.relative(ROOT_DIR, absPath).split(path.sep).join('/');
}

function syncTargets() {
  const config = JSON.parse(fs.readFileSync(SYNC_CONFIG_PATH, 'utf8'));
  // Targets are relative to shared/, the same way sync.mjs resolves them.
  return config.mappings.flatMap((mapping) =>
    mapping.targets.map((target) => toRepoPath(path.resolve(SHARED_ROOT, target))),
  );
}

function isSyncTarget(relPath, targets) {
  return targets.some((target) => relPath === target || relPath.startsWith(`${target}/`));
}

function candidateFiles() {
  const output = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd: ROOT_DIR,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  });
  return output.split('\0').filter(Boolean);
}

/** Returns the duplicate groups: arrays of repo-relative paths with identical bytes. */
function findDuplicateGroups() {
  const targets = syncTargets();
  const byDigest = new Map();

  for (const relPath of candidateFiles()) {
    if (isSyncTarget(relPath, targets)) continue;

    const absPath = path.join(ROOT_DIR, relPath);
    let stat;
    try {
      stat = fs.lstatSync(absPath);
    } catch {
      continue; // Tracked but deleted from the working tree.
    }
    if (!stat.isFile() || stat.size === 0) continue;

    const digest = createHash('sha256').update(fs.readFileSync(absPath)).digest('hex');
    if (!byDigest.has(digest)) byDigest.set(digest, []);
    byDigest.get(digest).push(relPath);
  }

  return [...byDigest.values()]
    .filter((group) => group.length > 1)
    .map((group) => group.sort(compareText))
    .sort((a, b) => compareText(a[0], b[0]));
}

function readAllowlist() {
  if (!fs.existsSync(ALLOWLIST_PATH)) return new Set();
  return new Set(JSON.parse(fs.readFileSync(ALLOWLIST_PATH, 'utf8')).files ?? []);
}

function main() {
  const groups = findDuplicateGroups();

  if (process.argv.includes('--update')) {
    const files = [...new Set(groups.flat())].sort(compareText);
    const data = {
      note: 'Files in byte-identical groups outside sync-config. Regenerate with: node shared/scripts/check-duplicates.mjs --update',
      files,
    };
    fs.writeFileSync(ALLOWLIST_PATH, `${JSON.stringify(data, null, 4)}\n`);
    console.log(`✔ Recorded ${files.length} file(s) in ${groups.length} duplicate group(s).`);
    return 0;
  }

  const allowed = readAllowlist();
  const newGroups = groups.filter((group) => group.some((file) => !allowed.has(file)));
  if (newGroups.length) {
    console.error(`✘ ${newGroups.length} new group(s) of byte-identical files:`);
    for (const group of newGroups) console.error(`  - ${group.join(' = ')}`);
    console.error(
      'Remove the duplicate. If it is intentional, review it and run: npm run check:duplicates -- --update',
    );
    return 1;
  }

  console.log(`✔ No new duplicate files (${groups.length} known group(s) in the allowlist).`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  process.exitCode = main();
}
