// Hardening phía content script cho video-floating: render label bằng textContent,
// kênh lệnh extension của iframe agent, mirror recovery và origin hợp lệ.
// Mỗi test nạp module thật vào sandbox VM có DOM giả, không cần trình duyệt.
const { createSandbox, load, pageWindow, flush, installFakeChrome, TOP_KEY, FakeElement, FakeStyle, XSS_LABEL } = require('./content-helpers.js');

module.exports = async ({ runTest, assert }) => {
    await runTest('security: quality popup bỏ qua message lạ và render label bằng textContent (chặn XSS)', async () => {
        const sandbox = createSandbox();
        load(sandbox, 'content/video-floating/constants.js');
        load(sandbox, 'content/video-floating/core/utils.js');
        load(sandbox, 'content/video-floating/ui-controls.js');
        const { videoFloating } = sandbox.GestureExtension;
        const utils = videoFloating.core.utils;
        const popup = new FakeElement('div');
        sandbox.document.byId.set('fvp-res-popup', popup);
        const controls = videoFloating.createUiControls(
            { floatedIframe: null, iframePlaybackState: {}, curVid: null },
            { $: (id) => sandbox.document.getElementById(id), el: utils.el, formatTime: utils.formatTime, postToFloatedIframe() {} }
        );
        controls.bindQualityEvents();
        const detail = [
            { label: XSS_LABEL, value: 'hd720', active: true, type: 'yt' },
            { label: 'bad type', value: 'x', type: 'evil' },
            { label: 'bad value', value: { toString: () => 'x' }, type: 'src' }
        ];

        const otherWindow = {};
        sandbox.emit('message', { source: otherWindow, data: { type: 'fvp-page-quality-result', source: 'fvp-page-bridge', detail } });
        assert.equal(popup.children.length, 0, 'message from another window (ad iframe/opener) must be ignored');

        sandbox.emit('message', { source: pageWindow(sandbox), data: { type: 'fvp-page-quality-result', detail } });
        assert.equal(popup.children.length, 0, 'message without the bridge marker must be ignored');

        sandbox.emit('message', {
            source: pageWindow(sandbox),
            data: { type: 'fvp-page-quality-result', source: 'fvp-page-bridge', detail }
        });
        assert.equal(popup.children.length, 1, 'only the well-formed level is rendered');
        assert.equal(popup.children[0].textContent, XSS_LABEL);
        assert.equal(popup.children[0].parsedMarkup, null, 'label must never be parsed as HTML');
    });

    await runTest('security: el() chỉ đặt textContent, markup tĩnh phải đi qua elHtml', () => {
        const sandbox = createSandbox();
        load(sandbox, 'content/video-floating/constants.js');
        load(sandbox, 'content/video-floating/core/utils.js');
        const utils = sandbox.GestureExtension.videoFloating.core.utils;
        const node = utils.el('div', 'x', XSS_LABEL);
        assert.equal(node.textContent, XSS_LABEL);
        assert.equal(node.parsedMarkup, null);
        assert.ok(utils.createPlaceholder().parsedMarkup, 'static placeholder markup still renders');
    });

    await runTest('security: iframe agent chỉ nhận lệnh qua kênh extension, bỏ qua window message giả mạo', async () => {
        const parentWindow = { posted: [] };
        parentWindow.postMessage = (message, targetOrigin) => parentWindow.posted.push({ message, targetOrigin });
        const sandbox = createSandbox();
        sandbox.parent = parentWindow;
        sandbox.top = parentWindow;
        const fake = installFakeChrome(sandbox);
        load(sandbox, 'content/video-floating/constants.js');
        load(sandbox, 'content/video-floating/core/utils.js');
        load(sandbox, 'content/video-floating/frame-channel.js');
        load(sandbox, 'content/video-floating/iframe-message-bridge.js');
        const { videoFloating } = sandbox.GestureExtension;
        let pauseCalls = 0;
        const video = { paused: false, muted: false, volume: 1, currentTime: 3, duration: 60, playbackRate: 1, pause: () => pauseCalls++ };
        const channel = videoFloating.createFrameChannel();
        const bridge = videoFloating.createIframeMessageBridge({
            videoManager: {
                getCurrentIframeVideo: () => video,
                getActiveIframeVideo: () => video,
                getOwnVideoCount: () => 1,
                switchIframeVideo() {}
            },
            setFloatingActive() {},
            channel
        });
        bridge.install();
        const stateSends = () => fake.relayed().filter((message) => message.payload.data.kind === 'state');

        bridge.postIframeState();
        assert.equal(stateSends().length, 0, 'no unsolicited state before a command');
        assert.ok(
            fake.relayed().some((m) => m.payload.to === channel.key && m.payload.data.kind === 'register'),
            'bridge self-registers its key on install so first-contact commands can be delivered'
        );

        // Page scripts can post anything to this window; commands are never read from window messages.
        sandbox.emit('message', {
            source: parentWindow,
            origin: 'https://embedder.test',
            data: { type: 'fvp-iframe-command', command: 'pause', token: 'f'.repeat(32) }
        });
        fake.deliver('b'.repeat(32), TOP_KEY, { kind: 'command', command: 'pause', replyTo: TOP_KEY });
        await flush();
        assert.equal(pauseCalls, 0, 'window messages and commands addressed to another frame are ignored');

        fake.deliver(channel.key, TOP_KEY, { kind: 'command', command: 'pause', replyTo: TOP_KEY, root: channel.key });
        await flush();
        assert.equal(pauseCalls, 1);
        assert.ok(stateSends().length > 0);
        assert.ok(
            stateSends().every((message) => message.payload.to === TOP_KEY && message.payload.data.root === channel.key),
            'state goes back over the channel to the controller only'
        );
        assert.ok(
            parentWindow.posted.every((entry) => entry.message.type === 'fvp-iframe-videos'),
            'only video counts and routing keys ever use postMessage'
        );

        const before = fake.sent.length;
        fake.deliver(channel.key, TOP_KEY, { kind: 'command', command: 'eval-something', replyTo: TOP_KEY });
        await flush();
        assert.equal(fake.sent.length, before, 'commands outside the whitelist are ignored');
    });

    await runTest('iframe agent: trả routing key khi parent hỏi, chuyển lệnh xuống frame con qua kênh extension', async () => {
        const parentWindow = { posted: [] };
        parentWindow.postMessage = (message, targetOrigin) => parentWindow.posted.push({ message, targetOrigin });
        const sandbox = createSandbox();
        sandbox.parent = parentWindow;
        sandbox.top = parentWindow;
        sandbox.document.referrer = 'https://embedder.test/page';
        const fake = installFakeChrome(sandbox);
        load(sandbox, 'content/video-floating/constants.js');
        load(sandbox, 'content/video-floating/core/utils.js');
        load(sandbox, 'content/video-floating/frame-channel.js');
        load(sandbox, 'content/video-floating/iframe-message-bridge.js');
        const { videoFloating } = sandbox.GestureExtension;
        const childPosted = [];
        const childWindow = { postMessage: (message, targetOrigin) => childPosted.push({ message, targetOrigin }) };
        const childFrame = new FakeElement('iframe');
        childFrame.contentWindow = childWindow;
        sandbox.document.querySelectorAll = (selector) => (selector === 'iframe' ? [childFrame] : []);
        const channel = videoFloating.createFrameChannel();
        const bridge = videoFloating.createIframeMessageBridge({
            videoManager: {
                getCurrentIframeVideo: () => null,
                getActiveIframeVideo: () => null,
                getOwnVideoCount: () => 0,
                switchIframeVideo() {}
            },
            setFloatingActive() {},
            channel
        });
        bridge.install();

        bridge.reportVideos({ force: true });
        const counts = parentWindow.posted.filter((entry) => entry.message.type === 'fvp-iframe-videos');
        assert.ok(counts.length > 0, 'video count is reported to the embedding page');
        assert.ok(
            counts.every((entry) => entry.targetOrigin === 'https://embedder.test' && entry.message.key === undefined),
            'unsolicited reports go only to the referrer origin and never carry the routing key (key only answers a verified parent hello)'
        );

        parentWindow.posted.length = 0;
        sandbox.emit('message', { source: parentWindow, origin: 'https://embedder.test', data: { type: 'fvp-iframe-hello' } });
        assert.equal(parentWindow.posted.length, 1);
        assert.equal(parentWindow.posted[0].message.key, channel.key);
        assert.equal(parentWindow.posted[0].targetOrigin, 'https://embedder.test');
        sandbox.emit('message', { source: {}, origin: 'https://evil.test', data: { type: 'fvp-iframe-hello' } });
        assert.equal(parentWindow.posted.length, 1, 'only the parent may ask for the key');

        const CHILD_KEY = 'c'.repeat(32);
        sandbox.emit('message', {
            source: childWindow,
            origin: 'https://child.test',
            data: { type: 'fvp-iframe-videos', count: 1, key: CHILD_KEY }
        });
        fake.deliver(channel.key, TOP_KEY, { kind: 'command', command: 'pause', replyTo: TOP_KEY, root: channel.key });
        await flush();
        const forwarded = fake.relayed().filter((message) => message.payload.to === CHILD_KEY);
        assert.equal(forwarded.length, 1, 'a frame without its own video forwards to the child that has one');
        assert.equal(forwarded[0].payload.data.command, 'pause');
        assert.equal(forwarded[0].payload.data.replyTo, TOP_KEY, 'the nested agent answers the controller directly');
        assert.equal(forwarded[0].payload.data.root, channel.key);
        assert.equal(childPosted.length, 0, 'nothing is forwarded with postMessage');
    });

    await runTest('iframe agent: không đổi style video của trang khi chưa float; thôi float thì trả style gốc', () => {
        const parentWindow = { posted: [] };
        parentWindow.postMessage = (message, targetOrigin) => parentWindow.posted.push({ message, targetOrigin });
        const sandbox = createSandbox({ HTMLMediaElement: FakeElement });
        sandbox.parent = parentWindow;
        sandbox.top = parentWindow;
        sandbox.document.referrer = 'https://embedder.test/';
        const fake = installFakeChrome(sandbox);
        const video = new FakeElement('video');
        video.style = new FakeStyle({ 'object-fit': 'cover' });
        Object.assign(video, {
            readyState: 4,
            duration: 60,
            currentTime: 1,
            paused: false,
            ended: false,
            videoWidth: 640,
            videoHeight: 360
        });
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

        sandbox.emit('play', { target: video });
        assert.equal(video.style.getPropertyValue('object-fit'), 'cover', 'playing inside an embed does not restyle it');
        assert.equal(video.style.objectFit, undefined);
        assert.equal(video.style.transform, undefined);

        // Unsolicited announces must not carry the key; obtain it via the verified parent hello handshake.
        assert.equal(
            parentWindow.posted.find((entry) => entry.message.type === 'fvp-iframe-videos')?.message.key,
            undefined,
            'unsolicited announce does not disclose the routing key'
        );
        sandbox.emit('message', { source: parentWindow, origin: 'https://embedder.test', data: { type: 'fvp-iframe-hello' } });
        const key = parentWindow.posted.find((entry) => entry.message.key)?.message.key;
        assert.ok(videoFloating.isFrameKey(key), 'the agent reveals its routing key to a verified parent hello');
        const html = sandbox.document.documentElement;
        fake.deliver(key, TOP_KEY, { kind: 'command', command: 'set-floating-active', active: true, replyTo: TOP_KEY, root: key });
        assert.ok(html.classList.contains('fvp-iframe-floating'));
        assert.equal(video.style.getPropertyValue('object-fit'), 'contain');
        assert.equal(video.style.getPropertyPriority('object-fit'), 'important');

        fake.deliver(key, TOP_KEY, { kind: 'command', command: 'set-floating-active', active: false, replyTo: TOP_KEY, root: key });
        assert.ok(!html.classList.contains('fvp-iframe-floating'));
        assert.equal(video.style.getPropertyValue('object-fit'), 'cover', 'the page value comes back');
        assert.equal(video.style.getPropertyPriority('object-fit'), '');
        assert.equal(video.style.getPropertyValue('object-position'), '', 'properties the page never set are removed again');
        controller.destroy();
    });

    await runTest('security: mirror chết được nhận diện qua lỗi 403 của player, và chỉ đi theo canonical cùng đường dẫn', () => {
        const sandbox = createSandbox();
        load(sandbox, 'content/video-floating/constants.js');
        load(sandbox, 'content/video-floating/iframe-mode.js');
        const { resolveMirrorTarget } = sandbox.GestureExtension.videoFloating.mirrorRecovery;

        const pageUrl = 'https://dead-mirror.test/watch/clip-1';
        const canonical = 'https://working.test/watch/clip-1';
        assert.equal(
            resolveMirrorTarget({ pageUrl, canonical, failed: true }),
            'https://working.test/watch/clip-1',
            'a failing player points at the canonical host'
        );
        assert.equal(resolveMirrorTarget({ pageUrl, canonical, failed: false }), '', 'no redirect while the player is fine');
        assert.equal(
            resolveMirrorTarget({ pageUrl, canonical: 'https://working.test/watch/other-clip', failed: true }),
            '',
            'canonical has to name this page'
        );
        assert.equal(
            resolveMirrorTarget({ pageUrl, canonical: '/watch/clip-1', failed: true }),
            '',
            'a same-host canonical is not a mirror problem'
        );
        assert.equal(resolveMirrorTarget({ pageUrl, canonical: 'not a url', failed: true }), '', 'garbage canonical is ignored');
        assert.equal(resolveMirrorTarget({ pageUrl, canonical: '', failed: true }), '', 'no canonical, no redirect');
        assert.equal(resolveMirrorTarget({ pageUrl: 'not a url', canonical, failed: true }), '', 'unparsable page url is ignored');
    });

    await runTest('videoFloating getOriginOf: chỉ trả origin hợp lệ, không bao giờ suy ra origin của trang từ chuỗi rỗng', () => {
        const sandbox = createSandbox();
        load(sandbox, 'content/video-floating/constants.js');
        load(sandbox, 'content/video-floating/core/utils.js');
        const { getOriginOf } = sandbox.GestureExtension.videoFloating.core.utils;
        assert.equal(getOriginOf('https://child.test/embed/1?x=1'), 'https://child.test');
        assert.equal(getOriginOf(''), '');
        assert.equal(getOriginOf(undefined), '');
        assert.equal(getOriginOf('about:blank'), '');
        assert.equal(getOriginOf('/relative-only'), '');
    });
};
