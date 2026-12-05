const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert').strict;
const { execFileSync } = require('child_process');

console.log('\x1b[36m==================================================\x1b[0m');
console.log('\x1b[36m    CHẠY BỘ KIỂM THỬ TỰ ĐỘNG - GESTURE SUITE      \x1b[0m');
console.log('\x1b[36m==================================================\x1b[0m');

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

const {
    normalizeHost,
    normalizeConfig,
    getGestureSettings,
    getForumConfig,
    updateForumHostConfig,
    isVideoFloatingBackgroundSeekExcluded,
    setVideoFloatingBackgroundSeekExcluded,
    isGestureHostExcluded,
    setGestureHostExcluded
} = sandbox.globalThis.GestureExtension.shared.config;
const { storage, cloudflareSync, selectionCore, domUtils, touchCore } = sandbox.globalThis.GestureExtension.shared;
const { messageHandlers } = sandbox.globalThis.GestureExtension.background;
const { splitTranslateText } = sandbox.globalThis.GestureExtension.background.apiServiceRegistry;
const { captionSource, timedtextSource } = sandbox.globalThis.GestureExtension.youtubeSubtitles;
const { quickSearch } = sandbox.globalThis.GestureExtension;
const { desktopPager, mobileScroll } = sandbox.globalThis.GestureExtension.gestures;

// Chuyển đổi dữ liệu từ ngữ cảnh VM sang ngữ cảnh Main để tránh lỗi lệch prototype Array
const toMainContext = (val) => {
    if (val === undefined) return undefined;
    return JSON.parse(JSON.stringify(val));
};

let successCount = 0;
let failCount = 0;

function runTest(name, fn) {
    try {
        const res = fn();
        if (res && typeof res.then === 'function') {
            return res
                .then(() => {
                    console.log(`\x1b[32m✔ [PASSED]\x1b[0m ${name}`);
                    successCount++;
                })
                .catch((error) => {
                    console.error(`\x1b[31m✘ [FAILED]\x1b[0m ${name}`);
                    console.error(error);
                    failCount++;
                });
        }
        console.log(`\x1b[32m✔ [PASSED]\x1b[0m ${name}`);
        successCount++;
    } catch (error) {
        console.error(`\x1b[31m✘ [FAILED]\x1b[0m ${name}`);
        console.error(error);
        failCount++;
    }
}

async function runAllTests() {
    // ============================================================================
    // 1. normalizeHost() Tests
    // ============================================================================
    runTest('normalizeHost: chuẩn hóa domain thông thường', () => {
        assert.equal(normalizeHost('google.com'), 'google.com');
        assert.equal(normalizeHost('GOOGLE.COM  '), 'google.com');
    });

    runTest('normalizeHost: loại bỏ www. của domain 3 cấp trở lên', () => {
        assert.equal(normalizeHost('www.google.com'), 'google.com');
        assert.equal(normalizeHost('www.sub.google.com'), 'sub.google.com');
    });

    runTest('normalizeHost: giữ nguyên www. nếu domain chỉ có 2 cấp', () => {
        assert.equal(normalizeHost('www.com'), 'www.com');
    });

    runTest('normalizeHost: tước bỏ protocol và các path/query rác', () => {
        assert.equal(normalizeHost('https://github.com/quanghy-hub/gesture'), 'github.com');
        assert.equal(normalizeHost('http://localhost:8080/popup.html?v=1'), '');
    });

    runTest('normalizeHost: loại bỏ ký tự đại diện wildcard (*.) ở đầu', () => {
        assert.equal(normalizeHost('*.google.com'), 'google.com');
        assert.equal(normalizeHost('www.*.google.com'), '');
    });

    runTest('normalizeHost: trả về chuỗi rỗng cho host không hợp lệ', () => {
        assert.equal(normalizeHost('invalid_host'), '');
        assert.equal(normalizeHost('...'), '');
        assert.equal(normalizeHost(''), '');
        assert.equal(normalizeHost(null), '');
    });

    // ============================================================================
    // 2. normalizeConfig() Tests
    // ============================================================================
    runTest('normalizeConfig: TTS phụ đề — tốc độ là số trong khoảng cho phép, bỏ khoá TTS của các bản cũ', () => {
        const legacy = normalizeConfig({
            youtubeSubtitles: {
                ttsEngine: 'edge',
                ttsEdgeVoice: 'vi-VN-HoaiMyNeural',
                ttsServerUrl: 'http://127.0.0.1:18765',
                ttsRate: '3',
                ttsVoiceName: 'x'
            }
        }).youtubeSubtitles;
        assert.equal(legacy.ttsRate, 1.5, 'ttsRate cũ là chuỗi nên không được hiểu thành tốc độ mới');
        for (const key of ['ttsEngine', 'ttsEdgeVoice', 'ttsServerUrl', 'ttsVoiceName']) {
            assert.equal(key in legacy, false, `${key} không còn dùng`);
        }
        assert.equal(normalizeConfig({ youtubeSubtitles: { ttsRate: 2 } }).youtubeSubtitles.ttsRate, 2);
        assert.equal(normalizeConfig({ youtubeSubtitles: { ttsRate: 9 } }).youtubeSubtitles.ttsRate, 2.5);
        assert.equal(normalizeConfig({ youtubeSubtitles: { ttsRate: 0.1 } }).youtubeSubtitles.ttsRate, 0.5);
    });

    runTest('normalizeConfig: khôi phục giá trị mặc định cho cấu hình rỗng', () => {
        const config = toMainContext(normalizeConfig({}));
        assert.equal(config.version, 1);
        assert.equal(config.unblockCopy.enabled, true);
        assert.equal(config.quickSearch.columns, 5);
    });

    runTest('normalizeConfig: giới hạn (clamp) các số cấu hình ngoài tầm', () => {
        const config = toMainContext(
            normalizeConfig({
                quickSearch: { columns: 1, selectionDelay: 5000 }
            })
        );
        assert.equal(config.quickSearch.columns, 3);
        assert.equal(config.quickSearch.selectionDelay, 1000);
    });

    runTest('videoFloating: chặn riêng background seek theo host và subdomain', () => {
        const config = normalizeConfig({
            videoFloating: {
                backgroundSeekExcludedHosts: ['https://www.tiktok.com/foryou']
            }
        });
        assert.equal(isVideoFloatingBackgroundSeekExcluded(config, 'm.tiktok.com'), true);
        assert.equal(isVideoFloatingBackgroundSeekExcluded(config, 'youtube.com'), false);

        const next = setVideoFloatingBackgroundSeekExcluded(config, 'https://example.com/watch', true);
        assert.equal(isVideoFloatingBackgroundSeekExcluded(next, 'www.example.com'), true);
    });

    runTest('videoFloating detector: lọc bỏ các thẻ video rỗng/đen (readyState 0, không có source)', () => {
        const { isDetectableVideo } = sandbox.globalThis.GestureExtension.videoFloating.media.detector;

        // Video đen / rỗng không có source và readyState = 0
        const dummyVideo = {
            isConnected: true,
            tagName: 'VIDEO',
            currentSrc: '',
            srcObject: null,
            getAttribute: (attr) => (attr === 'src' ? '' : null),
            querySelector: () => null,
            readyState: 0,
            videoWidth: 0,
            videoHeight: 0,
            duration: NaN,
            currentTime: 0,
            paused: true,
            getBoundingClientRect: () => ({ width: 300, height: 600, left: 0, right: 300, top: 0, bottom: 600 })
        };
        assert.equal(isDetectableVideo(dummyVideo), false);

        // Video thật có blob source hoặc readyState > 0
        const realVideo = {
            isConnected: true,
            tagName: 'VIDEO',
            currentSrc: 'blob:https://www.tiktok.com/12345',
            srcObject: null,
            getAttribute: (attr) => (attr === 'src' ? 'blob:https://www.tiktok.com/12345' : null),
            querySelector: () => null,
            readyState: 4,
            videoWidth: 576,
            videoHeight: 1024,
            duration: 15.5,
            currentTime: 2,
            paused: false,
            getBoundingClientRect: () => ({ width: 300, height: 600, left: 0, right: 300, top: 0, bottom: 600 })
        };
        assert.equal(isDetectableVideo(realVideo), true);
    });

    runTest('videoFloating detector: getDirectVideos khử trùng lặp và loại bỏ video rỗng', () => {
        const { getDirectVideos } = sandbox.globalThis.GestureExtension.videoFloating.media.detector;
        const utils = sandbox.globalThis.GestureExtension.videoFloating.core.utils;

        const dummyVideo = {
            isConnected: true,
            tagName: 'VIDEO',
            currentSrc: '',
            srcObject: null,
            getAttribute: (attr) => (attr === 'src' ? '' : null),
            querySelector: () => null,
            closest: () => null,
            readyState: 0,
            videoWidth: 0,
            videoHeight: 0,
            duration: NaN,
            currentTime: 0,
            paused: true,
            getBoundingClientRect: () => ({ width: 300, height: 600, left: 10, right: 310, top: 10, bottom: 610 })
        };

        const activeVideo = {
            isConnected: true,
            tagName: 'VIDEO',
            currentSrc: 'blob:https://www.tiktok.com/active-video',
            srcObject: null,
            getAttribute: (attr) => (attr === 'src' ? 'blob:https://www.tiktok.com/active-video' : null),
            querySelector: () => null,
            closest: () => null,
            readyState: 4,
            videoWidth: 576,
            videoHeight: 1024,
            duration: 20,
            currentTime: 5,
            paused: false,
            getBoundingClientRect: () => ({ width: 300, height: 600, left: 10, right: 310, top: 10, bottom: 610 })
        };

        const origQueryAllDeep = utils.queryAllDeep;
        try {
            utils.queryAllDeep = () => [dummyVideo, activeVideo];
            const detected = getDirectVideos();
            // Chỉ nhận diện 1 video thật, loại bỏ hoàn toàn dummy video
            assert.equal(detected.length, 1);
            assert.equal(detected[0], activeVideo);
        } finally {
            utils.queryAllDeep = origQueryAllDeep;
        }
    });

    runTest('videoFloating detector: nhận diện đầy đủ hàng chục video trên trang danh sách', () => {
        const { getDirectVideos } = sandbox.globalThis.GestureExtension.videoFloating.media.detector;
        const utils = sandbox.globalThis.GestureExtension.videoFloating.core.utils;

        // Giả lập 25 video trên trang danh sách
        const videos = Array.from({ length: 25 }, (_, i) => ({
            isConnected: true,
            tagName: 'VIDEO',
            currentSrc: `https://example.com/video-${i}.mp4`,
            srcObject: null,
            getAttribute: (attr) => (attr === 'src' ? `https://example.com/video-${i}.mp4` : null),
            querySelector: () => null,
            closest: () => null,
            readyState: 1,
            videoWidth: 320,
            videoHeight: 180,
            duration: 60,
            currentTime: 0,
            paused: true,
            getBoundingClientRect: () => ({
                width: 140,
                height: 80,
                left: (i % 5) * 150,
                right: (i % 5) * 150 + 140,
                top: Math.floor(i / 5) * 90,
                bottom: Math.floor(i / 5) * 90 + 80
            })
        }));

        const origQueryAllDeep = utils.queryAllDeep;
        try {
            utils.queryAllDeep = () => videos;
            const detected = getDirectVideos();
            // Bắt trọn vẹn 25 video
            assert.equal(detected.length, 25);
        } finally {
            utils.queryAllDeep = origQueryAllDeep;
        }
    });

    runTest('videoFloating: getVideos duy trì đúng thứ tự DOM khi floating video bất kỳ', () => {
        const ext = sandbox.globalThis.GestureExtension;
        const v1 = { id: 'v1', tagName: 'VIDEO', isConnected: true, closest: () => null };
        const v2 = { id: 'v2', tagName: 'VIDEO', isConnected: true, closest: () => null };
        const v3 = { id: 'v3', tagName: 'VIDEO', isConnected: true, closest: () => null };
        const v4 = { id: 'v4', tagName: 'VIDEO', isConnected: true, closest: () => null };
        const ph2 = { id: 'ph2', className: 'fvp-ph', isConnected: true };

        const ctx = {
            curVid: v2,
            ph: ph2,
            state: {},
            iframeVideoMap: new Map()
        };

        const utils = ext.videoFloating.core.utils;
        const origQueryAllDeep = utils.queryAllDeep;
        try {
            utils.queryAllDeep = () => [v1, ph2, v3, v4];
            const collection = ext.videoFloating.createVideoCollection(ctx, {
                $: () => null,
                getDirectVideos: () => [v1, v3, v4],
                getDirectVideoSequence: () => [v1, v3, v4],
                getTrackedIframeEntries: () => [],
                isFeatureEnabled: () => true,
                updateLeftPanelLayout: () => {}
            });

            const sequence = collection.getVideos();
            assert.deepEqual(toMainContext(sequence.map((v) => v.id)), ['v1', 'v2', 'v3', 'v4']);

            // Chuyển tiếp (+1) từ v2 phải ra v3 chứ không bật về v1
            const curIdx = sequence.indexOf(ctx.curVid);
            const nextIdx = (curIdx + 1) % sequence.length;
            assert.equal(sequence[nextIdx].id, 'v3');

            // Chuyển tiếp tiếp (+1) từ v3 phải ra v4
            const nextIdx2 = (nextIdx + 1) % sequence.length;
            assert.equal(sequence[nextIdx2].id, 'v4');
        } finally {
            utils.queryAllDeep = origQueryAllDeep;
        }
    });

    runTest('gestures: chặn riêng cử chỉ theo host và subdomain', () => {
        const config = normalizeConfig({
            gestures: {
                excludedHosts: ['https://www.tiktok.com/foryou']
            }
        });
        assert.equal(isGestureHostExcluded(config, 'm.tiktok.com'), true);
        assert.equal(isGestureHostExcluded(config, 'youtube.com'), false);

        const next = setGestureHostExcluded(config, 'https://example.com/watch', true);
        assert.equal(isGestureHostExcluded(next, 'www.example.com'), true);
    });

    runTest('gestures pager: buildHoppedHref suy diễn param query số', () => {
        const { buildHoppedHref } = desktopPager;

        // ?page=2 → next ?page=3 (step 1), nhảy 3 trang
        assert.equal(buildHoppedHref('https://x.com/t?page=2', 'https://x.com/t?page=3', 1, 3), 'https://x.com/t?page=5');
        // Lùi nhiều trang
        assert.equal(buildHoppedHref('https://x.com/t?page=10', 'https://x.com/t?page=9', -1, 2), 'https://x.com/t?page=8');
        // Không bị chặn trần khi nhảy xa về phía trước
        assert.equal(buildHoppedHref('https://x.com/t?page=1', 'https://x.com/t?page=2', 1, 99), 'https://x.com/t?page=100');
        // Param chưa có trên URL hiện tại: suy diễn ngược vị trí từ link next
        assert.equal(buildHoppedHref('https://x.com/t', 'https://x.com/t?page=4', 1, 2), 'https://x.com/t?page=5');
        // Giữ nguyên param không liên quan
        assert.equal(
            buildHoppedHref('https://x.com/t?sort=asc&page=2', 'https://x.com/t?sort=asc&page=3', 1, 2),
            'https://x.com/t?sort=asc&page=4'
        );
    });

    runTest('gestures pager: buildHoppedHref suy diễn segment path kết thúc bằng số', () => {
        const { buildHoppedHref } = desktopPager;

        assert.equal(buildHoppedHref('https://x.com/thread/10', 'https://x.com/thread/11', 1, 3), 'https://x.com/thread/13');
        assert.equal(
            buildHoppedHref('https://x.com/thread/20/page/5', 'https://x.com/thread/20/page/4', -1, 2),
            'https://x.com/thread/20/page/3'
        );
        // Path không có số → trả về null để caller fallback sang href gốc
        assert.equal(buildHoppedHref('https://x.com/thread/abc', 'https://x.com/thread/def', 1, 2), null);
    });

    runTest('gestures mobile scroll: getEdgeStrength theo cạnh và khoảng cách', () => {
        const { getEdgeStrength, clampScrollTop } = mobileScroll;
        sandbox.innerWidth = 400;

        // side='left': mạnh nhất ở mép trái, tuyến tính giảm dần
        assert.equal(getEdgeStrength(0, 40, 'left'), 1);
        assert.ok(Math.abs(getEdgeStrength(20, 40, 'left') - 0.5) < 1e-9);
        assert.equal(getEdgeStrength(40, 40, 'left'), 0);
        // side='right': mạnh nhất ở mép phải
        assert.equal(getEdgeStrength(400, 40, 'right'), 1);
        assert.equal(getEdgeStrength(0, 40, 'right'), 0);
        // side='both' (mặc định): hai mép đều mạnh, giữa màn hình = 0
        assert.equal(getEdgeStrength(0, 40, 'both'), 1);
        assert.equal(getEdgeStrength(200, 40, 'both'), 0);
        assert.ok(Math.abs(getEdgeStrength(380, 40, 'both') - 0.5) < 1e-9);

        const element = { scrollHeight: 1000, clientHeight: 100 };
        assert.equal(clampScrollTop(-50, element), 0);
        assert.equal(clampScrollTop(2000, element), 900);
        assert.equal(clampScrollTop(500, element), 500);
    });

    runTest('normalizeConfig: tối ưu hóa cờ _isNormalized hoạt động đúng', () => {
        const raw = { _isNormalized: true, customKey: 'hello' };
        const config = normalizeConfig(raw);
        assert.equal(config, raw);
    });

    runTest('getGestureSettings: chịu được config cũ chưa có closeTab', () => {
        const settings = getGestureSettings({
            _isNormalized: true,
            gestures: {
                desktop: {
                    enabled: true,
                    lpress: { enabled: true, mode: 'bg', ms: 500 },
                    rclick: { enabled: true, mode: 'fg' },
                    pager: { enabled: true, hops: 3 }
                },
                mobile: {
                    enabled: true,
                    lpress: { enabled: true, mode: 'bg', ms: 500 },
                    edge: { enabled: false, width: 40, speed: 3, side: 'both' }
                }
            }
        });
        assert.equal(settings.closeTab.enabled, false);
        assert.equal(settings.closeTab.ms, 150);
    });

    // ============================================================================
    // 3. splitTranslateText() Tests
    // ============================================================================
    runTest('splitTranslateText: trả về mảng rỗng nếu chuỗi rỗng', () => {
        assert.deepEqual(toMainContext(splitTranslateText('')), []);
        assert.deepEqual(toMainContext(splitTranslateText(null)), []);
    });

    runTest('splitTranslateText: giữ nguyên chuỗi ngắn dưới giới hạn', () => {
        const text = 'Học đi đôi với hành.';
        assert.deepEqual(toMainContext(splitTranslateText(text, 50)), [text]);
    });

    runTest('splitTranslateText: tách phân đoạn thông minh qua dòng trống', () => {
        const p1 = 'Đoạn văn thứ nhất.';
        const p2 = 'Đoạn văn thứ hai.';
        const text = `${p1}\n\n${p2}`;
        const chunks = toMainContext(splitTranslateText(text, 20));
        assert.deepEqual(chunks, [p1, p2]);
    });

    runTest('splitTranslateText: phân tách cứng nếu từ quá dài', () => {
        const longWord = 'MộtTừSiêuSiêuDàiVượtQuáCảGiớiHạnKýTựChoPhép';
        const chunks = toMainContext(splitTranslateText(longWord, 10));
        assert.equal(chunks.length, 5);
        assert.equal(chunks.join(''), longWord);
    });

    runTest('splitTranslateTextByBytes: chia theo UTF-8 byte đúng giới hạn MyMemory', () => {
        const utils = sandbox.globalThis.GestureExtension.background.translateUtils;
        const viText = Array.from({ length: 150 }, (_, index) => `từ${index}được`).join(' ');
        const chunks = toMainContext(utils.splitTranslateTextByBytes(viText, utils.MYMEMORY_CHUNK_LIMIT_BYTES));

        assert.ok(chunks.length > 1, 'text dài phải được chia nhiều chunk');
        chunks.forEach((chunk) => {
            assert.ok(new TextEncoder().encode(chunk).length <= utils.MYMEMORY_CHUNK_LIMIT_BYTES, 'mọi chunk phải ≤ giới hạn byte');
        });
        // Nội dung không mất: nối lại (chuẩn hoá khoảng trắng) bằng text gốc
        assert.equal(chunks.join(' ').replace(/\s+/g, ' ').trim(), viText);
    });

    // ============================================================================
    // 4. YouTube subtitles captionSource Tests
    // ============================================================================
    runTest('captionSource: không tự chọn track phụ đề khi YouTube chưa bật CC', () => {
        const disabledTrack = {
            kind: 'captions',
            mode: 'disabled',
            language: 'en',
            activeCues: [{ text: 'Hello world' }],
            cues: []
        };
        const video = { currentTime: 1, textTracks: [disabledTrack] };

        assert.equal(captionSource.getActiveCaptionTrack(video), null);
        assert.equal(captionSource.extractCaptionText(video, null), '');
        assert.equal(disabledTrack.mode, 'disabled');
    });

    runTest('captionSource: đọc cue từ track đang showing mà KHÔNG đổi mode của track', () => {
        const showingTrack = {
            kind: 'subtitles',
            mode: 'showing',
            language: 'en',
            activeCues: [{ text: 'Hello   world' }],
            cues: []
        };
        const video = { currentTime: 1, textTracks: [showingTrack] };

        // Luồng cue phải giữ nguyên nhịp YouTube: chỉ ĐỌC track, không đụng mode
        const activeTrack = captionSource.getActiveCaptionTrack(video);
        assert.equal(activeTrack, showingTrack);
        assert.equal(showingTrack.mode, 'showing');
        assert.equal(captionSource.extractCaptionText(video, showingTrack), 'Hello world');
    });

    runTest('captionSource: gom cụm từ dịch phụ đề dài hơn và xử lý dấu câu', () => {
        const state = { consumedWordCount: 0 };
        // Single word or short fragments (< 5 words) without punctuation should return empty
        assert.equal(captionSource.getDisplayCaptionText('Hello', '', state), '');
        assert.equal(captionSource.getDisplayCaptionText('Today we are going', 'Today we are', state), '');

        // Short sentence WITH punctuation should return immediately
        assert.equal(captionSource.getDisplayCaptionText('Yes.', '', state), 'Yes.');

        // Reaching full word threshold should return full chunk
        state.consumedWordCount = 0;
        const fullSource = 'Today we are going to explore how to build modern Chrome extensions step by step';
        const t2 = captionSource.getDisplayCaptionText(fullSource, 'Today we are going', state);
        assert.equal(t2, fullSource);
        assert.equal(state.consumedWordCount, 15);
    });

    runTest('captionSource: auto caption viết lại hoa/dấu câu không làm dịch lại câu đã đọc', () => {
        const state = { consumedWordCount: 0 };
        const first = 'so i was thinking about the way that people learn';
        assert.equal(captionSource.getDisplayCaptionText(first, '', state), first);
        assert.equal(state.consumedWordCount, 10);

        // YouTube bổ sung hoa/thường + dấu câu vào phần đã đọc rồi nối tiếp từ
        // mới: phải nhận diện là rolling và CHỈ trả về phần từ mới (không lặp).
        const revised = 'So, I was thinking about the way that people learn new languages every single day without even noticing it';
        const chunk = captionSource.getDisplayCaptionText(revised, first, state);
        assert.equal(chunk, 'new languages every single day without even noticing it');
        assert.equal(state.consumedWordCount, 19);

        // Cue/mệnh đề hoàn toàn mới (khác nhau ở giữa câu) → reset, đọc lại từ đầu.
        const fresh = 'Today we are going to explore how memory actually works';
        assert.equal(captionSource.getDisplayCaptionText(fresh, revised, state), fresh);
        assert.equal(state.consumedWordCount, 10);
    });

    await runTest('youtubeSubtitles translator: đổi ngôn ngữ đích không trả bản dịch cache của ngôn ngữ cũ', async () => {
        const translatorSource = fs.readFileSync(path.resolve(__dirname, '..', 'content/youtube-subtitles/translator.js'), 'utf8');
        const translateCoreSource = fs.readFileSync(path.resolve(__dirname, '..', 'shared/translate-core.js'), 'utf8');
        const requests = [];
        const ctx = { console: { log() {}, warn() {}, error() {} }, setTimeout, clearTimeout };
        ctx.globalThis = ctx;
        ctx.GestureExtension = {
            shared: {
                messaging: {
                    sendRuntimeMessage: async (type, payload) => {
                        requests.push(payload.targetLanguage);
                        return { translatedText: `${payload.targetLanguage}:${payload.text}` };
                    }
                }
            }
        };
        vm.runInNewContext(translateCoreSource, ctx);
        vm.runInNewContext(translatorSource, ctx);
        const translator = ctx.GestureExtension.youtubeSubtitles.translator;
        assert.equal((await translator.translateCaption('Hello', { targetLang: 'vi' })).text, 'vi:Hello');
        assert.equal((await translator.translateCaption('Hello', { targetLang: 'vi' })).text, 'vi:Hello');
        assert.equal(requests.length, 1);
        assert.equal((await translator.translateCaption('Hello', { targetLang: 'ja' })).text, 'ja:Hello');
        assert.equal(translator.hasCached('Hello'), true);
        translator.setTargetLanguage('vi');
        assert.equal(translator.hasCached('Hello'), false);
    });

    await runTest('youtubeSubtitles translator: isOffline theo provider của bản dịch gần nhất, đổi ngôn ngữ đích thì reset', async () => {
        const translatorSource = fs.readFileSync(path.resolve(__dirname, '..', 'content/youtube-subtitles/translator.js'), 'utf8');
        const translateCoreSource = fs.readFileSync(path.resolve(__dirname, '..', 'shared/translate-core.js'), 'utf8');
        const ctx = { console: { log() {}, warn() {}, error() {} }, setTimeout, clearTimeout };
        ctx.globalThis = ctx;
        let provider = 'bergamot-offline';
        ctx.GestureExtension = {
            shared: {
                messaging: { sendRuntimeMessage: async (type, payload) => ({ translatedText: `dịch:${payload.text}`, provider }) }
            }
        };
        vm.runInNewContext(translateCoreSource, ctx);
        vm.runInNewContext(translatorSource, ctx);
        const translator = ctx.GestureExtension.youtubeSubtitles.translator;
        assert.equal(translator.isOffline(), false);
        await translator.translateCaption('Hello', { targetLang: 'vi' });
        assert.equal(translator.isOffline(), true);
        provider = 'google';
        await translator.translateCaption('World', { targetLang: 'vi' });
        assert.equal(translator.isOffline(), false);
        provider = 'bergamot-offline';
        await translator.translateCaption('Again', { targetLang: 'vi' });
        translator.setTargetLanguage('ja');
        assert.equal(translator.isOffline(), false);
    });

    await runTest('youtubeSubtitles translator: mặc định nguồn là tiếng Anh, trừ chữ không phải Latin hoặc đích là tiếng Anh', async () => {
        const translatorSource = fs.readFileSync(path.resolve(__dirname, '..', 'content/youtube-subtitles/translator.js'), 'utf8');
        const translateCoreSource = fs.readFileSync(path.resolve(__dirname, '..', 'shared/translate-core.js'), 'utf8');
        const sources = [];
        const ctx = { console: { log() {}, warn() {}, error() {} }, setTimeout, clearTimeout };
        ctx.globalThis = ctx;
        ctx.GestureExtension = {
            shared: {
                messaging: {
                    sendRuntimeMessage: async (type, payload) => {
                        sources.push(payload.sourceLanguage);
                        return { translatedText: `dịch:${payload.text}` };
                    }
                }
            }
        };
        vm.runInNewContext(translateCoreSource, ctx);
        vm.runInNewContext(translatorSource, ctx);
        const translator = ctx.GestureExtension.youtubeSubtitles.translator;
        await translator.translateCaption('Hello there', { targetLang: 'vi' });
        await translator.translateCaption('Hello again', { targetLang: '' });
        await translator.translateCaption('これは日本語です', { targetLang: 'vi' });
        await translator.translateCaption('Привет, как дела', { targetLang: 'vi' });
        translator.setTargetLanguage('en');
        await translator.translateCaption('Hello there', { targetLang: 'en' });
        assert.deepEqual(sources, ['en', 'en', undefined, undefined, undefined]);
    });

    await runTest(
        'youtubeSubtitles translator: phụ đề đã bằng ngôn ngữ đích (video lồng tiếng Việt) thì không dịch, chỉ một dòng',
        async () => {
            const translatorSource = fs.readFileSync(path.resolve(__dirname, '..', 'content/youtube-subtitles/translator.js'), 'utf8');
            const translateCoreSource = fs.readFileSync(path.resolve(__dirname, '..', 'shared/translate-core.js'), 'utf8');
            const requests = [];
            const ctx = { console: { log() {}, warn() {}, error() {} }, setTimeout, clearTimeout };
            ctx.globalThis = ctx;
            ctx.GestureExtension = {
                shared: {
                    messaging: {
                        sendRuntimeMessage: async (type, payload) => {
                            requests.push({ text: payload.text, source: payload.sourceLanguage });
                            return { translatedText: `dịch:${payload.text}` };
                        }
                    }
                }
            };
            vm.runInNewContext(translateCoreSource, ctx);
            vm.runInNewContext(translatorSource, ctx);
            const translator = ctx.GestureExtension.youtubeSubtitles.translator;
            const vietnamese = 'Cùng thiết kế, cùng cổng kết nối, cùng bàn phím, cùng thời lượng pin';

            // Chưa biết track: chữ Việt vẫn nhận ra, không gửi đi dịch (trước đây bị coi là tiếng Anh → ra chữ rác).
            const same = await translator.translateCaption(vietnamese, { targetLang: 'vi' });
            assert.equal(same.text, vietnamese);
            assert.equal(requests.length, 0);
            assert.equal(translator.getCached(vietnamese), vietnamese, 'nhớ là giống gốc để khung ẩn dòng dịch và prefetch bỏ qua');

            // Track lồng tiếng Việt: câu Latin không dấu (tên riêng, số…) cũng không dịch.
            let hint = 'vi';
            translator.setSourceLanguageProvider(() => hint);
            assert.equal((await translator.translateCaption('MacBook Pro', { targetLang: 'vi' })).text, 'MacBook Pro');
            assert.equal(requests.length, 0);

            // Track tiếng Tây Ban Nha: gửi đúng nguồn 'es', không giả định tiếng Anh.
            hint = 'es-419';
            await translator.translateCaption('Hola a todos los amigos', { targetLang: 'vi' });
            // Track tiếng Anh: nguồn 'en'.
            hint = 'en';
            await translator.translateCaption('Hello to all my friends', { targetLang: 'vi' });
            assert.deepEqual(requests, [
                { text: 'Hola a todos los amigos', source: 'es' },
                { text: 'Hello to all my friends', source: 'en' }
            ]);

            // Đích tiếng Anh, track tiếng Anh: không dịch.
            translator.setTargetLanguage('en');
            assert.equal((await translator.translateCaption('Nothing to do here', { targetLang: 'en' })).text, 'Nothing to do here');
            assert.equal(requests.length, 2);
        }
    );

    await runTest('youtubeSubtitles timedtext: getTrackLanguage lấy ngôn ngữ chữ của track (tlang nếu là track dịch tự động)', () => {
        const ns = sandbox.globalThis.GestureExtension.youtubeSubtitles;
        ns.timedtextSource.clearCache();
        ns.timedtextSource.setCuesForVideo('vid-lang-1', [{ startTime: 1, endTime: 2, text: 'xin chào' }], { trackKey: 'vi|asr|' });
        ns.timedtextSource.setCuesForVideo('vid-lang-2', [{ startTime: 1, endTime: 2, text: 'hello' }], { trackKey: 'en||vi' });
        assert.equal(ns.timedtextSource.getTrackLanguage('vid-lang-1'), 'vi');
        assert.equal(ns.timedtextSource.getTrackLanguage('vid-lang-2'), 'vi', 'track dịch tự động hiển thị bằng tlang');
        assert.equal(ns.timedtextSource.getTrackLanguage('unknown'), '');
    });

    await runTest('offscreen engine: đang xử lý thì không hẹn đóng; rảnh đủ 5 phút thì báo service worker đóng document', async () => {
        const source = fs.readFileSync(path.resolve(__dirname, '..', 'offscreen/engine.js'), 'utf8');
        const timers = [];
        const sent = [];
        let listener = null;
        const ctx = {
            console: { log() {}, warn() {}, error() {} },
            setTimeout: (fn, delay) => {
                const timer = { fn, delay, cleared: false };
                timers.push(timer);
                return timer;
            },
            clearTimeout: (timer) => {
                if (timer) timer.cleared = true;
            },
            chrome: {
                runtime: {
                    id: 'self-id',
                    onMessage: {
                        addListener: (fn) => {
                            listener = fn;
                        }
                    },
                    sendMessage: (message) => {
                        sent.push(message);
                        return Promise.resolve();
                    }
                }
            },
            GestureExtension: {
                shared: { offlineStore: { MODEL_CONFIG: {}, idbGet: async () => null, prepareAligned: () => null } }
            }
        };
        ctx.globalThis = ctx;
        vm.runInNewContext(source, ctx);
        const activeIdle = () => timers.filter((t) => !t.cleared && t.delay === 5 * 60 * 1000);
        // Content script không điều khiển được engine (không nhận, không trả lời).
        assert.equal(
            listener({ type: 'offline-engine/translate', pair: 'en-vi' }, { tab: { id: 1 } }, () => {}),
            undefined
        );
        // Lệnh hợp lệ từ SW: đang xử lý → không đếm ngược đóng.
        const replies = [];
        const trustedMessage = { type: 'offline-engine/translate', pair: 'en-vi', payload: { text: 'x' } };
        assert.equal(
            listener(trustedMessage, { id: 'self-id' }, (r) => replies.push(r)),
            true
        );
        assert.equal(activeIdle().length, 0);
        await new Promise((resolve) => setTimeout(resolve, 10));
        assert.equal(replies.length, 1);
        assert.equal(replies[0].ok, false);
        // Xong việc → hẹn đóng sau 5 phút; hết hạn thì báo service worker.
        const idleTimer = activeIdle().pop();
        assert.ok(idleTimer, 'phải hẹn đóng khi rảnh');
        idleTimer.fn();
        assert.equal(sent.length, 1);
        assert.equal(sent[0].type, 'gesture-ext/offscreen-idle');
    });

    runTest('offline translation: engine.wasm và glue được pin sha256; removeModel dọn khoá ORT cũ và đóng offscreen; vendor đã bỏ', () => {
        const source = fs.readFileSync(path.resolve(__dirname, '..', 'background/offline-translation.js'), 'utf8');
        assert.match(source, /key: 'engine\.wasm'[\s\S]*?sha256: '492c78592c29362ba27c22e5bf1a6a1e70af46341af4089dcffdf99cee1527dc'/);
        assert.match(source, /key: 'engine\.glue'[\s\S]*?sha256: 'c119d3af0995aae1747c904f8db8e49447144330e4c7bf0ace410a6a0e22edf0'/);
        assert.doesNotMatch(source, /ort-wasm\.wasm/);
        const removeBody = source.slice(source.indexOf('async function removeModel'), source.indexOf('async function tryTranslate'));
        assert.match(removeBody, /LEGACY_KEYS/);
        assert.match(removeBody, /closeOffscreenDocument/);
        assert.equal(fs.existsSync(path.resolve(__dirname, '..', 'offscreen', 'vendor')), false);
    });

    runTest('inline-translate không đọc event.key.toLowerCase trực tiếp', () => {
        const handlerSource = fs.readFileSync(path.resolve(__dirname, '..', 'content', 'inline-translate', 'event-handler.js'), 'utf8');
        assert.doesNotMatch(handlerSource, /event\.key\.toLowerCase\(/);
    });

    await runTest('messageHandlers fetch-image: chặn scheme lạ, chỉ gửi cookie khi ảnh cùng origin với frame gửi yêu cầu', async () => {
        const source = fs.readFileSync(path.resolve(__dirname, '..', 'background/message-handlers.js'), 'utf8');
        const credentialsUsed = [];
        const ctx = {
            URL,
            btoa: globalThis.btoa,
            console: { log() {}, warn() {}, error() {} },
            fetch: async (url, options) => {
                credentialsUsed.push(options.credentials);
                return {
                    ok: true,
                    status: 200,
                    headers: { get: () => null },
                    blob: async () => ({ type: 'image/png', size: 4, arrayBuffer: async () => new ArrayBuffer(4) })
                };
            }
        };
        ctx.globalThis = ctx;
        ctx.GestureExtension = { background: {} };
        vm.runInNewContext(source, ctx);
        const handlers = ctx.GestureExtension.background.messageHandlers;
        const fromPage = { tab: { id: 1, url: 'https://www.example.com/page' }, url: 'https://www.example.com/page' };
        assert.equal((await handlers.handleFetchImageDataUrl({ url: 'file:///etc/passwd' }, fromPage)).ok, false);
        assert.equal((await handlers.handleFetchImageDataUrl({ url: 'chrome-extension://abc/x.png' }, fromPage)).ok, false);
        // Cùng origin với frame → gửi cookie. Khác subdomain, khác site (kể cả github.io) → không.
        assert.equal((await handlers.handleFetchImageDataUrl({ url: 'https://www.example.com/a.png' }, fromPage)).ok, true);
        assert.equal((await handlers.handleFetchImageDataUrl({ url: 'https://img.example.com/a.png' }, fromPage)).ok, true);
        const otherSite = { tab: { id: 2 }, url: 'https://b.github.io/' };
        assert.equal((await handlers.handleFetchImageDataUrl({ url: 'https://a.github.io/x.png' }, otherSite)).ok, true);
        // iframe quảng cáo (origin khác) nằm trên trang www.example.com không mượn cookie của trang.
        const adFrame = { tab: { id: 1, url: 'https://www.example.com/page' }, frameId: 3, url: 'https://ads.test/frame' };
        assert.equal((await handlers.handleFetchImageDataUrl({ url: 'https://www.example.com/private.png' }, adFrame)).ok, true);
        assert.deepEqual(credentialsUsed, ['include', 'omit', 'omit', 'omit']);
    });

    runTest('youtubeSubtitles: phím tắt ⌥T/Alt+T (không chiếm phím t của YouTube)', () => {
        const pageEventsSource = fs.readFileSync(path.resolve(__dirname, '..', 'content/youtube-subtitles/page-events.js'), 'utf8');
        assert.match(pageEventsSource, /event\.code === 'KeyT'/);
        assert.match(pageEventsSource, /event\.altKey &&/);
        assert.doesNotMatch(pageEventsSource, /event\.key\.toLowerCase\(\)/);
    });

    runTest('youtubeSubtitles: hỗ trợ caption fallback khi mobile YouTube không expose nút CC desktop', () => {
        const managerSource = fs.readFileSync(path.resolve(__dirname, '..', 'content/youtube-subtitles/caption-manager.js'), 'utf8');
        const captionSourceSource = fs.readFileSync(path.resolve(__dirname, '..', 'content/youtube-subtitles/caption-source.js'), 'utf8');

        // Manager chỉ đọc track showing, KHÔNG đụng vào mode của track (giữ
        // nhịp bơm ASR của YouTube) và vẫn có fallback DOM khi thiếu TextTrack.
        assert.match(managerSource, /getActiveCaptionTrack\(video\)/);
        assert.match(managerSource, /hasDomCaptionText\(\)/);
        assert.doesNotMatch(managerSource, /\.mode\s*=\s*'hidden'/);
        assert.match(captionSourceSource, /extractCaptionTextFromDom/);
        assert.match(captionSourceSource, /\.caption-visual-line,\s*\.ytp-caption-segment/);
    });

    await runTest('youtubeSubtitles videoSync: seeked/loadedmetadata phải reset state trước khi render lại', async () => {
        const { createVideoSync } = sandbox.globalThis.GestureExtension.youtubeSubtitles;
        const events = [];
        const listeners = {};
        const fakeVideo = {
            addEventListener(type, handler) {
                listeners[type] = handler;
            },
            removeEventListener() {}
        };

        const sync = createVideoSync({
            state: { enabled: true, video: null, videoSyncHandler: null, detachTrackListener: null },
            releaseCaptionTrack() {},
            renderCurrentCaption: async () => {
                events.push('render');
            },
            onSeekReset() {
                events.push('reset');
            }
        });
        sync.bindVideoSync(fakeVideo);

        assert.equal(typeof listeners.timeupdate, 'function');
        assert.equal(typeof listeners.seeked, 'function');

        // Phát thường: chỉ render
        await listeners.timeupdate({ type: 'timeupdate' });
        // Tua xong: reset TRƯỚC render để dedupe không nuốt caption mới
        await listeners.seeked({ type: 'seeked' });
        // Metadata mới (đổi video/quality): cũng là mốc reset
        await listeners.loadedmetadata({ type: 'loadedmetadata' });

        assert.deepEqual(events, ['render', 'reset', 'render', 'reset', 'render']);
    });

    runTest('youtubeSubtitles timedtext: parse json3 và truy xuất cues theo window', () => {
        timedtextSource.clearCache();
        const cues = timedtextSource.parseTimedTextEvents({
            events: [
                { tStartMs: 1000, dDurationMs: 1500, segs: [{ utf8: 'Hello' }, { utf8: ' ' }, { utf8: 'world' }] },
                { tStartMs: 4000, dDurationMs: 1000, segs: [{ utf8: '\n' }] },
                { tStartMs: 6000, dDurationMs: 2000, segs: [{ utf8: 'Second' }, { utf8: ' cue' }] }
            ]
        });
        assert.deepEqual(toMainContext(cues), [
            { startTime: 1, endTime: 2.5, text: 'Hello world' },
            { startTime: 6, endTime: 8, text: 'Second cue' }
        ]);

        timedtextSource.setCuesForVideo('abc123', cues);
        assert.deepEqual(toMainContext(timedtextSource.getCuesForWindow(0, 3, { videoId: 'abc123' })), [
            { startTime: 1, endTime: 2.5, text: 'Hello world' }
        ]);
    });

    await runTest('youtubeSubtitles prefetch: ưu tiên timedtext full transcript trước streaming track.cues', async () => {
        const ns = sandbox.globalThis.GestureExtension.youtubeSubtitles;
        ns.timedtextSource.clearCache();
        ns.timedtextSource.setCuesForVideo('vid-tt', [
            { startTime: 70, endTime: 74, text: 'timedtext cue one alpha beta' },
            { startTime: 90, endTime: 94, text: 'timedtext cue two gamma delta' }
        ]);
        const created = [];
        const translator = {
            hasCached: () => false,
            async translateCaption(key) {
                created.push(key);
                return { text: 'ok', error: '' };
            }
        };
        const track = {
            kind: 'captions',
            mode: 'showing',
            cues: [{ startTime: 70, text: 'streaming fallback should not be used' }]
        };
        const state = { enabled: true, video: { currentTime: 50, dataset: { videoId: 'vid-tt' }, textTracks: [track] } };
        const prefetcher = ns.createPrefetcher({ state, settings: () => ({}), translator });
        prefetcher.pump({ force: true });
        for (let i = 0; i < 12; i += 1) await Promise.resolve();
        assert.deepEqual(toMainContext(created), ['timedtext cue one alpha beta', 'timedtext cue two gamma delta']);
    });

    runTest(
        'youtubeSubtitles prefetch: model offline thì dịch cả transcript (phía trước trước, phần đã qua sau); online giữ cửa sổ 90s',
        async () => {
            const ns = sandbox.globalThis.GestureExtension.youtubeSubtitles;
            ns.timedtextSource.clearCache();
            ns.timedtextSource.setCuesForVideo('vid-all', [
                { startTime: 5, endTime: 8, text: 'early cue before playhead' },
                { startTime: 120, endTime: 124, text: 'cue after playhead' },
                { startTime: 4000, endTime: 4004, text: 'cue far away near the end' }
            ]);
            const run = async (offline) => {
                const created = [];
                const translator = {
                    hasCached: () => false,
                    isOffline: () => offline,
                    async translateCaption(key) {
                        created.push(key);
                        return { text: 'ok', error: '' };
                    }
                };
                const state = { enabled: true, video: { currentTime: 100, dataset: { videoId: 'vid-all' }, textTracks: [] } };
                ns.createPrefetcher({ state, settings: () => ({}), translator }).pump({ force: true });
                for (let i = 0; i < 20; i += 1) await Promise.resolve();
                return toMainContext(created);
            };
            assert.deepEqual(await run(true), ['cue after playhead', 'cue far away near the end', 'early cue before playhead']);
            assert.deepEqual(await run(false), ['cue after playhead']);
        }
    );

    await runTest('youtubeSubtitles prefetch: khoá prefetch khớp đúng chunk hiển thị thật (rolling ASR), tôn trọng cache', async () => {
        const ns = sandbox.globalThis.GestureExtension.youtubeSubtitles;
        const created = [];
        const cachedKeys = new Set();
        const translator = {
            hasCached: (key) => cachedKeys.has(String(key)),
            async translateCaption(key) {
                created.push(key);
                cachedKeys.add(key);
                return { text: 'DỊCH:' + key, error: '' };
            }
        };
        const flushMicrotasks = async () => {
            for (let i = 0; i < 12; i += 1) {
                await Promise.resolve();
            }
        };

        // Auto caption rolling: text nối dài dần qua từng cue (đúng kiểu ASR).
        const words = Array.from({ length: 24 }, (_, index) => `w${index + 1}`);
        const cues = [];
        for (let n = 5; n <= words.length; n += 1) {
            cues.push({ startTime: 60 + n, text: words.slice(0, n).join(' ') });
        }
        cues.push({ startTime: 1000, text: 'quá xa ngoài lookahead nên bỏ' });
        cues.push({ startTime: 70, text: '' });

        // Kỳ vọng = chunk mà ĐƯỜNG RENDER thật sẽ yêu cầu: chạy
        // getDisplayCaptionText trên đúng chuỗi cue sắp phát theo thứ tự.
        const ordered = cues
            .filter((cue) => cue.text && cue.startTime >= 54 && cue.startTime <= 140)
            .sort((a, b) => a.startTime - b.startTime);
        const expected = [];
        const renderState = { consumedWordCount: 0 };
        let prevSource = '';
        for (const cue of ordered) {
            const chunk = ns.captionSource.getDisplayCaptionText(cue.text, prevSource, renderState);
            prevSource = cue.text;
            if (chunk && !expected.includes(chunk)) expected.push(chunk);
        }

        const track = { kind: 'captions', mode: 'showing', cues };
        const state = { enabled: true, video: { currentTime: 50, textTracks: [track] }, captionTrack: track };
        const prefetcher = ns.createPrefetcher({
            state,
            settings: () => ({ targetLang: 'vi' }),
            translator
        });

        prefetcher.pump({ force: true });
        await flushMicrotasks();

        // Điều kiện sống còn: key prefetch PHẢI khớp chunk hiển thị, nếu không
        // cache dịch/audio trượt lúc render → phụ đề vẫn trễ (lỗi cũ: cửa sổ 18 từ).
        assert.ok(expected.length >= 3, 'kịch bản phải sinh nhiều chunk');
        assert.deepEqual(created, expected);

        // Key đã cache: pump lần nữa không request thêm.
        const before = created.length;
        prefetcher.pump({ force: true });
        await flushMicrotasks();
        assert.equal(created.length, before);
    });

    await runTest('youtubeSubtitles prefetch: hoãn khởi request mới khi bản dịch live đang chờ', async () => {
        const ns = sandbox.globalThis.GestureExtension.youtubeSubtitles;
        const created = [];
        const translator = {
            hasCached: () => false,
            async translateCaption(key) {
                created.push(key);
                return { text: 'ok', error: '' };
            }
        };
        const track = {
            kind: 'captions',
            mode: 'showing',
            cues: [
                { startTime: 70, text: 'future cue one alpha beta' },
                { startTime: 90, text: 'future cue two gamma delta' }
            ]
        };
        let defer = true;
        const state = { enabled: true, video: { currentTime: 50, textTracks: [track] }, captionTrack: track };
        const prefetcher = ns.createPrefetcher({
            state,
            settings: () => ({ targetLang: 'vi' }),
            translator,
            shouldDefer: () => defer
        });
        const flushMicrotasks = async () => {
            for (let i = 0; i < 12; i += 1) {
                await Promise.resolve();
            }
        };

        // Đang defer: chỉ xếp hàng, không gọi translator
        prefetcher.pump({ force: true });
        await flushMicrotasks();
        assert.equal(created.length, 0);

        // Nhả defer: hàng đợi được bơm lại và chạy
        defer = false;
        prefetcher.pump({ force: true });
        await flushMicrotasks();
        assert.equal(created.length, 2);
    });

    runTest('videoScreenshot trigger: dùng cùng drag affordance với nút dịch phụ đề', () => {
        const constantsSource = fs.readFileSync(path.resolve(__dirname, '..', 'content/video-screenshot/constants.js'), 'utf8');
        const triggerSource = fs.readFileSync(path.resolve(__dirname, '..', 'content/video-screenshot/trigger.js'), 'utf8');

        assert.match(constantsSource, /triggerSize:\s*46/);
        assert.match(triggerSource, /triggerRef\.element\.style\.touchAction\s*=\s*'none'/);
        assert.match(triggerSource, /threshold:\s*4/);
        assert.match(
            triggerSource,
            /onMove:\s*\(\{\s*event,\s*deltaX,\s*deltaY,\s*origin\s*\}\)\s*=>\s*\{\s*floating\.stopFloatingEvent\(event\);/
        );
        assert.match(
            triggerSource,
            /triggerRef\.element\.addEventListener\(\s*'pointerdown',\s*\(event\)\s*=>\s*\{\s*floating\.stopFloatingEvent\(event\);/
        );
    });

    // ============================================================================
    // 5. Storage API Module Tests
    // ============================================================================
    await runTest('storage: getConfig trả về default config chuẩn hóa', async () => {
        const config = await storage.getConfig();
        assert.equal(config.version, 1);
        assert.equal(config.unblockCopy.enabled, true);
    });

    await runTest('storage: saveConfig ghi cấu hình vào storage', async () => {
        const updated = await storage.saveConfig({ version: 1, unblockCopy: { enabled: false }, quickSearch: { columns: 6 } });
        assert.equal(updated.unblockCopy.enabled, false);
        assert.equal(updated.quickSearch.columns, 6);
        const read = await storage.getConfig();
        assert.equal(read.quickSearch.columns, 6);
    });

    // ============================================================================
    // 6. Background Message Handlers Tests
    // ============================================================================
    await runTest('messageHandlers: handleOpenTab yêu cầu URL hợp lệ', async () => {
        const res = await messageHandlers.handleOpenTab({}, { tab: { id: 1 } });
        assert.equal(res.ok, false);
        assert.equal(res.error, 'Missing url');
    });

    await runTest('messageHandlers: handleOpenTab tạo tab thành công', async () => {
        const res = await messageHandlers.handleOpenTab({ url: 'https://google.com', mode: 'fg' }, { tab: { id: 1, index: 0 } });
        assert.equal(res.ok, true);
        assert.equal(res.tabId, 101);
    });

    await runTest('messageHandlers: handleCloseCurrentTab đóng tab người gửi', async () => {
        const res = await messageHandlers.handleCloseCurrentTab({ tab: { id: 5 } });
        assert.equal(res.ok, true);
    });

    await runTest('messageHandlers: handleCloseCurrentTab báo lỗi nếu không có tab id', async () => {
        const res = await messageHandlers.handleCloseCurrentTab({});
        assert.equal(res.ok, false);
        assert.equal(res.error, 'No sender tab');
    });

    await runTest('messageHandlers: handleCaptureVisibleTab chụp ảnh window thành công', async () => {
        const res = await messageHandlers.handleCaptureVisibleTab({ tab: { windowId: 10 } });
        assert.equal(res.ok, true);
        assert.ok(res.url.startsWith('data:image/png'));
    });

    await runTest('messageHandlers: handleTranslateText xử lý dịch văn bản', async () => {
        const res = await messageHandlers.handleTranslateText({ text: 'Hello' });
        assert.equal(res.ok, true);
        assert.equal(res.result.text, 'Hello');
    });

    // ============================================================================
    // 7. Cloudflare Sync & Settings Tests
    // ============================================================================
    await runTest('cloudflareSync: loadSettings nạp cấu hình mặc định', async () => {
        const settings = await cloudflareSync.loadSettings();
        assert.equal(settings.workerUrl, 'https://extension.quavav15-6.workers.dev');
        assert.equal(settings.profile, 'macbook');
        assert.equal(settings.mode, 'manual');
    });

    await runTest('cloudflareSync: saveSettings cập nhật thông số profile', async () => {
        const updated = await cloudflareSync.saveSettings({ profile: 'mobile', mode: 'auto' });
        assert.equal(updated.profile, 'mobile');
        assert.equal(updated.mode, 'auto');
    });

    await runTest('cloudflareSync: bootstrapProfile tải cấu hình từ cloud', async () => {
        const res = await cloudflareSync.bootstrapProfile({ profile: 'macbook', workerUrl: 'https://test.workers.dev', apiCode: 'secret' });
        assert.equal(res.action, 'pulled');
        assert.equal(res.state.revision, 5);
    });

    // ============================================================================
    // 8. Selection Core Tests
    // ============================================================================
    runTest('selectionCore: isEditableTarget nhận diện chính xác các thẻ editable', () => {
        const mockInput = Object.create(sandbox.HTMLInputElement.prototype);
        mockInput.tagName = 'INPUT';
        mockInput.type = 'text';
        assert.equal(selectionCore.isEditableTarget(mockInput), true);

        const mockButton = Object.create(sandbox.HTMLInputElement.prototype);
        mockButton.tagName = 'INPUT';
        mockButton.type = 'submit';
        assert.equal(selectionCore.isEditableTarget(mockButton), false);
    });

    runTest('selectionCore: replaceSelectionSnapshot thay đổi giá trị input chuẩn xác', () => {
        let dispatchedInput = false;
        const mockInput = Object.create(sandbox.HTMLInputElement.prototype);
        mockInput.isConnected = true;
        mockInput.value = 'Hello World';
        mockInput.selectionStart = 6;
        mockInput.selectionEnd = 11;
        mockInput.getBoundingClientRect = () => ({ left: 10, top: 10, width: 100, height: 30, bottom: 40 });
        mockInput.focus = () => {};
        mockInput.setSelectionRange = () => {};
        mockInput.dispatchEvent = (evt) => {
            if (evt.type === 'input') dispatchedInput = true;
        };

        sandbox.document = sandbox.document || {};
        sandbox.document.activeElement = mockInput;

        const snapshot = selectionCore.getEditableSelectionSnapshot(mockInput);
        assert.ok(snapshot !== null, 'Snapshot should be generated');

        const success = selectionCore.replaceSelectionSnapshot(snapshot, 'Vietnam');
        assert.equal(success, true);
        assert.equal(mockInput.value, 'Hello Vietnam');
        assert.equal(dispatchedInput, true);
    });

    // ============================================================================
    // 9. Security Validation & postMessage Whitelist Tests
    // ============================================================================
    runTest('security: top-frame chỉ nhận iframe state qua kênh extension, đúng root của frame đang nổi', () => {
        const topFrameSource = fs.readFileSync(path.resolve(__dirname, '..', 'content/video-floating/core/controller.js'), 'utf8');
        assert.match(topFrameSource, /data\.root\s*!==\s*ctx\.floatedIframeKey/);
        assert.match(topFrameSource, /typeof\s*data\.state\s*===\s*'object'/);
        assert.doesNotMatch(topFrameSource, /contentWindow\.postMessage/, 'commands never travel over window.postMessage');
    });

    // ============================================================================
    // 10. Build Bundles Integrity Tests
    // ============================================================================
    const contentBundle = path.resolve(__dirname, '..', 'dist/content-bundle.js');
    if (!fs.existsSync(contentBundle)) {
        execFileSync(process.execPath, [path.resolve(__dirname, '..', 'scripts/build.js')]);
    }

    runTest('buildBundle: file dist/content-bundle.js phải tồn tại và > 400KB', () => {
        const bundlePath = path.resolve(__dirname, '..', 'dist/content-bundle.js');
        assert.equal(fs.existsSync(bundlePath), true, 'dist/content-bundle.js does not exist');
        const stat = fs.statSync(bundlePath);
        assert.ok(stat.size > 400000, `Bundle size ${stat.size} bytes is too small`);
    });

    runTest('buildBundle: file dist/page-api-bundle.js phải tồn tại và > 5KB', () => {
        const bundlePath = path.resolve(__dirname, '..', 'dist/page-api-bundle.js');
        assert.equal(fs.existsSync(bundlePath), true, 'dist/page-api-bundle.js does not exist');
        const stat = fs.statSync(bundlePath);
        assert.ok(stat.size > 5000, `Bundle size ${stat.size} bytes is too small`);
    });

    // ============================================================================
    // 11. DOM Utils & Touch Core Tests
    // ============================================================================
    runTest('domUtils: sanitizeFilename thay thế ký tự cấm', () => {
        assert.equal(domUtils.sanitizeFilename('video: "test"? <hd>'), 'video_ _test_ _hd_');
        assert.equal(domUtils.sanitizeFilename('a<b>c:d'), 'a_b_c_d');
    });

    runTest('touchCore: getPrimaryPoint trích xuất tọa độ chính xác', () => {
        const touchEvent = { touches: [{ clientX: 150, clientY: 300 }] };
        assert.deepEqual(toMainContext(touchCore.getPrimaryPoint(touchEvent)), { x: 150, y: 300 });

        const pointerEvent = { clientX: 45, clientY: 90 };
        assert.deepEqual(toMainContext(touchCore.getPrimaryPoint(pointerEvent)), { x: 45, y: 90 });
    });

    runTest('touchCore: getDistance tính khoảng cách Euclid giữa 2 điểm', () => {
        const distance = touchCore.getDistance({ x: 0, y: 0 }, { x: 3, y: 4 });
        assert.equal(distance, 5);
    });

    runTest('touchCore: isTouchLikeEvent phân biệt touch và mouse events', () => {
        assert.equal(touchCore.isTouchLikeEvent({ touches: [] }), true);
        assert.equal(touchCore.isTouchLikeEvent({ clientX: 10 }), false);
    });

    // ============================================================================
    // 12. Quick Search & Forum Config Tests
    // ============================================================================
    runTest('quickSearch: encodeQuery chuẩn hóa khoảng trắng và encode URI', () => {
        assert.equal(quickSearch.encodeQuery('  cử   chỉ   chrome  '), 'c%E1%BB%AD%20ch%E1%BB%89%20chrome');
    });

    runTest('quickSearch: buildProviderUrl thay thế {{q}} và {{img}} chính xác', () => {
        const url = quickSearch.buildProviderUrl('https://www.google.com/search?q={{q}}&img={{img}}', {
            text: 'hello world',
            imageUrl: 'https://example.com/test.png'
        });
        assert.equal(url, 'https://www.google.com/search?q=hello%20world&img=https%3A%2F%2Fexample.com%2Ftest.png');
    });

    runTest('quickSearch: resolveImageExtension suy diễn đuôi file từ MIME và URL', () => {
        const { resolveImageExtension } = quickSearch;

        // MIME thật (từ dataUrl/blob) ưu tiên cao nhất
        assert.equal(resolveImageExtension({ mime: 'image/webp', url: 'https://x.com/a.jpg' }), 'webp');
        assert.equal(resolveImageExtension({ mime: 'image/png; charset=binary', url: '' }), 'png');
        // Đuôi trên URL khi không có MIME
        assert.equal(resolveImageExtension({ url: 'https://x.com/anh.PNG?w=100' }), 'png');
        assert.equal(resolveImageExtension({ url: 'https://x.com/anh.jpeg' }), 'jpg');
        // Bỏ qua query/hash khi đọc tên file (chỉ tính đuôi trên path)
        assert.equal(resolveImageExtension({ url: 'https://x.com/gallery/a.avif?w=100#frag' }), 'avif');
        assert.equal(resolveImageExtension({ url: 'https://x.com/get?file=a.avif' }), 'jpg');
        // Đuôi lạ hoặc thiếu hết → mặc định jpg
        assert.equal(resolveImageExtension({ mime: 'text/html', url: 'https://x.com/a.xyz' }), 'jpg');
        assert.equal(resolveImageExtension({}), 'jpg');
    });

    runTest('forumConfig: getForumConfig kế thừa defaults và host overrides', () => {
        const baseConfig = normalizeConfig({});
        const defaultConfig = getForumConfig(baseConfig, 'unknown-forum.com');
        assert.equal(defaultConfig.enabled, false);
        assert.equal(defaultConfig.wide, true);
        assert.equal(defaultConfig.minWidth, 1000);

        const updated = updateForumHostConfig(baseConfig, 'voz.vn', { enabled: true, minWidth: 1200 });
        const vozConfig = getForumConfig(updated, 'voz.vn');
        assert.equal(vozConfig.enabled, true);
        assert.equal(vozConfig.minWidth, 1200);
    });

    // ============================================================================
    // 13. SW Imports, Config Hygiene & Manifest Tests
    // ============================================================================
    runTest('swImports: mọi path trong SW_IMPORT_PATHS tồn tại trên disk và không trùng', () => {
        const paths = toMainContext(sandbox.globalThis.GestureExtension.background.SW_IMPORT_PATHS);
        assert.ok(Array.isArray(paths) && paths.length > 0, 'SW_IMPORT_PATHS must be a non-empty array');
        const seen = new Set();
        for (const rel of paths) {
            const clean = rel.replace(/^\//, '');
            assert.equal(seen.has(clean), false, `Duplicate SW import path: ${rel}`);
            seen.add(clean);
            assert.equal(fs.existsSync(path.resolve(__dirname, '..', clean)), true, `SW import file missing on disk: ${rel}`);
        }
    });

    runTest('swImports: service-worker.js chỉ import từ background/imports.js (single source of truth)', () => {
        const swSource = fs.readFileSync(path.resolve(__dirname, '..', 'background/service-worker.js'), 'utf8');
        assert.match(swSource, /importScripts\('\/shared\/namespace\.js', '\/background\/imports\.js'\)/);
        assert.match(swSource, /\.\.\.GestureExtension\.background\.SW_IMPORT_PATHS/);
        // Không được phép có importScripts cứng với danh sách dài thủ công nữa
        const hardcodedList = swSource.match(/importScripts\([^)]*'\/shared\/(?!namespace)[^)]*\)/);
        assert.equal(hardcodedList, null, 'service-worker.js must not hardcode a manual importScripts list');
    });

    runTest('config: default OCR apiKey không được hardcode (privacy)', () => {
        const schema = sandbox.globalThis.GestureExtension.shared.configSchema;
        const apiKey = schema.DEFAULT_CONFIG.apiServices.ocr.providers.ocrspace.apiKey;
        assert.equal(apiKey, '');
        assert.notEqual(apiKey, 'helloworld');
        const apiKeyInRuntime = sandbox.globalThis.GestureExtension.background.ocrApi;
        assert.ok(apiKeyInRuntime, 'ocrApi must be loaded');
        const ocrApiSource = fs.readFileSync(path.resolve(__dirname, '..', 'background/api-services/ocr-api.js'), 'utf8');
        assert.equal(ocrApiSource.includes('helloworld'), false, 'ocr-api.js must not hardcode a demo API key');
    });

    runTest('manifest: permission surface tối thiểu (không khai báo quyền tabs)', () => {
        const manifest = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'manifest.json'), 'utf8'));
        const permissions = manifest.permissions;
        // Chromium needs offscreen for the translation document; the Firefox build removes it and
        // runs the engine in the background page instead.
        const isFirefox = Array.isArray(manifest.background?.scripts);
        const expected = ['storage', 'unlimitedStorage', 'downloads', 'clipboardWrite'];
        if (!isFirefox) expected.push('offscreen');
        assert.deepEqual(permissions, expected);
        assert.equal(permissions.includes('scripting'), false, 'scripting chỉ cần cho dynamic registration đã bị xoá');
        assert.equal(permissions.includes('tabs'), false, 'tabs không được khai báo: dùng host permissions');
        // Dịch offline chạy WASM trong extension page → cần cho phép instantiate wasm
        assert.match(manifest.content_security_policy.extension_pages, /'wasm-unsafe-eval'/);
    });

    runTest('offline translation: module đăng ký vào SW imports + router offline-first', () => {
        const importsSource = fs.readFileSync(path.resolve(__dirname, '..', 'background/imports.js'), 'utf8');
        assert.match(importsSource, /\/background\/offline-translation\.js/);
        const handlersSource = fs.readFileSync(path.resolve(__dirname, '..', 'background/message-handlers.js'), 'utf8');
        assert.match(handlersSource, /tryTranslate\(/);
        assert.match(handlersSource, /bergamot-offline/);
    });

    runTest('build: validateSwImports + bundles chạy thành công qua npm run build', () => {
        const output = execFileSync(process.execPath, [path.resolve(__dirname, '..', 'scripts/build.js')], {
            encoding: 'utf8'
        });
        assert.match(output, /Service worker imports validated/);
        assert.match(output, /All bundles built successfully/);
    });

    // ============================================================================
    // Content hardening behaviour tests (fake DOM sandbox)
    // ============================================================================
    await require('./content-hardening.test.js')({ runTest, assert });
    await require('./inline-translate.test.js')({ runTest, assert });
    await require('./inline-text-block.test.js')({ runTest, assert });
    await require('./translate-pipeline.test.js')({ runTest, assert });
    await require('./youtube-caption-source.test.js')({ runTest, assert });
    await require('./youtube-timedtext.test.js')({ runTest, assert });
    await require('./youtube-subtitles.test.js')({ runTest, assert });
    await require('./youtube-tts.test.js')({ runTest, assert });
    await require('./youtube-controller-modes.test.js')({ runTest, assert });
    await require('./gestures-behavior.test.js')({ runTest, assert });
    await require('./forum-layout.test.js')({ runTest, assert });
    await require('./unblock-google.test.js')({ runTest, assert });
    await require('./quick-search-behavior.test.js')({ runTest, assert });
    await require('./platform-core.test.js')({ runTest, assert });
    await require('./privilege-guards.test.js')({ runTest, assert });
    await require('./tiktok-floating.test.js')({ runTest, assert });
    await require('./poll-backoff.test.js')({ runTest, assert });

    // ============================================================================
    // Kết luận
    // ============================================================================
    console.log('\x1b[36m==================================================\x1b[0m');
    console.log(`Kết quả: \x1b[32m${successCount} thành công\x1b[0m, \x1b[31m${failCount} thất bại\x1b[0m`);
    console.log('\x1b[36m==================================================\x1b[0m');

    if (failCount > 0) {
        process.exit(1);
    } else {
        process.exit(0);
    }
}

runAllTests().catch((err) => {
    console.error('Unhandled test execution error:', err);
    process.exit(1);
});
