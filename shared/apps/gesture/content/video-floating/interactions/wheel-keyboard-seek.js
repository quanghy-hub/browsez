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
        const normalizeDeltaX = (event) => {
            const delta = Number(event?.deltaX) || 0;
            if (event?.deltaMode === 1) return delta * 16;
            if (event?.deltaMode === 2) return delta * Math.max(1, window.innerWidth || 0);
            return delta;
        };
        const scheduleWheelReset = () => {
            clearTimeout(wheel.resetTimer);
            wheel.resetTimer = window.setTimeout(resetWheelGesture, videoFloating.WHEEL_GESTURE?.idleMs || 180);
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
                wheel.baseTime + wheel.deltaX * (videoFloating.WHEEL_GESTURE?.seekSecondsPerPixel || 0.07),
                0,
                video.duration
            );
            video.currentTime = nextTime;
            noticeUI.showSeekNotice(video, Math.round(nextTime - wheel.baseTime));
            return true;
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
                wheel.baseTime + wheel.deltaX * (videoFloating.WHEEL_GESTURE?.seekSecondsPerPixel || 0.07),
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
        const blurFocusedControl = () => {
            const active = document.activeElement;
            if (!(active instanceof HTMLElement) || targetFinder.isVideoSeekEditableTarget(active)) return;
            if (active.closest?.('#fvp-container')) return;
            if (active.matches('button, a, label, [role="button"], [tabindex]')) {
                active.blur();
            }
        };
        const onWheel = (event) => {
            if (!videoFloating.core.config.isFeatureEnabled()) return;
            if (targetFinder.isVideoSeekWheelBlockedTarget(event.target)) return;
            // Inside a floated iframe or #fvp-wrapper, the dedicated floating wheel handlers own the event.
            if (document.documentElement?.classList?.contains('fvp-iframe-floating')) return;
            if (event.target?.closest?.('#fvp-wrapper')) return;
            const dx = normalizeDeltaX(event);
            const absX = Math.abs(dx);
            const absY = Math.abs(event.deltaY || 0);
            if (!absX || absX < absY * 0.8) return;

            const video =
                targetFinder.getSeekableVideoAtPoint(event.clientX || 0, event.clientY || 0, { includeFloating: true }) ||
                targetFinder.getPlayingBackgroundAudio();
            if (!video) {
                const bridge = targetFinder.getFloatedIframeSeekBridge?.();
                if (!bridge || !targetFinder.isPointInFloatingUI(event.clientX || 0, event.clientY || 0)) return;
                stopSeekEvent(event);
                scheduleWheelReset();
                seekFloatedIframeFromWheel(bridge, dx);
                return;
            }
            if (videoFloating.core.config.isBackgroundSeekExcluded() && !video.closest?.('#fvp-wrapper')) return;

            stopSeekEvent(event);
            scheduleWheelReset();
            seekVideoFromWheel(video, dx);
        };
        const onKeyDown = (event) => {
            if (!videoFloating.core.config.isFeatureEnabled() || videoFloating.core.config.getFeatureConfig().hotkeys === false) return;
            if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
            if (event.altKey || event.ctrlKey || event.metaKey) return;
            if (!pointer.active || targetFinder.isVideoSeekEditableTarget(event.target)) return;

            const video =
                targetFinder.getSeekableVideoAtPoint(pointer.x, pointer.y, { includeFloating: true }) ||
                targetFinder.getPlayingBackgroundAudio();
            if (!video) {
                const bridge = targetFinder.getFloatedIframeSeekBridge?.();
                if (!bridge || !targetFinder.isPointInFloatingUI(pointer.x, pointer.y)) return;
                const step = Math.max(1, Number(videoFloating.core.config.getFeatureConfig().forwardStep) || 5);
                stopSeekEvent(event);
                blurFocusedControl();
                seekFloatedIframeBy(bridge, event.key === 'ArrowRight' ? step : -step);
                return;
            }
            if (videoFloating.core.config.isBackgroundSeekExcluded() && !video.closest?.('#fvp-wrapper')) return;

            const step = Math.max(1, Number(videoFloating.core.config.getFeatureConfig().forwardStep) || 5);
            stopSeekEvent(event);
            blurFocusedControl();
            seekVideoBy(video, event.key === 'ArrowRight' ? step : -step);
        };

        const install = () => {
            window.addEventListener('pointermove', updatePointerPosition, { capture: true, passive: true });
            window.addEventListener('pointerdown', updatePointerPosition, { capture: true, passive: true });
            // Non-passive on purpose: a horizontal wheel over a seekable video is cancelled so the page
            // does not scroll or trigger history navigation while seeking.
            window.addEventListener('wheel', onWheel, { capture: true, passive: false });
            document.addEventListener('keydown', onKeyDown, true);

            return () => {
                window.removeEventListener('pointermove', updatePointerPosition, { capture: true, passive: true });
                window.removeEventListener('pointerdown', updatePointerPosition, { capture: true, passive: true });
                window.removeEventListener('wheel', onWheel, { capture: true, passive: false });
                document.removeEventListener('keydown', onKeyDown, true);
                clearTimeout(wheel.resetTimer);
            };
        };

        return { install };
    };
})();
