(() => {
    const ext = globalThis.GestureExtension;
    const videoFloating = (ext.videoFloating = ext.videoFloating || {});

    videoFloating.createVideoCollection = (ctx, deps) => {
        const { $, getDirectVideos, getDirectVideoSequence, getTrackedIframeEntries, isFeatureEnabled, updateLeftPanelLayout } = deps;

        const getSwitchVideos = () => (typeof getDirectVideoSequence === 'function' ? getDirectVideoSequence() : getDirectVideos());

        const getVideos = () => {
            const liveVideos = getSwitchVideos();
            const merged = [];
            const seen = new Set();

            for (const video of liveVideos) {
                if (!video || seen.has(video)) continue;
                seen.add(video);
                merged.push(video);
            }

            const insertAtPlaceholder = (video, placeholder) => {
                if (!video?.isConnected || seen.has(video)) return;
                let inserted = false;
                if (placeholder?.isConnected) {
                    const utils = videoFloating.core.utils;
                    const allNodes = utils?.queryAllDeep
                        ? utils.queryAllDeep('video, audio, .fvp-ph')
                        : typeof document !== 'undefined'
                          ? [...document.querySelectorAll('video, audio, .fvp-ph')]
                          : [];
                    const phIndex = allNodes.indexOf(placeholder);
                    if (phIndex >= 0) {
                        let insertAt = 0;
                        for (let i = 0; i < phIndex; i++) {
                            const node = allNodes[i];
                            if (seen.has(node)) {
                                insertAt = merged.indexOf(node) + 1;
                            }
                        }
                        merged.splice(insertAt, 0, video);
                        seen.add(video);
                        inserted = true;
                    }
                }
                if (!inserted) {
                    merged.push(video);
                    seen.add(video);
                }
            };

            if (ctx.state.switchTransition?.nextVideo) {
                insertAtPlaceholder(ctx.state.switchTransition.nextVideo, ctx.state.switchTransition.nextPlaceholder);
            }
            if (ctx.curVid) {
                insertAtPlaceholder(ctx.curVid, ctx.ph);
            }

            return merged;
        };

        const getVideoOrderInfo = (video = ctx.curVid) => {
            if (!video) return { index: 0, total: 0 };
            const list = getVideos();
            const index = list.indexOf(video);
            return {
                index: index >= 0 ? index + 1 : 1,
                total: Math.max(list.length, 1)
            };
        };

        const updateVideoOrderUI = (video = ctx.curVid) => {
            const badge = $('fvp-video-order');
            if (!badge) return;
            if (ctx.floatedIframe || !video) {
                badge.hidden = true;
                badge.textContent = '';
                updateLeftPanelLayout?.();
                return;
            }
            const order = getVideoOrderInfo(video);
            badge.hidden = false;
            badge.textContent = `${order.index}/${order.total}`;
            badge.title = `Video ${order.index} / ${order.total}`;
            updateLeftPanelLayout?.();
        };

        // Returns the media count it found: the detection scheduler reads it to decide whether this
        // frame is idle (nothing to float) and can slow its poll down.
        const updateVideoDetectionUI = () => {
            // Prune even while disabled, or detached frames accumulate in the map indefinitely.
            for (const frame of [...ctx.iframeVideoMap.keys()]) if (!frame?.isConnected) ctx.iframeVideoMap.delete(frame);
            if (!isFeatureEnabled()) {
                ctx.iconRef?.hide();
                ctx.menuRef?.hide();
                return 0;
            }
            const directVideos = getVideos();
            const tracked = getTrackedIframeEntries(ctx.iframeVideoMap, directVideos).length;
            let fallbackIframeCount = 0;
            try {
                fallbackIframeCount = videoFloating.media.detector.getUntrackedVideoIframes(
                    new Set(ctx.iframeVideoMap.keys()),
                    directVideos
                ).length;
            } catch {
                // Detection is best-effort.
            }
            const count = directVideos.length + tracked + fallbackIframeCount;
            // Host page removed the shell nodes: re-attach them via ensureInitialized.
            if (ctx.iconRef && ctx.iconRef.element && !ctx.iconRef.element.isConnected) deps.ensureInitialized?.();
            // Lazily build the floating UI the first time media shows up on the page.
            if (!ctx.iconRef) {
                if (count <= 0) return 0;
                deps.ensureInitialized?.();
                if (!ctx.iconRef) return count;
            }
            if (count > 0) {
                ctx.iconRef.show();
                ctx.iconRef.setBadge(count);
            } else {
                ctx.iconRef.hide();
            }
            return count;
        };

        return {
            getSwitchVideos,
            getVideos,
            updateVideoDetectionUI,
            updateVideoOrderUI
        };
    };
})();
