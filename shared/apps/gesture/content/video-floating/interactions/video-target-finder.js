(() => {
    const ext = globalThis.GestureExtension;
    const videoFloating = (ext.videoFloating = ext.videoFloating || {});
    videoFloating.interactions = videoFloating.interactions || {};

    // Player containers whose overlay (controls, poster, cover image) sits above the <video>.
    const PLAYER_CONTAINER_SELECTOR = '.plyr, .video-js, .coverdiv, .coverimg, [data-video], .video-container, .player, .feed-video';

    videoFloating.interactions.createVideoTargetFinder = () => {
        const utils = () => videoFloating.core.utils;
        const detector = () => videoFloating.media.detector;

        const getFloatingActiveVideo = (wrapper = utils().$('fvp-wrapper')) => {
            if (!wrapper) return null;
            const floatingVideos = [...wrapper.querySelectorAll('video')];
            return floatingVideos.find((node) => node.parentElement === wrapper) || floatingVideos[floatingVideos.length - 1] || null;
        };

        const isPointInFloatingUI = (x, y) => utils().isPointInFloatingUI(x, y);

        // The page video actually under (x, y). Every candidate must contain the point: ancestors in the
        // hit-test stack such as <main> or <body> contain every video on the page, so looking *down* from
        // them would turn a horizontal scroll over a table or carousel into a seek of some other video.
        const getVideoAtPoint = (x, y) => {
            if (isPointInFloatingUI(x, y)) return null;
            const isHit = (video) =>
                !!video?.isConnected &&
                !video.closest('#fvp-wrapper') &&
                detector().isDetectableVideo(video) &&
                utils().isPointInRect(x, y, utils().getRect(video));

            if (typeof document.elementsFromPoint === 'function') {
                for (const node of document.elementsFromPoint(x, y)) {
                    if (!(node instanceof Element)) continue;
                    const video =
                        node.tagName === 'VIDEO' || node.tagName === 'AUDIO'
                            ? node
                            : node.closest?.('video, audio') || node.closest?.(PLAYER_CONTAINER_SELECTOR)?.querySelector?.('video, audio');
                    if (isHit(video)) return video;
                }
            }
            // Overlays outside any known container: fall back to geometry (DOM order, no scoring per event).
            return detector().getDirectVideoSequence().find(isHit) || null;
        };

        const getSeekableVideoAtPoint = (x, y, { includeFloating = false } = {}) => {
            const hasDuration = (video) => !!video?.isConnected && Number.isFinite(video.duration) && video.duration > 0;
            if (includeFloating) {
                const wrapper = utils().$('fvp-wrapper');
                const box = utils().$('fvp-container');
                const isFloatingBoxVisible = !!(box && box.style.display !== 'none');
                if (isFloatingBoxVisible && utils().isPointInRect(x, y, utils().getRect(wrapper))) {
                    const video = getFloatingActiveVideo(wrapper);
                    if (hasDuration(video)) return video;
                }
            }
            const video = getVideoAtPoint(x, y);
            return hasDuration(video) ? video : null;
        };

        const isFloatingGestureBlockedTarget = (target) => {
            const node = target instanceof Element ? target : null;
            if (!node) return false;
            return Boolean(
                node.closest('#fvp-left-panel, #fvp-ctrl, #fvp-res-popup, .fvp-resize-handle, button, input, select, textarea, a, label')
            );
        };

        const isVideoSeekEditableTarget = (target) => {
            const node = target instanceof Element ? target : null;
            if (!node) return false;
            return Boolean(node.closest('input, select, textarea, [contenteditable]'));
        };

        const isVideoSeekWheelBlockedTarget = (target) => {
            const node = target instanceof Element ? target : null;
            if (!node) return false;
            return isVideoSeekEditableTarget(node) || Boolean(node.closest('button, a, label, [role="button"]'));
        };

        const getFloatedIframeSeekBridge = () => {
            const bridge = videoFloating.interactions?.floatedIframeSeek;
            if (!bridge?.getDuration || !(bridge.getDuration() > 0)) return null;
            const wrapper = utils().$('fvp-wrapper');
            return wrapper?.querySelector('iframe') ? bridge : null;
        };

        const getVideo = () => detector().getFullscreenMedia() || getFloatingActiveVideo() || detector().getDirectVideos()[0] || null;

        // queryAllDeep('audio') walks the whole (possibly shadow pierced) DOM on every wheel/keydown
        // miss; cache the element list briefly. Playback state (paused/duration) is still read fresh
        // from the cached elements on each call, and disconnected nodes are filtered out.
        let cachedAudios = null;
        let cachedAudiosAt = 0;
        const AUDIO_CACHE_TTL_MS = 500;
        const getCachedAudios = () => {
            const now = Date.now();
            if (!cachedAudios || now - cachedAudiosAt >= AUDIO_CACHE_TTL_MS) {
                cachedAudios = Array.from(utils().queryAllDeep('audio') || []);
                cachedAudiosAt = now;
            }
            return cachedAudios;
        };

        // Audio and YouTube Music have nothing to point at, so they are the target anywhere on the page,
        // but only while they play: a paused element must not swallow ordinary scrolling and arrow keys.
        const getPlayingBackgroundAudio = () => {
            if (location.hostname === 'music.youtube.com') {
                const media = getVideo();
                return media && !media.paused ? media : null;
            }
            return (
                getCachedAudios().find(
                    (audio) => audio.isConnected && !audio.paused && Number.isFinite(audio.duration) && audio.duration > 0
                ) || null
            );
        };

        return {
            getFloatingActiveVideo,
            isPointInFloatingUI,
            getFloatedIframeSeekBridge,
            getVideoAtPoint,
            getSeekableVideoAtPoint,
            isFloatingGestureBlockedTarget,
            isVideoSeekEditableTarget,
            isVideoSeekWheelBlockedTarget,
            getVideo,
            getPlayingBackgroundAudio
        };
    };
})();
