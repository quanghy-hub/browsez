import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkManifest, referencedFiles } from '../scripts/check-manifests.mjs';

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

test('wildcard resources only require their directory prefix', () => {
  const manifest = { web_accessible_resources: [{ resources: ['icons/*'] }] };
  withPackage('chromez/demo', manifest, ['icons/a.png'], (root, relPath) => {
    assert.deepEqual(checkManifest(relPath, { rootDir: root }).errors, []);
  });
  withPackage('chromez/demo', manifest, [], (root, relPath) => {
    assert.equal(checkManifest(relPath, { rootDir: root }).errors.length, 1);
  });
});
