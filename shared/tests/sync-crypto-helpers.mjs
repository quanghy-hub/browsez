// Shared harness for the sync crypto suites (shared/tests/sync-crypto-*.test.mjs).
//
// The sync crypto module (AES-GCM + PBKDF2 envelopes) is shared by session and
// pacs: shared/sync-core/crypto.global.js is a classic script both apps load
// (importScripts in src/background.js, plus the manifest script list in pacs).
// It is tested once here, at its canonical path, instead of once per app.
//
// The harness mirrors the background service worker: a vm context with the
// chrome.storage.local/session shims, WebCrypto and the base64 helpers, then
// the module source evaluated inside it the way importScripts loads it.
//
// This file is intentionally not named *.test.mjs so `node --test` ignores it.
import fs from "node:fs";
import path from "node:path";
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
  path.join(REPO_ROOT, "shared", "sync-core", "crypto-keys.global.js"),
  path.join(REPO_ROOT, "shared", "sync-core", "crypto-envelope.global.js"),
  path.join(REPO_ROOT, "shared", "sync-core", "crypto-adopt.global.js"),
].map((file) => fs.readFileSync(file, "utf8"));

// Envelope fields: enc:v4:p.<iterations>.<salt>.<syncSeq>.<iv>.<ciphertext>
export const envelopeSalt = (envelope) => envelope.split(".")[2];
export const envelopeIterations = (envelope) => Number(envelope.split(".")[1]);
export const envelopeSeq = (envelope) => Number(envelope.split(".")[3]);

// An envelope that could never have been written by a trusted device: the
// salt is random and the ciphertext does not match it.
export function junkPassphraseEnvelope(iterations = 100000) {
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
export function countPassphraseDerivations(harness) {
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

export function createCryptoHarness() {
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
