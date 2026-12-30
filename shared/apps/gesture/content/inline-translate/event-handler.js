(() => {
    const ext = globalThis.GestureExtension;
    const inlineTranslate = (ext.inlineTranslate = ext.inlineTranslate || {});
    const touch = ext.shared.touchCore;
    const THREE_TOUCH_TRANSLATE_MS = 550;
    const VIDEO_ZONE_SELECTOR = 'video, .html5-video-player, .jwplayer, .vjs-tech, .plyr, .flowplayer';

    inlineTranslate.createEventHandler = (deps) => {
        const { dom, getSettings, editableSelectionManager, blockTranslationManager } = deps;

        let lastPointer = { x: 0, y: 0 };
        let startX = null;
        let startY = null;
        let startTime = 0;
        let startTarget = null;
        let threeTouchTimer = 0;
        let syncFrame = 0;

        const resetSwipeState = () => {
            startX = null;
            startY = null;
            startTime = 0;
            startTarget = null;
        };

        const onMouseMove = (event) => {
            if (getSettings().enabled === false) return;
            const point = touch.getPrimaryPoint(event);
            if (point) lastPointer = point;
        };

        const getHotkeyPoint = () => {
            if (lastPointer.x || lastPointer.y) return lastPointer;
            const selection = window.getSelection?.();
            if (selection && selection.rangeCount) {
                try {
                    const rect = selection.getRangeAt(0).getBoundingClientRect();
                    if (rect && (rect.width || rect.height)) {
                        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
                    }
                } catch (_e) {
                    void _e;
                }
            }
            return { x: window.innerWidth / 2, y: window.innerHeight / 2 };
        };

        const onKeyDown = (event) => {
            if (event.key === 'Escape') {
                editableSelectionManager.hideEditableSelectionPanel();
                return;
            }

            const settings = getSettings();
            if (settings.enabled === false) return;
            // Holding the key would otherwise toggle the translation on and off with every repeat.
            if (!settings.hotkeyEnabled || event.repeat || event.isComposing) {
                return;
            }

            const activeElement = document.activeElement;
            if (
                activeElement instanceof HTMLElement &&
                (activeElement.tagName === 'INPUT' || activeElement.tagName === 'TEXTAREA' || activeElement.isContentEditable)
            ) {
                return;
            }

            const hotkey = settings.hotkey;
            const isCtrlD =
                hotkey === 'ctrl+d' &&
                event.ctrlKey &&
                !event.altKey &&
                !event.metaKey &&
                !event.shiftKey &&
                (event.code === 'KeyD' || String(event.key || '').toLowerCase() === 'd');
            const isF2 =
                hotkey === 'f2' &&
                !event.ctrlKey &&
                !event.altKey &&
                !event.metaKey &&
                !event.shiftKey &&
                (event.code === 'F2' || event.key === 'F2');
            const matches = isCtrlD || isF2;

            if (!matches) {
                return;
            }

            event.preventDefault();
            const point = getHotkeyPoint();
            blockTranslationManager.toggleTranslationAtPoint(point.x, point.y);
        };

        const onSelectionChange = () => {
            if (getSettings().enabled === false) return;
            editableSelectionManager.scheduleEditableSelectionEvaluation();
        };

        const onPointerDown = (event) => {
            if (!dom.isEventInsideEditableSelectionPanel(event)) {
                editableSelectionManager.hideEditableSelectionPanel();
            }
        };

        const onMouseDown = (event) => {
            if (getSettings().enabled === false) return;
            const point = touch.getPrimaryPoint(event);
            if (point) lastPointer = point;
        };

        const onMouseUp = () => {
            if (getSettings().enabled === false) return;
            editableSelectionManager.scheduleEditableSelectionEvaluation();
        };

        const onKeyUp = () => {
            if (getSettings().enabled === false) return;
            editableSelectionManager.scheduleEditableSelectionEvaluation();
        };

        // Scroll fires many times per frame; follow the selection once per frame.
        // Chỉ hẹn rAF khi đang có panel selection mở: trang không có selection
        // thì mỗi scroll frame vẫn tốn một rAF vô ích.
        const onScrollOrResize = () => {
            if (getSettings().enabled === false) return;
            if (editableSelectionManager.hasEditableSelectionSnapshot?.() === false) return;
            if (syncFrame) return;
            syncFrame = window.requestAnimationFrame(() => {
                syncFrame = 0;
                editableSelectionManager.syncEditableSelectionPanel();
            });
        };

        const clearThreeTouchTimer = () => {
            window.clearTimeout(threeTouchTimer);
            threeTouchTimer = 0;
        };

        const onTouchMove = () => {
            clearThreeTouchTimer();
        };

        const onTouchStart = (event) => {
            clearThreeTouchTimer();
            const settings = getSettings();
            if (settings.enabled === false) {
                resetSwipeState();
                return;
            }
            if (event.touches && event.touches.length === 3) {
                resetSwipeState();
                const points = [...event.touches];
                const x = points.reduce((sum, point) => sum + point.clientX, 0) / points.length;
                const y = points.reduce((sum, point) => sum + point.clientY, 0) / points.length;
                if (!dom.isInVideoZone(x, y)) {
                    threeTouchTimer = window.setTimeout(() => {
                        threeTouchTimer = 0;
                        if (getSettings().enabled !== false) blockTranslationManager.toggleTranslationAtPoint(x, y);
                    }, THREE_TOUCH_TRANSLATE_MS);
                }
                return;
            }

            if (!event.touches || event.touches.length !== 1) {
                resetSwipeState();
                return;
            }
            if (!settings.swipeEnabled) {
                return;
            }
            const point = touch.getPrimaryPoint(event);
            if (!point) {
                resetSwipeState();
                return;
            }
            startX = point.x;
            startY = point.y;
            startTime = Date.now();
            startTarget = event.target || null;
        };

        const isStartedInVideo = (target, x, y) => {
            if (target?.closest?.(VIDEO_ZONE_SELECTOR)) return true;
            return dom.isInVideoZone(x, y);
        };

        // Chỉ đánh giá lại selection editable khi chạm kết thúc trong ô editable
        // hoặc đang có selection — hẹn timer sau mọi touchend là lãng phí trên trang thường.
        const shouldEvaluateEditableSelection = () => {
            try {
                const selection = window.getSelection?.();
                if (selection && !selection.isCollapsed && selection.toString().trim()) return true;
            } catch {
                // Selection API không khả dụng: rơi xuống kiểm tra activeElement.
            }
            const active = document.activeElement;
            return Boolean(active && (active.isContentEditable || active.tagName === 'INPUT' || active.tagName === 'TEXTAREA'));
        };

        const onTouchEnd = (event) => {
            clearThreeTouchTimer();
            const settings = getSettings();
            if (settings.enabled === false) {
                resetSwipeState();
                return;
            }
            const elapsed = Date.now() - startTime;
            if (!settings.swipeEnabled || typeof startX !== 'number' || typeof startY !== 'number' || elapsed > settings.swipeMaxDurationMs) {
                resetSwipeState();
                if (shouldEvaluateEditableSelection()) editableSelectionManager.scheduleEditableSelectionEvaluation(80);
                return;
            }

            const changedTouch = event.changedTouches?.[0];
            const point = changedTouch ? { x: changedTouch.clientX, y: changedTouch.clientY } : touch.getPrimaryPoint(event);
            if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
                resetSwipeState();
                return;
            }
            const endX = point.x;
            const endY = point.y;
            const swipeStartX = startX;
            const swipeStartY = startY;
            const swipeStartTarget = startTarget;

            const deltaX = endX - swipeStartX;
            const deltaY = endY - swipeStartY;
            resetSwipeState();

            const validDirection =
                settings.swipeDir === 'both' ||
                (settings.swipeDir === 'right' && deltaX > 0) ||
                (settings.swipeDir === 'left' && deltaX < 0);

            // Kiểm tra vùng video trễ sau khi đã khớp ngưỡng vuốt ngang: chạm/cuộn dọc thường
            // không phải gọi querySelectorAll/getBoundingClientRect/elementsFromPoint ở touchstart.
            if (Math.abs(deltaX) > settings.swipePx && Math.abs(deltaY) < Math.abs(deltaX) * settings.swipeSlopeMax && validDirection) {
                if (!isStartedInVideo(swipeStartTarget, swipeStartX, swipeStartY) && !dom.isInVideoZone(endX, endY)) {
                    blockTranslationManager.toggleTranslationAtPoint(endX - deltaX / 2, endY - deltaY / 2);
                }
            }

            if (shouldEvaluateEditableSelection()) editableSelectionManager.scheduleEditableSelectionEvaluation(80);
        };

        const onTouchCancel = () => {
            clearThreeTouchTimer();
            resetSwipeState();
        };

        const install = () => {
            document.addEventListener('mousemove', onMouseMove, { passive: true });
            window.addEventListener('mousedown', onMouseDown, true);
            window.addEventListener('mouseup', onMouseUp, true);
            document.addEventListener('keydown', onKeyDown, true);
            document.addEventListener('keyup', onKeyUp, true);
            document.addEventListener('pointerdown', onPointerDown, true);
            document.addEventListener('selectionchange', onSelectionChange, true);
            // Passive: a blocking touchstart on the document would delay the start of every scroll on mobile.
            document.addEventListener('touchstart', onTouchStart, { passive: true });
            document.addEventListener('touchmove', onTouchMove, { passive: true });
            document.addEventListener('touchend', onTouchEnd, { passive: true });
            document.addEventListener('touchcancel', onTouchCancel, { passive: true });
            window.addEventListener('scroll', onScrollOrResize, { capture: true, passive: true });
            window.addEventListener('resize', onScrollOrResize, { capture: true, passive: true });

            return () => {
                clearThreeTouchTimer();
                window.cancelAnimationFrame(syncFrame);
                syncFrame = 0;
                document.removeEventListener('mousemove', onMouseMove, { passive: true });
                window.removeEventListener('mousedown', onMouseDown, true);
                window.removeEventListener('mouseup', onMouseUp, true);
                document.removeEventListener('keydown', onKeyDown, true);
                document.removeEventListener('keyup', onKeyUp, true);
                document.removeEventListener('pointerdown', onPointerDown, true);
                document.removeEventListener('selectionchange', onSelectionChange, true);
                document.removeEventListener('touchstart', onTouchStart, { passive: true });
                document.removeEventListener('touchmove', onTouchMove, { passive: true });
                document.removeEventListener('touchend', onTouchEnd, { passive: true });
                document.removeEventListener('touchcancel', onTouchCancel, { passive: true });
                window.removeEventListener('scroll', onScrollOrResize, { capture: true, passive: true });
                window.removeEventListener('resize', onScrollOrResize, { capture: true, passive: true });
            };
        };

        return { install };
    };
})();
