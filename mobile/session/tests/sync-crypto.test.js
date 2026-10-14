const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");

const extensionSources = [
  "src/shared.js",
  "src/background.crypto.js",
].map((path) => fs.readFileSync(path, "utf8"));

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
  assert.ok(encrypted.startsWith("enc:v3:k."));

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

// Envelope fields: enc:v3:p.<iterations>.<salt>.<iv>.<ciphertext>
const envelopeSalt = (envelope) => envelope.split(".")[2];
const envelopeIterations = (envelope) => Number(envelope.split(".")[1]);

test("a passphrase set on the first device produces v3 envelopes that a new device can adopt", async () => {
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
  assert.ok(encrypted.startsWith("enc:v3:p."));
  assert.equal(envelopeIterations(encrypted), 600000);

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
  assert.ok(encrypted.startsWith("enc:v3:k."));
  assert.equal(await harness.call(`decryptSyncPayload(${JSON.stringify(encrypted)})`), "{}");
});

test("rotating the passphrase keeps the previous salt readable on this device", async () => {
  const harness = createCryptoHarness();
  await harness.call(`setSyncPassphrase("old pw", "reset")`);
  const before = await harness.call(`encryptSyncPayload("from old", { profileId: "macos" })`);

  await harness.call(`setSyncPassphrase("new pw", "reset")`);
  assert.equal(
    await harness.call(`decryptSyncPayload(${JSON.stringify(before)}, { profileId: "macos" })`),
    "from old",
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

  // A second device adopts the old salt from the v2 envelope.
  const deviceB = createCryptoHarness();
  await deviceB.call(`setSyncPassphrase("old pw")`);
  assert.equal(await deviceB.call(`decryptSyncPayload(${JSON.stringify(v2)})`), "legacy-v2");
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