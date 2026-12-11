const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");

const sessionSources = [
  "src/shared.js",
  "src/pacs-core-config.js",
  "src/shared/pacs-core/background.constants.js",
  "src/background.state.js",
  "src/shared/pacs-core/background.audio-state.js",
  "src/shared/pacs-core/background.browser.js",
  "src/shared/pacs-core/background.tabs.js",
  "src/background.sites.js",
  "src/background.storage.js",
  "src/shared/sync-core/sync-orchestration.global.js",
  "src/shared/sync-core/orchestration-bootstrap.global.js",
  "src/shared/sync-core/orchestration-apply.global.js",
  "src/background.sync.js",
]
  .map((path) => fs.readFileSync(path, "utf8"))
  .join("\n");

test("addSite adds a new site with normalized host and pacs disabled by default", async () => {
  const harness = createSessionHarness();

  const result = await harness.call("addSite('https://example.com/login')");
  assert.equal(result.added, true);
  assert.equal(result.site.host, "example.com");
  assert.equal(result.site.pacsViewerTabsEnabled, false);

  const duplicate = await harness.call("addSite('example.com')");
  assert.equal(duplicate.added, false);
  assert.equal(duplicate.state.sites.length, 1);
});

test("addSite rejects invalid URLs or missing permissions", async () => {
  const harness = createSessionHarness();

  await assert.rejects(
    () => harness.call("addSite('')"),
    /Enter a valid http or https site/,
  );

  const harnessNoPerm = createSessionHarness({ denyPermissions: true });
  await assert.rejects(
    () => harnessNoPerm.call("addSite('https://unauthorized.com')"),
    /Site permission has not been granted/,
  );
});

test("removeSite removes a configured site", async () => {
  const harness = createSessionHarness();
  const added = await harness.call("addSite('https://example.com')");
  const siteId = added.site.id;

  let state = await harness.call("getState()");
  assert.equal(state.sites.length, 1);

  state = await harness.call(`removeSite('${siteId}')`);
  assert.equal(state.sites.length, 0);
});

test("restoreSite puts a removed site back at its old index", async () => {
  const harness = createSessionHarness();
  const added = await harness.call("addSite('https://example.com')");

  let state = await harness.call(`removeSite('${added.site.id}')`);
  assert.equal(state.sites.length, 0);

  state = await harness.call(`restoreSite(${JSON.stringify(added.site)}, 0)`);
  assert.equal(state.sites.length, 1);
  assert.equal(state.sites[0].host, "example.com");

  // Undo twice must not duplicate the site.
  state = await harness.call(`restoreSite(${JSON.stringify(added.site)}, 0)`);
  assert.equal(state.sites.length, 1);
});

test("switchProfile switches profiles and isolates site states", async () => {
  const harness = createSessionHarness();

  // Add site in default profile (macos)
  await harness.call("addSite('https://mac-site.com')");
  let state = await harness.call("getState()");
  assert.equal(state.sites.length, 1);
  assert.equal(state.sites[0].host, "mac-site.com");

  // Switch to windows profile
  await harness.call("switchProfile('window')");
  state = await harness.call("getState()");
  assert.equal(state.sites.length, 0);

  // Add site in windows profile
  await harness.call("addSite('https://win-site.com')");
  state = await harness.call("getState()");
  assert.equal(state.sites.length, 1);
  assert.equal(state.sites[0].host, "win-site.com");

  // Switch back to macos profile
  await harness.call("switchProfile('macos')");
  state = await harness.call("getState()");
  assert.equal(state.sites.length, 1);
  assert.equal(state.sites[0].host, "mac-site.com");
});

test("getSyncApiCode prefers local storage and never reverse-migrates", async () => {
  const harness = createSessionHarness({
    localStore: { syncApiCode: "my-secret-token-123" },
    sessionStore: {},
  });

  const token = await harness.call("getSyncApiCode()");
  assert.equal(token, "my-secret-token-123");
  assert.equal(harness.localStore.syncApiCode, "my-secret-token-123");
  assert.equal(harness.sessionStore.syncApiCode, undefined);
});

test("getSyncApiCode migrates legacy session storage token to local", async () => {
  const harness = createSessionHarness({
    localStore: {},
    sessionStore: { syncApiCode: "legacy-session-token" },
  });

  const token = await harness.call("getSyncApiCode()");
  assert.equal(token, "legacy-session-token");
  assert.equal(harness.localStore.syncApiCode, "legacy-session-token");
  assert.equal(harness.sessionStore.syncApiCode, undefined);
});

function createSessionHarness(options = {}) {
  const localStore = options.localStore || {};
  const sessionStore = options.sessionStore || {};
  const cookiesList = options.cookies || [];
  const webStorageMock = {
    localStorage: options.localStorage || {},
    sessionStorage: options.sessionStorage || {},
  };
  const createdTabs = [];
  const createdWindows = [];
  const onUpdatedListeners = new Set();
  const tab = { id: 1, url: options.url || "https://example.com/dashboard" };

  const storageArea = (store) => ({
    async get(keys) {
      if (typeof keys === "string") return { [keys]: store[keys] };
      if (Array.isArray(keys)) {
        const res = {};
        keys.forEach((k) => {
          res[k] = store[k];
        });
        return res;
      }
      return { ...store };
    },
    async set(values) {
      Object.assign(store, values);
    },
    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      list.forEach((k) => delete store[k]);
    },
  });

  const chrome = {
    storage: {
      local: storageArea(localStore),
      session: storageArea(sessionStore),
    },
    permissions: {
      async contains({ origins }) {
        if (options.denyPermissions) return false;
        return true;
      },
    },
    tabs: {
      async query(q) {
        if (q.active) return [tab];
        return [tab];
      },
      async create(createProperties) {
        const newTab = {
          id: createdTabs.length + 10,
          url: createProperties.url || "",
        };
        createdTabs.push(newTab);
        return newTab;
      },
      async update(tabId, updateProperties) {
        setImmediate(() => {
          onUpdatedListeners.forEach((fn) => fn(tabId, { status: "complete" }));
        });
        return { id: tabId, ...updateProperties };
      },
      async reload(tabId) {
        setImmediate(() => {
          onUpdatedListeners.forEach((fn) => fn(tabId, { status: "complete" }));
        });
        return true;
      },
      onUpdated: {
        addListener(fn) {
          onUpdatedListeners.add(fn);
        },
        removeListener(fn) {
          onUpdatedListeners.delete(fn);
        },
      },
    },
    windows: {
      async create(createData) {
        const newWin = {
          id: 99,
          incognito: createData.incognito,
          tabs: [{ id: 88, url: "" }],
        };
        createdWindows.push(newWin);
        return newWin;
      },
    },
    scripting: {
      async executeScript({ func, args }) {
        if (func.name === "snapshotWebStorage") {
          return [{ result: webStorageMock }];
        }
        if (func.name === "restoreWebStorage") {
          const snapshot = args[0];
          return [
            {
              result: {
                localStorage: Object.keys(snapshot?.localStorage || {}).length,
                sessionStorage: Object.keys(snapshot?.sessionStorage || {})
                  .length,
              },
            },
          ];
        }
        return [{ result: null }];
      },
    },
    extension: {
      async isAllowedIncognitoAccess() {
        return true;
      },
    },
  };

  const context = vm.createContext({
    chrome,
    URL,
    Date,
    Math,
    Promise,
    clearTimeout() {},
    setTimeout() {
      return 1;
    },
    console,
    crypto,
  });

  vm.runInContext(sessionSources, context);

  return {
    call: (expression) => vm.runInContext(expression, context),
    localStore,
    sessionStore,
    cookiesList,
    createdTabs,
    createdWindows,
  };
}
