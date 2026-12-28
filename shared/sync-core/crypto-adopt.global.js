// Cloud-passphrase adoption and passphrase/local-key decryption (split from crypto.global.js).
// Loaded immediately after crypto-envelope.global.js. Cross-file calls
// go through BrowsezSyncCrypto at call time; bare globals are republished.
(function (root) {
  const ns = root.BrowsezSyncCrypto || (root.BrowsezSyncCrypto = {});
  const { MAX_ENVELOPE_ATTEMPTS, PASSPHRASE_ITERATIONS } = ns;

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
      const envelope = ns.parseSyncEnvelope(profile.encrypted, profileId);
      if (envelope.mode !== "passphrase") {
        return;
      }
      const id = ns.extraKeyId(envelope.iterations, envelope.salt);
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
  let totalIterations = 0;
  const MAX_TOTAL_ADOPT_ITERATIONS = 8000000;
  for (const envelope of envelopes) {
    if (attempts >= MAX_ENVELOPE_ATTEMPTS) {
      break;
    }
    if (totalIterations + envelope.iterations > MAX_TOTAL_ADOPT_ITERATIONS) {
      break;
    }
    attempts += 1;
    totalIterations += envelope.iterations;
    try {
      const saltBytes = ns.base64ToBytes(envelope.salt);
      const key = await ns.derivePassphraseKey(
        passphrase,
        saltBytes,
        envelope.iterations,
      );
      await ns.decryptWithCryptoKey(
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
  if (record.salt === envelope.salt && record.iterations === envelope.iterations) {
    candidates.push(record.key);
  }
  [ns.extraKeyId(envelope.iterations, envelope.salt), envelope.salt].forEach(
    (id) => {
      const entry = Object.prototype.hasOwnProperty.call(record.extraKeys, id)
        ? record.extraKeys[id]
        : null;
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
  const record = await ns.getPassphraseRecord();
  const knownKeys = storedKeyCandidates(record, envelope);
  for (const knownKey of knownKeys) {
    try {
      return await ns.decryptWithRawKey(
        ns.base64ToBytes(knownKey),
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

  const pending = await ns.getPendingPassphrase();
  const cached = await ns.getCachedPassphrase();
  const candidates = [...new Set([pending, cached].filter(Boolean))];
  for (const passphrase of candidates) {
    let key;
    let plaintext;
    try {
      key = await ns.derivePassphraseKey(
        passphrase,
        ns.base64ToBytes(envelope.salt),
        envelope.iterations,
      );
      plaintext = await ns.decryptWithCryptoKey(
        key,
        envelope.iv,
        envelope.data,
        envelope.additionalData,
      );
    } catch {
      continue;
    }
    await rememberPassphraseSalt(passphrase, envelope, key, record);
    await ns.promotePassphrase(passphrase);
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
  if (record && (await ns.verifyAgainstRecord(passphrase, record))) {
    if (
      ns.extraKeyId(envelope.iterations, envelope.salt) ===
      ns.extraKeyId(record.iterations, record.salt)
    ) {
      return;
    }
    await ns.addExtraKey(record, envelope.iterations, envelope.salt, key);
    return;
  }
  await storeAdoptedRecord(passphrase, envelope, key);
}

async function decryptLocalKeyEnvelope(envelope) {
  const storedKey = await ns.getStoredSyncEncryptionKey();
  if (!storedKey) {
    throw new Error(
      "This cloud data was encrypted with another device's local key. Set the same sync passphrase on both devices, then push from the source device.",
    );
  }
  try {
    return await ns.decryptWithRawKey(
      ns.base64ToBytes(storedKey),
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

// Stores a record for a salt that was read from a cloud envelope. The
// iteration count that travelled with it is untrusted, so the record never
// drops below PASSPHRASE_ITERATIONS. When the envelope was below that floor
// the record gets a fresh salt at the floor (so the weak derivation can never
// shadow the strong one for the same salt) and the weak key is kept in
// extraKeys, which keeps the blobs already written with it readable here.
async function storeAdoptedRecord(passphrase, envelope, derivedKey) {
  const iterations = ns.adoptIterations(envelope.iterations);
  if (!iterations) {
    throw ns.malformedPayloadError();
  }
  const saltBytes = ns.base64ToBytes(envelope.salt);
  if (iterations === envelope.iterations) {
    return ns.storePassphraseRecord(passphrase, saltBytes, iterations, derivedKey);
  }
  const weakKey =
    derivedKey ||
    (await ns.derivePassphraseKey(passphrase, saltBytes, envelope.iterations));
  const record = await ns.storePassphraseRecord(
    passphrase,
    ns.randomSalt(),
    iterations,
  );
  return ns.addExtraKey(record, envelope.iterations, envelope.salt, weakKey);
}

  Object.entries({ collectPassphraseEnvelopes, adoptCloudPassphraseSalt, storedKeyCandidates, decryptPassphraseEnvelope, rememberPassphraseSalt, decryptLocalKeyEnvelope, storeAdoptedRecord }).forEach(([name, fn]) => {
    root[name] = fn;
    Object.defineProperty(ns, name, {
      configurable: true, enumerable: true,
      get() { return root[name]; },
      set(value) { root[name] = value; },
    });
  });
})(typeof globalThis !== "undefined" ? globalThis : this);
