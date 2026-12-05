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
      randomSalt(),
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

  await chrome.storage.session.set({ [SYNC_PENDING_PASSPHRASE_KEY]: normalized });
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

// Additional authenticated data for v3 envelopes (app + profile id only).
// Kept verbatim so blobs written by older builds still decrypt.
function syncAdditionalData(profileId) {
  return new TextEncoder().encode(
    `browsez-sync|${syncAppId()}|${profileId || ""}`,
  );
}

// Additional authenticated data for v4 envelopes. It now covers the sync
// sequence, which lives outside the ciphertext, so the server cannot take an
// old blob and raise its sequence to make it look newer.
function syncV4AdditionalData(profileId, syncSeq) {
  return new TextEncoder().encode(
    `browsez-sync-v4|${syncAppId()}|${profileId || ""}|seq:${normalizeSyncSeq(syncSeq)}`,
  );
}

function normalizeSyncSeq(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function parseSyncSeq(text) {
  if (!/^(?:0|[1-9][0-9]{0,15})$/.test(text)) {
    throw malformedPayloadError();
  }
  const seq = Number(text);
  if (!Number.isSafeInteger(seq)) {
    throw malformedPayloadError();
  }
  return seq;
}

// The sync sequence the payload carries, used when the caller does not pass
// it in `context.syncSeq`.
function payloadSyncSeq(value) {
  if (value && typeof value === "object") {
    return normalizeSyncSeq(value.syncSeq);
  }
  if (typeof value === "string") {
    try {
      return normalizeSyncSeq(JSON.parse(value)?.syncSeq);
    } catch {
      return 0;
    }
  }
  return 0;
}

function resolvePayloadSyncSeq(value, context) {
  // The sequence the payload itself carries wins: that is the value the next
  // pull compares against, so the tag has to cover exactly that one.
  const fromPayload = payloadSyncSeq(value);
  if (fromPayload > 0) {
    return fromPayload;
  }
  return Number.isSafeInteger(context.syncSeq) && context.syncSeq >= 0
    ? context.syncSeq
    : 0;
}

/**
 * Encrypts a cloud profile payload.
 *
 * context.profileId binds the envelope to that profile. The sync sequence
 * carried by the payload (or `context.syncSeq` when the payload has none) is
 * bound into the additional data as well. context.remoteProfiles (the
 * profiles currently in the cloud) lets a device that only has a pending
 * passphrase adopt the salt the other devices already use instead of
 * creating a divergent one.
 */
async function encryptSyncPayload(value, context = {}) {
  const plaintext = typeof value === "string" ? value : JSON.stringify(value);
  const syncSeq = resolvePayloadSyncSeq(value, context);
  const additionalData = syncV4AdditionalData(context.profileId, syncSeq);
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
    // Never advertise an iteration count below the current floor, whatever an
    // older record happens to hold.
    const iterations =
      normalizeIterations(record.iterations) || PASSPHRASE_ITERATIONS;
    const encrypted = await encryptWithRawKey(
      base64ToBytes(record.key),
      plaintext,
      additionalData,
    );
    return `${SYNC_ENCRYPTION_V4_PREFIX}p.${iterations}.${record.salt}.${syncSeq}.${bytesToBase64(encrypted.iv)}.${bytesToBase64(encrypted.data)}`;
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
  return `${SYNC_ENCRYPTION_V4_PREFIX}k.${syncSeq}.${bytesToBase64(encrypted.iv)}.${bytesToBase64(encrypted.data)}`;
}

async function decryptSyncPayload(value, context = {}) {
  const envelope = parseSyncEnvelope(value, context.profileId);
  assertFreshSyncSeq(envelope, context.syncSeq);
  if (envelope.mode === "passphrase") {
    return decryptPassphraseEnvelope(envelope);
  }
  return decryptLocalKeyEnvelope(envelope);
}

// v4 envelopes authenticate their sync sequence, and callers may pass the
// sequence they already synced for this profile (`context.syncSeq`). A blob
// carrying an older sequence than that baseline is a replay/rollback and is
// refused before any key is derived.
function assertFreshSyncSeq(envelope, expected) {
  if (envelope.syncSeq === null || !Number.isSafeInteger(expected)) {
    return;
  }
  if (envelope.syncSeq < expected) {
    throw new Error(
      "Cloud session payload is older than this device's last sync (replayed).",
    );
  }
}

function malformedPayloadError() {
  return new Error("Cloud session payload is malformed.");
}

// Parses any supported envelope into
// { mode: "passphrase" | "local", salt, iterations, iv, data, syncSeq, additionalData }.
// `syncSeq` is null for envelopes written before v4.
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

  if (value.startsWith(SYNC_ENCRYPTION_V4_PREFIX)) {
    const body = value.slice(SYNC_ENCRYPTION_V4_PREFIX.length);
    if (body.startsWith("p.")) {
      const [, iterationsText, salt, syncSeqText, iv, data] = split(body, 6);
      const iterations = normalizeIterations(Number(iterationsText));
      if (!iterations) {
        throw malformedPayloadError();
      }
      const syncSeq = parseSyncSeq(syncSeqText);
      return {
        mode: "passphrase",
        salt,
        iterations,
        iv,
        data,
        syncSeq,
        additionalData: syncV4AdditionalData(profileId, syncSeq),
      };
    }
    if (body.startsWith("k.")) {
      const [, syncSeqText, iv, data] = split(body, 4);
      const syncSeq = parseSyncSeq(syncSeqText);
      return {
        mode: "local",
        iv,
        data,
        syncSeq,
        additionalData: syncV4AdditionalData(profileId, syncSeq),
      };
    }
    throw malformedPayloadError();
  }
  if (value.startsWith(SYNC_ENCRYPTION_V3_PREFIX)) {
    const body = value.slice(SYNC_ENCRYPTION_V3_PREFIX.length);
    const additionalData = syncAdditionalData(profileId);
    if (body.startsWith("p.")) {
      const [, iterationsText, salt, iv, data] = split(body, 5);
      const iterations = normalizeIterations(Number(iterationsText));
      if (!iterations) {
        throw malformedPayloadError();
      }
      return {
        mode: "passphrase",
        salt,
        iterations,
        iv,
        data,
        syncSeq: null,
        additionalData,
      };
    }
    if (body.startsWith("k.")) {
      const [, iv, data] = split(body, 3);
      return { mode: "local", iv, data, syncSeq: null, additionalData };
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
      syncSeq: null,
      additionalData: null,
    };
  }
  if (value.startsWith(SYNC_ENCRYPTION_PREFIX)) {
    const [iv, data] = split(value.slice(SYNC_ENCRYPTION_PREFIX.length), 2);
    return { mode: "local", iv, data, syncSeq: null, additionalData: null };
  }
  throw new Error("Cloud session payload is not encrypted with this key.");
}

// Passphrase envelopes found in a cloud `profiles` map. At most
// MAX_ENVELOPE_ATTEMPTS distinct (iterations, salt) pairs are collected, so a
// blob carrying 50 envelopes cannot queue 50 PBKDF2 runs.
function collectPassphraseEnvelopes(remoteProfiles) {
  if (!remoteProfiles || typeof remoteProfiles !== "object") {
    return [];
  }
  const envelopes = [];
  const seen = new Set();
  Object.entries(remoteProfiles).forEach(([profileId, profile]) => {
    if (envelopes.length >= MAX_ENVELOPE_ATTEMPTS) {
      return;
    }
    if (typeof profile?.encrypted !== "string") {
      return;
    }
    try {
      const envelope = parseSyncEnvelope(profile.encrypted, profileId);
      if (envelope.mode !== "passphrase") {
        return;
      }
      const id = extraKeyId(envelope.iterations, envelope.salt);
      if (seen.has(id)) {
        return;
      }
      seen.add(id);
      envelopes.push(envelope);
    } catch {
      // Unreadable envelopes cannot donate a salt.
    }
  });
  return envelopes;
}

// Finds the salt the other devices already use for `passphrase` and stores
// it as this device's record. Returns null when the cloud holds no
// passphrase data, and throws when it does but `passphrase` opens none of it.
// At most MAX_ENVELOPE_ATTEMPTS salts are tried and the first success wins.
async function adoptCloudPassphraseSalt(passphrase, remoteProfiles) {
  const envelopes = collectPassphraseEnvelopes(remoteProfiles);
  if (!envelopes.length) {
    return null;
  }
  let attempts = 0;
  for (const envelope of envelopes) {
    if (attempts >= MAX_ENVELOPE_ATTEMPTS) {
      break;
    }
    attempts += 1;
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
      return await storeAdoptedRecord(passphrase, envelope, key);
    } catch {
      // Try the next salt.
    }
  }
  throw new Error(
    "This sync passphrase does not open the existing cloud data. Check it, or use Reset to start over with a new passphrase.",
  );
}

// Keys this device already holds that may open `envelope`: the record's own
// key when the salt matches, then any extra key for that salt (older records
// keyed their extras by salt alone, newer ones by `<iterations>:<salt>`).
function storedKeyCandidates(record, envelope) {
  if (!record) {
    return [];
  }
  const candidates = [];
  if (record.salt === envelope.salt) {
    candidates.push(record.key);
  }
  [extraKeyId(envelope.iterations, envelope.salt), envelope.salt].forEach(
    (id) => {
      const entry = record.extraKeys[id];
      if (entry?.key) {
        candidates.push(entry.key);
      }
    },
  );
  return [...new Set(candidates)];
}

// Decryption tries, in order: the keys stored for the envelope's salt, then
// a pending passphrase entered on this device, then the passphrase verified
// earlier in this browser session. A passphrase that opens the envelope is
// remembered: as an extra key when it matches the local record, as the new
// record otherwise (the passphrase was rotated on another device).
async function decryptPassphraseEnvelope(envelope) {
  const record = await getPassphraseRecord();
  const knownKeys = storedKeyCandidates(record, envelope);
  for (const knownKey of knownKeys) {
    try {
      return await decryptWithRawKey(
        base64ToBytes(knownKey),
        envelope.iv,
        envelope.data,
        envelope.additionalData,
      );
    } catch {
      // Try the next stored key (an older derivation for the same salt).
    }
  }
  if (knownKeys.length) {
    throw new Error(
      "Could not decrypt the cloud session data (corrupted or tampered payload).",
    );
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
  if (record && (await verifyAgainstRecord(passphrase, record))) {
    if (
      extraKeyId(envelope.iterations, envelope.salt) ===
      extraKeyId(record.iterations, record.salt)
    ) {
      return;
    }
    await addExtraKey(record, envelope.iterations, envelope.salt, key);
    return;
  }
  await storeAdoptedRecord(passphrase, envelope, key);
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
    key: bytesToBase64(exported),
    check: { iv: bytesToBase64(iv), data: bytesToBase64(checkData) },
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
      [id]: { key: bytesToBase64(exported), createdAt: Date.now() },
    }),
  };
  await chrome.storage.local.set({ [SYNC_PASSPHRASE_KEY]: next });
  return next;
}

// Stores a record for a salt that was read from a cloud envelope. The
// iteration count that travelled with it is untrusted, so the record never
// drops below PASSPHRASE_ITERATIONS. When the envelope was below that floor
// the record gets a fresh salt at the floor (so the weak derivation can never
// shadow the strong one for the same salt) and the weak key is kept in
// extraKeys, which keeps the blobs already written with it readable here.
async function storeAdoptedRecord(passphrase, envelope, derivedKey) {
  const iterations = adoptIterations(envelope.iterations);
  if (!iterations) {
    throw malformedPayloadError();
  }
  const saltBytes = base64ToBytes(envelope.salt);
  if (iterations === envelope.iterations) {
    return storePassphraseRecord(passphrase, saltBytes, iterations, derivedKey);
  }
  const weakKey =
    derivedKey ||
    (await derivePassphraseKey(passphrase, saltBytes, envelope.iterations));
  const record = await storePassphraseRecord(
    passphrase,
    randomSalt(),
    iterations,
  );
  return addExtraKey(record, envelope.iterations, envelope.salt, weakKey);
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
