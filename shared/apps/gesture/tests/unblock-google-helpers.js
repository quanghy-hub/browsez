// Helpers dùng chung cho các test unblockCopy và googleSearch: fake DOM chạy trong vm sandbox,
// trang giả lập có timer/MutationObserver, và bộ nạp module thật từ dist.
// Listener giữ cờ capture, sự kiện đi từ window xuống target rồi nổi bọt trở lên, như trên browser.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');

const load = (sandbox, relativePath) => {
    vm.runInContext(fs.readFileSync(path.join(ROOT, relativePath), 'utf8'), sandbox, { filename: relativePath });
};

const isCapture = (options) => options === true || !!options?.capture;

// Only the selector forms the modules use: tag names, and [attr] or [attr="value"], comma-separated.
const matchesSelector = (node, selector) =>
    selector.split(',').some((part) => {
        const simple = part.trim();
        const attr = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(simple);
        if (attr) return node.attributes.has(attr[1]) && (attr[2] === undefined || node.attributes.get(attr[1]) === attr[2]);
        return node.tagName === simple.toUpperCase();
    });

class FakeNode {
    constructor() {
        this.parent = null;
        this.children = [];
        this.listeners = [];
    }

    append(child) {
        child.parent = this;
        this.children.push(child);
        return child;
    }

    appendChild(child) {
        return this.append(child);
    }

    addEventListener(type, fn, options) {
        this.listeners.push({ type, fn, capture: isCapture(options) });
    }

    removeEventListener(type, fn, options) {
        const capture = isCapture(options);
        this.listeners = this.listeners.filter((entry) => !(entry.type === type && entry.fn === fn && entry.capture === capture));
    }

    querySelector(selector) {
        return this.querySelectorAll(selector)[0] || null;
    }

    querySelectorAll(selector) {
        const found = [];
        const visit = (node) => {
            for (const child of node.children) {
                if (child.tagName && matchesSelector(child, selector)) found.push(child);
                visit(child);
            }
        };
        visit(this);
        return found;
    }
}

class FakeText extends FakeNode {
    constructor(data) {
        super();
        this.nodeType = 3;
        this.data = data;
    }

    get parentElement() {
        return this.parent;
    }
}

class FakeClassList {
    constructor() {
        this.names = new Set();
    }

    add(name) {
        this.names.add(name);
    }

    contains(name) {
        return this.names.has(name);
    }

    toggle(name, force) {
        const on = force === undefined ? !this.names.has(name) : !!force;
        if (on) this.names.add(name);
        else this.names.delete(name);
        return on;
    }
}

class FakeElement extends FakeNode {
    constructor(tagName) {
        super();
        this.tagName = tagName.toUpperCase();
        this.nodeType = 1;
        this.attributes = new Map();
        this.classList = new FakeClassList();
        this.isContentEditable = false;
        this.textContent = '';
    }

    get parentElement() {
        return this.parent instanceof FakeElement ? this.parent : null;
    }

    closest(selector) {
        for (let node = this; node instanceof FakeElement; node = node.parent) {
            if (matchesSelector(node, selector)) return node;
        }
        return null;
    }

    hasAttribute(name) {
        return this.attributes.has(name);
    }

    removeAttribute(name) {
        this.attributes.delete(name);
    }

    setAttribute(name, value) {
        this.attributes.set(name, String(value));
    }
}

class FakeDocument extends FakeNode {
    constructor(win) {
        super();
        this.parent = win;
        this.readyState = 'complete';
        this.documentElement = this.append(new FakeElement('html'));
        this.head = this.documentElement.append(new FakeElement('head'));
        this.body = this.documentElement.append(new FakeElement('body'));
    }

    createElement(tagName) {
        return new FakeElement(tagName);
    }

    createRange() {
        return {
            node: null,
            selectNodeContents(node) {
                this.node = node;
            }
        };
    }

    // The module appends a fresh style element when it needs one, so no lookup is ever answered.
    getElementById() {
        return null;
    }
}

class FakeSelection {
    constructor() {
        this.text = '';
        this.ranges = [];
    }

    toString() {
        return this.text;
    }

    removeAllRanges() {
        this.ranges = [];
    }

    addRange(range) {
        this.ranges.push(range);
    }
}

class FakeWindow extends FakeNode {
    constructor(href) {
        super();
        const url = new URL(href);
        this.location = { href, protocol: url.protocol, hostname: url.hostname, pathname: url.pathname };
        this.innerWidth = 1200;
        this.innerHeight = 800;
        this.selection = new FakeSelection();
    }

    getSelection() {
        return this.selection;
    }
}

// Stands in for DataTransfer: getData returns whatever the page stored with setData.
const createClipboard = () => {
    const data = {};
    return {
        setData(type, value) {
            data[type] = value;
        },
        getData(type) {
            return data[type] || '';
        }
    };
};

// One page: window → document → html → body, fake timers, and the helpers the module calls.
const createPage = ({ selectionText = '' } = {}) => {
    const win = new FakeWindow('https://victim.test/article');
    const document = new FakeDocument(win);
    win.selection.text = selectionText;
    const state = { now: 0, nextTimerId: 1, extensionUi: false };
    const timers = [];
    const mutationObservers = [];
    const copied = [];
    const toasts = [];

    const schedule = (fn, ms = 0) => {
        const id = state.nextTimerId;
        state.nextTimerId += 1;
        timers.push({ id, due: state.now + ms, fn });
        return id;
    };
    const cancel = (id) => {
        const index = timers.findIndex((timer) => timer.id === id);
        if (index >= 0) timers.splice(index, 1);
    };
    const nextDue = (until) => timers.filter((timer) => timer.due <= until).sort((a, b) => a.due - b.due)[0];
    // Runs the timers that come due, in order, then moves the clock on.
    const advance = (ms) => {
        const until = state.now + ms;
        for (let due = nextDue(until); due; due = nextDue(until)) {
            timers.splice(timers.indexOf(due), 1);
            state.now = due.due;
            due.fn();
        }
        state.now = until;
    };

    const ext = {
        features: {},
        shared: {
            domUtils: {
                copyText: async (text) => {
                    copied.push(text);
                }
            },
            toastCore: {
                createToast: (message, x, y, duration) => {
                    toasts.push({ message, x, y, duration });
                }
            }
        }
    };

    const sandbox = {
        URL,
        setTimeout: schedule,
        clearTimeout: cancel,
        MutationObserver: class {
            constructor(callback) {
                this.callback = callback;
                this.connected = false;
                mutationObservers.push(this);
            }

            observe() {
                this.connected = true;
            }

            disconnect() {
                this.connected = false;
            }
        },
        Element: FakeElement,
        Document: FakeDocument,
        Window: FakeWindow,
        getComputedStyle: () => ({ userSelect: 'auto' }),
        window: win,
        document,
        GestureExtension: ext
    };
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    load(sandbox, 'shared/extension-ui-guard.js');
    ext.shared.extensionUiGuard = {
        ...ext.shared.extensionUiGuard,
        isExtensionUiTarget: () => state.extensionUi
    };

    // The page changes its DOM: each connected observer gets a record, as it would after the handler returns.
    const mutateDom = () => {
        mutationObservers
            .filter((observer) => observer.connected)
            .forEach((observer) => observer.callback([{ type: 'childList', addedNodes: [] }], observer));
    };

    // Event flow as in a browser: capture from window down to the target, then bubble back up.
    const dispatch = (target, type, init = {}) => {
        const event = {
            type,
            target,
            key: '',
            ctrlKey: false,
            metaKey: false,
            altKey: false,
            clientX: 0,
            clientY: 0,
            defaultPrevented: false,
            immediateStopped: false,
            propagationStopped: false,
            ...init,
            preventDefault() {
                this.defaultPrevented = true;
            },
            stopPropagation() {
                this.propagationStopped = true;
            },
            stopImmediatePropagation() {
                this.propagationStopped = true;
                this.immediateStopped = true;
            }
        };
        const path = [];
        for (let node = target; node; node = node.parent) path.push(node);
        event.composedPath = () => path;
        const steps = [...[...path].reverse().map((node) => ({ node, capture: true })), ...path.map((node) => ({ node, capture: false }))];
        for (const { node, capture } of steps) {
            for (const entry of node.listeners.filter((item) => item.type === type && item.capture === capture)) {
                entry.fn.call(node, event);
                if (event.immediateStopped) return event;
            }
            if (event.propagationStopped) break;
        }
        return event;
    };

    const addElement = (parent, tagName, text = '') => {
        const node = parent.append(new FakeElement(tagName));
        node.textContent = text;
        return node;
    };

    const startUnblockCopy = () => {
        load(sandbox, 'content/unblock-copy/index.js');
        return sandbox.GestureExtension.unblockCopy.createController({
            getConfig: () => ({ unblockCopy: { enabled: true } })
        });
    };

    return {
        win,
        document,
        body: document.body,
        state,
        copied,
        toasts,
        mutationObservers,
        dispatch,
        advance,
        after: (ms, fn) => schedule(fn, ms),
        mutateDom,
        addElement,
        startUnblockCopy,
        isActive: () => document.documentElement.classList.contains('gesture-unblock-copy')
    };
};

// A page whose contextmenu handler cancels the event, and optionally draws its own menu.
const rightClickPage = (drawMenu = () => {}) => {
    const page = createPage();
    const calls = { count: 0 };
    page.document.addEventListener('contextmenu', (event) => {
        calls.count += 1;
        event.preventDefault();
        drawMenu(page);
    });
    page.startUnblockCopy();
    return { page, calls };
};

// A page whose selectstart handler cancels every selection.
const selectstartPage = () => {
    const page = createPage();
    page.document.addEventListener('selectstart', (event) => event.preventDefault());
    page.startUnblockCopy();
    return page;
};

module.exports = {
    load,
    FakeText,
    createClipboard,
    createPage,
    rightClickPage,
    selectstartPage
};
