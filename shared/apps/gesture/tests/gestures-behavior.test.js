// Behaviour tests for the gesture modules: desktop pager keys, link picking, and mobile edge scroll.
// Each test loads the real module files into a fresh VM sandbox backed by a tiny fake DOM, so no browser is needed.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const PAGE_URL = 'https://victim.test/page';

class FakeElement {
    constructor(tagName, props = {}) {
        this.tagName = String(tagName).toUpperCase();
        this.nodeType = 1;
        this.attrs = new Map();
        this.innerText = '';
        this.textContent = '';
        this.scrollTop = 0;
        this.scrollHeight = 0;
        this.clientHeight = 0;
        this.overflowY = 'visible';
        this.visible = true;
        this.classList = { add() {}, remove() {} };
        Object.assign(this, props);
    }

    getAttribute(name) {
        return this.attrs.has(name) ? this.attrs.get(name) : null;
    }

    setAttribute(name, value) {
        this.attrs.set(name, String(value));
    }

    getClientRects() {
        return this.visible ? [{}] : [];
    }

    appendChild(child) {
        return child;
    }

    closest() {
        return null;
    }
}

const createEnv = () => {
    const listeners = {};
    const registrations = [];
    const frames = [];
    let frameTime = 0;
    const body = new FakeElement('body');
    const html = new FakeElement('html');
    const document = {
        readyState: 'complete',
        body,
        head: html,
        documentElement: html,
        scrollingElement: html,
        anchors: [],
        overlays: [],
        createElement: (tagName) => new FakeElement(tagName),
        getElementById: () => null,
        querySelector: () => null,
        querySelectorAll: (selector) => (selector === 'a[href]' ? document.anchors : document.overlays)
    };
    const sandbox = {
        console: { log() {}, warn() {}, error() {} },
        setTimeout,
        clearTimeout,
        URL,
        Element: FakeElement,
        document,
        location: { href: PAGE_URL, hostname: 'victim.test', host: 'victim.test' },
        innerWidth: 400,
        getComputedStyle: (element) => ({ overflowY: element.overflowY }),
        // Frames are queued and run only by flushFrames, so each test controls when the scroll loop advances.
        requestAnimationFrame: (callback) => frames.push(callback),
        cancelAnimationFrame: (id) => {
            if (id) frames[id - 1] = null;
        },
        addEventListener(type, handler, options) {
            registrations.push({ type, options });
            (listeners[type] = listeners[type] || []).push({ handler, options });
        },
        removeEventListener(type, handler) {
            listeners[type] = (listeners[type] || []).filter((entry) => entry.handler !== handler);
        },
        GestureExtension: { shared: {}, features: {} }
    };
    sandbox.globalThis = sandbox;
    sandbox.window = sandbox;
    vm.createContext(sandbox);

    const load = (relativePath) => {
        vm.runInContext(fs.readFileSync(path.join(ROOT, relativePath), 'utf8'), sandbox, { filename: relativePath });
    };
    const emit = (type, event) => {
        for (const entry of [...(listeners[type] || [])]) entry.handler(event);
    };
    const flushFrames = () => {
        for (let guard = 0; guard < 1000; guard += 1) {
            const index = frames.findIndex((callback) => !!callback);
            if (index < 0) return;
            const callback = frames[index];
            frames[index] = null;
            frameTime += 16;
            callback(frameTime);
        }
    };

    return { sandbox, document, body, html, listeners, registrations, load, emit, flushFrames };
};

// Pager nay tích lũy hops rồi navigate một lần khi debounce timer bắn (xem gestures-desktop-fixes.test.js).
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Sự kiện giả: preventDefault đếm số lần gọi để biết trình duyệt có bị chặn cuộn hay không.
const makeEvent = (fields = {}) => ({
    cancelable: true,
    defaultPrevented: false,
    prevented: 0,
    preventDefault() {
        this.defaultPrevented = true;
        this.prevented += 1;
    },
    stopPropagation() {},
    ...fields
});

const touchCore = () => ({
    getDistance: (a, b) => Math.hypot(a.x - b.x, a.y - b.y),
    isExtensionUiTarget: () => false
});

// Thẻ <a> giả với href đã resolve như trình duyệt: new URL(raw, trang hiện tại).
const anchor = (rawHref, attrs = {}) => {
    const node = new FakeElement('a', { href: new URL(rawHref, PAGE_URL).href });
    node.setAttribute('href', rawHref);
    for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
    return node;
};

const captureOf = (options) => (typeof options === 'boolean' ? options : !!options?.capture);

const desktopPagerConfig = {
    enabled: true,
    pager: { enabled: true, hops: 3 },
    lpress: { enabled: false, ms: 400, mode: 'fg' },
    rclick: { enabled: false, mode: 'bg' },
    closeTab: { enabled: false, ms: 150 }
};

const createDesktop = () => {
    const env = createEnv();
    env.sandbox.GestureExtension.shared = {
        touchCore: touchCore(),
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
    gestures.createDesktopController({ getConfig: () => ({ gestures: { desktop: desktopPagerConfig } }) });
    return { ...env, goPageCalls };
};

const keyDown = (env, key, { target = env.body, path: composed = [target], ...fields } = {}) =>
    makeEvent({
        key,
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        target,
        composedPath: () => composed,
        ...fields
    });

const mobileConfig = ({ edge = true } = {}) => ({
    gestures: {
        mobile: {
            enabled: true,
            lpress: { enabled: false, ms: 400, mode: 'fg' },
            closeTab: { enabled: false, ms: 150 },
            edge: { enabled: edge, width: 40, side: 'left', speed: 3 }
        }
    }
});

const createMobile = (config) => {
    const env = createEnv();
    env.sandbox.GestureExtension.shared = {
        touchCore: touchCore(),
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
    const controller = env.sandbox.GestureExtension.gestures.createMobileController({ getConfig: () => config });
    return { ...env, controller };
};

// path[0] là phần tử chạm, các phần tử sau là tổ tiên theo composed path.
const touchStart = (env, path, x, y) => {
    const event = makeEvent({ touches: [{ clientX: x, clientY: y }], target: path[0], composedPath: () => path });
    env.emit('touchstart', event);
    return event;
};

const touchMove = (env, x, y) => {
    const event = makeEvent({ touches: [{ clientX: x, clientY: y }] });
    env.emit('touchmove', event);
    return event;
};

module.exports = async ({ runTest, assert }) => {
    await runTest(
        'gestures getValidLink: chỉ link http(s) thật được trả về; neo #, javascript:, data:, cùng trang, role="button" bị loại',
        () => {
            const env = createEnv();
            env.sandbox.GestureExtension.shared = { touchCore: touchCore() };
            env.load('content/gestures/gesture-utils.js');
            const { getValidLink } = env.sandbox.GestureExtension.gestures.gestureUtils;
            const pick = (node) => getValidLink({ composedPath: () => [node, env.body] });

            const real = anchor('https://other.test/post');
            assert.equal(pick(real), real);

            const rejected = [
                anchor('#'),
                anchor('#x'),
                anchor('javascript:void(0)'),
                anchor('data:text/html,hi'),
                anchor('mailto:someone@other.test'),
                anchor('https://victim.test/page#top'),
                anchor('https://other.test/x', { role: 'button' })
            ];
            for (const node of rejected) {
                assert.equal(pick(node), null, `href=${node.getAttribute('href')} phải bị loại`);
            }
        }
    );

    await runTest('gestures pager: ArrowRight bình thường lật trang sau debounce, listener đăng ký ở bubble phase (capture false)', async () => {
        const env = createDesktop();
        const event = keyDown(env, 'ArrowRight');
        env.emit('keydown', event);
        assert.deepEqual(env.goPageCalls, [], 'chưa navigate ngay — chờ debounce timer');
        assert.equal(event.defaultPrevented, true);
        await wait(280);
        assert.deepEqual(env.goPageCalls, [[1, 1, false]]);

        const keydown = env.registrations.filter((registration) => registration.type === 'keydown');
        assert.equal(keydown.length, 1);
        assert.equal(captureOf(keydown[0].options), false);
    });

    await runTest('gestures pager: keydown đã bị trang preventDefault thì pager không lật trang', () => {
        const env = createDesktop();
        env.emit('keydown', keyDown(env, 'ArrowRight', { defaultPrevented: true }));
        assert.deepEqual(env.goPageCalls, []);
    });

    await runTest(
        'gestures pager: đang mở lightbox/modal thì phím mũi tên thuộc về trang; dialog ẩn đứng trước không che dialog mở',
        async () => {
            const env = createDesktop();
            env.document.overlays = [new FakeElement('dialog', { visible: false }), new FakeElement('div', { visible: true })];
            env.emit('keydown', keyDown(env, 'ArrowLeft'));
            assert.deepEqual(env.goPageCalls, []);

            env.document.overlays = [new FakeElement('dialog', { visible: false })];
            env.emit('keydown', keyDown(env, 'ArrowLeft'));
            assert.deepEqual(env.goPageCalls, [], 'chưa navigate ngay — chờ debounce timer');
            await wait(280);
            assert.deepEqual(env.goPageCalls, [[-1, 1, false]]);
        }
    );

    await runTest('gestures pager: ô nhập trong shadow DOM (phần tử đầu composed path) không bị lật trang', () => {
        const env = createDesktop();
        const host = new FakeElement('div');
        const input = new FakeElement('input');
        // Window chỉ thấy host, còn phần tử thật nằm ở đầu composed path.
        env.emit('keydown', keyDown(env, 'ArrowRight', { target: host, path: [input, host, env.body] }));
        assert.deepEqual(env.goPageCalls, []);
    });

    await runTest(
        'gestures pager findLink: "Preview" không khớp "prev", "Trang sau" khớp "sau", "Sausage" không khớp, link trên 40 ký tự bị bỏ qua',
        () => {
            const env = createEnv();
            env.load('content/gestures/desktop-pager.js');
            const { findLink } = env.sandbox.GestureExtension.gestures.desktopPager;
            const setAnchors = (...nodes) => {
                env.document.anchors = nodes;
            };

            setAnchors(new FakeElement('a', { href: 'https://x.test/preview', innerText: 'Preview' }));
            assert.equal(findLink(['prev']), null);

            setAnchors(new FakeElement('a', { href: 'https://x.test/sausage', innerText: 'Sausage' }));
            assert.equal(findLink(['sau']), null);

            setAnchors(new FakeElement('a', { href: 'https://x.test/p/3', innerText: 'Trang sau' }));
            assert.equal(findLink(['sau']), 'https://x.test/p/3');

            const longText = 'Đọc tiếp để xem toàn bộ nội dung của bài viết này nhé';
            assert.ok(longText.length > 40);
            setAnchors(new FakeElement('a', { href: 'https://x.test/long', innerText: longText }));
            assert.equal(findLink(['tiếp']), null);

            setAnchors(new FakeElement('a', { href: 'https://x.test/n2', innerText: 'Trang »' }));
            assert.equal(findLink(['»']), 'https://x.test/n2');
        }
    );

    await runTest(
        'gestures mobile scroll findScrollTarget: chọn div cuộn được đầu tiên trong composed path; không có gì cuộn được thì trả về null',
        () => {
            const env = createEnv();
            env.load('content/gestures/mobile-scroll.js');
            const { findScrollTarget } = env.sandbox.GestureExtension.gestures.mobileScroll;
            const { body, html } = env;
            const inner = new FakeElement('div', { overflowY: 'auto', scrollHeight: 800, clientHeight: 300 });
            const text = new FakeElement('span', { overflowY: 'visible', scrollHeight: 300, clientHeight: 300 });
            const fits = new FakeElement('div', { overflowY: 'auto', scrollHeight: 300, clientHeight: 300 });
            const hidden = new FakeElement('div', { overflowY: 'hidden', scrollHeight: 800, clientHeight: 300 });

            assert.equal(findScrollTarget([text, inner, body, html]), inner);
            assert.equal(findScrollTarget([text, fits, hidden, body, html]), null);

            html.scrollHeight = 2000;
            html.clientHeight = 800;
            assert.equal(findScrollTarget([text, fits]), html, 'không có div nào thì rơi về trang nếu trang cuộn được');
        }
    );

    await runTest('gestures mobile edge: vuốt dọc ở mép rồi trôi 40px sang ngang vẫn cuộn tiếp, không đụng cuộn của trang', () => {
        const env = createMobile(mobileConfig({ edge: true }));
        const box = new FakeElement('div', { overflowY: 'auto', scrollHeight: 2000, clientHeight: 500 });
        const path = [box, env.body, env.html];

        // Chạm tại mép trái (độ mạnh 0.875), kéo lên dọc rồi lệch sang phải 40px.
        touchStart(env, path, 5, 400);
        const moves = [touchMove(env, 5, 380), touchMove(env, 20, 360), touchMove(env, 45, 340)];
        env.flushFrames();

        assert.deepEqual(
            moves.map((event) => event.prevented),
            [1, 1, 1],
            'mọi lần di chuyển đều phải chặn cuộn gốc'
        );
        assert.ok(box.scrollTop > 100, `div cuộn tới ${box.scrollTop}`);
        assert.equal(env.html.scrollTop, 0, 'trang không bị cuộn thay');
    });

    await runTest('gestures mobile edge: vuốt ngang bắt đầu ở mép thì nhả cho trình duyệt (không preventDefault, không cuộn)', () => {
        const env = createMobile(mobileConfig({ edge: true }));
        const box = new FakeElement('div', { overflowY: 'auto', scrollHeight: 2000, clientHeight: 500 });
        const path = [box, env.body, env.html];

        touchStart(env, path, 5, 400);
        const moves = [touchMove(env, 15, 405), touchMove(env, 40, 406)];
        env.flushFrames();

        assert.deepEqual(
            moves.map((event) => event.prevented),
            [0, 0]
        );
        assert.equal(box.scrollTop, 0);
    });

    await runTest(
        'gestures mobile: touchmove passive khi tắt edge scroll, non-passive khi bật, đổi theo onConfigChange và gỡ khi destroy',
        () => {
            const config = mobileConfig({ edge: false });
            const env = createMobile(config);
            const touchMoveEntries = () => env.listeners.touchmove || [];

            assert.equal(touchMoveEntries().length, 1);
            assert.equal(touchMoveEntries()[0].options.passive, true);

            config.gestures.mobile.edge.enabled = true;
            env.controller.onConfigChange();
            assert.equal(touchMoveEntries().length, 1);
            assert.equal(touchMoveEntries()[0].options.passive, false);

            config.gestures.mobile.enabled = false;
            env.controller.onConfigChange();
            assert.equal(touchMoveEntries().length, 1);
            assert.equal(touchMoveEntries()[0].options.passive, true);

            env.controller.destroy();
            assert.equal(touchMoveEntries().length, 0);
        }
    );
};
