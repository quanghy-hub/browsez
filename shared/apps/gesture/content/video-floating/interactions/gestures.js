(() => {
    const ext = globalThis.GestureExtension;
    const videoFloating = (ext.videoFloating = ext.videoFloating || {});
    videoFloating.interactions = videoFloating.interactions || {};

    videoFloating.interactions.createGesturesHandler = (ctx, floatingSession, seekController, uiControls, shell, postToFloatedIframe) => {
        const { clamp, $ } = videoFloating.core.utils;

        const isWrapperToggleBlockedTarget = (target) => {
            const node = target instanceof Element ? target : null;
            if (!node) return false;
            return Boolean(
                node.closest('#fvp-left-panel, #fvp-ctrl, #fvp-res-popup, .fvp-resize-handle, button, input, select, textarea, a, label')
            );
        };

        const setupWrapperGestures = () => {
            const TAP_MOVE_THRESHOLD = 10;
            const POINTER_SWITCH_THRESHOLD = 28;
            const POINTER_SWITCH_DIAGONAL_RATIO = 1.3;

            let wrapperPointerId = null;
            let wrapperStartX = 0;
            let wrapperStartY = 0;
            let wrapperPointerType = '';
            let wrapperMoved = false;
            let wrapperSwitchDir = 0;

            const resetWrapperTap = () => {
                wrapperPointerId = null;
                wrapperPointerType = '';
                wrapperMoved = false;
                wrapperSwitchDir = 0;
            };

            let wheelSeekVideo = null;
            const switchFromWrapper = (dir) => {
                // Any switch invalidates an in-flight wheel-seek base (see onSeek keying below).
                wheelSeekBase = null;
                wheelSeekVideo = null;
                if (ctx.floatedIframe) {
                    postToFloatedIframe?.({ command: dir > 0 ? 'next-video' : 'prev-video' });
                    return;
                }
                if (ctx.curVid) {
                    floatingSession.switchVid(dir);
                }
            };

            let wheelSeekBase = null;
            const wheel = videoFloating.interactions.createWheelGesture({
                onSeek: (offset, isStart) => {
                    if (isStart) wheelSeekBase = null;
                    const iframeState = ctx.floatedIframe ? ctx.iframePlaybackState : null;
                    const duration = iframeState ? iframeState.duration || 0 : ctx.curVid?.duration || 0;
                    // Infinity (live) must not pass: ratio would be 0 and seek to the start.
                    if (!Number.isFinite(duration) || duration <= 0) return;
                    // Key the base to the current target: a switch inside the same wheel gesture
                    // (vertical wheel or touch) must restart from the new video's position.
                    const seekTarget = iframeState ? ctx.floatedIframe : ctx.curVid;
                    if (wheelSeekVideo !== seekTarget) {
                        wheelSeekVideo = seekTarget;
                        wheelSeekBase = null;
                    }
                    if (wheelSeekBase === null) wheelSeekBase = (iframeState ? iframeState.currentTime : ctx.curVid.currentTime) || 0;
                    const nextTime = clamp(wheelSeekBase + offset, 0, duration);
                    const ratio = nextTime / duration;
                    if (!Number.isFinite(ratio)) return;
                    if (iframeState) postToFloatedIframe?.({ command: 'seek-to-ratio', ratio });
                    else ctx.curVid.currentTime = nextTime;
                    seekController.renderSeekPreview(nextTime / duration);
                },
                onSwitch: (dir) => switchFromWrapper(dir)
            });

            const handleWrapperPointerDown = (event) => {
                if (event.button !== undefined && event.button !== 0) return;
                if (isWrapperToggleBlockedTarget(event.target)) return;
                if (ctx.box?.style.display === 'none') return;
                wrapperPointerId = event.pointerId ?? 'mouse';
                wrapperStartX = event.clientX ?? 0;
                wrapperStartY = event.clientY ?? 0;
                wrapperPointerType = event.pointerType || 'mouse';
                wrapperMoved = false;
                wrapperSwitchDir = 0;
            };

            const handleWrapperPointerMove = (event) => {
                if ((event.pointerId ?? 'mouse') !== wrapperPointerId) return;
                const dx = (event.clientX ?? 0) - wrapperStartX;
                const dy = (event.clientY ?? 0) - wrapperStartY;
                const absDx = Math.abs(dx);
                const absDy = Math.abs(dy);
                if (!wrapperMoved && Math.hypot(dx, dy) >= TAP_MOVE_THRESHOLD) {
                    wrapperMoved = true;
                }
                if (wrapperPointerType !== 'mouse' || wrapperSwitchDir) return;
                if (absDy < POINTER_SWITCH_THRESHOLD || absDy / (absDx + 1) < POINTER_SWITCH_DIAGONAL_RATIO) return;
                wrapperSwitchDir = dy < 0 ? 1 : -1;
                if (event.cancelable) event.preventDefault();
                event.stopPropagation();
            };

            const handleWrapperPointerEnd = (event) => {
                if ((event.pointerId ?? 'mouse') !== wrapperPointerId) return;
                const switchDir = wrapperSwitchDir;
                const shouldToggle =
                    !wrapperMoved &&
                    !switchDir &&
                    !ctx.state.isDrag &&
                    !ctx.state.isResize &&
                    !ctx.state.isSeeking &&
                    !ctx.state.seekDragActive &&
                    !isWrapperToggleBlockedTarget(event.target);
                resetWrapperTap();
                if (switchDir) {
                    switchFromWrapper(switchDir);
                    if (event.cancelable) event.preventDefault();
                    event.stopPropagation();
                    return;
                }
                if (!shouldToggle) return;
                uiControls.togglePlayback();
                if (event.cancelable) event.preventDefault();
                event.stopPropagation();
            };

            const handleWrapperPointerCancel = (event) => {
                if ((event.pointerId ?? 'mouse') !== wrapperPointerId) return;
                resetWrapperTap();
            };

            const handleWrapperWheel = (event) => {
                if (ctx.box?.style.display === 'none') return;
                if (isWrapperToggleBlockedTarget(event.target)) return;
                if (event.cancelable) event.preventDefault();
                event.stopPropagation();
                event.stopImmediatePropagation?.();
                wheel.handle(event);
            };

            const wrapperEl = $('fvp-wrapper');
            wrapperEl.addEventListener('pointerdown', handleWrapperPointerDown, true);
            wrapperEl.addEventListener('pointermove', handleWrapperPointerMove, true);
            wrapperEl.addEventListener('pointerup', handleWrapperPointerEnd, true);
            wrapperEl.addEventListener('pointercancel', handleWrapperPointerCancel, true);
            wrapperEl.addEventListener('wheel', handleWrapperWheel, { capture: true, passive: false });
            ctx.cleanup.push(() => {
                wrapperEl.removeEventListener('pointerdown', handleWrapperPointerDown, true);
                wrapperEl.removeEventListener('pointermove', handleWrapperPointerMove, true);
                wrapperEl.removeEventListener('pointerup', handleWrapperPointerEnd, true);
                wrapperEl.removeEventListener('pointercancel', handleWrapperPointerCancel, true);
                wrapperEl.removeEventListener('wheel', handleWrapperWheel, { capture: true, passive: false });
                wheel.destroy();
            });
        };

        return {
            setupWrapperGestures
        };
    };
})();
