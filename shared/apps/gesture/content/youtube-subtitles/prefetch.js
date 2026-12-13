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
        const { state, settings, translator, shouldDefer } = deps;
        const { normalizeCueText } = youtubeSubtitles.captionSource;

        let queue = [];
        const queuedKeys = new Set();
        const failedAt = new Map();
        let activeCount = 0;
        let generation = 0;
        let lastScanAt = 0;

        const lookaheadSeconds = () => youtubeSubtitles.PREFETCH_LOOKAHEAD_SECONDS || 90;
        const maxConcurrent = () => youtubeSubtitles.PREFETCH_MAX_CONCURRENT || 2;

        // Thu thập text cần dịch trước, theo thứ tự phát. Khoá phải là CHÍNH XÁC text mà đường hiển
        // thị sẽ dịch, nếu không bản dịch prefetch trượt cache:
        // - Có transcript (timedtext json3 lấy đúng URL player đã gọi): màn hình hiện NGUYÊN cue
        //   (caption-manager), nên khoá = text cả cue. Đây là nguồn chính trên YouTube desktop,
        //   nơi video.textTracks rỗng.
        // - Chưa có transcript: thử tải (không chặn), trong lúc đó dùng track.cues với
        //   enumerateDisplayChunks để mô phỏng đúng cách chia chunk của đường hiển thị.
        const collectCandidates = (video) => {
            const currentTime = Number(video.currentTime) || 0;
            // Có khung phụ đề: chừa vùng cue đang hiện (ASR hay viết lại text). Chỉ đọc: cần cả cue đang phát.
            const lead = state.display === false ? 0 : youtubeSubtitles.PREFETCH_MIN_LEAD_SECONDS || 4;
            const fromTime = currentTime + lead;
            // Model offline chạy trên máy: dịch luôn cả transcript một lần (phần phía sau vị trí phát trước,
            // rồi tới phần đã qua để tua lại vẫn có sẵn). Provider online giữ cửa sổ hẹp để không dập quota.
            const wholeVideo = !!translator.isOffline?.();
            const toTime = wholeVideo ? Number.MAX_SAFE_INTEGER : currentTime + lookaheadSeconds();
            const timedtext = youtubeSubtitles.timedtextSource;
            const videoId = timedtext?.getVideoId?.(video);

            if (videoId && timedtext?.hasCues?.(videoId)) {
                const seenKeys = new Set();
                return timedtext
                    .getCuesForWindow(wholeVideo ? 0 : fromTime, toTime, { videoId, video })
                    .map((cue) => ({ key: normalizeCueText(cue.text), startTime: Number(cue.startTime) || 0 }))
                    .filter((candidate) => candidate.key && !seenKeys.has(candidate.key) && seenKeys.add(candidate.key))
                    .sort((a, b) => {
                        // Phía trước vị trí phát trước (tăng dần), phần đã qua sau.
                        const aAhead = a.startTime >= fromTime;
                        const bAhead = b.startTime >= fromTime;
                        return aAhead === bAhead ? a.startTime - b.startTime : aAhead ? -1 : 1;
                    });
            }
            if (videoId && timedtext?.ensureCuesForVideo) {
                Promise.resolve(timedtext.ensureCuesForVideo(video, { videoId }))
                    .then((cues) => {
                        if (Array.isArray(cues) && cues.length) {
                            pump({ force: true });
                        }
                    })
                    .catch((error) => {
                        console.warn('[gesture-prefetch] ensureCuesForVideo failed:', error);
                    });
            }

            const track = youtubeSubtitles.captionSource.getActiveCaptionTrack(video);
            const cues = Array.from(track?.cues || []);
            if (!cues.length) {
                return [];
            }
            // Chỉ lấy cue sắp phát (đủ xa để text ổn định) và SẮP theo thứ tự phát trước khi mô phỏng
            // chunking — enumerateDisplayChunks phụ thuộc thứ tự.
            const upcoming = cues
                .filter((cue) => {
                    const startTime = Number(cue?.startTime);
                    return Number.isFinite(startTime) && startTime >= fromTime && startTime <= toTime;
                })
                .sort((a, b) => Number(a.startTime) - Number(b.startTime));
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
                    continue;
                }
                activeCount += 1;
                const myGeneration = generation;
                // Request treo không được giữ slot mãi: quá hạn thì nhả slot (request nền vẫn chạy).
                const translateWithTimeout = () => {
                    let timer = 0;
                    const timeoutMs = youtubeSubtitles.PREFETCH_TRANSLATE_TIMEOUT_MS || 15000;
                    const timeout = new Promise((resolve) => {
                        timer =
                            typeof globalThis.setTimeout === 'function'
                                ? globalThis.setTimeout(() => resolve({ text: '', error: 'prefetch translate timeout' }), timeoutMs)
                                : 0;
                    });
                    return Promise.race([
                        Promise.resolve().then(() => translator.translateCaption(item.key, settings())),
                        timeout
                    ]).finally(() => {
                        if (timer && typeof globalThis.clearTimeout === 'function') globalThis.clearTimeout(timer);
                    });
                };
                translateWithTimeout()
                    .then((result) => {
                        if (myGeneration !== generation) return;
                        if ((!result?.text || result?.error) && !translator.hasCached(item.key)) {
                            failedAt.set(item.key, Date.now());
                        }
                    })
                    .catch((error) => {
                        if (myGeneration !== generation) return;
                        console.warn('[gesture-prefetch] translateCaption failed:', error);
                        failedAt.set(item.key, Date.now());
                    })
                    .finally(() => {
                        // Completion của generation cũ (sau reset) không đụng bộ đếm/mới enqueue.
                        if (myGeneration !== generation) return;
                        queuedKeys.delete(item.key);
                        activeCount = Math.max(0, activeCount - 1);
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
            generation += 1;
            activeCount = 0;
            queue = [];
            queuedKeys.clear();
            failedAt.clear();
            lastScanAt = 0;
        };

        return { pump, reset };
    };
})();
