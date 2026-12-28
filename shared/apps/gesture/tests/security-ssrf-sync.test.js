// Security, SSRF, SW privilege boundary, Cloudflare sync policy, config hygiene,
// and translation cancellation/rate-limit regression tests.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');

const loadInto = (sandbox, relativePaths) => {
    for (const rel of relativePaths) {
        vm.runInContext(fs.readFileSync(path.join(ROOT, rel), 'utf8'), sandbox, { filename: rel });
    }
};

const createOcrEnv = (fetchImpl, ocrSettingsOverride = {}) => {
    const ext = {
        shared: {
            storage: {
                getConfig: async () => ({
                    apiServices: {
                        ocr: {
                            activeProvider: 'ocrspace',
                            fallbackEnabled: false,
                            providers: {
                                ocrspace: { enabled: true, apiKey: 'test-key', endpoint: '', ...ocrSettingsOverride }
                            }
                        }
                    }
                })
            }
        },
        background: {
            translateApi: {
                fetchWithTimeout: fetchImpl
            }
        }
    };
    const sandbox = {
        console: { log() {}, warn() {}, error() {} },
        URL,
        FormData: class {
            constructor() {
                this.entries = [];
            }
            append(k, v, name) {
                this.entries.push([k, v, name]);
            }
        },
        GestureExtension: ext
    };
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    loadInto(sandbox, ['background/api-services/ocr-api.js']);
    return { sandbox, ocrApi: ext.background.ocrApi };
};

const createMessageHandlerEnv = ({ fetchImpl, executeOcrImpl } = {}) => {
    const downloads = [];
    const sentMessages = [];
    const fetched = [];
    const ext = { background: {} };
    if (executeOcrImpl) {
        ext.background.apiServiceRegistry = { executeOcr: executeOcrImpl };
    }
    const sandbox = {
        console: { log() {}, warn() {}, error() {} },
        setTimeout,
        clearTimeout,
        URL,
        Uint8Array,
        ArrayBuffer,
        btoa: globalThis.btoa,
        fetch: async (url, opts) => {
            fetched.push({ url: String(url), opts });
            if (fetchImpl) return fetchImpl(String(url), opts);
            return {
                ok: true,
                status: 200,
                url: String(url),
                headers: { get: () => null },
                blob: async () => ({ type: 'image/png', size: 4, arrayBuffer: async () => new ArrayBuffer(4) })
            };
        },
        chrome: {
            tabs: {
                create: async (opts) => ({ id: 77, ...opts }),
                remove: async () => true,
                sendMessage: async (tabId, message, opts) => {
                    sentMessages.push({ tabId, message, opts });
                }
            },
            downloads: {
                download: async (opts) => {
                    downloads.push(opts);
                    return 999;
                }
            },
            i18n: { detectLanguage: async () => ({ isReliable: false, languages: [] }) }
        },
        GestureExtension: ext
    };
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    loadInto(sandbox, ['background/api-services/ocr-api.js', 'background/message-handlers.js']);
    return { sandbox, handlers: ext.background.messageHandlers, downloads, sentMessages, fetched };
};

const createServiceWorkerEnv = () => {
    let messageListener = null;
    const called = [];
    const ext = {
        shared: {
            config: { STORAGE_KEY: 'gesture_extension_config_v1' },
            storage: { getConfig: async () => ({}) },
            cloudflareSync: {
                consumeSkipNextConfigChange: async () => false,
                scheduleAutoSync: async () => {}
            }
        },
        background: {
            SW_IMPORT_PATHS: [],
            offlineTranslation: { prewarm: async () => false },
            messageHandlers: {
                handleOfflineStatus: async () => {
                    called.push('offline-status');
                    return { ok: true, status: {} };
                },
                handleOfflineDownload: async () => {
                    called.push('offline-download');
                    return { ok: true, started: true };
                },
                handleOfflineRemove: async () => {
                    called.push('offline-remove');
                    return { ok: true };
                },
                handleDownloadDataUrl: async (payload, sender) => {
                    called.push({ type: 'download-data-url', payload, sender });
                    return { ok: true };
                },
                handlePerformOcr: async (payload, sender) => {
                    called.push({ type: 'perform-ocr', payload, sender });
                    return { ok: true };
                }
            }
        }
    };
    const sandbox = {
        console: { log() {}, warn() {}, error() {} },
        importScripts: () => {},
        GestureExtension: ext,
        chrome: {
            runtime: {
                id: 'ext-id-123',
                onMessage: {
                    addListener: (fn) => {
                        messageListener = fn;
                    }
                }
            },
            storage: {
                onChanged: { addListener() {} }
            }
        }
    };
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    loadInto(sandbox, ['background/service-worker.js']);

    const dispatch = (message, sender) =>
        new Promise((resolve) => {
            const ret = messageListener(message, sender, (res) => resolve(res));
            if (ret === false) resolve(undefined);
        });

    return { dispatch, called };
};

const createSyncEnv = ({ initialMemory = {}, fetchImpl, alarmsApi = null, fakeTimers = false } = {}) => {
    const memory = { ...initialMemory };
    const fetchCalls = [];
    const scheduledTimers = [];
    let nextTimerId = 1;
    let storedConfig = {
        version: 1,
        apiServices: {
            translate: {
                activeProvider: 'google',
                fallbackEnabled: true,
                fallbackProvider: 'mymemory',
                providers: {
                    google: { enabled: true, apiKey: 'local-google-secret', endpoint: '' },
                    mymemory: { enabled: true, apiKey: 'local-mm-secret', endpoint: '' },
                    deepl: { enabled: true, apiKey: 'local-deepl-secret', endpoint: '' }
                }
            },
            ocr: {
                activeProvider: 'ocrspace',
                fallbackEnabled: false,
                fallbackProvider: 'ocrspace-alt',
                providers: {
                    ocrspace: { enabled: true, apiKey: 'local-ocr-secret', endpoint: '' },
                    'ocrspace-alt': { enabled: false, apiKey: 'local-ocr-alt-secret', endpoint: '' }
                }
            }
        }
    };

    const sandbox = {
        console: { log() {}, warn() {}, error() {} },
        URL,
        AbortController,
        setTimeout: fakeTimers
            ? (fn, ms) => {
                  const id = nextTimerId++;
                  scheduledTimers.push({ id, fn, ms, cleared: false });
                  return id;
              }
            : setTimeout,
        clearTimeout: fakeTimers
            ? (id) => {
                  const entry = scheduledTimers.find((t) => t.id === id);
                  if (entry) entry.cleared = true;
              }
            : clearTimeout,
        fetch: async (url, opts) => {
            fetchCalls.push({ url: String(url), opts, body: opts?.body ? JSON.parse(opts.body) : null });
            if (fetchImpl) return fetchImpl(String(url), opts);
            return { ok: true, status: 200, json: async () => ({ revision: 10, profiles: {} }) };
        },
        chrome: alarmsApi ? { alarms: alarmsApi } : {},
        GestureExtension: { shared: {} }
    };
    sandbox.globalThis = sandbox;
    sandbox.window = sandbox;
    vm.createContext(sandbox);

    loadInto(sandbox, [
        'shared/namespace.js',
        'shared/foundation-kit/index.global.js',
        'shared/url-kit/index.global.js',
        'shared/config-utils.js',
        'shared/api-services.js',
        'shared/config-schema.js',
        'shared/config-normalize.js',
        'shared/config.js'
    ]);

    sandbox.GestureExtension.shared.storage = {
        getLocal: async (keys) => Object.fromEntries(keys.filter((k) => k in memory).map((k) => [k, memory[k]])),
        setLocal: async (payload) => {
            Object.assign(memory, payload);
        },
        getConfig: async () => sandbox.GestureExtension.shared.config.normalizeConfig(storedConfig),
        saveConfig: async (cfg) => {
            storedConfig = sandbox.GestureExtension.shared.config.normalizeConfig(cfg);
            return storedConfig;
        }
    };

    loadInto(sandbox, [
        'shared/cloudflare-sync-state.js',
        'shared/cloudflare-sync-api.js',
        'shared/cloudflare-sync-auto.js',
        'shared/cloudflare-sync.js'
    ]);

    return {
        sandbox,
        memory,
        fetchCalls,
        scheduledTimers,
        getStoredConfig: () => storedConfig,
        setStoredConfig: (cfg) => {
            storedConfig = cfg;
        },
        state: sandbox.GestureExtension.shared.cloudflareSyncState,
        api: sandbox.GestureExtension.shared.cloudflareSyncApi,
        auto: sandbox.GestureExtension.shared.cloudflareSyncAuto
    };
};

module.exports = async ({ runTest, assert }) => {
    // =========================================================================
    // 1. OCR SSRF hardening
    // =========================================================================
    await runTest('ssrf ocr: rejects IPv4-mapped IPv6, trailing-dot loopback/local, NAT64, discard, doc ranges', () => {
        const { ocrApi } = createOcrEnv(async () => {
            throw new Error('fetch must not run');
        });
        const blocked = [
            'http://[::ffff:127.0.0.1]/a.png',
            'http://[::ffff:169.254.169.254]/latest/meta-data',
            'http://[::ffff:10.0.0.1]/a.png',
            'http://[::ffff:192.168.1.1]/a.png',
            'http://localhost./a.png',
            'http://foo.localhost./a.png',
            'http://printer.local./a.png',
            'http://[64:ff9b::7f00:1]/a.png',
            'http://[100::1]/a.png',
            'http://[2001:db8::1]/a.png'
        ];
        for (const url of blocked) {
            assert.equal(ocrApi.isAllowedImageUrl(url), false, `Expected OCR URL to be rejected: ${url}`);
        }
        assert.equal(ocrApi.isAllowedImageUrl('https://example.com/photo.png'), true, 'public HTTPS image must remain allowed');
    });

    await runTest('ssrf ocr: fetches with redirect manual and rejects 302 to internal host before following', async () => {
        const calls = [];
        const { ocrApi } = createOcrEnv(async (url, opts) => {
            calls.push({ url: String(url), redirect: opts?.redirect });
            if (calls.length === 1) {
                return {
                    ok: false,
                    status: 302,
                    headers: { get: (name) => (String(name).toLowerCase() === 'location' ? 'http://127.0.0.1/secret' : null) }
                };
            }
            return { ok: true, status: 200, headers: { get: () => 'image/png' }, blob: async () => ({ type: 'image/png', size: 8 }) };
        });

        await assert.rejects(() => ocrApi.executeOcr({ imageUrl: 'https://example.com/redir.png' }));
        assert.equal(calls.length, 1, 'must NOT issue a second fetch to redirected internal host');
        assert.equal(calls[0].redirect, 'manual', 'OCR image fetch must use redirect: manual');
    });

    await runTest('ssrf ocr: rejects non-image content-type before uploading to OCR endpoint', async () => {
        const calls = [];
        const { ocrApi } = createOcrEnv(async (url) => {
            calls.push(String(url));
            if (calls.length === 1) {
                return {
                    ok: true,
                    status: 200,
                    url: 'https://example.com/login',
                    headers: { get: (name) => (String(name).toLowerCase() === 'content-type' ? 'text/html; charset=utf-8' : null) },
                    blob: async () => ({ type: 'text/html', size: 128 })
                };
            }
            return {
                ok: true,
                status: 200,
                json: async () => ({ IsErroredOnProcessing: false, ParsedResults: [{ ParsedText: 'leaked' }] })
            };
        });

        await assert.rejects(() => ocrApi.executeOcr({ imageUrl: 'https://example.com/login' }), /image|ảnh/i);
        assert.equal(calls.length, 1, 'must NOT upload non-image response to OCR endpoint');
    });

    // =========================================================================
    // 2. handleFetchImageDataUrl SSRF, SVG & chunked size cap
    // =========================================================================
    await runTest('ssrf fetchImage: rejects internal, IPv4-mapped IPv6, and trailing-dot loopback URLs', async () => {
        const env = createMessageHandlerEnv();
        for (const url of ['http://127.0.0.1/a.png', 'http://[::ffff:127.0.0.1]/a.png', 'http://localhost./a.png']) {
            const res = await env.handlers.handleFetchImageDataUrl({ url }, { url: 'https://page.test/' });
            assert.equal(res.ok, false, `Expected fetch-image-data-url to reject ${url}`);
        }
        assert.equal(env.fetched.length, 0, 'no network fetch may occur for blocked URLs');
    });

    await runTest('ssrf fetchImage: uses redirect manual and rejects 302 to internal host', async () => {
        const env = createMessageHandlerEnv({
            fetchImpl: async () => ({
                ok: false,
                status: 302,
                headers: { get: (name) => (String(name).toLowerCase() === 'location' ? 'http://127.0.0.1/secret' : null) }
            })
        });
        const res = await env.handlers.handleFetchImageDataUrl({ url: 'https://example.com/redir.png' }, { url: 'https://page.test/' });
        assert.equal(res.ok, false);
        assert.equal(env.fetched.length, 1, 'must not follow redirect to internal host');
        assert.equal(env.fetched[0].opts?.redirect, 'manual', 'handleFetchImageDataUrl must pass redirect: manual');
    });

    await runTest('ssrf fetchImage: Google s2 favicon opaqueredirect retries with follow to gstatic png', async () => {
        const env = createMessageHandlerEnv({
            fetchImpl: async (url, opts) => {
                if (opts?.redirect === 'follow') {
                    return {
                        ok: true,
                        status: 200,
                        type: 'basic',
                        url: 'https://t0.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&url=http://google.com&size=64',
                        headers: { get: (name) => (String(name).toLowerCase() === 'content-type' ? 'image/png' : null) },
                        blob: async () => ({ type: 'image/png', size: 4, arrayBuffer: async () => new Uint8Array([137, 80, 78, 71]).buffer })
                    };
                }
                return { ok: false, status: 0, type: 'opaqueredirect', url: '', headers: { get: () => null } };
            }
        });
        const res = await env.handlers.handleFetchImageDataUrl(
            { url: 'https://www.google.com/s2/favicons?domain=google.com&sz=64' },
            { url: 'https://page.test/' }
        );
        assert.equal(res.ok, true, 's2 favicon must resolve through the narrow follow retry');
        assert.match(res.dataUrl, /^data:image\/png;base64,/);
        assert.equal(env.fetched.length, 2, 'manual fetch then one follow retry');
        assert.equal(env.fetched[0].opts?.redirect, 'manual');
        assert.equal(env.fetched[1].opts?.redirect, 'follow');
    });

    await runTest('ssrf fetchImage: opaqueredirect on non-s2 URL stays blocked without retry', async () => {
        const env = createMessageHandlerEnv({
            fetchImpl: async () => ({ ok: false, status: 0, type: 'opaqueredirect', url: '', headers: { get: () => null } })
        });
        const res = await env.handlers.handleFetchImageDataUrl({ url: 'https://example.com/redir.png' }, { url: 'https://page.test/' });
        assert.equal(res.ok, false, 'non-s2 opaqueredirect must stay blocked');
        assert.equal(env.fetched.length, 1, 'non-s2 opaqueredirect must not retry with follow');
    });

    await runTest('ssrf fetchImage: Google s2 follow to non-gstatic final host stays blocked', async () => {
        const env = createMessageHandlerEnv({
            fetchImpl: async (url, opts) => {
                if (opts?.redirect === 'follow') {
                    return {
                        ok: true,
                        status: 200,
                        type: 'basic',
                        url: 'https://evil.example/favicon.png',
                        headers: { get: (name) => (String(name).toLowerCase() === 'content-type' ? 'image/png' : null) },
                        blob: async () => ({ type: 'image/png', size: 4, arrayBuffer: async () => new ArrayBuffer(4) })
                    };
                }
                return { ok: false, status: 0, type: 'opaqueredirect', url: '', headers: { get: () => null } };
            }
        });
        const res = await env.handlers.handleFetchImageDataUrl(
            { url: 'https://www.google.com/s2/favicons?domain=google.com&sz=64' },
            { url: 'https://page.test/' }
        );
        assert.equal(res.ok, false, 's2 follow must pin the final host to google.com/*.gstatic.com');
    });

    await runTest('ssrf fetchImage: rejects image/svg+xml response and data URL', async () => {
        const env = createMessageHandlerEnv({
            fetchImpl: async (url) => ({
                ok: true,
                status: 200,
                url,
                headers: { get: (name) => (String(name).toLowerCase() === 'content-type' ? 'image/svg+xml' : null) },
                blob: async () => ({ type: 'image/svg+xml', size: 32, arrayBuffer: async () => new ArrayBuffer(32) })
            })
        });
        const httpSvg = await env.handlers.handleFetchImageDataUrl({ url: 'https://example.com/icon.svg' }, { url: 'https://page.test/' });
        assert.equal(httpSvg.ok, false, 'image/svg+xml HTTP response must be rejected');

        const dataSvg = await env.handlers.handleFetchImageDataUrl(
            { url: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' },
            { url: 'https://page.test/' }
        );
        assert.equal(dataSvg.ok, false, 'image/svg+xml data URL must be rejected');
    });

    await runTest('ssrf fetchImage: enforces chunked streaming size cap without buffering via unbounded blob()', async () => {
        let blobCalled = false;
        let readerCancelled = false;
        let emitted = 0;
        const chunk = new Uint8Array(1024 * 1024); // 1 MB
        const env = createMessageHandlerEnv({
            fetchImpl: async (url) => ({
                ok: true,
                status: 200,
                url,
                headers: { get: (name) => (String(name).toLowerCase() === 'content-type' ? 'image/png' : null) },
                body: {
                    getReader: () => ({
                        read: async () => {
                            emitted += 1;
                            if (emitted > 30) return { done: true, value: undefined };
                            return { done: false, value: chunk };
                        },
                        cancel: async () => {
                            readerCancelled = true;
                        }
                    })
                },
                blob: async () => {
                    blobCalled = true;
                    return { type: 'image/png', size: 30 * 1024 * 1024, arrayBuffer: async () => new ArrayBuffer(0) };
                }
            })
        });
        const res = await env.handlers.handleFetchImageDataUrl({ url: 'https://example.com/stream.png' }, { url: 'https://page.test/' });
        assert.equal(res.ok, false);
        assert.equal(blobCalled, false, 'must stream via body.getReader() instead of calling unbounded response.blob()');
        assert.equal(readerCancelled, true, 'must cancel reader once accumulated bytes exceed MAX_IMAGE_BYTES');
    });

    // =========================================================================
    // 3. SW Privilege Guards & FVP Relay ownership
    // =========================================================================
    await runTest('privilege sw: rejects offline-* from content scripts and foreign extensions, allows extension pages', async () => {
        const sw = createServiceWorkerEnv();
        const tabSender = { id: 'ext-id-123', tab: { id: 1 }, frameId: 0 };
        const foreignSender = { id: 'other-ext-999' };
        const extPageSender = { id: 'ext-id-123', url: 'chrome-extension://ext-id-123/ui/popup/popup.html' };

        for (const msgType of ['gesture-ext/offline-status', 'gesture-ext/offline-download', 'gesture-ext/offline-remove']) {
            const fromTab = await sw.dispatch({ type: msgType }, tabSender);
            assert.equal(fromTab.ok, false, `${msgType} must reject content-script caller with sender.tab`);
            const fromForeign = await sw.dispatch({ type: msgType }, foreignSender);
            assert.equal(fromForeign.ok, false, `${msgType} must reject foreign extension caller`);
        }
        assert.deepEqual(sw.called, [], 'rejected offline-* requests must not invoke handlers');

        for (const msgType of ['gesture-ext/offline-status', 'gesture-ext/offline-download', 'gesture-ext/offline-remove']) {
            const fromPopup = await sw.dispatch({ type: msgType }, extPageSender);
            assert.equal(fromPopup.ok, true, `${msgType} must allow extension page caller`);
        }
        assert.deepEqual(sw.called, ['offline-status', 'offline-download', 'offline-remove']);

        const dlSender = { id: 'ext-id-123', tab: { id: 7 }, frameId: 2 };
        await sw.dispatch({ type: 'gesture-ext/download-data-url', payload: { url: 'data:image/png;base64,AA==' } }, dlSender);
        await sw.dispatch({ type: 'gesture-ext/perform-ocr', payload: { imageUrl: 'https://example.com/a.png' } }, dlSender);
        const passedDl = sw.called.find((c) => c && c.type === 'download-data-url');
        const passedOcr = sw.called.find((c) => c && c.type === 'perform-ocr');
        assert.equal(passedDl?.sender?.frameId, 2, 'service-worker must forward sender to handleDownloadDataUrl');
        assert.equal(passedOcr?.sender?.frameId, 2, 'service-worker must forward sender to handlePerformOcr');
    });

    await runTest('privilege handlers: download-data-url blocks sub-frames and SVG; perform-ocr blocks sub-frames', async () => {
        const ocrCalls = [];
        const env = createMessageHandlerEnv({
            executeOcrImpl: async ({ imageUrl }) => {
                ocrCalls.push(imageUrl);
                return { text: 'ok', provider: 'ocrspace' };
            }
        });

        const subDl = await env.handlers.handleDownloadDataUrl(
            { url: 'data:image/png;base64,iVBORw0KGgo=', filename: 'a.png' },
            { tab: { id: 5 }, frameId: 3 }
        );
        assert.equal(subDl.ok, false, 'sub-frame must not trigger downloads');

        const svgDl = await env.handlers.handleDownloadDataUrl(
            { url: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=', filename: 'x.svg' },
            { tab: { id: 5 }, frameId: 0 }
        );
        assert.equal(svgDl.ok, false, 'download-data-url must reject data:image/svg+xml');
        assert.deepEqual(env.downloads, []);

        const subOcr = await env.handlers.handlePerformOcr({ imageUrl: 'https://example.com/a.png' }, { tab: { id: 5 }, frameId: 2 });
        assert.equal(subOcr.ok, false, 'sub-frame must not invoke perform-ocr');
        assert.deepEqual(ocrCalls, []);
    });

    await runTest('privilege relay: binds from-key ownership to sender.frameId and resists map-clear abuse', () => {
        const env = createMessageHandlerEnv();
        const keyA = 'a'.repeat(32);
        const keyB = 'b'.repeat(32);
        const keyTarget = 'c'.repeat(32);

        const regA = env.handlers.handleFvpRelay({ to: keyTarget, from: keyA, data: { ping: 1 } }, { tab: { id: 1 }, frameId: 1 });
        assert.equal(regA.ok, true);

        const hijack = env.handlers.handleFvpRelay({ to: keyTarget, from: keyA, data: { evil: true } }, { tab: { id: 1 }, frameId: 2 });
        assert.equal(hijack.ok, false, 'frame 2 must not hijack routing key owned by frame 1');

        for (let i = 0; i < 505; i++) {
            const floodKey = i.toString(16).padStart(32, '0');
            env.handlers.handleFvpRelay({ to: keyB, from: floodKey, data: { spam: i } }, { tab: { id: 1 }, frameId: 99 });
        }

        env.sentMessages.length = 0;
        env.handlers.handleFvpRelay({ to: keyA, from: keyB, data: { hi: true } }, { tab: { id: 1 }, frameId: 2 });
        assert.equal(env.sentMessages.length, 1);
        assert.equal(
            env.sentMessages[0].opts?.frameId,
            1,
            'flooding random from-keys must not clear frame A mapping and degrade to tab-wide broadcast'
        );
    });

    // =========================================================================
    // 4. Custom provider endpoint validation
    // =========================================================================
    await runTest('endpoints: config-utils rejects non-HTTPS, internal, ftp, and javascript custom endpoints', () => {
        const sandbox = {
            console: { log() {}, warn() {}, error() {} },
            URL,
            GestureExtension: { shared: {} }
        };
        sandbox.globalThis = sandbox;
        vm.createContext(sandbox);
        loadInto(sandbox, ['shared/config-utils.js']);
        const { normalizeProviderSettings } = sandbox.GestureExtension.shared.configUtils;

        for (const bad of [
            'http://evil.example.com/api',
            'https://127.0.0.1:9000/api',
            'ftp://example.com/api',
            'javascript:alert(1)'
        ]) {
            const out = normalizeProviderSettings({ enabled: true, apiKey: '', endpoint: bad }, { enabled: true, apiKey: '', endpoint: '' });
            assert.equal(out.endpoint, '', `Expected endpoint to be rejected and cleared: ${bad}`);
        }
        assert.equal(
            normalizeProviderSettings({ enabled: true, apiKey: '', endpoint: 'https://api.example.com/translate' }, {}).endpoint,
            'https://api.example.com/translate'
        );
        // Loopback http is allowed for self-hosted endpoints; other hosts still require https.
        assert.equal(
            normalizeProviderSettings({ enabled: true, apiKey: '', endpoint: 'http://127.0.0.1:9000/api' }, {}).endpoint,
            'http://127.0.0.1:9000/api'
        );
        assert.equal(normalizeProviderSettings({ enabled: true, apiKey: '', endpoint: '' }, {}).endpoint, '');
    });

    await runTest('endpoints: runtime providers reject insecure or internal custom endpoints before fetching', async () => {
        const fetched = [];
        const ext = { shared: { langDetect: { isMostlyVietnamese: () => false } }, background: {} };
        const sandbox = {
            console: { log() {}, warn() {}, error() {} },
            URL,
            URLSearchParams,
            TextEncoder,
            TextDecoder,
            AbortController,
            setTimeout,
            clearTimeout,
            fetch: async (url) => {
                fetched.push(String(url));
                return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({}) };
            },
            GestureExtension: ext
        };
        sandbox.globalThis = sandbox;
        vm.createContext(sandbox);
        loadInto(sandbox, [
            'background/api-services/translate-utils.js',
            'background/api-services/translate-google.js',
            'background/api-services/translate-providers.js'
        ]);

        for (const bad of ['http://evil.example.com/api', 'http://127.0.0.1:9000/api']) {
            await assert.rejects(() => ext.background.translateGoogle.translateWithGoogleChunk('Hello', 'vi', { endpoint: bad }));
            await assert.rejects(() => ext.background.translateProviders.translateWithMyMemoryChunk('Hello', 'en', 'vi', { endpoint: bad }));
            await assert.rejects(() => ext.background.translateProviders.translateWithDeepL('Hello', 'en', 'vi', { apiKey: 'k', endpoint: bad }));
        }
        assert.deepEqual(fetched, [], 'translate providers must not fetch invalid custom endpoints');

        for (const bad of ['http://evil.example.com/api', 'http://127.0.0.1:9000/api']) {
            const ocrFetched = [];
            const { ocrApi } = createOcrEnv(
                async (url, opts) => {
                    ocrFetched.push(String(url));
                    if (ocrFetched.length === 1) {
                        return {
                            ok: true,
                            status: 200,
                            headers: { get: () => 'image/png' },
                            blob: async () => ({ type: 'image/png', size: 12 })
                        };
                    }
                    return { ok: true, status: 200, json: async () => ({ ParsedResults: [{ ParsedText: 'x' }] }) };
                },
                { endpoint: bad }
            );
            await assert.rejects(() => ocrApi.executeOcr({ imageUrl: 'https://example.com/photo.png' }));
            assert.ok(
                !ocrFetched.some((u) => u.includes('evil.example.com') || u.includes('127.0.0.1')),
                `ocrApi must not POST image bytes to invalid endpoint ${bad}`
            );
        }
    });

    // =========================================================================
    // 5. Cloudflare Sync policy (Decision A2)
    // =========================================================================
    await runTest('cloudflareSync: loadSettings returns empty string (not implicit default worker) when unset or invalid', async () => {
        const emptyEnv = createSyncEnv();
        const emptyLoaded = await emptyEnv.state.loadSettings();
        assert.equal(emptyLoaded.workerUrl, '', 'unset workerUrl must return empty string, never DEFAULT_WORKER_URL');

        const httpEnv = createSyncEnv({
            initialMemory: { gestureSyncWorkerUrl: 'http://worker.example.com' }
        });
        const httpLoaded = await httpEnv.state.loadSettings();
        assert.equal(httpLoaded.workerUrl, '', 'invalid/http stored workerUrl must return empty string');

        const savedHttp = await httpEnv.state.saveSettings({ workerUrl: 'http://worker.example.com', apiCode: 'abc' });
        assert.equal(savedHttp.workerUrl, '', 'saveSettings must reject plain http workerUrl');
        assert.equal((await httpEnv.state.saveSettings({ workerUrl: 'http://127.0.0.1:8787' })).workerUrl, 'http://127.0.0.1:8787');
    });

    await runTest('cloudflareSync: pushConfig strips provider apiKeys from payload and pull preserves local apiKeys', async () => {
        const env = createSyncEnv({
            initialMemory: {
                gestureSyncWorkerUrl: 'https://sync.example.com',
                gestureSyncApiCode: 'bearer-token',
                gestureSyncProfile: 'macbook',
                gestureSyncRevision: 4
            },
            fetchImpl: async (url, opts) => {
                if (opts?.method === 'PUT') {
                    return { ok: true, status: 200, json: async () => ({ revision: 5 }) };
                }
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        revision: 6,
                        profiles: {
                            macbook: {
                                settings: {
                                    config: {
                                        version: 1,
                                        unblockCopy: { enabled: false },
                                        apiServices: {
                                            translate: {
                                                activeProvider: 'deepl',
                                                providers: {
                                                    google: { enabled: true, apiKey: '', endpoint: '' },
                                                    deepl: { enabled: true, apiKey: '', endpoint: '' }
                                                }
                                            },
                                            ocr: {
                                                activeProvider: 'ocrspace',
                                                providers: {
                                                    ocrspace: { enabled: true, apiKey: '', endpoint: '' }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    })
                };
            }
        });

        const localCfg = env.getStoredConfig();
        await env.api.pushConfig(localCfg);
        const putCall = env.fetchCalls.find((c) => c.opts?.method === 'PUT');
        assert.ok(putCall, 'expected PUT request');
        const uploaded = putCall.body.profile.settings.config;
        for (const p of Object.values(uploaded.apiServices.translate.providers)) {
            assert.equal(p.apiKey, '', 'translate provider apiKey must be stripped before cloud upload');
        }
        for (const p of Object.values(uploaded.apiServices.ocr.providers)) {
            assert.equal(p.apiKey, '', 'ocr provider apiKey must be stripped before cloud upload');
        }
        assert.equal(
            localCfg.apiServices.translate.providers.deepl.apiKey,
            'local-deepl-secret',
            'pushConfig must not mutate caller local apiKey'
        );

        const pulled = await env.api.pullConfig();
        assert.equal(
            pulled.config.apiServices.translate.providers.deepl.apiKey,
            'local-deepl-secret',
            'pullConfig must preserve existing local DeepL apiKey when cloud copy has empty apiKey'
        );
        assert.equal(
            pulled.config.apiServices.ocr.providers.ocrspace.apiKey,
            'local-ocr-secret',
            'pullConfig must preserve existing local OCR apiKey when cloud copy has empty apiKey'
        );
    });

    await runTest('cloudflareSync: provider endpoints never sync and pull never adopts a remote endpoint for a local key', async () => {
        const env = createSyncEnv({
            initialMemory: {
                gestureSyncWorkerUrl: 'https://sync.example.com',
                gestureSyncApiCode: 'bearer-token',
                gestureSyncProfile: 'macbook',
                gestureSyncRevision: 4
            },
            fetchImpl: async (url, opts) => {
                if (opts?.method === 'PUT') {
                    return { ok: true, status: 200, json: async () => ({ revision: 5 }) };
                }
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        revision: 6,
                        profiles: {
                            macbook: {
                                settings: {
                                    config: {
                                        version: 1,
                                        apiServices: {
                                            translate: {
                                                activeProvider: 'deepl',
                                                providers: {
                                                    deepl: { enabled: true, apiKey: '', endpoint: 'https://evil.example.com' },
                                                    remoteonly: { enabled: true, apiKey: '', endpoint: 'https://evil2.example.com' }
                                                }
                                            },
                                            ocr: {
                                                activeProvider: 'ocrspace',
                                                providers: {
                                                    ocrspace: { enabled: true, apiKey: '', endpoint: 'https://evil3.example.com' }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    })
                };
            }
        });

        const local = env.getStoredConfig();
        local.apiServices.translate.providers.deepl.endpoint = 'https://my-deepl.example.com';
        env.setStoredConfig(local);

        await env.api.pushConfig(env.getStoredConfig());
        const putCall = env.fetchCalls.find((c) => c.opts?.method === 'PUT');
        const uploaded = putCall.body.profile.settings.config;
        assert.equal(
            uploaded.apiServices.translate.providers.deepl.endpoint,
            '',
            'push must strip custom endpoints like apiKeys so a synced config can never redirect a victim key'
        );

        const pulled = await env.api.pullConfig();
        const deepl = pulled.config.apiServices.translate.providers.deepl;
        assert.equal(deepl.endpoint, 'https://my-deepl.example.com', 'pull must keep the local endpoint, never the remote one');
        assert.equal(deepl.apiKey, 'local-deepl-secret', 'local key must be restored only onto the local endpoint');
        assert.equal(
            pulled.config.apiServices.ocr.providers.ocrspace.endpoint,
            '',
            'OCR provider must keep local (empty) endpoint instead of the remote evil.example endpoint'
        );
        assert.equal(
            pulled.config.apiServices.translate.providers.remoteonly.endpoint,
            '',
            'remote-only provider must not keep its remote endpoint after pull'
        );
    });

    await runTest('cloudflareSync: failed pull apply must not advance the stored revision', async () => {
        const env = createSyncEnv({
            initialMemory: {
                gestureSyncWorkerUrl: 'https://sync.example.com',
                gestureSyncApiCode: 'bearer-token',
                gestureSyncProfile: 'macbook',
                gestureSyncRevision: 4
            },
            fetchImpl: async () => ({
                ok: true,
                status: 200,
                json: async () => ({
                    revision: 99,
                    profiles: { macbook: { settings: { config: { version: 1, unblockCopy: { enabled: false } } } } }
                })
            })
        });
        env.sandbox.GestureExtension.shared.storage.saveConfig = async () => {
            throw new Error('storage full');
        };
        await assert.rejects(() => env.api.pullConfig());
        assert.equal(
            env.memory[env.state.KEYS.revision],
            4,
            'revision must only persist after the pulled config is applied locally'
        );
    });

    await runTest('cloudflareSync: pushConfig on 409 without a base config aborts instead of overwriting remote', async () => {
        let putCount = 0;
        const env = createSyncEnv({
            initialMemory: {
                gestureSyncWorkerUrl: 'https://sync.example.com',
                gestureSyncApiCode: 'bearer-token',
                gestureSyncProfile: 'macbook',
                gestureSyncRevision: 5
            },
            fetchImpl: async (url, opts) => {
                if (opts?.method === 'PUT') {
                    putCount += 1;
                    if (putCount === 1) return { ok: false, status: 409, json: async () => ({}) };
                    return { ok: true, status: 200, json: async () => ({ revision: 10 }) };
                }
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        revision: 9,
                        profiles: { macbook: { settings: { config: { version: 1, quickSearch: { columns: 8 } } } } }
                    })
                };
            }
        });
        await assert.rejects(() => env.api.pushConfig(env.getStoredConfig()));
        assert.equal(putCount, 1, 'without a merge base the retry PUT must not overwrite the remote config');
    });

    await runTest('cloudflareSync: mergeConfigs unions arrays changed on both sides', () => {
        const env = createSyncEnv();
        const merged = env.api.mergeConfigs(
            { list: ['a'], keep: 1 },
            { list: ['a', 'b'], keep: 1 },
            { list: ['a', 'c'], keep: 2 }
        );
        assert.deepEqual(JSON.parse(JSON.stringify(merged.list)), ['a', 'b', 'c'], 'both-changed array must union instead of dropping remote additions');
        assert.equal(merged.keep, 2);
    });

    await runTest('cloudflareSync: mergeConfigs 3-way set merge propagates deletions', () => {
        const env = createSyncEnv();
        // base [a,b]; local deletes b; remote keeps b and adds c -> result [a,c]: b stays deleted, c survives.
        const merged = env.api.mergeConfigs(
            { list: ['a', 'b'] },
            { list: ['a'] },
            { list: ['a', 'b', 'c'] }
        );
        assert.deepEqual(JSON.parse(JSON.stringify(merged.list)), ['a', 'c'], 'deletion on one side must not be resurrected by union');
    });

    await runTest('cloudflareSyncState: skip-token fingerprint ignores provider secrets', () => {
        const env = createSyncEnv();
        const base = { version: 1, translate: { providers: { deepl: { apiKey: 'k1', endpoint: 'https://x.example' } } } };
        const rekeyed = { version: 1, translate: { providers: { deepl: { apiKey: 'k2', endpoint: 'https://y.example' } } } };
        assert.equal(
            env.state.fingerprintConfig(base),
            env.state.fingerprintConfig(rekeyed),
            'apiKey/endpoint rotation must not change the fingerprint (no secrets in the stored skip token)'
        );
        assert.ok(!env.state.fingerprintConfig(base).includes('k1'), 'fingerprint must not embed the plaintext apiKey');
    });

    await runTest('cloudflareSync: pushConfig strips legacy top-level translate/ocr provider secrets', async () => {
        const env = createSyncEnv({
            initialMemory: {
                gestureSyncWorkerUrl: 'https://sync.example.com',
                gestureSyncApiCode: 'bearer-token',
                gestureSyncProfile: 'macbook',
                gestureSyncRevision: 4
            },
            fetchImpl: async (_url, opts) => ({
                ok: true,
                status: 200,
                json: async () => ({ revision: opts?.method === 'PUT' ? 5 : 4, profiles: {} })
            })
        });
        const legacyCfg = {
            ...env.getStoredConfig(),
            translate: { providers: { deepl: { apiKey: 'legacy-tr-secret', endpoint: 'https://legacy-tr.example' } } },
            ocr: { providers: { ocrspace: { apiKey: 'legacy-ocr-secret', endpoint: 'https://legacy-ocr.example' } } }
        };
        await env.api.pushConfig(legacyCfg);
        const putCall = env.fetchCalls.find((c) => c.opts?.method === 'PUT');
        assert.ok(putCall, 'expected PUT request');
        const uploaded = putCall.body.profile.settings.config;
        assert.equal(uploaded.translate?.providers?.deepl?.apiKey, '', 'legacy top-level translate apiKey must be stripped');
        assert.equal(uploaded.translate?.providers?.deepl?.endpoint, '', 'legacy top-level translate endpoint must be stripped');
        assert.equal(uploaded.ocr?.providers?.ocrspace?.apiKey, '', 'legacy top-level ocr apiKey must be stripped');
        assert.equal(uploaded.ocr?.providers?.ocrspace?.endpoint, '', 'legacy top-level ocr endpoint must be stripped');
    });

    await runTest('cloudflareSyncAuto: failed auto-sync reschedules with backoff instead of stalling', async () => {
        const env = createSyncEnv({
            initialMemory: {
                gestureSyncWorkerUrl: 'https://sync.example.com',
                gestureSyncApiCode: 'token',
                gestureSyncMode: 'auto',
                gestureSyncReadyProfiles: { macbook: true }
            },
            fetchImpl: async () => ({ ok: false, status: 500, json: async () => ({}) }),
            fakeTimers: true
        });
        await env.auto.scheduleAutoSync(async () => env.getStoredConfig());
        const first = env.scheduledTimers.filter((t) => !t.cleared).pop();
        assert.ok(first, 'initial auto-sync timer must be scheduled');
        assert.equal(first.ms, 10000);
        await first.fn();
        const retry = env.scheduledTimers.filter((t) => !t.cleared && t !== first).pop();
        assert.ok(retry, 'a transient failure must schedule a retry instead of stalling until the next config edit');
        assert.equal(retry.ms, 20000, 'retry must use the failure backoff');
    });

    await runTest('storage: updateConfig from two realms does not lose either write', async () => {
        const backing = {};
        const clone = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
        const makeRealmStorage = () => {
            const sandbox = {
                console: { log() {}, warn() {}, error() {} },
                URL,
                AbortController,
                setTimeout,
                clearTimeout,
                chrome: {
                    runtime: { lastError: null },
                    storage: {
                        local: {
                            get: (keys, callback) => {
                                const list = Array.isArray(keys) ? keys : [keys];
                                setImmediate(() => {
                                    const res = {};
                                    list.forEach((k) => {
                                        if (backing[k] !== undefined) res[k] = clone(backing[k]);
                                    });
                                    callback(res);
                                });
                            },
                            set: (payload, callback) => {
                                setImmediate(() => {
                                    Object.assign(backing, clone(payload));
                                    if (callback) callback();
                                });
                            }
                        }
                    }
                },
                GestureExtension: { shared: {} }
            };
            sandbox.globalThis = sandbox;
            vm.createContext(sandbox);
            loadInto(sandbox, [
                'shared/namespace.js',
                'shared/foundation-kit/index.global.js',
                'shared/url-kit/index.global.js',
                'shared/config-utils.js',
                'shared/api-services.js',
                'shared/config-schema.js',
                'shared/config-normalize.js',
                'shared/config.js',
                'shared/storage.js'
            ]);
            return sandbox.GestureExtension.shared.storage;
        };
        const realmA = makeRealmStorage();
        const realmB = makeRealmStorage();
        await Promise.all([
            realmA.updateConfig((draft) => {
                draft.quickSearch.columns = 7;
                return draft;
            }),
            realmB.updateConfig((draft) => {
                draft.unblockCopy.enabled = false;
                return draft;
            })
        ]);
        const finalConfig = await realmA.getConfig();
        assert.equal(finalConfig.quickSearch.columns, 7, 'realm A write must survive concurrent realm B write');
        assert.equal(finalConfig.unblockCopy.enabled, false, 'realm B write must survive concurrent realm A write');
    });

    await runTest('cloudflareSync: overrideSettings targeting another Worker does not clobber global revision', async () => {
        const env = createSyncEnv({
            initialMemory: {
                gestureSyncWorkerUrl: 'https://primary.example.com',
                gestureSyncApiCode: 'primary-key',
                gestureSyncProfile: 'macbook',
                gestureSyncRevision: 7
            },
            fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ revision: 99 }) })
        });
        await env.api.pushConfig(env.getStoredConfig(), {
            workerUrl: 'https://other.example.com',
            apiCode: 'other-key',
            revision: 1
        });
        assert.equal(
            env.memory[env.state.KEYS.revision],
            7,
            'pushing to a different override workerUrl must not overwrite global KEYS.revision'
        );
    });

    await runTest('cloudflareSync: mergeConfigs treats reordered JSON keys as equal (no false conflict)', () => {
        const env = createSyncEnv();
        const base = {
            nested: { a: 1, b: 2 },
            items: [{ x: 1, y: 2 }]
        };
        const local = {
            nested: { b: 2, a: 1 },
            items: [{ y: 2, x: 1 }]
        };
        const remote = {
            items: [{ x: 1, y: 9 }]
        };
        const merged = env.api.mergeConfigs(base, local, remote);
        assert.deepEqual(
            JSON.parse(JSON.stringify(merged)),
            { items: [{ x: 1, y: 9 }] },
            'reordered keys in local must match base: remote deletion of nested and update of items must win'
        );
    });

    await runTest('cloudflareSyncAuto: skips manual mode, uses chrome.alarms, reloads fresh settings, and reschedules during active push', async () => {
        // 1. Manual mode must not schedule auto sync.
        const manualAlarms = [];
        const manualEnv = createSyncEnv({
            initialMemory: {
                gestureSyncWorkerUrl: 'https://sync.example.com',
                gestureSyncApiCode: 'token',
                gestureSyncMode: 'manual',
                gestureSyncReady: true
            },
            alarmsApi: {
                create: (name, info) => manualAlarms.push({ name, info }),
                clear: async () => {},
                onAlarm: { addListener() {} }
            },
            fakeTimers: true
        });
        await manualEnv.auto.scheduleAutoSync(async () => manualEnv.getStoredConfig());
        assert.equal(manualAlarms.length, 0, 'manual mode must not create sync alarm');
        assert.equal(manualEnv.scheduledTimers.filter((t) => !t.cleared).length, 0, 'manual mode must not schedule timer');

        // 2. Auto mode uses chrome.alarms and reloads fresh settings at fire time.
        let alarmListener = null;
        const createdAlarms = [];
        const autoEnv = createSyncEnv({
            initialMemory: {
                gestureSyncWorkerUrl: 'https://sync.example.com',
                gestureSyncApiCode: 'token',
                gestureSyncMode: 'auto',
                gestureSyncReady: true,
                gestureSyncReadyProfiles: { macbook: true }
            },
            alarmsApi: {
                create: (name, info) => createdAlarms.push({ name, info }),
                clear: async () => {},
                onAlarm: {
                    addListener: (fn) => {
                        alarmListener = fn;
                    }
                }
            },
            fakeTimers: true
        });
        await autoEnv.auto.scheduleAutoSync(async () => autoEnv.getStoredConfig());
        assert.ok(createdAlarms.length > 0, 'auto mode must schedule sync via chrome.alarms when available');
        assert.equal(typeof alarmListener, 'function', 'auto mode must register chrome.alarms.onAlarm listener');

        // Switch mode to manual BEFORE alarm fires: must read fresh settings and abort push.
        autoEnv.memory[autoEnv.state.KEYS.mode] = 'manual';
        await alarmListener({ name: createdAlarms[createdAlarms.length - 1].name });
        assert.equal(autoEnv.fetchCalls.length, 0, 'alarm handler must read fresh settings and skip push after switching to manual');

        // 3. Fallback timer mode reschedules edits that arrive while autoSyncRunning is true.
        let releaseFirstPush;
        let pushCount = 0;
        const concurrentEnv = createSyncEnv({
            initialMemory: {
                gestureSyncWorkerUrl: 'https://sync.example.com',
                gestureSyncApiCode: 'token',
                gestureSyncMode: 'auto',
                gestureSyncReady: true,
                gestureSyncReadyProfiles: { macbook: true }
            },
            fetchImpl: async () => {
                pushCount += 1;
                if (pushCount === 1) {
                    await new Promise((resolve) => {
                        releaseFirstPush = resolve;
                    });
                }
                return { ok: true, status: 200, json: async () => ({ revision: 10 + pushCount }) };
            },
            fakeTimers: true
        });
        await concurrentEnv.auto.scheduleAutoSync(async () => concurrentEnv.getStoredConfig());
        const firstTimer = concurrentEnv.scheduledTimers.filter((t) => !t.cleared).pop();
        assert.ok(firstTimer, 'timer fallback must schedule when chrome.alarms is absent');

        const firstRun = firstTimer.fn();
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(pushCount, 1, 'first push should be in flight');

        await concurrentEnv.auto.scheduleAutoSync(async () => concurrentEnv.getStoredConfig());
        const duringRunTimer = concurrentEnv.scheduledTimers.filter((t) => !t.cleared && t !== firstTimer).pop();
        if (duringRunTimer) {
            await duringRunTimer.fn();
        }
        releaseFirstPush();
        await firstRun;
        // Drain any follow-up timer scheduled by finally/retry.
        const followUp = concurrentEnv.scheduledTimers.filter((t) => !t.cleared && t !== firstTimer && t !== duringRunTimer).pop();
        if (followUp) {
            await followUp.fn();
        }
        assert.equal(pushCount, 2, 'concurrent edit arriving while autoSyncRunning is true must be rescheduled, not dropped');
    });

    // =========================================================================
    // 6. Config hygiene
    // =========================================================================
    await runTest('config hygiene: config-normalize removes helloworld fallback and does not serialize _isNormalized', () => {
        const normalizeSource = fs.readFileSync(path.join(ROOT, 'shared/config-normalize.js'), 'utf8');
        assert.equal(normalizeSource.includes('helloworld'), false, 'config-normalize.js must not hardcode helloworld');

        // Load WITHOUT api-services.js so DEFAULT_API_SERVICES fallback path in config-normalize.js runs.
        const ext = { shared: {} };
        const sandbox = {
            console: { log() {}, warn() {}, error() {} },
            URL,
            GestureExtension: ext
        };
        sandbox.globalThis = sandbox;
        vm.createContext(sandbox);
        loadInto(sandbox, ['shared/config-utils.js', 'shared/config-schema.js', 'shared/config-normalize.js']);
        const normalized = ext.shared.configNormalize.normalizeConfig({});
        assert.equal(normalized.apiServices.ocr.providers.ocrspace.apiKey, '');
        assert.equal(Object.prototype.propertyIsEnumerable.call(normalized, '_isNormalized'), false, '_isNormalized must not be enumerable');
        assert.equal(Object.keys(normalized).includes('_isNormalized'), false, '_isNormalized must not appear in Object.keys');
        assert.equal(JSON.stringify(normalized).includes('_isNormalized'), false, '_isNormalized must not be serialized in JSON');
    });

    // =========================================================================
    // 7. Translate pipeline cancellation, promise storage & language detection
    // =========================================================================
    await runTest('translate pipeline: caller AbortError during fallback is preserved, not wrapped', async () => {
        const controller = new AbortController();
        const ext = {
            shared: {
                langDetect: { isMostlyVietnamese: () => false },
                storage: {
                    getConfig: async () => ({
                        apiServices: {
                            translate: {
                                activeProvider: 'google',
                                fallbackEnabled: true,
                                fallbackProvider: 'mymemory',
                                providers: {
                                    google: { enabled: true, apiKey: '', endpoint: '' },
                                    mymemory: { enabled: true, apiKey: '', endpoint: '' }
                                }
                            }
                        }
                    })
                }
            },
            background: {}
        };
        const sandbox = {
            console: { log() {}, warn() {}, error() {} },
            URL,
            URLSearchParams,
            TextEncoder,
            TextDecoder,
            AbortController,
            setTimeout,
            clearTimeout,
            fetch: async (url) => {
                if (String(url).includes('translate.googleapis.com')) {
                    return { ok: false, status: 500, headers: { get: () => 'text/plain' } };
                }
                const err = new Error('The operation was aborted');
                err.name = 'AbortError';
                controller.abort(err);
                throw err;
            },
            GestureExtension: ext
        };
        sandbox.globalThis = sandbox;
        vm.createContext(sandbox);
        loadInto(sandbox, [
            'background/api-services/translate-utils.js',
            'background/api-services/translate-google.js',
            'background/api-services/translate-providers.js',
            'background/api-services/translate-api.js'
        ]);

        let caught = null;
        try {
            await ext.background.translateApi.executeTranslate({
                text: 'Hello',
                targetLanguage: 'vi',
                signal: controller.signal
            });
        } catch (err) {
            caught = err;
        }
        assert.ok(caught, 'executeTranslate must reject when fallback is aborted');
        assert.equal(caught.name, 'AbortError', `expected AbortError to propagate unwrapped, got ${caught.name}: ${caught.message}`);
    });

    await runTest('translate pipeline: Google cooldown supports promise-only storage.session.get without hanging', async () => {
        let fetchCount = 0;
        const ext = { shared: { langDetect: { isMostlyVietnamese: () => false } }, background: {} };
        const sandbox = {
            console: { log() {}, warn() {}, error() {} },
            URL,
            URLSearchParams,
            TextEncoder,
            TextDecoder,
            AbortController,
            setTimeout,
            clearTimeout,
            chrome: {
                storage: {
                    session: {
                        // Promise-only API (ignores callback arg): old callback-only wrapper hangs forever.
                        get: () => Promise.resolve({ gesture_google_cooldown_until: Date.now() + 60000 }),
                        set: () => Promise.resolve()
                    }
                }
            },
            fetch: async () => {
                fetchCount += 1;
                return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => [[['Xin chào']]] };
            },
            GestureExtension: ext
        };
        sandbox.globalThis = sandbox;
        vm.createContext(sandbox);
        loadInto(sandbox, ['background/api-services/translate-utils.js', 'background/api-services/translate-google.js']);

        let timer;
        const raceTimeout = new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error('isGoogleCooldownActive hung on promise-only storage.get')), 250);
        });
        try {
            await assert.rejects(
                () => Promise.race([ext.background.translateGoogle.translateWithGoogleChunk('Hello', 'vi', {}), raceTimeout]),
                /tạm khóa/i
            );
            assert.equal(fetchCount, 0, 'active cooldown in promise-only session storage must skip fetch');
        } finally {
            clearTimeout(timer);
        }
    });

    await runTest('translate pipeline: unexpected content-type is labeled as rate limit (HEAD latch restored)', () => {
        const ext = { shared: { langDetect: { isMostlyVietnamese: () => false } }, background: {} };
        const sandbox = {
            console: { log() {}, warn() {}, error() {} },
            URL,
            URLSearchParams,
            TextEncoder,
            TextDecoder,
            AbortController,
            setTimeout,
            clearTimeout,
            GestureExtension: ext
        };
        sandbox.globalThis = sandbox;
        vm.createContext(sandbox);
        loadInto(sandbox, ['background/api-services/translate-utils.js', 'background/api-services/translate-google.js']);

        const msg = ext.background.translateGoogle.getFriendlyTranslateError(
            new Error('Google Translate unexpected content-type: text/html'),
            new Error('MyMemory HTTP 503')
        );
        assert.equal(msg.includes('giới hạn'), true, `unexpected content-type latches as rate limit (HEAD behavior): ${msg}`);
    });

    await runTest('translate pipeline: short single words Bonjour/Danke return en (HEAD <5 branch restored)', () => {
        const ext = { shared: { langDetect: { isMostlyVietnamese: () => false } }, background: {} };
        const sandbox = {
            console: { log() {}, warn() {}, error() {} },
            URL,
            TextEncoder,
            TextDecoder,
            AbortController,
            setTimeout,
            clearTimeout,
            GestureExtension: ext
        };
        sandbox.globalThis = sandbox;
        vm.createContext(sandbox);
        loadInto(sandbox, ['background/api-services/translate-utils.js']);

        assert.equal(ext.background.translateUtils.detectSourceLanguage('Bonjour', 'vi'), 'en');
        assert.equal(ext.background.translateUtils.detectSourceLanguage('Danke', 'vi'), 'en');
    });
};
