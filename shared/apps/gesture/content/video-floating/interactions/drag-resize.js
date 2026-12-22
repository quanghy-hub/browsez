(() => {
    const ext = globalThis.GestureExtension;
    const videoFloating = (ext.videoFloating = ext.videoFloating || {});
    videoFloating.interactions = videoFloating.interactions || {};

    videoFloating.interactions.createDragResizeHandler = (ctx, layoutManager, shell) => {
        const { getCoord, getFullscreenEl } = videoFloating.core.utils;
        const touch = ext?.shared?.touchCore;

        let activeBoxPointerId = null;
        let activeBoxPointerEl = null;

        const detachInteractionListeners = () => {
            window.removeEventListener('pointermove', handleBoxPointerMove, true);
            window.removeEventListener('pointerup', handleBoxPointerEnd, true);
            window.removeEventListener('pointercancel', handleBoxPointerEnd, true);
            window.removeEventListener('blur', handleBoxInteractionAbort, true);
            activeBoxPointerEl?.removeEventListener?.('lostpointercapture', handleBoxInteractionAbort, true);
        };

        const releaseActivePointer = () => {
            if (activeBoxPointerEl && activeBoxPointerId !== null && typeof activeBoxPointerId === 'number') {
                try {
                    activeBoxPointerEl.releasePointerCapture?.(activeBoxPointerId);
                } catch {
                    /* ignore */
                }
            }
            activeBoxPointerEl = null;
            activeBoxPointerId = null;
        };

        const beginBoxInteraction = (event, mode, resizeDir = '') => {
            if (event.button !== undefined && event.button !== 0) return;
            if (getFullscreenEl?.()) return;
            if (touch?.isTouchLikeEvent?.(event)) touch.preventCancelable(event);
            const c = getCoord(event);
            activeBoxPointerId = event.pointerId ?? 'mouse';
            activeBoxPointerEl = event.currentTarget instanceof Element ? event.currentTarget : null;
            ctx.state.isDrag = mode === 'drag';
            ctx.state.isResize = mode === 'resize';
            ctx.state.resizeDir = resizeDir;
            ctx.state.startX = c.x;
            ctx.state.startY = c.y;
            ctx.state.initX = ctx.box.offsetLeft;
            ctx.state.initY = ctx.box.offsetTop;
            ctx.state.initW = ctx.box.offsetWidth;
            ctx.state.initH = ctx.box.offsetHeight;
            try {
                activeBoxPointerEl?.setPointerCapture?.(event.pointerId);
            } catch {
                /* ignore */
            }
            // Pointer capture alone does not survive the pointer crossing a cross-origin player frame
            // (it swallows move/up and the box sticks to the mouse). Make the frame inert while the box
            // moves and follow the pointer at window level, as floating-behavior.js does for icons.
            ctx.box.classList.add('fvp-box-interacting');
            window.addEventListener('pointermove', handleBoxPointerMove, true);
            window.addEventListener('pointerup', handleBoxPointerEnd, true);
            window.addEventListener('pointercancel', handleBoxPointerEnd, true);
            window.addEventListener('blur', handleBoxInteractionAbort, true);
            activeBoxPointerEl?.addEventListener?.('lostpointercapture', handleBoxInteractionAbort, true);
            shell.resetIdle();
        };

        const handleBoxPointerMove = (event) => {
            if ((event.pointerId ?? 'mouse') !== activeBoxPointerId) return;
            if (!ctx.state.isDrag && !ctx.state.isResize) return;
            // Firefox emits stray pointermove events with buttons=0 (and clientX/Y 0) during a drag;
            // using them would snap the box to its minimum size.
            if (event.buttons === 0) return;
            if (touch?.isTouchLikeEvent?.(event)) touch.preventCancelable(event);
            const c = getCoord(event);
            const dx = c.x - ctx.state.startX;
            const dy = c.y - ctx.state.startY;
            if (ctx.state.isDrag) {
                const next = layoutManager.clampBoxPosition({
                    left: ctx.state.initX + dx,
                    top: ctx.state.initY + dy,
                    width: ctx.box.offsetWidth,
                    height: ctx.box.offsetHeight
                });
                ctx.box.style.left = `${next.left}px`;
                ctx.box.style.top = `${next.top}px`;
                layoutManager.updateLeftPanelLayout();
            } else if (ctx.state.isResize) {
                const { vertical } = layoutManager.getBoxViewportInsets();
                const width = Math.min(
                    Math.max(ctx.state.resizeDir === 'bl' ? ctx.state.initW - dx : ctx.state.initW + dx, 200),
                    layoutManager.getMaxBoxWidth()
                );
                const height = Math.min(Math.max(ctx.state.initH + dy, 120), Math.max(120, window.innerHeight - vertical * 2));
                const left = ctx.state.resizeDir === 'bl' ? ctx.state.initX + (ctx.state.initW - width) : ctx.state.initX;
                const next = layoutManager.clampBoxPosition({ left, top: ctx.state.initY, width, height });
                ctx.box.style.width = `${Math.round(width)}px`;
                ctx.box.style.height = `${Math.round(height)}px`;
                ctx.box.style.left = `${Math.round(next.left)}px`;
                ctx.box.style.top = `${Math.round(next.top)}px`;
                layoutManager.updateLeftPanelLayout();
            }
            shell.resetIdle();
        };

        const finishInteraction = (persist) => {
            // Tear down before saving: saving throws once the extension has been reloaded under the page.
            detachInteractionListeners();
            releaseActivePointer();
            ctx.box?.classList?.remove('fvp-box-interacting');
            if (ctx.state.isDrag || ctx.state.isResize) {
                ctx.state.isDrag = false;
                ctx.state.isResize = false;
                if (persist) layoutManager.persistCurrentBoxLayout();
            }
        };

        const handleBoxInteractionAbort = () => {
            finishInteraction(false);
        };

        const handleBoxPointerEnd = (event) => {
            if ((event.pointerId ?? 'mouse') !== activeBoxPointerId) return;
            finishInteraction(true);
        };

        const destroy = () => {
            finishInteraction(false);
        };

        return {
            beginBoxInteraction,
            handleBoxPointerMove,
            handleBoxPointerEnd,
            destroy
        };
    };
})();
