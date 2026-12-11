const assert = require("node:assert/strict");
const { Buffer } = require("node:buffer");
const fs = require("node:fs");
const test = require("node:test");
const { URLSearchParams } = require("node:url");
const vm = require("node:vm");

const mainWorldSource = fs.readFileSync("src/shared/pacs-core/content.pacs-main.js", "utf8");
const REPORT_URL = "https://pacs.example.test/bvntp/Report.html";
const COOKIE =
  'report={"accNo":"A1","iuid":"U1","patId":"P1","shortDate":"2024-01-01"}';

function makeParts(length, entries) {
  const parts = Array.from({ length }, () => "x");
  for (const [index, value] of Object.entries(entries)) {
    parts[Number(index)] = value;
  }
  return parts;
}

async function flush() {
  await Promise.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  await Promise.resolve();
  await new Promise((resolve) => setImmediate(resolve));
}

test("apex 15-part fills empty fields, leaves pre-filled, replaces doccode/docname", async () => {
  const parts = makeParts(15, {
    8: "DESC_TEXT",
    9: "ADVICE_TEXT",
    10: "CONC_TEXT",
    11: "DOC_CODE_777",
    12: "DOC_NAME_SENTINEL",
    13: "SYMPTOM_TEXT",
  });
  const harness = createHarness({
    responseText: parts.join("%p%"),
    fields: {
      trieuchung: "",
      mota: "PRE_EXISTING_DESC",
      ketluan: "   ",
      denghi: "",
      doccode: "0000",
      docname: "Unknown",
    },
  });
  vm.runInContext(mainWorldSource, harness.context);

  enablePacs(harness);
  await flush();
  // Second enable in same cycle must not fetch again (once-guard).
  enablePacs(harness);
  await flush();

  assert.equal(harness.fetchCalls.length, 1);
  const call = harness.fetchCalls[0];
  assert.equal(call.url, "Report.do");
  assert.equal(call.opts.method, "POST");
  assert.equal(call.opts.credentials, "same-origin");
  assert.equal(call.opts.body.get("action"), "get");
  assert.equal(call.opts.body.get("iuid"), "U1");
  assert.equal(call.opts.body.get("pid"), "P1");
  assert.equal(call.opts.body.get("accNo"), "A1");
  assert.equal(call.opts.body.get("shortdate"), "2024-01-01");

  assert.equal(harness.elements.trieuchung.value, "SYMPTOM_TEXT");
  assert.equal(harness.elements.mota.value, "PRE_EXISTING_DESC");
  assert.equal(harness.elements.ketluan.value, "CONC_TEXT");
  assert.equal(harness.elements.denghi.value, "ADVICE_TEXT");
  assert.equal(harness.elements.doccode.value, "DOC_CODE_777");
  assert.equal(harness.elements.docname.value, "DOC_NAME_SENTINEL");
});

test('"null"/empty source parts do not fill', async () => {
  const parts = makeParts(15, {
    8: "",
    9: "null",
    10: "   ",
    11: "null",
    12: "",
    13: "null",
  });
  const harness = createHarness({
    responseText: parts.join("%p%"),
    fields: {
      trieuchung: "",
      mota: "",
      ketluan: "",
      denghi: "",
      doccode: "0000",
      docname: "Unknown",
    },
  });
  vm.runInContext(mainWorldSource, harness.context);

  enablePacs(harness);
  await flush();

  assert.equal(harness.fetchCalls.length, 1);
  assert.equal(harness.elements.trieuchung.value, "");
  assert.equal(harness.elements.mota.value, "");
  assert.equal(harness.elements.ketluan.value, "");
  assert.equal(harness.elements.denghi.value, "");
  assert.equal(harness.elements.doccode.value, "0000");
  assert.equal(harness.elements.docname.value, "Unknown");
});

test("QR 11-part base64 maps correctly and has no denghi", async () => {
  const parts = makeParts(11, {
    5: "QR_DOC_CODE",
    6: "QR_DOC_NAME",
    7: "QR_SYMPTOM_TEXT",
    8: "QR_IGNORE_ME",
    9: "QR_DESC_TEXT",
    10: "QR_CONC_TEXT",
  });
  const responseText = Buffer.from(parts.join("%p%"), "utf8").toString("base64");
  const harness = createHarness({
    responseText,
    fields: {
      trieuchung: "",
      mota: "",
      ketluan: "",
      denghi: "",
      doccode: "0000",
      docname: "Unknown",
    },
  });
  vm.runInContext(mainWorldSource, harness.context);

  enablePacs(harness);
  await flush();

  assert.equal(harness.fetchCalls.length, 1);
  assert.equal(harness.elements.trieuchung.value, "QR_SYMPTOM_TEXT");
  assert.equal(harness.elements.mota.value, "QR_DESC_TEXT");
  assert.equal(harness.elements.ketluan.value, "QR_CONC_TEXT");
  assert.equal(harness.elements.denghi.value, "");
  assert.equal(harness.elements.doccode.value, "QR_DOC_CODE");
  assert.equal(harness.elements.docname.value, "QR_DOC_NAME");
});

test("all fields pre-filled means fetch NOT called", async () => {
  const parts = makeParts(15, { 8: "DESC_TEXT", 13: "SYMPTOM_TEXT" });
  const harness = createHarness({
    responseText: parts.join("%p%"),
    fields: {
      trieuchung: "EXISTING_SYMPTOM",
      mota: "EXISTING_DESC",
      ketluan: "EXISTING_CONC",
      denghi: "EXISTING_ADVICE",
      doccode: "0000",
      docname: "Unknown",
    },
  });
  vm.runInContext(mainWorldSource, harness.context);

  enablePacs(harness);
  await flush();

  assert.equal(harness.fetchCalls.length, 0);
});

test("no cookie means fetch NOT called, no throw, exactly one retry", async () => {
  const harness = createHarness({
    cookie: "",
    responseText: makeParts(15, { 8: "DESC_TEXT" }).join("%p%"),
    fields: { trieuchung: "", mota: "", ketluan: "", denghi: "" },
  });
  vm.runInContext(mainWorldSource, harness.context);

  enablePacs(harness);
  await flush();

  assert.equal(harness.fetchCalls.length, 0);
  const retries = harness.timeouts.filter((t) => t.ms === 800);
  assert.equal(retries.length, 1);

  // Firing the single retry still finds no cookie: no fetch, no second retry.
  retries[0].callback();
  await flush();

  assert.equal(harness.fetchCalls.length, 0);
  assert.equal(harness.timeouts.filter((t) => t.ms === 800).length, 1);
  assert.equal(harness.elements.mota.value, "");
});

test("enable then disable means no fetch (pending retry does not fire)", async () => {
  const harness = createHarness({
    cookie: "",
    responseText: makeParts(15, { 8: "DESC_TEXT" }).join("%p%"),
    fields: { trieuchung: "", mota: "", ketluan: "", denghi: "" },
  });
  vm.runInContext(mainWorldSource, harness.context);

  enablePacs(harness);
  disablePacs(harness);

  const retries = harness.timeouts.filter((t) => t.ms === 800);
  for (const retry of retries) {
    retry.callback();
  }
  await flush();

  assert.equal(harness.fetchCalls.length, 0);
  assert.equal(harness.elements.mota.value, "");
});

function createHarness({ cookie = COOKIE, responseText = "", fields = {} } = {}) {
  const elements = {};
  const textareas = [];
  const makeElement = (id, tagName, value) => {
    const el = {
      id,
      tagName,
      value: value ?? "",
      style: {},
      scrollHeight: 120,
      getAttribute() {
        return null;
      },
      setAttribute() {},
      removeAttribute() {},
      addEventListener() {},
      remove() {},
    };
    elements[id] = el;
    if (tagName === "TEXTAREA") {
      textareas.push(el);
    }
    return el;
  };
  for (const id of ["trieuchung", "mota", "ketluan", "denghi"]) {
    makeElement(id, "TEXTAREA", fields[id] ?? "");
  }
  makeElement("doccode", "INPUT", fields.doccode ?? "");
  makeElement("docname", "INPUT", fields.docname ?? "");

  const documentListeners = {};
  const children = [];
  const document = {
    cookie,
    body: {
      appendChild(el) {
        children.push(el);
        if (el && el.id) {
          elements[el.id] = el;
        }
      },
    },
    documentElement: { appendChild() {} },
    getElementById(id) {
      return elements[id] || null;
    },
    querySelectorAll(selector) {
      return selector === "textarea" ? textareas : [];
    },
    createElement() {
      const el = {
        id: "",
        tagName: "BUTTON",
        type: "",
        textContent: "",
        value: "",
        style: {},
        addEventListener() {},
        remove() {
          if (el.id) {
            delete elements[el.id];
          }
        },
      };
      return el;
    },
    addEventListener(type, listener) {
      if (!documentListeners[type]) {
        documentListeners[type] = [];
      }
      documentListeners[type].push(listener);
    },
  };

  const fetchCalls = [];
  const fakeFetch = (url, opts) => {
    fetchCalls.push({ url, opts });
    return Promise.resolve({
      text: () => Promise.resolve(responseText),
    });
  };

  const intervals = [];
  const timeouts = [];
  let nextId = 1;
  const window = {
    location: { href: REPORT_URL },
    name: "",
    document,
    fetch: fakeFetch,
    open() {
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
      const handle = { id: nextId++, callback, ms, cleared: false };
      intervals.push(handle);
      return handle;
    },
    clearInterval(handle) {
      if (handle && typeof handle === "object") {
        handle.cleared = true;
      }
    },
    setTimeout(callback, ms) {
      const handle = { id: nextId++, callback, ms, cleared: false };
      timeouts.push(handle);
      return handle;
    },
    clearTimeout(handle) {
      if (handle && typeof handle === "object") {
        handle.cleared = true;
      }
    },
  };

  return {
    window,
    document,
    elements,
    textareas,
    intervals,
    timeouts,
    fetchCalls,
    context: vm.createContext({
      URL,
      URLSearchParams,
      Date,
      Math,
      window,
      document,
      fetch: fakeFetch,
      atob,
      TextDecoder,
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
