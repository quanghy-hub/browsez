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
  assert.ok(encrypted.startsWith("enc:v1:"));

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

// --- Passphrase mode (v2 envelopes) ---

test("a passphrase set on the first device produces v2 envelopes that a new device can adopt", async () => {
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
  assert.ok(encrypted.startsWith("enc:v2:"));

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
  assert.equal(fromB.split(".")[0], encrypted.split(".")[0]);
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
  assert.notEqual(
    firstEnvelope.split(".")[0],
    secondEnvelope.split(".")[0],
  );
});

test("v2 payloads cannot be decrypted without the passphrase", async () => {
  const deviceA = createCryptoHarness();
  await deviceA.call(`setSyncPassphrase("pw", "reset")`);
  const encrypted = await deviceA.call(`encryptSyncPayload("secret")`);

  const deviceB = createCryptoHarness();
  await assert.rejects(
    () => deviceB.call(`decryptSyncPayload(${JSON.stringify(encrypted)})`),
    /protected by a sync passphrase/,
  );
});

test("clearing the passphrase falls back to legacy v1 encryption", async () => {
  const harness = createCryptoHarness();
  await harness.call(`setSyncPassphrase("pw", "reset")`);
  await harness.call("clearSyncPassphrase()");

  const state = await harness.call("getSyncCryptoState()");
  assert.equal(state.passphraseActive, false);

  const encrypted = await harness.call(`encryptSyncPayload("{}")`);
  assert.ok(encrypted.startsWith("enc:v1:"));
  assert.equal(await harness.call(`decryptSyncPayload(${JSON.stringify(encrypted)})`), "{}");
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
    call: (expression) => vm.runInContext(expression, context),
  };
}