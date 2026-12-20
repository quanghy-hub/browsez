// Regression tests for review findings in the iframe video-floating layer:
// config teardown (iframe-mode), session guard + key pinning + count-only child
// reports (iframe-message-bridge), floating-session destroy, manager throttle /
// switch wrap, frame-channel destroy, and iframe-gestures timer/keyboard.
const { createSandbox, load, installFakeChrome, TOP_KEY, FakeElement, FakeStyle, wait } = require('./content-helpers.js');

const CHILD_KEY = 'c'.repeat(32);
const FAKE_KEY = 'f'.repeat(32);
const EVIL_KEY = 'e'.repeat(32);

const loadBridge = (sandbox, { video, ownCount = 1 } = {}) => {
    const parentWindow = { posted: [] };
    parentWindow.postMessage = (message, targetOrigin) => parentWindow.posted.push({ message, targetOrigin });
    sandbox.parent = parentWindow;
    sandbox.top = parentWindow;
    sandbox.document.referrer = 'https://embedder.test/page';
    const fake = installFakeChrome(sandbox);
    load(sandbox, 'content/video-floating/constants.js');
    load(sandbox, 'content/video-floating/core/utils.js');
    load(sandbox, 'content/video-floating/frame-channel.js');
    load(sandbox, 'content/video-floating/iframe-message-bridge.js');
    const { videoFloating } = sandbox.GestureExtension;
    const channel = videoFloating.createFrameChannel();
    const bridge = videoFloating.createIframeMessageBridge({
        videoManager: {
            getCurrentIframeVideo: () => video || null,
            getActiveIframeVideo: () => video || null,
            getOwnVideoCount: () => ownCount,
            switchIframeVideo() {}
        },
        setFloatingActive() {},
        channel
    });
    bridge.install();
    return { parentWindow, fake, channel, bridge, videoFloating };
};

module.exports = async ({ runTest, assert }) => {
    await runTest('iframe-mode: onConfigChange(enabled=false) uninstalls runtime, re-enabling re-installs', () => {
        const parentWindow = { posted: [] };
        parentWindow.postMessage = (message, targetOrigin) => parentWindow.posted.push({ message, targetOrigin });
        const sandbox = createSandbox({ HTMLMediaElement: FakeElement });
        sandbox.parent = parentWindow;
        sandbox.top = parentWindow;
        sandbox.document.referrer = 'https://embedder.test/';
        installFakeChrome(sandbox);
        const video = new FakeElement('video');
        video.style = new FakeStyle({ 'object-fit': 'cover' });
        Object.assign(video, { readyState: 4, duration: 60, currentTime: 1, paused: false, ended: false, videoWidth: 640, videoHeight: 360 });
        video.rect = { left: 0, top: 0, right: 640, bottom: 360, width: 640, height: 360 };
        sandbox.document.querySelectorAll = (selector) => (selector.includes('video') ? [video] : []);
        load(sandbox, 'content/video-floating/constants.js');
        load(sandbox, 'content/video-floating/core/utils.js');
        const { videoFloating } = sandbox.GestureExtension;
        videoFloating.core.config = { TOUCH_SWITCH_VIDEO_EVENT: 'fvp-touch-switch-video' };
        for (const file of [
            'media/detector.js',
            'frame-channel.js',
            'interactions/wheel-gesture.js',
            'iframe-video-manager.js',
            'iframe-message-bridge.js',
            'iframe-gestures.js',
            'iframe-mode.js'
        ]) {
            load(sandbox, `content/video-floating/${file}`);
        }
        const controller = videoFloating.createIframeController();
        const helloReplies = () => {
            parentWindow.posted.length = 0;
            sandbox.emit('message', { source: parentWindow, origin: 'https://embedder.test', data: { type: 'fvp-iframe-hello' } });
            return parentWindow.posted.filter((e) => e.message.type === 'fvp-iframe-videos').length;
        };
        assert.ok(helloReplies() >= 1, 'installed: hello is answered');
        controller.onConfigChange({ videoFloating: { enabled: false } });
        assert.equal(helloReplies(), 0, 'disabled: reporting/message install is torn down');
        controller.onConfigChange({ videoFloating: { enabled: true } });
        assert.ok(helloReplies() >= 1, 're-enabled: runtime is installed again');
        controller.destroy();
    });

    await runTest('iframe-mode: forced contain styles reach videos added after activation', () => {
        const video1 = new FakeElement('video');
        video1.style = new FakeStyle({ 'object-fit': 'cover' });
        Object.assign(video1, { paused: false, duration: 60, currentTime: 5, readyState: 4, videoWidth: 640, videoHeight: 360 });
        video1.rect = { left: 0, top: 0, right: 640, bottom: 360, width: 640, height: 360 };
        const videos = [video1];
        const sandbox = createSandbox({ HTMLMediaElement: FakeElement });
        sandbox.document.querySelectorAll = (selector) => (selector.includes('video') ? [...videos] : []);
        const parentWindow = {
            posted: [],
            postMessage(message) {
                this.posted.push({ message });
            }
        };
        sandbox.parent = parentWindow;
        sandbox.top = parentWindow;
        sandbox.document.referrer = 'https://embedder.test/';
        const fake = installFakeChrome(sandbox);
        load(sandbox, 'content/video-floating/constants.js');
        load(sandbox, 'content/video-floating/core/utils.js');
        sandbox.GestureExtension.videoFloating.core.config = { TOUCH_SWITCH_VIDEO_EVENT: 'fvp-touch-switch-video' };
        for (const file of [
            'media/detector.js',
            'frame-channel.js',
            'interactions/wheel-gesture.js',
            'iframe-video-manager.js',
            'iframe-message-bridge.js',
            'iframe-gestures.js',
            'iframe-mode.js'
        ]) {
            load(sandbox, `content/video-floating/${file}`);
        }
        const controller = sandbox.GestureExtension.videoFloating.createIframeController();
        sandbox.emit('message', {
            source: parentWindow,
            origin: 'https://embedder.test',
            data: { type: 'fvp-iframe-hello' }
        });
        const helloReply = parentWindow.posted.find((e) => e.message?.type === 'fvp-iframe-videos' && e.message.key);
        assert.ok(helloReply?.message?.key, 'the hello reply carries the frame channel key');
        const key = helloReply.message.key;

        fake.deliver(key, TOP_KEY, {
            kind: 'command',
            command: 'set-floating-active',
            active: true,
            replyTo: TOP_KEY,
            root: key
        });
        assert.equal(video1.style.getPropertyValue('object-fit'), 'contain', 'activation forces contain on existing videos');

        const video2 = new FakeElement('video');
        video2.style = new FakeStyle({ 'object-fit': 'cover' });
        Object.assign(video2, { paused: false, duration: 30, currentTime: 1, readyState: 4, videoWidth: 640, videoHeight: 360 });
        video2.rect = { left: 0, top: 0, right: 640, bottom: 360, width: 640, height: 360 };
        videos.push(video2);
        assert.equal(video2.style.getPropertyValue('object-fit'), 'cover', 'a late-added video is untouched until it plays');
        sandbox.emit('play', { target: video2 });
        assert.equal(
            video2.style.getPropertyValue('object-fit'),
            'contain',
            'playing while floating forces contain on the late-added video'
        );

        fake.deliver(key, TOP_KEY, {
            kind: 'command',
            command: 'set-floating-active',
            active: false,
            replyTo: TOP_KEY,
            root: key
        });
        assert.equal(video1.style.getPropertyValue('object-fit'), 'cover', 'deactivation restores saved styles');
        assert.equal(video2.style.getPropertyValue('object-fit'), 'cover', 'deactivation restores the late-added video too');
        controller.destroy();
    });

    await runTest('iframe-mode: mirror target requires same protocol as current page', () => {
        const sandbox = createSandbox();
        load(sandbox, 'content/video-floating/constants.js');
        load(sandbox, 'content/video-floating/iframe-mode.js');
        const { resolveMirrorTarget } = sandbox.GestureExtension.videoFloating.mirrorRecovery;
        assert.equal(
            resolveMirrorTarget({ pageUrl: 'https://a.test/watch/1', canonical: 'http://b.test/watch/1', failed: true }),
            '',
            'https page must not be redirected to an http canonical'
        );
        assert.equal(
            resolveMirrorTarget({ pageUrl: 'https://a.test/watch/1', canonical: 'https://b.test/watch/1', failed: true }),
            'https://b.test/watch/1'
        );
    });

    await runTest('bridge: non-set-floating-active commands rejected without a matching session', async () => {
        const sandbox = createSandbox();
        let pauseCalls = 0;
        const video = { paused: false, muted: false, volume: 1, currentTime: 3, duration: 60, playbackRate: 1, pause: () => pauseCalls++ };
        const { fake, channel } = loadBridge(sandbox, { video });
        fake.deliver(channel.key, TOP_KEY, { kind: 'command', command: 'pause', replyTo: TOP_KEY, root: channel.key });
        assert.equal(pauseCalls, 0, 'pause before set-floating-active is rejected');
        fake.deliver(channel.key, TOP_KEY, { kind: 'command', command: 'set-floating-active', active: true, replyTo: TOP_KEY, root: channel.key });
        fake.deliver(channel.key, EVIL_KEY, { kind: 'command', command: 'pause', replyTo: EVIL_KEY, root: channel.key });
        assert.equal(pauseCalls, 0, 'pause from a different origin than the session is rejected');
        fake.deliver(channel.key, TOP_KEY, { kind: 'command', command: 'pause', replyTo: TOP_KEY, root: channel.key });
        assert.equal(pauseCalls, 1, 'pause from the established session works');
        fake.deliver(channel.key, TOP_KEY, { kind: 'command', command: 'set-floating-active', active: false, replyTo: TOP_KEY, root: channel.key });
        fake.deliver(channel.key, TOP_KEY, { kind: 'command', command: 'pause', replyTo: TOP_KEY, root: channel.key });
        assert.equal(pauseCalls, 1, 'pause after set-floating-active(false) is rejected');
    });

    await runTest('bridge: count-only child reports are kept in totals and do not lose a known key', async () => {
        const sandbox = createSandbox();
        const childWindow = { postMessage() {} };
        const childFrame = new FakeElement('iframe');
        childFrame.contentWindow = childWindow;
        sandbox.document.querySelectorAll = (selector) => (selector === 'iframe' ? [childFrame] : []);
        const { parentWindow, fake, channel, bridge } = loadBridge(sandbox, { video: null, ownCount: 0 });
        const lastCount = () => parentWindow.posted.filter((e) => e.message.type === 'fvp-iframe-videos').at(-1)?.message.count;
        sandbox.emit('message', { source: childWindow, origin: 'https://child.test', data: { type: 'fvp-iframe-videos', count: 2 } });
        bridge.reportVideos({ force: true });
        assert.equal(lastCount(), 2, 'count-only report contributes to getTotalCount');
        sandbox.emit('message', { source: childWindow, origin: 'https://child.test', data: { type: 'fvp-iframe-videos', count: 2, key: CHILD_KEY } });
        sandbox.emit('message', { source: childWindow, origin: 'https://child.test', data: { type: 'fvp-iframe-videos', count: 3 } });
        bridge.reportVideos({ force: true });
        assert.equal(lastCount(), 3, 'later count-only report updates the count');
        fake.deliver(channel.key, TOP_KEY, { kind: 'command', command: 'set-floating-active', active: true, replyTo: TOP_KEY, root: channel.key });
        fake.sent.length = 0;
        fake.deliver(channel.key, TOP_KEY, { kind: 'command', command: 'pause', replyTo: TOP_KEY, root: channel.key });
        assert.ok(fake.relayed().some((m) => m.payload.to === CHILD_KEY), 'known key survives a count-only report and routing works');
    });

    await runTest('bridge: a fake key announced before the session cannot pin out the real agent key', async () => {
        const sandbox = createSandbox();
        const childWindow = { postMessage() {} };
        const childFrame = new FakeElement('iframe');
        childFrame.contentWindow = childWindow;
        sandbox.document.querySelectorAll = (selector) => (selector === 'iframe' ? [childFrame] : []);
        const { fake, channel } = loadBridge(sandbox, { video: null, ownCount: 0 });
        sandbox.emit('message', { source: childWindow, origin: 'https://child.test', data: { type: 'fvp-iframe-videos', count: 1, key: FAKE_KEY } });
        fake.deliver(channel.key, TOP_KEY, { kind: 'command', command: 'set-floating-active', active: true, replyTo: TOP_KEY, root: channel.key });
        fake.sent.length = 0;
        sandbox.emit('message', { source: childWindow, origin: 'https://child.test', data: { type: 'fvp-iframe-videos', count: 1, key: CHILD_KEY } });
        fake.deliver(channel.key, TOP_KEY, { kind: 'command', command: 'pause', replyTo: TOP_KEY, root: channel.key });
        const tos = fake.relayed().map((m) => m.payload.to);
        assert.ok(tos.includes(CHILD_KEY), 'real key announced after session is accepted');
        assert.ok(!tos.includes(FAKE_KEY), 'pre-session fake key does not receive commands');
    });

    await runTest('floating-session: destroy() runs restore path with clearRefs so poll/load listeners are cleared', () => {
        const sandbox = createSandbox();
        const calls = [];
        sandbox.GestureExtension.videoFloating = {
            createVideoCollection: () => ({ getVideos: () => [], updateVideoDetectionUI() {} }),
            createVideoLifecycle: () => ({
                restore: (onSwitch, onIframe) => {
                    calls.push(['video-restore', !!onSwitch, !!onIframe]);
                    onIframe?.({ clearRefs: true });
                },
                float() {},
                applyTransform() {}
            }),
            createIframeLifecycle: () => ({
                restoreFloatedIframe: (opts) => calls.push(['iframe-restore', opts]),
                floatIframe() {},
                adoptFrameKey() {},
                requestFrameKey() {}
            }),
            createVideoSwitcher: () => ({ switchVid() {}, cleanupSwitchTransition() {} })
        };
        load(sandbox, 'content/video-floating/floating-session.js');
        const session = sandbox.GestureExtension.videoFloating.createFloatingSession({}, {});
        assert.equal(typeof session.destroy, 'function', 'session exposes destroy()');
        session.destroy();
        assert.ok(
            calls.some(([name, opts]) => name === 'iframe-restore' && opts && opts.clearRefs === true),
            'destroy clears iframe refs (interval + load listener via restoreFloatedIframe)'
        );
    });

    await runTest('iframe-video-manager: unknown active wraps from -1 and state pushes are throttled', async () => {
        const sandbox = createSandbox();
        const v1 = new FakeElement('video');
        const v2 = new FakeElement('video');
        const v3 = new FakeElement('video');
        const unknown = new FakeElement('video');
        const list = [v1, v2, v3];
        sandbox.GestureExtension.videoFloating = {
            media: {
                detector: {
                    getDirectVideos: () => list,
                    getDirectVideoSequence: () => list,
                    getFullscreenMedia: () => null,
                    isVideoActivelyPlaying: () => false
                }
            }
        };
        load(sandbox, 'content/video-floating/iframe-video-manager.js');
        let pushes = 0;
        const manager = sandbox.GestureExtension.videoFloating.createIframeVideoManager({ onStateChange: () => pushes++ });
        manager.setActiveIframeVideo(unknown);
        manager.switchIframeVideo(1);
        assert.equal(manager.getActiveIframeVideo(), v1, 'next from unknown active selects the first video, not the second');
        manager.setActiveIframeVideo(unknown);
        manager.switchIframeVideo(-1);
        assert.equal(manager.getActiveIframeVideo(), v3, 'prev from unknown active selects the last video');
        manager.setActiveIframeVideo(v1);
        pushes = 0;
        v1.emit('timeupdate');
        v1.emit('timeupdate');
        v1.emit('progress');
        v1.emit('seeking');
        assert.equal(pushes, 1, 'burst of media events coalesces to the leading push');
        await wait(300);
        const afterWindow = pushes;
        v1.emit('timeupdate');
        await wait(300);
        assert.ok(pushes > afterWindow, 'coalesced events produce a trailing push after the throttle window');
        manager.unbindActiveIframeState();
    });

    await runTest('frame-channel: send() is a no-op after destroy()', () => {
        const sandbox = createSandbox();
        const fake = installFakeChrome(sandbox);
        load(sandbox, 'content/video-floating/constants.js');
        load(sandbox, 'content/video-floating/core/utils.js');
        load(sandbox, 'content/video-floating/frame-channel.js');
        const channel = sandbox.GestureExtension.videoFloating.createFrameChannel();
        channel.send(CHILD_KEY, { kind: 'command', command: 'pause' });
        assert.equal(fake.relayed().length, 1);
        channel.destroy();
        channel.send(CHILD_KEY, { kind: 'command', command: 'pause' });
        assert.equal(fake.relayed().length, 1, 'destroyed channel sends nothing');
    });

    await runTest('iframe-gestures: 80ms post-state timer cleared on uninstall; Arrow keys seek/switch while floating', async () => {
        const sandbox = createSandbox();
        load(sandbox, 'content/video-floating/constants.js');
        load(sandbox, 'content/video-floating/core/utils.js');
        const { videoFloating } = sandbox.GestureExtension;
        videoFloating.core.config = { TOUCH_SWITCH_VIDEO_EVENT: 'fvp-touch-switch-video' };
        videoFloating.interactions = { createWheelGesture: () => ({ handle() {}, destroy() {} }) };
        load(sandbox, 'content/video-floating/iframe-gestures.js');
        const video = { currentTime: 10, duration: 100 };
        const switches = [];
        let posts = 0;
        let floating = true;
        const gestures = videoFloating.createIframeGestures({
            videoManager: { getActiveIframeVideo: () => video, switchIframeVideo: (d) => switches.push(d) },
            getFloatingActive: () => floating,
            postIframeState: () => posts++
        });
        const uninstall = gestures.install();
        sandbox.emit('keydown', { key: 'ArrowRight', preventDefault() {} });
        assert.equal(video.currentTime, 20, 'ArrowRight seeks forward while floating');
        sandbox.emit('keydown', { key: 'ArrowLeft', preventDefault() {} });
        assert.equal(video.currentTime, 10, 'ArrowLeft seeks back while floating');
        sandbox.emit('keydown', { key: 'ArrowRight', shiftKey: true, preventDefault() {} });
        assert.deepEqual(switches, [1], 'Shift+ArrowRight switches video');
        floating = false;
        sandbox.emit('keydown', { key: 'ArrowRight', preventDefault() {} });
        assert.equal(video.currentTime, 10, 'keyboard seek is inactive when not floating');
        floating = true;
        posts = 0;
        sandbox.emit('fvp-touch-switch-video', { detail: 1 });
        assert.ok(posts >= 1, 'switch posts state immediately');
        const afterSwitch = posts;
        uninstall();
        sandbox.emit('keydown', { key: 'ArrowRight', preventDefault() {} });
        assert.equal(video.currentTime, 10, 'keyboard handler removed on uninstall');
        await wait(150);
        assert.equal(posts, afterSwitch, 'pending 80ms post-state timer was cleared on uninstall, no late push');
    });
};
