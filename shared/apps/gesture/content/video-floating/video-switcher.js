(() => {
    const ext = globalThis.GestureExtension;
    const videoFloating = (ext.videoFloating = ext.videoFloating || {});

    videoFloating.createVideoSwitcher = (ctx, deps, videoCollection, videoLifecycle) => {
        const { el, $, updatePlaybackOverlayUI, isFeatureEnabled } = deps;
        const featureOff = () => typeof isFeatureEnabled === 'function' && !isFeatureEnabled();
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
            let floatTimer = null;
            const stop = () => {
                timers.forEach((timer) => window.clearTimeout(timer));
                if (floatTimer) {
                    window.clearTimeout(floatTimer);
                    floatTimer = null;
                }
                window.removeEventListener('play', onPlay, true);
                window.removeEventListener('playing', onPlay, true);
                if (ctx.cancelFeedFollow === stop) ctx.cancelFeedFollow = null;
            };
            const onPlay = (event) => {
                const video = event.target;
                if (video?.tagName !== 'VIDEO' || !video.isConnected || video.closest('#fvp-wrapper')) return;
                // Detach the follow listeners and the follow timeout, but keep the 80ms float timer
                // cancellable through ctx.cancelFeedFollow (= stop) until it fires: restore() calls it,
                // so a close during the delay cannot re-open the shell afterwards.
                timers.forEach((timer) => window.clearTimeout(timer));
                window.removeEventListener('play', onPlay, true);
                window.removeEventListener('playing', onPlay, true);
                floatTimer = window.setTimeout(() => {
                    floatTimer = null;
                    if (ctx.cancelFeedFollow === stop) ctx.cancelFeedFollow = null;
                    if (featureOff()) return;
                    floatFunc?.(video);
                }, 80);
            };
            window.addEventListener('play', onPlay, true);
            window.addEventListener('playing', onPlay, true);
            timers.push(window.setTimeout(stop, FEED_FOLLOW_TIMEOUT_MS));
            cancelFeedFollow = stop;
            ctx.cancelFeedFollow = stop;
        };

        const cleanupSwitchTransition = () => {
            const transition = ctx.state.switchTransition;
            if (!transition) return false;
            const { currentVideo, previousPlaceholder, previousParent, nextVideo, nextPlaceholder, nextParent } = transition;
            restoreNode(currentVideo, previousParent, previousPlaceholder);
            restoreNode(nextVideo, nextParent, nextPlaceholder);
            restoreVideoPresentation(currentVideo);
            restoreVideoPresentation(nextVideo);
            currentVideo.pause?.();
            nextVideo.pause?.();
            ctx.state.switchTransition = null;
            ctx.curVid = null;
            ctx.origPar = null;
            ctx.ph = null;
            return true;
        };

        const switchVid = (dir, floatFunc, onEnded) => {
            if (featureOff()) {
                videoLifecycle.restore?.(() => cleanupSwitchTransition());
                return;
            }
            if (ctx.state.isSwitchingVideo) return;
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

            const reducedMotion = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
            let outgoingLayer = null;
            let incomingLayer = null;
            if (!reducedMotion) {
                videoLifecycle.clearWrapper(wrapper, [currentVideo]);
                outgoingLayer = createTransitionLayer(currentVideo, dir > 0 ? 'is-outgoing-up' : 'is-outgoing-down', el, wrapper);
                incomingLayer = createTransitionLayer(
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
            }

            nextVideo.style.objectFit = videoFloating.FIT_MODES[ctx.fitIdx];
            nextVideo.play().catch(() => {
                updatePlaybackOverlayUI?.();
            });
            videoCollection.updateVideoOrderUI(nextVideo);

            if (!reducedMotion) {
                requestAnimationFrame(() => {
                    outgoingLayer.classList.add('is-animating');
                    incomingLayer.classList.add('is-animating');
                });
            }

            const finalizeSwitch = () => {
                if (!ctx.state.isSwitchingVideo) return;
                clearTimeout(ctx.state.transitionTimer);
                ctx.state.transitionTimer = 0;
                ctx.state.isSwitchingVideo = false;
                if (featureOff()) {
                    nextVideo.pause?.();
                    cleanupSwitchTransition();
                    videoLifecycle.restore?.();
                    return;
                }
                restoreNode(currentVideo, previousParent, previousPlaceholder);
                restoreVideoPresentation(currentVideo);
                currentVideo.pause?.();
                ctx.state.switchTransition = null;
                ctx.origPar = nextParent;
                ctx.ph = nextPlaceholder;
                moveNode(wrapper, nextVideo);
                outgoingLayer?.remove();
                incomingLayer?.remove();
                videoLifecycle.clearWrapper(wrapper, [nextVideo]);
                videoLifecycle.activateCurrentVideo(nextVideo, onEnded);
            };

            if (reducedMotion) finalizeSwitch();
            else ctx.state.transitionTimer = setTimeout(finalizeSwitch, 260);
        };

        return {
            cleanupSwitchTransition,
            switchVid
        };
    };
})();
