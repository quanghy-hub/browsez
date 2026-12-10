const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");

const popupCss = fs.readFileSync("src/popup.css", "utf8");
const popupAudioCss = fs.readFileSync("src/popup.audio.css", "utf8");
const popupHtml = fs.readFileSync("src/popup.html", "utf8");
const popupJs = fs.readFileSync("src/popup.js", "utf8");

// --- Minimal fake DOM for the render/status modules -----------------------

class FakeEl {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.attrs = {};
    this._classes = new Set();
    this._handlers = {};
    this.textContent = "";
    this.style = {};
    this.dataset = {};
    const self = this;
    this.classList = {
      toggle(c, force) {
        if (force !== undefined) {
          if (force) self._classes.add(c);
          else self._classes.delete(c);
          return force;
        }
        if (self._classes.has(c)) {
          self._classes.delete(c);
          return false;
        }
        self._classes.add(c);
        return true;
      },
      contains: (c) => self._classes.has(c),
    };
  }
  setAttribute(k, v) {
    this.attrs[k] = String(v);
  }
  getAttribute(k) {
    return this.attrs[k];
  }
  append(...kids) {
    this.children.push(...kids);
  }
  appendChild(k) {
    this.children.push(k);
  }
  addEventListener(t, f) {
    (this._handlers[t] ??= []).push(f);
  }
  findAll(pred, out = []) {
    for (const c of this.children) {
      if (c instanceof FakeEl) {
        if (pred(c)) out.push(c);
        c.findAll(pred, out);
      }
    }
    return out;
  }
}

function fakeH(tag, props = {}, ...children) {
  const el = new FakeEl(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith("on") && typeof v === "function") {
      el.addEventListener(k.slice(2).toLowerCase(), v);
    } else if (k === "className") {
      for (const c of String(v).split(/\s+/).filter(Boolean)) el._classes.add(c);
    } else if (k === "style" && typeof v === "object") {
      Object.assign(el.style, v);
    } else if (k === "hidden" || k === "disabled" || k === "checked") {
      el[k] = v;
    } else {
      el.setAttribute(k, v);
    }
  }
  for (const child of children.flat()) {
    if (child !== null && child !== undefined && child !== false) {
      el.children.push(child);
    }
  }
  return el;
}

function popupContext() {
  const popupEl = new FakeEl("main");
  const context = vm.createContext({
    console,
    h: fakeH,
    document: {
      querySelector: (sel) => (sel === ".popup" ? popupEl : null),
      querySelectorAll: () => [],
      createElement: (t) => new FakeEl(t),
    },
    // Stubs for globals popup.render.js / popup.status.js reach at call time.
    sessionHasData: () => true,
    formatSessionCounts: () => "1 cookie",
    formatDate: () => "today",
    runSessionAction: () => {},
    startRenamingSession: () => {},
    removeSession: () => {},
    removeSite: () => {},
    addSession: () => {},
    renameSession: () => {},
    setPacsViewerTabsEnabled: () => {},
    createPacsViewerToggle: () => fakeH("label", { className: "feature-toggle" }),
    renamingSlot: -1,
    activeInfo: {
      site: { id: "s1", host: "example.com", activeSlot: 0, sessions: [] },
    },
    chrome: { storage: { local: { set: () => {} } } },
    SYNC_KEYS: {},
  });
  vm.runInContext(fs.readFileSync("src/popup.render.js", "utf8"), context);
  vm.runInContext(fs.readFileSync("src/popup.status.js", "utf8"), context);
  return { context, popupEl };
}

const session = {
  name: "Work Vault",
  updatedAt: 0,
  counts: {},
  slots: {},
};

// --- popup.css: breakpoint + tokens ----------------------------------------

test("popup.css uses the 340px breakpoint, not the always-matching 450px", () => {
  assert.match(popupCss, /@media \(max-width: 340px\)/);
  assert.doesNotMatch(popupCss, /max-width: 450px/);
});

test("popup.css tokenizes h1 and spacing/radius where exact tokens exist", () => {
  assert.match(popupCss, /h1\s*\{[^}]*font-size:\s*var\(--text-lg\)/s);
  assert.match(popupCss, /\.panel\s*\{[^}]*border-radius:\s*var\(--radius-md\)/s);
  assert.match(popupCss, /\.panel\s*\{[^}]*padding:\s*var\(--space-5\)/s);
  assert.match(popupCss, /h2\s*\{[^}]*font-size:\s*var\(--text-lg\)/s);
});

// --- Android tap floor (override file only) --------------------------------

test("Android override gives controls a 44px tap floor", () => {
  assert.match(
    popupAudioCss,
    /html\.is-android[^{]*\{[^}]*min-height:\s*44px/s,
  );
  assert.match(popupAudioCss, /html\.is-android [^{]*select[^{]*\{[^}]*min-height:\s*44px/s);
  assert.match(
    popupAudioCss,
    /html\.is-android \.audio-icon-button\s*\{[^}]*min-height:\s*44px/s,
  );
  assert.match(
    popupAudioCss,
    /\.segment-option[^{]*\{[^}]*min-height:\s*40px/s,
  );
});

test("Android rename confirm/cancel are at least 36px in both dimensions", () => {
  assert.match(
    popupAudioCss,
    /\.session-name-editor button[^{]*\{[^}]*min-width:\s*36px[^}]*min-height:\s*36px/s,
  );
});

test("Android popup has a definite full height so the sheet does not shrink", () => {
  assert.match(
    popupCss,
    /html\.is-android \.popup\s*\{[^}]*height:\s*100vh;[^}]*height:\s*var\(--popup-h,\s*100dvh\)/s,
  );
  assert.match(
    popupCss,
    /html\.is-android \.popup\s*\{[^}]*min-height:\s*600px/s,
  );
});

// --- popup.render.js behaviour ---------------------------------------------

test("site header is a real button with aria-expanded that tracks state", () => {
  const { context } = popupContext();
  const site = {
    id: "s1",
    host: "example.com",
    activeSlot: 0,
    sessions: [session],
  };
  const card = vm.runInContext("createSiteCard", context)(site);
  const header = card.findAll((el) => el._classes && el._classes.has("site-header"))[0];
  assert.ok(header, "site header button exists");
  assert.equal(header.tagName, "BUTTON");
  assert.equal(header.getAttribute("type"), "button");
  assert.ok(header._classes.has("site-header"));
  assert.equal(header.getAttribute("aria-expanded"), "false");

  const editor = card.children[1];
  assert.ok(editor._classes.has("hidden"));
  header._handlers.click[0]({ currentTarget: header });
  assert.ok(!editor._classes.has("hidden"));
  assert.equal(header.getAttribute("aria-expanded"), "true");
});

test("per-session Switch/Open/Private buttons carry the session name", () => {
  const { context } = popupContext();
  context.activeInfo.site.sessions = [session];
  const row = vm.runInContext("createSessionRow", context)(session, 0);
  const labels = row
    .findAll((el) => el.tagName === "BUTTON")
    .map((el) => el.getAttribute("aria-label"))
    .filter(Boolean);
  for (const verb of ["Switch", "Open", "Private"]) {
    assert.ok(
      labels.some(
        (l) =>
          l.toLowerCase().includes(verb.toLowerCase()) &&
          l.includes("Work Vault"),
      ),
      `expected a "${verb} … Work Vault" aria-label, got ${JSON.stringify(labels)}`,
    );
  }
});

// --- popup.status.js / popup.js behaviour ----------------------------------

test("setBusy toggles aria-busy on the popup container", () => {
  const { context, popupEl } = popupContext();
  vm.runInContext("setBusy(true)", context);
  assert.equal(popupEl.getAttribute("aria-busy"), "true");
  vm.runInContext("setBusy(false)", context);
  assert.equal(popupEl.getAttribute("aria-busy"), "false");
});

test("initial status shows a loading message instead of blank", () => {
  const initBody = popupJs.match(/async function init\(\) \{([\s\S]*?)\n\}/);
  assert.ok(initBody, "init() found");
  assert.match(initBody[1], /setStatus\("[^"]*[Ll]oading/);
});

// --- sync-popup.html shell (built popup.html) ------------------------------

test("Profile is a fieldset with a legend", () => {
  assert.match(
    popupHtml,
    /<fieldset[^>]*>[\s\S]*?<legend[^>]*>\s*Profile\s*<\/legend>[\s\S]*?name="syncProfile"/,
  );
});

test("gear svg is hidden from assistive tech and not focusable", () => {
  const gear = popupHtml.match(/<svg[^>]*viewBox="0 0 20 20"[^>]*>/);
  assert.ok(gear, "gear svg found");
  assert.match(gear[0], /aria-hidden="true"/);
  assert.match(gear[0], /focusable="false"/);
});

test("syncPassphraseStatus is a polite live region", () => {
  const tag = popupHtml.match(/<div[^>]*id="syncPassphraseStatus"[^>]*>/);
  assert.ok(tag);
  assert.match(tag[0], /aria-live="polite"/);
});

test("siteInput keeps its aria-label and gains a visually-hidden label", () => {
  assert.match(popupHtml, /id="siteInput"[^>]*aria-label="Site URL or host"/);
  assert.match(
    popupHtml,
    /<label[^>]*for="siteInput"[^>]*data-visually-hidden[^>]*>/,
  );
});
