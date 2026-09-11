import test from 'node:test';
import assert from 'node:assert/strict';
import {
  sanitizeHeaderValue,
  normalizeWorkerUrl,
  getEndpoints,
} from '../sync-core/client.js';
import {
  encryptData,
  decryptData,
} from '../sync-core/crypto.js';
import {
  normalizeTombstones,
  mergeTombstones,
  mergeCollectionsLWW,
} from '../sync-core/conflict.js';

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
});

test('getEndpoints: formats state and backup endpoints correctly', () => {
  const endpoints = getEndpoints('https://sync.worker.dev', 'session');
  assert.equal(endpoints.state, 'https://sync.worker.dev/sync/session/state');
  assert.equal(endpoints.backup('slot-a'), 'https://sync.worker.dev/sync/session/backup/slot-a');
});

test('crypto: encryptData and decryptData roundtrip with PBKDF2 + AES-GCM', async () => {
  const payload = {
    user: 'huy',
    tokens: [1, 2, 3],
    meta: { site: 'example.com', volume: 150 },
  };
  const passphrase = 'SuperSecretPassphrase#2026';

  const envelope = await encryptData(payload, passphrase);
  assert.equal(envelope.version, 2);
  assert.ok(typeof envelope.salt === 'string' && envelope.salt.length > 0);
  assert.ok(typeof envelope.iv === 'string' && envelope.iv.length > 0);
  assert.ok(typeof envelope.ciphertext === 'string' && envelope.ciphertext.length > 0);

  // Successful decryption
  const decrypted = await decryptData(envelope, passphrase);
  assert.deepEqual(decrypted, payload);

  // Wrong passphrase should fail
  await assert.rejects(
    () => decryptData(envelope, 'WrongPassphrase'),
    /Decryption failed/
  );
});

test('conflict: normalizeTombstones and mergeTombstones', () => {
  const now = 1700000000000;
  const raw = {
    deletedA: now - 1000,
    deletedOld: now - (35 * 24 * 60 * 60 * 1000), // > 30 days old
    invalidTime: 'not-a-number',
  };

  const normalized = normalizeTombstones(raw, 30 * 24 * 60 * 60 * 1000, now);
  assert.equal(normalized.deletedA, now - 1000);
  assert.equal(normalized.deletedOld, undefined);
  assert.equal(normalized.invalidTime, undefined);

  const mapB = {
    deletedA: now - 500, // Newer deletion time
    deletedB: now - 2000,
  };

  const merged = mergeTombstones(normalized, mapB, 30 * 24 * 60 * 60 * 1000, now);
  assert.equal(merged.deletedA, now - 500);
  assert.equal(merged.deletedB, now - 2000);
});

test('conflict: mergeCollectionsLWW resolves Last-Write-Wins and honors tombstones', () => {
  const now = Date.now();
  const localItems = [
    { id: 'item-1', name: 'Item 1 (Local New)', updated_at: now - 50 },
    { id: 'item-2', name: 'Item 2 (Local Old)', updated_at: now - 150 },
    { id: 'item-deleted', name: 'Item Deleted', updated_at: now - 200 },
  ];

  const remoteItems = [
    { id: 'item-1', name: 'Item 1 (Remote Old)', updated_at: now - 100 },
    { id: 'item-2', name: 'Item 2 (Remote New)', updated_at: now - 20 },
    { id: 'item-3', name: 'Item 3 (Remote Only)', updated_at: now - 80 },
  ];

  const tombstones = {
    'item-deleted': now - 100, // Deletion timestamp (now-100) > item-deleted.updated_at (now-200)
  };

  const result = mergeCollectionsLWW(localItems, remoteItems, tombstones);
  const map = new Map(result.mergedItems.map(it => [it.id, it]));

  // item-1: local (200) wins over remote (150)
  assert.equal(map.get('item-1')?.name, 'Item 1 (Local New)');

  // item-2: remote (250) wins over local (100)
  assert.equal(map.get('item-2')?.name, 'Item 2 (Remote New)');

  // item-3: remote item retained
  assert.equal(map.get('item-3')?.name, 'Item 3 (Remote Only)');

  // item-deleted: dropped because updated_at (50) <= tombstone (100)
  assert.equal(map.has('item-deleted'), false);
});
