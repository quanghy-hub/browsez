(() => {
    const ext = globalThis.GestureExtension;
    const videoFloating = (ext.videoFloating = ext.videoFloating || {});
    const { getDirectVideos, getDirectVideoSequence, getFullscreenMedia, isVideoActivelyPlaying } = videoFloating.media.detector;

    // Tracks which video inside a player iframe the floating controls drive. Presentation (fit, zoom,
    // rotation) is owned by the top frame, which transforms the whole iframe, so nothing here restyles
    // the page's videos.
    videoFloating.createIframeVideoManager = ({ onStateChange }) => {
        let activeIframeVideo = null;
        let trackedStateVideo = null;
        const IFRAME_STATE_EVENTS = [
            'play',
            'pause',
            'ended',
            'timeupdate',
            'durationchange',
            'loadedmetadata',
            'volumechange',
            'ratechange',
            'progress',
            'seeking',
            'seeked'
        ];

        // Media events (timeupdate/progress/…) fire far more often than the top frame needs;
        // coalesce bursts to at most one push per window (leading + one trailing).
        const STATE_THROTTLE_MS = 250;
        let stateThrottleTimer = null;
        let stateTrailingPending = false;
        const onTrackedStateChange = () => {
            if (stateThrottleTimer) {
                stateTrailingPending = true;
                return;
            }
            onStateChange();
            stateThrottleTimer = setTimeout(() => {
                stateThrottleTimer = null;
                if (stateTrailingPending) {
                    stateTrailingPending = false;
                    onTrackedStateChange();
                }
            }, STATE_THROTTLE_MS);
        };

        const unbindActiveIframeState = () => {
            if (stateThrottleTimer) {
                clearTimeout(stateThrottleTimer);
                stateThrottleTimer = null;
            }
            stateTrailingPending = false;
            if (!trackedStateVideo) return;
            IFRAME_STATE_EVENTS.forEach((eventName) => trackedStateVideo.removeEventListener(eventName, onTrackedStateChange));
            trackedStateVideo = null;
        };

        const bindActiveIframeState = (video) => {
            if (trackedStateVideo === video) return;
            unbindActiveIframeState();
            if (!video) return;
            trackedStateVideo = video;
            IFRAME_STATE_EVENTS.forEach((eventName) => video.addEventListener(eventName, onTrackedStateChange));
        };

        const setActiveIframeVideo = (video) => {
            activeIframeVideo = video || null;
            bindActiveIframeState(activeIframeVideo);
            return activeIframeVideo;
        };

        const getOwnVideoCount = () => getDirectVideoSequence().length;

        // Full rescan: keeps the current video unless it is gone or another one has started playing.
        const getCurrentIframeVideo = () => {
            const preferred = getFullscreenMedia() || getDirectVideos()[0] || null;
            if (!activeIframeVideo?.isConnected || (preferred && preferred !== activeIframeVideo && isVideoActivelyPlaying(preferred))) {
                return setActiveIframeVideo(preferred);
            }
            bindActiveIframeState(activeIframeVideo);
            return activeIframeVideo;
        };

        // Hot path for state pushes (timeupdate, progress...): no DOM scan while the video is alive.
        const getActiveIframeVideo = () => (activeIframeVideo?.isConnected ? activeIframeVideo : getCurrentIframeVideo());

        const switchIframeVideo = (dir) => {
            const list = getDirectVideoSequence();
            if (!list.length) return;
            const foundIndex = list.indexOf(getActiveIframeVideo());
            // Unknown active (-1): next starts at the first video, prev at the last one.
            const index = foundIndex === -1 ? (dir > 0 ? -1 : 0) : foundIndex;
            setActiveIframeVideo(list[(index + dir + list.length) % list.length]);
        };

        return {
            getOwnVideoCount,
            getCurrentIframeVideo,
            getActiveIframeVideo,
            switchIframeVideo,
            setActiveIframeVideo,
            unbindActiveIframeState
        };
    };
})();
