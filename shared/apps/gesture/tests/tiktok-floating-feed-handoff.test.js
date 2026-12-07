// Feed-handoff regression tests: khi feed của Facebook Reels/TikTok dừng curVid rồi clip
// mới tự phát, auto-sync phải theo clip mới trong cửa sổ 3000 ms, và không theo khi
// curVid vẫn còn đang phát.
const vm = require('vm');
const { loadScript } = require('./tiktok-floating-helpers.js');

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

module.exports = async ({ runTest, assert }) => {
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
};
