// End-to-end encryption for cloud sync payloads.
//
// Session data (cookies + web storage) can contain login credentials, so it
// is encrypted with AES-GCM (128-bit auth tag, random 12-byte IV per write)
// before it is sent to the Cloudflare Worker. The Worker and the R2 bucket
// only ever see the opaque `encrypted` string and never the plaintext.
//
// Two key sources are supported:
//
// - Passphrase mode (preferred for multi-device): the AES key is derived
//   from a user passphrase with PBKDF2. The random salt travels INSIDE the
//   envelope (`enc:v2:salt.iv.ciphertext`), so every device that knows the
//   same passphrase can decrypt cloud data without transferring key files.
//   After the first successful pull the derived key material is stored in
//   chrome.storage.local (`syncPassphrase`), so day-to-day pushes/pulls do
//   not need the passphrase text again — the at-rest trust level is the
//   same as the legacy random key below, which matches the documented
//   threat model (protecting the cloud side, not this trusted machine).
//
// - Legacy mode (single device / installs created before passphrases):
//   a random 32-byte key generated once and kept in chrome.storage.local.
//   Payloads use the `enc:v1:iv.ciphertext` envelope. Reading v1 keeps
//   older setups working after an upgrade.
//
// Neither the passphrase nor the keys ever leave this browser.

const SYNC_ENCRYPTION_KEY = "syncEncryptionKey";
const SYNC_PASSPHRASE_KEY = "syncPassphrase";
const SYNC_PENDING_PASSPHRASE_KEY = "syncPendingPassphrase";
const SYNC_ENCRYPTION_PREFIX = "enc:v1:";
const SYNC_ENCRYPTION_V2_PREFIX = "enc:v2:";

// PBKDF2 parameters. 310k iterations follows current OWASP guidance for
// PBKDF2-HMAC-SHA256; Chrome and Node both finish in well under a second
// so sync operations stay responsive.
const PASSPHRASE_ITERATIONS = 310000;
const PASSPHRASE_HASH = "SHA-256";
const SALT_BYTES = 16;
const KEY_BYTES = 32;
const IV_BYTES = 12;
const CHECK_PLAINTEXT = "session-switcher-key-check";

async function getSyncEncryptionKey() {
  const stored = await chrome.storage.local.get(SYNC_ENCRYPTION_KEY);
  const existing = stored[SYNC_ENCRYPTION_KEY];
  if (typeof existing === "string" && existing.length >= 32) {
    return existing;
  }

  const raw = crypto.getRandomValues(new Uint8Array(KEY_BYTES));
  const key = bytesToBase64(raw);
  await chrome.storage.local.set({ [SYNC_ENCRYPTION_KEY]: key });
  return key;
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
  };
}

async function getPassphraseRecord() {
  const stored = await chrome.storage.local.get(SYNC_PASSPHRASE_KEY);
  return normalizePassphraseRecord(stored[SYNC_PASSPHRASE_KEY]);
}

async function hasSyncPassphrase() {
  return (await getPassphraseRecord()) !== null;
}

async function getPendingPassphrase() {
  const stored = await chrome.storage.session.get(SYNC_PENDING_PASSPHRASE_KEY);
  const value = stored ? stored[SYNC_PENDING_PASSPHRASE_KEY] : "";
  return typeof value === "string" && value ? value : "";
}

/**
 * Registers a sync passphrase.
 *
 * mode "use" (default):
 * - No local record yet → the passphrase is parked in chrome.storage.session
 *   and becomes active on the first successful pull (which adopts the salt
 *   used by the other devices).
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
    await storePassphraseRecord(normalized, randomSalt());
    await chrome.storage.session.remove(SYNC_PENDING_PASSPHRASE_KEY);
    return { passphraseActive: true };
  }

  const record = await getPassphraseRecord();
  if (record && (await verifyAgainstRecord(normalized, record))) {
    await chrome.storage.session.remove(SYNC_PENDING_PASSPHRASE_KEY);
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

async function clearSyncPassphrase() {
  await chrome.storage.local.remove([SYNC_PASSPHRASE_KEY, SYNC_ENCRYPTION_KEY]);
  await chrome.storage.session.remove(SYNC_PENDING_PASSPHRASE_KEY);
  return { passphraseActive: false };
}

async function getSyncCryptoState() {
  const [passphraseActive, pending] = await Promise.all([
    hasSyncPassphrase(),
    getPendingPassphrase(),
  ]);
  return { passphraseActive, pending: Boolean(pending) };
}

async function encryptSyncPayload(value) {
  const plaintext = typeof value === "string" ? value : JSON.stringify(value);
  let record = await getPassphraseRecord();

  // Reaching an encryption step with only a pending passphrase means this
  // device is about to push before it ever pulled (typically the very
  // first device, where the cloud profile is still empty). Promote the
  // pending passphrase into a full local record with a fresh salt so the
  // push can proceed; other devices adopt this salt on their next pull.
  if (!record) {
    const pending = await getPendingPassphrase();
    if (pending) {
      record = await storePassphraseRecord(pending, randomSalt());
      await chrome.storage.session.remove(SYNC_PENDING_PASSPHRASE_KEY);
    }
  }

  if (record) {
    const encrypted = await encryptWithRawKey(
      base64ToBytes(record.key),
      plaintext,
    );
    return `${SYNC_ENCRYPTION_V2_PREFIX}${record.salt}.${bytesToBase64(encrypted.iv)}.${bytesToBase64(encrypted.data)}`;
  }

  const keyBytes = base64ToBytes(await getSyncEncryptionKey());
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    keyBytes,
    { name: "AES-GCM" },
    false,
    ["encrypt"],
  );
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv },
      cryptoKey,
      new TextEncoder().encode(plaintext),
    ),
  );
  return `${SYNC_ENCRYPTION_PREFIX}${bytesToBase64(iv)}.${bytesToBase64(ciphertext)}`;
}

async function decryptSyncPayload(value) {
  if (typeof value !== "string") {
    throw new Error("Cloud session payload is not encrypted with this key.");
  }
  if (value.startsWith(SYNC_ENCRYPTION_V2_PREFIX)) {
    return decryptV2Payload(value.slice(SYNC_ENCRYPTION_V2_PREFIX.length));
  }
  if (value.startsWith(SYNC_ENCRYPTION_PREFIX)) {
    return decryptLegacyPayload(value.slice(SYNC_ENCRYPTION_PREFIX.length));
  }
  throw new Error("Cloud session payload is not encrypted with this key.");
}

// v2 body: <salt>.<iv>.<ciphertext>, all base64. Decryption tries, in
// order: a pending passphrase entered on this device (adopting the
// envelope's salt on success), then the locally stored record when its
// salt matches the envelope.
async function decryptV2Payload(body) {
  const parts = body.split(".");
  if (parts.length !== 3 || parts.some((part) => !part)) {
    throw new Error("Cloud session payload is malformed.");
  }
  const [saltBase64, ivBase64, dataBase64] = parts;

  const pending = await getPendingPassphrase();
  if (pending) {
    try {
      const plaintext = await decryptWithDerivedKey(
        pending,
        saltBase64,
        ivBase64,
        dataBase64,
      );
      await storePassphraseRecord(pending, base64ToBytes(saltBase64));
      await chrome.storage.session.remove(SYNC_PENDING_PASSPHRASE_KEY);
      return plaintext;
    } catch {
      throw new Error("Incorrect sync passphrase. Check it and pull again.");
    }
  }

  const record = await getPassphraseRecord();
  if (record && record.salt === saltBase64) {
    try {
      return await decryptWithRawKey(
        base64ToBytes(record.key),
        ivBase64,
        dataBase64,
      );
    } catch {
      throw new Error(
        "Could not decrypt the cloud session data (corrupted payload).",
      );
    }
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

async function decryptLegacyPayload(body) {
  const separator = body.indexOf(".");
  if (separator <= 0) {
    throw new Error("Cloud session payload is malformed.");
  }
  const iv = base64ToBytes(body.slice(0, separator));
  const ciphertext = base64ToBytes(body.slice(separator + 1));
  const keyBytes = base64ToBytes(await getSyncEncryptionKey());
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    keyBytes,
    { name: "AES-GCM" },
    false,
    ["decrypt"],
  );

  let plaintext;
  try {
    plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv },
      cryptoKey,
      ciphertext,
    );
  } catch {
    throw new Error(
      "Could not decrypt the cloud session data (key mismatch or corrupted payload).",
    );
  }
  return new TextDecoder().decode(plaintext);
}

// Persists the passphrase record derived from `passphrase` + `salt` and
// returns the stored record.
async function storePassphraseRecord(passphrase, saltBytes) {
  const key = await derivePassphraseKey(passphrase, saltBytes);
  const exported = new Uint8Array(await crypto.subtle.exportKey("raw", key));
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const checkData = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv },
      key,
      new TextEncoder().encode(CHECK_PLAINTEXT),
    ),
  );
  const record = {
    salt: bytesToBase64(saltBytes),
    key: bytesToBase64(exported),
    check: { iv: bytesToBase64(iv), data: bytesToBase64(checkData) },
  };
  await chrome.storage.local.set({ [SYNC_PASSPHRASE_KEY]: record });
  return record;
}

function randomSalt() {
  return crypto.getRandomValues(new Uint8Array(SALT_BYTES));
}

async function verifyAgainstRecord(passphrase, record) {
  try {
    const key = await derivePassphraseKey(
      passphrase,
      base64ToBytes(record.salt),
    );
    if (!record.check.iv || !record.check.data) {
      return false;
    }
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

async function derivePassphraseKey(passphrase, saltBytes) {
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
      iterations: PASSPHRASE_ITERATIONS,
      hash: PASSPHRASE_HASH,
    },
    material,
    { name: "AES-GCM", length: KEY_BYTES * 8 },
    true,
    ["encrypt", "decrypt"],
  );
}

async function decryptWithDerivedKey(passphrase, saltBase64, ivBase64, dataBase64) {
  const key = await derivePassphraseKey(passphrase, base64ToBytes(saltBase64));
  return decryptWithCryptoKey(key, ivBase64, dataBase64);
}

async function decryptWithRawKey(keyBytes, ivBase64, dataBase64) {
  const key = await crypto.subtle.importKey(
    "raw",
    keyBytes,
    { name: "AES-GCM" },
    false,
    ["decrypt"],
  );
  return decryptWithCryptoKey(key, ivBase64, dataBase64);
}

async function encryptWithRawKey(keyBytes, plaintext) {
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
      { name: "AES-GCM", iv },
      key,
      new TextEncoder().encode(plaintext),
    ),
  );
  return { iv, data };
}

async function decryptWithCryptoKey(cryptoKey, ivBase64, dataBase64) {
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: base64ToBytes(ivBase64) },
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
