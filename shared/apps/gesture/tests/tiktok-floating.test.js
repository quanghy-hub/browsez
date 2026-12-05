// Behaviour tests for TikTok floating target detection: opacity-0 canvas-rendered video,
// preloaded neighbour video filtering, and the same opacity-0 rule on other hosts.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');

const loadScript = (filePath, sandbox) => {
    const fullPath = path.resolve(ROOT, filePath);
    const code = fs.readFileSync(fullPath, 'utf8');
    vm.runInContext(code, sandbox, { filename: filePath });
};

const createSandbox = (locationHref = 'https://www.tiktok.com/@user/video/123') => {
    const loc = new URL(locationHref);
    const eventListeners = new Map();
    let timerId = 0;
    const timers = new Map();

    const sandbox = {
        console: { log() {}, warn() {}, error() {} },
        Date,
        JSON,
        Promise,
        URL,
        Number,
        Math,
        Set,
        Array,
        innerWidth: 1000,
        innerHeight: 800,
        location: {
            href: loc.href,
            hostname: loc.hostname,
            origin: loc.origin,
            pathname: loc.pathname
        },
        document: {
            fullscreenElement: null,
            pictureInPictureElement: null,
            elementsFromPoint: () => [],
            getElementById: () => null,
            querySelectorAll: () => [],
            querySelector: () => null
        },
        GestureExtension: {},
        _listeners: eventListeners,
        addEventListener: (type, handler, capture) => {
            if (!eventListeners.has(type)) eventListeners.set(type, new Set());
            eventListeners.get(type).add(handler);
        },
        removeEventListener: (type, handler, capture) => {
            eventListeners.get(type)?.delete(handler);
        },
        dispatchEvent: (event) => {
            const handlers = eventListeners.get(event?.type);
            if (handlers) {
                for (const handler of Array.from(handlers)) {
                    handler(event);
                }
            }
            return true;
        },
        setTimeout: (fn, delay = 0, ...args) => {
            const id = ++timerId;
            timers.set(id, { fn, delay: Number(delay) || 0, args });
            return id;
        },
        clearTimeout: (id) => {
            timers.delete(id);
        },
        advanceTimersByTime: (ms) => {
            for (const [id, timer] of Array.from(timers.entries())) {
                timer.delay -= ms;
                if (timer.delay <= 0) {
                    timers.delete(id);
                    timer.fn(...timer.args);
                }
            }
        }
    };

    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    sandbox.getComputedStyle = (el) => el._computedStyle || { display: 'block', visibility: 'visible', opacity: '1' };
    sandbox.window.getComputedStyle = sandbox.getComputedStyle;

    vm.createContext(sandbox);

    loadScript('shared/namespace.js', sandbox);
    loadScript('content/video-floating/constants.js', sandbox);
    loadScript('content/video-floating/core/utils.js', sandbox);
    loadScript('content/video-floating/media/detector.js', sandbox);
    loadScript('content/video-floating/video-presentation-helper.js', sandbox);
    loadScript('content/video-floating/video-switcher.js', sandbox);

    return sandbox;
};

const createFakeVideo = (props = {}) => {
    const rect = props.rect || { width: 300, height: 600, left: 50, right: 350, top: 50, bottom: 650 };
    return {
        isConnected: true,
        tagName: 'VIDEO',
        currentSrc: props.currentSrc || 'blob:https://www.tiktok.com/mock-video',
        src: props.src || '',
        srcObject: null,
        getAttribute: (attr) => (attr === 'src' ? props.src || props.currentSrc || null : null),
        querySelector: () => null,
        closest: () => null,
        readyState: props.readyState ?? 4,
        videoWidth: props.videoWidth ?? 576,
        videoHeight: props.videoHeight ?? 1024,
        duration: props.duration ?? 20,
        currentTime: props.currentTime ?? 1,
        paused: props.paused ?? false,
        ended: props.ended ?? false,
        offsetWidth: rect.width,
        offsetHeight: rect.height,
        getBoundingClientRect: () => rect,
        _computedStyle: props.computedStyle || { display: 'block', visibility: 'visible', opacity: '1' },
        ...props
    };
};

module.exports = async ({ runTest, assert }) => {
    await runTest('tiktok.com: video đang phát có opacity 0 trong viewport xuất hiện trong sequence và đứng đầu getDirectVideos', () => {
        const sandbox = createSandbox('https://www.tiktok.com/@user/video/789');
        const { detector } = sandbox.GestureExtension.videoFloating.media;
        const { utils } = sandbox.GestureExtension.videoFloating.core;

        const playingVideo = createFakeVideo({
            currentSrc: 'blob:https://www.tiktok.com/playing-video',
            paused: false,
            ended: false,
            readyState: 4,
            rect: { width: 300, height: 600, left: 50, right: 350, top: 50, bottom: 650 },
            computedStyle: { display: 'block', visibility: 'visible', opacity: '0' }
        });

        const secondaryVideo = createFakeVideo({
            currentSrc: 'blob:https://www.tiktok.com/secondary-video',
            paused: true,
            readyState: 4,
            currentTime: 2,
            rect: { width: 300, height: 600, left: 400, right: 700, top: 50, bottom: 650 },
            computedStyle: { display: 'block', visibility: 'visible', opacity: '1' }
        });

        utils.queryAllDeep = () => [secondaryVideo, playingVideo];

        const seq = detector.getDirectVideoSequence();
        assert.ok(seq.includes(playingVideo), 'playing opacity-0 video phải có trong getDirectVideoSequence');

        const vids = detector.getDirectVideos();
        assert.equal(vids[0], playingVideo, 'playing opacity-0 video phải đứng đầu getDirectVideos');
    });

    await runTest('tiktok.com: video preloaded tạm dừng chỉ lộ ~2% ở mép dưới viewport bị loại khỏi sequence', () => {
        const sandbox = createSandbox('https://www.tiktok.com/@user/video/789');
        const { detector } = sandbox.GestureExtension.videoFloating.media;
        const { utils } = sandbox.GestureExtension.videoFloating.core;

        const playingVideo = createFakeVideo({
            currentSrc: 'blob:https://www.tiktok.com/playing-video',
            paused: false,
            ended: false,
            readyState: 4,
            rect: { width: 300, height: 600, left: 50, right: 350, top: 50, bottom: 650 },
            computedStyle: { display: 'block', visibility: 'visible', opacity: '0' }
        });

        const preloadedVideo = createFakeVideo({
            currentSrc: 'blob:https://www.tiktok.com/preloaded-neighbour',
            paused: true,
            readyState: 4,
            currentTime: 0,
            rect: { width: 300, height: 600, left: 50, right: 350, top: sandbox.innerHeight - 16, bottom: sandbox.innerHeight - 16 + 600 },
            computedStyle: { display: 'block', visibility: 'visible', opacity: '1' }
        });

        utils.queryAllDeep = () => [playingVideo, preloadedVideo];

        const seq = detector.getDirectVideoSequence();
        assert.ok(!seq.includes(preloadedVideo), 'preloaded neighbour video lộ ~2% không được có trong sequence');
        assert.ok(seq.includes(playingVideo), 'playing video phải có trong sequence');
    });

    await runTest('host khác: video opacity 0 đang phát trên màn hình được nhận, video tạm dừng bị loại bỏ', () => {
        const sandbox = createSandbox('https://example.com/watch');
        const { detector } = sandbox.GestureExtension.videoFloating.media;
        const { utils } = sandbox.GestureExtension.videoFloating.core;

        const playingVideo = createFakeVideo({
            currentSrc: 'https://example.com/playing.mp4',
            paused: false,
            ended: false,
            readyState: 4,
            rect: { width: 400, height: 300, left: 50, right: 450, top: 50, bottom: 350 },
            computedStyle: { display: 'block', visibility: 'visible', opacity: '0' }
        });

        const pausedVideo = createFakeVideo({
            currentSrc: 'https://example.com/paused.mp4',
            paused: true,
            ended: false,
            readyState: 4,
            rect: { width: 400, height: 300, left: 50, right: 450, top: 400, bottom: 700 },
            computedStyle: { display: 'block', visibility: 'visible', opacity: '0' }
        });

        utils.queryAllDeep = () => [playingVideo, pausedVideo];

        const seq = detector.getDirectVideoSequence();
        assert.ok(seq.includes(playingVideo), 'video opacity 0 đang phát phải có trong sequence');
        assert.ok(!seq.includes(pausedVideo), 'video opacity 0 tạm dừng phải bị loại khỏi sequence');
    });

    await runTest('tiktok.com: video tạm dừng nằm trọn trong viewport vẫn được giữ lại', () => {
        const sandbox = createSandbox('https://www.tiktok.com/@user/video/789');
        const { detector } = sandbox.GestureExtension.videoFloating.media;
        const { utils } = sandbox.GestureExtension.videoFloating.core;

        const userPausedVideo = createFakeVideo({
            currentSrc: 'blob:https://www.tiktok.com/user-paused',
            paused: true,
            ended: false,
            readyState: 4,
            currentTime: 5,
            rect: { width: 300, height: 600, left: 50, right: 350, top: 50, bottom: 650 },
            computedStyle: { display: 'block', visibility: 'visible', opacity: '1' }
        });

        utils.queryAllDeep = () => [userPausedVideo];

        const seq = detector.getDirectVideoSequence();
        assert.ok(seq.includes(userPausedVideo), 'video tạm dừng nằm trọn trong viewport phải được giữ lại');
    });

    await runTest('tiktok.com: video opacity 0 do người dùng tạm dừng vẫn được giữ lại, bản preload opacity 0 ngoài viewport bị loại', () => {
        const sandbox = createSandbox('https://www.tiktok.com/@user/video/789');
        const { detector } = sandbox.GestureExtension.videoFloating.media;
        const { utils } = sandbox.GestureExtension.videoFloating.core;
        const hidden = { display: 'block', visibility: 'visible', opacity: '0' };

        const userPausedVideo = createFakeVideo({
            currentSrc: 'blob:https://www.tiktok.com/user-paused-canvas',
            paused: true,
            currentTime: 5,
            rect: { width: 300, height: 600, left: 50, right: 350, top: 50, bottom: 650 },
            computedStyle: hidden
        });
        const preloadedVideo = createFakeVideo({
            currentSrc: 'blob:https://www.tiktok.com/preloaded-hidden',
            paused: true,
            currentTime: 0,
            rect: { width: 300, height: 600, left: 50, right: 350, top: sandbox.innerHeight - 16, bottom: sandbox.innerHeight + 584 },
            computedStyle: hidden
        });

        utils.queryAllDeep = () => [userPausedVideo, preloadedVideo];

        const seq = detector.getDirectVideoSequence();
        assert.ok(seq.includes(userPausedVideo), 'video tạm dừng opacity 0 trong viewport phải được nhận');
        assert.ok(!seq.includes(preloadedVideo), 'bản preload opacity 0 ngoài viewport phải bị loại');
    });

    const createSwitcherHarness = (sandbox, queryMap = {}) => {
        sandbox.document.querySelector = (sel) => queryMap[sel] || null;
        const fakeVideo = createFakeVideo();
        const ctx = {
            curVid: fakeVideo,
            box: { style: { display: 'flex' } },
            state: {}
        };
        const deps = {
            el: () => ({}),
            $: () => ({}),
            updatePlaybackOverlayUI() {}
        };
        const videoCollection = {
            getVideos: () => [fakeVideo]
        };
        const videoLifecycle = {};
        const switcher = sandbox.GestureExtension.videoFloating.createVideoSwitcher(
            ctx,
            deps,
            videoCollection,
            videoLifecycle
        );
        return { switcher, ctx, fakeVideo };
    };

    await runTest('tiktok.com videoSwitcher: dir +1 khi sequence chỉ có video hiện tại -> bấm nút next một lần, không bấm prev', () => {
        const sandbox = createSandbox();
        let nextClicked = 0;
        let prevClicked = 0;
        const nextButton = { disabled: false, click: () => { nextClicked++; } };
        const prevButton = { disabled: false, click: () => { prevClicked++; } };

        const { switcher } = createSwitcherHarness(sandbox, {
            '[data-e2e="feed-navigation-next"]': nextButton,
            '[data-e2e="feed-navigation-prev"]': prevButton
        });

        let floatFuncCalled = false;
        switcher.switchVid(1, () => { floatFuncCalled = true; }, () => {});

        assert.equal(nextClicked, 1, 'nút next phải được bấm đúng một lần');
        assert.equal(prevClicked, 0, 'nút prev không được bấm');
        assert.equal(floatFuncCalled, false, 'floatFunc không được gọi');
    });

    await runTest('tiktok.com videoSwitcher: dir -1 khi sequence chỉ có video hiện tại -> bấm nút prev một lần', () => {
        const sandbox = createSandbox();
        let prevClicked = 0;
        const prevButton = { disabled: false, click: () => { prevClicked++; } };

        const { switcher } = createSwitcherHarness(sandbox, {
            '[data-e2e="feed-navigation-prev"]': prevButton
        });

        let floatFuncCalled = false;
        switcher.switchVid(-1, () => { floatFuncCalled = true; }, () => {});

        assert.equal(prevClicked, 1, 'nút prev phải được bấm đúng một lần');
        assert.equal(floatFuncCalled, false, 'floatFunc không được gọi');
    });

    await runTest('tiktok.com videoSwitcher: nút next có disabled=true -> không bấm và không ném lỗi', () => {
        const sandbox = createSandbox();
        let nextClicked = 0;
        const nextButton = { disabled: true, click: () => { nextClicked++; } };

        const { switcher } = createSwitcherHarness(sandbox, {
            '[data-e2e="feed-navigation-next"]': nextButton
        });

        let floatFuncCalled = false;
        assert.doesNotThrow(() => {
            switcher.switchVid(1, () => { floatFuncCalled = true; }, () => {});
        });
        assert.equal(nextClicked, 0, 'nút disabled không được bấm');
        assert.equal(floatFuncCalled, false, 'floatFunc không được gọi');
    });

    await runTest('tiktok.com videoSwitcher: không có nút điều hướng trong DOM -> không ném lỗi, floatFunc không được gọi', () => {
        const sandbox = createSandbox();
        const { switcher } = createSwitcherHarness(sandbox, {});

        let floatFuncCalled = false;
        assert.doesNotThrow(() => {
            switcher.switchVid(1, () => { floatFuncCalled = true; }, () => {});
            switcher.switchVid(-1, () => { floatFuncCalled = true; }, () => {});
        });
        assert.equal(floatFuncCalled, false, 'floatFunc không được gọi khi không có button trong DOM');
    });

    await runTest('tiktok.com videoSwitcher: sau khi click, sự kiện playing từ video hợp lệ kích hoạt floatFunc một lần sau 80 ms', () => {
        const sandbox = createSandbox();
        let nextClicked = 0;
        const nextButton = { disabled: false, click: () => { nextClicked++; } };
        const { switcher } = createSwitcherHarness(sandbox, {
            '[data-e2e="feed-navigation-next"]': nextButton
        });

        let floatedVideo = null;
        let callCount = 0;
        switcher.switchVid(1, (v) => {
            floatedVideo = v;
            callCount++;
        });

        assert.equal(nextClicked, 1, 'nút next phải được bấm');
        assert.equal(callCount, 0, 'floatFunc chưa được gọi trước khi có sự kiện playing');

        const playingVideo = createFakeVideo({
            tagName: 'VIDEO',
            closest: () => null
        });

        sandbox.dispatchEvent({ type: 'playing', target: playingVideo });
        assert.equal(callCount, 0, 'floatFunc chưa được gọi ngay lập tức trước 80 ms');

        sandbox.advanceTimersByTime(80);
        assert.equal(callCount, 1, 'floatFunc phải được gọi đúng 1 lần sau 80 ms');
        assert.equal(floatedVideo, playingVideo, 'floatFunc phải nhận đúng video phát');

        sandbox.dispatchEvent({ type: 'playing', target: playingVideo });
        sandbox.advanceTimersByTime(100);
        assert.equal(callCount, 1, 'floatFunc không được gọi thêm lần thứ hai');
    });

    await runTest('tiktok.com videoSwitcher: sự kiện từ video nằm trong #fvp-wrapper bị bỏ qua', () => {
        const sandbox = createSandbox();
        const nextButton = { disabled: false, click: () => {} };
        const { switcher } = createSwitcherHarness(sandbox, {
            '[data-e2e="feed-navigation-next"]': nextButton
        });

        let floatedVideo = null;
        let callCount = 0;
        switcher.switchVid(1, (v) => {
            floatedVideo = v;
            callCount++;
        });

        const insideWrapperVideo = createFakeVideo({
            tagName: 'VIDEO',
            closest: (sel) => (sel === '#fvp-wrapper' ? {} : null)
        });

        sandbox.dispatchEvent({ type: 'playing', target: insideWrapperVideo });
        sandbox.advanceTimersByTime(100);
        assert.equal(callCount, 0, 'sự kiện từ video bên trong #fvp-wrapper không được kích hoạt floatFunc');

        const validVideo = createFakeVideo({
            tagName: 'VIDEO',
            closest: () => null
        });
        sandbox.dispatchEvent({ type: 'play', target: validVideo });
        sandbox.advanceTimersByTime(80);
        assert.equal(callCount, 1, 'sự kiện từ video hợp lệ bên ngoài #fvp-wrapper kích hoạt floatFunc');
        assert.equal(floatedVideo, validVideo);
    });

    await runTest('tiktok.com videoSwitcher: lần advance thứ hai hủy bỏ lượt follow đang chờ trước đó', () => {
        const sandbox = createSandbox();
        const nextButton = { disabled: false, click: () => {} };
        const { switcher } = createSwitcherHarness(sandbox, {
            '[data-e2e="feed-navigation-next"]': nextButton
        });

        const calls = [];
        switcher.switchVid(1, (v) => {
            calls.push({ id: 1, video: v });
        });

        switcher.switchVid(1, (v) => {
            calls.push({ id: 2, video: v });
        });

        const secondVideo = createFakeVideo({
            tagName: 'VIDEO',
            closest: () => null
        });

        sandbox.dispatchEvent({ type: 'playing', target: secondVideo });
        sandbox.advanceTimersByTime(80);

        assert.equal(calls.length, 1, 'floatFunc chỉ được gọi đúng một lần duy nhất');
        assert.equal(calls[0].id, 2, 'chỉ callback của lần advance thứ hai được thực thi');
        assert.equal(calls[0].video, secondVideo, 'nhận đúng video của lần thứ hai');
    });

    // ── Feed-handoff regression tests ──────────────────────────────────────────

    const createAutoSyncSandbox = (activation = { isActive: false }, nowFn = null) => {
        let nowValue = 10000;
        const fakeNow = nowFn || (() => nowValue);

        const loc = new URL('https://www.facebook.com/reels/123');
        const eventListeners = new Map();
        let timerId = 0;
        const timers = new Map();

        const sandbox = {
            console: { log() {}, warn() {}, error() {} },
            Date, JSON, Promise, URL, Number, Math, Set, Array,
            HTMLVideoElement: null, // set below
            navigator: { userActivation: activation },
            performance: { now: fakeNow },
            location: { href: loc.href, hostname: loc.hostname, origin: loc.origin, pathname: loc.pathname },
            document: {
                fullscreenElement: null, pictureInPictureElement: null,
                elementsFromPoint: () => [], getElementById: () => null,
                querySelectorAll: () => [], querySelector: () => null
            },
            GestureExtension: {},
            addEventListener: (type, handler) => {
                if (!eventListeners.has(type)) eventListeners.set(type, new Set());
                eventListeners.get(type).add(handler);
            },
            removeEventListener: (type, handler) => { eventListeners.get(type)?.delete(handler); },
            emit: (type, eventObj) => {
                const handlers = eventListeners.get(type);
                if (handlers) for (const h of Array.from(handlers)) h(eventObj);
            },
            setTimeout: (fn, delay = 0, ...args) => {
                const id = ++timerId;
                timers.set(id, { fn, delay: Number(delay) || 0, args });
                return id;
            },
            clearTimeout: (id) => { timers.delete(id); },
            advanceTimersByTime: (ms) => {
                for (const [id, timer] of Array.from(timers.entries())) {
                    timer.delay -= ms;
                    if (timer.delay <= 0) { timers.delete(id); timer.fn(...timer.args); }
                }
            }
        };
        sandbox.window = sandbox;
        sandbox.globalThis = sandbox;
        vm.createContext(sandbox);
        loadScript('shared/namespace.js', sandbox);
        loadScript('content/video-floating/constants.js', sandbox);
        loadScript('content/video-floating/core/utils.js', sandbox);
        const { videoFloating } = sandbox.GestureExtension;
        videoFloating.core.config = { isFeatureEnabled: () => true };
        // Set HTMLVideoElement AFTER createContext so instanceof checks work inside the vm
        const FakeVid = vm.runInContext(`
            class FakeVid {
                constructor() {
                    this.isConnected = true;
                    this.paused = false;
                    this.muted = true;
                }
                closest() { return null; }
            }
            FakeVid;
        `, sandbox);
        sandbox.HTMLVideoElement = FakeVid;
        videoFloating.media = {
            detector: {
                getDirectVideos: () => [],
                isDetectableVideo: () => true,
                isVideoActivelyPlaying: () => true,
                isVideoAutoSyncCandidate: () => true
            }
        };
        loadScript('content/video-floating/media/auto-sync.js', sandbox);
        return { sandbox, FakeVid };
    };

    await runTest('feed handoff: Facebook Reels — curVid nhận emptied, sau đó clip mới phát -> được theo (activation=false)', () => {
        const activation = { isActive: false };
        const { sandbox, FakeVid } = createAutoSyncSandbox(activation);
        const { videoFloating } = sandbox.GestureExtension;
        const curVid = new FakeVid();
        curVid.paused = false;
        const ctx = { curVid, box: { style: { display: 'flex' } }, state: {}, cleanup: [] };
        const autoSync = videoFloating.media.createAutoSync(ctx);
        const floated = [];
        autoSync.setFloatingSession({ float: (v) => floated.push(v) });
        autoSync.bindEvents();

        // Feed stops the floated video (emptied)
        curVid.paused = true;
        sandbox.emit('emptied', { target: curVid });

        // A new clip starts playing
        const clip = new FakeVid();
        clip.paused = false;
        sandbox.emit('play', { target: clip });
        sandbox.advanceTimersByTime(100);

        assert.equal(floated.length, 1, 'clip mới phải được theo khi curVid bị emptied (Facebook Reels)');
        assert.equal(floated[0], clip, 'phải theo đúng clip mới');
    });

    await runTest('feed handoff: TikTok order — pause trên curVid đến SAU sự kiện play của clip mới (trong 80 ms) -> vẫn được theo', () => {
        const activation = { isActive: false };
        const { sandbox, FakeVid } = createAutoSyncSandbox(activation);
        const { videoFloating } = sandbox.GestureExtension;
        const curVid = new FakeVid();
        curVid.paused = false;
        const ctx = { curVid, box: { style: { display: 'flex' } }, state: {}, cleanup: [] };
        const autoSync = videoFloating.media.createAutoSync(ctx);
        const floated = [];
        autoSync.setFloatingSession({ float: (v) => floated.push(v) });
        autoSync.bindEvents();

        // New clip fires play first
        const clip = new FakeVid();
        clip.paused = false;
        sandbox.emit('play', { target: clip });

        // Then curVid is paused (within the 80 ms decision window)
        curVid.paused = true;
        sandbox.emit('pause', { target: curVid });

        // Decision fires
        sandbox.advanceTimersByTime(100);

        assert.equal(floated.length, 1, 'clip mới phải được theo khi curVid bị pause sau play (TikTok order)');
        assert.equal(floated[0], clip);
    });

    await runTest('feed handoff: curVid vẫn đang phát (paused=false), không có pause/emptied -> clip feed tự phát KHÔNG được theo', () => {
        const activation = { isActive: false };
        const { sandbox, FakeVid } = createAutoSyncSandbox(activation);
        const { videoFloating } = sandbox.GestureExtension;
        const curVid = new FakeVid();
        curVid.paused = false;
        const ctx = { curVid, box: { style: { display: 'flex' } }, state: {}, cleanup: [] };
        const autoSync = videoFloating.media.createAutoSync(ctx);
        const floated = [];
        autoSync.setFloatingSession({ float: (v) => floated.push(v) });
        autoSync.bindEvents();

        // New clip autoplays — no pause/emptied on curVid
        const clip = new FakeVid();
        clip.paused = false;
        sandbox.emit('play', { target: clip });
        sandbox.advanceTimersByTime(100);

        assert.equal(floated.length, 0, 'không được theo clip feed tự phát khi curVid vẫn còn đang phát');
    });

    await runTest('feed handoff: pause/emptied xảy ra hơn 3000 ms trước -> KHÔNG được theo (window hết hạn)', () => {
        const activation = { isActive: false };
        let nowValue = 10000;
        const fakeNow = () => nowValue;
        const { sandbox, FakeVid } = createAutoSyncSandbox(activation, fakeNow);
        const { videoFloating } = sandbox.GestureExtension;
        const curVid = new FakeVid();
        curVid.paused = false;
        const ctx = { curVid, box: { style: { display: 'flex' } }, state: {}, cleanup: [] };
        const autoSync = videoFloating.media.createAutoSync(ctx);
        const floated = [];
        autoSync.setFloatingSession({ float: (v) => floated.push(v) });
        autoSync.bindEvents();

        // Feed stops curVid
        curVid.paused = true;
        sandbox.emit('emptied', { target: curVid });

        // Advance fake clock past the 3000 ms window
        nowValue += 3001;

        // New clip starts
        const clip = new FakeVid();
        clip.paused = false;
        sandbox.emit('play', { target: clip });
        sandbox.advanceTimersByTime(100);

        assert.equal(floated.length, 0, 'không được theo sau khi window feed-handoff 3000 ms đã hết');
    });

    await runTest('tiktok.com videoSwitcher: không có nút điều hướng thì không đăng ký listener nào', () => {
        const sandbox = createSandbox();
        let addListenerCalled = false;
        const originalAddEventListener = sandbox.addEventListener;
        sandbox.addEventListener = (type, handler, capture) => {
            addListenerCalled = true;
            return originalAddEventListener(type, handler, capture);
        };

        const { switcher } = createSwitcherHarness(sandbox, {});

        let floatFuncCalled = false;
        switcher.switchVid(1, () => { floatFuncCalled = true; });
        switcher.switchVid(-1, () => { floatFuncCalled = true; });

        assert.equal(addListenerCalled, false, 'window.addEventListener không được gọi khi không có button');
        assert.equal(floatFuncCalled, false, 'floatFunc không được gọi');

        let addListenerCalledDisabled = false;
        const disabledButton = { disabled: true, click: () => {} };
        sandbox.document.querySelector = () => disabledButton;
        sandbox.addEventListener = () => { addListenerCalledDisabled = true; };
        switcher.switchVid(1, () => {});
        assert.equal(addListenerCalledDisabled, false, 'window.addEventListener không được gọi khi button disabled');
    });
};
