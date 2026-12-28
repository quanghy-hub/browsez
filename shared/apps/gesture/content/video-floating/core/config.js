(() => {
    const ext = globalThis.GestureExtension;
    const videoFloating = (ext.videoFloating = ext.videoFloating || {});
    videoFloating.core = videoFloating.core || {};

    const configUtils = ext?.shared?.config;
    const storage = ext?.shared?.storage;
    const floating = ext?.shared?.floatingCore;

    const CONFIG_STORAGE_KEY = configUtils?.STORAGE_KEY || 'gesture_extension_config_v1';

    let cfgCache = null;
    let layoutCache = null;
    let layoutReadyPromise = null;
    let configLoadPromise = null;
    let configVersion = 0;
    let layoutWritten = false;

    const getFeatureConfig = () => ({ ...videoFloating.DEFAULT_VIDEO_FLOATING_CONFIG, ...(cfgCache?.videoFloating || {}) });
    const isFeatureEnabled = () => getFeatureConfig().enabled !== false;
    const isBackgroundSeekExcluded = () => configUtils?.isVideoFloatingBackgroundSeekExcluded?.(cfgCache, location.hostname) === true;

    // The box layout lives only in extension storage: the page's localStorage would hand every site a
    // persistent marker of this extension.
    const loadLayout = () => layoutCache || cfgCache?.videoFloating?.layout || null;

    const saveLayout = (layout) => {
        layoutWritten = true;
        configVersion += 1;
        layoutCache = layout;
        if (cfgCache?.videoFloating) cfgCache.videoFloating.layout = layout;
        storage?.saveVideoLayout?.(layout);
    };

    const applyConfig = (nextConfig) => {
        if (!nextConfig || typeof nextConfig !== 'object') return;
        configVersion += 1;
        cfgCache = nextConfig;
    };

    const DEFAULT_ICON_POS = { left: 56, top: 200 };
    const iconPosStorage = floating?.createPositionStorage
        ? floating.createPositionStorage('fvp_icon_pos', DEFAULT_ICON_POS)
        : {
              load: () => Promise.resolve(DEFAULT_ICON_POS),
              save: () => Promise.resolve()
          };

    const loadCfgAsync = () => {
        if (!storage?.getConfig) return Promise.resolve();
        if (configLoadPromise) return configLoadPromise;
        const versionAtStart = configVersion;
        configLoadPromise = (async () => {
            try {
                const loaded = await storage.getConfig();
                if (configVersion === versionAtStart) cfgCache = loaded;
            } catch {
                /* ignore */
            } finally {
                configLoadPromise = null;
            }
        })();
        return configLoadPromise;
    };

    const ensureLayoutReady = () => {
        if (layoutReadyPromise) return layoutReadyPromise;
        const versionAtStart = configVersion;
        layoutReadyPromise = (async () => {
            if (storage?.getConfig) {
                try {
                    const loaded = await storage.getConfig();
                    if (configVersion === versionAtStart) cfgCache = loaded;
                    const saved = loaded?.videoFloating?.layout;
                    if (saved && !layoutWritten && configVersion === versionAtStart) {
                        layoutCache = saved;
                        return saved;
                    }
                } catch {
                    layoutReadyPromise = null;
                }
            }
            return loadLayout();
        })();
        return layoutReadyPromise;
    };

    const bindStorageListener = (onChange) => {
        if (!globalThis.chrome?.storage?.onChanged?.addListener) {
            return () => {};
        }
        const handler = (changes, areaName) => {
            if (areaName !== 'local' || !changes?.[CONFIG_STORAGE_KEY]) return;
            try {
                const prevLayout = JSON.stringify(cfgCache?.videoFloating?.layout || null);
                const next = configUtils?.normalizeConfig?.(changes[CONFIG_STORAGE_KEY].newValue);
                if (next) {
                    configVersion += 1;
                    cfgCache = next;
                    if (next.videoFloating?.layout) layoutCache = next.videoFloating.layout;
                }
                const layoutOnly =
                    prevLayout !== JSON.stringify(cfgCache?.videoFloating?.layout || null) &&
                    getFeatureConfig().enabled !== false;
                onChange?.({ layoutOnly });
                return;
            } catch {
                /* ignore */
            }
            onChange?.({ layoutOnly: false });
        };
        chrome.storage.onChanged.addListener(handler);
        return () => chrome.storage.onChanged.removeListener(handler);
    };

    videoFloating.core.config = {
        CONFIG_STORAGE_KEY,
        TOUCH_SWITCH_VIDEO_EVENT: 'fvp-touch-switch-video',
        getFeatureConfig,
        isFeatureEnabled,
        isBackgroundSeekExcluded,
        loadLayout,
        saveLayout,
        applyConfig,
        iconPosStorage,
        defaultIconPos: DEFAULT_ICON_POS,
        loadCfgAsync,
        ensureLayoutReady,
        bindStorageListener
    };
})();
