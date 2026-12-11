const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");

const backgroundSources = ["src/shared.js", "src/background.pacs.js"]
  .map((path) => fs.readFileSync(path, "utf8"))
  .join("\n");
const contentSource = fs.readFileSync("src/shared/pacs-core/content.pacs.js", "utf8");
const mainWorldSource = fs.readFileSync("src/shared/pacs-core/content.pacs-main.js", "utf8");

test("background enables PACS viewer tabs per configured site", async () => {
  const notifiedTabs = [];
  const storedState = {
    sites: [
      { id: "main", host: "113.161.160.233", pacsViewerTabsEnabled: false },
      { id: "other", host: "pacs.example.test", pacsViewerTabsEnabled: false },
    ],
  };
  const context = createBackgroundContext({
    state: storedState,
    tabs: [{ id: 7, url: "https://pacs.example.test/ris/vrViewer?study=abc" }],
    onSendMessage(tabId, message) {
      notifiedTabs.push({ tabId, message });
    },
  });
  vm.runInContext(backgroundSources, context);

  const state = await vm.runInContext(
    "setPacsViewerTabsEnabled('other', true)",
    context,
  );
  const config = await vm.runInContext(
    "getPacsViewerConfig('https://pacs.example.test/ris/vrViewer?study=abc')",
    context,
  );

  assert.equal(state.sites[1].pacsViewerTabsEnabled, true);
  assert.deepEqual(toPlain(config), {
    supported: true,
    configured: true,
    enabled: true,
  });
  assert.deepEqual(toPlain(notifiedTabs), [
    {
      tabId: 7,
      message: { type: "pacsViewerTabsConfigChanged", enabled: true },
    },
  ]);
});

test("background injects PACS scripts into already-open configured site tabs without listeners", async () => {
  const injected = [];
  const context = createBackgroundContext({
    state: {
      sites: [
        { id: "pacs", host: "pacs.example.test", pacsViewerTabsEnabled: false },
      ],
    },
    tabs: [{ id: 9, url: "https://pacs.example.test/ris/vrViewer?study=abc" }],
    async onSendMessage() {
      throw new Error("No receiving end");
    },
    onExecuteScript(details) {
      injected.push(details);
    },
  });
  vm.runInContext(backgroundSources, context);

  await vm.runInContext("setPacsViewerTabsEnabled('pacs', true)", context);

  assert.deepEqual(toPlain(injected), [
    {
      target: { tabId: 9, allFrames: true },
      files: ["src/shared/pacs-core/content.pacs-main.js"],
      world: "MAIN",
    },
    {
      target: { tabId: 9, allFrames: true },
      files: ["src/shared/pacs-core/content.pacs.js"],
    },
  ]);
});

test("background reports disabled config for unconfigured hosts", async () => {
  const context = createBackgroundContext({
    state: {
      sites: [
        { id: "pacs", host: "pacs.example.test", pacsViewerTabsEnabled: true },
      ],
    },
  });
  vm.runInContext(backgroundSources, context);

  const config = await vm.runInContext(
    "getPacsViewerConfig('https://not-configured.example/ris/vrViewer?study=abc')",
    context,
  );

  assert.deepEqual(toPlain(config), {
    supported: false,
    configured: false,
    enabled: false,
  });
});

test("content script forwards enabled config to the page world", async () => {
  const dispatchedEvents = [];
  const context = vm.createContext({
    window: createEventTarget(
      "https://pacs.example.test/ris/study/reading#listStudy",
      dispatchedEvents,
    ),
    CustomEvent: createCustomEvent,
    chrome: {
      runtime: {
        onMessage: {
          addListener() {},
        },
        async sendMessage(message) {
          assert.equal(message.type, "getPacsViewerConfig");
          return { ok: true, data: { enabled: true } };
        },
      },
    },
  });
  vm.runInContext(contentSource, context);
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(toPlain(dispatchedEvents), [
    { type: "session-switcher:pacs-config", detail: { enabled: true } },
  ]);
});

test("content script forwards live toggle changes to the page world", async () => {
  let messageListener;
  const dispatchedEvents = [];
  const context = vm.createContext({
    window: createEventTarget(
      "https://pacs.example.test/ris/study/reading#listStudy",
      dispatchedEvents,
    ),
    CustomEvent: createCustomEvent,
    chrome: {
      runtime: {
        onMessage: {
          addListener(listener) {
            messageListener = listener;
          },
        },
        async sendMessage() {
          return { ok: true, data: { enabled: false } };
        },
      },
    },
  });
  vm.runInContext(contentSource, context);
  await new Promise((resolve) => setImmediate(resolve));

  messageListener({ type: "pacsViewerTabsConfigChanged", enabled: true });

  assert.deepEqual(toPlain(dispatchedEvents), [
    { type: "session-switcher:pacs-config", detail: { enabled: false } },
    { type: "session-switcher:pacs-config", detail: { enabled: true } },
  ]);
});

test("main-world viewer tabs rename their browsing context when enabled", () => {
  const window = createMainWorldWindow(
    "https://pacs.example.test/ris/vrViewer?study=abc",
  );
  window.name = "Pacs solution";
  const context = createMainWorldContext(window);
  vm.runInContext(mainWorldSource, context);

  enableMainWorldPacs(context);

  assert.match(window.name, /^session-switcher-pacs-viewer-/);
});

test("main-world viewer tabs rename again if PACS restores the fixed name", () => {
  const window = createMainWorldWindow(
    "https://pacs.example.test/ris/vrViewer?study=abc",
  );
  window.name = "Pacs solution";
  const context = createMainWorldContext(window);
  vm.runInContext(mainWorldSource, context);

  enableMainWorldPacs(context);
  const firstName = window.name;
  window.name = "Pacs solution";
  window.__runPacsNameTimer();

  assert.match(window.name, /^session-switcher-pacs-viewer-/);
  assert.notEqual(window.name, firstName);
});

test("main-world leaves non-viewer pages alone", () => {
  const window = createMainWorldWindow(
    "https://pacs.example.test/ris/study/reading#listStudy",
  );
  window.name = "Pacs solution";
  const context = createMainWorldContext(window);
  vm.runInContext(mainWorldSource, context);

  enableMainWorldPacs(context);

  assert.equal(window.name, "Pacs solution");
});

test("page loads check the short list of viewer hosts, not the whole state", async () => {
  const injected = [];
  let stateReads = 0;
  const context = createBackgroundContext({
    state: {
      sites: [
        { id: "on", host: "pacs.example.test", pacsViewerTabsEnabled: true },
        { id: "off", host: "mail.example.test", pacsViewerTabsEnabled: false },
      ],
    },
    onExecuteScript(details) {
      injected.push(details.target.tabId);
    },
  });
  const realGetState = context.getState;
  context.getState = async () => {
    stateReads += 1;
    return realGetState();
  };
  vm.runInContext(backgroundSources, context);

  await vm.runInContext("maybeInjectPacsScripts(1, 'https://pacs.example.test/ris/vrViewer')", context);
  assert.equal(stateReads, 1, "the host list is built once");
  assert.deepEqual(toPlain(context.localStore.pacsViewerHosts), ["pacs.example.test"]);
  await vm.runInContext("maybeInjectPacsScripts(2, 'https://mail.example.test/')", context);
  await vm.runInContext("maybeInjectPacsScripts(3, 'https://news.example/')", context);
  assert.equal(stateReads, 1);
  assert.deepEqual(injected, [1, 1]);
});

function createBackgroundContext({
  state,
  tabs = [],
  onSendMessage,
  onExecuteScript,
} = {}) {
  const localState = state || { sites: [] };
  const localStore = {};
  return vm.createContext({
    URL,
    STORAGE_KEY: "sessionSwitcherState",
    localStore,
    chrome: {
      storage: {
        local: {
          async get(key) {
            return { [key]: localStore[key] };
          },
          async set(values) {
            Object.assign(localStore, values);
          },
        },
        onChanged: {
          addListener() {},
        },
      },
      tabs: {
        onUpdated: {
          addListener() {},
        },
        async query(query) {
          const origins = Array.isArray(query.url) ? query.url : [query.url];
          return tabs.filter((tab) =>
            origins.some((origin) => {
              const prefix = origin.replace("*", "");
              return tab.url.startsWith(prefix);
            }),
          );
        },
        async sendMessage(tabId, message) {
          if (onSendMessage) {
            return onSendMessage(tabId, message);
          }
          return undefined;
        },
      },
      scripting: {
        async executeScript(details) {
          onExecuteScript?.(details);
        },
      },
    },
    getState: async () => localState,
    setState: async (nextState) => {
      localState.sites = nextState.sites;
      return localState;
    },
    findSiteByUrl(currentState, input) {
      const url = new URL(input);
      return (
        currentState.sites.find(
          (site) =>
            url.hostname === site.host ||
            url.hostname.endsWith(`.${site.host}`),
        ) || null
      );
    },
    permissionOriginsForHost(host) {
      return [`http://${host}/*`, `https://${host}/*`];
    },
  });
}

function createEventTarget(href, dispatchedEvents) {
  return {
    location: { href },
    dispatchEvent(event) {
      dispatchedEvents.push(event);
      return true;
    },
  };
}

function createMainWorldWindow(href) {
  let intervalCallback = null;
  return {
    location: { href },
    name: "",
    addEventListener(type, listener) {
      this.listener =
        type === "session-switcher:pacs-config" ? listener : this.listener;
    },
    dispatchEvent(event) {
      this.listener?.(event);
      return true;
    },
    setInterval(callback) {
      intervalCallback = callback;
      return 1;
    },
    clearInterval() {
      intervalCallback = null;
    },
    setTimeout() {
      return 1;
    },
    __runPacsNameTimer() {
      intervalCallback?.();
    },
  };
}

function createMainWorldContext(window) {
  return vm.createContext({
    URL,
    Date,
    Math,
    window,
    CustomEvent: createCustomEvent,
  });
}

function enableMainWorldPacs(context) {
  vm.runInContext(
    `window.dispatchEvent(new CustomEvent('session-switcher:pacs-config', { detail: { enabled: true } }))`,
    context,
  );
}

function createCustomEvent(type, init) {
  return { type, detail: init?.detail };
}

function toPlain(value) {
  return JSON.parse(JSON.stringify(value));
}
