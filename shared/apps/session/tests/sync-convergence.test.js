// Convergence tests for the sync layer. Three behaviours that silently lost
// data before are pinned here:
//  1. a change pushed by another device arrives on popup open and on browser
//     startup, without a manual Pull;
//  2. a wrong passphrase is reported as an error, never as "kept local data";
//  3. a profile that holds sites but not a single cookie is not treated as
//     empty and overwritten.
// The same file runs for both sync apps (session and pacs), so the two stay
// behaviourally in parity.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { pathToFileURL } = require("node:url");

const extensionSources = [
  "src/shared.js",
  "src/pacs-core-config.js",
  "src/shared/pacs-core/background.constants.js",
  "src/background.state.js",
  "src/shared/pacs-core/background.audio-state.js",
  "src/background.sync-api.js",
  "src/shared/sync-core/crypto.global.js",
  "src/shared/sync-core/crypto-keys.global.js",
  "src/shared/sync-core/crypto-envelope.global.js",
  "src/shared/sync-core/crypto-adopt.global.js",
  "src/shared/sync-core/sync-orchestration.global.js",
  "src/shared/sync-core/orchestration-bootstrap.global.js",
  "src/shared/sync-core/orchestration-apply.global.js",
  "src/background.sync.js",
].map((file) => fs.readFileSync(file, "utf8"));

const WORKER_URL = "https://worker.example";
const API_CODE = "secret";

// Tests run inside dist/<platform>/<app>, where a copy of the Worker sits in
// worker/src (pacs) or up the repo tree (shared/worker).
function workerUrl() {
  const local = path.join(process.cwd(), "worker", "src", "index.js");
  if (fs.existsSync(local)) {
    return pathToFileURL(local).href;
  }
  let dir = __dirname;
  while (dir !== path.dirname(dir)) {
    const candidate = path.join(dir, "shared", "worker", "src", "index.js");
    if (fs.existsSync(candidate)) {
      return pathToFileURL(candidate).href;
    }
    dir = path.dirname(dir);
  }
  throw new Error(`worker/src/index.js not found above ${__dirname}`);
}

async function loadWorker() {
  return (await import(workerUrl())).default;
}

function createBucket() {
  const store = new Map();
  let etagCounter = 0;
  return {
    store,
    async get(key) {
      if (!store.has(key)) return null;
      const { value, etag } = store.get(key);
      return { json: async () => JSON.parse(value), etag };
    },
    async put(key, value, options = {}) {
      const current = store.get(key);
      const onlyIf = options.onlyIf;
      if (onlyIf instanceof Headers) {
        if (onlyIf.get("If-None-Match") === "*" && current) return null;
      } else if (onlyIf?.etagMatches !== undefined) {
        if (current?.etag !== onlyIf.etagMatches) return null;
      }
      etagCounter += 1;
      store.set(key, { value, etag: `etag-${etagCounter}` });
      return { key };
    },
    async list() {
      return { objects: [...store.keys()].map((key) => ({ key })) };
    },
  };
}

function stateEntry(bucket) {
  for (const [key, entry] of bucket.store) {
    if (key.endsWith("state.v1.json")) return entry;
  }
  throw new Error("The Worker never stored a state object.");
}

let cloudCount = 0;

async function createCloud() {
  const worker = await loadWorker();
  const bucket = createBucket();
  const env = { EXTENSION_BUCKET: bucket, SYNC_API_KEY: API_CODE };
  const clientIp = `10.1.0.${(cloudCount += 1)}`;
  return {
    bucket,
    // The Worker rate-limits per client IP; each test cloud gets its own.
    fetch: (url, init) => {
      const request = new Request(url, init);
      request.headers.set("CF-Connecting-IP", clientIp);
      return worker.fetch(request, env);
    },
    readState() {
      return JSON.parse(stateEntry(bucket).value);
    },
    writeState(state) {
      stateEntry(bucket).value = JSON.stringify(state);
    },
  };
}

function createDevice(cloud, { profileId = "macos" } = {}) {
  const localStore = {
    syncWorkerUrl: WORKER_URL,
    syncProfile: profileId,
  };
  const sessionStore = { syncApiCode: API_CODE };
  const setCalls = [];
  const storageArea = (area, store) => ({
    async get(keys) {
      const requested = Array.isArray(keys) ? keys : [keys];
      return Object.fromEntries(requested.map((key) => [key, store[key]]));
    },
    async set(values) {
      setCalls.push({ area, keys: Object.keys(values) });
      Object.assign(store, structuredClone(values));
    },
    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      list.forEach((key) => delete store[key]);
    },
  });
  const context = vm.createContext({
    chrome: {
      storage: {
        local: storageArea("local", localStore),
        session: storageArea("session", sessionStore),
      },
    },
    console: { log() {}, error() {} },
    Date,
    URL,
    crypto,
    TextEncoder,
    TextDecoder,
    btoa,
    atob,
    // Auto-sync timers are driven explicitly by the tests.
    setTimeout: () => 0,
    clearTimeout: () => {},
    fetch: (url, init) => cloud.fetch(url, init),
    AbortController,
    updateDomainAudioTabs: async () => {},
    getActiveTab: async () => ({ id: 1, url: "https://example.com" }),
  });
  extensionSources.forEach((source) => vm.runInContext(source, context));
  const call = (expression) => vm.runInContext(expression, context);
  return {
    localStore,
    sessionStore,
    context,
    call,
    setCalls,
    async setSites(sites) {
      context.__sites = structuredClone(sites);
      await call("setState({ sites: globalThis.__sites })");
    },
    autoSync: () => call("runSerializedSync(runAutoSync)"),
    status: () => localStore.syncStatusText,
    statusType: () => localStore.syncStatusType,
    async hosts() {
      const state = await call("getState()");
      return Array.from(state.sites, (item) => item.host);
    },
  };
}

function site(host, cookies = [], sessions = null) {
  return {
    id: `id-${host}`,
    origin: `https://${host}`,
    host,
    sessions: sessions || [
      { name: "Session 1", cookies, localStorage: {}, sessionStorage: {} },
    ],
  };
}

// Loads the real background entry point with chrome.* stubbed, so the
// onStartup and syncOnOpen wiring is exercised, not just the sync layer.
function loadBackgroundWiring() {
  const scheduled = [];
  let startupHandler = null;
  let messageHandler = null;
  let opened = 0;
  const context = vm.createContext({
    URL,
    chrome: {
      runtime: {
        id: "ext-id-123",
        getURL: (rel = "") => `chrome-extension://ext-id-123/${rel}`,
        onMessage: {
          addListener(handler) {
            messageHandler = handler;
          },
        },
        onStartup: {
          addListener(handler) {
            startupHandler = handler;
          },
        },
      },
    },
    queueStateMutation: (operation) => operation(),
    scheduleAutoSync: () => scheduled.push(Date.now()),
    syncOnPopupOpen: async () => {
      opened += 1;
      return { action: "pulled" };
    },
    console,
  });
  ["src/shared.js", "src/pacs-core-config.js", "src/shared/pacs-core/background.constants.js", "src/background.js"].forEach(
    (file) => vm.runInContext(fs.readFileSync(file, "utf8"), context),
  );
  return {
    scheduled,
    opened: () => opened,
    fireStartup: () => startupHandler(),
    sendMessage(message, sender) {
      return new Promise((resolve, reject) => {
        messageHandler(message, sender, (response) => {
          if (response?.ok) resolve(response.data);
          else reject(new Error(response?.error || "no response"));
        });
      });
    },
    sendSyncOnOpen(sender = { id: "ext-id-123", url: "chrome-extension://ext-id-123/src/popup.html" }) {
      return new Promise((resolve, reject) => {
        messageHandler({ type: "syncOnOpen" }, sender, (response) => {
          if (response?.ok) resolve(response.data);
          else reject(new Error(response?.error || "no response"));
        });
      });
    },
  };
}

test("a change written by another device is pulled when the popup opens", async () => {
  const cloud = await createCloud();
  const deviceA = createDevice(cloud);
  const deviceB = createDevice(cloud);
  await deviceA.call(`setSyncPassphrase("pw", "reset")`);
  await deviceA.setSites([site("a.example")]);
  await deviceA.autoSync();
  await deviceB.call(`setSyncPassphrase("pw")`);
  await deviceB.call(`cloudflarePull("${WORKER_URL}", "${API_CODE}")`);

  const cookies = [{ name: "sid", value: "from-a", domain: "from-a.example" }];
  await deviceA.setSites([site("a.example"), site("from-a.example", cookies)]);
  await deviceA.autoSync();
  const revision = cloud.readState().revision;

  const result = await deviceB.call("syncOnPopupOpen()");
  assert.equal(result.action, "pulled");
  assert.match(deviceB.status(), /Pulled changes from another device/);
  assert.deepEqual(await deviceB.hosts(), ["a.example", "from-a.example"]);
  assert.equal(
    cloud.readState().revision,
    revision,
    "pulling must not push the same profile back",
  );

  // The popup was opened again right away, so the Worker is left alone.
  assert.equal((await deviceB.call("syncOnPopupOpen()")).action, "skipped");
});

test("browser startup syncs and pulls another device's change", async () => {
  // The wiring: background.js must register an onStartup listener that
  // schedules a sync, and answer the popup's syncOnOpen message.
  const wiring = loadBackgroundWiring();
  assert.equal(typeof wiring.fireStartup, "function", "no onStartup handler");
  wiring.fireStartup();
  assert.equal(wiring.scheduled.length, 1, "startup did not schedule a sync");
  const opened = await wiring.sendSyncOnOpen();
  assert.equal(wiring.opened(), 1, "syncOnOpen was not routed to the pull");
  assert.equal(opened.action, "pulled");
  assert.match(
    fs.readFileSync("src/popup.js", "utf8"),
    /send\("syncOnOpen"\)/,
    "the popup never asks the background to check the cloud",
  );

  // The behaviour: what the startup hook runs pulls the cloud change.
  const cloud = await createCloud();
  const deviceA = createDevice(cloud);
  const deviceB = createDevice(cloud);
  await deviceA.call(`setSyncPassphrase("pw", "reset")`);
  await deviceA.setSites([site("desk.example")]);
  await deviceA.autoSync();
  await deviceB.call(`setSyncPassphrase("pw")`);
  await deviceB.call(`cloudflarePull("${WORKER_URL}", "${API_CODE}")`);

  await deviceA.setSites([site("desk.example"), site("phone.example")]);
  await deviceA.autoSync();
  const revision = cloud.readState().revision;

  const result = await deviceB.autoSync();
  assert.equal(result.action, "pulled");
  assert.deepEqual(await deviceB.hosts(), ["desk.example", "phone.example"]);
  assert.equal(cloud.readState().revision, revision);
});

test("a wrong passphrase is an error, not 'kept local data'", async () => {
  const cloud = await createCloud();
  const source = createDevice(cloud);
  await source.call(`setSyncPassphrase("right", "reset")`);
  const cookies = [{ name: "sid", value: "cloud", domain: "cloud.example" }];
  await source.setSites([site("cloud.example", cookies)]);
  await source.autoSync();

  const device = createDevice(cloud);
  await device.setSites([
    site("local.example", [{ name: "sid", value: "local", domain: "local.example" }]),
  ]);
  await device.call(`setSyncPassphrase("wrong")`);

  await device.autoSync();
  assert.match(device.status(), /Incorrect sync passphrase/);
  assert.doesNotMatch(device.status(), /kept local data/);
  assert.equal(device.statusType(), "err");
  assert.deepEqual(await device.hosts(), ["local.example"]);

  // A manual pull reports the same problem instead of overwriting.
  await assert.rejects(
    () => device.call(`cloudflarePull("${WORKER_URL}", "${API_CODE}", true)`),
    /Incorrect sync passphrase/,
  );

  // Fixing the passphrase then pulling clears the paused auto-sync.
  await device.call(`setSyncPassphrase("right")`);
  const pulled = await device.call(
    `cloudflarePull("${WORKER_URL}", "${API_CODE}", true)`,
  );
  assert.deepEqual(Array.from(pulled.state.sites, (item) => item.host), [
    "cloud.example",
  ]);
  await device.autoSync();
  assert.match(device.status(), /(Up to date|Auto sync succeeded)/);
});

test("a profile with sites but no cookies is never overwritten unasked", async () => {
  const cloud = await createCloud();
  const source = createDevice(cloud);
  await source.call(`setSyncPassphrase("pw", "reset")`);
  await source.setSites([site("cloud.example")]);
  await source.autoSync();
  const revision = cloud.readState().revision;

  const local = {
    id: "id-local",
    origin: "https://local.example",
    host: "local.example",
    activeSlot: 0,
    sessions: [
      { name: "Work login", cookies: [], localStorage: {}, sessionStorage: {} },
      { name: "Admin", cookies: [], localStorage: {}, sessionStorage: {} },
    ],
  };
  const device = createDevice(cloud);
  await device.call(`setSyncPassphrase("pw")`);
  await device.setSites([local]);

  // The profile holds no cookies and no storage entries at all, yet it is
  // not empty: the saved site alone means there is data to lose.
  assert.equal(
    await device.call(
      `stateSessionDataCount({ sites: [${JSON.stringify(local)}] })`,
    ),
    1,
  );

  await device.autoSync();
  assert.match(device.status(), /kept local data/);
  assert.deepEqual(await device.hosts(), ["local.example"]);
  assert.equal(
    cloud.readState().revision,
    revision,
    "nothing may be pushed over the other device's profile",
  );

  // Pulling it anyway needs a confirmation that names what is destroyed.
  await assert.rejects(
    () => device.call(`cloudflarePull("${WORKER_URL}", "${API_CODE}")`),
    /This device: 1 site\(s\), 0 saved session\(s\).*Cloud: 1 site\(s\), 0 saved session\(s\)/,
  );
});

test("a pull writes the profile list and the working state in one set", async () => {
  const cloud = await createCloud();
  const device = createDevice(cloud);
  device.setCalls.length = 0;

  await device.call(
    `applyCloudProfile("macos", { sites: [${JSON.stringify(site("one.example"))}] })`,
  );

  const writes = device.setCalls
    .filter((entry) => entry.area === "local")
    .map((entry) => [...entry.keys].sort());
  assert.equal(writes.length, 1, "the pull wrote in more than one set");
  assert.deepEqual(writes[0], [
    "sessionSwitcherProfiles",
    "sessionSwitcherState",
  ]);
});

test("a push that loses the race to another profile's push is retried", async () => {
  const cloud = await createCloud();
  const mac = createDevice(cloud);
  const win = createDevice(cloud, { profileId: "window" });
  await mac.call(`setSyncPassphrase("pw", "reset")`);
  await mac.setSites([site("mac.example")]);
  await mac.autoSync();
  await win.call(`setSyncPassphrase("pw")`);
  await win.setSites([site("win.example")]);
  await win.autoSync();

  // The windows device writes between the mac device's read and its write,
  // which makes the mac write a 409.
  let raced = false;
  const realFetch = mac.context.fetch;
  mac.context.fetch = async (url, init) => {
    if (init?.method === "PUT" && !raced) {
      raced = true;
      await win.setSites([site("win.example"), site("win2.example")]);
      await win.autoSync();
    }
    return realFetch(url, init);
  };
  await mac.setSites([site("mac.example"), site("mac2.example")]);
  await mac.autoSync();

  assert.ok(raced, "the race never happened");
  assert.match(mac.status(), /Auto sync succeeded/);
  assert.match(win.status(), /Auto sync succeeded/);
});

test("background rejects unauthorized senders for privileged commands", async () => {
  const wiring = loadBackgroundWiring();
  await assert.rejects(() => wiring.sendMessage({ type: "getState" }, {}), /Unauthorized/);
  await assert.rejects(
    () => wiring.sendMessage({ type: "setSyncPassphrase", passphrase: "evil" }, { id: "other-ext", url: "chrome-extension://other-ext/src/popup.html" }),
    /Unauthorized/,
  );
  await assert.rejects(
    () => wiring.sendMessage({ type: "getState" }, { id: "ext-id-123", url: "https://site.example/page", tab: { id: 1 }, frameId: 0 }),
    /Unauthorized/,
  );
  await assert.rejects(
    () => wiring.sendMessage({ type: "syncOnOpen" }, { id: "ext-id-123", url: "chrome-extension://ext-id-123/src/popup.html", frameId: 2 }),
    /Unauthorized/,
  );
  const allowed = await wiring.sendSyncOnOpen();
  assert.deepEqual(allowed, { action: "pulled" });
});
