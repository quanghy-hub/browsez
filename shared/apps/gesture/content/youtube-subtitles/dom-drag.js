        makeContainerDraggable(container, persistSettings) {
            if (container.dataset.extDragMounted === 'true') {
                return;
            }
            container.dataset.extDragMounted = 'true';
            // Bàn phím cũng kéo được khung: focus được + mũi tên di chuyển và lưu như thả chuột.
            container.tabIndex = 0;
            container.setAttribute?.('tabindex', '0');
            container.setAttribute?.('aria-label', 'Khung phụ đề dịch: dùng phím mũi tên để di chuyển');

            let rafId = null;
            let pending = null;
            let destroyed = false;

            const applyPosition = (left, top, { dragging = true } = {}) => {
                // Luôn đặt theo cạnh trái/trên: vị trí lưu lại khôi phục đúng chỗ, không lật hay giật nửa khung.
                const nextLeft = Math.max(0, Math.min(left, window.innerWidth - (container.offsetWidth || 0)));
                const nextTop = Math.max(0, Math.min(top, window.innerHeight - (container.offsetHeight || 0)));
                const styles = {
                    left: `${nextLeft}px`,
                    right: 'auto',
                    top: `${nextTop}px`,
                    bottom: 'auto',
                    transform: 'none'
                };
                for (const [property, value] of Object.entries(styles)) {
                    if (container.style[property] !== value) {
                        container.style[property] = value;
                    }
                }
                if (dragging) {
                    container.classList.add('yt-sub-dragging');
                }
                container.dataset.dragLeft = String(nextLeft);
                container.dataset.dragTop = String(nextTop);
                return { left: nextLeft, top: nextTop };
            };

            const flushPending = () => {
                if (rafId !== null) {
                    const id = rafId;
                    rafId = null;
                    if (typeof cancelAnimationFrame === 'function') {
                        try {
                            cancelAnimationFrame(id);
                        } catch {
                            /* ignore */
                        }
                    }
                }
                if (pending) {
                    const next = pending;
                    pending = null;
                    applyPosition(next.left, next.top);
                }
            };

            // Gom nhiều pointermove trong một frame: chỉ áp dụng vị trí mới nhất khi vẽ.
            const schedulePosition = (left, top) => {
                pending = { left, top };
                if (destroyed || rafId !== null) {
                    return;
                }
                if (typeof requestAnimationFrame !== 'function') {
                    const next = pending;
                    pending = null;
                    applyPosition(next.left, next.top);
                    return;
                }
                rafId = requestAnimationFrame(() => {
                    rafId = null;
                    const next = pending;
                    pending = null;
                    if (next && !destroyed) {
                        applyPosition(next.left, next.top);
                    }
                });
            };

            const persistCurrentPosition = () => {
                if (!container.dataset.dragLeft || !container.dataset.dragTop || typeof persistSettings !== 'function') {
                    return;
                }
                try {
                    const result = persistSettings({
                        containerPosition: {
                            x: `${container.dataset.dragLeft}px`,
                            y: `${container.dataset.dragTop}px`
                        },
                        containerAlignment: 'left',
                        // Đã kéo tay (chuột hay phím): giữ đúng chỗ người dùng đặt, không bám theo player nữa.
                        containerPinned: true
                    });
                    if (result && typeof result.catch === 'function') {
                        result.catch(() => {});
                    }
                } catch {
                    /* ignore */
                }
            };

            const onKeyDown = (event) => {
                const step = event.shiftKey ? 1 : 10;
                let deltaX = 0;
                let deltaY = 0;
                if (event.key === 'ArrowLeft') deltaX = -step;
                else if (event.key === 'ArrowRight') deltaX = step;
                else if (event.key === 'ArrowUp') deltaY = -step;
                else if (event.key === 'ArrowDown') deltaY = step;
                else return;
                event.preventDefault?.();
                event.stopPropagation?.();
                flushPending();
                const rect = container.getBoundingClientRect?.();
                const storedLeft = Number(container.dataset.dragLeft);
                const storedTop = Number(container.dataset.dragTop);
                const baseLeft = Number.isFinite(storedLeft) && container.dataset.dragLeft ? storedLeft : rect?.left || 0;
                const baseTop = Number.isFinite(storedTop) && container.dataset.dragTop ? storedTop : rect?.top || 0;
                applyPosition(baseLeft + deltaX, baseTop + deltaY, { dragging: false });
                container.classList.remove('yt-sub-dragging');
                persistCurrentPosition();
            };
            container.addEventListener('keydown', onKeyDown);

            const unbindDrag = floating.bindDragBehavior({
                target: container,
                threshold: 3,
                shouldStart: (event) => !event.target?.closest?.(`[${CONTROL_ATTRIBUTE}]`),
                getInitialPosition: () => {
                    const rect = container.getBoundingClientRect();
                    return { left: rect.left, top: rect.top };
                },
                onMove: ({ event, deltaX, deltaY, origin }) => {
                    if (window.getSelection()?.toString()) {
                        return;
                    }
                    event.preventDefault?.();
                    schedulePosition(origin.left + deltaX, origin.top + deltaY);
                },
                onDragEnd: () => {
                    flushPending();
                    container.classList.remove('yt-sub-dragging');
                    persistCurrentPosition();
                }
            });

            const cleanup = () => {
                if (destroyed) return;
                destroyed = true;
                if (rafId !== null && typeof cancelAnimationFrame === 'function') {
                    try {
                        cancelAnimationFrame(rafId);
                    } catch {
                        /* ignore */
                    }
                }
                rafId = null;
                pending = null;
                if (typeof unbindDrag === 'function') {
                    try {
                        unbindDrag();
                    } catch {
                        /* ignore */
                    }
                }
                if (typeof container.removeEventListener === 'function') {
                    container.removeEventListener('keydown', onKeyDown);
                }
                if (container.__extCleanupDrag === cleanup) {
                    container.__extCleanupDrag = null;
                }
            };
            container.__extCleanupDrag = cleanup;
            return cleanup;
        }
    };
})();
