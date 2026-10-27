// Behaviour tests for the shared core: deep DOM query, late feature activation in the bootstrap,
// cloud-sync conflict merge, background URL/frame checks, and the video screenshot/recorder flow.
// Real modules run in vm sandboxes with small fakes; no browser needed.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');

const load = (sandbox, file) => vm.runInContext(fs.readFileSync(path.join(ROOT, file), 'utf8'), sandbox, { filename: file });

const makeSandbox = (extra = {}) => {
    const sandbox = {
        console: { log() {}, warn() {}, error() {} },
        Date,
        JSON,
        Promise,
        URL,
        setTimeout,
        clearTimeout,
        GestureExtension: { shared: {}, features: {}, background: {} },
        ...extra
    };
    sandbox.globalThis = sandbox;
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    return sandbox;
};

const flush = async () => {
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
};

// Minimal tree for querySelectorAll('tag' | '*') within one tree scope (shadow roots are separate scopes).
const makeNode = (tag, children = [], shadowChildren = null) => {
    const node = { tag, children };
    if (shadowChildren) node.shadowRoot = makeScope(shadowChildren);
    return node;
};
let qsaCalls = 0;
const makeScope = (children) => ({
    children,
    querySelectorAll(selector) {
        qsaCalls += 1;
        const out = [];
        const walk = (list) =>
            list.forEach((child) => {
                if (selector === '*' || child.tag === selector) out.push(child);
                walk(child.children);
            });
        walk(this.children);
        return out;
    }
});

module.exports = async ({ runTest, assert }) => {
    await runTest('foundation queryAllDeep: một querySelectorAll mỗi tree scope, vẫn tìm thấy video trong shadow root lồng nhau', () => {
        const sandbox = makeSandbox({ document: null });
        load(sandbox, 'shared/foundation-kit/index.global.js');
        const lightVideo = makeNode('video');
        const innerVideo = makeNode('video');
        const nestedVideo = makeNode('video');
        const filler = Array.from({ length: 200 }, () => makeNode('div', [makeNode('span')]));
        const doc = makeScope([
            makeNode('div', [lightVideo, ...filler]),
            makeNode('x-player', [], [makeNode('div', [innerVideo]), makeNode('x-inner', [], [nestedVideo])])
        ]);
        qsaCalls = 0;
        const found = sandbox.BrowsezFoundation.queryAllDeep('video', doc);
        assert.deepEqual(new Set(found), new Set([lightVideo, innerVideo, nestedVideo]));
        assert.equal(found.length, 3, 'no duplicates');
        // 3 scopes (document, 2 shadow roots) x (selector + '*') — the old walk called it once per element (400+).
        assert.ok(qsaCalls <= 6, `querySelectorAll calls: ${qsaCalls}`);
    });

    await runTest('bootstrap: bật tính năng sau khi trang đã tải thì init ngay (không cần reload), không init lại lần hai', async () => {
        let storageListener = null;
        let enabled = false;
        const inits = [];
        const configChanges = [];
        const sandbox = makeSandbox({
            location: { hostname: 'example.com' },
            chrome: { storage: { onChanged: { addListener: (fn) => (storageListener = fn) } } }
        });
        const ext = sandbox.GestureExtension;
        ext.shared.config = {
            STORAGE_KEY: 'cfg',
            normalizeConfig: (value) => value || {},
            isHostExcluded: () => false
        };
        ext.shared.storage = { getConfig: async () => ({ quickSearch: { enabled: false } }) };
        ext.features.quickSearch = {
            shouldRun: () => enabled,
            init: () => {
                inits.push('quickSearch');
                return { onConfigChange: (config) => configChanges.push(['quickSearch', config]) };
            }
        };
        ext.features.forum = {
            init: () => {
                inits.push('forum');
                return { onConfigChange: () => configChanges.push(['forum']) };
            }
        };
        load(sandbox, 'content/bootstrap.js');
        await flush();
        assert.deepEqual(inits, ['forum'], 'disabled feature not started at load');

        enabled = true;
        storageListener({ cfg: { newValue: { quickSearch: { enabled: true } } } }, 'local');
        assert.deepEqual(inits, ['forum', 'quickSearch'], 'enabled later → started on the config change');

        storageListener({ cfg: { newValue: { quickSearch: { enabled: true }, x: 1 } } }, 'local');
        assert.deepEqual(inits, ['forum', 'quickSearch'], 'never initialised twice');
        assert.ok(
            configChanges.some(([name]) => name === 'quickSearch'),
            'started feature receives later config changes'
        );
    });

    const loadSync = ({ responses, localStore = {} }) => {
        const requests = [];
        const saved = [];
        const sandbox = makeSandbox({
            fetch: async (url, options) => {
                requests.push({ method: options.method, body: options.body ? JSON.parse(options.body) : null });
                const next = responses.shift();
                return { status: next.status, ok: next.status >= 200 && next.status < 300, json: async () => next.body };
            }
        });
        const ext = sandbox.GestureExtension;
        ext.shared.config = { normalizeConfig: (value) => JSON.parse(JSON.stringify(value || {})) };
        ext.shared.storage = {
            getLocal: async (keys) => Object.fromEntries(keys.map((key) => [key, localStore[key]])),
            setLocal: async (payload) => Object.assign(localStore, payload),
            saveConfig: async (config) => {
                saved.push(config);
                return config;
            }
        };
        load(sandbox, 'shared/cloudflare-sync-state.js');
        load(sandbox, 'shared/cloudflare-sync-api.js');
        return { api: ext.shared.cloudflareSyncApi, state: ext.shared.cloudflareSyncState, requests, saved, localStore };
    };

    await runTest('cloudflareSync mergeConfigs: khoá máy này sửa thì giữ, khoá máy kia sửa thì lấy từ cloud', () => {
        const { api } = loadSync({ responses: [] });
        const base = { a: { x: 1, y: 1 }, b: 1, list: [1] };
        const local = { a: { x: 2, y: 1 }, b: 1, list: [1] };
        const remote = { a: { x: 1, y: 3 }, b: 5, list: [1, 2] };
        assert.deepEqual(JSON.parse(JSON.stringify(api.mergeConfigs(base, local, remote))), { a: { x: 2, y: 3 }, b: 5, list: [1, 2] });
    });

    await runTest('cloudflareSync pushConfig: gặp 409 thì merge với bản cloud rồi đẩy, không ghi đè thay đổi của máy kia', async () => {
        const base = { theme: 'a', size: 1 };
        const remoteConfig = { theme: 'a', size: 9 };
        const env = loadSync({
            responses: [
                { status: 409, body: {} },
                { status: 200, body: { revision: 7, profiles: { macbook: { settings: { config: remoteConfig } } } } },
                { status: 200, body: { revision: 8 } }
            ],
            localStore: {
                gestureSyncWorkerUrl: 'https://worker.test',
                gestureSyncApiCode: 'code',
                gestureSyncRevision: 5,
                gestureSyncBaseConfigs: { macbook: base }
            }
        });
        await env.api.pushConfig({ theme: 'b', size: 1 });
        const finalPut = env.requests[2];
        assert.equal(finalPut.method, 'PUT');
        assert.equal(finalPut.body.baseRevision, 7);
        assert.deepEqual(finalPut.body.profile.settings.config, { theme: 'b', size: 9 }, 'local theme + remote size');
        assert.deepEqual(JSON.parse(JSON.stringify(env.saved.at(-1))), { theme: 'b', size: 9 }, 'merged result saved locally');
        assert.deepEqual(JSON.parse(JSON.stringify(env.localStore.gestureSyncBaseConfigs.macbook)), { theme: 'b', size: 9 });
    });

    await runTest('background: open-tab chỉ mở http(s), download chỉ nhận data URL, chỉ frame chính được chụp tab', async () => {
        const created = [];
        const downloads = [];
        const sandbox = makeSandbox({
            chrome: {
                tabs: {
                    create: async (options) => {
                        created.push(options.url);
                        return { id: 9 };
                    },
                    captureVisibleTab: async () => 'data:image/png;base64,AA'
                },
                downloads: {
                    download: async (options) => {
                        downloads.push(options.url);
                        return 1;
                    }
                }
            }
        });
        load(sandbox, 'background/message-handlers.js');
        const handlers = sandbox.GestureExtension.background.messageHandlers;
        const sender = { tab: { id: 1, index: 0, windowId: 3 }, frameId: 0 };

        assert.equal((await handlers.handleOpenTab({ url: 'data:text/html,<h1>x</h1>' }, sender)).ok, false);
        assert.equal((await handlers.handleOpenTab({ url: 'chrome://settings' }, sender)).ok, false);
        assert.equal((await handlers.handleOpenTab({ url: 'https://example.com/a' }, sender)).ok, true);
        assert.deepEqual(created, ['https://example.com/a']);

        assert.equal((await handlers.handleDownloadDataUrl({ url: 'https://evil.test/x.exe', filename: 'x.exe' })).ok, false);
        assert.equal((await handlers.handleDownloadDataUrl({ url: 'data:image/png;base64,AA', filename: 'a.png' })).ok, true);
        assert.deepEqual(downloads, ['data:image/png;base64,AA']);

        assert.equal((await handlers.handleCaptureVisibleTab({ ...sender, frameId: 4 })).ok, false, 'iframe cannot capture the tab');
        assert.equal((await handlers.handleCaptureVisibleTab(sender)).ok, true);
    });

    const makeVideo = (rect) => ({
        isConnected: true,
        videoWidth: 640,
        videoHeight: 360,
        getBoundingClientRect: () => ({ ...rect, right: rect.left + rect.width, bottom: rect.top + rect.height })
    });

    await runTest('videoScreenshot findActiveVideo: dùng light DOM trước, chỉ quét shadow DOM khi cần và tối đa 1 lần/2s', () => {
        let deepCalls = 0;
        let lightVideos = [];
        const shadowVideo = makeVideo({ left: 0, top: 0, width: 400, height: 300 });
        const sandbox = makeSandbox({
            innerWidth: 1200,
            innerHeight: 800,
            document: { querySelectorAll: () => lightVideos }
        });
        const ext = sandbox.GestureExtension;
        ext.shared.domUtils = {
            queryAllDeep: () => {
                deepCalls += 1;
                return [shadowVideo];
            }
        };
        ext.videoScreenshot = { CONFIG: { minVideoWidth: 200, minVideoHeight: 150 }, buildFilename: () => 'a.png', fallbackDownload() {} };
        load(sandbox, 'content/video-screenshot/capture-video.js');
        const capture = ext.videoScreenshot.createCaptureVideo({ isFeatureEnabled: () => true });

        const big = makeVideo({ left: 0, top: 0, width: 800, height: 450 });
        const small = makeVideo({ left: 0, top: 500, width: 300, height: 200 });
        lightVideos = [small, big];
        assert.equal(capture.findActiveVideo(), big, 'largest visible light-DOM video');
        assert.equal(deepCalls, 0, 'no shadow walk when the light DOM has a video');

        lightVideos = [];
        assert.equal(capture.findActiveVideo(), shadowVideo);
        capture.findActiveVideo();
        capture.findActiveVideo();
        assert.equal(deepCalls, 1, 'deep fallback throttled');
    });

    await runTest('videoScreenshot controller: mutation không liên quan <video> không kích hoạt quét lại', async () => {
        let observerCallback = null;
        let syncs = 0;
        const docListeners = {};
        const sandbox = makeSandbox({
            location: { hostname: 'news.test' },
            addEventListener() {},
            removeEventListener() {},
            MutationObserver: class {
                constructor(callback) {
                    observerCallback = callback;
                }
                observe() {}
                disconnect() {}
            },
            document: {
                body: {},
                addEventListener: (type, fn) => (docListeners[type] = fn),
                removeEventListener() {}
            }
        });
        const ext = sandbox.GestureExtension;
        ext.videoScreenshot = {
            ensureStyles() {},
            createCaptureVideo: () => ({ findActiveVideo: () => null }),
            createCaptureRegion: () => ({ cancelRegionMode() {} }),
            createScreenRecorder: () => ({ stopScreenRecording() {} }),
            createTrigger: () => ({
                ensureTrigger() {},
                syncTrigger: () => {
                    syncs += 1;
                },
                setSuppressed() {},
                destroy() {}
            }),
            createInteractions: () => ({ bindKeyboardShortcut: () => () => {} })
        };
        load(sandbox, 'content/video-screenshot/controller.js');
        const controller = ext.videoScreenshot.createController({ getConfig: () => ({ videoScreenshot: { enabled: true } }) });
        await new Promise((resolve) => setTimeout(resolve, 120));
        const before = syncs;

        const div = { nodeType: 1, nodeName: 'DIV', firstElementChild: null };
        observerCallback([{ addedNodes: [div], removedNodes: [] }]);
        await new Promise((resolve) => setTimeout(resolve, 120));
        assert.equal(syncs, before, 'feed/ads mutations are ignored');

        const video = { nodeType: 1, nodeName: 'VIDEO' };
        observerCallback([{ addedNodes: [video], removedNodes: [] }]);
        await new Promise((resolve) => setTimeout(resolve, 120));
        assert.equal(syncs, before + 1, 'an added <video> re-syncs the trigger');

        docListeners.play?.();
        await new Promise((resolve) => setTimeout(resolve, 120));
        assert.equal(syncs, before + 2, 'a video starting to play re-syncs the trigger');
        controller.destroy();
    });

    await runTest('screenRecorder: xin quyền ghi màn hình ngay khi bấm F8 rồi mới chọn vùng; huỷ chọn vùng thì dừng luồng', async () => {
        const order = [];
        let regionArgs = null;
        const tracks = [
            {
                stopped: 0,
                stop() {
                    this.stopped += 1;
                },
                addEventListener() {}
            }
        ];
        const sandbox = makeSandbox({
            navigator: {
                mediaDevices: {
                    getDisplayMedia: async () => {
                        order.push('getDisplayMedia');
                        return { getTracks: () => tracks };
                    }
                }
            },
            MediaRecorder: class {
                static isTypeSupported() {
                    return true;
                }
            },
            document: { documentElement: { appendChild() {} } }
        });
        sandbox.top = sandbox;
        const ext = sandbox.GestureExtension;
        ext.videoScreenshot = {
            CONFIG: { minRecordWidth: 48, minRecordHeight: 48 },
            buildRecordingFilename: () => 'a.webm',
            fallbackDownload() {}
        };
        load(sandbox, 'content/video-screenshot/screen-recorder.js');
        const recorder = ext.videoScreenshot.createScreenRecorder(
            { isFeatureEnabled: () => true },
            {
                isRegionModeActive: () => false,
                startRegionMode: (args) => {
                    order.push('startRegionMode');
                    regionArgs = args;
                    return true;
                }
            }
        );
        recorder.toggleScreenRecording();
        await flush();
        assert.deepEqual(
            order,
            ['getDisplayMedia', 'startRegionMode'],
            'stream requested while the key press still counts as user activation'
        );
        regionArgs.onCancel();
        assert.equal(tracks[0].stopped, 1, 'cancelling the region selection releases the capture');
    });
};
