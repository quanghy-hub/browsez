const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");

const mainWorldSource = fs.readFileSync("src/shared/pacs-core/content.pacs-main.js", "utf8");
const REPORT_URL = "https://pacs.example.test/bvntp/Report.html";
const LINE_HEIGHT = 20;

test("rows=40 textarea with 1-line content fits 1 line when enabled", () => {
  const harness = createMainWorldHarness(REPORT_URL, [
    createFakeTextarea({ value: "abc", rows: 40 }),
  ]);
  vm.runInContext(mainWorldSource, harness.context);

  enablePacs(harness);

  assert.equal(harness.textareas[0].style.height, "20px");
});

test("rows=40 textarea with 5-line content fits 5 lines when enabled", () => {
  const harness = createMainWorldHarness(REPORT_URL, [
    createFakeTextarea({ value: "l1\nl2\nl3\nl4\nl5", rows: 40 }),
  ]);
  vm.runInContext(mainWorldSource, harness.context);

  enablePacs(harness);

  assert.equal(harness.textareas[0].style.height, "100px");
});

test("rows attribute is restored to its original value after sizing", () => {
  const harness = createMainWorldHarness(REPORT_URL, [
    createFakeTextarea({ value: "abc", rows: 40 }),
  ]);
  vm.runInContext(mainWorldSource, harness.context);

  enablePacs(harness);

  assert.equal(harness.textareas[0].getAttribute("rows"), "40");
});

function createFakeTextarea({ value, rows }) {
  const attributes = {};
  if (rows !== undefined) {
    attributes.rows = String(rows);
  }
  const textarea = {
    tagName: "TEXTAREA",
    style: {},
    value,
    clientHeight: 299,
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

function createMainWorldHarness(href, textareas) {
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

function dispatchPacsConfig(context, enabled) {
  vm.runInContext(
    `window.dispatchEvent(new CustomEvent('session-switcher:pacs-config', { detail: { enabled: ${enabled} } }))`,
    context,
  );
}

function createCustomEvent(type, init) {
  return { type, detail: init?.detail };
}
