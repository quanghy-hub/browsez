(() => {
    const ext = globalThis.GestureExtension;
    const quickSearch = (ext.quickSearch = ext.quickSearch || {});

    quickSearch.createEventManager = (handlers) => {
        const {
            onPointerUp,
            onPointerMove,
            onPointerDown,
            onTouchStart,
            onTouchMove,
            onTouchEnd,
            onTouchCancel,
            onSelectionChange,
            onKeyDown,
            onPageShow,
            onScrollOrResize,
            onFocusIn,
            hasVisibleBubble
        } = handlers;

        // Scroll/resize bắn theo từng vùng cuộn lồng nhau: gom về một lần đồng bộ mỗi khung hình,
        // và bỏ qua hoàn toàn khi không có bubble nào đang hiện.
        let scrollFrameId = 0;
        const handleScrollOrResize = () => {
            if (hasVisibleBubble && !hasVisibleBubble()) {
                return;
            }
            if (scrollFrameId) {
                return;
            }
            const run = () => {
                scrollFrameId = 0;
                if (hasVisibleBubble && !hasVisibleBubble()) {
                    return;
                }
                onScrollOrResize?.();
            };
            if (typeof requestAnimationFrame === 'function') {
                scrollFrameId = requestAnimationFrame(run);
            } else {
                run();
            }
        };

        document.addEventListener('pointerup', onPointerUp, true);
        document.addEventListener('pointermove', onPointerMove, true);
        document.addEventListener('pointerdown', onPointerDown, true);
        // Touch tracking only reads the gesture and never cancels it, so listen passively.
        const TOUCH_OPTIONS = { capture: true, passive: true };
        document.addEventListener('touchstart', onTouchStart, TOUCH_OPTIONS);
        document.addEventListener('touchmove', onTouchMove, TOUCH_OPTIONS);
        document.addEventListener('touchend', onTouchEnd, TOUCH_OPTIONS);
        document.addEventListener('touchcancel', onTouchCancel, TOUCH_OPTIONS);
        document.addEventListener('selectionchange', onSelectionChange, true);
        document.addEventListener('keydown', onKeyDown, true);
        if (onFocusIn) {
            document.addEventListener('focusin', onFocusIn, true);
        }
        window.addEventListener('pageshow', onPageShow, true);
        window.addEventListener('scroll', handleScrollOrResize, { capture: true, passive: true });
        window.addEventListener('resize', handleScrollOrResize, { capture: true, passive: true });

        return {
            destroy() {
                if (scrollFrameId && typeof cancelAnimationFrame === 'function') {
                    cancelAnimationFrame(scrollFrameId);
                }
                scrollFrameId = 0;
                document.removeEventListener('pointerup', onPointerUp, true);
                document.removeEventListener('pointermove', onPointerMove, true);
                document.removeEventListener('pointerdown', onPointerDown, true);
                document.removeEventListener('touchstart', onTouchStart, TOUCH_OPTIONS);
                document.removeEventListener('touchmove', onTouchMove, TOUCH_OPTIONS);
                document.removeEventListener('touchend', onTouchEnd, TOUCH_OPTIONS);
                document.removeEventListener('touchcancel', onTouchCancel, TOUCH_OPTIONS);
                document.removeEventListener('selectionchange', onSelectionChange, true);
                document.removeEventListener('keydown', onKeyDown, true);
                if (onFocusIn) {
                    document.removeEventListener('focusin', onFocusIn, true);
                }
                window.removeEventListener('pageshow', onPageShow, true);
                window.removeEventListener('scroll', handleScrollOrResize, { capture: true, passive: true });
                window.removeEventListener('resize', handleScrollOrResize, { capture: true, passive: true });
            }
        };
    };
})();
