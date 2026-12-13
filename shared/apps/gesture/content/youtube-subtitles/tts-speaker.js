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

        // Chrome nạp giọng bất đồng bộ: cache giọng đã đọc + nghe voiceschanged để câu đầu không dùng giọng mặc định sai ngôn ngữ.
        let cachedVoices = [];
        let voicesListenerSynth = null;
        const readVoices = () => {
            const voices = getSynth()?.getVoices?.() || [];
            if (Array.isArray(voices) && voices.length) cachedVoices = voices;
            return cachedVoices.length ? cachedVoices : Array.isArray(voices) ? voices : [];
        };
        const ensureVoicesListener = () => {
            const synth = getSynth();
            if (!synth || voicesListenerSynth === synth || typeof synth.addEventListener !== 'function') return synth;
            synth.addEventListener('voiceschanged', () => readVoices());
            voicesListenerSynth = synth;
            return synth;
        };
        const waitForVoices = () => {
            if (readVoices().length) return Promise.resolve();
            const synth = ensureVoicesListener();
            const canListen = synth && (typeof synth.addEventListener === 'function' || 'onvoiceschanged' in synth);
            if (!canListen) return Promise.resolve();
            return new Promise((resolve) => {
                let settled = false;
                let timer = 0;
                const done = () => {
                    if (settled) return;
                    settled = true;
                    if (timer && typeof globalThis.clearTimeout === 'function') globalThis.clearTimeout(timer);
                    if (typeof synth.removeEventListener === 'function') synth.removeEventListener('voiceschanged', done);
                    else if ('onvoiceschanged' in synth && synth.onvoiceschanged === done) synth.onvoiceschanged = null;
                    readVoices();
                    resolve();
                };
                timer = typeof globalThis.setTimeout === 'function' ? globalThis.setTimeout(done, 1000) : 0;
                if (typeof synth.addEventListener === 'function') synth.addEventListener('voiceschanged', done);
                else synth.onvoiceschanged = done;
            });
        };

        // Ưu tiên giọng đặt tên trong cài đặt, rồi giọng cài sẵn trên máy (không cần mạng) đúng ngôn ngữ đích.
        const pickVoice = (lang, voiceName = '') => {
            ensureVoicesListener();
            const voices = readVoices();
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

        // Chrome cắt utterance dài: câu dài chia theo câu (~200 ký tự) rồi đọc nối tiếp qua onend.
        const MAX_UTTERANCE_CHARS = 200;
        const splitIntoUtterances = (value) => {
            const textValue = String(value || '');
            if (textValue.length <= MAX_UTTERANCE_CHARS) return [textValue];
            const chunks = [];
            const packWords = (piece) => {
                let current = '';
                for (const word of piece.split(/\s+/).filter(Boolean)) {
                    if (word.length > MAX_UTTERANCE_CHARS) {
                        if (current) chunks.push(current);
                        current = '';
                        chunks.push(word);
                    } else if (current && current.length + 1 + word.length > MAX_UTTERANCE_CHARS) {
                        chunks.push(current);
                        current = word;
                    } else {
                        current = current ? `${current} ${word}` : word;
                    }
                }
                if (current) chunks.push(current);
            };
            const sentences = textValue.match(/[^.!?]+(?:[.!?]+["'\u201D\u2019)\]]*)?\s*/g) || [textValue];
            let current = '';
            const flush = () => {
                if (current.trim()) chunks.push(current.trim());
                current = '';
            };
            for (const sentence of sentences) {
                const piece = sentence.trim();
                if (!piece) continue;
                if (piece.length > MAX_UTTERANCE_CHARS) {
                    flush();
                    packWords(piece);
                    continue;
                }
                if (current && current.trim().length + 1 + piece.length > MAX_UTTERANCE_CHARS) flush();
                current = current ? `${current.trim()} ${piece}` : piece;
            }
            flush();
            return chunks.length ? chunks : [textValue];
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
                const run = async () => {
                    if (mine !== token) {
                        resolve({ completed: false });
                        return;
                    }
                    if (!readVoices().length) {
                        await waitForVoices();
                        if (mine !== token) {
                            resolve({ completed: false });
                            return;
                        }
                    }
                    const voice = pickVoice(lang, voiceName);
                    const chunks = splitIntoUtterances(text);
                    const speakChunk = (index) => {
                        if (mine !== token) {
                            resolve({ completed: false });
                            return;
                        }
                        if (index >= chunks.length) {
                            resolve({ completed: true });
                            return;
                        }
                        const chunkText = chunks[index];
                        const utterance = createUtterance(chunkText);
                        if (voice) utterance.voice = voice;
                        utterance.lang = voice?.lang || lang;
                        utterance.rate = clamp(rate, 0.5, 3);
                        let startedAt = 0;
                        let settled = false;
                        utterance.onstart = () => {
                            startedAt = now();
                            globalThis.clearTimeout(watchdog);
                        };
                        utterance.onend = () => {
                            if (settled) return;
                            settled = true;
                            globalThis.clearTimeout(watchdog);
                            if (mine !== token) {
                                resolve({ completed: false });
                                return;
                            }
                            if (startedAt) learn(chunkText, utterance.rate, (now() - startedAt) / 1000);
                            speakChunk(index + 1);
                        };
                        utterance.onerror = (event) => {
                            if (settled) return;
                            settled = true;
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
                            if (settled || mine !== token || startedAt) return;
                            settled = true;
                            console.warn('[gesture-tts] speech did not start; voice:', voice?.name || '(default)');
                            synth.cancel();
                            resolve({ completed: false, error: 'không bắt đầu đọc' });
                        }, startTimeoutMs);
                    };
                    speakChunk(0);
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
