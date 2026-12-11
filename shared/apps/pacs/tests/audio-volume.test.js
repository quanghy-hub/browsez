const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");

const backgroundSource = [
  "src/shared.js",
  "src/shared/pacs-core/background.audio-state.js",
  "src/background.audio.js",
]
  .map((path) => fs.readFileSync(path, "utf8"))
  .join("\n");

test("domain defaults, tab override, reset, and tab cleanup", async () => {
  const harness = createBackgroundHarness();

  const initialState = await harness.call(
    "readAudioVolumeState(7, 'example.com')",
  );
  assert.deepEqual(JSON.parse(JSON.stringify(initialState)), {
    supported: true,
    captureActive: false,
    error: "",
    host: "example.com",
    tabId: 7,
    domainVolume: 100,
    tabVolume: 100,
    hasTabOverride: false,
    effectiveVolume: 100,
    contentVolume: 100,
    captureVolume: 100,
  });

  let state = await harness.call("setDomainVolume(250)");
  assert.equal(state.domainVolume, 200);
  assert.equal(harness.processors.get(7), 200);
  assert.equal(harness.offscreenCreates, 1);
  assert.equal(harness.streamRequests, 1);

  state = await harness.call("setTabVolume(-20)");
  assert.equal(state.tabVolume, 0);
  assert.equal(state.hasTabOverride, true);
  assert.equal(state.effectiveVolume, 0);
  // At or below 100% the capture is released instead of idling at unity.
  assert.equal(harness.processors.has(7), false);

  state = await harness.call("setDomainVolume(80)");
  assert.equal(state.effectiveVolume, 0);
  assert.equal(harness.processors.has(7), false);

  state = await harness.call("setTabVolume(100)");
  assert.equal(state.effectiveVolume, 80);
  assert.equal(state.hasTabOverride, false);
  assert.equal(state.tabVolume, 100);
  assert.equal(harness.processors.has(7), false);
  assert.equal(harness.streamRequests, 1);

  await harness.call("setTabVolume(140)");
  assert.equal(harness.processors.get(7), 112);
  assert.equal(harness.streamRequests, 2);

  await harness.call("removeAudioTab(7)");
  assert.equal(harness.processors.has(7), false);
  assert.equal(Object.keys(harness.sessionStore.audioTabOverrides).length, 0);
});

test("domain volume is the base and new tabs start at a 100 percent multiplier", async () => {
  const harness = createBackgroundHarness();

  let state = await harness.call("setDomainVolume(10)");
  assert.equal(state.domainVolume, 10);
  assert.equal(state.tabVolume, 100);
  assert.equal(state.effectiveVolume, 10);
  assert.equal(state.contentVolume, 10);

  state = await harness.call("setTabVolume(50)");
  assert.equal(state.effectiveVolume, 5);
  assert.equal(state.hasTabOverride, true);

  state = await harness.call("setTabVolume(100)");
  assert.equal(state.tabVolume, 100);
  assert.equal(state.effectiveVolume, 10);
  assert.equal(state.hasTabOverride, false);

  state = await harness.call("setDomainVolume(100)");
  assert.equal(state.domainVolume, 100);
  assert.deepEqual(
    JSON.parse(JSON.stringify(harness.localStore.audioDomainVolumes)),
    {},
  );
});

test("stale default tab overrides are treated as reset", async () => {
  const harness = createBackgroundHarness({
    sessionStore: { audioTabOverrides: { 7: 100, 8: 80 } },
  });

  const state = await harness.call("readAudioVolumeState(7, 'example.com')");
  assert.equal(state.tabVolume, 100);
  assert.equal(state.hasTabOverride, false);
});

test("effective volume reaches 400 percent while each input stays capped at 200", async () => {
  const harness = createBackgroundHarness();

  let state = await harness.call("setDomainVolume(250)");
  assert.equal(state.domainVolume, 200);
  assert.equal(state.effectiveVolume, 200);

  state = await harness.call("setTabVolume(250)");
  assert.equal(state.tabVolume, 200);
  assert.equal(state.effectiveVolume, 400);
  assert.equal(state.contentVolume, 100);
  assert.equal(state.captureVolume, 400);
  assert.equal(harness.processors.get(7), 400);
});

test("capture errors return usable state instead of breaking the popup", async () => {
  const harness = createBackgroundHarness({
    failCapture: true,
    domainVolume: 150,
  });
  const state = await harness.call("getAudioVolumeState()");

  assert.equal(state.supported, true);
  assert.equal(state.captureActive, false);
  assert.match(state.error, /capture failed/);
});

test("unsupported pages do not create an offscreen document", async () => {
  const harness = createBackgroundHarness({ url: "chrome://extensions" });
  const state = await harness.call("getAudioVolumeState()");

  assert.equal(state.supported, false);
  assert.equal(harness.offscreenCreates, 0);
});

test("Firefox environments without chrome.offscreen handle volume state safely", async () => {
  const harness = createBackgroundHarness({
    noOffscreen: true,
    invalidEnumContexts: true,
  });
  const state = await harness.call("getAudioVolumeState()");

  assert.equal(state.supported, true);
  assert.equal(state.captureActive, false);
  assert.equal(state.error, "");

  const boostedState = await harness.call("setTabVolume(150)");
  assert.equal(boostedState.supported, true);
  assert.equal(boostedState.captureActive, false);
  assert.equal(boostedState.error, "");
});

function createBackgroundHarness(options = {}) {
  const localStore =
    options.domainVolume === undefined
      ? {}
      : { audioDomainVolumes: { "example.com": options.domainVolume } };
  const sessionStore = structuredClone(options.sessionStore || {});
  const processors = new Map();
  const tab = { id: 7, url: options.url || "https://example.com/watch" };
  let offscreenExists = false;
  let offscreenCreates = 0;
  let streamRequests = 0;

  const storageArea = (store) => ({
    async get(key) {
      return { [key]: store[key] };
    },
    async set(values) {
      Object.assign(store, values);
    },
  });
  const event = () => ({ addListener() {} });
  const chrome = {
    storage: {
      local: storageArea(localStore),
      session: storageArea(sessionStore),
    },
    runtime: {
      getURL: (path) => `chrome-extension://test/${path}`,
      getContexts: async (filter) => {
        if (
          options.invalidEnumContexts &&
          filter?.contextTypes?.includes("OFFSCREEN_DOCUMENT")
        ) {
          throw new TypeError(
            'Type error for parameter filter (Error processing contextTypes.0: Invalid enumeration value "OFFSCREEN_DOCUMENT") for runtime.getContexts.',
          );
        }
        return offscreenExists ? [{}] : [];
      },
      async sendMessage(message) {
        if (message.type === "audio.set") {
          if (!processors.has(message.tabId)) {
            return { ok: true, data: { active: false } };
          }
          processors.set(message.tabId, message.volume);
          return { ok: true, data: { active: true } };
        }
        if (message.type === "audio.ensure") {
          processors.set(message.tabId, message.volume);
          return { ok: true, data: { active: true } };
        }
        if (message.type === "audio.stop") {
          processors.delete(message.tabId);
          return { ok: true, data: { active: false, stopped: true } };
        }
        throw new Error("Unexpected offscreen command");
      },
    },
    offscreen: options.noOffscreen
      ? undefined
      : {
          async createDocument() {
            offscreenCreates += 1;
            offscreenExists = true;
          },
        },
    tabCapture: {
      async getMediaStreamId() {
        streamRequests += 1;
        if (options.failCapture) throw new Error("capture failed");
        return "stream-7";
      },
      async getCapturedTabs() {
        return [...processors.keys()].map((tabId) => ({ tabId }));
      },
    },
    tabs: {
      get: async () => tab,
      query: async () => [tab],
      sendMessage: async (tabId, message) => {
        harnessMessages.push({ tabId, message });
      },
      onUpdated: event(),
      onRemoved: event(),
    },
  };
  const harnessMessages = [];
  const context = vm.createContext({
    chrome,
    URL,
    getActiveTab: async () => tab,
    scheduleAutoSync() {},
  });
  vm.runInContext(backgroundSource, context);

  return {
    call: (expression) => vm.runInContext(expression, context),
    localStore,
    sessionStore,
    processors,
    messages: harnessMessages,
    get offscreenCreates() {
      return offscreenCreates;
    },
    get streamRequests() {
      return streamRequests;
    },
  };
}
