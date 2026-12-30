// Regression tests for mobile gesture review findings (mobile.js / mobile-scroll.js).
// Harness idioms copied from gestures-behavior.test.js (fake DOM in a fresh VM sandbox).
// Runnable standalone: `node shared/apps/gesture/tests/gestures-mobile-fixes.test.js`
// and as a suite module: module.exports = async ({ runTest, assert }) => { ... }.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const PAGE_URL = 'https://victim.test/page';
const { FakeElement } = require('./gesture-dom-helpers.js');

const createEnv = () => {
    const listeners = {};
    const registrations = [];
    const frames = [];
    let frameTime = 0;
    let reducedMotion = false;
    const body = new FakeElement('body');
    const html = new FakeElement('html');
    const document = {
        readyState: 'complete',
        body,
        head: html,
        documentElement: html,
        scrollingElement: html,
        anchors: [],
        overlays: [],
        createElement: (tagName) => new FakeElement(tagName),
        getElementById: () => null,
        querySelector: () => null,
        querySelectorAll: (selector) => (selector === 'a[href]' ? document.anchors : document.overlays)
    };
    const sandbox = {
        console: { log() {}, warn() {}, error() {} },
        setTimeout,
        clearTimeout,
        URL,
        Element: FakeElement,
        document,
        location: { href: PAGE_URL, hostname: 'victim.test', host: 'victim.test' },
        innerWidth: 400,
        getComputedStyle: (element) => ({ overflowY: element.overflowY }),
        matchMedia: (query) => ({ matches: reducedMotion, media: query, addEventListener() {}, removeEventListener() {} }),
        requestAnimationFrame: (callback) => frames.push(callback),
        cancelAnimationFrame: (id) => {
            if (id) frames[id - 1] = null;
        },
        addEventListener(type, handler, options) {
            registrations.push({ type, options });
            (listeners[type] = listeners[type] || []).push({ handler, options });
        },
        removeEventListener(type, handler) {
            listeners[type] = (listeners[type] || []).filter((entry) => entry.handler !== handler);
        },
        GestureExtension: { shared: {}, features: {} }
    };
    sandbox.globalThis = sandbox;
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    const load = (relativePath) => {
        vm.runInContext(fs.readFileSync(path.join(ROOT, relativePath), 'utf8'), sandbox, { filename: relativePath });
    };
    const emit = (type, event) => {
        for (const entry of [...(listeners[type] || [])]) entry.handler(event);
    };
    const stepFrame = () => {
        const index = frames.findIndex((callback) => !!callback);
        if (index < 0) return false;
        const callback = frames[index];
        frames[index] = null;
        frameTime += 16;
        callback(frameTime);
        return true;
    };
    const flushFrames = () => {
        for (let guard = 0; guard < 1000; guard += 1) {
            if (!stepFrame()) return;
        }
    };
    const flushOneFrame = () => stepFrame();
    const setReducedMotion = (value) => {
        reducedMotion = value;
    };
    return { sandbox, document, body, html, listeners, registrations, load, emit, flushFrames, flushOneFrame, setReducedMotion };
};

const makeEvent = (fields = {}) => ({
    cancelable: true,
    defaultPrevented: false,
    prevented: 0,
    preventDefault() {
        this.defaultPrevented = true;
        this.prevented += 1;
    },
    stopPropagation() {},
    ...fields
});

const touchCore = () => ({
    getDistance: (a, b) => Math.hypot(a.x - b.x, a.y - b.y),
    isExtensionUiTarget: () => false
});

const anchor = (rawHref, attrs = {}) => {
    const node = new FakeElement('a', { href: new URL(rawHref, PAGE_URL).href });
    node.setAttribute('href', rawHref);
    for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
    return node;
};

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const mobileConfig = (overrides = {}) => ({
    gestures: {
        mobile: {
            enabled: true,
            lpress: { enabled: false, ms: 400, mode: 'fg' },
            closeTab: { enabled: false, ms: 150 },
            edge: { enabled: true, width: 40, side: 'left', speed: 3 },
            ...overrides
        }
    }
});

const createMobile = (config, tabActions) => {
    const env = createEnv();
    env.sandbox.GestureExtension.shared = {
        touchCore: touchCore(),
        config: { isGestureHostExcluded: () => false }
    };
    for (const file of [
        'content/gestures/state-managers.js',
        'content/gestures/mobile-scroll.js',
        'content/gestures/gesture-utils.js',
        'content/gestures/mobile.js'
    ]) {
        env.load(file);
    }
    const context = {
        getConfig: () => config,
        tabActions: tabActions || {
            openTab: async () => ({ ok: true }),
            closeCurrentTab: async () => true
        }
    };
    const controller = env.sandbox.GestureExtension.gestures.createMobileController(context);
    return { ...env, controller, context };
};

const touchStart = (env, path, x, y) => {
    const event = makeEvent({ touches: [{ clientX: x, clientY: y }], target: path[0], composedPath: () => path });
    env.emit('touchstart', event);
    return event;
};
const touchMove = (env, x, y) => {
    const event = makeEvent({ touches: [{ clientX: x, clientY: y }] });
    env.emit('touchmove', event);
    return event;
};
const touchEnd = (env) => {
    const event = makeEvent({});
    env.emit('touchend', event);
    return event;
};
const scrollBox = (env) => {
    const box = new FakeElement('div', { overflowY: 'auto', scrollHeight: 2000, clientHeight: 500 });
    return { box, path: [box, env.body, env.html] };
};

module.exports = async ({ runTest, assert }) => {
    // Finding mobile.js:207 — early moves before the 8px lock must not scroll / preventDefault.
    await runTest('207: touchmove before 8px lock is not consumed; horizontal early move released to OS', () => {
        const env = createMobile(mobileConfig());
        const { box, path } = scrollBox(env);
        touchStart(env, path, 5, 400);
        const early = touchMove(env, 9, 403); // dx4 dy3, sum < 8
        env.flushFrames();
        assert.equal(early.prevented, 0, 'early horizontal move must not preventDefault');
        assert.equal(box.scrollTop, 0, 'early move must not scroll the edge element');
        const late = touchMove(env, 25, 404); // lock x
        env.flushFrames();
        assert.equal(late.prevented, 0);
        assert.equal(box.scrollTop, 0);
        env.controller.destroy();
    });

    await runTest('207b: small vertical move before lock does not scroll, locked vertical move does', () => {
        const env = createMobile(mobileConfig());
        const { box, path } = scrollBox(env);
        touchStart(env, path, 5, 400);
        const early = touchMove(env, 5, 397);
        env.flushFrames();
        assert.equal(early.prevented, 0);
        assert.equal(box.scrollTop, 0);
        const locked = touchMove(env, 5, 380);
        env.flushFrames();
        assert.equal(locked.prevented, 1);
        assert.ok(box.scrollTop > 0, `locked vertical move scrolls, got ${box.scrollTop}`);
        env.controller.destroy();
    });

    // Finding mobile.js:306 — disabling mid-gesture must stop queued edge-render RAFs.
    await runTest('306: onConfigChange to inactive stops queued edge render', () => {
        const config = mobileConfig();
        const env = createMobile(config);
        const { box, path } = scrollBox(env);
        touchStart(env, path, 5, 400);
        touchMove(env, 5, 360); // queues edge-render RAF, not flushed yet
        config.gestures.mobile.enabled = false;
        env.controller.onConfigChange();
        env.flushFrames();
        assert.equal(box.scrollTop, 0, `disabled mid-gesture must not scroll, got ${box.scrollTop}`);
        env.controller.destroy();
    });

    // Finding mobile.js:187 — sub-12px jitter on edge-inactive touchmove must not cancel tap.
    await runTest('187: double-tap closeTab survives sub-12px jitter while edge inactive', () => {
        const config = mobileConfig({ closeTab: { enabled: true, ms: 150 } });
        let closeCalls = 0;
        const env = createMobile(config, {
            openTab: async () => ({ ok: true }),
            closeCurrentTab: async () => {
                closeCalls += 1;
                return true;
            }
        });
        const path = [env.body, env.html];
        touchStart(env, path, 200, 200);
        touchEnd(env); // first tap records lastTap
        touchStart(env, path, 200, 200);
        touchMove(env, 205, 203); // ~5.8px jitter, edge inactive (x=200 not at edge)
        touchEnd(env);
        assert.equal(closeCalls, 1, 'second tap with jitter must close tab');
        env.controller.destroy();
    });

    // Finding mobile.js:161 — NaN lpress.ms must not fire instantly.
    await runTest('161: NaN lpress.ms falls back to default instead of firing immediately', async () => {
        const config = mobileConfig({ lpress: { enabled: true, ms: NaN, mode: 'fg' } });
        const openCalls = [];
        const env = createMobile(config, {
            openTab: async (...args) => {
                openCalls.push(args);
                return { ok: true };
            },
            closeCurrentTab: async () => true
        });
        const link = anchor('https://other.test/post');
        touchStart(env, [link, env.body], 100, 100);
        await wait(50);
        assert.equal(openCalls.length, 0, 'NaN ms must not become a 0ms instant long-press');
        env.controller.destroy();
    });

    // Finding mobile-scroll.js:36 — modal (overflow hidden) ancestor blocks page-root fallback.
    await runTest('36: findScrollTarget does not fall back to page past a hidden-overflow modal ancestor', () => {
        const env = createEnv();
        env.load('content/gestures/mobile-scroll.js');
        const { findScrollTarget } = env.sandbox.GestureExtension.gestures.mobileScroll;
        const text = new FakeElement('span', { overflowY: 'visible', scrollHeight: 300, clientHeight: 300 });
        const modal = new FakeElement('div', { overflowY: 'hidden', scrollHeight: 800, clientHeight: 300 });
        env.html.scrollHeight = 2000;
        env.html.clientHeight = 800;
        assert.equal(findScrollTarget([text, modal, env.body, env.html]), null);
    });

    // Finding mobile.js:291 — touchend passive gating follows closeTab/enabled.
    await runTest('291: touchend is passive unless enabled closeTab is on, syncs on config change', () => {
        const config = mobileConfig();
        const env = createMobile(config);
        const touchEndEntries = () => env.listeners.touchend || [];
        assert.equal(touchEndEntries().length, 1);
        assert.equal(touchEndEntries()[0].options.passive, true);
        config.gestures.mobile.closeTab.enabled = true;
        env.controller.onConfigChange();
        assert.equal(touchEndEntries().length, 1);
        assert.equal(touchEndEntries()[0].options.passive, false);
        config.gestures.mobile.enabled = false;
        env.controller.onConfigChange();
        assert.equal(touchEndEntries()[0].options.passive, true);
        env.controller.destroy();
        assert.equal(touchEndEntries().length, 0);
    });

    // Finding mobile-scroll.js:63 — reduced motion: jump to target, skip momentum.
    await runTest('63: prefers-reduced-motion jumps edge scroll to target in one frame and skips momentum', () => {
        const env = createMobile(mobileConfig());
        env.setReducedMotion(true);
        const { box, path } = scrollBox(env);
        touchStart(env, path, 5, 400);
        touchMove(env, 5, 360); // deltaY40 * strength0.875 * speed3 = 105
        env.flushOneFrame();
        assert.equal(box.scrollTop, 105, `reduced motion jumps straight to target, got ${box.scrollTop}`);
        touchEnd(env); // would start momentum without reduced-motion check
        env.flushFrames();
        assert.equal(box.scrollTop, 105, `momentum skipped under reduced motion, got ${box.scrollTop}`);
        env.controller.destroy();
    });

    // Finding mobile-scroll.js:8 — edge width validation / clamping.
    await runTest('8: getEdgeStrength falls back on NaN width and clamps width to half viewport', () => {
        const env = createEnv();
        env.load('content/gestures/mobile-scroll.js');
        const { getEdgeStrength } = env.sandbox.GestureExtension.gestures.mobileScroll;
        assert.ok(getEdgeStrength(5, NaN, 'left') > 0, 'NaN width falls back to a usable width');
        assert.equal(getEdgeStrength(300, 10000, 'left'), 0, 'width clamped to innerWidth/2=200, x=300 is outside');
        assert.ok(getEdgeStrength(150, 10000, 'left') > 0, 'x=150 inside clamped 200px edge');
    });

    // Finding mobile.js:159 — lpFired suppression is consumed by the first contextmenu.
    await runTest('159: lpFired contextmenu suppression does not leak to later unrelated contextmenus', async () => {
        const config = mobileConfig({ lpress: { enabled: true, ms: 10, mode: 'fg' } });
        const env = createMobile(config);
        const link = anchor('https://other.test/post');
        touchStart(env, [link, env.body], 100, 100);
        await wait(400); // let long-press fire and the 300ms click-suppress window expire
        const first = makeEvent({});
        env.emit('contextmenu', first);
        assert.equal(first.prevented, 1, 'contextmenu right after long-press is suppressed');
        const second = makeEvent({});
        env.emit('contextmenu', second);
        assert.equal(second.prevented, 0, 'later unrelated contextmenu is not suppressed');
        env.controller.destroy();
    });

    // Finding mobile.js:211 — touchmove uses snapshot speed, refreshed only on config change.
    await runTest('211: onTouchMove uses snapshot speed multiplier until onConfigChange refreshes it', () => {
        const config = mobileConfig();
        const env = createMobile(config);
        const { box, path } = scrollBox(env);
        touchStart(env, path, 5, 400);
        config.gestures.mobile.edge.speed = 100; // mutated without onConfigChange
        touchMove(env, 5, 380); // deltaY20 * 0.875 * snapshot3 = 52.5
        env.flushFrames();
        assert.ok(box.scrollTop > 40 && box.scrollTop < 100, `snapshot speed expected ~52.5, got ${box.scrollTop}`);
        env.controller.destroy();
    });

    // Finding mobile-scroll.js:48 — maxScrollTop cached per element/gesture, not read every RAF.
    await runTest('48: edge render does not re-read scrollHeight/clientHeight every frame', () => {
        const env = createEnv();
        env.load('content/gestures/mobile-scroll.js');
        const { createScrollManager } = env.sandbox.GestureExtension.gestures.mobileScroll;
        const box = new FakeElement('div', { overflowY: 'auto', scrollHeight: 2000, clientHeight: 500 });
        let reads = 0;
        let storedHeight = 2000;
        Object.defineProperty(box, 'scrollHeight', {
            get() {
                reads += 1;
                return storedHeight;
            },
            set(value) {
                storedHeight = value;
            }
        });
        const state = {
            edge: { element: box, active: true, targetScrollTop: 500, renderRAF: null, renderTime: 0 },
            momentumRAF: null,
            momentumTime: 0
        };
        const manager = createScrollManager(state);
        reads = 0;
        manager.requestEdgeRender();
        env.flushFrames();
        assert.ok(box.scrollTop > 400, `render converged near target, got ${box.scrollTop}`);
        assert.ok(reads <= 3, `scrollHeight read ${reads} times across frames (cached max expected)`);
    });

    await runTest('uiCheck: isExtensionUiTarget is cached across touchmove for the same gesture and reset on touchend', () => {
        let guardCalls = 0;
        const env = createEnv();
        env.sandbox.GestureExtension.shared = {
            touchCore: {
                getDistance: (a, b) => Math.hypot(a.x - b.x, a.y - b.y),
                isExtensionUiTarget: () => {
                    guardCalls += 1;
                    return false;
                }
            },
            config: { isGestureHostExcluded: () => false }
        };
        for (const file of [
            'content/gestures/state-managers.js',
            'content/gestures/mobile-scroll.js',
            'content/gestures/gesture-utils.js',
            'content/gestures/mobile.js'
        ]) {
            env.load(file);
        }
        const controller = env.sandbox.GestureExtension.gestures.createMobileController({
            getConfig: () => mobileConfig(),
            tabActions: { openTab: async () => ({ ok: true }), closeCurrentTab: async () => true }
        });
        const { box, path } = scrollBox(env);
        const startEvent = makeEvent({ touches: [{ clientX: 5, clientY: 400 }], target: box, composedPath: () => path });
        env.emit('touchstart', startEvent);
        assert.equal(guardCalls, 1);
        env.emit('touchmove', makeEvent({ touches: [{ clientX: 5, clientY: 380 }], target: box }));
        env.emit('touchmove', makeEvent({ touches: [{ clientX: 5, clientY: 360 }], target: box }));
        assert.equal(guardCalls, 1, 'touchmove on the same verified target must reuse touchstart UI check');
        env.emit('touchend', makeEvent({ touches: [] }));
        env.emit('touchstart', makeEvent({ touches: [{ clientX: 5, clientY: 400 }], target: box, composedPath: () => path }));
        assert.equal(guardCalls, 2, 'next gesture re-checks isExtensionUiTarget');
        controller.destroy();
    });

    await runTest('cancelable=false: locked vertical touchmove yields to native scroll instead of fighting it', () => {
        const env = createMobile(mobileConfig());
        const { box, path } = scrollBox(env);
        touchStart(env, path, 5, 400);
        const nonCancelable = makeEvent({ touches: [{ clientX: 5, clientY: 360 }], cancelable: false });
        env.emit('touchmove', nonCancelable);
        env.flushFrames();
        assert.equal(box.scrollTop, 0, 'non-cancelable touchmove must yield to native compositor scroll');
        env.controller.destroy();
    });

    await runTest('scrollHeight cooldown: repeated moves past cached bottom do not re-read scrollHeight on every move', () => {
        const env = createEnv();
        env.load('content/gestures/mobile-scroll.js');
        const { createScrollManager } = env.sandbox.GestureExtension.gestures.mobileScroll;
        const box = new FakeElement('div', { overflowY: 'auto', scrollHeight: 1000, clientHeight: 500 });
        let reads = 0;
        let storedHeight = 1000;
        Object.defineProperty(box, 'scrollHeight', {
            get() {
                reads += 1;
                return storedHeight;
            },
            set(value) {
                storedHeight = value;
            }
        });
        const state = {
            edge: { element: box, active: true, targetScrollTop: 0, renderRAF: null, renderTime: 0 },
            momentumRAF: null,
            momentumTime: 0
        };
        const manager = createScrollManager(state);
        for (let i = 0; i < 6; i += 1) {
            manager.clampTargetScrollTop(800 + i * 50, box);
        }
        assert.equal(reads, 1, `expected 1 scrollHeight read within cooldown, got ${reads}`);
    });
};

if (require.main === module) {
    const assert = require('assert').strict;
    let failures = 0;
    const runTest = async (name, fn) => {
        try {
            await fn();
            console.log(`[PASSED] ${name}`);
        } catch (error) {
            failures += 1;
            console.error(`[FAILED] ${name}`);
            console.error(error);
        }
    };
    module.exports({ runTest, assert }).then(
        () => {
            console.log(failures ? `${failures} FAILED` : 'ALL PASSED');
            process.exit(failures ? 1 : 0);
        },
        (error) => {
            console.error(error);
            process.exit(1);
        }
    );
}
