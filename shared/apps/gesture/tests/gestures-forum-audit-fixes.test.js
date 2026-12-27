// Regression tests for Track E audit fixes:
// shared/runtime.js, shared/viewport-core.js, shared/extension-ui-guard.js,
// content/bootstrap.js, content/forum/*, content/gestures/*,
// content/unblock-copy/index.js, and content/google-search/index.js.
// Runnable standalone: `node shared/apps/gesture/tests/gestures-forum-audit-fixes.test.js`
// and via harness runner: `module.exports = async ({ runTest, assert }) => { ... }`.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createPage, FakeElement: UnblockFakeElement } = require('./unblock-google-helpers.js');

const ROOT = path.resolve(__dirname, '..');
const PAGE_URL = 'https://victim.test/page';

const readSource = (relativePath) => fs.readFileSync(path.join(ROOT, relativePath), 'utf8');

const loadInto = (sandbox, relativePath) => {
    vm.runInContext(readSource(relativePath), sandbox, { filename: relativePath });
};

const createFakeClock = (startNow = 10_000) => {
    let now = startNow;
    let nextId = 1;
    const timers = new Map();
    const callbacks = [];

    const setTimeout = (fn, delay = 0) => {
        const id = nextId++;
        const numericDelay = Number.isFinite(Number(delay)) ? Math.max(0, Number(delay)) : 0;
        const entry = { id, due: now + numericDelay, fn, cleared: false };
        timers.set(id, entry);
        callbacks.push(entry);
        return id;
    };

    const clearTimeout = (id) => {
        const entry = timers.get(id);
        if (entry) {
            entry.cleared = true;
            timers.delete(id);
        }
    };

    const advance = (ms) => {
        const target = now + ms;
        while (true) {
            const next = [...timers.values()]
                .filter((entry) => entry.due <= target)
                .sort((a, b) => a.due - b.due || a.id - b.id)[0];
            if (!next) break;
            timers.delete(next.id);
            now = next.due;
            next.fn();
        }
        now = target;
    };

    const flushAll = () => {
        let guard = 0;
        while (timers.size && guard < 1000) {
            guard += 1;
            const next = [...timers.values()].sort((a, b) => a.due - b.due || a.id - b.id)[0];
            timers.delete(next.id);
            now = Math.max(now, next.due);
            next.fn();
        }
    };

    const FakeDate = function Date(...args) {
        return new globalThis.Date(...args);
    };
    FakeDate.now = () => now;
    FakeDate.parse = globalThis.Date.parse;
    FakeDate.UTC = globalThis.Date.UTC;

    return {
        now: () => now,
        Date: FakeDate,
        setTimeout,
        clearTimeout,
        advance,
        flushAll,
        pendingCount: () => timers.size,
        callbacks
    };
};

const flushMicrotasks = async (turns = 6) => {
    for (let i = 0; i < turns; i += 1) {
        await Promise.resolve();
    }
};

// --- Minimal DOM for shared / bootstrap / gestures ---

class FakeClassList {
    constructor() {
        this.set = new Set();
    }
    add(...names) {
        names.forEach((name) => this.set.add(name));
    }
    remove(...names) {
        names.forEach((name) => this.set.delete(name));
    }
    contains(name) {
        return this.set.has(name);
    }
    toggle(name, force) {
        const next = force === undefined ? !this.set.has(name) : !!force;
        if (next) this.set.add(name);
        else this.set.delete(name);
        return next;
    }
}

class FakeStyle {
    constructor() {
        this.props = new Map();
    }
    setProperty(name, value) {
        this.props.set(name, String(value));
    }
    getPropertyValue(name) {
        return this.props.get(name) || '';
    }
    removeProperty(name) {
        this.props.delete(name);
    }
}

const matchesAttrExpr = (el, attrName, op, expected, flags) => {
    const raw = el.getAttribute?.(attrName);
    if (raw === null || raw === undefined) return false;
    if (!op) return true;
    const ci = String(flags || '').toLowerCase().includes('i');
    const actualVal = ci ? String(raw).toLowerCase() : String(raw);
    const expectedVal = ci ? String(expected).toLowerCase() : String(expected);
    if (op === '=') return actualVal === expectedVal;
    if (op === '~=') return actualVal.split(/\s+/).filter(Boolean).includes(expectedVal);
    return false;
};

const matchesSimpleSelector = (el, rawSelector) => {
    const sel = String(rawSelector || '').trim();
    if (!sel) return false;
    if (sel.startsWith('#')) return el.id === sel.slice(1);
    if (sel.startsWith('.')) return el.classList?.contains?.(sel.slice(1)) || false;
    const attrOnly = /^\[([\w-]+)(?:(=|~=)"([^"]*)")?(?:\s+(i))?\]$/i.exec(sel);
    if (attrOnly) return matchesAttrExpr(el, attrOnly[1], attrOnly[2], attrOnly[3], attrOnly[4]);
    const tagAndAttr = /^([a-z][a-z0-9]*)\[([\w-]+)(?:(=|~=)"([^"]*)")?(?:\s+(i))?\]$/i.exec(sel);
    if (tagAndAttr) {
        return (
            String(el.tagName || '').toUpperCase() === tagAndAttr[1].toUpperCase() &&
            matchesAttrExpr(el, tagAndAttr[2], tagAndAttr[3], tagAndAttr[4], tagAndAttr[5])
        );
    }
    return String(el.tagName || '').toUpperCase() === sel.toUpperCase();
};

const matchesCompoundSelector = (el, selectorList) =>
    String(selectorList || '')
        .split(',')
        .some((part) => matchesSimpleSelector(el, part));

class FakeElement {
    constructor(tagName, props = {}) {
        this.tagName = String(tagName).toUpperCase();
        this.nodeType = 1;
        this.attrs = new Map();
        this.children = [];
        this.childNodes = [];
        this.parent = null;
        this.parentNode = null;
        this.id = '';
        this.innerText = '';
        this.textContent = '';
        this.visible = true;
        this.scrollTop = 0;
        this.scrollHeight = 0;
        this.clientHeight = 0;
        this.overflowY = 'visible';
        this.dataset = {};
        this.classList = new FakeClassList();
        this.style = new FakeStyle();
        this.listeners = [];
        this.removed = false;
        this.offsetWidth = 0;
        this.offsetHeight = 0;
        Object.assign(this, props);
        if (props.attrs) {
            for (const [k, v] of Object.entries(props.attrs)) this.setAttribute(k, v);
        }
    }
    get parentElement() {
        return this.parentNode || this.parent;
    }
    set className(value) {
        this.classList.set = new Set(String(value || '').split(/\s+/).filter(Boolean));
    }
    get className() {
        return [...this.classList.set].join(' ');
    }
    getAttribute(name) {
        return this.attrs.has(name) ? this.attrs.get(name) : null;
    }
    hasAttribute(name) {
        return this.attrs.has(name);
    }
    setAttribute(name, value) {
        const str = String(value);
        this.attrs.set(name, str);
        if (name === 'id') this.id = str;
        if (name === 'class') this.className = str;
    }
    removeAttribute(name) {
        this.attrs.delete(name);
        if (name === 'id') this.id = '';
    }
    getClientRects() {
        return this.visible ? [{}] : [];
    }
    getBoundingClientRect() {
        return this._rect || { left: 0, top: 0, right: this.offsetWidth || 0, bottom: this.offsetHeight || 0, width: this.offsetWidth || 0, height: this.offsetHeight || 0 };
    }
    appendChild(child) {
        if (child.parentNode && typeof child.parentNode.removeChild === 'function') {
            child.parentNode.removeChild(child);
        }
        child.parent = this;
        child.parentNode = this;
        this.children.push(child);
        this.childNodes.push(child);
        if (child.id && this._registerId) this._registerId(child);
        return child;
    }
    append(...children) {
        children.forEach((child) => this.appendChild(child));
    }
    insertBefore(child, reference) {
        if (child.parentNode && typeof child.parentNode.removeChild === 'function') {
            child.parentNode.removeChild(child);
        }
        const idx = reference ? this.children.indexOf(reference) : -1;
        if (idx < 0) this.children.push(child);
        else this.children.splice(idx, 0, child);
        child.parent = this;
        child.parentNode = this;
        return child;
    }
    removeChild(child) {
        this.children = this.children.filter((c) => c !== child);
        this.childNodes = this.childNodes.filter((c) => c !== child);
        child.parent = null;
        child.parentNode = null;
        return child;
    }
    remove() {
        this.removed = true;
        if (this.parentNode) this.parentNode.removeChild(this);
    }
    contains(node) {
        for (let cur = node; cur; cur = cur.parentNode || cur.parent) {
            if (cur === this) return true;
        }
        return false;
    }
    matches(selector) {
        return matchesCompoundSelector(this, selector);
    }
    closest(selector) {
        for (const part of String(selector || '').split(',')) {
            let node = this;
            while (node) {
                if (matchesSimpleSelector(node, part)) return node;
                node = node.parentNode || node.parent;
            }
        }
        return null;
    }
    querySelectorAll(selector) {
        const found = [];
        const visit = (node) => {
            for (const child of node.children || []) {
                if (matchesCompoundSelector(child, selector)) found.push(child);
                visit(child);
            }
        };
        visit(this);
        return found;
    }
    querySelector(selector) {
        return this.querySelectorAll(selector)[0] || null;
    }
    addEventListener(type, handler, options) {
        this.listeners.push({ type, handler, options });
    }
    removeEventListener(type, handler) {
        this.listeners = this.listeners.filter((entry) => !(entry.type === type && entry.handler === handler));
    }
    emit(type, event) {
        for (const entry of [...this.listeners]) {
            if (entry.type === type) entry.handler(event);
        }
    }
    focus() {
        this.focused = true;
    }
}

class FakeSVGAElement extends FakeElement {}

const makeEvent = (fields = {}) => ({
    cancelable: true,
    defaultPrevented: false,
    prevented: 0,
    isTrusted: true,
    preventDefault() {
        this.defaultPrevented = true;
        this.prevented += 1;
    },
    stopPropagation() {},
    stopImmediatePropagation() {
        this.immediateStopped = true;
    },
    ...fields
});

const anchor = (rawHref, attrs = {}, props = {}) => {
    const node = new FakeElement('a', { href: new URL(rawHref, PAGE_URL).href, ...props });
    node.setAttribute('href', rawHref);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    return node;
};

const createBaseEnv = ({ clock = createFakeClock(), href = PAGE_URL, innerWidth = 400, innerHeight = 800 } = {}) => {
    const listeners = {};
    const frames = [];
    let frameTime = 0;
    let reducedMotion = false;
    const byId = new Map();
    const registerId = (el) => {
        if (el.id) byId.set(el.id, el);
    };
    const html = new FakeElement('html');
    const head = new FakeElement('head');
    const body = new FakeElement('body');
    html._registerId = registerId;
    head._registerId = registerId;
    body._registerId = registerId;
    html.appendChild(head);
    html.appendChild(body);
    const url = new URL(href);
    const selection = { isCollapsed: true };
    const document = {
        readyState: 'complete',
        documentElement: html,
        scrollingElement: html,
        head,
        body,
        anchors: [],
        linksList: [],
        overlays: [],
        contentType: 'text/html',
        listeners: {},
        getSelection: () => selection,
        createElement: (tagName) => new FakeElement(tagName),
        getElementById: (id) => {
            const el = byId.get(id);
            return el && !el.removed ? el : null;
        },
        querySelector: (selector) => {
            const all = [...document.anchors, ...document.linksList, ...document.overlays];
            for (const el of all) {
                if (matchesCompoundSelector(el, selector)) return el;
            }
            return html.querySelector(selector);
        },
        querySelectorAll: (selector) => {
            if (selector === 'a[href]') return document.anchors;
            if (selector === 'a[rel], link[rel]') return [...document.anchors, ...document.linksList].filter((el) => el.getAttribute('rel') !== null);
            return document.overlays.filter((el) => matchesCompoundSelector(el, selector));
        },
        addEventListener(type, handler, options) {
            (document.listeners[type] = document.listeners[type] || []).push({ handler, options });
        },
        removeEventListener(type, handler) {
            document.listeners[type] = (document.listeners[type] || []).filter((e) => e.handler !== handler);
        },
        dispatchEvent(event) {
            for (const e of [...(document.listeners[event.type] || [])]) e.handler(event);
            return true;
        }
    };
    const sandbox = {
        console: { log() {}, warn() {}, error() {} },
        Date: clock.Date,
        setTimeout: clock.setTimeout,
        clearTimeout: clock.clearTimeout,
        URL,
        Node: FakeElement,
        Element: FakeElement,
        SVGAElement: FakeSVGAElement,
        CustomEvent: class {
            constructor(type, init = {}) {
                this.type = type;
                this.detail = init.detail;
            }
        },
        document,
        location: { href, protocol: url.protocol, hostname: url.hostname, host: url.host, pathname: url.pathname },
        innerWidth,
        innerHeight,
        getSelection: () => selection,
        getComputedStyle: (el) => ({ overflowY: el.overflowY || 'visible', userSelect: 'auto' }),
        matchMedia: (query) => {
            const minWidth = /\(min-width:\s*(\d+)px\)/.exec(String(query || ''));
            const matches = minWidth ? sandbox.innerWidth >= Number(minWidth[1]) : reducedMotion;
            return { matches, media: query, addEventListener() {}, removeEventListener() {} };
        },
        requestAnimationFrame: (cb) => frames.push(cb),
        cancelAnimationFrame: (id) => {
            if (id) frames[id - 1] = null;
        },
        addEventListener(type, handler, options) {
            (listeners[type] = listeners[type] || []).push({ handler, options });
        },
        removeEventListener(type, handler) {
            listeners[type] = (listeners[type] || []).filter((e) => e.handler !== handler);
        },
        GestureExtension: { shared: {}, features: {} }
    };
    sandbox.globalThis = sandbox;
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    const emit = (type, event) => {
        for (const entry of [...(listeners[type] || [])]) entry.handler(event);
    };
    const stepFrame = () => {
        const index = frames.findIndex((cb) => !!cb);
        if (index < 0) return false;
        const cb = frames[index];
        frames[index] = null;
        frameTime += 16;
        cb(frameTime);
        return true;
    };
    const flushFrames = () => {
        for (let i = 0; i < 1000; i += 1) {
            if (!stepFrame()) return;
        }
    };
    const setReducedMotion = (val) => {
        reducedMotion = val;
    };
    return { sandbox, clock, document, html, head, body, listeners, selection, emit, flushFrames, setReducedMotion, load: (p) => loadInto(sandbox, p) };
};

// --- Desktop helper ---
const createDesktopEnv = (mutateConfig) => {
    const clock = createFakeClock(10_000);
    const env = createBaseEnv({ clock, innerWidth: 1200, innerHeight: 800 });
    const cfg = {
        enabled: true,
        pager: { enabled: true, hops: 3 },
        lpress: { enabled: true, ms: 50, mode: 'fg' },
        rclick: { enabled: true, mode: 'bg' },
        closeTab: { enabled: true, ms: 150 }
    };
    if (mutateConfig) mutateConfig(cfg);
    env.sandbox.GestureExtension.shared = {
        touchCore: { getDistance: (a, b) => Math.hypot(a.x - b.x, a.y - b.y), isExtensionUiTarget: () => false },
        config: { isGestureHostExcluded: () => false, getForumConfig: () => ({ enabled: true }) }
    };
    for (const file of [
        'content/gestures/state-managers.js',
        'content/gestures/gesture-utils.js',
        'content/gestures/desktop-pager.js',
        'content/gestures/desktop.js'
    ]) {
        env.load(file);
    }
    const { gestures } = env.sandbox.GestureExtension;
    const goPageCalls = [];
    gestures.desktopPager.goPage = (...args) => goPageCalls.push(args);
    const opened = [];
    const closed = [];
    const controller = gestures.createDesktopController({
        getConfig: () => ({ gestures: { desktop: cfg } }),
        tabActions: {
            openTab: async (url, mode) => {
                opened.push({ url, mode });
                return { ok: true };
            },
            closeCurrentTab: async () => {
                closed.push(1);
                return { ok: true };
            }
        }
    });
    return { ...env, cfg, controller, goPageCalls, opened, closed, gestures };
};

// --- Mobile helper ---
const createMobileEnv = (overrides = {}, touchCoreOverride = null) => {
    const clock = createFakeClock(10_000);
    const env = createBaseEnv({ clock, innerWidth: 400, innerHeight: 800 });
    const config = {
        gestures: {
            mobile: {
                enabled: true,
                lpress: { enabled: true, ms: 50, mode: 'fg' },
                closeTab: { enabled: false, ms: 150 },
                edge: { enabled: true, width: 40, side: 'left', speed: 3 },
                ...overrides
            }
        }
    };
    const defaultTouchCore = { getDistance: (a, b) => Math.hypot(a.x - b.x, a.y - b.y), isExtensionUiTarget: () => false };
    env.sandbox.GestureExtension.shared = {
        touchCore: touchCoreOverride || defaultTouchCore,
        config: { isGestureHostExcluded: () => false }
    };
    for (const file of [
        'content/gestures/state-managers.js',
        'content/gestures/mobile-scroll.js',
        'content/gestures/gesture-utils.js',
        'content/gestures/mobile.js'
    ]) {
        env.load(file);
    }
    const opened = [];
    const closed = [];
    const controller = env.sandbox.GestureExtension.gestures.createMobileController({
        getConfig: () => config,
        tabActions: {
            openTab: async (url, mode) => {
                opened.push({ url, mode });
                return { ok: true };
            },
            closeCurrentTab: async () => {
                closed.push(1);
                return { ok: true };
            }
        }
    });
    return { ...env, config, controller, opened, closed };
};

// --- Forum helper ---
const matchesForumCompound = (el, compound) => {
    const match = /^([a-z][a-z0-9]*)?((?:\.[\w-]+)*)$/i.exec(compound);
    if (!match) return false;
    const [, tag, classes] = match;
    if (tag && el.tagName !== tag.toUpperCase()) return false;
    return classes
        .split('.')
        .filter(Boolean)
        .every((name) => el.classList.contains(name));
};

const createForumDoc = ({ xenForo = true } = {}) => {
    const root = new FakeElement('#document');
    const html = new FakeElement('html');
    const head = new FakeElement('head');
    const body = new FakeElement('body');
    const byId = new Map();
    const registerId = (el) => {
        if (el.id) byId.set(el.id, el);
    };
    html._registerId = registerId;
    head._registerId = registerId;
    body._registerId = registerId;
    if (xenForo) html.dataset.template = 'thread_view';
    html.appendChild(head);
    html.appendChild(body);
    root.appendChild(html);

    const queryAllOn = (scope, selector) => {
        const parts = String(selector).split(',').map((p) => p.trim());
        const found = [];
        const visit = (node) => {
            for (const child of node.children) {
                const hit = parts.some((part) => {
                    if (part.startsWith(':scope > ')) {
                        return child.parentNode === scope && matchesForumCompound(child, part.slice(':scope > '.length));
                    }
                    return matchesForumCompound(child, part);
                });
                if (hit) found.push(child);
                visit(child);
            }
        };
        visit(scope);
        return found;
    };

    const patchForumQuery = (el) => {
        el.querySelectorAll = (sel) => queryAllOn(el, sel);
        el.querySelector = (sel) => queryAllOn(el, sel)[0] || null;
        el.matches = (sel) =>
            String(sel)
                .split(',')
                .some((p) => matchesForumCompound(el, p.trim()));
        Object.defineProperty(el, 'isConnected', {
            configurable: true,
            get() {
                let node = el;
                while (node.parentNode) node = node.parentNode;
                return node === root;
            }
        });
        return el;
    };
    patchForumQuery(html);
    patchForumQuery(head);
    patchForumQuery(body);

    const createElement = (tag) => {
        const el = new FakeElement(tag);
        el._registerId = registerId;
        return patchForumQuery(el);
    };
    const listeners = {};
    const doc = {
        readyState: 'complete',
        documentElement: html,
        head,
        body,
        createElement,
        getElementById: (id) => {
            const el = byId.get(id);
            return el && !el.removed ? el : null;
        },
        querySelector: (sel) => queryAllOn(root, sel)[0] || null,
        querySelectorAll: (sel) => queryAllOn(root, sel),
        addEventListener(type, handler, options) {
            (listeners[type] = listeners[type] || []).push({ handler, options });
        },
        removeEventListener(type, handler) {
            listeners[type] = (listeners[type] || []).filter((e) => e.handler !== handler);
        }
    };
    return { doc, html, head, body, createElement };
};

const buildForumThread = (forumDoc, heights = [100, 100, 100, 100]) => {
    const container = forumDoc.createElement('div');
    container.classList.add('block-body', 'js-replyNewMessageContainer');
    const posts = heights.map((h, i) => {
        const post = forumDoc.createElement('article');
        post.classList.add('message', 'message--post');
        post.dataset.id = `p${i}`;
        post.offsetHeight = h;
        container.appendChild(post);
        return post;
    });
    forumDoc.body.appendChild(container);
    return { container, posts };
};

// --- Google Search helper ---
const createGoogleSearchEnv = ({ href = 'https://www.google.com/search?q=test', savedPos = { left: 160, top: 130 }, innerWidth = 1200, innerHeight = 800 } = {}) => {
    const assignedUrls = [];
    const env = createBaseEnv({ href, innerWidth, innerHeight });
    env.sandbox.location.assign = (nextUrl) => {
        assignedUrls.push(String(nextUrl));
    };
    env.sandbox.chrome = {
        runtime: { lastError: null },
        storage: {
            local: {
                get: (_keys, cb) => cb({ gesture_google_search_position_v1: savedPos }),
                set: (_payload, cb) => cb?.()
            }
        }
    };
    for (const file of [
        'shared/viewport-core.js',
        'shared/floating-utils.js',
        'shared/floating-behavior.js',
        'shared/floating-ui.js',
        'shared/floating-core.js',
        'content/google-search/index.js'
    ]) {
        env.load(file);
    }
    return { ...env, assignedUrls, feature: env.sandbox.GestureExtension.features.googleSearch, googleSearch: env.sandbox.GestureExtension.googleSearch };
};

module.exports = async ({ runTest, assert }) => {
    // --- shared/runtime.js ---
    await runTest('runtime: debounce().cancel() cancels pending timer cleanly', () => {
        const env = createBaseEnv();
        env.load('shared/runtime.js');
        const { debounce } = env.sandbox.GestureExtension.shared.runtime;
        let calls = 0;
        const debounced = debounce(() => {
            calls += 1;
        }, 180);
        debounced('x');
        assert.equal(typeof debounced.cancel, 'function', 'debounced function must expose .cancel()');
        debounced.cancel();
        env.clock.advance(500);
        assert.equal(calls, 0, 'cancelled debounced callback must not run');
    });

    // --- shared/viewport-core.js ---
    await runTest('viewportCore: clamp and clampFixedPosition return finite values for NaN/non-numeric/Infinity', () => {
        const env = createBaseEnv({ innerWidth: 800, innerHeight: 600 });
        env.load('shared/viewport-core.js');
        const { clamp, clampFixedPosition } = env.sandbox.GestureExtension.shared.viewportCore;

        for (const bad of [NaN, 'abc', Infinity, -Infinity]) {
            const res = clamp(bad, 10, 100);
            assert.ok(Number.isFinite(res), `clamp(${String(bad)}, 10, 100) must be finite, got ${res}`);
            assert.ok(res >= 10 && res <= 100, `clamp(${String(bad)}, 10, 100) out of range: ${res}`);
        }

        const pos1 = clampFixedPosition({ left: NaN, top: 'abc', width: 40, height: 40, margin: 8 });
        assert.ok(Number.isFinite(pos1.left) && pos1.left >= 8 && pos1.left <= 752, `pos1.left invalid: ${pos1.left}`);
        assert.ok(Number.isFinite(pos1.top) && pos1.top >= 8 && pos1.top <= 552, `pos1.top invalid: ${pos1.top}`);

        const pos2 = clampFixedPosition({ left: Infinity, top: -Infinity, width: NaN, height: 'bad', margin: NaN });
        assert.ok(Number.isFinite(pos2.left) && pos2.left >= 0, `pos2.left invalid: ${pos2.left}`);
        assert.ok(Number.isFinite(pos2.top) && pos2.top >= 0, `pos2.top invalid: ${pos2.top}`);
    });

    // --- shared/extension-ui-guard.js ---
    await runTest('extensionUiGuard: includes #gesture-ext-pager and catches invalid extraSelectors', () => {
        const env = createBaseEnv();
        env.load('shared/extension-ui-guard.js');
        const { isExtensionUiTarget } = env.sandbox.GestureExtension.shared.extensionUiGuard;

        const pagerEl = new FakeElement('div', { id: 'gesture-ext-pager' });
        assert.equal(isExtensionUiTarget(pagerEl), true, '#gesture-ext-pager must be recognized as extension UI');

        const plainEl = new FakeElement('div');
        plainEl.closest = (selector) => {
            if (String(selector).includes('[invalid')) {
                throw new SyntaxError(`Invalid selector: ${selector}`);
            }
            return null;
        };
        let threw = false;
        let result = null;
        try {
            result = isExtensionUiTarget(plainEl, ['[invalid']);
        } catch {
            threw = true;
        }
        assert.equal(threw, false, 'invalid extraSelectors must not throw');
        assert.equal(result, false, 'plain element with invalid extraSelectors must return false');
    });

    // --- content/bootstrap.js ---
    await runTest('bootstrap: stale getConfig() resolve/reject does not overwrite newer storage.onChanged config', async () => {
        for (const mode of ['resolve', 'reject']) {
            let resolveGetConfig;
            let rejectGetConfig;
            let onChangedListener = null;
            const seenConfigs = [];
            const env = createBaseEnv();
            env.sandbox.chrome = {
                storage: {
                    onChanged: {
                        addListener: (fn) => {
                            onChangedListener = fn;
                        }
                    }
                }
            };
            env.sandbox.GestureExtension.shared = {
                config: {
                    STORAGE_KEY: 'cfg',
                    normalizeConfig: (v) => ({ marker: v?.marker || 'default', runtime: { excludedHosts: [] } }),
                    isHostExcluded: () => false
                },
                storage: {
                    getConfig: () =>
                        new Promise((resolve, reject) => {
                            resolveGetConfig = resolve;
                            rejectGetConfig = reject;
                        })
                },
                runtime: { isHttpPage: () => true, isHtmlDocument: () => true },
                tabActions: {}
            };
            env.sandbox.GestureExtension.features = {
                gesturesMobile: {
                    init: ({ getConfig }) => {
                        seenConfigs.push(getConfig().marker);
                        return {
                            onConfigChange: (next) => seenConfigs.push(next.marker),
                            destroy() {}
                        };
                    }
                }
            };
            env.load('content/bootstrap.js');

            // Deliver newer config via storage.onChanged BEFORE initial getConfig() settles.
            onChangedListener({ cfg: { newValue: { marker: 'newer' } } }, 'local');
            assert.equal(seenConfigs[seenConfigs.length - 1], 'newer');

            if (mode === 'resolve') resolveGetConfig({ marker: 'stale', runtime: { excludedHosts: [] } });
            else rejectGetConfig(new Error('storage failure'));
            await flushMicrotasks();

            assert.equal(
                seenConfigs[seenConfigs.length - 1],
                'newer',
                `stale getConfig() ${mode} must not overwrite newer config from storage.onChanged`
            );
        }
    });

    await runTest('bootstrap: init error logs meaningful feature name instead of shifted feature-0 on mobile', async () => {
        const errors = [];
        const env = createBaseEnv();
        env.sandbox.console.error = (...args) => errors.push(args.join(' '));
        env.sandbox.GestureExtension.shared = {
            config: {
                STORAGE_KEY: 'cfg',
                normalizeConfig: (v) => v || { runtime: { excludedHosts: [] } },
                isHostExcluded: () => false
            },
            storage: { getConfig: async () => ({ runtime: { excludedHosts: [] } }) },
            runtime: { isHttpPage: () => true, isHtmlDocument: () => true },
            tabActions: {}
        };
        // Earlier desktop-only features omitted (like mobile bundle).
        env.sandbox.GestureExtension.features = {
            gesturesMobile: {
                init: () => {
                    throw new Error('boom');
                }
            }
        };
        env.load('content/bootstrap.js');
        await flushMicrotasks();

        const initLog = errors.find((line) => line.includes('Failed to initialize feature'));
        assert.ok(initLog, 'expected init failure log');
        assert.doesNotMatch(initLog, /feature-\d+/, `must not log shifted index name, got: ${initLog}`);
        assert.match(initLog, /gestures[-_]?mobile/i, `expected meaningful mobile feature name, got: ${initLog}`);
    });

    // --- content/forum/early-style.js ---
    await runTest('forum early-style: skips hiding on excludedHosts and non-HTML documents', async () => {
        const excludedEnv = createBaseEnv({ href: 'https://excluded.test/thread' });
        excludedEnv.sandbox.GestureExtension.shared = {
            runtime: { isHttpPage: () => true, isHtmlDocument: () => true },
            storage: { getConfig: async () => ({ runtime: { excludedHosts: ['excluded.test'] } }) },
            config: {
                isHostExcluded: (cfg, host) => (cfg?.runtime?.excludedHosts || []).includes(host)
            }
        };
        excludedEnv.sandbox.GestureExtension.forumCache = {
            read: async () => ({ enabled: true, fadeTime: 150 })
        };
        excludedEnv.load('content/forum/early-style.js');
        await flushMicrotasks();
        assert.equal(excludedEnv.html.classList.contains('fs-loading'), false, 'excluded host must not get fs-loading');
        assert.equal(excludedEnv.document.getElementById('gesture-ext-forum-early-style'), null, 'excluded host must not inject early style');

        const xmlEnv = createBaseEnv({ href: 'https://forum.test/feed.xml' });
        xmlEnv.document.contentType = 'application/xml';
        xmlEnv.sandbox.GestureExtension.shared = {
            runtime: { isHttpPage: () => true, isHtmlDocument: () => false },
            storage: { getConfig: async () => ({ runtime: { excludedHosts: [] } }) },
            config: { isHostExcluded: () => false }
        };
        xmlEnv.sandbox.GestureExtension.forumCache = {
            read: async () => ({ enabled: true, fadeTime: 150 })
        };
        xmlEnv.load('content/forum/early-style.js');
        await flushMicrotasks();
        assert.equal(xmlEnv.html.classList.contains('fs-loading'), false, 'non-HTML document must not get fs-loading');
        assert.equal(xmlEnv.document.getElementById('gesture-ext-forum-early-style'), null, 'non-HTML document must not inject early style');
    });

    await runTest('forum early-style: respects fadeTime === 0 and rejects non-finite fadeTime strings', async () => {
        const zeroEnv = createBaseEnv({ href: 'https://forum.test/t' });
        zeroEnv.sandbox.GestureExtension.shared = {
            runtime: { isHttpPage: () => true, isHtmlDocument: () => true },
            storage: { getConfig: async () => ({ runtime: { excludedHosts: [] } }) },
            config: { isHostExcluded: () => false }
        };
        zeroEnv.sandbox.GestureExtension.forumCache = {
            read: async () => ({ enabled: true, fadeTime: 0 })
        };
        zeroEnv.load('content/forum/early-style.js');
        await flushMicrotasks();
        const zeroStyle = zeroEnv.document.getElementById('gesture-ext-forum-early-style');
        assert.ok(zeroStyle, 'style injected for enabled forum');
        assert.match(zeroStyle.textContent, /transition:opacity 0ms ease-out/, `fadeTime 0 must stay 0ms, got: ${zeroStyle.textContent}`);

        const evilEnv = createBaseEnv({ href: 'https://forum.test/t' });
        evilEnv.sandbox.GestureExtension.shared = {
            runtime: { isHttpPage: () => true, isHtmlDocument: () => true },
            storage: { getConfig: async () => ({ runtime: { excludedHosts: [] } }) },
            config: { isHostExcluded: () => false }
        };
        evilEnv.sandbox.GestureExtension.forumCache = {
            read: async () => ({ enabled: true, fadeTime: '0;background:red' })
        };
        evilEnv.load('content/forum/early-style.js');
        await flushMicrotasks();
        const evilStyle = evilEnv.document.getElementById('gesture-ext-forum-early-style');
        assert.ok(evilStyle, 'style injected');
        assert.doesNotMatch(evilStyle.textContent, /background:red/, 'must not inject arbitrary string into CSS');
        assert.match(evilStyle.textContent, /transition:opacity \d+ms ease-out/, `fadeTime must be numeric ms, got: ${evilStyle.textContent}`);
    });

    // --- content/forum/controller.js ---
    await runTest('forum controller: destroy() cancels pending resize and debouncedApply timers', () => {
        const forumDoc = createForumDoc({ xenForo: true });
        const { container } = buildForumThread(forumDoc, [100, 100, 100, 100]);
        const env = createBaseEnv({ href: 'https://forum.test/thread', innerWidth: 1600, innerHeight: 900 });
        env.sandbox.document = forumDoc.doc;
        const observers = [];
        env.sandbox.MutationObserver = class {
            constructor(cb) {
                this.cb = cb;
                observers.push(this);
            }
            observe() {}
            disconnect() {}
        };
        let cacheWrites = 0;
        const debounceWithCancel = (fn, wait) => {
            let timer = null;
            const wrapped = (...args) => {
                env.clock.clearTimeout(timer);
                timer = env.clock.setTimeout(() => fn(...args), wait);
            };
            wrapped.cancel = () => {
                env.clock.clearTimeout(timer);
                timer = null;
            };
            return wrapped;
        };
        env.sandbox.GestureExtension.shared = {
            runtime: { debounce: debounceWithCancel },
            config: { getForumConfig: () => ({ enabled: true, minWidth: 1000, gap: 16, initDelay: 0, fadeTime: 0, wide: false }) }
        };
        env.sandbox.GestureExtension.forumCache = {
            write: () => {
                cacheWrites += 1;
            }
        };
        env.sandbox.GestureExtension.forumEarlyStyle = { remove() {} };
        env.sandbox.GestureExtension.features.forumStyles = { css: '' };
        env.load('content/forum/layout.js');
        env.load('content/forum/controller.js');

        const controller = env.sandbox.GestureExtension.forum.createController({ getConfig: () => ({}) });
        env.clock.advance(10); // run startTimer -> masonry built
        assert.ok(forumDoc.doc.querySelector('.fs-wrapper'), 'setup: masonry wrapper created');
        assert.equal(observers.length, 1, 'setup: MutationObserver created');
        const writesBefore = cacheWrites;

        // Schedule both resize (180ms) and debouncedApply (250ms).
        env.emit('resize', makeEvent({}));
        const freshPost = forumDoc.createElement('article');
        freshPost.classList.add('message', 'message--post');
        container.appendChild(freshPost);
        observers[0].cb([{ addedNodes: [freshPost], removedNodes: [] }]);

        controller.destroy();
        assert.equal(forumDoc.doc.getElementById('gesture-ext-forum-styles'), null, 'style removed by destroy');

        env.clock.advance(1000);
        assert.equal(forumDoc.doc.getElementById('gesture-ext-forum-styles'), null, 'pending timer must not re-inject style after destroy');
        assert.equal(forumDoc.doc.querySelector('.fs-wrapper'), null, 'pending timer must not rebuild masonry after destroy');
        assert.equal(cacheWrites, writesBefore, 'pending timer must not write cache after destroy');
    });

    await runTest('forum controller: onConfigChange ignores unrelated sections and checks isXenForoDocument()', () => {
        // Part A: XenForo page with unrelated config change must not tear down & rebuild masonry.
        const forumDoc = createForumDoc({ xenForo: true });
        buildForumThread(forumDoc, [100, 100, 100, 100]);
        const env = createBaseEnv({ href: 'https://forum.test/thread', innerWidth: 1600, innerHeight: 900 });
        env.sandbox.document = forumDoc.doc;
        env.sandbox.MutationObserver = class {
            observe() {}
            disconnect() {}
        };
        env.sandbox.GestureExtension.shared = {
            runtime: { debounce: (fn) => Object.assign(fn, { cancel() {} }) },
            config: { getForumConfig: () => ({ enabled: true, minWidth: 1000, gap: 16, initDelay: 0, fadeTime: 0, wide: false }) }
        };
        env.sandbox.GestureExtension.forumCache = { write() {} };
        env.sandbox.GestureExtension.forumEarlyStyle = { remove() {} };
        env.sandbox.GestureExtension.features.forumStyles = { css: '' };
        env.load('content/forum/layout.js');
        const origDestroy = env.sandbox.GestureExtension.features.forumLayout.destroyMasonry;
        let destroyCalls = 0;
        env.sandbox.GestureExtension.features.forumLayout.destroyMasonry = (inst) => {
            destroyCalls += 1;
            return origDestroy(inst);
        };
        env.load('content/forum/controller.js');

        const controller = env.sandbox.GestureExtension.forum.createController({ getConfig: () => ({ quickSearch: { enabled: true } }) });
        env.clock.advance(10);
        const wrapperBefore = forumDoc.doc.querySelector('.fs-wrapper');
        assert.ok(wrapperBefore, 'setup: masonry wrapper created');
        destroyCalls = 0;

        controller.onConfigChange({ quickSearch: { enabled: false }, unblockCopy: { enabled: false } });
        assert.equal(destroyCalls, 0, 'unrelated config change must not destroy masonry');
        assert.equal(forumDoc.doc.querySelector('.fs-wrapper'), wrapperBefore, 'unrelated config change must keep same wrapper');

        // Part B: Non-XenForo document must skip cache write / observer activation in onConfigChange.
        const plainDoc = createForumDoc({ xenForo: false });
        const plainEnv = createBaseEnv({ href: 'https://news.test/article', innerWidth: 1600, innerHeight: 900 });
        plainEnv.sandbox.document = plainDoc.doc;
        plainEnv.sandbox.MutationObserver = class {
            observe() {}
            disconnect() {}
        };
        let plainCacheWrites = 0;
        plainEnv.sandbox.GestureExtension.shared = {
            runtime: { debounce: (fn) => Object.assign(fn, { cancel() {} }) },
            config: { getForumConfig: () => ({ enabled: true, minWidth: 1000, gap: 16, initDelay: 0, fadeTime: 0, wide: false }) }
        };
        plainEnv.sandbox.GestureExtension.forumCache = {
            write: () => {
                plainCacheWrites += 1;
            }
        };
        plainEnv.sandbox.GestureExtension.forumEarlyStyle = { remove() {} };
        plainEnv.sandbox.GestureExtension.features.forumStyles = { css: '' };
        plainEnv.load('content/forum/layout.js');
        plainEnv.load('content/forum/controller.js');

        const plainController = plainEnv.sandbox.GestureExtension.forum.createController({ getConfig: () => ({}) });
        plainController.onConfigChange({ forum: { defaults: { enabled: true } } });
        assert.equal(plainCacheWrites, 0, 'non-XenForo document must not write forum cache on onConfigChange');
    });

    // --- content/forum/layout.js ---
    await runTest('forum layout: --fs-overflow-fix does not oscillate infinitely under ResizeObserver', () => {
        const forumDoc = createForumDoc({ xenForo: true });
        const { container } = buildForumThread(forumDoc, [100, 100, 100, 100]);
        const env = createBaseEnv({ href: 'https://forum.test/thread', innerWidth: 1000, innerHeight: 800 });
        env.sandbox.document = forumDoc.doc;
        forumDoc.html.clientWidth = 1000;
        const resizeObservers = [];
        env.sandbox.ResizeObserver = class {
            constructor(cb) {
                this.cb = cb;
                resizeObservers.push(this);
            }
            observe() {}
            disconnect() {}
        };
        // Track writes/removals of --fs-overflow-fix on wrappers created by createMasonry.
        const origCreate = forumDoc.doc.createElement.bind(forumDoc.doc);
        let overflowFixChanges = 0;
        forumDoc.doc.createElement = (tag) => {
            const el = origCreate(tag);
            const origSet = el.style.setProperty.bind(el.style);
            const origRemove = el.style.removeProperty.bind(el.style);
            el.style.setProperty = (name, val) => {
                if (name === '--fs-overflow-fix' && el.style.getPropertyValue(name) !== String(val)) overflowFixChanges += 1;
                return origSet(name, val);
            };
            el.style.removeProperty = (name) => {
                if (name === '--fs-overflow-fix' && el.style.getPropertyValue(name)) overflowFixChanges += 1;
                return origRemove(name);
            };
            el.getBoundingClientRect = () => {
                const fix = parseFloat(el.style.getPropertyValue('--fs-overflow-fix')) || 0;
                const right = Math.max(1000, 1020 - fix);
                return { left: 0, top: 0, right, bottom: 200, width: right, height: 200 };
            };
            return el;
        };
        env.load('content/forum/layout.js');
        const inst = env.sandbox.GestureExtension.features.forumLayout.createMasonry(container, 'article.message--post, article.message');
        assert.ok(inst && resizeObservers.length === 1);

        // First scheduled fit + 6 ResizeObserver feedback cycles.
        env.flushFrames();
        for (let i = 0; i < 6; i += 1) {
            resizeObservers[0].cb([]);
            env.flushFrames();
        }
        assert.ok(overflowFixChanges <= 2, `--fs-overflow-fix oscillated (${overflowFixChanges} changes across 6 cycles)`);
        assert.ok(inst.wrapper.style.getPropertyValue('--fs-overflow-fix'), '--fs-overflow-fix should remain stabilized');
    });

    // --- content/forum/cache.js ---
    await runTest('forum cache: normalizes host case, whitespace, port, and trailing dots', async () => {
        const memory = {};
        const env = createBaseEnv();
        env.sandbox.GestureExtension.shared = {
            config: {
                normalizeHost: (value) =>
                    String(value || '')
                        .trim()
                        .toLowerCase()
                        .replace(/:\d+$/, '')
                        .replace(/\.+$/, '')
                        .replace(/^www\./, '')
            },
            storage: {
                getLocal: async (keys) => Object.fromEntries(keys.filter((k) => k in memory).map((k) => [k, memory[k]])),
                setLocal: async (payload) => Object.assign(memory, payload),
                removeLocal: async (keys) => keys.forEach((k) => delete memory[k])
            }
        };
        env.load('content/forum/cache.js');
        const { forumCache } = env.sandbox.GestureExtension;
        await forumCache.write('  Example.COM:8443.  ', { enabled: true, wide: false, minWidth: 1000, gap: 8, fadeTime: 100, initDelay: 50 });
        const loaded = await forumCache.read('example.com');
        assert.ok(loaded && loaded.enabled === true, `expected normalized cache hit for example.com, keys=${Object.keys(memory).join(',')}`);
    });

    // --- content/gestures/desktop.js ---
    await runTest('desktop: contextmenu within pageLoadTime < 1000ms is blocked', () => {
        const env = createDesktopEnv();
        const link = anchor('https://other.test/post');
        env.emit('contextmenu', makeEvent({ button: 2, pointerType: 'mouse', target: link, composedPath: () => [link, env.body] }));
        assert.equal(env.opened.length, 0, 'contextmenu during first 1000ms after load must not open tab');
    });

    await runTest('desktop: rcHandled does not swallow later keyboard Menu contextmenu', () => {
        const env = createDesktopEnv();
        env.clock.advance(1100);
        const link = anchor('https://other.test/post');
        env.emit('mousedown', makeEvent({ button: 2, clientX: 10, clientY: 10, target: link, composedPath: () => [link, env.body] }));
        assert.equal(env.opened.length, 0, 'mousedown alone must not open a tab (right-drag must stay native)');
        env.emit('contextmenu', makeEvent({ button: 2, pointerType: 'mouse', clientX: 10, clientY: 10, target: link, composedPath: () => [link, env.body] }));
        assert.equal(env.opened.length, 1, 'contextmenu opens the tab and sets the rcHandled latch');

        env.clock.advance(1100);
        const menuEvent = makeEvent({ button: 0, pointerType: '', clientX: 10, clientY: 10, target: link, composedPath: () => [link, env.body] });
        env.emit('contextmenu', menuEvent);
        assert.equal(env.opened.length, 2, 'keyboard Menu key contextmenu after prior right-click must not be swallowed');
    });

    await runTest('desktop: long-press re-validates linkHref at fire time (rejects mutated javascript: href)', () => {
        const env = createDesktopEnv();
        const link = anchor('https://other.test/safe');
        env.emit('pointerdown', makeEvent({ pointerType: 'mouse', button: 0, buttons: 1, pointerId: 1, clientX: 10, clientY: 10, target: link, composedPath: () => [link, env.body] }));
        link.href = 'javascript:alert(1)';
        link.setAttribute('href', 'javascript:alert(1)');
        env.clock.advance(100);
        assert.equal(env.opened.length, 0, 'long-press must not open mutated javascript: URL');
    });

    await runTest('desktop: closeTab clears last blank click when interactive element clicked in between', () => {
        const env = createDesktopEnv();
        const btn = new FakeElement('button');
        env.body.appendChild(btn);
        env.emit('click', makeEvent({ button: 0, clientX: 100, clientY: 20, target: env.body, composedPath: () => [env.body] }));
        env.clock.advance(40);
        env.emit('click', makeEvent({ button: 0, clientX: 100, clientY: 20, target: btn, composedPath: () => [btn, env.body] }));
        env.clock.advance(40);
        env.emit('click', makeEvent({ button: 0, clientX: 100, clientY: 20, target: env.body, composedPath: () => [env.body] }));
        assert.equal(env.closed.length, 0, 'blank -> button -> blank within 150ms must not close tab');
    });

    await runTest('desktop: onConfigChange disabling pager cancels timer/indicator/style while desktop stays enabled', () => {
        const env = createDesktopEnv();
        env.emit('keydown', makeEvent({ key: 'ArrowRight', altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, target: env.body, composedPath: () => [env.body] }));
        assert.ok(env.document.getElementById('gesture-ext-pager-style'), 'setup: pager style injected');
        assert.ok(env.document.getElementById('gesture-ext-pager')?.classList.contains('show'), 'setup: pager indicator shown');

        env.cfg.pager.enabled = false;
        env.controller.onConfigChange();
        env.clock.advance(300);

        assert.deepEqual(env.goPageCalls, [], 'disabling pager must cancel pending navigation');
        assert.equal(env.document.getElementById('gesture-ext-pager-style'), null, 'disabling pager must remove pager style');
        const indicator = env.document.getElementById('gesture-ext-pager');
        assert.equal(indicator ? indicator.classList.contains('show') : false, false, 'disabling pager must hide/remove indicator');
    });

    await runTest('desktop: destroy() resets pager state cleanly even if queued timer callback fires', () => {
        const env = createDesktopEnv();
        env.emit('keydown', makeEvent({ key: 'ArrowRight', altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, target: env.body, composedPath: () => [env.body] }));
        const pagerCallback = env.clock.callbacks[env.clock.callbacks.length - 1];
        assert.ok(pagerCallback, 'setup: pager timer scheduled');
        env.controller.destroy();
        pagerCallback.fn();
        assert.deepEqual(env.goPageCalls, [], 'pager state must be reset on destroy so stale callback cannot navigate');
    });

    await runTest('desktop: pointerup and pointercancel filter by pointerId', () => {
        for (const releaseEvent of ['pointerup', 'pointercancel']) {
            const env = createDesktopEnv();
            const link = anchor('https://other.test/item');
            env.emit('pointerdown', makeEvent({ pointerType: 'mouse', button: 0, buttons: 1, pointerId: 1, clientX: 10, clientY: 10, target: link, composedPath: () => [link, env.body] }));
            env.emit(releaseEvent, makeEvent({ pointerType: 'mouse', pointerId: 2, target: env.body, composedPath: () => [env.body] }));
            env.clock.advance(100);
            assert.equal(env.opened.length, 1, `${releaseEvent} from different pointerId must not cancel active long-press`);
        }
    });

    // --- content/gestures/desktop-pager.js ---
    await runTest('desktopPager: findLink matches multi-token rel case-insensitively and ignores partial token', () => {
        const env = createBaseEnv();
        env.load('content/gestures/desktop-pager.js');
        const { findLink } = env.sandbox.GestureExtension.gestures.desktopPager;

        env.document.anchors = [anchor('https://x.test/partial', { rel: 'next-page' })];
        assert.equal(findLink(['next'], 'next'), null, 'rel="next-page" must not match rel="next"');

        env.document.anchors = [anchor('https://x.test/multi1', { rel: 'next nofollow' })];
        assert.equal(findLink(['next'], 'next'), 'https://x.test/multi1', 'rel="next nofollow" must match');

        env.document.anchors = [anchor('https://x.test/multi2', { rel: 'noopener NEXT' })];
        assert.equal(findLink(['next'], 'next'), 'https://x.test/multi2', 'rel="noopener NEXT" must match case-insensitively');
    });

    await runTest('desktopPager: findLink falls back to aria-label when anchor text is whitespace-only', () => {
        const env = createBaseEnv();
        env.load('content/gestures/desktop-pager.js');
        const { findLink } = env.sandbox.GestureExtension.gestures.desktopPager;
        env.document.anchors = [anchor('https://x.test/aria-next', { 'aria-label': 'Next page' }, { textContent: '   ' })];
        assert.equal(findLink(['next']), 'https://x.test/aria-next');
    });

    await runTest('desktopPager: buildHoppedHref does not hop when non-numeric path prefix differs', () => {
        const env = createBaseEnv();
        env.load('content/gestures/desktop-pager.js');
        const { buildHoppedHref } = env.sandbox.GestureExtension.gestures.desktopPager;
        assert.equal(
            buildHoppedHref('https://x.com/threads/foo.123/', 'https://x.com/threads/bar.124/', 1, 3),
            null,
            'must not hop across different thread slugs'
        );
    });

    // --- content/gestures/gesture-utils.js ---
    await runTest('gestureUtils: openTab passes noopener on fg fallback and rejects non-http(s) schemes', async () => {
        const env = createBaseEnv();
        const windowOpenCalls = [];
        env.sandbox.open = (url, target, features) => {
            windowOpenCalls.push({ url, target, features });
        };
        env.sandbox.GestureExtension.shared = {
            touchCore: { getDistance: (a, b) => Math.hypot(a.x - b.x, a.y - b.y) }
        };
        env.load('content/gestures/gesture-utils.js');
        const { openTab } = env.sandbox.GestureExtension.gestures.gestureUtils;
        const tabActionsCalls = [];
        const ctx = {
            tabActions: {
                openTab: async (url, mode) => {
                    tabActionsCalls.push({ url, mode });
                    return { ok: false };
                }
            }
        };

        await openTab('https://other.test/fg', 'fg', ctx, () => {});
        assert.equal(windowOpenCalls.length, 1);
        assert.match(String(windowOpenCalls[0].features || ''), /\bnoopener\b/, 'fg window.open fallback must include noopener');

        tabActionsCalls.length = 0;
        windowOpenCalls.length = 0;
        for (const badUrl of ['javascript:alert(1)', 'data:text/html,<script>', 'file:///etc/passwd']) {
            await openTab(badUrl, 'bg', ctx, () => {});
        }
        assert.equal(tabActionsCalls.length, 0, 'non-http(s) URLs must not reach tabActions.openTab');
        assert.equal(windowOpenCalls.length, 0, 'non-http(s) URLs must not reach window.open');
    });

    // --- content/gestures/mobile-scroll.js ---
    await runTest('mobileScroll: createScrollManager exposes cleanup/destroy removing resize listener and clearing cache', () => {
        const env = createBaseEnv();
        env.load('content/gestures/mobile-scroll.js');
        const { createScrollManager } = env.sandbox.GestureExtension.gestures.mobileScroll;
        const box = new FakeElement('div', { overflowY: 'auto', scrollHeight: 2000, clientHeight: 500 });
        const state = { edge: { element: box, active: true, targetScrollTop: 1200, renderRAF: null, renderTime: 0 }, momentumRAF: null, momentumTime: 0 };
        const manager = createScrollManager(state);
        const dispose = manager.destroy || manager.cleanup;
        assert.equal(typeof dispose, 'function', 'createScrollManager must return destroy() or cleanup()');
        assert.equal((env.listeners.resize || []).length, 1);

        manager.requestEdgeRender();
        env.flushFrames();
        dispose();
        assert.equal((env.listeners.resize || []).length, 0, 'resize listener must be removed on destroy/cleanup');

        // Also confirm cachedMaxElement was cleared: shrink box and run reduced-motion startMomentum.
        box.scrollHeight = 1000;
        env.setReducedMotion(true);
        state.edge.targetScrollTop = 1200;
        manager.startMomentum(500);
        assert.equal(box.scrollTop, 500, 'cleared cache must re-read new maxScrollTop=500');

        // Controller destroy/re-init cycles must leak zero resize listeners.
        const mEnv = createMobileEnv();
        assert.equal((mEnv.listeners.resize || []).length, 1);
        mEnv.controller.destroy();
        assert.equal((mEnv.listeners.resize || []).length, 0, 'mobile controller destroy() must remove scrollManager resize listener');
    });

    await runTest('mobileScroll: getEdgeStrength clamps return value to [0, 1] for out-of-bounds x', () => {
        const env = createBaseEnv({ innerWidth: 400 });
        env.load('content/gestures/mobile-scroll.js');
        const { getEdgeStrength } = env.sandbox.GestureExtension.gestures.mobileScroll;
        for (const [x, side] of [
            [-20, 'left'],
            [420, 'right'],
            [-20, 'both'],
            [420, 'both']
        ]) {
            const val = getEdgeStrength(x, 40, side);
            assert.ok(val >= 0 && val <= 1, `getEdgeStrength(${x}, 40, '${side}') must be in [0,1], got ${val}`);
        }
    });

    await runTest('mobileScroll: startMomentum refreshes maxScrollTop under prefers-reduced-motion', () => {
        const env = createBaseEnv();
        env.load('content/gestures/mobile-scroll.js');
        const { createScrollManager } = env.sandbox.GestureExtension.gestures.mobileScroll;
        const box = new FakeElement('div', { overflowY: 'auto', scrollHeight: 2000, clientHeight: 500 });
        const state = { edge: { element: box, active: true, targetScrollTop: 1200, renderRAF: null, renderTime: 0 }, momentumRAF: null, momentumTime: 0 };
        const manager = createScrollManager(state);
        manager.requestEdgeRender();
        env.flushFrames();
        box.scrollHeight = 1000; // actual maxScrollTop is now 500
        env.setReducedMotion(true);
        manager.startMomentum(400);
        assert.equal(box.scrollTop, 500, `reduced-motion startMomentum used stale cached maxScrollTop, got ${box.scrollTop}`);
    });

    // --- content/gestures/mobile.js ---
    await runTest('mobile: long-press extracts string URL from SVGAElement href.baseVal fallback', () => {
        const env = createMobileEnv();
        const svgA = new FakeSVGAElement('a');
        svgA.tagName = 'a';
        svgA.setAttribute('href', 'https://other.test/svg-link');
        Object.defineProperty(svgA, 'href', {
            configurable: false,
            get: () => ({ baseVal: 'https://other.test/svg-link' })
        });
        env.emit('touchstart', makeEvent({ touches: [{ identifier: 1, clientX: 100, clientY: 100 }], target: svgA, composedPath: () => [svgA, env.body] }));
        env.clock.advance(80);
        assert.equal(env.opened.length, 1);
        assert.equal(typeof env.opened[0].url, 'string', `expected string URL, got ${typeof env.opened[0].url}`);
        assert.equal(env.opened[0].url, 'https://other.test/svg-link');
        env.controller.destroy();
    });

    await runTest('mobile: long-press re-validates http(s) URL at fire time', () => {
        const env = createMobileEnv();
        const link = anchor('https://other.test/safe');
        env.emit('touchstart', makeEvent({ touches: [{ identifier: 1, clientX: 100, clientY: 100 }], target: link, composedPath: () => [link, env.body] }));
        link.href = 'javascript:alert(1)';
        link.setAttribute('href', 'javascript:alert(1)');
        env.clock.advance(80);
        assert.equal(env.opened.length, 0, 'mobile long-press must not open mutated javascript: URL');
        env.controller.destroy();
    });

    await runTest('mobile: tracks touch identifier across touchmove and touchend', () => {
        const env = createMobileEnv();
        const link = anchor('https://other.test/post');
        env.emit('touchstart', makeEvent({ touches: [{ identifier: 1, clientX: 100, clientY: 100 }], target: link, composedPath: () => [link, env.body] }));
        // Different finger moves far away — must not cancel touch 1.
        env.emit('touchmove', makeEvent({ touches: [{ identifier: 2, clientX: 350, clientY: 350 }], changedTouches: [{ identifier: 2 }] }));
        // Different finger lifts — must not cancel touch 1.
        env.emit('touchend', makeEvent({ touches: [{ identifier: 1, clientX: 100, clientY: 100 }], changedTouches: [{ identifier: 2 }] }));
        env.clock.advance(80);
        assert.equal(env.opened.length, 1, 'touchmove/touchend from another identifier must not cancel long-press');
        env.controller.destroy();
    });

    await runTest('mobile: touchcancel resets edge velocity and stops queued edge render', () => {
        const env = createMobileEnv();
        const box = new FakeElement('div', { overflowY: 'auto', scrollHeight: 2000, clientHeight: 500 });
        env.emit('touchstart', makeEvent({ touches: [{ identifier: 1, clientX: 5, clientY: 400 }], target: box, composedPath: () => [box, env.body, env.html] }));
        env.emit('touchmove', makeEvent({ touches: [{ identifier: 1, clientX: 5, clientY: 340 }] }));
        env.emit('touchcancel', makeEvent({ changedTouches: [{ identifier: 1 }] }));
        env.flushFrames();
        assert.equal(box.scrollTop, 0, `touchcancel must stop queued edge render/momentum, got ${box.scrollTop}`);
        env.controller.destroy();
    });

    await runTest('mobile: onTouchMove returns early before isExtensionUiTarget when disabled or idle', () => {
        let guardCalls = 0;
        const touchCoreSpy = {
            getDistance: (a, b) => Math.hypot(a.x - b.x, a.y - b.y),
            isExtensionUiTarget: () => {
                guardCalls += 1;
                return false;
            }
        };
        const env = createMobileEnv({}, touchCoreSpy);
        env.emit('touchmove', makeEvent({ touches: [{ identifier: 1, clientX: 100, clientY: 100 }] }));
        assert.equal(guardCalls, 0, 'idle touchmove must return early before isExtensionUiTarget');

        env.config.gestures.mobile.enabled = false;
        env.controller.onConfigChange();
        guardCalls = 0;
        env.emit('touchmove', makeEvent({ touches: [{ identifier: 1, clientX: 100, clientY: 100 }] }));
        assert.equal(guardCalls, 0, 'disabled touchmove must return early before isExtensionUiTarget');
        env.controller.destroy();
    });

    // --- content/unblock-copy/index.js ---
    await runTest('unblockCopy: does not intercept Ctrl+Shift+A/C/X shortcuts', () => {
        const page = createPage({ selectionText: 'hello world' });
        page.body.setAttribute('onselectstart', 'return false');
        page.body.setAttribute('oncopy', 'return false');
        page.body.setAttribute('oncut', 'return false');
        page.startUnblockCopy();

        for (const key of ['A', 'C', 'X']) {
            const ev = page.dispatch(page.body, 'keydown', { key, ctrlKey: true, shiftKey: true });
            assert.equal(!!ev.immediateStopped, false, `Ctrl+Shift+${key} must not be swallowed`);
        }
        assert.deepEqual(page.copied, []);
        assert.equal(page.win.selection.ranges.length, 0);
    });

    await runTest('unblockCopy: does not call getSelection when disabled or on unrelated Ctrl keys', () => {
        const page = createPage({ selectionText: 'abc' });
        let getSelectionCalls = 0;
        const origGetSelection = page.win.getSelection.bind(page.win);
        page.win.getSelection = () => {
            getSelectionCalls += 1;
            return origGetSelection();
        };
        const controller = page.startUnblockCopy();
        getSelectionCalls = 0;

        page.dispatch(page.body, 'keydown', { key: 'f', ctrlKey: true });
        page.dispatch(page.body, 'keydown', { key: 'z', ctrlKey: true });
        assert.equal(getSelectionCalls, 0, 'unrelated Ctrl+F/Z must not call getSelection()');

        // Also when disabled.
        const disabledPage = createPage();
        let selCallsDisabled = 0;
        disabledPage.win.getSelection = () => {
            selCallsDisabled += 1;
            return disabledPage.win.selection;
        };
        const disabledDoc = disabledPage.document;
        const disabledSandbox = {
            URL,
            setTimeout: () => 0,
            clearTimeout: () => {},
            MutationObserver: class {
                observe() {}
                disconnect() {}
            },
            Element: UnblockFakeElement,
            Document: disabledDoc.constructor,
            Window: disabledPage.win.constructor,
            getComputedStyle: () => ({ userSelect: 'auto' }),
            window: disabledPage.win,
            document: disabledDoc,
            GestureExtension: { features: {}, shared: { extensionUiGuard: { isExtensionUiTarget: () => false } } }
        };
        vm.createContext(disabledSandbox);
        loadInto(disabledSandbox, 'content/unblock-copy/index.js');
        const offCtrl = disabledSandbox.GestureExtension.unblockCopy.createController({
            getConfig: () => ({ unblockCopy: { enabled: false } })
        });
        selCallsDisabled = 0;
        disabledPage.dispatch(disabledPage.body, 'keydown', { key: 'a', ctrlKey: true });
        disabledPage.dispatch(disabledPage.body, 'keydown', { key: 'c', ctrlKey: true });
        assert.equal(selCallsDisabled, 0, 'disabled unblockCopy must not call getSelection()');
        offCtrl.destroy();
        controller.destroy();
    });

    await runTest('unblockCopy: does not arm contextmenu probe or learn inside editable elements', () => {
        const page = createPage();
        page.document.addEventListener('contextmenu', (event) => event.preventDefault());
        page.startUnblockCopy();

        const input = page.addElement(page.body, 'input');
        const textarea = page.addElement(page.body, 'textarea');
        const editableDiv = page.addElement(page.body, 'div');
        editableDiv.isContentEditable = true;

        for (const el of [input, textarea, editableDiv]) {
            const obsBefore = page.mutationObservers.length;
            page.dispatch(el, 'contextmenu', { clientX: 10, clientY: 10 });
            assert.equal(page.mutationObservers.length, obsBefore, `must not arm contextmenu probe inside ${el.tagName}`);
            page.advance(500);
            assert.equal(page.isActive(), false, `must not learn contextmenu blocking inside ${el.tagName}`);
        }
    });

    await runTest('unblockCopy: reuses shared extensionUiGuard selectors instead of drifting hardcoded list', () => {
        const src = readSource('content/unblock-copy/index.js');
        assert.doesNotMatch(
            src,
            /#fvp-master-icon,\s*#fvp-menu,\s*#fvp-container/,
            'unblock-copy must reuse extensionUiGuard selectors instead of duplicating the list'
        );

        const env = createBaseEnv();
        env.load('shared/extension-ui-guard.js');
        env.load('content/unblock-copy/index.js');
        env.body.setAttribute('onselectstart', 'return false');
        const ctrl = env.sandbox.GestureExtension.unblockCopy.createController({
            getConfig: () => ({ unblockCopy: { enabled: true } })
        });
        const style = env.head.children.find((el) => el.tagName === 'STYLE');
        assert.ok(style, 'style injected for onselectstart');
        assert.match(style.textContent, /#gesture-ext-pager/, 'injected user-select style must include #gesture-ext-pager from extensionUiGuard');
        ctrl.destroy();
    });

    // --- content/google-search/index.js ---
    await runTest('googleSearch: re-clamps trigger and panel position on window resize', async () => {
        const env = createGoogleSearchEnv({ savedPos: { left: 1000, top: 600 }, innerWidth: 1200, innerHeight: 800 });
        const ctrl = env.feature.init({ getConfig: () => ({ googleSearch: { enabled: true } }) });
        await flushMicrotasks();

        const trigger = env.html.querySelector('.gesture-google-search-trigger');
        const panel = env.html.querySelector('.gesture-google-search-panel');
        assert.ok(trigger && panel, 'trigger and panel created');
        trigger._rect = { left: 1000, top: 600, right: 1036, bottom: 636, width: 36, height: 36 };
        panel.offsetWidth = 220;
        panel.offsetHeight = 300;
        // Open panel via keyboard native click (detail === 0).
        trigger.emit('click', makeEvent({ detail: 0, target: trigger }));

        // Shrink viewport and emit resize.
        env.sandbox.innerWidth = 400;
        env.sandbox.innerHeight = 300;
        trigger._rect = { left: 356, top: 256, right: 392, bottom: 292, width: 36, height: 36 };
        env.emit('resize', makeEvent({}));

        const tLeft = parseFloat(trigger.style.left);
        const tTop = parseFloat(trigger.style.top);
        const pLeft = parseFloat(panel.style.left);
        const pTop = parseFloat(panel.style.top);
        assert.ok(tLeft >= 8 && tLeft <= 400 - 36 - 8, `trigger left must be re-clamped on resize, got ${trigger.style.left}`);
        assert.ok(tTop >= 8 && tTop <= 300 - 36 - 8, `trigger top must be re-clamped on resize, got ${trigger.style.top}`);
        assert.ok(pLeft >= 8 && pLeft <= 400 - 220 - 8, `panel left must be re-clamped on resize, got ${panel.style.left}`);
        assert.equal(pTop, 8, `panel top must be re-clamped to margin=8 when panelHeight>=viewport, got ${panel.style.top}`);

        ctrl.destroy();
        assert.equal((env.listeners.resize || []).length, 0, 'destroy() must remove resize listener');
    });

    await runTest('googleSearch: falls back to default finite coords when stored position is NaN or invalid', async () => {
        for (const badPos of [{ left: NaN, top: 'abc' }, null]) {
            const env = createGoogleSearchEnv({ savedPos: badPos });
            const ctrl = env.feature.init({ getConfig: () => ({ googleSearch: { enabled: true } }) });
            await flushMicrotasks();
            const trigger = env.html.querySelector('.gesture-google-search-trigger');
            assert.equal(trigger.style.left, '160px', `expected default left 160px for ${JSON.stringify(badPos)}, got ${trigger.style.left}`);
            assert.equal(trigger.style.top, '130px', `expected default top 130px for ${JSON.stringify(badPos)}, got ${trigger.style.top}`);
            ctrl.destroy();
        }
    });

    await runTest('googleSearch: applyFileFilter removes -filetype:pdf cleanly without orphan hyphen', async () => {
        const env = createGoogleSearchEnv({ href: 'https://www.google.com/search?q=cancer%20-filetype%3Apdf%20staging' });
        const ctrl = env.feature.init({ getConfig: () => ({ googleSearch: { enabled: true } }) });
        await flushMicrotasks();
        const panel = env.html.querySelector('.gesture-google-search-panel');
        const docBtn = panel.querySelectorAll('button').find((btn) => btn.textContent === 'DOC');
        assert.ok(docBtn, 'DOC filter button exists');
        docBtn.emit('click', makeEvent({ target: docBtn }));
        assert.equal(env.assignedUrls.length, 1);
        const q = new URL(env.assignedUrls[0]).searchParams.get('q');
        assert.equal(q, 'cancer staging filetype:doc', `must strip leading minus cleanly, got q="${q}"`);
        ctrl.destroy();
    });

    await runTest('googleSearch: matches Google Search hosts without matching drive/news/mail subdomains', () => {
        const check = (href) => createGoogleSearchEnv({ href }).googleSearch.isGoogleSearchPage();
        assert.equal(check('https://www.google.com/search?q=test'), true);
        assert.equal(check('https://google.com/search?q=test'), true);
        assert.equal(check('https://www.google.com.vn/search?q=test'), true);
        assert.equal(check('https://www.google.co.uk/search?q=test'), true);
        assert.equal(check('https://drive.google.com/search?q=test'), false, 'drive.google.com/search must not match');
        assert.equal(check('https://news.google.com/search?q=test'), false, 'news.google.com/search must not match');
        assert.equal(check('https://mail.google.com/search?q=test'), false, 'mail.google.com/search must not match');
    });
};

if (require.main === module) {
    const assert = require('assert').strict;
    let failures = 0;
    const runTest = async (name, fn) => {
        try {
            await fn();
            console.log(`[PASSED] ${name}`);
        } catch (error) {
            failures += 1;
            console.error(`[FAILED] ${name}`);
            console.error(error.message || error);
        }
    };
    module.exports({ runTest, assert }).then(
        () => {
            console.log(failures ? `${failures} FAILED` : 'ALL PASSED');
            process.exit(failures ? 1 : 0);
        },
        (error) => {
            console.error(error);
            process.exit(1);
        }
    );
}
