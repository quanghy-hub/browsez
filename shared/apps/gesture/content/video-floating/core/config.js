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

    const getFeatureConfig = () => ({ ...videoFloating.DEFAULT_VIDEO_FLOATING_CONFIG, ...(cfgCache?.videoFloating || {}) });
    const isFeatureEnabled = () => getFeatureConfig().enabled !== false;
    const isBackgroundSeekExcluded = () => configUtils?.isVideoFloatingBackgroundSeekExcluded?.(cfgCache, location.hostname) === true;

    // The box layout lives only in extension storage: the page's localStorage would hand every site a
    // persistent marker of this extension.
    const loadLayout = () => layoutCache || cfgCache?.videoFloating?.layout || null;

    const saveLayout = (layout) => {
        layoutCache = layout;
        if (cfgCache?.videoFloating) cfgCache.videoFloating.layout = layout;
        storage?.saveVideoLayout?.(layout);
    };

    const DEFAULT_ICON_POS = { left: 56, top: 200 };
    const iconPosStorage = floating?.createPositionStorage
        ? floating.createPositionStorage('fvp_icon_pos', DEFAULT_ICON_POS)
        : {
              load: () => Promise.resolve(DEFAULT_ICON_POS),
              save: () => Promise.resolve()
          };

    // Every load path normalizes, exactly like the storage listener: storage.getConfig is not trusted
    // to return a normalized shape, and a raw persisted `enabled:false`/malformed types must not be
    // ignored until the next storage change. One shared in-flight load serves all callers; later
    // changes still arrive via bindStorageListener/applyConfig.
    const normalizeLoadedConfig = (raw) => {
        try {
            return configUtils?.normalizeConfig?.(raw) || raw;
        } catch {
            return raw;
        }
    };
    let cfgLoadPromise = null;
    const loadCfgAsync = () => {
        if (cfgLoadPromise) return cfgLoadPromise;
        cfgLoadPromise = (async () => {
            if (storage?.getConfig) {
                try {
                    cfgCache = normalizeLoadedConfig(await storage.getConfig());
                } catch {
                    /* ignore */
                }
            }
        })();
        return cfgLoadPromise;
    };

    const applyConfig = (nextConfig) => {
        if (!nextConfig || typeof nextConfig !== 'object') return;
        cfgCache = normalizeLoadedConfig(nextConfig);
    };

    const ensureLayoutReady = () => {
        if (layoutReadyPromise) return layoutReadyPromise;
        layoutReadyPromise = (async () => {
            await loadCfgAsync();
            const saved = cfgCache?.videoFloating?.layout;
            if (saved) {
                layoutCache = saved;
                return saved;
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
                cfgCache = configUtils?.normalizeConfig?.(changes[CONFIG_STORAGE_KEY].newValue) || cfgCache;
            } catch {
                /* ignore */
            }
            onChange?.();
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
        iconPosStorage,
        loadCfgAsync,
        applyConfig,
        ensureLayoutReady,
        bindStorageListener
    };
})();
