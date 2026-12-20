// Behaviour tests for the inline-translate content script: lazy page footprint, box states, the shared
// translator and the click-to-send selection flow. Real modules run in a vm sandbox on a tiny fake DOM.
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
            this.children = [];
            this.parentNode = null;
            this.style = {};
            this.dataset = {};
            this.attrs = new Map();
            this.classList = new FakeClassList();
            this.id = '';
            this.text = '';
            this.title = '';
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
        get isConnected() {
            for (let node = this; node; node = node.parentNode) if (node === document.documentElement) return true;
            return false;
        }
        appendChild(child) {
            child.parentNode?.children && (child.parentNode.children = child.parentNode.children.filter((node) => node !== child));
            child.parentNode = this;
            this.children.push(child);
            return child;
        }
        append(...children) {
            children.forEach((child) => this.appendChild(child));
        }
        insertAdjacentElement(position, element) {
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
        querySelector(selector) {
            const childClass = /^:scope > \.([\w-]+)$/.exec(selector)?.[1];
            return childClass ? this.children.find((child) => child.classList.contains(childClass)) || null : null;
        }
        querySelectorAll() {
            return [];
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
    }
    const all = () => {
        const out = [];
        const walk = (node) => node.children.forEach((child) => (out.push(child), walk(child)));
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
    document.activeElement = null;
    return { document, FakeElement, FakeNode, all };
};

const createSandbox = ({ sendRuntimeMessage, selectionCore } = {}) => {
    const { document, FakeElement, FakeNode, all } = createDom();
    const sent = [];
    const mutationObservers = [];
    const window = new FakeEventTarget();
    const sandbox = Object.assign(window, {
        console: { log() {}, warn() {}, error() {} },
        setTimeout,
        clearTimeout,
        requestAnimationFrame: (fn) => setTimeout(fn, 0),
        cancelAnimationFrame: clearTimeout,
        document,
        location: { hostname: 'news.test', href: 'https://news.test/a' },
        innerWidth: 1200,
        innerHeight: 800,
        Node: FakeNode,
        Element: FakeElement,
        HTMLElement: FakeElement,
        CSS: { escape: (value) => value, supports: (prop, value) => /^#[0-9a-f]{3,8}$/i.test(value) },
        getComputedStyle: () => ({
            display: 'block',
            overflow: 'visible',
            overflowY: 'visible',
            maxHeight: 'none',
            fontSize: '16px',
            lineHeight: '24px'
        }),
        MutationObserver: class {
            constructor(callback) {
                this.callback = callback;
                this.disconnected = false;
                mutationObservers.push(this);
            }
            observe() {}
            disconnect() {
                this.disconnected = true;
            }
        },
        GestureExtension: {
            features: {},
            shared: {
                messaging: {
                    sendRuntimeMessage: (type, payload) => {
                        sent.push({ type, payload });
                        return sendRuntimeMessage ? sendRuntimeMessage(type, payload) : Promise.resolve({ translatedText: 'translated' });
                    }
                },
                touchCore: { getPrimaryPoint: (event) => ({ x: event.clientX || 0, y: event.clientY || 0 }) },
                selectionCore: selectionCore || {},
                viewportCore: null
            }
        }
    });
    sandbox.globalThis = sandbox;
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    const load = (file) => vm.runInContext(fs.readFileSync(path.join(ROOT, file), 'utf8'), sandbox, { filename: file });
    return { sandbox, document, FakeElement, all, sent, load, mutationObservers };
};

const loadInlineTranslate = (env) => {
    [
        'shared/translate-core.js',
        'content/inline-translate/constants.js',
        'content/inline-translate/text-block-detector.js',
        'content/inline-translate/editable-selection-panel.js',
        'content/inline-translate/dom.js',
        'content/inline-translate/actions.js',
        'content/inline-translate/editable-selection-manager.js',
        'content/inline-translate/block-translation-manager.js',
        'content/inline-translate/event-handler.js',
        'content/inline-translate/controller.js',
        'content/inline-translate/index.js'
    ].forEach(env.load);
    return env.sandbox.GestureExtension.inlineTranslate;
};

const SETTINGS = {
    enabled: true,
    provider: 'google',
    selectionTranslateEnabled: true,
    hotkeyEnabled: true,
    hotkey: 'ctrl+d',
    swipeEnabled: true,
    swipeDir: 'both',
    swipePx: 60,
    swipeMaxDurationMs: 500,
    swipeSlopeMax: 0.4,
    fontScale: 0.95,
    mutedColor: '#00bfff'
};

const deferred = () => {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
};

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

module.exports = async ({ runTest, assert }) => {
    await runTest('inline translate: trang chưa dùng không bị chèn style, biến CSS hay dấu vết DOM', () => {
        const env = createSandbox();
        const inlineTranslate = loadInlineTranslate(env);
        const feature = env.sandbox.GestureExtension.features.inlineTranslate;
        const instance = feature.init({ getConfig: () => ({ inlineTranslate: SETTINGS }) });
        const { document } = env;
        assert.equal(document.getElementById('gesture-inline-translate-style'), null, 'no <style> until first use');
        assert.deepEqual(Object.keys(document.documentElement.style), [], 'the page <html> style is untouched');
        assert.deepEqual(Object.keys(document.body.dataset), [], 'no data-* marker on the page body');
        const touchStart = document.listeners.touchstart?.[0];
        assert.equal(touchStart?.options?.passive, true, 'touchstart never blocks scrolling');

        const second = feature.init({ getConfig: () => ({ inlineTranslate: SETTINGS }) });
        assert.equal((document.listeners.keydown || []).length, 1, 'mounted once per frame');
        second.destroy();
        instance.destroy();
        assert.equal(inlineTranslate.mounted, false);
    });

    await runTest('inline translate: ô dịch hiện "đang dịch…" khi chờ, rồi bản dịch; lỗi hiện thông báo', async () => {
        const env = createSandbox();
        const inlineTranslate = loadInlineTranslate(env);
        const { dom } = inlineTranslate;
        const { document, FakeElement } = env;
        const paragraph = document.body.appendChild(new FakeElement('p'));
        const sourceText = 'Researchers reported a 50% drop in new cases. Is this the end?';
        dom.hitTestTextBlock = () => ({ text: sourceText, node: paragraph });
        let pending = deferred();
        const manager = inlineTranslate.createBlockTranslationManager({ dom, actions: { translateText: () => pending.promise } });

        const running = manager.toggleTranslationAtPoint(10, 10);
        const box = paragraph.children[0];
        assert.ok(box?.classList.contains('gesture-inline-translate-box'));
        assert.equal(box.textContent, 'đang dịch…', 'the source text is never shown as if it were the translation');
        assert.ok(document.getElementById('gesture-inline-translate-style'), 'styles are injected with the first box');
        pending.resolve('Bản dịch có dấu? Giảm 50%.');
        await running;
        assert.equal(box.textContent, 'Bản dịch có dấu? Giảm 50%.');

        await manager.toggleTranslationAtPoint(10, 10);
        assert.equal(paragraph.children.length, 0, 'the same gesture closes the translation');

        pending = deferred();
        const failing = manager.toggleTranslationAtPoint(10, 10);
        pending.reject(new Error('Google Translate HTTP 503'));
        await failing;
        const errorBox = paragraph.children[0];
        assert.ok(errorBox.firstElementChild.classList.contains('is-error'));
        assert.match(errorBox.textContent, /HTTP 503/);
    });

    await runTest('inline translate: translator gộp request trùng, khóa cache theo provider và ngôn ngữ, báo lỗi khi rỗng', async () => {
        let reply = 'Xin chào';
        const env = createSandbox({ sendRuntimeMessage: () => Promise.resolve({ translatedText: reply }) });
        const inlineTranslate = loadInlineTranslate(env);
        const translator = inlineTranslate.createTranslator();

        const [first, second] = await Promise.all([translator.translate('Hello'), translator.translate('Hello')]);
        assert.equal(first, 'Xin chào');
        assert.equal(second, 'Xin chào');
        assert.equal(env.sent.length, 1, 'concurrent requests for the same text share one round trip');
        assert.equal(env.sent[0].type, 'gesture-ext/translate-text');
        assert.equal(env.sent[0].payload.offlineBudgetMs, 8000, 'the offline model gets time before going online');

        await translator.translate('Hello');
        assert.equal(env.sent.length, 1, 'cached');
        await translator.translate('Hello', { provider: 'deepl' });
        await translator.translate('Hello', { targetLanguage: 'en' });
        assert.equal(env.sent.length, 3, 'provider and target language are part of the cache key');

        reply = '';
        await assert.rejects(translator.translate('Empty one'), /Không có nội dung dịch/);
    });

    await runTest('inline translate: bôi đen tiếng Việt trong ô soạn thảo không gửi gì cho tới khi bấm', async () => {
        const snapshot = { target: {}, key: 'k1', text: 'Bệnh nhân giảm 50% triệu chứng', anchor: { x: 10, y: 10 } };
        let currentSnapshot = snapshot;
        const replaced = [];
        const selectionCore = {
            getEditableSelectionSnapshot: () => currentSnapshot,
            isSelectionSnapshotCurrent: () => !!currentSnapshot,
            replaceSelectionSnapshot: (snap, text) => replaced.push(text)
        };
        const env = createSandbox({
            selectionCore,
            sendRuntimeMessage: () => Promise.resolve({ translatedText: 'The patient has 50% fewer symptoms' })
        });
        const inlineTranslate = loadInlineTranslate(env);
        const shown = [];
        const dom = {
            showEditableSelectionOffer: (args) => shown.push({ mode: 'offer', ...args }),
            showEditableSelectionLoading: () => shown.push({ mode: 'loading' }),
            showEditableSelectionResult: (args) => shown.push({ mode: 'result', ...args }),
            showEditableSelectionError: (args) => shown.push({ mode: 'error', ...args }),
            hideEditableSelectionPanel: () => shown.push({ mode: 'hidden' })
        };
        const state = {
            editableSelectionTimer: 0,
            editableSelectionRequestId: 0,
            snapshot: null,
            translatedText: '',
            error: '',
            loading: false
        };
        const manager = inlineTranslate.createEditableSelectionManager({
            getSettings: () => SETTINGS,
            dom,
            hideEditableSelectionPanelRef: {},
            getEditableSelectionState: () => state
        });

        manager.evaluateEditableSelection();
        const offer = shown.at(-1);
        assert.equal(offer.mode, 'offer');
        assert.equal(env.sent.length, 0, 'selecting text sends nothing');

        await offer.onTranslate();
        assert.equal(env.sent.length, 1, 'the click sends exactly one request');
        assert.equal(env.sent[0].payload.targetLanguage, 'en');
        const result = shown.at(-1);
        assert.equal(result.mode, 'result');
        assert.equal(result.text, 'The patient has 50% fewer symptoms');
        result.onApply();
        assert.deepEqual(replaced, ['The patient has 50% fewer symptoms']);

        currentSnapshot = { ...snapshot, key: 'k2' };
        manager.evaluateEditableSelection();
        assert.equal(shown.at(-1).mode, 'result', 'an already fetched translation is shown again without a request');
        assert.equal(env.sent.length, 1);

        currentSnapshot = { ...snapshot, key: 'k3', text: 'Plain English selection here' };
        manager.evaluateEditableSelection();
        assert.equal(shown.at(-1).mode, 'hidden', 'non-Vietnamese selections are ignored');
        assert.equal(env.sent.length, 1);
    });

    await runTest('inline translate: giữ phím tắt không bật/tắt bản dịch liên tục', async () => {
        const env = createSandbox();
        const inlineTranslate = loadInlineTranslate(env);
        let toggles = 0;
        const handler = inlineTranslate.createEventHandler({
            dom: { isEventInsideEditableSelectionPanel: () => false, isInVideoZone: () => false },
            getSettings: () => SETTINGS,
            editableSelectionManager: {
                hideEditableSelectionPanel() {},
                scheduleEditableSelectionEvaluation() {},
                syncEditableSelectionPanel() {}
            },
            blockTranslationManager: { toggleTranslationAtPoint: () => toggles++ }
        });
        const uninstall = handler.install();
        const press = (repeat) => env.document.emit('keydown', { key: 'd', code: 'KeyD', ctrlKey: true, repeat, preventDefault() {} });
        press(false);
        press(true);
        press(true);
        assert.equal(toggles, 1, 'auto-repeat is ignored');
        uninstall();
        await flush();
    });

    await runTest('inline translate: tắt enabled lúc runtime đóng box đang mở và chặn mọi lần dịch mới', async () => {
        const env = createSandbox();
        const inlineTranslate = loadInlineTranslate(env);
        const { dom } = inlineTranslate;
        const { document, FakeElement } = env;
        const paragraph = document.body.appendChild(new FakeElement('p'));
        paragraph.text = 'Researchers reported a significant drop in new cases today.';
        dom.hitTestTextBlock = () => ({ text: paragraph.text, node: paragraph });
        const feature = env.sandbox.GestureExtension.features.inlineTranslate;
        const instance = feature.init({ getConfig: () => ({ inlineTranslate: SETTINGS }) });
        const pressHotkey = () =>
            document.emit('keydown', { key: 'd', code: 'KeyD', ctrlKey: true, preventDefault() {} });

        pressHotkey();
        await flush();
        assert.equal(paragraph.children.length, 1, 'box mở khi đang bật');
        assert.equal(env.sent.length, 1);

        instance.onConfigChange({ inlineTranslate: { ...SETTINGS, enabled: false } });
        assert.equal(paragraph.children.length, 0, 'tắt enabled đóng box đang mở ngay');

        pressHotkey();
        await flush();
        assert.equal(paragraph.children.length, 0, 'tắt enabled thì phím tắt không dịch nữa');
        assert.equal(env.sent.length, 1, 'không gửi thêm request nào');
        instance.destroy();
    });

    await runTest('inline translate: tắt enabled thì bôi đen tiếng Việt trong ô soạn thảo không hiện panel', () => {
        const snapshot = { target: {}, key: 'k1', text: 'Bệnh nhân giảm 50% triệu chứng', anchor: { x: 10, y: 10 } };
        const env = createSandbox({ selectionCore: { getEditableSelectionSnapshot: () => snapshot } });
        const inlineTranslate = loadInlineTranslate(env);
        const shown = [];
        const dom = {
            showEditableSelectionOffer: (args) => shown.push({ mode: 'offer', ...args }),
            showEditableSelectionLoading: () => shown.push({ mode: 'loading' }),
            showEditableSelectionResult: (args) => shown.push({ mode: 'result', ...args }),
            showEditableSelectionError: (args) => shown.push({ mode: 'error', ...args }),
            hideEditableSelectionPanel: () => shown.push({ mode: 'hidden' })
        };
        const manager = inlineTranslate.createEditableSelectionManager({
            getSettings: () => ({ ...SETTINGS, enabled: false }),
            dom,
            hideEditableSelectionPanelRef: {},
            getEditableSelectionState: () => ({
                editableSelectionTimer: 0,
                editableSelectionRequestId: 0,
                snapshot: null,
                translatedText: '',
                error: '',
                loading: false
            })
        });

        manager.evaluateEditableSelection();
        assert.equal(shown.at(-1).mode, 'hidden', 'enabled=false thì không hiện offer');
        assert.equal(env.sent.length, 0);
    });

    await runTest('inline translate: fontScale áp cho box mới và tính lại cả box đang mở', () => {
        const env = createSandbox();
        const inlineTranslate = loadInlineTranslate(env);
        const { dom } = inlineTranslate;
        const { document, FakeElement } = env;
        const paragraph = document.body.appendChild(new FakeElement('p'));
        paragraph.text = 'Some reasonably long source paragraph for typography sampling.';
        const near = (actual, expected) => Math.abs(parseFloat(actual) - expected) < 1e-9;

        const box = dom.createTranslationBox({ textKey: 'k', targetNode: paragraph });
        paragraph.appendChild(box);
        const content = box.firstElementChild;
        assert.ok(near(content.style.fontSize, 15.2), `mặc định 0.95 * 16px, được ${content.style.fontSize}`);

        dom.setAppearance({ ...SETTINGS, fontScale: 2 });
        assert.ok(near(content.style.fontSize, 32), 'box đang mở được tính lại theo fontScale mới');
        assert.ok(parseFloat(content.style.lineHeight) > 49, 'line-height cũng giãn theo fontScale');

        const secondBox = dom.createTranslationBox({ textKey: 'k2', targetNode: paragraph });
        assert.ok(near(secondBox.firstElementChild.style.fontSize, 32), 'box tạo sau cũng theo fontScale');

        dom.setAppearance({ ...SETTINGS, fontScale: 0.5 });
        assert.ok(near(content.style.fontSize, 12), 'fontScale nhỏ bị chặn ở sàn đọc được 12px');
    });

    await runTest('inline translate: box đóng được bằng phím Enter/Space như một cú click', () => {
        const env = createSandbox();
        const inlineTranslate = loadInlineTranslate(env);
        const { dom } = inlineTranslate;
        const { document, FakeElement } = env;
        const paragraph = document.body.appendChild(new FakeElement('p'));
        paragraph.text = 'Source paragraph for keyboard dismissal.';

        const box = dom.createTranslationBox({ textKey: 'k', targetNode: paragraph });
        paragraph.appendChild(box);
        assert.equal(box.getAttribute('role'), 'button');
        assert.equal(box.getAttribute('aria-label'), 'Đóng bản dịch');
        assert.equal(box.tabIndex, 0, 'box nhận được focus bằng phím Tab');

        let prevented = false;
        let stopped = false;
        box.emit('keydown', {
            key: 'Enter',
            preventDefault: () => {
                prevented = true;
            },
            stopPropagation: () => {
                stopped = true;
            }
        });
        assert.ok(prevented && stopped, 'Enter bị chặn mặc định và không nổi bọt');
        assert.equal(box.parentNode, null, 'Enter đóng box dù không có cú click chuột nào');

        const secondBox = dom.createTranslationBox({ textKey: 'k2', targetNode: paragraph });
        paragraph.appendChild(secondBox);
        secondBox.emit('keydown', { key: 'a', preventDefault() {}, stopPropagation() {} });
        assert.equal(secondBox.parentNode, paragraph, 'phím khác không đóng box');
        secondBox.emit('keydown', { key: ' ', preventDefault() {}, stopPropagation() {} });
        assert.equal(secondBox.parentNode, null, 'Space cũng đóng box');
    });

    await runTest('inline translate: đợt mutation dồn dập chỉ quét orphan một lần mỗi frame', async () => {
        const env = createSandbox();
        const inlineTranslate = loadInlineTranslate(env);
        const { dom } = inlineTranslate;
        const { document, FakeElement } = env;
        const paragraph = document.body.appendChild(new FakeElement('p'));
        // Nhiều element con → box chèn dạng afterend (anh em của node nguồn), nên box vẫn còn
        // trong document khi node nguồn bị gỡ — đúng nhánh orphan sweep cần dọn.
        paragraph.appendChild(new FakeElement('span'));
        paragraph.appendChild(new FakeElement('span'));

        const box = dom.createTranslationBox({ textKey: 'k', targetNode: paragraph });
        dom.insertTranslationBox(paragraph, box);
        assert.equal(box.parentNode, document.body, 'box nằm ngoài node nguồn');
        assert.equal(env.mutationObservers.length, 1, 'chèn box thì bật orphan observer');
        const observer = env.mutationObservers[0];

        paragraph.remove();
        observer.callback();
        observer.callback();
        assert.equal(box.parentNode, document.body, 'quét bị trì hoãn sang frame kế tiếp, không dọn ngay trong đợt mutation');

        await flush();
        await flush();
        assert.equal(box.parentNode, null, 'orphan bị dọn sau frame');
        assert.equal(observer.disconnected, true, 'hết box thì ngắt observer');
    });
};
