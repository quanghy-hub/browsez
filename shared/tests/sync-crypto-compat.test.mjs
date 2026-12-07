// Backward compatibility for the shared sync crypto module: v1, v2, v3 and v4
// envelopes written by older builds, including the v4 AAD binding of the sync
// sequence and the profile.
// The vm harness lives in sync-crypto-helpers.mjs.
import assert from "node:assert/strict";
import test from "node:test";
import {
  createCryptoHarness,
  envelopeIterations,
  envelopeSalt,
  envelopeSeq,
} from "./sync-crypto-helpers.mjs";

test("v1 envelopes from older builds still decrypt", async () => {
  const harness = createCryptoHarness();
  const v1 = await harness.call(`(async () => {
    const sealed = await encryptWithRawKey(
      base64ToBytes(await getSyncEncryptionKey()),
      "legacy-v1",
    );
    return "enc:v1:" + bytesToBase64(sealed.iv) + "." + bytesToBase64(sealed.data);
  })()`);
  assert.equal(await harness.call(`decryptSyncPayload(${JSON.stringify(v1)})`), "legacy-v1");
});

test("v2 envelopes and 310k-iteration records from older builds keep working", async () => {
  const deviceA = createCryptoHarness();
  // An old-format record: no `iterations` field, 310k PBKDF2.
  const v2 = await deviceA.call(`(async () => {
    const record = await storePassphraseRecord("old pw", randomSalt(), 310000);
    const sealed = await encryptWithRawKey(base64ToBytes(record.key), "legacy-v2");
    return "enc:v2:" + record.salt + "." + bytesToBase64(sealed.iv) + "." + bytesToBase64(sealed.data);
  })()`);
  delete deviceA.localStore.syncPassphrase.iterations;
  delete deviceA.localStore.syncPassphrase.extraKeys;

  assert.equal(await deviceA.call(`decryptSyncPayload(${JSON.stringify(v2)})`), "legacy-v2");
  const verified = await deviceA.call(`setSyncPassphrase("old pw")`);
  assert.equal(verified.passphraseActive, true);
  // New writes keep the existing salt and its iteration count.
  const next = await deviceA.call(`encryptSyncPayload("{}")`);
  assert.equal(envelopeSalt(next), v2.slice("enc:v2:".length).split(".")[0]);
  assert.equal(envelopeIterations(next), 310000);

  // A second device adopts the old data, but not the sub-floor iteration
  // count: a cloud envelope cannot downgrade the local work factor.
  const deviceB = createCryptoHarness();
  await deviceB.call(`setSyncPassphrase("old pw")`);
  assert.equal(await deviceB.call(`decryptSyncPayload(${JSON.stringify(v2)})`), "legacy-v2");
  assert.equal(deviceB.localStore.syncPassphrase.iterations, 600000);
  // The weak derivation is kept as an extra key, so the old blob is still
  // readable here afterwards.
  assert.equal(await deviceB.call(`decryptSyncPayload(${JSON.stringify(v2)})`), "legacy-v2");
  assert.equal(
    Object.keys(deviceB.localStore.syncPassphrase.extraKeys).length,
    1,
  );
});

test("v3 envelopes written with the pre-v4 additional data still decrypt", async () => {
  const passphraseDevice = createCryptoHarness();
  const v3 = await passphraseDevice.call(`(async () => {
    const record = await storePassphraseRecord("pw", randomSalt(), 600000);
    const sealed = await encryptWithRawKey(
      base64ToBytes(record.key),
      "legacy-v3",
      syncAdditionalData("macos"),
    );
    return "enc:v3:p." + record.iterations + "." + record.salt + "." + bytesToBase64(sealed.iv) + "." + bytesToBase64(sealed.data);
  })()`);
  assert.equal(
    await passphraseDevice.call(`decryptSyncPayload(${JSON.stringify(v3)}, { profileId: "macos" })`),
    "legacy-v3",
  );
  // The profile binding of v3 still applies.
  await assert.rejects(
    () =>
      passphraseDevice.call(
        `decryptSyncPayload(${JSON.stringify(v3)}, { profileId: "mobile" })`,
      ),
    /Could not decrypt/,
  );
  // New writes moved on to v4.
  const next = await passphraseDevice.call(
    `encryptSyncPayload("next", { profileId: "macos" })`,
  );
  assert.ok(next.startsWith("enc:v4:p."));

  // Local-key v3 envelopes keep working too.
  const localDevice = createCryptoHarness();
  const v3k = await localDevice.call(`(async () => {
    const sealed = await encryptWithRawKey(
      base64ToBytes(await getSyncEncryptionKey()),
      "legacy-v3k",
      syncAdditionalData("macos"),
    );
    return "enc:v3:k." + bytesToBase64(sealed.iv) + "." + bytesToBase64(sealed.data);
  })()`);
  assert.equal(
    await localDevice.call(`decryptSyncPayload(${JSON.stringify(v3k)}, { profileId: "macos" })`),
    "legacy-v3k",
  );
});

test("v4 envelopes bind the sync sequence and the profile into the additional data", async () => {
  const harness = createCryptoHarness();
  await harness.call(`setSyncPassphrase("pw", "reset")`);
  const payload = JSON.stringify({ sites: [], syncSeq: 7 });
  const envelope = await harness.call(
    `encryptSyncPayload(${JSON.stringify(payload)}, { profileId: "macos" })`,
  );
  assert.ok(envelope.startsWith("enc:v4:p."));
  const parts = envelope.split(".");
  assert.equal(parts.length, 6);
  assert.equal(envelopeSeq(envelope), 7);

  assert.equal(
    await harness.call(`decryptSyncPayload(${JSON.stringify(envelope)}, { profileId: "macos" })`),
    payload,
  );
  // The caller may state the sequence it already synced.
  assert.equal(
    await harness.call(
      `decryptSyncPayload(${JSON.stringify(envelope)}, { profileId: "macos", syncSeq: 7 })`,
    ),
    payload,
  );

  // A v4 blob must not be readable with the pre-v4 additional data: rewriting
  // it as a v3 envelope (which drops the sequence from the AAD) fails.
  const asV3 = `enc:v3:p.${parts[1]}.${parts[2]}.${parts[4]}.${parts[5]}`;
  await assert.rejects(
    () => harness.call(`decryptSyncPayload(${JSON.stringify(asV3)}, { profileId: "macos" })`),
    /Could not decrypt/,
  );

  // The server cannot raise the sequence of a blob it replayed.
  const bumped = `enc:v4:p.${parts[1]}.${parts[2]}.8.${parts[4]}.${parts[5]}`;
  await assert.rejects(
    () => harness.call(`decryptSyncPayload(${JSON.stringify(bumped)}, { profileId: "macos" })`),
    /Could not decrypt/,
  );

  // A caller that knows the profile is already past this sequence refuses the
  // blob before touching a key.
  await assert.rejects(
    () =>
      harness.call(
        `decryptSyncPayload(${JSON.stringify(envelope)}, { profileId: "macos", syncSeq: 8 })`,
      ),
    /older than this device's last sync/,
  );
});
