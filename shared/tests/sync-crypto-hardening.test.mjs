// Hardening of the shared sync crypto module: iteration floor, adoption
// envelope cap, extra-key cap and cleanup, profile binding, no local key
// creation on decrypt, and the push-first adoption rules.
// The vm harness lives in sync-crypto-helpers.mjs.
import assert from "node:assert/strict";
import test from "node:test";
import {
  countPassphraseDerivations,
  createCryptoHarness,
  envelopeIterations,
  envelopeSalt,
  junkPassphraseEnvelope,
} from "./sync-crypto-helpers.mjs";

test("a downgraded iteration count from the cloud is floored on adoption", async () => {
  const attacker = createCryptoHarness();
  // 100001 rounds is inside the accepted window but far below the floor.
  const downgraded = await attacker.call(`(async () => {
    const salt = randomSalt();
    const key = await derivePassphraseKey("pw", salt, 100001);
    const raw = new Uint8Array(await crypto.subtle.exportKey("raw", key));
    const sealed = await encryptWithRawKey(raw, "weak", syncV4AdditionalData("macos", 0));
    return "enc:v4:p.100001." + bytesToBase64(salt) + ".0." + bytesToBase64(sealed.iv) + "." + bytesToBase64(sealed.data);
  })()`);
  assert.equal(envelopeIterations(downgraded), 100001);

  const device = createCryptoHarness();
  await device.call(`setSyncPassphrase("pw")`);
  const remoteProfiles = { macos: { encrypted: downgraded } };
  const pushed = await device.call(
    `encryptSyncPayload("fresh", { profileId: "mobile", syncSeq: 4, remoteProfiles: ${JSON.stringify(remoteProfiles)} })`,
  );

  // The stored record keeps the floor, and so does the envelope it advertises.
  assert.equal(device.localStore.syncPassphrase.iterations, 600000);
  assert.equal(envelopeIterations(pushed), 600000);
  // A sub-floor salt is not reused for writes either.
  assert.notEqual(envelopeSalt(pushed), envelopeSalt(downgraded));
  // The blob written with the weak count is still readable here.
  assert.equal(
    await device.call(`decryptSyncPayload(${JSON.stringify(downgraded)}, { profileId: "macos" })`),
    "weak",
  );

  // Counts above the cap are rejected outright.
  const tooHigh = downgraded.replace(".100001.", ".6000000.");
  await assert.rejects(
    () => device.call(`decryptSyncPayload(${JSON.stringify(tooHigh)}, { profileId: "macos" })`),
    /malformed/,
  );
});

test("adoption tries at most 8 cloud envelopes and stops at the first success", async () => {
  const flooded = createCryptoHarness();
  await flooded.call(`setSyncPassphrase("pw")`);
  const derivations = countPassphraseDerivations(flooded);
  const remoteProfiles = {};
  for (let index = 0; index < 50; index += 1) {
    remoteProfiles[`profile-${index}`] = { encrypted: junkPassphraseEnvelope() };
  }
  await assert.rejects(
    () =>
      flooded.call(
        `encryptSyncPayload("x", { profileId: "macos", remoteProfiles: ${JSON.stringify(remoteProfiles)} })`,
      ),
    /does not open the existing cloud data/,
  );
  assert.equal(derivations(), 8);

  // A usable envelope first: the remaining ones are never derived.
  const source = createCryptoHarness();
  await source.call(`setSyncPassphrase("pw", "reset")`);
  const good = await source.call(
    `encryptSyncPayload("good", { profileId: "macos", syncSeq: 3 })`,
  );
  const mixed = { macos: { encrypted: good } };
  for (let index = 0; index < 40; index += 1) {
    mixed[`junk-${index}`] = { encrypted: junkPassphraseEnvelope() };
  }
  const adopter = createCryptoHarness();
  await adopter.call(`setSyncPassphrase("pw")`);
  const adopterDerivations = countPassphraseDerivations(adopter);
  const adopted = await adopter.call(
    `encryptSyncPayload("adopted", { profileId: "mobile", syncSeq: 4, remoteProfiles: ${JSON.stringify(mixed)} })`,
  );
  assert.equal(adopterDerivations(), 1);
  assert.equal(envelopeSalt(adopted), envelopeSalt(good));
});

test("extra keys are capped at the 3 newest", async () => {
  const device = createCryptoHarness();
  await device.call(`setSyncPassphrase("shared pw", "reset")`);

  // Four devices created their own salts with the same passphrase.
  const blobs = [];
  for (let index = 0; index < 4; index += 1) {
    const peer = createCryptoHarness();
    await peer.call(`setSyncPassphrase("shared pw", "reset")`);
    blobs.push(
      await peer.call(`encryptSyncPayload("peer ${index}", { profileId: "macos" })`),
    );
  }

  // Each pull remembers the salt it opened, newest last.
  for (const blob of blobs) {
    await device.call(`decryptSyncPayload(${JSON.stringify(blob)}, { profileId: "macos" })`);
  }
  const extraKeys = device.localStore.syncPassphrase.extraKeys;
  assert.equal(Object.keys(extraKeys).length, 3);

  // After a restart only the three newest salts are still stored.
  device.clearSessionStore();
  assert.equal(
    await device.call(`decryptSyncPayload(${JSON.stringify(blobs[3])}, { profileId: "macos" })`),
    "peer 3",
  );
  await assert.rejects(
    () => device.call(`decryptSyncPayload(${JSON.stringify(blobs[0])}, { profileId: "macos" })`),
    /different sync passphrase/,
  );
});

test("clearing the passphrase drops the extra keys it accumulated", async () => {
  const device = createCryptoHarness();
  await device.call(`setSyncPassphrase("pw", "reset")`);
  const peer = createCryptoHarness();
  await peer.call(`setSyncPassphrase("pw", "reset")`);
  const peerBlob = await peer.call(`encryptSyncPayload("peer", { profileId: "macos" })`);
  await device.call(`decryptSyncPayload(${JSON.stringify(peerBlob)}, { profileId: "macos" })`);
  assert.equal(Object.keys(device.localStore.syncPassphrase.extraKeys).length, 1);

  await device.call("clearSyncPassphrase()");
  assert.equal(device.localStore.syncPassphrase, undefined);
  await assert.rejects(
    () => device.call(`decryptSyncPayload(${JSON.stringify(peerBlob)}, { profileId: "macos" })`),
    /protected by a sync passphrase/,
  );
});

test("envelopes are bound to their profile", async () => {
  const harness = createCryptoHarness();
  await harness.call(`setSyncPassphrase("pw", "reset")`);
  const macos = await harness.call(`encryptSyncPayload("{}", { profileId: "macos" })`);
  assert.equal(
    await harness.call(`decryptSyncPayload(${JSON.stringify(macos)}, { profileId: "macos" })`),
    "{}",
  );
  await assert.rejects(
    () => harness.call(`decryptSyncPayload(${JSON.stringify(macos)}, { profileId: "mobile" })`),
    /corrupted or tampered/,
  );
});

test("decrypting never creates a local key", async () => {
  const deviceA = createCryptoHarness();
  const encrypted = await deviceA.call(`encryptSyncPayload("{}")`);

  const deviceB = createCryptoHarness();
  await assert.rejects(
    () => deviceB.call(`decryptSyncPayload(${JSON.stringify(encrypted)})`),
    /another device's local key/,
  );
  assert.equal(deviceB.localStore.syncEncryptionKey, undefined);
});

test("a device with only a pending passphrase adopts the cloud salt when it pushes first", async () => {
  const deviceA = createCryptoHarness();
  await deviceA.call(`setSyncPassphrase("shared pw")`);
  const fromA = await deviceA.call(`encryptSyncPayload("a", { profileId: "macos" })`);

  // Device B pushes a different profile before it ever pulled.
  const deviceB = createCryptoHarness();
  await deviceB.call(`setSyncPassphrase("shared pw")`);
  const remoteProfiles = { macos: { encrypted: fromA } };
  const fromB = await deviceB.call(
    `encryptSyncPayload("b", { profileId: "mobile", remoteProfiles: ${JSON.stringify(remoteProfiles)} })`,
  );
  assert.equal(envelopeSalt(fromB), envelopeSalt(fromA));
  assert.equal(
    await deviceA.call(`decryptSyncPayload(${JSON.stringify(fromB)}, { profileId: "mobile" })`),
    "b",
  );

  // A wrong passphrase must not start a divergent salt.
  const deviceC = createCryptoHarness();
  await deviceC.call(`setSyncPassphrase("typo pw")`);
  await assert.rejects(
    () =>
      deviceC.call(
        `encryptSyncPayload("c", { profileId: "window", remoteProfiles: ${JSON.stringify(remoteProfiles)} })`,
      ),
    /does not open the existing cloud data/,
  );
});

test("a device without a passphrase refuses to push over passphrase data", async () => {
  const deviceA = createCryptoHarness();
  await deviceA.call(`setSyncPassphrase("pw", "reset")`);
  const fromA = await deviceA.call(`encryptSyncPayload("a", { profileId: "macos" })`);

  const fresh = createCryptoHarness();
  await assert.rejects(
    () =>
      fresh.call(
        `encryptSyncPayload("x", { profileId: "macos", remoteProfiles: { macos: { encrypted: ${JSON.stringify(fromA)} } } })`,
      ),
    /protected by a sync passphrase/,
  );
});

test("salts created separately with the same passphrase are both readable", async () => {
  // Two devices that each started their own salt (older builds did this).
  const deviceA = createCryptoHarness();
  await deviceA.call(`setSyncPassphrase("same pw", "reset")`);
  const deviceB = createCryptoHarness();
  await deviceB.call(`setSyncPassphrase("same pw", "reset")`);
  const fromB = await deviceB.call(`encryptSyncPayload("from b", { profileId: "mobile" })`);

  // After a browser restart A no longer has the passphrase text.
  deviceA.clearSessionStore();
  await assert.rejects(
    () => deviceA.call(`decryptSyncPayload(${JSON.stringify(fromB)}, { profileId: "mobile" })`),
    /different sync passphrase/,
  );

  // Re-entering the passphrase must not lock A out: it verifies against
  // A's record and then opens B's salt too.
  const again = await deviceA.call(`setSyncPassphrase("same pw")`);
  assert.equal(again.passphraseActive, true);
  assert.equal(
    await deviceA.call(`decryptSyncPayload(${JSON.stringify(fromB)}, { profileId: "mobile" })`),
    "from b",
  );

  // B's salt is remembered, so it keeps working after another restart.
  deviceA.clearSessionStore();
  assert.equal(
    await deviceA.call(`decryptSyncPayload(${JSON.stringify(fromB)}, { profileId: "mobile" })`),
    "from b",
  );
});

test("a passphrase rotated on another device is adopted on pull", async () => {
  const deviceA = createCryptoHarness();
  await deviceA.call(`setSyncPassphrase("first", "reset")`);
  const deviceB = createCryptoHarness();
  await deviceB.call(`setSyncPassphrase("second", "reset")`);
  const rotated = await deviceB.call(`encryptSyncPayload("rotated")`);

  deviceA.clearSessionStore();
  const pending = await deviceA.call(`setSyncPassphrase("second")`);
  assert.equal(pending.pending, true);
  assert.equal(await deviceA.call(`decryptSyncPayload(${JSON.stringify(rotated)})`), "rotated");
  const next = await deviceA.call(`encryptSyncPayload("{}")`);
  assert.equal(envelopeSalt(next), envelopeSalt(rotated));
});

test("hasSyncEncryptionKey counts pending/cached session passphrases and envelope parser enforces lengths", async () => {
  const device = createCryptoHarness();
  assert.equal(await device.call("hasSyncEncryptionKey()"), false);
  await device.call(`setSyncPassphrase("pending-pw")`);
  assert.equal(await device.call("hasSyncEncryptionKey()"), true);
  assert.throws(
    () => device.call(`parseSyncEnvelope("enc:v4:p.600000.AQID.1.AQID.AQID", "macos")`),
    /malformed/,
  );
  assert.throws(
    () => device.call(`parseSyncEnvelope("enc:v4:p.600000abc.AAAAAAAAAAAAAAAAAAAAAA==.1.AAAAAAAAAAAAAAAA.AQID", "macos")`),
    /malformed/,
  );
});
