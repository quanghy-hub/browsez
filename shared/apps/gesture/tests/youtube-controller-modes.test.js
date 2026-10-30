// The two switches are independent: `enabled` shows the translated subtitle box, `ttsEnabled` reads the translation
// aloud. The engine (transcript, prefetch translation, reading) runs while at least one of them is on.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');

const setup = ({ enabled = false, ttsEnabled = false, hasVideo = true } = {}) => {
    const log = [];
    const count = (name) => log.filter((entry) => entry === name).length;
    const video = { currentTime: 0, volume: 1, paused: false, playbackRate: 1, addEventListener() {}, removeEventListener() {} };
    const sandbox = {
        console: { log() {}, warn() {}, error() {} },
        setTimeout: () => 0,
        clearTimeout() {},
        window: { setTimeout: () => 0, clearTimeout() {}, location: { href: 'https://www.youtube.com/watch?v=abc' } },
        GestureExtension: {}
    };
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    const ns = (sandbox.GestureExtension.youtubeSubtitles = {});
    ns.mounted = true;
    ns.isWatchPage = () => true;
    ns.translator = { setSourceLanguageProvider() {}, setTargetLanguage() {} };
    ns.timedtextSource = { setAvoidLanguage() {}, startCapture() {}, stopCapture() {}, onCaptureChange: () => () => {} };
    ns.dom = {
        ensureStyles() {},
        bindOverlayHost: () => () => {},
        applySettingsStyles() {},
        setTtsRateHandler() {},
        setTtsToggleHandler() {},
        setTtsButtonState: (status) => log.push(`ttsButton:${JSON.stringify(status)}`),
        setTranslateButtonState: (on) => log.push(`translateButton:${on}`),
        removeSubtitleContainer: () => log.push('removeContainer'),
        setPlayerTranslating: (on) => log.push(`playerTranslating:${on}`)
    };
    ns.createCaptionManager = () => ({
        getCurrentVideo: () => (hasVideo ? video : null),
        renderCurrentCaption: async () => log.push('render'),
        resetCaptionState: () => log.push('resetCaption')
    });
    ns.createPrefetcher = () => ({ pump: () => log.push('pump'), reset: () => log.push('prefetchReset') });
    ns.createTtsSpeaker = () => ({ isAvailable: () => true });
    ns.createTtsScheduler = ({ speaker }) => ({
        speaker,
        start: (v) => log.push(`ttsStart:${v === video}`),
        stop: () => log.push('ttsStop')
    });
    ns.createVideoSync = ({ state }) => ({
        bindVideoSync: (v) => {
            state.video = v;
            state.videoSyncHandler = () => {};
            log.push('bindVideo');
        },
        createCaptionObserver: () => ({ start: () => log.push('observerStart'), stop: () => log.push('observerStop') })
    });
    ns.createPageEvents = () => ({ bindPageEvents() {}, destroy() {} });
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'content/youtube-subtitles/controller.js'), 'utf8'), sandbox, {
        filename: 'controller.js'
    });

    let stored = { enabled, ttsEnabled, targetLang: 'vi', ttsRate: 1.5, containerPosition: {} };
    const storage = {
        updateConfig: async (update) => {
            const draft = { youtubeSubtitles: { ...stored } };
            update(draft);
            stored = { ...draft.youtubeSubtitles };
            return draft;
        }
    };
    const controller = ns.createController({ getConfig: () => ({ youtubeSubtitles: stored }), storage });
    log.length = 0;
    return { controller, log, count, ns, video, stored: () => stored };
};

module.exports = async ({ runTest, assert }) => {
    await runTest('youtube modes: chỉ hiện chữ dịch (đọc tắt) — bộ máy và khung chạy, không khởi động giọng đọc', () => {
        const h = setup({ enabled: true, ttsEnabled: false });
        assert.equal(h.controller.startTranslationMode(), true);
        assert.equal(h.controller.state.enabled, true);
        assert.equal(h.controller.state.display, true);
        assert.equal(h.count('observerStart'), 1);
        assert.ok(h.count('render') >= 1);
        assert.equal(h.count('ttsStart:true'), 0);
        assert.ok(h.log.includes('translateButton:true'));
    });

    await runTest('youtube modes: chỉ đọc (hiện chữ tắt) — bộ máy chạy ngầm, không vẽ khung, không đụng phụ đề gốc, giọng đọc chạy', () => {
        const h = setup({ enabled: false, ttsEnabled: true });
        assert.equal(h.controller.startTranslationMode(), true);
        assert.equal(h.controller.state.enabled, true, 'bộ máy chạy để dịch trước cho giọng đọc');
        assert.equal(h.controller.state.display, false);
        assert.equal(h.count('observerStart'), 0, 'không theo dõi DOM phụ đề khi không hiện khung');
        assert.equal(h.count('render'), 0);
        assert.equal(h.count('removeContainer'), 0);
        assert.equal(h.count('ttsStart:true'), 1);
        assert.ok(h.log.includes('translateButton:false'));
    });

    await runTest('youtube modes: bật/tắt chữ dịch không ảnh hưởng giọng đọc, và ngược lại', async () => {
        const h = setup({ enabled: true, ttsEnabled: true });
        h.controller.startTranslationMode();
        assert.equal(h.count('ttsStart:true'), 1);
        h.log.length = 0;

        // Tắt chữ dịch: gỡ khung, trả phụ đề gốc, nhưng bộ máy và giọng đọc vẫn chạy.
        h.controller.toggleTranslationMode();
        assert.equal(h.controller.state.enabled, true);
        assert.equal(h.controller.state.display, false);
        assert.ok(h.log.includes('removeContainer'));
        assert.ok(h.log.includes('playerTranslating:false'));
        assert.ok(h.log.includes('observerStop'));
        assert.equal(h.count('ttsStop'), 0, 'giọng đọc không bị tắt theo');
        assert.equal(h.stored().enabled, false);
        assert.equal(h.stored().ttsEnabled, true);
        h.log.length = 0;

        // Bật lại chữ dịch.
        h.controller.toggleTranslationMode();
        assert.equal(h.controller.state.display, true);
        assert.equal(h.count('observerStart'), 1);
        assert.equal(h.stored().enabled, true);
        h.log.length = 0;

        // Tắt giọng đọc: chữ dịch vẫn hiện.
        h.controller.toggleTts();
        assert.equal(h.controller.state.enabled, true);
        assert.equal(h.controller.state.display, true);
        assert.equal(h.count('ttsStop'), 1);
        assert.equal(h.stored().ttsEnabled, false);
        assert.equal(h.stored().enabled, true);
    });

    await runTest('youtube modes: tắt cả hai thì dừng hẳn bộ máy; bật lại một trong hai thì chạy lại', () => {
        const h = setup({ enabled: false, ttsEnabled: true });
        h.controller.startTranslationMode();
        h.controller.toggleTts();
        assert.equal(h.controller.state.enabled, false, 'không còn công tắc nào bật');
        assert.equal(h.controller.state.video, null);
        h.controller.toggleTts();
        assert.equal(h.controller.state.enabled, true);
        assert.equal(h.controller.state.display, false);
    });

    await runTest(
        'youtube modes: chưa thấy <video> thì startTranslationMode trả false (để thử lại); không công tắc nào bật thì không chạy gì',
        () => {
            const noVideo = setup({ enabled: true, hasVideo: false });
            assert.equal(noVideo.controller.startTranslationMode(), false);
            assert.equal(noVideo.controller.state.enabled, false);

            const idle = setup({ enabled: false, ttsEnabled: false, hasVideo: false });
            assert.equal(idle.controller.startTranslationMode(), true);
            assert.equal(idle.controller.state.enabled, false);
        }
    );

    await runTest('youtube modes: đổi công tắc từ popup (onConfigChange) đưa bộ máy về đúng trạng thái trên trang xem video', () => {
        const h = setup({ enabled: false, ttsEnabled: false });
        h.controller.onConfigChange({ youtubeSubtitles: { enabled: false, ttsEnabled: true, targetLang: 'vi', containerPosition: {} } });
        assert.equal(h.controller.state.enabled, true);
        assert.equal(h.controller.state.display, false);
        h.controller.onConfigChange({ youtubeSubtitles: { enabled: true, ttsEnabled: true, targetLang: 'vi', containerPosition: {} } });
        assert.equal(h.controller.state.display, true);
        h.controller.onConfigChange({ youtubeSubtitles: { enabled: false, ttsEnabled: false, targetLang: 'vi', containerPosition: {} } });
        assert.equal(h.controller.state.enabled, false);
    });
};
