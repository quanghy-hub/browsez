(() => {
    const ext = globalThis.GestureExtension;
    const videoFloating = (ext.videoFloating = ext.videoFloating || {});
    const { clamp } = videoFloating.core.utils;
    const { TOUCH_SWITCH_VIDEO_EVENT } = videoFloating.core.config;

    videoFloating.createIframeGestures = (deps) => {
        const { videoManager, getFloatingActive, postIframeState } = deps;

        let seekBase = null;
        const switchVideo = (dir) => {
            videoManager.switchIframeVideo(dir > 0 ? 1 : -1);
            postIframeState();
            setTimeout(postIframeState, 80);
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

        const onTouchSwitchVideo = (event) => {
            if (!getFloatingActive()) return;
            const dir = Number(event.detail) || 0;
            if (dir) switchVideo(dir);
        };

        const install = () => {
            window.addEventListener('wheel', onWheel, { capture: true, passive: false });
            window.addEventListener(TOUCH_SWITCH_VIDEO_EVENT, onTouchSwitchVideo);

            return () => {
                window.removeEventListener('wheel', onWheel, { capture: true, passive: false });
                window.removeEventListener(TOUCH_SWITCH_VIDEO_EVENT, onTouchSwitchVideo);
                wheel.destroy();
            };
        };

        return { install };
    };
})();
