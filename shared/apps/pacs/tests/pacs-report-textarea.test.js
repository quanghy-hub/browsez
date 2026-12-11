const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");

const mainWorldSource = fs.readFileSync("src/shared/pacs-core/content.pacs-main.js", "utf8");
const REPORT_URL = "https://pacs.example.test/bvntp/Report.html";
const LIST_URL = "https://pacs.example.test/bvntp/";

test("enable on Report page sizes every textarea to its scrollHeight", () => {
  const harness = createMainWorldHarness(REPORT_URL, [833, 200, 50]);
  vm.runInContext(mainWorldSource, harness.context);

  enablePacs(harness);

  for (const ta of harness.textareas) {
    assert.equal(ta.style.height, `${ta.scrollHeight}px`);
  }
});

test("textareas are untouched before any enable", () => {
  const harness = createMainWorldHarness(REPORT_URL, [833, 200]);
  vm.runInContext(mainWorldSource, harness.context);

  for (const ta of harness.textareas) {
    assert.equal(ta.style.height, undefined);
  }
});

test("enable on a non-report page does not size textareas", () => {
  const harness = createMainWorldHarness(LIST_URL, [833, 200]);
  vm.runInContext(mainWorldSource, harness.context);

  enablePacs(harness);

  for (const ta of harness.textareas) {
    assert.equal(ta.style.height, undefined);
  }
});

test("interval resizes after programmatic fill and stops after disable", () => {
  const harness = createMainWorldHarness(REPORT_URL, [833, 200]);
  vm.runInContext(mainWorldSource, harness.context);

  enablePacs(harness);
  const handle = harness.intervals.find((item) => item.ms === 800);
  assert.ok(handle, "expected an 800ms interval to be registered");

  harness.textareas[0].scrollHeight = 1000;
  handle.callback();
  assert.equal(harness.textareas[0].style.height, "1000px");

  disablePacs(harness);
  assert.equal(handle.cleared, true);

  harness.textareas[0].style.height = "sentinel";
  handle.callback();
  assert.equal(harness.textareas[0].style.height, "sentinel");
});

test("document input listener resizes the edited textarea", () => {
  const harness = createMainWorldHarness(REPORT_URL, [833, 200]);
  vm.runInContext(mainWorldSource, harness.context);

  enablePacs(harness);

  assert.equal(harness.documentListeners.input.length, 1);
  const ta = harness.textareas[1];
  ta.scrollHeight = 456;
  harness.documentListeners.input[0]({ target: ta });
  assert.equal(ta.style.height, "456px");
});

function createMainWorldHarness(href, scrollHeights) {
  const textareas = scrollHeights.map((scrollHeight, index) => ({
    id: ["trieuchung", "mota", "ketluan", "denghi"][index] || `ta-${index}`,
    tagName: "TEXTAREA",
    style: {},
    scrollHeight,
    clientHeight: 299,
  }));
  const documentListeners = { input: [] };
  const document = {
    querySelectorAll(selector) {
      return selector === "textarea" ? textareas : [];
    },
    addEventListener(type, listener) {
      if (!documentListeners[type]) {
        documentListeners[type] = [];
      }
      documentListeners[type].push(listener);
    },
  };
  const intervals = [];
  let nextIntervalId = 1;
  const openCalls = [];
  const window = {
    location: { href },
    name: "",
    document,
    open(...args) {
      openCalls.push(args);
      return { sentinel: true };
    },
    addEventListener(type, listener) {
      if (type === "session-switcher:pacs-config") {
        this.listener = listener;
      }
    },
    dispatchEvent(event) {
      this.listener?.(event);
      return true;
    },
    setInterval(callback, ms) {
      const handle = {
        id: nextIntervalId++,
        callback,
        ms,
        cleared: false,
      };
      intervals.push(handle);
      return handle;
    },
    clearInterval(handle) {
      if (handle && typeof handle === "object") {
        handle.cleared = true;
      }
    },
    setTimeout() {
      return 1;
    },
  };
  return {
    window,
    document,
    textareas,
    documentListeners,
    intervals,
    openCalls,
    context: vm.createContext({
      URL,
      Date,
      Math,
      window,
      document,
      CustomEvent: createCustomEvent,
    }),
  };
}

function enablePacs(harness) {
  dispatchPacsConfig(harness.context, true);
}

function disablePacs(harness) {
  dispatchPacsConfig(harness.context, false);
}

function dispatchPacsConfig(context, enabled) {
  vm.runInContext(
    `window.dispatchEvent(new CustomEvent('session-switcher:pacs-config', { detail: { enabled: ${enabled} } }))`,
    context,
  );
}

function createCustomEvent(type, init) {
  return { type, detail: init?.detail };
}
