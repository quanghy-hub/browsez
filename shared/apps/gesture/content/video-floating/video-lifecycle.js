(() => {
    const ext = globalThis.GestureExtension;
    const videoFloating = (ext.videoFloating = ext.videoFloating || {});
    const { FIT_MODES, ZOOM_LEVELS } = videoFloating;

    videoFloating.createVideoLifecycle = (ctx, deps, videoCollection) => {
        const {
            $,
            isFeatureEnabled,
            loadLayout,
            ensureLayoutReady,
            formatTime,
            applyBoxLayout,
            updateLeftPanelLayout,
            updateVolUI,
            updateSpeedUI,
            updatePlaybackOverlayUI
        } = deps;

        const { captureVideoPresentation, restoreVideoPresentation, restoreNode, moveNode } = videoFloating.presentationHelper;
        const { buildMediaTransform, isSidewaysAngle } = videoFloating.core.utils;

        const isFloatingShellOpen = () => !!(ctx.box && ctx.box.style.display !== 'none');

        const showFloatingShell = ({ applySavedLayout = false, isCurrent = () => true } = {}) => {
            if (!ctx.box) return;
            ctx.box.style.display = 'flex';
            if (!applySavedLayout) {
                updateLeftPanelLayout?.();
                return;
            }
            applyBoxLayout(loadLayout());
            ensureLayoutReady().then((layout) => {
                if (layout && isFloatingShellOpen() && isCurrent()) applyBoxLayout(layout);
            });
        };

        const applyTransform = () => {
            const video = ctx.curVid;
            if (!video) return;
            const sideways = isSidewaysAngle(ctx.rotationAngle);
            video.style.transform = buildMediaTransform({ angle: ctx.rotationAngle, zoom: ZOOM_LEVELS[ctx.zoomIdx] });
            video.style.objectFit = sideways ? 'contain' : FIT_MODES[ctx.fitIdx];
            // Some pages (TikTok) keep the playing <video> at opacity:0 and paint a canvas copy instead;
            // inside the shell there is no canvas, so the video itself must show. The captured original
            // style (with its opacity) comes back on restore.
            video.style.opacity = '1';
            video.classList?.toggle('fvp-rotated-side', sideways);
        };

        let lastProgressText = '';
        let lastBufferWidth = '';

        const renderProgress = () => {
            const video = ctx.curVid;
            if (!video || !Number.isFinite(video.duration) || video.duration <= 0) {
                const seek = $('fvp-seek');
                if (seek && !ctx.state.isSeeking) seek.value = 0;
                const buffer = $('fvp-buffer');
                if (buffer && lastBufferWidth !== '0%') {
                    lastBufferWidth = '0%';
                    buffer.style.width = '0%';
                }
                return;
            }
            if (!ctx.state.isSeeking) {
                const seek = $('fvp-seek');
                const nextSeek = Math.max(0, Math.min(10000, (video.currentTime / video.duration) * 10000));
                if (seek) seek.value = nextSeek;
                const td = $('fvp-time-display');
                const nextText = `${formatTime(video.currentTime)}/${formatTime(video.duration)}`;
                if (td && nextText !== lastProgressText) {
                    lastProgressText = nextText;
                    td.textContent = nextText;
                }
            }
            if (video.buffered?.length) {
                const buffer = $('fvp-buffer');
                const pct = Math.max(0, Math.min(100, (video.buffered.end(video.buffered.length - 1) / video.duration) * 100));
                const nextWidth = `${pct.toFixed(1)}%`;
                if (buffer && nextWidth !== lastBufferWidth) {
                    lastBufferWidth = nextWidth;
                    buffer.style.width = nextWidth;
                }
            }
        };

        let progressWatchdog = 0;
        const stopProgressLoop = () => {
            if (ctx.state.rafId) {
                cancelAnimationFrame(ctx.state.rafId);
                ctx.state.rafId = null;
            }
            if (progressWatchdog) {
                clearTimeout(progressWatchdog);
                progressWatchdog = 0;
            }
        };

        // Animation frames only while playing (a smooth seek bar); paused media is redrawn by its
        // timeupdate/seeked/progress events, so an idle floating box costs nothing per frame.
        const startProgressLoop = () => {
            stopProgressLoop();
            const tick = () => {
                ctx.state.rafId = null;
                if (!ctx.curVid) return;
                // The page can swap its <video> out mid-session; stop drawing and put the box away
                // instead of spinning frames on a detached node forever.
                if (!ctx.curVid.isConnected) {
                    restore();
                    return;
                }
                renderProgress();
                if (!ctx.curVid.paused) ctx.state.rafId = requestAnimationFrame(tick);
                // Paused media draws nothing per frame, but the page can still detach it: keep a
                // slow watchdog alive so the !isConnected check above reruns and the zombie box goes.
                else progressWatchdog = setTimeout(tick, 1000);
            };
            ctx.state.rafId = requestAnimationFrame(tick);
        };

        const clearWrapper = (wrapper, keepNodes = []) => {
            if (!wrapper) return;
            const keep = new Set(keepNodes.filter(Boolean));
            [...wrapper.childNodes].forEach((node) => {
                if (!keep.has(node)) node.remove();
            });
        };

        // Listeners, not on* properties: the page keeps its own onplay/onended handlers.
        let unbindCurrentVideo = () => {};
        const bindCurrentVideo = (video, onEnded) => {
            unbindCurrentVideo();
            if (!video) return;
            const onRedraw = () => {
                if (video.paused) renderProgress();
            };
            const listeners = [
                [
                    'play',
                    () => {
                        updatePlaybackOverlayUI?.();
                        startProgressLoop();
                    }
                ],
                [
                    'pause',
                    () => {
                        updatePlaybackOverlayUI?.();
                        renderProgress();
                    }
                ],
                [
                    'ended',
                    () => {
                        updatePlaybackOverlayUI?.();
                        onEnded?.();
                    }
                ],
                ...['timeupdate', 'seeked', 'durationchange', 'progress', 'loadedmetadata'].map((type) => [type, onRedraw])
            ];
            listeners.forEach(([type, fn]) => video.addEventListener(type, fn));
            unbindCurrentVideo = () => {
                listeners.forEach(([type, fn]) => video.removeEventListener(type, fn));
                unbindCurrentVideo = () => {};
            };
        };

        const syncTransformButtons = () => {
            const fit = $('fvp-fit');
            if (fit) fit.textContent = videoFloating.FIT_ICONS?.[ctx.fitIdx] || '⤢';
            const zoom = $('fvp-zoom');
            if (zoom) zoom.textContent = videoFloating.ZOOM_ICONS?.[ctx.zoomIdx] || '+';
            const rotate = $('fvp-rotate');
            if (rotate) rotate.style.transform = `rotate(${ctx.rotationAngle || 0}deg)`;
        };

        const activateCurrentVideo = (video, onEnded) => {
            if (!video) return;
            ctx.curVid = video;
            ctx.zoomIdx = 0;
            ctx.rotationAngle = 0;
            applyTransform();
            syncTransformButtons();
            updateVolUI();
            updateSpeedUI?.();
            videoCollection.updateVideoOrderUI(video);
            updatePlaybackOverlayUI?.();
            bindCurrentVideo(video, onEnded);
            renderProgress();
            startProgressLoop();

            if (!video.src && !video.currentSrc && !video.srcObject) {
                const detector = videoFloating.media?.detector;
                const candidate = detector?.getVideoSourceCandidate?.(video);
                if (candidate && typeof candidate === 'string') {
                    const isM3u8 = candidate.includes('m3u8') || video.dataset?.type === 'm3u8';
                    if (isM3u8) {
                        try {
                            videoFloating.core.utils.postToPageWorld({
                                type: 'fvp-page-attach-hls',
                                url: new URL(candidate, location.href).href
                            });
                        } catch {
                            /* ignore */
                        }
                    } else {
                        video.src = candidate;
                    }
                }
            }

            video.play().catch(() => {
                updatePlaybackOverlayUI?.();
            });
        };

        const restore = (cleanupSwitchTransition, restoreFloatedIframe) => {
            // A pending feed handoff (TikTok next/previous) must not float a new video after the
            // user already closed the box: it fires on the feed's next play event, seconds later.
            ctx.cancelFeedFollow?.();
            stopProgressLoop();
            unbindCurrentVideo();
            if (ctx.state.seekApplyRaf) {
                cancelAnimationFrame(ctx.state.seekApplyRaf);
                ctx.state.seekApplyRaf = 0;
            }
            clearTimeout(ctx.state.transitionTimer);
            ctx.state.transitionTimer = 0;
            ctx.state.isSwitchingVideo = false;

            const transitionRestored = cleanupSwitchTransition ? cleanupSwitchTransition() : false;
            ctx.state.pendingSeekRatio = null;
            ctx.state.seekPreviewRatio = null;
            ctx.state.isSeeking = false;
            ctx.state.seekDragActive = false;

            // page-api keeps its own handle on the HLS instance it attached, whichever video it is on now.
            videoFloating.core.utils.postToPageWorld({ type: 'fvp-page-destroy-hls' });

            if (ctx.floatedIframe) {
                restoreFloatedIframe?.({ clearRefs: true });
            } else if (!transitionRestored && ctx.curVid) {
                restoreNode(ctx.curVid, ctx.origPar, ctx.ph);
                restoreVideoPresentation(ctx.curVid);
                ctx.curVid = null;
            }
            ctx.origPar = null;
            ctx.ph = null;
            lastProgressText = '';
            lastBufferWidth = '';

            clearWrapper($('fvp-wrapper'));
            if (ctx.box) ctx.box.style.display = 'none';
            ctx.videoSequence = [];
            ctx.zoomIdx = 0;
            ctx.rotationAngle = 0;
            syncTransformButtons();
            updateLeftPanelLayout?.();
            videoCollection.updateVideoOrderUI(null);
            updatePlaybackOverlayUI?.();
        };

        const float = (video, restoreFunc, onEnded) => {
            if (!isFeatureEnabled()) return;
            const shouldApplyLayout = !isFloatingShellOpen();

            if (ctx.floatedIframe) {
                restoreFunc?.();
            }
            if (ctx.curVid && ctx.curVid !== video) {
                restoreFunc?.();
            }
            if (ctx.curVid === video || !video?.isConnected || !video.parentNode) return;

            deps.ensureInitialized();
            const wrapper = $('fvp-wrapper');
            if (!wrapper) return;
            ctx.videoSequence = videoCollection.getSwitchVideos();
            ctx.origPar = video.parentNode;
            ctx.curVid = video;

            captureVideoPresentation(video);
            ctx.ph = videoFloating.core.utils.createPlaceholder();
            ctx.ph.style.cssText = `width:${video.offsetWidth || 300}px;height:${video.offsetHeight || 200}px`;
            ctx.origPar.insertBefore(ctx.ph, video);

            clearWrapper(wrapper);
            moveNode(wrapper, video);
            video.style.objectFit = FIT_MODES[ctx.fitIdx];

            showFloatingShell({
                applySavedLayout: shouldApplyLayout,
                isCurrent: () => ctx.curVid === video
            });
            ctx.menuRef?.hide();
            updatePlaybackOverlayUI?.();
            activateCurrentVideo(video, onEnded);
        };

        return {
            isFloatingShellOpen,
            showFloatingShell,
            applyTransform,
            stopProgressLoop,
            startProgressLoop,
            clearWrapper,
            activateCurrentVideo,
            unbindCurrentVideo: () => unbindCurrentVideo(),
            restore,
            float
        };
    };
})();
