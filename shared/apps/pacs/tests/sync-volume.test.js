const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { pathToFileURL } = require("node:url");

// Tests run inside dist/<platform>/<app>, where the Worker is the canonical
// shared/worker up the repo tree (same walk-up as sync-convergence).
function sharedWorkerUrl() {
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

const extensionSources = [
  "src/shared.js",
  "src/pacs-core-config.js",
  "src/shared/pacs-core/background.constants.js",
  "src/shared/pacs-core/background.audio-state.js",
  "src/shared/sync-core/crypto.global.js",
  "src/shared/sync-core/crypto-keys.global.js",
  "src/shared/sync-core/crypto-envelope.global.js",
  "src/shared/sync-core/crypto-adopt.global.js",
  "src/shared/sync-core/sync-orchestration.global.js",
  "src/shared/sync-core/orchestration-bootstrap.global.js",
  "src/shared/sync-core/orchestration-apply.global.js",
  "src/background.sync.js",
].map((path) => fs.readFileSync(path, "utf8"));

test("cloud profile syncs only non-default site volumes", async () => {
  const harness = createSyncHarness({
    audioDomainVolumes: {
      "default.example": 100,
      "quiet.example": 10,
    },
  });

  const profile = await harness.call(
    "buildCloudProfile([{ host: 'site.example' }])",
  );
  assert.deepEqual(JSON.parse(JSON.stringify(profile)), {
    sites: [{ host: "site.example" }],
    settings: { siteVolumes: { "quiet.example": 10 } },
  });

  const state = await harness.call(`applyCloudProfile("macos", {
    sites: [{ host: "remote.example" }],
    settings: {
      siteVolumes: {
        "default.example": 100,
        "quiet.example": 0,
        "boost.example": 250,
        "invalid.example/path": 50
      }
    }
  })`);

  assert.deepEqual(JSON.parse(JSON.stringify(state)), {
    sites: [{ host: "remote.example" }],
  });
  assert.deepEqual(
    JSON.parse(JSON.stringify(harness.localStore.audioDomainVolumes)),
    {
      "quiet.example": 0,
      "boost.example": 200,
    },
  );
  assert.deepEqual([...harness.updatedHosts].sort(), [
    "boost.example",
    "quiet.example",
  ]);
});

test("legacy cloud profile without site volumes preserves local values", async () => {
  const harness = createSyncHarness({
    audioDomainVolumes: { "local.example": 75 },
  });

  await harness.call("applyCloudProfile('macos', { sites: [] })");
  assert.deepEqual(harness.localStore.audioDomainVolumes, {
    "local.example": 75,
  });
});

test("explicit empty cloud site volumes clears local values", async () => {
  const harness = createSyncHarness({
    audioDomainVolumes: { "local.example": 75 },
  });

  await harness.call(
    "applyCloudProfile('macos', { sites: [], settings: { siteVolumes: {} } })",
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(harness.localStore.audioDomainVolumes)),
    {},
  );
  assert.deepEqual([...harness.updatedHosts], ["local.example"]);
});

test("cloudflarePush uploads an end-to-end encrypted payload", async () => {
  const harness = createSyncHarness();

  const result = await harness.call('cloudflarePush("https://worker", "code")');
  assert.equal(result.ok, true);
  assert.equal(result.revision, 6);
  assert.equal(harness.putCalls.length, 1);

  const sent = harness.putCalls[0].profile;
  assert.equal(sent.sites, undefined);
  assert.ok(sent.encrypted && /^enc:v[34]:k\./.test(sent.encrypted));

  const decrypted = await harness.call(
    `decryptSyncPayload(${JSON.stringify(sent.encrypted)}, { profileId: "macos" })`,
  );
  assert.deepEqual(JSON.parse(decrypted), {
    sites: [],
    settings: { siteVolumes: {} },
    syncSeq: 1,
  });

  // The envelope is bound to its profile: the server cannot move it.
  await assert.rejects(
    () =>
      harness.call(
        `decryptSyncPayload(${JSON.stringify(sent.encrypted)}, { profileId: "mobile" })`,
      ),
    /Could not decrypt/,
  );
});

test("cloudflarePush refuses to overwrite a newer cloud profile without force", async () => {
  const harness = createSyncHarness();
  harness.setLocalState({
    sites: [{ host: "local.example", sessions: [] }],
  });
  harness.setRemoteProfiles({
    macos: { sites: [{ host: "remote.example", sessions: [] }] },
  });

  await assert.rejects(
    () => harness.call('cloudflarePush("https://worker", "code")'),
    /NEEDS_CONFIRMATION/,
  );
  assert.equal(harness.putCalls.length, 0);

  const result = await harness.call(
    'cloudflarePush("https://worker", "code", true)',
  );
  assert.equal(result.ok, true);
  assert.equal(harness.putCalls.length, 1);
  // The overwrite must be based on the freshly-read cloud revision.
  assert.equal(harness.putCalls[0].baseRevision, 5);
});

test("cloudflarePush skips the confirmation when cloud matches local", async () => {
  const sites = [{ host: "same.example", sessions: [] }];
  const harness = createSyncHarness();
  harness.setLocalState({ sites });
  harness.setRemoteProfiles({ macos: { sites } });

  const result = await harness.call('cloudflarePush("https://worker", "code")');
  assert.equal(result.ok, true);
  assert.equal(harness.putCalls.length, 1);
});

test("cloudflarePull refuses to overwrite local session data without force", async () => {
  const harness = createSyncHarness();
  harness.setLocalState({
    sites: [
      {
        host: "keep.example",
        sessions: [{ name: "S", cookies: [{ name: "c", value: "v" }] }],
      },
    ],
  });
  harness.setRemoteProfiles({
    macos: { sites: [{ host: "remote.example", sessions: [] }] },
  });

  await assert.rejects(
    () => harness.call('cloudflarePull("https://worker", "code")'),
    /NEEDS_CONFIRMATION/,
  );

  const result = await harness.call(
    'cloudflarePull("https://worker", "code", true)',
  );
  assert.equal(result.ok, true);
  assert.deepEqual(
    JSON.parse(JSON.stringify(harness.localStore.sessionSwitcherState)),
    { sites: [{ host: "remote.example", sessions: [] }] },
  );
});

test("cloudflarePull skips the confirmation when remote matches local", async () => {
  const sites = [
    {
      host: "same.example",
      sessions: [{ name: "S", cookies: [{ name: "c", value: "v" }] }],
    },
  ];
  const harness = createSyncHarness();
  harness.setLocalState({ sites });
  harness.setRemoteProfiles({ macos: { sites } });

  const result = await harness.call('cloudflarePull("https://worker", "code")');
  assert.equal(result.ok, true);
});

test("cloudflareBootstrap skips auto-pull when local data would be clobbered", async () => {
  const harness = createSyncHarness();
  harness.setLocalState({
    sites: [
      {
        host: "keep.example",
        sessions: [{ name: "S", cookies: [{ name: "c", value: "v" }] }],
      },
    ],
  });
  harness.setRemoteProfiles({
    macos: { sites: [{ host: "remote.example" }] },
  });

  const boot = await harness.call('cloudflareBootstrap("https://worker", "code")');
  assert.equal(boot.action, "skipped");
  assert.equal(
    harness.localStore.syncStatusText,
    "Cloud profile found; kept local data. Pull manually to overwrite.",
  );
  // Local sessionSwitcherState must not be touched by the skipped pull.
  assert.equal(harness.localStore.sessionSwitcherState, undefined);
});

test("cloudflareBootstrap pulls when local session data is empty", async () => {
  const harness = createSyncHarness();
  harness.setRemoteProfiles({ macos: { sites: [{ host: "remote.example" }] } });

  const boot = await harness.call('cloudflareBootstrap("https://worker", "code")');
  assert.equal(boot.action, "pulled");
  assert.deepEqual(
    JSON.parse(JSON.stringify(harness.localStore.sessionSwitcherState)),
    { sites: [{ host: "remote.example" }] },
  );
});

test("worker preserves site volume settings through PUT and GET", async () => {
  const workerUrl = sharedWorkerUrl();
  const worker = (await import(workerUrl)).default;
  const bucket = createBucket();
  const env = { EXTENSION_BUCKET: bucket, SYNC_API_KEY: "secret" };
  const headers = {
    Authorization: "Bearer secret",
    "Content-Type": "application/json",
  };
  const profile = {
    settings: { siteVolumes: { "quiet.example": 10 } },
  };

  const putResponse = await worker.fetch(
    new Request("https://worker.example/sync/session-switcher/state", {
      method: "PUT",
      headers,
      body: JSON.stringify({ profileId: "macos", profile }),
    }),
    env,
  );
  assert.equal(putResponse.status, 200);

  const getResponse = await worker.fetch(
    new Request("https://worker.example/sync/session-switcher/state", {
      headers,
    }),
    env,
  );
  const state = await getResponse.json();
  assert.deepEqual(state.profiles.macos.settings, profile.settings);
});

test("worker stores encrypted profiles unchanged through PUT and GET", async () => {
  const workerUrl = sharedWorkerUrl();
  const worker = (await import(workerUrl)).default;
  const bucket = createBucket();
  const env = { EXTENSION_BUCKET: bucket, SYNC_API_KEY: "secret" };
  const headers = {
    Authorization: "Bearer secret",
    "Content-Type": "application/json",
  };
  const encryptedProfile = { encrypted: "enc:v1:iv.ciphertext" };

  const putResponse = await worker.fetch(
    new Request("https://worker.example/sync/session-switcher/state", {
      method: "PUT",
      headers,
      body: JSON.stringify({ profileId: "macos", profile: encryptedProfile }),
    }),
    env,
  );
  assert.equal(putResponse.status, 200);

  const getResponse = await worker.fetch(
    new Request("https://worker.example/sync/session-switcher/state", {
      headers,
    }),
    env,
  );
  const state = await getResponse.json();
  assert.deepEqual(state.profiles.macos, encryptedProfile);
});

function createSyncHarness(initialLocal = {}) {
  const localStore = structuredClone(initialLocal);
  const sessionStore = {};
  const profiles = {};
  const updatedHosts = new Set();
  const putCalls = [];
  const harnessState = {};
  const storageArea = (store) => ({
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
        local: storageArea(localStore),
        session: storageArea(sessionStore),
      },
    },
    console,
    Date,
    URL,
    crypto,
    TextEncoder,
    TextDecoder,
    btoa,
    atob,
    getActiveTab: async () => ({ id: 1, url: "https://example.com" }),
    updateDomainAudioTabs: async (host) => {
      updatedHosts.add(host);
    },
    getActiveProfileId: async () => "macos",
    getState: async () => ({ sites: [] }),
    getProfiles: async () => structuredClone(profiles),
    saveProfiles: async (value) => {
      Object.keys(profiles).forEach((key) => delete profiles[key]);
      Object.assign(profiles, structuredClone(value));
    },
    normalizeState: (state) => ({
      sites: Array.isArray(state?.sites) ? state.sites : [],
    }),
    fetchCloudflareState: async () => ({
      revision: 5,
      profiles: harnessState.remoteProfiles || {},
    }),
    putCloudflareProfile: async (
      _workerUrl,
      _apiCode,
      profileId,
      profile,
      baseRevision,
    ) => {
      putCalls.push({ profileId, profile, baseRevision });
      return { revision: 6 };
    },
  });
  extensionSources.forEach((source) => vm.runInContext(source, context));
  return {
    localStore,
    updatedHosts,
    putCalls,
    setLocalState(value) {
      harnessState.localState = structuredClone(value);
      context.getState = async () => harnessState.localState;
    },
    setRemoteProfiles(value) {
      harnessState.remoteProfiles = structuredClone(value);
    },
    call: (expression) => vm.runInContext(expression, context),
  };
}

test("worker rate limits excessive requests per app", async () => {
  const workerUrl = sharedWorkerUrl();
  const worker = (await import(workerUrl)).default;
  const env = { EXTENSION_BUCKET: createBucket(), SYNC_API_KEY: "secret" };
  const headers = { Authorization: "Bearer secret" };

  let lastStatus = 0;
  for (let request = 0; request < 61; request += 1) {
    const response = await worker.fetch(
      new Request("https://worker.example/sync/rate-limit-test/state", {
        headers,
      }),
      env,
    );
    lastStatus = response.status;
    if (lastStatus === 429) break;
  }
  assert.equal(lastStatus, 429);

  // A different app id keeps its own budget.
  const otherApp = await worker.fetch(
    new Request("https://worker.example/sync/other-rate-test/state", {
      headers,
    }),
    env,
  );
  assert.equal(otherApp.status, 200);
});

function createBucket() {
  const values = new Map();
  return {
    async get(key) {
      const value = values.get(key);
      return value === undefined
        ? null
        : { json: async () => JSON.parse(value) };
    },
    async put(key, value) {
      values.set(key, value);
    },
  };
}