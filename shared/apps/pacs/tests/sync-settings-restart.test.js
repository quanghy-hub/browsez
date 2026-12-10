const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");

// Regression: the sync API credential must survive a browser restart.
// On mobile the process can be killed before any background sync runs the
// legacy session-to-local migration, so saveSyncConfigDraft must persist
// the credential to chrome.storage.local at save time.
const PLACEHOLDER = "fake-placeholder-sync-code-for-restart-test";

function createPopupHarness() {
  const localStore = {};
  const sessionStore = {};
  const storageArea = (store) => ({
    get(keys) {
      if (typeof keys === "string") return Promise.resolve({ [keys]: store[keys] });
      const res = {};
      (keys || []).forEach((k) => {
        res[k] = store[k];
      });
      return Promise.resolve(res);
    },
    set(values) {
      Object.assign(store, values);
      return Promise.resolve();
    },
    remove(keys) {
      (Array.isArray(keys) ? keys : [keys]).forEach((k) => delete store[k]);
      return Promise.resolve();
    },
  });
  const context = vm.createContext({
    console,
    chrome: {
      storage: { local: storageArea(localStore), session: storageArea(sessionStore) },
    },
    syncApiCode: { value: `  ${PLACEHOLDER}  ` },
    syncWorkerUrl: { value: "https://worker.example.invalid" },
  });
  const sources = ["src/popup.constants.js", "src/popup.actions.js"]
    .map((path) => fs.readFileSync(path, "utf8"))
    .join("\n");
  vm.runInContext(sources, context);
  return {
    localStore,
    sessionStore,
    call: (expr) => vm.runInContext(expr, context),
  };
}

test("saved sync credential survives a browser restart (session storage cleared)", async () => {
  const harness = createPopupHarness();

  harness.call("saveSyncConfigDraft()");

  // Simulate a browser restart: chrome.storage.session is wiped entirely,
  // chrome.storage.local persists.
  Object.keys(harness.sessionStore).forEach((k) => delete harness.sessionStore[k]);

  // Reading sync settings (local first, then the legacy session fallback)
  // must still return the placeholder credential from local storage.
  const savedLocal = await harness.call(
    "chrome.storage.local.get(['syncWorkerUrl', 'syncApiCode'])",
  );
  const savedSession = await harness.call("chrome.storage.session.get('syncApiCode')");
  const apiCode = savedLocal.syncApiCode || savedSession.syncApiCode || "";
  assert.equal(apiCode, PLACEHOLDER);
  assert.equal(harness.localStore.syncApiCode, PLACEHOLDER);
});
