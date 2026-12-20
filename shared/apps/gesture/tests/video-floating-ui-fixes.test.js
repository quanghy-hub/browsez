// Regression tests for video-floating UI review findings: shell idle-dim visibility,
// ui-controls caching/throttling, keyboard-accessible quality items, center-play focus,
// Escape popups, bufferedEnd NaN, menu null-guard/flip, and left-panel layout caching.
const { createSandbox, load, flush, wait, FakeElement } = require('./content-helpers.js');

const makeControls = (sandbox, extraCtx = {}, extraDeps = {}) => {
    load(sandbox, 'content/video-floating/constants.js');
    load(sandbox, 'content/video-floating/core/utils.js');
    load(sandbox, 'content/video-floating/ui-controls.js');
    const { videoFloating } = sandbox.GestureExtension;
    const utils = videoFloating.core.utils;
    const els = {};
    const ids = [
        'fvp-seek', 'fvp-time-display', 'fvp-buffer', 'fvp-vol-btn', 'fvp-speed', 'fvp-center-play',
        'fvp-fit', 'fvp-zoom', 'fvp-rotate', 'fvp-wrapper', 'fvp-speed-popup', 'fvp-speed-slider',
        'fvp-speed-value', 'fvp-res-popup', 'fvp-res'
    ];
    for (const id of ids) {
        els[id] = new FakeElement(id === 'fvp-seek' || id === 'fvp-speed-slider' ? 'input' : 'div');
        els[id].id = id;
        sandbox.document.byId.set(id, els[id]);
    }
    els['fvp-wrapper'].rect = { left: 0, top: 0, right: 400, bottom: 300, width: 400, height: 300 };
    const ctx = {
        floatedIframe: null,
        curVid: null,
        box: new FakeElement('div'),
        iframePlaybackState: {
            duration: 100, currentTime: 10, volume: 1, muted: false, playbackRate: 1,
            fitIdx: 0, zoomIdx: 0, rotationAngle: 0, paused: true, videoWidth: 0, videoHeight: 0
        },
        state: { isSeeking: false, seekPreviewRatio: null },
        ...extraCtx
    };
    const controls = videoFloating.createUiControls(ctx, {
        $: (id) => sandbox.document.getElementById(id),
        el: utils.el,
        formatTime: utils.formatTime,
        getFullscreenEl: () => null,
        postToFloatedIframe() {},
        renderSeekPreview() {},
        restore() {},
        ...extraDeps
    });
    return { videoFloating, utils, els, ctx, controls };
};

const makeShell = (sandbox, { loadImpl, isFeatureEnabled = () => true } = {}) => {
    load(sandbox, 'content/video-floating/constants.js');
    load(sandbox, 'content/video-floating/core/utils.js');
    const vf = sandbox.GestureExtension.videoFloating;
    vf.core = vf.core || {};
    vf.core.config = {
        iconPosStorage: { load: loadImpl || (() => Promise.resolve({ left: 5, top: 6 })) },
        ensureLayoutReady() {},
        isFeatureEnabled
    };
    const iconEl = new FakeElement('button');
    const calls = { setPosition: [], setOpacity: [] };
    const iconRef = {
        element: iconEl,
        setPosition: (l, t) => calls.setPosition.push([l, t]),
        setOpacity: (v) => calls.setOpacity.push(v)
    };
    const menuEl = new FakeElement('div');
    menuEl.style.display = 'none';
    const menuRef = {
        element: menuEl,
        hide() { menuEl.style.display = 'none'; },
        show(d) { menuEl.style.display = d || 'flex'; },
        setPosition(l, t) { menuEl.style.left = l; menuEl.style.top = t; }
    };
    sandbox.GestureExtension.shared.floatingCore = {
        createTriggerElement: () => iconRef,
        createPanelRoot: () => menuRef,
        bindOutsideClickGuard: () => () => {}
    };
    load(sandbox, 'content/video-floating/ui/shell.js');
    const ctx = { box: null, iconRef: null, menuRef: null, state: { idleTimer: 0 }, cleanup: [] };
    const panel = new FakeElement('div');
    sandbox.document.byId.set('fvp-left-panel', panel);
    return { vf, ctx, iconRef, iconEl, menuRef, menuEl, panel, calls };
};

module.exports = async ({ runTest, assert }) => {
    await runTest('shell idle-dim: dims icon when menu hidden (display:none), not when menu visible', () => {
        const timers = new Map();
        let nextId = 1;
        const sandbox = createSandbox({
            setTimeout: (fn) => { const id = nextId++; timers.set(id, fn); return id; },
            clearTimeout: (id) => timers.delete(id)
        });
        const { vf, ctx, iconRef, menuEl, calls } = makeShell(sandbox);
        ctx.iconRef = iconRef;
        ctx.menuRef = { element: menuEl };
        const shell = vf.ui.createShell(ctx);

        // Menu hidden but connected: idle must dim the icon.
        menuEl.style.display = 'none';
        shell.resetIdle();
        assert.deepEqual(calls.setOpacity, [1]);
        [...timers.values()].forEach((fn) => fn());
        assert.deepEqual(calls.setOpacity, [1, 0.4], 'icon dims after idle when the menu is not visible');

        // Menu visible: idle must not dim.
        calls.setOpacity = [];
        menuEl.style.display = 'flex';
        shell.resetIdle();
        [...timers.values()].forEach((fn) => fn());
        assert.deepEqual(calls.setOpacity, [1], 'icon stays opaque while the menu is open');
    });

    await runTest('shell iconPos: load rejection is caught, late resolve on disconnected icon is ignored', async () => {
        // Rejection path
        const stray = [];
        const onUnhandled = (reason) => stray.push(reason);
        process.on('unhandledRejection', onUnhandled);
        try {
            const sandbox = createSandbox();
            const { vf, ctx, calls } = makeShell(sandbox, { loadImpl: () => Promise.reject(new Error('boom')) });
            const shell = vf.ui.createShell(ctx);
            shell.ensureInitialized('<svg class="fvp-menu-icon-svg"></svg>');
            await wait(30);
            assert.deepEqual(calls.setPosition, [], 'rejected load does not position the icon');
            assert.equal(stray.length, 0, 'rejected load must not become an unhandled rejection');
        } finally {
            process.off('unhandledRejection', onUnhandled);
        }

        // Late resolve after the icon element was removed
        const sandbox2 = createSandbox();
        let resolveLoad;
        const pending = new Promise((resolve) => { resolveLoad = resolve; });
        const made = makeShell(sandbox2, { loadImpl: () => pending });
        const shell2 = made.vf.ui.createShell(made.ctx);
        shell2.ensureInitialized('<svg class="fvp-menu-icon-svg"></svg>');
        Object.defineProperty(made.iconEl, 'isConnected', { value: false, configurable: true });
        resolveLoad({ left: 9, top: 9 });
        await flush(); await flush();
        assert.deepEqual(made.calls.setPosition, [], 'late resolve must not mutate a removed icon');
    });

    await runTest('ui-controls sync: caches elements and skips unchanged iframe layout; bufferedEnd NaN guarded', () => {
        const sandbox = createSandbox();
        const iframeStyleSets = [];
        const iframe = new FakeElement('iframe');
        iframe.style = new Proxy({}, {
            set(target, prop, value) { iframeStyleSets.push([prop, value]); target[prop] = value; return true; },
            get(target, prop) { return target[prop]; }
        });
        let dollarCalls = 0;
        const { els, controls } = makeControls(sandbox, { floatedIframe: iframe }, {
            $: (id) => { dollarCalls++; return sandbox.document.getElementById(id); }
        });
        // bufferedEnd omitted by the agent while duration > 0
        controls.syncFloatedIframeUI();
        assert.equal(els['fvp-buffer'].style.width, '0%', 'missing bufferedEnd coerces to 0, not NaN%');

        dollarCalls = 0;
        iframeStyleSets.length = 0;
        controls.syncFloatedIframeUI();
        assert.equal(dollarCalls, 0, 'second sync reuses cached elements instead of repeated $() lookups');
        assert.equal(iframeStyleSets.length, 0, 'unchanged rect/fit/zoom/angle skips iframe style writes');
    });

    await runTest('ui-controls quality: levels are real buttons, keyboard/click activation posts set-quality', () => {
        const sandbox = createSandbox();
        const posted = [];
        const iframe = new FakeElement('iframe');
        const { els, controls } = makeControls(sandbox, { floatedIframe: iframe }, {
            postToFloatedIframe: (msg) => posted.push(msg)
        });
        els['fvp-res-popup'].style.display = 'none';
        controls.showIframeQuality([{ label: '720p', value: '720', active: true, type: 'yt' }]);
        const item = els['fvp-res-popup'].children[0];
        assert.equal(item.tagName, 'BUTTON', 'quality level is a button (focusable, native activation)');
        assert.equal(item.type, 'button');
        // FakeElement.emit only fires addEventListener handlers; the code assigns onclick,
        // which a real button invokes natively on Enter/Space/click.
        assert.equal(typeof item.onclick, 'function');
        item.onclick({ stopPropagation() {} });
        assert.equal(posted.length, 1);
        assert.equal(posted[0].command, 'set-quality');
    });

    await runTest('ui-controls center-play: focus moves to the box before the button hides on play', () => {
        const sandbox = createSandbox();
        const video = { paused: false, muted: false, volume: 1, playbackRate: 1 };
        const { els, ctx, controls } = makeControls(sandbox, { curVid: video });
        let focused = 0;
        ctx.box.focus = () => { focused++; };
        sandbox.document.activeElement = els['fvp-center-play'];
        controls.updatePlaybackOverlayUI();
        assert.equal(els['fvp-center-play'].hidden, true, 'playing hides the center-play button');
        assert.equal(focused, 1, 'focus is moved to the box before hiding so it does not drop to body');
    });

    await runTest('ui-controls Escape: open speed popup closes on Escape even with the slider focused', () => {
        const sandbox = createSandbox();
        let restored = 0;
        const { els, ctx, controls } = makeControls(sandbox, {}, { restore: () => { restored++; } });
        ctx.box.style.display = 'flex';
        const slider = els['fvp-speed-slider'];
        slider.closest = () => slider;
        els['fvp-speed-popup'].appendChild(slider);
        ctx.box.appendChild(els['fvp-speed-popup']);
        els['fvp-speed-popup'].style.display = 'flex';
        sandbox.document.activeElement = slider;
        const unbind = controls.bindKeyboardAndResize();
        sandbox.document.emit('keydown', { key: 'Escape', preventDefault() {}, stopPropagation() {} });
        assert.equal(els['fvp-speed-popup'].style.display, 'none', 'Escape closes the speed popup');
        assert.equal(restored, 0, 'Escape consumed by the popup does not close the player');
        unbind();
    });

    await runTest('ui-controls resize: ResizeObserver callback is rAF-throttled', () => {
        const rafCallbacks = [];
        let observerCb = null;
        const sandbox = createSandbox({
            requestAnimationFrame: (fn) => { rafCallbacks.push(fn); return rafCallbacks.length; },
            cancelAnimationFrame: () => {},
            ResizeObserver: class { constructor(cb) { observerCb = cb; } observe() {} disconnect() {} }
        });
        const iframeStyleSets = [];
        const iframe = new FakeElement('iframe');
        iframe.style = new Proxy({}, {
            set(target, prop, value) { iframeStyleSets.push(prop); target[prop] = value; return true; },
            get(target, prop) { return target[prop]; }
        });
        const { els, controls } = makeControls(sandbox, { floatedIframe: iframe });
        els['fvp-wrapper'].rect = { left: 0, top: 0, right: 500, bottom: 300, width: 500, height: 300 };
        controls.bindKeyboardAndResize();
        observerCb(); observerCb(); observerCb();
        assert.equal(iframeStyleSets.length, 0, 'resize bursts do not apply layout synchronously');
        assert.equal(rafCallbacks.length, 1, 'resize bursts coalesce into one animation frame');
        rafCallbacks.forEach((fn) => fn());
        assert.ok(iframeStyleSets.length > 0, 'the throttled frame applies the new layout');
    });

    await runTest('menu: null floatingSession does not throw in open/float entry points', () => {
        const sandbox = createSandbox({ innerWidth: 1200, innerHeight: 800 });
        load(sandbox, 'content/video-floating/constants.js');
        load(sandbox, 'content/video-floating/core/utils.js');
        const { videoFloating } = sandbox.GestureExtension;
        videoFloating.core.config = { isFeatureEnabled: () => true };
        videoFloating.media = {
            detector: {
                getDirectVideos: () => [],
                getTrackedIframeEntries: () => [],
                getUntrackedVideoIframes: () => []
            }
        };
        load(sandbox, 'content/video-floating/ui/menu.js');
        const menuEl = new FakeElement('div');
        const menu = videoFloating.ui.createMenu({
            curVid: null, floatedIframe: null, iframeVideoMap: {},
            menuRef: { element: menuEl, hide() {}, show() {}, setPosition() {} }
        });
        const anchor = new FakeElement('button');
        anchor.rect = { left: 100, top: 100, right: 136, bottom: 136, width: 36, height: 36 };
        menu.openMenuAtAnchor(anchor); // must not throw with no session set
        menu.floatFirstAvailableMedia(); // must not throw with no session set
    });

    await runTest('menu flip: tall menu flips above the anchor based on measured height, not a fixed 300px', () => {
        const sandbox = createSandbox({ innerWidth: 1200, innerHeight: 800 });
        load(sandbox, 'content/video-floating/constants.js');
        load(sandbox, 'content/video-floating/core/utils.js');
        const { videoFloating } = sandbox.GestureExtension;
        videoFloating.core.config = { isFeatureEnabled: () => true };
        videoFloating.media = {
            detector: { getTrackedIframeEntries: () => [], getUntrackedVideoIframes: () => [] }
        };
        load(sandbox, 'content/video-floating/ui/menu.js');
        const video = new FakeElement('video');
        const menuEl = new FakeElement('div');
        menuEl.rect = { left: 0, top: 0, right: 196, bottom: 400, width: 196, height: 400 };
        const menu = videoFloating.ui.createMenu({
            curVid: video, floatedIframe: null, iframeVideoMap: {},
            menuRef: {
                element: menuEl,
                hide() {},
                show(d) { menuEl.style.display = d; },
                setPosition(l, t) { menuEl.style.left = l; menuEl.style.top = t; }
            }
        });
        menu.setFloatingSession({ getVideos: () => [video], float() {}, floatIframe() {} });
        const anchor = new FakeElement('button');
        // 350px below the anchor (> the old fixed 300 threshold) but the menu is 400px tall.
        anchor.rect = { left: 100, top: 410, right: 136, bottom: 450, width: 36, height: 40 };
        menu.openMenuAtAnchor(anchor);
        assert.equal(menuEl.style.bottom, '400px', 'menu flips above the anchor (800 - 410 + 10)');
        assert.equal(menuEl.style.top, 'auto');
    });

    await runTest('layout: computed styles cached and updates rAF-throttled; capped rows allow panel scroll', () => {
        const rafCallbacks = [];
        const sandbox = createSandbox({
            requestAnimationFrame: (fn) => { rafCallbacks.push(fn); return rafCallbacks.length; },
            cancelAnimationFrame: () => {}
        });
        let computedCalls = 0;
        sandbox.getComputedStyle = () => { computedCalls++; return { rowGap: '4px', gridAutoRows: '30px', display: 'grid', position: 'static' }; };
        load(sandbox, 'content/video-floating/constants.js');
        load(sandbox, 'content/video-floating/core/utils.js');
        load(sandbox, 'content/video-floating/ui/layout.js');
        const panel = new FakeElement('div');
        for (let i = 0; i < 8; i++) panel.appendChild(new FakeElement('button'));
        sandbox.document.byId.set('fvp-left-panel', panel);
        const box = new FakeElement('div');
        box.style.display = 'flex';
        box.clientWidth = 200;
        box.clientHeight = 120;
        const layout = sandbox.GestureExtension.videoFloating.ui.createLayoutManager({ box });
        layout.updateLeftPanelLayout();
        layout.updateLeftPanelLayout();
        layout.updateLeftPanelLayout();
        assert.equal(panel.style.gridTemplateRows, undefined, 'bursts do not recompute synchronously');
        assert.equal(rafCallbacks.length, 1, 'bursts coalesce into one frame');
        rafCallbacks.forEach((fn) => fn());
        assert.equal(panel.style.gridTemplateRows, 'repeat(2, 30px)');
        const afterFirst = computedCalls;
        assert.ok(afterFirst <= 9, 'first pass reads computed styles once per child plus the panel');
        rafCallbacks.length = 0;
        layout.updateLeftPanelLayout();
        rafCallbacks.forEach((fn) => fn());
        assert.equal(computedCalls, afterFirst, 'unchanged children reuse cached metrics/visibility');

        // Capped by maxRows: the panel must scroll instead of clipping excess columns.
        const sandbox2 = createSandbox({ innerWidth: 1200, innerHeight: 800 });
        sandbox2.getComputedStyle = () => ({ rowGap: '4px', gridAutoRows: '30px', display: 'grid', position: 'static' });
        load(sandbox2, 'content/video-floating/constants.js');
        load(sandbox2, 'content/video-floating/core/utils.js');
        load(sandbox2, 'content/video-floating/ui/layout.js');
        const panel2 = new FakeElement('div');
        for (let i = 0; i < 20; i++) panel2.appendChild(new FakeElement('button'));
        sandbox2.document.byId.set('fvp-left-panel', panel2);
        const box2 = new FakeElement('div');
        box2.style.display = 'flex';
        box2.clientWidth = 200;
        box2.clientHeight = 80;
        sandbox2.GestureExtension.videoFloating.ui
            .createLayoutManager({ box: box2 })
            .updateLeftPanelLayout();
        assert.equal(panel2.style.overflow, 'auto', 'capped rows make the panel scroll rather than clip');
    });
};
