import test from 'node:test';
import assert from 'node:assert/strict';
import { extApi, isFirefox, isChromium, getExtensionUrl } from '../browser-compat/index.js';

test('browser-compat: environment detection and fallback', () => {
  assert.equal(typeof isFirefox, 'boolean');
  assert.equal(typeof isChromium, 'boolean');
  assert.equal(isFirefox !== isChromium, true);

  // In Node environment, extApi is null without mocks
  assert.equal(extApi, null);
  assert.equal(getExtensionUrl('icons/icon.png'), 'icons/icon.png');
});
