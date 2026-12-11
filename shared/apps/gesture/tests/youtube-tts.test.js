// Behaviour tests for reading translated YouTube subtitles aloud with the system voice:
// voice choice and speech-rate calibration (tts-speaker) and the cue timeline (tts-scheduler).
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');

const load = () => {
    const intervals = [];
    const sandbox = {
        console: { log() {}, warn() {}, error() {} },
        setTimeout,
        clearTimeout,
        setInterval: (fn, ms) => {
            intervals.push({ fn, ms });
            return intervals.length;
        },
        clearInterval() {},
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
    return { sandbox, ns: sandbox.GestureExtension.youtubeSubtitles, intervals };
};

class FakeUtterance {
    constructor(text) {
        this.text = text;
    }
}

const createSynth = (voices = []) => {
    const synth = {
        voices,
        spoken: [],
        cancelled: 0,
        speaking: false,
        pending: false,
        getVoices: () => voices,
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
            synth.paused = false;
        }
    };
    return synth;
};

const voice = (name, lang, localService = true) => ({ name, lang, localService });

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
    await runTest('floating drag: pointerdown từ nút con (shouldStart=false) không bắt pointer, nên click của nút vẫn tới nút', () => {
        const sandbox = {
            GestureExtension: { shared: { floatingUtils: {} } },
            window: { addEventListener() {}, removeEventListener() {} }
        };
        sandbox.globalThis = sandbox;
        vm.createContext(sandbox);
        vm.runInContext(fs.readFileSync(path.join(ROOT, 'shared/floating-behavior.js'), 'utf8'), sandbox, {
            filename: 'floating-behavior.js'
        });
        const listeners = {};
        let captured = 0;
        const target = {
            addEventListener: (type, fn) => (listeners[type] = fn),
            removeEventListener() {},
            setPointerCapture: () => (captured += 1)
        };
        sandbox.GestureExtension.shared.floatingBehavior.bindDragBehavior({
            target,
            shouldStart: (event) => !event.fromControl
        });
        const down = (extra) => listeners.pointerdown({ button: 0, pointerId: 1, clientX: 5, clientY: 5, ...extra });
        down({ fromControl: true });
        assert.equal(captured, 0, 'bấm vào nút con thì khung không bắt pointer');
        down({});
        assert.equal(captured, 1, 'bấm vào thân khung vẫn bắt đầu kéo thả');
    });

    await runTest('tts popup: mọi ô Read aloud đều được đăng ký tự lưu (thiếu thì bật/tắt trong popup không ghi vào cấu hình)', () => {
        const events = fs.readFileSync(path.join(ROOT, 'ui/popup/popup-events.js'), 'utf8');
        const fieldMap = fs.readFileSync(path.join(ROOT, 'ui/popup/popup-field-map.js'), 'utf8');
        const ids = ['enabled', 'voice', 'rate', 'duck'].map((name) => `youtube-subtitles-tts-${name}`);
        for (const id of ids) {
            assert.ok(fieldMap.includes(`'${id}'`), `${id} thiếu trong FIELD_MAP`);
            assert.ok(events.includes(`registerAutoSave(safeGetElementById('${id}')`), `${id} chưa đăng ký tự lưu`);
        }
    });

    await runTest('tts speaker: ưu tiên giọng đặt tên, rồi giọng cài sẵn đúng ngôn ngữ, không có thì null', () => {
        const { ns } = load();
        const synth = createSynth([
            voice('Google tiếng Việt', 'vi-VN', false),
            voice('Linh', 'vi-VN', true),
            voice('Samantha', 'en-US', true)
        ]);
        const speaker = ns.createTtsSpeaker({ getSynth: () => synth, createUtterance: (text) => new FakeUtterance(text) });
        assert.equal(speaker.pickVoice('vi').name, 'Linh');
        assert.equal(speaker.pickVoice('vi-VN', 'google').name, 'Google tiếng Việt');
        assert.equal(speaker.pickVoice('en').name, 'Samantha');
        assert.equal(speaker.pickVoice('ja'), null);
    });

    await runTest('tts speaker: đọc xong thì resolve completed, đo lại tốc độ nói (ký tự/giây) cho câu sau', async () => {
        const { sandbox, ns } = load();
        sandbox.SpeechSynthesisUtterance = FakeUtterance;
        const synth = createSynth([voice('Linh', 'vi-VN')]);
        let clock = 1000;
        const speaker = ns.createTtsSpeaker({
            getSynth: () => synth,
            createUtterance: (text) => new FakeUtterance(text),
            now: () => clock
        });
        const before = speaker.getCharsPerSecond();
        const text = 'x'.repeat(40);
        const done = speaker.speak(text, { lang: 'vi', rate: 1 });
        const [utterance] = synth.spoken;
        assert.equal(utterance.voice.name, 'Linh');
        assert.equal(utterance.lang, 'vi-VN');
        utterance.onstart();
        clock += 2000; // 40 ký tự trong 2 giây = 20 ký tự/giây
        utterance.onend();
        assert.deepEqual({ ...(await done) }, { completed: true });
        const after = speaker.getCharsPerSecond();
        assert.ok(after > before && after < 20, `tốc độ nói phải nhích về 20, nhận ${after}`);
        assert.ok(Math.abs(speaker.estimateSeconds('x'.repeat(20)) - 20 / after) < 1e-9, 'ước tính dùng tốc độ đã đo');
    });

    await runTest('tts speaker: đang đọc dở thì cancel rồi chừa một nhịp mới speak; cancel giữa chừng thì không đọc', async () => {
        const { ns } = load();
        const synth = createSynth([voice('Linh', 'vi-VN')]);
        synth.speaking = true;
        const deferred = [];
        const speaker = ns.createTtsSpeaker({
            getSynth: () => synth,
            createUtterance: (text) => new FakeUtterance(text),
            defer: (fn) => deferred.push(fn)
        });
        const first = speaker.speak('câu một', { lang: 'vi' });
        assert.equal(synth.cancelled, 1);
        assert.equal(synth.spoken.length, 0, 'chưa đọc ngay sau cancel');
        deferred.shift()();
        assert.equal(synth.spoken.length, 1);
        synth.spoken[0].onerror();
        assert.equal((await first).completed, false);

        synth.speaking = true;
        const second = speaker.speak('câu hai', { lang: 'vi' });
        speaker.cancel();
        deferred.shift()();
        assert.equal(synth.spoken.length, 1, 'đã huỷ trước khi tới lượt thì không đọc');
        assert.equal((await second).completed, false);
    });

    await runTest('tts speaker: resume trước khi đọc (synth đang bị pause thì Chrome không đọc), tốc độ tới 2.5 được giữ nguyên', () => {
        const { ns } = load();
        const synth = createSynth([voice('Linh', 'vi-VN')]);
        const order = [];
        synth.resume = () => order.push('resume');
        synth.speak = (utterance) => {
            order.push('speak');
            synth.spoken.push(utterance);
        };
        const speaker = ns.createTtsSpeaker({ getSynth: () => synth, createUtterance: (text) => new FakeUtterance(text) });
        speaker.speak('Xin chào', { lang: 'vi', rate: 2.5 });
        assert.deepEqual(order, ['resume', 'speak']);
        assert.equal(synth.spoken[0].rate, 2.5);
        speaker.cancel();
    });

    await runTest('tts speaker: engine không bắt đầu đọc thì nhả sau thời gian chờ để âm lượng video không bị hạ mãi', async () => {
        const { sandbox, ns } = load();
        ns.TTS_START_TIMEOUT_MS = 20;
        const synth = createSynth([voice('Linh', 'vi-VN')]);
        const speaker = ns.createTtsSpeaker({ getSynth: () => synth, createUtterance: (text) => new FakeUtterance(text) });
        const result = await speaker.speak('Xin chào', { lang: 'vi' });
        assert.equal(result.completed, false);
        assert.ok(synth.cancelled >= 1, 'huỷ câu bị kẹt');
        assert.ok(sandbox);
    });

    const setup = ({ cues, cache = {}, video = createVideo(), settings = {} }) => {
        const { sandbox, ns, intervals } = load();
        sandbox.SpeechSynthesisUtterance = FakeUtterance;
        const calls = [];
        const pending = [];
        const speaker = {
            isAvailable: () => true,
            estimateSeconds: (text) => text.length / 14,
            speak: (text, options) => {
                calls.push({ text, ...options });
                return new Promise((resolve) => pending.push(resolve));
            },
            cancel: () => calls.push({ cancel: true }),
            pause: () => calls.push({ pause: true }),
            resume: () => calls.push({ resume: true })
        };
        const state = { enabled: true };
        const scheduler = ns.createTtsScheduler({
            state,
            settings: () => ({ targetLang: 'vi', ttsVoice: '', ttsRate: 1, ttsDuckPercent: 30, ...settings }),
            translator: { getCached: (key) => cache[key] || '' },
            speaker,
            getCues: () => cues,
            normalizeCueText: (text) => text
        });
        scheduler.start(video);
        calls.length = 0; // start() ngắt giọng cũ; bỏ khỏi bản ghi
        return { scheduler, video, calls, pending, cache, intervals, state };
    };

    const cues = [
        { startTime: 10, endTime: 14, text: 'Hello there' },
        { startTime: 14, endTime: 18, text: 'How are you doing today' },
        { startTime: 40, endTime: 40, text: 'Last cue' }
    ];
    const cache = { 'Hello there': 'Xin chào', 'How are you doing today': 'Hôm nay bạn thế nào', 'Last cue': 'Cue cuối' };

    await runTest('tts scheduler: vào cue thì đọc bản dịch đã cache, hạ âm lượng video rồi trả lại khi đọc xong', async () => {
        const { video, calls, pending, scheduler, intervals } = setup({ cues, cache });
        assert.equal(intervals.length, 1, 'có một vòng kiểm tra theo nhịp');
        video.currentTime = 9;
        scheduler.tick();
        assert.equal(calls.length, 0, 'chưa tới cue');
        video.currentTime = 10.1;
        scheduler.tick();
        scheduler.tick();
        assert.equal(calls.length, 1, 'một cue chỉ đọc một lần');
        assert.equal(calls[0].text, 'Xin chào');
        assert.equal(calls[0].lang, 'vi');
        assert.equal(calls[0].rate, 1, 'câu ngắn vừa khung thời gian thì giữ tốc độ thường');
        assert.equal(video.volume, 0.3);
        pending[0]({ completed: true });
        await Promise.resolve();
        assert.equal(video.volume, 1);
    });

    await runTest('tts scheduler: câu dịch dài hơn khung thời gian thì nói nhanh lên, có trần tốc độ', () => {
        const longCache = { ...cache, 'Hello there': 'x'.repeat(28) }; // ước tính 2s trong khung 4s → không tăng
        const fits = setup({ cues, cache: longCache });
        fits.video.currentTime = 10.1;
        fits.scheduler.tick();
        assert.equal(fits.calls[0].rate, 1);

        const tight = setup({ cues, cache: { ...cache, 'Hello there': 'x'.repeat(70) } }); // 5s trong 3.9s
        tight.video.currentTime = 10.1;
        tight.scheduler.tick();
        assert.ok(tight.calls[0].rate > 1.2 && tight.calls[0].rate < 1.4, `rate ${tight.calls[0].rate}`);

        const huge = setup({ cues, cache: { ...cache, 'Hello there': 'x'.repeat(400) } });
        huge.video.currentTime = 10.1;
        huge.scheduler.tick();
        assert.equal(huge.calls[0].rate, 2.5, 'không nói nhanh quá trần');

        const fast = setup({ cues, cache: { ...cache, 'Hello there': 'x'.repeat(70) }, video: createVideo({ playbackRate: 2 }) });
        fast.video.currentTime = 10.1;
        fast.scheduler.tick();
        assert.ok(fast.calls[0].rate > 2 * 0.99 || fast.calls[0].rate === 2.5, 'video chạy 2x thì khung thời gian thực ngắn đi một nửa');
    });

    await runTest('tts scheduler: tua vào giữa cue thì ngắt và bỏ cue đó, chỉ đọc cue kế; bản dịch về trễ quá hạn thì bỏ', () => {
        const { video, calls, scheduler } = setup({ cues, cache });
        video.currentTime = 10.2;
        scheduler.tick();
        assert.equal(calls.filter((call) => call.text).length, 1);

        video.currentTime = 12.5; // tua vào giữa cue đầu
        video.emit('seeking');
        assert.ok(
            calls.some((call) => call.cancel),
            'tua thì ngắt giọng đang đọc'
        );
        scheduler.tick();
        assert.equal(calls.filter((call) => call.text).length, 1, 'không đọc dở cue ở giữa');

        video.currentTime = 14.1;
        scheduler.tick();
        assert.equal(calls.filter((call) => call.text).pop().text, 'Hôm nay bạn thế nào');
    });

    await runTest('tts scheduler: bản dịch chưa về thì thử lại trong thời gian cho phép, quá hạn thì bỏ cue', () => {
        const late = {};
        const { video, calls, scheduler } = setup({ cues, cache: late });
        video.currentTime = 10.1;
        scheduler.tick();
        assert.equal(calls.length, 0);
        late['Hello there'] = 'Xin chào';
        video.currentTime = 10.5;
        scheduler.tick();
        assert.equal(calls.filter((call) => call.text).length, 1, 'về kịp trong thời gian cho phép thì đọc');

        const tooLate = {};
        const second = setup({ cues, cache: tooLate });
        second.video.currentTime = 10.1;
        second.scheduler.tick();
        tooLate['Hello there'] = 'Xin chào';
        second.video.currentTime = 11.5;
        second.scheduler.tick();
        assert.equal(second.calls.length, 0, 'về quá muộn thì bỏ, không đọc chậm');
    });

    await runTest('tts scheduler: tạm dừng thì dừng đọc, phát lại thì đọc tiếp; video đang dừng không tự đọc', () => {
        const { video, calls, scheduler } = setup({ cues, cache });
        video.paused = true;
        video.currentTime = 10.1;
        scheduler.tick();
        assert.equal(calls.length, 0);
        video.emit('pause');
        video.emit('play');
        assert.deepEqual(
            calls.map((call) => Object.keys(call)[0]),
            ['pause', 'resume']
        );
    });

    await runTest('tts scheduler: bản dịch trùng câu gốc thì không đọc; stop() gỡ sự kiện, ngắt giọng và trả âm lượng', () => {
        const { video, calls, scheduler } = setup({
            cues,
            cache: { 'Hello there': 'Hello there', 'How are you doing today': 'Hôm nay bạn thế nào' }
        });
        video.currentTime = 10.1;
        scheduler.tick();
        assert.equal(calls.length, 0);

        video.currentTime = 14.1;
        scheduler.tick();
        assert.equal(video.volume, 0.3);
        scheduler.stop();
        assert.equal(video.volume, 1);
        assert.equal(scheduler.isRunning(), false);
        assert.ok(calls.some((call) => call.cancel));
        assert.equal((video.listeners.seeking || []).length, 0);
    });

    await runTest('tts scheduler: người dùng chỉnh âm lượng giữa chừng thì không bị ghi đè khi trả lại', async () => {
        const { video, pending, scheduler } = setup({ cues, cache });
        video.currentTime = 10.1;
        scheduler.tick();
        video.volume = 0.8; // người dùng tự kéo
        pending[0]({ completed: true });
        await Promise.resolve();
        assert.equal(video.volume, 0.8);
    });

    await runTest('tts scheduler: tốc độ nền lấy từ cài đặt (mặc định 1.5), câu vừa khung thời gian thì không chậm hơn tốc độ nền', () => {
        const fallback = setup({ cues, cache, settings: { ttsRate: undefined } });
        fallback.video.currentTime = 10.1;
        fallback.scheduler.tick();
        assert.equal(fallback.calls[0].rate, 1.5);

        const slow = setup({ cues, cache, settings: { ttsRate: 2 } });
        slow.video.currentTime = 10.1;
        slow.scheduler.tick();
        assert.equal(slow.calls[0].rate, 2);

        const capped = setup({ cues, cache, settings: { ttsRate: 9 } });
        capped.video.currentTime = 10.1;
        capped.scheduler.tick();
        assert.equal(capped.calls[0].rate, 2.5, 'tốc độ nền không vượt trần');
    });

    await runTest('tts scheduler: tắt hẳn khi không có giọng (speaker không khả dụng) hoặc phụ đề chưa bật', () => {
        const { ns } = load();
        const scheduler = ns.createTtsScheduler({
            state: { enabled: true },
            settings: () => ({}),
            translator: { getCached: () => '' },
            speaker: { isAvailable: () => false },
            getCues: () => [],
            normalizeCueText: (text) => text
        });
        assert.equal(scheduler.start(createVideo()), false);
        assert.equal(scheduler.isRunning(), false);
    });
};
