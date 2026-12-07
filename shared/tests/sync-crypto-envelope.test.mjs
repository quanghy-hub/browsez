// Envelope basics for the shared sync crypto module: roundtrip, IV reuse
// avoidance, tamper detection and local key reuse.
// The vm harness lives in sync-crypto-helpers.mjs.
import assert from "node:assert/strict";
import test from "node:test";
import { createCryptoHarness } from "./sync-crypto-helpers.mjs";

test("encrypt/decrypt roundtrip preserves the payload", async () => {
  const harness = createCryptoHarness();
  const payload = {
    sites: [
      {
        host: "example.com",
        sessions: [
          {
            name: "Admin",
            cookies: [{ name: "session", value: "secret-token" }],
          },
        ],
      },
    ],
    settings: { siteVolumes: { "quiet.example": 10 } },
  };

  const encrypted = await harness.call(
    `encryptSyncPayload(${JSON.stringify(payload)})`,
  );
  assert.ok(encrypted.startsWith("enc:v4:k."));

  const decrypted = await harness.call(
    `decryptSyncPayload(${JSON.stringify(encrypted)})`,
  );
  assert.deepEqual(JSON.parse(decrypted), payload);
});

test("encrypting the same payload twice produces different ciphertexts", async () => {
  const harness = createCryptoHarness();
  const payload = { sites: [{ host: "example.com" }] };

  const first = await harness.call(
    `encryptSyncPayload(${JSON.stringify(payload)})`,
  );
  const second = await harness.call(
    `encryptSyncPayload(${JSON.stringify(payload)})`,
  );
  assert.notEqual(first, second);
});

test("tampered ciphertexts fail to decrypt", async () => {
  const harness = createCryptoHarness();
  const encrypted = await harness.call(
    `encryptSyncPayload({ sites: [{ host: "example.com" }] })`,
  );

  const tampered = encrypted.slice(0, -4) + "AAAA";
  await assert.rejects(
    () => harness.call(`decryptSyncPayload(${JSON.stringify(tampered)})`),
    /Could not decrypt/,
  );

  await assert.rejects(
    () => harness.call("decryptSyncPayload('plain-text')"),
    /not encrypted with this key/,
  );
});

test("the encryption key is generated once and reused", async () => {
  const harness = createCryptoHarness();

  const first = await harness.call("getSyncEncryptionKey()");
  const second = await harness.call("getSyncEncryptionKey()");

  assert.equal(typeof first, "string");
  assert.ok(first.length >= 32);
  assert.equal(first, second);
  assert.equal(harness.localStore.syncEncryptionKey, first);
});
