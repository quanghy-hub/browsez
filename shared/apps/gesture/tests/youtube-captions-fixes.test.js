// Regression tests for review findings in caption-manager.js / caption-source.js:
// track/transcript identity on language switch, enabled guard, removetrack detach,
// DOM-caption fallback with a non-showing track, innermost segment extraction,
// enumerateDisplayChunks pending-flush parity, binary-search cue lookup,
// translator rejection/timeout-timer handling, and single DOM extraction per render.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');

// --- caption-source sandbox (idioms copied from youtube-caption-source.test.js) ---
const createSourceSandbox = ({ lightContainers = [], deepContainers = [] } = {}) => {
    const calls = { light: 0, deep: 0 };
    const sandbox = {
        Date,
        document: {
            querySelectorAll: () => {
                calls.light += 1;
                return lightContainers;
            }
        },
        GestureExtension: {
            shared: {
                domUtils: {
                    queryAllDeep: () => {
                        calls.deep += 1;
                        return deepContainers;
                    }
                }
            }
        }
    };
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    for (const file of ['content/youtube-subtitles/constants.js', 'content/youtube-subtitles/caption-source.js']) {
        vm.runInContext(fs.readFileSync(path.join(ROOT, file), 'utf8'), sandbox, { filename: file });
    }
    return { captionSource: sandbox.GestureExtension.youtubeSubtitles.captionSource, calls };
};

// --- caption-manager sandbox with stubbed captionSource/dom seams ---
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

class FakeEl {
    constructor() {
        this.textContent = '';
        this.style = {};
        this.classList = new FakeClassList();
        this.isConnected = true;
    }
}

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

const deferred = () => {
    let resolve;
    const promise = new Promise((res) => {
        resolve = res;
    });
    return { promise, resolve };
};

const flushMicro = () => new Promise((resolve) => setTimeout(resolve, 0));

const createManagerHarness = (opts = {}) => {
    const fields = {
        track: null,
        tracks: [],
        domText: '',
        buttonPressed: false,
        transcriptText: null,
        transcriptLang: 'en',
        ...opts.fields
    };
    const calls = { extract: 0, hasDom: 0, reset: 0 };
    const requested = [];
    const timers = new Map();
    const clearedTimers = [];
    let timerSeq = 0;
    const fakeSetTimeout = (fn) => {
        const id = (timerSeq += 1);
        timers.set(id, fn);
        return id;
    };
    const fakeClearTimeout = (id) => {
        clearedTimers.push(id);
        timers.delete(id);
    };

    let container = null;
    let originalEl = null;
    let translatedEl = null;
    const video = { currentTime: 10, paused: true, playbackRate: 1, textTracks: [] };

    const document = {
        querySelector(selector) {
            if (selector === '.ytp-subtitles-button') {
                return fields.buttonPressed ? { getAttribute: () => 'true' } : null;
            }
            if (selector === '#movie_player video, .html5-video-player video' || selector === 'video') return video;
            if (selector === '#yt-bilingual-subtitles') return container;
            return null;
        },
        querySelectorAll: () => []
    };

    const sandbox = {
        console: { log() {}, warn() {}, error() {} },
        Date,
        document,
        setTimeout: opts.fakeTimers ? fakeSetTimeout : setTimeout,
        clearTimeout: opts.fakeTimers ? fakeClearTimeout : clearTimeout,
        GestureExtension: { shared: { domUtils: { queryDeep: () => null, queryAllDeep: () => [] } } }
    };
    sandbox.globalThis = sandbox;
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    const ns = (sandbox.GestureExtension.youtubeSubtitles = {});
    ns.SELECTORS = { container: '#yt-bilingual-subtitles' };
    ns.SEEK_DRIFT_TOLERANCE_SECONDS = 1;
    ns.CAPTION_EMPTY_GRACE_MS = 3000;
    ns.LIVE_TRANSLATE_TIMEOUT_MS = 15000;

    ns.captionSource = {
        normalizeCueText: (text) =>
            String(text || '')
                .replace(/\s+/g, ' ')
                .trim(),
        getActiveCaptionTrack: () => fields.track,
        getSubtitleTracks: () => fields.tracks,
        extractCaptionText: (v, track) => {
            calls.extract += 1;
            return track ? track.text : fields.domText;
        },
        hasDomCaptionText: () => {
            calls.hasDom += 1;
            return !!fields.domText;
        },
        extractCaptionTextFromDom: () => fields.domText,
        // Minimal chunker: emits the not-yet-consumed words, like the real one after offsetting.
        getDisplayCaptionText(source, previousSource, state) {
            const words = String(source).split(/\s+/).filter(Boolean);
            const chunk = words.slice(state.consumedWordCount || 0).join(' ');
            state.consumedWordCount = words.length;
            state.carryWords = ['leftover'];
            return chunk;
        },
        takePendingCaptionText: () => '',
        resetChunkState(state) {
            calls.reset += 1;
            state.consumedWordCount = 0;
            state.carryWords = [];
            state.pendingSince = null;
        }
    };
    ns.timedtextSource = {
        getVideoId: () => 'vid',
        hasCues: () => fields.transcriptText !== null,
        getCueAt: () => (fields.transcriptText ? { text: fields.transcriptText } : null),
        getTrackLanguage: () => fields.transcriptLang
    };
    ns.translator = opts.translator || {
        getCached: () => '',
        translateCaption(text) {
            requested.push(text);
            const pending = deferred();
            return pending.promise;
        }
    };
    if (opts.translator) {
        const original = opts.translator.translateCaption.bind(opts.translator);
        ns.translator.translateCaption = (text, settings) => {
            requested.push(text);
            return original(text, settings);
        };
    }
    ns.dom = {
        ensureSubtitleContainer() {
            if (!container) {
                originalEl = new FakeEl();
                translatedEl = new FakeEl();
                container = {
                    querySelector: (sel) => (sel === '.sub-original' ? originalEl : sel === '.sub-translated' ? translatedEl : null)
                };
            }
            return container;
        },
        makeContainerDraggable() {},
        applySettingsStyles() {},
        setPlayerTranslating() {},
        removeSubtitleContainer() {
            container = null;
        }
    };

    vm.runInContext(fs.readFileSync(path.join(ROOT, 'content/youtube-subtitles/caption-manager.js'), 'utf8'), sandbox, {
        filename: 'content/youtube-subtitles/caption-manager.js'
    });

    const state = {
        enabled: true,
        video,
        renderGeneration: 0,
        chunkToken: 0,
        lastSource: '',
        lastRenderedSource: '',
        consumedWordCount: 0,
        carryWords: []
    };
    const manager = ns.createCaptionManager({ state, settings: () => SETTINGS, persistSettings: async () => {} });
    const lines = () => ({
        original: container ? originalEl?.textContent : undefined,
        translated: container ? translatedEl?.textContent : undefined,
        translatedError: container ? translatedEl?.classList.contains('sub-error') : undefined,
        present: !!container
    });
    return { manager, state, fields, calls, requested, lines, timers, clearedTimers, video, setField: (k, v) => (fields[k] = v) };
};

class FakeTrack {
    constructor(label) {
        this.label = label;
        this.kind = 'captions';
        this.listeners = {};
    }
    addEventListener(type, fn) {
        (this.listeners[type] = this.listeners[type] || []).push(fn);
    }
    removeEventListener(type, fn) {
        this.listeners[type] = (this.listeners[type] || []).filter((entry) => entry !== fn);
    }
    emit(type, event = {}) {
        (this.listeners[type] || []).slice().forEach((fn) => fn(event));
    }
}

module.exports = async ({ runTest, assert }) => {
    await runTest('captions fix: đổi track ngôn ngữ reset chunk state, từ ngôn ngữ mới không bị bỏ qua', async () => {
        const trackEn = { language: 'en', label: 'English', kind: 'captions', text: 'hello world this is english' };
        const trackVi = { language: 'vi', label: 'Tiếng Việt', kind: 'captions', text: 'xin chao the gioi nay' };
        const h = createManagerHarness({ fields: { track: trackEn, tracks: [trackEn], buttonPressed: true } });
        await h.manager.renderCurrentCaption();
        assert.equal(h.lines().original, 'hello world this is english');

        h.setField('track', trackVi);
        h.setField('tracks', [trackEn, trackVi]);
        await h.manager.renderCurrentCaption();
        assert.equal(h.lines().original, 'xin chao the gioi nay', 'new-language words are not skipped by the old consumed count');
        assert.equal(h.state.consumedWordCount, 5);
    });

    await runTest('captions fix: đổi ngôn ngữ transcript (text trùng) vẫn hiện lại chunk', async () => {
        const h = createManagerHarness({ fields: { transcriptText: 'same words here now', transcriptLang: 'en', buttonPressed: true } });
        await h.manager.renderCurrentCaption();
        assert.equal(h.requested.length, 1);
        await h.manager.renderCurrentCaption();
        assert.equal(h.requested.length, 1, 'unchanged transcript is not re-rendered');
        h.setField('transcriptLang', 'vi');
        await h.manager.renderCurrentCaption();
        assert.equal(h.requested.length, 2, 'language switch re-emits the chunk instead of treating it as unchanged');
    });

    await runTest('captions fix: render khi enabled=false không hiện chunk mới và dọn khung', async () => {
        const h = createManagerHarness({ fields: { domText: 'first line shows here', buttonPressed: true } });
        await h.manager.renderCurrentCaption();
        assert.equal(h.lines().original, 'first line shows here');

        h.state.enabled = false;
        h.setField('domText', 'second line must not show');
        await h.manager.renderCurrentCaption();
        assert.equal(h.lines().present, false, 'disabled render clears the subtitle container');
        assert.notEqual(h.lines().original, 'second line must not show');
    });

    await runTest('captions fix: DOM caption dùng được khi có track nhưng không track nào showing (mobile)', async () => {
        const disabled = { language: 'en', label: 'English', kind: 'captions', mode: 'disabled', text: '' };
        const h = createManagerHarness({ fields: { domText: 'mobile dom caption', tracks: [disabled], buttonPressed: false } });
        await h.manager.renderCurrentCaption();
        assert.equal(h.lines().original, 'mobile dom caption');
        assert.equal(h.calls.extract, 1, 'DOM text extracted exactly once per render');
        assert.equal(h.calls.hasDom, 0, 'no second full DOM scan via hasDomCaptionText');
    });

    await runTest('captions fix: extractCaptionText(video,null) trả DOM text dù có track disabled', () => {
        const segment = { textContent: 'burned in caption' };
        const container = {
            querySelectorAll: (sel) => (sel.includes('caption-visual-line') ? [] : [segment]),
            textContent: 'burned in caption'
        };
        const { captionSource } = createSourceSandbox({ lightContainers: [container] });
        const disabledTrack = { kind: 'captions', mode: 'disabled', language: 'en', cues: [], activeCues: [] };
        const video = { currentTime: 1, textTracks: [disabledTrack] };
        assert.equal(captionSource.extractCaptionText(video, null), 'burned in caption');
    });

    await runTest('captions fix: removetrack gỡ listener cuechange khỏi track bị loại bỏ', () => {
        const { captionSource } = createSourceSandbox();
        const track1 = new FakeTrack('one');
        const textTracksListeners = {};
        const textTracks = [track1];
        textTracks.addEventListener = (type, fn) => (textTracksListeners[type] = textTracksListeners[type] || []).push(fn);
        textTracks.removeEventListener = (type, fn) => {
            textTracksListeners[type] = (textTracksListeners[type] || []).filter((entry) => entry !== fn);
        };
        const fireTracks = (type, event) => (textTracksListeners[type] || []).slice().forEach((fn) => fn(event));
        const video = { textTracks };

        let changes = 0;
        const unbind = captionSource.bindTrackCueChange(video, () => {
            changes += 1;
        });
        track1.emit('cuechange');
        assert.equal(changes, 1);

        textTracks.splice(0, 1);
        fireTracks('removetrack', { track: track1 });
        const afterRemove = changes;
        track1.emit('cuechange');
        assert.equal(changes, afterRemove, 'a removed track must not keep firing onChange');
        assert.equal((track1.listeners.cuechange || []).length, 0, 'cuechange listener detached on removetrack');

        const track2 = new FakeTrack('two');
        textTracks.push(track2);
        fireTracks('addtrack', { track: track2 });
        const afterAdd = changes;
        track2.emit('cuechange');
        assert.equal(changes, afterAdd + 1, 'tracks added after a removal still bind');
        unbind();
    });

    await runTest('captions fix: extract DOM chỉ lấy segment trong cùng, không nhân đôi từ do markup lồng', () => {
        const inner = { textContent: 'hello world' };
        const outer = { textContent: 'hello world', contains: (node) => node === inner };
        const container = {
            querySelectorAll: (sel) => (sel.includes('caption-visual-line') ? [] : [outer, inner]),
            textContent: 'hello world'
        };
        const { captionSource } = createSourceSandbox({ lightContainers: [container] });
        assert.equal(captionSource.extractCaptionTextFromDom(), 'hello world');
    });

    await runTest('captions fix: enumerateDisplayChunks phát chunk ngắn đã flush và đuôi cuối cue', () => {
        const { captionSource } = createSourceSandbox();
        const chunks = [...captionSource.enumerateDisplayChunks(['Hi guys', 'Hi guys', 'Welcome back to my channel.'])].filter(Boolean);
        assert.deepEqual(
            chunks,
            ['Hi guys', 'Welcome back to my channel.'],
            'held short cue flushed alone is prefetched under its render key'
        );

        const long =
            'This is a very long subtitle line that keeps going with many words so it exceeds the eighteen word limit by far away now today';
        const longChunks = captionSource.enumerateDisplayChunks([long]).filter(Boolean);
        assert.equal(longChunks[0].split(' ').length, 18);
        assert.deepEqual(longChunks.join(' ').split(' '), long.split(' '), 'the tail after 18 words is emitted, not lost');
    });

    await runTest('captions fix: extractCaptionText tìm cue bằng tìm kiếm nhị phân, không quét mọi cue', () => {
        const { captionSource } = createSourceSandbox();
        const cues = [];
        for (let i = 0; i < 1000; i += 1) cues.push({ startTime: i * 2, endTime: i * 2 + 1.5, text: `cue number ${i}` });
        let reads = 0;
        const cueList = { length: cues.length };
        cues.forEach((cue, i) => {
            Object.defineProperty(cueList, i, {
                enumerable: true,
                get() {
                    reads += 1;
                    return cue;
                }
            });
        });
        const track = { cues: cueList, activeCues: [] };
        const video = { currentTime: 1990, textTracks: [track] };
        assert.equal(captionSource.extractCaptionText(video, track), 'cue number 995');
        assert.ok(reads < 100, `binary search reads O(log n) cues, got ${reads} reads for 1000 cues`);
    });

    await runTest('captions fix: khung ASR cuộn vẫn không lặp/mất từ sau khi tối ưu overlap', () => {
        const { captionSource } = createSourceSandbox();
        const state = {};
        captionSource.resetChunkState(state);
        const shown = [];
        let last = '';
        const frames = [
            'so today we are going to talk',
            'so today we are going to talk about',
            'so today we are going to talk about the history of',
            'the history of rome and why',
            'the history of rome and why it fell'
        ];
        for (const text of frames) {
            const chunk = captionSource.getDisplayCaptionText(text, last, state, Date.now());
            last = text;
            if (chunk) shown.push(chunk);
        }
        const tail = captionSource.takePendingCaptionText(last, state, Date.now(), { force: true });
        if (tail) shown.push(tail);
        assert.deepEqual(
            shown.join(' ').toLowerCase().split(/\s+/).filter(Boolean),
            'so today we are going to talk about the history of rome and why it fell'.split(' ')
        );
    });

    await runTest('captions fix: translator reject hiện lỗi thay vì nuốt mất', async () => {
        const h = createManagerHarness({
            fields: { domText: 'line that fails to translate', buttonPressed: true },
            translator: {
                getCached: () => '',
                translateCaption: async () => {
                    throw new Error('provider boom');
                }
            }
        });
        await h.manager.renderCurrentCaption();
        await flushMicro();
        assert.equal(h.lines().translatedError, true, 'rejection reaches the error UI');
        assert.match(h.lines().translated, /provider boom/);
    });

    await runTest('captions fix: timeout timer được clear sau khi dịch xong', async () => {
        const h = createManagerHarness({
            fakeTimers: true,
            fields: { domText: 'line with a fast translation', buttonPressed: true },
            translator: {
                getCached: () => '',
                translateCaption: async () => ({ text: 'bản dịch nhanh', error: '' })
            }
        });
        await h.manager.renderCurrentCaption();
        await flushMicro();
        await flushMicro();
        assert.equal(h.lines().translated, 'bản dịch nhanh');
        assert.ok(h.clearedTimers.length >= 1, 'the timeout timer is cleared in finally, not left to fire');
        assert.equal(h.timers.size, 0, 'no dangling timeout timer remains');
    });
};
