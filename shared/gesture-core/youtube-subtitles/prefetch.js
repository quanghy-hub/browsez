(() => {
    const ext = globalThis.GestureExtension;
    const youtubeSubtitles = (ext.youtubeSubtitles = ext.youtubeSubtitles || {});

    // Dịch trước (prefetch) text của các cue sắp phát để khử độ trễ mạng khỏi
    // đường hiển thị: khi cue tới lượt, bản dịch thường đã có trong cache nên
    // phụ đề hiện gần như tức thì.
    // - Phụ đề tải lên thủ công: toàn bộ cues có sẵn trong TextTrack → dịch
    //   trước được cả đoạn phía trước.
    // - Auto caption (ASR): cues do player tải theo segment (thường đi trước
    //   vị trí phát vài chục giây) → lấy trước được phần đã tải; phần chưa về
    //   vẫn rơi vào đường dịch live như cũ.
    youtubeSubtitles.createPrefetcher = (deps) => {
        const { state, settings, translator, speaker, shouldDefer } = deps;
        const { normalizeCueText } = youtubeSubtitles.captionSource;

        let queue = [];
        const queuedKeys = new Set();
        const failedAt = new Map();
        let activeCount = 0;
        let lastScanAt = 0;

        const lookaheadSeconds = () => youtubeSubtitles.PREFETCH_LOOKAHEAD_SECONDS || 90;
        const maxConcurrent = () => youtubeSubtitles.PREFETCH_MAX_CONCURRENT || 2;

        // Hâm nóng audio TTS cho một câu đã dịch, song song với prefetch bản dịch.
        // Speaker tự bỏ qua khi TTS tắt / thiếu offscreen API.
        const warmSpeakerFor = (translatedText) => {
            if (!state.enabled || !speaker?.prefetch) return;
            try {
                speaker.prefetch(translatedText);
            } catch {}
        };

        // Thu thập text cần dịch trước từ track đang bật, sắp xếp theo thứ tự
        // phát. Key phải là CHÍNH XÁC chunk mà getDisplayCaptionText sẽ trả về tại
        // thời điểm render — dùng enumerateDisplayChunks để mô phỏng lại chuỗi
        // chunk theo đúng state chunking. Trước đây cắt thô theo cửa sổ
        // MAX_VISIBLE_CAPTION_WORDS (18 từ) nên key không bao giờ khớp chunk 5-6 từ
        // thực tế → mọi prefetch (dịch lẫn TTS) trượt cache, phụ đề vẫn trễ.
        const collectCandidates = (video) => {
            const track = youtubeSubtitles.captionSource.getActiveCaptionTrack(video);
            const currentTime = Number(video.currentTime) || 0;
            const fromTime = currentTime + (youtubeSubtitles.PREFETCH_MIN_LEAD_SECONDS || 4);
            const toTime = currentTime + lookaheadSeconds();

            let upcoming = [];
            const timedtext = youtubeSubtitles.timedtextSource;
            const videoId = timedtext?.getVideoId?.(video);
            if (timedtext?.getCuesForWindow) {
                upcoming = timedtext.getCuesForWindow(fromTime, toTime, { videoId, video });
            }
            if (timedtext?.ensureCuesForVideo && !upcoming.length) {
                Promise.resolve(timedtext.ensureCuesForVideo(video, { videoId, track }))
                    .then((cues) => {
                        if (Array.isArray(cues) && cues.length) {
                            pump({ force: true });
                        }
                    })
                    .catch(() => {});
            }

            // Timedtext json3 có full transcript nên ưu tiên nguồn này để prefetch
            // xa hơn streaming TextTrack ASR. Nếu chưa có timedtext/không tải được,
            // fallback mượt về track.cues như cũ.
            if (!upcoming.length) {
                const cues = Array.from(track?.cues || []);
                if (!cues.length) {
                    return [];
                }
                // Chỉ lấy các cue sắp phát (đủ xa để text ổn định) và SẮP theo thứ
                // tự phát trước khi mô phỏng chunking — enumerateDisplayChunks phụ
                // thuộc thứ tự nên không thể dùng thứ tự tuỳ tiện trong mảng cues.
                upcoming = cues
                    .filter((cue) => {
                        const startTime = Number(cue?.startTime);
                        return Number.isFinite(startTime) && startTime >= fromTime && startTime <= toTime;
                    })
                    .sort((a, b) => Number(a.startTime) - Number(b.startTime));
            } else {
                upcoming = upcoming.sort((a, b) => Number(a.startTime) - Number(b.startTime));
            }
            const texts = upcoming.map((cue) => normalizeCueText(cue.text));
            const displayChunks = youtubeSubtitles.captionSource.enumerateDisplayChunks(texts);
            const candidates = [];
            const seenKeys = new Set();
            displayChunks.forEach((key, index) => {
                if (!key || seenKeys.has(key)) {
                    return;
                }
                seenKeys.add(key);
                candidates.push({ key, startTime: Number(upcoming[index]?.startTime) || fromTime });
            });
            candidates.sort((a, b) => a.startTime - b.startTime);
            return candidates;
        };

        const drainQueue = () => {
            while (activeCount < maxConcurrent() && queue.length) {
                // Bản dịch live (đường hiển thị) đang chờ thì KHÔNG khởi request
                // prefetch mới — nhường trọn băng thông cho phụ đề hiển thị.
                if (shouldDefer && shouldDefer()) {
                    break;
                }
                const item = queue.shift();
                if (translator.hasCached(item.key)) {
                    queuedKeys.delete(item.key);
                    // Bản dịch đã có trong cache → lấy ra rồi tổng hợp trước audio
                    // TTS cho ĐÚNG bản dịch (không phải text gốc).
                    Promise.resolve(translator.translateCaption(item.key, settings()))
                        .then((result) => warmSpeakerFor(result?.text))
                        .catch(() => {});
                    continue;
                }
                activeCount += 1;
                Promise.resolve()
                    .then(() => translator.translateCaption(item.key, settings()))
                    .then((result) => {
                        if (result?.text && !result?.error) {
                            warmSpeakerFor(result.text);
                        } else if (!translator.hasCached(item.key)) {
                            failedAt.set(item.key, Date.now());
                        }
                    })
                    .catch(() => failedAt.set(item.key, Date.now()))
                    .finally(() => {
                        queuedKeys.delete(item.key);
                        activeCount -= 1;
                        drainQueue();
                    });
            }
        };

        // Được gọi từ mọi sự kiện video (timeupdate/cuechange/seeked...);
        // quét throttle theo interval, force=true bỏ qua throttle (sau tua,
        // khi track vừa load...). Key đã queued/đã cache/đang cooldown sẽ bị bỏ qua.
        const pump = ({ force } = {}) => {
            const video = state.video;
            if (!video || !state.enabled) {
                return;
            }
            const nowMs = Date.now();
            if (!force && nowMs - lastScanAt < (youtubeSubtitles.PREFETCH_SCAN_INTERVAL_MS || 800)) {
                return;
            }
            lastScanAt = nowMs;
            const cooldown = youtubeSubtitles.PREFETCH_FAIL_COOLDOWN_MS || 8000;
            for (const candidate of collectCandidates(video)) {
                if (queuedKeys.has(candidate.key) || translator.hasCached(candidate.key)) {
                    continue;
                }
                const lastFail = failedAt.get(candidate.key);
                if (Number.isFinite(lastFail) && nowMs - lastFail < cooldown) {
                    continue;
                }
                queuedKeys.add(candidate.key);
                queue.push(candidate);
            }
            drainQueue();
        };

        const reset = () => {
            queue = [];
            queuedKeys.clear();
            failedAt.clear();
            lastScanAt = 0;
        };

        return { pump, reset };
    };
})();
