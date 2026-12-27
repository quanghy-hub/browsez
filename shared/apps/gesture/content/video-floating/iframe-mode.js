(() => {
    const ext = globalThis.GestureExtension;
    const videoFloating = (ext.videoFloating = ext.videoFloating || {});

    // Mirrors that serve the page but are not allowed to mint playback tokens leave the player
    // showing "#403 Secure playback failed."; the page itself declares the working host in
    // <link rel="canonical">, so following it is the shortest path to a playable video.
    const MIRROR_FAILURE_PATTERN = /#403 Secure playback failed|#403 Forbidden/;
    const MIRROR_RECOVERY_KEY = 'fvp-mirror-recovery';
    const MIRROR_RECOVERY_TRIES = [1200, 2600, 4200];

    const resolveMirrorTarget = ({ pageUrl, canonical, failed }) => {
        if (!failed || !canonical) return '';
        let current;
        let target;
        try {
            current = new URL(pageUrl);
            target = new URL(canonical, pageUrl);
        } catch {
            return '';
        }
        if (target.protocol !== 'https:' && !(current.protocol === 'http:' && target.protocol === 'http:')) return '';
        if (target.host === current.host) return '';
        if (target.pathname !== current.pathname) return '';
        return target.href;
    };

    videoFloating.mirrorRecovery = { resolveMirrorTarget };

    videoFloating.createIframeController = () => {
        let isFloatingActive = false;
        // Inline object-fit/object-position overridden while floated, restored when the frame is put back
        // (with Element.moveBefore the document survives the round trip, so nothing may leak).
        // WeakMap: detached videos are not retained; they need no style restoration once gone.
        const forcedVideoStyles = new WeakMap();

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
            document.querySelectorAll('video').forEach((video) => {
                const saved = forcedVideoStyles.get(video);
                if (!saved) return;
                try {
                    saved.forEach(([prop, value, priority]) => {
                        if (value) video.style.setProperty(prop, value, priority);
                        else video.style.removeProperty(prop);
                    });
                } catch {
                    void 0;
                }
                forcedVideoStyles.delete(video);
            });
        };

        // Videos created/swapped in after activation must get the forced styles too; watch additions
        // (childList only, so restyling never retriggers) while floating is active.
        let forcedStyleObserver = null;
        const observeForcedVideos = () => {
            if (forcedStyleObserver || typeof MutationObserver !== 'function' || !document.body) return;
            forcedStyleObserver = new MutationObserver((records) => {
                const addedVideo = records.some((record) =>
                    [...record.addedNodes].some(
                        (node) =>
                            node?.tagName === 'VIDEO' ||
                            (typeof node?.querySelector === 'function' && node.querySelector('video'))
                    )
                );
                if (addedVideo) forceContainOnVideos();
            });
            forcedStyleObserver.observe(document.documentElement, { childList: true, subtree: true });
        };
        const stopObservingForcedVideos = () => {
            forcedStyleObserver?.disconnect();
            forcedStyleObserver = null;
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

        // Player embeds that cap free previews (watch N seconds, then pause and revert any forward
        // seek) expose that cap as listeners on their player instance in the page world, not as a
        // short manifest. Ask the page-world half of this bridge to detach those listeners; players
        // without one ignore the message.
        const suspendPlayerCap = () => {
            try {
                window.postMessage({ source: videoFloating.FVP_IFRAME_BRIDGE || 'fvp-page-bridge', type: 'fvp-page-suspend-guards' }, '*');
            } catch {
                // Same-window bridge is best-effort.
            }
        };

        const setFloatingActive = (active, { reloaded = false } = {}) => {
            isFloatingActive = active;
            autoPlayTimers.splice(0).forEach(clearTimeout);
            if (!active) {
                stopObservingForcedVideos();
                document.documentElement?.classList?.remove('fvp-iframe-floating');
                document.getElementById('fvp-iframe-center-style')?.remove();
                releaseForcedVideoStyles();
                return;
            }
            // Created on first activation only, so embedded frames on ordinary pages carry no extension DOM.
            ensureCenterStyle();
            document.documentElement?.classList?.add('fvp-iframe-floating');
            forceContainOnVideos();
            observeForcedVideos();
            suspendPlayerCap();
            if (reloaded) {
                tryAutoPlayEmbed();
                autoPlayTimers.push(setTimeout(tryAutoPlayEmbed, 800), setTimeout(tryAutoPlayEmbed, 1800));
            }
        };

        const getFloatingActive = () => isFloatingActive;

        const recoverFromDeadMirror = () => {
            if (document.hidden) return;
            if (videoManager?.getOwnVideoCount?.() > 0) return;
            const body = document.body;
            if (!body || typeof body.textContent !== 'string') return;
            if (!MIRROR_FAILURE_PATTERN.test(body.textContent)) return;
            let topWin;
            try {
                topWin = window.top;
                if (!topWin || topWin === window) return;
                // Reading document throws unless the whole frame chain is same-origin.
                void topWin.document;
            } catch {
                return;
            }
            const canonical = topWin.document.querySelector('link[rel="canonical"]')?.getAttribute('href') || '';
            const target = resolveMirrorTarget({ pageUrl: topWin.location.href, canonical, failed: true });
            if (!target) return;
            try {
                if (topWin.sessionStorage.getItem(MIRROR_RECOVERY_KEY) === target) return;
                topWin.sessionStorage.setItem(MIRROR_RECOVERY_KEY, target);
            } catch {
                // Storage can be blocked; the redirect below is still a single navigation.
            }
            try {
                topWin.location.replace(target);
            } catch {
                // Cross-origin top: nothing to do from here.
            }
        };

        const mirrorRecoveryTimers = MIRROR_RECOVERY_TRIES.map((delay) => setTimeout(recoverFromDeadMirror, delay));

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
            if (isFloatingActive) forceContainOnVideos();
            messageBridge.postIframeState();
        };
        window.addEventListener('play', onVideoPlay, true);

        // Event-driven (DOM/media changes) plus a slow heartbeat; paused while the tab is hidden.
        const detection = videoFloating.core.utils.createDetectionScheduler(() => messageBridge.reportVideos({ force: true }));
        messageBridge.reportVideos();

        return {
            onConfigChange() {},
            destroy() {
                mirrorRecoveryTimers.forEach((timer) => clearTimeout(timer));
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
