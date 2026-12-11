const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");

const mainWorldSource = fs.readFileSync("src/shared/pacs-core/content.pacs-main.js", "utf8");
const REPORT_URL = "https://pacs.example.test/bvntp/Report.html";
const LINE_HEIGHT = 20;

test("enable sizes textarea and restores scrollY clamped during auto measure", () => {
  const harness = createMainWorldHarness(REPORT_URL, [
    { value: "abc", rows: 40 },
  ]);
  vm.runInContext(mainWorldSource, harness.context);

  enablePacs(harness);

  assert.equal(harness.textareas[0].style.height, "20px");
  assert.equal(harness.window.scrollY, 5000);
});

test("interval tick with unchanged value does not touch DOM or scroll", () => {
  const harness = createMainWorldHarness(REPORT_URL, [
    { value: "abc", rows: 40 },
  ]);
  vm.runInContext(mainWorldSource, harness.context);

  enablePacs(harness);

  const textarea = harness.textareas[0];
  assert.equal(textarea.style.height, "20px");
  textarea.heightSetCount = 0;
  harness.window.scrollToCalls.length = 0;
  harness.window.scrollY = 5000;

  const handle = harness.intervals.find((item) => item.ms === 800);
  assert.ok(handle, "expected an 800ms interval to be registered");
  handle.callback();

  assert.equal(textarea.heightSetCount, 0);
  assert.equal(harness.window.scrollToCalls.length, 0);
});

test("interval tick after value change resizes and restores scrollY", () => {
  const harness = createMainWorldHarness(REPORT_URL, [
    { value: "abc", rows: 40 },
  ]);
  vm.runInContext(mainWorldSource, harness.context);

  enablePacs(harness);

  const textarea = harness.textareas[0];
  textarea.value = "l1\nl2\nl3";
  harness.window.scrollToCalls.length = 0;
  harness.window.scrollY = 5000;

  const handle = harness.intervals.find((item) => item.ms === 800);
  assert.ok(handle, "expected an 800ms interval to be registered");
  handle.callback();

  assert.equal(textarea.style.height, "60px");
  assert.equal(harness.window.scrollY, 5000);
});

function createFakeTextarea({ value, rows }, window) {
  const attributes = {};
  if (rows !== undefined) {
    attributes.rows = String(rows);
  }
  const textarea = {
    tagName: "TEXTAREA",
    style: {},
    value,
    clientHeight: 299,
    heightSetCount: 0,
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(attributes, name)
        ? attributes[name]
        : null;
    },
    setAttribute(name, val) {
      attributes[name] = String(val);
    },
    removeAttribute(name) {
      delete attributes[name];
    },
  };
  let height;
  Object.defineProperty(textarea.style, "height", {
    configurable: true,
    enumerable: true,
    get() {
      return height;
    },
    set(next) {
      height = next;
      textarea.heightSetCount += 1;
      if (next === "auto") {
        // Simulate the browser clamping scrollY while the page collapses.
        window.scrollY = 0;
      }
    },
  });
  Object.defineProperty(textarea, "scrollHeight", {
    configurable: true,
    enumerable: true,
    get() {
      const contentLines = String(textarea.value ?? "").split("\n").length;
      if (textarea.style.height === "auto") {
        const rowsAttribute = textarea.getAttribute("rows");
        const parsedRows =
          rowsAttribute === null ? 2 : Number.parseInt(rowsAttribute, 10);
        const currentRows =
          Number.isFinite(parsedRows) && parsedRows > 0 ? parsedRows : 2;
        return Math.max(contentLines * LINE_HEIGHT, currentRows * LINE_HEIGHT);
      }
      return contentLines * LINE_HEIGHT;
    },
  });
  return textarea;
}

function createMainWorldHarness(href, textareaSpecs) {
  const documentListeners = { input: [] };
  const intervals = [];
  let nextIntervalId = 1;
  const openCalls = [];
  const scrollToCalls = [];
  const window = {
    location: { href },
    name: "",
    scrollX: 0,
    scrollY: 5000,
    scrollToCalls,
    scrollTo(x, y) {
      scrollToCalls.push([x, y]);
      window.scrollX = x;
      window.scrollY = y;
    },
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
  const textareas = textareaSpecs.map((spec) =>
    createFakeTextarea(spec, window),
  );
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
  window.document = document;
  return {
    window,
    document,
    textareas,
    documentListeners,
    intervals,
    openCalls,
    scrollToCalls,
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

function dispatchPacsConfig(context, enabled) {
  vm.runInContext(
    `window.dispatchEvent(new CustomEvent('session-switcher:pacs-config', { detail: { enabled: ${enabled} } }))`,
    context,
  );
}

function createCustomEvent(type, init) {
  return { type, detail: init?.detail };
}
