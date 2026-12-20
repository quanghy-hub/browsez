// Regression tests for review findings in tts-speaker / tts-scheduler / translator.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const settleWithin = (promise, ms = 400) =>
    Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve('__timeout__'), ms))]);

const loadTts = () => {
    const intervals = [];
    const clearedIntervals = [];
    const sandbox = {
        console: { log() {}, warn() {}, error() {} },
        setTimeout,
        clearTimeout,
        setInterval: (fn, ms) => {
            intervals.push({ fn, ms });
            return intervals.length;
        },
        clearInterval: (id) => clearedIntervals.push(id),
        GestureExtension: {}
    };
    sandbox.globalThis = sandbox;
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    ['shared/namespace.js', 'shared/viewport-core.js'].forEach((filename) => {
        vm.runInContext(fs.readFileSync(path.join(ROOT, filename), 'utf8'), sandbox, { filename });
    });
    ['constants.js', 'tts-speaker.js', 'tts-scheduler.js'].forEach((file) => {
        const filename = `content/youtube-subtitles/${file}`;
        vm.runInContext(fs.readFileSync(path.join(ROOT, filename), 'utf8'), sandbox, { filename });
    });
    sandbox.SpeechSynthesisUtterance = class FakeUtterance {
        constructor(text) {
            this.text = text;
        }
    };
    return { sandbox, ns: sandbox.GestureExtension.youtubeSubtitles, intervals, clearedIntervals };
};

class FakeUtterance {
    constructor(text) {
        this.text = text;
    }
}

const voice = (name, lang, localService = true) => ({ name, lang, localService });

const createSynth = (voices = []) => {
    const synth = {
        voices: [...voices],
        spoken: [],
        cancelled: 0,
        resumeCalls: 0,
        speaking: false,
        pending: false,
        paused: false,
        listeners: {},
        getVoices: () => synth.voices,
        addEventListener(name, fn) {
            (synth.listeners[name] = synth.listeners[name] || []).push(fn);
        },
        removeEventListener(name, fn) {
            synth.listeners[name] = (synth.listeners[name] || []).filter((item) => item !== fn);
        },
        emit(name) {
            (synth.listeners[name] || []).slice().forEach((fn) => fn());
        },
        listenerCount(name) {
            return (synth.listeners[name] || []).length;
        },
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
    return synth;
};

const loadTranslator = (sendRuntimeMessage) => {
    const ctx = { console: { log() {}, warn() {}, error() {} }, setTimeout, clearTimeout };
    ctx.globalThis = ctx;
    ctx.GestureExtension = { shared: { messaging: { sendRuntimeMessage } } };
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'shared/translate-core.js'), 'utf8'), ctx);
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'shared/lang-detect.js'), 'utf8'), ctx);
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'content/youtube-subtitles/translator.js'), 'utf8'), ctx);
    return ctx.GestureExtension.youtubeSubtitles.translator;
};

const createVideo = ({ currentTime = 0, volume = 1, playbackRate = 1, paused = false } = {}) => {
    const listeners = {};
    return {
        currentTime,
        volume,
        playbackRate,
        paused,
        listeners,
        addEventListener(name, fn) {
            (listeners[name] = listeners[name] || []).push(fn);
        },
        removeEventListener(name, fn) {
            listeners[name] = (listeners[name] || []).filter((item) => item !== fn);
        },
        emit(name) {
            (listeners[name] || []).forEach((fn) => fn());
        }
    };
};

module.exports = async ({ runTest, assert }) => {
    await runTest('tts speaker regression (:146): synth.speak throw resolves completed:false instead of hanging', async () => {
        const { ns } = loadTts();
        const synth = createSynth([voice('Linh', 'vi-VN')]);
        synth.speak = () => {
            throw new Error('boom speak');
        };
        const speaker = ns.createTtsSpeaker({ getSynth: () => synth, createUtterance: (t) => new FakeUtterance(t) });
        const result = await settleWithin(speaker.speak('Xin chào', { lang: 'vi' }));
        assert.notEqual(result, '__timeout__', 'promise phải settle khi speak throw');
        assert.equal(result.completed, false);
        assert.ok(String(result.error).includes('boom speak'), `error phải chứa nguyên nhân: ${result.error}`);
    });

    await runTest('tts speaker regression (:88): cancel() settles active speak even when no onend/onerror fires', async () => {
        const { ns } = loadTts();
        ns.TTS_START_TIMEOUT_MS = 60000;
        const synth = createSynth([voice('Linh', 'vi-VN')]);
        const speaker = ns.createTtsSpeaker({ getSynth: () => synth, createUtterance: (t) => new FakeUtterance(t) });
        const done = speaker.speak('Xin chào bạn', { lang: 'vi' });
        assert.equal(synth.spoken.length, 1);
        speaker.cancel(); // utterance cancelled: Chrome may never fire onend/onerror
        const result = await settleWithin(done, 300);
        assert.notEqual(result, '__timeout__', 'cancel phải settle promise');
        assert.equal(result.completed, false);
    });

    await runTest('tts speaker regression (:151): waits for matching-lang voice and re-picks voice per chunk', async () => {
        const { ns } = loadTts();
        const synth = createSynth([voice('Samantha', 'en-US')]);
        const speaker = ns.createTtsSpeaker({ getSynth: () => synth, createUtterance: (t) => new FakeUtterance(t) });
        const done = speaker.speak('x'.repeat(210), { lang: 'vi' });
        await flush();
        assert.equal(synth.spoken.length, 0, 'chưa đọc khi chưa có giọng đúng ngôn ngữ');
        synth.voices = [voice('Linh', 'vi-VN'), voice('Google tiếng Việt', 'vi-VN', false)];
        synth.emit('voiceschanged');
        await flush();
        assert.equal(synth.spoken.length, 1);
        assert.equal(synth.spoken[0].voice.name, 'Linh');
        // Voice list changes before chunk 2: chunk 2 must re-pick.
        synth.voices = [voice('Mai', 'vi-VN')];
        synth.spoken[0].onend();
        await flush();
        assert.equal(synth.spoken.length, 2);
        assert.equal(synth.spoken[1].voice.name, 'Mai', 'phải chọn lại giọng cho chunk sau');
        synth.spoken[1].onend();
        assert.equal((await settleWithin(done)).completed, true);
    });

    await runTest('tts speaker regression (:200): no synth.resume() inside speakChunk after pause', async () => {
        const { ns } = loadTts();
        const synth = createSynth([voice('Linh', 'vi-VN')]);
        const speaker = ns.createTtsSpeaker({ getSynth: () => synth, createUtterance: (t) => new FakeUtterance(t) });
        speaker.pause();
        synth.resumeCalls = 0;
        const done = speaker.speak('Xin chào', { lang: 'vi' });
        assert.equal(synth.resumeCalls, 0, 'speakChunk không được resume khi đang pause');
        speaker.resume();
        assert.equal(synth.resumeCalls, 1, 'resume chỉ qua tín hiệu play tường minh');
        speaker.cancel();
        await settleWithin(done, 300);
    });

    await runTest('tts speaker regression (:103): overlong word is hard-sliced to <=200 chars', async () => {
        const { ns } = loadTts();
        const synth = createSynth([voice('Linh', 'vi-VN')]);
        const speaker = ns.createTtsSpeaker({ getSynth: () => synth, createUtterance: (t) => new FakeUtterance(t) });
        const done = speaker.speak('x'.repeat(450), { lang: 'vi' });
        for (let i = 0; i < 10; i += 1) {
            await flush();
            const utterance = synth.spoken[synth.spoken.length - 1];
            if (!utterance || utterance._ended) break;
            utterance._ended = true;
            utterance.onend();
        }
        const result = await settleWithin(done);
        assert.equal(result.completed, true);
        assert.ok(synth.spoken.length >= 3, `450 ký tự phải thành nhiều chunk, nhận ${synth.spoken.length}`);
        assert.ok(
            synth.spoken.every((u) => u.text.length <= 200),
            `mọi chunk <=200: ${synth.spoken.map((u) => u.text.length)}`
        );
    });

    await runTest('tts speaker regression (:38): destroy() removes voiceschanged listener', async () => {
        const { ns } = loadTts();
        const synth = createSynth([voice('Linh', 'vi-VN')]);
        const speaker = ns.createTtsSpeaker({ getSynth: () => synth, createUtterance: (t) => new FakeUtterance(t) });
        speaker.pickVoice('vi');
        assert.equal(synth.listenerCount('voiceschanged'), 1);
        assert.equal(typeof speaker.destroy, 'function', 'speaker phải có destroy()');
        speaker.destroy();
        assert.equal(synth.listenerCount('voiceschanged'), 0, 'destroy gỡ listener voiceschanged');
    });

    await runTest('tts scheduler regression (:96): tick checks paused before getCues; ended stops interval (:127)', async () => {
        const { ns, clearedIntervals } = loadTts();
        let getCuesCalls = 0;
        const speaker = {
            isAvailable: () => true,
            estimateSeconds: (t) => t.length / 14,
            speak: () => new Promise(() => {}),
            cancel() {},
            pause() {},
            resume() {},
            destroy() {}
        };
        const video = createVideo({ paused: true, currentTime: 10.1 });
        const scheduler = ns.createTtsScheduler({
            state: { enabled: true },
            settings: () => ({ targetLang: 'vi', ttsVoice: '', ttsRate: 1, ttsDuckPercent: 30 }),
            translator: { getCached: () => 'Xin chào' },
            speaker,
            getCues: () => {
                getCuesCalls += 1;
                return [{ startTime: 10, endTime: 14, text: 'Hello' }];
            },
            normalizeCueText: (t) => t
        });
        scheduler.start(video);
        scheduler.tick();
        assert.equal(getCuesCalls, 0, 'paused thì không gọi getCues');
        video.emit('ended');
        assert.equal(scheduler.isRunning(), false, 'ended phải dừng interval');
        assert.ok(clearedIntervals.length >= 1, 'ended phải clearInterval');
    });

    await runTest('translator regression (:96): language switch mid-flight discards old-language result', async () => {
        let resolveRequest;
        const translator = loadTranslator(() => new Promise((resolve) => (resolveRequest = resolve)));
        const pending = translator.translateCaption('Hello', { targetLang: 'vi' });
        await flush();
        await flush();
        translator.setTargetLanguage('ja');
        resolveRequest({ translatedText: 'vi:Hello', provider: 'google' });
        const result = await settleWithin(pending);
        assert.notEqual(result, '__timeout__');
        assert.notEqual(result.text, 'vi:Hello', 'không trả bản dịch ngôn ngữ cũ cho caller');
        assert.equal(result.text, '');
    });

    await runTest('translator regression (:105): offlineActive reset on error and on clearCache', async () => {
        let mode = 'offline';
        const translator = loadTranslator(async (type, payload) => {
            if (mode === 'offline') return { translatedText: `dịch:${payload.text}`, provider: 'bergamot-offline' };
            return { translatedText: '', provider: 'google' };
        });
        await translator.translateCaption('Hello', { targetLang: 'vi' });
        assert.equal(translator.isOffline(), true);
        mode = 'error';
        await translator.translateCaption('World', { targetLang: 'vi' });
        assert.equal(translator.isOffline(), false, 'error path phải reset offlineActive');
        mode = 'offline';
        await translator.translateCaption('Again', { targetLang: 'vi' });
        assert.equal(translator.isOffline(), true);
        translator.clearCache();
        assert.equal(translator.isOffline(), false, 'clearCache phải reset offlineActive');
    });

    await runTest('translator regression (:80): translateCaption without targetLang does not wipe cache', async () => {
        const translator = loadTranslator(async (type, payload) => ({
            translatedText: `${payload.targetLanguage || 'auto'}:${payload.text}`,
            provider: 'google'
        }));
        await translator.translateCaption('Hello', { targetLang: 'vi' });
        assert.equal(translator.hasCached('Hello'), true);
        await translator.translateCaption('World', {});
        assert.equal(translator.hasCached('Hello'), true, 'thiếu targetLang không được xoá cache');
    });
};
