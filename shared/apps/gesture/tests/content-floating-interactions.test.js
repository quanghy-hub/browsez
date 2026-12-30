// Tương tác trong content script của video-floating: touch seek, cuộn ngang/phím mũi tên,
// auto-sync khi cuộn feed, format thời gian, kéo icon và resize khung nổi.
const { createSandbox, load, wait, FakeElement } = require('./content-helpers.js');

module.exports = async ({ runTest, assert }) => {
    await runTest('videoFloating touch seek: vuốt ngoài khung video đang phát không bị chiếm (carousel)', () => {
        const sandbox = createSandbox();
        load(sandbox, 'content/video-floating/constants.js');
        load(sandbox, 'content/video-floating/core/utils.js');
        const { videoFloating } = sandbox.GestureExtension;
        videoFloating.core.config = {
            TOUCH_SWITCH_VIDEO_EVENT: 'fvp-touch-switch-video',
            isFeatureEnabled: () => true,
            isBackgroundSeekExcluded: () => false,
            getFeatureConfig: () => ({ ...videoFloating.DEFAULT_VIDEO_FLOATING_CONFIG, throttle: 0 })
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
        sandbox.document.querySelector = (sel) => (sel === 'video, audio' ? video : null);
        sandbox.document.querySelectorAll = (sel) => (sel === 'video, audio' ? [video] : []);
        const seek = videoFloating.interactions.createTouchSwipeSeek(
            {
                isFloatingGestureBlockedTarget: () => false,
                getVideoAtPoint: () => null,
                getVideo: () => video,
                getFloatingActiveVideo: () => null,
                getFloatedIframeSeekBridge: () => null
            },
            { showSeekNotice() {} }
        );
        seek.install();
        const swipe = (y) => {
            let prevented = 0;
            const touchEvent = (x) => ({
                touches: [{ clientX: x, clientY: y }],
                cancelable: true,
                preventDefault: () => prevented++,
                stopPropagation() {}
            });
            sandbox.document.emit('touchstart', touchEvent(100));
            sandbox.document.emit('touchmove', touchEvent(220));
            sandbox.document.emit('touchend', { touches: [], cancelable: true, preventDefault() {}, stopPropagation() {} });
            return prevented;
        };

        assert.equal(swipe(100), 0, 'swipe above the video must keep its default (carousel) behaviour');
        assert.equal(video.currentTime, 10);
        assert.ok(swipe(600) > 0, 'swipe on the video still seeks');
        assert.notEqual(video.currentTime, 10);
    });

    await runTest('videoFloating touch seek: vuốt dọc chỉ chuyển video khi đang nổi, iframe nhúng thường thì không', () => {
        const setup = ({ floated }) => {
            const sandbox = createSandbox();
            load(sandbox, 'content/video-floating/constants.js');
            load(sandbox, 'content/video-floating/core/utils.js');
            const { videoFloating } = sandbox.GestureExtension;
            videoFloating.core.config = {
                TOUCH_SWITCH_VIDEO_EVENT: 'fvp-touch-switch-video',
                isFeatureEnabled: () => true,
                isBackgroundSeekExcluded: () => false,
                getFeatureConfig: () => ({ ...videoFloating.DEFAULT_VIDEO_FLOATING_CONFIG, throttle: 0 })
            };
            videoFloating.interactions = {};
            // Embedded frame: window is not top. iframe-mode adds the floated class only when floated.
            sandbox.top = {};
            if (floated) sandbox.document.documentElement.classList.add('fvp-iframe-floating');
            load(sandbox, 'content/video-floating/interactions/touch-swipe-seek.js');
            const video = {
                tagName: 'VIDEO',
                isConnected: true,
                paused: false,
                currentTime: 10,
                duration: 100,
                getBoundingClientRect: () => ({ left: 0, top: 500, right: 400, bottom: 725, width: 400, height: 225 })
            };
            sandbox.document.querySelector = (sel) => (sel === 'video, audio' ? video : null);
            sandbox.document.querySelectorAll = (sel) => (sel === 'video, audio' ? [video] : []);
            const seek = videoFloating.interactions.createTouchSwipeSeek(
                {
                    isFloatingGestureBlockedTarget: () => false,
                    getVideoAtPoint: () => video,
                    getVideo: () => video,
                    getFloatingActiveVideo: () => null,
                    getFloatedIframeSeekBridge: () => null
                },
                { showSeekNotice() {} }
            );
            seek.install();
            const switched = [];
            sandbox.addEventListener('fvp-touch-switch-video', (event) => switched.push(event.detail));
            return { sandbox, switched };
        };
        const verticalSwipe = (sandbox) => {
            const touch = (clientX, clientY) => ({
                touches: [{ clientX, clientY }],
                cancelable: true,
                preventDefault() {},
                stopPropagation() {}
            });
            sandbox.document.emit('touchstart', touch(200, 600));
            sandbox.document.emit('touchmove', touch(200, 540));
            sandbox.document.emit('touchend', { touches: [], cancelable: true, preventDefault() {}, stopPropagation() {} });
        };

        const embedded = setup({ floated: false });
        verticalSwipe(embedded.sandbox);
        assert.deepEqual(embedded.switched, [], 'embedded iframe: vertical swipe must not switch videos');

        const floated = setup({ floated: true });
        verticalSwipe(floated.sandbox);
        assert.deepEqual(floated.switched, [1], 'floated iframe keeps vertical switching (primitive detail)');

        // touchstart never cancels, so it can be passive; move/end attach lazily (non-passive) only during an active swipe.
        assert.equal(embedded.sandbox.document.listeners.touchstart[0].passive, true);
        assert.equal((embedded.sandbox.document.listeners.touchmove || []).length, 0, 'touchmove must detach after touchend');
        embedded.sandbox.document.emit('touchstart', {
            touches: [{ clientX: 200, clientY: 600 }],
            cancelable: true,
            preventDefault() {},
            stopPropagation() {}
        });
        assert.equal(embedded.sandbox.document.listeners.touchmove[0].passive, false);
        assert.equal(embedded.sandbox.document.listeners.touchend[0].passive, false);
        embedded.sandbox.document.emit('touchend', { touches: [], cancelable: true, preventDefault() {}, stopPropagation() {} });
        assert.equal((embedded.sandbox.document.listeners.touchmove || []).length, 0, 'touchmove must detach again after touchend');
    });

    await runTest('videoFloating touch seek: audio đang tạm dừng không chiếm vuốt ngang, audio đang phát thì vẫn tua', () => {
        const sandbox = createSandbox();
        load(sandbox, 'content/video-floating/constants.js');
        load(sandbox, 'content/video-floating/core/utils.js');
        const { videoFloating } = sandbox.GestureExtension;
        videoFloating.core.config = {
            TOUCH_SWITCH_VIDEO_EVENT: 'fvp-touch-switch-video',
            isFeatureEnabled: () => true,
            isBackgroundSeekExcluded: () => false,
            getFeatureConfig: () => ({ ...videoFloating.DEFAULT_VIDEO_FLOATING_CONFIG, throttle: 0 })
        };
        videoFloating.interactions = {};
        load(sandbox, 'content/video-floating/interactions/touch-swipe-seek.js');
        const audio = {
            tagName: 'AUDIO',
            isConnected: true,
            paused: true,
            currentTime: 10,
            duration: 100,
            getBoundingClientRect: () => ({})
        };
        sandbox.document.querySelector = (sel) => (sel === 'video, audio' ? audio : null);
        sandbox.document.querySelectorAll = (sel) => (sel === 'video, audio' ? [audio] : []);
        const seek = videoFloating.interactions.createTouchSwipeSeek(
            {
                isFloatingGestureBlockedTarget: () => false,
                getVideoAtPoint: () => null,
                getVideo: () => audio,
                getFloatingActiveVideo: () => null,
                getFloatedIframeSeekBridge: () => null
            },
            { showSeekNotice() {} }
        );
        seek.install();
        let prevented = 0;
        const touch = (x) => ({
            touches: [{ clientX: x, clientY: 300 }],
            cancelable: true,
            preventDefault: () => prevented++,
            stopPropagation() {}
        });
        const swipe = () => {
            sandbox.document.emit('touchstart', touch(100));
            sandbox.document.emit('touchmove', touch(220));
            sandbox.document.emit('touchend', { touches: [], cancelable: true, preventDefault() {}, stopPropagation() {} });
        };

        swipe();
        assert.equal(prevented, 0, 'paused audio must not take a horizontal swipe meant for a carousel');
        assert.equal(audio.currentTime, 10);

        audio.paused = false;
        swipe();
        assert.ok(prevented > 0, 'playing audio still takes the swipe');
        assert.notEqual(audio.currentTime, 10);
    });

    await runTest('videoFloating touch seek: bỏ qua hit-test và getVideo trên trang không có media hoặc media đang tạm dừng', () => {
        const sandbox = createSandbox();
        load(sandbox, 'content/video-floating/constants.js');
        load(sandbox, 'content/video-floating/core/utils.js');
        const { videoFloating } = sandbox.GestureExtension;
        videoFloating.core.config = {
            TOUCH_SWITCH_VIDEO_EVENT: 'fvp-touch-switch-video',
            isFeatureEnabled: () => true,
            isBackgroundSeekExcluded: () => false,
            getFeatureConfig: () => ({ ...videoFloating.DEFAULT_VIDEO_FLOATING_CONFIG, throttle: 0 })
        };
        videoFloating.interactions = {};
        load(sandbox, 'content/video-floating/interactions/touch-swipe-seek.js');
        let atPointCalls = 0;
        let getVideoCalls = 0;
        const pausedVideo = { tagName: 'VIDEO', isConnected: true, paused: true, currentTime: 0, duration: 100 };
        let media = [];
        sandbox.document.getElementsByTagName = (tag) => (tag === 'video' ? media : []);
        const seek = videoFloating.interactions.createTouchSwipeSeek(
            {
                isFloatingGestureBlockedTarget: () => false,
                getVideoAtPoint: () => {
                    atPointCalls += 1;
                    return null;
                },
                getVideo: () => {
                    getVideoCalls += 1;
                    return pausedVideo;
                },
                getFloatingActiveVideo: () => null,
                getFloatedIframeSeekBridge: () => null
            },
            { showSeekNotice() {} }
        );
        seek.install();
        const touchStart = () =>
            sandbox.document.emit('touchstart', {
                touches: [{ clientX: 5, clientY: 200 }],
                cancelable: true,
                preventDefault() {},
                stopPropagation() {}
            });

        touchStart();
        assert.equal(atPointCalls, 0, 'no media: must skip getVideoAtPoint on touchstart');
        assert.equal(getVideoCalls, 0, 'no media: must skip getVideo on touchstart');

        media = [pausedVideo];
        touchStart();
        assert.equal(atPointCalls, 1, 'paused video present: checks pointer target');
        assert.equal(getVideoCalls, 0, 'only paused video: must skip getVideo priority scoring');
    });

    await runTest('videoFloating seek: cuộn ngang/phím mũi tên ngoài khung video không tua video ở chỗ khác trên trang', () => {
        const sandbox = createSandbox({ innerWidth: 1200, innerHeight: 800 });
        load(sandbox, 'content/video-floating/constants.js');
        load(sandbox, 'content/video-floating/core/utils.js');
        const { videoFloating } = sandbox.GestureExtension;
        videoFloating.core.config = {
            isFeatureEnabled: () => true,
            isBackgroundSeekExcluded: () => false,
            getFeatureConfig: () => ({ ...videoFloating.DEFAULT_VIDEO_FLOATING_CONFIG })
        };
        videoFloating.interactions = {};
        const video = new FakeElement('video');
        Object.assign(video, { duration: 100, currentTime: 10, paused: false });
        video.rect = { left: 0, top: 0, right: 400, bottom: 225, width: 400, height: 225 };
        const table = new FakeElement('div');
        table.rect = { left: 0, top: 500, right: 400, bottom: 600, width: 400, height: 100 };
        // Ancestors in the hit-test stack contain the video, as <main>/<body>/<html> do on real pages.
        const main = new FakeElement('main');
        const { body, documentElement: html } = sandbox.document;
        [main, body, html].forEach((node) => {
            node.querySelector = () => video;
        });
        sandbox.document.elementsFromPoint = (x, y) => (y < 225 ? [video, main, body, html] : [table, main, body, html]);
        videoFloating.media = {
            detector: {
                isDetectableVideo: () => true,
                getDirectVideoSequence: () => [video],
                getDirectVideos: () => [video],
                getFullscreenMedia: () => null
            }
        };
        load(sandbox, 'content/video-floating/interactions/video-target-finder.js');
        load(sandbox, 'content/video-floating/interactions/wheel-keyboard-seek.js');
        const finder = videoFloating.interactions.createVideoTargetFinder();
        assert.equal(finder.getVideoAtPoint(100, 550), null, 'a point over the table is not over the video');
        assert.equal(finder.getVideoAtPoint(100, 100), video);

        videoFloating.interactions.createWheelKeyboardSeek(finder, { showSeekNotice() {} }).install();
        const input = (type, init) => {
            let prevented = 0;
            const event = {
                cancelable: true,
                preventDefault: () => prevented++,
                stopPropagation() {},
                stopImmediatePropagation() {},
                ...init
            };
            if (type === 'keydown') sandbox.document.emit(type, event);
            else sandbox.emit(type, event);
            return prevented;
        };
        assert.equal(input('wheel', { deltaX: 40, deltaY: 0, clientX: 100, clientY: 550, target: table }), 0, 'the table keeps scrolling');
        assert.equal(video.currentTime, 10);
        input('pointermove', { clientX: 100, clientY: 550 });
        assert.equal(input('keydown', { key: 'ArrowRight', target: table }), 0, 'arrow keys stay with the page');
        assert.equal(video.currentTime, 10);

        assert.equal(input('wheel', { deltaX: 40, deltaY: 0, clientX: 100, clientY: 100, target: video }), 1);
        assert.notEqual(video.currentTime, 10, 'a horizontal scroll over the video still seeks it');
    });

    await runTest('auto-sync: clip tự phát khi cuộn feed không thay video đang nổi, video người dùng bấm phát thì có', async () => {
        const activation = { isActive: false };
        const sandbox = createSandbox({
            HTMLVideoElement: FakeElement,
            navigator: { userActivation: activation },
            performance: { now: () => 10000 }
        });
        load(sandbox, 'content/video-floating/constants.js');
        load(sandbox, 'content/video-floating/core/utils.js');
        const { videoFloating } = sandbox.GestureExtension;
        videoFloating.core.config = { isFeatureEnabled: () => true };
        videoFloating.media = {
            detector: {
                getDirectVideos: () => [],
                isDetectableVideo: () => true,
                isVideoActivelyPlaying: () => true,
                isVideoAutoSyncCandidate: () => true
            }
        };
        load(sandbox, 'content/video-floating/media/auto-sync.js');
        const ctx = { curVid: new FakeElement('video'), box: { style: { display: 'flex' } }, state: {}, cleanup: [] };
        const autoSync = videoFloating.media.createAutoSync(ctx);
        const floated = [];
        autoSync.setFloatingSession({ float: (video) => floated.push(video) });
        autoSync.bindEvents();
        const feedClip = new FakeElement('video');

        sandbox.emit('play', { target: feedClip });
        await wait(120);
        assert.equal(floated.length, 0, 'autoplay without user activation does not take over the floating box');

        activation.isActive = true;
        sandbox.emit('play', { target: feedClip });
        await wait(120);
        assert.equal(floated.length, 1, 'a video the user started is followed');
    });

    await runTest('videoFloating formatTime: m:ss, h:mm:ss từ 1 giờ, live/không rõ thời lượng là 0:00', () => {
        const sandbox = createSandbox();
        load(sandbox, 'content/video-floating/constants.js');
        load(sandbox, 'content/video-floating/core/utils.js');
        const { formatTime } = sandbox.GestureExtension.videoFloating.core.utils;
        assert.equal(formatTime(0), '0:00');
        assert.equal(formatTime(65.9), '1:05');
        assert.equal(formatTime(3725), '1:02:05');
        assert.equal(formatTime(Infinity), '0:00');
        assert.equal(formatTime(NaN), '0:00');
    });

    await runTest('floating icon: kéo theo listener cấp window, bỏ qua pointermove lạc (buttons=0) của Firefox', () => {
        const sandbox = createSandbox({ innerWidth: 1200, innerHeight: 800 });
        load(sandbox, 'shared/viewport-core.js');
        load(sandbox, 'shared/floating-utils.js');
        load(sandbox, 'shared/floating-behavior.js');
        const { shared } = sandbox.GestureExtension;
        shared.floatingCore = { ...shared.floatingUtils, ...shared.floatingBehavior };
        load(sandbox, 'content/video-floating/constants.js');
        load(sandbox, 'content/video-floating/core/utils.js');
        const { videoFloating } = sandbox.GestureExtension;
        const saves = [];
        videoFloating.core.config = { iconPosStorage: { save: (left, top) => saves.push([left, top]) } };
        videoFloating.interactions = {};
        load(sandbox, 'content/video-floating/interactions/icon.js');
        const icon = new FakeElement('button');
        // Coherent fake: a fixed element rendered at left/top 100 has rect.left/top 100 too.
        Object.assign(icon, { offsetLeft: 100, offsetTop: 100, getBoundingClientRect: () => ({ left: 100, top: 100, width: 46, height: 46 }) });
        const ctx = {
            iconRef: {
                element: icon,
                setPosition: (left, top) => Object.assign(icon.style, { left: `${left}px`, top: `${top}px` })
            },
            menuRef: { hide() {} },
            state: {},
            cleanup: []
        };
        let floats = 0;
        videoFloating.interactions
            .createIconHandler(ctx, { floatFirstAvailableMedia: () => floats++, openMenuAtAnchor() {} }, { resetIdle() {} })
            .setupIconGestures();

        icon.emit('pointerdown', { button: 0, pointerId: 1, pointerType: 'mouse', clientX: 120, clientY: 120 });
        sandbox.emit('pointermove', { pointerId: 1, buttons: 0, clientX: 0, clientY: 0 });
        assert.equal(icon.style.left, undefined, 'a stray move with no button held is ignored');
        sandbox.emit('pointermove', { pointerId: 1, buttons: 1, clientX: 220, clientY: 170 });
        assert.equal(icon.style.left, '200px', 'moves are followed at window level (over a player iframe too)');
        assert.equal(icon.style.top, '150px');
        sandbox.emit('pointerup', { pointerId: 1, buttons: 0, clientX: 220, clientY: 170 });
        assert.equal(saves.length, 1, 'the new position is saved on release');
        assert.equal(ctx.state.iconUserDragged, true, 'a real drag marks iconUserDragged so a late async position load cannot yank the icon back');
        assert.equal(floats, 0, 'a drag is not a tap');
        ctx.cleanup.forEach((fn) => fn());
    });

    await runTest('floating icon: drag origin comes from getBoundingClientRect, not offsetLeft (fixed elements report offsetParent null)', () => {
        const sandbox = createSandbox({ innerWidth: 1200, innerHeight: 800 });
        load(sandbox, 'shared/viewport-core.js');
        load(sandbox, 'shared/floating-utils.js');
        load(sandbox, 'shared/floating-behavior.js');
        const { shared } = sandbox.GestureExtension;
        shared.floatingCore = { ...shared.floatingUtils, ...shared.floatingBehavior };
        load(sandbox, 'content/video-floating/constants.js');
        load(sandbox, 'content/video-floating/core/utils.js');
        const { videoFloating } = sandbox.GestureExtension;
        const saves = [];
        videoFloating.core.config = { iconPosStorage: { save: (left, top) => saves.push([left, top]) } };
        videoFloating.interactions = {};
        load(sandbox, 'content/video-floating/interactions/icon.js');
        const icon = new FakeElement('button');
        // A position:fixed icon's offsetLeft/Top do not track style.left/top (offsetParent is null);
        // the true viewport position is only visible via getBoundingClientRect.
        Object.assign(icon, { offsetLeft: 0, offsetTop: 0, getBoundingClientRect: () => ({ left: 300, top: 150, width: 46, height: 46 }) });
        const ctx = {
            iconRef: {
                element: icon,
                setPosition: (left, top) => Object.assign(icon.style, { left: `${left}px`, top: `${top}px` })
            },
            menuRef: { hide() {} },
            state: {},
            cleanup: []
        };
        videoFloating.interactions
            .createIconHandler(ctx, { floatFirstAvailableMedia() {}, openMenuAtAnchor() {} }, { resetIdle() {} })
            .setupIconGestures();

        icon.emit('pointerdown', { button: 0, pointerId: 1, pointerType: 'mouse', clientX: 310, clientY: 160 });
        sandbox.emit('pointermove', { pointerId: 1, buttons: 1, clientX: 360, clientY: 190 });
        assert.equal(icon.style.left, '350px', 'first move continues from the rect position (300+50), not from offsetLeft 0');
        assert.equal(icon.style.top, '180px', 'first move continues from the rect position (150+30), not from offsetTop 0');
        sandbox.emit('pointerup', { pointerId: 1, buttons: 0, clientX: 360, clientY: 190 });
        assert.deepEqual(saves, [['350px', '180px']], 'the saved position is where the icon was actually dropped');
        ctx.cleanup.forEach((fn) => fn());
    });

    await runTest('floating icon shell: seeded at the default position synchronously, late load never overrides a user drag and is clamped', async () => {
        const makeShellEnv = (loadImpl) => {
            const sandbox = createSandbox({ innerWidth: 1200, innerHeight: 800 });
            load(sandbox, 'content/video-floating/constants.js');
            const { videoFloating } = sandbox.GestureExtension;
            const calls = [];
            const iconElement = new FakeElement('button');
            sandbox.GestureExtension.shared.floatingCore = {
                createTriggerElement: () => ({
                    element: iconElement,
                    setPosition: (left, top) => calls.push([left, top]),
                    setOpacity() {},
                    show() {},
                    hide() {}
                }),
                createPanelRoot: () => ({ element: new FakeElement('div'), hide() {} }),
                clampFixedPosition: ({ left, top }) => ({ left: Math.min(left, 900), top: Math.min(top, 700) })
            };
            videoFloating.core = videoFloating.core || {};
            videoFloating.core.utils = { elHtml: (tag) => new FakeElement(tag), $: () => null };
            videoFloating.core.config = {
                iconPosStorage: { load: loadImpl, save() {} },
                defaultIconPos: { left: 56, top: 200 },
                ensureLayoutReady() {}
            };
            load(sandbox, 'content/video-floating/ui/shell.js');
            const ctx = { state: {}, cleanup: [] };
            const shell = videoFloating.ui.createShell(ctx);
            return { ctx, shell, calls };
        };

        // Load still pending: the icon must already sit at the default position (no static-pos flash).
        let resolveLoad;
        const pending = makeShellEnv(() => new Promise((resolve) => { resolveLoad = resolve; }));
        pending.shell.ensureInitialized('<svg class="fvp-menu-icon-svg"></svg>');
        assert.deepEqual(pending.calls, [[56, 200]], 'default position is applied synchronously at create, before the async load');

        // User dragged while the load was in flight: the late resolution must not yank it back.
        pending.ctx.state.iconUserDragged = true;
        resolveLoad({ left: 300, top: 300 });
        await wait(10);
        assert.deepEqual(pending.calls, [[56, 200]], 'late load does not override a user-dragged icon');

        // No drag: the loaded position applies, clamped into the viewport.
        const loaded = makeShellEnv(async () => ({ left: '5000px', top: 40 }));
        loaded.shell.ensureInitialized('<svg class="fvp-menu-icon-svg"></svg>');
        await wait(10);
        assert.deepEqual(loaded.calls, [[56, 200], [900, 40]], 'loaded position applies clamped once storage resolves');
    });

    await runTest('floating drag: click bàn phím (.click()/detail=0) vẫn gọi onClick, click chuột không gọi trùng qua đường pointerup', () => {
        const sandbox = createSandbox({ innerWidth: 1200, innerHeight: 800 });
        load(sandbox, 'shared/viewport-core.js');
        load(sandbox, 'shared/floating-utils.js');
        load(sandbox, 'shared/floating-behavior.js');
        const behavior = sandbox.GestureExtension.shared.floatingBehavior;
        const button = new FakeElement('button');
        let clicks = 0;
        const unbind = behavior.bindDragBehavior({
            target: button,
            getInitialPosition: () => ({ left: 10, top: 20 }),
            onClick: () => clicks++
        });

        button.emit('click', { detail: 0, target: button });
        assert.equal(clicks, 1, 'click từ Enter/Space (detail=0) mở panel như click chuột');
        button.emit('click', { detail: 1, target: button });
        assert.equal(clicks, 1, 'click chuột (detail>=1) đã xử lý qua pointerup, không gọi trùng');
        button.emit('pointerdown', { button: 0, pointerId: 1, clientX: 15, clientY: 25 });
        sandbox.emit('pointerup', { pointerId: 1, buttons: 0, clientX: 15, clientY: 25 });
        assert.equal(clicks, 2, 'click chuột thường vẫn qua pointerup');
        unbind();
        button.emit('click', { detail: 0, target: button });
        assert.equal(clicks, 2, 'sau khi unbind, click bàn phím không còn gọi onClick');
    });

    await runTest('floating box: resize không dính chuột, bỏ qua pointermove lạc (buttons=0) của Firefox', () => {
        const sandbox = createSandbox({ innerHeight: 800 });
        sandbox.GestureExtension.shared.touchCore = {
            getPrimaryPoint: (event) => ({ x: event.clientX, y: event.clientY }),
            isTouchLikeEvent: () => false
        };
        load(sandbox, 'content/video-floating/core/utils.js');
        load(sandbox, 'content/video-floating/interactions/drag-resize.js');
        const { videoFloating } = sandbox.GestureExtension;
        const box = new FakeElement('div');
        Object.assign(box, { offsetLeft: 100, offsetTop: 100, offsetWidth: 400, offsetHeight: 300 });
        const ctx = { box, state: {} };
        let persisted = 0;
        const handler = videoFloating.interactions.createDragResizeHandler(
            ctx,
            {
                clampBoxPosition: (rect) => rect,
                updateLeftPanelLayout() {},
                getBoxViewportInsets: () => ({ vertical: 0 }),
                getMaxBoxWidth: () => 2000,
                persistCurrentBoxLayout: () => persisted++
            },
            { resetIdle() {} }
        );
        const handle = new FakeElement('div');

        handler.beginBoxInteraction({ button: 0, pointerId: 1, clientX: 500, clientY: 400, currentTarget: handle }, 'resize', 'br');
        assert.ok(box.classList.contains('fvp-box-interacting'), 'the floated iframe is made inert while resizing');
        // Moves arrive at window level once the pointer is over the player, not at the handle.
        sandbox.emit('pointermove', { pointerId: 1, buttons: 0, clientX: 0, clientY: 0 });
        assert.equal(box.style.width, undefined, 'a stray move with no button held is ignored');
        sandbox.emit('pointermove', { pointerId: 1, buttons: 1, clientX: 560, clientY: 440 });
        assert.equal(box.style.width, '460px');
        assert.equal(box.style.height, '340px');

        sandbox.emit('pointerup', { pointerId: 1, buttons: 0, clientX: 560, clientY: 440 });
        assert.equal(persisted, 1, 'the new size is saved on release');
        assert.ok(!box.classList.contains('fvp-box-interacting'));
        assert.equal((sandbox.listeners.pointermove || []).length, 0, 'window listeners are removed');
        sandbox.emit('pointermove', { pointerId: 1, buttons: 1, clientX: 700, clientY: 600 });
        assert.equal(box.style.width, '460px', 'after release the box no longer follows the mouse');
    });
};
