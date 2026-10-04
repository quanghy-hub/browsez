/**
 * Đọc phụ đề tiếng Việt — Edge Neural TTS.
 *
 * Engine: Edge TTS chạy trong offscreen document (qua background messaging) —
 * offscreen là document context nên rule declarativeNetRequest sửa được
 * User-Agent, tránh 403 khi WebSocket tạo từ service worker.
 *
 * Ducking: đang phát → volume video hạ về TTS_DUCK_VOLUME; kết thúc
 * hoặc cancel → trả đúng volume gốc.
 *
 * Độ trễ: audio được prefetch (tổng hợp trước) cho các câu sắp phát, song song
 * với prefetch bản dịch. Khi câu tới lượt, audio thường đã có trong cache nên
 * phát gần như tức thì thay vì chờ dịch xong rồi mới tổng hợp.
 */
(() => {
    const ext = globalThis.GestureExtension;
    const youtubeSubtitles = (ext.youtubeSubtitles = ext.youtubeSubtitles || {});

    youtubeSubtitles.createSpeaker = ({ settings }) => {
        let queue = [];
        let busy = false;
        let restoreVideo = null;
        let originalVolume = null;
        // Mỗi lần tua/tắt tăng generation: promise tổng hợp đang bay của vị trí cũ
        // khi resolve sẽ thấy generation đổi và tự bỏ, không phát chồng lên đoạn mới.
        let generation = 0;

        // Audio playback
        let pageAudioCtx = null;
        let currentPageSource = null;

        // Cache audio đã tổng hợp theo (giọng|rate|pitch|text) + gom request
        // đang bay để prefetch và đường live dùng chung một lần tổng hợp.
        const audioCache = new Map();
        const AUDIO_CACHE_MAX = 120;
        const synthPending = new Map();
        // Trần số tổng hợp Edge chạy song song. Prefetch vượt trần thì bỏ qua
        // (đường live sẽ tự tổng hợp khi câu tới lượt) — tránh mở hàng loạt
        // WebSocket tới Edge TTS gây nghẽn/rate-limit.
        const MAX_SYNTH_CONCURRENT = 3;
        let synthInFlight = 0;

        const getCurrentVideo = () => ext.youtubeSubtitles.dom?.getCurrentVideo?.() || document.querySelector('video');

        function duck(video) {
            if (!video || video.muted) return;
            if (restoreVideo !== video) {
                restoreVideo = video;
                originalVolume = video.volume;
            }
            video.volume = Math.min(originalVolume ?? 1, youtubeSubtitles.TTS_DUCK_VOLUME ?? 0.15);
        }

        function restoreVolume() {
            if (restoreVideo && originalVolume !== null) {
                try {
                    restoreVideo.volume = originalVolume;
                } catch {}
            }
            restoreVideo = null;
            originalVolume = null;
        }

        function base64ToArrayBuffer(base64) {
            const binary = atob(base64);
            const bytes = new Uint8Array(binary.length);
            for (let index = 0; index < binary.length; index += 1) {
                bytes[index] = binary.charCodeAt(index);
            }
            return bytes.buffer;
        }

        function getPageAudioContext() {
            if (!pageAudioCtx) pageAudioCtx = new AudioContext();
            if (pageAudioCtx.state === 'suspended') pageAudioCtx.resume().catch(() => {});
            return pageAudioCtx;
        }

        function playWav(wavBuffer) {
            const context = getPageAudioContext();
            return context.decodeAudioData(wavBuffer.slice(0)).then((audioBuffer) => {
                duck(getCurrentVideo());
                const source = context.createBufferSource();
                source.buffer = audioBuffer;

                const rate = Math.max(0.5, Math.min(3, Number(settings().ttsRate) || 1));
                source.playbackRate.value = rate;

                currentPageSource = source;
                source.onended = () => {
                    if (currentPageSource === source) {
                        currentPageSource = null;
                        restoreVolume();
                        busy = false;
                        processQueue();
                    }
                };
                source.connect(context.destination);
                source.start();
            });
        }

        const normalizeText = (text) => String(text || '').replace(/\s+/g, ' ').trim();
        const buildOptions = () => ({
            voice: settings().ttsVoiceName || 'vi-VN-HoaiMyNeural',
            rate: '+0%',
            pitch: '+0Hz'
        });
        // Khoá cache gồm cả giọng/tốc độ để đổi giọng không phát lại audio cũ.
        const cacheKey = (text) => {
            const options = buildOptions();
            return `${options.voice}|${options.rate}|${options.pitch}|${normalizeText(text)}`;
        };

        function cacheAudio(key, base64) {
            if (audioCache.size >= AUDIO_CACHE_MAX) {
                audioCache.delete(audioCache.keys().next().value);
            }
            audioCache.set(key, base64);
        }

        // Tổng hợp qua background (→ offscreen Edge TTS) và cache lại. Gọi trùng
        // text dùng chung một request đang bay.
        function synthesize(text) {
            const clean = normalizeText(text);
            if (!clean) {
                return Promise.reject(new Error('Empty text'));
            }
            const key = cacheKey(clean);
            const cached = audioCache.get(key);
            if (cached) {
                return Promise.resolve(cached);
            }
            const pending = synthPending.get(key);
            if (pending) {
                return pending;
            }
            const promise = ext.shared.messaging
                .sendRuntimeMessage('gesture-ext/tts-speak', { text: clean, options: buildOptions() }, { unwrapResult: true })
                .then((result) => {
                    const audioBase64 = result?.audioBase64;
                    if (!audioBase64) {
                        throw new Error(result?.error || 'No audio received');
                    }
                    cacheAudio(key, audioBase64);
                    return audioBase64;
                })
                .finally(() => {
                    synthInFlight -= 1;
                    synthPending.delete(key);
                });
            synthInFlight += 1;
            synthPending.set(key, promise);
            return promise;
        }

        // Tổng hợp trước audio cho câu sắp phát. Lỗi thì im lặng — đường live sẽ
        // thử lại khi câu tới lượt. Vượt trần song song thì bỏ qua.
        function prefetch(text) {
            const clean = normalizeText(text);
            if (!clean || !settings().ttsEnabled) return;
            const key = cacheKey(clean);
            if (audioCache.has(key) || synthPending.has(key)) return;
            if (synthInFlight >= MAX_SYNTH_CONCURRENT) return;
            synthesize(clean).catch(() => {});
        }

        function processQueue() {
            if (busy || queue.length === 0) return;

            const video = getCurrentVideo();
            const now = video?.currentTime ?? 0;
            const staleLimit = youtubeSubtitles.TTS_STALE_SECONDS ?? 8;

            // Drop stale
            while (queue.length > 0 && queue[0].t !== undefined && now - queue[0].t > staleLimit) {
                queue.shift();
            }

            const item = queue.shift();
            if (!item) return;

            const myGeneration = generation;
            busy = true;
            synthesize(item.text)
                .then((audioBase64) => {
                    // Đã tua/tắt trong lúc tổng hợp → bỏ kết quả cũ, không phát.
                    if (myGeneration !== generation) return undefined;
                    return playWav(base64ToArrayBuffer(audioBase64));
                })
                .catch((error) => {
                    console.warn('[gesture][tts]', String(error?.message || error));
                    // Chỉ nhả busy nếu vẫn còn ở generation hiện tại; onended lo
                    // phần nhả busy khi phát xong bình thường.
                    if (myGeneration === generation) {
                        busy = false;
                        restoreVolume();
                        processQueue();
                    }
                });
        }

        function enqueue(text) {
            const clean = normalizeText(text);
            if (!clean || !settings().ttsEnabled) return;

            const max = youtubeSubtitles.TTS_QUEUE_MAX ?? 2;
            if (queue.length >= max) queue.shift();

            queue.push({ text: clean, t: getCurrentVideo()?.currentTime ?? 0 });
            processQueue();
        }

        function cancel() {
            // Tăng generation trước để vô hiệu hoá mọi promise đang bay của vị trí cũ.
            generation += 1;
            queue = [];
            if (currentPageSource) {
                try { currentPageSource.stop(); } catch {}
                currentPageSource = null;
            }
            restoreVolume();
            busy = false;
        }

        document.addEventListener('visibilitychange', () => { if (document.hidden) cancel(); });

        return {
            enqueue,
            cancel,
            prefetch,
            isSupported: () => true
        };
    };
})();
