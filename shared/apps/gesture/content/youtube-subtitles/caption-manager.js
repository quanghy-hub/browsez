(() => {
    const ext = globalThis.GestureExtension;
    const youtubeSubtitles = (ext.youtubeSubtitles = ext.youtubeSubtitles || {});

    // Truy vấn sâu (đi qua shadow root) rất tốn trên DOM YouTube; player nằm trong light DOM nên chỉ
    // dùng truy vấn sâu làm dự phòng, tối đa một lần mỗi DEEP_LOOKUP_INTERVAL_MS.
    const DEEP_LOOKUP_INTERVAL_MS = 2000;

    youtubeSubtitles.createCaptionManager = (deps) => {
        const { state, settings, persistSettings, onVideoReplaced } = deps;
        const captionSource = () => youtubeSubtitles.captionSource;
        const timedtextSource = () => youtubeSubtitles.timedtextSource;
        const dom = () => youtubeSubtitles.dom;

        let lastDeepVideoLookupAt = 0;
        let lastDeepButtonLookupAt = 0;
        let activeSourceKey = null;

        const getCurrentVideo = () => {
            const video = document.querySelector('#movie_player video, .html5-video-player video') || document.querySelector('video');
            if (video) return video;
            const now = Date.now();
            if (now - lastDeepVideoLookupAt < DEEP_LOOKUP_INTERVAL_MS) return null;
            lastDeepVideoLookupAt = now;
            return ext.shared.domUtils.queryDeep('video');
        };

        const getNativeCaptionButton = () => {
            const button = document.querySelector('.ytp-subtitles-button');
            if (button) return button;
            const now = Date.now();
            if (now - lastDeepButtonLookupAt < DEEP_LOOKUP_INTERVAL_MS) return null;
            lastDeepButtonLookupAt = now;
            return ext.shared.domUtils.queryDeep('.ytp-subtitles-button');
        };

        const sourceKeyOfTrack = (track) =>
            track ? ['track', track.src || '', track.language || track.lang || '', track.label || '', track.kind || ''].join('|') : 'dom';

        // Đổi ngôn ngữ/track (hoặc transcript) giữa chừng: phần đã tiêu thụ và carry của ngôn ngữ cũ
        // không được áp lên ngôn ngữ mới (sẽ bỏ mất từ đầu câu mới và chèn từ cũ vào trước).
        const syncSourceIdentity = (key) => {
            if (!key || key === activeSourceKey) return;
            const hadPrevious = activeSourceKey !== null;
            if (hadPrevious) resetCaptionState();
            activeSourceKey = key;
        };

        const resetCaptionState = () => {
            // Vô hiệu hoá mọi bản dịch/chunk đang bay của nguồn cũ.
            state.chunkToken = (Number(state.chunkToken) || 0) + 1;
            state.renderGeneration = (Number(state.renderGeneration) || 0) + 1;
            activeSourceKey = null;
            state.lastSource = '';
            state.lastRenderedSource = '';
            if (typeof captionSource().resetChunkState === 'function') captionSource().resetChunkState(state);
            else state.consumedWordCount = 0;
            state.lastSyncMediaTime = null;
            state.lastSyncWallTime = null;
            state.lastCaptionActivityAt = null;
        };

        const clearSubtitles = () => {
            dom().removeSubtitleContainer();
            dom().setPlayerTranslating(false);
            resetCaptionState();
        };

        // Transcript đầy đủ (timedtext json3 lấy đúng URL player đã gọi) là nguồn chuẩn: cue nguyên vẹn,
        // khớp khoá prefetch. Chỉ khi chưa có transcript mới đọc phụ đề đang hiển thị trên player.
        const getTranscriptSource = (video) => {
            const source = timedtextSource();
            const videoId = source?.getVideoId?.(video);
            if (!videoId || typeof source?.hasCues !== 'function' || !source.hasCues(videoId)) return null;
            const cue = source.getCueAt(videoId, Number(video.currentTime) || 0);
            const lang = source.getTrackLanguage?.(videoId) || '';
            return { text: cue ? captionSource().normalizeCueText(cue.text) : '', key: `transcript:${videoId}|${lang}` };
        };

        const getLiveSource = (video, knownTrack, loadDomText) => {
            const captionTrack = knownTrack !== undefined ? knownTrack : captionSource().getActiveCaptionTrack(video);
            if (captionTrack) {
                // CỐ TÌNH KHÔNG đổi track.mode: YouTube chỉ bơm ASR đều khi track đang 'showing'. Phụ đề
                // native được ẩn bằng CSS (.yt-translating).
                return {
                    text: captionSource().extractCaptionText(video, captionTrack),
                    track: captionTrack,
                    key: sourceKeyOfTrack(captionTrack)
                };
            }
            // Không có track showing (kể cả khi vẫn còn track disabled khác): đọc caption trong DOM
            // (đường mobile). loadDomText tái dùng chuỗi đã trích một lần ở đầu lượt render.
            const text = loadDomText ? loadDomText() : captionSource().extractCaptionText(video, null);
            return { text, track: null, key: 'dom' };
        };

        // Theo dõi vị trí phát ở mọi lần render và phát hiện tua bằng độ lệch giữa thời gian video và
        // đồng hồ thực (so khoảng cách giữa hai lần caption đổi text cho false-positive liên tục với ASR).
        const detectSeekDrift = (video) => {
            const currentTime = Number(video.currentTime) || 0;
            const nowMs = Date.now();
            if (video.paused) {
                state.lastSyncMediaTime = currentTime;
                state.lastSyncWallTime = null;
                return;
            }
            if (
                Number.isFinite(state.lastSyncMediaTime) &&
                Number.isFinite(state.lastSyncWallTime) &&
                state.consumedWordCount > 0
            ) {
                const wallDeltaSeconds = (nowMs - state.lastSyncWallTime) / 1000;
                const expectedMediaTime = state.lastSyncMediaTime + wallDeltaSeconds * (Number(video.playbackRate) || 1);
                if (Math.abs(currentTime - expectedMediaTime) > (youtubeSubtitles.SEEK_DRIFT_TOLERANCE_SECONDS || 1)) {
                    if (typeof captionSource().resetChunkState === 'function') captionSource().resetChunkState(state);
                    else state.consumedWordCount = 0;
                }
            }
            state.lastSyncMediaTime = currentTime;
            state.lastSyncWallTime = nowMs;
        };

        const setTranslation = (translatedNode, text, isError = false) => {
            translatedNode.textContent = text;
            translatedNode.classList.toggle('sub-error', isError);
            translatedNode.classList.remove('sub-stale');
            translatedNode.style.display = text ? '' : 'none';
        };

        // Bản dịch chạy song song với hiển thị: câu gốc tiếp theo không bao giờ phải chờ bản dịch của
        // câu trước. Mỗi chunk có token riêng; bản dịch về muộn của chunk cũ không được ghi đè.
        const translateChunk = async (chunk, token, renderGeneration, translatedNode) => {
            state.liveTranslatePending = (Number(state.liveTranslatePending) || 0) + 1;
            let translation;
            let timerId;
            try {
                // Translator reject/throw phải thành kết quả lỗi để hiện thông điệp lỗi, không nuốt mất.
                let translationPromise;
                try {
                    translationPromise = youtubeSubtitles.translator.translateCaption(chunk, settings());
                } catch (error) {
                    translationPromise = Promise.reject(error);
                }
                const guardedTranslation = Promise.resolve(translationPromise).catch((error) => ({
                    text: '',
                    error: String(error?.message || error || 'Lỗi dịch tạm thời, thử lại sau.')
                }));
                // Trần chờ an toàn: request bị treo (provider chậm/bị rate-limit) phải thoát sau timeout.
                // Giới hạn seam: translateCaption(text, settings) chưa nhận AbortSignal nên request quá
                // hạn không huỷ được phía provider; timer chỉ giúp ngừng chờ (và được clear ở finally).
                translation = await Promise.race([
                    guardedTranslation,
                    new Promise((resolve) => {
                        timerId = window.setTimeout(
                            () => resolve({ text: '', error: 'Dịch quá chậm, thử lại…' }),
                            youtubeSubtitles.LIVE_TRANSLATE_TIMEOUT_MS || 15000
                        );
                    })
                ]);
            } catch (error) {
                translation = { text: '', error: String(error?.message || error || 'Lỗi dịch tạm thời, thử lại sau.') };
            } finally {
                if (timerId !== undefined) window.clearTimeout?.(timerId);
                // Bỏ cờ TRƯỚC khi ghi DOM để prefetch được phép chạy lại ngay.
                state.liveTranslatePending = Math.max(0, (Number(state.liveTranslatePending) || 1) - 1);
            }
            if (
                !state.enabled ||
                token !== state.chunkToken ||
                renderGeneration !== state.renderGeneration ||
                !translatedNode.isConnected
            ) {
                return;
            }
            const translated = translation?.text || '';
            const errorMessage = translation?.error || '';
            if (translated && translated !== chunk) {
                setTranslation(translatedNode, translated);
            } else if (errorMessage) {
                setTranslation(translatedNode, errorMessage, true);
            } else {
                // Bản dịch trùng câu gốc (tên riêng, số…): không lặp lại dòng giống hệt.
                setTranslation(translatedNode, '');
            }
        };

        const showChunk = (chunk) => {
            if (!state.enabled) return;
            const container = dom().ensureSubtitleContainer();
            dom().makeContainerDraggable(container, persistSettings);
            const originalNode = container.querySelector('.sub-original');
            const translatedNode = container.querySelector('.sub-translated');
            // Câu gốc hiện NGAY để bám sát lời nói.
            originalNode.textContent = chunk;
            originalNode.style.display = settings().showOriginal ? '' : 'none';
            dom().applySettingsStyles(settings(), { skipReposition: true });
            dom().setPlayerTranslating(true);
            state.lastRenderedSource = chunk;

            const token = (state.chunkToken = (Number(state.chunkToken) || 0) + 1);
            const cached = youtubeSubtitles.translator.getCached?.(chunk);
            if (cached) {
                setTranslation(translatedNode, cached === chunk ? '' : cached);
                return;
            }
            // Bản dịch cũ vẫn giữ (tránh khoảng trống) nhưng làm mờ cho tới khi bản mới về, để không bị
            // đọc như bản dịch của câu gốc mới.
            if (translatedNode.textContent) translatedNode.classList.add('sub-stale');
            translateChunk(chunk, token, state.renderGeneration, translatedNode).catch(() => {});
        };

        const doRenderCurrentCaption = () => {
            // Chỉ đọc (không hiện khung phụ đề dịch): không vẽ gì, phụ đề gốc của YouTube giữ nguyên.
            if (state.display === false) return;
            if (!state.enabled) {
                clearSubtitles();
                return;
            }
            const video = state.video?.isConnected ? state.video : getCurrentVideo();
            if (!video) {
                clearSubtitles();
                return;
            }
            if (state.video && state.video !== video && typeof onVideoReplaced === 'function') {
                // <video> bị thay giữa trang (quảng cáo/SPA): gắn lại sync/TTS/prefetch cho element mới
                // TRƯỚC khi ghi state.video, nếu không bindVideoSync tưởng đã bind element này.
                try {
                    onVideoReplaced(video);
                } catch (error) {
                    console.warn('[gesture-captions] video rebind failed:', error);
                }
            }
            if (state.video !== video) state.video = video;
            // Một lần trích DOM duy nhất mỗi lượt render: dùng luôn làm tín hiệu native-caption bật
            // (mobile) và tái dùng cho getLiveSource thay vì quét DOM hai lần.
            let domText = '';
            let domTextLoaded = false;
            const loadDomText = () => {
                if (!domTextLoaded) {
                    domTextLoaded = true;
                    domText = captionSource().extractCaptionText(video, null) || '';
                }
                return domText;
            };
            const nativeButton = getNativeCaptionButton();
            const buttonPressed = nativeButton?.getAttribute('aria-pressed') === 'true';
            const activeTrack = captionSource().getActiveCaptionTrack(video);
            const nativeEnabled = buttonPressed || !!activeTrack || !!loadDomText();
            if (!nativeEnabled) {
                // Player tối thiểu/embed không có nút CC (aria-pressed vắng mặt) và không có track
                // showing: DOM trống giữa hai cue không có nghĩa là hết caption. Hiện nốt đuôi câu
                // chưa flush rồi giữ khung trong grace window trước khi xoá.
                if (state.lastSource && typeof captionSource().takePendingCaptionText === 'function') {
                    const tail = captionSource().takePendingCaptionText(state.lastSource, state, Date.now(), { force: true });
                    if (tail && tail !== state.lastRenderedSource) {
                        state.lastCaptionActivityAt = Date.now();
                        showChunk(tail);
                        return;
                    }
                }
                const graceMs = youtubeSubtitles.CAPTION_EMPTY_GRACE_MS || 3000;
                if (
                    !nativeButton &&
                    state.lastSource &&
                    Number.isFinite(state.lastCaptionActivityAt) &&
                    Date.now() - state.lastCaptionActivityAt <= graceMs &&
                    document.querySelector(youtubeSubtitles.SELECTORS.container)
                ) {
                    return;
                }
                clearSubtitles();
                return;
            }

            let source;
            let chunk = '';
            let hasTrack;
            const transcript = getTranscriptSource(video);
            if (transcript) {
                syncSourceIdentity(transcript.key);
                hasTrack = !!activeTrack || !!transcript;
                // Transcript: hiện nguyên cue, không chia chunk (không bao giờ mất chữ).
                source = transcript.text;
                if (source && source !== state.lastSource) {
                    state.lastSource = source;
                    chunk = source;
                }
            } else {
                const live = getLiveSource(video, activeTrack, loadDomText);
                if (!live) {
                    clearSubtitles();
                    return;
                }
                syncSourceIdentity(live.key);
                hasTrack = !!live.track;
                source = live.text;
                if (source) {
                    detectSeekDrift(video);
                    if (source !== state.lastSource) {
                        const previousSource = state.lastSource;
                        state.lastSource = source;
                        chunk = captionSource().getDisplayCaptionText(source, previousSource, state);
                    } else if (typeof captionSource().takePendingCaptionText === 'function') {
                        // Text đứng yên: phần từ còn lại (câu ngắn, đuôi câu, sau 18 từ) được hiện sau CAPTION_FLUSH_MS.
                        chunk = captionSource().takePendingCaptionText(source, state);
                    }
                }
            }

            if (!source && !transcript && state.lastSource && typeof captionSource().takePendingCaptionText === 'function') {
                // Caption vừa biến mất: hiện nốt các từ còn chờ (đuôi câu) trước khi xoá.
                const tail = captionSource().takePendingCaptionText(state.lastSource, state, Date.now(), { force: true });
                if (tail && tail !== state.lastRenderedSource) {
                    state.lastCaptionActivityAt = Date.now();
                    showChunk(tail);
                    return;
                }
            }

            if (!source) {
                // Cue trống thoáng qua (chuyển cue, ASR re-time): giữ phụ đề đang hiện trong grace window
                // thay vì xoá ngay (xoá ngay gây nháy + mất state chunking → dịch lại từ đầu).
                const containerMissing = !document.querySelector(youtubeSubtitles.SELECTORS.container);
                // lastCaptionActivityAt null (sau resetCaptionState do seek/đổi track) = đã hết hạn:
                // không giữ lại phụ đề cũ của vị trí/track trước khi chưa có activity mới.
                const graceExpired =
                    !Number.isFinite(state.lastCaptionActivityAt) ||
                    Date.now() - state.lastCaptionActivityAt > (youtubeSubtitles.CAPTION_EMPTY_GRACE_MS || 3000);
                if (containerMissing || graceExpired) {
                    dom().removeSubtitleContainer();
                    dom().setPlayerTranslating(hasTrack);
                    resetCaptionState();
                }
                return;
            }
            state.lastCaptionActivityAt = Date.now();

            if (!chunk || chunk === state.lastRenderedSource) {
                return;
            }
            showChunk(chunk);
        };

        // Serialize + coalescing: tối đa MỘT lượt render tại một thời điểm; yêu cầu đến khi đang chạy được
        // xử lý đúng một lần sau đó với state mới nhất. Lượt render không còn chờ bản dịch nên rất ngắn.
        let renderRunning = false;
        let renderQueued = false;

        const renderCurrentCaption = async () => {
            if (renderRunning) {
                renderQueued = true;
                return;
            }
            renderRunning = true;
            try {
                do {
                    renderQueued = false;
                    try {
                        doRenderCurrentCaption();
                    } catch (error) {
                        console.warn('[gesture-captions] caption render failed:', error);
                        // Bỏ qua lỗi tạm thời khi trích xuất, giữ container hiện tại.
                    }
                } while (renderQueued);
            } finally {
                renderRunning = false;
            }
        };

        return {
            getCurrentVideo,
            resetCaptionState,
            renderCurrentCaption
        };
    };
})();
