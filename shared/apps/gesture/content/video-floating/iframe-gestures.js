(() => {
    const ext = globalThis.GestureExtension;
    const videoFloating = (ext.videoFloating = ext.videoFloating || {});
    const { clamp } = videoFloating.core.utils;
    const { TOUCH_SWITCH_VIDEO_EVENT } = videoFloating.core.config;

    videoFloating.createIframeGestures = (deps) => {
        const { videoManager, getFloatingActive, postIframeState } = deps;

        let seekBase = null;
        let postStateTimer = null;
        const switchVideo = (dir) => {
            videoManager.switchIframeVideo(dir > 0 ? 1 : -1);
            postIframeState();
            if (postStateTimer) clearTimeout(postStateTimer);
            postStateTimer = setTimeout(() => {
                postStateTimer = null;
                postIframeState();
            }, 80);
        };
        const wheel = videoFloating.interactions.createWheelGesture({
            onSeek: (offset, isStart) => {
                if (isStart) seekBase = null;
                const video = videoManager.getActiveIframeVideo();
                if (!video?.duration) return;
                if (seekBase === null) seekBase = video.currentTime || 0;
                video.currentTime = clamp(seekBase + offset, 0, video.duration);
                postIframeState();
            },
            onSwitch: switchVideo
        });

        const onWheel = (event) => {
            if (!getFloatingActive()) return;
            if (event.cancelable) event.preventDefault();
            event.stopPropagation();
            event.stopImmediatePropagation?.();
            wheel.handle(event);
        };

        // Keyboard equivalent of the wheel/touch gestures, only while floating:
        // ArrowLeft/Right seek by 10s, Shift+Arrow switches video.
        const onKeyDown = (event) => {
            if (!getFloatingActive()) return;
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
            const target = event.target;
            const tag = target?.tagName;
            if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) return;
            const dir = event.key === 'ArrowRight' ? 1 : -1;
            if (event.preventDefault) event.preventDefault();
            if (event.shiftKey) {
                if (!event.repeat) switchVideo(dir);
                return;
            }
            const video = videoManager.getActiveIframeVideo();
            if (!video?.duration) return;
            seekBase = null;
            try {
                video.currentTime = clamp((video.currentTime || 0) + dir * 10, 0, video.duration);
            } catch {
                // Some players reject direct seeks; the page-world seek remains theirs.
            }
            postIframeState();
        };

        const onTouchSwitchVideo = (event) => {
            if (!getFloatingActive()) return;
            const dir = Number(event.detail) || 0;
            if (dir) switchVideo(dir);
        };

        const install = () => {
            window.addEventListener('wheel', onWheel, { capture: true, passive: false });
            window.addEventListener('keydown', onKeyDown, { capture: true });
            window.addEventListener(TOUCH_SWITCH_VIDEO_EVENT, onTouchSwitchVideo);

            return () => {
                if (postStateTimer) {
                    clearTimeout(postStateTimer);
                    postStateTimer = null;
                }
                window.removeEventListener('wheel', onWheel, { capture: true, passive: false });
                window.removeEventListener('keydown', onKeyDown, { capture: true });
                window.removeEventListener(TOUCH_SWITCH_VIDEO_EVENT, onTouchSwitchVideo);
                wheel.destroy();
            };
        };

        return { install };
    };
})();
