// Phase 1 TDD RED audit tests for Track D:
// shared/dom-utils.js, content/video-screenshot/*, content/youtube-subtitles/*.
// Standalone: `node shared/apps/gesture/tests/screenshot-youtube-audit-fixes.test.js`
// Also exports async ({ runTest, assert }) for harness-based execution.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert').strict;

const ROOT = path.resolve(__dirname, '..');
const load = (sandbox, file) => vm.runInContext(fs.readFileSync(path.join(ROOT, file), 'utf8'), sandbox, { filename: file });

const flush = async (ticks = 24) => {
    for (let i = 0; i < ticks; i += 1) await Promise.resolve();
};

const settleWithin = (promise, ms = 350) =>
    Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve('__timeout__'), ms))]);

const deferred = () => {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
};

const makeSandbox = (extra = {}) => {
    const sandbox = {
        console: { log() {}, warn() {}, error() {} },
        Date,
        JSON,
        Promise,
        URL,
        URLSearchParams,
        AbortController,
        Blob,
        queueMicrotask,
        setTimeout,
        clearTimeout,
        GestureExtension: { shared: {}, features: {}, background: {} },
        ...extra
    };
    sandbox.globalThis = sandbox;
    sandbox.window = sandbox;
    if (!('top' in sandbox)) sandbox.top = sandbox;
    vm.createContext(sandbox);
    return sandbox;
};

class FakeClassList {
    constructor() {
        this.set = new Set();
    }
    add(name) {
        this.set.add(name);
    }
    remove(name) {
        this.set.delete(name);
    }
    contains(name) {
        return this.set.has(name);
    }
    toggle(name, force) {
        const next = force === undefined ? !this.set.has(name) : !!force;
        if (next) this.set.add(name);
        else this.set.delete(name);
        return next;
    }
}

class FakeElement {
    constructor(tagName, id = '') {
        this.tagName = String(tagName).toUpperCase();
        this.nodeName = this.tagName;
        this.nodeType = 1;
        this.id = id;
        this.className = '';
        this.style = {};
        this.dataset = {};
        this.attrs = {};
        this.children = [];
        this.parentNode = null;
        this.listeners = {};
        this.classList = new FakeClassList();
        this.offsetWidth = 200;
        this.offsetHeight = 50;
        this.rect = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
        this.textContent = '';
    }
    get isConnected() {
        return !!this.parentNode;
    }
    setAttribute(name, value) {
        this.attrs[name] = String(value);
        if (name === 'tabindex') this.tabIndex = Number(value);
    }
    getAttribute(name) {
        return name in this.attrs ? this.attrs[name] : null;
    }
    append(...nodes) {
        nodes.forEach((node) => this.appendChild(node));
    }
    appendChild(child) {
        if (child.parentNode) child.parentNode.children = child.parentNode.children.filter((n) => n !== child);
        child.parentNode = this;
        this.children.push(child);
        return child;
    }
    remove() {
        if (!this.parentNode) return;
        this.parentNode.children = this.parentNode.children.filter((n) => n !== this);
        this.parentNode = null;
    }
    addEventListener(type, fn) {
        (this.listeners[type] ||= []).push(fn);
    }
    removeEventListener(type, fn) {
        this.listeners[type] = (this.listeners[type] || []).filter((f) => f !== fn);
    }
    emit(type, event = {}) {
        (this.listeners[type] || []).slice().forEach((f) => f({ type, ...event }));
    }
    getBoundingClientRect() {
        return this.rect;
    }
    closest() {
        return null;
    }
    focus() {}
    setPointerCapture() {}
    querySelector(selector) {
        const className = /^\.([\w-]+)$/.exec(selector)?.[1];
        return className ? this.children.find((child) => child.classList.contains(className)) || null : null;
    }
    set innerHTML(markup) {
        this.children = [];
        for (const className of [...String(markup).matchAll(/class="([\w-]+)"/g)].map((m) => m[1])) {
            const child = new FakeElement('div');
            child.classList.add(className);
            this.appendChild(child);
        }
    }
}

const createDocument = () => {
    const listeners = {};
    const documentElement = new FakeElement('html');
    documentElement.parentNode = { children: [] };
    documentElement.style = {
        props: {},
        setProperty(name, value) {
            this.props[name] = value;
        },
        removeProperty(name) {
            delete this.props[name];
        }
    };
    const head = documentElement.appendChild(new FakeElement('head'));
    const body = documentElement.appendChild(new FakeElement('body'));
    const allNodes = () => {
        const out = [];
        const walk = (node) => {
            node.children.forEach((child) => {
                out.push(child);
                walk(child);
            });
        };
        walk(documentElement);
        return out;
    };
    return {
        title: 'clip',
        documentElement,
        head,
        body,
        fullscreenElement: null,
        activeElement: null,
        listeners,
        createElement: (tag) => new FakeElement(tag),
        getElementById: (id) => allNodes().find((n) => n.id === id) || null,
        querySelector(selector) {
            const ids = [...String(selector).matchAll(/#([\w-]+)/g)].map((m) => m[1]);
            return ids.length ? allNodes().find((n) => ids.includes(n.id)) || null : null;
        },
        querySelectorAll: () => [],
        addEventListener(type, fn) {
            (listeners[type] ||= []).push(fn);
        },
        removeEventListener(type, fn) {
            listeners[type] = (listeners[type] || []).filter((f) => f !== fn);
        },
        emit(type, event = {}) {
            (listeners[type] || []).slice().forEach((f) => f({ type, ...event }));
        }
    };
};

// ---------------- shared helper: screen-recorder fake environment ----------------
const makeTrack = (settings = {}) => ({
    readyState: 'live',
    stopped: 0,
    listeners: {},
    getSettings: () => ({ ...settings }),
    stop() {
        this.stopped += 1;
        this.readyState = 'ended';
    },
    addEventListener(type, fn) {
        (this.listeners[type] ||= []).push(fn);
    },
    removeEventListener(type, fn) {
        this.listeners[type] = (this.listeners[type] || []).filter((f) => f !== fn);
    },
    __ended() {
        this.readyState = 'ended';
        (this.listeners.ended || []).slice().forEach((f) => f({ type: 'ended' }));
    }
});

const makeRecorderClass = (state, opts) =>
    class FakeMediaRecorder {
        constructor(stream, options) {
            this.stream = stream;
            this.options = options;
            this.mimeType = options?.mimeType || opts.defaultMimeType || 'video/webm';
            this.state = 'inactive';
            this.listeners = {};
            state.instances.push(this);
        }
        static isTypeSupported(type) {
            state.checkedMimeTypes.push(type);
            return opts.supported ? opts.supported(type) : true;
        }
        addEventListener(type, fn) {
            (this.listeners[type] ||= []).push(fn);
        }
        removeEventListener(type, fn) {
            this.listeners[type] = (this.listeners[type] || []).filter((f) => f !== fn);
        }
        __emit(type, event) {
            (this.listeners[type] || []).slice().forEach((f) => {
                try {
                    f(event);
                } catch (error) {
                    state.errors.push(error);
                }
            });
        }
        start() {
            this.state = 'recording';
        }
        pause() {
            if (opts.pauseThrows) throw new Error('pause boom');
            if (this.state === 'recording') {
                this.state = 'paused';
                this.__emit('pause', {});
            }
        }
        resume() {
            if (opts.resumeThrows) throw new Error('resume boom');
            if (this.state === 'paused') {
                this.state = 'recording';
                this.__emit('resume', {});
            }
        }
        requestData() {}
        stop() {
            if (opts.stopThrows) throw new Error('stop boom');
            if (this.state === 'inactive') throw new Error('InvalidStateError');
            this.state = 'inactive';
            queueMicrotask(() => {
                this.__emit('dataavailable', { data: new Blob(['abc']) });
                this.__emit('stop', {});
            });
        }
    };

const setupRecorder = (opts = {}) => {
    const state = {
        downloads: [],
        blobs: [],
        revoked: [],
        toasts: [],
        errors: [],
        createdVideos: [],
        createdCanvases: [],
        draws: [],
        instances: [],
        checkedMimeTypes: [],
        cancelledRafIds: [],
        cancelledRvfcIds: [],
        rafSeq: 10,
        rvfcSeq: 700,
        raf: new Map(),
        enabled: true
    };
    const trackSettings = opts.trackSettings || { displaySurface: 'browser' };
    const tracks = [makeTrack(trackSettings), makeTrack(trackSettings)];
    const stream = { getTracks: () => tracks };
    const videoWidth = opts.videoWidth || 800;
    const videoHeight = opts.videoHeight || 600;
    const ctxFake = {
        drawImage(...args) {
            state.draws.push(args);
        }
    };
    const makeVideo = () => {
        const video = new FakeElement('video');
        Object.assign(video, {
            muted: false,
            playsInline: false,
            srcObject: null,
            readyState: 0,
            videoWidth,
            videoHeight,
            currentTime: 1,
            play: async () => {},
            __fireMetadata() {
                this.readyState = 1;
                this.onloadedmetadata?.();
                this.emit('loadedmetadata');
            }
        });
        if (opts.useRvfc) {
            video.requestVideoFrameCallback = () => ++state.rvfcSeq;
            video.cancelVideoFrameCallback = (id) => state.cancelledRvfcIds.push(id);
        }
        state.createdVideos.push(video);
        return video;
    };
    const makeCanvas = () => {
        const canvas = new FakeElement('canvas');
        canvas.width = 0;
        canvas.height = 0;
        canvas.getContext = () => ctxFake;
        canvas.captureStream = () => ({ getTracks: () => [] });
        state.createdCanvases.push(canvas);
        return canvas;
    };
    const documentElement = new FakeElement('html');
    const RecorderClass = makeRecorderClass(state, opts);
    if (opts.noIsTypeSupported) {
        delete RecorderClass.isTypeSupported;
    }
    const sandbox = makeSandbox({
        innerWidth: opts.innerWidth || 800,
        innerHeight: opts.innerHeight || 600,
        setTimeout: (fn, ms) => (ms > 1000 ? 1 : setTimeout(fn, ms)),
        clearTimeout,
        requestAnimationFrame: (cb) => {
            const id = ++state.rafSeq;
            state.raf.set(id, cb);
            return id;
        },
        cancelAnimationFrame: (id) => {
            state.cancelledRafIds.push(id);
            state.raf.delete(id);
        },
        URL: {
            createObjectURL: (b) => {
                state.blobs.push(b);
                return 'blob:fake';
            },
            revokeObjectURL: (u) => state.revoked.push(u)
        },
        navigator: {
            mediaDevices: {
                getDisplayMedia: opts.getDisplayMedia || (async () => stream)
            }
        },
        MediaRecorder: RecorderClass,
        document: {
            title: 'clip',
            documentElement,
            body: new FakeElement('body'),
            createElement(tag) {
                if (tag === 'video') return makeVideo();
                if (tag === 'canvas') return makeCanvas();
                return new FakeElement(tag);
            }
        }
    });
    sandbox.GestureExtension = {
        shared: {
            floatingCore: { icons: { camera: 'cam' } },
            domUtils: { sanitizeFilename: (s) => String(s).replace(/[^\w-]+/g, '-') },
            toastCore: { createToast: (m) => state.toasts.push(m) }
        },
        features: {},
        background: {}
    };
    load(sandbox, 'content/video-screenshot/constants.js');
    const vs = sandbox.GestureExtension.videoScreenshot;
    vs.fallbackDownload = (url, filename) => state.downloads.push({ url, filename });
    load(sandbox, 'content/video-screenshot/screen-recorder.js');

    let regionArgs = null;
    const regionCapture = {
        isRegionModeActive: () => false,
        startRegionMode: (args) => {
            regionArgs = args;
            return true;
        }
    };
    const api = vs.createScreenRecorder(
        {
            isFeatureEnabled: () => state.enabled,
            suspendFloatingOverlays() {},
            restoreFloatingOverlays() {}
        },
        regionCapture
    );
    return { state, sandbox, api, tracks, stream, documentElement, getRegionArgs: () => regionArgs };
};

const startRecordingFlow = async (env, region = { left: 0, top: 0, width: 400, height: 300 }) => {
    env.api.toggleScreenRecording();
    await flush();
    if (!env.getRegionArgs()) return null;
    env.getRegionArgs().onComplete(region);
    await flush();
    const video = env.state.createdVideos.at(-1);
    if (video) {
        video.__fireMetadata();
        await flush();
    }
    return video;
};

// ---------------- shared helper: timedtext / prefetch ----------------
const createTimedtextSandbox = ({
    href = 'https://www.youtube.com/watch?v=abc',
    bufferedEntries = [],
    fetchImpl
} = {}) => {
    const observers = [];
    const fetched = [];
    class FakePerformanceObserver {
        constructor(callback) {
            this.callback = callback;
            observers.push(this);
        }
        observe() {}
        disconnect() {}
    }
    const sandbox = makeSandbox({
        location: { href },
        performance: { getEntriesByType: (type) => (type === 'resource' ? bufferedEntries : []) },
        PerformanceObserver: FakePerformanceObserver,
        fetch: (url, options) => {
            fetched.push({ url, options });
            return (fetchImpl || (() => Promise.resolve({ ok: true, status: 200, text: async () => '{"events":[]}', json: async () => ({ events: [] }) })))(
                url,
                options
            );
        },
        document: { querySelectorAll: () => [] }
    });
    sandbox.GestureExtension.shared.domUtils = { queryAllDeep: () => [] };
    for (const file of [
        'content/youtube-subtitles/constants.js',
        'content/youtube-subtitles/caption-source.js',
        'content/youtube-subtitles/timedtext-source.js',
        'content/youtube-subtitles/prefetch.js'
    ]) {
        load(sandbox, file);
    }
    const emit = (...names) => observers.forEach((o) => o.callback({ getEntries: () => names.map((name) => ({ name })) }));
    return { sandbox, ns: sandbox.GestureExtension.youtubeSubtitles, fetched, emit };
};

// ---------------- shared helper: translator ----------------
const loadTranslatorEnv = (sendRuntimeMessage) => {
    const sandbox = makeSandbox();
    sandbox.GestureExtension.shared.messaging = { sendRuntimeMessage };
    load(sandbox, 'shared/translate-core.js');
    load(sandbox, 'shared/lang-detect.js');
    load(sandbox, 'content/youtube-subtitles/translator.js');
    return {
        sandbox,
        translateCore: sandbox.GestureExtension.shared.translateCore,
        translator: sandbox.GestureExtension.youtubeSubtitles.translator
    };
};

// ---------------- shared helper: tts ----------------
class FakeUtterance {
    constructor(text) {
        this.text = text;
    }
}

const createSynth = (voices = [], { withEventTarget = true } = {}) => {
    const synth = {
        voices: [...voices],
        spoken: [],
        cancelled: 0,
        resumeCalls: 0,
        speaking: false,
        pending: false,
        paused: false,
        onvoiceschanged: null,
        getVoices: () => synth.voices,
        speak(utterance) {
            synth.spoken.push(utterance);
        },
        cancel() {
            synth.cancelled += 1;
            synth.speaking = false;
        },
        pause() {
            synth.paused = true;
        },
        resume() {
            synth.resumeCalls += 1;
            synth.paused = false;
        }
    };
    if (withEventTarget) {
        synth.listeners = {};
        synth.addEventListener = (name, fn) => {
            (synth.listeners[name] ||= []).push(fn);
        };
        synth.removeEventListener = (name, fn) => {
            synth.listeners[name] = (synth.listeners[name] || []).filter((f) => f !== fn);
        };
        synth.listenerCount = (name) => (synth.listeners[name] || []).length;
        synth.emit = (name) => (synth.listeners[name] || []).slice().forEach((fn) => fn());
    }
    return synth;
};

const loadTtsEnv = (extraSandbox = {}) => {
    const sandbox = makeSandbox({
        SpeechSynthesisUtterance: FakeUtterance,
        ...extraSandbox
    });
    load(sandbox, 'shared/namespace.js');
    load(sandbox, 'shared/viewport-core.js');
    load(sandbox, 'content/youtube-subtitles/constants.js');
    load(sandbox, 'content/youtube-subtitles/tts-speaker.js');
    load(sandbox, 'content/youtube-subtitles/tts-scheduler.js');
    return { sandbox, ns: sandbox.GestureExtension.youtubeSubtitles };
};

// ---------------- shared helper: youtube dom ----------------
const createYtDomHarness = () => {
    const document = createDocument();
    const bindCalls = [];
    const sandbox = makeSandbox({
        document,
        HTMLElement: FakeElement,
        innerWidth: 1280,
        innerHeight: 800,
        location: { hostname: 'www.youtube.com', href: 'https://www.youtube.com/watch?v=vid' },
        getSelection: () => ({ toString: () => '' }),
        requestAnimationFrame: (cb) => {
            cb();
            return 1;
        },
        cancelAnimationFrame: () => {}
    });
    sandbox.GestureExtension.shared = {
        domUtils: { queryDeep: () => null, queryAllDeep: () => [] },
        floatingCore: {
            icons: { translate: '', translateActive: '' },
            ensureSharedActionButtonStyles() {},
            stopFloatingEvent: (e) => e?.stopPropagation?.(),
            clampFixedPosition: ({ left = 0, top = 0, width = 0, height = 0, margin = 12 }) => ({
                left: Math.min(Math.max(Number(left) || 0, margin), Math.max(margin, sandbox.innerWidth - width - margin)),
                top: Math.min(Math.max(Number(top) || 0, margin), Math.max(margin, sandbox.innerHeight - height - margin))
            }),
            createPositionStorage: () => ({ load: async () => ({ left: 20, top: 20 }), save() {} }),
            createActionButton: ({ id, parent }) => {
                const element = new FakeElement('button', id);
                element.type = 'button';
                if (parent) parent.appendChild(element);
                return {
                    element,
                    setPosition(left, top) {
                        element.style.left = `${left}px`;
                        element.style.top = `${top}px`;
                    }
                };
            },
            bindDragBehavior: (options) => {
                bindCalls.push(options);
                return () => {};
            }
        }
    };
    load(sandbox, 'content/youtube-subtitles/constants.js');
    const domCode = [
        'content/youtube-subtitles/dom-positioning.js',
        'content/youtube-subtitles/dom-controls.js',
        'content/youtube-subtitles/dom.js',
        'content/youtube-subtitles/dom-drag.js'
    ]
        .map((f) => fs.readFileSync(path.join(ROOT, f), 'utf8'))
        .join('\n');
    vm.runInContext(domCode, sandbox, { filename: 'content/youtube-subtitles/dom.js' });
    return { sandbox, document, ns: sandbox.GestureExtension.youtubeSubtitles, bindCalls };
};

module.exports = async ({ runTest }) => {
    // =========================================================================
    // shared/dom-utils.js
    // =========================================================================
    await runTest('audit dom-utils: sanitizeFilename strips control chars, trailing dots/spaces, reserved names, and truncates long titles', () => {
        const sandbox = makeSandbox();
        load(sandbox, 'shared/dom-utils.js');
        const { sanitizeFilename } = sandbox.GestureExtension.shared.domUtils;

        const withCtrl = sanitizeFilename('clip\x00\x07\x1fname');
        // eslint-disable-next-line no-control-regex
        assert.ok(!/[\x00-\x1f]/.test(withCtrl), `control chars must be stripped, got ${JSON.stringify(withCtrl)}`);

        const trailing = sanitizeFilename('report. . .   ');
        assert.ok(!/[.\s]$/.test(trailing), `trailing dots/spaces must be stripped, got ${JSON.stringify(trailing)}`);

        for (const reserved of ['CON', 'nul', 'COM1', 'LPT1.txt']) {
            const safe = sanitizeFilename(reserved);
            assert.ok(safe.length > 0, `${reserved} must remain non-empty`);
            assert.ok(
                !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(safe),
                `Windows reserved name ${reserved} must be neutralized, got ${JSON.stringify(safe)}`
            );
        }

        const longOut = sanitizeFilename('a'.repeat(300));
        assert.ok(longOut.length > 0 && longOut.length <= 200, `300-char title must be truncated safely, got length ${longOut.length}`);
    });

    // =========================================================================
    // content/video-screenshot/capture-video.js
    // =========================================================================
    await runTest('audit capture-video: detects DRM (video.mediaKeys) and reports error instead of drawing black', async () => {
        const toasts = [];
        const draws = [];
        const video = {
            isConnected: true,
            readyState: 4,
            videoWidth: 640,
            videoHeight: 360,
            mediaKeys: { keySystem: 'com.widevine.alpha' },
            getBoundingClientRect: () => ({ left: 0, top: 0, width: 640, height: 360, right: 640, bottom: 360 })
        };
        const sandbox = makeSandbox({
            innerWidth: 1200,
            innerHeight: 800,
            document: {
                querySelectorAll: () => [video],
                createElement: () => ({
                    width: 0,
                    height: 0,
                    getContext: () => ({ drawImage: (...a) => draws.push(a) }),
                    toDataURL: () => 'data:image/png;base64,black'
                })
            }
        });
        const ext = sandbox.GestureExtension;
        ext.shared.domUtils = { queryAllDeep: () => [] };
        ext.shared.toastCore = { createToast: (m) => toasts.push(m) };
        ext.shared.tabActions = { downloadDataUrl: async () => ({ ok: true }) };
        ext.videoScreenshot = {
            CONFIG: { minVideoWidth: 200, minVideoHeight: 150 },
            buildFilename: () => 'drm.png',
            fallbackDownload: () => true
        };
        load(sandbox, 'content/video-screenshot/capture-video.js');
        ext.videoScreenshot.createCaptureVideo({ isFeatureEnabled: () => true }).captureActiveVideo();
        await flush();

        assert.equal(draws.length, 0, 'DRM-protected video must not be drawn');
        assert.ok(!toasts.some((m) => /Đã lưu/.test(m)), `must not report saved for DRM video: ${toasts.join('|')}`);
        assert.ok(
            toasts.some((m) => /DRM|bảo vệ|protected|không thể chụp/i.test(m)),
            `must show clear DRM/protected error toast, got: ${toasts.join('|')}`
        );
    });

    await runTest('audit capture-video: re-entrancy guard prevents concurrent captures during active capture', async () => {
        const pending = deferred();
        let downloadCalls = 0;
        let draws = 0;
        const video = {
            isConnected: true,
            readyState: 4,
            videoWidth: 640,
            videoHeight: 360,
            getBoundingClientRect: () => ({ left: 0, top: 0, width: 640, height: 360, right: 640, bottom: 360 })
        };
        const sandbox = makeSandbox({
            innerWidth: 1200,
            innerHeight: 800,
            document: {
                querySelectorAll: () => [video],
                createElement: () => ({
                    width: 0,
                    height: 0,
                    getContext: () => ({
                        drawImage: () => {
                            draws += 1;
                        }
                    }),
                    toDataURL: () => 'data:image/png;base64,x'
                })
            }
        });
        const ext = sandbox.GestureExtension;
        ext.shared.domUtils = { queryAllDeep: () => [] };
        ext.shared.toastCore = { createToast() {} };
        ext.shared.tabActions = {
            downloadDataUrl: () => {
                downloadCalls += 1;
                return pending.promise;
            }
        };
        ext.videoScreenshot = {
            CONFIG: { minVideoWidth: 200, minVideoHeight: 150 },
            buildFilename: () => 'a.png',
            fallbackDownload: () => true
        };
        load(sandbox, 'content/video-screenshot/capture-video.js');
        const capture = ext.videoScreenshot.createCaptureVideo({ isFeatureEnabled: () => true });

        capture.captureActiveVideo();
        capture.captureActiveVideo();
        await flush();
        assert.equal(draws, 1, 'second capture while first is active must be ignored');
        assert.equal(downloadCalls, 1, 'only one downloadDataUrl call while capturing');

        pending.resolve({ ok: true });
        await flush();
        capture.captureActiveVideo();
        await flush();
        assert.equal(draws, 2, 'guard must release after capture settles');
    });

    await runTest('audit capture-video: shows toast (not silent false) when video dimensions become 0', async () => {
        const toasts = [];
        let reads = 0;
        const video = {
            isConnected: true,
            readyState: 4,
            get videoWidth() {
                reads += 1;
                // Non-zero when pickLargestVisible runs, 0 when captureVideoFrame checks it.
                return reads === 1 ? 640 : 0;
            },
            videoHeight: 360,
            getBoundingClientRect: () => ({ left: 0, top: 0, width: 640, height: 360, right: 640, bottom: 360 })
        };
        const sandbox = makeSandbox({
            innerWidth: 1200,
            innerHeight: 800,
            document: {
                querySelectorAll: () => [video],
                createElement: () => {
                    throw new Error('should not allocate canvas for 0-dimension video');
                }
            }
        });
        const ext = sandbox.GestureExtension;
        ext.shared.domUtils = { queryAllDeep: () => [] };
        ext.shared.toastCore = { createToast: (m) => toasts.push(m) };
        ext.shared.tabActions = { downloadDataUrl: async () => ({ ok: true }) };
        ext.videoScreenshot = {
            CONFIG: { minVideoWidth: 200, minVideoHeight: 150 },
            buildFilename: () => 'zero.png',
            fallbackDownload: () => true
        };
        load(sandbox, 'content/video-screenshot/capture-video.js');
        ext.videoScreenshot.createCaptureVideo({ isFeatureEnabled: () => true }).captureActiveVideo();
        await flush();

        assert.ok(toasts.length >= 1, 'must display a toast instead of silently returning false');
        assert.ok(!toasts.some((m) => /Đã lưu/.test(m)), 'must not claim success for 0-dimension video');
    });

    await runTest('audit capture-video: pickLargestVisible skips hidden/opacity:0/readyState<2 videos and prefers viewport intersection area', () => {
        const makeVideo = (id, rect, { readyState = 4, style = {} } = {}) => ({
            id,
            isConnected: true,
            readyState,
            videoWidth: 1280,
            videoHeight: 720,
            _style: { visibility: 'visible', opacity: '1', display: 'block', ...style },
            getBoundingClientRect: () => rect
        });
        const visibleSmall = makeVideo('visible-small', { left: 200, top: 100, width: 400, height: 300, right: 600, bottom: 400 });
        const hiddenBig = makeVideo('hidden-big', { left: 0, top: 0, width: 900, height: 700, right: 900, bottom: 700 }, { style: { visibility: 'hidden' } });
        const transparentBig = makeVideo('opacity0-big', { left: 0, top: 0, width: 900, height: 700, right: 900, bottom: 700 }, { style: { opacity: '0' } });
        const placeholderBig = makeVideo('placeholder-big', { left: 0, top: 0, width: 900, height: 700, right: 900, bottom: 700 }, { readyState: 1 });
        // Large rect but only 100x600=60000 inside viewport vs 400x300=120000 for visibleSmall.
        const mostlyOffscreen = makeVideo('offscreen-big', { left: -900, top: 0, width: 1000, height: 600, right: 100, bottom: 600 });

        let list = [hiddenBig, transparentBig, placeholderBig, mostlyOffscreen, visibleSmall];
        const sandbox = makeSandbox({
            innerWidth: 1200,
            innerHeight: 800,
            getComputedStyle: (el) => el._style,
            document: { querySelectorAll: () => list, createElement: () => ({}) }
        });
        const ext = sandbox.GestureExtension;
        ext.shared.domUtils = { queryAllDeep: () => [] };
        ext.videoScreenshot = {
            CONFIG: { minVideoWidth: 200, minVideoHeight: 150 },
            buildFilename: () => 'v.png',
            fallbackDownload: () => true
        };
        load(sandbox, 'content/video-screenshot/capture-video.js');
        const capture = ext.videoScreenshot.createCaptureVideo({ isFeatureEnabled: () => true });

        assert.equal(capture.findActiveVideo(), visibleSmall, 'must skip hidden/opacity:0/readyState<2 and prefer largest viewport intersection');
        list = [hiddenBig, visibleSmall];
        assert.equal(capture.findActiveVideo(), visibleSmall, 'must ignore visibility:hidden');
        list = [transparentBig, visibleSmall];
        assert.equal(capture.findActiveVideo(), visibleSmall, 'must ignore opacity:0');
        list = [placeholderBig, visibleSmall];
        assert.equal(capture.findActiveVideo(), visibleSmall, 'must ignore readyState<2 placeholder');
        list = [mostlyOffscreen, visibleSmall];
        assert.equal(capture.findActiveVideo(), visibleSmall, 'must prefer larger viewport intersection area');
    });

    // =========================================================================
    // content/video-screenshot/trigger.js, capture-region.js, controller.js
    // =========================================================================
    await runTest('audit trigger: ref-counted setSuppressed keeps trigger hidden during nested suppressions (F4 during recording)', () => {
        let hidden = true;
        let showCalls = 0;
        let hideCalls = 0;
        const element = new FakeElement('button');
        const sandbox = makeSandbox({
            requestAnimationFrame: (cb) => {
                cb();
                return 1;
            },
            cancelAnimationFrame: () => {}
        });
        const ext = sandbox.GestureExtension;
        ext.shared.floatingCore = {
            createPositionStorage: () => ({ load: () => new Promise(() => {}), save() {} }),
            createActionButton: () => ({
                element,
                setPosition() {},
                show() {
                    hidden = false;
                    showCalls += 1;
                },
                hide() {
                    hidden = true;
                    hideCalls += 1;
                },
                destroy() {}
            }),
            bindDragBehavior: () => () => {},
            clampFixedPosition: (p) => p,
            stopFloatingEvent() {}
        };
        ext.videoScreenshot = {
            CONFIG: { triggerSize: 46, triggerMargin: 12, shortcutKey: 's' },
            ICON: '',
            getDefaultTriggerPosition: () => ({ left: 0, top: 0 })
        };
        load(sandbox, 'content/video-screenshot/trigger.js');
        const trigger = ext.videoScreenshot.createTrigger({ isFeatureEnabled: () => true }, { findActiveVideo: () => ({}) });

        trigger.syncTrigger();
        assert.equal(hidden, false, 'initially shown');

        trigger.setSuppressed(true); // screen recorder starts
        assert.equal(hidden, true, 'hidden while recording');
        const showsBeforeF4 = showCalls;
        trigger.setSuppressed(true); // F4 region capture starts
        trigger.setSuppressed(false); // F4 region capture ends while recording still active
        assert.equal(hidden, true, 'must stay hidden because screen recording suppression is still active');
        assert.equal(showCalls, showsBeforeF4, 'must not show trigger during nested unsuppress');

        trigger.setSuppressed(false); // screen recorder ends
        assert.equal(hidden, false, 'shown once all suppressions are released');

        // Extra release must not underflow counter.
        trigger.setSuppressed(false);
        trigger.setSuppressed(true);
        assert.equal(hidden, true, 'extra setSuppressed(false) must not break subsequent hide');
        assert.ok(hideCalls >= 2);
    });

    await runTest('audit capture-region: multi-touch pointer isolation ignores second pointerId during drag selection', () => {
        const document = createDocument();
        const sandbox = makeSandbox({ innerWidth: 800, innerHeight: 600, document });
        const ext = sandbox.GestureExtension;
        ext.videoScreenshot = {
            CONFIG: { minRegionSize: 8 },
            buildFilename: () => 'r.png',
            fallbackDownload: () => true
        };
        load(sandbox, 'content/video-screenshot/capture-region.js');
        const regionApi = ext.videoScreenshot.createCaptureRegion({ isFeatureEnabled: () => true });

        let completed = null;
        let cancelled = false;
        assert.equal(
            regionApi.startRegionMode({
                onComplete: (r) => {
                    completed = r;
                },
                onCancel: () => {
                    cancelled = true;
                }
            }),
            true
        );
        const overlay = document.documentElement.children.find((c) => c.className === 'gesture-screen-screenshot-overlay');
        const box = overlay.children.find((c) => c.className === 'gesture-screen-screenshot-box');
        const ev = (props) => ({ button: 0, preventDefault() {}, stopPropagation() {}, ...props });

        overlay.emit('pointerdown', ev({ pointerId: 1, clientX: 10, clientY: 10 }));
        overlay.emit('pointermove', ev({ pointerId: 2, clientX: 500, clientY: 500 }));
        assert.notEqual(box.style.width, '490px', 'second pointer move must be ignored');

        overlay.emit('pointerup', ev({ pointerId: 2, clientX: 500, clientY: 500 }));
        assert.equal(completed, null, 'second pointer up must not complete selection');
        assert.equal(regionApi.isRegionModeActive(), true, 'region mode must remain active');

        overlay.emit('pointercancel', ev({ pointerId: 2 }));
        assert.equal(cancelled, false, 'second pointer cancel must not abort active drag');

        overlay.emit('pointermove', ev({ pointerId: 1, clientX: 210, clientY: 160 }));
        overlay.emit('pointerup', ev({ pointerId: 1, clientX: 210, clientY: 160 }));
        assert.deepEqual({ ...completed }, { left: 10, top: 10, width: 200, height: 150 }, 'primary pointer still completes drag');
    });

    await runTest('audit capture-region: downloadRegion clamps sx/sy/sw/sh to natural image bounds and handles zero viewport', async () => {
        const draws = [];
        let restored = 0;
        const sandbox = makeSandbox({
            innerWidth: 800,
            innerHeight: 600,
            requestAnimationFrame: (cb) => {
                cb();
                return 1;
            },
            Image: class FakeImage {
                constructor() {
                    this.naturalWidth = 800;
                    this.naturalHeight = 600;
                }
                set src(_) {
                    queueMicrotask(() => this.onload?.());
                }
            },
            document: {
                querySelectorAll: () => [],
                createElement: () => ({
                    width: 0,
                    height: 0,
                    getContext: () => ({ drawImage: (...a) => draws.push(a) }),
                    toDataURL: () => 'data:image/png;base64,ok'
                })
            }
        });
        const ext = sandbox.GestureExtension;
        ext.shared.tabActions = {
            captureVisibleTab: async () => ({ ok: true, url: 'data:image/png;base64,full' }),
            downloadDataUrl: async () => ({ ok: true })
        };
        ext.videoScreenshot = {
            CONFIG: { minRegionSize: 8 },
            buildFilename: () => 'crop.png',
            fallbackDownload: () => true
        };
        load(sandbox, 'content/video-screenshot/capture-region.js');
        const regionApi = ext.videoScreenshot.createCaptureRegion({
            isFeatureEnabled: () => true,
            suspendFloatingOverlays() {},
            restoreFloatingOverlays() {
                restored += 1;
            }
        });

        await regionApi.downloadRegion({ left: 750, top: 550, width: 100, height: 100 });
        assert.equal(draws.length, 1);
        const [, sx, sy, sw, sh] = draws[0];
        assert.ok(
            sx >= 0 && sy >= 0 && sw > 0 && sh > 0 && sx + sw <= 800 && sy + sh <= 600,
            `crop rect must fit image bounds, got ${sx},${sy},${sw},${sh}`
        );

        sandbox.innerWidth = 0;
        sandbox.innerHeight = 0;
        const drawsBefore = draws.length;
        const restoredBefore = restored;
        await regionApi.downloadRegion({ left: 10, top: 10, width: 100, height: 100 });
        assert.equal(draws.length, drawsBefore, 'zero viewport must not draw NaN/Infinity crop');
        assert.equal(restored, restoredBefore + 1, 'overlays restored on zero-viewport bail');
    });

    await runTest('audit capture-region: waitForNextPaint resolves via timeout fallback when rAF is throttled', async () => {
        let captureCalls = 0;
        let restored = 0;
        const sandbox = makeSandbox({
            innerWidth: 800,
            innerHeight: 600,
            // Throttled background tab: rAF never fires.
            requestAnimationFrame: () => 1,
            cancelAnimationFrame: () => {},
            Image: class FakeImage {
                constructor() {
                    this.naturalWidth = 800;
                    this.naturalHeight = 600;
                }
                set src(_) {
                    queueMicrotask(() => this.onload?.());
                }
            },
            document: {
                querySelectorAll: () => [],
                createElement: () => ({
                    width: 0,
                    height: 0,
                    getContext: () => ({ drawImage() {} }),
                    toDataURL: () => 'data:image/png;base64,ok'
                })
            }
        });
        const ext = sandbox.GestureExtension;
        ext.shared.tabActions = {
            captureVisibleTab: async () => {
                captureCalls += 1;
                return { ok: true, url: 'data:image/png;base64,full' };
            },
            downloadDataUrl: async () => ({ ok: true })
        };
        ext.videoScreenshot = {
            CONFIG: { minRegionSize: 8 },
            buildFilename: () => 'raf.png',
            fallbackDownload: () => true
        };
        load(sandbox, 'content/video-screenshot/capture-region.js');
        const regionApi = ext.videoScreenshot.createCaptureRegion({
            isFeatureEnabled: () => true,
            suspendFloatingOverlays() {},
            restoreFloatingOverlays() {
                restored += 1;
            }
        });

        const res = await settleWithin(regionApi.downloadRegion({ left: 0, top: 0, width: 100, height: 100 }), 400);
        assert.notEqual(res, '__timeout__', 'downloadRegion must not hang forever when rAF is throttled');
        assert.equal(captureCalls, 1, 'capture proceeds after fallback timeout');
        assert.equal(restored, 1, 'floating overlays restored after throttled rAF capture');
    });

    await runTest('audit trigger: late posStorage.load() does not clobber user drag or run after destroy()', async () => {
        const makeEnv = () => {
            const pendingLoad = deferred();
            const positions = [];
            let dragCfg = null;
            const element = new FakeElement('button');
            const sandbox = makeSandbox({
                requestAnimationFrame: (cb) => {
                    cb();
                    return 1;
                },
                cancelAnimationFrame: () => {}
            });
            const ext = sandbox.GestureExtension;
            ext.shared.floatingCore = {
                createPositionStorage: () => ({ load: () => pendingLoad.promise, save() {} }),
                createActionButton: () => ({
                    element,
                    setPosition: (left, top) => positions.push([left, top]),
                    show() {},
                    hide() {},
                    destroy() {}
                }),
                bindDragBehavior: (cfg) => {
                    dragCfg = cfg;
                    return () => {};
                },
                clampFixedPosition: (p) => p,
                stopFloatingEvent() {}
            };
            ext.videoScreenshot = {
                CONFIG: { triggerSize: 46, triggerMargin: 12, shortcutKey: 's' },
                ICON: '',
                getDefaultTriggerPosition: () => ({ left: 0, top: 0 })
            };
            load(sandbox, 'content/video-screenshot/trigger.js');
            const trigger = ext.videoScreenshot.createTrigger({ isFeatureEnabled: () => true }, { findActiveVideo: () => ({}) });
            return { trigger, pendingLoad, positions, getDragCfg: () => dragCfg };
        };

        const dragEnv = makeEnv();
        dragEnv.trigger.syncTrigger();
        dragEnv.getDragCfg().onMove({ event: {}, deltaX: 50, deltaY: 25, origin: { left: 10, top: 10 } });
        const afterDrag = dragEnv.positions.length;
        dragEnv.pendingLoad.resolve({ left: 500, top: 400 });
        await flush();
        assert.equal(dragEnv.positions.length, afterDrag, `late storage load must not clobber user drag, got ${JSON.stringify(dragEnv.positions)}`);

        const destroyEnv = makeEnv();
        destroyEnv.trigger.syncTrigger();
        destroyEnv.trigger.destroy();
        const afterDestroy = destroyEnv.positions.length;
        destroyEnv.pendingLoad.resolve({ left: 300, top: 200 });
        await flush();
        assert.equal(destroyEnv.positions.length, afterDestroy, 'late storage load must not run after destroy()');
    });

    await runTest('audit controller: destroy() removes #gesture-video-screenshot-style', () => {
        const document = createDocument();
        const sandbox = makeSandbox({
            location: { hostname: 'news.test' },
            addEventListener() {},
            removeEventListener() {},
            MutationObserver: class {
                observe() {}
                disconnect() {}
            },
            document
        });
        const ext = sandbox.GestureExtension;
        ext.shared.floatingCore = { icons: { camera: '' }, ensureSharedActionButtonStyles() {} };
        ext.videoScreenshot = {
            CONFIG: { triggerSize: 46 },
            createCaptureVideo: () => ({ findActiveVideo: () => null }),
            createCaptureRegion: () => ({ cancelRegionMode() {} }),
            createScreenRecorder: () => ({ stopScreenRecording() {} }),
            createTrigger: () => ({ ensureTrigger() {}, syncTrigger() {}, setSuppressed() {}, destroy() {} }),
            createInteractions: () => ({ bindKeyboardShortcut: () => () => {} })
        };
        load(sandbox, 'content/video-screenshot/ui.js');
        load(sandbox, 'content/video-screenshot/controller.js');
        const controller = ext.videoScreenshot.createController({ getConfig: () => ({ videoScreenshot: { enabled: true } }) });
        assert.ok(document.getElementById('gesture-video-screenshot-style'), 'style injected on init');
        controller.destroy();
        assert.equal(document.getElementById('gesture-video-screenshot-style'), null, 'style must be removed on destroy()');
    });

    // =========================================================================
    // content/video-screenshot/screen-recorder.js
    // =========================================================================
    await runTest('audit screen-recorder: warns or avoids wrong viewport crop when displaySurface is non-browser', async () => {
        const env = setupRecorder({
            trackSettings: { displaySurface: 'monitor' },
            videoWidth: 1920,
            videoHeight: 1080,
            innerWidth: 800,
            innerHeight: 600
        });
        await startRecordingFlow(env, { left: 100, top: 100, width: 300, height: 200 });
        const warned = env.state.toasts.some((m) => /tab|trình duyệt|browser|màn hình|cửa sổ|toàn|cắt|crop|khớp/i.test(m));
        const aborted = env.state.instances.length === 0;
        const fullFrame =
            env.state.draws.length > 0 &&
            (() => {
                const [, sx, sy, sw, sh] = env.state.draws.at(-1);
                return sx === 0 && sy === 0 && sw === 1920 && sh === 1080;
            })();
        assert.ok(
            warned || aborted || fullFrame,
            `non-browser displaySurface must warn, abort, or disable viewport crop; toasts=${JSON.stringify(env.state.toasts)} draws=${JSON.stringify(env.state.draws)}`
        );
    });

    await runTest('audit screen-recorder: attaches error listener to MediaRecorder and cleans up on encoder error', async () => {
        const env = setupRecorder();
        await startRecordingFlow(env);
        const rec = env.state.instances[0];
        assert.ok((rec.listeners.error || []).length >= 1, 'MediaRecorder must have an error listener');
        const control = env.documentElement.children.find((c) => c.className === 'gesture-screen-record-control');
        const border = env.documentElement.children.find((c) => c.className === 'gesture-screen-record-border');
        rec.__emit('error', { error: new Error('encoder failed') });
        await flush();

        assert.equal(env.api.isRecording(), false, 'recording state cleared on encoder error');
        assert.ok(env.tracks.every((t) => t.stopped >= 1), 'tracks stopped on encoder error');
        assert.equal(control?.parentNode, null, 'control UI removed on encoder error');
        assert.equal(border?.parentNode, null, 'border UI removed on encoder error');
        assert.ok(env.state.toasts.length >= 1, 'error toast shown on encoder error');
    });

    await runTest('audit screen-recorder: keeps rAF ID and rVFC ID strictly separate', async () => {
        const rvfcEnv = setupRecorder({ useRvfc: true });
        await startRecordingFlow(rvfcEnv);
        rvfcEnv.api.stopScreenRecording();
        await flush();
        assert.ok(rvfcEnv.state.cancelledRvfcIds.length >= 1, 'rVFC ID must be passed to cancelVideoFrameCallback');
        for (const id of rvfcEnv.state.cancelledRvfcIds) {
            assert.ok(!rvfcEnv.state.cancelledRafIds.includes(id), `rVFC ID ${id} must never be passed to cancelAnimationFrame`);
        }

        const rafEnv = setupRecorder({ useRvfc: false });
        await startRecordingFlow(rafEnv);
        rafEnv.api.stopScreenRecording();
        await flush();
        assert.ok(rafEnv.state.cancelledRafIds.length >= 1, 'rAF ID must be passed to cancelAnimationFrame');
        assert.equal(rafEnv.state.cancelledRvfcIds.length, 0, 'rAF ID must never be passed to cancelVideoFrameCallback');
    });

    await runTest('audit screen-recorder: guards destroyed/cancelled after await getDisplayMedia()', async () => {
        const displayMedia = deferred();
        const env = setupRecorder({ getDisplayMedia: () => displayMedia.promise });
        env.api.toggleScreenRecording();
        await flush();
        // Controller destroy() calls destroy() if available, otherwise stopScreenRecording().
        if (typeof env.api.destroy === 'function') env.api.destroy();
        else env.api.stopScreenRecording();

        displayMedia.resolve(env.stream);
        await flush();
        assert.equal(env.getRegionArgs(), null, 'must not enter region mode after stop/destroy during getDisplayMedia prompt');
        assert.ok(env.tracks.every((t) => t.stopped >= 1), 'resolved stream tracks must be stopped immediately');
    });

    await runTest('audit screen-recorder: cleans up stream/UI/chunks and clears video.srcObject if Blob or stop throws', async () => {
        // Sub-case A: new Blob(...) throws OOM in stop handler.
        const oomEnv = setupRecorder();
        const oomVideo = await startRecordingFlow(oomEnv);
        const oomControl = oomEnv.documentElement.children.find((c) => c.className === 'gesture-screen-record-control');
        const oomBorder = oomEnv.documentElement.children.find((c) => c.className === 'gesture-screen-record-border');
        const OriginalBlob = oomEnv.sandbox.Blob;
        oomEnv.sandbox.Blob = class BoomBlob {
            constructor() {
                throw new RangeError('Out of memory');
            }
        };
        try {
            oomEnv.api.stopScreenRecording();
            await flush();
        } finally {
            oomEnv.sandbox.Blob = OriginalBlob;
        }
        assert.equal(oomEnv.api.isRecording(), false, 'OOM Blob must still clear recording state');
        assert.ok(oomEnv.tracks.every((t) => t.stopped >= 1), 'OOM Blob must still stop stream tracks');
        assert.equal(oomControl?.parentNode, null, 'OOM Blob must still remove control UI');
        assert.equal(oomBorder?.parentNode, null, 'OOM Blob must still remove border UI');
        assert.equal(oomVideo.srcObject, null, 'recorderVideo.srcObject must be cleared on cleanup');
        assert.equal(oomEnv.state.errors.length, 0, 'OOM Blob error must be caught cleanly');

        // Sub-case B: recorder.stop() throws.
        const stopEnv = setupRecorder({ stopThrows: true });
        const stopVideo = await startRecordingFlow(stopEnv);
        stopEnv.api.stopScreenRecording();
        await flush();
        assert.equal(stopEnv.api.isRecording(), false, 'throwing stop() must still clean up recorder');
        assert.ok(stopEnv.tracks.every((t) => t.stopped >= 1), 'throwing stop() must still stop tracks');
        assert.equal(stopVideo.srcObject, null, 'throwing stop() must still clear recorderVideo.srcObject');
    });

    await runTest('audit screen-recorder: guards missing isTypeSupported, uses avc1 for MP4, rounds odd sw/sh, and catches pause errors', async () => {
        // A: missing MediaRecorder.isTypeSupported
        const noSupportEnv = setupRecorder({ noIsTypeSupported: true });
        await startRecordingFlow(noSupportEnv);
        assert.equal(noSupportEnv.state.instances.length, 1, 'recording starts even if isTypeSupported is missing');

        // B: standard avc1 instead of h264 in MP4 candidate
        const mimeEnv = setupRecorder({ supported: () => false });
        await startRecordingFlow(mimeEnv);
        assert.ok(
            mimeEnv.state.checkedMimeTypes.some((t) => t.includes('avc1')),
            `expected MP4 candidate with avc1, checked: ${JSON.stringify(mimeEnv.state.checkedMimeTypes)}`
        );
        assert.ok(
            !mimeEnv.state.checkedMimeTypes.some((t) => t.includes('h264')),
            `must not use non-standard h264 codec string: ${JSON.stringify(mimeEnv.state.checkedMimeTypes)}`
        );

        // C: odd sw/sh rounded to even dimensions
        const oddEnv = setupRecorder({ videoWidth: 800, videoHeight: 600, innerWidth: 800, innerHeight: 600 });
        await startRecordingFlow(oddEnv, { left: 0, top: 0, width: 301, height: 201 });
        const canvas = oddEnv.state.createdCanvases.at(-1);
        assert.equal(canvas.width % 2, 0, `canvas width must be even, got ${canvas.width}`);
        assert.equal(canvas.height % 2, 0, `canvas height must be even, got ${canvas.height}`);

        // D: pause error caught cleanly
        const pauseEnv = setupRecorder({ pauseThrows: true });
        await startRecordingFlow(pauseEnv);
        const control = pauseEnv.documentElement.children.find((c) => c.className === 'gesture-screen-record-control');
        const pauseBtn = control.children.find((c) => c.className.includes('pause'));
        assert.doesNotThrow(() => pauseBtn.emit('click', { preventDefault() {}, stopPropagation() {} }), 'pause exception must be caught');
    });

    // =========================================================================
    // content/youtube-subtitles/timedtext-source.js & page-events.js
    // =========================================================================
    await runTest('audit timedtext: readTimedTextUrl rejects http:// timedtext URLs (requires https:)', async () => {
        const httpUrl = 'http://www.youtube.com/api/timedtext?v=abc&lang=en&fmt=srv3&pot=TOK';
        const env = createTimedtextSandbox({ bufferedEntries: [{ name: httpUrl }] });
        env.ns.timedtextSource.startCapture();
        assert.equal(env.ns.timedtextSource.getCapturedTrack('abc'), null, 'http:// timedtext URL must not be captured');
        const cues = await env.ns.timedtextSource.ensureCuesForVideo(null, { videoId: 'abc', url: httpUrl });
        assert.deepEqual([...cues], []);
        assert.equal(env.fetched.length, 0, 'no credentialed fetch over insecure http://');
    });

    await runTest('audit timedtext: updated live/segment URL with same lang|kind|tlang refreshes cues', async () => {
        let call = 0;
        const env = createTimedtextSandbox({
            bufferedEntries: [{ name: 'https://www.youtube.com/api/timedtext?v=abc&lang=en&pot=TOK&live=1&sq=1' }],
            fetchImpl: async () => {
                call += 1;
                return {
                    ok: true,
                    status: 200,
                    text: async () => JSON.stringify({ events: [{ tStartMs: call * 1000, dDurationMs: 2000, segs: [{ utf8: `segment ${call}` }] }] }),
                    json: async () => ({ events: [{ tStartMs: call * 1000, dDurationMs: 2000, segs: [{ utf8: `segment ${call}` }] }] })
                };
            }
        });
        env.ns.timedtextSource.startCapture();
        const first = await env.ns.timedtextSource.ensureCuesForVideo(null, { videoId: 'abc' });
        assert.equal(first[0]?.text, 'segment 1');

        env.emit('https://www.youtube.com/api/timedtext?v=abc&lang=en&pot=TOK&live=1&sq=2');
        const second = await env.ns.timedtextSource.ensureCuesForVideo(null, { videoId: 'abc' });
        assert.equal(second[0]?.text, 'segment 2', 'new segment URL must refresh cues instead of freezing on segment 1');
        assert.equal(env.ns.timedtextSource.getCachedCues('abc')[0]?.text, 'segment 2');
    });

    await runTest('audit page-events: yt-navigate-finish clears timedtextSource cache and clearCache() clears captured tracks', () => {
        // Part A: page-events calls timedtextSource.clearCache() on yt-navigate-finish.
        let timedtextCleared = 0;
        const docListeners = new Map();
        const sandbox = makeSandbox({
            HTMLElement: FakeElement,
            location: { href: 'https://www.youtube.com/watch?v=v1' },
            document: {
                activeElement: null,
                addEventListener: (t, fn) => docListeners.set(t, fn),
                removeEventListener: (t) => docListeners.delete(t),
                querySelector: () => null
            },
            addEventListener() {},
            removeEventListener() {},
            setTimeout: () => 1,
            clearTimeout: () => {},
            setInterval: () => 1,
            clearInterval: () => {},
            requestAnimationFrame: () => 1,
            cancelAnimationFrame: () => {}
        });
        load(sandbox, 'content/youtube-subtitles/constants.js');
        const ns = sandbox.GestureExtension.youtubeSubtitles;
        ns.isWatchPage = () => true;
        ns.translator = { clearCache() {} };
        ns.timedtextSource = {
            clearCache() {
                timedtextCleared += 1;
            }
        };
        ns.dom = { mountControlButtons() {}, removeTranslateButtons() {}, applySettingsStyles() {}, repositionContainer() {} };
        load(sandbox, 'content/youtube-subtitles/page-events.js');
        const pageEvents = ns.createPageEvents({
            state: { pageEventsBound: false, navigateTimer: 0, locationPollTimer: 0, enabled: false },
            settings: () => ({ enabled: false, ttsEnabled: false }),
            toggleTranslationMode() {},
            toggleTts() {},
            stopTranslationMode() {},
            startTranslationMode: () => false
        });
        pageEvents.bindPageEvents();
        docListeners.get('yt-navigate-finish')();
        assert.ok(timedtextCleared >= 1, 'yt-navigate-finish must clear timedtextSource cache');

        // Part B: timedtextSource.clearCache() without videoId clears captured tracks too.
        const ttEnv = createTimedtextSandbox({
            bufferedEntries: [{ name: 'https://www.youtube.com/api/timedtext?v=abc&lang=en&pot=TOK' }]
        });
        ttEnv.ns.timedtextSource.startCapture();
        assert.ok(ttEnv.ns.timedtextSource.getCapturedTrack('abc'));
        ttEnv.ns.timedtextSource.clearCache();
        assert.equal(ttEnv.ns.timedtextSource.getCapturedTrack('abc'), null, 'clearCache() must clear captured tracks');
    });

    await runTest('audit timedtext: getVideoId() prefers URL ?v= over stale video.dataset.videoId', () => {
        const env = createTimedtextSandbox({ href: 'https://www.youtube.com/watch?v=NEW_VID' });
        const staleVideo = {
            dataset: { videoId: 'OLD_VID' },
            getAttribute: (name) => (name === 'data-video-id' ? 'OLD_VID' : null)
        };
        assert.equal(env.ns.timedtextSource.getVideoId(staleVideo), 'NEW_VID');
    });

    await runTest('audit timedtext: empty 200 OK body uses EMPTY_RETRY_MS cooldown instead of 5s SyntaxError retry', async () => {
        let nowMs = 1000;
        const env = createTimedtextSandbox({
            bufferedEntries: [{ name: 'https://www.youtube.com/api/timedtext?v=abc&lang=en&pot=TOK' }],
            fetchImpl: async () => ({
                ok: true,
                status: 200,
                text: async () => '',
                json: async () => {
                    throw new SyntaxError('Unexpected end of JSON input');
                }
            })
        });
        const RealDate = env.sandbox.Date;
        env.sandbox.Date = class FakeDate extends RealDate {
            static now() {
                return nowMs;
            }
        };
        env.ns.timedtextSource.startCapture();
        assert.deepEqual([...(await env.ns.timedtextSource.ensureCuesForVideo(null, { videoId: 'abc' }))], []);
        assert.equal(env.fetched.length, 1);

        // Past FAILED_RETRY_MS (5s), still inside EMPTY_RETRY_MS (30s): must NOT retry.
        nowMs = 1000 + 6000;
        await env.ns.timedtextSource.ensureCuesForVideo(null, { videoId: 'abc' });
        assert.equal(env.fetched.length, 1, 'empty 200 OK must use 30s EMPTY_RETRY_MS, not 5s error retry');

        // Past EMPTY_RETRY_MS (30s): retries.
        nowMs = 1000 + 31000;
        await env.ns.timedtextSource.ensureCuesForVideo(null, { videoId: 'abc' });
        assert.equal(env.fetched.length, 2, 'retries after EMPTY_RETRY_MS expires');
    });

    // =========================================================================
    // content/youtube-subtitles/translator.js & prefetch.js
    // =========================================================================
    await runTest('audit translator: clearCache() bumps generation and clears pending so video A cannot poison video B', async () => {
        const reqA = deferred();
        const reqB = deferred();
        let calls = 0;
        const { translator } = loadTranslatorEnv(() => {
            calls += 1;
            return calls === 1 ? reqA.promise : reqB.promise;
        });

        const pA = translator.translateCaption('Hello', { targetLang: 'vi' });
        await flush();
        assert.equal(calls, 1);
        translator.clearCache();

        const pB = translator.translateCaption('Hello', { targetLang: 'vi' });
        await flush();
        assert.equal(calls, 2, 'clearCache() must clear pending so video B starts a fresh request');

        reqA.resolve({ translatedText: 'Xin chào A', provider: 'bergamot-offline' });
        const resA = await pA;
        assert.equal(resA.text, '', 'in-flight request from video A must be discarded');
        assert.equal(translator.hasCached('Hello'), false, 'video A result must not populate video B cache');
        assert.equal(translator.isOffline(), false, 'video A result must not flip offlineActive');

        reqB.resolve({ translatedText: 'Xin chào B', provider: 'google' });
        const resB = await pB;
        assert.equal(resB.text, 'Xin chào B');
        assert.equal(translator.getCached('Hello'), 'Xin chào B');
        assert.equal(translator.isOffline(), false);
    });

    await runTest('audit translator: translateCaption forwards signal into translateDetailed so abort cancels request', async () => {
        let seenSignal = null;
        const sandbox = makeSandbox();
        sandbox.GestureExtension.shared.messaging = { sendRuntimeMessage: () => new Promise(() => {}) };
        load(sandbox, 'shared/translate-core.js');
        const spyOrig = sandbox.GestureExtension.shared.translateCore.translateDetailed;
        sandbox.GestureExtension.shared.translateCore.translateDetailed = (text, opts) => {
            seenSignal = opts?.signal || null;
            return spyOrig(text, opts);
        };
        load(sandbox, 'shared/lang-detect.js');
        load(sandbox, 'content/youtube-subtitles/translator.js');
        const tr = sandbox.GestureExtension.youtubeSubtitles.translator;

        const ac = new AbortController();
        const pending = tr.translateCaption('Never resolves', { targetLang: 'vi', signal: ac.signal }, { signal: ac.signal });
        await flush();
        assert.equal(seenSignal, ac.signal, 'signal must be forwarded into translateCore.translateDetailed');
        ac.abort();
        const res = await settleWithin(pending, 200);
        assert.notEqual(res, '__timeout__', 'aborting signal must settle translateCaption promptly');
    });

    await runTest('audit translator: cache key includes sourceLanguage so different source languages do not collide', async () => {
        let sourceLang = 'en';
        const { translator } = loadTranslatorEnv(async (_type, payload) => ({
            translatedText: `${payload.sourceLanguage}->${payload.targetLanguage}:${payload.text}`,
            provider: 'google'
        }));
        translator.setSourceLanguageProvider(() => sourceLang);

        const enRes = await translator.translateCaption('chat', { targetLang: 'vi' });
        assert.equal(enRes.text, 'en->vi:chat');
        sourceLang = 'fr';
        const frRes = await translator.translateCaption('chat', { targetLang: 'vi' });
        assert.equal(frRes.text, 'fr->vi:chat', 'source language change must not reuse stale en->vi cache entry');
    });

    await runTest('audit prefetch: reset() keeps counting unabortable in-flight requests so concurrency stays <= PREFETCH_MAX_CONCURRENT', async () => {
        const env = createTimedtextSandbox({ href: 'https://www.youtube.com/watch?v=v1' });
        const { ns } = env;
        ns.PREFETCH_MAX_CONCURRENT = 2;
        const pending = [];
        let active = 0;
        let maxActive = 0;
        const translator = {
            hasCached: () => false,
            translateCaption(key) {
                active += 1;
                maxActive = Math.max(maxActive, active);
                const d = deferred();
                pending.push({ key, d });
                return d.promise.finally(() => {
                    active -= 1;
                });
            }
        };
        const state = { enabled: true, video: { currentTime: 0, dataset: { videoId: 'v1' }, textTracks: [] } };
        ns.timedtextSource.setCuesForVideo('v1', [
            { startTime: 10, endTime: 12, text: 'a1' },
            { startTime: 15, endTime: 17, text: 'a2' },
            { startTime: 20, endTime: 22, text: 'a3' }
        ]);
        const prefetcher = ns.createPrefetcher({ state, settings: () => ({}), translator });
        prefetcher.pump({ force: true });
        await flush();
        assert.equal(active, 2);

        prefetcher.reset();
        env.sandbox.location.href = 'https://www.youtube.com/watch?v=v2';
        ns.timedtextSource.setCuesForVideo('v2', [
            { startTime: 10, endTime: 12, text: 'b1' },
            { startTime: 15, endTime: 17, text: 'b2' }
        ]);
        state.video = { currentTime: 0, dataset: { videoId: 'v2' }, textTracks: [] };
        prefetcher.pump({ force: true });
        await flush();
        assert.ok(maxActive <= 2, `unabortable in-flight requests exceeded PREFETCH_MAX_CONCURRENT=2 (maxActive=${maxActive})`);

        // Settle the original 2; v2 cues should then run within the cap.
        pending.splice(0).forEach((entry) => entry.d.resolve({ text: 'ok', error: '' }));
        await flush();
        assert.ok(maxActive <= 2, `post-settle concurrency stayed <= 2 (maxActive=${maxActive})`);
    });

    await runTest('audit prefetch: seeking prunes/flushes stale queue so new-position cues are not dropped when full at 200', async () => {
        const env = createTimedtextSandbox();
        const { ns } = env;
        ns.PREFETCH_MAX_CONCURRENT = 1;
        ns.PREFETCH_LOOKAHEAD_SECONDS = 500;
        ns.PREFETCH_MAX_QUEUE = 200;
        const cues = [];
        for (let i = 0; i < 250; i += 1) {
            cues.push({ startTime: 10 + i, endTime: 11 + i, text: `old-${i}` });
        }
        for (let i = 0; i < 5; i += 1) {
            cues.push({ startTime: 1000 + i, endTime: 1001 + i, text: `seek-${i}` });
        }
        ns.timedtextSource.setCuesForVideo('abc', cues);

        const started = [];
        const cached = new Set();
        const inflight = [];
        const translator = {
            hasCached: (k) => cached.has(k),
            translateCaption(key) {
                started.push(key);
                const d = deferred();
                inflight.push({ key, d });
                return d.promise;
            }
        };
        const state = { enabled: true, video: { currentTime: 0, dataset: { videoId: 'abc' }, textTracks: [] } };
        const prefetcher = ns.createPrefetcher({ state, settings: () => ({}), translator });
        prefetcher.pump({ force: true });
        await flush();
        assert.deepEqual(started, ['old-0']);

        // Seek far forward while queue holds 199 stale cues.
        state.video.currentTime = 990;
        prefetcher.pump({ force: true });
        for (let i = 0; i < 5; i += 1) {
            const next = inflight.shift();
            if (!next) break;
            cached.add(next.key);
            next.d.resolve({ text: 'ok', error: '' });
            await flush();
        }
        for (let i = 0; i < 5; i += 1) {
            assert.ok(started.includes(`seek-${i}`), `seek-${i} must not be dropped or starved behind stale queue; started=${JSON.stringify(started)}`);
        }
    });

    // =========================================================================
    // content/youtube-subtitles/tts-speaker.js & tts-scheduler.js
    // =========================================================================
    await runTest('audit tts-speaker: cancel() and destroy() reset paused=false so next video is not stuck silent', async () => {
        const { ns } = loadTtsEnv();
        const synth = createSynth([{ name: 'Linh', lang: 'vi-VN', localService: true }]);
        const speaker = ns.createTtsSpeaker({ getSynth: () => synth, createUtterance: (t) => new FakeUtterance(t) });

        speaker.pause();
        speaker.cancel();
        synth.resumeCalls = 0;
        const p1 = speaker.speak('Xin chào video 2', { lang: 'vi' });
        assert.equal(synth.resumeCalls, 1, 'cancel() must reset paused so next speak() resumes synth');
        speaker.cancel();
        await settleWithin(p1, 200);

        speaker.pause();
        speaker.destroy();
        synth.resumeCalls = 0;
        const p2 = speaker.speak('Xin chào sau destroy', { lang: 'vi' });
        assert.equal(synth.resumeCalls, 1, 'destroy() must reset paused so next speak() resumes synth');
        speaker.cancel();
        await settleWithin(p2, 200);
    });

    await runTest('audit tts-speaker: stale onstart/onend/onerror from cancelled utterance A must not clear utterance B watchdog', async () => {
        let timerSeq = 1;
        const timers = new Map();
        const cleared = [];
        const { ns } = loadTtsEnv({
            setTimeout: (fn, ms) => {
                const id = timerSeq++;
                timers.set(id, { fn, ms });
                return id;
            },
            clearTimeout: (id) => {
                cleared.push(id);
                timers.delete(id);
            }
        });
        const synth = createSynth([{ name: 'Linh', lang: 'vi-VN', localService: true }]);
        const speaker = ns.createTtsSpeaker({ getSynth: () => synth, createUtterance: (t) => new FakeUtterance(t) });

        for (const staleEvent of ['onstart', 'onend', 'onerror']) {
            const pA = speaker.speak('Câu A', { lang: 'vi' });
            const uA = synth.spoken.at(-1);
            speaker.cancel();
            await pA;

            const beforeCleared = cleared.length;
            const pB = speaker.speak('Câu B', { lang: 'vi' });
            const timerIdsB = [...timers.keys()];
            assert.ok(timerIdsB.length >= 1, `watchdog B scheduled (${staleEvent})`);
            const watchdogB = timerIdsB[timerIdsB.length - 1];

            uA[staleEvent]({ error: 'canceled' });
            assert.ok(
                !cleared.slice(beforeCleared).includes(watchdogB),
                `stale utterance A ${staleEvent} must not clear utterance B watchdog`
            );
            assert.ok(timers.has(watchdogB), `watchdog B still pending after stale ${staleEvent}`);
            timers.get(watchdogB).fn();
            const resB = await pB;
            assert.equal(resB.completed, false, 'watchdog B settles speak B when B never starts');
        }
    });

    await runTest('audit tts-speaker: waitForVoices() listener is removed on destroy() and does not clobber synth.onvoiceschanged', async () => {
        // A: addEventListener-capable synth: listener removed immediately on destroy().
        const { ns: nsA } = loadTtsEnv();
        const synthA = createSynth([], { withEventTarget: true });
        const speakerA = nsA.createTtsSpeaker({ getSynth: () => synthA, createUtterance: (t) => new FakeUtterance(t) });
        const pA = speakerA.speak('Xin chào', { lang: 'vi' });
        await flush();
        assert.ok(synthA.listenerCount('voiceschanged') >= 1, 'listening for voiceschanged while waiting');
        speakerA.destroy();
        assert.equal(synthA.listenerCount('voiceschanged'), 0, 'destroy() must remove waitForVoices listener too');
        await settleWithin(pA, 200);

        // B: onvoiceschanged-only synth: must not clobber pre-existing handler.
        const { ns: nsB } = loadTtsEnv();
        let existingCalls = 0;
        const existingHandler = () => {
            existingCalls += 1;
        };
        const synthB = createSynth([], { withEventTarget: false });
        synthB.onvoiceschanged = existingHandler;
        const speakerB = nsB.createTtsSpeaker({ getSynth: () => synthB, createUtterance: (t) => new FakeUtterance(t) });
        const pB = speakerB.speak('Xin chào', { lang: 'vi' });
        await flush();
        synthB.onvoiceschanged?.();
        assert.equal(existingCalls, 1, 'waitForVoices must not clobber existing synth.onvoiceschanged');
        speakerB.destroy();
        await settleWithin(pB, 200);
    });

    await runTest('audit tts-scheduler: video ended pauses interval without detaching listeners so replay/seek resumes TTS', () => {
        let intervalSeq = 1;
        const intervals = new Map();
        const cleared = [];
        const { ns } = loadTtsEnv({
            setInterval: (fn) => {
                const id = intervalSeq++;
                intervals.set(id, fn);
                return id;
            },
            clearInterval: (id) => {
                cleared.push(id);
                intervals.delete(id);
            }
        });
        let cancels = 0;
        let speaks = 0;
        const speaker = {
            isAvailable: () => true,
            estimateSeconds: (t) => t.length / 12,
            speak: () => {
                speaks += 1;
                return new Promise(() => {});
            },
            cancel: () => {
                cancels += 1;
            },
            pause() {},
            resume() {},
            destroy() {}
        };
        const listeners = {};
        const video = {
            currentTime: 10.1,
            volume: 1,
            playbackRate: 1,
            paused: false,
            addEventListener(type, fn) {
                (listeners[type] ||= []).push(fn);
            },
            removeEventListener(type, fn) {
                listeners[type] = (listeners[type] || []).filter((f) => f !== fn);
            },
            emit(type) {
                (listeners[type] || []).slice().forEach((f) => f());
            }
        };
        const scheduler = ns.createTtsScheduler({
            state: { enabled: true },
            settings: () => ({ targetLang: 'vi', ttsVoice: '', ttsRate: 1, ttsDuckPercent: 30 }),
            translator: { getCached: () => 'Xin chào' },
            speaker,
            getCues: () => [{ startTime: 10, endTime: 14, text: 'Hello' }],
            normalizeCueText: (t) => t
        });

        scheduler.start(video);
        video.emit('ended');
        assert.equal(scheduler.isRunning(), false, 'ended stops interval');
        assert.ok(cleared.length >= 1, 'ended clears interval');
        assert.ok(cancels >= 1, 'ended cancels active speech');

        // User replays or scrubs back without restarting scheduler externally.
        video.emit('seeking');
        video.currentTime = 10.1;
        video.paused = false;
        video.emit('play');
        assert.equal(scheduler.isRunning(), true, 'replay/play after ended must resume TTS scheduler');
        scheduler.tick();
        assert.equal(speaks, 1, 'tick speaks cue again after replay');

        // Explicit stop() detaches listeners permanently.
        scheduler.stop();
        video.emit('play');
        assert.equal(scheduler.isRunning(), false, 'explicit stop() must detach listeners');
    });

    // =========================================================================
    // content/youtube-subtitles/dom-drag.js, dom.js, page-events.js
    // =========================================================================
    await runTest('audit dom-drag: keyboard arrow move calls stopPropagation() and does not leave .yt-sub-dragging stuck', () => {
        const h = createYtDomHarness();
        const container = h.ns.dom.ensureSubtitleContainer();
        container.offsetWidth = 200;
        container.offsetHeight = 50;
        container.rect = { left: 100, top: 100, right: 300, bottom: 150, width: 200, height: 50 };
        h.ns.dom.makeContainerDraggable(container, async () => {});

        let stopped = 0;
        container.emit('keydown', {
            key: 'ArrowRight',
            preventDefault() {},
            stopPropagation() {
                stopped += 1;
            }
        });
        assert.equal(stopped, 1, 'ArrowRight must stopPropagation so YouTube seek/volume shortcuts do not fire');
        assert.equal(container.classList.contains('yt-sub-dragging'), false, '.yt-sub-dragging must not remain stuck after keyboard move');
    });

    await runTest('audit page-events: viewport resize clamps with Math.max(0, ...) and updates dataset.dragLeft/dragTop', () => {
        const winListeners = new Map();
        const container = new FakeElement('div', 'yt-bilingual-subtitles');
        container.offsetWidth = 200;
        container.offsetHeight = 80;
        container.rect = { left: 100, top: 20, right: 300, bottom: 100, width: 200, height: 80 };
        const sandbox = makeSandbox({
            HTMLElement: FakeElement,
            innerWidth: 150,
            innerHeight: 40,
            location: { href: 'https://www.youtube.com/watch?v=v1' },
            document: {
                activeElement: null,
                addEventListener() {},
                removeEventListener() {},
                querySelector: (sel) => (sel === '#yt-bilingual-subtitles' ? container : null)
            },
            addEventListener: (t, fn) => winListeners.set(t, fn),
            removeEventListener: (t) => winListeners.delete(t),
            setTimeout: () => 1,
            clearTimeout: () => {},
            setInterval: () => 1,
            clearInterval: () => {},
            requestAnimationFrame: () => 1,
            cancelAnimationFrame: () => {}
        });
        load(sandbox, 'content/youtube-subtitles/constants.js');
        const ns = sandbox.GestureExtension.youtubeSubtitles;
        ns.isWatchPage = () => true;
        ns.translator = { clearCache() {} };
        ns.dom = { mountControlButtons() {}, removeTranslateButtons() {}, applySettingsStyles() {}, repositionContainer() {} };
        load(sandbox, 'content/youtube-subtitles/page-events.js');
        ns.createPageEvents({
            state: { pageEventsBound: false, navigateTimer: 0, locationPollTimer: 0, enabled: true },
            settings: () => ({ containerPinned: true }),
            toggleTranslationMode() {},
            toggleTts() {},
            stopTranslationMode() {},
            startTranslationMode: () => false
        }).bindPageEvents();

        winListeners.get('resize')();
        assert.equal(container.style.left, '0px', 'left must clamp to >= 0px when viewport narrower than container');
        assert.equal(container.style.top, '0px', 'top must clamp to >= 0px when viewport shorter than container');
        assert.equal(container.dataset.dragLeft, '0', 'dataset.dragLeft must match clamped left');
        assert.equal(container.dataset.dragTop, '0', 'dataset.dragTop must match clamped top');

        sandbox.innerWidth = 500;
        sandbox.innerHeight = 300;
        container.rect = { left: 400, top: 270, right: 600, bottom: 350, width: 200, height: 80 };
        winListeners.get('resize')();
        assert.equal(container.style.left, '300px');
        assert.equal(container.style.top, '220px');
        assert.equal(container.dataset.dragLeft, '300');
        assert.equal(container.dataset.dragTop, '220');
    });

    await runTest('audit dom: translate toggle button sets aria-pressed matching state', () => {
        const h = createYtDomHarness();
        h.ns.dom.mountControlButtons({ onToggleTranslate() {}, onToggleTts() {} });
        const toggle = h.document.getElementById('gesture-youtube-subtitles-toggle');
        assert.ok(toggle);

        h.ns.dom.setTranslateButtonState(true);
        assert.equal(toggle.getAttribute('aria-pressed'), 'true', 'aria-pressed=true when translate enabled');
        h.ns.dom.setTranslateButtonState(false);
        assert.equal(toggle.getAttribute('aria-pressed'), 'false', 'aria-pressed=false when translate disabled');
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
        console.log(`screenshot-youtube-audit-fixes: ${ok} passed, ${fail} failed`);
        process.exit(fail > 0 ? 1 : 0);
    })();
}
