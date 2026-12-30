// Sync passphrase/key store (split from crypto.global.js).
// Loaded immediately after crypto.global.js. Cross-file calls go
// through BrowsezSyncCrypto at call time; bare globals are republished.
(function (root) {
  const ns = root.BrowsezSyncCrypto || (root.BrowsezSyncCrypto = {});
  const { SYNC_ENCRYPTION_KEY, SYNC_PASSPHRASE_KEY, SYNC_PENDING_PASSPHRASE_KEY, SYNC_PASSPHRASE_CACHE_KEY, KEY_BYTES, IV_BYTES, CHECK_PLAINTEXT, PASSPHRASE_ITERATIONS, LEGACY_PASSPHRASE_ITERATIONS, MIN_PASSPHRASE_ITERATIONS, MAX_PASSPHRASE_ITERATIONS, MAX_EXTRA_KEYS } = ns;

async function getStoredSyncEncryptionKey() {
  const stored = await chrome.storage.local.get(SYNC_ENCRYPTION_KEY);
  const existing = stored[SYNC_ENCRYPTION_KEY];
  return typeof existing === "string" && existing.length >= 32 ? existing : "";
}

async function getSyncEncryptionKey() {
  const existing = await getStoredSyncEncryptionKey();
  if (existing) {
    return existing;
  }

  const raw = crypto.getRandomValues(new Uint8Array(KEY_BYTES));
  const key = ns.bytesToBase64(raw);
  await chrome.storage.local.set({ [SYNC_ENCRYPTION_KEY]: key });
  return key;
}

// True when this device holds any sync key material (persisted passphrase
// record, pending/cached session passphrase, or local key). Never creates a key.
async function hasSyncEncryptionKey() {
  if (await getPassphraseRecord()) {
    return true;
  }
  if ((await getPendingPassphrase()) || (await getCachedPassphrase())) {
    return true;
  }
  return Boolean(await getStoredSyncEncryptionKey());
}

function normalizeIterations(value) {
  return Number.isSafeInteger(value) &&
    value >= MIN_PASSPHRASE_ITERATIONS &&
    value <= MAX_PASSPHRASE_ITERATIONS
    ? value
    : 0;
}

// An iteration count that came from a cloud envelope is untrusted: a modified
// or replayed envelope advertising 100001 rounds would downgrade every later
// push. Adoption therefore never stores fewer than PASSPHRASE_ITERATIONS
// rounds, and returns 0 for counts outside the accepted window (rejected).
function adoptIterations(value) {
  const normalized = normalizeIterations(value);
  return normalized ? Math.max(normalized, PASSPHRASE_ITERATIONS) : 0;
}

// Extra keys are addressed by `<iterations>:<salt>` so the same salt can hold
// both the current derivation and an older, weaker one.
function extraKeyId(iterations, salt) {
  return `${iterations}:${salt}`;
}

// Keeps at most MAX_EXTRA_KEYS entries, newest first. Accepts the pre-v4
// shape (`{ [salt]: "key" }`) so records written by older builds still load.
function clampExtraKeys(value) {
  const entries = Object.entries(value || {})
    .map(([id, entry]) => {
      if (typeof entry === "string") {
        return [id, { key: entry, createdAt: 0 }];
      }
      if (
        !entry ||
        typeof entry !== "object" ||
        typeof entry.key !== "string" ||
        !entry.key
      ) {
        return null;
      }
      return [
        id,
        {
          key: entry.key,
          createdAt: Number.isFinite(entry.createdAt) ? entry.createdAt : 0,
        },
      ];
    })
    .filter((entry) => entry && entry[0]);
  entries.sort((left, right) => right[1].createdAt - left[1].createdAt);
  return Object.fromEntries(entries.slice(0, MAX_EXTRA_KEYS));
}

function normalizeExtraKeys(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  return clampExtraKeys(value);
}

function normalizePassphraseRecord(value) {
  if (
    !value ||
    typeof value !== "object" ||
    typeof value.salt !== "string" ||
    !value.salt ||
    typeof value.key !== "string" ||
    !value.key ||
    !value.check ||
    typeof value.check.iv !== "string" ||
    typeof value.check.data !== "string"
  ) {
    return null;
  }
  return {
    salt: value.salt,
    key: value.key,
    check: { iv: value.check.iv, data: value.check.data },
    iterations:
      normalizeIterations(value.iterations) || LEGACY_PASSPHRASE_ITERATIONS,
    extraKeys: normalizeExtraKeys(value.extraKeys),
  };
}

async function getPassphraseRecord() {
  const stored = await chrome.storage.local.get(SYNC_PASSPHRASE_KEY);
  return normalizePassphraseRecord(stored[SYNC_PASSPHRASE_KEY]);
}

async function hasSyncPassphrase() {
  return (await getPassphraseRecord()) !== null;
}

// chrome.storage.session is absent on some Android forks; fall back to an
// in-memory store so the pending/cached passphrase survives for this SW's
// lifetime instead of throwing.
function browsezSessionArea() {
  try {
    return globalThis.chrome?.storage?.session || null;
  } catch {
    return null;
  }
}
function browsezSessionFallbackStore() {
  return (globalThis.__browsezSessionFallback ??= {});
}
async function browsezSessionGet(key) {
  const area = browsezSessionArea();
  if (area) return area.get(key);
  const store = browsezSessionFallbackStore();
  return Object.prototype.hasOwnProperty.call(store, key) ? { [key]: store[key] } : {};
}
async function browsezSessionSet(items) {
  const area = browsezSessionArea();
  if (area) return area.set(items);
  Object.assign(browsezSessionFallbackStore(), items);
}
async function browsezSessionRemove(keys) {
  const area = browsezSessionArea();
  if (area) return area.remove(keys);
  const store = browsezSessionFallbackStore();
  (Array.isArray(keys) ? keys : [keys]).forEach((key) => delete store[key]);
}

async function getSessionString(key) {
  const stored = await browsezSessionGet(key);
  const value = stored ? stored[key] : "";
  return typeof value === "string" && value ? value : "";
}

async function getPendingPassphrase() {
  return getSessionString(SYNC_PENDING_PASSPHRASE_KEY);
}

async function getCachedPassphrase() {
  return getSessionString(SYNC_PASSPHRASE_CACHE_KEY);
}

// Marks `passphrase` as verified for this browser session.
async function promotePassphrase(passphrase) {
  await browsezSessionRemove(SYNC_PENDING_PASSPHRASE_KEY);
  await browsezSessionSet({ [SYNC_PASSPHRASE_CACHE_KEY]: passphrase });
}

/**
 * Registers a sync passphrase.
 *
 * mode "use" (default):
 * - No local record yet → the passphrase is parked in chrome.storage.session
 *   and becomes active on the first successful pull or push (both adopt the
 *   salt already used by the other devices).
 * - Local record exists → verified against the local check blob. When it
 *   does not match (for example the user rotated the passphrase on another
 *   device) it is parked as pending so the next pull can re-adopt.
 *
 * mode "reset":
 * - Forces a brand-new salt + key from this passphrase right away. Use this
 *   to rotate the passphrase; other devices must enter the new one before
 *   their next pull. Every key the previous passphrase produced is dropped,
 *   so a passphrase the user rotated away from can no longer open the blobs
 *   it used to protect.
 */
async function setSyncPassphrase(passphrase, mode = "use") {
  const normalized = String(passphrase || "");
  if (!normalized.trim()) {
    throw new Error("Enter a non-empty passphrase.");
  }

  if (mode === "reset") {
    await storePassphraseRecord(
      normalized,
      ns.randomSalt(),
      PASSPHRASE_ITERATIONS,
      null,
      { dropExtraKeys: true },
    );
    await promotePassphrase(normalized);
    return { passphraseActive: true };
  }

  const record = await getPassphraseRecord();
  if (record && (await verifyAgainstRecord(normalized, record))) {
    await promotePassphrase(normalized);
    return { passphraseActive: true };
  }

  await browsezSessionSet({ [SYNC_PENDING_PASSPHRASE_KEY]: normalized });
  return {
    passphraseActive: false,
    pending: true,
    message: record
      ? "Passphrase saved. Pull from the cloud once to switch to it."
      : "Passphrase saved. It activates on your first successful pull.",
  };
}

// Forgets the passphrase on this device. The whole record goes, including the
// extra keys it accumulated, so nothing derived from the passphrase survives.
// The local key (used by installs without a passphrase) is deliberately kept:
// deleting it would make every cloud profile it encrypted unreadable forever.
async function clearSyncPassphrase() {
  await chrome.storage.local.remove(SYNC_PASSPHRASE_KEY);
  await browsezSessionRemove([
    SYNC_PENDING_PASSPHRASE_KEY,
    SYNC_PASSPHRASE_CACHE_KEY,
  ]);
  return { passphraseActive: false };
}

async function getSyncCryptoState() {
  const [passphraseActive, pending] = await Promise.all([
    hasSyncPassphrase(),
    getPendingPassphrase(),
  ]);
  return { passphraseActive, pending: Boolean(pending) };
}

// Persists the passphrase record derived from `passphrase` + `salt` and
// returns the stored record. `derivedKey` skips a second PBKDF2 run when the
// caller already derived it. `options.dropExtraKeys` is used by the explicit
// reset path, which must not carry the previous keys over.
async function storePassphraseRecord(
  passphrase,
  saltBytes,
  iterations = PASSPHRASE_ITERATIONS,
  derivedKey = null,
  options = {},
) {
  const key =
    derivedKey || (await ns.derivePassphraseKey(passphrase, saltBytes, iterations));
  const exported = new Uint8Array(await crypto.subtle.exportKey("raw", key));
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const checkData = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv },
      key,
      new TextEncoder().encode(CHECK_PLAINTEXT),
    ),
  );
  const salt = ns.bytesToBase64(saltBytes);
  // Keep the record being replaced as an extra salt, so cloud data still
  // protected by it (rotation, or another device's passphrase) stays readable.
  const previous = await getPassphraseRecord();
  const extraKeys = {};
  if (!options.dropExtraKeys && previous) {
    Object.assign(extraKeys, previous.extraKeys);
    if (previous.salt !== salt) {
      extraKeys[extraKeyId(previous.iterations, previous.salt)] = {
        key: previous.key,
        createdAt: Date.now(),
      };
    }
  }
  delete extraKeys[extraKeyId(iterations, salt)];
  const record = {
    salt,
    key: ns.bytesToBase64(exported),
    check: { iv: ns.bytesToBase64(iv), data: ns.bytesToBase64(checkData) },
    iterations,
    extraKeys: clampExtraKeys(extraKeys),
  };
  await chrome.storage.local.set({ [SYNC_PASSPHRASE_KEY]: record });
  return record;
}

// Adds a key derived for a cloud salt to the record's extra keys, keeping
// only the newest MAX_EXTRA_KEYS.
async function addExtraKey(record, iterations, salt, key) {
  const id = extraKeyId(iterations, salt);
  if (id === extraKeyId(record.iterations, record.salt)) {
    return record;
  }
  const exported = new Uint8Array(await crypto.subtle.exportKey("raw", key));
  const next = {
    ...record,
    extraKeys: clampExtraKeys({
      ...record.extraKeys,
      [id]: { key: ns.bytesToBase64(exported), createdAt: Date.now() },
    }),
  };
  await chrome.storage.local.set({ [SYNC_PASSPHRASE_KEY]: next });
  return next;
}

async function verifyAgainstRecord(passphrase, record) {
  try {
    if (!record.check.iv || !record.check.data) {
      return false;
    }
    const key = await ns.derivePassphraseKey(
      passphrase,
      ns.base64ToBytes(record.salt),
      record.iterations,
    );
    const plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: ns.base64ToBytes(record.check.iv) },
      key,
      ns.base64ToBytes(record.check.data),
    );
    return new TextDecoder().decode(plaintext) === CHECK_PLAINTEXT;
  } catch {
    return false;
  }
}

  Object.entries({ getStoredSyncEncryptionKey, getSyncEncryptionKey, hasSyncEncryptionKey, normalizeIterations, adoptIterations, extraKeyId, clampExtraKeys, normalizeExtraKeys, normalizePassphraseRecord, getPassphraseRecord, hasSyncPassphrase, getSessionString, getPendingPassphrase, getCachedPassphrase, promotePassphrase, setSyncPassphrase, clearSyncPassphrase, getSyncCryptoState, storePassphraseRecord, addExtraKey, verifyAgainstRecord }).forEach(([name, fn]) => {
    root[name] = fn;
    Object.defineProperty(ns, name, {
      configurable: true, enumerable: true,
      get() { return root[name]; },
      set(value) { root[name] = value; },
    });
  });
})(typeof globalThis !== "undefined" ? globalThis : this);
