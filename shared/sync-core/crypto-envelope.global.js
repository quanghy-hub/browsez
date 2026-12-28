// Sync sequence / envelope parsing and encrypt/decrypt entry points (split from crypto.global.js).
// Loaded immediately after crypto-keys.global.js. Cross-file calls go
// through BrowsezSyncCrypto at call time; bare globals are republished.
(function (root) {
  const ns = root.BrowsezSyncCrypto || (root.BrowsezSyncCrypto = {});
  const { SYNC_ENCRYPTION_PREFIX, SYNC_ENCRYPTION_V2_PREFIX, SYNC_ENCRYPTION_V3_PREFIX, SYNC_ENCRYPTION_V4_PREFIX, LEGACY_PASSPHRASE_ITERATIONS, PASSPHRASE_ITERATIONS, SALT_BYTES, IV_BYTES } = ns;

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
  let record = await ns.getPassphraseRecord();

  if (!record) {
    const pending = await ns.getPendingPassphrase();
    if (pending) {
      record =
        (await ns.adoptCloudPassphraseSalt(pending, context.remoteProfiles)) ||
        (await ns.storePassphraseRecord(
          pending,
          ns.randomSalt(),
          PASSPHRASE_ITERATIONS,
        ));
      await ns.promotePassphrase(pending);
    }
  }

  if (record) {
    // Wire header matches record.key's actual PBKDF2 derivation (floor MIN_PASSPHRASE_ITERATIONS;
    // new salts derive at PASSPHRASE_ITERATIONS). Changing only the header would break decryption.
    const iterations =
      ns.normalizeIterations(record.iterations) || PASSPHRASE_ITERATIONS;
    const encrypted = await ns.encryptWithRawKey(
      ns.base64ToBytes(record.key),
      plaintext,
      additionalData,
    );
    return `${SYNC_ENCRYPTION_V4_PREFIX}p.${iterations}.${record.salt}.${syncSeq}.${ns.bytesToBase64(encrypted.iv)}.${ns.bytesToBase64(encrypted.data)}`;
  }

  // Without a passphrase this device can only use its own local key. Never
  // replace passphrase-protected cloud data with something the other
  // devices cannot read.
  if (ns.collectPassphraseEnvelopes(context.remoteProfiles).length) {
    throw new Error(
      "Cloud sync data is protected by a sync passphrase. Enter it in settings before pushing.",
    );
  }

  const encrypted = await ns.encryptWithRawKey(
    ns.base64ToBytes(await ns.getSyncEncryptionKey()),
    plaintext,
    additionalData,
  );
  return `${SYNC_ENCRYPTION_V4_PREFIX}k.${syncSeq}.${ns.bytesToBase64(encrypted.iv)}.${ns.bytesToBase64(encrypted.data)}`;
}

async function decryptSyncPayload(value, context = {}) {
  const envelope = parseSyncEnvelope(value, context.profileId);
  assertFreshSyncSeq(envelope, context.syncSeq);
  if (envelope.mode === "passphrase") {
    return ns.decryptPassphraseEnvelope(envelope);
  }
  return ns.decryptLocalKeyEnvelope(envelope);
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

function assertValidSaltAndIv(salt, iv) {
  let ivBytes;
  try {
    ivBytes = ns.base64ToBytes(iv);
  } catch {
    throw malformedPayloadError();
  }
  if (ivBytes.length !== IV_BYTES) {
    throw malformedPayloadError();
  }
  if (salt !== undefined && salt !== null) {
    let saltBytes;
    try {
      saltBytes = ns.base64ToBytes(salt);
    } catch {
      throw malformedPayloadError();
    }
    if (saltBytes.length !== SALT_BYTES) {
      throw malformedPayloadError();
    }
  }
}

function parseStrictIterations(text) {
  if (!/^[1-9][0-9]{0,7}$/.test(text)) {
    throw malformedPayloadError();
  }
  const iterations = ns.normalizeIterations(Number(text));
  if (!iterations) {
    throw malformedPayloadError();
  }
  return iterations;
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
      const iterations = parseStrictIterations(iterationsText);
      const syncSeq = parseSyncSeq(syncSeqText);
      assertValidSaltAndIv(salt, iv);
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
      assertValidSaltAndIv(null, iv);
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
      const iterations = parseStrictIterations(iterationsText);
      assertValidSaltAndIv(salt, iv);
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
      assertValidSaltAndIv(null, iv);
      return { mode: "local", iv, data, syncSeq: null, additionalData };
    }
    throw malformedPayloadError();
  }
  if (value.startsWith(SYNC_ENCRYPTION_V2_PREFIX)) {
    const [salt, iv, data] = split(
      value.slice(SYNC_ENCRYPTION_V2_PREFIX.length),
      3,
    );
    assertValidSaltAndIv(salt, iv);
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
    assertValidSaltAndIv(null, iv);
    return { mode: "local", iv, data, syncSeq: null, additionalData: null };
  }
  throw new Error("Cloud session payload is not encrypted with this key.");
}

  Object.entries({ syncAppId, syncAdditionalData, syncV4AdditionalData, normalizeSyncSeq, parseSyncSeq, payloadSyncSeq, resolvePayloadSyncSeq, encryptSyncPayload, decryptSyncPayload, assertFreshSyncSeq, malformedPayloadError, parseSyncEnvelope }).forEach(([name, fn]) => {
    root[name] = fn;
    Object.defineProperty(ns, name, {
      configurable: true, enumerable: true,
      get() { return root[name]; },
      set(value) { root[name] = value; },
    });
  });
})(typeof globalThis !== "undefined" ? globalThis : this);
