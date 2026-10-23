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

const load = (sandbox, relativePath) => {
    vm.runInContext(fs.readFileSync(path.join(ROOT, relativePath), 'utf8'), sandbox, { filename: relativePath });
};

// Modules compare `event.source` with the global `window`, which inside a vm context is the
// context's global proxy, not the outer sandbox object. Same-window messages must use this.
const pageWindow = (sandbox) => vm.runInContext('window', sandbox);

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

module.exports = async ({ runTest, assert }) => {
    // Within the 40-character label cap enforced by sanitizeQualityLevels, so the full text survives.
    const XSS_LABEL = '<img src=x onerror=alert(1)>';

    await runTest('security: quality popup bỏ qua message lạ và render label bằng textContent (chặn XSS)', async () => {
        const sandbox = createSandbox();
        load(sandbox, 'content/video-floating/constants.js');
        load(sandbox, 'content/video-floating/core/utils.js');
        load(sandbox, 'content/video-floating/ui-controls.js');
        const { videoFloating } = sandbox.GestureExtension;
        const utils = videoFloating.core.utils;
        const popup = new FakeElement('div');
        sandbox.document.byId.set('fvp-res-popup', popup);
        const controls = videoFloating.createUiControls(
            { floatedIframe: null, iframePlaybackState: {}, curVid: null },
            { $: (id) => sandbox.document.getElementById(id), el: utils.el, formatTime: utils.formatTime, postToFloatedIframe() {} }
        );
        controls.bindQualityEvents();
        const detail = [
            { label: XSS_LABEL, value: 'hd720', active: true, type: 'yt' },
            { label: 'bad type', value: 'x', type: 'evil' },
            { label: 'bad value', value: { toString: () => 'x' }, type: 'src' }
        ];

        const otherWindow = {};
        sandbox.emit('message', { source: otherWindow, data: { type: 'fvp-page-quality-result', source: 'fvp-page-bridge', detail } });
        assert.equal(popup.children.length, 0, 'message from another window (ad iframe/opener) must be ignored');

        sandbox.emit('message', { source: pageWindow(sandbox), data: { type: 'fvp-page-quality-result', detail } });
        assert.equal(popup.children.length, 0, 'message without the bridge marker must be ignored');

        sandbox.emit('message', {
            source: pageWindow(sandbox),
            data: { type: 'fvp-page-quality-result', source: 'fvp-page-bridge', detail }
        });
        assert.equal(popup.children.length, 1, 'only the well-formed level is rendered');
        assert.equal(popup.children[0].textContent, XSS_LABEL);
        assert.equal(popup.children[0].parsedMarkup, null, 'label must never be parsed as HTML');
    });

    await runTest('security: el() chỉ đặt textContent, markup tĩnh phải đi qua elHtml', () => {
        const sandbox = createSandbox();
        load(sandbox, 'content/video-floating/constants.js');
        load(sandbox, 'content/video-floating/core/utils.js');
        const utils = sandbox.GestureExtension.videoFloating.core.utils;
        const node = utils.el('div', 'x', XSS_LABEL);
        assert.equal(node.textContent, XSS_LABEL);
        assert.equal(node.parsedMarkup, null);
        assert.ok(utils.createPlaceholder().parsedMarkup, 'static placeholder markup still renders');
    });

    await runTest('security: iframe bridge chỉ nhận lệnh có token từ parent và không broadcast state ra *', async () => {
        const parentWindow = { posted: [] };
        parentWindow.postMessage = (message, targetOrigin) => parentWindow.posted.push({ message, targetOrigin });
        const sandbox = createSandbox();
        sandbox.parent = parentWindow;
        sandbox.top = parentWindow;
        load(sandbox, 'content/video-floating/constants.js');
        load(sandbox, 'content/video-floating/core/utils.js');
        load(sandbox, 'content/video-floating/iframe-message-bridge.js');
        const { videoFloating } = sandbox.GestureExtension;
        let pauseCalls = 0;
        const video = { paused: false, muted: false, volume: 1, currentTime: 3, duration: 60, playbackRate: 1, pause: () => pauseCalls++ };
        const bridge = videoFloating.createIframeMessageBridge({
            videoManager: { getCurrentIframeVideo: () => video, getOwnVideoCount: () => 1, switchIframeVideo() {} },
            iframeUiState: { fitIdx: 0, zoomIdx: 0, rotationAngle: 0 },
            setFloatingActive() {}
        });
        bridge.install();
        const token = await videoFloating.core.utils.ensureFrameBridgeToken();
        assert.ok(token && token.length >= 16, 'token is generated in extension storage');

        bridge.postIframeState();
        assert.equal(parentWindow.posted.length, 0, 'no unsolicited state before an authenticated command');

        const send = (data, source = parentWindow) => sandbox.emit('message', { source, origin: 'https://embedder.test', data });
        send({ type: 'fvp-iframe-command', command: 'pause' });
        send({ type: 'fvp-iframe-command', command: 'pause', token: 'f'.repeat(32) });
        send({ type: 'fvp-iframe-command', command: 'pause', token }, {});
        await flush();
        assert.equal(pauseCalls, 0, 'commands without the right token or from a non-parent window are dropped');

        send({ type: 'fvp-iframe-command', command: 'pause', token });
        await flush();
        assert.equal(pauseCalls, 1);
        const statePosts = parentWindow.posted.filter((entry) => entry.message.type === 'fvp-iframe-state');
        assert.ok(statePosts.length > 0);
        assert.ok(
            statePosts.every((entry) => entry.targetOrigin === 'https://embedder.test'),
            'state goes only to the trusted parent origin'
        );

        // Commands outside the whitelist get no response even with a valid token.
        const before = parentWindow.posted.length;
        send({ type: 'fvp-iframe-command', command: 'eval-something', token });
        await flush();
        assert.equal(parentWindow.posted.length, before, 'commands outside the command whitelist are ignored');
    });

    await runTest('security: iframe bridge không gửi số video/lệnh token ra origin tùy ý (chỉ origin đã biết)', async () => {
        const parentWindow = { posted: [] };
        parentWindow.postMessage = (message, targetOrigin) => parentWindow.posted.push({ message, targetOrigin });
        const sandbox = createSandbox();
        sandbox.parent = parentWindow;
        sandbox.top = parentWindow;
        sandbox.document.referrer = 'https://embedder.test/page';
        load(sandbox, 'content/video-floating/constants.js');
        load(sandbox, 'content/video-floating/core/utils.js');
        load(sandbox, 'content/video-floating/iframe-message-bridge.js');
        const { videoFloating } = sandbox.GestureExtension;
        const childPosted = [];
        const childWindow = { postMessage: (message, targetOrigin) => childPosted.push({ message, targetOrigin }) };
        const childFrame = new FakeElement('iframe');
        childFrame.src = 'https://child.test/embed/1';
        childFrame.contentWindow = childWindow;
        sandbox.document.querySelectorAll = (selector) => (selector === 'iframe' ? [childFrame] : []);
        const bridge = videoFloating.createIframeMessageBridge({
            videoManager: { getCurrentIframeVideo: () => null, getOwnVideoCount: () => 1, switchIframeVideo() {} },
            iframeUiState: { fitIdx: 0, zoomIdx: 0, rotationAngle: 0 },
            setFloatingActive() {}
        });
        bridge.install();
        const token = await videoFloating.core.utils.ensureFrameBridgeToken();

        bridge.reportVideos({ force: true });
        const counts = parentWindow.posted.filter((entry) => entry.message.type === 'fvp-iframe-videos');
        assert.ok(counts.length > 0, 'video count is reported to the embedding page');
        assert.ok(
            counts.every((entry) => entry.targetOrigin === 'https://embedder.test'),
            'count goes only to the referrer origin, never "*"'
        );

        const send = (data, source) => sandbox.emit('message', { source, origin: 'https://embedder.test', data });
        send({ type: 'fvp-iframe-videos', count: 1 }, childWindow);
        send({ type: 'fvp-iframe-command', command: 'pause', token }, parentWindow);
        await flush();
        assert.equal(childPosted.length, 1, 'authenticated command is forwarded to the child frame');
        assert.equal(childPosted[0].targetOrigin, 'https://child.test', 'forwarded command (with token) goes only to the child origin');
        assert.equal(childPosted[0].message.token, token);
    });

    await runTest('security: page-api chỉ đổi quality sang level mà player đang có (không gán src lạ)', () => {
        const sources = [
            { src: 'https://cdn.victim.test/360.mp4', getAttribute: (name) => (name === 'label' ? '360p' : null) },
            { src: 'https://cdn.victim.test/720.mp4', getAttribute: (name) => (name === 'label' ? '720p' : null) }
        ];
        const video = { src: sources[0].src, currentSrc: sources[0].src, currentTime: 0, paused: true, querySelectorAll: () => sources };
        const sandbox = createSandbox();
        sandbox.document.querySelector = (selector) => (selector === 'video, audio' ? video : null);
        load(sandbox, 'content/video-floating/page-api.js');
        const send = (item) =>
            sandbox.emit('message', {
                source: pageWindow(sandbox),
                data: { source: 'fvp-page-bridge', type: 'fvp-page-set-quality', item }
            });

        // Both guards: same window AND the bridge marker. Neither a marker-less message nor a
        // message from another window may change the quality.
        sandbox.emit('message', {
            source: pageWindow(sandbox),
            data: { type: 'fvp-page-set-quality', item: { type: 'src', value: sources[1].src } }
        });
        sandbox.emit('message', {
            source: {},
            data: { source: 'fvp-page-bridge', type: 'fvp-page-set-quality', item: { type: 'src', value: sources[1].src } }
        });
        assert.equal(video.src, sources[0].src, 'message without the marker or from another window is ignored');

        send({ type: 'src', value: 'https://evil.test/payload.mp4', label: 'x' });
        assert.equal(video.src, sources[0].src, 'foreign URL must not be assigned to video.src');

        send({ type: 'src', value: sources[1].src, label: '720p' });
        assert.equal(video.src, sources[1].src);
    });

    await runTest('videoFloating touch seek: vuốt ngoài khung video đang phát không bị chiếm (carousel)', () => {
        const sandbox = createSandbox();
        load(sandbox, 'content/video-floating/constants.js');
        load(sandbox, 'content/video-floating/core/utils.js');
        const { videoFloating } = sandbox.GestureExtension;
        videoFloating.core.config = {
            TOUCH_SWITCH_VIDEO_EVENT: 'fvp-touch-switch-video',
            isFeatureEnabled: () => true,
            isBackgroundSeekExcluded: () => false,
            getFeatureConfig: () => ({ ...videoFloating.DEFAULT_VIDEO_FLOATING_CONFIG, throttle: 0 })
        };
        videoFloating.interactions = {};
        load(sandbox, 'content/video-floating/interactions/touch-swipe-seek.js');
        const video = {
            tagName: 'VIDEO',
            isConnected: true,
            paused: false,
            currentTime: 10,
            duration: 100,
            getBoundingClientRect: () => ({ left: 0, top: 500, right: 400, bottom: 725, width: 400, height: 225 })
        };
        const seek = videoFloating.interactions.createTouchSwipeSeek(
            {
                isFloatingGestureBlockedTarget: () => false,
                getVideoAtPoint: () => null,
                getVideo: () => video,
                getFloatingActiveVideo: () => null,
                getFloatedIframeSeekBridge: () => null
            },
            { showSeekNotice() {} }
        );
        seek.install();
        const swipe = (y) => {
            let prevented = 0;
            const touchEvent = (x) => ({
                touches: [{ clientX: x, clientY: y }],
                cancelable: true,
                preventDefault: () => prevented++,
                stopPropagation() {}
            });
            sandbox.document.emit('touchstart', touchEvent(100));
            sandbox.document.emit('touchmove', touchEvent(220));
            sandbox.document.emit('touchend', { touches: [], cancelable: true, preventDefault() {}, stopPropagation() {} });
            return prevented;
        };

        assert.equal(swipe(100), 0, 'swipe above the video must keep its default (carousel) behaviour');
        assert.equal(video.currentTime, 10);
        assert.ok(swipe(600) > 0, 'swipe on the video still seeks');
        assert.notEqual(video.currentTime, 10);
    });

    await runTest('videoFloating touch seek: vuốt dọc chỉ chuyển video khi đang nổi, iframe nhúng thường thì không', () => {
        const setup = ({ floated }) => {
            const sandbox = createSandbox();
            load(sandbox, 'content/video-floating/constants.js');
            load(sandbox, 'content/video-floating/core/utils.js');
            const { videoFloating } = sandbox.GestureExtension;
            videoFloating.core.config = {
                TOUCH_SWITCH_VIDEO_EVENT: 'fvp-touch-switch-video',
                isFeatureEnabled: () => true,
                isBackgroundSeekExcluded: () => false,
                getFeatureConfig: () => ({ ...videoFloating.DEFAULT_VIDEO_FLOATING_CONFIG, throttle: 0 })
            };
            videoFloating.interactions = {};
            // Embedded frame: window is not top. iframe-mode adds the floated class only when floated.
            sandbox.top = {};
            if (floated) sandbox.document.documentElement.classList.add('fvp-iframe-floating');
            load(sandbox, 'content/video-floating/interactions/touch-swipe-seek.js');
            const video = {
                tagName: 'VIDEO',
                isConnected: true,
                paused: false,
                currentTime: 10,
                duration: 100,
                getBoundingClientRect: () => ({ left: 0, top: 500, right: 400, bottom: 725, width: 400, height: 225 })
            };
            const seek = videoFloating.interactions.createTouchSwipeSeek(
                {
                    isFloatingGestureBlockedTarget: () => false,
                    getVideoAtPoint: () => video,
                    getVideo: () => video,
                    getFloatingActiveVideo: () => null,
                    getFloatedIframeSeekBridge: () => null
                },
                { showSeekNotice() {} }
            );
            seek.install();
            const switched = [];
            sandbox.addEventListener('fvp-touch-switch-video', (event) => switched.push(event.detail));
            return { sandbox, switched };
        };
        const verticalSwipe = (sandbox) => {
            const touch = (clientX, clientY) => ({
                touches: [{ clientX, clientY }],
                cancelable: true,
                preventDefault() {},
                stopPropagation() {}
            });
            sandbox.document.emit('touchstart', touch(200, 600));
            sandbox.document.emit('touchmove', touch(200, 540));
            sandbox.document.emit('touchend', { touches: [], cancelable: true, preventDefault() {}, stopPropagation() {} });
        };

        const embedded = setup({ floated: false });
        verticalSwipe(embedded.sandbox);
        assert.deepEqual(embedded.switched, [], 'embedded iframe: vertical swipe must not switch videos');

        const floated = setup({ floated: true });
        verticalSwipe(floated.sandbox);
        assert.deepEqual(floated.switched, [1], 'floated iframe keeps vertical switching (primitive detail)');

        // touchstart never cancels, so it can be passive; move/end must stay blocking for seek/switch.
        assert.equal(embedded.sandbox.document.listeners.touchstart[0].passive, true);
        assert.equal(embedded.sandbox.document.listeners.touchmove[0].passive, false);
        assert.equal(embedded.sandbox.document.listeners.touchend[0].passive, false);
    });

    await runTest('videoFloating touch seek: audio đang tạm dừng không chiếm vuốt ngang, audio đang phát thì vẫn tua', () => {
        const sandbox = createSandbox();
        load(sandbox, 'content/video-floating/constants.js');
        load(sandbox, 'content/video-floating/core/utils.js');
        const { videoFloating } = sandbox.GestureExtension;
        videoFloating.core.config = {
            TOUCH_SWITCH_VIDEO_EVENT: 'fvp-touch-switch-video',
            isFeatureEnabled: () => true,
            isBackgroundSeekExcluded: () => false,
            getFeatureConfig: () => ({ ...videoFloating.DEFAULT_VIDEO_FLOATING_CONFIG, throttle: 0 })
        };
        videoFloating.interactions = {};
        load(sandbox, 'content/video-floating/interactions/touch-swipe-seek.js');
        const audio = {
            tagName: 'AUDIO',
            isConnected: true,
            paused: true,
            currentTime: 10,
            duration: 100,
            getBoundingClientRect: () => ({})
        };
        const seek = videoFloating.interactions.createTouchSwipeSeek(
            {
                isFloatingGestureBlockedTarget: () => false,
                getVideoAtPoint: () => null,
                getVideo: () => audio,
                getFloatingActiveVideo: () => null,
                getFloatedIframeSeekBridge: () => null
            },
            { showSeekNotice() {} }
        );
        seek.install();
        let prevented = 0;
        const touch = (x) => ({
            touches: [{ clientX: x, clientY: 300 }],
            cancelable: true,
            preventDefault: () => prevented++,
            stopPropagation() {}
        });
        const swipe = () => {
            sandbox.document.emit('touchstart', touch(100));
            sandbox.document.emit('touchmove', touch(220));
            sandbox.document.emit('touchend', { touches: [], cancelable: true, preventDefault() {}, stopPropagation() {} });
        };

        swipe();
        assert.equal(prevented, 0, 'paused audio must not take a horizontal swipe meant for a carousel');
        assert.equal(audio.currentTime, 10);

        audio.paused = false;
        swipe();
        assert.ok(prevented > 0, 'playing audio still takes the swipe');
        assert.notEqual(audio.currentTime, 10);
    });

    await runTest('videoFloating getOriginOf: chỉ trả origin hợp lệ, không bao giờ suy ra origin của trang từ chuỗi rỗng', () => {
        const sandbox = createSandbox();
        load(sandbox, 'content/video-floating/constants.js');
        load(sandbox, 'content/video-floating/core/utils.js');
        const { getOriginOf } = sandbox.GestureExtension.videoFloating.core.utils;
        assert.equal(getOriginOf('https://child.test/embed/1?x=1'), 'https://child.test');
        assert.equal(getOriginOf(''), '');
        assert.equal(getOriginOf(undefined), '');
        assert.equal(getOriginOf('about:blank'), '');
        assert.equal(getOriginOf('/relative-only'), '');
    });

    await runTest('unblockCopy: chỉ trung hoà đúng loại sự kiện trang chặn (oncopy không đụng contextmenu)', () => {
        const run = (setup, type) => {
            const sandbox = createSandbox();
            load(sandbox, 'content/unblock-copy/index.js');
            setup(sandbox.document);
            const controller = sandbox.GestureExtension.unblockCopy.createController({
                getConfig: () => ({ unblockCopy: { enabled: true } })
            });
            const event = {
                type,
                target: sandbox.document.body,
                composedPath: () => [sandbox.document.body, sandbox.document.documentElement, sandbox.document, sandbox],
                stopImmediatePropagation() {
                    this.immediateStopped = true;
                }
            };
            // copy/cut listen on document; contextmenu/selectstart listen on window.
            (type === 'copy' ? sandbox.document : sandbox).emit(type, event);
            controller.destroy();
            return !!event.immediateStopped;
        };
        const copyOnlyPage = (doc) => {
            doc.oncopy = () => false;
        };
        assert.equal(
            run(() => {}, 'copy'),
            false,
            'page without copy protection: copy handlers run untouched'
        );
        assert.equal(run(copyOnlyPage, 'contextmenu'), false, 'copy-only page keeps its own context menu');
        assert.equal(run(copyOnlyPage, 'copy'), true, 'copy blocked by the page is unblocked');
    });

    await runTest('unblockCopy: trang thường không bị chặn contextmenu/copy/drag; trang có copy-protection thì mở khoá', () => {
        const run = ({ forceAll = false, protect = false } = {}) => {
            const sandbox = createSandbox();
            load(sandbox, 'content/unblock-copy/index.js');
            if (protect) sandbox.document.oncontextmenu = () => false;
            const controller = sandbox.GestureExtension.unblockCopy.createController({
                getConfig: () => ({ unblockCopy: { enabled: true, forceAll } })
            });
            const event = {
                type: 'contextmenu',
                target: sandbox.document.body,
                composedPath: () => [sandbox.document.body, sandbox.document.documentElement, sandbox.document, sandbox],
                stopImmediatePropagation() {
                    this.immediateStopped = true;
                }
            };
            sandbox.emit('contextmenu', event);
            const result = {
                stopped: !!event.immediateStopped,
                dragIntercepted: sandbox.document.hasListener('dragstart') || !!(sandbox.listeners.dragstart || []).length,
                handlerCleared: protect ? sandbox.document.oncontextmenu === null : undefined
            };
            controller.destroy();
            return result;
        };

        const normal = run();
        assert.equal(normal.stopped, false, 'custom context menus on normal sites keep working');
        assert.equal(normal.dragIntercepted, false, 'drag-and-drop is never intercepted');

        const protectedPage = run({ protect: true });
        assert.equal(protectedPage.stopped, true);
        assert.equal(protectedPage.handlerCleared, true);

        assert.equal(run({ forceAll: true }).stopped, true, 'force-all keeps the old aggressive behaviour');
    });

    await runTest('gestures desktop: contextmenu từ long-press cảm ứng không mở tab (tránh mở đôi trên Android)', () => {
        const sandbox = createSandbox();
        const opened = [];
        const ext = sandbox.GestureExtension;
        ext.shared.touchCore = { isExtensionUiTarget: () => false };
        ext.shared.config = { isGestureHostExcluded: () => false, getForumConfig: () => ({ enabled: false }) };
        ext.gestures = {
            gestureUtils: {
                isEditable: () => false,
                isInteractive: () => false,
                getValidLink: () => ({ href: 'https://victim.test/next' }),
                dist: () => 0,
                openTab: (href) => opened.push(href),
                closeCurrentTab() {},
                addListenerHelper: (list, target, type, handler, options) => {
                    target.addEventListener(type, handler, options);
                    list.push(() => target.removeEventListener(type, handler, options));
                }
            },
            desktopPager: { ensurePagerStyles() {} },
            stateManagers: { createLongPressManager: () => ({ cancelLongPress() {} }) }
        };
        load(sandbox, 'content/gestures/desktop.js');
        ext.gestures.createDesktopController({
            getConfig: () => ({
                gestures: {
                    desktop: {
                        enabled: true,
                        rclick: { enabled: true, mode: 'bg' },
                        lpress: { enabled: true, ms: 400, mode: 'fg' },
                        closeTab: { enabled: false },
                        pager: { enabled: false }
                    }
                }
            })
        });
        const contextMenu = (pointerType) => ({
            pointerType,
            target: sandbox.document.body,
            preventDefault() {},
            stopPropagation() {}
        });
        sandbox.emit('pointerdown', { pointerType: 'touch', button: 0, clientX: 1, clientY: 1, target: sandbox.document.body });
        sandbox.emit('contextmenu', contextMenu(undefined));
        assert.equal(opened.length, 0, 'touch long-press is left to the mobile controller');

        sandbox.emit('pointerdown', { pointerType: 'mouse', button: 2, clientX: 1, clientY: 1, target: sandbox.document.body });
        sandbox.emit('contextmenu', contextMenu('mouse'));
        assert.equal(opened.length, 1, 'mouse right-click still opens the link');
    });

    await runTest('forum: cache cấu hình chỉ nằm trong extension storage, không ghi vào localStorage của trang', async () => {
        const pageStorage = {
            getItem: () => null,
            removeItem() {
                throw new Error('page localStorage must not be used');
            },
            setItem() {
                throw new Error('page localStorage must not be used');
            }
        };
        const sandbox = createSandbox({ localStorage: pageStorage });
        load(sandbox, 'content/forum/cache.js');
        const { forumCache } = sandbox.GestureExtension;
        await forumCache.write('forum.test', { enabled: true, wide: true, minWidth: 900, gap: 2, fadeTime: 120, initDelay: 80 });
        assert.equal(sandbox.memory[forumCache.STORAGE_PREFIX + 'forum.test'].minWidth, 900);
        const cached = await forumCache.read('forum.test');
        assert.equal(cached.fadeTime, 120);
    });

    await runTest('floating iframe: lệnh chờ player load xong, không bao giờ gửi token với "*"', async () => {
        // Collaborators the top-frame controller only wires up; none of them is used by the paths under test.
        const stub = () =>
            new Proxy(function () {}, { get: (_, key) => (key === 'then' ? undefined : stub()), apply: () => stub(), set: () => true });
        const ctx = { cleanup: [], iframePlaybackState: {} };
        const sandbox = createSandbox();
        sandbox.GestureExtension.videoFloating = {
            core: {
                createContext: () => ctx,
                config: { TOUCH_SWITCH_VIDEO_EVENT: 'fvp-touch-switch', bindStorageListener: stub(), loadCfgAsync() {} }
            },
            ui: stub(),
            media: stub(),
            createFloatingSession: stub(),
            createSeekController: stub(),
            createUiControls: stub(),
            interactions: { createGesturesHandler: stub(), createDragResizeHandler: stub(), createIconHandler: stub() }
        };
        load(sandbox, 'content/video-floating/core/utils.js');
        load(sandbox, 'content/video-floating/core/controller.js');
        load(sandbox, 'content/video-floating/iframe-lifecycle.js');
        const { videoFloating } = sandbox.GestureExtension;
        const token = await videoFloating.core.utils.ensureFrameBridgeToken();
        videoFloating.createTopFrameController();
        const { seekToRatio } = videoFloating.interactions.floatedIframeSeek;

        // The browser rejects a post whose target origin differs from the window's current document, and
        // reports that asynchronously instead of throwing. So every attempt is recorded, not caught.
        const PLAYER = 'https://player.vimeo.com';
        let windowOrigin = 'https://elllo.org';
        const attempts = [];
        const delivered = [];
        const iframe = new FakeElement('iframe');
        iframe.src = `${PLAYER}/video/123`;
        iframe.contentWindow = {
            postMessage(message, targetOrigin) {
                attempts.push(targetOrigin);
                if (targetOrigin === windowOrigin) delivered.push(message);
            }
        };
        const wrapper = new FakeElement('div');
        const lifecycle = videoFloating.createIframeLifecycle(
            ctx,
            {
                $: (id) => (id === 'fvp-wrapper' ? wrapper : null),
                isFeatureEnabled: () => true,
                ensureInitialized() {},
                // Lifecycle commands go through the controller's sender, the same one the seek helper uses.
                postToFloatedIframe: () => seekToRatio(0.5)
            },
            { isFloatingShellOpen: () => false, clearWrapper() {}, showFloatingShell() {} },
            { updateVideoOrderUI() {} }
        );

        lifecycle.floatIframe(iframe, () => {});
        assert.deepEqual(attempts, [], 'nothing is posted while the player is still reloading');
        windowOrigin = PLAYER;
        iframe.emit('load');
        assert.deepEqual(attempts, [PLAYER, PLAYER], 'set-floating-active and get-state go out after the load event');
        assert.equal(delivered.length, 2);
        assert.ok(
            delivered.every((message) => message.token === token),
            'every command carries the bridge token'
        );
    });

    await runTest('floating box: resize không dính chuột, bỏ qua pointermove lạc (buttons=0) của Firefox', () => {
        const sandbox = createSandbox({ innerHeight: 800 });
        sandbox.GestureExtension.shared.touchCore = {
            getPrimaryPoint: (event) => ({ x: event.clientX, y: event.clientY }),
            isTouchLikeEvent: () => false
        };
        load(sandbox, 'content/video-floating/core/utils.js');
        load(sandbox, 'content/video-floating/interactions/drag-resize.js');
        const { videoFloating } = sandbox.GestureExtension;
        const box = new FakeElement('div');
        Object.assign(box, { offsetLeft: 100, offsetTop: 100, offsetWidth: 400, offsetHeight: 300 });
        const ctx = { box, state: {} };
        let persisted = 0;
        const handler = videoFloating.interactions.createDragResizeHandler(
            ctx,
            {
                clampBoxPosition: (rect) => rect,
                updateLeftPanelLayout() {},
                getBoxViewportInsets: () => ({ vertical: 0 }),
                getMaxBoxWidth: () => 2000,
                persistCurrentBoxLayout: () => persisted++
            },
            { resetIdle() {} }
        );
        const handle = new FakeElement('div');

        handler.beginBoxInteraction({ button: 0, pointerId: 1, clientX: 500, clientY: 400, currentTarget: handle }, 'resize', 'br');
        assert.ok(box.classList.contains('fvp-box-interacting'), 'the floated iframe is made inert while resizing');
        // Moves arrive at window level once the pointer is over the player, not at the handle.
        sandbox.emit('pointermove', { pointerId: 1, buttons: 0, clientX: 0, clientY: 0 });
        assert.equal(box.style.width, undefined, 'a stray move with no button held is ignored');
        sandbox.emit('pointermove', { pointerId: 1, buttons: 1, clientX: 560, clientY: 440 });
        assert.equal(box.style.width, '460px');
        assert.equal(box.style.height, '340px');

        sandbox.emit('pointerup', { pointerId: 1, buttons: 0, clientX: 560, clientY: 440 });
        assert.equal(persisted, 1, 'the new size is saved on release');
        assert.ok(!box.classList.contains('fvp-box-interacting'));
        assert.equal((sandbox.listeners.pointermove || []).length, 0, 'window listeners are removed');
        sandbox.emit('pointermove', { pointerId: 1, buttons: 1, clientX: 700, clientY: 600 });
        assert.equal(box.style.width, '460px', 'after release the box no longer follows the mouse');
    });

    await runTest('manifest: không expose web_accessible_resources (chống fingerprint) và Firefox min version đủ cho world MAIN', () => {
        const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
        assert.equal(manifest.web_accessible_resources, undefined);
        const gecko = manifest.browser_specific_settings?.gecko;
        if (gecko) {
            assert.ok(parseFloat(gecko.strict_min_version) >= 128, 'content_scripts world:MAIN needs Firefox 128+');
            assert.ok(gecko.data_collection_permissions, 'Firefox requires data_collection_permissions');
        }
    });
};
