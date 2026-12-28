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
  "src/background.cookies.js",
  "src/background.storage.js",
  "src/background.session.js",
  "src/shared/sync-core/sync-orchestration.global.js",
  "src/shared/sync-core/orchestration-bootstrap.global.js",
  "src/shared/sync-core/orchestration-apply.global.js",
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

test("getSyncApiCode keeps the code in local storage and migrates the session-only copy", async () => {
  const harness = createSessionHarness({
    localStore: {},
    sessionStore: { syncApiCode: "my-secret-token-123" },
  });

  const token = await harness.call("getSyncApiCode()");
  assert.equal(token, "my-secret-token-123");
  assert.equal(harness.localStore.syncApiCode, "my-secret-token-123");
  assert.equal(harness.sessionStore.syncApiCode, undefined);

  // A browser restart clears session storage; the code is still there.
  const token2 = await harness.call("getSyncApiCode()");
  assert.equal(token2, "my-secret-token-123");
});

test("siteCookieDomains adds parent domains and stops at public suffixes", async () => {
  const harness = createSessionHarness();
  const domains = (host) =>
    harness.call(`siteCookieDomains(${JSON.stringify(host)})`).join(" ");
  assert.equal(domains("www.example.com"), "www.example.com example.com");
  assert.equal(domains("mail.google.com"), "mail.google.com google.com");
  assert.equal(
    domains("a.b.example.co.uk"),
    "a.b.example.co.uk b.example.co.uk example.co.uk",
  );
  assert.equal(domains("pacs.benhvien.gov.vn"), "pacs.benhvien.gov.vn benhvien.gov.vn");
  assert.equal(domains("user.github.io"), "user.github.io");
  assert.equal(domains("example.com"), "example.com");
  assert.equal(domains("113.161.160.233"), "113.161.160.233");
  assert.equal(domains("localhost"), "localhost");
});

test("saveSession captures the login cookie the parent domain holds", async () => {
  const cookie = (name, domain, hostOnly) => ({
    name,
    value: `${name}-value`,
    domain,
    hostOnly,
    path: "/",
    secure: true,
    httpOnly: true,
  });
  const harness = createSessionHarness({
    url: "https://www.example.com/feed",
    cookies: [
      cookie("pref", "www.example.com", true),
      cookie("auth", ".example.com", false),
      // Sent only to its own host, not to www.
      cookie("root_only", "example.com", true),
      cookie("other_app", "shop.example.com", true),
    ],
  });

  const added = await harness.call("addSite('https://www.example.com/feed')");
  const saved = await harness.call(`saveSession('${added.site.id}', 0)`);
  const site = saved.state.sites.find((item) => item.id === added.site.id);
  assert.deepEqual(
    Array.from(site.sessions[0].cookies, (item) => item.name).sort(),
    ["auth", "pref"],
  );
  assert.equal(
    harness.call("cookieBelongsToHost({ domain: '.example.com' }, 'www.example.com')"),
    true,
  );
  assert.equal(
    harness.call("cookieBelongsToHost({ domain: '.co.uk' }, 'www.example.co.uk')"),
    false,
  );
});

test("a Switch keeps the login it replaced so it can be put back", async () => {
  const login = (value) => ({
    name: "sid",
    value,
    domain: "example.com",
    path: "/",
    secure: true,
    httpOnly: true,
  });
  const harness = createSessionHarness({ cookies: [login("account-a")] });
  const added = await harness.call("addSite('https://example.com')");
  const siteId = added.site.id;
  await harness.call(`saveSession('${siteId}', 0)`);

  // The user logs in as someone else and never saves that login.
  harness.cookiesList.splice(0, harness.cookiesList.length, login("unsaved-c"));
  const switched = await harness.call(`applySession('${siteId}', 0, 'current')`);
  assert.equal(switched.switchBackup.cookies, 1);
  assert.deepEqual(harness.cookiesList.map((item) => item.value), ["account-a"]);

  const info = await harness.call("getActiveTabInfo()");
  assert.equal(info.switchBackup.cookies, 1);

  const restored = await harness.call(`restoreSwitchBackup('${siteId}')`);
  assert.equal(restored.restored, 1);
  assert.deepEqual(harness.cookiesList.map((item) => item.value), ["unsaved-c"]);
});

test("removing a site and saving over a slot can both be undone", async () => {
  const harness = createSessionHarness({
    cookies: [
      { name: "sid", value: "new", domain: "example.com", path: "/", secure: true },
    ],
  });
  const first = await harness.call("addSite('https://example.com')");
  await harness.call("addSite('https://second.example')");
  const site = structuredClone(first.site);
  site.sessions[0] = {
    name: "Work",
    updatedAt: 1,
    cookies: [{ name: "sid", value: "old", domain: "example.com" }],
    localStorage: {},
    sessionStorage: {},
  };
  harness.context.__site = site;
  await harness.call("getState().then((s) => { s.sites[0] = globalThis.__site; return setState(s); })");

  let state = await harness.call(`removeSite('${site.id}')`);
  assert.equal(state.sites.length, 1);
  state = await harness.call(`restoreSite(globalThis.__site, 0)`);
  assert.deepEqual(Array.from(state.sites, (item) => item.host), ["example.com", "second.example"]);
  state = await harness.call(`restoreSite(globalThis.__site, 0)`);
  assert.equal(state.sites.length, 2, "a second undo does not duplicate the site");

  const previous = structuredClone(site.sessions[0]);
  await harness.call(`saveSession('${site.id}', 0)`);
  harness.context.__previous = previous;
  state = await harness.call(`replaceSession('${site.id}', 0, globalThis.__previous, null)`);
  assert.equal(state.sites[0].sessions[0].name, "Work");
  assert.equal(state.sites[0].sessions[0].cookies[0].value, "old");
  assert.equal(state.sites[0].activeSlot, null);
});

test("Android browsers default to the mobile profile", async () => {
  const android = createSessionHarness({
    navigator: { userAgent: "Mozilla/5.0 (Linux; Android 14) Chrome/130.0 Mobile" },
  });
  assert.equal(await android.call("getActiveProfileId()"), "mobile");
  const desktop = createSessionHarness({
    navigator: { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/130.0" },
  });
  assert.equal(await desktop.call("getActiveProfileId()"), "macos");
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
          tabs: [{ id: 88, url: "", incognito: Boolean(createData.incognito) }],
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
    navigator: options.navigator,
  });

  vm.runInContext(sessionSources, context);

  return {
    call: (expression) => vm.runInContext(expression, context),
    context,
    localStore,
    sessionStore,
    cookiesList,
    createdTabs,
    createdWindows,
  };
}

test("cookie domain parsing rejects URL parser-confusion payloads", async () => {
  const harness = createSessionHarness();
  assert.equal(
    await harness.call(`cookieBelongsToHost({ domain: "other.example?.hospital.example", hostOnly: true }, "hospital.example")`),
    false,
  );
  assert.equal(
    await harness.call(`cookieBelongsToHost({ domain: "other.example/.hospital.example", hostOnly: true }, "hospital.example")`),
    false,
  );
  assert.equal(
    await harness.call(`cookieUrl({ domain: "other.example#.hospital.example", secure: true, path: "/" })`),
    "",
  );
  assert.equal(
    await harness.call(`cookieUrl({ domain: ".sub.hospital.example", secure: true, path: "/api" })`),
    "https://sub.hospital.example/api",
  );
});

test("restoreSite validates site URL/host and permission", async () => {
  const denied = createSessionHarness({ denyPermissions: true });
  await assert.rejects(
    () => denied.call(`restoreSite({ id: "x", origin: "https://evil.example", host: "evil.example" }, 0)`),
    /permission/,
  );
  const allowed = createSessionHarness();
  await assert.rejects(
    () => allowed.call(`restoreSite({ id: "x", origin: "javascript:alert(1)", host: "com" }, 0)`),
    /valid http or https/,
  );
});

test("createSessionTab fails closed when incognito window is unavailable", async () => {
  const harness = createSessionHarness();
  harness.context.chrome.windows = undefined;
  await assert.rejects(
    () => harness.call(`createSessionTab("incognito")`),
    /Incognito windows are not supported/,
  );
  assert.equal(harness.createdTabs.length, 0);
});
