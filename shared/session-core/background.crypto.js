// End-to-end encryption for cloud sync payloads.
//
// Session data (cookies + web storage) can contain login credentials, so it
// is encrypted with AES-GCM (128-bit auth tag, random 12-byte IV per write)
// before it is sent to the Cloudflare Worker. The Worker and the R2 bucket
// only ever see the opaque `encrypted` string and never the plaintext.
//
// Envelopes written today (v3) bind the ciphertext to the sync app and the
// profile id through AES-GCM additional data, so the server cannot swap one
// profile's blob into another profile:
//
// - `enc:v3:p.<iterations>.<salt>.<iv>.<ciphertext>` (passphrase mode)
// - `enc:v3:k.<iv>.<ciphertext>` (local key mode)
//
// Older envelopes stay readable: `enc:v2:<salt>.<iv>.<ciphertext>`
// (passphrase, 310k iterations, no additional data) and `enc:v1:<iv>.<ciphertext>`
// (local key, no additional data).
//
// Two key sources are supported:
//
// - Passphrase mode (preferred for multi-device): the AES key is derived
//   from a user passphrase with PBKDF2. The random salt and the iteration
//   count travel INSIDE the envelope, so every device that knows the same
//   passphrase can decrypt cloud data without transferring key files. The
//   derived key material is stored in chrome.storage.local
//   (`syncPassphrase`), so day-to-day pushes/pulls do not need the
//   passphrase text again — the at-rest trust level is the same as the
//   local key below, which matches the documented threat model (protecting
//   the cloud side, not this trusted machine). Keys for salts created by
//   other devices with the same passphrase, and the salt a rotation replaced,
//   are kept in `extraKeys` so their data stays readable.
//
// - Local key mode (single device / installs created before passphrases):
//   a random 32-byte key generated once and kept in chrome.storage.local.
//   It is only created when this device encrypts, never while decrypting.
//
// Neither the passphrase nor the keys ever leave this browser.

const SYNC_ENCRYPTION_KEY = "syncEncryptionKey";
const SYNC_PASSPHRASE_KEY = "syncPassphrase";
const SYNC_PENDING_PASSPHRASE_KEY = "syncPendingPassphrase";
// The last passphrase verified on this device, kept in session storage
// (cleared when the browser restarts) so salts created by other devices
// with the same passphrase can be adopted without re-entering it.
const SYNC_PASSPHRASE_CACHE_KEY = "syncPassphraseCache";
const SYNC_ENCRYPTION_PREFIX = "enc:v1:";
const SYNC_ENCRYPTION_V2_PREFIX = "enc:v2:";
const SYNC_ENCRYPTION_V3_PREFIX = "enc:v3:";

// PBKDF2 parameters. New salts use 600k iterations (OWASP 2023 guidance for
// PBKDF2-HMAC-SHA256). Records and v2 envelopes created before that keep
// their original 310k so existing cloud data stays readable.
const PASSPHRASE_ITERATIONS = 600000;
const LEGACY_PASSPHRASE_ITERATIONS = 310000;
const MIN_PASSPHRASE_ITERATIONS = 100000;
const MAX_PASSPHRASE_ITERATIONS = 5000000;
const PASSPHRASE_HASH = "SHA-256";
const SALT_BYTES = 16;
const KEY_BYTES = 32;
const IV_BYTES = 12;
const CHECK_PLAINTEXT = "session-switcher-key-check";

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
  const key = bytesToBase64(raw);
  await chrome.storage.local.set({ [SYNC_ENCRYPTION_KEY]: key });
  return key;
}

// True when this device holds any sync key material (passphrase record or
// local key). Never creates a key.
async function hasSyncEncryptionKey() {
  if (await getPassphraseRecord()) {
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

function normalizeExtraKeys(value) {
  const out = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return out;
  }
  Object.entries(value).forEach(([salt, key]) => {
    if (salt && typeof key === "string" && key) {
      out[salt] = key;
    }
  });
  return out;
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

async function getSessionString(key) {
  const stored = await chrome.storage.session.get(key);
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
  await chrome.storage.session.remove(SYNC_PENDING_PASSPHRASE_KEY);
  await chrome.storage.session.set({ [SYNC_PASSPHRASE_CACHE_KEY]: passphrase });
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
 *   their next pull.
 */
async function setSyncPassphrase(passphrase, mode = "use") {
  const normalized = String(passphrase || "");
  if (!normalized.trim()) {
    throw new Error("Enter a non-empty passphrase.");
  }

  if (mode === "reset") {
    await storePassphraseRecord(normalized, randomSalt(), PASSPHRASE_ITERATIONS);
    await promotePassphrase(normalized);
    return { passphraseActive: true };
  }

  const record = await getPassphraseRecord();
  if (record && (await verifyAgainstRecord(normalized, record))) {
    await promotePassphrase(normalized);
    return { passphraseActive: true };
  }

  await chrome.storage.session.set({ [SYNC_PENDING_PASSPHRASE_KEY]: normalized });
  return {
    passphraseActive: false,
    pending: true,
    message: record
      ? "Passphrase saved. Pull from the cloud once to switch to it."
      : "Passphrase saved. It activates on your first successful pull.",
  };
}

// Forgets the passphrase on this device. The local key (used by installs
// without a passphrase) is deliberately kept: deleting it would make every
// cloud profile it encrypted unreadable forever.
async function clearSyncPassphrase() {
  await chrome.storage.local.remove(SYNC_PASSPHRASE_KEY);
  await chrome.storage.session.remove([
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

function syncAppId() {
  return typeof SYNC_APP_ID === "string" ? SYNC_APP_ID : "session-switcher";
}

// Additional authenticated data for v3 envelopes.
function syncAdditionalData(profileId) {
  return new TextEncoder().encode(
    `browsez-sync|${syncAppId()}|${profileId || ""}`,
  );
}

/**
 * Encrypts a cloud profile payload.
 *
 * context.profileId binds the envelope to that profile. context.remoteProfiles
 * (the profiles currently in the cloud) lets a device that only has a pending
 * passphrase adopt the salt the other devices already use instead of
 * creating a divergent one.
 */
async function encryptSyncPayload(value, context = {}) {
  const plaintext = typeof value === "string" ? value : JSON.stringify(value);
  const additionalData = syncAdditionalData(context.profileId);
  let record = await getPassphraseRecord();

  if (!record) {
    const pending = await getPendingPassphrase();
    if (pending) {
      record =
        (await adoptCloudPassphraseSalt(pending, context.remoteProfiles)) ||
        (await storePassphraseRecord(
          pending,
          randomSalt(),
          PASSPHRASE_ITERATIONS,
        ));
      await promotePassphrase(pending);
    }
  }

  if (record) {
    const encrypted = await encryptWithRawKey(
      base64ToBytes(record.key),
      plaintext,
      additionalData,
    );
    return `${SYNC_ENCRYPTION_V3_PREFIX}p.${record.iterations}.${record.salt}.${bytesToBase64(encrypted.iv)}.${bytesToBase64(encrypted.data)}`;
  }

  // Without a passphrase this device can only use its own local key. Never
  // replace passphrase-protected cloud data with something the other
  // devices cannot read.
  if (collectPassphraseEnvelopes(context.remoteProfiles).length) {
    throw new Error(
      "Cloud sync data is protected by a sync passphrase. Enter it in settings before pushing.",
    );
  }

  const encrypted = await encryptWithRawKey(
    base64ToBytes(await getSyncEncryptionKey()),
    plaintext,
    additionalData,
  );
  return `${SYNC_ENCRYPTION_V3_PREFIX}k.${bytesToBase64(encrypted.iv)}.${bytesToBase64(encrypted.data)}`;
}

async function decryptSyncPayload(value, context = {}) {
  const envelope = parseSyncEnvelope(value, context.profileId);
  if (envelope.mode === "passphrase") {
    return decryptPassphraseEnvelope(envelope);
  }
  return decryptLocalKeyEnvelope(envelope);
}

function malformedPayloadError() {
  return new Error("Cloud session payload is malformed.");
}

// Parses any supported envelope into
// { mode: "passphrase" | "local", salt, iterations, iv, data, additionalData }.
function parseSyncEnvelope(value, profileId) {
  if (typeof value !== "string") {
    throw new Error("Cloud session payload is not encrypted with this key.");
  }
  const split = (body, count) => {
    const parts = body.split(".");
    if (parts.length !== count || parts.some((part) => !part)) {
      throw malformedPayloadError();
    }
    return parts;
  };

  if (value.startsWith(SYNC_ENCRYPTION_V3_PREFIX)) {
    const body = value.slice(SYNC_ENCRYPTION_V3_PREFIX.length);
    const additionalData = syncAdditionalData(profileId);
    if (body.startsWith("p.")) {
      const [, iterationsText, salt, iv, data] = split(body, 5);
      const iterations = normalizeIterations(Number(iterationsText));
      if (!iterations) {
        throw malformedPayloadError();
      }
      return { mode: "passphrase", salt, iterations, iv, data, additionalData };
    }
    if (body.startsWith("k.")) {
      const [, iv, data] = split(body, 3);
      return { mode: "local", iv, data, additionalData };
    }
    throw malformedPayloadError();
  }
  if (value.startsWith(SYNC_ENCRYPTION_V2_PREFIX)) {
    const [salt, iv, data] = split(
      value.slice(SYNC_ENCRYPTION_V2_PREFIX.length),
      3,
    );
    return {
      mode: "passphrase",
      salt,
      iterations: LEGACY_PASSPHRASE_ITERATIONS,
      iv,
      data,
      additionalData: null,
    };
  }
  if (value.startsWith(SYNC_ENCRYPTION_PREFIX)) {
    const [iv, data] = split(value.slice(SYNC_ENCRYPTION_PREFIX.length), 2);
    return { mode: "local", iv, data, additionalData: null };
  }
  throw new Error("Cloud session payload is not encrypted with this key.");
}

// Passphrase envelopes found in a cloud `profiles` map.
function collectPassphraseEnvelopes(remoteProfiles) {
  if (!remoteProfiles || typeof remoteProfiles !== "object") {
    return [];
  }
  const envelopes = [];
  Object.entries(remoteProfiles).forEach(([profileId, profile]) => {
    if (typeof profile?.encrypted !== "string") {
      return;
    }
    try {
      const envelope = parseSyncEnvelope(profile.encrypted, profileId);
      if (envelope.mode === "passphrase") {
        envelopes.push(envelope);
      }
    } catch {
      // Unreadable envelopes cannot donate a salt.
    }
  });
  return envelopes;
}

// Finds the salt the other devices already use for `passphrase` and stores
// it as this device's record. Returns null when the cloud holds no
// passphrase data, and throws when it does but `passphrase` opens none of it.
async function adoptCloudPassphraseSalt(passphrase, remoteProfiles) {
  const envelopes = collectPassphraseEnvelopes(remoteProfiles);
  if (!envelopes.length) {
    return null;
  }
  const tried = new Set();
  for (const envelope of envelopes) {
    const attempt = `${envelope.iterations}:${envelope.salt}`;
    if (tried.has(attempt)) {
      continue;
    }
    tried.add(attempt);
    try {
      const saltBytes = base64ToBytes(envelope.salt);
      const key = await derivePassphraseKey(
        passphrase,
        saltBytes,
        envelope.iterations,
      );
      await decryptWithCryptoKey(
        key,
        envelope.iv,
        envelope.data,
        envelope.additionalData,
      );
      return storePassphraseRecord(
        passphrase,
        saltBytes,
        envelope.iterations,
        key,
      );
    } catch {
      // Try the next salt.
    }
  }
  throw new Error(
    "This sync passphrase does not open the existing cloud data. Check it, or use Reset to start over with a new passphrase.",
  );
}

// Decryption tries, in order: the key stored for the envelope's salt, then
// a pending passphrase entered on this device, then the passphrase verified
// earlier in this browser session. A passphrase that opens the envelope is
// remembered: as an extra salt when it matches the local record, as the new
// record otherwise (the passphrase was rotated on another device).
async function decryptPassphraseEnvelope(envelope) {
  const record = await getPassphraseRecord();
  const knownKey = record
    ? record.salt === envelope.salt
      ? record.key
      : record.extraKeys[envelope.salt]
    : "";
  if (knownKey) {
    try {
      return await decryptWithRawKey(
        base64ToBytes(knownKey),
        envelope.iv,
        envelope.data,
        envelope.additionalData,
      );
    } catch {
      throw new Error(
        "Could not decrypt the cloud session data (corrupted or tampered payload).",
      );
    }
  }

  const pending = await getPendingPassphrase();
  const cached = await getCachedPassphrase();
  const candidates = [...new Set([pending, cached].filter(Boolean))];
  for (const passphrase of candidates) {
    let key;
    let plaintext;
    try {
      key = await derivePassphraseKey(
        passphrase,
        base64ToBytes(envelope.salt),
        envelope.iterations,
      );
      plaintext = await decryptWithCryptoKey(
        key,
        envelope.iv,
        envelope.data,
        envelope.additionalData,
      );
    } catch {
      continue;
    }
    await rememberPassphraseSalt(passphrase, envelope, key, record);
    await promotePassphrase(passphrase);
    return plaintext;
  }

  if (pending) {
    throw new Error("Incorrect sync passphrase. Check it and pull again.");
  }
  if (record) {
    throw new Error(
      "This cloud data uses a different sync passphrase. Enter the current one, then pull again.",
    );
  }
  throw new Error(
    "This cloud data is protected by a sync passphrase. Enter it in settings, then pull again.",
  );
}

async function rememberPassphraseSalt(passphrase, envelope, key, record) {
  const saltBytes = base64ToBytes(envelope.salt);
  if (record && (await verifyAgainstRecord(passphrase, record))) {
    const exported = new Uint8Array(await crypto.subtle.exportKey("raw", key));
    const next = {
      ...record,
      extraKeys: { ...record.extraKeys, [envelope.salt]: bytesToBase64(exported) },
    };
    await chrome.storage.local.set({ [SYNC_PASSPHRASE_KEY]: next });
    return;
  }
  await storePassphraseRecord(passphrase, saltBytes, envelope.iterations, key);
}

async function decryptLocalKeyEnvelope(envelope) {
  const storedKey = await getStoredSyncEncryptionKey();
  if (!storedKey) {
    throw new Error(
      "This cloud data was encrypted with another device's local key. Set the same sync passphrase on both devices, then push from the source device.",
    );
  }
  try {
    return await decryptWithRawKey(
      base64ToBytes(storedKey),
      envelope.iv,
      envelope.data,
      envelope.additionalData,
    );
  } catch {
    throw new Error(
      "Could not decrypt the cloud session data (key mismatch or corrupted payload).",
    );
  }
}

// Persists the passphrase record derived from `passphrase` + `salt` and
// returns the stored record. `derivedKey` skips a second PBKDF2 run when the
// caller already derived it.
async function storePassphraseRecord(
  passphrase,
  saltBytes,
  iterations = PASSPHRASE_ITERATIONS,
  derivedKey = null,
) {
  const key =
    derivedKey || (await derivePassphraseKey(passphrase, saltBytes, iterations));
  const exported = new Uint8Array(await crypto.subtle.exportKey("raw", key));
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const checkData = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv },
      key,
      new TextEncoder().encode(CHECK_PLAINTEXT),
    ),
  );
  const salt = bytesToBase64(saltBytes);
  // Keep the record being replaced as an extra salt, so cloud data still
  // protected by it (rotation, or another device's passphrase) stays readable.
  const previous = await getPassphraseRecord();
  const extraKeys = { ...(previous?.extraKeys || {}) };
  if (previous && previous.salt !== salt) {
    extraKeys[previous.salt] = previous.key;
  }
  delete extraKeys[salt];
  const record = {
    salt,
    key: bytesToBase64(exported),
    check: { iv: bytesToBase64(iv), data: bytesToBase64(checkData) },
    iterations,
    extraKeys,
  };
  await chrome.storage.local.set({ [SYNC_PASSPHRASE_KEY]: record });
  return record;
}

function randomSalt() {
  return crypto.getRandomValues(new Uint8Array(SALT_BYTES));
}

async function verifyAgainstRecord(passphrase, record) {
  try {
    if (!record.check.iv || !record.check.data) {
      return false;
    }
    const key = await derivePassphraseKey(
      passphrase,
      base64ToBytes(record.salt),
      record.iterations,
    );
    const plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: base64ToBytes(record.check.iv) },
      key,
      base64ToBytes(record.check.data),
    );
    return new TextDecoder().decode(plaintext) === CHECK_PLAINTEXT;
  } catch {
    return false;
  }
}

async function derivePassphraseKey(passphrase, saltBytes, iterations) {
  const material = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(passphrase),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: saltBytes,
      iterations,
      hash: PASSPHRASE_HASH,
    },
    material,
    { name: "AES-GCM", length: KEY_BYTES * 8 },
    true,
    ["encrypt", "decrypt"],
  );
}

function aesGcmParams(iv, additionalData) {
  return additionalData
    ? { name: "AES-GCM", iv, additionalData }
    : { name: "AES-GCM", iv };
}

async function decryptWithRawKey(keyBytes, ivBase64, dataBase64, additionalData) {
  const key = await crypto.subtle.importKey(
    "raw",
    keyBytes,
    { name: "AES-GCM" },
    false,
    ["decrypt"],
  );
  return decryptWithCryptoKey(key, ivBase64, dataBase64, additionalData);
}

async function encryptWithRawKey(keyBytes, plaintext, additionalData) {
  const key = await crypto.subtle.importKey(
    "raw",
    keyBytes,
    { name: "AES-GCM" },
    false,
    ["encrypt"],
  );
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const data = new Uint8Array(
    await crypto.subtle.encrypt(
      aesGcmParams(iv, additionalData),
      key,
      new TextEncoder().encode(plaintext),
    ),
  );
  return { iv, data };
}

async function decryptWithCryptoKey(
  cryptoKey,
  ivBase64,
  dataBase64,
  additionalData,
) {
  const plaintext = await crypto.subtle.decrypt(
    aesGcmParams(base64ToBytes(ivBase64), additionalData),
    cryptoKey,
    base64ToBytes(dataBase64),
  );
  return new TextDecoder().decode(plaintext);
}

function bytesToBase64(bytes) {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

function base64ToBytes(value) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}
