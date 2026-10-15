(() => {
    const ext = globalThis.GestureExtension;
    const forumEarlyStyle = (ext.forumEarlyStyle = ext.forumEarlyStyle || {});
    const { isHttpPage } = ext.shared.runtime;

    forumEarlyStyle.EARLY_STYLE_ID = 'gesture-ext-forum-early-style';
    // The early hide is best-effort: if the controller has not started by then, undo it so a page
    // that never starts the forum layout is not left invisible.
    const EARLY_HIDE_MAX_MS = 1500;

    forumEarlyStyle.inject = (fadeTime) => {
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

    // Extension storage is async, so this resolves after document_start.
    forumEarlyStyle.getCachedConfig = () => {
        if (!isHttpPage()) {
            return Promise.resolve(null);
        }
        return ext.forumCache.read(location.host);
    };

    forumEarlyStyle.getCachedConfig().then((cachedForumConfig) => {
        if (!cachedForumConfig?.enabled || ext.forum?.started) return;
        forumEarlyStyle.inject(cachedForumConfig.fadeTime || 150);
        document.documentElement.classList.add('fs-loading');
        setTimeout(() => {
            if (!ext.forum?.started) forumEarlyStyle.remove();
        }, EARLY_HIDE_MAX_MS);
    });
})();
