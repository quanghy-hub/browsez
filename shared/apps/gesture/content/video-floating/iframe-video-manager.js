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

        const onTrackedStateChange = () => onStateChange();

        const unbindActiveIframeState = () => {
            if (trackedStateVideo) {
                IFRAME_STATE_EVENTS.forEach((eventName) => trackedStateVideo.removeEventListener(eventName, onTrackedStateChange));
                trackedStateVideo = null;
            }
            activeIframeVideo = null;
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
            const index = Math.max(0, list.indexOf(getActiveIframeVideo()));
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
