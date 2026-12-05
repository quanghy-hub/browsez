// The sync crypto module (AES-GCM + PBKDF2 envelopes) is shared by session and
// pacs: shared/sync-core/crypto.global.js is a classic script both apps load
// (importScripts in src/background.js, plus the manifest script list in pacs).
// It is tested once here, at its canonical path, instead of once per app.
//
// The harness mirrors the background service worker: a vm context with the
// chrome.storage.local/session shims, WebCrypto and the base64 helpers, then
// the module source evaluated inside it the way importScripts loads it.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
);

const extensionSources = [
  path.join(REPO_ROOT, "shared", "sync-core", "crypto.global.js"),
].map((file) => fs.readFileSync(file, "utf8"));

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

// --- Passphrase mode ---

// Envelope fields: enc:v4:p.<iterations>.<salt>.<syncSeq>.<iv>.<ciphertext>
const envelopeSalt = (envelope) => envelope.split(".")[2];
const envelopeIterations = (envelope) => Number(envelope.split(".")[1]);
const envelopeSeq = (envelope) => Number(envelope.split(".")[3]);

// An envelope that could never have been written by a trusted device: the
// salt is random and the ciphertext does not match it.
function junkPassphraseEnvelope(iterations = 100000) {
  return [
    "enc:v4:p",
    String(iterations),
    randomBytes(16).toString("base64"),
    "0",
    randomBytes(12).toString("base64"),
    randomBytes(32).toString("base64"),
  ].join(".");
}

// Counts the PBKDF2 runs an adoption performs, so the envelope cap can be
// asserted without guessing at timings.
function countPassphraseDerivations(harness) {
  harness.call(`(() => {
    globalThis.__deriveCalls = 0;
    const original = derivePassphraseKey;
    derivePassphraseKey = (...args) => {
      globalThis.__deriveCalls += 1;
      return original(...args);
    };
  })()`);
  return () => harness.call("globalThis.__deriveCalls");
}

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

// --- Backward compatibility ---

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

// --- Key handling ---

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

function createCryptoHarness() {
  const localStore = {};
  const sessionStore = {};
  const createStore = (store) => ({
    async get(keys) {
      const requested = Array.isArray(keys) ? keys : [keys];
      return Object.fromEntries(requested.map((key) => [key, store[key]]));
    },
    async set(values) {
      Object.assign(store, values);
    },
    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      list.forEach((key) => delete store[key]);
    },
  });
  const context = vm.createContext({
    chrome: {
      storage: {
        local: createStore(localStore),
        session: createStore(sessionStore),
      },
    },
    crypto,
    URL,
    TextEncoder,
    TextDecoder,
    btoa,
    atob,
  });
  extensionSources.forEach((source) => vm.runInContext(source, context));
  return {
    localStore,
    sessionStore,
    clearSessionStore() {
      Object.keys(sessionStore).forEach((key) => delete sessionStore[key]);
    },
    call: (expression) => vm.runInContext(expression, context),
  };
}