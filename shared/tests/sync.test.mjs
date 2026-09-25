import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { syncEntry, verifyEntry, runSync } from '../scripts/sync.mjs';

function makeFixture() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sync-test-'));
  const sharedDir = path.join(dir, 'shared');
  const appDir = path.join(dir, 'app');

  mkdirSync(sharedDir, { recursive: true });
  mkdirSync(appDir, { recursive: true });

  return { dir, sharedDir, appDir };
}

test('sync: syncEntry copies file and directory to destination', () => {
  const { dir, sharedDir, appDir } = makeFixture();
  try {
    const srcFile = path.join(sharedDir, 'file.txt');
    const destFile = path.join(appDir, 'file.txt');
    writeFileSync(srcFile, 'hello sync');

    const updated = syncEntry(srcFile, destFile);
    assert.equal(updated, 1);
    assert.equal(readFileSync(destFile, 'utf8'), 'hello sync');

    // No-op if file content matches
    assert.equal(syncEntry(srcFile, destFile), 0);

    // Sync directory
    const srcSubDir = path.join(sharedDir, 'sub');
    mkdirSync(srcSubDir);
    writeFileSync(path.join(srcSubDir, 'subfile.js'), 'console.log(1);');

    const destSubDir = path.join(appDir, 'sub');
    const dirUpdated = syncEntry(srcSubDir, destSubDir);
    assert.equal(dirUpdated, 1);
    assert.equal(readFileSync(path.join(destSubDir, 'subfile.js'), 'utf8'), 'console.log(1);');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('sync: verifyEntry accepts symlink pointing to source without modifying it', () => {
  const { dir, sharedDir, appDir } = makeFixture();
  try {
    const srcDir = path.join(sharedDir, 'module');
    mkdirSync(srcDir);
    writeFileSync(path.join(srcDir, 'index.js'), 'const a = 1;');

    const destLink = path.join(appDir, 'module');
    symlinkSync(srcDir, destLink, 'dir');

    // Verify should recognize symlink pointing to source and succeed
    const mismatches = verifyEntry(srcDir, destLink, []);
    assert.equal(mismatches.length, 0);

    // And syncEntry should leave the valid symlink alone
    assert.equal(syncEntry(srcDir, destLink), 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('sync: verifyEntry detects missing and mismatched files', () => {
  const { dir, sharedDir, appDir } = makeFixture();
  try {
    const srcFile = path.join(sharedDir, 'config.json');
    const destFile = path.join(appDir, 'config.json');
    writeFileSync(srcFile, '{"a":1}');

    // Missing
    const missingMismatches = verifyEntry(srcFile, destFile, []);
    assert.equal(missingMismatches.length, 1);
    assert.ok(missingMismatches[0].includes('is missing'));

    // Different content
    writeFileSync(destFile, '{"a":2}');
    const diffMismatches = verifyEntry(srcFile, destFile, []);
    assert.equal(diffMismatches.length, 1);
    assert.ok(diffMismatches[0].includes('differs from'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('sync: runSync with verify mode is strictly read-only', () => {
  const { dir, sharedDir, appDir } = makeFixture();
  try {
    const srcFile = path.join(sharedDir, 'sample.txt');
    const destFile = path.join(appDir, 'sample.txt');
    writeFileSync(srcFile, 'initial');

    const configPath = path.join(dir, 'test-sync-config.json');
    writeFileSync(
      configPath,
      JSON.stringify({
        mappings: [
          {
            module: path.relative(path.resolve('shared'), srcFile),
            targets: [path.relative(path.resolve('shared'), destFile)]
          }
        ]
      })
    );

    // Verify should throw on missing destination, not create it
    assert.throws(
      () => runSync({ verify: true, configPath }),
      /Sync verification failed/
    );
    assert.equal(readFileSync(srcFile, 'utf8'), 'initial');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
