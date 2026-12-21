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
        let lastVideoTime = null;
        // Cache candidate timedtext đã map (key+startTime) theo cues array của video:
        // scan chỉ phân vùng ahead/past theo playhead, không map/filter/sort lại mỗi lần.
        let timedtextCandidateCache = null;

        // ?? + finite validation: explicit 0 là hợp lệ (tắt lead/lookahead/concurrency), || sẽ nuốt mất.
        const finiteSetting = (value, fallback) => {
            if (value == null) return fallback;
            const number = Number(value);
            return Number.isFinite(number) && number >= 0 ? number : fallback;
        };
        const lookaheadSeconds = () => finiteSetting(youtubeSubtitles.PREFETCH_LOOKAHEAD_SECONDS, 90);
        const maxConcurrent = () => Math.floor(finiteSetting(youtubeSubtitles.PREFETCH_MAX_CONCURRENT, 2));
        const maxQueue = () => Math.floor(finiteSetting(youtubeSubtitles.PREFETCH_MAX_QUEUE, 200));
        const maxFailedKeys = () => Math.floor(finiteSetting(youtubeSubtitles.PREFETCH_MAX_FAILED_KEYS, 500));
        const failCooldownMs = () => finiteSetting(youtubeSubtitles.PREFETCH_FAIL_COOLDOWN_MS, 8000);

        const pruneFailedAt = (nowMs) => {
            const cooldown = failCooldownMs();
            for (const [key, failedTime] of failedAt) {
                if (nowMs - failedTime >= cooldown) failedAt.delete(key);
            }
            while (failedAt.size > maxFailedKeys()) failedAt.delete(failedAt.keys().next().value);
        };
        const rememberFailure = (key) => {
            pruneFailedAt(Date.now());
            failedAt.delete(key);
            failedAt.set(key, Date.now());
            while (failedAt.size > maxFailedKeys()) failedAt.delete(failedAt.keys().next().value);
        };

        // Bỏ pending queue (key đang chạy vẫn nằm trong queuedKeys tới khi settle):
        // dùng khi phát hiện state.enabled đã tắt qua getter hiện có (state là object dùng chung).
        const dropPendingQueue = () => {
            for (const item of queue) queuedKeys.delete(item.key);
            queue = [];
        };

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
            const lead = state.display === false ? 0 : finiteSetting(youtubeSubtitles.PREFETCH_MIN_LEAD_SECONDS, 4);
            const fromTime = currentTime + lead;
            // Model offline chạy trên máy: dịch luôn cả transcript một lần (phần phía sau vị trí phát trước,
            // rồi tới phần đã qua để tua lại vẫn có sẵn). Provider online giữ cửa sổ hẹp để không dập quota.
            const wholeVideo = !!translator.isOffline?.();
            const toTime = wholeVideo ? Number.MAX_SAFE_INTEGER : currentTime + lookaheadSeconds();
            const timedtext = youtubeSubtitles.timedtextSource;
            const videoId = timedtext?.getVideoId?.(video);

            if (videoId && timedtext?.hasCues?.(videoId)) {
                const allCues =
                    typeof timedtext.getCachedCues === 'function'
                        ? timedtext.getCachedCues(videoId)
                        : timedtext.getCuesForWindow(0, Number.MAX_SAFE_INTEGER, { videoId, video });
                const lastCue = allCues[allCues.length - 1];
                const signature = `${allCues.length}|${allCues[0]?.startTime}|${allCues[0]?.text}|${lastCue?.startTime}|${lastCue?.text}`;
                if (
                    !timedtextCandidateCache ||
                    timedtextCandidateCache.videoId !== videoId ||
                    timedtextCandidateCache.cuesRef !== allCues ||
                    timedtextCandidateCache.signature !== signature
                ) {
                    const seenKeys = new Set();
                    const mapped = [];
                    for (const cue of allCues) {
                        const key = normalizeCueText(cue.text);
                        if (!key || seenKeys.has(key)) continue;
                        seenKeys.add(key);
                        mapped.push({ key, startTime: Number(cue.startTime) || 0 });
                    }
                    mapped.sort((a, b) => a.startTime - b.startTime);
                    timedtextCandidateCache = { videoId, cuesRef: allCues, signature, mapped };
                }
                // mapped đã sắp theo startTime: phía trước vị trí phát trước (tăng dần), phần đã qua sau — không sort lại.
                const ahead = [];
                const past = [];
                for (const candidate of timedtextCandidateCache.mapped) {
                    if (candidate.startTime >= fromTime && candidate.startTime <= toTime) ahead.push(candidate);
                    else if (wholeVideo && candidate.startTime < fromTime) past.push(candidate);
                }
                return ahead.concat(past);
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
                // Đã tắt qua config (state.enabled là getter dùng chung): bỏ pending, không khởi request mới.
                // Seam reset-on-config-off nằm ở caller đổi state.enabled (controller.js:139,164; ngoài phạm vi sửa).
                if (!state.enabled) {
                    dropPendingQueue();
                    break;
                }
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
                // Timeout chỉ kết thúc phía "chờ kết quả": abort signal được truyền qua settings
                // (và arg thứ 3) cho translator nếu seam nhận; translator thật hiện chưa nhận
                // (translator.js:75 chỉ có (text, settings)) nên slot chỉ nhả khi promise gốc
                // settle — request treo không tích lũy vượt PREFETCH_MAX_CONCURRENT.
                const controller = typeof AbortController === 'function' ? new AbortController() : null;
                let timer = 0;
                const timeoutMs = finiteSetting(youtubeSubtitles.PREFETCH_TRANSLATE_TIMEOUT_MS, 15000);
                const timeout = new Promise((resolve) => {
                    timer =
                        typeof globalThis.setTimeout === 'function'
                            ? globalThis.setTimeout(() => {
                                  controller?.abort();
                                  resolve({ text: '', error: 'prefetch translate timeout' });
                              }, timeoutMs)
                            : 0;
                });
                const signalOption = controller ? { signal: controller.signal } : undefined;
                const underlying = Promise.resolve().then(() =>
                    translator.translateCaption(item.key, { ...settings(), ...signalOption }, signalOption)
                );
                const clearTimer = () => {
                    if (timer && typeof globalThis.clearTimeout === 'function') globalThis.clearTimeout(timer);
                };
                let released = false;
                const releaseSlot = () => {
                    clearTimer();
                    if (released) return;
                    released = true;
                    // Request cũ không abort được vẫn chiếm slot thật cho tới khi promise gốc settle.
                    activeCount = Math.max(0, activeCount - 1);
                    if (myGeneration === generation) {
                        queuedKeys.delete(item.key);
                    }
                    drainQueue();
                };
                // Slot nhả theo underlying settle (kể cả khi timeout đã thắng race), không theo race.
                underlying.then(releaseSlot, releaseSlot);
                Promise.race([underlying, timeout])
                    .then((result) => {
                        clearTimer();
                        if (myGeneration !== generation) return;
                        if (result?.text && !result?.error) {
                            failedAt.delete(item.key);
                        } else if (!translator.hasCached(item.key)) {
                            rememberFailure(item.key);
                        }
                    })
                    .catch((error) => {
                        clearTimer();
                        if (myGeneration !== generation) return;
                        console.warn('[gesture-prefetch] translateCaption failed:', error);
                        rememberFailure(item.key);
                    });
            }
        };

        // Được gọi từ mọi sự kiện video (timeupdate/cuechange/seeked...);
        // quét throttle theo interval, force=true bỏ qua throttle (sau tua,
        // khi track vừa load...). Key đã queued/đã cache/đang cooldown sẽ bị bỏ qua.
        const pump = ({ force } = {}) => {
            const video = state.video;
            if (!video) {
                return;
            }
            if (!state.enabled) {
                dropPendingQueue();
                return;
            }
            const nowMs = Date.now();
            if (!force && nowMs - lastScanAt < finiteSetting(youtubeSubtitles.PREFETCH_SCAN_INTERVAL_MS, 800)) {
                return;
            }
            lastScanAt = nowMs;
            const currentTime = Number(video.currentTime) || 0;
            const seekTolerance = finiteSetting(youtubeSubtitles.SEEK_DRIFT_TOLERANCE_SECONDS, 1);
            const seekJumpSeconds = Math.max(seekTolerance, 5);
            if (
                lastVideoTime !== null &&
                (currentTime < lastVideoTime - seekTolerance || currentTime - lastVideoTime > seekJumpSeconds)
            ) {
                dropPendingQueue();
            }
            lastVideoTime = currentTime;
            pruneFailedAt(nowMs);
            const cooldown = failCooldownMs();
            const queueCap = maxQueue();
            for (const candidate of collectCandidates(video)) {
                if (queue.length >= queueCap) break;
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
            // Không đặt activeCount = 0: request của generation cũ không abort được vẫn
            // chiếm slot cho tới khi promise gốc settle.
            queue = [];
            queuedKeys.clear();
            failedAt.clear();
            timedtextCandidateCache = null;
            lastScanAt = 0;
            lastVideoTime = null;
        };

        return { pump, reset };
    };
})();
