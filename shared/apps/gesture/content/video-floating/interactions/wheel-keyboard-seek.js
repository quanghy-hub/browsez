(() => {
    const ext = globalThis.GestureExtension;
    const videoFloating = (ext.videoFloating = ext.videoFloating || {});
    videoFloating.interactions = videoFloating.interactions || {};

    videoFloating.interactions.createWheelKeyboardSeek = (targetFinder, noticeUI) => {
        const wheel = {
            video: null,
            baseTime: 0,
            deltaX: 0,
            resetTimer: 0
        };
        const pointer = {
            active: false,
            x: 0,
            y: 0
        };
        const resetWheelGesture = () => {
            wheel.video = null;
            wheel.baseTime = 0;
            wheel.deltaX = 0;
            wheel.resetTimer = 0;
        };
        const scheduleWheelReset = () => {
            clearTimeout(wheel.resetTimer);
            wheel.resetTimer = window.setTimeout(resetWheelGesture, videoFloating.WHEEL_GESTURE?.idleMs || 300);
        };
        const seekVideoBy = (video, deltaSeconds) => {
            if (!video?.duration) return false;
            const nextTime = videoFloating.core.utils.clamp((video.currentTime || 0) + deltaSeconds, 0, video.duration);
            video.currentTime = nextTime;
            noticeUI.showSeekNotice(video, Math.round(deltaSeconds));
            return true;
        };
        const seekVideoFromWheel = (video, deltaX) => {
            if (!video?.duration) return false;
            if (wheel.video !== video) {
                wheel.video = video;
                wheel.baseTime = video.currentTime || 0;
                wheel.deltaX = 0;
            }
            wheel.deltaX -= deltaX;
            const nextTime = videoFloating.core.utils.clamp(
                wheel.baseTime + wheel.deltaX * (videoFloating.WHEEL_GESTURE?.seekSecondsPerPixel || 0.1),
                0,
                video.duration
            );
            video.currentTime = nextTime;
            noticeUI.showSeekNotice(video, Math.round(nextTime - wheel.baseTime));
            return true;
        };
        const getDeltaPixels = (event, value) => {
            const delta = Number(value) || 0;
            if (event?.deltaMode === 1) return delta * 16; // DOM_DELTA_LINE
            if (event?.deltaMode === 2) return delta * Math.max(1, window.innerHeight || 0); // DOM_DELTA_PAGE
            return delta;
        };
        const stopSeekEvent = (event) => {
            if (event.cancelable) event.preventDefault();
            event.stopPropagation();
            event.stopImmediatePropagation?.();
        };
        const getFloatingWrapper = () => videoFloating.core.utils.$('fvp-wrapper');
        const seekFloatedIframeFromWheel = (bridge, deltaX) => {
            if (wheel.video !== bridge) {
                wheel.video = bridge;
                wheel.baseTime = bridge.getCurrentTime() || 0;
                wheel.deltaX = 0;
            }
            wheel.deltaX -= deltaX;
            const duration = bridge.getDuration();
            const nextTime = videoFloating.core.utils.clamp(
                wheel.baseTime + wheel.deltaX * (videoFloating.WHEEL_GESTURE?.seekSecondsPerPixel || 0.1),
                0,
                duration
            );
            bridge.seekToRatio(nextTime / duration);
            noticeUI.showSeekNotice({ duration, parentElement: getFloatingWrapper() }, Math.round(nextTime - wheel.baseTime));
        };
        const seekFloatedIframeBy = (bridge, deltaSeconds) => {
            const duration = bridge.getDuration();
            const nextTime = videoFloating.core.utils.clamp((bridge.getCurrentTime() || 0) + deltaSeconds, 0, duration);
            bridge.seekToRatio(nextTime / duration);
            noticeUI.showSeekNotice({ duration, parentElement: getFloatingWrapper() }, Math.round(deltaSeconds));
        };
        const updatePointerPosition = (event) => {
            pointer.active = true;
            pointer.x = event.clientX || 0;
            pointer.y = event.clientY || 0;
        };
        // Never blur the focused control on seek: arrow keys must not destroy the keyboard focus
        // position. Seek is simply skipped when the event starts on an editable/interactive target
        // (a focused media element itself still counts as the seek target).
        const isInteractiveSeekTarget = (target) => {
            const node = target instanceof Element ? target : null;
            if (!node) return false;
            if (node.tagName === 'VIDEO' || node.tagName === 'AUDIO') return false;
            return Boolean(node.matches?.('button, a, label, [role="button"]'));
        };
        const invalidatePointerPosition = () => {
            pointer.active = false;
        };
        const getFallbackSeekMedia = () => {
            const focused = document.activeElement;
            const candidates = [
                focused instanceof Element && (focused.tagName === 'VIDEO' || focused.tagName === 'AUDIO') ? focused : null,
                targetFinder.getFloatingActiveVideo?.(getFloatingWrapper()),
                videoFloating.media?.detector?.getFullscreenMedia?.()
            ];
            return (
                candidates.find((media) => media?.isConnected !== false && Number.isFinite(media?.duration) && media.duration > 0) ||
                null
            );
        };
        const onWheel = (event) => {
            if (!videoFloating.core.config.isFeatureEnabled()) return;
            if (targetFinder.isVideoSeekWheelBlockedTarget(event.target)) return;
            const deltaXPixels = getDeltaPixels(event, event.deltaX);
            const absX = Math.abs(deltaXPixels);
            const absY = Math.abs(getDeltaPixels(event, event.deltaY));
            if (!absX || absX < absY * 0.8) return;

            const video =
                targetFinder.getSeekableVideoAtPoint(event.clientX || 0, event.clientY || 0, { includeFloating: true }) ||
                targetFinder.getPlayingBackgroundAudio();
            if (!video) {
                const bridge = targetFinder.getFloatedIframeSeekBridge?.();
                if (!bridge || !targetFinder.isPointInFloatingUI(event.clientX || 0, event.clientY || 0)) return;
                stopSeekEvent(event);
                scheduleWheelReset();
                seekFloatedIframeFromWheel(bridge, deltaXPixels);
                return;
            }
            if (videoFloating.core.config.isBackgroundSeekExcluded() && !video.closest?.('#fvp-wrapper')) return;

            stopSeekEvent(event);
            scheduleWheelReset();
            seekVideoFromWheel(video, deltaXPixels);
        };
        const onKeyDown = (event) => {
            if (!videoFloating.core.config.isFeatureEnabled() || videoFloating.core.config.getFeatureConfig().hotkeys === false) return;
            if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
            if (event.altKey || event.ctrlKey || event.metaKey) return;
            if (targetFinder.isVideoSeekEditableTarget(event.target) || isInteractiveSeekTarget(event.target)) return;

            // With a live pointer the media under it (or playing background audio) wins. Without one
            // (keyboard-only use, or the pointer position was invalidated on scroll/blur) fall back to
            // the focused/floating/fullscreen media instead of stale coordinates or giving up.
            const video = pointer.active
                ? targetFinder.getSeekableVideoAtPoint(pointer.x, pointer.y, { includeFloating: true }) ||
                  targetFinder.getPlayingBackgroundAudio()
                : getFallbackSeekMedia() || targetFinder.getPlayingBackgroundAudio();
            const step = Math.max(1, Number(videoFloating.core.config.getFeatureConfig().forwardStep) || 5);
            if (!video) {
                const bridge = targetFinder.getFloatedIframeSeekBridge?.();
                if (!bridge || (pointer.active && !targetFinder.isPointInFloatingUI(pointer.x, pointer.y))) return;
                stopSeekEvent(event);
                seekFloatedIframeBy(bridge, event.key === 'ArrowRight' ? step : -step);
                return;
            }
            if (videoFloating.core.config.isBackgroundSeekExcluded() && !video.closest?.('#fvp-wrapper')) return;

            stopSeekEvent(event);
            seekVideoBy(video, event.key === 'ArrowRight' ? step : -step);
        };

        const PASSIVE_CAPTURE = { capture: true, passive: true };

        const install = () => {
            window.addEventListener('pointermove', updatePointerPosition, PASSIVE_CAPTURE);
            window.addEventListener('pointerdown', updatePointerPosition, PASSIVE_CAPTURE);
            // Cached pointer coordinates go stale on scroll / window blur: invalidate so arrow
            // seeks fall back to focused/floating/fullscreen media instead of hitting whatever
            // now sits at the old point.
            window.addEventListener('scroll', invalidatePointerPosition, PASSIVE_CAPTURE);
            window.addEventListener('blur', invalidatePointerPosition, PASSIVE_CAPTURE);
            // Non-passive on purpose: a horizontal wheel over a seekable video is cancelled so the page
            // does not scroll or trigger history navigation while seeking.
            window.addEventListener('wheel', onWheel, { capture: true, passive: false });
            document.addEventListener('keydown', onKeyDown, true);

            return () => {
                window.removeEventListener('pointermove', updatePointerPosition, PASSIVE_CAPTURE);
                window.removeEventListener('pointerdown', updatePointerPosition, PASSIVE_CAPTURE);
                window.removeEventListener('scroll', invalidatePointerPosition, PASSIVE_CAPTURE);
                window.removeEventListener('blur', invalidatePointerPosition, PASSIVE_CAPTURE);
                window.removeEventListener('wheel', onWheel, { capture: true, passive: false });
                document.removeEventListener('keydown', onKeyDown, true);
                clearTimeout(wheel.resetTimer);
            };
        };

        return { install };
    };
})();
