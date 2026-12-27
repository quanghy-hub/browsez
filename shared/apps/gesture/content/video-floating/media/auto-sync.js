(() => {
    const ext = globalThis.GestureExtension;
    const videoFloating = (ext.videoFloating = ext.videoFloating || {});
    videoFloating.media = videoFloating.media || {};

    videoFloating.media.createAutoSync = (ctx) => {
        const { getRect, $ } = videoFloating.core.utils;

        let floatingSession = null;
        let lastAutoSyncAt = 0;
        let pendingSyncTimer = 0;

        const setFloatingSession = (fs) => {
            floatingSession = fs;
        };

        const canAutoSyncFloatingVideo = () =>
            videoFloating.core.config.isFeatureEnabled() &&
            !ctx.floatedIframe &&
            !!ctx.curVid &&
            ctx.box?.style.display !== 'none' &&
            !ctx.state.isSwitchingVideo &&
            !ctx.state.isDrag &&
            !ctx.state.isResize &&
            !ctx.state.isSeeking &&
            !ctx.state.seekDragActive;

        const getFloatingSyncReferenceRect = () => {
            const wrapper = $('fvp-wrapper');
            const wrapperRect = wrapper ? getRect(wrapper) : null;
            if (wrapperRect?.width && wrapperRect?.height) return wrapperRect;
            return ctx.curVid ? getRect(ctx.curVid) : null;
        };

        const syncFloatingWithPlayingDirectVideo = (candidate = null) => {
            if (!canAutoSyncFloatingVideo()) return;
            if (candidate && (!candidate.isConnected || candidate.closest?.('#fvp-wrapper'))) return;

            const detector = videoFloating.media.detector;
            const preferredVideo = candidate || detector.getDirectVideos()[0];

            if (!preferredVideo || preferredVideo === ctx.curVid) return;
            if (!detector.isDetectableVideo(preferredVideo)) return;
            if (!detector.isVideoActivelyPlaying(preferredVideo)) return;

            if (!detector.isVideoAutoSyncCandidate?.(preferredVideo, { referenceRect: getFloatingSyncReferenceRect() })) return;

            const now = performance.now();
            if (now - lastAutoSyncAt < 350) return;
            lastAutoSyncAt = now;

            floatingSession.float(preferredVideo);
        };

        // Only follow playback the user started. Feeds autoplay (muted) clips as they scroll into view, and
        // those must not replace what the user floated. Scrolling grants no user activation; a click or key
        // press on another player does. Without the API, an audible start is the best signal.
        const isUserStartedPlayback = (video) => {
            const activation = globalThis.navigator?.userActivation;
            return activation ? activation.isActive === true : !video.muted;
        };

        const getPlaybackEventVideo = (event) => {
            const directTarget = event.target instanceof HTMLVideoElement ? event.target : null;
            if (directTarget) return directTarget;
            const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
            return path.find((node) => node instanceof HTMLVideoElement) || null;
        };

        // A short-video feed (Facebook Reels, TikTok) moving to the next clip stops the floated one itself:
        // it pauses it, or unloads its source (emptied), as the next clip starts. That switch is the user's
        // own scroll, which grants no user activation, so it is recognised by the floated video stopping.
        const FEED_HANDOFF_MS = 3000;
        let floatedStoppedAt = -Infinity;
        const onFloatedVideoStopped = (event) => {
            if (!event.target || event.target !== ctx.curVid) return;
            // A pause the user themselves requested (center-play / wrapper tap, stamped by
            // ui-controls.togglePlayback) is not a feed handoff: the next clip starting nearby
            // must not steal the box from a clip the user deliberately paused.
            const lastUserPauseAt = ctx.state?.lastUserPauseAt || 0;
            if (event.type === 'pause' && performance.now() - lastUserPauseAt < 2000) return;
            floatedStoppedAt = performance.now();
        };
        const isFeedHandoff = () => !!ctx.curVid?.paused && performance.now() - floatedStoppedAt < FEED_HANDOFF_MS;

        const onDirectVideoPlayback = (event) => {
            if (!videoFloating.core.config.isFeatureEnabled()) return;
            const video = getPlaybackEventVideo(event);
            if (!video || !video.isConnected || video.closest('#fvp-wrapper')) return;
            if (!ctx.curVid) return;
            const scheduledFor = ctx.curVid;
            const userStarted = isUserStartedPlayback(video);
            if (pendingSyncTimer) {
                window.clearTimeout(pendingSyncTimer);
                pendingSyncTimer = 0;
            }
            // The feed may stop the floated clip just after starting the next one, so decide a moment later.
            pendingSyncTimer = window.setTimeout(() => {
                pendingSyncTimer = 0;
                if (ctx.curVid !== scheduledFor) return;
                if (userStarted || isFeedHandoff()) syncFloatingWithPlayingDirectVideo(video);
            }, 80);
        };

        // Event-driven only: media events (captured on window) are the sole trigger, so no periodic
        // DOM walk runs while the page is idle.
        const bindEvents = () => {
            const listeners = [
                ['play', onDirectVideoPlayback],
                ['playing', onDirectVideoPlayback],
                ['pause', onFloatedVideoStopped],
                ['emptied', onFloatedVideoStopped]
            ];
            for (const [eventName, listener] of listeners) {
                window.addEventListener(eventName, listener, true);
                ctx.cleanup.push(() => window.removeEventListener(eventName, listener, true));
            }
            ctx.cleanup.push(() => {
                if (pendingSyncTimer) {
                    window.clearTimeout(pendingSyncTimer);
                    pendingSyncTimer = 0;
                }
            });
        };

        return { bindEvents, setFloatingSession };
    };
})();
