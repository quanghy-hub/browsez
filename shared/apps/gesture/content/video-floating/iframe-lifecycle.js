(() => {
    const ext = globalThis.GestureExtension;
    const videoFloating = (ext.videoFloating = ext.videoFloating || {});

    videoFloating.createIframeLifecycle = (ctx, deps, videoLifecycle, videoCollection) => {
        const { $, isFeatureEnabled, updatePlaybackOverlayUI, postToFloatedIframe } = deps;
        const { moveNode, restoreNode } = videoFloating.presentationHelper;
        // The agent pushes state on every media event; this heartbeat only catches what events miss.
        const STATE_HEARTBEAT_MS = 1000;
        let detachLoadListener = () => {};
        let floatedFrameReloaded = false;

        const resetIframePlaybackState = () => {
            Object.assign(ctx.iframePlaybackState, {
                hasVideo: false,
                paused: true,
                muted: false,
                volume: 1,
                playbackRate: 1,
                currentTime: 0,
                duration: 0,
                bufferedEnd: 0,
                videoWidth: 0,
                videoHeight: 0,
                fitIdx: 0,
                zoomIdx: 0,
                rotationAngle: 0
            });
        };

        // Tells this document's page world (page-api.js) whether a player is currently floating. While
        // it is, the host page's own progress metering is not allowed to see the player's messages, so a
        // seek cannot be read as a preview limit and tear the player down.
        const setPageGuardMode = (active) => {
            try {
                window.postMessage(
                    { source: videoFloating.FVP_IFRAME_BRIDGE || 'fvp-page-bridge', type: 'fvp-page-guard-mode', active: !!active },
                    '*'
                );
            } catch {
                // Bridge delivery is best-effort.
            }
        };

        // handed to adoptFrameKey by the controller. The request carries nothing secret, so '*' is fine.
        const requestFrameKey = (iframe) => {
            try {
                iframe.contentWindow?.postMessage({ type: 'fvp-iframe-hello' }, '*');
            } catch {
                // The frame may be navigating.
            }
        };

        // A key for the floated frame: the first one, or a new document after the player navigated.
        const adoptFrameKey = (iframe, key) => {
            if (ctx.floatedIframe !== iframe || !videoFloating.isFrameKey(key) || key === ctx.floatedIframeKey) return;
            ctx.floatedIframeKey = key;
            postToFloatedIframe({ command: 'set-floating-active', active: true, reloaded: floatedFrameReloaded });
            postToFloatedIframe({ command: 'get-state' });
        };

        const onFloatedFrameReloaded = (iframe) => {
            if (ctx.floatedIframe !== iframe) return;
            floatedFrameReloaded = true;
            ctx.floatedIframeKey = '';
        };

        const restoreFloatedIframe = ({ clearRefs = false } = {}) => {
            const iframe = ctx.floatedIframe;
            if (!iframe) return;
            clearInterval(ctx.iframeStatePollTimer);
            ctx.iframeStatePollTimer = 0;
            detachLoadListener();
            postToFloatedIframe({ command: 'set-floating-active', active: false });
            iframe.classList?.remove('fvp-rotated-side');
            if (ctx.iframeOrigStyle === null) iframe.removeAttribute('style');
            else iframe.setAttribute('style', ctx.iframeOrigStyle);
            // An iframe the page itself removed (detached, no parent) must not be resurrected into
            // the page on the new route; drop it and its placeholder instead. One still parented to
            // the wrapper (only the shell was detached) restores normally.
            if (!iframe.isConnected && !iframe.parentNode) {
                iframe.remove();
                ctx.iframePh?.remove?.();
                ctx.iframeFrameKeys.delete(iframe);
            } else if (!restoreNode(iframe, ctx.iframeOrigPar, ctx.iframePh)) ctx.iframeFrameKeys.delete(iframe);
            setPageGuardMode(false);
            ctx.floatedIframeKey = '';
            if (!clearRefs) return;
            ctx.floatedIframe = null;
            ctx.iframeOrigPar = null;
            ctx.iframePh = null;
            ctx.iframeOrigStyle = null;
            resetIframePlaybackState();
        };

        const floatIframe = (iframe, restoreFunc) => {
            if (!isFeatureEnabled() || !iframe?.parentNode) return;
            const shouldApplyLayout = !videoLifecycle.isFloatingShellOpen();
            if (ctx.floatedIframe) {
                restoreFloatedIframe({ clearRefs: true });
            }
            if (ctx.curVid) {
                restoreFunc?.(false, true); // Partial restore to clear curVid
            }
            deps.ensureInitialized();
            const wrapper = $('fvp-wrapper');
            if (!wrapper) return;
            ctx.floatedIframe = iframe;
            ctx.floatedIframeKey = '';
            ctx.iframeOrigPar = iframe.parentNode;
            ctx.iframeOrigStyle = iframe.getAttribute('style');
            resetIframePlaybackState();
            ctx.iframePh = videoFloating.core.utils.createPlaceholder();
            ctx.iframePh.style.cssText = `width:${iframe.offsetWidth || 300}px;height:${iframe.offsetHeight || 200}px`;
            ctx.iframeOrigPar.insertBefore(ctx.iframePh, iframe);
            videoLifecycle.clearWrapper(wrapper);
            iframe.style.cssText = 'width:100%;height:100%;border:none;position:absolute;top:0;left:0;transform-origin:center center;';

            // With moveBefore the player keeps playing and its agent keeps its key; otherwise it reloads
            // and a fresh agent announces itself after the load event.
            const kept = moveNode(wrapper, iframe);
            floatedFrameReloaded = !kept;
            if (!kept) ctx.iframeFrameKeys.delete(iframe);
            const onLoad = (event) => {
                if (event && event.isTrusted === false) return;
                if (ctx.floatedIframe !== iframe) return;
                // Any load after the float is a fresh document (reload, or the player navigated).
                onFloatedFrameReloaded(iframe);
                requestFrameKey(iframe);
            };
            iframe.addEventListener('load', onLoad);
            detachLoadListener = () => {
                iframe.removeEventListener('load', onLoad);
                detachLoadListener = () => {};
            };
            const knownKey = kept ? ctx.iframeFrameKeys.get(iframe) : '';
            if (knownKey) adoptFrameKey(iframe, knownKey);
            if (kept) requestFrameKey(iframe);
            setPageGuardMode(true);

            videoLifecycle.showFloatingShell({
                applySavedLayout: shouldApplyLayout,
                isCurrent: () => ctx.floatedIframe === iframe
            });
            ctx.menuRef?.hide();
            videoCollection.updateVideoOrderUI(null);
            updatePlaybackOverlayUI?.();
            ctx.iframeStatePollTimer = setInterval(() => {
                if (!iframe.isConnected) {
                    // Frame was removed from the document: stop polling and fully clear the shell.
                    if (ctx.floatedIframe === iframe) {
                        restoreFloatedIframe({ clearRefs: true });
                        if (ctx.box) ctx.box.style.display = 'none';
                        videoCollection.updateVideoOrderUI(null);
                        updatePlaybackOverlayUI?.();
                    } else clearInterval(ctx.iframeStatePollTimer);
                    return;
                }
                if (!document.hidden) postToFloatedIframe({ command: 'get-state' });
            }, STATE_HEARTBEAT_MS);
        };

        return {
            resetIframePlaybackState,
            restoreFloatedIframe,
            floatIframe,
            adoptFrameKey,
            requestFrameKey,
            onFloatedFrameReloaded
        };
    };
})();
