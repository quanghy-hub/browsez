// TDD RED audit tests for Track C inline-translate and quick-search modules.
// Every test exercises real modules in an isolated VM sandbox with a lightweight fake DOM.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');

class FakeEventTarget {
    constructor() {
        this.listeners = {};
    }
    addEventListener(type, fn, options) {
        (this.listeners[type] = this.listeners[type] || []).push({ fn, options });
    }
    removeEventListener(type, fn) {
        this.listeners[type] = (this.listeners[type] || []).filter((entry) => entry.fn !== fn);
    }
    emit(type, event = {}) {
        for (const entry of [...(this.listeners[type] || [])]) entry.fn.call(this, event);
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
}

const createDom = () => {
    class FakeNode extends FakeEventTarget {}
    class FakeElement extends FakeNode {
        constructor(tagName) {
            super();
            this.tagName = String(tagName).toUpperCase();
            this.nodeType = 1;
            this.children = [];
            this.parentNode = null;
            this.style = {};
            this.dataset = {};
            this.attrs = new Map();
            this.classList = new FakeClassList();
            this.id = '';
            this.text = '';
            this.title = '';
            this.focusCount = 0;
            this.tabIndex = -1;
            this.ownerDocument = document;
        }
        set className(value) {
            this.classList = new FakeClassList();
            String(value)
                .split(/\s+/)
                .filter(Boolean)
                .forEach((name) => this.classList.add(name));
        }
        get className() {
            return [...this.classList.set].join(' ');
        }
        get textContent() {
            return this.children.length ? this.children.map((child) => child.textContent).join('') : this.text;
        }
        set textContent(value) {
            this.children = [];
            this.text = String(value);
        }
        get firstElementChild() {
            return this.children[0] || null;
        }
        get parentElement() {
            return this.parentNode instanceof FakeElement ? this.parentNode : null;
        }
        get childNodes() {
            return this.children;
        }
        get isConnected() {
            for (let node = this; node; node = node.parentNode) if (node === document.documentElement) return true;
            return false;
        }
        appendChild(child) {
            if (child.parentNode?.children) {
                child.parentNode.children = child.parentNode.children.filter((node) => node !== child);
            }
            child.parentNode = this;
            this.children.push(child);
            return child;
        }
        append(...children) {
            children.forEach((child) => this.appendChild(child));
        }
        replaceChildren() {
            this.children = [];
        }
        replaceWith(node) {
            const siblings = this.parentNode?.children || [];
            const idx = siblings.indexOf(this);
            if (idx >= 0) {
                siblings[idx] = node;
                node.parentNode = this.parentNode;
                this.parentNode = null;
            }
        }
        insertAdjacentElement(_position, element) {
            const parent = this.parentNode;
            const index = parent.children.indexOf(this);
            element.parentNode = parent;
            parent.children.splice(index + 1, 0, element);
            return element;
        }
        remove() {
            if (!this.parentNode) return;
            this.parentNode.children = this.parentNode.children.filter((node) => node !== this);
            this.parentNode = null;
        }
        attachShadow() {
            const sr = new FakeElement('shadow-root');
            sr.host = this;
            sr.activeElement = null;
            this.shadowRoot = sr;
            return sr;
        }
        getRootNode() {
            let cur = this;
            while (cur.parentNode) cur = cur.parentNode;
            return cur;
        }
        setAttribute(name, value) {
            this.attrs.set(name, String(value));
        }
        getAttribute(name) {
            return this.attrs.has(name) ? this.attrs.get(name) : null;
        }
        contains(node) {
            for (let current = node; current; current = current.parentNode) if (current === this) return true;
            return false;
        }
        closest() {
            return null;
        }
        matches() {
            return false;
        }
        focus() {
            this.focusCount += 1;
            const root = this.getRootNode();
            if (root?.tagName === 'SHADOW-ROOT') {
                root.activeElement = this;
                document.activeElement = root.host;
            } else {
                document.activeElement = this;
            }
        }
        blur() {
            if (document.activeElement === this) document.activeElement = null;
        }
        click() {
            this.emit('click', { type: 'click', preventDefault() {}, stopPropagation() {} });
        }
        querySelector(selector) {
            const childClass = /^:scope > \.([\w-]+)$/.exec(selector)?.[1];
            return childClass ? this.children.find((child) => child.classList.contains(childClass)) || null : null;
        }
        querySelectorAll(selector) {
            const className = /^\.([\w-]+)$/.exec(selector)?.[1];
            if (!className) return [];
            const out = [];
            const walk = (node) => {
                for (const child of node.children) {
                    if (child.classList.contains(className)) out.push(child);
                    walk(child);
                }
            };
            walk(this);
            return out;
        }
        get nextElementSibling() {
            const siblings = this.parentNode?.children || [];
            return siblings[siblings.indexOf(this) + 1] || null;
        }
        get offsetWidth() {
            return 200;
        }
        get offsetHeight() {
            return 40;
        }
        getBoundingClientRect() {
            return { left: 0, top: 0, right: 200, bottom: 200, width: 200, height: 200 };
        }
        getContext() {
            return null;
        }
    }
    class FakeImage extends FakeElement {
        constructor() {
            super('img');
            this.naturalWidth = 200;
            this.naturalHeight = 200;
            this.complete = true;
            this.src = 'https://cdn.test/pic.png';
        }
    }
    const all = () => {
        const out = [];
        const walk = (node) => {
            for (const child of node.children) {
                out.push(child);
                walk(child);
                if (child.shadowRoot) walk(child.shadowRoot);
            }
        };
        walk(document.documentElement);
        return out;
    };
    const document = new FakeEventTarget();
    document.documentElement = new FakeElement('html');
    document.head = document.documentElement.appendChild(new FakeElement('head'));
    document.body = document.documentElement.appendChild(new FakeElement('body'));
    document.createElement = (tag) => new FakeElement(tag);
    document.getElementById = (id) => all().find((node) => node.id === id) || null;
    document.querySelectorAll = (selector) => {
        const className = /^\.([\w-]+)$/.exec(selector)?.[1];
        return className ? all().filter((node) => node.classList.contains(className)) : [];
    };
    document.elementsFromPoint = () => [];
    document.activeElement = null;
    return { document, FakeElement, FakeNode, FakeImage, all };
};

const createSandbox = ({ globals = {}, replies = {}, sendRuntimeMessage } = {}) => {
    const { document, FakeElement, FakeNode, FakeImage, all } = createDom();
    const toasts = [];
    const opened = [];
    const winListeners = {};
    const clearedTimers = [];
    let nextTimerId = 1;
    const pendingTimers = new Map();

    const sandbox = {
        document,
        Node: FakeNode,
        Element: FakeElement,
        HTMLElement: FakeElement,
        HTMLImageElement: FakeImage,
        HTMLInputElement: class extends FakeElement {},
        HTMLTextAreaElement: class extends FakeElement {},
        URL,
        AbortController,
        navigator: { userAgent: 'Mozilla/5.0 (Macintosh)' },
        location: { hostname: 'example.com', href: 'https://example.com/page', origin: 'https://example.com' },
        innerWidth: 1024,
        innerHeight: 768,
        CSS: {
            escape: (v) => String(v),
            supports: (prop, val) => prop === 'color' && /^#[0-9a-f]{3,8}$/i.test(String(val))
        },
        getComputedStyle: (el) => ({ display: el.tagName === 'SPAN' || el.tagName === 'B' ? 'inline' : 'block', fontSize: '16px', lineHeight: '24px', overflow: 'visible', overflowY: 'visible', maxHeight: 'none', flexDirection: 'row' }),
        requestAnimationFrame: (cb) => {
            cb();
            return 1;
        },
        cancelAnimationFrame: () => {},
        setTimeout: (fn, ms) => {
            const id = nextTimerId++;
            pendingTimers.set(id, { fn, ms });
            return id;
        },
        clearTimeout: (id) => {
            if (id) clearedTimers.push(id);
            pendingTimers.delete(id);
        },
        addEventListener: (type, fn) => {
            (winListeners[type] = winListeners[type] || []).push(fn);
        },
        removeEventListener: (type, fn) => {
            winListeners[type] = (winListeners[type] || []).filter((candidate) => candidate !== fn);
        },
        emitWin: (type, ev = {}) => {
            for (const fn of [...(winListeners[type] || [])]) fn(ev);
        },
        open: (url) => {
            opened.push(String(url));
            return {};
        },
        getSelection: () => null,
        console: { log: () => {}, warn: () => {}, error: () => {} },
        chrome: {
            runtime: {
                lastError: undefined,
                sendMessage(message, callback) {
                    const reply = replies[message.type];
                    callback(reply ? reply(message.payload) : undefined);
                }
            }
        },
        BrowsezToast: {
            showToast(message, options) {
                toasts.push({ message, ...options });
            }
        },
        GestureExtension: {
            features: {},
            shared: {
                messaging: {
                    sendRuntimeMessage: sendRuntimeMessage || (async () => ({ translatedText: 'Xin chào' }))
                }
            }
        },
        ...globals
    };
    sandbox.globalThis = sandbox;
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    return { sandbox, document, FakeElement, FakeImage, all, toasts, opened, clearedTimers, pendingTimers };
};

const load = (sandbox, relativePaths) => {
    relativePaths.forEach((rel) => {
        vm.runInContext(fs.readFileSync(path.join(ROOT, rel), 'utf8'), sandbox, { filename: rel });
    });
};

const INLINE_FILES = [
    'shared/extension-ui-guard.js',
    'shared/touch-core.js',
    'shared/viewport-core.js',
    'shared/translate-core.js',
    'content/inline-translate/constants.js',
    'content/inline-translate/text-block-detector.js',
    'content/inline-translate/editable-selection-panel.js',
    'content/inline-translate/dom.js',
    'content/inline-translate/actions.js',
    'content/inline-translate/block-translation-manager.js',
    'content/inline-translate/editable-selection-manager.js',
    'content/inline-translate/event-handler.js',
    'content/inline-translate/controller.js'
];

const DEFAULT_INLINE_SETTINGS = {
    enabled: true,
    provider: 'google',
    fontScale: 0.95,
    mutedColor: '#00bfff',
    selectionTranslateEnabled: true,
    hotkeyEnabled: true,
    hotkey: 'f2',
    swipeEnabled: true,
    swipeDir: 'both',
    swipePx: 50,
    swipeSlopeMax: 0.5,
    swipeMaxDurationMs: 1000
};

const flushMicrotasks = () => new Promise((resolve) => setImmediate(resolve));

module.exports = async ({ runTest, assert }) => {
    // ============================================================================
    // 1. content/inline-translate/
    // ============================================================================
    await runTest('inlineTranslate: createTranslationBox does not double-hash getTextKey for >1000-char blocks', () => {
        const env = createSandbox();
        load(env.sandbox, INLINE_FILES);
        const { dom } = env.sandbox.GestureExtension.inlineTranslate;

        const prefix = 'word '.repeat(200); // 1000 chars
        const textA = prefix + 'a'.repeat(200); // 1200 chars
        const textB = prefix + 'b'.repeat(500); // 1500 chars
        const keyA = dom.getTextKey(textA);
        const keyB = dom.getTextKey(textB);
        assert.notEqual(keyA, keyB);

        const boxA = dom.createTranslationBox({ textKey: keyA });
        const boxB = dom.createTranslationBox({ textKey: keyB });
        assert.notEqual(
            boxA.dataset.textKey,
            boxB.dataset.textKey,
            'distinct >1000-char blocks must keep distinct DOM data-text-key values'
        );
        assert.equal(boxA.dataset.textKey, keyA);
        assert.equal(boxB.dataset.textKey, keyB);
    });

    await runTest('inlineTranslate: aborting caller A on shared inFlight request does not poison caller B', async () => {
        let resolveRequest;
        const env = createSandbox({
            sendRuntimeMessage: () =>
                new Promise((resolve) => {
                    resolveRequest = resolve;
                })
        });
        load(env.sandbox, INLINE_FILES);
        const translator = env.sandbox.GestureExtension.inlineTranslate.createTranslator();

        const acA = new AbortController();
        const acB = new AbortController();
        const promiseA = translator.translate('Shared sentence', { provider: 'google', signal: acA.signal });
        const promiseB = translator.translate('Shared sentence', { provider: 'google', signal: acB.signal });

        acA.abort();
        await assert.rejects(() => promiseA, { name: 'AbortError' });

        resolveRequest({ translatedText: 'Câu dùng chung' });
        const resultB = await promiseB;
        assert.equal(resultB, 'Câu dùng chung', 'caller B must still receive translation after caller A aborts');
    });

    await runTest('inlineTranslate event-handler: ignores null getPrimaryPoint without throwing', () => {
        const env = createSandbox();
        load(env.sandbox, INLINE_FILES);
        const toggled = [];
        const handler = env.sandbox.GestureExtension.inlineTranslate.createEventHandler({
            dom: {
                isInVideoZone: () => false,
                isEventInsideEditableSelectionPanel: () => false
            },
            getSettings: () => DEFAULT_INLINE_SETTINGS,
            editableSelectionManager: {
                hideEditableSelectionPanel() {},
                scheduleEditableSelectionEvaluation() {},
                syncEditableSelectionPanel() {}
            },
            blockTranslationManager: {
                toggleTranslationAtPoint: (x, y) => toggled.push([x, y])
            }
        });
        const uninstall = handler.install();

        assert.doesNotThrow(() => {
            env.document.emit('mousemove', { clientX: NaN, clientY: NaN });
            env.sandbox.emitWin('mousedown', { clientX: NaN, clientY: NaN });
            env.document.emit('touchstart', { touches: [{ clientX: NaN, clientY: 10 }] });
            env.document.emit('touchend', { changedTouches: [{ clientX: NaN, clientY: 10 }] });
            env.document.emit('keydown', { key: 'F2', code: 'F2', preventDefault() {} });
        });
        uninstall();
        assert.equal(toggled.length, 1);
    });

    await runTest('inlineTranslate event-handler: recognizes left-edge swipe starting at clientX === 0', () => {
        const env = createSandbox();
        load(env.sandbox, INLINE_FILES);
        const toggled = [];
        const handler = env.sandbox.GestureExtension.inlineTranslate.createEventHandler({
            dom: {
                isInVideoZone: () => false,
                isEventInsideEditableSelectionPanel: () => false
            },
            getSettings: () => DEFAULT_INLINE_SETTINGS,
            editableSelectionManager: {
                hideEditableSelectionPanel() {},
                scheduleEditableSelectionEvaluation() {},
                syncEditableSelectionPanel() {}
            },
            blockTranslationManager: {
                toggleTranslationAtPoint: (x, y) => toggled.push([x, y])
            }
        });
        const uninstall = handler.install();

        env.document.emit('touchstart', { touches: [{ clientX: 0, clientY: 100 }] });
        env.document.emit('touchend', { changedTouches: [{ clientX: 120, clientY: 100 }] });
        uninstall();

        assert.equal(toggled.length, 1, 'swipe starting at clientX === 0 must not be ignored');
    });

    await runTest('inlineTranslate dom: removeAllTranslationBoxes does not wipe Quick Search boxes', async () => {
        const env = createSandbox({
            sendRuntimeMessage: async () => ({ translatedText: 'Bản dịch Quick Search' })
        });
        load(env.sandbox, [
            ...INLINE_FILES,
            'shared/toast-core.js',
            'shared/dom-utils.js',
            'content/quick-search/constants.js',
            'content/quick-search/actions.js'
        ]);
        const { dom } = env.sandbox.GestureExtension.inlineTranslate;

        const p1 = env.document.createElement('p');
        const p2 = env.document.createElement('p');
        env.document.body.append(p1, p2);

        const iltBox = dom.createTranslationBox({ textKey: 'block-1', targetNode: p1 });
        dom.insertTranslationBox(p1, iltBox);

        env.sandbox.getSelection = () => ({ anchorNode: p2, rangeCount: 1, isCollapsed: false });
        const qsActions = env.sandbox.GestureExtension.quickSearch.createActions({
            tabActions: {},
            hideAllBubbles() {},
            clearActiveSelection() {},
            suppressSelectionFor() {},
            getSelectionSnapshot: () => null,
            getCurrentSelectionKey: () => ''
        });
        await qsActions.translateSelectedText({ text: 'Hello world', key: 'qs1', x: 10, y: 20 });

        assert.equal(env.document.querySelectorAll('.gesture-inline-translate-box').length, 2);
        dom.removeAllTranslationBoxes();

        assert.equal(iltBox.isConnected, false, 'Inline Translate box must be removed');
        assert.equal(
            env.document.querySelectorAll('.gesture-inline-translate-box').length,
            1,
            'Quick Search translation box must remain intact'
        );
    });

    await runTest('inlineTranslate dom: error box resets lineHeight and clears linger timer on early removal', () => {
        const env = createSandbox();
        load(env.sandbox, INLINE_FILES);
        const { dom } = env.sandbox.GestureExtension.inlineTranslate;

        const p = env.document.createElement('p');
        env.document.body.appendChild(p);
        const box = dom.createTranslationBox({ textKey: 'err-block', targetNode: p });
        dom.insertTranslationBox(p, box);
        const content = box.firstElementChild;
        assert.ok(content.style.lineHeight, 'precondition: loading box has inline lineHeight');

        dom.setTranslationBoxError(box, 'Network error');
        assert.equal(content.style.lineHeight, '', 'error box must reset inline lineHeight');
        assert.equal(env.pendingTimers.size, 1, 'error box schedules linger timer');

        dom.removeTranslationBox(box);
        assert.equal(env.pendingTimers.size, 0, 'early box removal must clear error linger timer');
    });

    await runTest('inlineTranslate controller: destroy removes injected style, selection panel node and pending timer', () => {
        const env = createSandbox();
        load(env.sandbox, INLINE_FILES);
        const { inlineTranslate } = env.sandbox.GestureExtension;

        const controller = inlineTranslate.createController({
            getConfig: () => ({ inlineTranslate: { ...DEFAULT_INLINE_SETTINGS } })
        });
        inlineTranslate.dom.ensureStyles();
        inlineTranslate.dom.showEditableSelectionOffer({ anchor: { x: 100, y: 100 }, onTranslate() {} });
        env.document.emit('selectionchange', {});
        assert.ok(env.document.getElementById('gesture-inline-translate-style'));
        assert.equal(env.document.querySelectorAll('.gesture-inline-translate-selection-panel').length, 1);

        controller.destroy();

        assert.equal(
            env.document.getElementById('gesture-inline-translate-style'),
            null,
            'destroy must remove #gesture-inline-translate-style'
        );
        assert.equal(
            env.document.querySelectorAll('.gesture-inline-translate-selection-panel').length,
            0,
            'destroy must remove editable selection panel from DOM'
        );
        assert.equal(env.pendingTimers.size, 0, 'destroy must clear pending editable selection timer');
    });

    await runTest('inlineTranslate editable-selection-manager: changing provider invalidates stale cached result and destroy clears cache', async () => {
        const env = createSandbox({
            sendRuntimeMessage: async (_type, payload) => ({ translatedText: `Translated via ${payload.provider}` })
        });
        const settings = { ...DEFAULT_INLINE_SETTINGS, provider: 'google' };
        const snapshot = {
            target: env.document.createElement('textarea'),
            kind: 'text-control',
            text: 'Xin chào bác sĩ',
            key: 'sel-1',
            anchor: { x: 100, y: 100 }
        };
        const panelCalls = [];
        const state = { editableSelectionTimer: 0, editableSelectionRequestId: 0, snapshot: null, translatedText: '', error: '', loading: false };
        env.sandbox.GestureExtension.shared.selectionCore = {
            getEditableSelectionSnapshot: () => snapshot,
            isSelectionSnapshotCurrent: () => true,
            replaceSelectionSnapshot: () => true
        };
        load(env.sandbox, INLINE_FILES);
        const domStub = {
            showEditableSelectionOffer: (opts) => panelCalls.push(['offer', opts]),
            showEditableSelectionLoading: () => panelCalls.push(['loading']),
            showEditableSelectionResult: (opts) => panelCalls.push(['result', opts.text]),
            showEditableSelectionError: (opts) => panelCalls.push(['error', opts.message]),
            hideEditableSelectionPanel: () => panelCalls.push(['hide'])
        };
        const manager = env.sandbox.GestureExtension.inlineTranslate.createEditableSelectionManager({
            getSettings: () => settings,
            dom: domStub,
            hideEditableSelectionPanelRef: { current: null },
            getEditableSelectionState: () => state
        });

        manager.evaluateEditableSelection();
        const offer = panelCalls.find(([kind]) => kind === 'offer')[1];
        offer.onTranslate();
        await flushMicrotasks();
        assert.equal(state.translatedText, 'Translated via google');

        // Provider changes while the same selection stays active.
        settings.provider = 'mymemory';
        panelCalls.length = 0;
        manager.evaluateEditableSelection();
        assert.equal(state.translatedText, '', 'changing provider must invalidate stale active translation');
        assert.equal(panelCalls[panelCalls.length - 1]?.[0], 'offer');

        assert.equal(typeof manager.destroy, 'function', 'editableSelectionManager must expose destroy()');
        settings.provider = 'google';
        manager.destroy();
        panelCalls.length = 0;
        manager.evaluateEditableSelection();
        assert.equal(state.translatedText, '', 'destroy must clear private translator cache');
        assert.equal(panelCalls[panelCalls.length - 1]?.[0], 'offer');
    });

    await runTest('inlineTranslate editable-selection-panel: touchstart preventDefault, visualViewport bounds, aria-label and visible online meta', () => {
        const env = createSandbox({
            globals: {
                innerWidth: 390,
                innerHeight: 800,
                visualViewport: { width: 390, height: 420, offsetLeft: 0, offsetTop: 0 }
            }
        });
        load(env.sandbox, INLINE_FILES);
        const panelApi = env.sandbox.GestureExtension.inlineTranslate.editableSelectionPanel;

        panelApi.showEditableSelectionOffer({ anchor: { x: 195, y: 500 }, onTranslate() {} });
        const panel = env.document.querySelectorAll('.gesture-inline-translate-selection-panel')[0];
        const meta = panel.children[0];

        let prevented = false;
        panel.emit('touchstart', {
            preventDefault() {
                prevented = true;
            }
        });
        assert.equal(prevented, true, 'touchstart must preventDefault to preserve selection on mobile');

        const topPx = parseFloat(panel.style.top);
        assert.ok(topPx + panel.offsetHeight <= 420 - 8, `panel must fit within visualViewport height 420 (got top=${topPx})`);
        assert.ok(panel.getAttribute('aria-label'), 'offer mode must set an accessible aria-label');
        assert.match(meta.textContent, /trực tuyến|online/i, 'offer mode must surface online notice in visible meta');

        panelApi.showEditableSelectionResult({ anchor: { x: 195, y: 100 }, text: 'Hello', onApply() {} });
        assert.ok(panel.getAttribute('aria-label'), 'result mode must set an accessible aria-label');
    });

    // ============================================================================
    // 2. content/quick-search/
    // ============================================================================
    const createQsActions = (env, tabActions = { openTab: async () => ({ ok: false }) }) =>
        env.sandbox.GestureExtension.quickSearch.createActions({
            tabActions,
            hideAllBubbles() {},
            clearActiveSelection() {},
            suppressSelectionFor() {},
            getSelectionSnapshot: () => null,
            getCurrentSelectionKey: () => ''
        });

    await runTest('quickSearch actions: openSearchTab rejects blob: and data:image/svg+xml (http/https only)', async () => {
        const env = createSandbox();
        load(env.sandbox, ['shared/messaging.js', 'shared/translate-core.js', 'shared/toast-core.js', 'shared/dom-utils.js', 'content/quick-search/constants.js', 'content/quick-search/actions.js']);
        const openTabCalls = [];
        const actions = createQsActions(env, {
            openTab: async (url) => {
                openTabCalls.push(url);
                return { ok: false };
            }
        });

        await actions.openSearchTab('blob:https://example.com/1234');
        await actions.openSearchTab('data:image/svg+xml,<svg onload=alert(1)></svg>');
        await actions.openSearchTab('https://example.com/search');

        assert.deepEqual(openTabCalls, ['https://example.com/search']);
        assert.deepEqual(env.opened, ['https://example.com/search']);
    });

    await runTest('quickSearch actions: openSearchTab does not report success when window.open returns null', async () => {
        const env = createSandbox({
            globals: {
                open: () => null
            }
        });
        load(env.sandbox, ['shared/messaging.js', 'shared/translate-core.js', 'shared/toast-core.js', 'shared/dom-utils.js', 'content/quick-search/constants.js', 'content/quick-search/actions.js']);
        const actions = createQsActions(env, { openTab: async () => ({ ok: false }) });

        const result = await actions.openSearchTab('https://example.com/blocked');
        assert.ok(result?.ok === false || env.toasts.length > 0, 'blocked popup fallback must fail or notify user');
    });

    await runTest('quickSearch actions: copyImage handles uppercase DATA: URLs without fetch options and guards null canvas ctx', async () => {
        const fetchCalls = [];
        const written = [];
        const env = createSandbox({
            globals: {
                navigator: {
                    userAgent: 'Mozilla/5.0 (Macintosh)',
                    clipboard: { write: async (items) => written.push(items) }
                },
                ClipboardItem: class {
                    constructor(items) {
                        this.items = items;
                    }
                },
                fetch: async (url, opts) => {
                    fetchCalls.push({ url, opts });
                    return { ok: true, status: 200, blob: async () => ({ type: 'image/png' }) };
                }
            }
        });
        load(env.sandbox, ['shared/messaging.js', 'shared/translate-core.js', 'shared/toast-core.js', 'shared/dom-utils.js', 'content/quick-search/constants.js', 'content/quick-search/actions.js']);
        const actions = createQsActions(env);

        await actions.copyImage(null, 'DATA:image/png;base64,AAAA');
        assert.equal(fetchCalls[0].opts, undefined, 'uppercase DATA: URL must not receive credentials/cache fetch options');
        assert.equal(written.length, 1);

        // Null 2D canvas context in convertBlobToPng must throw a clean Error, not TypeError.
        const env2 = createSandbox({
            globals: {
                navigator: {
                    userAgent: 'Mozilla/5.0 (Macintosh)',
                    clipboard: { write: async () => {} }
                },
                ClipboardItem: class {},
                createImageBitmap: async () => ({ width: 10, height: 10, close() {} }),
                fetch: async () => ({ ok: true, status: 200, blob: async () => ({ type: 'image/webp' }) })
            }
        });
        load(env2.sandbox, ['shared/messaging.js', 'shared/translate-core.js', 'shared/toast-core.js', 'shared/dom-utils.js', 'content/quick-search/constants.js', 'content/quick-search/actions.js']);
        const actions2 = createQsActions(env2);
        let caught;
        try {
            await actions2.copyImage(null, 'data:image/webp;base64,AAAA');
        } catch (err) {
            caught = err;
        }
        assert.ok(caught, 'copyImage must reject when canvas 2D context is null');
        assert.equal(caught instanceof TypeError, false, `expected clean Error instead of TypeError: ${caught}`);
    });

    await runTest('quickSearch actions: translateSelectedText preserves unrelated Inline Translate sibling box', async () => {
        const env = createSandbox({
            sendRuntimeMessage: async () => ({ translatedText: 'Bản dịch mới' })
        });
        load(env.sandbox, [...INLINE_FILES, 'shared/toast-core.js', 'shared/dom-utils.js', 'content/quick-search/constants.js', 'content/quick-search/actions.js']);
        const { dom } = env.sandbox.GestureExtension.inlineTranslate;

        const blockA = env.document.createElement('p');
        const otherBlock = env.document.createElement('p');
        env.document.body.append(blockA, otherBlock);

        // Inline Translate box belonging to otherBlock sits immediately after blockA.
        const iltBox = dom.createTranslationBox({ textKey: 'other-block', targetNode: otherBlock });
        iltBox.__gestureSourceNode = otherBlock;
        blockA.insertAdjacentElement('afterend', iltBox);

        env.sandbox.getSelection = () => ({ anchorNode: blockA, rangeCount: 1, isCollapsed: false });
        const actions = createQsActions(env);
        await actions.translateSelectedText({ text: 'Hello', key: 'qs', x: 10, y: 20 });

        assert.equal(iltBox.isConnected, true, 'Quick Search must not remove Inline Translate box owned by another block');
    });

    await runTest('quickSearch actions: translateSelectedText cancels cleanly when destroyed while awaiting translation', async () => {
        let resolveMsg;
        let seenSignal = null;
        const env = createSandbox();
        env.sandbox.GestureExtension.shared.messaging.sendRuntimeMessage = async () =>
            new Promise((resolve) => {
                resolveMsg = resolve;
            });
        load(env.sandbox, ['shared/translate-core.js', 'shared/toast-core.js', 'shared/dom-utils.js', 'content/quick-search/constants.js', 'content/quick-search/actions.js']);
        const origTranslate = env.sandbox.GestureExtension.shared.translateCore.translate;
        env.sandbox.GestureExtension.shared.translateCore.translate = (text, opts = {}) => {
            seenSignal = opts.signal || null;
            return origTranslate(text, opts);
        };

        const p = env.document.createElement('p');
        env.document.body.appendChild(p);
        env.sandbox.getSelection = () => ({ anchorNode: p, rangeCount: 1, isCollapsed: false });

        const actions = createQsActions(env);
        const pending = actions.translateSelectedText({ text: 'Hello', key: 'qs', x: 10, y: 20 });
        actions.destroy();
        resolveMsg({ translatedText: 'Xin chào' });
        await pending;

        assert.equal(env.document.body.children.length, 1, 'no box may be inserted after destroy()');
        assert.ok(seenSignal === null || seenSignal.aborted === true);
    });

    await runTest('quickSearch actions: translateSelectedText sends sensible offlineBudgetMs and surfaces fallback info', async () => {
        let sentPayload = null;
        const env = createSandbox({
            sendRuntimeMessage: async (_type, payload) => {
                sentPayload = payload;
                return {
                    translatedText: 'Xin chào',
                    provider: 'google',
                    fallbackReason: 'offline: load-failed'
                };
            }
        });
        load(env.sandbox, ['shared/translate-core.js', 'shared/toast-core.js', 'shared/dom-utils.js', 'content/quick-search/constants.js', 'content/quick-search/actions.js']);
        const p = env.document.createElement('p');
        env.document.body.appendChild(p);
        env.sandbox.getSelection = () => ({ anchorNode: p, rangeCount: 1, isCollapsed: false });

        const actions = createQsActions(env);
        await actions.translateSelectedText({ text: 'Hello', key: 'qs', x: 10, y: 20 });

        assert.ok(
            Number.isFinite(sentPayload?.offlineBudgetMs) && sentPayload.offlineBudgetMs >= 1500,
            `expected finite offlineBudgetMs >= 1500, got ${sentPayload?.offlineBudgetMs}`
        );
        const box = p.nextElementSibling;
        assert.ok(
            box && (box.title.includes('google') || box.textContent.includes('google') || box.getAttribute('data-provider') === 'google'),
            'expected provider/fallback info surfaced on translation box'
        );
    });

    const loadQsController = (env) => {
        load(env.sandbox, [
            'shared/extension-ui-guard.js',
            'shared/touch-core.js',
            'shared/viewport-core.js',
            'shared/messaging.js',
            'shared/translate-core.js',
            'shared/toast-core.js',
            'shared/dom-utils.js',
            'content/quick-search/constants.js',
            'content/quick-search/text-session.js',
            'content/quick-search/image-session.js',
            'content/quick-search/ui.js',
            'content/quick-search/bubble-manager.js',
            'content/quick-search/action-menu.js',
            'content/quick-search/session-manager.js',
            'content/quick-search/actions.js',
            'content/quick-search/event-manager.js',
            'content/quick-search/controller.js'
        ]);
        env.sandbox.GestureExtension.shared.selectionCore = { isEditableTarget: () => false };
        return env.sandbox.GestureExtension.quickSearch.createController({
            tabActions: { openTab: async () => ({ ok: true }) },
            getConfig: () => ({ quickSearch: { enabled: true, imageSearchEnabled: true, enabledProviderIds: ['google'] } })
        });
    };

    await runTest('quickSearch controller: touchstart does not crash when touch.getPrimaryPoint returns null', () => {
        const env = createSandbox();
        const controller = loadQsController(env);
        const img = new env.FakeImage();
        assert.doesNotThrow(() => {
            env.document.emit('touchstart', { target: img, touches: [{ clientX: NaN, clientY: 10 }] });
        });
        controller.destroy();
    });

    await runTest('quickSearch controller: Escape with no visible bubble does not hijack focus back to lastFocusedElement', () => {
        const env = createSandbox();
        const controller = loadQsController(env);
        const input = env.document.createElement('input');
        env.document.body.appendChild(input);

        env.document.emit('focusin', { target: input });
        assert.equal(input.focusCount, 0);

        env.document.emit('keydown', { key: 'Escape' });
        assert.equal(input.focusCount, 0, 'Escape must not steal focus when no quick-search bubble is visible');
        controller.destroy();
    });

    await runTest('quickSearch controller: destroy nulls lastPointerTarget, lastPointerImage and lastFocusedElement', () => {
        const source = fs.readFileSync(path.join(ROOT, 'content/quick-search/controller.js'), 'utf8');
        const destroyBlock = source.slice(source.indexOf('destroy()'));
        assert.match(destroyBlock, /\blastPointerTarget\s*=\s*null\b/);
        assert.match(destroyBlock, /\blastPointerImage\s*=\s*null\b/);
        assert.match(destroyBlock, /\blastFocusedElement\s*=\s*null\b/);
    });

    await runTest('quickSearch ui: passive hover showImageActions does not steal focus from activeElement', () => {
        const env = createSandbox();
        load(env.sandbox, [
            'shared/viewport-core.js',
            'shared/messaging.js',
            'content/quick-search/constants.js',
            'content/quick-search/ui.js',
            'content/quick-search/bubble-manager.js',
            'content/quick-search/action-menu.js'
        ]);
        const { quickSearch } = env.sandbox.GestureExtension;
        const input = env.document.createElement('input');
        env.document.body.appendChild(input);
        input.focus();

        const bubbleManager = quickSearch.createBubbleManager(quickSearch.ui, () => ({}));
        const actionMenu = quickSearch.createActionMenu({
            CONFIG: quickSearch.CONFIG,
            DEFAULT_SETTINGS: quickSearch.DEFAULT_SETTINGS,
            QUICK_GLYPHS: quickSearch.QUICK_GLYPHS,
            buildProviderUrl: quickSearch.buildProviderUrl,
            getFeatureConfig: () => ({ enabled: true, imageSearchEnabled: true, columns: 5 }),
            actions: { downloadImage() {}, runOcr() {}, copyImage: async () => {}, openSearchTab() {} },
            sessionManager: { suppressSelectionFor() {}, hideTextBubble() {}, hideImageBubble() {} },
            bubbleManager
        });

        actionMenu.showImageActions({ image: new env.FakeImage(), url: 'https://cdn.test/a.png', x: 50, y: 50 });
        assert.ok(
            env.document.activeElement === input,
            `passive hover image bubble must not steal focus (got ${env.document.activeElement?.tagName}#${env.document.activeElement?.id || ''})`
        );
    });

    await runTest('quickSearch ui: exposes role="toolbar" and ArrowRight keyboard navigation between buttons', () => {
        const env = createSandbox();
        load(env.sandbox, ['shared/viewport-core.js', 'shared/messaging.js', 'content/quick-search/constants.js', 'content/quick-search/ui.js']);
        const bubble = env.sandbox.GestureExtension.quickSearch.ui.createBubble('text');
        bubble.show(
            [
                { label: 'Copy', title: 'Copy', glyph: 'C', onClick() {} },
                { label: 'Translate', title: 'Translate', glyph: 'T', onClick() {} }
            ],
            40,
            40,
            5
        );

        const grid = bubble.bubble.children[0];
        const role = bubble.bubble.getAttribute('role') || grid.getAttribute('role');
        assert.equal(role, 'toolbar', 'bubble or grid must declare role="toolbar"');

        const [btn0, btn1] = grid.children;
        btn0.focus();
        const ev = { key: 'ArrowRight', preventDefault() {}, stopPropagation() {} };
        grid.emit('keydown', ev);
        if (env.sandbox.document.activeElement !== btn1) {
            bubble.bubble.emit('keydown', ev);
        }
        if (env.sandbox.document.activeElement !== btn1) {
            btn0.emit('keydown', ev);
        }
        assert.equal(btn1.focusCount >= 1, true, 'ArrowRight must move focus from first button to second button');
    });

    await runTest('quickSearch ui: guards badge.style.background via CSS.supports against invalid color values', () => {
        const env = createSandbox();
        load(env.sandbox, ['shared/viewport-core.js', 'shared/messaging.js', 'content/quick-search/constants.js', 'content/quick-search/ui.js']);
        const bubble = env.sandbox.GestureExtension.quickSearch.ui.createBubble('text');
        bubble.show(
            [
                { label: 'Bad', badge: 'X', color: 'url(javascript:alert(1))', onClick() {} },
                { label: 'Good', badge: 'G', color: '#4285f4', onClick() {} }
            ],
            40,
            40,
            5
        );

        const [badBtn, goodBtn] = bubble.bubble.children[0].children;
        assert.ok(!badBtn.children[0].style.background, `invalid color must not be assigned: ${badBtn.children[0].style.background}`);
        assert.equal(goodBtn.children[0].style.background, '#4285f4');
    });
};
