const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");

const mainWorldSource = fs.readFileSync("src/shared/pacs-core/content.pacs-main.js", "utf8");
const REPORT_URL = "http://pacs.example.test/bvntp/Report.html";
const LINE_HEIGHT = 20;
const BUTTON_ID = "ss-pacs-copy-report";
const MARKER_BLOCK =
  "<#CONCLUDE_PRINT;>\n\n\nSIGNATURE_DATE_LINE\nSIGNATURE_TITLE_LINE";

test("mota trailing print-signature block is stripped from copied text", async () => {
  const motaValue = `DESC_TEXT\n${MARKER_BLOCK}`;
  const harness = createMainWorldHarness({
    values: {
      trieuchung: "SYMPTOM_TEXT",
      mota: motaValue,
      ketluan: "CONCLUDE_TEXT",
    },
  });
  vm.runInContext(mainWorldSource, harness.context);

  enablePacs(harness);
  await clickButton(harness);

  assert.equal(harness.clipboardCalls.length, 1);
  const copied = harness.clipboardCalls[0];
  assert.ok(
    copied.includes("Mô tả: DESC_TEXT"),
    `expected copied text to contain cleaned mota, got: ${copied}`,
  );
  assert.ok(
    !copied.includes("CONCLUDE_PRINT"),
    `expected copied text not to contain CONCLUDE_PRINT, got: ${copied}`,
  );
  assert.ok(
    !copied.includes("SIGNATURE"),
    `expected copied text not to contain SIGNATURE, got: ${copied}`,
  );
  assert.equal(
    harness.document.getElementById("mota").value,
    motaValue,
    "expected source textarea value to remain untouched",
  );
});

test("section containing only the marker block is skipped entirely", async () => {
  const harness = createMainWorldHarness({
    values: {
      trieuchung: "SYMPTOM_TEXT",
      mota: MARKER_BLOCK,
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

test("values without the marker are copied unchanged", async () => {
  const harness = createMainWorldHarness({
    values: {
      trieuchung: "SYMPTOM_TEXT",
      mota: "DESC_TEXT\nsecond line",
      ketluan: "CONCLUDE_TEXT",
      denghi: "SUGGEST_TEXT",
    },
  });
  vm.runInContext(mainWorldSource, harness.context);

  enablePacs(harness);
  await clickButton(harness);

  assert.deepEqual(harness.clipboardCalls, [
    "Triệu chứng: SYMPTOM_TEXT\n\nMô tả: DESC_TEXT\nsecond line\n\nKết luận: CONCLUDE_TEXT\n\nĐề nghị: SUGGEST_TEXT",
  ]);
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
