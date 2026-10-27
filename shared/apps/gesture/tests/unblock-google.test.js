// Behaviour tests for outcome-based copy unblocking (content/unblock-copy) and the Google Search helpers
// (content/google-search). The real modules run in a vm sandbox over a small fake DOM. Listeners keep their
// capture flag, and events go down from window to the target and back up, as in a browser.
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
            extensionUiGuard: { isExtensionUiTarget: () => state.extensionUi },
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
    vm.createContext(sandbox);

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

// content/google-search reads window.location when called, and the floating helper once at load.
const loadGoogleSearch = (href) => {
    const url = new URL(href);
    const sandbox = {
        URL,
        window: { location: { href, protocol: url.protocol, hostname: url.hostname, pathname: url.pathname } },
        GestureExtension: {
            features: {},
            shared: {
                floatingCore: { createPositionStorage: () => ({ load: async () => ({}), save() {} }) }
            }
        }
    };
    vm.createContext(sandbox);
    load(sandbox, 'content/google-search/index.js');
    return sandbox.GestureExtension.googleSearch;
};

module.exports = async ({ runTest, assert }) => {
    await runTest('unblockCopy: copy bị trang huỷ mà không đặt dữ liệu clipboard → mở khoá và tự copy vùng chọn', () => {
        const page = createPage({ selectionText: 'đoạn văn cần copy' });
        let pageCopies = 0;
        page.document.addEventListener('copy', (event) => {
            pageCopies += 1;
            event.preventDefault();
        });
        page.startUnblockCopy();

        page.dispatch(page.body, 'copy', { clipboardData: createClipboard() });
        assert.deepEqual(page.copied, ['đoạn văn cần copy'], 'the script copies what the page refused to copy');
        assert.equal(page.isActive(), true);
        assert.deepEqual(page.toasts, [{ message: 'Đã mở khoá copy trên trang này', x: 600, y: 400, duration: 1600 }]);

        const next = page.dispatch(page.body, 'copy', { clipboardData: createClipboard() });
        assert.equal(next.immediateStopped, true, 'the next copy is stopped before it reaches the page blocker');
        assert.equal(pageCopies, 1);
        assert.deepEqual(page.copied, ['đoạn văn cần copy']);
    });

    await runTest('unblockCopy: chặn đã phát hiện qua hành vi vẫn giữ sau sự kiện load và khi đổi config', () => {
        const page = createPage({ selectionText: 'đoạn văn cần copy' });
        let pageCopies = 0;
        page.document.addEventListener('copy', (event) => {
            pageCopies += 1;
            event.preventDefault();
        });
        const controller = page.startUnblockCopy();
        page.dispatch(page.body, 'copy', { clipboardData: createClipboard() });
        assert.equal(page.isActive(), true);

        controller.onConfigChange();
        const next = page.dispatch(page.body, 'copy', { clipboardData: createClipboard() });
        assert.equal(next.immediateStopped, true, 'an unrelated config change does not forget the blocker');
        assert.equal(pageCopies, 1);
    });

    await runTest('unblockCopy: trang tự đặt dữ liệu clipboard khi huỷ copy (Docs, "đọc thêm") → không mở khoá', () => {
        const page = createPage({ selectionText: 'đoạn văn' });
        let pageCopies = 0;
        page.document.addEventListener('copy', (event) => {
            pageCopies += 1;
            event.clipboardData.setData('text/plain', 'đoạn văn\n\nĐọc thêm: https://victim.test');
            event.preventDefault();
        });
        page.startUnblockCopy();

        page.dispatch(page.body, 'copy', { clipboardData: createClipboard() });
        const next = page.dispatch(page.body, 'copy', { clipboardData: createClipboard() });
        assert.equal(page.isActive(), false);
        assert.deepEqual(page.copied, []);
        assert.deepEqual(page.toasts, []);
        assert.equal(next.immediateStopped, false);
        assert.equal(pageCopies, 2, 'the page keeps its own copy handler');
    });

    await runTest('unblockCopy: Ctrl+C bị huỷ ở keydown → copy vùng chọn; trong ô nhập liệu thì bỏ qua', () => {
        const page = createPage({ selectionText: 'chữ được chọn' });
        let pageKeys = 0;
        page.document.addEventListener('keydown', (event) => {
            if (!event.ctrlKey || event.key !== 'c') return;
            pageKeys += 1;
            event.preventDefault();
        });
        page.startUnblockCopy();

        page.dispatch(page.body, 'pointermove', { clientX: 300, clientY: 220 });
        page.dispatch(page.body, 'keydown', { key: 'c', ctrlKey: true });
        assert.deepEqual(page.copied, ['chữ được chọn']);
        assert.deepEqual(page.toasts, [{ message: 'Đã mở khoá copy trên trang này', x: 300, y: 220, duration: 1600 }]);
        assert.equal(page.isActive(), true);

        const again = page.dispatch(page.body, 'keydown', { key: 'c', ctrlKey: true });
        assert.equal(again.immediateStopped, true, 'the next Ctrl+C is not blocked');
        assert.equal(pageKeys, 1);

        const field = createPage({ selectionText: 'chữ được chọn' });
        field.document.addEventListener('keydown', (event) => event.preventDefault());
        field.startUnblockCopy();
        const input = field.addElement(field.body, 'input');
        field.dispatch(input, 'keydown', { key: 'c', ctrlKey: true });
        assert.deepEqual(field.copied, []);
        assert.equal(field.isActive(), false, 'copy inside a text field is left to the page');
    });

    await runTest('unblockCopy: chuột phải bị huỷ và DOM đứng yên 300 ms → mở khoá; menu tự vẽ → không mở khoá', () => {
        const { page, calls } = rightClickPage();
        const first = page.dispatch(page.body, 'contextmenu', { clientX: 40, clientY: 90 });
        assert.equal(first.defaultPrevented, true);
        page.advance(299);
        assert.equal(page.isActive(), false, 'the probe waits the full 300 ms');
        page.advance(1);
        assert.equal(page.isActive(), true, 'a cancelled right-click with no DOM change is a pure blocker');
        assert.deepEqual(page.toasts, [{ message: 'Đã mở khoá chuột phải — bấm lại', x: 40, y: 90, duration: 2000 }]);

        const second = page.dispatch(page.body, 'contextmenu', { clientX: 40, clientY: 90 });
        assert.equal(second.immediateStopped, true, 'the next right-click reaches the native menu');
        assert.equal(calls.count, 1);

        const synchronous = rightClickPage((p) => p.mutateDom());
        synchronous.page.dispatch(synchronous.page.body, 'contextmenu');
        synchronous.page.advance(1000);
        assert.equal(synchronous.page.isActive(), false, 'a menu the handler draws synchronously is not unblocked');
        assert.deepEqual(synchronous.page.toasts, []);

        const late = rightClickPage((p) => p.after(100, () => p.mutateDom()));
        late.page.dispatch(late.page.body, 'contextmenu');
        late.page.advance(1000);
        assert.equal(late.page.isActive(), false, 'a menu that appears within 300 ms keeps the page as it is');
    });

    await runTest('unblockCopy: selectstart bị huỷ trên đoạn văn dài → mở khoá; trên button hoặc đoạn ngắn → không', () => {
        const LONG = 'Đoạn văn đủ dài để được coi là nội dung cần bôi đen.';

        const article = selectstartPage();
        const paragraph = article.addElement(article.body, 'p', LONG);
        article.dispatch(paragraph.append(new FakeText(LONG)), 'selectstart');
        assert.equal(article.isActive(), true);

        const button = selectstartPage();
        const label = button.addElement(button.body, 'button', LONG);
        button.dispatch(label.append(new FakeText(LONG)), 'selectstart');
        assert.equal(button.isActive(), false, 'buttons cancel selection on purpose');

        const short = selectstartPage();
        const tiny = short.addElement(short.body, 'p', 'Ngắn');
        short.dispatch(tiny.append(new FakeText('Ngắn')), 'selectstart');
        assert.equal(short.isActive(), false, 'short text is not a content block');
    });

    await runTest('unblockCopy: Ctrl+A bị huỷ ở keydown → script tự chọn toàn trang và mở khoá selectstart', () => {
        const page = createPage();
        page.document.addEventListener('keydown', (event) => {
            if (event.ctrlKey && event.key === 'a') event.preventDefault();
        });
        page.startUnblockCopy();

        page.dispatch(page.body, 'keydown', { key: 'a', ctrlKey: true });
        assert.equal(page.win.selection.ranges.length, 1);
        assert.equal(page.win.selection.ranges[0].node, page.body);
        assert.equal(page.isActive(), true);
    });

    await runTest('unblockCopy: sự kiện từ UI của extension bị bỏ qua', () => {
        const page = createPage({ selectionText: 'chữ' });
        page.document.addEventListener('copy', (event) => event.preventDefault());
        page.startUnblockCopy();
        page.state.extensionUi = true;

        page.dispatch(page.body, 'copy', { clipboardData: createClipboard() });
        assert.deepEqual(page.copied, []);
        assert.equal(page.isActive(), false);
    });

    await runTest('unblockCopy: destroy gỡ mọi listener và huỷ probe chuột phải đang chạy', () => {
        const page = createPage();
        page.document.addEventListener('contextmenu', (event) => event.preventDefault());
        const windowBefore = page.win.listeners.length;
        const documentBefore = page.document.listeners.length;
        const controller = page.startUnblockCopy();

        page.dispatch(page.body, 'contextmenu');
        assert.equal(
            page.mutationObservers.some((observer) => observer.connected),
            true,
            'the probe is running'
        );
        controller.destroy();
        assert.equal(
            page.mutationObservers.some((observer) => observer.connected),
            false,
            'the probe observer is disconnected'
        );
        page.advance(1000);
        assert.equal(page.isActive(), false, 'the probe timer was cleared');
        assert.deepEqual(page.toasts, []);
        assert.equal(page.win.listeners.length, windowBefore, 'every window listener the module added is removed');
        assert.equal(page.document.listeners.length, documentBefore, 'every document listener the module added is removed');
    });

    await runTest('googleSearch: chỉ nhận trang /search của google.com, không nhận /maps hay trang chủ', () => {
        const at = (href) => loadGoogleSearch(href);
        assert.equal(at('https://www.google.com/search?q=mèo').isGoogleSearchPage(), true);
        assert.equal(at('https://google.com/search?q=mèo').isGoogleSearchPage(), true);
        assert.equal(at('https://www.google.com/maps').isGoogleSearchPage(), false);
        assert.equal(at('https://www.google.com/').isGoogleSearchPage(), false);
        assert.equal(at('https://example.com/search?q=mèo').isGoogleSearchPage(), false);
    });

    await runTest('googleSearch: buildTimeFilterUrl thay qdr: cũ nhưng giữ li:1 và các tham số khác', () => {
        const { buildTimeFilterUrl } = loadGoogleSearch('https://www.google.com/search?q=m%C3%A8o');
        const href = 'https://www.google.com/search?q=m%C3%A8o&tbs=qdr:d,li:1';
        const tbsAfter = (unit, amount) => new URL(buildTimeFilterUrl(href, unit, amount)).searchParams.get('tbs');

        assert.equal(tbsAfter('w', 2), 'li:1,qdr:w2');
        assert.equal(tbsAfter('h', 1), 'li:1,qdr:h');
        assert.equal(new URL(buildTimeFilterUrl(href, 'y', 1)).searchParams.get('q'), 'mèo', 'other query params survive');
        assert.equal(
            new URL(buildTimeFilterUrl('https://www.google.com/search?q=x', 'm', 3)).searchParams.get('tbs'),
            'qdr:m3',
            'no stray comma when tbs was missing'
        );
    });
};
