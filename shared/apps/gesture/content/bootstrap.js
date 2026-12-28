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
    let configUpdatedByListener = false;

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

    const getFeatureName = (feature, index, fallbackName = '') => {
        if (!feature || typeof feature !== 'object') {
            return fallbackName || `unknown-${index}`;
        }
        return feature.name || feature.id || feature.key || feature.title || fallbackName || `feature-${index}`;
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

    const FEATURE_ENTRIES = [
        ['googleSearch', () => ext.features.googleSearch],
        ['quickSearch', () => ext.features.quickSearch],
        ['inlineTranslate', () => ext.features.inlineTranslate],
        ['videoFloating', () => ext.features.videoFloating],
        ['videoScreenshot', () => ext.features.videoScreenshot],
        ['youtubeSubtitles', () => ext.features.youtubeSubtitles],
        ['forum', () => ext.features.forum],
        ['gesturesDesktop', () => ext.features.gesturesDesktop],
        ['gesturesMobile', () => ext.features.gesturesMobile],
        ['unblockCopy', () => ext.features.unblockCopy]
    ];

    const startPendingFeatures = () => {
        FEATURE_ENTRIES.forEach(([fallbackName, getFeature], index) => {
            const feature = getFeature();
            if (!feature || startedFeatures.has(feature)) return;
            const featureName = getFeatureName(feature, index, fallbackName);
            try {
                const shouldRun = typeof feature.shouldRun === 'function' ? feature.shouldRun(context) : true;
                if (!shouldRun) return;

                if (typeof feature.init !== 'function') {
                    console.warn(`[GestureExtension] Feature ${featureName} has no init()`);
                    return;
                }

                const controller = feature.init(context);
                // Chỉ đánh dấu đã start khi init thành công: init ném lỗi thì lượt đổi config sau
                // thử lại được. Residual limit (mitigated, không sửa được an toàn): bootstrap không
                // có addListener wrapper chung để ghi nhận listener đăng ký dở dang trong lúc init
                // ném lỗi (vd. unblock-copy đăng ký capture listener trước refresh), và controller
                // chưa kịp trả về nên không có tay cầm để gỡ. Monkey-patch addEventListener toàn cục
                // trong lúc init sẽ bỏ sót target giả/object thường và rủi ro phá init đồng bộ hợp lệ,
                // nên giới hạn này được chấp nhận: feature tự khóa idempotent (startedFeatures ở
                // tầng feature) là lớp chắn còn lại chống trùng listener khi thử lại.
                startedFeatures.add(feature);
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
            if (configUpdatedByListener) return;
            state.config = config;
            syncFeatureActivation();
        })
        .catch((error) => {
            console.error('[GestureExtension] Failed to load config', error);
            if (configUpdatedByListener) return;
            notifyBootstrapError('Gesture: không tải được cấu hình, đang dùng mặc định', error);
            state.config = normalizeConfig();
            syncFeatureActivation();
        });

    if (globalThis.chrome?.storage?.onChanged?.addListener) {
        chrome.storage.onChanged.addListener((changes, areaName) => {
            if (areaName !== 'local' || !changes[STORAGE_KEY]) return;
            configUpdatedByListener = true;
            state.config = normalizeConfig(changes[STORAGE_KEY].newValue);
            syncFeatureActivation();
        });
    }
})();
