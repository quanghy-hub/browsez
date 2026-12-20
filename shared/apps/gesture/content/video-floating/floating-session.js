(() => {
    const ext = globalThis.GestureExtension;
    const videoFloating = (ext.videoFloating = ext.videoFloating || {});

    videoFloating.createFloatingSession = (ctx, deps) => {
        const videoCollection = videoFloating.createVideoCollection(ctx, deps);
        const videoLifecycle = videoFloating.createVideoLifecycle(ctx, deps, videoCollection);
        const iframeLifecycle = videoFloating.createIframeLifecycle(ctx, deps, videoLifecycle, videoCollection);
        const videoSwitcher = videoFloating.createVideoSwitcher(ctx, deps, videoCollection, videoLifecycle);

        // The lifecycles call back into each other; these late-bound arrows close the loop.
        const restore = (skipSwitchCleanup, skipIframeRestore) => {
            videoLifecycle.restore(
                skipSwitchCleanup ? null : () => videoSwitcher.cleanupSwitchTransition(),
                skipIframeRestore ? null : (opts) => iframeLifecycle.restoreFloatedIframe(opts)
            );
        };
        const float = (video) => videoLifecycle.float(video, restore, onVideoEnded);
        const onVideoEnded = () => videoSwitcher.switchVid(1, float, onVideoEnded);
        const floatIframe = (iframe) => iframeLifecycle.floatIframe(iframe, restore);
        const switchVid = (dir) => videoSwitcher.switchVid(dir, float, onVideoEnded);
        // Discard/config-off without a normal restore: clear the iframe heartbeat interval and
        // load listener too (restoreFloatedIframe only runs its cleanup when a frame is floated,
        // and clearRefs drops the refs), then the regular video/switch restore.
        const destroy = () => {
            iframeLifecycle.restoreFloatedIframe({ clearRefs: true });
            restore(false, true);
        };

        return {
            getVideos: videoCollection.getVideos,
            updateVideoDetectionUI: videoCollection.updateVideoDetectionUI,
            applyTransform: videoLifecycle.applyTransform,
            adoptFrameKey: iframeLifecycle.adoptFrameKey,
            requestFrameKey: iframeLifecycle.requestFrameKey,
            restore,
            destroy,
            switchVid,
            floatIframe,
            float
        };
    };
})();
