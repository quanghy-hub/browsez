// Behaviour tests for the YouTube subtitle display pipeline: the original line never waits for a
// translation, late translations never overwrite a newer line, transcript cues are shown whole, the
// overlay follows fullscreen and the player, and user-placed boxes stay where they were put.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');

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
        this.id = id;
        this.children = [];
        this.parentNode = null;
        this.style = {};
        this.dataset = {};
        this.classList = new FakeClassList();
        this.textContent = '';
        this.listeners = {};
        this.rect = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
    }
    get isConnected() {
        return !!this.parentNode;
    }
    appendChild(child) {
        if (child.parentNode) child.parentNode.children = child.parentNode.children.filter((node) => node !== child);
        child.parentNode = this;
        this.children.push(child);
        return child;
    }
    remove() {
        if (!this.parentNode) return;
        this.parentNode.children = this.parentNode.children.filter((node) => node !== this);
        this.parentNode = null;
    }
    querySelector(selector) {
        const className = /^\.([\w-]+)$/.exec(selector)?.[1];
        return className ? this.children.find((child) => child.classList.contains(className)) || null : null;
    }
    getBoundingClientRect() {
        return this.rect;
    }
    addEventListener(type, fn) {
        (this.listeners[type] = this.listeners[type] || []).push(fn);
    }
    append(...nodes) {
        nodes.forEach((node) => this.appendChild(node));
    }
    setAttribute(name, value) {
        (this.attributes = this.attributes || {})[name] = String(value);
    }
    set innerHTML(markup) {
        // Only the static subtitle markup is ever assigned here.
        this.children = [];
        for (const className of [...String(markup).matchAll(/class="([\w-]+)"/g)].map((match) => match[1])) {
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
        writes: 0,
        setProperty(name, value) {
            this.writes += 1;
            this.props[name] = value;
        }
    };
    const body = documentElement.appendChild(new FakeElement('body'));
    const byId = () => {
        const out = [];
        const walk = (node) => node.children.forEach((child) => (out.push(child), walk(child)));
        walk(documentElement);
        return out;
    };
    return {
        documentElement,
        body,
        head: null,
        fullscreenElement: null,
        listeners,
        createElement: (tag) => new FakeElement(tag),
        getElementById: (id) => byId().find((node) => node.id === id) || null,
        querySelector(selector) {
            const ids = [...String(selector).matchAll(/#([\w-]+)/g)].map((match) => match[1]);
            return byId().find((node) => ids.includes(node.id)) || null;
        },
        addEventListener(type, fn) {
            (listeners[type] = listeners[type] || []).push(fn);
        },
        removeEventListener(type, fn) {
            listeners[type] = (listeners[type] || []).filter((entry) => entry !== fn);
        },
        emit(type) {
            (listeners[type] || []).forEach((fn) => fn({ type }));
        }
    };
};

const createSandbox = () => {
    const document = createDocument();
    const sandbox = {
        console: { log() {}, warn() {}, error() {} },
        setTimeout,
        clearTimeout,
        Date,
        document,
        HTMLElement: FakeElement,
        innerWidth: 1280,
        innerHeight: 800,
        GestureExtension: {
            shared: {
                domUtils: { queryDeep: () => null, queryAllDeep: () => [] },
                floatingCore: {
                    icons: { translate: '', translateActive: '' },
                    createPositionStorage: () => ({ load: () => Promise.resolve({ left: 0, top: 0 }), save() {} }),
                    bindDragBehavior: () => () => {}
                }
            }
        }
    };
    sandbox.globalThis = sandbox;
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    // dom.js là mảnh giữa của IIFE đã tách (positioning/controls/drag bao quanh): nối lại như bundle.
    const load = (file) => {
        const files =
            file === 'content/youtube-subtitles/dom.js'
                ? [
                      'content/youtube-subtitles/dom-positioning.js',
                      'content/youtube-subtitles/dom-controls.js',
                      'content/youtube-subtitles/dom.js',
                      'content/youtube-subtitles/dom-drag.js'
                  ]
                : [file];
        const code = files.map((f) => fs.readFileSync(path.join(ROOT, f), 'utf8')).join('\n');
        vm.runInContext(code, sandbox, { filename: file });
    };
    load('content/youtube-subtitles/constants.js');
    return { sandbox, document, load, ns: sandbox.GestureExtension.youtubeSubtitles };
};

const deferred = () => {
    let resolve;
    const promise = new Promise((res) => {
        resolve = res;
    });
    return { promise, resolve };
};

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const SETTINGS = {
    enabled: true,
    targetLang: 'vi',
    showOriginal: true,
    fontSize: 16,
    translatedFontSize: 16,
    originalColor: '#ffffff',
    translatedColor: '#0e8cef',
    containerPosition: { x: '5%', y: '70px' },
    containerAlignment: 'left',
    containerPinned: false
};

// A caption manager wired to a fake player whose caption text the test controls.
const createManagerHarness = ({ transcriptText = null } = {}) => {
    const env = createSandbox();
    const { ns, document } = env;
    const player = document.body.appendChild(new FakeElement('div', 'movie_player'));
    player.rect = { left: 100, top: 50, right: 1100, bottom: 610, width: 1000, height: 560 };
    const video = { currentTime: 10, paused: false, playbackRate: 1 };
    let liveText = '';
    const translations = new Map();
    const requested = [];
    const cachedTranslations = new Map();
    ns.captionSource = {
        normalizeCueText: (text) =>
            String(text || '')
                .replace(/\s+/g, ' ')
                .trim(),
        getActiveCaptionTrack: () => null,
        getSubtitleTracks: () => [],
        extractCaptionText: () => liveText,
        hasDomCaptionText: () => !!liveText,
        getDisplayCaptionText: (source) => source,
        takePendingCaptionText: () => '',
        resetChunkState(state) {
            state.consumedWordCount = 0;
        }
    };
    ns.timedtextSource = {
        getVideoId: () => 'vid',
        hasCues: () => transcriptText !== null,
        getCueAt: () => (transcriptText ? { text: transcriptText } : null)
    };
    ns.translator = {
        getCached: (text) => cachedTranslations.get(text) || '',
        translateCaption(text) {
            requested.push(text);
            const pending = deferred();
            translations.set(text, pending);
            return pending.promise;
        }
    };
    env.load('content/youtube-subtitles/dom.js');
    env.load('content/youtube-subtitles/caption-manager.js');
    // The CC button is "on".
    document.querySelector = ((original) => (selector) => {
        if (selector === '.ytp-subtitles-button') return { getAttribute: () => 'true' };
        if (selector === '#movie_player video, .html5-video-player video' || selector === 'video') return video;
        return original(selector);
    })(document.querySelector);
    const state = { enabled: true, video, renderGeneration: 0, lastSource: '', lastRenderedSource: '', consumedWordCount: 0 };
    const manager = ns.createCaptionManager({ state, settings: () => SETTINGS, persistSettings: async () => {} });
    const lines = () => {
        const container = document.getElementById('yt-bilingual-subtitles');
        const original = container?.querySelector('.sub-original');
        const translated = container?.querySelector('.sub-translated');
        return { original: original?.textContent, translated: translated?.textContent, stale: translated?.classList.contains('sub-stale') };
    };
    return {
        env,
        manager,
        lines,
        requested,
        translations,
        cachedTranslations,
        setLive: (text) => (liveText = text),
        setTranscript: (text) => (transcriptText = text),
        player,
        document
    };
};

module.exports = async ({ runTest, assert }) => {
    await runTest('youtubeSubtitles: câu gốc mới hiện ngay, không chờ bản dịch của câu trước', async () => {
        const h = createManagerHarness();
        h.setLive('first line of the talk here');
        await h.manager.renderCurrentCaption();
        assert.equal(h.lines().original, 'first line of the talk here');

        h.setLive('second line comes right after');
        await h.manager.renderCurrentCaption();
        assert.equal(h.lines().original, 'second line comes right after', 'the next original line is not blocked by a pending translation');
        assert.deepEqual([...h.requested], ['first line of the talk here', 'second line comes right after']);

        h.translations.get('first line of the talk here').resolve({ text: 'BẢN DỊCH CŨ', error: '' });
        await flush();
        assert.notEqual(h.lines().translated, 'BẢN DỊCH CŨ', 'a late translation of an older line never overwrites the newer one');

        h.translations.get('second line comes right after').resolve({ text: 'câu thứ hai ngay sau', error: '' });
        await flush();
        assert.equal(h.lines().translated, 'câu thứ hai ngay sau');
        assert.equal(h.lines().stale, false);

        h.setLive('third line with a pending translation');
        await h.manager.renderCurrentCaption();
        assert.equal(h.lines().stale, true, 'the previous translation is dimmed while the new one is on its way');
    });

    await runTest('youtubeSubtitles: có transcript thì hiện nguyên cue (kể cả câu ngắn), bản dịch có sẵn hiện ngay', async () => {
        const h = createManagerHarness({ transcriptText: 'Hi guys' });
        h.cachedTranslations.set('Hi guys', 'Chào mọi người');
        await h.manager.renderCurrentCaption();
        assert.equal(h.lines().original, 'Hi guys', 'a short cue without punctuation is shown');
        assert.equal(h.lines().translated, 'Chào mọi người', 'prefetched translation appears with the line');
        assert.equal(h.requested.length, 0, 'no request when the translation is already cached');

        h.setTranscript('No way');
        await h.manager.renderCurrentCaption();
        assert.equal(h.lines().original, 'No way');
        assert.deepEqual([...h.requested], ['No way']);
    });

    await runTest('youtubeSubtitles: khung phụ đề vào phần tử fullscreen và bám theo player khi chưa ghim', () => {
        const h = createManagerHarness();
        const { ns } = h.env;
        const container = ns.dom.ensureSubtitleContainer();
        ns.dom.applySettingsStyles(SETTINGS);
        assert.equal(container.parentNode, h.document.body);
        assert.equal(container.style.left, '600px', 'centered on the player');
        assert.equal(container.style.transform, 'translateX(-50%)');
        assert.equal(container.style.top, 'auto');

        const unbind = ns.dom.bindOverlayHost(() => SETTINGS);
        h.document.fullscreenElement = h.player;
        h.document.emit('fullscreenchange');
        assert.equal(container.parentNode, h.player, 'moved into the fullscreen element so it stays visible');
        h.document.fullscreenElement = null;
        h.document.emit('fullscreenchange');
        assert.equal(container.parentNode, h.document.body);
        unbind();

        ns.dom.applySettingsStyles({ ...SETTINGS, containerPinned: true, containerPosition: { x: '40px', y: '300px' } });
        assert.equal(container.style.left, '40px', 'a box the user placed stays where it was put');
        assert.equal(container.style.top, '300px');
    });

    await runTest(
        'youtubeSubtitles: nút đọc phụ đề trong khung — trạng thái bật/đang đọc/lỗi, bấm gọi handler, không kích hoạt kéo thả',
        () => {
            const h = createManagerHarness();
            const { ns } = h.env;
            let toggles = 0;
            ns.dom.setTtsToggleHandler(() => {
                toggles += 1;
            });
            // Đặt trạng thái trước khi khung tồn tại: khung tạo ra sau vẫn đúng trạng thái.
            ns.dom.setTtsButtonState({ enabled: true, available: true, speaking: false, error: '' });
            const container = ns.dom.ensureSubtitleContainer();
            const button = container.querySelector('.sub-tts');
            assert.ok(button, 'khung phụ đề có nút .sub-tts');
            assert.equal(button.classList.contains('is-active'), true);
            assert.equal(button.attributes['aria-pressed'], 'true');

            ns.dom.setTtsButtonState({ speaking: true });
            assert.equal(button.title, 'Đang đọc phụ đề (bấm để tắt)', 'đang đọc chỉ đổi tooltip, không nhấp nháy');
            ns.dom.setTtsButtonState({ speaking: false, error: 'không bắt đầu đọc' });
            assert.equal(button.classList.contains('is-error'), true);
            assert.match(button.title, /lỗi: không bắt đầu đọc/);
            ns.dom.setTtsButtonState({ enabled: false });
            assert.equal(button.classList.contains('is-active'), false);
            assert.equal(button.classList.contains('is-error'), false, 'tắt thì không còn báo lỗi');
            ns.dom.setTtsButtonState({ available: false });
            assert.equal(button.hidden, true, 'không có speechSynthesis thì ẩn nút');

            let stopped = false;
            button.listeners.pointerdown.forEach((fn) => fn({ stopPropagation: () => (stopped = true) }));
            assert.equal(stopped, true, 'pointerdown không lan lên khung (tránh kéo thả)');
            button.listeners.click.forEach((fn) => fn({ preventDefault() {}, stopPropagation() {} }));
            assert.equal(toggles, 1);

            // Nút tốc độ: hiện mức hiện tại, bấm gọi handler riêng.
            let rateClicks = 0;
            ns.dom.setTtsRateHandler(() => {
                rateClicks += 1;
            });
            ns.dom.setTtsButtonState({ available: true, enabled: true, rate: 1.75 });
            const rateButton = container.querySelector('.sub-tts-rate');
            assert.ok(rateButton, 'khung phụ đề có nút tốc độ');
            assert.equal(rateButton.textContent, '1.75×');
            assert.match(rateButton.title, /1\.75×/);
            rateButton.listeners.click.forEach((fn) => fn({ preventDefault() {}, stopPropagation() {} }));
            assert.equal(rateClicks, 1);
            assert.equal(button.attributes['data-sub-control'], '', 'nút con đánh dấu để khung không bắt kéo thả từ đây');
        }
    );

    await runTest('youtubeSubtitles: chỉ ghi biến CSS lên <html> khi giá trị đổi', () => {
        const h = createManagerHarness();
        const { ns } = h.env;
        const style = h.document.documentElement.style;
        ns.dom.applySettingsStyles(SETTINGS);
        const writes = style.writes;
        ns.dom.applySettingsStyles(SETTINGS);
        ns.dom.applySettingsStyles(SETTINGS);
        assert.equal(style.writes, writes, 'unchanged settings cause no style writes per caption');
        ns.dom.applySettingsStyles({ ...SETTINGS, fontSize: 20 });
        assert.equal(style.props['--ext-yt-font-size'], '20px');
    });

    await runTest('youtubeSubtitles config: khung chưa kéo thì không ghim; vị trí cũ đã kéo vẫn được giữ', () => {
        const sandbox = { console, GestureExtension: { shared: {} } };
        sandbox.globalThis = sandbox;
        vm.createContext(sandbox);
        for (const file of ['shared/api-services.js', 'shared/config-utils.js', 'shared/config-schema.js', 'shared/config-normalize.js']) {
            vm.runInContext(fs.readFileSync(path.join(ROOT, file), 'utf8'), sandbox, { filename: file });
        }
        const { normalizeConfig } = sandbox.GestureExtension.shared.configNormalize;
        assert.equal(normalizeConfig({}).youtubeSubtitles.containerPinned, false);
        const dragged = normalizeConfig({ youtubeSubtitles: { containerPosition: { x: '320px', y: '540px' } } });
        assert.equal(dragged.youtubeSubtitles.containerPinned, true, 'existing users who dragged the box keep their position');
    });
};
