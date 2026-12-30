(() => {
    const ext = globalThis.GestureExtension;
    const videoFloating = (ext.videoFloating = ext.videoFloating || {});
    videoFloating.interactions = videoFloating.interactions || {};

    videoFloating.interactions.createTouchSwipeSeek = (targetFinder, noticeUI) => {
        // Primitive detail: object details cross Firefox Xray boundaries badly.
        const emitTouchSwitchVideo = (dir) => {
            if (!dir) return;
            window.dispatchEvent(
                new CustomEvent(videoFloating.core.config.TOUCH_SWITCH_VIDEO_EVENT || 'fvp-touch-switch-video', { detail: dir })
            );
        };

        // touchstart is registered passive, so it only stops propagation; cancelling is reserved for
        // touchmove/touchend, where a horizontal seek or switch really needs to suppress scrolling.
        const stopTouchEventForFloating = (event, { cancel = true } = {}) => {
            if (cancel && event.cancelable) event.preventDefault();
            event.stopPropagation();
            event.stopImmediatePropagation?.();
        };

        const swipe = {
            active: false,
            video: null,
            bridge: null,
            startedInsideFloatingBox: false,
            startX: 0,
            startY: 0,
            startTime: 0,
            lastUpdate: 0,
            lastDelta: 0,
            cancelled: false,
            gesture: '',
            allowVerticalSwitch: false,
            pendingSwitchDir: 0,
            horizontalSeek: false
        };

        // Vertical "switch video" swipes are only for the floating box, or for an iframe that is
        // itself floated — never for a normal embedded player that the page scrolls past.
        const canSwitchVertically = (startedInsideFloatingBox) =>
            startedInsideFloatingBox || (window !== window.top && !!document.documentElement?.classList?.contains('fvp-iframe-floating'));

        const isPointInsideRect = (point, rect) =>
            !!rect &&
            point.clientX >= rect.left &&
            point.clientX <= rect.right &&
            point.clientY >= rect.top &&
            point.clientY <= rect.bottom;

        const resetSwipe = () => {
            detachMoveEnd();
            swipe.active = false;
            swipe.cancelled = false;
            swipe.video = null;
            swipe.bridge = null;
            swipe.startedInsideFloatingBox = false;
            swipe.lastDelta = 0;
            swipe.gesture = '';
            swipe.allowVerticalSwitch = false;
            swipe.pendingSwitchDir = 0;
            swipe.horizontalSeek = false;
        };

        const START_OPTIONS = { capture: true, passive: true };
        const MOVE_END_OPTIONS = { capture: true, passive: false };
        let moveEndAttached = false;

        // touchmove/touchend must be non-passive to cancel scrolling during a seek, so they attach
        // lazily only while a swipe is active instead of sitting on every page permanently.
        const attachMoveEnd = () => {
            if (moveEndAttached) return;
            moveEndAttached = true;
            document.addEventListener('touchmove', onTouchMove, MOVE_END_OPTIONS);
            document.addEventListener('touchend', onTouchEnd, MOVE_END_OPTIONS);
        };

        const detachMoveEnd = () => {
            if (!moveEndAttached) return;
            moveEndAttached = false;
            document.removeEventListener('touchmove', onTouchMove, MOVE_END_OPTIONS);
            document.removeEventListener('touchend', onTouchEnd, MOVE_END_OPTIONS);
        };

        const onTouchStart = (event) => {
            if (!videoFloating.core.config.isFeatureEnabled()) return;
            resetSwipe();
            const point = event.touches?.length === 1 ? event.touches[0] : null;
            if (!point) return;
            try {
                const floatingBox = videoFloating.core.utils.$('fvp-container');
                const isFloatingBoxVisible = !!(floatingBox && floatingBox.style.display !== 'none');
                const floatingBoxRect = isFloatingBoxVisible ? videoFloating.core.utils.getRect(floatingBox) : null;
                const startedInsideFloatingBox = !!(
                    floatingBoxRect &&
                    point.clientX >= floatingBoxRect.left &&
                    point.clientX <= floatingBoxRect.right &&
                    point.clientY >= floatingBoxRect.top &&
                    point.clientY <= floatingBoxRect.bottom
                );
                if (startedInsideFloatingBox && targetFinder.isFloatingGestureBlockedTarget(event.target)) return;
                if (!startedInsideFloatingBox && videoFloating.core.config.isBackgroundSeekExcluded()) return;

                const hasDirectMedia = startedInsideFloatingBox
                    ? true
                    : (videoFloating.core.utils.hasDirectMedia?.() ?? true);
                if (!startedInsideFloatingBox && !hasDirectMedia) return;

                const wrapper = startedInsideFloatingBox ? videoFloating.core.utils.$('fvp-wrapper') : null;
                const wrapperRect = wrapper ? videoFloating.core.utils.getRect(wrapper) : null;
                let video =
                    startedInsideFloatingBox && wrapperRect?.width && wrapperRect?.height
                        ? targetFinder.getFloatingActiveVideo(wrapper)
                        : targetFinder.getVideoAtPoint(point.clientX, point.clientY);

                if (!video && !startedInsideFloatingBox) {
                    const hasPlayingMedia = videoFloating.core.utils.hasPlayingDirectMedia?.() ?? true;
                    const activeMedia = hasPlayingMedia ? targetFinder.getVideo() : null;
                    if (activeMedia) {
                        const isAudio = activeMedia.tagName === 'AUDIO';
                        const isYtMusic = location.hostname.includes('music.youtube.com');
                        const isPlaying = !activeMedia.paused && activeMedia.currentTime > 0;
                        // Audio / YouTube Music have no visual target, so swipe-anywhere is the intended UX,
                        // but only while it plays (a paused element must not hijack carousel swipes). A video
                        // only counts when the finger is on it.
                        if (
                            (isPlaying && (isAudio || isYtMusic)) ||
                            (isPlaying && isPointInsideRect(point, videoFloating.core.utils.getRect(activeMedia)))
                        ) {
                            video = activeMedia;
                        }
                    }
                }

                if (!video && startedInsideFloatingBox) {
                    const bridge = targetFinder.getFloatedIframeSeekBridge?.();
                    if (bridge && Number.isFinite(bridge.getDuration()) && bridge.getDuration() > 0) {
                        const guardRect = wrapperRect?.width && wrapperRect?.height ? wrapperRect : floatingBoxRect;
                        if (guardRect && point.clientY > guardRect.bottom - 60) return;
                        stopTouchEventForFloating(event, { cancel: false });
                        Object.assign(swipe, {
                            bridge,
                            video: null,
                            active: true,
                            startedInsideFloatingBox,
                            startX: point.clientX,
                            startY: point.clientY,
                            startTime: bridge.getCurrentTime() || 0,
                            lastUpdate: performance.now(),
                            allowVerticalSwitch: canSwitchVertically(startedInsideFloatingBox)
                        });
                        attachMoveEnd();
                        return;
                    }
                }

                if (!video?.isConnected || !Number.isFinite(video.duration) || video.duration <= 0) return;
                const rect =
                    startedInsideFloatingBox && wrapperRect?.width && wrapperRect?.height
                        ? wrapperRect
                        : videoFloating.core.utils.getRect(video);

                const isAudioOrHidden =
                    video.tagName === 'AUDIO' || location.hostname.includes('music.youtube.com') || !rect.width || !rect.height;
                if (!isAudioOrHidden) {
                    if (!rect.width || !rect.height) return;
                    if (!startedInsideFloatingBox && !isPointInsideRect(point, rect)) return;
                    const bottomGuard = startedInsideFloatingBox ? 60 : Math.min(44, Math.max(18, rect.height * 0.1));
                    if (point.clientY > rect.bottom - bottomGuard) return;
                }
                if (startedInsideFloatingBox) {
                    stopTouchEventForFloating(event, { cancel: false });
                }
                Object.assign(swipe, {
                    video,
                    active: true,
                    startedInsideFloatingBox,
                    startX: point.clientX,
                    startY: point.clientY,
                    startTime: video.currentTime,
                    lastUpdate: performance.now(),
                    allowVerticalSwitch: canSwitchVertically(startedInsideFloatingBox)
                });
                attachMoveEnd();
            } catch {
                resetSwipe();
            }
        };

        const onTouchMove = (event) => {
            if (!swipe.active || (!swipe.video && !swipe.bridge) || swipe.cancelled) return;
            const vfConfig = videoFloating.core.config.getFeatureConfig();
            const point = event.touches?.length === 1 ? event.touches[0] : null;
            if (!point || (swipe.video && !swipe.video.isConnected)) {
                swipe.cancelled = true;
                return;
            }
            const dx = point.clientX - swipe.startX;
            const dy = point.clientY - swipe.startY;
            const absDx = Math.abs(dx);
            const absDy = Math.abs(dy);
            if (absDx < 5 && absDy < 5) return;
            const lockDistance = Math.max(12, Math.round(vfConfig.minSwipeDistance * 0.55));
            const commitDistance = Math.max(18, Math.round(vfConfig.minSwipeDistance * 0.7));
            const diagonalRatio = Math.max(1.12, vfConfig.diagonalThreshold * 0.78);
            const horizontalSlack = Math.max(vfConfig.verticalTolerance, 120);
            if (!swipe.gesture) {
                const verticalDominant = absDy >= lockDistance && absDy > absDx && absDy / (absDx + 1) >= diagonalRatio;
                const horizontalDominant = absDx >= lockDistance && absDx > absDy && absDx / (absDy + 1) >= diagonalRatio;
                if (swipe.allowVerticalSwitch && verticalDominant) {
                    swipe.gesture = 'switch';
                } else if (horizontalDominant) {
                    swipe.gesture = 'seek';
                    swipe.horizontalSeek = true;
                } else if (absDx >= commitDistance && absDy > horizontalSlack) {
                    swipe.cancelled = true;
                    return;
                }
            }
            if (swipe.gesture === 'switch') {
                if (absDy < commitDistance) return;
                swipe.pendingSwitchDir = dy < 0 ? 1 : -1;
                if (swipe.startedInsideFloatingBox) {
                    stopTouchEventForFloating(event);
                } else if (event.cancelable) event.preventDefault();
                return;
            }
            if (swipe.gesture !== 'seek') return;
            if (absDx < commitDistance) return;
            if (absDx > absDy && swipe.startedInsideFloatingBox) {
                stopTouchEventForFloating(event);
            } else if (absDx > absDy && event.cancelable) event.preventDefault();
            const effectiveMinDistance = Math.max(12, Math.round(vfConfig.minSwipeDistance * 0.45));
            const travel = Math.max(0, absDx - effectiveMinDistance);
            const shortLimit = Math.max(0, vfConfig.shortThreshold - effectiveMinDistance);
            const magnitude =
                travel <= shortLimit ? travel * vfConfig.swipeShort : shortLimit * vfConfig.swipeShort + (travel - shortLimit) * vfConfig.swipeLong;
            const delta = Math.round((dx > 0 ? 1 : -1) * magnitude);
            swipe.lastDelta = delta;
            const seekDuration = swipe.bridge ? swipe.bridge.getDuration() : swipe.video?.duration || 0;
            const hasSeekDuration = Number.isFinite(seekDuration) && seekDuration > 0;
            if (swipe.bridge)
                noticeUI.showSeekNotice({ duration: seekDuration, parentElement: videoFloating.core.utils.$('fvp-container') }, delta);
            else noticeUI.showSeekNotice(swipe.video, delta);
            const now = performance.now();
            if (vfConfig.realtimePreview && now - swipe.lastUpdate > vfConfig.throttle) {
                swipe.lastUpdate = now;
                if (swipe.bridge) {
                    if (hasSeekDuration)
                        swipe.bridge.seekToRatio(videoFloating.core.utils.clamp(swipe.startTime + delta, 0, seekDuration) / seekDuration);
                } else if (hasSeekDuration) {
                    swipe.video.currentTime = videoFloating.core.utils.clamp(swipe.startTime + delta, 0, seekDuration);
                }
            }
        };

        const onTouchEnd = (event) => {
            if (!swipe.active || (!swipe.video && !swipe.bridge)) return;
            const vfConfig = videoFloating.core.config.getFeatureConfig();
            if (swipe.startedInsideFloatingBox) {
                stopTouchEventForFloating(event);
            } else if (!swipe.cancelled && swipe.horizontalSeek && swipe.gesture === 'seek') {
                // This touch became a locked horizontal swipe but ended outside the floating box:
                // cancel the touchend so no synthetic click leaks to the element under the finger.
                if (event.cancelable) event.preventDefault();
            }
            if (!swipe.cancelled && swipe.gesture === 'switch' && swipe.pendingSwitchDir) {
                emitTouchSwitchVideo(swipe.pendingSwitchDir);
            } else if (!swipe.cancelled && !vfConfig.realtimePreview) {
                if (swipe.bridge) {
                    const duration = swipe.bridge.getDuration();
                    if (Number.isFinite(duration) && duration > 0)
                        swipe.bridge.seekToRatio(
                            videoFloating.core.utils.clamp(swipe.startTime + (swipe.lastDelta || 0), 0, duration) / duration
                        );
                } else if (swipe.video?.isConnected && Number.isFinite(swipe.video.duration) && swipe.video.duration > 0) {
                    swipe.video.currentTime = videoFloating.core.utils.clamp(
                        swipe.startTime + (swipe.lastDelta || 0),
                        0,
                        swipe.video.duration
                    );
                }
            } else if (!swipe.cancelled && swipe.bridge && swipe.lastDelta) {
                const duration = swipe.bridge.getDuration();
                if (Number.isFinite(duration) && duration > 0)
                    swipe.bridge.seekToRatio(videoFloating.core.utils.clamp(swipe.startTime + swipe.lastDelta, 0, duration) / duration);
            } else if (
                !swipe.cancelled &&
                swipe.video?.isConnected &&
                swipe.lastDelta &&
                Number.isFinite(swipe.video.duration) &&
                swipe.video.duration > 0
            ) {
                swipe.video.currentTime = videoFloating.core.utils.clamp(swipe.startTime + swipe.lastDelta, 0, swipe.video.duration);
            }
            resetSwipe();
        };

        const onTouchCancel = () => {
            resetSwipe();
        };

        const install = () => {
            document.addEventListener('touchstart', onTouchStart, START_OPTIONS);
            document.addEventListener('touchcancel', onTouchCancel, START_OPTIONS);

            return () => {
                resetSwipe();
                document.removeEventListener('touchstart', onTouchStart, START_OPTIONS);
                document.removeEventListener('touchcancel', onTouchCancel, START_OPTIONS);
            };
        };

        return { install };
    };
})();
