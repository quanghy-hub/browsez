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
            onScrollOrResize
        } = handlers;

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
        window.addEventListener('pageshow', onPageShow, true);
        window.addEventListener('scroll', onScrollOrResize, true);
        window.addEventListener('resize', onScrollOrResize, true);

        return {
            destroy() {
                document.removeEventListener('pointerup', onPointerUp, true);
                document.removeEventListener('pointermove', onPointerMove, true);
                document.removeEventListener('pointerdown', onPointerDown, true);
                document.removeEventListener('touchstart', onTouchStart, TOUCH_OPTIONS);
                document.removeEventListener('touchmove', onTouchMove, TOUCH_OPTIONS);
                document.removeEventListener('touchend', onTouchEnd, TOUCH_OPTIONS);
                document.removeEventListener('touchcancel', onTouchCancel, TOUCH_OPTIONS);
                document.removeEventListener('selectionchange', onSelectionChange, true);
                document.removeEventListener('keydown', onKeyDown, true);
                window.removeEventListener('pageshow', onPageShow, true);
                window.removeEventListener('scroll', onScrollOrResize, true);
                window.removeEventListener('resize', onScrollOrResize, true);
            }
        };
    };
})();
