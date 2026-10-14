(() => {
    const ext = globalThis.GestureExtension;
    const forumCache = (ext.forumCache = ext.forumCache || {});

    // Per-host layout snapshot. It lives in extension storage, not the page's localStorage, so the
    // site cannot read it and cannot tell that the extension is installed.
    forumCache.STORAGE_PREFIX = 'gesture_extension_forum_cache_v1:';

    const keyFor = (host) => forumCache.STORAGE_PREFIX + host;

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

    forumCache.write = async (host, config) => {
        const key = keyFor(host);
        try {
            if (!config?.enabled) {
                await globalThis.chrome?.storage?.local?.remove?.(key);
                return;
            }

            await ext.shared.storage.setLocal({
                [key]: {
                    enabled: !!config.enabled,
                    wide: !!config.wide,
                    minWidth: Number(config.minWidth) || 1000,
                    gap: Number(config.gap) || 1,
                    fadeTime: Number(config.fadeTime) || 150,
                    initDelay: Number(config.initDelay) || 100
                }
            });
        } catch {
            // Ignore cache write errors.
        }
    };
})();
