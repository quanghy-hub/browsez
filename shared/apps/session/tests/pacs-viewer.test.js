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
    touchScrollSpeed: 1,
  });
  assert.deepEqual(toPlain(notifiedTabs), [
    {
      tabId: 7,
      message: {
        type: "pacsViewerTabsConfigChanged",
        enabled: true,
        touchScrollSpeed: 1,
      },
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
    touchScrollSpeed: 1,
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
          return { ok: true, data: { enabled: true, touchScrollSpeed: 2 } };
        },
      },
    },
  });
  vm.runInContext(contentSource, context);
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(toPlain(dispatchedEvents), [
    {
      type: "session-switcher:pacs-config",
      detail: { enabled: true, touchScrollSpeed: 2 },
    },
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

  messageListener({
    type: "pacsViewerTabsConfigChanged",
    enabled: true,
    touchScrollSpeed: 3,
  });

  assert.deepEqual(toPlain(dispatchedEvents), [
    { type: "session-switcher:pacs-config", detail: { enabled: false } },
    {
      type: "session-switcher:pacs-config",
      detail: { enabled: true, touchScrollSpeed: 3 },
    },
  ]);
});

test("content script receives touch scroll speed via background messages without reading storage.local", async () => {
  let messageListener;
  const sentMessages = [];
  let storageTouched = false;
  const dispatchedEvents = [];
  const context = vm.createContext({
    window: createEventTarget(
      "https://pacs.example.test/ris/vrViewer?study=abc",
      dispatchedEvents,
    ),
    CustomEvent: createCustomEvent,
    chrome: {
      runtime: {
        id: "ext-id-123",
        onMessage: {
          addListener(listener) {
            messageListener = listener;
          },
        },
        async sendMessage(msg) {
          sentMessages.push(msg);
          return { ok: true, data: { enabled: true, touchScrollSpeed: 2 } };
        },
      },
      storage: {
        local: {
          async get() {
            storageTouched = true;
            throw new Error("content script must not read storage.local");
          },
        },
        onChanged: {
          addListener() {
            storageTouched = true;
          },
        },
      },
    },
  });
  vm.runInContext(contentSource, context);
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(storageTouched, false);
  assert.deepEqual(toPlain(sentMessages), [{ type: "getPacsViewerConfig" }]);

  // Foreign or tab-originated message must be ignored.
  messageListener(
    { type: "pacsViewerTabsConfigChanged", enabled: false, touchScrollSpeed: 6 },
    { id: "other-ext" },
  );
  messageListener(
    { type: "pacsViewerTabsConfigChanged", enabled: true, touchScrollSpeed: 3 },
    { id: "ext-id-123" },
  );

  assert.deepEqual(toPlain(dispatchedEvents), [
    {
      type: "session-switcher:pacs-config",
      detail: { enabled: true, touchScrollSpeed: 2 },
    },
    {
      type: "session-switcher:pacs-config",
      detail: { enabled: true, touchScrollSpeed: 3 },
    },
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

function enableMainWorldPacs(context, detail = { enabled: true }) {
  vm.runInContext(
    `window.dispatchEvent(new CustomEvent('session-switcher:pacs-config', { detail: ${JSON.stringify(detail)} }))`,
    context,
  );
}

function createCustomEvent(type, init) {
  return { type, detail: init?.detail };
}

function toPlain(value) {
  return JSON.parse(JSON.stringify(value));
}

function createTouchViewerHarness({ href = "https://bvthuduc.com/ris/vrViewer?study=1", canvas = null, layers = [], scrollContainers = [] } = {}) {
  const docListeners = new Map();
  const rafQueue = [];
  let rafId = 1;
  let nowMs = 1000;
  let installedStyle = null;
  const styles = new Map();
  const events = [];
  const thumbs = [];

  const defaultCanvas = canvas || {
    tagName: "CANVAS",
    isConnected: true,
    closest: (sel) => (sel === "canvas" ? defaultCanvas : null),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 600 }),
    dispatchEvent(ev) {
      events.push(ev);
      return true;
    },
  };

  const doc = {
    head: {
      appendChild(el) {
        if (el.id) styles.set(el.id, el);
        installedStyle = el;
      },
    },
    documentElement: {
      appendChild(el) {
        if (el.id) styles.set(el.id, el);
        installedStyle = el;
      },
    },
    createElement(tag) {
      return {
        tagName: tag.toUpperCase(),
        id: "",
        className: "",
        style: {},
        listeners: {},
        parentNode: null,
        textContent: "",
        setAttribute(name, value) {
          this[name] = value;
        },
        addEventListener(type, fn) {
          this.listeners[type] = fn;
        },
        remove() {
          const idx = thumbs.indexOf(this);
          if (idx >= 0) thumbs.splice(idx, 1);
          if (this.id) styles.delete(this.id);
          installedStyle = null;
        },
      };
    },
    body: {
      appendChild(el) {
        thumbs.push(el);
        el.parentNode = this;
      },
    },
    querySelectorAll: (sel) => (sel === "*" ? scrollContainers : []),
    getElementById: (id) => styles.get(id) || null,
    elementsFromPoint: () => (layers.length ? layers : [defaultCanvas]),
    addEventListener(type, fn, opts) {
      docListeners.set(type, { fn, opts });
    },
    removeEventListener(type) {
      docListeners.delete(type);
    },
  };

  const win = createMainWorldWindow(href);
  win.ontouchstart = null;
  win.document = doc;
  win.requestAnimationFrame = (cb) => {
    const id = rafId++;
    rafQueue.push({ id, cb });
    return id;
  };
  win.cancelAnimationFrame = (id) => {
    const idx = rafQueue.findIndex((item) => item.id === id);
    if (idx >= 0) rafQueue.splice(idx, 1);
  };

  const FakeDate = class extends Date {
    static now() {
      return nowMs;
    }
  };
  const context = vm.createContext({
    URL,
    Date: FakeDate,
    Math,
    window: win,
    document: doc,
    navigator: { maxTouchPoints: 5 },
    CustomEvent: createCustomEvent,
    WheelEvent: function WheelEvent(type, init) {
      this.type = type;
      Object.assign(this, init);
    },
  });
  vm.runInContext(mainWorldSource, context);

  return {
    canvas: defaultCanvas,
    docListeners,
    events,
    styles,
    thumbs,
    getInstalledStyle: () => installedStyle,
    enable: () => enableMainWorldPacs(context),
    enableWithDetail: (detail) => enableMainWorldPacs(context, detail),
    disable: () =>
      vm.runInContext(
        `window.dispatchEvent(new CustomEvent('session-switcher:pacs-config', { detail: { enabled: false } }))`,
        context,
      ),
    emit(type, ev) {
      docListeners.get(type)?.fn(ev);
    },
    advanceTime(ms) {
      nowMs += ms;
    },
    flushRaf(maxFrames = 1) {
      for (let i = 0; i < maxFrames && rafQueue.length; i++) {
        const { cb } = rafQueue.shift();
        cb(nowMs);
      }
    },
    pendingRafs: () => rafQueue.length,
  };
}

test("touch slice scroll dispatches stepped WheelEvents for vertical swipe on canvas and tears down on disable", () => {
  const h = createTouchViewerHarness();
  h.enable();
  assert.ok(h.styles.get("ss-pacs-touch-style"), "touch CSS injected on viewer page");
  assert.equal(h.docListeners.get("touchmove")?.opts?.passive, false);

  const makeTouch = (x, y, id = 1) => ({ clientX: x, clientY: y, identifier: id });
  let prevented = 0;
  let stopped = 0;
  const moveEv = (x, y) => ({
    touches: [makeTouch(x, y)],
    target: h.canvas,
    cancelable: true,
    preventDefault: () => (prevented += 1),
    stopPropagation: () => (stopped += 1),
  });

  // Start at y=300, drag UP 42px -> 3 stepped -100 WheelEvents (remainder 0).
  h.emit("touchstart", { touches: [makeTouch(150, 300)], target: h.canvas });
  h.advanceTime(16);
  h.emit("touchmove", moveEv(150, 290)); // crosses 6px deadzone, locks 'y' (dy=10)
  h.advanceTime(16);
  h.emit("touchmove", moveEv(150, 258)); // total dy = 42px -> 3 steps of 14px
  h.flushRaf();
  assert.equal(h.events.length, 1, "steps play out one slice per frame, not as a burst");
  h.flushRaf(2);

  assert.equal(prevented, 2);
  assert.equal(stopped, 2);
  assert.equal(h.events.length, 3);
  assert.deepEqual(
    h.events.map((e) => e.deltaY),
    [-100, -100, -100],
  );

  // Reverse direction: drag DOWN 28px -> 2 stepped +100 WheelEvents.
  h.events.length = 0;
  h.advanceTime(16);
  h.emit("touchmove", moveEv(150, 286));
  h.flushRaf(2);
  assert.deepEqual(
    h.events.map((e) => e.deltaY),
    [100, 100],
  );

  // Wait > 100ms before lift (user stopped on a slice) -> no momentum.
  h.advanceTime(150);
  h.emit("touchend", { cancelable: true, preventDefault() {} });
  assert.equal(h.pendingRafs(), 0);

  // Disabling removes listeners and style.
  h.disable();
  assert.equal(h.styles.get("ss-pacs-touch-style"), undefined);
  assert.equal(h.docListeners.size, 0);
});

test("touch slice scroll scales wheel steps with the configured speed", () => {
  const h = createTouchViewerHarness();
  h.enableWithDetail({ enabled: true, touchScrollSpeed: 3 });

  const makeTouch = (x, y, id = 1) => ({ clientX: x, clientY: y, identifier: id });
  const moveEv = (x, y) => ({
    touches: [makeTouch(x, y)],
    target: h.canvas,
    cancelable: true,
    preventDefault() {},
    stopPropagation() {},
  });

  h.emit("touchstart", { touches: [makeTouch(150, 300)], target: h.canvas });
  h.advanceTime(16);
  h.emit("touchmove", moveEv(150, 290));
  h.advanceTime(16);
  h.emit("touchmove", moveEv(150, 258)); // 42px at 14/3 px per step -> 9 steps
  h.flushRaf(9); // one step per frame; the rest flush on following frames

  assert.equal(h.events.length, 9);
  assert.ok(h.events.every((e) => e.deltaY === -100));

  // Unknown speeds fall back to 1x.
  h.events.length = 0;
  h.enableWithDetail({ enabled: true, touchScrollSpeed: 99 });
  h.advanceTime(16);
  h.emit("touchmove", moveEv(150, 216)); // another 42px -> 3 steps
  h.flushRaf(3);
  assert.equal(h.events.length, 3);

  // The top of the scale: 14px at 6x (14/6 px per step) -> 6 steps.
  h.events.length = 0;
  h.enableWithDetail({ enabled: true, touchScrollSpeed: 6 });
  h.advanceTime(16);
  h.emit("touchmove", moveEv(150, 202));
  h.flushRaf(6);
  assert.equal(h.events.length, 6);
  assert.ok(h.events.every((e) => e.deltaY === -100));
});

test("touch slice scroll handles overlay div over canvas, ignores buttons and pinch, scrolls slices on horizontal drag", () => {
  const canvas = {
    tagName: "CANVAS",
    isConnected: true,
    closest: () => null,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 600 }),
    dispatchEvent(ev) {
      h.events.push(ev);
      return true;
    },
  };
  const overlay = {
    tagName: "DIV",
    closest: () => null,
  };
  const h = createTouchViewerHarness({ layers: [overlay, canvas] });
  h.enable();

  // Touching overlay above canvas still scrolls the canvas.
  h.emit("touchstart", { touches: [{ clientX: 100, clientY: 300, identifier: 1 }], target: overlay });
  h.advanceTime(16);
  h.emit("touchmove", {
    touches: [{ clientX: 100, clientY: 270, identifier: 1 }],
    target: overlay,
    cancelable: true,
    preventDefault() {},
    stopPropagation() {},
  });
  h.flushRaf();
  assert.ok(h.events.length >= 1, "overlay over canvas dispatches wheel events to canvas");

  // Horizontal drag locks 'x' and walks slices like a vertical swipe:
  // 40px right at 1x -> 2 stepped +100 WheelEvents.
  h.events.length = 0;
  let horizPrevented = false;
  h.emit("touchstart", { touches: [{ clientX: 100, clientY: 300, identifier: 2 }], target: overlay });
  h.emit("touchmove", {
    touches: [{ clientX: 140, clientY: 302, identifier: 2 }],
    target: overlay,
    cancelable: true,
    preventDefault: () => (horizPrevented = true),
  });
  h.flushRaf(2);
  assert.equal(horizPrevented, true);
  assert.deepEqual(
    h.events.map((e) => e.deltaY),
    [100, 100],
  );

  // Two-finger pinch cancels active drag.
  horizPrevented = false;
  h.emit("touchstart", { touches: [{ clientX: 100, clientY: 300, identifier: 3 }], target: overlay });
  h.emit("touchmove", {
    touches: [
      { clientX: 100, clientY: 280, identifier: 3 },
      { clientX: 200, clientY: 280, identifier: 4 },
    ],
    target: overlay,
    cancelable: true,
    preventDefault: () => (horizPrevented = true),
  });
  assert.equal(horizPrevented, false);

  // Button target is completely ignored.
  const button = { tagName: "BUTTON", closest: (sel) => (sel.includes("button") ? button : null) };
  h.emit("touchstart", { touches: [{ clientX: 10, clientY: 10, identifier: 5 }], target: button });
  h.emit("touchmove", {
    touches: [{ clientX: 10, clientY: 40, identifier: 5 }],
    target: button,
    cancelable: true,
    preventDefault: () => (horizPrevented = true),
  });
  assert.equal(horizPrevented, false);
});

test("horizontal wheel deltaX walks slices at the configured speed, vertical wheel passes through", () => {
  const h = createTouchViewerHarness();
  h.enableWithDetail({ enabled: true, touchScrollSpeed: 2 });

  let prevented = false;
  const wheelEv = (deltaX, deltaY) => ({
    target: h.canvas,
    clientX: 150,
    clientY: 300,
    deltaX,
    deltaY,
    deltaMode: 0,
    cancelable: true,
    preventDefault: () => (prevented = true),
    stopPropagation() {},
  });

  // Vertical wheel is left for the viewer untouched.
  h.emit("wheel", wheelEv(0, 100));
  h.flushRaf();
  assert.equal(prevented, false);
  assert.equal(h.events.length, 0);

  // One wheel event is clamped to a single notch (14px of travel), so even a
  // ~100px tilt-wheel notch moves at most `speed` slices: 28px right at 2x
  // (7px per step) -> 2 stepped +100 WheelEvents, not 4.
  h.emit("wheel", wheelEv(28, 0));
  assert.equal(prevented, true);
  h.flushRaf();
  assert.deepEqual(
    h.events.map((e) => e.deltaY),
    [100],
    "second slice waits for the next frame instead of jumping with the first",
  );
  h.flushRaf();
  assert.deepEqual(
    h.events.map((e) => e.deltaY),
    [100, 100],
  );

  // Line-mode deltas (deltaMode 1) scale x16 before the same clamp:
  // 2 lines left -> 32px -> clamped to one notch back -> 2 steps at 2x.
  h.events.length = 0;
  h.emit("wheel", { ...wheelEv(-2, 0), deltaMode: 1 });
  h.flushRaf(2);
  assert.deepEqual(
    h.events.map((e) => e.deltaY),
    [-100, -100],
  );
});

test("horizontal touch drag has no flick momentum after lift", () => {
  const h = createTouchViewerHarness();
  h.enable();

  const makeTouch = (x) => ({ clientX: x, clientY: 300, identifier: 1 });
  const moveEv = (x) => ({
    touches: [makeTouch(x)],
    target: h.canvas,
    cancelable: true,
    preventDefault() {},
    stopPropagation() {},
  });

  // Fast sideways flick: 80px right in 16ms locks 'x' -> 5 steps at 1x.
  h.emit("touchstart", { touches: [makeTouch(100)], target: h.canvas });
  h.advanceTime(16);
  h.emit("touchmove", moveEv(180));
  h.flushRaf();
  assert.equal(h.events.length, 1, "steps play out one slice per frame, not as a burst");

  // Lifting the finger clears queued steps too: nothing keeps walking.
  h.advanceTime(16);
  h.emit("touchend", { cancelable: true, preventDefault() {} });
  assert.equal(h.pendingRafs(), 0);
  h.flushRaf(10);
  assert.equal(h.events.length, 1);
});

test("vertical touch drag stops exactly on finger lift with no momentum or queued tail", () => {
  const h = createTouchViewerHarness();
  h.enable();

  const makeTouch = (y) => ({ clientX: 120, clientY: y, identifier: 1 });
  const moveEv = (y) => ({
    touches: [makeTouch(y)],
    target: h.canvas,
    cancelable: true,
    preventDefault() {},
    stopPropagation() {},
  });
  h.emit("touchstart", { touches: [makeTouch(400)], target: h.canvas });
  h.advanceTime(16);
  h.emit("touchmove", moveEv(380));
  h.advanceTime(16);
  h.emit("touchmove", moveEv(320)); // 80px -> 5 steps at 1x, 1 per frame
  h.flushRaf();
  const beforeEnd = h.events.length;
  assert.equal(beforeEnd, 1, "steps play out one slice per frame while dragging");

  h.emit("touchend", { cancelable: true, preventDefault() {} });
  h.advanceTime(16);
  h.flushRaf(3);
  assert.equal(h.events.length, beforeEnd, "no momentum or queued tail after lift");
  assert.equal(h.pendingRafs(), 0);
});

test("touch slice scroll activates on viewer.html and subpath vrViewer URLs", () => {
  for (const href of [
    "https://bvthuduc.com/viewer.html",
    "https://bvthuduc.com/ris/viewer.html",
    "https://bvthuduc.com/ris/vrViewer/",
  ]) {
    const h = createTouchViewerHarness({ href });
    h.enable();
    assert.ok(h.styles.get("ss-pacs-touch-style"), `touch CSS injected on ${href}`);
    h.emit("touchstart", { touches: [{ clientX: 150, clientY: 300, identifier: 1 }], target: h.canvas });
    h.advanceTime(16);
    h.emit("touchmove", {
      touches: [{ clientX: 150, clientY: 270, identifier: 1 }],
      target: h.canvas,
      cancelable: true,
      preventDefault() {},
      stopPropagation() {},
    });
    h.flushRaf(2);
    assert.ok(h.events.length >= 2, `wheel steps dispatched on ${href}`);
  }
});

test("virtual scrollbar thumb drags its scroll container and is removed on disable", () => {
  const container = {
    tagName: "DIV",
    isConnected: true,
    scrollHeight: 1000,
    clientHeight: 200,
    clientWidth: 400,
    scrollTop: 0,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 200, right: 400 }),
  };
  const h = createTouchViewerHarness({ scrollContainers: [container] });
  h.enable();

  assert.equal(h.thumbs.length, 1, "one virtual thumb for the scroll container");
  const thumb = h.thumbs[0];
  assert.equal(thumb.style.position, "fixed");
  assert.equal(thumb.style.width, "16px");
  assert.equal(thumb.style.height, "40px", "thumb sized 200/1000 of the 200px track");
  assert.equal(thumb.style.left, "382px", "thumb hugs the container right edge");
  assert.equal(thumb.style.top, "0px");

  thumb.listeners.pointerdown({ clientY: 10, preventDefault() {}, stopPropagation() {} });
  h.emit("pointermove", { clientY: 90, preventDefault() {} });
  // 80px of a 160px travel = halfway through the 800px scroll range.
  assert.equal(container.scrollTop, 400);
  assert.equal(thumb.style.top, "80px");

  h.emit("pointerup", {});
  h.emit("pointermove", { clientY: 190, preventDefault() {} });
  assert.equal(container.scrollTop, 400, "drag ended: pointermove no longer scrolls");

  h.disable();
  assert.equal(h.thumbs.length, 0, "thumbs removed on disable");
});
