// Regression tests for video-floating media review findings: feature-off guards in
// switcher/lifecycle, cancellable feed-follow float timer, tracked auto-sync timers,
// plus exact-host / srcObject / opacity / HLS-destroy checks.
const { createSandbox, createFakeVideo, loadScript } = require('./tiktok-floating-helpers.js');

const makeLifecycleVideo = (overrides = {}) => ({
    isConnected: true,
    tagName: 'VIDEO',
    style: {},
    classList: { toggle() {}, remove() {}, contains: () => false },
    addEventListener() {},
    removeEventListener() {},
    remove() {},
    playCalls: 0,
    play() {
        this.playCalls++;
        return Promise.resolve();
    },
    pause() {},
    paused: false,
    duration: 0,
    src: 'blob:https://example.com/v',
    currentSrc: 'blob:https://example.com/v',
    srcObject: null,
    dataset: {},
    getAttribute: () => null,
    querySelector: () => null,
    closest: () => null,
    getBoundingClientRect: () => ({ width: 300, height: 200, left: 0, right: 300, top: 0, bottom: 200 }),
    ...overrides
});

const setupLifecycle = (sandbox, { enabled = true, depsOverrides = {} } = {}) => {
    sandbox.requestAnimationFrame = () => 1;
    sandbox.cancelAnimationFrame = () => {};
    loadScript('content/video-floating/video-lifecycle.js', sandbox);
    const vf = sandbox.GestureExtension.videoFloating;
    const posted = [];
    vf.core.utils.postToPageWorld = (msg) => posted.push(msg);
    const ctx = {
        curVid: null,
        box: { style: { display: 'none' } },
        state: {},
        fitIdx: 0,
        zoomIdx: 0,
        rotationAngle: 0
    };
    const deps = {
        $: () => null,
        isFeatureEnabled: () => enabled,
        loadLayout: () => ({}),
        ensureLayoutReady: () => Promise.resolve(null),
        formatTime: () => '0:00',
        applyBoxLayout: () => {},
        updateLeftPanelLayout: () => {},
        updateVolUI: () => {},
        updateSpeedUI: () => {},
        updatePlaybackOverlayUI: () => {},
        ...depsOverrides
    };
    const videoCollection = { updateVideoOrderUI: () => {}, getSwitchVideos: () => [] };
    const lifecycle = vf.createVideoLifecycle(ctx, deps, videoCollection);
    return { lifecycle, ctx, posted, vf };
};

const setupAutoSync = (sandbox) => {
    sandbox.performance = { now: () => 10000 };
    sandbox.HTMLVideoElement = function FakeVideo() {};
    const vf = sandbox.GestureExtension.videoFloating;
    vf.core.config = { isFeatureEnabled: () => true };
    loadScript('content/video-floating/media/auto-sync.js', sandbox);
    const makeVideo = (overrides = {}) => {
        const video = Object.create(sandbox.HTMLVideoElement.prototype);
        Object.assign(
            video,
            {
                isConnected: true,
                tagName: 'VIDEO',
                closest: () => null,
                muted: false,
                paused: false,
                ended: false,
                readyState: 4,
                duration: 10,
                currentTime: 1,
                videoWidth: 576,
                videoHeight: 1024,
                currentSrc: 'blob:https://example.com/v',
                src: '',
                srcObject: null,
                getAttribute: () => null,
                querySelector: () => null,
                getBoundingClientRect: () => ({ width: 300, height: 600, left: 50, right: 350, top: 50, bottom: 650 }),
                offsetWidth: 300,
                offsetHeight: 600
            },
            overrides
        );
        return video;
    };
    const curVid = makeVideo({ currentSrc: 'blob:https://example.com/cur' });
    const ctx = {
        cleanup: [],
        floatedIframe: null,
        curVid,
        box: { style: { display: 'flex' } },
        state: {}
    };
    const autoSync = vf.media.createAutoSync(ctx);
    return { autoSync, ctx, makeVideo };
};

module.exports = async ({ runTest, assert }) => {
    await runTest('switchVid: feature off -> restore + return, never floats next video (video-switcher.js:61)', () => {
        const sandbox = createSandbox();
        const curVid = createFakeVideo();
        curVid.pause = () => {};
        const nextVid = createFakeVideo({ currentSrc: 'blob:https://www.tiktok.com/next' });
        nextVid.pause = () => {};
        const ctx = { curVid, box: { style: { display: 'flex' } }, state: { isSwitchingVideo: false }, fitIdx: 0 };
        let restoreCalls = 0;
        let floatCalls = 0;
        const switcher = sandbox.GestureExtension.videoFloating.createVideoSwitcher(
            ctx,
            {
                el: () => ({}),
                $: () => ({}),
                updatePlaybackOverlayUI: () => {},
                isFeatureEnabled: () => false
            },
            { getVideos: () => [curVid, nextVid] },
            {
                restore: () => restoreCalls++,
                stopProgressLoop() {},
                unbindCurrentVideo() {},
                clearWrapper() {},
                activateCurrentVideo() {}
            }
        );
        switcher.switchVid(1, () => floatCalls++);
        assert.equal(floatCalls, 0, 'float must not run while feature disabled');
        assert.equal(restoreCalls, 1, 'restore must run when feature disabled');
    });

    await runTest('activateCurrentVideo: feature off -> restore + return, never plays (video-lifecycle.js:173)', () => {
        const sandbox = createSandbox();
        const { lifecycle, ctx } = setupLifecycle(sandbox, { enabled: false });
        const video = makeLifecycleVideo();
        lifecycle.activateCurrentVideo(video);
        assert.equal(video.playCalls, 0, 'video.play must not run while feature disabled');
        assert.equal(ctx.curVid, null, 'restore must clear current video');
    });

    await runTest('feed follow: cancelFeedFollow before 80ms float timer fires -> float never runs (video-switcher.js:35)', () => {
        const sandbox = createSandbox();
        const nextButton = { disabled: false, click: () => {} };
        sandbox.document.querySelector = () => nextButton;
        const curVid = createFakeVideo();
        const ctx = { curVid, box: { style: { display: 'flex' } }, state: {}, fitIdx: 0 };
        const switcher = sandbox.GestureExtension.videoFloating.createVideoSwitcher(
            ctx,
            { el: () => ({}), $: () => ({}), updatePlaybackOverlayUI: () => {}, isFeatureEnabled: () => true },
            { getVideos: () => [curVid] },
            {}
        );
        let floatCalls = 0;
        switcher.switchVid(1, () => floatCalls++);
        const playingVideo = createFakeVideo({ tagName: 'VIDEO', closest: () => null });
        sandbox.dispatchEvent({ type: 'playing', target: playingVideo });
        ctx.cancelFeedFollow?.();
        sandbox.advanceTimersByTime(80);
        assert.equal(floatCalls, 0, 'pending float timer must be cancellable via ctx.cancelFeedFollow (restore)');
    });

    await runTest('auto-sync: play before setFloatingSession -> no TypeError on 80ms callback (auto-sync.js:51)', () => {
        const sandbox = createSandbox();
        const { autoSync, ctx, makeVideo } = setupAutoSync(sandbox);
        autoSync.bindEvents();
        sandbox.dispatchEvent({ type: 'play', target: makeVideo() });
        assert.doesNotThrow(() => sandbox.advanceTimersByTime(80));
        assert.equal(ctx.cleanup.length > 0, true);
    });

    await runTest('auto-sync: 80ms timeout tracked in cleanup -> callback does not outlive destroy (auto-sync.js:86)', () => {
        const sandbox = createSandbox();
        const { autoSync, ctx, makeVideo } = setupAutoSync(sandbox);
        let floatCalls = 0;
        autoSync.setFloatingSession({ float: () => floatCalls++ });
        autoSync.bindEvents();
        sandbox.dispatchEvent({ type: 'play', target: makeVideo() });
        for (const fn of [...ctx.cleanup]) fn();
        sandbox.advanceTimersByTime(80);
        assert.equal(floatCalls, 0, 'pending sync callback must be cancelled by cleanup');
    });

    await runTest('detector: music.youtube.com.evil.com does not get music-host bypass (detector.js:73)', () => {
        const sandbox = createSandbox('https://music.youtube.com.evil.com/watch');
        const { isDetectableVideo } = sandbox.GestureExtension.videoFloating.media.detector;
        const video = {
            isConnected: true,
            tagName: 'VIDEO',
            currentSrc: '',
            src: '',
            srcObject: null,
            getAttribute: () => '',
            querySelector: () => null,
            readyState: 0,
            videoWidth: 0,
            videoHeight: 0,
            duration: NaN,
            currentTime: 0,
            paused: true
        };
        assert.equal(isDetectableVideo(video), false);
    });

    await runTest('detector: non-string srcObject is not a source candidate (detector.js:173)', () => {
        const sandbox = createSandbox();
        const { getVideoSourceCandidate } = sandbox.GestureExtension.videoFloating.media.detector;
        const video = {
            currentSrc: '',
            srcObject: { fakeStream: true },
            src: '',
            getAttribute: () => '',
            dataset: {},
            querySelector: () => null
        };
        assert.equal(getVideoSourceCandidate(video), '');
    });

    await runTest('presentation: reset clears opacity set while floating (video-presentation-helper.js:15)', () => {
        const sandbox = createSandbox();
        const { restoreVideoPresentation } = sandbox.GestureExtension.videoFloating.presentationHelper;
        const video = { style: { opacity: '1', width: '300px' }, classList: { remove() {} } };
        restoreVideoPresentation(video);
        assert.equal(video.style.opacity, '');
        assert.equal(video.style.width, '');
    });

    await runTest('lifecycle: restore posts destroy-hls only when session attached HLS (video-lifecycle.js:199)', () => {
        const sandbox = createSandbox();
        const { lifecycle, posted } = setupLifecycle(sandbox);
        const video = makeLifecycleVideo({
            src: '',
            currentSrc: '',
            srcObject: null,
            dataset: { source: 'https://example.com/clip.m3u8' }
        });
        lifecycle.activateCurrentVideo(video);
        assert.equal(posted.some((m) => m.type === 'fvp-page-attach-hls'), true);
        lifecycle.restore();
        assert.equal(posted.filter((m) => m.type === 'fvp-page-destroy-hls').length, 1);
        lifecycle.restore();
        assert.equal(posted.filter((m) => m.type === 'fvp-page-destroy-hls').length, 1, 'second restore must not re-post destroy');
    });

    await runTest('lifecycle: restore without attached HLS does not post destroy-hls (video-lifecycle.js:199)', () => {
        const sandbox = createSandbox();
        const { lifecycle, posted } = setupLifecycle(sandbox);
        const video = makeLifecycleVideo();
        lifecycle.activateCurrentVideo(video);
        lifecycle.restore();
        assert.equal(posted.some((m) => m.type === 'fvp-page-destroy-hls'), false);
    });
};
