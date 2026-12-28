import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeUrl,
  normalizeHost,
  normalizeExcludedHosts,
  isHttpUrl,
  isUsableTabUrl,
  permissionOriginsForHost,
  autoTitle
} from '../url-kit/index.js';
import '../url-kit/index.global.js';

test('url-kit ESM exports work as expected', () => {
  // normalizeUrl
  assert.equal(normalizeUrl('https://example.com/'), 'https://example.com/');
  assert.equal(normalizeUrl('  https://example.com/test  '), 'https://example.com/test');
  assert.equal(normalizeUrl('invalid-url'), '');
  assert.equal(normalizeUrl(''), '');
  assert.equal(normalizeUrl(null), '');

  // normalizeHost
  assert.equal(normalizeHost('google.com'), 'google.com');
  assert.equal(normalizeHost('GOOGLE.COM  '), 'google.com');
  assert.equal(normalizeHost('www.google.com'), 'google.com');
  assert.equal(normalizeHost('www.sub.google.com'), 'sub.google.com');
  assert.equal(normalizeHost('www.com'), 'www.com');
  assert.equal(normalizeHost('https://github.com/quanghy-hub/gesture'), 'github.com');
  assert.equal(normalizeHost('http://localhost:8080/popup.html?v=1'), '');
  assert.equal(normalizeHost('*.google.com'), 'google.com');
  assert.equal(normalizeHost('www.*.google.com'), '');
  assert.equal(normalizeHost('invalid_host'), '');
  assert.equal(normalizeHost('...'), '');
  assert.equal(normalizeHost(''), '');
  assert.equal(normalizeHost(null), '');

  // normalizeExcludedHosts
  assert.deepEqual(
    normalizeExcludedHosts(['google.com', 'www.google.com', '*.github.com', '', null, 'invalid']),
    ['google.com', 'github.com']
  );

  // isHttpUrl
  assert.equal(isHttpUrl('http://example.com'), true);
  assert.equal(isHttpUrl('https://example.com/page'), true);
  assert.equal(isHttpUrl('ftp://example.com'), false);
  assert.equal(isHttpUrl('chrome://settings'), false);
  assert.equal(isHttpUrl('javascript:alert(1)'), false);

  // isUsableTabUrl
  assert.equal(isUsableTabUrl('https://example.com'), true);
  assert.equal(isUsableTabUrl('file:///path/to/file.html'), true);
  assert.equal(isUsableTabUrl('chrome://settings'), false);
  assert.equal(isUsableTabUrl('about:blank'), false);

  // permissionOriginsForHost
  assert.deepEqual(permissionOriginsForHost('example.com'), [
    'http://example.com/*',
    'https://example.com/*'
  ]);
  assert.deepEqual(permissionOriginsForHost('*.example.com'), [
    'http://example.com/*',
    'https://example.com/*'
  ]);
  assert.deepEqual(permissionOriginsForHost(''), []);
  assert.deepEqual(permissionOriginsForHost('*'), []);
  assert.deepEqual(permissionOriginsForHost('example.com/*'), []);
  assert.deepEqual(permissionOriginsForHost('www.example.com'), [
    'http://www.example.com/*',
    'https://www.example.com/*',
  ]);

  // autoTitle
  assert.equal(autoTitle('https://www.google.com/search'), 'Google');
  assert.equal(autoTitle('https://github.com/repo'), 'Github');
});

test('url-kit globalThis.BrowsezUrl works identically', () => {
  const kit = globalThis.BrowsezUrl;
  assert.ok(kit, 'BrowsezUrl should be registered on globalThis');
  assert.equal(kit.normalizeHost('www.facebook.com'), 'facebook.com');
  assert.equal(kit.isHttpUrl('https://youtube.com'), true);
});
