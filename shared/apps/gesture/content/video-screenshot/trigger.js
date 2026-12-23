(() => {
    const ext = globalThis.GestureExtension;
    const videoScreenshot = (ext.videoScreenshot = ext.videoScreenshot || {});
    const floating = ext.shared.floatingCore;

    videoScreenshot.createTrigger = (ctx, captureVideo) => {
        const { CONFIG, ICON, getDefaultTriggerPosition } = videoScreenshot;

        let triggerRef = null;
        let removeDragBinding = () => {};
        let suppressCount = 0;
        let userDragged = false;
        let destroyed = false;
        const isSuppressed = () => suppressCount > 0;
        let moveFrameId = 0;
        let pendingMove = null;
        // Title suy từ CONFIG một lần để đổi phím tắt không làm lệch nhãn.
        const shortcutLabel = String(CONFIG.shortcutKey || 's').toLowerCase();

        const posStorage = floating.createPositionStorage('gesture_video_screenshot_trigger_pos_v1', getDefaultTriggerPosition());

        const ensureTrigger = () => {
            if (destroyed) {
                return triggerRef;
            }
            if (triggerRef) {
                return triggerRef;
            }

            triggerRef = floating.createActionButton({
                className: 'gesture-video-screenshot-trigger',
                htmlContent: ICON,
                title: `Chụp màn hình video (${shortcutLabel.toUpperCase()})`,
                ariaLabel: 'Chụp màn hình video',
                hidden: true,
                position: 'fixed',
                zIndex: '2147483646'
            });
            triggerRef.element.style.touchAction = 'none';

            removeDragBinding = floating.bindDragBehavior({
                target: triggerRef.element,
                threshold: 4,
                getInitialPosition: () => ({
                    left: triggerRef.element.getBoundingClientRect().left,
                    top: triggerRef.element.getBoundingClientRect().top
                }),
                onMove: ({ event, deltaX, deltaY, origin }) => {
                    floating.stopFloatingEvent(event);
                    userDragged = true;
                    // Coalesce clamp+setPosition: chỉ áp dụng di chuyển mới nhất, tối đa một lần/frame.
                    pendingMove = { deltaX, deltaY, origin };
                    if (moveFrameId) return;
                    const apply = () => {
                        moveFrameId = 0;
                        const latest = pendingMove;
                        pendingMove = null;
                        if (!latest || destroyed || !triggerRef) return;
                        const next = floating.clampFixedPosition({
                            left: latest.origin.left + latest.deltaX,
                            top: latest.origin.top + latest.deltaY,
                            width: CONFIG.triggerSize,
                            height: CONFIG.triggerSize,
                            margin: CONFIG.triggerMargin
                        });
                        triggerRef.setPosition(next.left, next.top);
                        triggerRef.element.classList.add('is-dragging');
                    };
                    if (typeof requestAnimationFrame === 'function') {
                        moveFrameId = requestAnimationFrame(apply);
                    } else {
                        apply();
                    }
                },
                onDragEnd: () => {
                    if (moveFrameId && typeof cancelAnimationFrame === 'function') {
                        cancelAnimationFrame(moveFrameId);
                        moveFrameId = 0;
                    }
                    if (pendingMove && !destroyed && triggerRef) {
                        const latest = pendingMove;
                        pendingMove = null;
                        const next = floating.clampFixedPosition({
                            left: latest.origin.left + latest.deltaX,
                            top: latest.origin.top + latest.deltaY,
                            width: CONFIG.triggerSize,
                            height: CONFIG.triggerSize,
                            margin: CONFIG.triggerMargin
                        });
                        triggerRef.setPosition(next.left, next.top);
                    }
                    triggerRef.element.classList.remove('is-dragging');
                    const rect = triggerRef.element.getBoundingClientRect();
                    posStorage.save(rect.left, rect.top);
                },
                onClick: ({ event }) => {
                    floating.stopFloatingEvent(event);
                    syncTrigger();
                    if (destroyed || isSuppressed() || !ctx.isFeatureEnabled()) {
                        return;
                    }
                    captureVideo.captureActiveVideo();
                }
            });

            triggerRef.element.addEventListener(
                'pointerdown',
                (event) => {
                    floating.stopFloatingEvent(event);
                },
                true
            );

            posStorage
                .load()
                .then(({ left, top }) => {
                    if (destroyed || userDragged || !triggerRef) {
                        return;
                    }
                    const pos = floating.clampFixedPosition({
                        left,
                        top,
                        width: CONFIG.triggerSize,
                        height: CONFIG.triggerSize,
                        margin: CONFIG.triggerMargin
                    });
                    triggerRef.setPosition(pos.left, pos.top);
                })
                .catch(() => {});

            return triggerRef;
        };

        const syncTrigger = () => {
            if (destroyed) return;
            const hasVideo = !!captureVideo.findActiveVideo();
            // Chỉ tạo DOM nút khi thực sự cần hiển thị: disabled/không video/suppressed không tạo.
            if (!isSuppressed() && ctx.isFeatureEnabled() && hasVideo) {
                ensureTrigger()?.show('inline-flex');
            } else {
                triggerRef?.hide();
            }
        };

        const setSuppressed = (value) => {
            if (destroyed) return;
            const wasSuppressed = isSuppressed();
            if (value) {
                suppressCount += 1;
            } else if (suppressCount > 0) {
                suppressCount -= 1;
            }
            if (wasSuppressed !== isSuppressed()) {
                syncTrigger();
            }
        };

        const destroy = () => {
            destroyed = true;
            if (moveFrameId && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(moveFrameId);
            moveFrameId = 0;
            pendingMove = null;
            removeDragBinding();
            triggerRef?.destroy();
            triggerRef = null;
        };

        return {
            ensureTrigger,
            syncTrigger,
            setSuppressed,
            destroy
        };
    };
})();
