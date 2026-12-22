(() => {
    const ext = globalThis.GestureExtension;
    const videoFloating = (ext.videoFloating = ext.videoFloating || {});
    videoFloating.ui = videoFloating.ui || {};

    const menuVideoIcon =
        '<svg class="fvp-menu-icon-svg" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v7A2.5 2.5 0 0 1 17.5 16h-4.4l-3.3 3.1c-.65.62-1.8.16-1.8-.74V16H6.5A2.5 2.5 0 0 1 4 13.5zm6.2 1.9v3.2c0 .62.67 1 1.2.68l2.7-1.6a.8.8 0 0 0 0-1.36l-2.7-1.6a.8.8 0 0 0-1.2.68Z"/></svg>';

    videoFloating.ui.createMenu = (ctx) => {
        let floatingSession = null;

        const setFloatingSession = (fs) => {
            floatingSession = fs;
        };
        const { el, elHtml } = videoFloating.core.utils;
        const { isFeatureEnabled } = videoFloating.core.config;

        const getAvailableMediaItems = () => {
            const detector = videoFloating.media.detector;
            const videos = floatingSession.getVideos();
            const videoItems = videos.map((video, index) => ({
                type: 'video',
                key: `video-${index}`,
                label: `Video ${index + 1}`,
                active: video === ctx.curVid,
                onSelect: () => floatingSession.float(video)
            }));
            const trackedIframes = detector.getTrackedIframeEntries(ctx.iframeVideoMap, videos).map(([iframe]) => iframe);
            let fallbackIframes = [];
            try {
                fallbackIframes = detector.getUntrackedVideoIframes(new Set(trackedIframes), videos);
            } catch {
                // Detection is best-effort.
            }
            const iframeItems = [...trackedIframes, ...fallbackIframes].map((iframe, index) => {
                const domain = (() => {
                    try {
                        return new URL(iframe.src).hostname;
                    } catch {
                        return 'iframe';
                    }
                })();
                return {
                    type: 'iframe',
                    key: `iframe-${index}`,
                    label: `iFrame: ${domain}`,
                    active: iframe === ctx.floatedIframe,
                    onSelect: () => floatingSession.floatIframe(iframe)
                };
            });
            return [...videoItems, ...iframeItems];
        };

        const renderMenu = () => {
            const items = getAvailableMediaItems();
            const menu = ctx.menuRef.element;
            menu.replaceChildren();
            if (!items.length) {
                const empty = el('div', 'fvp-menu-item', 'No videos found');
                empty.style.opacity = '0.5';
                menu.appendChild(empty);
                return;
            }
            items.forEach((entry) => {
                const item = el('button', `fvp-menu-item${entry.active ? ' active' : ''}`);
                item.type = 'button';
                item.append(elHtml('span', 'fvp-menu-icon', menuVideoIcon), el('span', 'fvp-menu-label', entry.label));
                item.addEventListener('click', () => {
                    entry.onSelect();
                    ctx.menuRef.hide();
                });
                menu.appendChild(item);
            });
        };

        const openMenuAtAnchor = (anchor) => {
            if (!ctx.menuRef || !anchor) return;
            if (!isFeatureEnabled()) {
                ctx.menuRef.hide();
                return;
            }
            const rect = anchor.getBoundingClientRect();
            ctx.menuRef.element.style.width = '';
            ctx.menuRef.element.style.maxHeight = '';

            const clamp = videoFloating.core.utils.clamp;
            const spaceBelow = Math.max(0, innerHeight - rect.bottom - 10);
            const spaceAbove = Math.max(0, rect.top - 10);
            const openUpward = spaceBelow < 220 && spaceAbove > spaceBelow;
            const maxHeight = Math.max(80, Math.min(280, openUpward ? spaceAbove : spaceBelow));
            ctx.menuRef.setPosition(clamp(rect.left, 10, Math.max(10, innerWidth - 206)), openUpward ? 'auto' : rect.bottom + 10);
            ctx.menuRef.element.style.bottom = openUpward ? `${innerHeight - rect.top + 10}px` : 'auto';
            ctx.menuRef.element.style.maxHeight = `${Math.round(maxHeight)}px`;

            renderMenu();
            ctx.menuRef.show('flex');
            ctx.menuRef.element.querySelector?.('button.fvp-menu-item')?.focus?.();
        };

        // Icon tap: the best direct video, else the first player iframe in the menu.
        const floatFirstAvailableMedia = () => {
            if (!isFeatureEnabled()) return;
            ctx.menuRef?.hide();
            const preferredVideo = videoFloating.media.detector.getDirectVideos()[0];
            if (preferredVideo) {
                floatingSession.float(preferredVideo);
                return;
            }
            getAvailableMediaItems()[0]?.onSelect();
        };

        return {
            openMenuAtAnchor,
            floatFirstAvailableMedia,
            menuVideoIcon,
            setFloatingSession
        };
    };
})();
