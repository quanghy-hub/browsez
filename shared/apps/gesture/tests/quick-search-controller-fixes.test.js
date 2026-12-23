// Regression tests for the quick-search controller review findings: config-off guards,
// mount-flag poisoning, image URL scheme allowlist, natural-size checks, snapshot cap/hash,
// scroll coalescing, pointermove throttling, focusin/Escape, and long-press validation.
// Harness idioms copied from quick-search-behavior.test.js (VM sandbox with a minimal fake DOM).
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');

class FakeNode {}

class FakeElement extends FakeNode {
    constructor(tagName) {
        super();
        this.tagName = String(tagName).toUpperCase();
        this.nodeName = this.tagName;
        this.className = '';
        this.children = [];
        this.parentElement = null;
        this.parentNode = null;
        this.style = {};
        this.isConnected = true;
        this.attributes = {};
        this.focusCount = 0;
        this._rect = { left: 0, top: 0, right: 200, bottom: 200, width: 200, height: 200 };
    }

    get childNodes() {
        return this.children;
    }

    appendChild(child) {
        child.parentElement = this;
        child.parentNode = this;
        this.children.push(child);
        return child;
    }

    getAttribute(name) {
        return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name] : null;
    }

    setAttribute(name, value) {
        this.attributes[name] = value;
    }

    closest() {
        return null;
    }

    querySelector() {
        return null;
    }

    contains() {
        return false;
    }

    focus() {
        this.focusCount += 1;
    }

    getBoundingClientRect() {
        return this._rect;
    }
}

class FakeImage extends FakeElement {
    constructor() {
        super('img');
        this.currentSrc = '';
        this.src = '';
        this.naturalWidth = 200;
        this.naturalHeight = 200;
        this.complete = true;
    }
}

const createEnv = () => {
    const rafQueue = [];
    const docListeners = {};
    const winListeners = {};
    const body = new FakeElement('body');
    const documentElement = new FakeElement('html');
    body.parentNode = documentElement;
    const sandbox = {
        Node: FakeNode,
        Element: FakeElement,
        HTMLElement: FakeElement,
        HTMLImageElement: FakeImage,
        HTMLInputElement: class extends FakeElement {},
        HTMLTextAreaElement: class extends FakeElement {},
        URL,
        navigator: { userAgent: 'Mozilla/5.0 (Macintosh)' },
        location: { hostname: 'victim.test', href: 'https://victim.test/page' },
        innerWidth: 1024,
        innerHeight: 768,
        setTimeout: globalThis.setTimeout.bind(globalThis),
        clearTimeout: globalThis.clearTimeout.bind(globalThis),
        requestAnimationFrame(callback) {
            rafQueue.push(callback);
            return rafQueue.length;
        },
        cancelAnimationFrame() {
            rafQueue.length = 0;
        },
        addEventListener(type, fn) {
            (winListeners[type] = winListeners[type] || []).push(fn);
        },
        removeEventListener(type, fn) {
            winListeners[type] = (winListeners[type] || []).filter((candidate) => candidate !== fn);
        },
        document: {
            body,
            documentElement,
            activeElement: null,
            addEventListener(type, fn) {
                (docListeners[type] = docListeners[type] || []).push(fn);
            },
            removeEventListener(type, fn) {
                docListeners[type] = (docListeners[type] || []).filter((candidate) => candidate !== fn);
            },
            createElement(tagName) {
                return new FakeElement(tagName);
            },
            createRange() {
                return { selectNodeContents() {} };
            }
        },
        GestureExtension: {
            features: {},
            shared: {
                touchCore: {
                    getPrimaryPoint: () => ({ x: 3, y: 4 }),
                    getDistance: () => 0
                },
                selectionCore: { isEditableTarget: () => false }
            }
        }
    };
    sandbox.globalThis = sandbox;
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    return {
        sandbox,
        docListeners,
        winListeners,
        flushRaf() {
            const queued = rafQueue.splice(0, rafQueue.length);
            queued.forEach((callback) => callback());
        },
        dispatchDoc(type, event) {
            (docListeners[type] || []).slice().forEach((fn) => fn(event));
        },
        dispatchWin(type, event) {
            (winListeners[type] || []).slice().forEach((fn) => fn(event));
        }
    };
};

const loadFiles = (sandbox, files) => {
    files.forEach((relativePath) => {
        vm.runInContext(fs.readFileSync(path.join(ROOT, relativePath), 'utf8'), sandbox, { filename: relativePath });
    });
};

// Controller wired to recording stubs for session/bubble/event managers (real image/text sessions).
const createControllerEnv = (initialConfig = {}) => {
    const env = createEnv();
    const { sandbox } = env;
    loadFiles(sandbox, [
        'content/quick-search/constants.js',
        'content/quick-search/image-session.js',
        'content/quick-search/text-session.js',
        'content/quick-search/controller.js'
    ]);
    const quickSearch = sandbox.GestureExtension.quickSearch;
    const calls = [];
    const record = (name) => (...args) => {
        calls.push({ name, args });
    };
    let touchCandidate = null;
    let longPressTimer = null;
    const sessionManager = {
        scheduleSelectionEvaluation: record('scheduleSelectionEvaluation'),
        scheduleSelectionEvaluationSoon: record('scheduleSelectionEvaluationSoon'),
        getHoverImage: () => null,
        resetHoverTimer: record('resetHoverTimer'),
        startHoverHideTimerByImage: record('startHoverHideTimerByImage'),
        setHoverImage: record('setHoverImage'),
        clearHoverTimer: record('clearHoverTimer'),
        scheduleImageEvaluation: record('scheduleImageEvaluation'),
        hideTextBubble: record('hideTextBubble'),
        hideImageBubble: record('hideImageBubble'),
        hideAllBubbles: record('hideAllBubbles'),
        syncTextBubbleToSelection: record('syncTextBubbleToSelection'),
        syncImageBubble: record('syncImageBubble'),
        clearTouchLongPress: record('clearTouchLongPress'),
        clearActiveSelection: record('clearActiveSelection'),
        setTouchCandidate(candidate) {
            touchCandidate = candidate;
            record('setTouchCandidate')(candidate);
        },
        getTouchCandidate: () => touchCandidate,
        setLongPressTimer(handler, ms) {
            longPressTimer = { handler, ms };
            record('setLongPressTimer')(handler, ms);
        },
        evaluateImageCandidate: record('evaluateImageCandidate'),
        destroy: record('destroy')
    };
    const bubbleManager = {
        hideAllBubbles: record('bubbleHideAll'),
        hideTextBubble: record('bubbleHideText'),
        hideImageBubble: record('bubbleHideImage'),
        getImageBubble: () => null,
        getTextBubble: () => null,
        isEventInsideTextBubble: () => false,
        isEventInsideImageBubble: () => false
    };
    let handlers = null;
    quickSearch.createBubbleManager = () => bubbleManager;
    quickSearch.createActions = () => ({});
    quickSearch.createActionMenu = () => ({});
    quickSearch.createSessionManager = () => sessionManager;
    quickSearch.createEventManager = (nextHandlers) => {
        handlers = nextHandlers;
        return { destroy: record('eventManagerDestroy') };
    };
    quickSearch.ui = { teardown: record('uiTeardown') };
    const controller = quickSearch.createController({
        tabActions: {},
        getConfig: () => ({ quickSearch: initialConfig })
    });
    return {
        env,
        sandbox,
        quickSearch,
        controller,
        calls,
        sessionManager,
        bubbleManager,
        getHandlers: () => handlers,
        getLongPressTimer: () => longPressTimer,
        callNames: () => calls.map((call) => call.name),
        resetCalls: () => {
            calls.length = 0;
        }
    };
};

module.exports = async ({ runTest, assert }) => {
    await runTest('quickSearch controller: enabled=false chặn mọi handler lên lịch/khớp bubble (61)', () => {
        const ctx = createControllerEnv({ enabled: true, imageSearchEnabled: true });
        const image = new FakeImage();
        ctx.controller.onConfigChange({ quickSearch: { enabled: false, imageSearchEnabled: true } });
        ctx.resetCalls();

        const handlers = ctx.getHandlers();
        handlers.onPointerUp();
        handlers.onSelectionChange();
        handlers.onTouchEnd();
        handlers.onScrollOrResize();
        handlers.onTouchStart({ target: image, touches: [{}] });
        handlers.onPointerMove({ target: image, clientX: 1, clientY: 2 });
        ctx.env.flushRaf();

        const forbidden = [
            'scheduleSelectionEvaluation',
            'scheduleSelectionEvaluationSoon',
            'syncTextBubbleToSelection',
            'syncImageBubble',
            'setTouchCandidate',
            'scheduleImageEvaluation'
        ].filter((name) => ctx.callNames().includes(name));
        assert.deepEqual(forbidden, []);
    });

    await runTest('quickSearch controller: tắt tính năng thì clearTouchLongPress + clearActiveSelection + hideAll, không lên lịch chọn (187)', () => {
        const ctx = createControllerEnv({ enabled: true, imageSearchEnabled: true });
        ctx.resetCalls();
        ctx.controller.onConfigChange({ quickSearch: { enabled: false } });
        assert.ok(ctx.callNames().includes('clearTouchLongPress'));
        assert.ok(ctx.callNames().includes('clearActiveSelection'), 'enabled=false phải clearActiveSelection');
        assert.ok(ctx.callNames().includes('hideAllBubbles'));
        assert.ok(!ctx.callNames().includes('scheduleSelectionEvaluationSoon'));
    });

    await runTest('quickSearch controller: tắt image search thì clearTouchLongPress và hideImageBubble (187)', () => {
        const ctx = createControllerEnv({ enabled: true, imageSearchEnabled: true });
        ctx.resetCalls();
        ctx.controller.onConfigChange({ quickSearch: { enabled: true, imageSearchEnabled: false } });
        assert.ok(ctx.callNames().includes('clearTouchLongPress'), 'imageSearchEnabled=false phải huỷ long-press đang chờ');
        assert.ok(ctx.callNames().includes('hideImageBubble'));
    });

    await runTest('quickSearch controller: long-press hợp lệ dùng đúng ms kể cả 0, và callback kiểm tra lại config khi bắn (132/187)', () => {
        const ctx = createControllerEnv({ enabled: true, imageSearchEnabled: true, imageLongPressMs: 0 });
        const image = new FakeImage();
        ctx.resetCalls();
        ctx.getHandlers().onTouchStart({ target: image, touches: [{}] });
        assert.equal(ctx.getLongPressTimer().ms, 0, 'imageLongPressMs=0 không được thành 320');

        ctx.controller.onConfigChange({ quickSearch: { enabled: false } });
        ctx.resetCalls();
        ctx.getLongPressTimer().handler();
        assert.ok(!ctx.callNames().includes('evaluateImageCandidate'), 'timer bắn sau khi tắt không được đánh giá ảnh');
    });

    await runTest('quickSearch controller: pointermove được throttle bằng rAF và cache target/image (72)', () => {
        const ctx = createControllerEnv({ enabled: true, imageSearchEnabled: true });
        const image = new FakeImage();
        let lookups = 0;
        const original = ctx.quickSearch.imageSession.getImageElement;
        ctx.quickSearch.imageSession.getImageElement = (target) => {
            lookups += 1;
            return original(target);
        };
        const handlers = ctx.getHandlers();
        handlers.onPointerMove({ target: image, clientX: 1, clientY: 2 });
        handlers.onPointerMove({ target: image, clientX: 5, clientY: 6 });
        handlers.onPointerMove({ target: image, clientX: 9, clientY: 10 });
        assert.equal(lookups, 0, 'chưa tới khung hình thì chưa truy vấn DOM');
        ctx.env.flushRaf();
        assert.equal(lookups, 1, 'cùng target chỉ tra ảnh một lần');
        assert.equal(ctx.callNames().filter((name) => name === 'scheduleImageEvaluation').length, 1);
    });

    await runTest('quickSearch controller: focusin ghi nhớ phần tử focus và Escape khôi phục focus (20)', () => {
        const ctx = createControllerEnv({ enabled: true, imageSearchEnabled: true });
        const handlers = ctx.getHandlers();
        assert.equal(typeof handlers.onFocusIn, 'function', 'phải có handler focusin');
        const focusable = new FakeElement('div');
        handlers.onFocusIn({ target: focusable });
        // Escape only hides/restores focus when a quick-search bubble is currently visible.
        ctx.bubbleManager.getTextBubble = () => ({ bubble: { style: { display: 'block' } } });
        ctx.resetCalls();
        handlers.onKeyDown({ key: 'Escape' });
        assert.ok(ctx.callNames().includes('hideAllBubbles'));
        assert.equal(focusable.focusCount, 1, 'Escape trả focus về phần tử đã focus trước đó');
    });

    await runTest('quickSearch index: createController ném lỗi không được làm nhiễm cờ mounted, và stub duplicate uỷ quyền cho controller thật (16/9)', () => {
        const env = createEnv();
        const { sandbox } = env;
        const realCalls = [];
        const realController = {
            onConfigChange(next) {
                realCalls.push(next);
            },
            destroy() {}
        };
        let shouldThrow = true;
        sandbox.GestureExtension.quickSearch = {
            createController: () => {
                if (shouldThrow) throw new Error('boom');
                return realController;
            }
        };
        loadFiles(sandbox, ['content/quick-search/index.js']);
        const init = sandbox.GestureExtension.features.quickSearch.init;
        const args = { tabActions: {}, getConfig: () => ({ quickSearch: { enabled: true } }) };

        assert.throws(() => init(args));
        assert.ok(!sandbox.__gestureQuickSearchMounted, 'cờ mounted phải được reset sau khi throw');

        shouldThrow = false;
        const controller = init(args);
        assert.equal(controller, realController, 'init lại phải tạo controller thật, không phải stub chết');

        const stub = init(args);
        stub.onConfigChange({ quickSearch: { enabled: false } });
        assert.deepEqual(realCalls, [{ quickSearch: { enabled: false } }], 'stub duplicate phải uỷ quyền cho controller thật');
    });

    await runTest('quickSearch image: resolveImageUrl chỉ cho phép http/https, chặn javascript/file/data/blob từ data-* (98)', () => {
        const env = createEnv();
        loadFiles(env.sandbox, ['content/quick-search/constants.js', 'content/quick-search/image-session.js']);
        const { imageSession } = env.sandbox.GestureExtension.quickSearch;

        const scripted = new FakeImage();
        scripted.setAttribute('data-src', 'javascript:alert(1)');
        assert.equal(imageSession.resolveImageUrl(scripted), '');

        const fileImage = new FakeImage();
        fileImage.setAttribute('data-original', 'file:///etc/passwd');
        assert.equal(imageSession.resolveImageUrl(fileImage), '');

        const dataImage = new FakeImage();
        dataImage.src = 'data:image/png;base64,AAAA';
        assert.equal(imageSession.resolveImageUrl(dataImage), '');

        const httpsImage = new FakeImage();
        httpsImage.src = 'https://cdn.test/cat.jpg';
        assert.equal(imageSession.resolveImageUrl(httpsImage), 'https://cdn.test/cat.jpg');

        const relative = new FakeImage();
        relative.setAttribute('data-src', '/img/cat.jpg');
        assert.equal(imageSession.resolveImageUrl(relative), 'https://victim.test/img/cat.jpg');
    });

    await runTest('quickSearch image: ảnh chưa tải/kích thước natural 0 không lọt isSearchableImage (66)', () => {
        const env = createEnv();
        loadFiles(env.sandbox, ['content/quick-search/constants.js', 'content/quick-search/image-session.js']);
        const { imageSession } = env.sandbox.GestureExtension.quickSearch;

        const unloaded = new FakeImage();
        unloaded.complete = false;
        assert.equal(imageSession.isSearchableImage(unloaded), false);

        const broken = new FakeImage();
        broken.naturalWidth = 0;
        broken.naturalHeight = 0;
        assert.equal(imageSession.isSearchableImage(broken), false, 'natural 0 không được che bằng kích thước hiển thị');

        const loaded = new FakeImage();
        assert.equal(imageSession.isSearchableImage(loaded), true);
    });

    await runTest('quickSearch text: snapshot bị cap độ dài và key dựa trên hash + đường dẫn range, không chứa toàn văn (52)', () => {
        const env = createEnv();
        loadFiles(env.sandbox, ['content/quick-search/constants.js', 'content/quick-search/text-session.js']);
        const { textSession } = env.sandbox.GestureExtension.quickSearch;
        const longText = 'x'.repeat(20000);
        const rect = { left: 0, top: 0, right: 10, bottom: 15, width: 10, height: 15 };
        const range = {
            startContainer: { nodeName: '#text' },
            endContainer: { nodeName: '#text' },
            startOffset: 0,
            endOffset: 20000,
            getClientRects: () => [rect],
            getBoundingClientRect: () => rect
        };
        env.sandbox.getSelection = () => ({
            rangeCount: 1,
            isCollapsed: false,
            toString: () => longText,
            getRangeAt: () => range
        });

        const snapshot = textSession.getSelectionSnapshot();
        assert.ok(snapshot.text.length <= 10000, `snapshot phải bị cap, hiện ${snapshot.text.length}`);
        assert.ok(snapshot.text.length < longText.length);
        assert.ok(!snapshot.key.includes('x'.repeat(50)), 'key không được chứa toàn văn');
        assert.ok(snapshot.key.includes(String(snapshot.text.length)), 'key phải chứa độ dài + hash');
    });

    await runTest('quickSearch event-manager: scroll/resize được gom bằng rAF và bỏ qua khi không có bubble nào hiện (32)', () => {
        const env = createEnv();
        loadFiles(env.sandbox, ['content/quick-search/event-manager.js']);
        let syncs = 0;
        env.sandbox.GestureExtension.quickSearch.createEventManager({
            onScrollOrResize: () => {
                syncs += 1;
            },
            hasVisibleBubble: () => true
        });
        env.dispatchWin('scroll', {});
        env.dispatchWin('scroll', {});
        env.dispatchWin('resize', {});
        assert.equal(syncs, 0, 'chưa tới khung hình thì chưa đồng bộ');
        env.flushRaf();
        assert.equal(syncs, 1, 'nhiều sự kiện scroll phải gom thành một lần đồng bộ');

        const hidden = createEnv();
        loadFiles(hidden.sandbox, ['content/quick-search/event-manager.js']);
        let hiddenSyncs = 0;
        hidden.sandbox.GestureExtension.quickSearch.createEventManager({
            onScrollOrResize: () => {
                hiddenSyncs += 1;
            },
            hasVisibleBubble: () => false
        });
        hidden.dispatchWin('scroll', {});
        hidden.flushRaf();
        assert.equal(hiddenSyncs, 0, 'không bubble nào hiện thì không đồng bộ');
    });

    await runTest('quickSearch event-manager: đăng ký focusin để mở image search bằng bàn phím (20)', () => {
        const env = createEnv();
        loadFiles(env.sandbox, ['content/quick-search/event-manager.js']);
        const focused = [];
        const manager = env.sandbox.GestureExtension.quickSearch.createEventManager({
            onFocusIn: (event) => focused.push(event.target)
        });
        const target = new FakeElement('div');
        env.dispatchDoc('focusin', { target });
        assert.deepEqual(focused, [target]);
        manager.destroy();
        env.dispatchDoc('focusin', { target });
        assert.deepEqual(focused, [target], 'destroy phải gỡ listener focusin');
    });
};
