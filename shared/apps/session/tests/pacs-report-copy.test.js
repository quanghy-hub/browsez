const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");

const mainWorldSource = fs.readFileSync("src/shared/pacs-core/content.pacs-main.js", "utf8");
const REPORT_URL = "http://pacs.example.test/bvntp/Report.html";
const NON_REPORT_URL = "http://pacs.example.test/bvntp/";
const LINE_HEIGHT = 20;
const BUTTON_ID = "ss-pacs-copy-report";

test("enable on Report page creates button; click copies joined text via clipboard", async () => {
  const harness = createMainWorldHarness();
  vm.runInContext(mainWorldSource, harness.context);

  enablePacs(harness);

  const button = getButton(harness);
  assert.ok(button, "expected #ss-pacs-copy-report to exist after enable");
  assert.equal(button.id, BUTTON_ID);
  assert.equal(button.type, "button");
  assert.equal(button.textContent, "Copy báo cáo");

  await clickButton(harness);

  assert.deepEqual(harness.clipboardCalls, [
    "Triệu chứng: SYMPTOM_TEXT\n\nMô tả: DESC_TEXT\n\nKết luận: CONCLUDE_TEXT",
  ]);
  assert.deepEqual(harness.execCommandCalls, []);
  assert.equal(button.textContent, "✓ Đã copy");
});

test("empty mota is skipped without a double blank gap", async () => {
  const harness = createMainWorldHarness({
    values: {
      trieuchung: "SYMPTOM_TEXT",
      mota: "",
      ketluan: "CONCLUDE_TEXT",
    },
  });
  vm.runInContext(mainWorldSource, harness.context);

  enablePacs(harness);
  await clickButton(harness);

  assert.deepEqual(harness.clipboardCalls, [
    "Triệu chứng: SYMPTOM_TEXT\n\nKết luận: CONCLUDE_TEXT",
  ]);
});

test("non-empty denghi appears as trailing Đề nghị section", async () => {
  const harness = createMainWorldHarness({
    values: {
      trieuchung: "SYMPTOM_TEXT",
      mota: "DESC_TEXT",
      ketluan: "CONCLUDE_TEXT",
      denghi: "SUGGEST_TEXT",
    },
  });
  vm.runInContext(mainWorldSource, harness.context);

  enablePacs(harness);
  await clickButton(harness);

  assert.deepEqual(harness.clipboardCalls, [
    "Triệu chứng: SYMPTOM_TEXT\n\nMô tả: DESC_TEXT\n\nKết luận: CONCLUDE_TEXT\n\nĐề nghị: SUGGEST_TEXT",
  ]);
});

test("clipboard rejection falls back to textarea + execCommand('copy')", async () => {
  const harness = createMainWorldHarness({ clipboardRejects: true });
  vm.runInContext(mainWorldSource, harness.context);

  enablePacs(harness);
  await clickButton(harness);

  assert.deepEqual(harness.clipboardCalls, [
    "Triệu chứng: SYMPTOM_TEXT\n\nMô tả: DESC_TEXT\n\nKết luận: CONCLUDE_TEXT",
  ]);
  assert.deepEqual(harness.execCommandCalls, ["copy"]);
  const fallback = harness.createdElements.find(
    (el) => el.tagName === "TEXTAREA",
  );
  assert.ok(fallback, "expected a fallback textarea to be created");
  assert.equal(
    fallback.value,
    "Triệu chứng: SYMPTOM_TEXT\n\nMô tả: DESC_TEXT\n\nKết luận: CONCLUDE_TEXT",
  );
  assert.equal(fallback.removed, true);
});

test("before enable no button exists", () => {
  const harness = createMainWorldHarness();
  vm.runInContext(mainWorldSource, harness.context);

  assert.equal(getButton(harness), null);
});

test("enable then disable removes the button", () => {
  const harness = createMainWorldHarness();
  vm.runInContext(mainWorldSource, harness.context);

  enablePacs(harness);
  const button = getButton(harness);
  assert.ok(button, "expected button after enable");

  dispatchPacsConfig(harness.context, false);

  assert.equal(getButton(harness), null);
  assert.equal(button.removed, true);
});

test("enable on a non-report URL creates no button", () => {
  const harness = createMainWorldHarness({ href: NON_REPORT_URL });
  vm.runInContext(mainWorldSource, harness.context);

  enablePacs(harness);

  assert.equal(getButton(harness), null);
});

function createFakeTextarea({ id, value, rows }) {
  const attributes = {};
  if (rows !== undefined) {
    attributes.rows = String(rows);
  }
  const textarea = {
    id,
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

function createMainWorldHarness({
  href = REPORT_URL,
  values = {
    trieuchung: "SYMPTOM_TEXT",
    mota: "DESC_TEXT",
    ketluan: "CONCLUDE_TEXT",
  },
  clipboardRejects = false,
} = {}) {
  const registry = {};
  const createdElements = [];
  const execCommandCalls = [];
  const clipboardCalls = [];
  const timeouts = [];
  const intervals = [];
  let nextIntervalId = 1;
  const documentListeners = { input: [] };
  const openCalls = [];

  function createContainer(tagName) {
    return {
      tagName,
      children: [],
      appendChild(el) {
        el.parentNode = this;
        this.children.push(el);
        if (el.id) {
          registry[el.id] = el;
        }
        return el;
      },
      removeChild(el) {
        const index = this.children.indexOf(el);
        if (index >= 0) {
          this.children.splice(index, 1);
        }
        if (el.id && registry[el.id] === el) {
          delete registry[el.id];
        }
        el.parentNode = null;
        el.removed = true;
        return el;
      },
    };
  }

  const body = createContainer("BODY");
  const documentElement = createContainer("HTML");

  function createFakeElement(tagName) {
    const element = {
      tagName: String(tagName).toUpperCase(),
      id: "",
      type: "",
      textContent: "",
      value: "",
      style: {},
      listeners: {},
      parentNode: null,
      removed: false,
      selectCalls: 0,
      focusCalls: 0,
      addEventListener(type, listener) {
        if (!this.listeners[type]) {
          this.listeners[type] = [];
        }
        this.listeners[type].push(listener);
      },
      select() {
        this.selectCalls += 1;
      },
      focus() {
        this.focusCalls += 1;
      },
      remove() {
        if (
          this.parentNode &&
          typeof this.parentNode.removeChild === "function"
        ) {
          this.parentNode.removeChild(this);
        } else {
          this.removed = true;
          if (this.id && registry[this.id] === this) {
            delete registry[this.id];
          }
        }
      },
    };
    return element;
  }

  const textareas = ["trieuchung", "mota", "ketluan", "denghi"].map((id) => {
    const textarea = createFakeTextarea({
      id,
      value: values[id] ?? "",
      rows: 2,
    });
    registry[id] = textarea;
    return textarea;
  });

  const navigator = {
    clipboard: {
      async writeText(text) {
        clipboardCalls.push(text);
        if (clipboardRejects) {
          throw new Error("clipboard denied");
        }
      },
    },
  };

  const document = {
    body,
    documentElement,
    querySelectorAll(selector) {
      return selector === "textarea" ? textareas : [];
    },
    getElementById(id) {
      return Object.prototype.hasOwnProperty.call(registry, id)
        ? registry[id]
        : null;
    },
    createElement(tagName) {
      const element = createFakeElement(tagName);
      createdElements.push(element);
      return element;
    },
    addEventListener(type, listener) {
      if (!documentListeners[type]) {
        documentListeners[type] = [];
      }
      documentListeners[type].push(listener);
    },
    execCommand(command) {
      execCommandCalls.push(command);
      return true;
    },
  };

  const window = {
    location: { href },
    name: "",
    document,
    navigator,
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
    setTimeout(callback, ms) {
      const handle = { callback, ms };
      timeouts.push(handle);
      return handle;
    },
  };

  return {
    window,
    document,
    navigator,
    textareas,
    createdElements,
    execCommandCalls,
    clipboardCalls,
    timeouts,
    intervals,
    openCalls,
    documentListeners,
    context: vm.createContext({
      URL,
      Date,
      Math,
      window,
      document,
      navigator,
      setTimeout: window.setTimeout,
      CustomEvent: createCustomEvent,
    }),
  };
}

function getButton(harness) {
  return harness.document.getElementById(BUTTON_ID);
}

async function clickButton(harness) {
  const button = getButton(harness);
  assert.ok(button, "expected #ss-pacs-copy-report to exist before click");
  const handlers = button.listeners?.click ?? [];
  assert.ok(handlers.length >= 1, "expected a click handler on the button");
  await handlers[0]({ type: "click", target: button });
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
