import test from 'node:test';
import assert from 'node:assert/strict';
import {
  sanitizeHeaderValue,
  normalizeWorkerUrl,
  getEndpoints,
} from '../sync-core/client.js';

test('sanitizeHeaderValue: removes zero-width characters and normalizes Unicode', () => {
  assert.equal(sanitizeHeaderValue(''), '');
  assert.equal(sanitizeHeaderValue(null), '');
  assert.equal(sanitizeHeaderValue('  token123  '), 'token123');

  // Zero-width space, BOM
  const withZeroWidth = 'abc\u200Bdef\uFEFF123';
  assert.equal(sanitizeHeaderValue(withZeroWidth), 'abcdef123');

  // Non-ISO-8859-1 characters (e.g. Vietnamese accents) encoded safely
  const unicodeVal = 'tiếng-việt-123';
  const sanitized = sanitizeHeaderValue(unicodeVal);
  assert.ok(!/[^\x00-\xFF]/.test(sanitized));
  assert.equal(decodeURIComponent(sanitized), unicodeVal);
});

test('normalizeWorkerUrl: handles various formats and protocols', () => {
  assert.equal(normalizeWorkerUrl(''), '');
  assert.equal(normalizeWorkerUrl('   '), '');
  assert.equal(normalizeWorkerUrl('worker.example.com///'), 'https://worker.example.com');
  assert.equal(normalizeWorkerUrl('http://localhost:8787/'), 'http://localhost:8787');
  assert.equal(normalizeWorkerUrl('https://api.worker.dev'), 'https://api.worker.dev');
  assert.equal(normalizeWorkerUrl('http://sync.example.com'), '');
  assert.equal(normalizeWorkerUrl('https://user:pass@sync.example.com'), '');
  assert.equal(normalizeWorkerUrl('https://sync.example.com?x=1'), '');
  assert.equal(normalizeWorkerUrl('https://sync.example.com/#frag'), '');
  assert.equal(normalizeWorkerUrl('javascript:alert(1)'), '');
});

test('getEndpoints: formats state and backup endpoints correctly', () => {
  const endpoints = getEndpoints('https://sync.worker.dev', 'session');
  assert.equal(endpoints.state, 'https://sync.worker.dev/sync/session/state');
  assert.equal(endpoints.backup('slot-a'), 'https://sync.worker.dev/sync/session/backup/slot-a');
  assert.equal(endpoints.backup('../state'), '');
  assert.equal(getEndpoints('https://sync.worker.dev', '../evil').state, '');
});
