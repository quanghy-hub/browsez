// Regression tests for review findings in youtube-subtitles controller/constants/page-events/video-sync.
// Harness idioms copied from youtube-controller-modes.test.js (vm sandbox + stubbed deps).
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const load = (sandbox, file) =>
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'content/youtube-subtitles', file), 'utf8'), sandbox, { filename: file });

const makeTimers = () => {
    let now = 0;
    let seq = 1;
    const timers = new Map();
    const setTimeout = (fn, delay = 0) => {
        const id = seq++;
        timers.set(id, { fn, at: now + delay, type: 'timeout', delay });
        return id;
    };
    const setInterval = (fn, delay = 0) => {
        const id = seq++;
        timers.set(id, { fn, at: now + delay, type: 'interval', delay });
        return id;
    };
    const clear = (id) => timers.delete(id);
    const advance = (ms) => {
        const end = now + ms;
        for (;;) {
            let next = null;
            for (const [id, t] of timers) {
                if (t.at <= end && (!next || t.at < next.t.at)) next = { id, t };
            }
            if (!next) break;
            now = next.t.at;
            if (next.t.type === 'interval') next.t.at = now + next.t.delay;
            else timers.delete(next.id);
            next.t.fn();
        }
        now = end;
    };
    return {
        setTimeout,
        setInterval,
        clearTimeout: clear,
        clearInterval: clear,
        advance,
        now: () => now,
        pending: () => timers.size,
        intervals: () => [...timers.values()].filter((t) => t.type === 'interval').length
    };
};

const baseSandbox = (timers, extra = {}) => {
    const sandbox = {
        console: { log() {}, warn() {}, error() {} },
        URL,
        ...extra
    };
    sandbox.globalThis = sandbox;
    sandbox.window = {
        setTimeout: timers.setTimeout,
        clearTimeout: timers.clearTimeout,
        setInterval: timers.setInterval,
        clearInterval: timers.clearInterval,
        location: { href: 'https://www.youtube.com/watch?v=abc' },
        ...(extra.window || {})
    };
    vm.createContext(sandbox);
    sandbox.GestureExtension = {};
    return sandbox;
};

// ---------- constants.js: isWatchPage ----------
const setupConstants = () => {
    const timers = makeTimers();
    const sandbox = baseSandbox(timers);
    load(sandbox, 'constants.js');
    return { ns: sandbox.GestureExtension.youtubeSubtitles, sandbox };
};

// ---------- video-sync.js ----------
class FakeMutationObserver {
    constructor(cb) {
        this.cb = cb;
        this.targets = [];
        this.disconnected = false;
        FakeMutationObserver.instances.push(this);
    }
    observe(target) {
        this.targets.push(target);
    }
    disconnect() {
        this.disconnected = true;
    }
    trigger() {
        this.cb([]);
    }
}
FakeMutationObserver.instances = [];

const setupVideoSync = ({ player = null, bindTrack } = {}) => {
    FakeMutationObserver.instances = [];
    const timers = makeTimers();
    const env = { player };
    const sandbox = baseSandbox(timers, {
        MutationObserver: FakeMutationObserver,
        document: {
            body: { isBody: true },
            querySelector: () => env.player
        }
    });
    load(sandbox, 'constants.js');
    load(sandbox, 'video-sync.js');
    const ns = sandbox.GestureExtension.youtubeSubtitles;
    if (bindTrack) ns.captionSource = { bindTrackCueChange: bindTrack };
    return { ns, sandbox, timers, env };
};

// ---------- page-events.js ----------
const setupPageEvents = () => {
    const timers = makeTimers();
    const docListeners = new Map();
    const winListeners = new Map();
    const calls = { toggle: 0, toggleTts: 0, mount: 0, start: 0, stop: 0, removeButtons: 0 };
    let watch = true;
    let startResult = false;
    const HTMLElement = class HTMLElement {};
    const video = {};
    const sandbox = baseSandbox(timers, {
        HTMLElement,
        document: {
            activeElement: null,
            visibilityState: 'visible',
            addEventListener: (type, fn) => docListeners.set(type, fn),
            removeEventListener: (type) => docListeners.delete(type),
            querySelector: (sel) => (sel === 'video' ? video : null)
        }
    });
    sandbox.window.addEventListener = (type, fn) => winListeners.set(type, fn);
    sandbox.window.removeEventListener = (type) => winListeners.delete(type);
    sandbox.window.innerWidth = 1000;
    sandbox.window.innerHeight = 800;
    // baseSandbox window lacks add/removeEventListener; patch document onto sandbox
    sandbox.window.document = sandbox.document;
    load(sandbox, 'constants.js');
    const ns = sandbox.GestureExtension.youtubeSubtitles;
    ns.isWatchPage = () => watch;
    ns.translator = { clearCache() {} };
    ns.dom = {
        mountControlButtons: () => calls.mount++,
        removeTranslateButtons: () => calls.removeButtons++,
        applySettingsStyles() {},
        repositionContainer() {}
    };
    load(sandbox, 'page-events.js');
    const state = { pageEventsBound: false, navigateTimer: 0, locationPollTimer: 0, enabled: false };
    const pageEvents = ns.createPageEvents({
        state,
        settings: () => ({ enabled: true, ttsEnabled: false }),
        toggleTranslationMode: () => calls.toggle++,
        toggleTts: () => calls.toggleTts++,
        stopTranslationMode: () => calls.stop++,
        startTranslationMode: () => {
            calls.start++;
            return startResult;
        }
    });
    pageEvents.bindPageEvents();
    const el = (props) => Object.assign(new HTMLElement(), props);
    return {
        ns,
        sandbox,
        timers,
        calls,
        state,
        pageEvents,
        docListeners,
        winListeners,
        el,
        setWatch: (v) => (watch = v),
        setStartResult: (v) => (startResult = v)
    };
};

// ---------- controller.js (idioms from youtube-controller-modes.test.js) ----------
const setupController = ({ updateConfig, enabled = false } = {}) => {
    const timers = makeTimers();
    const log = [];
    const handlers = { rate: undefined, toggle: undefined, provider: undefined };
    const video = { currentTime: 0, addEventListener() {}, removeEventListener() {} };
    const sandbox = {
        console: { log() {}, warn() {}, error() {} },
        setTimeout: timers.setTimeout,
        clearTimeout: timers.clearTimeout,
        window: {
            setTimeout: timers.setTimeout,
            clearTimeout: timers.clearTimeout,
            location: { href: 'https://www.youtube.com/watch?v=abc' }
        },
        GestureExtension: {}
    };
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    const ns = (sandbox.GestureExtension.youtubeSubtitles = {});
    ns.mounted = true;
    ns.isWatchPage = () => true;
    ns.translator = {
        setSourceLanguageProvider: (p) => (handlers.provider = p),
        setTargetLanguage() {}
    };
    ns.timedtextSource = { setAvoidLanguage() {}, startCapture() {}, stopCapture() {}, onCaptureChange: () => () => {} };
    ns.dom = {
        ensureStyles() {},
        bindOverlayHost: () => () => {},
        applySettingsStyles() {},
        setTtsRateHandler: (h) => (handlers.rate = h),
        setTtsToggleHandler: (h) => (handlers.toggle = h),
        setTtsButtonState() {},
        setTranslateButtonState() {},
        removeSubtitleContainer() {},
        setPlayerTranslating() {}
    };
    ns.createCaptionManager = () => ({
        getCurrentVideo: () => video,
        renderCurrentCaption: async () => log.push('render'),
        resetCaptionState: () => log.push('resetCaption')
    });
    ns.createPrefetcher = () => ({ pump: () => log.push('pump'), reset: () => {} });
    ns.createTtsSpeaker = () => ({ isAvailable: () => true });
    ns.createTtsScheduler = () => ({ start() {}, stop() {} });
    ns.createVideoSync = ({ state }) => ({
        bindVideoSync: (v) => {
            state.video = v;
            state.videoSyncHandler = () => {};
        },
        createCaptionObserver: () => ({ start() {}, stop() {} })
    });
    ns.createPageEvents = () => ({ bindPageEvents() {}, destroy() {} });
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'content/youtube-subtitles/controller.js'), 'utf8'), sandbox, {
        filename: 'controller.js'
    });
    let stored = { enabled, ttsEnabled: false, targetLang: 'vi', ttsRate: 1.5, containerPosition: {} };
    const storage = {
        updateConfig:
            updateConfig ||
            (async (update) => {
                const draft = { youtubeSubtitles: { ...stored } };
                update(draft);
                stored = { ...draft.youtubeSubtitles };
                return draft;
            })
    };
    const controller = ns.createController({ getConfig: () => ({ youtubeSubtitles: stored }), storage });
    return { controller, timers, handlers, log, stored: () => stored, setStored: (v) => (stored = v) };
};

const tick = async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
};

module.exports = async ({ runTest, assert }) => {
    // MAJOR: constants.js:55 isWatchPage must parse URL (host + /watch + v param)
    await runTest('fixes constants: isWatchPage chỉ true ở youtube.com/watch?v=...', () => {
        const { ns, sandbox } = setupConstants();
        const cases = [
            ['https://www.youtube.com/watch?v=abc', true],
            ['https://m.youtube.com/watch?v=abc&t=3', true],
            ['https://www.youtube.com/shorts/abc?v=x', false],
            ['https://www.youtube.com/results?search_query=watch', false],
            ['https://www.youtube.com/feed/watchlater', false],
            ['https://www.youtube.com/watch', false],
            ['https://www.youtube.com/watch?v=', false],
            ['https://example.com/watch?v=abc', false],
            ['https://www.youtube.com/#watch?v=abc', false]
        ];
        for (const [href, expected] of cases) {
            sandbox.window.location.href = href;
            assert.equal(ns.isWatchPage(), expected, href);
        }
    });

    // MAJOR: video-sync.js:13 throttle with maxWait instead of pure debounce
    await runTest('fixes video-sync: mutation liên tục không làm onChange đói vô hạn (maxWait)', () => {
        const { ns, timers } = setupVideoSync({ player: { id: 'player' } });
        let calls = 0;
        let firstAt = -1;
        const observer = ns.createVideoSync({ state: {}, renderCurrentCaption: async () => {} }).createCaptionObserver(() => {
            if (firstAt < 0) firstAt = timers.now();
            calls++;
        });
        observer.start();
        const mo = FakeMutationObserver.instances[0];
        for (let i = 0; i < 10; i++) {
            mo.trigger();
            timers.advance(50);
        }
        assert.ok(calls >= 1, `onChange phải bắn giữa chừng, calls=${calls}`);
        assert.ok(firstAt >= 0 && firstAt <= 150, `lần đầu phải <=150ms (maxWait), got ${firstAt}`);
    });

    // MAJOR: video-sync.js:23 observer defers until player exists, rebinds on replace
    await runTest('fixes video-sync: observer chờ player xuất hiện và bind lại khi player bị thay', () => {
        const { ns, timers, env } = setupVideoSync({ player: null });
        const observer = ns.createVideoSync({ state: {}, renderCurrentCaption: async () => {} }).createCaptionObserver(() => {});
        observer.start();
        const mo = FakeMutationObserver.instances[0];
        assert.ok(mo, 'phải tạo observer');
        assert.equal(mo.targets.length, 0, 'chưa có player thì không observe body');
        const player1 = { id: 'p1' };
        env.player = player1;
        timers.advance(5000);
        assert.deepEqual(mo.targets, [player1], 'bind vào player khi nó xuất hiện');
        const player2 = { id: 'p2' };
        env.player = player2;
        timers.advance(5000);
        assert.ok(mo.disconnected || mo.targets.includes(player2), 'phải bind lại khi player bị thay');
        assert.ok(mo.targets.includes(player2));
        assert.ok(!mo.targets.some((t) => t && t.isBody), 'không bao giờ observe document.body');
    });

    await runTest('fixes video-sync: bindTrackCueChange ném lỗi thì rollback để bind lại được', () => {
        let attempts = 0;
        const { ns } = setupVideoSync({
            player: null,
            bindTrack: () => {
                attempts++;
                if (attempts === 1) throw new Error('boom');
                return () => {};
            }
        });
        const video = {
            listeners: [],
            addEventListener(type) {
                this.listeners.push(type);
            },
            removeEventListener(type) {
                this.listeners = this.listeners.filter((t) => t !== type);
            }
        };
        const state = { video: null, videoSyncHandler: null, detachTrackListener: null, enabled: true };
        const { bindVideoSync } = ns.createVideoSync({ state, renderCurrentCaption: async () => {} });
        let threw = false;
        try {
            bindVideoSync(video);
        } catch {
            threw = true;
        }
        assert.equal(threw, false);
        assert.equal(state.video, null, 'rollback: chưa mark bound khi bind track thất bại');
        assert.equal(state.videoSyncHandler, null);
        bindVideoSync(video);
        assert.equal(state.video, video, 'bind lại phải hoàn tất');
        assert.equal(typeof state.detachTrackListener, 'function');
    });

    // MAJOR: page-events.js:53 Alt+T guards
    await runTest('fixes page-events: Alt+T bỏ qua repeat, SELECT, role=textbox, ngoài trang watch', () => {
        const h = setupPageEvents();
        const onKeyDown = h.docListeners.get('keydown');
        assert.ok(onKeyDown, 'keydown handler đã bind');
        const ev = (over = {}) => ({ code: 'KeyT', altKey: true, repeat: false, preventDefault() {}, ...over });

        h.sandbox.document.activeElement = h.el({ tagName: 'DIV', isContentEditable: false });
        onKeyDown(ev({ repeat: true }));
        assert.equal(h.calls.toggle, 0, 'repeat bị bỏ qua');

        h.sandbox.document.activeElement = h.el({ tagName: 'SELECT', isContentEditable: false });
        onKeyDown(ev());
        assert.equal(h.calls.toggle, 0, 'SELECT bị bỏ qua');

        h.sandbox.document.activeElement = h.el({
            tagName: 'DIV',
            isContentEditable: false,
            getAttribute: (name) => (name === 'role' ? 'textbox' : null)
        });
        onKeyDown(ev());
        assert.equal(h.calls.toggle, 0, 'role=textbox bị bỏ qua');

        h.sandbox.document.activeElement = h.el({ tagName: 'DIV', isContentEditable: false });
        h.setWatch(false);
        onKeyDown(ev());
        assert.equal(h.calls.toggle, 0, 'ngoài trang watch bị bỏ qua');

        h.setWatch(true);
        onKeyDown(ev());
        assert.equal(h.calls.toggle, 1, 'Alt+T thường trên trang watch vẫn hoạt động');
    });

    await runTest('fixes page-events: không còn location poll 700ms chạy mãi', () => {
        const h = setupPageEvents();
        assert.equal(h.timers.intervals(), 0, 'không setInterval poll location');
    });

    await runTest('fixes page-events: navigation resume mount một lần và retry quá 10s khi video xuất hiện muộn', () => {
        const h = setupPageEvents();
        // startTranslationMode chỉ thành công ở lần gọi thứ 26 (sau ~10s retry cũ)
        let starts = 0;
        h.ns; // (deps đã capture qua closure của setup; dùng calls.start để đếm)
        const onNav = h.winListeners.get('yt-navigate-finish') || h.docListeners.get('yt-navigate-finish');
        assert.ok(onNav, 'yt-navigate-finish handler');
        // Gọi start đủ lần qua tiến trình timer: advance cho tới khi mount ổn định
        h.setStartResult(false);
        onNav();
        for (let i = 0; i < 40 && h.calls.start < 26; i++) h.timers.advance(6000);
        // Sau lần 26 video sẵn sàng
        const origStartCalls = h.calls.start;
        assert.ok(origStartCalls >= 20, `phải retry tiếp sau giới hạn cũ, start=${origStartCalls}`);
        h.setStartResult(true);
        h.timers.advance(6000);
        assert.equal(h.calls.mount, 1, `mountControlButtons đúng một lần, got ${h.calls.mount}`);
        void starts;
    });

    // MAJOR: controller.js:213 stale nextConfig overwrite + rollback.
    // (storage.updateConfig tự enqueue tuần tự ở tầng storage; controller phải
    // không để kết quả ghi cũ resolve sau ghi đè settings của ghi mới hơn.)
    await runTest('fixes controller: ghi cũ resolve sau không ghi đè settings của ghi mới hơn', async () => {
        const pending = [];
        let updateCalls = 0;
        const base = { enabled: false, ttsEnabled: false, targetLang: 'vi', ttsRate: 1.5, containerPosition: {} };
        const updateConfig = (update) => {
            updateCalls++;
            const snapshot = { ...base };
            return new Promise((resolve) => {
                pending.push(() => {
                    const draft = { youtubeSubtitles: { ...snapshot } };
                    update(draft);
                    resolve(draft);
                });
            });
        };
        const h = setupController({ updateConfig });
        const p1 = h.controller.persistSettings({ ttsRate: 1 });
        const p2 = h.controller.persistSettings({ ttsRate: 2 });
        assert.equal(updateCalls, 2, 'storage tự enqueue nên cả hai ghi đều được gửi ngay');
        assert.equal(h.controller.settings().ttsRate, 2, 'settings lạc quan của ghi mới nhất đứng trước');
        pending[1](); // ghi mới (rate=2) xong trước
        await tick();
        pending[0](); // ghi cũ (rate=1) xong sau — không được ghi đè
        await Promise.all([p1, p2]);
        assert.equal(h.controller.settings().ttsRate, 2, 'stale nextConfig không ghi đè settings mới hơn');
    });

    await runTest('fixes controller: storage lỗi thì rollback settings + UI về trạng thái trước toggle', async () => {
        const h = setupController({
            updateConfig: async () => {
                throw new Error('storage down');
            }
        });
        h.controller.toggleTranslationMode();
        await tick();
        await new Promise((r) => setImmediate(r));
        assert.equal(h.controller.settings().enabled, false, 'settings rollback khi persist thất bại');
        assert.equal(h.controller.state.display, false, 'UI/engine reconciled về settings đã rollback');
        assert.equal(h.controller.state.enabled, false);
    });

    await runTest('fixes controller: destroy gỡ provider, dom handlers và timer engine', () => {
        const h = setupController({ enabled: true });
        h.controller.startTranslationMode();
        assert.ok(h.timers.pending() >= 1, 'timer 1200ms của startEngine đang chạy');
        h.controller.destroy();
        assert.equal(h.handlers.provider, null, 'source-language provider được null hoá');
        assert.equal(h.handlers.rate, null, 'TTS rate handler được gỡ');
        assert.equal(h.handlers.toggle, null, 'TTS toggle handler được gỡ');
        assert.equal(h.timers.pending(), 0, 'timer của startEngine được clear khi destroy');
    });

    await runTest('fixes controller: state.mounted chết bị xoá', () => {
        const h = setupController();
        assert.equal('mounted' in h.controller.state, false);
    });
};
