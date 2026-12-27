(() => {
    const ext = globalThis.GestureExtension;
    const videoFloating = (ext.videoFloating = ext.videoFloating || {});
    videoFloating.interactions = videoFloating.interactions || {};

    videoFloating.interactions.createSeekNoticeUI = () => {
        let noticeEl = null;
        let hideTimer = 0;

        // The notice is `position: fixed` over the media's top-right corner, so the page's own
        // containers are never restyled to host it.
        const showSeekNotice = (target, delta) => {
            const anchor = target instanceof Element ? target : target?.parentElement;
            if (!anchor) return;
            const { getFullscreenEl, getRect } = videoFloating.core.utils;
            const fs = getFullscreenEl();
            const inFullscreen = !!fs && (fs === anchor || fs.contains(anchor));
            // A fullscreen <video> renders no children, so there is nowhere to show the notice.
            if (inFullscreen && (fs.tagName === 'VIDEO' || fs.tagName === 'AUDIO')) return;
            const host = inFullscreen ? fs : document.body || document.documentElement;
            if (!noticeEl) {
                noticeEl = document.createElement('div');
                noticeEl.className = 'vf-notice';
                noticeEl.id = 'fvp-seek-notice';
                noticeEl.setAttribute('role', 'status');
                noticeEl.setAttribute('aria-live', 'polite');
            }
            // Last child, so it stacks above the floating box at the same z-index.
            if (host.lastElementChild !== noticeEl) host.appendChild(noticeEl);
            const rect = getRect(anchor);
            const viewportWidth = window.innerWidth || 0;
            noticeEl.style.top = `${Math.max(0, rect.top) + 12}px`;
            noticeEl.style.right = `${Math.max(0, viewportWidth - Math.min(viewportWidth, rect.right)) + 12}px`;
            noticeEl.style.fontSize = `${videoFloating.core.config.getFeatureConfig().noticeFontSize}px`;
            noticeEl.textContent = `${delta >= 0 ? '▶ +' : '◀ '}${delta}s`;
            noticeEl.classList.add('show');
            clearTimeout(hideTimer);
            hideTimer = setTimeout(() => noticeEl?.classList.remove('show'), 700);
        };

        const destroySeekNotice = () => {
            clearTimeout(hideTimer);
            hideTimer = 0;
            if (noticeEl) {
                try {
                    if (typeof noticeEl.remove === 'function') noticeEl.remove();
                    else noticeEl.parentNode?.removeChild?.(noticeEl);
                } catch {
                    // Removal is best-effort; dropping the reference still stops reuse.
                }
                noticeEl = null;
            }
        };

        return {
            showSeekNotice,
            destroySeekNotice,
            removeSeekNotice: destroySeekNotice,
            destroy: destroySeekNotice,
            remove: destroySeekNotice
        };
    };
})();
