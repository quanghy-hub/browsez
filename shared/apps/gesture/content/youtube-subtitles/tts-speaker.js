(() => {
    const ext = globalThis.GestureExtension;
    const youtubeSubtitles = (ext.youtubeSubtitles = ext.youtubeSubtitles || {});

    const baseLang = (lang) =>
        String(lang || '')
            .split(/[-_]/)[0]
            .toLowerCase();
    const viewport = ext?.shared?.viewportCore;
    const clamp = (value, min, max) => viewport?.clamp?.(value, min, max) ?? Math.max(min, Math.min(max, value));

    // Đọc bằng giọng hệ thống (speechSynthesis): không gửi nội dung ra ngoài, không cần quyền mới.
    // Tốc độ nói của giọng được đo lại sau mỗi câu (ký tự/giây) để ước tính câu sau dài bao lâu.
    youtubeSubtitles.createTtsSpeaker = ({
        getSynth = () => globalThis.speechSynthesis,
        createUtterance = (text) => new globalThis.SpeechSynthesisUtterance(text),
        now = () => Date.now(),
        defer = (fn) => globalThis.setTimeout(fn, 0)
    } = {}) => {
        let charsPerSecond = youtubeSubtitles.TTS_DEFAULT_CHARS_PER_SECOND || 12;
        const startTimeoutMs = youtubeSubtitles.TTS_START_TIMEOUT_MS || 4000;
        let token = 0;
        let watchdog = 0;

        const isAvailable = () => !!getSynth() && typeof globalThis.SpeechSynthesisUtterance === 'function';

        // Ưu tiên giọng đặt tên trong cài đặt, rồi giọng cài sẵn trên máy (không cần mạng) đúng ngôn ngữ đích.
        const pickVoice = (lang, voiceName = '') => {
            const voices = getSynth()?.getVoices?.() || [];
            const wanted = String(voiceName || '')
                .trim()
                .toLowerCase();
            if (wanted) {
                const named = voices.find((voice) => voice.name.toLowerCase().includes(wanted));
                if (named) return named;
            }
            const sameLang = voices.filter((voice) => baseLang(voice.lang) === baseLang(lang));
            return sameLang.find((voice) => voice.localService) || sameLang[0] || null;
        };

        const estimateSeconds = (text) => String(text || '').length / charsPerSecond;

        const learn = (text, rate, elapsedSeconds) => {
            if (text.length < 8 || elapsedSeconds < 0.4) return;
            const observed = text.length / (elapsedSeconds * rate);
            charsPerSecond = clamp(charsPerSecond * 0.7 + observed * 0.3, 6, 30);
        };

        const cancel = () => {
            token += 1;
            globalThis.clearTimeout(watchdog);
            getSynth()?.cancel?.();
        };

        // Resolve khi đọc xong ({completed:true}) hoặc bị ngắt/lỗi ({completed:false}); không bao giờ reject.
        const speak = (text, { lang = '', voiceName = '', rate = 1 } = {}) =>
            new Promise((resolve) => {
                const synth = getSynth();
                if (!synth || !text) {
                    resolve({ completed: false });
                    return;
                }
                const mine = (token += 1);
                const run = () => {
                    if (mine !== token) {
                        resolve({ completed: false });
                        return;
                    }
                    const utterance = createUtterance(text);
                    const voice = pickVoice(lang, voiceName);
                    if (voice) utterance.voice = voice;
                    utterance.lang = voice?.lang || lang;
                    utterance.rate = clamp(rate, 0.5, 3);
                    let startedAt = 0;
                    utterance.onstart = () => {
                        startedAt = now();
                        globalThis.clearTimeout(watchdog);
                    };
                    utterance.onend = () => {
                        globalThis.clearTimeout(watchdog);
                        if (startedAt) learn(text, utterance.rate, (now() - startedAt) / 1000);
                        resolve({ completed: true });
                    };
                    utterance.onerror = (event) => {
                        globalThis.clearTimeout(watchdog);
                        const failure = event?.error && !/^(interrupted|canceled)$/.test(event.error) ? event.error : '';
                        if (failure) console.warn('[gesture-tts] speech error:', failure);
                        resolve({ completed: false, error: failure });
                    };
                    // Đang ở trạng thái pause (video vừa tạm dừng/phát lại) thì Chrome xếp câu vào hàng đợi mà không đọc.
                    synth.resume?.();
                    synth.speak(utterance);
                    // Engine không bắt đầu đọc (không có giọng, bị treo): nhả để âm lượng video không bị hạ mãi.
                    watchdog = globalThis.setTimeout(() => {
                        if (mine !== token || startedAt) return;
                        console.warn('[gesture-tts] speech did not start; voice:', voice?.name || '(default)');
                        synth.cancel();
                        resolve({ completed: false, error: 'không bắt đầu đọc' });
                    }, startTimeoutMs);
                };
                // Chrome bỏ mất câu vừa speak() ngay sau cancel(): chừa một nhịp.
                if (synth.speaking || synth.pending) {
                    synth.cancel();
                    defer(run);
                } else {
                    run();
                }
            });

        return {
            isAvailable,
            pickVoice,
            estimateSeconds,
            speak,
            cancel,
            pause: () => getSynth()?.pause?.(),
            resume: () => getSynth()?.resume?.(),
            getCharsPerSecond: () => charsPerSecond
        };
    };
})();
