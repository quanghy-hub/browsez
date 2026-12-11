const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");

const mainWorldSource = fs.readFileSync("src/shared/pacs-core/content.pacs-main.js", "utf8");
const SENTINEL = { sentinel: true };

test("report icon popup becomes a tab when viewer tabs are enabled", () => {
  const harness = createMainWorldHarness("https://pacs.example.test/bvntp/");
  vm.runInContext(mainWorldSource, harness.context);

  enablePacs(harness);

  const result = harness.window.open(
    "https://pacs.example.test/report/1",
    "",
    "width=800,height=600,fullscreen=yes",
  );

  assert.deepEqual(harness.openCalls, [
    ["https://pacs.example.test/report/1", "_blank", ""],
  ]);
  assert.equal(result, SENTINEL);
});

test("plain window.open calls keep their arguments when enabled", () => {
  const harness = createMainWorldHarness("https://pacs.example.test/bvntp/");
  vm.runInContext(mainWorldSource, harness.context);

  enablePacs(harness);

  harness.window.open("https://pacs.example.test/a");
  harness.window.open("https://pacs.example.test/b", "_blank", "");

  assert.deepEqual(harness.openCalls, [
    ["https://pacs.example.test/a"],
    ["https://pacs.example.test/b", "_blank", ""],
  ]);
});

test("self-targeted window.open keeps its features when enabled", () => {
  const harness = createMainWorldHarness("https://pacs.example.test/bvntp/");
  vm.runInContext(mainWorldSource, harness.context);

  enablePacs(harness);

  harness.window.open("https://pacs.example.test/report/2", "_self", "width=800");

  assert.deepEqual(harness.openCalls, [
    ["https://pacs.example.test/report/2", "_self", "width=800"],
  ]);
});

test("window.open is untouched before any enable", () => {
  const harness = createMainWorldHarness("https://pacs.example.test/bvntp/");
  const originalOpen = harness.window.open;
  vm.runInContext(mainWorldSource, harness.context);

  harness.window.open(
    "https://pacs.example.test/report/3",
    "",
    "width=800,height=600",
  );

  assert.deepEqual(harness.openCalls, [
    ["https://pacs.example.test/report/3", "", "width=800,height=600"],
  ]);
  assert.equal(harness.window.open, originalOpen);
});

test("disabling restores the original window.open", () => {
  const harness = createMainWorldHarness("https://pacs.example.test/bvntp/");
  const originalOpen = harness.window.open;
  vm.runInContext(mainWorldSource, harness.context);

  enablePacs(harness);
  assert.notEqual(harness.window.open, originalOpen);

  disablePacs(harness);

  assert.equal(harness.window.open, originalOpen);
  harness.window.open(
    "https://pacs.example.test/report/4",
    "",
    "width=800,height=600",
  );
  assert.deepEqual(harness.openCalls, [
    ["https://pacs.example.test/report/4", "", "width=800,height=600"],
  ]);
});

test("enabling twice does not double-wrap window.open", () => {
  const harness = createMainWorldHarness("https://pacs.example.test/bvntp/");
  vm.runInContext(mainWorldSource, harness.context);

  enablePacs(harness);
  enablePacs(harness);

  harness.window.open(
    "https://pacs.example.test/report/5",
    "",
    "width=800,height=600",
  );

  assert.deepEqual(harness.openCalls, [
    ["https://pacs.example.test/report/5", "_blank", ""],
  ]);
});

test("named existing frames are not redirected to a new tab", () => {
  const harness = createMainWorldHarness("https://pacs.example.test/bvntp/");
  harness.window.top = {
    frames: [{ name: "reportFrame" }],
  };
  vm.runInContext(mainWorldSource, harness.context);

  enablePacs(harness);

  harness.window.open(
    "https://pacs.example.test/report/6",
    "reportFrame",
    "width=800,height=600",
  );

  assert.deepEqual(harness.openCalls, [
    ["https://pacs.example.test/report/6", "reportFrame", "width=800,height=600"],
  ]);
});

function createMainWorldHarness(href) {
  const openCalls = [];
  const originalOpen = (...args) => {
    openCalls.push(args);
    return SENTINEL;
  };
  const window = {
    location: { href },
    name: "",
    open: originalOpen,
    addEventListener(type, listener) {
      if (type === "session-switcher:pacs-config") {
        this.listener = listener;
      }
    },
    dispatchEvent(event) {
      this.listener?.(event);
      return true;
    },
    setInterval() {
      return 1;
    },
    clearInterval() {},
    setTimeout() {
      return 1;
    },
  };
  return {
    window,
    openCalls,
    originalOpen,
    context: vm.createContext({
      URL,
      Date,
      Math,
      window,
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
