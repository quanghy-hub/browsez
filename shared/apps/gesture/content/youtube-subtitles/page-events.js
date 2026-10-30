(() => {
    const ext = globalThis.GestureExtension;
    const youtubeSubtitles = (ext.youtubeSubtitles = ext.youtubeSubtitles || {});

    youtubeSubtitles.createPageEvents = (deps) => {
        const { state, settings, toggleTranslationMode, toggleTts, stopTranslationMode, startTranslationMode } = deps;

        let locationHref = window.location.href;
        let pageEventCleanup = null;
        const NAVIGATION_RETRY_DELAY_MS = 500;
        const MAX_NAVIGATION_RETRY_ATTEMPTS = 20;

        const bindPageEvents = () => {
            if (state.pageEventsBound) {
                return;
            }
            state.pageEventsBound = true;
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
                if (rect.left < 0) container.style.left = '0px';
                if (rect.top < 0) container.style.top = '0px';
                if (rect.right > window.innerWidth) container.style.left = `${window.innerWidth - container.offsetWidth}px`;
                if (rect.bottom > window.innerHeight) container.style.top = `${window.innerHeight - container.offsetHeight}px`;
            };

            const onKeyDown = (event) => {
                const activeElement = document.activeElement;
                if (
                    activeElement instanceof HTMLElement &&
                    (activeElement.tagName === 'INPUT' || activeElement.tagName === 'TEXTAREA' || activeElement.isContentEditable)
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
                    document.querySelector('video')
                ) {
                    event.preventDefault();
                    toggleTranslationMode();
                }
            };

            const scheduleNavigationResume = (shouldResume, attempt = 0) => {
                window.clearTimeout(state.navigateTimer);
                state.navigateTimer = window.setTimeout(
                    () => {
                        state.navigateTimer = 0;
                        if (youtubeSubtitles.isWatchPage()) {
                            youtubeSubtitles.mounted = true;
                            youtubeSubtitles.dom.mountControlButtons({ onToggleTranslate: toggleTranslationMode, onToggleTts: toggleTts });
                            youtubeSubtitles.dom.applySettingsStyles(settings());
                            if (shouldResume && !startTranslationMode() && attempt < MAX_NAVIGATION_RETRY_ATTEMPTS) {
                                scheduleNavigationResume(shouldResume, attempt + 1);
                            }
                        } else {
                            youtubeSubtitles.mounted = false;
                            youtubeSubtitles.dom.removeTranslateButtons();
                        }
                    },
                    attempt === 0 ? 300 : NAVIGATION_RETRY_DELAY_MS
                );
            };

            const onNavigateFinish = () => {
                locationHref = window.location.href;
                const shouldResume = state.enabled || settings()?.enabled || settings()?.ttsEnabled;
                stopTranslationMode();
                youtubeSubtitles.translator.clearCache();
                scheduleNavigationResume(shouldResume);
            };

            const onLocationMaybeChanged = () => {
                if (window.location.href === locationHref) {
                    return;
                }
                locationHref = window.location.href;
                onNavigateFinish();
            };

            document.addEventListener('keydown', onKeyDown);
            document.addEventListener('yt-navigate-finish', onNavigateFinish);
            window.addEventListener('resize', resizeContainerIntoViewport);
            window.addEventListener('scroll', followPlayer, { passive: true });
            state.locationPollTimer = window.setInterval(onLocationMaybeChanged, 700);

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
