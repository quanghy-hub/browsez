const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");

const popupCss = fs.readFileSync("src/popup.css", "utf8");
const popupAudioCss = fs.readFileSync("src/popup.audio.css", "utf8");

// ---------- CSS contract ----------

test("popup.css matches the kit shell height and heading token", () => {
  assert.match(popupCss, /\.popup\s*\{[^}]*max-height:\s*580px/s);
  assert.doesNotMatch(popupCss, /max-height:\s*600px/);
  assert.match(popupCss, /(^|\n)h1\s*\{[^}]*font-size:\s*var\(--text-lg\)/s);
  assert.match(popupCss, /\.add-session\s*\{[^}]*font-size:\s*15px/s);
});

test("popup.css uses exact spacing/radius tokens for padding and radius", () => {
  assert.doesNotMatch(popupCss, /padding:\s*12px/);
  assert.doesNotMatch(popupCss, /border-radius:\s*10px/);
  assert.match(popupCss, /\.popup\s*\{[^}]*padding:\s*var\(--space-5\)/s);
  assert.match(popupCss, /\.panel\s*\{[^}]*border-radius:\s*var\(--radius-md\)/s);
});

test("tap sizes: buttons, gear, checkbox and segments are at least 36px", () => {
  assert.match(popupCss, /(^|\n)button\s*\{[^}]*min-height:\s*36px/s);
  assert.match(
    popupCss,
    /\.icon-btn\s*\{[^}]*min-height:\s*36px[^}]*min-width:\s*36px/s,
  );
  assert.match(
    popupCss,
    /\.feature-toggle input\[type="checkbox"\]\s*\{[^}]*(?:height|width):\s*20px/s,
  );
  assert.match(
    popupCss,
    /\.segment-option\s*\{[^}]*min-height:\s*36px/s,
  );
});

test("dead session-only CSS blocks are gone, .add-session stays", () => {
  for (const dead of [
    ".session {",
    ".active-session",
    ".session-top",
    ".session-name {",
    ".active-badge",
    ".session-actions",
    ".settings-session",
    ".settings-session-actions",
    ".site-sessions-editor",
    ".arrow-indicator",
    ".session-name-editor",
    "@keyframes slideDown",
  ]) {
    assert.ok(!popupCss.includes(dead), `${dead} should be deleted`);
  }
  assert.match(popupCss, /\.add-session\s*\{/);
  // Classes the shell/render actually use must survive.
  for (const used of [".sessions", ".site-card", ".feature-toggle", ".host"]) {
    assert.ok(popupCss.includes(used), `${used} should be kept`);
  }
});

test("audio overrides give 36px buttons and a 20px slider thumb", () => {
  assert.match(popupAudioCss, /\.audio-icon-button\s*\{[^}]*min-width:\s*36px[^}]*min-height:\s*36px/s);
  assert.match(popupAudioCss, /::-webkit-slider-thumb\s*\{[^}]*width:\s*20px[^}]*height:\s*20px/s);
  assert.match(popupAudioCss, /::-moz-range-thumb\s*\{[^}]*width:\s*20px[^}]*height:\s*20px/s);
});

// ---------- Minimal fake DOM for render/status/audio ----------

class FakeEl {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.attributes = {};
    this.className = "";
    this.style = {};
    this.dataset = {};
    this.id = "";
    this._text = "";
    this.checked = false;
    this.disabled = false;
    this.hidden = false;
    this.value = "";
    this.focusCalls = 0;
    this.selectionCalls = [];
    this.classList = {
      classes: new Set(),
      toggle: (c, v) => {
        if (v) this.classList.classes.add(c);
        else this.classList.classes.delete(c);
      },
      contains: (c) => this.classList.classes.has(c),
    };
  }
  setAttribute(k, v) {
    this.attributes[k] = String(v);
    if (k === "id") this.id = String(v);
    if (k.startsWith("data-")) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      this.dataset[camel] = String(v);
    }
  }
  getAttribute(k) {
    return k in this.attributes ? this.attributes[k] : null;
  }
  appendChild(n) {
    this.children.push(n);
    return n;
  }
  append(...nodes) {
    nodes.forEach((n) => n && this.appendChild(n));
  }
  addEventListener() {}
  focus() {
    this.focusCalls += 1;
    this.ownerDocument.activeElement = this;
  }
  setSelectionRange(start, end) {
    this.selectionCalls.push([start, end]);
    this.selectionStart = start;
    this.selectionEnd = end;
  }
  set textContent(v) {
    this._text = String(v);
    if (v === "") this.children = [];
  }
  get textContent() {
    return this._text + this.children.map((c) => c.textContent || "").join("");
  }
}

function findByFocusKey(el, key) {
  if (!el || typeof el !== "object") return null;
  if (el.getAttribute && el.getAttribute("data-focus-key") === key) return el;
  for (const child of el.children || []) {
    const hit = findByFocusKey(child, key);
    if (hit) return hit;
  }
  return null;
}
function findById(el, id) {
  if (!el || typeof el !== "object") return null;
  if (el.id === id) return el;
  for (const child of el.children || []) {
    const hit = findById(child, id);
    if (hit) return hit;
  }
  return null;
}

function makeDocument(roots) {
  const doc = {
    activeElement: null,
    body: null,
    createElement: (tag) => {
      const el = new FakeEl(tag);
      el.ownerDocument = doc;
      return el;
    },
    createTextNode: (t) => ({ textContent: String(t), children: [] }),
    querySelector(sel) {
      const keyMatch = sel.match(/^\[data-focus-key="([^"]*)"\]$/);
      if (keyMatch) {
        for (const root of roots) {
          const hit = findByFocusKey(root, keyMatch[1]);
          if (hit) return hit;
        }
        return null;
      }
      if (sel.startsWith("#")) {
        for (const root of roots) {
          const hit = findById(root, sel.slice(1));
          if (hit) return hit;
        }
        return null;
      }
      if (sel === ".popup") return doc.popupEl || null;
      return null;
    },
    querySelectorAll(sel) {
      if (sel === ".popup") return doc.popupEl ? [doc.popupEl] : [];
      return doc.controls || [];
    },
  };
  doc.body = doc.createElement("body");
  return doc;
}

function hFactory(doc) {
  return function h(tag, props = {}, ...children) {
    const el = doc.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (key.startsWith("on") && typeof value === "function") {
        el.addEventListener(key.slice(2).toLowerCase(), value);
      } else if (key === "className") el.className = value;
      else if (key === "style" && typeof value === "object") Object.assign(el.style, value);
      else if (key === "textContent") el.textContent = value;
      else if (key === "hidden" || key === "disabled" || key === "checked") el[key] = value;
      else el.setAttribute(key, value);
    }
    for (const child of children) {
      if (typeof child === "string" || typeof child === "number") el.appendChild(doc.createTextNode(String(child)));
      else if (child && typeof child === "object") el.appendChild(child);
      else if (Array.isArray(child)) child.forEach((c) => c && el.appendChild(c));
    }
    return el;
  };
}

function makeRenderContext() {
  const doc = makeDocument([]);
  const mk = (name) => {
    const el = doc.createElement("div");
    el.id = name;
    return el;
  };
  const ctx = {
    document: doc,
    console,
    Node: FakeEl,
    h: hFactory(doc),
    mainView: mk("mainView"),
    settingsView: mk("settingsView"),
    toggleSettings: mk("toggleSettings"),
    sitePanel: mk("sitePanel"),
    addPanel: mk("addPanel"),
    unsupportedPanel: mk("unsupportedPanel"),
    siteHost: mk("siteHost"),
    activeSessionLabel: mk("activeSessionLabel"),
    sessionsEl: mk("sessions"),
    activeUrl: mk("activeUrl"),
    sitesEl: mk("sites"),
    emptyEl: mk("empty"),
    settingsOpen: true,
    activeInfo: {
      normalized: { host: "a.example" },
      site: { id: "s1", host: "a.example", pacsViewerTabsEnabled: false },
    },
    state: {
      sites: [
        { id: "s1", host: "a.example", pacsViewerTabsEnabled: false },
        { id: "s2", host: "b.example", pacsViewerTabsEnabled: true },
      ],
    },
    removeSite: () => {},
    setPacsViewerTabsEnabled: () => {},
  };
  // querySelector must search the live roots.
  doc.roots = [ctx.sessionsEl, ctx.sitesEl];
  const origQuery = doc.querySelector.bind(doc);
  doc.querySelector = (sel) => {
    // Search current children (roots contents change each render).
    const keyMatch = sel.match(/^\[data-focus-key="([^"]*)"\]$/);
    if (keyMatch) {
      for (const root of doc.roots) {
        const hit = findByFocusKey(root, keyMatch[1]);
        if (hit) return hit;
      }
      return null;
    }
    if (sel.startsWith("#")) {
      for (const root of doc.roots) {
        const hit = findById(root, sel.slice(1));
        if (hit) return hit;
      }
      return null;
    }
    return origQuery(sel);
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync("src/popup.render.js", "utf8"), ctx);
  return { ctx, doc };
}

test("remove buttons and toggles carry per-site accessible names", () => {
  const { ctx } = makeRenderContext();
  ctx.render();

  const card1 = ctx.sitesEl.children[0];
  const card2 = ctx.sitesEl.children[1];
  const findByClass = (el, cls) => {
    if (el.className === cls) return el;
    for (const c of el.children || []) {
      const hit = findByClass(c, cls);
      if (hit) return hit;
    }
    return null;
  };
  const remove1 = findByClass(card1, "danger");
  const remove2 = findByClass(card2, "danger");
  assert.match(remove1.getAttribute("aria-label") || "", /a\.example/);
  assert.match(remove2.getAttribute("aria-label") || "", /b\.example/);
  assert.notEqual(remove1.getAttribute("aria-label"), remove2.getAttribute("aria-label"));

  const toggle1 = findByClass(card1, "feature-toggle").children[0];
  const toggle2 = findByClass(card2, "feature-toggle").children[0];
  assert.match(toggle1.getAttribute("aria-label") || "", /a\.example/);
  assert.match(toggle2.getAttribute("aria-label") || "", /b\.example/);
});

test("render() preserves focus and selection across rebuilds", () => {
  const { ctx, doc } = makeRenderContext();
  ctx.render();

  const settingsToggle = findByFocusKey(ctx.sitesEl, "pacs-viewer-settings:s2");
  assert.ok(settingsToggle, "settings toggle for second site exists");
  settingsToggle.selectionStart = 2;
  settingsToggle.selectionEnd = 3;
  doc.activeElement = settingsToggle;

  ctx.render();

  const restored = findByFocusKey(ctx.sitesEl, "pacs-viewer-settings:s2");
  assert.ok(restored, "toggle rebuilt");
  assert.equal(doc.activeElement, restored, "focus restored to rebuilt toggle");
  assert.deepEqual(restored.selectionCalls, [[2, 3]], "selection restored");
});

test("render() does not throw when nothing is focused", () => {
  const { ctx, doc } = makeRenderContext();
  doc.activeElement = doc.body;
  assert.doesNotThrow(() => ctx.render());
});

// ---------- popup.status.js aria-busy ----------

test("setBusy toggles aria-busy on the popup container", () => {
  const popupEl = new FakeEl("main");
  const button = new FakeEl("button");
  const doc = makeDocument([]);
  doc.popupEl = popupEl;
  doc.controls = [button];
  const ctx = { document: doc, console, statusEl: new FakeEl("div"), syncStatus: new FakeEl("div"), syncVerifyStatus: new FakeEl("div"), SYNC_KEYS: { status: "s", statusType: "st", verifyStatus: "vs", verifyStatusType: "vst" }, chrome: { storage: { local: { set: () => {} } } } };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync("src/popup.status.js", "utf8"), ctx);

  ctx.setBusy(true);
  assert.equal(popupEl.getAttribute("aria-busy"), "true");
  assert.equal(button.disabled, true);

  ctx.setBusy(false);
  assert.equal(popupEl.getAttribute("aria-busy"), "false");
  assert.equal(button.disabled, false);
});

// ---------- popup.audio.js busy contract ----------

function makeAudioContext() {
  const byId = {};
  const doc = {
    getElementById: (id) => {
      if (!byId[id]) {
        const el = new FakeEl("div");
        el.id = id;
        el.style = { setProperty: () => {} };
        byId[id] = el;
      }
      return byId[id];
    },
  };
  const ctx = { document: doc, console, send: async () => {} };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync("src/popup.audio.js", "utf8"), ctx);
  return { ctx, byId };
}

test("audio error keeps controls disabled until a supported state is known", () => {
  const { ctx, byId } = makeAudioContext();
  const allControls = ["tabVolume", "domainVolume", "resetTabVolume", "resetDomainVolume", "muteTabVolume", "muteDomainVolume"];

  // Initial load failed: no supported state known yet -> stay disabled.
  vm.runInContext("audioVolumeState = null;", ctx);
  ctx.renderAudioVolumeError("boom");
  for (const id of allControls) assert.equal(byId[id].disabled, true, `${id} stays disabled`);
  assert.equal(byId.audioVolumeStatus.textContent, "boom");

  // Last known state was supported -> a transient error re-enables controls.
  vm.runInContext("audioVolumeState = { supported: true };", ctx);
  ctx.renderAudioVolumeError("boom");
  for (const id of allControls) assert.equal(byId[id].disabled, false, `${id} re-enabled`);
});

test("audio error on an unsupported page keeps controls disabled", () => {
  const { ctx, byId } = makeAudioContext();
  vm.runInContext("audioVolumeState = { supported: false };", ctx);
  ctx.renderAudioVolumeError("boom");
  assert.equal(byId.tabVolume.disabled, true);
  assert.equal(byId.resetTabVolume.disabled, true);
  assert.equal(byId.muteDomainVolume.disabled, true);
});
