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

    insertBefore(child, before) {
        child.parentNode?.removeChild?.(child);
        child.parentNode = this;
        const index = before ? this.children.indexOf(before) : -1;
        if (index >= 0) this.children.splice(index, 0, child);
        else this.children.push(child);
        return child;
    }

    removeChild(child) {
        this.children = this.children.filter((node) => node !== child);
        child.parentNode = null;
        return child;
    }

    remove() {
        this.parentNode?.removeChild(this);
    }
}

// Inline style with the CSSStyleDeclaration methods the iframe agent uses.
class FakeStyle {
    constructor(initial = {}) {
        this.props = new Map(Object.entries(initial).map(([name, value]) => [name, { value, priority: '' }]));
    }
    getPropertyValue(name) {
        return this.props.get(name)?.value || '';
    }
    getPropertyPriority(name) {
        return this.props.get(name)?.priority || '';
    }
    setProperty(name, value, priority = '') {
        this.props.set(name, { value, priority });
    }
    removeProperty(name) {
        this.props.delete(name);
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
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Extension messaging as the frame channel sees it: content-script sends are recorded, and `deliver`
// plays the background's relay into this frame's runtime listeners.
const installFakeChrome = (sandbox) => {
    const runtimeListeners = [];
    const sent = [];
    const tabSends = [];
    sandbox.chrome = {
        runtime: {
            onMessage: {
                addListener: (fn) => runtimeListeners.push(fn),
                removeListener: (fn) => {
                    const index = runtimeListeners.indexOf(fn);
                    if (index >= 0) runtimeListeners.splice(index, 1);
                }
            },
            sendMessage: (message) => {
                sent.push(message);
                return Promise.resolve({ ok: true });
            }
        },
        tabs: {
            sendMessage: (...args) => {
                tabSends.push(args);
                return Promise.resolve();
            }
        }
    };
    const deliver = (to, from, data) =>
        [...runtimeListeners].forEach((fn) => fn({ type: 'gesture-ext/fvp-relay-deliver', to, from, data }));
    const relayed = () => sent.filter((message) => message.type === 'gesture-ext/fvp-relay');
    return { sent, tabSends, deliver, relayed };
};

const TOP_KEY = 'a'.repeat(32);
const PLAYER_KEY = 'd'.repeat(32);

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

    await runTest('security: iframe agent chỉ nhận lệnh qua kênh extension, bỏ qua window message giả mạo', async () => {
        const parentWindow = { posted: [] };
        parentWindow.postMessage = (message, targetOrigin) => parentWindow.posted.push({ message, targetOrigin });
        const sandbox = createSandbox();
        sandbox.parent = parentWindow;
        sandbox.top = parentWindow;
        const fake = installFakeChrome(sandbox);
        load(sandbox, 'content/video-floating/constants.js');
        load(sandbox, 'content/video-floating/core/utils.js');
        load(sandbox, 'content/video-floating/frame-channel.js');
        load(sandbox, 'content/video-floating/iframe-message-bridge.js');
        const { videoFloating } = sandbox.GestureExtension;
        let pauseCalls = 0;
        const video = { paused: false, muted: false, volume: 1, currentTime: 3, duration: 60, playbackRate: 1, pause: () => pauseCalls++ };
        const channel = videoFloating.createFrameChannel();
        const bridge = videoFloating.createIframeMessageBridge({
            videoManager: {
                getCurrentIframeVideo: () => video,
                getActiveIframeVideo: () => video,
                getOwnVideoCount: () => 1,
                switchIframeVideo() {}
            },
            setFloatingActive() {},
            channel
        });
        bridge.install();
        const stateSends = () => fake.relayed().filter((message) => message.payload.data.kind === 'state');

        bridge.postIframeState();
        assert.equal(fake.sent.length, 0, 'no unsolicited state before a command');

        // Page scripts can post anything to this window; commands are never read from window messages.
        sandbox.emit('message', {
            source: parentWindow,
            origin: 'https://embedder.test',
            data: { type: 'fvp-iframe-command', command: 'pause', token: 'f'.repeat(32) }
        });
        fake.deliver('b'.repeat(32), TOP_KEY, { kind: 'command', command: 'pause', replyTo: TOP_KEY });
        await flush();
        assert.equal(pauseCalls, 0, 'window messages and commands addressed to another frame are ignored');

        fake.deliver(channel.key, TOP_KEY, { kind: 'command', command: 'pause', replyTo: TOP_KEY, root: channel.key });
        await flush();
        assert.equal(pauseCalls, 1);
        assert.ok(stateSends().length > 0);
        assert.ok(
            stateSends().every((message) => message.payload.to === TOP_KEY && message.payload.data.root === channel.key),
            'state goes back over the channel to the controller only'
        );
        assert.ok(
            parentWindow.posted.every((entry) => entry.message.type === 'fvp-iframe-videos'),
            'only video counts and routing keys ever use postMessage'
        );

        const before = fake.sent.length;
        fake.deliver(channel.key, TOP_KEY, { kind: 'command', command: 'eval-something', replyTo: TOP_KEY });
        await flush();
        assert.equal(fake.sent.length, before, 'commands outside the whitelist are ignored');
    });

    await runTest('iframe agent: trả routing key khi parent hỏi, chuyển lệnh xuống frame con qua kênh extension', async () => {
        const parentWindow = { posted: [] };
        parentWindow.postMessage = (message, targetOrigin) => parentWindow.posted.push({ message, targetOrigin });
        const sandbox = createSandbox();
        sandbox.parent = parentWindow;
        sandbox.top = parentWindow;
        sandbox.document.referrer = 'https://embedder.test/page';
        const fake = installFakeChrome(sandbox);
        load(sandbox, 'content/video-floating/constants.js');
        load(sandbox, 'content/video-floating/core/utils.js');
        load(sandbox, 'content/video-floating/frame-channel.js');
        load(sandbox, 'content/video-floating/iframe-message-bridge.js');
        const { videoFloating } = sandbox.GestureExtension;
        const childPosted = [];
        const childWindow = { postMessage: (message, targetOrigin) => childPosted.push({ message, targetOrigin }) };
        const childFrame = new FakeElement('iframe');
        childFrame.contentWindow = childWindow;
        sandbox.document.querySelectorAll = (selector) => (selector === 'iframe' ? [childFrame] : []);
        const channel = videoFloating.createFrameChannel();
        const bridge = videoFloating.createIframeMessageBridge({
            videoManager: {
                getCurrentIframeVideo: () => null,
                getActiveIframeVideo: () => null,
                getOwnVideoCount: () => 0,
                switchIframeVideo() {}
            },
            setFloatingActive() {},
            channel
        });
        bridge.install();

        bridge.reportVideos({ force: true });
        const counts = parentWindow.posted.filter((entry) => entry.message.type === 'fvp-iframe-videos');
        assert.ok(counts.length > 0, 'video count and key are reported to the embedding page');
        assert.ok(
            counts.every((entry) => entry.targetOrigin === 'https://embedder.test' && entry.message.key === channel.key),
            'unsolicited reports go only to the referrer origin'
        );

        parentWindow.posted.length = 0;
        sandbox.emit('message', { source: parentWindow, origin: 'https://embedder.test', data: { type: 'fvp-iframe-hello' } });
        assert.equal(parentWindow.posted.length, 1);
        assert.equal(parentWindow.posted[0].message.key, channel.key);
        assert.equal(parentWindow.posted[0].targetOrigin, 'https://embedder.test');
        sandbox.emit('message', { source: {}, origin: 'https://evil.test', data: { type: 'fvp-iframe-hello' } });
        assert.equal(parentWindow.posted.length, 1, 'only the parent may ask for the key');

        const CHILD_KEY = 'c'.repeat(32);
        sandbox.emit('message', {
            source: childWindow,
            origin: 'https://child.test',
            data: { type: 'fvp-iframe-videos', count: 1, key: CHILD_KEY }
        });
        fake.deliver(channel.key, TOP_KEY, { kind: 'command', command: 'pause', replyTo: TOP_KEY, root: channel.key });
        await flush();
        const forwarded = fake.relayed().filter((message) => message.payload.to === CHILD_KEY);
        assert.equal(forwarded.length, 1, 'a frame without its own video forwards to the child that has one');
        assert.equal(forwarded[0].payload.data.command, 'pause');
        assert.equal(forwarded[0].payload.data.replyTo, TOP_KEY, 'the nested agent answers the controller directly');
        assert.equal(forwarded[0].payload.data.root, channel.key);
        assert.equal(childPosted.length, 0, 'nothing is forwarded with postMessage');
    });

    await runTest('iframe agent: không đổi style video của trang khi chưa float; thôi float thì trả style gốc', () => {
        const parentWindow = { posted: [] };
        parentWindow.postMessage = (message, targetOrigin) => parentWindow.posted.push({ message, targetOrigin });
        const sandbox = createSandbox({ HTMLMediaElement: FakeElement });
        sandbox.parent = parentWindow;
        sandbox.top = parentWindow;
        sandbox.document.referrer = 'https://embedder.test/';
        const fake = installFakeChrome(sandbox);
        const video = new FakeElement('video');
        video.style = new FakeStyle({ 'object-fit': 'cover' });
        Object.assign(video, {
            readyState: 4,
            duration: 60,
            currentTime: 1,
            paused: false,
            ended: false,
            videoWidth: 640,
            videoHeight: 360
        });
        video.rect = { left: 0, top: 0, right: 640, bottom: 360, width: 640, height: 360 };
        sandbox.document.querySelectorAll = (selector) => (selector.includes('video') ? [video] : []);
        load(sandbox, 'content/video-floating/constants.js');
        load(sandbox, 'content/video-floating/core/utils.js');
        const { videoFloating } = sandbox.GestureExtension;
        videoFloating.core.config = { TOUCH_SWITCH_VIDEO_EVENT: 'fvp-touch-switch-video' };
        for (const file of [
            'media/detector.js',
            'frame-channel.js',
            'interactions/wheel-gesture.js',
            'iframe-video-manager.js',
            'iframe-message-bridge.js',
            'iframe-gestures.js',
            'iframe-mode.js'
        ]) {
            load(sandbox, `content/video-floating/${file}`);
        }
        const controller = videoFloating.createIframeController();

        sandbox.emit('play', { target: video });
        assert.equal(video.style.getPropertyValue('object-fit'), 'cover', 'playing inside an embed does not restyle it');
        assert.equal(video.style.objectFit, undefined);
        assert.equal(video.style.transform, undefined);

        const key = parentWindow.posted.find((entry) => entry.message.type === 'fvp-iframe-videos')?.message.key;
        assert.ok(videoFloating.isFrameKey(key), 'the agent announced its routing key');
        const html = sandbox.document.documentElement;
        fake.deliver(key, TOP_KEY, { kind: 'command', command: 'set-floating-active', active: true, replyTo: TOP_KEY, root: key });
        assert.ok(html.classList.contains('fvp-iframe-floating'));
        assert.equal(video.style.getPropertyValue('object-fit'), 'contain');
        assert.equal(video.style.getPropertyPriority('object-fit'), 'important');

        fake.deliver(key, TOP_KEY, { kind: 'command', command: 'set-floating-active', active: false, replyTo: TOP_KEY, root: key });
        assert.ok(!html.classList.contains('fvp-iframe-floating'));
        assert.equal(video.style.getPropertyValue('object-fit'), 'cover', 'the page value comes back');
        assert.equal(video.style.getPropertyPriority('object-fit'), '');
        assert.equal(video.style.getPropertyValue('object-position'), '', 'properties the page never set are removed again');
        controller.destroy();
    });

    await runTest('security: mirror chết được nhận diện qua lỗi 403 của player, và chỉ đi theo canonical cùng đường dẫn', () => {
        const sandbox = createSandbox();
        load(sandbox, 'content/video-floating/constants.js');
        load(sandbox, 'content/video-floating/iframe-mode.js');
        const { resolveMirrorTarget } = sandbox.GestureExtension.videoFloating.mirrorRecovery;

        const pageUrl = 'https://dead-mirror.test/watch/clip-1';
        const canonical = 'https://working.test/watch/clip-1';
        assert.equal(
            resolveMirrorTarget({ pageUrl, canonical, failed: true }),
            'https://working.test/watch/clip-1',
            'a failing player points at the canonical host'
        );
        assert.equal(resolveMirrorTarget({ pageUrl, canonical, failed: false }), '', 'no redirect while the player is fine');
        assert.equal(
            resolveMirrorTarget({ pageUrl, canonical: 'https://working.test/watch/other-clip', failed: true }),
            '',
            'canonical has to name this page'
        );
        assert.equal(
            resolveMirrorTarget({ pageUrl, canonical: '/watch/clip-1', failed: true }),
            '',
            'a same-host canonical is not a mirror problem'
        );
        assert.equal(resolveMirrorTarget({ pageUrl, canonical: 'not a url', failed: true }), '', 'garbage canonical is ignored');
        assert.equal(resolveMirrorTarget({ pageUrl, canonical: '', failed: true }), '', 'no canonical, no redirect');
        assert.equal(resolveMirrorTarget({ pageUrl: 'not a url', canonical, failed: true }), '', 'unparsable page url is ignored');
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

    await runTest('security: page-api chỉ gỡ giới hạn xem trước của player, giữ nguyên các listener khác', async () => {
        // Artplayer emitter shape: instance.e is the live table of {name: [{fn, ctx}]}, off() filters
        // by function identity and drops the key when the list empties.
        const makeArt = () => {
            const table = {};
            const art = {
                e: table,
                on(name, fn) {
                    (table[name] = table[name] || []).push({ fn });
                },
                off(name, fn) {
                    const list = table[name];
                    if (!list) return;
                    const next = list.filter((entry) => entry.fn !== fn);
                    if (next.length) table[name] = next;
                    else delete table[name];
                }
            };
            return art;
        };
        const art = makeArt();
        const calls = { limit: 0, progress: 0, timer: 0, seeked: 0 };
        const checkSeekLimit = () => {
            calls.limit += 1;
            return false;
        };
        const checkSeekLimitOnProgress = () => {
            if (checkSeekLimit()) return;
            calls.progress += 1;
        };
        const checkSeekLimitOnPause = () => {
            checkSeekLimit();
        };
        const controlTimer = () => {
            calls.timer += 1;
        };
        const otherSeeked = () => {
            calls.seeked += 1;
        };
        art.on('seek', checkSeekLimit);
        art.on('video:seeking', checkSeekLimit);
        art.on('video:seeked', checkSeekLimit);
        art.on('video:seeked', otherSeeked);
        art.on('video:timeupdate', checkSeekLimitOnProgress);
        art.on('video:timeupdate', controlTimer);
        art.on('video:pause', checkSeekLimitOnPause);

        const sandbox = createSandbox();
        sandbox.artInstance = art;
        load(sandbox, 'content/video-floating/page-api.js');
        const suspend = (options = {}) => {
            const { from = pageWindow(sandbox), marker = 'fvp-page-bridge' } = options;
            sandbox.emit('message', { source: from, data: { source: marker, type: 'fvp-page-suspend-guards' } });
        };

        suspend({ marker: 'other-bridge' });
        suspend({ from: {} });
        assert.equal(art.e.seek.length, 1, 'a message without the marker or from another window leaves the cap in place');

        suspend();
        assert.equal(art.e.seek, undefined, 'the seek guard is detached');
        assert.equal(art.e['video:seeking'], undefined, 'the seeking guard is detached');
        assert.deepEqual(
            art.e['video:seeked'].map((entry) => entry.fn),
            [otherSeeked],
            'unrelated seeked listeners stay attached'
        );
        assert.deepEqual(
            art.e['video:timeupdate'].map((entry) => entry.fn),
            [controlTimer],
            'unrelated timeupdate listeners stay attached'
        );
        assert.equal(art.e['video:pause'], undefined, 'the pause guard is detached');

        // Nothing left can clamp playback back to the preview limit.
        art.e['video:timeupdate'].forEach((entry) => entry.fn());
        assert.equal(calls.limit, 0, 'the cap function never runs again');
        assert.equal(calls.timer, 1, 'the player keeps its own timers');
    });

    await runTest('security: page-api đặt lại vị trí phát và khởi động lại HLS sau khi player chặn tua', async () => {
        const attempts = [];
        const loads = [];
        const media = {
            duration: 300,
            _time: 5,
            get currentTime() {
                return this._time;
            },
            set currentTime(value) {
                attempts.push(value);
                // A player that refuses the first forward jump and accepts the retry.
                if (attempts.length === 1 && value > this._time + 4) return;
                this._time = value;
            }
        };
        const sandbox = createSandbox();
        sandbox.artInstance = { video: media };
        sandbox.hlsInstance = {
            startLoad(position) {
                loads.push(position);
            }
        };
        load(sandbox, 'content/video-floating/page-api.js');
        const seek = (data) => sandbox.emit('message', { source: pageWindow(sandbox), data: { source: 'fvp-page-bridge', ...data } });

        seek({ type: 'fvp-page-seek', ratio: 0.5, ignored: true, source: 'other-bridge' });
        assert.deepEqual(attempts, [], 'only our bridge marker drives the seek');

        seek({ type: 'fvp-page-seek', ratio: 0.5 });
        assert.deepEqual(attempts, [150], 'the requested ratio maps to a position inside the duration');
        assert.deepEqual(loads, [150], 'segment loading restarts at the new position');

        await wait(800);
        assert.deepEqual(attempts, [150, 150], 'a player that clamped the jump gets one more attempt');
        assert.equal(media.currentTime, 150, 'the position holds after the retry');
        assert.deepEqual(loads, [150, 150], 'the retry restarts loading again');
    });

    await runTest('security: page-api chặn trang gốc đọc tiến trình phát khi player đang nổi', () => {
        const sandbox = createSandbox();
        load(sandbox, 'content/video-floating/page-api.js');
        const seen = [];
        sandbox.addEventListener('message', (e) => seen.push(e.data && e.data.type));
        const fromChild = { name: 'player-frame' };
        const event = (data, source = fromChild) => ({
            source,
            data,
            stopImmediatePropagation() {
                this.immediateStopped = true;
            }
        });
        const setGuardMode = (active) =>
            sandbox.emit('message', event({ source: 'fvp-page-bridge', type: 'fvp-page-guard-mode', active }, pageWindow(sandbox)));

        sandbox.emit('message', event({ type: 'PLAYER_PROGRESS', currentTime: 120 }));
        assert.deepEqual(seen, ['PLAYER_PROGRESS'], 'progress passes while nothing is floating');

        setGuardMode(true);
        seen.length = 0;
        sandbox.emit('message', event({ type: 'PLAYER_PROGRESS', currentTime: 120, limitReached: true }));
        sandbox.emit('message', event({ type: 'timeupdate', currentTime: 121 }));
        sandbox.emit('message', event({ currentTime: 122 }));
        assert.deepEqual(seen, [], 'the host page never sees a position while a player is floating');
        sandbox.emit('message', event({ type: 'fvp-iframe-videos', count: 1 }));
        assert.deepEqual(seen, ['fvp-iframe-videos'], 'frame bookkeeping still reaches the extension');
        sandbox.emit('message', event({ type: 'fvp-page-seek', ratio: 0.1 }, pageWindow(sandbox)));
        assert.deepEqual(seen, ['fvp-iframe-videos', 'fvp-page-seek'], 'bridge messages from this window still pass');

        setGuardMode(false);
        sandbox.emit('message', event({ type: 'PLAYER_PROGRESS', currentTime: 130 }));
        assert.equal(seen[seen.length - 1], 'PLAYER_PROGRESS', 'normal metering resumes once the float ends');
    });

    await runTest('security: page-api gỡ lại giới hạn khi player dựng lại listener', () => {
        const intervals = [];
        const sandbox = createSandbox({
            setInterval: (fn) => {
                intervals.push(fn);
                return intervals.length;
            }
        });
        const table = {};
        const art = {
            e: table,
            on(name, fn) {
                (table[name] = table[name] || []).push({ fn });
            },
            off(name, fn) {
                const list = table[name] || [];
                const next = list.filter((entry) => entry.fn !== fn);
                if (next.length) table[name] = next;
                else delete table[name];
            }
        };
        // The real guard reads maxWatchedTime, which is how the sweep recognises it after a rebuild.
        const checkSeekLimit = () => {
            const maxWatchedTime = 0;
            return maxWatchedTime > 0;
        };
        const otherSeeked = () => {};
        art.on('seek', checkSeekLimit);
        art.on('video:seeked', checkSeekLimit);
        art.on('video:seeked', otherSeeked);
        sandbox.artInstance = art;
        load(sandbox, 'content/video-floating/page-api.js');
        sandbox.emit('message', {
            source: pageWindow(sandbox),
            data: { source: 'fvp-page-bridge', type: 'fvp-page-suspend-guards' }
        });
        assert.equal(table.seek, undefined, 'the cap is detached first');

        // A rebuilt player hands back the same guard function on a fresh registration.
        art.on('seek', checkSeekLimit);
        assert.equal(table.seek.length, 1, 'the guard is back');
        assert.equal(intervals.length, 1, 'a keep-alive sweep was scheduled after the detach');
        intervals[0]();
        assert.equal(table.seek, undefined, 'the keep-alive detaches it again');
        assert.deepEqual(
            table['video:seeked'].map((entry) => entry.fn),
            [otherSeeked],
            'the player keeps its own listeners'
        );
    });

    await runTest('security: page-api nhận diện đồng hồ xem thử bằng cách đọc, không vá API trang', () => {
        class FakeStorage {
            constructor(initial = {}) {
                this.data = new Map(Object.entries(initial));
            }
            get length() {
                return this.data.size;
            }
            key(index) {
                return [...this.data.keys()][index] ?? null;
            }
            getItem(key) {
                return this.data.has(key) ? this.data.get(key) : null;
            }
            setItem(key, value) {
                this.data.set(key, String(value));
            }
            removeItem(key) {
                this.data.delete(key);
            }
        }

        const nativeSetItem = FakeStorage.prototype.setItem;
        const timeouts = [];
        const setIntervalStub = () => 0;
        const clearIntervalStub = () => {};
        const sandbox = createSandbox({
            Storage: FakeStorage,
            localStorage: new FakeStorage({ vip_locked_movie_2061: '1', vip_watch_sec_movie_2061: '90', theme: 'dark' }),
            sessionStorage: new FakeStorage({ vip_watch_sec_movie_2061: '90' }),
            setInterval: setIntervalStub,
            clearInterval: clearIntervalStub,
            setTimeout: (fn, delay) => {
                timeouts.push({ fn, delay });
                return timeouts.length;
            }
        });
        load(sandbox, 'content/video-floating/page-api.js');

        // A spent allowance from an earlier visit is dropped so the next visit starts from zero.
        assert.equal(sandbox.localStorage.getItem('vip_locked_movie_2061'), null, 'a lock left over from an earlier visit is gone');
        assert.equal(sandbox.localStorage.getItem('vip_watch_sec_movie_2061'), null, 'the spent allowance is reset');
        assert.equal(sandbox.sessionStorage.getItem('vip_watch_sec_movie_2061'), null, 'session copies go too');
        assert.equal(sandbox.localStorage.getItem('theme'), 'dark', 'unrelated page state is untouched');
        assert.equal(sandbox.__fvpPreviewMeterStopped, true, 'a stale meter key proves this site meters previews');

        // No hook: the page keeps its own timer and storage methods.
        assert.equal(sandbox.setInterval, setIntervalStub, 'setInterval is the page native');
        assert.equal(sandbox.clearInterval, clearIntervalStub, 'clearInterval is the page native');
        assert.equal(FakeStorage.prototype.setItem, nativeSetItem, 'setItem is the page native');
        sandbox.localStorage.setItem('vip_watch_sec_movie_1', '5');
        assert.equal(sandbox.localStorage.getItem('vip_watch_sec_movie_1'), '5', 'a meter write lands untouched');

        // With the meter known, the page is deaf to its own player's progress: a reported position past
        // the allowance is what locks a long video even when nothing is floating.
        const seenByPage = [];
        sandbox.addEventListener('message', (event) => seenByPage.push(event.data?.type));
        const fromChild = (data) => ({
            source: { name: 'player-frame' },
            data,
            stopImmediatePropagation() {
                this.immediateStopped = true;
            }
        });
        sandbox.emit('message', fromChild({ type: 'PLAYER_PROGRESS', currentTime: 127 }));
        assert.deepEqual(seenByPage, [], 'progress past the allowance never reaches the page');
        sandbox.emit('message', fromChild({ type: 'fvp-iframe-videos', count: 1 }));
        assert.deepEqual(seenByPage, ['fvp-iframe-videos'], 'frame bookkeeping still gets through');

        // A page that starts metering later is caught by the delayed read, without a hook.
        const laterTimeouts = [];
        const later = createSandbox({
            Storage: FakeStorage,
            localStorage: new FakeStorage({}),
            sessionStorage: new FakeStorage({}),
            setTimeout: (fn, delay) => {
                laterTimeouts.push({ fn, delay });
                return laterTimeouts.length;
            }
        });
        load(later, 'content/video-floating/page-api.js');
        assert.ok(!later.__fvpPreviewMeterStopped, 'a page without the meter is not flagged');
        later.localStorage.setItem('vip_watch_sec_movie_9', '12');
        laterTimeouts[0].fn();
        assert.equal(later.__fvpPreviewMeterStopped, true, 'the meter key is what flags the tab');
        assert.equal(later.localStorage.getItem('vip_watch_sec_movie_9'), null, 'the spent key is dropped once');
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
            doc.body.setAttribute('oncopy', 'return false');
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
            if (protect) sandbox.document.body.setAttribute('oncontextmenu', 'return false');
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
                handlerCleared: protect ? !sandbox.document.body.hasAttribute('oncontextmenu') : undefined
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

    await runTest('floating iframe: controller chỉ gửi lệnh qua kênh extension tới key player đã báo, lọc state theo root và kiểu', () => {
        // Collaborators the top-frame controller only wires up; none of them is used by the paths under test.
        const stub = () =>
            new Proxy(function () {}, { get: (_, key) => (key === 'then' ? undefined : stub()), apply: () => stub(), set: () => true });
        const adopted = [];
        const sandbox = createSandbox();
        const fake = installFakeChrome(sandbox);
        sandbox.GestureExtension.videoFloating = {
            core: {
                config: {
                    TOUCH_SWITCH_VIDEO_EVENT: 'fvp-touch-switch',
                    bindStorageListener: stub(),
                    loadCfgAsync() {},
                    isFeatureEnabled: () => true
                }
            },
            ui: stub(),
            media: stub(),
            createFloatingSession: () =>
                new Proxy(
                    { adoptFrameKey: (iframe, key) => adopted.push(key) },
                    { get: (target, key) => (key in target ? target[key] : stub()) }
                ),
            createSeekController: stub(),
            createUiControls: stub(),
            interactions: { createGesturesHandler: stub(), createDragResizeHandler: stub(), createIconHandler: stub() }
        };
        load(sandbox, 'content/video-floating/core/state.js');
        load(sandbox, 'content/video-floating/core/utils.js');
        load(sandbox, 'content/video-floating/frame-channel.js');
        load(sandbox, 'content/video-floating/core/controller.js');
        const { videoFloating } = sandbox.GestureExtension;
        const createContext = videoFloating.core.createContext;
        let ctx = null;
        videoFloating.core.createContext = () => (ctx = createContext());
        videoFloating.createTopFrameController();
        const { seekToRatio } = videoFloating.interactions.floatedIframeSeek;

        const iframe = new FakeElement('iframe');
        iframe.contentWindow = {
            postMessage() {
                throw new Error('commands must never go through postMessage');
            }
        };
        sandbox.document.querySelectorAll = (selector) => (selector === 'iframe' ? [iframe] : []);
        ctx.floatedIframe = iframe;
        seekToRatio(0.5);
        assert.equal(fake.relayed().length, 0, 'nothing is sent before the player announced its key');

        sandbox.emit('message', { source: {}, data: { type: 'fvp-iframe-videos', count: 1, key: 'e'.repeat(32) } });
        assert.equal(adopted.length, 0, 'keys from windows that are not our iframes are ignored');
        sandbox.emit('message', { source: iframe.contentWindow, data: { type: 'fvp-iframe-videos', count: 1, key: PLAYER_KEY } });
        assert.equal(adopted.length, 1);
        assert.equal(adopted[0], PLAYER_KEY, 'the floated player key is handed to the lifecycle');

        ctx.floatedIframeKey = PLAYER_KEY;
        seekToRatio(0.5);
        const [command] = fake.relayed();
        assert.equal(command.payload.to, PLAYER_KEY);
        assert.equal(command.payload.data.kind, 'command');
        assert.equal(command.payload.data.command, 'seek-to-ratio');
        assert.equal(command.payload.data.root, PLAYER_KEY);
        const controllerKey = command.payload.from;
        assert.equal(command.payload.data.replyTo, controllerKey);

        fake.deliver(controllerKey, PLAYER_KEY, { kind: 'state', root: 'e'.repeat(32), state: { duration: 99 } });
        assert.equal(ctx.iframePlaybackState.duration, 0, 'state for another floated frame is ignored');
        fake.deliver(controllerKey, PLAYER_KEY, {
            kind: 'state',
            root: PLAYER_KEY,
            state: { duration: 120, currentTime: 'x', paused: false, fitIdx: 2, volume: Infinity, polluted: 1 }
        });
        assert.equal(ctx.iframePlaybackState.duration, 120);
        assert.equal(ctx.iframePlaybackState.paused, false);
        assert.equal(ctx.iframePlaybackState.currentTime, 0, 'wrongly typed fields are dropped');
        assert.equal(ctx.iframePlaybackState.volume, 1, 'non-finite numbers are dropped');
        assert.equal(ctx.iframePlaybackState.fitIdx, 0, 'presentation stays owned by the top frame');
        assert.equal(ctx.iframePlaybackState.polluted, undefined, 'unknown fields are dropped');
    });

    await runTest('floating iframe: dùng moveBefore để player không tải lại; không có thì chờ key mới sau khi load', () => {
        const sandbox = createSandbox();
        load(sandbox, 'content/video-floating/constants.js');
        load(sandbox, 'content/video-floating/core/state.js');
        load(sandbox, 'content/video-floating/core/utils.js');
        load(sandbox, 'content/video-floating/frame-channel.js');
        load(sandbox, 'content/video-floating/video-presentation-helper.js');
        load(sandbox, 'content/video-floating/iframe-lifecycle.js');
        const { videoFloating } = sandbox.GestureExtension;
        const ctx = videoFloating.core.createContext();
        const wrapper = new FakeElement('div');
        const commands = [];
        const lifecycle = videoFloating.createIframeLifecycle(
            ctx,
            {
                $: (id) => (id === 'fvp-wrapper' ? wrapper : null),
                isFeatureEnabled: () => true,
                ensureInitialized() {},
                postToFloatedIframe: (cmd) => commands.push(cmd)
            },
            { isFloatingShellOpen: () => false, clearWrapper() {}, showFloatingShell() {} },
            { updateVideoOrderUI() {} }
        );
        const page = new FakeElement('div');
        const iframe = new FakeElement('iframe');
        const hellos = [];
        iframe.contentWindow = { postMessage: (message, targetOrigin) => hellos.push([message.type, targetOrigin]) };
        page.appendChild(iframe);
        let moves = 0;
        const withMoveBefore = (node) => {
            node.moveBefore = (child, before) => {
                moves++;
                node.insertBefore(child, before);
            };
        };
        withMoveBefore(wrapper);
        withMoveBefore(page);
        ctx.iframeFrameKeys.set(iframe, PLAYER_KEY);

        lifecycle.floatIframe(iframe, () => {});
        assert.equal(moves, 1, 'the iframe is moved, not removed and re-inserted');
        assert.equal(iframe.parentNode, wrapper);
        assert.equal(page.children[0].className, 'fvp-ph', 'a placeholder keeps its slot in the page');
        assert.equal(ctx.floatedIframeKey, PLAYER_KEY, 'a player that kept its state keeps its key');
        assert.equal(commands[0].command, 'set-floating-active');
        assert.equal(commands[0].reloaded, false, 'no auto-play hack for a player that did not reload');
        assert.equal(hellos[0][0], 'fvp-iframe-hello');

        lifecycle.restoreFloatedIframe({ clearRefs: true });
        assert.equal(iframe.parentNode, page);
        assert.equal(page.children.length, 1, 'the placeholder is gone');
        assert.equal(commands.at(-1).active, false);
        assert.equal(ctx.iframeFrameKeys.get(iframe), PLAYER_KEY, 'the agent survived the round trip, so its key stays valid');

        delete wrapper.moveBefore;
        delete page.moveBefore;
        commands.length = 0;
        lifecycle.floatIframe(iframe, () => {});
        assert.equal(iframe.parentNode, wrapper);
        assert.equal(ctx.floatedIframeKey, '', 'a reloading player is never addressed with its old key');
        assert.equal(commands.length, 0);
        iframe.emit('load');
        assert.equal(hellos.at(-1)[0], 'fvp-iframe-hello', 'the fresh document is asked for its key after load');
        lifecycle.adoptFrameKey(iframe, 'e'.repeat(32));
        assert.equal(commands[0].command, 'set-floating-active');
        assert.equal(commands[0].reloaded, true);
    });

    await runTest('videoFloating seek: cuộn ngang/phím mũi tên ngoài khung video không tua video ở chỗ khác trên trang', () => {
        const sandbox = createSandbox({ innerWidth: 1200, innerHeight: 800 });
        load(sandbox, 'content/video-floating/constants.js');
        load(sandbox, 'content/video-floating/core/utils.js');
        const { videoFloating } = sandbox.GestureExtension;
        videoFloating.core.config = {
            isFeatureEnabled: () => true,
            isBackgroundSeekExcluded: () => false,
            getFeatureConfig: () => ({ ...videoFloating.DEFAULT_VIDEO_FLOATING_CONFIG })
        };
        videoFloating.interactions = {};
        const video = new FakeElement('video');
        Object.assign(video, { duration: 100, currentTime: 10, paused: false });
        video.rect = { left: 0, top: 0, right: 400, bottom: 225, width: 400, height: 225 };
        const table = new FakeElement('div');
        table.rect = { left: 0, top: 500, right: 400, bottom: 600, width: 400, height: 100 };
        // Ancestors in the hit-test stack contain the video, as <main>/<body>/<html> do on real pages.
        const main = new FakeElement('main');
        const { body, documentElement: html } = sandbox.document;
        [main, body, html].forEach((node) => {
            node.querySelector = () => video;
        });
        sandbox.document.elementsFromPoint = (x, y) => (y < 225 ? [video, main, body, html] : [table, main, body, html]);
        videoFloating.media = {
            detector: {
                isDetectableVideo: () => true,
                getDirectVideoSequence: () => [video],
                getDirectVideos: () => [video],
                getFullscreenMedia: () => null
            }
        };
        load(sandbox, 'content/video-floating/interactions/video-target-finder.js');
        load(sandbox, 'content/video-floating/interactions/wheel-keyboard-seek.js');
        const finder = videoFloating.interactions.createVideoTargetFinder();
        assert.equal(finder.getVideoAtPoint(100, 550), null, 'a point over the table is not over the video');
        assert.equal(finder.getVideoAtPoint(100, 100), video);

        videoFloating.interactions.createWheelKeyboardSeek(finder, { showSeekNotice() {} }).install();
        const input = (type, init) => {
            let prevented = 0;
            const event = {
                cancelable: true,
                preventDefault: () => prevented++,
                stopPropagation() {},
                stopImmediatePropagation() {},
                ...init
            };
            if (type === 'keydown') sandbox.document.emit(type, event);
            else sandbox.emit(type, event);
            return prevented;
        };
        assert.equal(input('wheel', { deltaX: 40, deltaY: 0, clientX: 100, clientY: 550, target: table }), 0, 'the table keeps scrolling');
        assert.equal(video.currentTime, 10);
        input('pointermove', { clientX: 100, clientY: 550 });
        assert.equal(input('keydown', { key: 'ArrowRight', target: table }), 0, 'arrow keys stay with the page');
        assert.equal(video.currentTime, 10);

        assert.equal(input('wheel', { deltaX: 40, deltaY: 0, clientX: 100, clientY: 100, target: video }), 1);
        assert.notEqual(video.currentTime, 10, 'a horizontal scroll over the video still seeks it');
    });

    await runTest('auto-sync: clip tự phát khi cuộn feed không thay video đang nổi, video người dùng bấm phát thì có', async () => {
        const activation = { isActive: false };
        const sandbox = createSandbox({
            HTMLVideoElement: FakeElement,
            navigator: { userActivation: activation },
            performance: { now: () => 10000 }
        });
        load(sandbox, 'content/video-floating/constants.js');
        load(sandbox, 'content/video-floating/core/utils.js');
        const { videoFloating } = sandbox.GestureExtension;
        videoFloating.core.config = { isFeatureEnabled: () => true };
        videoFloating.media = {
            detector: {
                getDirectVideos: () => [],
                isDetectableVideo: () => true,
                isVideoActivelyPlaying: () => true,
                isVideoAutoSyncCandidate: () => true
            }
        };
        load(sandbox, 'content/video-floating/media/auto-sync.js');
        const ctx = { curVid: new FakeElement('video'), box: { style: { display: 'flex' } }, state: {}, cleanup: [] };
        const autoSync = videoFloating.media.createAutoSync(ctx);
        const floated = [];
        autoSync.setFloatingSession({ float: (video) => floated.push(video) });
        autoSync.bindEvents();
        const feedClip = new FakeElement('video');

        sandbox.emit('play', { target: feedClip });
        await wait(120);
        assert.equal(floated.length, 0, 'autoplay without user activation does not take over the floating box');

        activation.isActive = true;
        sandbox.emit('play', { target: feedClip });
        await wait(120);
        assert.equal(floated.length, 1, 'a video the user started is followed');
    });

    await runTest('background relay: chỉ chuyển message hợp lệ trong cùng tab, tới đúng frame đã biết', () => {
        const sandbox = createSandbox();
        const fake = installFakeChrome(sandbox);
        load(sandbox, 'background/message-handlers.js');
        const { handleFvpRelay } = sandbox.GestureExtension.background.messageHandlers;
        const tab = { tab: { id: 5 } };

        assert.equal(handleFvpRelay({ to: PLAYER_KEY, from: TOP_KEY, data: {} }, {}).ok, false, 'needs a sender tab');
        assert.equal(handleFvpRelay({ to: 'x', from: TOP_KEY, data: {} }, { ...tab, frameId: 0 }).ok, false, 'needs well-formed keys');
        assert.equal(
            handleFvpRelay({ to: PLAYER_KEY, from: TOP_KEY, data: 'x' }, { ...tab, frameId: 0 }).ok,
            false,
            'needs an object payload'
        );
        assert.equal(fake.tabSends.length, 0);

        handleFvpRelay({ to: PLAYER_KEY, from: TOP_KEY, data: { kind: 'command' } }, { ...tab, frameId: 0 });
        assert.equal(fake.tabSends[0][0], 5, 'delivery stays inside the sender tab');
        assert.equal(fake.tabSends[0].length, 2, 'an unknown frame gets a tab broadcast (frames drop what is not theirs)');
        assert.equal(fake.tabSends[0][1].type, 'gesture-ext/fvp-relay-deliver');
        assert.equal(fake.tabSends[0][1].to, PLAYER_KEY);

        handleFvpRelay({ to: TOP_KEY, from: PLAYER_KEY, data: { kind: 'state' } }, { ...tab, frameId: 7 });
        assert.equal(fake.tabSends[1][2].frameId, 0, 'replies go straight to the frame that sent the command');
        handleFvpRelay({ to: PLAYER_KEY, from: TOP_KEY, data: { kind: 'command' } }, { ...tab, frameId: 0 });
        assert.equal(fake.tabSends[2][2].frameId, 7, 'later commands go straight to the player frame');
    });

    await runTest('floating config: layout khung chỉ lưu trong extension storage, không đụng localStorage của trang', () => {
        const pageStorage = {
            getItem() {
                throw new Error('page localStorage must not be used');
            },
            setItem() {
                throw new Error('page localStorage must not be used');
            }
        };
        const saved = [];
        const sandbox = createSandbox({ localStorage: pageStorage });
        sandbox.GestureExtension.shared.storage.saveVideoLayout = (layout) => saved.push(layout);
        load(sandbox, 'content/video-floating/constants.js');
        load(sandbox, 'content/video-floating/core/config.js');
        const { config } = sandbox.GestureExtension.videoFloating.core;
        assert.equal(config.loadLayout(), null);
        const layout = { top: '10px', left: '20px', width: '400px', height: '225px', borderRadius: '12px' };
        config.saveLayout(layout);
        assert.equal(saved.length, 1);
        assert.equal(config.loadLayout(), layout);
    });

    await runTest('floating iframe: fit cover/fill và xoay 90° tính từ kích thước video agent báo (không dùng object-fit)', () => {
        const sandbox = createSandbox();
        load(sandbox, 'content/video-floating/constants.js');
        load(sandbox, 'content/video-floating/core/utils.js');
        load(sandbox, 'content/video-floating/ui-controls.js');
        const { videoFloating } = sandbox.GestureExtension;
        const utils = videoFloating.core.utils;
        const wrapper = new FakeElement('div');
        wrapper.rect = { left: 0, top: 0, right: 640, bottom: 360, width: 640, height: 360 };
        const iframe = new FakeElement('iframe');
        const state = { duration: 0, currentTime: 0, fitIdx: 0, zoomIdx: 0, rotationAngle: 0, videoWidth: 1080, videoHeight: 1920 };
        const ctx = { floatedIframe: iframe, curVid: null, state: {}, iframePlaybackState: state };
        const controls = videoFloating.createUiControls(ctx, {
            $: (id) => (id === 'fvp-wrapper' ? wrapper : null),
            el: utils.el,
            formatTime: utils.formatTime,
            getFullscreenEl: () => null,
            postToFloatedIframe() {},
            renderSeekPreview() {}
        });
        // A 9:16 video letterboxed in a 640x360 frame shows 202.5x360.
        controls.syncFloatedIframeUI();
        assert.equal(iframe.style.transform, '');
        state.fitIdx = 1;
        controls.syncFloatedIframeUI();
        assert.equal(iframe.style.transform, `scale(${640 / 202.5})`, 'cover scales the frame until the video fills it');
        assert.equal(iframe.style.objectFit, undefined, 'object-fit does nothing on an iframe and is not used');
        state.fitIdx = 2;
        controls.syncFloatedIframeUI();
        assert.equal(iframe.style.transform, `scale(${640 / 202.5}, 1)`, 'fill stretches on one axis');

        state.fitIdx = 1;
        state.rotationAngle = 90;
        controls.syncFloatedIframeUI();
        assert.ok(iframe.classList.contains('fvp-rotated-side'), 'a quarter turn swaps the frame sides (CSS)');
        assert.equal(iframe.style.transform, 'rotate(90deg)', 'turned sideways, the portrait video already fills the 360x640 box');
        state.rotationAngle = 180;
        controls.syncFloatedIframeUI();
        assert.ok(!iframe.classList.contains('fvp-rotated-side'));
    });

    await runTest('videoFloating formatTime: m:ss, h:mm:ss từ 1 giờ, live/không rõ thời lượng là 0:00', () => {
        const sandbox = createSandbox();
        load(sandbox, 'content/video-floating/constants.js');
        load(sandbox, 'content/video-floating/core/utils.js');
        const { formatTime } = sandbox.GestureExtension.videoFloating.core.utils;
        assert.equal(formatTime(0), '0:00');
        assert.equal(formatTime(65.9), '1:05');
        assert.equal(formatTime(3725), '1:02:05');
        assert.equal(formatTime(Infinity), '0:00');
        assert.equal(formatTime(NaN), '0:00');
    });

    await runTest('floating icon: kéo theo listener cấp window, bỏ qua pointermove lạc (buttons=0) của Firefox', () => {
        const sandbox = createSandbox({ innerWidth: 1200, innerHeight: 800 });
        load(sandbox, 'shared/viewport-core.js');
        load(sandbox, 'shared/floating-utils.js');
        load(sandbox, 'shared/floating-behavior.js');
        const { shared } = sandbox.GestureExtension;
        shared.floatingCore = { ...shared.floatingUtils, ...shared.floatingBehavior };
        load(sandbox, 'content/video-floating/constants.js');
        load(sandbox, 'content/video-floating/core/utils.js');
        const { videoFloating } = sandbox.GestureExtension;
        const saves = [];
        videoFloating.core.config = { iconPosStorage: { save: (left, top) => saves.push([left, top]) } };
        videoFloating.interactions = {};
        load(sandbox, 'content/video-floating/interactions/icon.js');
        const icon = new FakeElement('button');
        Object.assign(icon, { offsetLeft: 100, offsetTop: 100 });
        const ctx = {
            iconRef: {
                element: icon,
                setPosition: (left, top) => Object.assign(icon.style, { left: `${left}px`, top: `${top}px` })
            },
            menuRef: { hide() {} },
            cleanup: []
        };
        let floats = 0;
        videoFloating.interactions
            .createIconHandler(ctx, { floatFirstAvailableMedia: () => floats++, openMenuAtAnchor() {} }, { resetIdle() {} })
            .setupIconGestures();

        icon.emit('pointerdown', { button: 0, pointerId: 1, pointerType: 'mouse', clientX: 120, clientY: 120 });
        sandbox.emit('pointermove', { pointerId: 1, buttons: 0, clientX: 0, clientY: 0 });
        assert.equal(icon.style.left, undefined, 'a stray move with no button held is ignored');
        sandbox.emit('pointermove', { pointerId: 1, buttons: 1, clientX: 220, clientY: 170 });
        assert.equal(icon.style.left, '200px', 'moves are followed at window level (over a player iframe too)');
        assert.equal(icon.style.top, '150px');
        sandbox.emit('pointerup', { pointerId: 1, buttons: 0, clientX: 220, clientY: 170 });
        assert.equal(saves.length, 1, 'the new position is saved on release');
        assert.equal(floats, 0, 'a drag is not a tap');
        ctx.cleanup.forEach((fn) => fn());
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
