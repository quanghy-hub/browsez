(() => {
    const ext = globalThis.GestureExtension;
    ext.shared = ext.shared || {};
    const utils = ext.shared.floatingUtils;

    ext.shared.floatingBehavior = {
        bindDragBehavior: ({ target, threshold = 6, getInitialPosition, onMove, onClick, onDragEnd, shouldStart }) => {
            if (!target || typeof target.addEventListener !== 'function' || typeof target.removeEventListener !== 'function') {
                return () => {};
            }

            let pointerId = null;
            let startX = 0;
            let startY = 0;
            let dragging = false;
            let origin = { left: 0, top: 0 };

            const reset = () => {
                if (pointerId !== null) {
                    try {
                        if (typeof target.releasePointerCapture === 'function' && target.hasPointerCapture?.(pointerId)) {
                            target.releasePointerCapture(pointerId);
                        }
                    } catch {
                        /* ignore */
                    }
                }
                window.removeEventListener('pointermove', onPointerMove, true);
                window.removeEventListener('pointerup', onPointerUp, true);
                window.removeEventListener('pointercancel', onPointerCancel, true);
                pointerId = null;
                dragging = false;
            };

            const onPointerMove = (event) => {
                if (event.pointerId !== pointerId) return;
                // Firefox emits stray pointermove events with buttons=0 (and clientX/Y 0) during a drag;
                // using them would jump the icon to the corner.
                if (event.buttons === 0) return;
                const deltaX = event.clientX - startX;
                const deltaY = event.clientY - startY;
                if (!dragging && Math.hypot(deltaX, deltaY) >= threshold) {
                    dragging = true;
                }
                if (!dragging) return;
                onMove?.({ event, deltaX, deltaY, origin });
            };

            const onPointerUp = (event) => {
                if (event.pointerId !== pointerId) return;
                const wasDragging = dragging;
                reset();
                if (wasDragging) {
                    onDragEnd?.({ event, origin });
                } else {
                    onClick?.({ event, origin });
                }
            };

            const onPointerCancel = (event) => {
                if (event.pointerId !== pointerId) return;
                reset();
            };

            // Click chuột/cảm ứng đã được xử lý ở pointerup phía trên; click phát sinh từ bàn phím
            // (Enter/Space trên <button>), trợ lý tiếp cận hoặc gọi .click() có detail === 0 và không
            // bao giờ tới pointerup, nên nhận thêm ở đây. Click từ phần tử con (vd. nút trong khung kéo)
            // thuộc về nút con, không phải onClick của khung.
            const onNativeClick = (event) => {
                if (!onClick || event.detail !== 0 || (event.target && event.target !== target)) return;
                try {
                    origin = getInitialPosition?.() || origin;
                } catch {
                    /* giữ origin cũ */
                }
                onClick({ event, origin });
            };

            const onPointerDown = (event) => {
                if (event.button !== 0) return;
                // Nút con của khung (vd. bật/tắt đọc phụ đề): bắt pointer ở đây sẽ nuốt luôn sự kiện click của nút.
                if (shouldStart && !shouldStart(event)) return;
                pointerId = event.pointerId;
                startX = event.clientX;
                startY = event.clientY;
                origin = getInitialPosition?.() || { left: 0, top: 0 };
                dragging = false;
                try {
                    if (typeof target.setPointerCapture === 'function') {
                        target.setPointerCapture(event.pointerId);
                    }
                } catch {
                    // Pointer capture is optional on some embedded surfaces.
                }
                window.addEventListener('pointermove', onPointerMove, true);
                window.addEventListener('pointerup', onPointerUp, true);
                window.addEventListener('pointercancel', onPointerCancel, true);
            };

            target.addEventListener('pointerdown', onPointerDown, true);
            target.addEventListener('pointermove', onPointerMove, true);
            target.addEventListener('pointerup', onPointerUp, true);
            target.addEventListener('pointercancel', onPointerCancel, true);
            target.addEventListener('click', onNativeClick);

            return () => {
                reset();
                target.removeEventListener('pointerdown', onPointerDown, true);
                target.removeEventListener('pointermove', onPointerMove, true);
                target.removeEventListener('pointerup', onPointerUp, true);
                target.removeEventListener('pointercancel', onPointerCancel, true);
                target.removeEventListener('click', onNativeClick);
            };
        },
        bindOutsideClickGuard: ({ isOpen, containsTarget, onOutside, eventName = 'pointerdown', capture = true }) => {
            const handler = (event) => {
                if (!isOpen?.()) return;
                const path = event.composedPath?.() || [event.target];
                if (path.some((t) => utils.isNodeLike(t) && containsTarget?.(t))) return;
                onOutside?.(event);
            };
            document.addEventListener(eventName, handler, capture);
            return () => document.removeEventListener(eventName, handler, capture);
        }
    };
})();
