// Behaviour tests for the video-floating media scanner poll schedule: adaptive backoff on idle
// frames, immediate reset on DOM/media hits, and the cheap early-out in front of the deep scan.
// Everything runs on a virtual clock, so nothing here sleeps.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');

const loadScript = (filePath, sandbox) => {
    const fullPath = path.resolve(ROOT, filePath);
    const code = fs.readFileSync(fullPath, 'utf8');
    vm.runInContext(code, sandbox, { filename: filePath });
};

// Virtual clock: the scheduler's setTimeout/clearTimeout run on this timeline, advance() fires
// every timer that falls due (timers created by a timer included), so no real waiting happens.
const createFakeClock = () => {
    let now = 0;
    let nextId = 0;
    const timers = new Map();

    const pending = () => [...timers.values()].sort((left, right) => left.at - right.at || left.id - right.id);

    return {
        now: () => now,
        setTimeout: (fn, delay = 0, ...args) => {
            nextId += 1;
            timers.set(nextId, { id: nextId, at: now + (Number(delay) || 0), fn, args });
            return nextId;
        },
        clearTimeout: (id) => {
            timers.delete(id);
        },
        advance: (ms) => {
            const target = now + ms;
            for (;;) {
                const due = pending().find((timer) => timer.at <= target);
                if (!due) break;
                timers.delete(due.id);
                now = due.at;
                due.fn(...due.args);
            }
            now = target;
        }
    };
};

const createHarness = ({ initialMediaHost = false, scanResult = () => false } = {}) => {
    const clock = createFakeClock();
    const docListeners = new Map();
    const winListeners = new Map();
    const observers = [];
    const probes = { count: 0 };
    const state = { mediaHost: initialMediaHost };

    const addTo = (map) => (type, handler) => {
        if (!map.has(type)) map.set(type, new Set());
        map.get(type).add(handler);
    };
    const removeFrom = (map) => (type, handler) => {
        map.get(type)?.delete(handler);
    };

    const doc = {
        hidden: false,
        documentElement: { id: 'fvp-test-root' },
        baseURI: 'https://example.test/',
        referrer: 'https://example.test/',
        fullscreenElement: null,
        body: { appendChild() {} },
        createElement: () => ({ style: {} }),
        getElementById: () => null,
        querySelectorAll: () => [],
        // The cheap probe the scheduler runs before every deep scan.
        querySelector: () => {
            probes.count += 1;
            return state.mediaHost ? { tagName: 'VIDEO' } : null;
        },
        addEventListener: addTo(docListeners),
        removeEventListener: removeFrom(docListeners)
    };

    const sandbox = {
        console: { log() {}, warn() {}, error() {} },
        setTimeout: clock.setTimeout,
        clearTimeout: clock.clearTimeout,
        MutationObserver: class {
            constructor(callback) {
                this.callback = callback;
                this.observed = false;
                observers.push(this);
            }
            observe() {
                this.observed = true;
            }
            disconnect() {
                this.observed = false;
            }
        },
        location: { href: 'https://example.test/', hostname: 'example.test', origin: 'https://example.test' },
        innerWidth: 1000,
        innerHeight: 800,
        document: doc,
        GestureExtension: {},
        addEventListener: addTo(winListeners),
        removeEventListener: removeFrom(winListeners)
    };
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);

    loadScript('content/video-floating/core/utils.js', sandbox);

    const utils = sandbox.GestureExtension.videoFloating.core.utils;
    // One entry per poll/debounced run that actually reached the deep scan.
    const scans = [];
    const detection = utils.createDetectionScheduler(() => {
        scans.push(clock.now());
        return scanResult();
    });

    // Feed a light-DOM childList mutation to the scheduler's observer.
    const mutate = (node) => {
        const observer = observers.find((entry) => entry.observed);
        if (!observer) throw new Error('detection scheduler did not observe the document');
        observer.callback([{ addedNodes: [node], removedNodes: [] }]);
    };

    // Fire a window event (scroll / play / visibility...) at the registered listeners.
    const dispatchWindow = (type, event = { type }) => {
        for (const handler of Array.from(winListeners.get(type) || [])) handler(event);
    };

    return { clock, utils, scans, detection, probes, state, mutate, dispatchWindow };
};

const VIDEO_NODE = { nodeType: 1, nodeName: 'VIDEO' };

module.exports = async ({ runTest, assert }) => {
    await runTest('video-floating poll: 3 lần quét rỗng -> 12 s -> trần 30 s, một giờ idle chỉ ~123 vòng', () => {
        const harness = createHarness({ initialMediaHost: true });
        const { clock, scans, utils } = harness;
        const schedule = utils.DETECTION_POLL_SCHEDULE;

        assert.equal(schedule.activeMs, 6000);
        assert.equal(schedule.slowMs, 12000);
        assert.equal(schedule.idleMs, 30000);

        // Trang có media host (iframe) nhưng không tìm thấy media: deep scan vẫn chạy mỗi vòng.
        clock.advance(schedule.activeMs);
        clock.advance(schedule.activeMs);
        clock.advance(schedule.activeMs);
        assert.deepEqual(scans, [6000, 12000, 18000], '3 lần quét rỗng vẫn giữ nhịp 6 s');

        clock.advance(schedule.slowMs - 1);
        assert.equal(scans.length, 3, 'sau 3 lần rỗng chưa đủ 12 s thì chưa quét lại');
        clock.advance(1);
        assert.deepEqual(scans, [6000, 12000, 18000, 30000], 'lần thứ 4 chuyển sang 12 s');

        clock.advance(schedule.idleMs - 1);
        assert.equal(scans.length, 4, 'sau 12 s mới tới nhịp 30 s');
        clock.advance(1);
        assert.deepEqual(scans, [6000, 12000, 18000, 30000, 60000], 'lần thứ 5 chạm trần 30 s');

        clock.advance(schedule.idleMs);
        assert.equal(scans[5], 90000, 'trần 30 s giữ nguyên, không tăng thêm');

        clock.advance(3600000 - clock.now());
        assert.equal(scans.length, 123, 'một giờ idle: 123 vòng quét thay vì 600 vòng của nhịp 6 s cố định');
    });

    await runTest('video-floating poll: một DOM mutation hoặc scroll đưa frame về 6 s ngay lập tức', () => {
        const harness = createHarness({ initialMediaHost: true });
        const { clock, scans, utils, mutate, dispatchWindow } = harness;
        const schedule = utils.DETECTION_POLL_SCHEDULE;

        clock.advance(schedule.activeMs * 3);
        clock.advance(schedule.slowMs);
        clock.advance(schedule.idleMs);
        assert.equal(scans.length, 5);
        assert.equal(clock.now(), 60000);
        // Vòng poll kế tiếp đang hẹn ở 90 s; mutation phải kéo nó về 6 s.
        mutate(VIDEO_NODE);
        assert.equal(clock.now(), 60000);

        clock.advance(schedule.activeMs - 1);
        assert.deepEqual(scans, [6000, 12000, 18000, 30000, 60000, 60250], 'mutation quét lại sau debounce 250 ms');
        clock.advance(1);
        assert.equal(scans[6], 66000, 'vòng poll kế tiếp sau 6 s, không phải 30 s');

        // Backoff lại rồi scroll: người dùng đang xem trang thì vẫn giữ nhịp hoạt động.
        clock.advance(schedule.idleMs * 5);
        const beforeScroll = scans.length;
        dispatchWindow('scroll');
        clock.advance(schedule.activeMs);
        assert.equal(scans.length, beforeScroll + 2, 'scroll kéo frame về 6 s (quét ngay + một vòng 6 s)');
    });

    await runTest('video-floating poll: quét thấy <video> thì giữ nguyên nhịp 6 s', () => {
        const harness = createHarness({ initialMediaHost: true, scanResult: () => true });
        const { clock, scans, utils } = harness;

        clock.advance(30000);
        assert.deepEqual(scans, [6000, 12000, 18000, 24000, 30000], 'media còn đó thì mỗi 6 s một lần, không backoff');
        clock.advance(utils.DETECTION_POLL_SCHEDULE.idleMs);
        assert.equal(scans[5], 36000, 'vẫn 6 s sau vòng thứ 6');
    });

    await runTest('video-floating poll: trang không có media bỏ deep scan nhưng vẫn chạy probe và nghe mutation', () => {
        const harness = createHarness({ initialMediaHost: false });
        const { clock, scans, probes, state, mutate } = harness;

        clock.advance(6000);
        assert.deepEqual(scans, [6000], 'lần quét đầu vẫn chạy đầy đủ');

        clock.advance(6000);
        clock.advance(6000);
        assert.deepEqual(scans, [6000], 'không có video/audio/iframe/embed thì bỏ deep scan');
        assert.ok(probes.count >= 2, 'probe rẻ vẫn chạy mỗi vòng poll');

        // Mỗi 10 vòng bị bỏ vẫn phải có một deep scan an toàn (media có thể vào DOM theo cách khác).
        clock.advance(270000 - clock.now());
        assert.deepEqual(scans, [6000, 270000], 'deep scan an toàn định kỳ, không bỏ lỡ media vĩnh viễn');

        // Mutation thêm <video> (probe thấy host) thì deep scan chạy lại ngay.
        state.mediaHost = true;
        mutate(VIDEO_NODE);
        clock.advance(250);
        assert.deepEqual(scans, [6000, 270000, 270250], 'mutation vẫn được quan sát sau khi bỏ deep scan');
    });
};
