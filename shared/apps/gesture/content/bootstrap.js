(() => {
    const ext = globalThis.GestureExtension;
    const { STORAGE_KEY, normalizeConfig } = ext.shared.config;

    const controllers = [];
    // Feature đã init (kể cả khi init trả về rỗng). Feature chưa chạy vì shouldRun=false (vd. đang tắt)
    // được thử lại ở mỗi lần đổi config, nên bật trong popup có tác dụng ngay, không cần tải lại trang.
    const startedFeatures = new Set();
    const state = {
        config: null,
        active: false
    };

    const context = {
        getConfig: () => state.config,
        storage: ext.shared.storage,
        runtime: ext.shared.runtime,
        tabActions: ext.shared.tabActions,
        configUtils: ext.shared.config
    };
    const isCurrentHostExcluded = () => ext.shared.config.isHostExcluded(state.config, location.hostname);

    // Init/config failures used to be console-only, so a broken feature looked like "nothing
    // happened". Surface them through the toast core (loaded before bootstrap, see
    // scripts/build.js) and dispatch an event listeners/devtools can observe. Notification
    // itself must never break activation, so both paths are guarded.
    const notifyBootstrapError = (message, error) => {
        try {
            ext.shared.toastCore?.createToast?.(
                message,
                (globalThis.innerWidth || 400) / 2,
                (globalThis.innerHeight || 300) / 2,
                3500
            );
        } catch {
            // Toast unavailable (test/minimal DOM): the CustomEvent below still fires.
        }
        try {
            document?.dispatchEvent?.(
                new CustomEvent('gesture-extension:error', {
                    bubbles: true,
                    detail: { message, error: error?.message || String(error || '') }
                })
            );
        } catch {
            // No DOM/CustomEvent in this environment; console.error at the call site remains.
        }
    };

    const getFeatureName = (feature, index) => {
        if (!feature || typeof feature !== 'object') {
            return `unknown-${index}`;
        }
        return feature.name || feature.id || feature.key || feature.title || `feature-${index}`;
    };

    const destroyControllers = () => {
        startedFeatures.clear();
        while (controllers.length) {
            const controller = controllers.pop();
            try {
                controller?.destroy?.();
            } catch (error) {
                console.error('[GestureExtension] Failed to destroy feature controller', error);
            }
        }
        state.active = false;
    };

    const startPendingFeatures = () => {
        const features = [
            ext.features.googleSearch,
            ext.features.quickSearch,
            ext.features.inlineTranslate,
            ext.features.videoFloating,
            ext.features.videoScreenshot,
            ext.features.youtubeSubtitles,
            ext.features.forum,
            ext.features.gesturesDesktop,
            ext.features.gesturesMobile,
            ext.features.unblockCopy
        ].filter(Boolean);

        features.forEach((feature, index) => {
            if (startedFeatures.has(feature)) return;
            const featureName = getFeatureName(feature, index);
            try {
                const shouldRun = typeof feature.shouldRun === 'function' ? feature.shouldRun(context) : true;
                if (!shouldRun) return;

                if (typeof feature.init !== 'function') {
                    console.warn(`[GestureExtension] Feature ${featureName} has no init()`);
                    return;
                }

                startedFeatures.add(feature);
                const controller = feature.init(context);
                if (controller) controllers.push(controller);
            } catch (error) {
                console.error(`[GestureExtension] Failed to initialize feature: ${featureName}`, error);
                notifyBootstrapError('Gesture: không khởi tạo được một tính năng', error);
            }
        });
    };

    const activateFeatures = () => {
        if (state.active || isCurrentHostExcluded()) {
            return;
        }
        startPendingFeatures();
        state.active = true;
    };

    const syncFeatureActivation = () => {
        if (isCurrentHostExcluded()) {
            destroyControllers();
            return;
        }
        if (!state.active) {
            activateFeatures();
            return;
        }
        for (const controller of controllers) {
            try {
                controller.onConfigChange?.(state.config);
            } catch (error) {
                console.error('[GestureExtension] Failed to refresh feature config', error);
            }
        }
        startPendingFeatures();
    };

    ext.shared.storage
        .getConfig()
        .then((config) => {
            state.config = config;
            syncFeatureActivation();
        })
        .catch((error) => {
            console.error('[GestureExtension] Failed to load config', error);
            notifyBootstrapError('Gesture: không tải được cấu hình, đang dùng mặc định', error);
            state.config = normalizeConfig();
            syncFeatureActivation();
        });

    if (globalThis.chrome?.storage?.onChanged?.addListener) {
        chrome.storage.onChanged.addListener((changes, areaName) => {
            if (areaName !== 'local' || !changes[STORAGE_KEY]) return;
            state.config = normalizeConfig(changes[STORAGE_KEY].newValue);
            syncFeatureActivation();
        });
    }
})();
