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

            if (!ext.youtubeSubtitles.isWatchPage()) {
                return controller;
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
                    ext.youtubeSubtitles.dom.removeTranslateButtons();
                    originalDestroy();
                }
            };
        }
    };
})();
