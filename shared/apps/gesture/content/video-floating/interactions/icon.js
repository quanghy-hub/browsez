(() => {
    const ext = globalThis.GestureExtension;
    const videoFloating = (ext.videoFloating = ext.videoFloating || {});
    videoFloating.interactions = videoFloating.interactions || {};

    videoFloating.interactions.createIconHandler = (ctx, menu, shell) => {
        const config = videoFloating.core.config;
        const floating = ext?.shared?.floatingCore;

        const setupIconGestures = () => {
            const DOUBLE_TAP_MS = 280;
            const DRAG_THRESHOLD = 6;
            const icon = ctx.iconRef.element;
            let tapTimer = 0;
            let lastTapAt = 0;
            let dragStarted = false;

            const clearTapTimer = () => {
                clearTimeout(tapTimer);
                tapTimer = 0;
            };

            // Mouse: single click floats (after the double-click window), double click opens the menu
            // (dblclick handler). Touch: one tap floats, a second tap within the window opens the menu.
            const handleTap = (event) => {
                clearTapTimer();
                // Keyboard activation (Enter/Space) fires detail === 0 with empty pointerType:
                // open directly without waiting for the touch double-tap window.
                if (event.detail === 0 && !event.pointerType) {
                    lastTapAt = 0;
                    menu.floatFirstAvailableMedia();
                    return;
                }
                if (event.pointerType === 'mouse') {
                    lastTapAt = 0;
                    tapTimer = window.setTimeout(() => {
                        tapTimer = 0;
                        menu.floatFirstAvailableMedia();
                    }, DOUBLE_TAP_MS);
                    return;
                }
                const now = Date.now();
                if (lastTapAt && now - lastTapAt <= DOUBLE_TAP_MS) {
                    lastTapAt = 0;
                    menu.openMenuAtAnchor(icon);
                    return;
                }
                lastTapAt = now;
                tapTimer = window.setTimeout(() => {
                    tapTimer = 0;
                    lastTapAt = 0;
                    menu.floatFirstAvailableMedia();
                }, DOUBLE_TAP_MS);
            };

            // Shared drag behaviour: window-level moves (a player iframe under the pointer cannot swallow
            // them) and Firefox's stray buttons=0 moves ignored.
            const unbindDrag = floating.bindDragBehavior({
                target: icon,
                threshold: DRAG_THRESHOLD,
                // Drag origin must be viewport coords: for a position:fixed element offsetLeft/Top do
                // not reliably equal style.left/top, so origin+delta snapped to the wrong place.
                getInitialPosition: () => {
                    const rect = icon.getBoundingClientRect?.();
                    return rect
                        ? { left: rect.left, top: rect.top }
                        : { left: icon.offsetLeft, top: icon.offsetTop };
                },
                onMove: ({ deltaX, deltaY, origin }) => {
                    if (!dragStarted) {
                        dragStarted = true;
                        // Late async icon-position load must not yank the icon back mid-drag.
                        if (ctx.state) ctx.state.iconUserDragged = true;
                        clearTapTimer();
                        ctx.menuRef.hide();
                    }
                    const next = floating.clampFixedPosition({
                        left: origin.left + deltaX,
                        top: origin.top + deltaY,
                        width: icon.offsetWidth || 46,
                        height: icon.offsetHeight || 46,
                        margin: 10
                    });
                    ctx.iconRef.setPosition(next.left, next.top);
                    shell.resetIdle();
                },
                onDragEnd: () => {
                    dragStarted = false;
                    config.iconPosStorage.save(icon.style.left, icon.style.top);
                },
                onClick: ({ event }) => handleTap(event)
            });

            const handleIconDoubleClick = (event) => {
                if (event.button !== 0) return;
                clearTapTimer();
                lastTapAt = 0;
                ctx.menuRef.hide();
                menu.openMenuAtAnchor(icon);
                event.preventDefault();
                event.stopPropagation();
            };

            icon.addEventListener('dblclick', handleIconDoubleClick, true);
            ctx.cleanup.push(() => {
                clearTapTimer();
                unbindDrag();
                icon.removeEventListener('dblclick', handleIconDoubleClick, true);
            });
        };

        return {
            setupIconGestures
        };
    };
})();
