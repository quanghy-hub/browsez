// Kênh lệnh giữa top-frame và iframe player đang nổi: controller chỉ gửi qua kênh
// extension, moveBefore giữ player không tải lại, relay của background, và fit/xoay khung.
const { createSandbox, load, installFakeChrome, TOP_KEY, PLAYER_KEY, FakeElement } = require('./content-helpers.js');

module.exports = async ({ runTest, assert }) => {
    await runTest('floating iframe: controller chỉ gửi lệnh qua kênh extension tới key player đã báo, lọc state theo root và kiểu', () => {
        // Collaborators the top-frame controller only wires up; none of them is used by the paths under test.
        const stub = () =>
            new Proxy(function () {}, { get: (_, key) => (key === 'then' ? undefined : stub()), apply: () => stub(), set: () => true });
        const adopted = [];
        const sandbox = createSandbox();
        const fake = installFakeChrome(sandbox);
        sandbox.GestureExtension.videoFloating = {
            core: {
                config: {
                    TOUCH_SWITCH_VIDEO_EVENT: 'fvp-touch-switch',
                    bindStorageListener: stub(),
                    loadCfgAsync() {},
                    isFeatureEnabled: () => true
                }
            },
            ui: stub(),
            media: stub(),
            createFloatingSession: () =>
                new Proxy(
                    { adoptFrameKey: (iframe, key) => adopted.push(key) },
                    { get: (target, key) => (key in target ? target[key] : stub()) }
                ),
            createSeekController: stub(),
            createUiControls: stub(),
            interactions: { createGesturesHandler: stub(), createDragResizeHandler: stub(), createIconHandler: stub() }
        };
        load(sandbox, 'content/video-floating/core/state.js');
        load(sandbox, 'content/video-floating/core/utils.js');
        load(sandbox, 'content/video-floating/frame-channel.js');
        load(sandbox, 'content/video-floating/core/controller.js');
        const { videoFloating } = sandbox.GestureExtension;
        const createContext = videoFloating.core.createContext;
        let ctx = null;
        videoFloating.core.createContext = () => (ctx = createContext());
        videoFloating.createTopFrameController();
        const { seekToRatio } = videoFloating.interactions.floatedIframeSeek;

        const iframe = new FakeElement('iframe');
        iframe.contentWindow = {
            postMessage() {
                throw new Error('commands must never go through postMessage');
            }
        };
        sandbox.document.querySelectorAll = (selector) => (selector === 'iframe' ? [iframe] : []);
        ctx.floatedIframe = iframe;
        seekToRatio(0.5);
        assert.equal(fake.relayed().length, 0, 'nothing is sent before the player announced its key');

        sandbox.emit('message', { source: {}, data: { type: 'fvp-iframe-videos', count: 1, key: 'e'.repeat(32) } });
        assert.equal(adopted.length, 0, 'keys from windows that are not our iframes are ignored');
        sandbox.emit('message', { source: iframe.contentWindow, data: { type: 'fvp-iframe-videos', count: 1, key: PLAYER_KEY } });
        assert.equal(adopted.length, 1);
        assert.equal(adopted[0], PLAYER_KEY, 'the floated player key is handed to the lifecycle');

        ctx.floatedIframeKey = PLAYER_KEY;
        seekToRatio(0.5);
        const [command] = fake.relayed();
        assert.equal(command.payload.to, PLAYER_KEY);
        assert.equal(command.payload.data.kind, 'command');
        assert.equal(command.payload.data.command, 'seek-to-ratio');
        assert.equal(command.payload.data.root, PLAYER_KEY);
        const controllerKey = command.payload.from;
        assert.equal(command.payload.data.replyTo, controllerKey);

        fake.deliver(controllerKey, PLAYER_KEY, { kind: 'state', root: 'e'.repeat(32), state: { duration: 99 } });
        assert.equal(ctx.iframePlaybackState.duration, 0, 'state for another floated frame is ignored');
        fake.deliver(controllerKey, PLAYER_KEY, {
            kind: 'state',
            root: PLAYER_KEY,
            state: { duration: 120, currentTime: 'x', paused: false, fitIdx: 2, volume: Infinity, polluted: 1 }
        });
        assert.equal(ctx.iframePlaybackState.duration, 120);
        assert.equal(ctx.iframePlaybackState.paused, false);
        assert.equal(ctx.iframePlaybackState.currentTime, 0, 'wrongly typed fields are dropped');
        assert.equal(ctx.iframePlaybackState.volume, 1, 'non-finite numbers are dropped');
        assert.equal(ctx.iframePlaybackState.fitIdx, 0, 'presentation stays owned by the top frame');
        assert.equal(ctx.iframePlaybackState.polluted, undefined, 'unknown fields are dropped');
    });

    await runTest('floating iframe: dùng moveBefore để player không tải lại; không có thì chờ key mới sau khi load', () => {
        const sandbox = createSandbox();
        load(sandbox, 'content/video-floating/constants.js');
        load(sandbox, 'content/video-floating/core/state.js');
        load(sandbox, 'content/video-floating/core/utils.js');
        load(sandbox, 'content/video-floating/frame-channel.js');
        load(sandbox, 'content/video-floating/video-presentation-helper.js');
        load(sandbox, 'content/video-floating/iframe-lifecycle.js');
        const { videoFloating } = sandbox.GestureExtension;
        const ctx = videoFloating.core.createContext();
        const wrapper = new FakeElement('div');
        const commands = [];
        const lifecycle = videoFloating.createIframeLifecycle(
            ctx,
            {
                $: (id) => (id === 'fvp-wrapper' ? wrapper : null),
                isFeatureEnabled: () => true,
                ensureInitialized() {},
                postToFloatedIframe: (cmd) => commands.push(cmd)
            },
            { isFloatingShellOpen: () => false, clearWrapper() {}, showFloatingShell() {} },
            { updateVideoOrderUI() {} }
        );
        const page = new FakeElement('div');
        const iframe = new FakeElement('iframe');
        const hellos = [];
        iframe.contentWindow = { postMessage: (message, targetOrigin) => hellos.push([message.type, targetOrigin]) };
        page.appendChild(iframe);
        let moves = 0;
        const withMoveBefore = (node) => {
            node.moveBefore = (child, before) => {
                moves++;
                node.insertBefore(child, before);
            };
        };
        withMoveBefore(wrapper);
        withMoveBefore(page);
        ctx.iframeFrameKeys.set(iframe, PLAYER_KEY);

        lifecycle.floatIframe(iframe, () => {});
        assert.equal(moves, 1, 'the iframe is moved, not removed and re-inserted');
        assert.equal(iframe.parentNode, wrapper);
        assert.equal(page.children[0].className, 'fvp-ph', 'a placeholder keeps its slot in the page');
        assert.equal(ctx.floatedIframeKey, PLAYER_KEY, 'a player that kept its state keeps its key');
        assert.equal(commands[0].command, 'set-floating-active');
        assert.equal(commands[0].reloaded, false, 'no auto-play hack for a player that did not reload');
        assert.equal(hellos[0][0], 'fvp-iframe-hello');

        lifecycle.restoreFloatedIframe({ clearRefs: true });
        assert.equal(iframe.parentNode, page);
        assert.equal(page.children.length, 1, 'the placeholder is gone');
        assert.equal(commands.at(-1).active, false);
        assert.equal(ctx.iframeFrameKeys.get(iframe), PLAYER_KEY, 'the agent survived the round trip, so its key stays valid');

        delete wrapper.moveBefore;
        delete page.moveBefore;
        commands.length = 0;
        lifecycle.floatIframe(iframe, () => {});
        assert.equal(iframe.parentNode, wrapper);
        assert.equal(ctx.floatedIframeKey, '', 'a reloading player is never addressed with its old key');
        assert.equal(commands.length, 0);
        iframe.emit('load');
        assert.equal(hellos.at(-1)[0], 'fvp-iframe-hello', 'the fresh document is asked for its key after load');
        lifecycle.adoptFrameKey(iframe, 'e'.repeat(32));
        assert.equal(commands[0].command, 'set-floating-active');
        assert.equal(commands[0].reloaded, true);
    });

    await runTest('background relay: chỉ chuyển message hợp lệ trong cùng tab, tới đúng frame đã biết', () => {
        const sandbox = createSandbox();
        const fake = installFakeChrome(sandbox);
        load(sandbox, 'background/message-handlers.js');
        const { handleFvpRelay } = sandbox.GestureExtension.background.messageHandlers;
        const tab = { tab: { id: 5 } };

        assert.equal(handleFvpRelay({ to: PLAYER_KEY, from: TOP_KEY, data: {} }, {}).ok, false, 'needs a sender tab');
        assert.equal(handleFvpRelay({ to: 'x', from: TOP_KEY, data: {} }, { ...tab, frameId: 0 }).ok, false, 'needs well-formed keys');
        assert.equal(
            handleFvpRelay({ to: PLAYER_KEY, from: TOP_KEY, data: 'x' }, { ...tab, frameId: 0 }).ok,
            false,
            'needs an object payload'
        );
        assert.equal(fake.tabSends.length, 0);

        // Unknown destination key: dropped silently — never a tab-wide broadcast fallback.
        const dropped = handleFvpRelay({ to: PLAYER_KEY, from: TOP_KEY, data: { kind: 'command' } }, { ...tab, frameId: 0 });
        assert.equal(dropped.ok, true, 'validated message to an unknown frame is accepted-and-dropped');
        assert.equal(fake.tabSends.length, 0, 'no tab broadcast is sent for an unknown frame key');

        handleFvpRelay({ to: TOP_KEY, from: PLAYER_KEY, data: { kind: 'state' } }, { ...tab, frameId: 7 });
        assert.equal(fake.tabSends[0][0], 5, 'delivery stays inside the sender tab');
        assert.equal(fake.tabSends[0][1].type, 'gesture-ext/fvp-relay-deliver');
        assert.equal(fake.tabSends[0][2].frameId, 0, 'replies go straight to the frame that sent the command');
        handleFvpRelay({ to: PLAYER_KEY, from: TOP_KEY, data: { kind: 'command' } }, { ...tab, frameId: 0 });
        assert.equal(fake.tabSends[1][2].frameId, 7, 'later commands go straight to the now-registered player frame');
    });

    await runTest('floating iframe: fit cover/fill và xoay 90° tính từ kích thước video agent báo (không dùng object-fit)', () => {
        const sandbox = createSandbox();
        load(sandbox, 'content/video-floating/constants.js');
        load(sandbox, 'content/video-floating/core/utils.js');
        load(sandbox, 'content/video-floating/ui-controls.js');
        const { videoFloating } = sandbox.GestureExtension;
        const utils = videoFloating.core.utils;
        const wrapper = new FakeElement('div');
        wrapper.rect = { left: 0, top: 0, right: 640, bottom: 360, width: 640, height: 360 };
        const iframe = new FakeElement('iframe');
        const state = { duration: 0, currentTime: 0, fitIdx: 0, zoomIdx: 0, rotationAngle: 0, videoWidth: 1080, videoHeight: 1920 };
        const ctx = { floatedIframe: iframe, curVid: null, state: {}, iframePlaybackState: state };
        const controls = videoFloating.createUiControls(ctx, {
            $: (id) => (id === 'fvp-wrapper' ? wrapper : null),
            el: utils.el,
            formatTime: utils.formatTime,
            getFullscreenEl: () => null,
            postToFloatedIframe() {},
            renderSeekPreview() {}
        });
        // A 9:16 video letterboxed in a 640x360 frame shows 202.5x360.
        controls.syncFloatedIframeUI();
        assert.equal(iframe.style.transform, '');
        state.fitIdx = 1;
        controls.syncFloatedIframeUI();
        assert.equal(iframe.style.transform, `scale(${640 / 202.5})`, 'cover scales the frame until the video fills it');
        assert.equal(iframe.style.objectFit, undefined, 'object-fit does nothing on an iframe and is not used');
        state.fitIdx = 2;
        controls.syncFloatedIframeUI();
        assert.equal(iframe.style.transform, `scale(${640 / 202.5}, 1)`, 'fill stretches on one axis');

        state.fitIdx = 1;
        state.rotationAngle = 90;
        controls.syncFloatedIframeUI();
        assert.ok(iframe.classList.contains('fvp-rotated-side'), 'a quarter turn swaps the frame sides (CSS)');
        assert.equal(iframe.style.transform, 'rotate(90deg)', 'turned sideways, the portrait video already fills the 360x640 box');
        state.rotationAngle = 180;
        controls.syncFloatedIframeUI();
        assert.ok(!iframe.classList.contains('fvp-rotated-side'));
    });

    await runTest('floating iframe: pin key theo WindowProxy bị chặn im lặng trước reload, nhưng mở lại sau sự kiện load', () => {
        const stub = () =>
            new Proxy(function () {}, { get: (_, key) => (key === 'then' ? undefined : stub()), apply: () => stub(), set: () => true });
        const adopted = [];
        const requested = [];
        const warnings = [];
        const sandbox = createSandbox();
        sandbox.console.warn = (...args) => warnings.push(args.join(' '));
        installFakeChrome(sandbox);
        sandbox.GestureExtension.videoFloating = {
            core: {
                config: {
                    TOUCH_SWITCH_VIDEO_EVENT: 'fvp-touch-switch',
                    bindStorageListener: stub(),
                    loadCfgAsync() {},
                    isFeatureEnabled: () => true
                }
            },
            ui: stub(),
            media: stub(),
            createFloatingSession: () =>
                new Proxy(
                    {
                        adoptFrameKey: (_iframe, key) => adopted.push(key),
                        requestFrameKey: (frame) => requested.push(frame)
                    },
                    { get: (target, key) => (key in target ? target[key] : stub()) }
                ),
            createSeekController: stub(),
            createUiControls: stub(),
            interactions: { createGesturesHandler: stub(), createDragResizeHandler: stub(), createIconHandler: stub() }
        };
        load(sandbox, 'content/video-floating/core/state.js');
        load(sandbox, 'content/video-floating/core/utils.js');
        load(sandbox, 'content/video-floating/frame-channel.js');
        load(sandbox, 'content/video-floating/core/controller.js');
        const { videoFloating } = sandbox.GestureExtension;
        const createContext = videoFloating.core.createContext;
        let ctx = null;
        videoFloating.core.createContext = () => (ctx = createContext());
        videoFloating.createTopFrameController();

        const iframe = new FakeElement('iframe');
        // Real browsers reuse the same WindowProxy object across iframe reloads.
        const winProxy = { postMessage() {} };
        iframe.contentWindow = winProxy;
        sandbox.document.querySelectorAll = (selector) => (selector === 'iframe' ? [iframe] : []);
        ctx.floatedIframe = iframe;

        const NEW_KEY = 'f'.repeat(32);
        sandbox.emit('message', { source: winProxy, data: { type: 'fvp-iframe-videos', count: 1, key: PLAYER_KEY } });
        assert.deepEqual(adopted, [PLAYER_KEY]);

        // Differing key before load (forged or early startup) is dropped silently without spamming console.warn.
        sandbox.emit('message', { source: winProxy, data: { type: 'fvp-iframe-videos', count: 1, key: NEW_KEY } });
        assert.deepEqual(adopted, [PLAYER_KEY]);
        assert.equal(ctx.iframeFrameKeys.get(iframe), PLAYER_KEY);
        assert.equal(warnings.length, 0);

        // Untrusted (synthetic) load event must NOT clear the WindowProxy pin.
        sandbox.emit('load', { target: iframe, isTrusted: false });
        assert.deepEqual(requested, []);
        assert.equal(ctx.iframeFrameKeys.get(iframe), PLAYER_KEY);

        // Real reload fires trusted load on the iframe element: pin clears and fresh key from the same WindowProxy is accepted.
        sandbox.emit('load', { target: iframe, isTrusted: true });
        assert.deepEqual(requested, [iframe]);
        assert.equal(ctx.iframeFrameKeys.get(iframe), undefined);
        sandbox.emit('message', { source: winProxy, data: { type: 'fvp-iframe-videos', count: 1, key: NEW_KEY } });
        assert.deepEqual(adopted, [PLAYER_KEY, NEW_KEY]);
        assert.equal(ctx.iframeFrameKeys.get(iframe), NEW_KEY);
        assert.equal(warnings.length, 0);
    });

    await runTest('background relay: chặn array, payload quá lớn, key không phải string; phân vùng theo tab', () => {
        const sandbox = createSandbox();
        installFakeChrome(sandbox);
        load(sandbox, 'background/message-handlers.js');
        const { handleFvpRelay } = sandbox.GestureExtension.background.messageHandlers;
        const tab = { tab: { id: 9 }, frameId: 0 };

        assert.equal(handleFvpRelay([], tab).ok, false);
        assert.equal(handleFvpRelay({ to: PLAYER_KEY, from: TOP_KEY, data: [] }, tab).ok, false);
        assert.equal(handleFvpRelay({ to: PLAYER_KEY, from: TOP_KEY, data: { big: 'a'.repeat(17000) } }, tab).ok, false);
        assert.equal(handleFvpRelay({ to: { toString: () => PLAYER_KEY }, from: TOP_KEY, data: {} }, tab).ok, false);
        assert.equal(handleFvpRelay({ to: PLAYER_KEY, from: TOP_KEY, data: { kind: 'state' } }, tab).ok, true);
    });

    await runTest('video floating: nổi <video> trực tiếp khi đang nổi iframe phải khôi phục iframe thay vì xoá khỏi DOM', () => {
        const sandbox = createSandbox();
        sandbox.requestAnimationFrame = () => 1;
        sandbox.cancelAnimationFrame = () => {};
        load(sandbox, 'content/video-floating/constants.js');
        load(sandbox, 'content/video-floating/core/state.js');
        load(sandbox, 'content/video-floating/core/utils.js');
        load(sandbox, 'content/video-floating/video-presentation-helper.js');
        load(sandbox, 'content/video-floating/video-lifecycle.js');
        const { videoFloating } = sandbox.GestureExtension;
        const ctx = videoFloating.core.createContext();
        const wrapper = new FakeElement('div');
        Object.defineProperty(wrapper, 'childNodes', { get: () => wrapper.children });
        const box = new FakeElement('div');
        box.style.display = 'none';
        ctx.box = box;
        const page = new FakeElement('div');
        const video = new FakeElement('video');
        video.play = async () => {};
        video.pause = () => {};
        page.appendChild(video);
        const iframe = new FakeElement('iframe');
        ctx.floatedIframe = iframe;

        const lifecycle = videoFloating.createVideoLifecycle(
            ctx,
            {
                $: (id) => (id === 'fvp-wrapper' ? wrapper : null),
                isFeatureEnabled: () => true,
                loadLayout: () => null,
                ensureLayoutReady: async () => null,
                formatTime: (s) => String(s),
                applyBoxLayout() {},
                updateLeftPanelLayout() {},
                updateVolUI() {},
                updateSpeedUI() {},
                updatePlaybackOverlayUI() {},
                ensureInitialized() {}
            },
            { getSwitchVideos: () => [video], updateVideoOrderUI() {} }
        );

        const restoreCalls = [];
        const restore = (skipVideo, skipIframe) => {
            restoreCalls.push({ skipVideo: !!skipVideo, skipIframe: !!skipIframe });
            if (!skipIframe) ctx.floatedIframe = null;
        };
        lifecycle.float(video, restore, () => {});
        assert.deepEqual(restoreCalls, [{ skipVideo: false, skipIframe: false }]);
        assert.equal(ctx.floatedIframe, null);
        assert.equal(ctx.curVid, video);
    });
};
