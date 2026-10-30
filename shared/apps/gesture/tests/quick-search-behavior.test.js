// Behaviour tests for Quick Search: lỗi OCR hiện đúng lý do, bubble ảnh chờ con trỏ đứng yên,
// nút Dịch chèn box sau khối đoạn văn, provider dùng badge thay favicon từ xa, và dọn vùng chọn
// chỉ blur ô nhập. Mỗi test nạp file thật vào một VM sandbox với DOM giả tối thiểu, không cần trình duyệt.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');

const BLOCK_TAGS = new Set(['P', 'DIV', 'BODY', 'HTML', 'ARTICLE', 'LI', 'UL', 'OL', 'SECTION', 'H1', 'H2', 'H3']);
const OCR_KEY_ERROR = 'Thiếu API key OCR. Vào popup → API Services → OCR để nhập key của bạn.';

const QUICK_SEARCH_UI_FILES = [
    'shared/messaging.js',
    'content/quick-search/constants.js',
    'content/quick-search/ui.js',
    'content/quick-search/action-menu.js',
    'content/quick-search/session-manager.js'
];
const TRANSLATE_FILES = [
    'shared/messaging.js',
    'shared/translate-core.js',
    'shared/toast-core.js',
    'shared/dom-utils.js',
    'content/quick-search/actions.js'
];
const INLINE_DETECTOR_FILES = ['content/inline-translate/constants.js', 'content/inline-translate/text-block-detector.js'];
const OCR_FILES = ['shared/messaging.js', 'shared/toast-core.js', 'shared/dom-utils.js', 'shared/ocr-core.js'];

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
        this.offsetWidth = 0;
        this.offsetHeight = 0;
        this.isConnected = true;
        this.blurCount = 0;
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

    append(...nodes) {
        nodes.forEach((node) => this.appendChild(node));
    }

    replaceChildren() {
        this.children = [];
    }

    insertAdjacentElement(position, element) {
        // Chỉ 'afterend' được dùng trong code cần test.
        const siblings = this.parentElement.children;
        siblings.splice(siblings.indexOf(this) + 1, 0, element);
        element.parentElement = this.parentElement;
        return element;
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
    }

    attachShadow() {
        this.shadowRoot = new FakeElement('shadow-root');
        return this.shadowRoot;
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

    addEventListener(type, fn) {
        (this.listeners[type] = this.listeners[type] || []).push(fn);
    }

    blur() {
        this.blurCount += 1;
    }

    checkVisibility() {
        return true;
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

class FakeTextArea extends FakeElement {
    constructor() {
        super('textarea');
    }
}

class FakeImage extends FakeElement {
    constructor() {
        super('img');
    }
}

// Đồng hồ giả: timer chỉ chạy khi test gọi advance(ms), nên kiểm được đúng thời điểm bubble xuất hiện.
const createFakeTimers = () => {
    let now = 0;
    let nextId = 1;
    let pending = [];
    const nextDue = (until) => pending.filter((timer) => timer.at <= until).sort((a, b) => a.at - b.at || a.id - b.id)[0];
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
            let due = nextDue(target);
            while (due) {
                pending = pending.filter((timer) => timer !== due);
                now = due.at;
                due.fn();
                due = nextDue(target);
            }
            now = target;
        }
    };
};

// Sandbox mới với DOM giả. replies: bảng trả lời runtime message theo type.
const createEnv = ({ hostname = 'victim.test', replies = {}, clipboard } = {}) => {
    const created = [];
    const toasts = [];
    const timers = createFakeTimers();
    const sandbox = {
        Node: { TEXT_NODE: 3, ELEMENT_NODE: 1 },
        Element: FakeElement,
        HTMLElement: FakeElement,
        HTMLImageElement: FakeImage,
        HTMLInputElement: FakeInput,
        HTMLTextAreaElement: FakeTextArea,
        navigator: { userAgent: 'Mozilla/5.0 (Macintosh)', clipboard },
        location: { hostname, href: `https://${hostname}/page` },
        innerWidth: 1024,
        innerHeight: 768,
        setTimeout: timers.setTimeout,
        clearTimeout: timers.clearTimeout,
        getComputedStyle: (element) => ({ display: element.display }),
        document: {
            body: new FakeElement('body'),
            documentElement: new FakeElement('html'),
            activeElement: null,
            createElement(tagName) {
                const element = new FakeElement(tagName);
                created.push(element);
                return element;
            },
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
    return { sandbox, created, toasts, timers };
};

const loadFiles = (sandbox, files) => {
    files.forEach((relativePath) => {
        vm.runInContext(fs.readFileSync(path.join(ROOT, relativePath), 'utf8'), sandbox, { filename: relativePath });
    });
};

const createSessionManagerFor = (sandbox, { showImageActions = () => {} } = {}) => {
    const { quickSearch } = sandbox.GestureExtension;
    return quickSearch.createSessionManager({
        CONFIG: quickSearch.CONFIG,
        IS_ANDROID: false,
        getFeatureConfig: () => ({ enabled: true, imageSearchEnabled: true }),
        textSessionApi: {},
        imageSessionApi: {
            isSearchableImage: () => true,
            resolveImageUrl: () => 'https://cdn.test/cat.jpg',
            getImageAnchor: () => ({ x: 40, y: 50 })
        },
        selectionCore: {},
        bubbleManager: {
            hideTextBubble() {},
            hideImageBubble() {}
        },
        actionMenu: { showTextActions() {}, showImageActions }
    });
};

const translateReply = (translatedText) => ({
    'gesture-ext/translate-text': () => ({ ok: true, result: { translatedText } })
});

// <article><p>Đoạn văn có … <b>cụm chữ</b></p></article>; vùng chọn nằm trong <b>.
const buildSelectionDom = (env, selectedText) => {
    const doc = env.sandbox.document;
    const article = doc.createElement('article');
    const paragraph = doc.createElement('p');
    const bold = doc.createElement('b');
    paragraph.innerText = `Đoạn văn có ${selectedText} để thử nghiệm việc chèn bản dịch.`;
    bold.innerText = selectedText;
    article.appendChild(paragraph);
    paragraph.appendChild(bold);
    env.sandbox.getSelection = () => ({ anchorNode: bold, rangeCount: 1, isCollapsed: false });
    return { article, paragraph, bold };
};

const translateSelection = async (env, selectedText) => {
    const actions = env.sandbox.GestureExtension.quickSearch.createActions({
        tabActions: {},
        hideAllBubbles() {},
        clearActiveSelection() {},
        suppressSelectionFor() {},
        getSelectionSnapshot: () => null,
        getCurrentSelectionKey: () => ''
    });
    await actions.translateSelectedText({ text: selectedText, key: 'k', x: 12, y: 34 });
};

const assertBoxAfterParagraph = (assert, { article, paragraph, bold }) => {
    assert.equal(article.children.length, 2);
    assert.equal(article.children[0], paragraph);
    const box = article.children[1];
    assert.ok(box.classList.contains('gesture-inline-translate-box'));
    assert.equal(box.children[0].textContent, 'Bản dịch của cụm chữ');
    assert.equal(paragraph.children.length, 1, 'không có box lồng trong đoạn văn');
    assert.equal(bold.nextElementSibling, null, 'không chèn box sau thẻ <b>');
};

module.exports = async ({ runTest, assert }) => {
    await runTest('quickSearch: OCR khi thiếu API key hiện đúng lý do từ background, không hiện thông báo chung', async () => {
        const env = createEnv({
            replies: { 'gesture-ext/perform-ocr': () => ({ ok: false, error: OCR_KEY_ERROR }) }
        });
        loadFiles(env.sandbox, OCR_FILES);

        await env.sandbox.GestureExtension.shared.ocrCore.extractText('https://img.test/a.png', 5, 6);

        const last = env.toasts[env.toasts.length - 1];
        assert.equal(last.message, OCR_KEY_ERROR);
        assert.equal(last.duration, 3500);
    });

    await runTest('quickSearch: OCR thành công chép văn bản đã trim vào clipboard và báo đã chép', async () => {
        const copied = [];
        const env = createEnv({
            clipboard: {
                writeText: async (value) => {
                    copied.push(value);
                }
            },
            replies: { 'gesture-ext/perform-ocr': () => ({ ok: true, text: '  Dòng một  ' }) }
        });
        loadFiles(env.sandbox, OCR_FILES);

        await env.sandbox.GestureExtension.shared.ocrCore.extractText('https://img.test/a.png', 5, 6);

        assert.deepEqual(copied, ['Dòng một']);
        assert.equal(env.toasts[env.toasts.length - 1].message, 'Đã chép văn bản vào clipboard');
    });

    await runTest('quickSearch: OCR nhận được chữ nhưng clipboard từ chối thì báo riêng, không báo là đã chép', async () => {
        const env = createEnv({
            replies: { 'gesture-ext/perform-ocr': () => ({ ok: true, text: 'Dòng một' }) }
        });
        loadFiles(env.sandbox, OCR_FILES);

        await env.sandbox.GestureExtension.shared.ocrCore.extractText('https://img.test/a.png', 5, 6);

        assert.equal(env.toasts[env.toasts.length - 1].message, 'Đã nhận diện chữ nhưng không chép được vào clipboard');
    });

    await runTest('quickSearch: CONFIG.hoverDelay ít nhất 600 ms để bubble ảnh không bật khi lướt qua', () => {
        const env = createEnv();
        loadFiles(env.sandbox, QUICK_SEARCH_UI_FILES);
        assert.ok(env.sandbox.GestureExtension.quickSearch.CONFIG.hoverDelay >= 600);
    });

    await runTest('quickSearch: bubble ảnh chỉ hiện khi con trỏ đứng yên đủ 600 ms, mỗi lần di chuyển gia hạn lại', () => {
        const env = createEnv();
        loadFiles(env.sandbox, QUICK_SEARCH_UI_FILES);
        const shown = [];
        const sessionManager = createSessionManagerFor(env.sandbox, { showImageActions: (session) => shown.push(session) });
        const image = new FakeImage();

        sessionManager.scheduleImageEvaluation(image, { clientX: 0, clientY: 0 });
        env.timers.advance(500);
        // Pointermove thứ hai lúc t = 500 phải đặt lại đồng hồ.
        sessionManager.scheduleImageEvaluation(image, { clientX: 0, clientY: 0 });
        env.timers.advance(599);
        assert.equal(shown.length, 0, 'chưa đủ 600 ms đứng yên thì chưa hiện');
        env.timers.advance(1);
        assert.equal(shown.length, 1);
    });

    await runTest('quickSearch: nút Dịch chèn box sau khối <p> (qua text-block-detector), không chèn sau <b> đang chọn', async () => {
        const env = createEnv({ replies: translateReply('Bản dịch của cụm chữ') });
        loadFiles(env.sandbox, INLINE_DETECTOR_FILES);
        loadFiles(env.sandbox, TRANSLATE_FILES);
        const dom = buildSelectionDom(env, 'cụm chữ in đậm');

        await translateSelection(env, 'cụm chữ in đậm');

        assertBoxAfterParagraph(assert, dom);
    });

    await runTest('quickSearch: không có text-block-detector thì nút Dịch lùi tới khối display block gần nhất', async () => {
        const env = createEnv({ replies: translateReply('Bản dịch của cụm chữ') });
        loadFiles(env.sandbox, TRANSLATE_FILES);
        const dom = buildSelectionDom(env, 'cụm chữ in đậm');

        await translateSelection(env, 'cụm chữ in đậm');

        assertBoxAfterParagraph(assert, dom);
    });

    await runTest('quickSearch: Dịch lỗi thì hiện toast "Dịch lỗi, thử lại sau" tại vị trí vùng chọn và không chèn box', async () => {
        const env = createEnv({
            replies: { 'gesture-ext/translate-text': () => ({ ok: false, error: 'Dịch vụ tạm thời lỗi' }) }
        });
        loadFiles(env.sandbox, TRANSLATE_FILES);
        const { article } = buildSelectionDom(env, 'cụm chữ in đậm');

        await translateSelection(env, 'cụm chữ in đậm');

        const last = env.toasts[env.toasts.length - 1];
        assert.equal(last.message, 'Dịch lỗi, thử lại sau');
        assert.equal(last.x, 12);
        assert.equal(last.y, 34);
        assert.equal(article.children.length, 1);
    });

    await runTest('quickSearch: Dịch trả về đúng văn bản gốc thì không chèn box và không báo lỗi', async () => {
        const env = createEnv({ replies: translateReply('cụm chữ in đậm') });
        loadFiles(env.sandbox, TRANSLATE_FILES);
        const { article } = buildSelectionDom(env, 'cụm chữ in đậm');

        await translateSelection(env, 'cụm chữ in đậm');

        assert.equal(article.children.length, 1);
        assert.equal(env.toasts.length, 0);
    });

    await runTest('quickSearch: DEFAULT_SETTINGS lấy favicon theo domain (không gắn URL từ xa), badge 1–2 ký tự + color hex là fallback', () => {
        const env = createEnv();
        loadFiles(env.sandbox, QUICK_SEARCH_UI_FILES);
        const { DEFAULT_SETTINGS } = env.sandbox.GestureExtension.quickSearch;
        const providers = [...DEFAULT_SETTINGS.providers, ...DEFAULT_SETTINGS.imageProviders];

        assert.ok(providers.length > 0);
        for (const provider of providers) {
            assert.ok(!/^https?:/i.test(String(provider.icon || '')), `${provider.id} vẫn có icon từ xa`);
            assert.match(provider.domain, /^[a-z0-9.-]+\.[a-z]+$/i, `${provider.id} thiếu domain`);
            assert.ok(provider.badge && provider.badge.length >= 1 && provider.badge.length <= 2, `${provider.id} thiếu badge`);
            assert.match(provider.color, /^#[0-9a-f]{6}$/i, `${provider.id} thiếu color`);
        }
    });

    await runTest('quickSearch: bubble hiện badge ngay, rồi thay bằng favicon Google tải qua background (không <img> trỏ URL từ xa)', async () => {
        const requested = [];
        const env = createEnv({
            replies: {
                'gesture-ext/fetch-image-data-url': (payload) => {
                    requested.push(payload.url);
                    return { ok: true, dataUrl: 'data:image/png;base64,AAAA' };
                }
            }
        });
        loadFiles(env.sandbox, QUICK_SEARCH_UI_FILES);
        const { quickSearch } = env.sandbox.GestureExtension;
        let items = [];
        const actionMenu = quickSearch.createActionMenu({
            CONFIG: quickSearch.CONFIG,
            DEFAULT_SETTINGS: quickSearch.DEFAULT_SETTINGS,
            QUICK_GLYPHS: quickSearch.QUICK_GLYPHS,
            buildProviderUrl: quickSearch.buildProviderUrl,
            getFeatureConfig: () => ({ enabledProviderIds: ['google', 'chatgpt'], columns: 5 }),
            actions: {},
            sessionManager: { suppressSelectionFor() {}, hideTextBubble() {}, hideImageBubble() {} },
            bubbleManager: {
                ensureTextBubble: () => ({
                    show: (nextItems) => {
                        items = nextItems;
                    }
                })
            }
        });

        actionMenu.showTextActions({ text: 'hello', key: 'k', x: 1, y: 2 });
        const google = items.find((item) => item.label === 'Google');
        assert.equal(google.badge, 'G');
        assert.equal(google.color, '#4285f4');
        assert.equal(google.domain, 'google.com');
        assert.equal(google.icon, undefined);

        quickSearch.ui.createBubble('text').show(items, 10, 10, 5);

        const badges = env.created.filter((element) => element.className === 'gesture-quick-search-badge');
        assert.deepEqual(
            badges.map((element) => [element.textContent, element.style.background]),
            [
                ['G', '#4285f4'],
                ['C', '#10a37f']
            ]
        );

        await new Promise((resolve) => setImmediate(resolve));

        assert.deepEqual(requested, [
            'https://www.google.com/s2/favicons?domain=google.com&sz=64',
            'https://www.google.com/s2/favicons?domain=chatgpt.com&sz=64'
        ]);
        const images = env.created.filter((element) => element.tagName === 'IMG');
        assert.deepEqual(
            images.map((element) => element.src),
            ['data:image/png;base64,AAAA', 'data:image/png;base64,AAAA']
        );
        assert.ok(badges.every((badge) => badge.parentElement === null), 'badge phải được thay bằng favicon');
    });

    await runTest('quickSearch: không tải được favicon thì giữ badge', async () => {
        const env = createEnv({ replies: { 'gesture-ext/fetch-image-data-url': () => ({ ok: false, error: 'offline' }) } });
        loadFiles(env.sandbox, QUICK_SEARCH_UI_FILES);
        const { quickSearch } = env.sandbox.GestureExtension;
        quickSearch.ui.createBubble('text').show([{ label: 'Google', domain: 'google.com', badge: 'G', color: '#4285f4' }], 10, 10, 5);

        await new Promise((resolve) => setImmediate(resolve));

        assert.equal(env.created.filter((element) => element.tagName === 'IMG').length, 0);
        const badge = env.created.find((element) => element.className === 'gesture-quick-search-badge');
        assert.ok(badge.parentElement);
    });

    await runTest('quickSearch: dọn vùng chọn không blur nút đang focus, nhưng blur và thu gọn ô input', () => {
        const env = createEnv();
        loadFiles(env.sandbox, QUICK_SEARCH_UI_FILES);
        const sessionManager = createSessionManagerFor(env.sandbox);
        const doc = env.sandbox.document;

        const button = doc.createElement('button');
        doc.activeElement = button;
        sessionManager.clearActiveSelection();
        assert.equal(button.blurCount, 0, 'nút đang focus không được blur');

        const input = new FakeInput();
        input.selectionStart = 2;
        input.selectionEnd = 5;
        doc.activeElement = input;
        sessionManager.clearActiveSelection();
        assert.equal(input.blurCount, 1, 'ô input phải bị blur');
        assert.equal(input.selectionStart, 5);
        assert.equal(input.selectionEnd, 5);
    });
};
