import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkAllManifests, checkManifest, manifestPathsFrom, referencedFiles, MANIFEST_PATHS } from '../scripts/check-manifests.mjs';
import { APP_PLATFORMS } from '../scripts/platform-apps.mjs';

function withPackage(relDir, manifest, files, run) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'browsez-manifest-'));
  try {
    const packageDir = path.join(root, relDir);
    mkdirSync(packageDir, { recursive: true });
    writeFileSync(path.join(packageDir, 'manifest.json'), JSON.stringify(manifest));
    for (const file of files) {
      mkdirSync(path.dirname(path.join(packageDir, file)), { recursive: true });
      writeFileSync(path.join(packageDir, file), '');
    }
    run(root, `${relDir}/manifest.json`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('referencedFiles collects icons, popup, background, content scripts and resources', () => {
  const refs = referencedFiles({
    icons: { 16: 'icons/16.png' },
    action: { default_popup: 'popup.html', default_icon: 'icons/a.png' },
    background: { service_worker: 'sw.js', scripts: ['bg.js'] },
    content_scripts: [{ js: ['c.js'], css: ['c.css'] }],
    web_accessible_resources: [{ resources: ['icons/*'] }],
    chrome_url_overrides: { newtab: 'newtab.html' },
    declarative_net_request: { rule_resources: [{ path: 'rules.json' }] }
  });
  assert.deepEqual(refs.sort(), [
    'bg.js',
    'c.css',
    'c.js',
    'icons/*',
    'icons/16.png',
    'icons/a.png',
    'newtab.html',
    'popup.html',
    'rules.json',
    'sw.js'
  ]);
});

test('checkManifest reports missing icons but tolerates unbuilt dist bundles', () => {
  const manifest = {
    icons: { 16: 'icons/16.png' },
    content_scripts: [{ js: ['dist/bundle.js'] }]
  };
  withPackage('chromez/demo', manifest, [], (root, relPath) => {
    const result = checkManifest(relPath, { rootDir: root });
    assert.deepEqual(result.errors, [`${relPath}: referenced file is missing: icons/16.png`]);
    assert.equal(result.skipped.length, 1);

    const strict = checkManifest(relPath, { rootDir: root, requireBuilt: true });
    assert.equal(strict.errors.length, 2);
  });
});

test('checkManifest enforces Firefox 128 for MAIN-world content scripts and data collection keys', () => {
  const manifest = {
    browser_specific_settings: { gecko: { id: 'demo@example', strict_min_version: '109.0' } },
    content_scripts: [{ js: ['page.js'], world: 'MAIN' }]
  };
  withPackage('firefoxz/demo', manifest, ['page.js'], (root, relPath) => {
    const { errors } = checkManifest(relPath, { rootDir: root });
    assert.equal(errors.length, 2);
    assert.match(errors.join('\n'), /data_collection_permissions/);
    assert.match(errors.join('\n'), />= 128\.0 \(found 109\.0\)/);
  });

  const fixed = {
    browser_specific_settings: {
      gecko: { id: 'demo@example', strict_min_version: '128.0', data_collection_permissions: { required: ['none'] } }
    },
    content_scripts: [{ js: ['page.js'], world: 'MAIN' }]
  };
  withPackage('firefoxz/demo', fixed, ['page.js'], (root, relPath) => {
    assert.deepEqual(checkManifest(relPath, { rootDir: root }).errors, []);
  });
});

test('wildcard resources must match at least one real file', () => {
  const manifest = { web_accessible_resources: [{ resources: ['icons/*'] }] };
  withPackage('chromez/demo', manifest, ['icons/a.png'], (root, relPath) => {
    assert.deepEqual(checkManifest(relPath, { rootDir: root }).errors, []);
  });
  withPackage('chromez/demo', manifest, [], (root, relPath) => {
    assert.equal(checkManifest(relPath, { rootDir: root }).errors.length, 1);
  });
});

test('a wildcard with an existing but empty folder is still an error', () => {
  // The forum folder was dropped from the mobile build while `content/forum/*` stayed
  // in the manifest and the prefix folder happened to exist: installable, broken.
  const manifest = { web_accessible_resources: [{ resources: ['content/forum/*'] }] };
  const root = mkdtempSync(path.join(os.tmpdir(), 'browsez-manifest-wild-'));
  try {
    const packageDir = path.join(root, 'chromez', 'demo');
    mkdirSync(path.join(packageDir, 'content', 'forum'), { recursive: true });
    writeFileSync(path.join(packageDir, 'manifest.json'), JSON.stringify(manifest));
    const { errors } = checkManifest(path.join('chromez', 'demo', 'manifest.json'), { rootDir: root });
    assert.deepEqual(errors, [`chromez/demo/manifest.json: referenced file is missing: content/forum/*`]);

    writeFileSync(path.join(packageDir, 'content', 'forum', 'layout.js'), '');
    assert.deepEqual(checkManifest(path.join('chromez', 'demo', 'manifest.json'), { rootDir: root }).errors, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('manifest paths are derived from APP_PLATFORMS, not hardcoded', () => {
  const expected = Object.entries(APP_PLATFORMS).flatMap(([app, platforms]) =>
    platforms.map((platform) => `dist/${platform}/${app}/manifest.json`)
  );
  assert.deepEqual(MANIFEST_PATHS, expected.sort());
  assert.equal(MANIFEST_PATHS.length, 14);

  // A new app or platform shows up without editing the checker.
  assert.deepEqual(manifestPathsFrom({ demo: ['chromez', 'mobile'] }), [
    'dist/chromez/demo/manifest.json',
    'dist/mobile/demo/manifest.json'
  ]);
  assert.throws(() => manifestPathsFrom({ demo: [] }), /lists no platforms/);
  assert.throws(() => manifestPathsFrom({ demo: [''] }), /invalid platform entry/);
  assert.throws(() => manifestPathsFrom({ demo: ['chromez', 'chromez'] }), /duplicate manifest path/);
});

test('checkAllManifests fails when the derived count drifts from APP_PLATFORMS', () => {
  const { errors } = checkAllManifests({ rootDir: os.tmpdir() });
  // Every manifest is missing in an empty root, but the count gate must be clean here.
  assert.equal(errors.filter((error) => error.includes('manifest path list is out of sync')).length, 0);
  assert.equal(errors.length, MANIFEST_PATHS.length);
});

test('a platform manifest may not silently drop a base permission', () => {
  const base = { manifest_version: 3, permissions: ['storage', 'offscreen'] };
  const root = mkdtempSync(path.join(os.tmpdir(), 'browsez-manifest-perm-'));
  try {
    const appDir = path.join(root, 'shared', 'apps', 'demo');
    mkdirSync(appDir, { recursive: true });
    writeFileSync(path.join(appDir, 'manifest.json'), JSON.stringify(base));
    const gestureBaseDir = path.join(root, 'shared', 'apps', 'gesture');
    mkdirSync(gestureBaseDir, { recursive: true });
    writeFileSync(path.join(gestureBaseDir, 'manifest.json'), JSON.stringify(base));

    // APP_PLATFORMS does not know "demo", so the check is inert for foreign apps.
    const pkgDir = path.join(root, 'dist', 'chromez', 'demo');
    mkdirSync(pkgDir, { recursive: true });
    writeFileSync(path.join(pkgDir, 'manifest.json'), JSON.stringify({ permissions: ['storage'] }));
    assert.deepEqual(checkManifest('dist/chromez/demo/manifest.json', { rootDir: root }).errors, []);

    // The real app does know it: dropping a permission must be declared.
    const realPkgDir = path.join(root, 'dist', 'chromez', 'gesture');
    mkdirSync(realPkgDir, { recursive: true });
    writeFileSync(path.join(realPkgDir, 'manifest.json'), JSON.stringify({ permissions: ['storage'] }));
    const platformDir = path.join(root, 'platforms', 'chromez', 'gesture');
    mkdirSync(platformDir, { recursive: true });
    writeFileSync(path.join(platformDir, 'platform.json'), JSON.stringify({ removedPermissions: [] }));
    const dropped = checkManifest('dist/chromez/gesture/manifest.json', { rootDir: root }).errors;
    assert.ok(dropped.length > 0);
    assert.match(dropped.join('\n'), /permission "offscreen" from shared\/apps\/gesture\/manifest\.json is missing/);
    assert.match(dropped.join('\n'), /removedPermissions/);

    writeFileSync(
      path.join(platformDir, 'platform.json'),
      JSON.stringify({ removedPermissions: ['offscreen', 'unlimitedStorage', 'downloads', 'scripting', 'clipboardWrite'] })
    );
    assert.deepEqual(checkManifest('dist/chromez/gesture/manifest.json', { rootDir: root }).errors, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
