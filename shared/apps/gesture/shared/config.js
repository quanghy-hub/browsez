// @ts-check
(() => {
    const ext = globalThis.GestureExtension;
    const { deepClone, normalizeHost, normalizeExcludedHosts } = ext.shared.configUtils;
    const { STORAGE_KEY, DEFAULT_CONFIG, DEFAULT_POPUP_PANEL_ORDER } = ext.shared.configSchema;
    const { normalizeConfig } = ext.shared.configNormalize;

    const makeHostExclusion = (getHosts, setHosts) => {
        const isExcluded = (configOrHosts, host) => {
            const normalizedHost = normalizeHost(host);
            if (!normalizedHost) return false;
            return getHosts(configOrHosts).some((entry) => normalizedHost === entry || normalizedHost.endsWith(`.${entry}`));
        };
        const setExcluded = (config, host, excluded) => {
            const next = normalizeConfig(config);
            const normalizedHost = normalizeHost(host);
            if (!normalizedHost) return next;
            const current = new Set(getHosts(next));
            if (excluded) {
                current.add(normalizedHost);
            } else {
                current.delete(normalizedHost);
            }
            setHosts(next, [...current]);
            return normalizeConfig(next);
        };
        return { isExcluded, setExcluded };
    };

    const { isExcluded: isHostExcluded, setExcluded: setHostExcluded } = makeHostExclusion(
        (configOrHosts) =>
            normalizeExcludedHosts(Array.isArray(configOrHosts) ? configOrHosts : configOrHosts?.runtime?.excludedHosts),
        (next, excludedHosts) => {
            next.runtime.excludedHosts = excludedHosts;
        }
    );
    const { isExcluded: isVideoFloatingBackgroundSeekExcluded, setExcluded: setVideoFloatingBackgroundSeekExcluded } =
        makeHostExclusion(
            (config) => normalizeExcludedHosts(config?.videoFloating?.backgroundSeekExcludedHosts),
            (next, excludedHosts) => {
                next.videoFloating = next.videoFloating && typeof next.videoFloating === 'object' ? next.videoFloating : {};
                next.videoFloating.backgroundSeekExcludedHosts = excludedHosts;
            }
        );
    const { isExcluded: isGestureHostExcluded, setExcluded: setGestureHostExcluded } = makeHostExclusion(
        (config) => normalizeExcludedHosts(config?.gestures?.excludedHosts),
        (next, excludedHosts) => {
            next.gestures = next.gestures && typeof next.gestures === 'object' ? next.gestures : {};
            next.gestures.excludedHosts = excludedHosts;
        }
    );
    const getForumConfig = (config, host) => {
        const normalized = normalizeConfig(config);
        const normalizedHost = normalizeHost(host);
        const hosts = normalized.forum.hosts || {};
        // Normalized key wins; fall back to a legacy raw-host key (matched by
        // normalizing stored keys too) for migration.
        let hostEntry = (normalizedHost && hosts[normalizedHost]) || null;
        if (!hostEntry && normalizedHost) {
            hostEntry = Object.entries(hosts).find(([key]) => normalizeHost(key) === normalizedHost)?.[1] || null;
        }
        if (!hostEntry && host) hostEntry = hosts[host] || null;
        hostEntry = hostEntry || {};
        return {
            ...normalized.forum.defaults,
            ...hostEntry
        };
    };

    const updateForumHostConfig = (config, host, patch) => {
        const next = deepClone(normalizeConfig(config));
        const key = normalizeHost(host) || host;
        if (!key) return next;
        next.forum.hosts[key] = {
            ...getForumConfig(next, host),
            ...(patch || {})
        };
        // Drop legacy raw-host duplicates once migrated to the normalized key.
        for (const existingKey of Object.keys(next.forum.hosts)) {
            if (existingKey !== key && normalizeHost(existingKey) === key) delete next.forum.hosts[existingKey];
        }
        next._isNormalized = true;
        return next;
    };

    const getGestureSettings = (config) => {
        const normalized = normalizeConfig(config);
        return {
            enabled: !!(normalized.gestures.desktop.enabled || normalized.gestures.mobile.enabled),
            longPress: {
                enabled: !!(normalized.gestures.desktop.lpress.enabled || normalized.gestures.mobile.lpress.enabled),
                mode: normalized.gestures.desktop.lpress.mode || normalized.gestures.mobile.lpress.mode || 'bg',
                ms: normalized.gestures.desktop.lpress.ms || normalized.gestures.mobile.lpress.ms || 500
            },
            rightClick: {
                enabled: !!normalized.gestures.desktop.rclick.enabled,
                mode: normalized.gestures.desktop.rclick.mode
            },
            closeTab: {
                enabled: !!(normalized.gestures.desktop.closeTab?.enabled || normalized.gestures.mobile.closeTab?.enabled),
                ms: normalized.gestures.desktop.closeTab?.ms || normalized.gestures.mobile.closeTab?.ms || 150
            },
            edgeSwipe: {
                enabled: !!normalized.gestures.mobile.edge.enabled,
                side: normalized.gestures.mobile.edge.side,
                width: normalized.gestures.mobile.edge.width,
                speed: normalized.gestures.mobile.edge.speed
            },
            pager: {
                enabled: !!normalized.gestures.desktop.pager.enabled,
                hops: normalized.gestures.desktop.pager.hops
            }
        };
    };

    ext.shared.config = {
        STORAGE_KEY,
        DEFAULT_CONFIG,
        DEFAULT_POPUP_PANEL_ORDER,
        deepClone,
        normalizeConfig,
        getForumConfig,
        updateForumHostConfig,
        normalizeHost,
        normalizeExcludedHosts,
        isHostExcluded,
        setHostExcluded,
        isVideoFloatingBackgroundSeekExcluded,
        setVideoFloatingBackgroundSeekExcluded,
        isGestureHostExcluded,
        setGestureHostExcluded,
        getGestureSettings
    };
})();
