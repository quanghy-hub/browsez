import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';
import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { assertPinnedId, crxIdFromPublicKey, crxKeyEnvName, loadSigningKey } from '../scripts/pack-crx.mjs';

const newPem = () =>
  crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
const idOf = (key) =>
  crxIdFromPublicKey(crypto.createPublicKey(key).export({ type: 'spki', format: 'der' }));
const emptyDir = () => mkdtemp(path.join(os.tmpdir(), 'browsez-keys-'));

test('crxKeyEnvName: tên secret suy ra từ tên extension', () => {
  assert.equal(crxKeyEnvName('mobile-gesture'), 'BROWSEZ_CRX_KEY_MOBILE_GESTURE');
});

test('loadSigningKey: biến môi trường thắng file khoá', async () => {
  const dir = await emptyDir();
  const filePem = newPem();
  const envPem = newPem();
  await writeFile(path.join(dir, 'mobile-x.pem'), filePem);
  const loaded = await loadSigningKey('mobile-x', {
    env: { BROWSEZ_CRX_KEY_MOBILE_X: envPem },
    keyDir: dir,
  });
  assert.equal(idOf(loaded.key), idOf(crypto.createPrivateKey(envPem)));
  assert.notEqual(idOf(loaded.key), idOf(crypto.createPrivateKey(filePem)));
});

test('loadSigningKey: đọc file khoá sẵn có, không tạo lại', async () => {
  const dir = await emptyDir();
  const pem = newPem();
  await writeFile(path.join(dir, 'mobile-x.pem'), pem);
  const loaded = await loadSigningKey('mobile-x', { env: {}, keyDir: dir, allowCreate: true });
  assert.equal(loaded.created, false);
  assert.equal(idOf(loaded.key), idOf(crypto.createPrivateKey(pem)));
});

test('loadSigningKey: thiếu khoá thì báo lỗi, chỉ tạo khi allowCreate', async () => {
  const dir = await emptyDir();
  await assert.rejects(loadSigningKey('mobile-x', { env: {}, keyDir: dir }), /Thiếu khoá ký của mobile-x/);
  const created = await loadSigningKey('mobile-x', { env: {}, keyDir: dir, allowCreate: true });
  assert.equal(created.created, true);
  const again = await loadSigningKey('mobile-x', { env: {}, keyDir: dir });
  assert.equal(idOf(again.key), idOf(created.key));
});

test('assertPinnedId: chặn ID lệch hoặc chưa ghim', () => {
  const pins = { 'mobile-x': 'a'.repeat(32) };
  assert.doesNotThrow(() => assertPinnedId('mobile-x', 'a'.repeat(32), pins));
  assert.throws(() => assertPinnedId('mobile-x', 'b'.repeat(32), pins), /repo ghim/);
  assert.throws(() => assertPinnedId('mobile-y', 'b'.repeat(32), pins), /chưa ghim ID/);
});
