// Kiểm tra wiring của extension ở mức source: offscreen engine tự đóng, pin sha256 của
// engine dịch offline, phím tắt phụ đề, fetch-image, videoSync, và kênh state của iframe nổi.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { sandbox } = require('./harness.js');

module.exports = async ({ runTest, assert }) => {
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
        ctx.GestureExtension = { background: { ocrApi: { isAllowedImageUrl: () => true } } };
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
        assert.match(managerSource, /extractCaptionText\(video, null\)/);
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

    runTest('security: top-frame chỉ nhận iframe state qua kênh extension, đúng root của frame đang nổi', () => {
        const topFrameSource = fs.readFileSync(path.resolve(__dirname, '..', 'content/video-floating/core/controller.js'), 'utf8');
        assert.match(topFrameSource, /data\.root\s*!==\s*ctx\.floatedIframeKey/);
        assert.match(topFrameSource, /typeof\s*data\.state\s*===\s*'object'/);
        assert.doesNotMatch(topFrameSource, /contentWindow\.postMessage/, 'commands never travel over window.postMessage');
    });

};
