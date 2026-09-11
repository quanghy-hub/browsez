import test from 'node:test';
import assert from 'node:assert/strict';
import { getFirefoxProfiles } from '../firefox-dev/installer.mjs';

test('firefox-dev: getFirefoxProfiles scans macOS Firefox profiles correctly', () => {
  const profiles = getFirefoxProfiles('all');
  assert.ok(Array.isArray(profiles));

  // If running on a dev machine with Firefox Developer Edition
  const devProfiles = getFirefoxProfiles('dev-edition');
  assert.ok(Array.isArray(devProfiles));

  for (const p of profiles) {
    assert.ok(typeof p.name === 'string');
    assert.ok(typeof p.path === 'string');
    assert.ok(typeof p.extensionsDir === 'string');
  }
});
