// Regression tests for video-screenshot review findings (major items).
// Harness idioms copied from platform-core.test.js (makeSandbox/load/flush).
// Standalone: `node shared/apps/gesture/tests/screenshot-fixes.test.js`
// Also exports {runTest,assert} module shape like other gesture test files.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert').strict;

const ROOT = path.resolve(__dirname, '..');
const load = (sandbox, file) => vm.runInContext(fs.readFileSync(path.join(ROOT, file), 'utf8'), sandbox, { filename: file });

const makeSandbox = (extra = {}) => {
    const sandbox = {
        console: { log() {}, warn() {}, error() {} },
        Date,
        JSON,
        Promise,
        URL,
        setTimeout,
        clearTimeout,
        GestureExtension: { shared: {}, features: {}, background: {} },
        ...extra
    };
    sandbox.globalThis = sandbox;
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    return sandbox;
};

const flush = async () => {
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
};

module.exports = async ({ runTest }) => {
    // ---------- controller.js:103 DOMContentLoaded handler ----------
    await runTest('screenshot-fix controller: named DOMContentLoaded handler removed in destroy and guarded after destroy', () => {
        let domReadyHandler = null;
        const removed = [];
        let syncs = 0;
        let observers = 0;
        const sandbox = makeSandbox({
            location: { hostname: 'news.test' },
            addEventListener: (type, fn) => {
                if (type === 'DOMContentLoaded') domReadyHandler = fn;
            },
            removeEventListener(type, fn) {
                removed.push([type, fn]);
            },
            MutationObserver: class {
                constructor() {
                    observers += 1;
                }
                observe() {}
                disconnect() {}
            },
            document: {
                body: null,
                addEventListener: (type, fn) => {
                    if (type === 'DOMContentLoaded') domReadyHandler = fn;
                },
                removeEventListener() {}
            }
        });
        // window === sandbox, so window.addEventListener above captures DOMContentLoaded registration.
        const ext = sandbox.GestureExtension;
        ext.videoScreenshot = {
            ensureStyles() {},
            createCaptureVideo: () => ({ findActiveVideo: () => null }),
            createCaptureRegion: () => ({ cancelRegionMode() {} }),
            createScreenRecorder: () => ({ stopScreenRecording() {} }),
            createTrigger: () => ({
                ensureTrigger() {},
                syncTrigger: () => {
                    syncs += 1;
                },
                setSuppressed() {},
                destroy() {}
            }),
            createInteractions: () => ({ bindKeyboardShortcut: () => () => {} })
        };
        load(sandbox, 'content/video-screenshot/controller.js');
        const controller = ext.videoScreenshot.createController({ getConfig: () => ({ videoScreenshot: { enabled: true } }) });
        assert.ok(domReadyHandler, 'DOMContentLoaded handler registered when body missing');
        const syncsAtInit = syncs;
        controller.destroy();
        assert.ok(
            removed.some(([type, fn]) => type === 'DOMContentLoaded' && fn === domReadyHandler),
            'destroy removes the exact DOMContentLoaded handler'
        );
        domReadyHandler();
        assert.equal(syncs, syncsAtInit, 'late DOMContentLoaded does not resurrect syncTrigger after destroy');
        assert.equal(observers, 0, 'late DOMContentLoaded does not resurrect observer after destroy');
    });

    // ---------- capture-video.js:52 readyState ----------
    await runTest('screenshot-fix capture-video: readyState<2 toasts not-ready, draws nothing, no success toast; fallback false propagates', async () => {
        const toasts = [];
        const draws = [];
        let fallbackResult = true;
        const video = {
            isConnected: true,
            readyState: 1,
            videoWidth: 640,
            videoHeight: 360,
            getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 450, right: 800, bottom: 450 })
        };
        const canvas = {
            width: 0,
            height: 0,
            getContext: () => ({
                drawImage: (...a) => draws.push(a)
            }),
            toDataURL: () => 'data:image/png;base64,x'
        };
        const sandbox = makeSandbox({
            innerWidth: 1200,
            innerHeight: 800,
            document: {
                querySelectorAll: () => [video],
                createElement: () => canvas
            }
        });
        const ext = sandbox.GestureExtension;
        ext.shared.domUtils = { queryAllDeep: () => [] };
        ext.shared.toastCore = { createToast: (m) => toasts.push(m) };
        ext.shared.tabActions = { downloadDataUrl: async () => ({ ok: false }) };
        ext.videoScreenshot = {
            CONFIG: { minVideoWidth: 200, minVideoHeight: 150 },
            buildFilename: () => 'a.png',
            fallbackDownload: () => fallbackResult
        };
        load(sandbox, 'content/video-screenshot/capture-video.js');
        const capture = ext.videoScreenshot.createCaptureVideo({ isFeatureEnabled: () => true });

        capture.captureActiveVideo();
        await flush();
        assert.equal(draws.length, 0, 'metadata-only video is not drawn');
        assert.ok(toasts.some((m) => /chưa sẵn sàng|not ready/i.test(m)), `not-ready toast shown, got: ${toasts.join('|')}`);
        assert.ok(!toasts.some((m) => /Đã lưu/.test(m)), 'no success toast for not-ready video');

        video.readyState = 4;
        fallbackResult = false;
        toasts.length = 0;
        capture.captureActiveVideo();
        await flush();
        assert.equal(draws.length, 1, 'ready video is drawn');
        assert.ok(!toasts.some((m) => /Đã lưu/.test(m)), 'fallback failure does not claim saved');
    });

    // ---------- interactions.js:16+9 guard order & repeat ----------
    await runTest('screenshot-fix interactions: editable guard before recording-stop; repeat ignored; SELECT/Shift+S ignored', () => {
        let onKeyDown = null;
        const calls = { stop: 0, region: 0, capture: 0, toggle: 0 };
        function HTMLElement() {}
        const sandbox = makeSandbox({
            HTMLElement,
            document: {
                addEventListener: (type, fn) => {
                    if (type === 'keydown') onKeyDown = fn;
                },
                removeEventListener() {}
            }
        });
        const ext = sandbox.GestureExtension;
        ext.shared.toastCore = { createToast() {} };
        ext.videoScreenshot = {
            CONFIG: { recordShortcutCode: 'F8', regionShortcutCode: 'F4', shortcutKey: 's' }
        };
        load(sandbox, 'content/video-screenshot/interactions.js');
        const interactions = ext.videoScreenshot.createInteractions(
            { isFeatureEnabled: () => true },
            {
                findActiveVideo: () => ({}),
                captureActiveVideo: () => {
                    calls.capture += 1;
                }
            },
            {
                isRegionModeActive: () => false,
                cancelRegionMode() {},
                canUseRegionScreenshot: () => true,
                startRegionMode: () => {
                    calls.region += 1;
                    return true;
                }
            },
            {
                isRecording: () => true,
                stopScreenRecording: () => {
                    calls.stop += 1;
                },
                canUseScreenRecorder: () => true,
                toggleScreenRecording: () => {
                    calls.toggle += 1;
                }
            }
        );
        const unbind = interactions.bindKeyboardShortcut();
        const el = (tagName) => {
            const t = Object.create(HTMLElement.prototype);
            t.tagName = tagName;
            t.isContentEditable = false;
            t.closest = () => null;
            return t;
        };
        const ev = (target, props = {}) => ({
            target,
            code: '',
            key: '',
            repeat: false,
            ctrlKey: false,
            altKey: false,
            metaKey: false,
            shiftKey: false,
            preventDefault() {},
            stopImmediatePropagation() {},
            composedPath: () => [target],
            ...props
        });

        onKeyDown(ev(el('INPUT'), { code: 'F8' }));
        assert.equal(calls.stop, 1, 'F8 stops recording even from editable focus (stop must stay reachable)');

        onKeyDown(ev(el('DIV'), { code: 'F8' }));
        assert.equal(calls.stop, 2, 'F8 outside editable stops recording');

        onKeyDown(ev(el('DIV'), { code: 'F4', repeat: true }));
        assert.equal(calls.region, 0, 'held key (repeat) does not re-enter region mode');

        onKeyDown(ev(el('SELECT'), { code: 'KeyS', key: 's' }));
        assert.equal(calls.capture, 0, 's in a focused SELECT does not capture');

        onKeyDown(ev(el('DIV'), { code: 'KeyS', key: 'S', shiftKey: true }));
        assert.equal(calls.capture, 0, 'Shift+S does not capture');

        onKeyDown(ev(el('DIV'), { code: 'KeyS', key: 's' }));
        assert.equal(calls.capture, 1, 'plain s still captures');
        unbind();
    });

    // ---------- trigger.js:57+85 ----------
    await runTest('screenshot-fix trigger: no ensure when disabled/no-video, onClick gated, no resurrect after destroy', () => {
        let enabled = false;
        let created = 0;
        let captures = 0;
        let dragCfg = null;
        const element = {
            style: {},
            classList: { add() {}, remove() {} },
            getBoundingClientRect: () => ({ left: 0, top: 0, width: 46, height: 46 }),
            addEventListener() {}
        };
        const sandbox = makeSandbox({
            requestAnimationFrame: (cb) => cb(),
            cancelAnimationFrame: () => {}
        });
        const ext = sandbox.GestureExtension;
        ext.shared.floatingCore = {
            createPositionStorage: () => ({ load: async () => ({ left: 0, top: 0 }), save() {} }),
            createActionButton: () => {
                created += 1;
                return { element, setPosition() {}, show() {}, hide() {}, destroy() {} };
            },
            bindDragBehavior: (cfg) => {
                dragCfg = cfg;
                return () => {};
            },
            clampFixedPosition: (p) => p,
            stopFloatingEvent() {}
        };
        ext.videoScreenshot = {
            CONFIG: { triggerSize: 46, triggerMargin: 12, shortcutKey: 's' },
            ICON: '<svg></svg>',
            getDefaultTriggerPosition: () => ({ left: 0, top: 0 })
        };
        load(sandbox, 'content/video-screenshot/trigger.js');
        const trigger = ext.videoScreenshot.createTrigger({ isFeatureEnabled: () => enabled }, {
            findActiveVideo: () => ({}),
            captureActiveVideo: () => {
                captures += 1;
            }
        });

        trigger.syncTrigger();
        assert.equal(created, 0, 'disabled: syncTrigger does not create trigger DOM');

        enabled = true;
        trigger.syncTrigger();
        assert.equal(created, 1, 'enabled+video: trigger created');
        dragCfg.onClick({ event: {} });
        assert.equal(captures, 1, 'click captures when enabled');

        enabled = false;
        dragCfg.onClick({ event: {} });
        assert.equal(captures, 1, 'click ignored when disabled');

        trigger.destroy();
        trigger.syncTrigger();
        assert.equal(created, 1, 'destroyed trigger is not resurrected by syncTrigger');
    });
};

if (require.main === module) {
    (async () => {
        let ok = 0;
        let fail = 0;
        const runTest = async (name, fn) => {
            try {
                await fn();
                console.log(`✔ [PASSED] ${name}`);
                ok += 1;
            } catch (e) {
                console.log(`✘ [FAILED] ${name}`);
                console.error(e);
                fail += 1;
            }
        };
        await module.exports({ runTest, assert });
        console.log(`screenshot-fixes: ${ok} passed, ${fail} failed`);
        process.exit(fail > 0 ? 1 : 0);
    })();
}
