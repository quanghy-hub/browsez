// Behaviour tests for content-script hardening (video-floating bridges, unblock-copy,
// touch seek, desktop gestures). Each test loads the real modules into a fresh VM
// sandbox backed by a tiny fake DOM, so no browser is needed.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');

class FakeEventTarget {
    constructor() {
        this.listeners = {};
    }

    addEventListener(type, fn, options) {
        (this.listeners[type] = this.listeners[type] || []).push({
            fn,
            passive: typeof options === 'object' && options !== null ? options.passive : undefined
        });
    }

    removeEventListener(type, fn) {
        this.listeners[type] = (this.listeners[type] || []).filter((entry) => entry.fn !== fn);
    }

    emit(type, event) {
        for (const entry of [...(this.listeners[type] || [])]) {
            entry.fn.call(this, event);
            if (event && event.immediateStopped) break;
        }
    }

    hasListener(type) {
        return (this.listeners[type] || []).length > 0;
    }
}

class FakeClassList {
    constructor() {
        this.set = new Set();
    }
    add(name) {
        this.set.add(name);
    }
    remove(name) {
        this.set.delete(name);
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

class FakeElement extends FakeEventTarget {
    constructor(tagName) {
        super();
        this.tagName = String(tagName).toUpperCase();
        this.nodeName = this.tagName;
        this.nodeType = 1;
        this.children = [];
        this.style = {};
        this.attrs = new Map();
        this.classList = new FakeClassList();
        this.className = '';
        this.text = '';
        this.parsedMarkup = null;
        this.parentNode = null;
        this.id = '';
        this.rect = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
    }

    get textContent() {
        return this.children.length ? this.children.map((child) => child.textContent).join('') : this.text;
    }

    set textContent(value) {
        this.children = [];
        this.text = String(value);
    }

    set innerHTML(value) {
        this.children = [];
        this.text = '';
        this.parsedMarkup = /<[a-z!/]/i.test(String(value)) ? String(value) : null;
    }

    get innerHTML() {
        return this.parsedMarkup || this.text;
    }

    get isConnected() {
        return true;
    }

    get firstElementChild() {
        return this.children[0] || null;
    }

    appendChild(child) {
        child.parentNode = this;
        this.children.push(child);
        return child;
    }

    append(...children) {
        children.forEach((child) => this.appendChild(child));
    }

    replaceChildren(...children) {
        this.children = [];
        this.text = '';
        children.forEach((child) => this.appendChild(child));
    }

    setAttribute(name, value) {
        this.attrs.set(name, String(value));
    }

    getAttribute(name) {
        return this.attrs.has(name) ? this.attrs.get(name) : null;
    }

    hasAttribute(name) {
        return this.attrs.has(name);
    }

    removeAttribute(name) {
        this.attrs.delete(name);
    }

    contains(node) {
        for (let current = node; current; current = current.parentNode) {
            if (current === this) return true;
        }
        return false;
    }

    closest() {
        return null;
    }

    querySelector() {
        return null;
    }

    querySelectorAll() {
        return [];
    }

    getBoundingClientRect() {
        return this.rect;
    }

    insertBefore(child, before) {
        child.parentNode?.removeChild?.(child);
        child.parentNode = this;
        const index = before ? this.children.indexOf(before) : -1;
        if (index >= 0) this.children.splice(index, 0, child);
        else this.children.push(child);
        return child;
    }

    removeChild(child) {
        this.children = this.children.filter((node) => node !== child);
        child.parentNode = null;
        return child;
    }

    remove() {
        this.parentNode?.removeChild(this);
    }
}

// Inline style with the CSSStyleDeclaration methods the iframe agent uses.
class FakeStyle {
    constructor(initial = {}) {
        this.props = new Map(Object.entries(initial).map(([name, value]) => [name, { value, priority: '' }]));
    }
    getPropertyValue(name) {
        return this.props.get(name)?.value || '';
    }
    getPropertyPriority(name) {
        return this.props.get(name)?.priority || '';
    }
    setProperty(name, value, priority = '') {
        this.props.set(name, { value, priority });
    }
    removeProperty(name) {
        this.props.delete(name);
    }
}

class FakeDocument extends FakeEventTarget {
    constructor() {
        super();
        this.readyState = 'complete';
        this.hidden = false;
        this.documentElement = new FakeElement('html');
        this.body = new FakeElement('body');
        this.head = new FakeElement('head');
        this.byId = new Map();
    }

    createElement(tagName) {
        return new FakeElement(tagName);
    }

    getElementById(id) {
        return this.byId.get(id) || null;
    }

    querySelector() {
        return null;
    }

    querySelectorAll() {
        return [];
    }
}

const createSandbox = (extra = {}) => {
    const document = new FakeDocument();
    const memory = {};
    const sandbox = {
        console: { log() {}, warn() {}, error() {} },
        setTimeout,
        clearTimeout,
        setInterval: () => 0,
        clearInterval: () => {},
        URL,
        Uint8Array,
        crypto: globalThis.crypto,
        performance: {
            now: (() => {
                let now = 0;
                return () => (now += 100);
            })()
        },
        Element: FakeElement,
        HTMLElement: FakeElement,
        Document: FakeDocument,
        Window: class {},
        CustomEvent: class {
            constructor(type, init = {}) {
                this.type = type;
                this.detail = init.detail;
            }
        },
        MutationObserver: class {
            observe() {}
            disconnect() {}
        },
        getComputedStyle: () => ({ userSelect: 'auto' }),
        location: { href: 'https://victim.test/page', origin: 'https://victim.test', hostname: 'victim.test', host: 'victim.test' },
        document,
        GestureExtension: {
            shared: {
                storage: {
                    getLocal: async (keys) => Object.fromEntries(keys.filter((key) => key in memory).map((key) => [key, memory[key]])),
                    setLocal: async (payload) => {
                        Object.assign(memory, payload);
                    },
                    removeLocal: async (keys) => {
                        (Array.isArray(keys) ? keys : [keys]).forEach((key) => {
                            delete memory[key];
                        });
                    }
                },
                runtime: { isHttpPage: () => true, isHtmlDocument: () => true }
            },
            features: {}
        },
        posted: [],
        ...extra
    };
    sandbox.globalThis = sandbox;
    sandbox.window = sandbox;
    sandbox.top = sandbox;
    sandbox.parent = sandbox;
    sandbox.postMessage = (message, targetOrigin) => sandbox.posted.push({ message, targetOrigin });
    const target = new FakeEventTarget();
    sandbox.listeners = target.listeners;
    sandbox.addEventListener = target.addEventListener.bind(target);
    sandbox.removeEventListener = target.removeEventListener.bind(target);
    sandbox.emit = target.emit.bind(target);
    sandbox.dispatchEvent = (event) => {
        target.emit(event.type, event);
        return true;
    };
    vm.createContext(sandbox);
    sandbox.memory = memory;
    return sandbox;
};

// Các file tách từ một IIFE duy nhất (page-api/dom): bundle nối chúng thành một script
// chung scope, nên test cũng phải nối lại rồi chạy một lần thay vì chạy từng mảnh.
const SPLIT_BUNDLES = {
    'content/video-floating/page-api.js': [
        'content/video-floating/page-api-meter.js',
        'content/video-floating/page-api-quality.js',
        'content/video-floating/page-api-guards.js',
        'content/video-floating/page-api-seek.js',
        'content/video-floating/page-api.js'
    ],
    'content/youtube-subtitles/dom.js': [
        'content/youtube-subtitles/dom-positioning.js',
        'content/youtube-subtitles/dom-controls.js',
        'content/youtube-subtitles/dom.js',
        'content/youtube-subtitles/dom-drag.js'
    ]
};

const load = (sandbox, relativePath) => {
    const files = SPLIT_BUNDLES[relativePath] || [relativePath];
    const code = files.map((file) => fs.readFileSync(path.join(ROOT, file), 'utf8')).join('\n');
    vm.runInContext(code, sandbox, { filename: relativePath });
};

// Modules compare `event.source` with the global `window`, which inside a vm context is the
// context's global proxy, not the outer sandbox object. Same-window messages must use this.
const pageWindow = (sandbox) => vm.runInContext('window', sandbox);

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Extension messaging as the frame channel sees it: content-script sends are recorded, and `deliver`
// plays the background's relay into this frame's runtime listeners.
const installFakeChrome = (sandbox) => {
    const runtimeListeners = [];
    const sent = [];
    const tabSends = [];
    sandbox.chrome = {
        runtime: {
            onMessage: {
                addListener: (fn) => runtimeListeners.push(fn),
                removeListener: (fn) => {
                    const index = runtimeListeners.indexOf(fn);
                    if (index >= 0) runtimeListeners.splice(index, 1);
                }
            },
            sendMessage: (message) => {
                sent.push(message);
                return Promise.resolve({ ok: true });
            }
        },
        tabs: {
            sendMessage: (...args) => {
                tabSends.push(args);
                return Promise.resolve();
            }
        }
    };
    const deliver = (to, from, data) =>
        [...runtimeListeners].forEach((fn) => fn({ type: 'gesture-ext/fvp-relay-deliver', to, from, data }));
    const relayed = () => sent.filter((message) => message.type === 'gesture-ext/fvp-relay');
    return { sent, tabSends, deliver, relayed };
};

const TOP_KEY = 'a'.repeat(32);
const PLAYER_KEY = 'd'.repeat(32);

// Hằng dùng chung của các test hardening content script.
const XSS_LABEL = '<img src=x onerror=alert(1)>';

module.exports = {
    ROOT,
    FakeEventTarget,
    FakeClassList,
    FakeElement,
    FakeStyle,
    FakeDocument,
    createSandbox,
    load,
    pageWindow,
    flush,
    wait,
    installFakeChrome,
    TOP_KEY,
    PLAYER_KEY,
    XSS_LABEL
};
