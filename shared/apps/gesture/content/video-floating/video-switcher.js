(() => {
    const ext = globalThis.GestureExtension;
    const videoFloating = (ext.videoFloating = ext.videoFloating || {});

    videoFloating.createVideoSwitcher = (ctx, deps, videoCollection, videoLifecycle) => {
        const { el, $, updatePlaybackOverlayUI } = deps;
        const { restoreNode, restoreVideoPresentation, captureVideoPresentation, createTransitionLayer, moveNode } =
            videoFloating.presentationHelper;

        // A feed (TikTok) keeps only the video on screen in the sequence, because its neighbours are
        // preloaded and parked off screen. Switching then means moving the feed itself with its own
        // next/previous button, then floating the video that starts playing there. auto-sync cannot do
        // that part: it needs a recent user activation, which a wheel over the shell never grants.
        const FEED_NAV_SELECTORS = { next: '[data-e2e="feed-navigation-next"]', prev: '[data-e2e="feed-navigation-prev"]' };
        const FEED_FOLLOW_TIMEOUT_MS = 3000;
        let cancelFeedFollow = () => {};

        const advanceHostFeed = (dir, floatFunc) => {
            const button = document.querySelector(dir > 0 ? FEED_NAV_SELECTORS.next : FEED_NAV_SELECTORS.prev);
            if (!button || button.disabled) return;
            cancelFeedFollow();
            button.click();

            const timers = [];
            const stop = () => {
                timers.forEach((timer) => window.clearTimeout(timer));
                timers.length = 0;
                window.removeEventListener('play', onPlay, true);
                window.removeEventListener('playing', onPlay, true);
                if (ctx.cancelFeedFollow === stop) ctx.cancelFeedFollow = null;
            };
            const onPlay = (event) => {
                const video = event.target;
                if (video?.tagName !== 'VIDEO' || !video.isConnected || video.closest('#fvp-wrapper')) return;
                stop();
                const handoffTimer = window.setTimeout(() => {
                    if (ctx.cancelFeedFollow === cancelHandoff) ctx.cancelFeedFollow = null;
                    if (!ctx.box || ctx.box.style.display === 'none') return;
                    floatFunc?.(video);
                }, 80);
                const cancelHandoff = () => {
                    window.clearTimeout(handoffTimer);
                    if (ctx.cancelFeedFollow === cancelHandoff) ctx.cancelFeedFollow = null;
                };
                cancelFeedFollow = cancelHandoff;
                ctx.cancelFeedFollow = cancelHandoff;
            };
            window.addEventListener('play', onPlay, true);
            window.addEventListener('playing', onPlay, true);
            timers.push(window.setTimeout(stop, FEED_FOLLOW_TIMEOUT_MS));
            cancelFeedFollow = stop;
            ctx.cancelFeedFollow = stop;
        };

        let switchRafId = 0;

        const cleanupSwitchTransition = () => {
            if (switchRafId) {
                cancelAnimationFrame(switchRafId);
                switchRafId = 0;
            }
            const transition = ctx.state.switchTransition;
            if (!transition) return false;
            const { currentVideo, previousPlaceholder, previousParent, nextVideo, nextPlaceholder, nextParent } = transition;
            restoreNode(currentVideo, previousParent, previousPlaceholder);
            restoreNode(nextVideo, nextParent, nextPlaceholder);
            restoreVideoPresentation(currentVideo);
            restoreVideoPresentation(nextVideo);
            currentVideo.pause?.();
            // nextVideo is deliberately not paused here: cancelling a switch (close within the
            // transition) restores it as the page left it, and the page may be playing it.
            // Residual limit: a nextVideo only preview-played by this switcher keeps playing
            // in its page slot until the page itself pauses it.
            ctx.state.switchTransition = null;
            ctx.curVid = null;
            ctx.origPar = null;
            ctx.ph = null;
            return true;
        };

        const switchVid = (dir, floatFunc, onEnded) => {
            if (ctx.state.isSwitchingVideo || ctx.floatedIframe) return;
            const sequence = videoCollection.getVideos();
            if (!sequence.length) return;
            const currentIndex = ctx.curVid && sequence.includes(ctx.curVid) ? sequence.indexOf(ctx.curVid) : 0;
            const nextIndex = (currentIndex + dir + sequence.length) % sequence.length;
            const nextVideo = sequence[nextIndex];
            if (!nextVideo || nextVideo === ctx.curVid) {
                advanceHostFeed(dir, floatFunc);
                return;
            }
            if (!ctx.curVid || !ctx.box || ctx.box.style.display === 'none') {
                floatFunc?.(nextVideo);
                return;
            }
            const wrapper = $('fvp-wrapper');
            if (!wrapper) {
                floatFunc?.(nextVideo);
                return;
            }

            const currentVideo = ctx.curVid;
            const previousPlaceholder = ctx.ph;
            const previousParent = ctx.origPar;
            const nextParent = nextVideo.parentNode;
            if (!previousPlaceholder || !previousParent || !nextParent) {
                floatFunc?.(nextVideo);
                return;
            }

            videoLifecycle.stopProgressLoop();
            videoLifecycle.unbindCurrentVideo();
            ctx.state.isSwitchingVideo = true;
            currentVideo.pause?.();

            captureVideoPresentation(nextVideo);
            const nextPlaceholder = videoFloating.core.utils.createPlaceholder();
            nextPlaceholder.style.cssText = `width:${nextVideo.offsetWidth || 300}px;height:${nextVideo.offsetHeight || 200}px`;
            nextParent.insertBefore(nextPlaceholder, nextVideo);
            ctx.state.switchTransition = {
                currentVideo,
                previousPlaceholder,
                previousParent,
                nextVideo,
                nextPlaceholder,
                nextParent
            };

            videoLifecycle.clearWrapper(wrapper, [currentVideo]);
            const outgoingLayer = createTransitionLayer(currentVideo, dir > 0 ? 'is-outgoing-up' : 'is-outgoing-down', el, wrapper);
            const incomingLayer = createTransitionLayer(
                nextVideo,
                dir > 0 ? 'is-incoming-from-bottom' : 'is-incoming-from-top',
                el,
                wrapper
            );
            if (!outgoingLayer || !incomingLayer) {
                ctx.state.switchTransition = null;
                restoreNode(nextVideo, nextParent, nextPlaceholder);
                restoreVideoPresentation(nextVideo);
                ctx.state.isSwitchingVideo = false;
                floatFunc?.(nextVideo);
                return;
            }

            nextVideo.style.objectFit = videoFloating.FIT_MODES[ctx.fitIdx];
            nextVideo.play().catch(() => {
                updatePlaybackOverlayUI?.();
            });
            videoCollection.updateVideoOrderUI(nextVideo);

            switchRafId = requestAnimationFrame(() => {
                switchRafId = 0;
                outgoingLayer.classList.add('is-animating');
                incomingLayer.classList.add('is-animating');
            });

            const finalizeSwitch = () => {
                if (!ctx.state.isSwitchingVideo) return;
                if (switchRafId) {
                    cancelAnimationFrame(switchRafId);
                    switchRafId = 0;
                }
                clearTimeout(ctx.state.transitionTimer);
                ctx.state.transitionTimer = 0;
                ctx.state.isSwitchingVideo = false;
                restoreNode(currentVideo, previousParent, previousPlaceholder);
                restoreVideoPresentation(currentVideo);
                currentVideo.pause?.();
                ctx.state.switchTransition = null;
                ctx.origPar = nextParent;
                ctx.ph = nextPlaceholder;
                moveNode(wrapper, nextVideo);
                outgoingLayer.remove();
                incomingLayer.remove();
                videoLifecycle.clearWrapper(wrapper, [nextVideo]);
                videoLifecycle.activateCurrentVideo(nextVideo, onEnded);
            };

            ctx.state.transitionTimer = setTimeout(finalizeSwitch, 260);
        };

        return {
            cleanupSwitchTransition,
            switchVid
        };
    };
})();
