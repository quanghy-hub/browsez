// Regression tests for screen-recorder review findings (213/37/269/293 + minors).
// Fake MediaRecorder/DOM harness copied from platform-core.test.js idioms (vm sandbox + fakes).
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const load = (sandbox, file) => vm.runInContext(fs.readFileSync(path.join(ROOT, file), 'utf8'), sandbox, { filename: file });
const flush = async () => {
    for (let i = 0; i < 40; i += 1) await Promise.resolve();
};

const makeElement = (tag) => ({
    tagName: tag.toUpperCase(),
    style: {},
    children: [],
    attrs: {},
    listeners: {},
    classList: { toggle() {}, add() {}, remove() {} },
    setAttribute(k, v) {
        this.attrs[k] = v;
    },
    append(...kids) {
        this.children.push(...kids);
    },
    appendChild(c) {
        this.children.push(c);
        return c;
    },
    remove() {
        this.removed = true;
    },
    addEventListener(type, fn) {
        (this.listeners[type] ||= []).push(fn);
    },
    removeEventListener(type, fn) {
        this.listeners[type] = (this.listeners[type] || []).filter((f) => f !== fn);
    },
    fire(type, event = {}) {
        (this.listeners[type] || []).slice().forEach((f) => f(event));
    }
});

const makeTrack = () => ({
    readyState: 'live',
    stopped: 0,
    listeners: {},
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
            if (this.state === 'recording') {
                this.state = 'paused';
                this.__emit('pause', {});
            }
        }

        resume() {
            if (this.state === 'paused') {
                this.state = 'recording';
                this.__emit('resume', {});
            }
        }

        requestData() {}

        stop() {
            if (this.state === 'inactive') throw new Error('InvalidStateError');
            this.state = 'inactive';
            queueMicrotask(() => {
                this.__emit('dataavailable', { data: new Blob(['abc']) });
                this.__emit('stop', {});
            });
        }
    };

const setup = (opts = {}) => {
    const state = {
        downloads: [],
        blobs: [],
        revoked: [],
        toasts: [],
        timers: [],
        errors: [],
        createdVideos: [],
        draws: [],
        instances: [],
        raf: new Map(),
        rafSeq: 0,
        mediaCalls: 0,
        enabled: true
    };
    const tracks = [makeTrack(), makeTrack()];
    const stream = { getTracks: () => tracks };
    const videoWidth = opts.videoWidth || 800;
    const videoHeight = opts.videoHeight || 600;
    const ctxFake = {
        drawImage(...args) {
            state.draws.push(args);
            const [, sx, sy, sw, sh] = args;
            if (sx < 0 || sy < 0 || sw <= 0 || sh <= 0 || sx + sw > videoWidth || sy + sh > videoHeight) {
                throw new Error(`drawImage out of bounds ${sx},${sy},${sw},${sh}`);
            }
        }
    };
    const makeVideo = () => {
        const video = makeElement('video');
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
                (this.listeners.loadedmetadata || []).slice().forEach((f) => f({}));
            }
        });
        state.createdVideos.push(video);
        return video;
    };
    const makeCanvas = () => {
        const canvas = makeElement('canvas');
        canvas.getContext = () => ctxFake;
        canvas.captureStream = () => ({ getTracks: () => [] });
        return canvas;
    };
    const documentElement = makeElement('html');
    const sandbox = {
        console: { log() {}, warn() {}, error() {} },
        Date,
        JSON,
        Promise,
        Blob,
        queueMicrotask,
        setTimeout: (fn, ms) => {
            state.timers.push({ fn, ms });
            return state.timers.length;
        },
        clearTimeout: () => {},
        requestAnimationFrame: (cb) => {
            const id = ++state.rafSeq;
            state.raf.set(id, cb);
            return id;
        },
        cancelAnimationFrame: (id) => state.raf.delete(id),
        innerWidth: opts.innerWidth || 800,
        innerHeight: opts.innerHeight || 600,
        GestureExtension: {
            shared: {
                floatingCore: { icons: { camera: 'cam' } },
                domUtils: { sanitizeFilename: (s) => String(s).replace(/[^\w-]+/g, '-') },
                toastCore: { createToast: (m) => state.toasts.push(m) }
            },
            features: {},
            background: {}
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
                getDisplayMedia: async () => {
                    state.mediaCalls += 1;
                    return stream;
                }
            }
        },
        MediaRecorder: makeRecorderClass(state, opts),
        document: {
            title: 'clip',
            documentElement,
            body: makeElement('body'),
            createElement(tag) {
                if (tag === 'video') return makeVideo();
                if (tag === 'canvas') return makeCanvas();
                return makeElement(tag);
            }
        }
    };
    sandbox.globalThis = sandbox;
    sandbox.window = sandbox;
    sandbox.top = sandbox;
    vm.createContext(sandbox);
    load(sandbox, 'content/video-screenshot/constants.js');
    const vs = sandbox.GestureExtension.videoScreenshot;
    vs.fallbackDownload = opts.fallbackDownload
        ? opts.fallbackDownload(state)
        : (url, filename) => state.downloads.push({ url, filename });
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
    return {
        state,
        sandbox,
        api,
        tracks,
        stream,
        documentElement,
        getRegionArgs: () => regionArgs,
        runRaf(times = 1) {
            for (let i = 0; i < times; i += 1) {
                const next = state.raf.entries().next();
                if (next.done) return;
                const [id, cb] = next.value;
                state.raf.delete(id);
                cb();
            }
        }
    };
};

const startRecording = async (env, region = { left: 0, top: 0, width: 400, height: 300 }) => {
    env.api.toggleScreenRecording();
    await flush();
    env.getRegionArgs().onComplete(region);
    await flush();
    const video = env.state.createdVideos.at(-1);
    video.__fireMetadata();
    await flush();
    return video;
};

module.exports = async ({ runTest, assert }) => {
    await runTest('[213] second stop while inactive pending stop event does not lose recording', async () => {
        const env = setup();
        await startRecording(env);
        assert.equal(env.state.instances.length, 1);
        // Chunk delivered during recording, before stop is requested.
        env.state.instances[0].__emit('dataavailable', { data: new Blob(['hello-world']) });
        env.api.stopScreenRecording();
        env.api.stopScreenRecording();
        await flush();
        assert.equal(env.state.downloads.length, 1, 'exactly one download');
        assert.ok(env.state.blobs[0]?.size >= 11, `pre-stop chunk survived, blob size: ${env.state.blobs[0]?.size}`);
    });

    await runTest('[37] MP4-only recorder: blob type and filename follow recorder.mimeType', async () => {
        const env = setup({
            supported: (t) => t.startsWith('video/mp4'),
            defaultMimeType: 'video/mp4'
        });
        await startRecording(env);
        assert.ok(env.state.instances[0].options?.mimeType?.startsWith('video/mp4'), 'mp4 candidate used');
        env.api.stopScreenRecording();
        await flush();
        assert.ok(env.state.blobs[0]?.type.startsWith('video/mp4'), `blob type: ${env.state.blobs[0]?.type}`);
        assert.ok(env.state.downloads[0]?.filename.endsWith('.mp4'), `filename: ${env.state.downloads[0]?.filename}`);
    });

    await runTest('[269] track ended during metadata wait does not leave startingRecording stuck', async () => {
        const env = setup();
        env.api.toggleScreenRecording();
        await flush();
        env.getRegionArgs().onComplete({ left: 0, top: 0, width: 400, height: 300 });
        await flush();
        env.tracks[0].__ended();
        await flush();
        assert.equal(env.state.instances.length, 0, 'no recorder created after share ended');
        env.api.toggleScreenRecording();
        await flush();
        assert.equal(env.state.mediaCalls, 2, 'a new start is possible after ended share');
    });

    await runTest('[269b] disabling feature during startup aborts recorder creation', async () => {
        const env = setup();
        env.api.toggleScreenRecording();
        await flush();
        env.getRegionArgs().onComplete({ left: 0, top: 0, width: 400, height: 300 });
        await flush();
        env.state.enabled = false;
        env.api.stopScreenRecording();
        env.state.createdVideos.at(-1).__fireMetadata();
        await flush();
        assert.equal(env.state.instances.length, 0, 'recorder not created once disabled mid-startup');
    });

    await runTest('[293] source rect clamped to video bounds; draw loop survives', async () => {
        const env = setup();
        await startRecording(env, { left: 700, top: 500, width: 200, height: 200 });
        assert.equal(env.state.instances.length, 1, 'recording started despite overflowing region');
        const [, sx, sy, sw, sh] = env.state.draws.at(-1);
        assert.ok(sx + sw <= 800 && sy + sh <= 600, `clamped rect ${sx},${sy},${sw},${sh}`);
        const before = env.state.draws.length;
        env.state.createdVideos.at(-1).currentTime = 2;
        env.runRaf(1);
        assert.ok(env.state.draws.length > before, 'rAF loop still alive after clamped draw');
    });

    await runTest('[252] too-small region toasts minimum size and stops stream', async () => {
        const env = setup();
        env.api.toggleScreenRecording();
        await flush();
        env.getRegionArgs().onComplete({ left: 0, top: 0, width: 10, height: 10 });
        await flush();
        assert.ok(env.state.toasts.some((m) => m.includes('quá nhỏ')), `toasts: ${env.state.toasts}`);
        assert.ok(env.tracks.every((t) => t.stopped >= 1), 'stream tracks stopped');
    });

    await runTest('[109] status label aria-live; pointerdown on button does not block focus', async () => {
        const env = setup();
        await startRecording(env);
        const control = env.documentElement.children.find((c) => c.className === 'gesture-screen-record-control');
        assert.ok(control, 'control shown');
        const [label, pauseButton] = control.children;
        assert.equal(label.attrs.role, 'status');
        assert.equal(label.attrs['aria-live'], 'polite');
        const event = {
            target: pauseButton,
            defaultPrevented: false,
            preventDefault() {
                this.defaultPrevented = true;
            },
            stopPropagation() {}
        };
        control.fire('pointerdown', event);
        assert.equal(event.defaultPrevented, false, 'button pointerdown not preventDefault-ed');
    });

    await runTest('[170] fallbackDownload throws: revoke still scheduled with safe lifetime, no crash', async () => {
        const env = setup({
            fallbackDownload: () => () => {
                throw new Error('download boom');
            }
        });
        await startRecording(env);
        env.api.stopScreenRecording();
        await flush();
        assert.equal(env.state.errors.length, 0, 'error swallowed by downloadRecording');
        assert.ok(
            env.state.timers.some((t) => t.ms >= 120000),
            `revoke scheduled safely, timers: ${env.state.timers.map((t) => t.ms)}`
        );
    });

    await runTest('[289] draw loop skips frames while paused or unchanged', async () => {
        const env = setup();
        await startRecording(env);
        const recorder = env.state.instances[0];
        const initial = env.state.draws.length;
        recorder.pause();
        env.runRaf(2);
        assert.equal(env.state.draws.length, initial, 'no draw while paused');
        recorder.resume();
        env.runRaf(1);
        assert.equal(env.state.draws.length, initial, 'no draw when frame time unchanged');
    });
};
