(() => {
    const ext = globalThis.GestureExtension;
    const forumCache = (ext.forumCache = ext.forumCache || {});

    // Per-host layout snapshot. It lives in extension storage, not the page's localStorage, so the
    // site cannot read it and cannot tell that the extension is installed.
    forumCache.STORAGE_PREFIX = 'gesture_extension_forum_cache_v1:';

    const normalizeHost = (host) => {
        // Strip trailing dots before port so inputs like "Example.COM:8443." drop both consistently.
        const cleaned = String(host || '')
            .trim()
            .toLowerCase()
            .replace(/\.+$/, '')
            .replace(/:\d+$/, '')
            .replace(/\.+$/, '');
        const sharedNormalize = ext.shared?.config?.normalizeHost || ext.shared?.configUtils?.normalizeHost;
        if (typeof sharedNormalize === 'function') {
            return sharedNormalize(cleaned);
        }
        return cleaned.startsWith('www.') && cleaned.split('.').length > 2 ? cleaned.slice(4) : cleaned;
    };

    const keyFor = (host) => forumCache.STORAGE_PREFIX + normalizeHost(host);

    forumCache.read = async (host) => {
        try {
            const key = keyFor(host);
            const stored = await ext.shared.storage.getLocal([key]);
            const value = stored?.[key];
            return value && typeof value === 'object' ? value : null;
        } catch {
            return null;
        }
    };

    // Tôn trọng giá trị 0 hợp lệ (fadeTime/gap/initDelay đều cho phép 0 sau normalize);
    // chỉ giá trị không phải số hữu hạn mới rơi về mặc định.
    const finiteOr = (value, fallback) => {
        const number = Number(value);
        return Number.isFinite(number) ? number : fallback;
    };

    forumCache.write = async (host, config) => {
        const key = keyFor(host);
        try {
            if (!config?.enabled) {
                await ext.shared.storage.removeLocal([key]);
                return;
            }

            await ext.shared.storage.setLocal({
                [key]: {
                    enabled: !!config.enabled,
                    wide: !!config.wide,
                    minWidth: finiteOr(config.minWidth, 1000),
                    gap: finiteOr(config.gap, 1),
                    fadeTime: finiteOr(config.fadeTime, 150),
                    initDelay: finiteOr(config.initDelay, 100)
                }
            });
        } catch {
            // Ignore cache write errors.
        }
    };
})();
