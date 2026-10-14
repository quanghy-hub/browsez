const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");

const sessionSources = [
  "src/shared.js",
  "src/background.constants.js",
  "src/background.state.js",
  "src/background.audio-state.js",
  "src/background.browser.js",
  "src/background.tabs.js",
  "src/background.cookies.js",
  "src/background.storage.js",
  "src/background.session.js",
  "src/background.sync.js",
]
  .map((path) => fs.readFileSync(path, "utf8"))
  .join("\n");

test("addSite adds a new site with normalized host and initial slots", async () => {
  const harness = createSessionHarness();

  const result = await harness.call("addSite('https://example.com/login')");
  assert.equal(result.added, true);
  assert.equal(result.site.host, "example.com");
  assert.equal(result.site.sessions.length, 2);
  assert.equal(result.site.sessions[0].name, "Session 1");
  assert.equal(result.site.sessions[1].name, "Session 2");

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

test("session slots management: addSession, renameSession, removeSession, restoreSession", async () => {
  const harness = createSessionHarness();
  const added = await harness.call("addSite('https://example.com')");
  const siteId = added.site.id;

  // Add session
  let state = await harness.call(`addSession('${siteId}')`);
  let site = state.sites.find((s) => s.id === siteId);
  assert.equal(site.sessions.length, 3);
  assert.equal(site.sessions[2].name, "Session 3");

  // Rename session
  state = await harness.call(`renameSession('${siteId}', 0, 'Admin User')`);
  site = state.sites.find((s) => s.id === siteId);
  assert.equal(site.sessions[0].name, "Admin User");

  // Remove session slot 1 (Session 2)
  state = await harness.call(`removeSession('${siteId}', 1)`);
  site = state.sites.find((s) => s.id === siteId);
  assert.equal(site.sessions.length, 2);
  assert.equal(site.sessions[0].name, "Admin User");
  assert.equal(site.sessions[1].name, "Session 2"); // Renumber default names

  // Cannot delete when only 1 session slot remains
  await harness.call(`removeSession('${siteId}', 1)`);
  await assert.rejects(
    () => harness.call(`removeSession('${siteId}', 0)`),
    /At least one session slot is required/,
  );

  // Restore session (Undo)
  const deletedSession = {
    name: "Restored Session",
    cookies: [],
    localStorage: {},
    sessionStorage: {},
  };
  state = await harness.call(
    `restoreSession('${siteId}', 1, ${JSON.stringify(deletedSession)}, 1)`,
  );
  site = state.sites.find((s) => s.id === siteId);
  assert.equal(site.sessions.length, 2);
  assert.equal(site.sessions[1].name, "Restored Session");
  assert.equal(site.activeSlot, 1);
});

test("saveSession captures cookies and webStorage into specified slot", async () => {
  const harness = createSessionHarness({
    cookies: [
      {
        name: "auth_token",
        value: "secret123",
        domain: "example.com",
        path: "/",
        secure: true,
        httpOnly: true,
      },
    ],
    localStorage: { theme: "dark", userId: "42" },
    sessionStorage: { tabState: "active" },
  });

  const added = await harness.call("addSite('https://example.com')");
  const siteId = added.site.id;

  const result = await harness.call(`saveSession('${siteId}', 0)`);
  assert.equal(result.saved.cookies, 1);
  assert.equal(result.saved.localStorage, 2);
  assert.equal(result.saved.sessionStorage, 1);

  const site = result.state.sites.find((s) => s.id === siteId);
  assert.equal(site.activeSlot, 0);
  assert.equal(site.sessions[0].cookies[0].name, "auth_token");
  assert.equal(site.sessions[0].localStorage.theme, "dark");
  assert.equal(site.sessions[0].sessionStorage.tabState, "active");
  assert.ok(site.sessions[0].updatedAt > 0);
});

test("applySession restores cookies and webStorage in normal, current, and incognito modes", async () => {
  const harness = createSessionHarness({
    cookies: [
      {
        name: "sess_id",
        value: "abc",
        domain: "example.com",
        path: "/",
        secure: true,
        httpOnly: false,
      },
    ],
    localStorage: { user: "test" },
    sessionStorage: {},
  });

  const added = await harness.call("addSite('https://example.com')");
  const siteId = added.site.id;
  await harness.call(`saveSession('${siteId}', 0)`);

  // Apply to current tab
  let applyRes = await harness.call(`applySession('${siteId}', 0, 'current')`);
  assert.equal(applyRes.mode, "current");
  assert.equal(applyRes.restored, 1);
  assert.equal(applyRes.restoredStorage.localStorage, 1);

  // Apply to new normal tab
  applyRes = await harness.call(`applySession('${siteId}', 0, 'normal')`);
  assert.equal(applyRes.mode, "normal");
  assert.equal(harness.createdTabs.length, 1);

  // Apply to incognito tab
  applyRes = await harness.call(`applySession('${siteId}', 0, 'incognito')`);
  assert.equal(applyRes.mode, "incognito");
  assert.equal(harness.createdWindows.length, 1);
  assert.equal(harness.createdWindows[0].incognito, true);
});

test("applySession only restores cookies that belong to the site", async () => {
  const cookie = (name, domain) => ({
    name,
    value: `${name}-value`,
    domain,
    path: "/",
    secure: true,
    httpOnly: false,
  });
  // A synced session can carry a cookie for any domain; it must not be
  // planted on this site.
  const harness = createSessionHarness({
    localStore: {
      sessionSwitcherState: {
        sites: [
          {
            id: "site-1",
            origin: "https://example.com",
            host: "example.com",
            activeSlot: 0,
            sessions: [
              {
                name: "Synced",
                cookies: [cookie("sess_id", "example.com"), cookie("planted", "bank.example")],
                localStorage: {},
                sessionStorage: {},
              },
            ],
          },
        ],
      },
    },
  });

  const applyRes = await harness.call("applySession('site-1', 0, 'current')");
  assert.equal(applyRes.restored, 1);
  assert.deepEqual(
    harness.cookiesList.map((item) => item.name),
    ["sess_id"],
  );
});

test("switchProfile switches profiles and isolates site states", async () => {
  const harness = createSessionHarness();

  // Add site in default profile (mobile)
  await harness.call("addSite('https://mobile-site.com')");
  let state = await harness.call("getState()");
  assert.equal(state.sites.length, 1);
  assert.equal(state.sites[0].host, "mobile-site.com");

  // Switch to windows profile
  await harness.call("switchProfile('window')");
  state = await harness.call("getState()");
  assert.equal(state.sites.length, 0);

  // Add site in windows profile
  await harness.call("addSite('https://win-site.com')");
  state = await harness.call("getState()");
  assert.equal(state.sites.length, 1);
  assert.equal(state.sites[0].host, "win-site.com");

  // Switch back to mobile profile
  await harness.call("switchProfile('mobile')");
  state = await harness.call("getState()");
  assert.equal(state.sites.length, 1);
  assert.equal(state.sites[0].host, "mobile-site.com");
});

test("getSyncApiCode retrieves from session storage and migrates legacy local storage token", async () => {
  // Test local storage migration
  const harness = createSessionHarness({
    localStore: { syncApiCode: "my-secret-token-123" },
    sessionStore: {},
  });

  const token = await harness.call("getSyncApiCode()");
  assert.equal(token, "my-secret-token-123");
  assert.equal(harness.sessionStore.syncApiCode, "my-secret-token-123");
  assert.equal(harness.localStore.syncApiCode, undefined);

  // Test already migrated in session storage
  const token2 = await harness.call("getSyncApiCode()");
  assert.equal(token2, "my-secret-token-123");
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
    cookies: {
      async getAllCookieStores() {
        return [{ id: "0", tabIds: [1, 2, 3] }];
      },
      async getAll(details) {
        return cookiesList.filter(
          (c) => !details.domain || c.domain.includes(details.domain),
        );
      },
      async remove(details) {
        const idx = cookiesList.findIndex((c) => c.name === details.name);
        if (idx >= 0) {
          cookiesList.splice(idx, 1);
          return { name: details.name };
        }
        return null;
      },
      async set(details) {
        cookiesList.push(details);
        return details;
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
    // Timers are stubbed: the debounced auto-sync must never schedule real
    // timers in unit tests, and waitForTabComplete resolves through the
    // mock's onUpdated listeners instead of its timeout.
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
