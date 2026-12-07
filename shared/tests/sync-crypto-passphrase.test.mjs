// Passphrase lifecycle for the shared sync crypto module: first-device
// adoption, wrong passphrase, verify/reset, decrypt without the passphrase,
// clearing and reset rotation.
// The vm harness lives in sync-crypto-helpers.mjs.
import assert from "node:assert/strict";
import test from "node:test";
import {
  createCryptoHarness,
  envelopeIterations,
  envelopeSalt,
  envelopeSeq,
} from "./sync-crypto-helpers.mjs";

test("a passphrase set on the first device produces v4 envelopes that a new device can adopt", async () => {
  const deviceA = createCryptoHarness();

  // No local record yet, so the passphrase parks as pending...
  const setup = await deviceA.call(`setSyncPassphrase("correct horse")`);
  assert.equal(setup.passphraseActive, false);
  assert.equal(setup.pending, true);

  // ...and the first push promotes it into a full record.
  const encrypted = await deviceA.call(
    `encryptSyncPayload(JSON.stringify({ sites: [] }))`,
  );
  const stateA = await deviceA.call("getSyncCryptoState()");
  assert.equal(stateA.passphraseActive, true);
  assert.ok(encrypted.startsWith("enc:v4:p."));
  assert.equal(envelopeIterations(encrypted), 600000);
  // The payload carried no syncSeq, so the envelope binds sequence 0.
  assert.equal(envelopeSeq(encrypted), 0);

  // Device B knows only the Worker creds and the same passphrase.
  const deviceB = createCryptoHarness();
  const pending = await deviceB.call(`setSyncPassphrase("correct horse")`);
  assert.equal(pending.passphraseActive, false);
  assert.equal(pending.pending, true);

  const decrypted = await deviceB.call(
    `decryptSyncPayload(${JSON.stringify(encrypted)})`,
  );
  assert.equal(decrypted, JSON.stringify({ sites: [] }));

  // Adoption persisted the record, so pushes on B now use A's salt and
  // A can read them back without re-entering anything.
  const state = await deviceB.call("getSyncCryptoState()");
  assert.equal(state.passphraseActive, true);
  assert.equal(state.pending, false);

  const fromB = await deviceB.call(
    `encryptSyncPayload(JSON.stringify({ sites: [{ host: "b.example" }] }))`,
  );
  assert.equal(envelopeSalt(fromB), envelopeSalt(encrypted));
  const roundTrip = await deviceA.call(
    `decryptSyncPayload(${JSON.stringify(fromB)})`,
  );
  assert.equal(roundTrip, JSON.stringify({ sites: [{ host: "b.example" }] }));
});

test("a wrong passphrase is rejected during adoption", async () => {
  const deviceA = createCryptoHarness();
  await deviceA.call(`setSyncPassphrase("right", "reset")`);
  const encrypted = await deviceA.call(`encryptSyncPayload("{}")`);

  const deviceB = createCryptoHarness();
  await deviceB.call(`setSyncPassphrase("wrong")`);
  await assert.rejects(
    () => deviceB.call(`decryptSyncPayload(${JSON.stringify(encrypted)})`),
    /Incorrect sync passphrase/,
  );

  // The pending passphrase stays pending; entering the right one recovers.
  const retry = await deviceB.call(`setSyncPassphrase("right")`);
  assert.equal(retry.pending, true);
  const decrypted = await deviceB.call(
    `decryptSyncPayload(${JSON.stringify(encrypted)})`,
  );
  assert.equal(decrypted, "{}");
});

test("an existing passphrase can be verified without data, and reset rotates the salt", async () => {
  const harness = createCryptoHarness();
  await harness.call(`setSyncPassphrase("pw-one", "reset")`);
  const before = await harness.call("getSyncCryptoState()");
  assert.equal(before.passphraseActive, true);

  // Re-entering the same passphrase verifies against the check blob.
  const again = await harness.call(`setSyncPassphrase("pw-one")`);
  assert.equal(again.passphraseActive, true);

  const firstEnvelope = await harness.call(`encryptSyncPayload("{}")`);

  // Rotating forces a fresh key material set.
  const rotated = await harness.call(`setSyncPassphrase("pw-two", "reset")`);
  assert.equal(rotated.passphraseActive, true);
  const secondEnvelope = await harness.call(`encryptSyncPayload("{}")`);
  assert.notEqual(envelopeSalt(firstEnvelope), envelopeSalt(secondEnvelope));
});

test("passphrase payloads cannot be decrypted without the passphrase", async () => {
  const deviceA = createCryptoHarness();
  await deviceA.call(`setSyncPassphrase("pw", "reset")`);
  const encrypted = await deviceA.call(`encryptSyncPayload("secret")`);

  const deviceB = createCryptoHarness();
  await assert.rejects(
    () => deviceB.call(`decryptSyncPayload(${JSON.stringify(encrypted)})`),
    /protected by a sync passphrase/,
  );
});

test("clearing the passphrase falls back to the local key and keeps it", async () => {
  const harness = createCryptoHarness();
  const localKey = await harness.call("getSyncEncryptionKey()");
  await harness.call(`setSyncPassphrase("pw", "reset")`);
  await harness.call("clearSyncPassphrase()");

  const state = await harness.call("getSyncCryptoState()");
  assert.equal(state.passphraseActive, false);
  // Deleting the local key would strand everything it encrypted.
  assert.equal(harness.localStore.syncEncryptionKey, localKey);

  const encrypted = await harness.call(`encryptSyncPayload("{}")`);
  assert.ok(encrypted.startsWith("enc:v4:k."));
  assert.equal(await harness.call(`decryptSyncPayload(${JSON.stringify(encrypted)})`), "{}");
});

test("an explicit reset drops the keys the previous passphrase produced", async () => {
  const harness = createCryptoHarness();
  await harness.call(`setSyncPassphrase("old pw", "reset")`);
  const before = await harness.call(`encryptSyncPayload("from old", { profileId: "macos" })`);

  // Another device's salt is remembered as an extra key while it is useful.
  const peer = createCryptoHarness();
  await peer.call(`setSyncPassphrase("old pw", "reset")`);
  const peerBlob = await peer.call(`encryptSyncPayload("peer", { profileId: "macos" })`);
  assert.equal(
    await harness.call(`decryptSyncPayload(${JSON.stringify(peerBlob)}, { profileId: "macos" })`),
    "peer",
  );
  assert.equal(Object.keys(harness.localStore.syncPassphrase.extraKeys).length, 1);

  await harness.call(`setSyncPassphrase("new pw", "reset")`);
  // Rotation must not leave a key that still opens the old blobs.
  assert.equal(Object.keys(harness.localStore.syncPassphrase.extraKeys).length, 0);
  await assert.rejects(
    () => harness.call(`decryptSyncPayload(${JSON.stringify(before)}, { profileId: "macos" })`),
    /different sync passphrase/,
  );
  await assert.rejects(
    () => harness.call(`decryptSyncPayload(${JSON.stringify(peerBlob)}, { profileId: "macos" })`),
    /different sync passphrase/,
  );

  // The new salt is the one used for writes.
  const after = await harness.call(`encryptSyncPayload("from new", { profileId: "macos" })`);
  assert.notEqual(envelopeSalt(after), envelopeSalt(before));
});
