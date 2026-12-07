// Helper dùng chung cho nhóm test TikTok floating: nạp script vào VM sandbox, tạo sandbox
// mặc định (tiktok.com hoặc host bất kỳ) và tạo video giả. Không chứa test nào.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');

const loadScript = (filePath, sandbox) => {
    const fullPath = path.resolve(ROOT, filePath);
    const code = fs.readFileSync(fullPath, 'utf8');
    vm.runInContext(code, sandbox, { filename: filePath });
};

const createSandbox = (locationHref = 'https://www.tiktok.com/@user/video/123') => {
    const loc = new URL(locationHref);
    const eventListeners = new Map();
    let timerId = 0;
    const timers = new Map();

    const sandbox = {
        console: { log() {}, warn() {}, error() {} },
        Date,
        JSON,
        Promise,
        URL,
        Number,
        Math,
        Set,
        Array,
        innerWidth: 1000,
        innerHeight: 800,
        location: {
            href: loc.href,
            hostname: loc.hostname,
            origin: loc.origin,
            pathname: loc.pathname
        },
        document: {
            fullscreenElement: null,
            pictureInPictureElement: null,
            elementsFromPoint: () => [],
            getElementById: () => null,
            querySelectorAll: () => [],
            querySelector: () => null
        },
        GestureExtension: {},
        _listeners: eventListeners,
        addEventListener: (type, handler, capture) => {
            if (!eventListeners.has(type)) eventListeners.set(type, new Set());
            eventListeners.get(type).add(handler);
        },
        removeEventListener: (type, handler, capture) => {
            eventListeners.get(type)?.delete(handler);
        },
        dispatchEvent: (event) => {
            const handlers = eventListeners.get(event?.type);
            if (handlers) {
                for (const handler of Array.from(handlers)) {
                    handler(event);
                }
            }
            return true;
        },
        setTimeout: (fn, delay = 0, ...args) => {
            const id = ++timerId;
            timers.set(id, { fn, delay: Number(delay) || 0, args });
            return id;
        },
        clearTimeout: (id) => {
            timers.delete(id);
        },
        advanceTimersByTime: (ms) => {
            for (const [id, timer] of Array.from(timers.entries())) {
                timer.delay -= ms;
                if (timer.delay <= 0) {
                    timers.delete(id);
                    timer.fn(...timer.args);
                }
            }
        }
    };

    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    sandbox.getComputedStyle = (el) => el._computedStyle || { display: 'block', visibility: 'visible', opacity: '1' };
    sandbox.window.getComputedStyle = sandbox.getComputedStyle;

    vm.createContext(sandbox);

    loadScript('shared/namespace.js', sandbox);
    loadScript('content/video-floating/constants.js', sandbox);
    loadScript('content/video-floating/core/utils.js', sandbox);
    loadScript('content/video-floating/media/detector.js', sandbox);
    loadScript('content/video-floating/video-presentation-helper.js', sandbox);
    loadScript('content/video-floating/video-switcher.js', sandbox);

    return sandbox;
};

const createFakeVideo = (props = {}) => {
    const rect = props.rect || { width: 300, height: 600, left: 50, right: 350, top: 50, bottom: 650 };
    return {
        isConnected: true,
        tagName: 'VIDEO',
        currentSrc: props.currentSrc || 'blob:https://www.tiktok.com/mock-video',
        src: props.src || '',
        srcObject: null,
        getAttribute: (attr) => (attr === 'src' ? props.src || props.currentSrc || null : null),
        querySelector: () => null,
        closest: () => null,
        readyState: props.readyState ?? 4,
        videoWidth: props.videoWidth ?? 576,
        videoHeight: props.videoHeight ?? 1024,
        duration: props.duration ?? 20,
        currentTime: props.currentTime ?? 1,
        paused: props.paused ?? false,
        ended: props.ended ?? false,
        offsetWidth: rect.width,
        offsetHeight: rect.height,
        getBoundingClientRect: () => rect,
        _computedStyle: props.computedStyle || { display: 'block', visibility: 'visible', opacity: '1' },
        ...props
    };
};

module.exports = {
    ROOT,
    loadScript,
    createSandbox,
    createFakeVideo
};
