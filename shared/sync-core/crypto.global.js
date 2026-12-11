// End-to-end encryption for cloud sync payloads.
//
// Session data (cookies + web storage) can contain login credentials, so it
// is encrypted with AES-GCM (128-bit auth tag, random 12-byte IV per write)
// before it is sent to the Cloudflare Worker. The Worker and the R2 bucket
// only ever see the opaque `encrypted` string and never the plaintext.
//
// Envelopes written today (v4) bind the ciphertext to the sync app, the
// profile id AND the sync sequence of the payload through AES-GCM additional
// data, so the server can neither swap one profile's blob into another
// profile nor bump the sequence of an old blob to make it look fresh:
//
// - `enc:v4:p.<iterations>.<salt>.<syncSeq>.<iv>.<ciphertext>` (passphrase)
// - `enc:v4:k.<syncSeq>.<iv>.<ciphertext>` (local key mode)
//
// Older envelopes stay readable with their own (weaker) additional data:
//
// - `enc:v3:p.<iterations>.<salt>.<iv>.<ciphertext>` / `enc:v3:k.<iv>.<ciphertext>`
//   bind app + profile id only, so the sync sequence is not covered there.
// - `enc:v2:<salt>.<iv>.<ciphertext>` (passphrase, 310k iterations, no
//   additional data) and `enc:v1:<iv>.<ciphertext>` (local key, no
//   additional data).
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
//   are kept in `extraKeys` so their data stays readable — but only the
//   newest MAX_EXTRA_KEYS of them, because the parameter travelling in the
//   envelope (the iteration count) is untrusted: it is always floored at
//   PASSPHRASE_ITERATIONS before it is adopted, so a replayed or modified
//   envelope cannot downgrade later pushes.
//
// - Local key mode (single device / installs created before passphrases):
//   a random 32-byte key generated once and kept in chrome.storage.local.
//   It is only created when this device encrypts, never while decrypting.
//
// Neither the passphrase nor the keys ever leave this browser.

// Split note: this entry file is loaded first. It owns the namespace
// bootstrap (create-if-absent on BrowsezSyncCrypto), the shared constants
// and the raw AES/base64/PBKDF2 primitives. Siblings (crypto-keys,
// crypto-envelope, crypto-adopt) attach to the same namespace and are
// loaded immediately after this file; cross-file calls go through it at
// call time. Every function is also published as a bare global, exactly
// as the unsplit classic script exposed it.
(function (root) {
  const ns = root.BrowsezSyncCrypto || (root.BrowsezSyncCrypto = {});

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
const SYNC_ENCRYPTION_V4_PREFIX = "enc:v4:";

// PBKDF2 parameters. New salts use 600k iterations (OWASP 2023 guidance for
// PBKDF2-HMAC-SHA256). Records and v2 envelopes created before that keep
// their original 310k so existing cloud data stays readable, but an iteration
// count read from a cloud envelope is never adopted below
// PASSPHRASE_ITERATIONS and never above MAX_PASSPHRASE_ITERATIONS.
const PASSPHRASE_ITERATIONS = 600000;
const LEGACY_PASSPHRASE_ITERATIONS = 310000;
const MIN_PASSPHRASE_ITERATIONS = 100000;
const MAX_PASSPHRASE_ITERATIONS = 5000000;
const PASSPHRASE_HASH = "SHA-256";
const SALT_BYTES = 16;
const KEY_BYTES = 32;
const IV_BYTES = 12;
const CHECK_PLAINTEXT = "session-switcher-key-check";
// How many previously used keys a passphrase record keeps, and how many
// cloud envelopes a single adoption is allowed to try.
const MAX_EXTRA_KEYS = 3;
const MAX_ENVELOPE_ATTEMPTS = 8;

  Object.assign(ns, { SYNC_ENCRYPTION_KEY, SYNC_PASSPHRASE_KEY, SYNC_PENDING_PASSPHRASE_KEY, SYNC_PASSPHRASE_CACHE_KEY, SYNC_ENCRYPTION_PREFIX, SYNC_ENCRYPTION_V2_PREFIX, SYNC_ENCRYPTION_V3_PREFIX, SYNC_ENCRYPTION_V4_PREFIX, PASSPHRASE_ITERATIONS, LEGACY_PASSPHRASE_ITERATIONS, MIN_PASSPHRASE_ITERATIONS, MAX_PASSPHRASE_ITERATIONS, PASSPHRASE_HASH, SALT_BYTES, KEY_BYTES, IV_BYTES, CHECK_PLAINTEXT, MAX_EXTRA_KEYS, MAX_ENVELOPE_ATTEMPTS });
  [ SYNC_ENCRYPTION_KEY, SYNC_PASSPHRASE_KEY, SYNC_PENDING_PASSPHRASE_KEY, SYNC_PASSPHRASE_CACHE_KEY, SYNC_ENCRYPTION_PREFIX, SYNC_ENCRYPTION_V2_PREFIX, SYNC_ENCRYPTION_V3_PREFIX, SYNC_ENCRYPTION_V4_PREFIX, PASSPHRASE_ITERATIONS, LEGACY_PASSPHRASE_ITERATIONS, MIN_PASSPHRASE_ITERATIONS, MAX_PASSPHRASE_ITERATIONS, PASSPHRASE_HASH, SALT_BYTES, KEY_BYTES, IV_BYTES, CHECK_PLAINTEXT, MAX_EXTRA_KEYS, MAX_ENVELOPE_ATTEMPTS ].forEach((name) => { root[name] = ns[name]; });

function randomSalt() {
  return crypto.getRandomValues(new Uint8Array(SALT_BYTES));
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

  Object.entries({ randomSalt, derivePassphraseKey, aesGcmParams, decryptWithRawKey, encryptWithRawKey, decryptWithCryptoKey, bytesToBase64, base64ToBytes }).forEach(([name, fn]) => {
    root[name] = fn;
    Object.defineProperty(ns, name, {
      configurable: true, enumerable: true,
      get() { return root[name]; },
      set(value) { root[name] = value; },
    });
  });
})(typeof globalThis !== "undefined" ? globalThis : this);
