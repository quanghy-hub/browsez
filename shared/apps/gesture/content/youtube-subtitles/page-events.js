(() => {
    const ext = globalThis.GestureExtension;
    const youtubeSubtitles = (ext.youtubeSubtitles = ext.youtubeSubtitles || {});

    youtubeSubtitles.createPageEvents = (deps) => {
        const { state, settings, toggleTranslationMode, toggleTts, stopTranslationMode, startTranslationMode } = deps;

        let pageEventCleanup = null;
        const NAVIGATION_RETRY_DELAY_MS = 500;
        const NAVIGATION_RETRY_MAX_DELAY_MS = 5000;
        let controlButtonsMounted = false;

        const readUrlVideoId = () => {
            try {
                return (
                    new URL(globalThis.location?.href || 'https://www.youtube.com/', 'https://www.youtube.com/').searchParams.get('v') || ''
                ).trim();
            } catch {
                return '';
            }
        };

        const bindPageEvents = () => {
            if (state.pageEventsBound) {
                return;
            }
            state.pageEventsBound = true;
            let trackedVideoId = readUrlVideoId();
            // Khung bám player phải đi theo khi trang cuộn/đổi cỡ; khung đã ghim thì chỉ kéo về trong màn hình.
            let repositionFrame = 0;
            const followPlayer = () => {
                if (repositionFrame || settings()?.containerPinned) return;
                repositionFrame = window.requestAnimationFrame(() => {
                    repositionFrame = 0;
                    youtubeSubtitles.dom.repositionContainer(settings());
                });
            };
            const resizeContainerIntoViewport = () => {
                const container = document.querySelector('#yt-bilingual-subtitles');
                if (!container) {
                    return;
                }
                if (!settings()?.containerPinned) {
                    followPlayer();
                    return;
                }
                const rect = container.getBoundingClientRect();
                let nextLeft = null;
                let nextTop = null;
                if (rect.left < 0) nextLeft = 0;
                if (rect.top < 0) nextTop = 0;
                if (rect.right > window.innerWidth) {
                    nextLeft = Math.max(0, window.innerWidth - (container.offsetWidth || 0));
                }
                if (rect.bottom > window.innerHeight) {
                    nextTop = Math.max(0, window.innerHeight - (container.offsetHeight || 0));
                }
                if (nextLeft !== null) {
                    container.style.left = `${nextLeft}px`;
                    container.dataset.dragLeft = String(nextLeft);
                }
                if (nextTop !== null) {
                    container.style.top = `${nextTop}px`;
                    container.dataset.dragTop = String(nextTop);
                }
            };

            const onKeyDown = (event) => {
                // Giữ Alt+T: mỗi lần nhấn chỉ toggle một lần, không toggle lặp theo phím.
                if (event.repeat) {
                    return;
                }
                const activeElement = document.activeElement;
                const role = activeElement?.getAttribute?.('role') ?? activeElement?.role;
                if (
                    activeElement instanceof HTMLElement &&
                    (activeElement.tagName === 'INPUT' ||
                        activeElement.tagName === 'TEXTAREA' ||
                        activeElement.tagName === 'SELECT' ||
                        activeElement.isContentEditable ||
                        (typeof role === 'string' && role.split(/\s+/).includes('textbox')))
                ) {
                    return;
                }
                // ⌥T / Alt+T: phím 't' trơn là phím tắt chế độ rạp của YouTube.
                // Dùng event.code vì ⌥T trên macOS cho event.key là '†'.
                if (
                    event.code === 'KeyT' &&
                    event.altKey &&
                    !event.ctrlKey &&
                    !event.metaKey &&
                    !event.shiftKey &&
                    youtubeSubtitles.isWatchPage() &&
                    document.querySelector('video')
                ) {
                    event.preventDefault();
                    toggleTranslationMode();
                }
            };

            const scheduleNavigationResume = (shouldResume, attempt = 0) => {
                if (attempt === 0) {
                    controlButtonsMounted = false;
                }
                window.clearTimeout(state.navigateTimer);
                // Backoff mũ có trần: video/track xuất hiện muộn hơn ~10s vẫn được
                // nối lại chừng nào settings còn bật; vòng retry bị huỷ bởi
                // navigation mới, tắt setting (qua start thất bại không còn
                // shouldResume) hoặc destroy (pageEventCleanup clear timer).
                const delay =
                    attempt === 0
                        ? 300
                        : Math.min(NAVIGATION_RETRY_DELAY_MS * 2 ** (attempt - 1), NAVIGATION_RETRY_MAX_DELAY_MS);
                state.navigateTimer = window.setTimeout(() => {
                    state.navigateTimer = 0;
                    if (youtubeSubtitles.isWatchPage()) {
                        youtubeSubtitles.mounted = true;
                        if (!controlButtonsMounted) {
                            controlButtonsMounted = true;
                            youtubeSubtitles.dom.mountControlButtons({
                                onToggleTranslate: toggleTranslationMode,
                                onToggleTts: toggleTts
                            });
                            youtubeSubtitles.dom.applySettingsStyles(settings());
                        }
                        if (shouldResume && !startTranslationMode()) {
                            scheduleNavigationResume(shouldResume, attempt + 1);
                        }
                    } else {
                        youtubeSubtitles.mounted = false;
                        controlButtonsMounted = false;
                        youtubeSubtitles.dom.removeTranslateButtons();
                    }
                }, delay);
            };

            const onNavigateFinish = () => {
                const currentVideoId = readUrlVideoId();
                const previousVideoId =
                    trackedVideoId || state.video?.dataset?.videoId || state.video?.getAttribute?.('data-video-id') || '';
                trackedVideoId = currentVideoId;
                const shouldResume = state.enabled || settings()?.enabled || settings()?.ttsEnabled;
                stopTranslationMode();
                youtubeSubtitles.translator.clearCache();
                if (previousVideoId) {
                    youtubeSubtitles.timedtextSource?.clearCache?.(previousVideoId);
                } else if (!currentVideoId) {
                    youtubeSubtitles.timedtextSource?.clearCache?.();
                }
                scheduleNavigationResume(shouldResume);
            };

            // Không poll location nữa: yt-navigate-finish đã báo mọi SPA navigation,
            // poll 700ms chạy mãi cả ở trang ẩn/không phải watch và chỉ trùng việc.
            document.addEventListener('keydown', onKeyDown);
            document.addEventListener('yt-navigate-finish', onNavigateFinish);
            window.addEventListener('resize', resizeContainerIntoViewport);
            window.addEventListener('scroll', followPlayer, { passive: true });

            pageEventCleanup = () => {
                window.clearTimeout(state.navigateTimer);
                state.navigateTimer = 0;
                window.clearInterval(state.locationPollTimer);
                state.locationPollTimer = 0;
                document.removeEventListener('keydown', onKeyDown);
                document.removeEventListener('yt-navigate-finish', onNavigateFinish);
                window.removeEventListener('resize', resizeContainerIntoViewport);
                window.removeEventListener('scroll', followPlayer, { passive: true });
                window.cancelAnimationFrame(repositionFrame);
                state.pageEventsBound = false;
                pageEventCleanup = null;
            };
        };

        const destroy = () => {
            pageEventCleanup?.();
        };

        return {
            bindPageEvents,
            destroy
        };
    };
})();
