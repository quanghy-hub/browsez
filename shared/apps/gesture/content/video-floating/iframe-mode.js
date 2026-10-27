(() => {
    const ext = globalThis.GestureExtension;
    const videoFloating = (ext.videoFloating = ext.videoFloating || {});

    videoFloating.createIframeController = () => {
        let isFloatingActive = false;
        // Inline object-fit/object-position overridden while floated, restored when the frame is put back
        // (with Element.moveBefore the document survives the round trip, so nothing may leak).
        const forcedVideoStyles = new Map();

        const ensureCenterStyle = () => {
            if (document.getElementById('fvp-iframe-center-style')) return;
            const style = document.createElement('style');
            style.id = 'fvp-iframe-center-style';
            style.textContent = `
                html.fvp-iframe-floating, html.fvp-iframe-floating body { height: 100% !important; width: 100% !important; margin: 0 !important; padding: 0 !important; background: #000 !important; overflow: hidden !important; }
                html.fvp-iframe-floating body { display: flex !important; align-items: center !important; justify-content: center !important; }
                html.fvp-iframe-floating .video, html.fvp-iframe-floating #jsVideo { width: 100% !important; height: 100% !important; display: flex !important; align-items: center !important; justify-content: center !important; background: #000 !important; }
                html.fvp-iframe-floating .video-container, html.fvp-iframe-floating #jsVideoContainer, html.fvp-iframe-floating .plyr, html.fvp-iframe-floating .plyr__video-wrapper { width: 100% !important; height: 100% !important; display: flex !important; align-items: center !important; justify-content: center !important; background: #000 !important; }
                html.fvp-iframe-floating video { width: auto !important; height: auto !important; max-width: 100% !important; max-height: 100% !important; object-fit: contain !important; object-position: center center !important; background: transparent !important; position: relative !important; top: auto !important; left: auto !important; transform: none !important; }
                html.fvp-iframe-floating .video-placeholder, html.fvp-iframe-floating .video-icon { z-index: 2; }
            `;
            (document.head || document.documentElement).appendChild(style);
        };

        const FORCED_PROPS = [
            ['object-fit', 'contain'],
            ['object-position', 'center center']
        ];
        const forceContainOnVideos = () => {
            try {
                document.querySelectorAll('video').forEach((video) => {
                    if (!forcedVideoStyles.has(video)) {
                        forcedVideoStyles.set(
                            video,
                            FORCED_PROPS.map(([prop]) => [prop, video.style.getPropertyValue(prop), video.style.getPropertyPriority(prop)])
                        );
                    }
                    FORCED_PROPS.forEach(([prop, value]) => video.style.setProperty(prop, value, 'important'));
                });
            } catch {
                void 0;
            }
        };
        const releaseForcedVideoStyles = () => {
            forcedVideoStyles.forEach((saved, video) => {
                try {
                    saved.forEach(([prop, value, priority]) => {
                        if (value) video.style.setProperty(prop, value, priority);
                        else video.style.removeProperty(prop);
                    });
                } catch {
                    void 0;
                }
            });
            forcedVideoStyles.clear();
        };

        // A reloaded embed (moved without Element.moveBefore) may show its own big play button; click it
        // so the user does not have to start playback twice. Never done for a frame that kept its state.
        const tryAutoPlayEmbed = () => {
            try {
                const playBtn = document.getElementById('jsReadyPlay') || document.querySelector('.video-icon__play');
                if (playBtn && playBtn.offsetParent !== null) playBtn.click();
            } catch {
                void 0;
            }
        };
        const autoPlayTimers = [];

        const setFloatingActive = (active, { reloaded = false } = {}) => {
            isFloatingActive = active;
            autoPlayTimers.splice(0).forEach(clearTimeout);
            if (!active) {
                document.documentElement?.classList?.remove('fvp-iframe-floating');
                document.getElementById('fvp-iframe-center-style')?.remove();
                releaseForcedVideoStyles();
                return;
            }
            // Created on first activation only, so embedded frames on ordinary pages carry no extension DOM.
            ensureCenterStyle();
            document.documentElement?.classList?.add('fvp-iframe-floating');
            forceContainOnVideos();
            if (reloaded) {
                tryAutoPlayEmbed();
                autoPlayTimers.push(setTimeout(tryAutoPlayEmbed, 800), setTimeout(tryAutoPlayEmbed, 1800));
            }
        };

        const getFloatingActive = () => isFloatingActive;

        const channel = videoFloating.createFrameChannel();

        const videoManager = videoFloating.createIframeVideoManager({
            onStateChange: () => messageBridge.postIframeState()
        });

        const messageBridge = videoFloating.createIframeMessageBridge({
            videoManager,
            setFloatingActive,
            channel
        });

        const gestures = videoFloating.createIframeGestures({
            videoManager,
            getFloatingActive,
            postIframeState: () => messageBridge.postIframeState()
        });

        const uninstallMessageBridge = messageBridge.install();
        const uninstallGestures = gestures.install();

        const onVideoPlay = (event) => {
            const video = event.target;
            if (!(video instanceof HTMLMediaElement) || !video.isConnected) return;
            videoManager.setActiveIframeVideo(video);
            messageBridge.postIframeState();
        };
        window.addEventListener('play', onVideoPlay, true);

        // Event-driven (DOM/media changes) plus a slow heartbeat; paused while the tab is hidden.
        const detection = videoFloating.core.utils.createDetectionScheduler(() => messageBridge.reportVideos({ force: true }));
        messageBridge.reportVideos();

        return {
            onConfigChange() {},
            destroy() {
                setFloatingActive(false);
                videoManager.unbindActiveIframeState();
                uninstallMessageBridge();
                uninstallGestures();
                channel.destroy();
                window.removeEventListener('play', onVideoPlay, true);
                detection.destroy();
            }
        };
    };
})();
