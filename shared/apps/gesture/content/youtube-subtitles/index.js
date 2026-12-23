(() => {
    const ext = globalThis.GestureExtension;

    ext.features.youtubeSubtitles = {
        shouldRun: ({ runtime }) => runtime.isHttpPage() && /(^|\.)youtube\.com$/i.test(window.location.hostname),
        init: ({ getConfig, storage }) => {
            // Cờ nằm trong world của extension (không gắn data-* lên <body> của trang).
            if (window.top !== window || ext.youtubeSubtitles.mounted) {
                return {
                    onConfigChange() {},
                    destroy() {}
                };
            }

            const controller = ext.youtubeSubtitles.createController({ getConfig, storage });
            const settings = controller.settings();

            // Dọn phòng thủ mọi dấu vết DOM kể cả khi controller destroy ném lỗi:
            // nút nổi, khung phụ đề, class ẩn phụ đề gốc và style đã tiêm.
            const cleanupInjectedDom = () => {
                const dom = ext.youtubeSubtitles.dom;
                try {
                    dom.removeTranslateButtons();
                } catch {
                    /* ignore */
                }
                try {
                    dom.removeSubtitleContainer();
                } catch {
                    /* ignore */
                }
                try {
                    dom.setPlayerTranslating(false);
                } catch {
                    /* ignore */
                }
                try {
                    dom.removeStyles?.();
                } catch {
                    /* ignore */
                }
            };

            if (!ext.youtubeSubtitles.isWatchPage()) {
                const bareDestroy = controller.destroy.bind(controller);
                return {
                    ...controller,
                    destroy() {
                        ext.youtubeSubtitles.mounted = false;
                        try {
                            bareDestroy();
                        } finally {
                            cleanupInjectedDom();
                        }
                    }
                };
            }

            ext.youtubeSubtitles.mounted = true;

            ext.youtubeSubtitles.dom.mountControlButtons({
                onToggleTranslate: controller.toggleTranslationMode,
                onToggleTts: controller.toggleTts
            });
            ext.youtubeSubtitles.dom.applySettingsStyles(settings);

            if (settings.enabled || settings.ttsEnabled) {
                controller.startTranslationMode();
            }

            const originalDestroy = controller.destroy.bind(controller);

            return {
                ...controller,
                destroy() {
                    ext.youtubeSubtitles.mounted = false;
                    try {
                        originalDestroy();
                    } finally {
                        cleanupInjectedDom();
                    }
                }
            };
        }
    };
})();
