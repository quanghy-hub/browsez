import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertVersionBumped,
  compareVersions,
  loadPublishedVersions,
  nextPatchVersion,
  prebuildEnv,
} from '../scripts/pack-mobile.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

test('compareVersions compares numeric dotted versions', () => {
  assert.equal(compareVersions('1.6.1', '1.6.1'), 0);
  assert.ok(compareVersions('1.6.2', '1.6.1') > 0);
  assert.ok(compareVersions('1.6.1', '1.6.2') < 0);
  assert.ok(compareVersions('1.10.0', '1.9.9') > 0);
  assert.ok(compareVersions('2', '1.99.99') > 0);
  assert.ok(compareVersions('1.6', '1.6.0') === 0);
});

test('nextPatchVersion suggests a version Android will install over', () => {
  assert.equal(nextPatchVersion('1.6.1'), '1.6.2');
  assert.equal(nextPatchVersion('1.6'), '1.6.1');
  assert.equal(nextPatchVersion('0.4.0'), '0.4.1');
});

test('assertVersionBumped rejects the same or an older version with a bump instruction', () => {
  const published = { gesture: '1.6.1' };

  let message = '';
  assert.throws(
    () => assertVersionBumped('gesture', '1.6.1', published, 'gesture'),
    (error) => {
      message = error.message;
      return true;
    }
  );
  assert.match(message, /Bump version: gesture manifest says 1\.6\.1/);
  assert.match(message, /versions\.json records 1\.6\.1/);
  assert.match(message, /set both to 1\.6\.2 or higher/);
  assert.equal(message.split('\n').length, 1, 'the instruction must stay on one line');

  assert.throws(() => assertVersionBumped('gesture', '1.6.0', published), /Bump version/);
  assert.throws(() => assertVersionBumped('homepage', '1.1.0', published), /missing from platforms\/mobile\/versions\.json/);

  assert.deepEqual(assertVersionBumped('gesture', '1.6.2', published), { recorded: '1.6.1', version: '1.6.2' });
  assert.deepEqual(assertVersionBumped('gesture', '1.7.0', published), { recorded: '1.6.1', version: '1.7.0' });
});

test('the recorded versions file exists, is valid JSON and covers every mobile extension', async () => {
  const versions = await loadPublishedVersions();
  for (const name of ['gesture', 'homepage', 'session']) {
    assert.equal(typeof versions[name], 'string', `${name} must be recorded in platforms/mobile/versions.json`);
    assert.match(versions[name], /^\d+(\.\d+)*$/, `${name} version must be numeric`);
  }
});

test('loadPublishedVersions rejects a missing or malformed map', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'browsez-versions-'));
  try {
    await assert.rejects(() => loadPublishedVersions(path.join(dir, 'nope.json')), /missing .*nope\.json/);

    const broken = path.join(dir, 'broken.json');
    writeFileSync(broken, '{ not json');
    await assert.rejects(() => loadPublishedVersions(broken), /not valid JSON/);

    const arrayFile = path.join(dir, 'array.json');
    writeFileSync(arrayFile, '["gesture"]');
    await assert.rejects(() => loadPublishedVersions(arrayFile), /must be an object/);

    const good = path.join(dir, 'good.json');
    writeFileSync(good, '{"gesture":"1.0.0"}');
    assert.deepEqual(await loadPublishedVersions(good), { gesture: '1.0.0' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the prebuild env carries only PATH, HOME, TMPDIR and SOURCE_DATE_EPOCH', () => {
  const env = prebuildEnv(
    {
      PATH: '/usr/bin',
      HOME: '/home/dev',
      TMPDIR: '/tmp',
      CI: 'true',
      GITHUB_SHA: 'deadbeef',
      BROWSEZ_CRX_KEY_MOBILE_GESTURE: 'super-secret-pem',
      BROWSEZ_CRX_KEY_DIR: '/home/dev/.config/browsez',
      npm_lifecycle_event: 'build:mobile',
    },
    1700000000
  );

  assert.deepEqual(env, {
    PATH: '/usr/bin',
    HOME: '/home/dev',
    TMPDIR: '/tmp',
    SOURCE_DATE_EPOCH: '1700000000',
  });
  assert.equal('BROWSEZ_CRX_KEY_MOBILE_GESTURE' in env, false);
  assert.equal('CI' in env, false);

  // An explicit SOURCE_DATE_EPOCH wins, other keys are still dropped.
  const withEpoch = prebuildEnv({ PATH: '/bin', SOURCE_DATE_EPOCH: '1234', BROWSEZ_CRX_KEY_MOBILE_GESTURE: 'x' }, 99);
  assert.deepEqual(withEpoch, { PATH: '/bin', SOURCE_DATE_EPOCH: '1234' });
});

test('pack-mobile.mjs never spreads process.env into the prebuild', () => {
  const source = readFileSync(path.join(repoRoot, 'shared', 'scripts', 'pack-mobile.mjs'), 'utf8');
  assert.equal(/^\s*\.\.\.process\.env/m.test(source), false, 'pack-mobile must not spread process.env into child builds');
  assert.match(source, /env: buildEnv/);
});
