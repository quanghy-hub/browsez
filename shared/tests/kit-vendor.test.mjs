/**
 * Guards the single-source rule for the shared code directories.
 *
 * Kits (foundation-kit, popup-kit, url-kit, toast-kit, storage-kit, test-kit) and
 * the other shared dirs (media-detector, offscreen-runtime, pacs-core, sync-core)
 * live once in shared/<name>/. Apps must not vendor
 * copies again: build-platform.mjs copies them in via KIT_TARGETS and
 * SHARED_DIR_TARGETS (shared/scripts/platform-apps.mjs). A vendored copy
 * silently forks shared code, which is what this file prevents.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  APP_PLATFORMS,
  KIT_NAMES,
  KIT_TARGETS,
  SHARED_DIR_NAMES,
  SHARED_DIR_TARGETS,
} from '../scripts/platform-apps.mjs';
import { copyKitsForApp, copySharedDirsForApp } from '../scripts/kit-copy.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Every directory under dir whose name ends in "-kit" (i.e. matches **\/*-kit). */
function findKitDirs(dir) {
  return findDirsNamed(dir, (name) => name.endsWith('-kit'));
}

/** Every directory under dir whose name is one of names (e.g. sync-core). */
function findDirsNamed(dir, matches) {
  const found = [];
  if (!fs.existsSync(dir)) return found;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const full = path.join(dir, entry.name);
    if (matches(entry.name)) found.push(path.relative(REPO_ROOT, full));
    found.push(...findDirsNamed(full, matches));
  }
  return found.sort();
}

/** Relative file list of a directory, for comparing a copy against its source. */
function listFiles(dir) {
  const files = [];
  const walk = (current, prefix) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(path.join(current, entry.name), rel);
      else files.push(rel);
    }
  };
  walk(dir, '');
  return files.sort();
}

test('kits are not vendored into apps: no shared/apps/**/**-kit directory exists', () => {
  const offenders = findKitDirs(path.join(REPO_ROOT, 'shared', 'apps'));
  assert.deepEqual(
    offenders,
    [],
    `vendored kit copies found (edit shared/<kit>/ instead and add the app to KIT_TARGETS): ${offenders.join(', ')}`
  );
});

test('shared dirs are not vendored into apps: no shared/apps/**/<shared dir> directory exists', () => {
  const offenders = findDirsNamed(path.join(REPO_ROOT, 'shared', 'apps'), (name) => SHARED_DIR_NAMES.includes(name));
  assert.deepEqual(
    offenders,
    [],
    `vendored shared dir copies found (edit the matching shared/<dir>/ instead and add the app to SHARED_DIR_TARGETS): ${offenders.join(', ')}`
  );
});

test('KIT_TARGETS covers every app and only lists real kits', () => {
  for (const app of Object.keys(APP_PLATFORMS)) {
    assert.ok(KIT_TARGETS[app], `platform-apps.mjs: KIT_TARGETS is missing app "${app}"`);
  }
  for (const [app, targets] of Object.entries(KIT_TARGETS)) {
    assert.ok(APP_PLATFORMS[app], `platform-apps.mjs: KIT_TARGETS lists unknown app "${app}"`);
    for (const [kit, target] of Object.entries(targets)) {
      assert.ok(KIT_NAMES.includes(kit), `platform-apps.mjs: KIT_TARGETS.${app} lists unknown kit "${kit}"`);
      assert.ok(fs.existsSync(path.join(REPO_ROOT, 'shared', kit)), `missing canonical kit shared/${kit}`);
      assert.ok(!path.isAbsolute(target), `KIT_TARGETS.${app}.${kit} must be app-relative`);
    }
  }
  for (const kit of KIT_NAMES) {
    assert.ok(fs.existsSync(path.join(REPO_ROOT, 'shared', kit)), `missing canonical kit shared/${kit}`);
  }
});

test('SHARED_DIR_TARGETS covers every app and only lists real shared dirs', () => {
  for (const app of Object.keys(APP_PLATFORMS)) {
    assert.ok(SHARED_DIR_TARGETS[app], `platform-apps.mjs: SHARED_DIR_TARGETS is missing app "${app}"`);
  }
  for (const [app, targets] of Object.entries(SHARED_DIR_TARGETS)) {
    assert.ok(APP_PLATFORMS[app], `platform-apps.mjs: SHARED_DIR_TARGETS lists unknown app "${app}"`);
    for (const [name, target] of Object.entries(targets)) {
      assert.ok(
        SHARED_DIR_NAMES.includes(name),
        `platform-apps.mjs: SHARED_DIR_TARGETS.${app} lists unknown shared dir "${name}"`
      );
      assert.ok(fs.existsSync(path.join(REPO_ROOT, 'shared', name)), `missing canonical shared dir shared/${name}`);
      assert.ok(!path.isAbsolute(target), `SHARED_DIR_TARGETS.${app}.${name} must be app-relative`);
    }
  }
  for (const name of SHARED_DIR_NAMES) {
    assert.ok(fs.existsSync(path.join(REPO_ROOT, 'shared', name)), `missing canonical shared dir shared/${name}`);
  }
  // Every app that loads sync code copies sync-core from shared/sync-core/.
  for (const app of ['gesture', 'homepage', 'session', 'pacs']) {
    assert.equal(SHARED_DIR_TARGETS[app]['sync-core'], app === 'gesture' ? 'shared/sync-core' : 'src/shared/sync-core');
  }
  // The other shared dirs keep the exact paths their vendored copies had, so
  // importScripts(), manifest entries and test loaders need no edits.
  const EXPECTED_TARGETS = {
    'offscreen-runtime': { gesture: 'shared/offscreen-runtime', session: 'src/shared/offscreen-runtime', pacs: 'src/shared/offscreen-runtime' },
    'pacs-core': { pacs: 'src/shared/pacs-core', session: 'src/shared/pacs-core' },
    'media-detector': { reel: 'popup/media-detector' },
  };
  for (const [name, byApp] of Object.entries(EXPECTED_TARGETS)) {
    assert.ok(SHARED_DIR_NAMES.includes(name), `SHARED_DIR_NAMES is missing "${name}"`);
    for (const [app, target] of Object.entries(byApp)) {
      assert.equal(SHARED_DIR_TARGETS[app][name], target, `SHARED_DIR_TARGETS.${app}.${name} must be ${target}`);
    }
  }
});

test('copySharedDirsForApp copies every shared dir an app lists, byte-identical to shared/<dir>/', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'browsez-kit-vendor-'));
  try {
    for (const [app, targets] of Object.entries(SHARED_DIR_TARGETS)) {
      const outDir = path.join(tmp, 'dist', 'chromez', app);
      fs.mkdirSync(outDir, { recursive: true });

      const copied = copySharedDirsForApp(app, outDir);
      assert.deepEqual(copied.map((entry) => entry.sharedDir).sort(), Object.keys(targets).sort());

      for (const [name, target] of Object.entries(targets)) {
        const dest = path.join(outDir, target);
        assert.ok(fs.existsSync(dest), `copySharedDirsForApp did not create ${app}/${target}`);
        const source = path.join(REPO_ROOT, 'shared', name);
        // Kits/shared dirs ship without *.md (docs never ship in dist).
        assert.deepEqual(listFiles(dest), listFiles(source).filter((f) => !f.endsWith('.md')), `${app}/${target} file list differs from shared/${name}`);
        for (const file of listFiles(dest)) {
          assert.equal(
            fs.readFileSync(path.join(dest, file), 'utf8'),
            fs.readFileSync(path.join(source, file), 'utf8'),
            `${app}/${target}/${file} differs from shared/${name}/${file}`
          );
        }
      }
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('copyKitsForApp copies the four kits pacs actually uses, byte-identical to shared/<kit>/', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'browsez-kit-vendor-'));
  try {
    const outDir = path.join(tmp, 'dist', 'firefoxz', 'pacs');
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'manifest.json'), '{}\n');

    const pacsKits = ['foundation-kit', 'popup-kit', 'ui-kit', 'url-kit'];
    const copied = copyKitsForApp('pacs', outDir);
    assert.equal(copied.length, pacsKits.length);
    assert.deepEqual(copied.map((entry) => entry.kit).sort(), [...pacsKits].sort());

    for (const kit of pacsKits) {
      const dest = path.join(outDir, 'src', 'shared', kit);
      assert.ok(fs.existsSync(dest), `copyKitsForApp did not create src/shared/${kit}`);
      assert.deepEqual(listFiles(dest), listFiles(path.join(REPO_ROOT, 'shared', kit)).filter((f) => !f.endsWith('.md')));
      for (const file of listFiles(dest)) {
        const actual = fs.readFileSync(path.join(dest, file), 'utf8');
        const expected = fs.readFileSync(path.join(REPO_ROOT, 'shared', kit, file), 'utf8');
        assert.equal(actual, expected, `src/shared/${kit}/${file} differs from shared/${kit}/${file}`);
      }
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('copySharedDirsForApp copies sync-core for pacs, byte-identical to shared/sync-core/', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'browsez-kit-vendor-'));
  try {
    const outDir = path.join(tmp, 'dist', 'firefoxz', 'pacs');
    fs.mkdirSync(outDir, { recursive: true });
    // A re-added vendored copy must not survive the build.
    fs.mkdirSync(path.join(outDir, 'src', 'shared', 'sync-core'), { recursive: true });
    fs.writeFileSync(path.join(outDir, 'src', 'shared', 'sync-core', 'stale.js'), '// vendored leftover\n');

    const copied = copySharedDirsForApp('pacs', outDir);
    assert.ok(
      copied.some((entry) => entry.sharedDir === 'sync-core'),
      'copySharedDirsForApp did not copy sync-core'
    );

    const dest = path.join(outDir, 'src', 'shared', 'sync-core');
    assert.ok(fs.existsSync(path.join(dest, 'crypto.global.js')), 'copySharedDirsForApp did not copy crypto.global.js');
    assert.ok(!fs.existsSync(path.join(dest, 'stale.js')), 'stale files must not survive the copy');
    assert.deepEqual(listFiles(dest), listFiles(path.join(REPO_ROOT, 'shared', 'sync-core')).filter((f) => !f.endsWith('.md')));
    for (const file of listFiles(dest)) {
      const actual = fs.readFileSync(path.join(dest, file), 'utf8');
      const expected = fs.readFileSync(path.join(REPO_ROOT, 'shared', 'sync-core', file), 'utf8');
      assert.equal(actual, expected, `src/shared/sync-core/${file} differs from shared/sync-core/${file}`);
    }

    // Gesture keeps sync-core at shared/sync-core (its importScripts/popup paths).
    const gestureOut = path.join(tmp, 'dist', 'chromez', 'gesture');
    fs.mkdirSync(gestureOut, { recursive: true });
    copySharedDirsForApp('gesture', gestureOut);
    assert.ok(fs.existsSync(path.join(gestureOut, 'shared', 'sync-core', 'client.global.js')));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('copyKitsForApp replaces a stale kit and rejects an unknown app', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'browsez-kit-vendor-'));
  try {
    const outDir = path.join(tmp, 'dist', 'chromez', 'reel');
    const stale = path.join(outDir, 'shared', 'toast-kit');
    fs.mkdirSync(stale, { recursive: true });
    fs.writeFileSync(path.join(stale, 'stale.js'), '// vendored leftover\n');

    const copied = copyKitsForApp('reel', outDir);
    assert.deepEqual(
      copied.map((entry) => entry.target).sort(),
      ['popup/foundation-kit', 'popup/popup-kit', 'popup/ui-kit', 'popup/url-kit', 'shared/toast-kit']
    );
    assert.ok(!fs.existsSync(path.join(stale, 'stale.js')), 'stale files must not survive the copy');
    assert.ok(fs.existsSync(path.join(outDir, 'popup', 'url-kit', 'index.js')));
    assert.ok(fs.existsSync(path.join(outDir, 'shared', 'toast-kit', 'index.js')));

    assert.throws(() => copyKitsForApp('nope', outDir), /no entry for app "nope"/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
