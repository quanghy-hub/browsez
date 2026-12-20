// Regression tests cho các finding review của quick-search ui.js / session-manager.js:
// aria-label trên nút, focus vào/ra bubble, destroy + gate sync theo config, cleanup retry
// không cướp focus, bubble re-attach khi host bị trang xoá, dedupe khi selection không đổi,
// glyph astral-plane, long-press timer cũ, LRU favicon, reduced-motion/focus-visible,
// và selectionDelay = 0 hợp lệ. Harness DOM giả copy idiom từ quick-search-behavior.test.js.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const UI_FILES = ['shared/messaging.js', 'content/quick-search/constants.js', 'content/quick-search/ui.js', 'content/quick-search/session-manager.js'];

class FakeClassList {
    constructor(element) {
        this.element = element;
    }
    contains(name) {
        return this.element.className.split(/\s+/).includes(name);
    }
}

const setConnectedDeep = (node, value) => {
    node.isConnected = value;
    (node.children || []).forEach((child) => setConnectedDeep(child, value));
    if (node.shadowRoot) setConnectedDeep(node.shadowRoot, value);
};

class FakeElement {
    constructor(tagName) {
        this.tagName = String(tagName).toUpperCase();
        this.nodeType = 1;
        this.className = '';
        this.classList = new FakeClassList(this);
        this.children = [];
        this.parentElement = null;
        this.style = {};
        this.offsetWidth = 100;
        this.offsetHeight = 40;
        this.isConnected = true;
        this.blurCount = 0;
        this.focusCount = 0;
        this.attributes = {};
        this.listeners = {};
        this.ownerDocument = null;
        this.textContent = '';
    }
    get childNodes() {
        return this.children;
    }
    appendChild(child) {
        child.parentElement = this;
        this.children.push(child);
        setConnectedDeep(child, true);
        return child;
    }
    append(...nodes) {
        nodes.forEach((node) => this.appendChild(node));
    }
    replaceChildren() {
        this.children = [];
    }
    replaceWith(node) {
        const siblings = this.parentElement.children;
        siblings[siblings.indexOf(this)] = node;
        node.parentElement = this.parentElement;
        this.parentElement = null;
    }
    remove() {
        if (this.parentElement) {
            this.parentElement.children = this.parentElement.children.filter((node) => node !== this);
            this.parentElement = null;
        }
        setConnectedDeep(this, false);
    }
    attachShadow() {
        this.shadowRoot = new FakeElement('shadow-root');
        this.shadowRoot.host = this;
        return this.shadowRoot;
    }
    contains(node) {
        if (node === this) return true;
        return this.children.some((child) => child.contains(node));
    }
    setAttribute(name, value) {
        this.attributes[name] = String(value);
    }
    getAttribute(name) {
        return name in this.attributes ? this.attributes[name] : null;
    }
    addEventListener(type, fn) {
        (this.listeners[type] = this.listeners[type] || []).push(fn);
    }
    focus() {
        this.focusCount += 1;
        if (this.ownerDocument) this.ownerDocument.activeElement = this;
    }
    blur() {
        this.blurCount += 1;
        if (this.ownerDocument && this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = null;
    }
    getBoundingClientRect() {
        return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
    }
}

class FakeInput extends FakeElement {
    constructor() {
        super('input');
        this.selectionStart = 0;
        this.selectionEnd = 0;
    }
    setSelectionRange(start, end) {
        this.selectionStart = start;
        this.selectionEnd = end;
    }
}
class FakeImage extends FakeElement {
    constructor() {
        super('img');
    }
}

const createFakeTimers = () => {
    let now = 0;
    let nextId = 1;
    let pending = [];
    return {
        setTimeout(fn, ms = 0) {
            const id = nextId;
            nextId += 1;
            pending.push({ id, fn, at: now + Number(ms) });
            return id;
        },
        clearTimeout(id) {
            pending = pending.filter((timer) => timer.id !== id);
        },
        advance(ms) {
            const target = now + ms;
            let due;
            while ((due = pending.filter((t) => t.at <= target).sort((a, b) => a.at - b.at || a.id - b.id)[0])) {
                pending = pending.filter((timer) => timer !== due);
                now = due.at;
                due.fn();
            }
            now = target;
        }
    };
};

const createEnv = ({ replies = {} } = {}) => {
    const created = [];
    const timers = createFakeTimers();
    const document = {
        body: new FakeElement('body'),
        documentElement: new FakeElement('html'),
        activeElement: null,
        createElement(tagName) {
            const element = new FakeElement(tagName);
            element.ownerDocument = document;
            created.push(element);
            return element;
        },
        elementsFromPoint: () => []
    };
    document.body.ownerDocument = document;
    document.documentElement.ownerDocument = document;
    const sandbox = {
        Node: { TEXT_NODE: 3, ELEMENT_NODE: 1 },
        Element: FakeElement,
        HTMLElement: FakeElement,
        HTMLImageElement: FakeImage,
        HTMLInputElement: FakeInput,
        HTMLTextAreaElement: FakeElement,
        navigator: { userAgent: 'Mozilla/5.0 (Macintosh)' },
        location: { hostname: 'victim.test', href: 'https://victim.test/page' },
        innerWidth: 1024,
        innerHeight: 768,
        setTimeout: timers.setTimeout,
        clearTimeout: timers.clearTimeout,
        document,
        chrome: {
            runtime: {
                lastError: undefined,
                sendMessage(message, callback) {
                    const reply = replies[message.type];
                    callback(reply ? reply(message.payload) : undefined);
                }
            }
        },
        GestureExtension: { shared: {} }
    };
    sandbox.globalThis = sandbox;
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    return { sandbox, created, timers, document };
};

const loadFiles = (sandbox, files = UI_FILES) => {
    files.forEach((relativePath) => {
        vm.runInContext(fs.readFileSync(path.join(ROOT, relativePath), 'utf8'), sandbox, { filename: relativePath });
    });
};

const flush = () => new Promise((resolve) => setImmediate(resolve));

const findButtons = (bubble) => bubble.children[0].children;

const createManager = (env, { config = { enabled: true, imageSearchEnabled: true }, snapshot = null } = {}) => {
    const { quickSearch } = env.sandbox.GestureExtension;
    const calls = { showText: [], showImage: [], hideText: 0, hideImage: 0, repositionText: 0, repositionImage: 0 };
    const manager = quickSearch.createSessionManager({
        CONFIG: quickSearch.CONFIG,
        IS_ANDROID: false,
        getFeatureConfig: () => config,
        textSessionApi: { getSelectionSnapshot: () => snapshot },
        imageSessionApi: {
            isSearchableImage: () => true,
            resolveImageUrl: () => 'https://cdn.test/cat.jpg',
            getImageAnchor: () => ({ x: 40, y: 50 })
        },
        selectionCore: { isEditableTarget: () => false },
        bubbleManager: {
            hideTextBubble: () => {
                calls.hideText += 1;
            },
            hideImageBubble: () => {
                calls.hideImage += 1;
            },
            getTextBubble: () => ({
                reposition: () => {
                    calls.repositionText += 1;
                }
            }),
            getImageBubble: () => ({
                reposition: () => {
                    calls.repositionImage += 1;
                }
            })
        },
        actionMenu: {
            showTextActions: (session) => calls.showText.push(session),
            showImageActions: (session) => calls.showImage.push(session)
        }
    });
    return { manager, calls };
};

module.exports = async ({ runTest, assert }) => {
    await runTest('ui: nút có aria-label từ title/label thay vì chỉ title (img alt rỗng/glyph 1 ký tự)', async () => {
        const env = createEnv();
        loadFiles(env.sandbox);
        const bubble = env.sandbox.GestureExtension.quickSearch.ui.createBubble('text');
        bubble.show(
            [
                { label: 'Copy', title: 'Copy text', glyph: '⧉', onClick() {} },
                { label: 'Google', badge: 'G', color: '#4285f4', onClick() {} }
            ],
            10,
            10,
            5
        );
        const buttons = findButtons(bubble.bubble);
        assert.equal(buttons[0].getAttribute('aria-label'), 'Copy text');
        assert.equal(buttons[1].getAttribute('aria-label'), 'Google');
    });

    await runTest('ui: show() focus nút đầu, hide() khôi phục phần tử focus trước đó', async () => {
        const env = createEnv();
        loadFiles(env.sandbox);
        const doc = env.document;
        const before = doc.createElement('button');
        before.focus();
        const bubble = env.sandbox.GestureExtension.quickSearch.ui.createBubble('text');
        bubble.show([{ label: 'Copy', title: 'Copy', glyph: 'C', onClick() {} }], 10, 10, 5);
        const firstButton = findButtons(bubble.bubble)[0];
        assert.equal(doc.activeElement, firstButton, 'show phải chuyển focus vào nút đầu');
        bubble.hide();
        assert.equal(doc.activeElement, before, 'hide phải khôi phục focus trước đó');
    });

    await runTest('ui: per-bubble remove() gỡ bubble khỏi layer', async () => {
        const env = createEnv();
        loadFiles(env.sandbox);
        const bubble = env.sandbox.GestureExtension.quickSearch.ui.createBubble('text');
        bubble.show([{ label: 'Copy', glyph: 'C', onClick() {} }], 10, 10, 5);
        assert.equal(bubble.bubble.isConnected, true);
        bubble.remove();
        assert.equal(bubble.bubble.isConnected, false);
        assert.equal(bubble.bubble.parentElement, null);
    });

    await runTest('ui: show() re-ensure root và re-append bubble khi host bị trang xoá', async () => {
        const env = createEnv();
        loadFiles(env.sandbox);
        const ui = env.sandbox.GestureExtension.quickSearch.ui;
        const bubble = ui.createBubble('text');
        bubble.show([{ label: 'Copy', glyph: 'C', onClick() {} }], 10, 10, 5);
        const host = env.created.find((element) => element.id === 'gesture-quick-search-ui-host');
        host.remove();
        assert.equal(bubble.bubble.isConnected, false, 'host bị xoá thì bubble detached');
        bubble.show([{ label: 'Copy', glyph: 'C', onClick() {} }], 20, 20, 5);
        assert.equal(bubble.bubble.isConnected, true, 'show lại phải gắn bubble vào root mới');
        assert.ok(env.document.documentElement.children.includes(bubble.bubble.parentElement?.parentElement?.host || bubble.bubble.parentElement));
    });

    await runTest('ui: show() không rebuild nút khi items + vị trí không đổi', async () => {
        const env = createEnv();
        loadFiles(env.sandbox);
        const bubble = env.sandbox.GestureExtension.quickSearch.ui.createBubble('text');
        const items = [{ label: 'Copy', title: 'Copy', glyph: 'C', onClick() {} }];
        bubble.show(items, 10, 10, 5);
        const first = findButtons(bubble.bubble)[0];
        bubble.show(items.map((item) => ({ ...item })), 10, 10, 5);
        assert.equal(findButtons(bubble.bubble)[0], first, 'items/vị trí như cũ thì giữ nguyên nút');
        bubble.show(items, 99, 10, 5);
        assert.notEqual(findButtons(bubble.bubble)[0], first, 'đổi vị trí thì rebuild');
    });

    await runTest('ui: glyph fallback lặp theo code point, không tách cặp surrogate của emoji astral', async () => {
        const env = createEnv();
        loadFiles(env.sandbox);
        const bubble = env.sandbox.GestureExtension.quickSearch.ui.createBubble('text');
        bubble.show([{ label: '😀 Smile', glyph: '😀x', onClick() {} }], 10, 10, 5);
        const glyph = findButtons(bubble.bubble)[0].children[0];
        assert.equal(glyph.textContent, '😀');
    });

    await runTest('ui: favicon cache có trần LRU ~64 — domain cũ nhất bị evict và fetch lại khi hiện lại', async () => {
        const requested = [];
        const env = createEnv({
            replies: {
                'gesture-ext/fetch-image-data-url': (payload) => {
                    requested.push(payload.url);
                    return { ok: true, dataUrl: 'data:image/png;base64,AAAA' };
                }
            }
        });
        loadFiles(env.sandbox);
        const ui = env.sandbox.GestureExtension.quickSearch.ui;
        const items = Array.from({ length: 70 }, (_, i) => ({
            label: `D${i}`,
            domain: `d${i}.test`,
            badge: 'D',
            color: '#000000',
            onClick() {}
        }));
        ui.createBubble('text').show(items, 10, 10, 5);
        await flush();
        assert.equal(requested.length, 70);
        requested.length = 0;
        ui.createBubble('text').show([items[0]], 10, 10, 5);
        await flush();
        assert.equal(requested.length, 1, 'domain đầu đã bị evict khỏi cache nên phải fetch lại (cache không vô hạn)');
    });

    await runTest('ui: styles có prefers-reduced-motion tắt transition và focus-visible indicator', async () => {
        const source = fs.readFileSync(path.join(ROOT, 'content/quick-search/ui.js'), 'utf8');
        assert.match(source, /prefers-reduced-motion:\s*reduce/);
        assert.match(source, /:focus-visible/);
        assert.match(source, /transition:\s*none/);
    });

    await runTest('session: destroy() ẩn mọi bubble và null state', async () => {
        const env = createEnv();
        loadFiles(env.sandbox);
        const { manager, calls } = createManager(env, { snapshot: { text: 'hi', key: 'k1', x: 1, y: 2 } });
        manager.scheduleSelectionEvaluation(0);
        env.timers.advance(0);
        assert.equal(manager.getCurrentSelectionKey(), 'k1');
        manager.destroy();
        assert.ok(calls.hideText >= 1, 'destroy phải hide text bubble');
        assert.ok(calls.hideImage >= 1, 'destroy phải hide image bubble');
        assert.equal(manager.getCurrentSelectionKey(), '', 'destroy phải null textSession');
    });

    await runTest('session: syncText/Text+Image bị gate khi config tắt — không reposition, phải hide', async () => {
        const env = createEnv();
        loadFiles(env.sandbox);
        const config = { enabled: true, imageSearchEnabled: true };
        const snapshot = { text: 'hi', key: 'k1', x: 1, y: 2 };
        const { manager, calls } = createManager(env, { config, snapshot });
        manager.scheduleSelectionEvaluation(0);
        env.timers.advance(0);
        const image = new FakeImage();
        image.ownerDocument = env.document;
        manager.evaluateImageCandidate(image, null);
        assert.equal(calls.showText.length, 1);
        assert.equal(calls.showImage.length, 1);
        config.enabled = false;
        const hideTextBefore = calls.hideText;
        const hideImageBefore = calls.hideImage;
        manager.syncTextBubbleToSelection();
        manager.syncImageBubble();
        assert.ok(calls.hideText > hideTextBefore, 'config off: syncText phải hide');
        assert.ok(calls.hideImage > hideImageBefore, 'config off: syncImage phải hide');
        assert.equal(calls.repositionText, 0);
        assert.equal(calls.repositionImage, 0);
    });

    await runTest('session: cleanup retry không blur ô nhập khác / selection mới bắt đầu trong lúc chờ', async () => {
        const env = createEnv();
        loadFiles(env.sandbox);
        const { manager } = createManager(env);
        const doc = env.document;
        const first = new FakeInput();
        first.ownerDocument = doc;
        first.selectionStart = 2;
        first.selectionEnd = 5;
        doc.activeElement = first;
        manager.clearActiveSelection();
        assert.equal(first.blurCount, 1, 'ô đang focus lúc gọi thì bị blur ngay');
        // Người dùng tự focus ô khác và chọn chữ mới trong thời gian chờ retry.
        const second = new FakeInput();
        second.ownerDocument = doc;
        second.selectionStart = 1;
        second.selectionEnd = 3;
        doc.activeElement = second;
        env.timers.advance(1000);
        assert.equal(second.blurCount, 0, 'retry không được blur ô nhập mới focus');
        assert.deepEqual([second.selectionStart, second.selectionEnd], [1, 3], 'retry không được thu gọn selection của người dùng');
    });

    await runTest('session: updateTextSession dedupe — selection không đổi thì không gọi lại showTextActions', async () => {
        const env = createEnv();
        loadFiles(env.sandbox);
        const snapshot = { text: 'hi', key: 'k1', x: 1, y: 2 };
        const { manager, calls } = createManager(env, { snapshot });
        manager.scheduleSelectionEvaluation(0);
        env.timers.advance(0);
        manager.scheduleSelectionEvaluation(0);
        env.timers.advance(0);
        assert.equal(calls.showText.length, 1);
    });

    await runTest('session: selectionDelay=0 trong config được tôn trọng (không bị || 300 nuốt mất)', async () => {
        const env = createEnv();
        loadFiles(env.sandbox);
        const config = { enabled: true, imageSearchEnabled: true, selectionDelay: 0 };
        const snapshot = { text: 'hi', key: 'k1', x: 1, y: 2 };
        const { manager, calls } = createManager(env, { config, snapshot });
        manager.scheduleSelectionEvaluation();
        env.timers.advance(0);
        assert.equal(calls.showText.length, 1, 'delay 0 phải đánh giá ngay');
    });

    await runTest('session: setLongPressTimer huỷ timer trước đó — handler cũ không bắn sau khi thay candidate', async () => {
        const env = createEnv();
        loadFiles(env.sandbox);
        const { manager } = createManager(env);
        const fired = [];
        manager.setLongPressTimer(() => fired.push('old'), 100);
        manager.setLongPressTimer(() => fired.push('new'), 100);
        env.timers.advance(100);
        assert.deepEqual(fired, ['new']);
    });
};
