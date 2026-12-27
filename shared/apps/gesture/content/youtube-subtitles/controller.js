(() => {
    const ext = globalThis.GestureExtension;
    const youtubeSubtitles = (ext.youtubeSubtitles = ext.youtubeSubtitles || {});

    youtubeSubtitles.createController = ({ getConfig, storage }) => {
        let settings = getConfig().youtubeSubtitles;
        const state = {
            // enabled: bộ máy dịch đang chạy (transcript, dịch trước, đọc); display: khung phụ đề dịch có đang hiện không.
            // Hai việc độc lập: có thể chỉ hiện chữ dịch, chỉ đọc (không hiện khung), hoặc cả hai.
            enabled: false,
            display: false,
            lastSource: '',
            lastRenderedSource: '',
            consumedWordCount: 0,
            renderGeneration: 0,
            pageEventsBound: false,
            video: null,
            detachTrackListener: null,
            videoSyncHandler: null,
            navigateTimer: 0,
            locationPollTimer: 0
        };

        const invalidatePendingRender = () => {
            state.renderGeneration += 1;
        };

        // storage.updateConfig đã enqueue tuần tự ở tầng storage (updater áp
        // lên draft tươi khi tới lượt), nên controller chỉ cần chốt thứ tự
        // reconcile: mỗi lần ghi nhận một seq tăng dần, kết quả của ghi cũ
        // resolve sau không được ghi đè settings lạc quan của ghi mới hơn
        // (và không rollback đè lên ghi mới hơn khi lỗi). Ghi lỗi khi còn là
        // ghi mới nhất thì rollback settings lạc quan về snapshot trước ghi.
        let persistSeq = 0;
        let enginePrimeTimer = 0;
        const persistSettings = async (partial) => {
            const seq = ++persistSeq;
            const before = settings;
            settings = {
                ...settings,
                ...partial,
                containerPosition: {
                    ...settings.containerPosition,
                    ...(partial.containerPosition ?? {})
                }
            };
            try {
                const nextConfig = await storage.updateConfig((draft) => {
                    draft.youtubeSubtitles = {
                        ...draft.youtubeSubtitles,
                        ...partial,
                        containerPosition: {
                            ...draft.youtubeSubtitles.containerPosition,
                            ...(partial.containerPosition ?? {})
                        }
                    };
                    return draft;
                });
                if (seq === persistSeq) {
                    settings = nextConfig.youtubeSubtitles;
                    youtubeSubtitles.dom.applySettingsStyles(settings);
                }
                return settings;
            } catch (error) {
                if (seq === persistSeq) {
                    settings = before;
                    youtubeSubtitles.dom.applySettingsStyles(settings);
                }
                throw error;
            }
        };

        // Gán sau khi videoSync/prefetcher/syncTts sẵn sàng (render đầu chỉ chạy sau đó).
        let rebindVideo = null;
        const captionManager = youtubeSubtitles.createCaptionManager({
            state,
            settings: () => settings,
            persistSettings,
            invalidatePendingRender,
            onVideoReplaced: (video) => rebindVideo?.(video)
        });

        const prefetcher = youtubeSubtitles.createPrefetcher({
            state,
            settings: () => settings,
            translator: youtubeSubtitles.translator,
            // Bản dịch live đang chờ → prefetch nhường đường, không khởi request mới.
            shouldDefer: () => !!state.liveTranslatePending
        });

        const ttsSpeaker = youtubeSubtitles.createTtsSpeaker();
        const ttsScheduler = youtubeSubtitles.createTtsScheduler({
            state,
            settings: () => settings,
            translator: youtubeSubtitles.translator,
            speaker: ttsSpeaker,
            normalizeCueText: (text) => youtubeSubtitles.captionSource.normalizeCueText(text),
            onStatus: (status) => youtubeSubtitles.dom.setTtsButtonState(status),
            // Cue của transcript đầy đủ; không có transcript (chỉ có phụ đề đang hiện) thì không đọc.
            getCues: (video) => {
                const timedtext = youtubeSubtitles.timedtextSource;
                const videoId = timedtext?.getVideoId?.(video);
                return videoId && timedtext?.hasCues?.(videoId) ? timedtext.getCachedCues(videoId) : [];
            }
        });

        // Ngôn ngữ của track phụ đề đang xem: dịch đúng nguồn, và không dịch phụ đề đã bằng ngôn ngữ đích.
        youtubeSubtitles.translator.setSourceLanguageProvider(() => {
            const timedtext = youtubeSubtitles.timedtextSource;
            const videoId = state.video ? timedtext?.getVideoId?.(state.video) : '';
            return videoId ? timedtext?.getTrackLanguage?.(videoId) || '' : '';
        });

        const syncTts = () => {
            youtubeSubtitles.dom.setTtsButtonState({
                enabled: !!settings?.ttsEnabled,
                available: ttsSpeaker.isAvailable(),
                rate: Number(settings?.ttsRate) || 1.5,
                error: ''
            });
            if (state.enabled && settings?.ttsEnabled && state.video) {
                ttsScheduler.start(state.video);
            } else {
                ttsScheduler.stop();
            }
        };

        // Nút tốc độ: các mức hay dùng, vòng lại mức nhỏ nhất sau mức lớn nhất. Áp dụng từ câu kế tiếp.
        const TTS_RATE_STEPS = [1, 1.25, 1.5, 1.75, 2, 2.5];
        youtubeSubtitles.dom.setTtsRateHandler(() => {
            const current = Number(settings?.ttsRate) || 1.5;
            const next = TTS_RATE_STEPS.find((step) => step > current + 0.01) ?? TTS_RATE_STEPS[0];
            persistSettings({ ttsRate: next }).catch(() =>
                youtubeSubtitles.dom.setTtsButtonState({ rate: Number(settings?.ttsRate) || 1.5 })
            );
            youtubeSubtitles.dom.setTtsButtonState({ rate: next });
        });

        // Nút trong khung phụ đề: bật/tắt đọc ngay, lưu vào cài đặt (popup đọc lại cùng giá trị).
        youtubeSubtitles.dom.setTtsToggleHandler(() => toggleTts());

        const videoSync = youtubeSubtitles.createVideoSync({
            state,
            renderCurrentCaption: captionManager.renderCurrentCaption,
            onVideoEvent(event) {
                const type = event?.type;
                // Tua/đổi video/track mới nạp: quét lại ngay không throttle.
                // 'change' chỉ throttle thường — tránh khuếch đại nếu mode track
                // bị flap liên tục.
                const force = type === 'seeked' || type === 'loadedmetadata' || type === 'addtrack';
                prefetcher.pump({ force });
            },
            onSeekReset() {
                // Vô hiệu hóa mọi bản dịch đang bay của vị trí cũ + xóa state
                // chunking để caption tại vị trí mới được render lại từ đầu.
                invalidatePendingRender();
                captionManager.resetCaptionState();
            }
        });

        // <video> thay element giữa trang (không qua applyMode): gắn lại sync, prefetch và TTS
        // cho element mới; reset chunking của element cũ để caption mới không bị dedupe nuốt mất.
        rebindVideo = (video) => {
            invalidatePendingRender();
            captionManager.resetCaptionState();
            videoSync.bindVideoSync(video);
            if (state.enabled) prefetcher.pump({ force: true });
            syncTts();
        };

        // Dừng cả bộ máy (khi đổi trang, huỷ extension, hoặc không còn gì để chạy).
        const stopTranslationMode = () => {
            observer?.stop();
            state.enabled = false;
            state.display = false;
            ttsScheduler.stop();
            prefetcher.reset();
            captionManager.resetCaptionState();
            invalidatePendingRender();
            state.detachTrackListener?.();
            state.detachTrackListener = null;
            if (state.video && state.videoSyncHandler) {
                state.video.removeEventListener('timeupdate', state.videoSyncHandler);
                state.video.removeEventListener('seeked', state.videoSyncHandler);
                state.video.removeEventListener('loadedmetadata', state.videoSyncHandler);
            }
            state.video = null;
            state.videoSyncHandler = null;
            youtubeSubtitles.dom.removeSubtitleContainer();
            youtubeSubtitles.dom.setPlayerTranslating(false);
            youtubeSubtitles.dom.setTranslateButtonState(false);
        };

        const startEngine = () => {
            const video = captionManager.getCurrentVideo();
            if (!video) {
                return false;
            }
            state.enabled = true;
            videoSync.bindVideoSync(video);
            // Track/cues nạp bất đồng bộ sau khi bật: quét prefetch sớm thêm
            // một nhịp nữa để dịch được trước đoạn sắp phát.
            window.clearTimeout(enginePrimeTimer);
            enginePrimeTimer = window.setTimeout(() => {
                enginePrimeTimer = 0;
                if (state.enabled) {
                    prefetcher.pump({ force: true });
                }
            }, 1200);
            return true;
        };

        // Đưa trạng thái thật về đúng hai công tắc độc lập: settings.enabled (hiện khung phụ đề dịch) và
        // settings.ttsEnabled (đọc to). Bộ máy chạy khi ít nhất một công tắc bật.
        // Trả về false khi cần chạy mà chưa thấy <video> (caller thử lại).
        const applyMode = () => {
            const wantDisplay = !!settings?.enabled;
            const wantTts = !!settings?.ttsEnabled;
            if (!wantDisplay && !wantTts) {
                if (state.enabled) stopTranslationMode();
                else syncTts();
                return true;
            }
            if (state.enabled && (!state.video || state.video.isConnected === false)) {
                stopTranslationMode();
            }
            if (!state.enabled && !startEngine()) {
                return false;
            }
            const wasDisplaying = state.display;
            state.display = wantDisplay;
            youtubeSubtitles.dom.setTranslateButtonState(wantDisplay);
            if (wantDisplay) {
                observer?.start();
                captionManager.renderCurrentCaption().catch(() => {});
            } else {
                observer?.stop();
                if (wasDisplaying) {
                    // Tắt hiện chữ: gỡ khung và trả lại phụ đề gốc của YouTube, nhưng vẫn dịch trước để đọc.
                    invalidatePendingRender();
                    captionManager.resetCaptionState();
                    youtubeSubtitles.dom.removeSubtitleContainer();
                    youtubeSubtitles.dom.setPlayerTranslating(false);
                }
            }
            syncTts();
            return true;
        };

        const startTranslationMode = applyMode;

        // Áp dụng lạc quan ngay để UI phản hồi tức thì; persistSettings tự
        // rollback settings khi ghi lỗi, catch ở đây chạy lại applyMode để đưa
        // engine/UI về đúng settings đã rollback thay vì lệch lạc quan.
        const toggleTranslationMode = () => {
            persistSettings({ enabled: !settings?.enabled }).catch(() => applyMode());
            applyMode();
        };

        const toggleTts = () => {
            persistSettings({ ttsEnabled: !settings?.ttsEnabled }).catch(() => applyMode());
            applyMode();
        };

        const pageEvents = youtubeSubtitles.createPageEvents({
            state,
            settings: () => settings,
            toggleTranslationMode,
            toggleTts,
            stopTranslationMode,
            startTranslationMode
        });

        youtubeSubtitles.dom.ensureStyles();
        const observer = videoSync.createCaptionObserver(() => {
            if (state.enabled) {
                captionManager.renderCurrentCaption().catch(() => {});
            }
        });
        pageEvents.bindPageEvents();
        const unbindOverlayHost = youtubeSubtitles.dom.bindOverlayHost(() => settings);

        // Player tự gọi /api/timedtext (kèm token pot) khi bật CC: bắt lấy URL đó để tải transcript đầy
        // đủ, rồi hiện cue nguyên vẹn và dịch trước cả đoạn phía trước.
        const timedtext = youtubeSubtitles.timedtextSource;
        // Track đang hiện đã bằng ngôn ngữ đích thì lấy track gốc làm nguồn dịch.
        timedtext?.setAvoidLanguage?.(settings?.targetLang);
        timedtext?.startCapture?.();
        const unsubscribeCapture =
            timedtext?.onCaptureChange?.((videoId) => {
                const video = state.video;
                if (!state.enabled || !video || timedtext.getVideoId(video) !== videoId) return;
                Promise.resolve(timedtext.ensureCuesForVideo(video, { videoId }))
                    .then((cues) => {
                        if (!state.enabled || !cues?.length) return;
                        captionManager.renderCurrentCaption().catch(() => {});
                        prefetcher.pump({ force: true });
                    })
                    .catch(() => {});
            }) || (() => {});

        return {
            state,
            settings: () => settings,
            startTranslationMode,
            stopTranslationMode,
            toggleTranslationMode,
            toggleTts,
            renderCurrentCaption: captionManager.renderCurrentCaption,
            bindVideoSync: videoSync.bindVideoSync,
            persistSettings,
            onConfigChange(nextConfig) {
                const previousTargetLang = settings?.targetLang;
                settings = nextConfig.youtubeSubtitles;
                youtubeSubtitles.dom.applySettingsStyles(settings);
                // Đổi ngôn ngữ đích → bỏ bản dịch cache/prefetch của ngôn ngữ cũ.
                if (settings?.targetLang !== previousTargetLang) {
                    youtubeSubtitles.translator.setTargetLanguage?.(settings?.targetLang);
                    timedtext?.setAvoidLanguage?.(settings?.targetLang);
                    // setAvoidLanguage xoá cache transcript: nạp lại theo ngôn ngữ đích mới.
                    const video = state.video;
                    const videoId = video ? timedtext?.getVideoId?.(video) : '';
                    if (state.enabled && videoId) {
                        Promise.resolve(timedtext.ensureCuesForVideo(video, { videoId }))
                            .then(() => {
                                if (!state.enabled) return;
                                captionManager.renderCurrentCaption().catch(() => {});
                                prefetcher.pump({ force: true });
                            })
                            .catch(() => {});
                    }
                    prefetcher.reset();
                    invalidatePendingRender();
                    captionManager.resetCaptionState();
                }
                // Công tắc đổi từ popup hay tab khác: đưa bộ máy về đúng trạng thái (chỉ trên trang xem video).
                if (state.enabled || (youtubeSubtitles.mounted && youtubeSubtitles.isWatchPage())) {
                    applyMode();
                } else {
                    syncTts();
                }
            },
            destroy() {
                window.clearTimeout(enginePrimeTimer);
                enginePrimeTimer = 0;
                stopTranslationMode();
                observer?.stop();
                pageEvents.destroy();
                unbindOverlayHost();
                unsubscribeCapture();
                timedtext?.stopCapture?.();
                // Gỡ các handler đã đăng ký chéo khi tạo controller, không để
                // closure của instance đã huỷ sống sót qua các setter dùng chung.
                youtubeSubtitles.translator.setSourceLanguageProvider(null);
                youtubeSubtitles.dom.setTtsRateHandler?.(null);
                youtubeSubtitles.dom.setTtsToggleHandler?.(null);
            }
        };
    };
})();
