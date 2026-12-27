(() => {
    const ext = globalThis.GestureExtension;
    const youtubeSubtitles = (ext.youtubeSubtitles = ext.youtubeSubtitles || {});

    const viewport = ext?.shared?.viewportCore;
    const clamp = (value, min, max) => viewport?.clamp?.(value, min, max) ?? Math.max(min, Math.min(max, value));

    // Cue cuối có startTime <= time (cues đã sắp theo startTime), -1 nếu chưa tới cue đầu.
    const findCueIndex = (cues, time) => {
        let low = 0;
        let high = cues.length - 1;
        let found = -1;
        while (low <= high) {
            const mid = (low + high) >> 1;
            if (cues[mid].startTime <= time) {
                found = mid;
                low = mid + 1;
            } else {
                high = mid - 1;
            }
        }
        return found;
    };

    // Đọc bản dịch đã có trong cache (prefetch dịch cả transcript) đúng theo dòng thời gian của video:
    // vào cue thì đọc, tua thì ngắt và chỉ đọc cue kế tiếp, tạm dừng thì dừng đọc, câu quá dài thì nói
    // nhanh lên cho vừa khung thời gian và cắt khi cue kế bắt đầu (không đọc chồng).
    youtubeSubtitles.createTtsScheduler = ({ state, settings, translator, speaker, getCues, normalizeCueText, onStatus = () => {} }) => {
        const tickMs = () => youtubeSubtitles.TTS_TICK_MS || 120;
        const graceSeconds = () => youtubeSubtitles.TTS_START_GRACE_SECONDS || 0.7;
        const maxRate = () => youtubeSubtitles.TTS_MAX_RATE || 2.5;

        let video = null;
        let timer = 0;
        let lastIndex = -1;
        let lastTrackSignature = '';
        let lastCuesRef = null;
        let boundTextTracks = null;
        let speakingToken = 0;
        let duck = null; // { original, applied }

        const restoreVolume = () => {
            if (duck && video && video.volume === duck.applied) {
                video.volume = duck.original;
            }
            duck = null;
        };

        const duckVolume = () => {
            if (!video || duck) return;
            const level = clamp(Number(settings()?.ttsDuckPercent ?? 30), 0, 100) / 100;
            const original = video.volume;
            video.volume = original * level;
            duck = { original, applied: video.volume };
        };

        const frameEnd = (cues, index) => {
            const cue = cues[index];
            const next = cues[index + 1];
            const ownEnd = cue.endTime > cue.startTime ? cue.endTime : Infinity;
            return Math.min(ownEnd, next ? next.startTime : Infinity);
        };

        // Câu cần đọc của một cue và tốc độ nói: tính theo ĐẦU cue (không theo giờ hiện tại) nên mỗi cue có một tốc độ cố định.
        const planCue = (cues, index) => {
            const cue = cues[index];
            const key = normalizeCueText(cue.text);
            const translated = translator.getCached(key);
            if (!translated || translated === key) return null;
            const playbackRate = Number(video?.playbackRate) || 1;
            const availableSeconds = Math.max(0.8, (frameEnd(cues, index) - cue.startTime) / playbackRate);
            // Tốc độ nền theo cài đặt; câu dài hơn khung thời gian thì nhanh thêm cho vừa, tới trần.
            const baseRate = clamp(Number(settings()?.ttsRate) || 1.5, 0.5, maxRate());
            const rate = clamp(speaker.estimateSeconds(translated) / availableSeconds, baseRate, maxRate());
            return {
                text: translated,
                options: {
                    lang: settings()?.targetLang || '',
                    voiceName: settings()?.ttsVoice || '',
                    rate
                }
            };
        };

        const speakCue = (cues, index) => {
            const item = planCue(cues, index);
            if (!item) return false;
            const mine = (speakingToken += 1);
            duckVolume();
            onStatus({ speaking: true, error: '' });
            speaker.speak(item.text, item.options).then((result) => {
                if (mine !== speakingToken) return;
                restoreVolume();
                onStatus({ speaking: false, error: result?.error || '' });
            });
            return true;
        };

        // Chỉ ĐỌC thông tin track đang showing (không bao giờ đổi mode): chữ ký để phát hiện
        // đổi ngôn ngữ/track giữa chừng và ngắt lời đọc ngôn ngữ cũ.
        const showingTrackSignature = () => {
            try {
                const tracks = video?.textTracks;
                for (let index = 0; index < (tracks?.length || 0); index += 1) {
                    const track = tracks[index];
                    if (track?.mode === 'showing') return [track.language || '', track.label || '', track.kind || ''].join('|');
                }
            } catch {
                // textTracks giả/khác API: bỏ qua, tick vẫn chạy theo cues.
            }
            return '';
        };
        const onTrackChange = () => {
            if (!video) return;
            stopSpeaking();
            lastIndex = -1;
            lastTrackSignature = showingTrackSignature();
            lastCuesRef = null;
        };

        const tick = () => {
            if (!video || !state.enabled || video.paused) return;
            const cues = getCues(video);
            // Đổi track/ngôn ngữ: lời đang đọc của track cũ phải dừng ngay, không đọc hết câu cũ.
            // Transcript bị thay toàn bộ (cue đầu khác hẳn) cũng tính là đổi nguồn.
            const signature = showingTrackSignature();
            const first = cues?.[0];
            const previousFirst = lastCuesRef?.[0];
            const cuesReplaced =
                !!previousFirst &&
                !!first &&
                cues !== lastCuesRef &&
                (first.startTime !== previousFirst.startTime || first.text !== previousFirst.text);
            if ((lastTrackSignature && signature !== lastTrackSignature) || cuesReplaced) {
                stopSpeaking();
                lastIndex = -1;
            }
            lastTrackSignature = signature;
            lastCuesRef = cues;
            if (!cues.length) return;
            const time = Number(video.currentTime) || 0;
            const index = findCueIndex(cues, time);
            if (index < 0 || index === lastIndex) return;
            const late = time - cues[index].startTime > graceSeconds();
            // Vào giữa cue (sau tua, hoặc bản dịch về trễ quá hạn): bỏ cue đó, đợi cue kế.
            if (late) {
                lastIndex = index;
                return;
            }
            // Bản dịch chưa về nhưng còn trong thời gian chờ: thử lại ở nhịp sau, chưa đánh dấu đã xử lý.
            if (speakCue(cues, index)) lastIndex = index;
        };

        const stopSpeaking = () => {
            speakingToken += 1;
            speaker.cancel();
            restoreVolume();
            onStatus({ speaking: false });
        };

        const pausePolling = () => {
            globalThis.clearInterval(timer);
            timer = 0;
            stopSpeaking();
        };

        const ensurePolling = () => {
            if (!video || timer) return;
            timer = globalThis.setInterval(tick, tickMs());
        };

        const onSeeking = () => {
            stopSpeaking();
            lastIndex = -1;
        };
        const onPause = () => {
            globalThis.clearInterval(timer);
            timer = 0;
            speaker.pause();
        };
        const onPlay = () => {
            if (video && !timer && state.enabled) {
                lastIndex = -1;
                ensurePolling();
            }
            speaker.resume();
        };
        const onEnded = () => {
            // Video kết thúc: dừng speech và interval, nhưng giữ listener để tua/phát lại tự tiếp tục.
            pausePolling();
            lastIndex = -1;
        };

        const EVENTS = [
            ['seeking', onSeeking],
            ['pause', onPause],
            ['play', onPlay],
            ['ended', onEnded]
        ];

        const detachTextTracks = () => {
            try {
                boundTextTracks?.removeEventListener?.('change', onTrackChange);
            } catch {
                // Bỏ qua lỗi từ textTracks giả.
            }
            boundTextTracks = null;
        };

        const stop = () => {
            if (video) EVENTS.forEach(([name, handler]) => video.removeEventListener(name, handler));
            detachTextTracks();
            globalThis.clearInterval(timer);
            timer = 0;
            stopSpeaking();
            // Gỡ listener voiceschanged của speaker để không tích luỹ mỗi lần bật/tắt.
            speaker.destroy?.();
            video = null;
            lastIndex = -1;
            lastTrackSignature = '';
            lastCuesRef = null;
        };

        const start = (nextVideo) => {
            if (!speaker.isAvailable()) return false;
            // Element khác (hoặc đã stop nên current rỗng): cue cũ không áp cho video mới.
            if (nextVideo !== video) lastIndex = -1;
            if (video === nextVideo && timer) return true;
            stop();
            video = nextVideo;
            lastIndex = -1;
            lastTrackSignature = showingTrackSignature();
            lastCuesRef = null;
            EVENTS.forEach(([name, handler]) => video.addEventListener(name, handler));
            try {
                if (video.textTracks && typeof video.textTracks.addEventListener === 'function') {
                    video.textTracks.addEventListener('change', onTrackChange);
                    boundTextTracks = video.textTracks;
                }
            } catch {
                boundTextTracks = null;
            }
            timer = globalThis.setInterval(tick, tickMs());
            return true;
        };

        return { start, stop, tick, isRunning: () => !!timer };
    };
})();
