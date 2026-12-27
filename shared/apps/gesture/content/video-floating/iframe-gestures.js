(() => {
    const ext = globalThis.GestureExtension;
    const videoFloating = (ext.videoFloating = ext.videoFloating || {});
    const { clamp } = videoFloating.core.utils;
    const { TOUCH_SWITCH_VIDEO_EVENT } = videoFloating.core.config;

    videoFloating.createIframeGestures = (deps) => {
        const { videoManager, getFloatingActive, postIframeState } = deps;

        let seekBase = null;
        let seekBaseVideo = null;
        const switchVideo = (dir) => {
            seekBase = null;
            seekBaseVideo = null;
            videoManager.switchIframeVideo(dir > 0 ? 1 : -1);
            postIframeState();
            setTimeout(postIframeState, 80);
        };
        const wheel = videoFloating.interactions.createWheelGesture({
            onSeek: (offset, isStart) => {
                if (isStart) seekBase = null;
                const video = videoManager.getActiveIframeVideo();
                if (!video?.duration) return;
                // A mid-gesture video switch must not reuse the previous video's base time.
                if (seekBaseVideo !== video) {
                    seekBaseVideo = video;
                    seekBase = null;
                }
                if (seekBase === null) seekBase = video.currentTime || 0;
                video.currentTime = clamp(seekBase + offset, 0, video.duration);
                postIframeState();
            },
            onSwitch: switchVideo
        });

        const onWheel = (event) => {
            // Reject synthetic (script-dispatched) wheel events: a page script in the floated
            // frame must not drive seek/switch. Real user wheel input is trusted.
            if (event?.isTrusted === false) return;
            if (!getFloatingActive()) return;
            if (event.cancelable) event.preventDefault();
            event.stopPropagation();
            event.stopImmediatePropagation?.();
            wheel.handle(event);
        };

        const onTouchSwitchVideo = (event) => {
            if (!getFloatingActive()) return;
            // NOTE: this CustomEvent is dispatched by our own touch-gesture code, so it is
            // synthetic (isTrusted === false) by design and cannot be isTrusted-gated without
            // breaking the legit path. The feasible hardening is a strict direction allowlist:
            // only exactly +1/-1 switch; anything else is ignored.
            const dir = Number(event.detail);
            if (dir === 1 || dir === -1) switchVideo(dir);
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
