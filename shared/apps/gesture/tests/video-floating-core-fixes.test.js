// Regression tests for video-floating core review findings: message origin/pin gating,
// count gating, normalized+awaited config load, onConfigChange application/dedupe,
// pending config in index.js, timer teardown, clamp NaN, deep shadow walk budget.
const { createSandbox, load, flush, wait, FakeElement } = require('./content-helpers.js');

const FORGED_KEY = 'f'.repeat(32);
const LEGIT_KEY = 'e'.repeat(32);
const PLAYER_ORIGIN = 'https://player.test';

// Stub mọi factory controller cần, chỉ giữ module thật: constants, utils, state, config, controller.
const setupController = () => {
    const sandbox = createSandbox();
    sandbox.setInterval = setInterval;
    sandbox.clearInterval = clearInterval;
    const ext = sandbox.GestureExtension;
    ext.shared.config = {
        STORAGE_KEY: 'gesture_extension_config_v1',
        normalizeConfig: (raw) => {
            const vf = { ...((raw && typeof raw === 'object' && raw.videoFloating) || {}) };
            vf.enabled = vf.enabled !== false;
            if (typeof vf.throttle !== 'number' || !Number.isFinite(vf.throttle)) vf.throttle = 15;
            return { videoFloating: vf };
        }
    };
    ext.shared.storage = {
        getConfig: async () => ({ videoFloating: { enabled: true, throttle: 'abc' } }),
        saveVideoLayout: () => {}
    };
    load(sandbox, 'content/video-floating/constants.js');
    load(sandbox, 'content/video-floating/core/utils.js');
    load(sandbox, 'content/video-floating/core/state.js');
    load(sandbox, 'content/video-floating/core/config.js');
    const vf = ext.videoFloating;
    vf.isFrameKey = (v) => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
    vf.ui = {
        createLayoutManager: () => ({ applyBoxLayout() {}, updateLeftPanelLayout() {} }),
        createShell: () => ({ ensureInitialized() {}, setupOutsideClickGuard() {} }),
        createMenu: () => ({ setFloatingSession() {}, menuVideoIcon: null })
    };
    vf.media = {
        createAutoSync: () => ({ setFloatingSession() {}, bindEvents() {} }),
        detector: {
            getDirectVideos: () => [],
            getDirectVideoSequence: () => [],
            getTrackedIframeEntries: () => [],
            isLikelyVideoIframe: () => true
        }
    };
    vf.createFrameChannel = () => ({ key: 'a'.repeat(32), send() {}, destroy() {}, onMessage: () => () => {} });
    vf.interactions = {
        createGesturesHandler: () => ({ setupWrapperGestures() {} }),
        createDragResizeHandler: () => ({ beginBoxInteraction() {} }),
        createIconHandler: () => ({ setupIconGestures() {} })
    };
    const session = { restoreCalls: 0, detectCalls: 0 };
    vf.createFloatingSession = () => ({
        restore: () => session.restoreCalls++,
        updateVideoDetectionUI: () => session.detectCalls++,
        adoptFrameKey() {},
        requestFrameKey() {},
        switchVid() {}
    });
    vf.createSeekController = () => ({ bind: () => () => {}, renderSeekPreview() {} });
    vf.createUiControls = () => ({
        updateVolUI() {},
        updateSpeedUI() {},
        updatePlaybackOverlayUI() {},
        syncFloatedIframeUI() {},
        showIframeQuality() {},
        bindQualityEvents: () => () => {},
        bindKeyboardAndResize: () => () => {},
        bindButtons() {}
    });
    const realCreateContext = vf.core.createContext;
    let ctx = null;
    vf.core.createContext = () => {
        ctx = realCreateContext();
        return ctx;
    };
    load(sandbox, 'content/video-floating/core/controller.js');

    const frameWindow = {};
    const frame = new FakeElement('iframe');
    frame.contentWindow = frameWindow;
    frame.src = `${PLAYER_ORIGIN}/embed/1`;
    frame.setAttribute('src', frame.src);
    sandbox.document.querySelectorAll = (sel) => (sel === 'iframe' ? [frame] : []);
    return { sandbox, vf, ctx: () => ctx, frame, frameWindow, session };
};

const emitVideos = (env, overrides) =>
    env.sandbox.emit('message', {
        source: env.frameWindow,
        origin: PLAYER_ORIGIN,
        data: { type: 'fvp-iframe-videos', key: LEGIT_KEY, count: 3 },
        ...overrides
    });

module.exports = async ({ runTest, assert }) => {
    await runTest('origin gate: message lệch origin không được pin key hay áp count (controller.js:127)', async () => {
        const env = setupController();
        const controller = env.vf.createTopFrameController();
        try {
            emitVideos(env, { origin: 'https://evil.test', data: { type: 'fvp-iframe-videos', key: FORGED_KEY, count: 7 } });
            assert.equal(env.ctx().iframeVideoMap.get(env.frame), undefined, 'forged-origin message must not apply count');
            emitVideos(env, {});
            assert.equal(env.ctx().iframeVideoMap.get(env.frame), 3, 'legit-origin message still applies after forged one');
        } finally {
            controller.destroy();
        }
    });

    await runTest('count gate: không có pinned key hợp lệ thì không áp count (controller.js:142)', async () => {
        const env = setupController();
        const controller = env.vf.createTopFrameController();
        try {
            emitVideos(env, { data: { type: 'fvp-iframe-videos', count: 9 } });
            assert.equal(env.ctx().iframeVideoMap.get(env.frame), undefined, 'keyless message must not forge count');
            emitVideos(env, { data: { type: 'fvp-iframe-videos', key: 'not-a-key', count: 9 } });
            assert.equal(env.ctx().iframeVideoMap.get(env.frame), undefined, 'invalid-key message must not forge count');
            emitVideos(env, {});
            assert.equal(env.ctx().iframeVideoMap.get(env.frame), 3);
        } finally {
            controller.destroy();
        }
    });

    await runTest('config race: loadCfgAsync chuẩn hoá cấu hình thô từ storage (config.js:41)', async () => {
        const env = setupController();
        await env.vf.core.config.loadCfgAsync();
        const cfg = env.vf.core.config.getFeatureConfig();
        assert.equal(typeof cfg.throttle, 'number', 'malformed throttle must be normalized, got ' + String(cfg.throttle));
        assert.equal(cfg.throttle, 15);
    });

    await runTest('config race: detection đầu tiên chờ load xong thay vì chạy fire-and-forget (controller.js:234)', async () => {
        const env = setupController();
        const controller = env.vf.createTopFrameController();
        try {
            const syncCalls = env.session.detectCalls;
            assert.equal(syncCalls, 0, 'first detection must wait for normalized config load');
            await flush();
            assert.ok(env.session.detectCalls > syncCalls, 'detection runs after load resolves');
        } finally {
            controller.destroy();
        }
    });

    await runTest('onConfigChange: áp nextConfig vào cache, tắt thì restore và bỏ qua re-detection (controller.js:240)', async () => {
        const env = setupController();
        const controller = env.vf.createTopFrameController();
        try {
            await flush();
            const detectBefore = env.session.detectCalls;
            controller.onConfigChange({ videoFloating: { enabled: false } });
            assert.equal(env.vf.core.config.isFeatureEnabled(), false, 'nextConfig must land in cache');
            assert.equal(env.session.restoreCalls, 1);
            assert.equal(env.session.detectCalls, detectBefore, 'disabled: no re-detection');
            controller.onConfigChange({ videoFloating: { enabled: false } });
            assert.equal(env.session.restoreCalls, 1, 'duplicate change deduped');
        } finally {
            controller.destroy();
        }
    });

    await runTest('index: config change trước khi mount được giữ và replay khi mount (index.js:35)', async () => {
        const sandbox = createSandbox();
        sandbox.document.readyState = 'loading';
        const vf = sandbox.GestureExtension.videoFloating = sandbox.GestureExtension.videoFloating || {};
        vf.core = { config: { loadCfgAsync: () => Promise.resolve() } };
        vf.interactions = {
            installTouchSwipeSeek: () => () => {},
            installWheelKeyboardSeek: () => () => {},
            destroySeekNoticeUI() {}
        };
        const received = [];
        let created = 0;
        vf.createTopFrameController = () => {
            created++;
            return { onConfigChange: (c) => received.push(c), destroy() {} };
        };
        load(sandbox, 'content/video-floating/index.js');
        const wrapper = sandbox.GestureExtension.features.videoFloating.init();
        const pending = { videoFloating: { enabled: false } };
        wrapper.onConfigChange(pending);
        assert.equal(created, 0, 'controller deferred until DOMContentLoaded');
        sandbox.document.readyState = 'complete';
        sandbox.document.emit('DOMContentLoaded', {});
        assert.equal(created, 1);
        assert.deepEqual(received, [pending], 'pending config replayed on mount');
        wrapper.destroy();
    });

    await runTest('destroy: xoá mọi timer trong state trước khi chạy cleanup (controller.js:246)', async () => {
        const env = setupController();
        const controller = env.vf.createTopFrameController();
        const ctx = env.ctx();
        let fired = 0;
        ctx.state.rafId = 999;
        ctx.state.seekApplyRaf = 888;
        ctx.state.transitionTimer = setTimeout(() => fired++, 5);
        ctx.iframeStatePollTimer = setInterval(() => fired++, 5);
        controller.destroy();
        assert.equal(ctx.state.transitionTimer, 0);
        assert.equal(ctx.state.seekApplyRaf, 0);
        assert.equal(ctx.iframeStatePollTimer, 0);
        await wait(25);
        assert.equal(fired, 0, 'no state timer may fire after destroy');
    });

    await runTest('clamp: NaN/Infinity trả fallback hữu hạn thay vì lan truyền (utils.js:96)', async () => {
        const env = setupController();
        const { clamp } = env.vf.core.utils;
        assert.equal(clamp(NaN, 0, 1), 0);
        assert.equal(clamp(Infinity, 0, 1), 0);
        assert.equal(clamp('x', 0, 1), 0);
        assert.equal(clamp(2, 0, 1), 1);
        assert.equal(clamp(-1, 0, 1), 0);
    });

    await runTest('collectShadowRoots: lồng sâu không tràn stack, có giới hạn duyệt (utils.js:125)', async () => {
        const env = setupController();
        const DEPTH = 20000;
        const roots = [];
        for (let i = DEPTH; i >= 0; i--) {
            const nextHost = roots.length ? { shadowRoot: null } : null;
            const root = {
                host: { isConnected: true },
                querySelectorAll: (sel) => (sel === '*' && nextHost ? [nextHost] : [])
            };
            if (roots.length) roots[roots.length - 1].host = { isConnected: true };
            roots.push(root);
            if (nextHost) nextHost.shadowRoot = root;
        }
        // root[0] chứa host có shadowRoot=root[1], cứ thế lồng xuống DEPTH tầng.
        env.sandbox.document.querySelectorAll = (sel) => (sel === '*' ? [roots[0]] : []);
        roots[0].querySelectorAll = () => [{ shadowRoot: roots[1] }];
        for (let i = 1; i < DEPTH; i++) {
            const child = roots[i + 1];
            roots[i].querySelectorAll = () => [{ shadowRoot: child }];
        }
        roots[DEPTH].querySelectorAll = () => [];
        const utils = env.vf.core.utils;
        let result;
        assert.doesNotThrow(() => {
            result = utils.queryAllDeep('iframe');
        });
        assert.ok(Array.isArray(result));
    });
};
