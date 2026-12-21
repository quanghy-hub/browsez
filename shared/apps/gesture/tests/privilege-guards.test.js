// Privilege-boundary tests: a page must not be able to borrow the extension's tab/download/OCR powers
// with synthetic events or forged message senders, and a worker URL must never receive the API code
// over plain http. Each test loads the real module files into a fresh VM sandbox with a tiny fake DOM,
// so nothing here needs a browser.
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
        return [{}];
    }

    appendChild(child) {
        return child;
    }

    closest() {
        return null;
    }

    remove() {}
}

// A real <a href> as the DOM hands it to the content script: href already resolved against the page.
const anchor = (rawHref) => {
    const node = new FakeElement('a', { href: new URL(rawHref, PAGE_URL).href });
    node.setAttribute('href', rawHref);
    return node;
};

const createEventTarget = () => {
    const listeners = {};
    return {
        listeners,
        addEventListener(type, handler) {
            (listeners[type] = listeners[type] || []).push(handler);
        },
        removeEventListener(type, handler) {
            listeners[type] = (listeners[type] || []).filter((entry) => entry !== handler);
        },
        emit(type, event) {
            for (const handler of [...(listeners[type] || [])]) {
                handler(event);
                if (event && event.immediateStopped) break;
            }
        }
    };
};

// Fake desktop context: the gesture controller, its real helpers, and a tab API that records calls.
const createDesktopEnv = () => {
    const target = createEventTarget();
    const body = new FakeElement('body');
    const head = new FakeElement('head');
    const document = {
        readyState: 'complete',
        body,
        head,
        documentElement: head,
        createElement: (tagName) => new FakeElement(tagName),
        getElementById: () => null,
        querySelector: () => null,
        querySelectorAll: () => []
    };
    let now = 100000;
    const sandbox = {
        console: { log() {}, warn() {}, error() {} },
        Date: class extends Date {
            static now() {
                return now;
            }
        },
        setTimeout,
        clearTimeout,
        URL,
        Element: FakeElement,
        document,
        location: { href: PAGE_URL, hostname: 'victim.test', host: 'victim.test' },
        innerWidth: 400,
        addEventListener: target.addEventListener,
        removeEventListener: target.removeEventListener,
        GestureExtension: {
            shared: {
                touchCore: { isExtensionUiTarget: () => false, getDistance: (a, b) => Math.hypot(a.x - b.x, a.y - b.y) },
                config: { isGestureHostExcluded: () => false, getForumConfig: () => ({ enabled: false }) }
            },
            features: {}
        }
    };
    sandbox.globalThis = sandbox;
    sandbox.window = sandbox;
    vm.createContext(sandbox);

    const load = (relativePath) =>
        vm.runInContext(fs.readFileSync(path.join(ROOT, relativePath), 'utf8'), sandbox, { filename: relativePath });
    for (const file of [
        'content/gestures/state-managers.js',
        'content/gestures/gesture-utils.js',
        'content/gestures/desktop-pager.js',
        'content/gestures/desktop.js'
    ]) {
        load(file);
    }

    const opened = [];
    const closed = [];
    const { gestures } = sandbox.GestureExtension;
    gestures.createDesktopController({
        getConfig: () => ({
            gestures: {
                desktop: {
                    enabled: true,
                    rclick: { enabled: true, mode: 'fg' },
                    lpress: { enabled: false, ms: 400, mode: 'fg' },
                    closeTab: { enabled: true, ms: 150 },
                    pager: { enabled: false, hops: 3 }
                }
            }
        }),
        tabActions: {
            openTab: async (url, mode) => {
                opened.push({ url, mode });
                return { ok: true };
            },
            closeCurrentTab: async () => {
                closed.push(1);
                return { ok: true };
            }
        }
    });
    // Advance past desktop.js's 1000ms post-load contextmenu guard.
    now += 1100;

    return { sandbox, target, body, opened, closed, gestureUtils: gestures.gestureUtils };
};

// A page-script right click: dispatchEvent(new MouseEvent('contextmenu')) gives isTrusted === false.
const contextMenu = ({ isTrusted, body, composed = [body] }) => ({
    isTrusted,
    pointerType: 'mouse',
    button: 2,
    clientX: 10,
    clientY: 12,
    cancelable: true,
    target: body,
    composedPath: () => composed,
    defaultPrevented: false,
    preventDefault() {
        this.defaultPrevented = true;
    },
    stopPropagation() {}
});

// Page-world sandbox for content/video-floating/page-api.js: a window that records message listeners.
const createPageApiEnv = () => {
    const target = createEventTarget();
    const emptyStore = () => ({ length: 0, key: () => null, getItem: () => null, setItem() {}, removeItem() {} });
    const sandbox = {
        console: { log() {}, warn() {}, error() {} },
        setTimeout: () => 0,
        clearTimeout: () => {},
        setInterval: () => 0,
        clearInterval: () => {},
        URL,
        location: { href: PAGE_URL, origin: 'https://victim.test', hostname: 'victim.test' },
        document: {
            cookie: '',
            querySelector: () => null,
            querySelectorAll: () => []
        },
        localStorage: emptyStore(),
        sessionStorage: emptyStore(),
        postMessage: () => {},
        addEventListener: target.addEventListener,
        removeEventListener: target.removeEventListener
    };
    sandbox.globalThis = sandbox;
    sandbox.window = sandbox;
    sandbox.top = sandbox;
    vm.createContext(sandbox);
    const pageApiCode = [
        'content/video-floating/page-api-meter.js',
        'content/video-floating/page-api-quality.js',
        'content/video-floating/page-api-guards.js',
        'content/video-floating/page-api-seek.js',
        'content/video-floating/page-api.js'
    ]
        .map((file) => fs.readFileSync(path.join(ROOT, file), 'utf8'))
        .join('\n');
    vm.runInContext(pageApiCode, sandbox, {
        filename: 'content/video-floating/page-api.js'
    });
    return { sandbox, target, pageWindow: vm.runInContext('window', sandbox) };
};

const createMessageHandlerEnv = () => {
    const removed = [];
    const created = [];
    const downloads = [];
    const fetched = [];
    const sandbox = {
        console: { log() {}, warn() {}, error() {} },
        setTimeout,
        clearTimeout,
        URL,
        btoa: globalThis.btoa,
        fetch: async (url) => {
            fetched.push(url);
            return { ok: true, status: 200, headers: { get: () => null }, blob: async () => ({ type: 'image/png', size: 4 }) };
        },
        chrome: {
            tabs: {
                create: async (options) => {
                    created.push(options);
                    return { id: 77, ...options };
                },
                remove: async (id) => {
                    removed.push(id);
                    return true;
                }
            },
            downloads: {
                download: async (options) => {
                    downloads.push(options);
                    return 999;
                }
            },
            i18n: { detectLanguage: async () => ({ isReliable: false, languages: [] }) }
        }
    };
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    sandbox.GestureExtension = { background: {} };
    for (const file of ['background/api-services/ocr-api.js', 'background/message-handlers.js']) {
        vm.runInContext(fs.readFileSync(path.join(ROOT, file), 'utf8'), sandbox, { filename: file });
    }
    return { sandbox, handlers: sandbox.GestureExtension.background.messageHandlers, removed, created, downloads, fetched };
};

module.exports = async ({ runTest, assert }) => {
    await runTest('privilege: contextmenu tự tạo (isTrusted === false) không mở tab, right-click thật vẫn mở', () => {
        // Page script: element dispatchEvent(new MouseEvent('contextmenu')) -> isTrusted === false.
        const synthetic = createDesktopEnv();
        const link = anchor('https://other.test/post');
        synthetic.target.emit('contextmenu', contextMenu({ isTrusted: false, body: synthetic.body, composed: [link, synthetic.body] }));
        assert.deepEqual(synthetic.opened, [], 'synthetic contextmenu must not open a tab');

        // The owner's right-click-to-open-tab gesture still works.
        const real = createDesktopEnv();
        real.target.emit('contextmenu', contextMenu({ isTrusted: true, body: real.body, composed: [link, real.body] }));
        assert.deepEqual(
            real.opened,
            [{ url: 'https://other.test/post', mode: 'fg' }],
            'a real right click still opens the link in the foreground'
        );

        // Test-only escape (gestureUtils.allowSyntheticEvents, see the comment in gesture-utils.js):
        // with it the same synthetic event reaches the action, which proves the guard is the only bar.
        const flagged = createDesktopEnv();
        flagged.gestureUtils.allowSyntheticEvents = true;
        flagged.target.emit('contextmenu', contextMenu({ isTrusted: false, body: flagged.body, composed: [link, flagged.body] }));
        assert.equal(flagged.opened.length, 1, 'the documented test flag lets the harness drive the gesture');
    });

    await runTest('privilege: double-click tự tạo (isTrusted === false) không đóng tab, cú double-click thật vẫn đóng', async () => {
        const click = (env, isTrusted, x) => ({
            isTrusted,
            button: 0,
            clientX: x,
            clientY: 20,
            cancelable: true,
            target: env.body,
            composedPath: () => [env.body],
            preventDefault() {},
            stopPropagation() {}
        });

        const synthetic = createDesktopEnv();
        synthetic.target.emit('click', click(synthetic, false, 100));
        synthetic.target.emit('click', click(synthetic, false, 101));
        assert.deepEqual(synthetic.closed, [], 'synthetic double click must not close the tab');

        const real = createDesktopEnv();
        real.target.emit('click', click(real, true, 100));
        real.target.emit('click', click(real, true, 101));
        assert.equal(real.closed.length, 1, 'a real double click still closes the tab');
    });

    await runTest('privilege: close-tab và open-tab từ sub-frame bị từ chối, từ top frame vẫn chạy', async () => {
        const env = createMessageHandlerEnv();

        const subFrameClose = await env.handlers.handleCloseCurrentTab({ tab: { id: 5, index: 1 }, frameId: 3 });
        assert.equal(subFrameClose.ok, false);
        assert.deepEqual(env.removed, [], 'an iframe cannot close the user tab');

        const topFrameClose = await env.handlers.handleCloseCurrentTab({ tab: { id: 5, index: 1 }, frameId: 0 });
        assert.equal(topFrameClose.ok, true);
        assert.deepEqual(env.removed, [5], 'the top frame keeps its close-tab gesture');

        const subFrameOpen = await env.handlers.handleOpenTab(
            { url: 'https://evil.test/', mode: 'fg' },
            { tab: { id: 5, index: 1 }, frameId: 3 }
        );
        assert.equal(subFrameOpen.ok, false);
        assert.deepEqual(env.created, [], 'an iframe cannot open tabs in the user\'s face');

        const topFrameOpen = await env.handlers.handleOpenTab(
            { url: 'https://other.test/', mode: 'bg' },
            { tab: { id: 5, index: 1 }, frameId: 0 }
        );
        assert.equal(topFrameOpen.ok, true);
        // Objects cross the VM boundary, so compare their data, not their prototypes.
        assert.deepEqual(
            JSON.parse(JSON.stringify(env.created)),
            [{ url: 'https://other.test/', active: false, openerTabId: 5, index: 2 }],
            'the top frame keeps right-click-to-open-tab'
        );
    });

    await runTest('privilege: download chỉ nhận data:image/..., không nhận data:text/html', async () => {
        const env = createMessageHandlerEnv();
        const html = await env.handlers.handleDownloadDataUrl({ url: 'data:text/html,<script>alert(1)</script>', filename: 'x.html' });
        assert.equal(html.ok, false);
        assert.deepEqual(env.downloads, []);

        const png = await env.handlers.handleDownloadDataUrl({ url: 'data:image/png;base64,iVBORw0KGgo=', filename: 'x.png' });
        assert.equal(png.ok, true);
        assert.equal(env.downloads.length, 1, 'screenshot/images still download');
    });

    await runTest('privilege: worker URL http bị từ chối, https và localhost http vẫn dùng được', async () => {
        const memory = {};
        const sandbox = {
            console: { log() {}, warn() {}, error() {} },
            URL,
            GestureExtension: {
                shared: {
                    storage: {
                        getLocal: async (keys) => Object.fromEntries(keys.filter((key) => key in memory).map((key) => [key, memory[key]])),
                        setLocal: async (payload) => {
                            Object.assign(memory, payload);
                        }
                    }
                }
            }
        };
        sandbox.globalThis = sandbox;
        sandbox.window = sandbox;
        vm.createContext(sandbox);
        vm.runInContext(fs.readFileSync(path.join(ROOT, 'shared/cloudflare-sync-state.js'), 'utf8'), sandbox, {
            filename: 'shared/cloudflare-sync-state.js'
        });
        const state = sandbox.GestureExtension.shared.cloudflareSyncState;

        // The API code (Bearer) and the whole config would travel there in clear text.
        assert.equal(state.normalizeWorkerUrl('http://worker.example.com'), '', 'plain http worker is refused');
        assert.equal(state.normalizeWorkerUrl('ftp://worker.example.com'), '');
        assert.equal(state.normalizeWorkerUrl('not a url'), '');
        assert.equal(state.normalizeWorkerUrl('https://worker.example.com/'), 'https://worker.example.com');
        assert.equal(state.normalizeWorkerUrl('http://localhost:8787'), 'http://localhost:8787', 'local dev worker keeps working');
        assert.equal(state.normalizeWorkerUrl('http://127.0.0.1:8787/'), 'http://127.0.0.1:8787');

        const saved = await state.saveSettings({ workerUrl: 'http://worker.example.com', apiCode: 'secret-code' });
        assert.equal(saved.workerUrl, '', 'an http worker URL is never persisted');
        assert.equal(memory[state.KEYS.workerUrl], '');
        const loaded = await state.loadSettings();
        assert.notEqual(loaded.workerUrl, 'http://worker.example.com', 'sync never targets the plain http worker');
        assert.equal(loaded.workerUrl, '', 'the stored plain http URL falls back to empty string (never implicit default worker)');
    });

    await runTest('privilege: page-api chỉ giữ message của frame player, cờ do trang đặt không bật chế độ mute', () => {
        const env = createPageApiEnv();
        const seen = [];
        env.target.addEventListener('message', (event) => seen.push(event.data?.type));
        const progress = (source, origin, type = 'PLAYER_PROGRESS') => ({
            source,
            origin,
            data: { type, currentTime: 120 },
            stopImmediatePropagation() {
                this.immediateStopped = true;
            }
        });
        const bridge = (data) => ({
            source: env.pageWindow,
            data: { source: 'fvp-page-bridge', ...data },
            stopImmediatePropagation() {
                this.immediateStopped = true;
            }
        });

        // A page that writes the global itself must not switch the muting on.
        env.sandbox.__fvpPreviewMeterStopped = true;
        env.target.emit('message', progress({ name: 'player-frame' }, 'https://victim.test'));
        assert.deepEqual(seen, ['PLAYER_PROGRESS'], 'the page-set global is not a switch');

        // Guard on (content-script bridge): cross-origin embeds keep their progress messages.
        env.target.emit('message', bridge({ type: 'fvp-page-guard-mode', active: true }));
        seen.length = 0;
        env.target.emit('message', progress({ name: 'chat-frame' }, 'https://chat.example.com', 'timeupdate'));
        env.target.emit('message', progress({ name: 'pay-frame' }, 'https://pay.example.com'));
        assert.deepEqual(seen, ['timeupdate', 'PLAYER_PROGRESS'], 'chat/payment/SSO frames are never muted');

        // The metered site's own player frame (same origin, no foreign origin) is still silenced.
        seen.length = 0;
        env.target.emit('message', progress({ name: 'player-frame' }, 'https://victim.test'));
        env.target.emit('message', progress({ name: 'player-frame' }, ''));
        assert.deepEqual(seen, [], 'the player frame the guard watches stays muted');

        // Not progress-shaped: never touched, whoever sends it.
        seen.length = 0;
        env.target.emit('message', {
            source: { name: 'player-frame' },
            origin: 'https://victim.test',
            data: { type: 'fvp-iframe-videos', count: 1 },
            stopImmediatePropagation() {
                this.immediateStopped = true;
            }
        });
        assert.deepEqual(seen, ['fvp-iframe-videos']);
    });

    await runTest('privilege: OCR từ chối imageUrl nội bộ (SSRF mù) và vẫn nhận ảnh công cộng', async () => {
        const env = createMessageHandlerEnv();
        const calls = [];
        env.sandbox.GestureExtension.background.apiServiceRegistry = {
            executeOcr: async ({ imageUrl }) => {
                calls.push(imageUrl);
                return { text: 'chữ nhận diện', provider: 'ocrspace' };
            }
        };

        const blocked = [
            'http://127.0.0.1:8080/admin.png',
            'http://localhost:3000/a.png',
            'http://169.254.169.254/latest/meta-data/iam/security-credentials/',
            'http://10.0.0.5/a.png',
            'http://192.168.1.1/a.png',
            'http://172.16.0.9/a.png',
            'http://[::1]/a.png',
            'http://2130706433/a.png',
            'file:///etc/passwd'
        ];
        for (const imageUrl of blocked) {
            const response = await env.handlers.handlePerformOcr({ imageUrl });
            assert.equal(response.ok, false, `${imageUrl} phải bị từ chối`);
            assert.equal(response.error, 'Unsupported image url');
        }
        assert.deepEqual(calls, [], 'no OCR request (and no fetch) reaches the network for an internal URL');

        const allowed = await env.handlers.handlePerformOcr({ imageUrl: 'https://cdn.example.com/anh.png' });
        assert.equal(allowed.ok, true, 'a public image still goes to OCR');
        assert.equal(allowed.text, 'chữ nhận diện');
        assert.deepEqual(calls, ['https://cdn.example.com/anh.png']);
    });

    await runTest('privilege: OCR chặn ở tầng tải ảnh (URL nội bộ, chuyển hướng nội bộ, ảnh quá lớn)', async () => {
        const fetched = [];
        const makeSandbox = (responseFactory) => {
            const sandbox = {
                console: { log() {}, warn() {}, error() {} },
                URL,
                GestureExtension: {
                    shared: {
                        storage: {
                            getConfig: async () => ({
                                apiServices: {
                                    ocr: {
                                        activeProvider: 'ocrspace',
                                        fallbackEnabled: false,
                                        providers: { ocrspace: { apiKey: 'test-key', endpoint: '' } }
                                    }
                                }
                            })
                        }
                    },
                    background: {
                        translateApi: {
                            fetchWithTimeout: async (url) => {
                                fetched.push(url);
                                return responseFactory(url);
                            }
                        }
                    }
                }
            };
            sandbox.globalThis = sandbox;
            vm.createContext(sandbox);
            vm.runInContext(fs.readFileSync(path.join(ROOT, 'background/api-services/ocr-api.js'), 'utf8'), sandbox, {
                filename: 'background/api-services/ocr-api.js'
            });
            return sandbox.GestureExtension.background.ocrApi;
        };

        const image = (overrides = {}) => ({
            ok: true,
            status: 200,
            url: 'https://cdn.example.com/anh.png',
            headers: { get: () => null },
            blob: async () => ({ type: 'image/png', size: 1024 }),
            json: async () => ({ IsErroredOnProcessing: false, ParsedResults: [{ ParsedText: 'chữ' }] }),
            ...overrides
        });

        const ocrApi = makeSandbox(() => image());
        await assert.rejects(() => ocrApi.executeOcr({ imageUrl: 'http://127.0.0.1:8080/a.png' }), /http\(s\) công cộng/);
        assert.deepEqual(fetched, [], 'no byte is fetched for an internal address');

        // A public URL that redirects to loopback is refused after the redirect, before any byte is read.
        const redirected = makeSandbox(() => image({ url: 'http://127.0.0.1:8080/a.png' }));
        await assert.rejects(() => redirected.executeOcr({ imageUrl: 'https://cdn.example.com/redir.png' }), /chuyển hướng/);

        const declaredHuge = makeSandbox(() => image({ headers: { get: () => String(64 * 1024 * 1024) } }));
        await assert.rejects(() => declaredHuge.executeOcr({ imageUrl: 'https://cdn.example.com/big.png' }), /quá lớn/);

        const hugeBlob = makeSandbox(() => image({ blob: async () => ({ type: 'image/png', size: ocrApi.OCR_MAX_IMAGE_BYTES + 1 }) }));
        await assert.rejects(() => hugeBlob.executeOcr({ imageUrl: 'https://cdn.example.com/big.png' }), /quá lớn/);

        assert.equal(ocrApi.isAllowedImageUrl('http://127.0.0.1/a.png'), false);
        assert.equal(ocrApi.isAllowedImageUrl('https://cdn.example.com/a.png'), true);
        assert.equal(ocrApi.isAllowedImageUrl('data:image/png;base64,AAAA'), false, 'only http(s) reach the network');
    });
};
