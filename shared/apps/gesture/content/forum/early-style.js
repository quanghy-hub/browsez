(() => {
    const ext = globalThis.GestureExtension;
    const forumEarlyStyle = (ext.forumEarlyStyle = ext.forumEarlyStyle || {});
    const { isHttpPage, isHtmlDocument } = ext.shared.runtime;

    forumEarlyStyle.EARLY_STYLE_ID = 'gesture-ext-forum-early-style';
    // The early hide is best-effort: if the controller has not started by then, undo it so a page
    // that never starts the forum layout is not left invisible.
    const EARLY_HIDE_MAX_MS = 1500;

    const normalizeFadeTime = (value) => {
        if (typeof value === 'boolean' || value === null || value === undefined || value === '') return 150;
        const parsed = Number(value);
        return Number.isFinite(parsed) && parsed >= 0 ? parsed : 150;
    };

    const inject = (fadeTime) => {
        if (document.getElementById(forumEarlyStyle.EARLY_STYLE_ID)) return;
        const style = document.createElement('style');
        style.id = forumEarlyStyle.EARLY_STYLE_ID;
        style.textContent = `html.fs-loading body{opacity:0!important}html.fs-ready body{opacity:1;transition:opacity ${fadeTime}ms ease-out}`;
        (document.head || document.documentElement).appendChild(style);
    };

    forumEarlyStyle.remove = () => {
        document.getElementById(forumEarlyStyle.EARLY_STYLE_ID)?.remove();
        document.documentElement?.classList.remove('fs-loading');
    };

    const isHostExcluded = async () => {
        const checker = ext.shared?.config?.isHostExcluded;
        const getConfig = ext.shared?.storage?.getConfig;
        if (typeof checker !== 'function' || typeof getConfig !== 'function') return false;
        try {
            const config = await getConfig();
            return !!checker(config, location.hostname || location.host);
        } catch {
            return false;
        }
    };

    // Extension storage is async, so this resolves after document_start.
    const getCachedConfig = async () => {
        if (!isHttpPage()) return null;
        if (typeof isHtmlDocument === 'function' && !isHtmlDocument()) return null;
        if (await isHostExcluded()) return null;
        return ext.forumCache.read(location.host);
    };

    getCachedConfig().then((cachedForumConfig) => {
        if (!cachedForumConfig?.enabled || ext.forum?.started) return;
        inject(normalizeFadeTime(cachedForumConfig.fadeTime));
        document.documentElement.classList.add('fs-loading');
        setTimeout(() => {
            if (!ext.forum?.started) forumEarlyStyle.remove();
        }, EARLY_HIDE_MAX_MS);
    });
})();
