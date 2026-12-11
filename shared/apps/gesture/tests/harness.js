// Môi trường chạy test dùng chung của suite gesture: sandbox VM giả lập chrome API,
// nạp sẵn các module shared/background/content, kèm runTest và bộ đếm kết quả.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

// Mock classes for DOM elements in Node.js VM context
class MockNode {}
class MockElement extends MockNode {}
class MockHTMLInputElement extends MockElement {}
class MockHTMLTextAreaElement extends MockElement {}

// 1. Khởi tạo môi trường giả lập (Sandbox)
const mockStorageState = {};
const sandbox = {
    globalThis: {},
    console: {
        log: () => {},
        warn: () => {},
        error: console.error
    },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    setInterval: globalThis.setInterval.bind(globalThis),
    clearInterval: globalThis.clearInterval.bind(globalThis),
    URL: globalThis.URL,
    AbortController: globalThis.AbortController,
    TextEncoder: globalThis.TextEncoder,
    TextDecoder: globalThis.TextDecoder,
    Event: class {
        constructor(type) {
            this.type = type;
        }
    },
    Node: MockNode,
    Element: MockElement,
    HTMLInputElement: MockHTMLInputElement,
    HTMLTextAreaElement: MockHTMLTextAreaElement,
    // Mock chrome API cần thiết
    chrome: {
        runtime: {
            getURL: (p) => p,
            lastError: null
        },
        storage: {
            local: {
                get: (keys, callback) => {
                    const keyList = Array.isArray(keys) ? keys : [keys];
                    const res = {};
                    keyList.forEach((k) => {
                        if (mockStorageState[k] !== undefined) res[k] = mockStorageState[k];
                    });
                    if (typeof callback === 'function') callback(res);
                    return Promise.resolve(res);
                },
                set: (payload, callback) => {
                    Object.assign(mockStorageState, payload);
                    if (typeof callback === 'function') callback();
                    return Promise.resolve();
                }
            }
        },
        tabs: {
            create: async (opts) => ({ id: 101, ...opts }),
            remove: async (id) => true,
            captureVisibleTab: async (winId, opts) => 'data:image/png;base64,mockCapture'
        },
        downloads: {
            download: async (opts) => 999
        }
    },
    fetch: async (url, opts) => {
        if (url.includes('/sync/')) {
            return {
                ok: true,
                status: 200,
                json: async () => ({
                    revision: 5,
                    profiles: { macbook: { settings: { config: { version: 1 } } }, mobile: { settings: { config: { version: 1 } } } }
                })
            };
        }
        if (url.includes('mymemory')) {
            return {
                ok: true,
                status: 200,
                json: async () => ({ responseData: { translatedText: 'Xin chào' } })
            };
        }
        return {
            ok: true,
            status: 200,
            json: async () => [[['Xin chào', 'Hello', null, null, 1]], null, 'en'],
            blob: async () => ({ type: 'image/png', arrayBuffer: async () => new ArrayBuffer(8) })
        };
    },
    importScripts: () => {},
    navigator: {
        userAgent: 'Node.js test environment'
    }
};
sandbox.globalThis = sandbox;
sandbox.window = sandbox;
sandbox.document = {
    permissionsPolicy: null,
    featurePolicy: null,
    createElement: () => ({ style: {}, remove: () => {} }),
    body: { appendChild: () => {} },
    activeElement: null
};

// Helper đọc và chạy file JS trong sandbox
const loadScript = (filePath) => {
    const fullPath = path.resolve(__dirname, '..', filePath);
    const code = fs.readFileSync(fullPath, 'utf8');
    vm.runInNewContext(code, sandbox, { filename: filePath });
};

// Nạp các script cần thiết
try {
    loadScript('shared/namespace.js');
    loadScript('shared/foundation-kit/index.global.js');
    loadScript('shared/url-kit/index.global.js');
    loadScript('shared/offscreen-runtime/index.global.js');
    loadScript('shared/sync-core/client.global.js');
    loadScript('background/imports.js');
    loadScript('shared/messaging.js');
    loadScript('shared/config-utils.js');
    loadScript('shared/config-schema.js');
    loadScript('shared/config-normalize.js');
    loadScript('shared/config.js');
    loadScript('shared/storage.js');
    loadScript('shared/cloudflare-sync-state.js');
    loadScript('shared/cloudflare-sync-api.js');
    loadScript('shared/cloudflare-sync-auto.js');
    loadScript('shared/cloudflare-sync.js');
    loadScript('shared/selection-query.js');
    loadScript('shared/selection-snapshot.js');
    loadScript('shared/selection-modifier.js');
    loadScript('shared/selection-core.js');
    loadScript('shared/lang-detect.js');
    loadScript('background/api-services/translate-utils.js');
    loadScript('background/api-services/translate-google.js');
    loadScript('background/api-services/translate-providers.js');
    loadScript('background/api-services/translate-api.js');
    loadScript('background/api-services/ocr-api.js');
    loadScript('background/api-service-registry.js');
    loadScript('background/message-handlers.js');
    loadScript('shared/extension-ui-guard.js');
    loadScript('shared/dom-utils.js');
    loadScript('shared/viewport-core.js');
    loadScript('shared/touch-core.js');
    loadScript('content/gestures/desktop-pager.js');
    loadScript('content/gestures/mobile-scroll.js');
    loadScript('content/quick-search/constants.js');
    loadScript('content/youtube-subtitles/constants.js');
    loadScript('content/youtube-subtitles/caption-source.js');
    loadScript('content/youtube-subtitles/timedtext-source.js');
    loadScript('content/youtube-subtitles/prefetch.js');
    loadScript('content/youtube-subtitles/video-sync.js');
    loadScript('content/video-floating/constants.js');
    loadScript('content/video-floating/core/utils.js');
    loadScript('content/video-floating/media/detector.js');
    loadScript('content/video-floating/video-collection.js');
    console.log('\x1b[32m✔ Nạp các module thành công.\x1b[0m');
} catch (error) {
    console.error('\x1b[31m✘ Thất bại khi nạp module:\x1b[0m', error);
    process.exit(1);
}

// Chuyển đổi dữ liệu từ ngữ cảnh VM sang ngữ cảnh Main để tránh lỗi lệch prototype Array
const toMainContext = (val) => {
    if (val === undefined) return undefined;
    return JSON.parse(JSON.stringify(val));
};

// Bộ đếm kết quả: runTest cập nhật, run.js đọc để in tổng kết và đặt exit code.
const counts = { success: 0, fail: 0 };

function runTest(name, fn) {
    try {
        const res = fn();
        if (res && typeof res.then === 'function') {
            return res
                .then(() => {
                    console.log(`\x1b[32m✔ [PASSED]\x1b[0m ${name}`);
                    counts.success++;
                })
                .catch((error) => {
                    console.error(`\x1b[31m✘ [FAILED]\x1b[0m ${name}`);
                    console.error(error);
                    counts.fail++;
                });
        }
        console.log(`\x1b[32m✔ [PASSED]\x1b[0m ${name}`);
        counts.success++;
    } catch (error) {
        console.error(`\x1b[31m✘ [FAILED]\x1b[0m ${name}`);
        console.error(error);
        counts.fail++;
    }
}

module.exports = { sandbox, loadScript, toMainContext, runTest, counts };
