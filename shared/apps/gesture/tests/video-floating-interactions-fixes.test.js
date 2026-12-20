// Regression tests for video-floating interaction review findings:
// realtime touch-seek final apply, seek-controller cleanup, wrapper wheel delegation.
const { createSandbox, load, wait, FakeElement } = require('./content-helpers.js');

module.exports = async ({ runTest, assert }) => {
    await runTest('touch seek realtime: last move inside throttle window is still applied on touchend', () => {
        const sandbox = createSandbox();
        load(sandbox, 'content/video-floating/constants.js');
        load(sandbox, 'content/video-floating/core/utils.js');
        const { videoFloating } = sandbox.GestureExtension;
        videoFloating.core.config = {
            TOUCH_SWITCH_VIDEO_EVENT: 'fvp-touch-switch-video',
            isFeatureEnabled: () => true,
            isBackgroundSeekExcluded: () => false,
            // Large throttle: the move below never passes the realtime gate, so only the
            // final apply on touchend can move currentTime.
            getFeatureConfig: () => ({ ...videoFloating.DEFAULT_VIDEO_FLOATING_CONFIG, realtimePreview: true, throttle: 100000 })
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
        videoFloating.interactions
            .createTouchSwipeSeek(
                {
                    isFloatingGestureBlockedTarget: () => false,
                    getVideoAtPoint: () => video,
                    getVideo: () => video,
                    getFloatingActiveVideo: () => null,
                    getFloatedIframeSeekBridge: () => null
                },
                { showSeekNotice() {} }
            )
            .install();
        const touch = (x, y) => ({ touches: [{ clientX: x, clientY: y }], cancelable: true, preventDefault() {}, stopPropagation() {} });
        sandbox.document.emit('touchstart', touch(100, 600));
        sandbox.document.emit('touchmove', touch(220, 600));
        assert.equal(video.currentTime, 10, 'realtime move inside the throttle window does not seek yet');
        sandbox.document.emit('touchend', { touches: [], cancelable: true, preventDefault() {}, stopPropagation() {} });
        assert.notEqual(video.currentTime, 10, 'touchend applies the clamped final seek even in realtime mode');
        assert.ok(video.currentTime > 10 && video.currentTime <= 100, 'final seek is clamped to duration');
    });

    await runTest('seek-controller: unbind cancels pending RAF and the 400ms end-seek timer', async () => {
        const rafCallbacks = new Map();
        const cancelledRafs = [];
        let nextRafId = 1;
        const sandbox = createSandbox({
            requestAnimationFrame: (fn) => {
                const id = nextRafId++;
                rafCallbacks.set(id, fn);
                return id;
            },
            cancelAnimationFrame: (id) => {
                cancelledRafs.push(id);
                rafCallbacks.delete(id);
            }
        });
        load(sandbox, 'content/video-floating/seek-controller.js');
        const { videoFloating } = sandbox.GestureExtension;
        const seekEl = new FakeElement('input');
        seekEl.value = '5000';
        const timeEl = new FakeElement('div');
        sandbox.document.byId.set('fvp-seek', seekEl);
        sandbox.document.byId.set('fvp-time-display', timeEl);
        const video = { duration: 100, currentTime: 10 };
        const ctx = {
            floatedIframe: null,
            iframePlaybackState: {},
            curVid: video,
            state: {
                seekApplyRaf: 0,
                pendingSeekRatio: null,
                seekPreviewRatio: null,
                lastSeekCommitAt: 0,
                isSeeking: false,
                seekDragActive: false
            }
        };
        const ctrl = videoFloating.createSeekController(ctx, {
            $: (id) => sandbox.document.getElementById(id),
            clamp: (v, lo, hi) => Math.min(hi, Math.max(lo, v)),
            formatTime: () => '0:00',
            postToFloatedIframe: () => {}
        });
        const unbind = ctrl.bind();
        seekEl.emit('input', {});
        assert.ok(ctx.state.seekApplyRaf, 'input schedules a seek RAF');
        const pendingRaf = ctx.state.seekApplyRaf;

        // Schedule the 400ms end-seek timer, then tear down before either fires.
        ctx.state.isSeeking = true;
        ctx.state.seekPreviewRatio = 0.5;
        ctx.state.pendingSeekRatio = null; // isolate the timer: endSeekInteraction would otherwise flush the RAF now
        ctrl.endSeekInteraction();
        unbind();
        assert.ok(cancelledRafs.includes(pendingRaf), 'cleanup cancels the pending seek RAF');

        for (const fn of [...rafCallbacks.values()]) fn();
        assert.equal(video.currentTime, 10, 'a RAF surviving destroy must not seek');
        await wait(450);
        assert.equal(ctx.state.isSeeking, true, 'the 400ms timer surviving destroy must not mutate state');
        assert.equal(ctx.state.seekPreviewRatio, 0.5);
    });

    await runTest('wrapper wheel: below-threshold vertical wheel is not swallowed, switching wheel still is', () => {
        const sandbox = createSandbox({ innerWidth: 1200, innerHeight: 800 });
        load(sandbox, 'content/video-floating/constants.js');
        load(sandbox, 'content/video-floating/core/utils.js');
        const { videoFloating } = sandbox.GestureExtension;
        videoFloating.interactions = {};
        load(sandbox, 'content/video-floating/interactions/wheel-gesture.js');
        load(sandbox, 'content/video-floating/interactions/gestures.js');
        const wrapper = new FakeElement('div');
        sandbox.document.byId.set('fvp-wrapper', wrapper);
        const video = { duration: 100, currentTime: 10 };
        const switches = [];
        const ctx = {
            box: new FakeElement('div'),
            floatedIframe: null,
            iframePlaybackState: null,
            curVid: video,
            state: { isDrag: false, isResize: false, isSeeking: false, seekDragActive: false },
            cleanup: []
        };
        ctx.box.style.display = 'flex';
        videoFloating.interactions
            .createGesturesHandler(
                ctx,
                { switchVid: (dir) => switches.push(dir) },
                { renderSeekPreview() {} },
                { togglePlayback() {} },
                {},
                () => {}
            )
            .setupWrapperGestures();

        const wheelOn = (init) => {
            let prevented = 0;
            let immediateStopped = 0;
            wrapper.emit('wheel', {
                deltaX: 0,
                deltaY: 0,
                target: new FakeElement('div'),
                cancelable: true,
                preventDefault: () => prevented++,
                stopPropagation() {},
                stopImmediatePropagation: () => immediateStopped++,
                ...init
            });
            return { prevented, immediateStopped };
        };

        const small = wheelOn({ deltaY: 5 });
        assert.equal(small.prevented, 0, 'vertical scroll below the switch threshold keeps its default');
        assert.deepEqual(switches, [], 'no switch fires below threshold');
        ctx.cleanup.forEach((fn) => fn());
        ctx.cleanup = [];
        // Fresh setup: the small wheel above seeded the gesture accumulator.
        videoFloating.interactions
            .createGesturesHandler(
                ctx,
                { switchVid: (dir) => switches.push(dir) },
                { renderSeekPreview() {} },
                { togglePlayback() {} },
                {},
                () => {}
            )
            .setupWrapperGestures();
        const big = wheelOn({ deltaY: 200 });
        assert.equal(big.prevented, 1, 'a wheel that actually switches is cancelled');
        assert.deepEqual(switches, [1], 'large vertical wheel still switches video');
    });
};
