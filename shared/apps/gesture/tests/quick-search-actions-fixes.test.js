// Regression tests for quick-search actions review findings: SPA-detached translate target,
// URL scheme allowlist before fetch/open, sibling-only stale-box removal, aria-live translation,
// SW-first copyImage for cross-origin, OCR hide/toast, style fallback, canvas cap, tracked boxes.
// Harness idioms copied from quick-search-behavior.test.js (fake DOM in a VM sandbox).
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const BLOCK_TAGS = new Set(['P', 'DIV', 'BODY', 'HTML', 'ARTICLE', 'LI', 'UL', 'OL', 'SECTION', 'H1', 'H2', 'H3', 'HEAD']);
const TRANSLATE_FILES = [
    'shared/messaging.js',
    'shared/translate-core.js',
    'shared/toast-core.js',
    'shared/dom-utils.js',
    'content/quick-search/constants.js',
    'content/quick-search/actions.js'
];

class FakeClassList {
    constructor(element) {
        this.element = element;
    }
    contains(name) {
        return this.element.className.split(/\s+/).includes(name);
    }
}

class FakeElement {
    constructor(tagName) {
        this.tagName = String(tagName).toUpperCase();
        this.nodeType = 1;
        this.className = '';
        this.classList = new FakeClassList(this);
        this.children = [];
        this.parentElement = null;
        this.innerText = '';
        this.display = BLOCK_TAGS.has(this.tagName) ? 'block' : 'inline';
        this.style = {};
        this.attrs = {};
        this.isConnected = true;
        this.listeners = {};
    }
    get childNodes() {
        return this.children;
    }
    get nextElementSibling() {
        const siblings = this.parentElement ? this.parentElement.children : [];
        return siblings[siblings.indexOf(this) + 1] || null;
    }
    appendChild(child) {
        child.parentElement = this;
        this.children.push(child);
        return child;
    }
    insertAdjacentElement(position, element) {
        const siblings = this.parentElement.children;
        siblings.splice(siblings.indexOf(this) + 1, 0, element);
        element.parentElement = this.parentElement;
        return element;
    }
    remove() {
        if (this.parentElement) {
            this.parentElement.children = this.parentElement.children.filter((node) => node !== this);
            this.parentElement = null;
        }
    }
    setAttribute(name, value) {
        this.attrs[name] = String(value);
    }
    getAttribute(name) {
        return this.attrs[name] ?? null;
    }
    addEventListener(type, fn) {
        (this.listeners[type] = this.listeners[type] || []).push(fn);
    }
    click() {
        (this.listeners.click || []).forEach((fn) => fn({ type: 'click', preventDefault() {}, stopPropagation() {} }));
    }
    focus() {}
    getContext() {
        return { drawImage() {} };
    }
    toBlob(callback) {
        callback({ type: 'image/png' });
    }
    querySelector(selector) {
        const className = selector.replace(/^\./, '');
        const search = (node) => {
            for (const child of node.children) {
                if (child.classList.contains(className)) return child;
                const found = search(child);
                if (found) return found;
            }
            return null;
        };
        return search(this);
    }
    getBoundingClientRect() {
        return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
    }
}

class FakeImage extends FakeElement {
    constructor() {
        super('img');
    }
}

const createEnv = ({ hostname = 'victim.test', replies = {}, clipboard, fetchImpl } = {}) => {
    const created = [];
    const toasts = [];
    const opened = [];
    const events = [];
    const docBody = new FakeElement('body');
    const docEl = new FakeElement('html');
    const docHead = new FakeElement('head');
    const findById = (node, id) => {
        if (!node) return null;
        if (node.id === id) return node;
        for (const child of node.children || []) {
            const found = findById(child, id);
            if (found) return found;
        }
        return null;
    };
    const sandbox = {
        URL,
        Node: { TEXT_NODE: 3, ELEMENT_NODE: 1 },
        Element: FakeElement,
        HTMLElement: FakeElement,
        HTMLImageElement: FakeImage,
        navigator: { userAgent: 'Mozilla/5.0 (Macintosh)', clipboard },
        location: { hostname, href: `https://${hostname}/page`, origin: `https://${hostname}` },
        setTimeout: (fn) => {
            fn();
            return 1;
        },
        clearTimeout() {},
        getComputedStyle: (element) => ({ display: element.display }),
        fetch: async (url) => {
            events.push(['fetch', String(url)]);
            if (fetchImpl) return fetchImpl(url);
            throw new Error('unexpected fetch');
        },
        open: (url) => {
            opened.push(String(url));
        },
        ClipboardItem: class {
            constructor(items) {
                this.items = items;
            }
        },
        document: {
            body: docBody,
            documentElement: docEl,
            head: docHead,
            activeElement: null,
            createElement(tagName) {
                const element = new FakeElement(tagName);
                created.push(element);
                return element;
            },
            getElementById: (id) => findById(docEl, id) || findById(docBody, id),
            elementsFromPoint: () => []
        },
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
        GestureExtension: { shared: {} }
    };
    sandbox.globalThis = sandbox;
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    return { sandbox, created, toasts, opened, events };
};

const loadFiles = (sandbox, files) => {
    files.forEach((relativePath) => {
        vm.runInContext(fs.readFileSync(path.join(ROOT, relativePath), 'utf8'), sandbox, { filename: relativePath });
    });
};

const translateReply = (translatedText, onCall) => ({
    'gesture-ext/translate-text': () => {
        onCall?.();
        return { ok: true, result: { translatedText } };
    }
});

const buildSelectionDom = (env, selectedText) => {
    const doc = env.sandbox.document;
    const article = doc.createElement('article');
    const paragraph = doc.createElement('p');
    const bold = doc.createElement('b');
    paragraph.innerText = `Đoạn văn có ${selectedText} để thử nghiệm việc chèn bản dịch.`;
    bold.innerText = selectedText;
    article.appendChild(paragraph);
    paragraph.appendChild(bold);
    doc.body.appendChild(article);
    env.sandbox.getSelection = () => ({ anchorNode: bold, rangeCount: 1, isCollapsed: false });
    return { article, paragraph, bold };
};

const createActions = (env, tabActions = {}) =>
    env.sandbox.GestureExtension.quickSearch.createActions({
        tabActions,
        hideAllBubbles() {},
        clearActiveSelection() {},
        suppressSelectionFor() {},
        getSelectionSnapshot: () => null,
        getCurrentSelectionKey: () => ''
    });

const translateSelection = async (env, selectedText, tabActions) => {
    const actions = createActions(env, tabActions);
    await actions.translateSelectedText({ text: selectedText, key: 'k', x: 12, y: 34 });
    return actions;
};

module.exports = async ({ runTest, assert }) => {
    // Pre-fix runOcr leaves a rejected promise unhandled; swallow so the suite can report.
    process.on('unhandledRejection', () => {});

    await runTest('quickSearch fixes: SPA removes block mid-translate -> no box inserted into detached DOM (actions.js:173)', async () => {
        let dom;
        const env = createEnv({
            replies: translateReply('Bản dịch của cụm chữ', () => {
                if (dom) dom.paragraph.isConnected = false;
            })
        });
        loadFiles(env.sandbox, TRANSLATE_FILES);
        dom = buildSelectionDom(env, 'cụm chữ in đậm');

        await translateSelection(env, 'cụm chữ in đậm');

        assert.equal(dom.article.children.length, 1, 'không chèn box khi block đã bị gỡ khỏi trang');
    });

    await runTest('quickSearch fixes: scheme allowlist blocks javascript:/data:text/html before SW fetch and window.open (actions.js:116)', async () => {
        const env = createEnv({
            replies: {
                'gesture-ext/fetch-image-data-url': (payload) => {
                    env.events.push(['sw', String(payload.url)]);
                    return { ok: true, dataUrl: 'data:image/png;base64,AAAA' };
                }
            }
        });
        loadFiles(env.sandbox, TRANSLATE_FILES);
        const actions = createActions(env, { openTab: async () => ({ ok: false }) });

        await actions.downloadImage('javascript:alert(1)', 1, 2);
        await actions.openSearchTab('data:text/html,<script>alert(1)</script>');
        await actions.openSearchTab('JaVaScRiPt:alert(1)');
        await actions.openSearchTab('https://example.com/search?q=x');

        assert.deepEqual(env.opened, ['https://example.com/search?q=x'], 'chỉ http/https được mở, không mở javascript:/data:text/html');
        assert.equal(env.events.filter(([kind]) => kind === 'fetch').length, 0, 'không fetch URL ngoài allowlist');
        assert.equal(env.events.filter(([kind]) => kind === 'sw').length, 0, 'không gửi URL ngoài allowlist xuống SW');
    });

    await runTest('quickSearch fixes: stale-box removal only removes sibling boxes directly after block, keeps nested box (actions.js:145)', async () => {
        const env = createEnv({ replies: translateReply('Bản dịch mới') });
        loadFiles(env.sandbox, TRANSLATE_FILES);
        const dom = buildSelectionDom(env, 'cụm chữ');
        const doc = env.sandbox.document;
        const nested = doc.createElement('div');
        nested.className = 'gesture-inline-translate-box';
        nested.innerText = 'nested';
        dom.paragraph.appendChild(nested);
        const stale1 = doc.createElement('div');
        stale1.className = 'gesture-inline-translate-box';
        const stale2 = doc.createElement('div');
        stale2.className = 'gesture-inline-translate-box';
        dom.article.appendChild(stale1);
        dom.article.appendChild(stale2);

        await translateSelection(env, 'cụm chữ');

        assert.ok(dom.paragraph.children.includes(nested), 'box lồng trong đoạn không bị xoá nhầm');
        assert.equal(dom.article.children.length, 2, 'cả hai box stale kề sau đoạn đều bị xoá');
        assert.equal(dom.article.children[0], dom.paragraph);
        assert.ok(dom.article.children[1].classList.contains('gesture-inline-translate-box'), 'box mới nằm ngay sau đoạn');
        assert.notEqual(dom.article.children[1], stale1);
        assert.equal(dom.article.children[1].children[0].textContent, 'Bản dịch mới');
    });

    await runTest('quickSearch fixes: translation is aria-live polite, close button reachable, box not role=button (actions.js:154)', async () => {
        const env = createEnv({ replies: translateReply('Bản dịch của cụm chữ') });
        loadFiles(env.sandbox, TRANSLATE_FILES);
        const dom = buildSelectionDom(env, 'cụm chữ in đậm');

        await translateSelection(env, 'cụm chữ in đậm');

        const box = dom.article.children[1];
        assert.ok(box, 'có box bản dịch');
        assert.notEqual(box.getAttribute('role'), 'button', 'role=button + aria-label không được nuốt nội dung bản dịch');
        const content = box.children[0];
        assert.equal(content.getAttribute('aria-live'), 'polite');
        assert.equal(content.textContent, 'Bản dịch của cụm chữ');
        const closeButton = box.children.find((child) => child.tagName === 'BUTTON');
        assert.ok(closeButton, 'có nút đóng riêng để dân keyboard/SR chạm tới');
        closeButton.click();
        assert.equal(dom.article.children.length, 1, 'bấm nút đóng thì gỡ box');
    });

    await runTest('quickSearch fixes: translate box tự inject fallback styles khi inlineTranslate vắng mặt (actions.js:128)', async () => {
        const env = createEnv({ replies: translateReply('Bản dịch của cụm chữ') });
        loadFiles(env.sandbox, TRANSLATE_FILES);
        buildSelectionDom(env, 'cụm chữ in đậm');

        await translateSelection(env, 'cụm chữ in đậm');

        const style = env.created.find((el) => el.tagName === 'STYLE' && String(el.textContent || '').includes('.gesture-inline-translate-box'));
        assert.ok(style, 'phải có <style> fallback cho box');
    });

    await runTest('quickSearch fixes: destroy() removes tracked translate boxes (actions.js:175)', async () => {
        const env = createEnv({ replies: translateReply('Bản dịch của cụm chữ') });
        loadFiles(env.sandbox, TRANSLATE_FILES);
        const dom = buildSelectionDom(env, 'cụm chữ in đậm');

        const actions = await translateSelection(env, 'cụm chữ in đậm');
        assert.equal(dom.article.children.length, 2);

        assert.equal(typeof actions.destroy, 'function', 'actions phải expose destroy/cleanup cho controller');
        actions.destroy();
        assert.equal(dom.article.children.length, 1, 'destroy gỡ mọi box đã đăng ký');
    });

    await runTest('quickSearch fixes: copyImage cross-origin goes to SW first, no page fetch first (actions.js:254)', async () => {
        const written = [];
        const env = createEnv({
            clipboard: {
                write: async (items) => {
                    written.push(items);
                }
            },
            replies: {
                'gesture-ext/fetch-image-data-url': (payload) => {
                    env.events.push(['sw', String(payload.url)]);
                    return { ok: true, dataUrl: 'data:image/png;base64,AAAA' };
                }
            },
            fetchImpl: async () => ({ ok: true, status: 200, blob: async () => ({ type: 'image/png' }) })
        });
        loadFiles(env.sandbox, TRANSLATE_FILES);
        const actions = createActions(env);

        await actions.copyImage(null, 'https://cdn.other.test/cat.jpg');

        assert.equal(written.length, 1, 'chép được ảnh');
        assert.equal(env.events[0][0], 'sw', 'SW phải được gọi trước fetch trang với URL cross-origin');
    });

    await runTest('quickSearch fixes: canvas path caps megapixels for huge images (actions.js:198)', async () => {
        const written = [];
        const env = createEnv({
            clipboard: {
                write: async (items) => {
                    written.push(items);
                }
            },
            fetchImpl: async () => {
                throw new Error('CORS');
            }
        });
        loadFiles(env.sandbox, TRANSLATE_FILES);
        const actions = createActions(env);
        const image = new FakeImage();
        image.naturalWidth = 10000;
        image.naturalHeight = 10000;

        await actions.copyImage(image, 'https://victim.test/big.jpg');

        assert.equal(written.length, 1, 'vẫn chép được qua canvas');
        const canvas = env.created.filter((el) => el.tagName === 'CANVAS').pop();
        assert.ok(canvas, 'có canvas chuyển đổi');
        assert.ok(canvas.width * canvas.height <= 16_000_000, `canvas phải bị cap megapixel, đang ${canvas.width}x${canvas.height}`);
    });

    await runTest('quickSearch fixes: runOcr rejection is caught and toasted, not unhandled (actions.js:266)', async () => {
        const env = createEnv();
        loadFiles(env.sandbox, TRANSLATE_FILES);
        env.sandbox.GestureExtension.shared.ocrCore = {
            extractText: async () => {
                throw new Error('ocr boom');
            }
        };
        const actions = createActions(env);

        await actions.runOcr('https://img.test/a.png', 5, 6);

        const last = env.toasts[env.toasts.length - 1];
        assert.ok(last && /OCR|trích xuất/i.test(last.message), `phải toast lỗi OCR, đang: ${last?.message}`);
    });

    await runTest('quickSearch fixes: OCR item hides image bubble even when runOcr throws synchronously (action-menu.js:99)', () => {
        const env = createEnv();
        loadFiles(env.sandbox, ['content/quick-search/constants.js', 'content/quick-search/action-menu.js']);
        const { quickSearch } = env.sandbox.GestureExtension;
        let hidden = false;
        let items = [];
        const actionMenu = quickSearch.createActionMenu({
            CONFIG: quickSearch.CONFIG,
            DEFAULT_SETTINGS: quickSearch.DEFAULT_SETTINGS,
            QUICK_GLYPHS: quickSearch.QUICK_GLYPHS,
            buildProviderUrl: quickSearch.buildProviderUrl,
            getFeatureConfig: () => ({ enabled: true, imageSearchEnabled: true, columns: 5 }),
            actions: {
                runOcr() {
                    throw new Error('sync boom');
                },
                downloadImage() {},
                copyImage: async () => {}
            },
            sessionManager: {
                suppressSelectionFor() {},
                hideTextBubble() {},
                hideImageBubble() {
                    hidden = true;
                }
            },
            bubbleManager: {
                ensureImageBubble: () => ({
                    show: (nextItems) => {
                        items = nextItems;
                    }
                }),
                ensureTextBubble: () => ({ show() {} })
            }
        });

        actionMenu.showImageActions({ url: 'https://img.test/a.png', x: 1, y: 2 });
        const ocrItem = items.find((item) => item.label === 'OCR');
        assert.ok(ocrItem);
        assert.doesNotThrow(() => ocrItem.onClick());
        assert.equal(hidden, true, 'bubble phải ẩn kể cả khi runOcr ném lỗi đồng bộ');
    });
};
