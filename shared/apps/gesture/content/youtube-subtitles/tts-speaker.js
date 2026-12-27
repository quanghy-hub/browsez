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
        // Hàm gắn lại start-watchdog của chunk đang chờ bắt đầu; pause() tháo watchdog
        // nên resume() phải gắn lại, nếu không câu không bắt đầu được sau resume sẽ treo mãi.
        let armPendingWatchdog = null;
        // Đang ở trạng thái pause theo tín hiệu play/pause tường minh (scheduler):
        // speakChunk không được tự resume làm hỏng trạng thái đó.
        let paused = false;
        let pausedAt = 0;
        let chunkPausedMs = 0;
        // Hàm settle của mọi lời gọi speak() đang chờ: cancel() phải giải quyết chúng
        // ngay, vì utterance bị cancel có thể không bao giờ bắn onend/onerror.
        const activeSettles = new Set();
        const voiceWaitCleanups = new Set();

        const isAvailable = () => !!getSynth() && typeof globalThis.SpeechSynthesisUtterance === 'function';

        // Chrome nạp giọng bất đồng bộ: cache giọng đã đọc + nghe voiceschanged để câu đầu không dùng giọng mặc định sai ngôn ngữ.
        let cachedVoices = [];
        let voicesListenerSynth = null;
        const readVoices = () => {
            const voices = getSynth()?.getVoices?.() || [];
            if (Array.isArray(voices) && voices.length) cachedVoices = voices;
            return cachedVoices.length ? cachedVoices : Array.isArray(voices) ? voices : [];
        };
        const onVoicesChanged = () => readVoices();
        const ensureVoicesListener = () => {
            const synth = getSynth();
            if (!synth || voicesListenerSynth === synth || typeof synth.addEventListener !== 'function') return synth;
            synth.addEventListener('voiceschanged', onVoicesChanged);
            voicesListenerSynth = synth;
            return synth;
        };
        // Có giọng nào dùng được cho ngôn ngữ đích chưa? Danh sách giọng nạp từng phần
        // (chưa có giọng đúng ngôn ngữ) cũng phải chờ, không chỉ khi danh sách rỗng.
        const hasMatchingVoice = (lang, voiceName = '') => {
            const voices = readVoices();
            if (!voices.length) return false;
            const wanted = String(voiceName || '')
                .trim()
                .toLowerCase();
            if (wanted && voices.some((voice) => voice.name.toLowerCase().includes(wanted))) return true;
            if (!lang) return true;
            return voices.some((voice) => baseLang(voice.lang) === baseLang(lang));
        };
        const waitForVoices = (lang = '', voiceName = '') => {
            if (hasMatchingVoice(lang, voiceName)) return Promise.resolve();
            const synth = ensureVoicesListener();
            const canListen = synth && (typeof synth.addEventListener === 'function' || 'onvoiceschanged' in synth);
            if (!canListen) return Promise.resolve();
            return new Promise((resolve) => {
                let settled = false;
                let timer = 0;
                let previousHandler = null;
                let wrappedHandler = null;
                const cleanup = () => {
                    voiceWaitCleanups.delete(cleanup);
                    if (timer && typeof globalThis.clearTimeout === 'function') {
                        globalThis.clearTimeout(timer);
                        timer = 0;
                    }
                    if (typeof synth.removeEventListener === 'function') {
                        try {
                            synth.removeEventListener('voiceschanged', done);
                        } catch {
                            // Bỏ qua lỗi từ synth giả/khác API.
                        }
                    } else if (wrappedHandler && synth.onvoiceschanged === wrappedHandler) {
                        synth.onvoiceschanged = previousHandler;
                    }
                    if (!settled) {
                        settled = true;
                        resolve();
                    }
                };
                const done = (force = false) => {
                    if (settled) return;
                    readVoices();
                    if (!force && !hasMatchingVoice(lang, voiceName)) return;
                    settled = true;
                    cleanup();
                    resolve();
                };
                voiceWaitCleanups.add(cleanup);
                timer = typeof globalThis.setTimeout === 'function' ? globalThis.setTimeout(() => done(true), 1000) : 0;
                if (typeof synth.addEventListener === 'function') {
                    synth.addEventListener('voiceschanged', done);
                } else {
                    previousHandler = synth.onvoiceschanged ?? null;
                    wrappedHandler = function (...args) {
                        if (typeof previousHandler === 'function') {
                            previousHandler.apply(this, args);
                        }
                        done();
                    };
                    synth.onvoiceschanged = wrappedHandler;
                }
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
            paused = false;
            armPendingWatchdog = null;
            globalThis.clearTimeout(watchdog);
            watchdog = 0;
            try {
                getSynth()?.cancel?.();
            } catch {
                // synth.cancel() ném lỗi không được làm promise của speak() treo theo.
            }
            [...activeSettles].forEach((settle) => settle({ completed: false }));
        };

        // Gỡ listener voiceschanged + huỷ câu đang đọc. Được gọi khi scheduler stop/disable
        // để speaker tạo mới không chất thêm listener và cache giọng cũ lên synth.
        const destroy = () => {
            cancel();
            [...voiceWaitCleanups].forEach((cleanup) => cleanup());
            if (voicesListenerSynth && typeof voicesListenerSynth.removeEventListener === 'function') {
                try {
                    voicesListenerSynth.removeEventListener('voiceschanged', onVoicesChanged);
                } catch {
                    // Bỏ qua: synth giả/khác API không được chặn destroy.
                }
            }
            voicesListenerSynth = null;
            cachedVoices = [];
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
                        // Cắt cứng từ quá dài thành các mảnh <= MAX để Chrome không cắt mất đuôi câu.
                        for (let i = 0; i < word.length; i += MAX_UTTERANCE_CHARS) {
                            chunks.push(word.slice(i, i + MAX_UTTERANCE_CHARS));
                        }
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
                // Settle đúng một lần: mọi đường ném lỗi/huỷ đều qua đây để promise không treo.
                let settledOuter = false;
                const settle = (result) => {
                    if (settledOuter) return;
                    settledOuter = true;
                    activeSettles.delete(settle);
                    resolve(result);
                };
                activeSettles.add(settle);
                // Settle any previous pending speak() promise immediately when interrupted so callers
                // (e.g. scheduler volume ducking) never hang if synth.cancel() skips firing onerror.
                for (const prev of [...activeSettles]) {
                    if (prev !== settle) prev({ completed: false });
                }
                const errorText = (error) => String(error?.message || error || 'Lỗi đọc giọng tạm thời.');
                let synth = null;
                try {
                    synth = getSynth();
                } catch (error) {
                    settle({ completed: false, error: errorText(error) });
                    return;
                }
                if (!synth || !text) {
                    settle({ completed: false });
                    return;
                }
                const mine = (token += 1);
                const run = async () => {
                    try {
                        if (mine !== token) {
                            settle({ completed: false });
                            return;
                        }
                        // Chỉ chờ (có chặn 1s) khi chưa có giọng đúng ngôn ngữ; có sẵn thì đọc ngay trong nhịp này.
                        if (!hasMatchingVoice(lang, voiceName)) {
                            await waitForVoices(lang, voiceName);
                            if (mine !== token) {
                                settle({ completed: false });
                                return;
                            }
                        }
                        const chunks = splitIntoUtterances(text);
                    const speakChunk = (index) => {
                        try {
                            if (mine !== token) {
                                settle({ completed: false });
                                return;
                            }
                            if (index >= chunks.length) {
                                settle({ completed: true });
                                return;
                            }
                            // Chọn lại giọng cho từng chunk: danh sách giọng có thể vừa nạp xong giữa chừng.
                            const voice = pickVoice(lang, voiceName);
                            const chunkText = chunks[index];
                            const utterance = createUtterance(chunkText);
                            if (voice) utterance.voice = voice;
                            utterance.lang = voice?.lang || lang;
                            utterance.rate = clamp(rate, 0.5, 3);
                            let startedAt = 0;
                            let settled = false;
                            let chunkWatchdog = 0;
                            chunkPausedMs = 0;
                            let armChunkWatchdog = () => {};
                            const clearChunkWatchdog = () => {
                                if (chunkWatchdog) {
                                    globalThis.clearTimeout(chunkWatchdog);
                                    if (watchdog === chunkWatchdog) watchdog = 0;
                                    chunkWatchdog = 0;
                                }
                                if (armPendingWatchdog === armChunkWatchdog) armPendingWatchdog = null;
                            };
                            armChunkWatchdog = () => {
                                if (settled || mine !== token || startedAt || paused) return;
                                clearChunkWatchdog();
                                chunkWatchdog = globalThis.setTimeout(() => {
                                    if (settled || mine !== token || startedAt || paused) return;
                                    settled = true;
                                    if (armPendingWatchdog === armChunkWatchdog) armPendingWatchdog = null;
                                    if (watchdog === chunkWatchdog) watchdog = 0;
                                    chunkWatchdog = 0;
                                    console.warn('[gesture-tts] speech did not start; voice:', voice?.name || '(default)');
                                    try {
                                        synth.cancel();
                                    } catch {
                                        // Vẫn phải settle bên dưới.
                                    }
                                    settle({ completed: false, error: 'không bắt đầu đọc' });
                                }, startTimeoutMs);
                                watchdog = chunkWatchdog;
                                armPendingWatchdog = armChunkWatchdog;
                            };
                            utterance.onstart = () => {
                                if (mine !== token) return;
                                startedAt = now();
                                chunkPausedMs = 0;
                                clearChunkWatchdog();
                            };
                            utterance.onend = () => {
                                if (settled) return;
                                settled = true;
                                if (mine === token) clearChunkWatchdog();
                                if (mine !== token) {
                                    settle({ completed: false });
                                    return;
                                }
                                const pausedTail = pausedAt ? Math.max(0, now() - pausedAt) : 0;
                                const activeMs = startedAt ? Math.max(0, now() - startedAt - chunkPausedMs - pausedTail) : 0;
                                if (activeMs > 0) learn(chunkText, utterance.rate, activeMs / 1000);
                                speakChunk(index + 1);
                            };
                            utterance.onerror = (event) => {
                                if (settled) return;
                                settled = true;
                                if (mine === token) clearChunkWatchdog();
                                const failure = event?.error && !/^(interrupted|canceled)$/.test(event.error) ? event.error : '';
                                if (failure) console.warn('[gesture-tts] speech error:', failure);
                                settle({ completed: false, error: failure });
                            };
                            // Chỉ resume khi không có tín hiệu pause tường minh: pause trong lúc chờ giọng
                            // (scheduler đã gọi pause()) không được bị câu này mở lại. Play thì scheduler tự resume.
                            // Engine không bắt đầu đọc (không có giọng, bị treo): nhả để âm lượng video không bị hạ mãi;
                            // pause() tháo watchdog này nên resume() gắn lại qua armPendingWatchdog.
                            armPendingWatchdog = armChunkWatchdog;
                            if (!paused) synth.resume?.();
                            synth.speak(utterance);
                            armChunkWatchdog();
                        } catch (error) {
                            settle({ completed: false, error: errorText(error) });
                        }
                    };
                        speakChunk(0);
                    } catch (error) {
                        settle({ completed: false, error: errorText(error) });
                    }
                };
                // Chrome bỏ mất câu vừa speak() ngay sau cancel(): chừa một nhịp.
                try {
                    if (synth.speaking || synth.pending) {
                        synth.cancel();
                        defer(run);
                    } else {
                        run();
                    }
                } catch (error) {
                    settle({ completed: false, error: errorText(error) });
                }
            });

        return {
            isAvailable,
            pickVoice,
            estimateSeconds,
            speak,
            cancel,
            destroy,
            pause: () => {
                if (!paused) {
                    paused = true;
                    pausedAt = now();
                }
                if (watchdog) {
                    globalThis.clearTimeout?.(watchdog);
                    watchdog = 0;
                }
                getSynth()?.pause?.();
            },
            resume: () => {
                if (pausedAt) {
                    chunkPausedMs += Math.max(0, now() - pausedAt);
                    pausedAt = 0;
                }
                paused = false;
                getSynth()?.resume?.();
                armPendingWatchdog?.();
            },
            getCharsPerSecond: () => charsPerSecond
        };
    };
})();
