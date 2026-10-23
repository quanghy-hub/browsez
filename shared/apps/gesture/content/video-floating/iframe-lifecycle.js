(() => {
    const ext = globalThis.GestureExtension;
    const videoFloating = (ext.videoFloating = ext.videoFloating || {});

    videoFloating.createIframeLifecycle = (ctx, deps, videoLifecycle, videoCollection) => {
        const { $, isFeatureEnabled, updatePlaybackOverlayUI, postToFloatedIframe } = deps;

        const resetIframePlaybackState = () => {
            Object.assign(ctx.iframePlaybackState, {
                hasVideo: false,
                paused: true,
                muted: false,
                volume: 1,
                currentTime: 0,
                duration: 0,
                bufferedEnd: 0,
                fitIdx: 0,
                zoomIdx: 0,
                rotationAngle: 0
            });
        };

        const restoreFloatedIframe = ({ clearRefs = false } = {}) => {
            if (!ctx.floatedIframe) return;
            clearInterval(ctx.iframeStatePollTimer);
            ctx.iframeStatePollTimer = 0;
            postToFloatedIframe({ command: 'set-floating-active', active: false });
            ctx.floatedIframe.setAttribute('style', ctx.iframeOrigStyle);
            ctx.iframeOrigPar?.replaceChild(ctx.floatedIframe, ctx.iframePh);
            if (!clearRefs) return;
            ctx.floatedIframe = null;
            ctx.iframeOrigPar = null;
            ctx.iframePh = null;
            resetIframePlaybackState();
        };

        const floatIframe = (iframe, restoreFunc) => {
            if (!isFeatureEnabled()) return;
            const shouldApplyLayout = !videoLifecycle.isFloatingShellOpen();
            if (ctx.floatedIframe) {
                restoreFloatedIframe();
            }
            if (ctx.curVid) {
                restoreFunc?.(false, true); // Partial restore to clear curVid
            }
            deps.ensureInitialized();
            ctx.floatedIframe = iframe;
            ctx.iframeOrigPar = iframe.parentNode;
            ctx.iframeOrigStyle = iframe.getAttribute('style') || '';
            resetIframePlaybackState();
            ctx.iframePh = videoFloating.core.utils.createPlaceholder();
            ctx.iframePh.style.cssText = `width:${iframe.offsetWidth || 300}px;height:${iframe.offsetHeight || 200}px`;
            ctx.iframeOrigPar?.replaceChild(ctx.iframePh, iframe);
            const wrapper = $('fvp-wrapper');
            videoLifecycle.clearWrapper(wrapper);
            iframe.style.cssText = 'width:100%;height:100%;border:none;position:absolute;top:0;left:0;transform-origin:center center;';
            // Moving the element reloads the player, so commands wait for its load event (see postToFloatedIframe).
            ctx.floatedIframeLoaded = false;
            const onFloatedIframeLoad = () => {
                if (ctx.floatedIframe !== iframe) return;
                ctx.floatedIframeLoaded = true;
                postToFloatedIframe({ command: 'set-floating-active', active: true });
                postToFloatedIframe({ command: 'get-state' });
            };
            iframe.addEventListener('load', onFloatedIframeLoad, { once: true });
            wrapper.appendChild(iframe);
            iframe.style.transform = '';
            iframe.style.objectFit = '';
            videoLifecycle.showFloatingShell({
                applySavedLayout: shouldApplyLayout,
                isCurrent: () => ctx.floatedIframe === iframe
            });
            ctx.menuRef?.hide();
            videoCollection.updateVideoOrderUI(null);
            updatePlaybackOverlayUI?.();
            // Cross-origin players can't be observed directly, so state is polled while visible only.
            ctx.iframeStatePollTimer = setInterval(() => {
                if (!document.hidden) postToFloatedIframe({ command: 'get-state' });
            }, 180);
        };

        return {
            resetIframePlaybackState,
            restoreFloatedIframe,
            floatIframe
        };
    };
})();
