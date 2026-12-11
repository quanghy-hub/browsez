// End-to-end sync tests: several simulated devices run the real background
// state, sync and crypto code against the real Worker, backed by an R2 fake
// that honours conditional writes.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");
const { sharedWorkerUrl } = require("./worker-path.js");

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
].map((path) => fs.readFileSync(path, "utf8"));

const WORKER_URL = "https://worker.example";
const API_CODE = "secret";
const STATE_KEY = "apps/session-switcher/state.v1.json";

async function loadWorker() {
  const url = sharedWorkerUrl();
  return (await import(url)).default;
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

async function createCloud() {
  const worker = await loadWorker();
  const bucket = createBucket();
  const env = { EXTENSION_BUCKET: bucket, SYNC_API_KEY: API_CODE };
  const clientIp = `10.0.0.${(cloudCount += 1)}`;
  return {
    bucket,
    // The Worker rate-limits per client IP; each test cloud gets its own.
    fetch: (url, init) => {
      const request = new Request(url, init);
      request.headers.set("CF-Connecting-IP", clientIp);
      return worker.fetch(request, env);
    },
    readState() {
      return JSON.parse(bucket.store.get(STATE_KEY).value);
    },
    writeState(state) {
      bucket.store.set(STATE_KEY, {
        value: JSON.stringify(state),
        etag: `manual-${Date.now()}-${Math.random()}`,
      });
    },
  };
}

let cloudCount = 0;

function createDevice(cloud, { profileId = "macos" } = {}) {
  const localStore = {
    syncWorkerUrl: WORKER_URL,
    syncProfile: profileId,
  };
  const sessionStore = { syncApiCode: API_CODE };
  const storageArea = (store) => ({
    async get(keys) {
      const requested = Array.isArray(keys) ? keys : [keys];
      return Object.fromEntries(requested.map((key) => [key, store[key]]));
    },
    async set(values) {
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
        local: storageArea(localStore),
        session: storageArea(sessionStore),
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
    async setSites(sites) {
      context.__sites = structuredClone(sites);
      await call("setState({ sites: globalThis.__sites })");
    },
    autoSync: () => call("runSerializedSync(runAutoSync)"),
    status: () => localStore.syncStatusText,
  };
}

function site(host, cookies = []) {
  return {
    id: `id-${host}`,
    origin: `https://${host}`,
    host,
    sessions: [
      { name: "Session 1", cookies, localStorage: {}, sessionStorage: {} },
    ],
  };
}

test("auto-sync keeps pushing this device's own edits", async () => {
  const cloud = await createCloud();
  const device = createDevice(cloud);
  await device.call(`setSyncPassphrase("pw", "reset")`);

  await device.setSites([site("one.example")]);
  await device.autoSync();
  assert.match(device.status(), /Auto sync succeeded/);
  const first = cloud.readState().revision;

  // A second local edit must push without asking, the cloud copy is the
  // one this device wrote.
  await device.setSites([site("one.example"), site("two.example")]);
  await device.autoSync();
  assert.match(device.status(), /Auto sync succeeded/);
  assert.equal(cloud.readState().revision, first + 1);
});

test("auto-sync still refuses to clobber another device's newer push", async () => {
  const cloud = await createCloud();
  const deviceA = createDevice(cloud);
  const deviceB = createDevice(cloud);
  await deviceA.call(`setSyncPassphrase("pw", "reset")`);
  await deviceA.setSites([site("a.example")]);
  await deviceA.autoSync();

  await deviceB.call(`setSyncPassphrase("pw")`);
  await deviceB.call(`cloudflarePull("${WORKER_URL}", "${API_CODE}")`);
  await deviceB.setSites([site("a.example"), site("b.example")]);
  await deviceB.autoSync();
  assert.match(deviceB.status(), /Auto sync succeeded/);

  await deviceA.setSites([site("a.example"), site("other.example")]);
  await deviceA.autoSync();
  assert.match(deviceA.status(), /Cloud profile is newer/);
});

test("devices on different profiles share one passphrase salt", async () => {
  const cloud = await createCloud();
  const mobile = createDevice(cloud, { profileId: "mobile" });
  const mac = createDevice(cloud, { profileId: "macos" });
  await mobile.call(`setSyncPassphrase("shared")`);
  await mac.call(`setSyncPassphrase("shared")`);

  // The mobile device pushes first, then the Mac pushes its own profile.
  await mobile.setSites([site("phone.example")]);
  await mobile.autoSync();
  await mac.setSites([site("desk.example")]);
  await mac.autoSync();
  assert.match(mac.status(), /Auto sync succeeded/);

  // Each device can open the other's profile.
  await mac.call(`switchProfile("mobile")`);
  const pulled = await mac.call(`cloudflarePull("${WORKER_URL}", "${API_CODE}", true)`);
  assert.equal(pulled.state.sites[0].host, "phone.example");
  await mobile.call(`switchProfile("macos")`);
  const pulledBack = await mobile.call(`cloudflarePull("${WORKER_URL}", "${API_CODE}", true)`);
  assert.equal(pulledBack.state.sites[0].host, "desk.example");
});

test("a rolled-back cloud profile needs confirmation before it is applied", async () => {
  const cloud = await createCloud();
  const device = createDevice(cloud);
  await device.call(`setSyncPassphrase("pw", "reset")`);
  await device.setSites([site("old.example")]);
  await device.autoSync();
  const oldProfile = cloud.readState().profiles.macos;
  await device.setSites([site("new.example")]);
  await device.autoSync();

  // The server serves the older (still validly encrypted) blob again.
  const state = cloud.readState();
  state.profiles.macos = oldProfile;
  cloud.writeState(state);

  await assert.rejects(
    () => device.call(`cloudflarePull("${WORKER_URL}", "${API_CODE}")`),
    /possible rollback/,
  );
  const forced = await device.call(`cloudflarePull("${WORKER_URL}", "${API_CODE}", true)`);
  assert.equal(forced.state.sites[0].host, "old.example");
});

test("a profile blob moved to another profile slot is rejected", async () => {
  const cloud = await createCloud();
  const device = createDevice(cloud);
  await device.call(`setSyncPassphrase("pw", "reset")`);
  await device.setSites([site("mac.example")]);
  await device.autoSync();

  const state = cloud.readState();
  state.profiles.mobile = state.profiles.macos;
  cloud.writeState(state);

  await device.call(`switchProfile("mobile")`);
  await assert.rejects(
    () => device.call(`cloudflarePull("${WORKER_URL}", "${API_CODE}", true)`),
    /corrupted or tampered/,
  );
});

test("plaintext cloud profiles are never applied once this device has keys", async () => {
  const cloud = await createCloud();
  const device = createDevice(cloud);
  await device.call(`setSyncPassphrase("pw", "reset")`);
  await device.setSites([site("mine.example")]);
  await device.autoSync();

  const state = cloud.readState();
  state.profiles.macos = {
    sites: [site("bank.example", [{ name: "sid", value: "attacker", domain: "bank.example" }])],
  };
  cloud.writeState(state);

  await assert.rejects(
    () => device.call(`cloudflarePull("${WORKER_URL}", "${API_CODE}", true)`),
    /not end-to-end encrypted/,
  );
  assert.equal(device.localStore.sessionSwitcherState.sites[0].host, "mine.example");
});

test("session data survives a pull and push through every build", async () => {
  const cloud = await createCloud();
  const source = createDevice(cloud);
  const other = createDevice(cloud);
  await source.call(`setSyncPassphrase("pw", "reset")`);
  await other.call(`setSyncPassphrase("pw")`);

  const cookies = [{ name: "sid", value: "keep-me", domain: "app.example" }];
  await source.setSites([site("app.example", cookies)]);
  await source.autoSync();

  // The other build pulls, edits something unrelated and pushes back.
  await other.call(`cloudflarePull("${WORKER_URL}", "${API_CODE}")`);
  other.context.__flag = true;
  await other.call(`(async () => {
    const state = await getState();
    state.sites[0].pacsViewerTabsEnabled = true;
    await setState(state);
  })()`);
  await other.autoSync();
  assert.match(other.status(), /Auto sync succeeded/);

  const pulled = await source.call(`cloudflarePull("${WORKER_URL}", "${API_CODE}", true)`);
  assert.deepEqual(
    JSON.parse(JSON.stringify(pulled.state.sites[0].sessions[0].cookies)),
    cookies,
  );
});

test("auto-sync keeps the API code across a browser restart", async () => {
  const cloud = await createCloud();
  const device = createDevice(cloud);
  await device.setSites([site("one.example")]);
  await device.autoSync();
  assert.match(device.status(), /Auto sync succeeded/);
  // Builds that kept the code in session storage are migrated.
  assert.equal(device.localStore.syncApiCode, API_CODE);

  // Session storage is cleared when the browser restarts.
  for (const key of Object.keys(device.sessionStore)) {
    delete device.sessionStore[key];
  }
  await device.setSites([site("two.example")]);
  await device.autoSync();
  assert.match(device.status(), /Auto sync succeeded/);

  delete device.localStore.syncApiCode;
  await device.setSites([site("three.example")]);
  await device.autoSync();
  assert.match(device.status(), /Auto sync paused: enter the API code/);
});

test("auto-sync pulls another device's change when this device changed nothing", async () => {
  const cloud = await createCloud();
  const deviceA = createDevice(cloud);
  const deviceB = createDevice(cloud);
  await deviceA.call(`setSyncPassphrase("pw", "reset")`);
  await deviceA.setSites([site("a.example")]);
  await deviceA.autoSync();
  await deviceB.call(`setSyncPassphrase("pw")`);
  await deviceB.call(`cloudflarePull("${WORKER_URL}", "${API_CODE}")`);

  await deviceA.setSites([site("a.example"), site("new.example")]);
  await deviceA.autoSync();
  const revision = cloud.readState().revision;

  const result = await deviceB.call("syncOnPopupOpen()");
  assert.equal(result.action, "pulled");
  assert.match(deviceB.status(), /Pulled changes from another device/);
  const hosts = (await deviceB.call("getState()")).sites.map((item) => item.host);
  assert.deepEqual(hosts, ["a.example", "new.example"]);
  assert.equal(cloud.readState().revision, revision, "nothing was pushed back");

  // Opening the popup again right away does not ask the Worker again.
  assert.equal((await deviceB.call("syncOnPopupOpen()")).action, "skipped");
  // With nothing new on either side, auto-sync writes nothing.
  await deviceB.autoSync();
  assert.match(deviceB.status(), /Up to date/);
  assert.equal(cloud.readState().revision, revision);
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

  // The windows device writes between the mac device's read and its write.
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
  assert.ok(raced);
  assert.match(mac.status(), /Auto sync succeeded/);
  assert.match(win.status(), /Auto sync succeeded/);
});

test("restoring backup b brings back a site removed by mistake", async () => {
  const cloud = await createCloud();
  const device = createDevice(cloud);
  await device.call(`setSyncPassphrase("pw", "reset")`);
  await device.setSites([site("keep.example"), site("lost.example", [{ name: "sid", value: "1", domain: "lost.example" }])]);
  await device.autoSync();
  await device.setSites([site("keep.example")]);
  await device.autoSync();

  const preview = await device.call(
    `cloudflareRestoreBackup("${WORKER_URL}", "${API_CODE}", "b")`,
  );
  assert.equal(preview.restored, false);
  assert.equal(preview.summary.sites, 2);
  assert.equal(preview.summary.sessions, 1);
  assert.equal((await device.call("getState()")).sites.length, 1, "a preview changes nothing");

  const restored = await device.call(
    `cloudflareRestoreBackup("${WORKER_URL}", "${API_CODE}", "b", true)`,
  );
  assert.equal(restored.restored, true);
  assert.deepEqual(
    Array.from(restored.state.sites, (item) => item.host),
    ["keep.example", "lost.example"],
  );
  await device.autoSync();
  assert.match(device.status(), /Auto sync succeeded/, "the restored profile goes back to the cloud");
});

test("auto-sync waits for queued state mutations", async () => {
  const cloud = await createCloud();
  const device = createDevice(cloud);
  const order = [];
  device.context.__order = order;
  let release;
  device.context.__gate = new Promise((resolve) => {
    release = resolve;
  });

  const mutation = device.call(
    "queueStateMutation(async () => { await globalThis.__gate; globalThis.__order.push('mutation'); })",
  );
  const sync = device.call(
    "runSerializedSync(async () => { globalThis.__order.push('sync'); })",
  );
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(order, []);
  release();
  await Promise.all([mutation, sync]);
  assert.deepEqual(order, ["mutation", "sync"]);
});

test("a pull for an inactive profile does not touch the working state", async () => {
  const cloud = await createCloud();
  const device = createDevice(cloud);
  await device.setSites([site("active.example")]);
  await device.call(`applyCloudProfile("mobile", { sites: [${JSON.stringify(site("other.example"))}] })`);
  assert.equal(device.localStore.sessionSwitcherState.sites[0].host, "active.example");
  assert.equal(
    device.localStore.sessionSwitcherProfiles.mobile.sites[0].host,
    "other.example",
  );
});
