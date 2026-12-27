(() => {
    const ext = globalThis.GestureExtension;
    const videoFloating = (ext.videoFloating = ext.videoFloating || {});
    videoFloating.core = videoFloating.core || {};

    videoFloating.createTopFrameController = () => {
        const ctx = videoFloating.core.createContext();

        const layoutManager = videoFloating.ui.createLayoutManager(ctx);
        const shell = videoFloating.ui.createShell(ctx);
        const autoSync = videoFloating.media.createAutoSync(ctx);
        const menu = videoFloating.ui.createMenu(ctx);

        // Commands to the floated player go over the extension channel (frame-channel.js), addressed to the
        // routing key its agent announced; nothing is sent until that key is known.
        const channel = videoFloating.createFrameChannel();
        ctx.cleanup.push(() => channel.destroy());
        const postToFloatedIframe = (cmd) => {
            if (!ctx.floatedIframe || !ctx.floatedIframeKey) return;
            channel.send(ctx.floatedIframeKey, { kind: 'command', ...cmd, replyTo: channel.key, root: ctx.floatedIframeKey });
        };

        // Playback fields the agent may report, with their types; anything else is dropped.
        const IFRAME_STATE_FIELDS = {
            hasVideo: 'boolean',
            paused: 'boolean',
            muted: 'boolean',
            volume: 'number',
            playbackRate: 'number',
            currentTime: 'number',
            duration: 'number',
            bufferedEnd: 'number',
            videoWidth: 'number',
            videoHeight: 'number'
        };
        const applyIframeState = (state) => {
            for (const [field, type] of Object.entries(IFRAME_STATE_FIELDS)) {
                const value = state[field];
                if (typeof value === type && (type !== 'number' || Number.isFinite(value))) ctx.iframePlaybackState[field] = value;
            }
        };

        videoFloating.interactions.floatedIframeSeek = {
            getDuration: () => ctx.iframePlaybackState.duration || 0,
            getCurrentTime: () => ctx.iframePlaybackState.currentTime || 0,
            seekToRatio: (ratio) => postToFloatedIframe({ command: 'seek-to-ratio', ratio: videoFloating.core.utils.clamp(ratio, 0, 1) })
        };
        ctx.cleanup.push(() => {
            videoFloating.interactions.floatedIframeSeek = null;
        });

        const floatingSession = videoFloating.createFloatingSession(ctx, {
            el: videoFloating.core.utils.el,
            $: videoFloating.core.utils.$,
            getDirectVideos: videoFloating.media.detector.getDirectVideos,
            getDirectVideoSequence: videoFloating.media.detector.getDirectVideoSequence,
            getTrackedIframeEntries: videoFloating.media.detector.getTrackedIframeEntries,
            isFeatureEnabled: videoFloating.core.config.isFeatureEnabled,
            loadLayout: videoFloating.core.config.loadLayout,
            ensureLayoutReady: videoFloating.core.config.ensureLayoutReady,
            formatTime: videoFloating.core.utils.formatTime,
            applyBoxLayout: layoutManager.applyBoxLayout,
            updateLeftPanelLayout: layoutManager.updateLeftPanelLayout,
            updateVolUI: () => uiControls.updateVolUI(),
            updateSpeedUI: () => uiControls.updateSpeedUI(),
            updatePlaybackOverlayUI: () => uiControls.updatePlaybackOverlayUI(),
            postToFloatedIframe,
            ensureInitialized: () => initDom()
        });

        // Wire up circular dependencies
        menu.setFloatingSession(floatingSession);
        autoSync.setFloatingSession(floatingSession);

        const seekController = videoFloating.createSeekController(ctx, {
            $: videoFloating.core.utils.$,
            clamp: videoFloating.core.utils.clamp,
            formatTime: videoFloating.core.utils.formatTime,
            postToFloatedIframe
        });

        const uiControls = videoFloating.createUiControls(ctx, {
            $: videoFloating.core.utils.$,
            el: videoFloating.core.utils.el,
            formatTime: videoFloating.core.utils.formatTime,
            getFullscreenEl: videoFloating.core.utils.getFullscreenEl,
            postToFloatedIframe,
            renderSeekPreview: (ratio) => seekController.renderSeekPreview(ratio),
            restore: () => floatingSession.restore(),
            applyTransform: () => floatingSession.applyTransform(),
            applyBoxLayout: layoutManager.applyBoxLayout
        });

        const gesturesHandler = videoFloating.interactions.createGesturesHandler(
            ctx,
            floatingSession,
            seekController,
            uiControls,
            shell,
            postToFloatedIframe
        );
        const dragResizeHandler = videoFloating.interactions.createDragResizeHandler(ctx, layoutManager, shell);
        const iconHandler = videoFloating.interactions.createIconHandler(ctx, menu, shell);

        ctx.cleanup.push(
            videoFloating.core.config.bindStorageListener(({ layoutOnly } = {}) => {
                if (!videoFloating.core.config.isFeatureEnabled()) {
                    floatingSession.restore();
                    return;
                }
                if (layoutOnly) return;
                floatingSession.updateVideoDetectionUI();
            })
        );

        // Event-driven detection (DOM/media changes) with a slow fallback poll, paused while hidden.
        const detection = videoFloating.core.utils.createDetectionScheduler(() => floatingSession.updateVideoDetectionUI());

        // Window messages carry only video counts and routing keys (no secrets, no commands).
        // Routing-key pinning: the first valid key accepted from a given source Window is pinned
        // for that Window (WeakMap keyed by the source window). A later differing key from the
        // same Window (e.g. page JS inside the iframe forging `fvp-iframe-videos`) is ignored
        // silently — key and count — so it cannot hijack routing or spam the extension error log.
        // Because iframe.contentWindow is a WindowProxy whose identity persists across reloads,
        // the pin is cleared on the frame's `load` event (see onFrameLoad) and the fresh agent is
        // asked to re-announce its key.
        const frameKeysBySource = new WeakMap();
        const isWeakMapKey = (value) => !!value && (typeof value === 'object' || typeof value === 'function');
        const isIframeElement = (node) =>
            !!node &&
            (typeof HTMLIFrameElement === 'function'
                ? node instanceof HTMLIFrameElement
                : String(node.tagName || '').toUpperCase() === 'IFRAME');
        const onWindowMessage = (event) => {
            if (event.data?.type !== 'fvp-iframe-videos' || event.source === window) return;
            const matched = videoFloating.core.utils.findFrameElement(event.source);
            if (!matched) return;
            const expectedOrigin = videoFloating.core.utils.getOriginOf(matched.src || matched.getAttribute?.('src'));
            if (expectedOrigin && event.origin && event.origin !== expectedOrigin) return;
            const { key } = event.data;
            if (key === channel.key) return;
            if (isWeakMapKey(event.source)) {
                const pinnedKey = frameKeysBySource.get(event.source);
                if (pinnedKey && key !== pinnedKey) return;
                if (!pinnedKey && videoFloating.isFrameKey(key)) frameKeysBySource.set(event.source, key);
            }
            if (videoFloating.isFrameKey(key)) {
                ctx.iframeFrameKeys.set(matched, key);
                if (matched === ctx.floatedIframe) floatingSession.adoptFrameKey(matched, key);
            }
            const count = Math.max(0, Math.min(1000, Number(event.data.count) || 0));
            const previous = ctx.iframeVideoMap.get(matched);
            if (videoFloating.media.detector.isLikelyVideoIframe(matched)) ctx.iframeVideoMap.set(matched, count);
            else ctx.iframeVideoMap.delete(matched);
            // Child frames report periodically; only re-run detection when something changed.
            if (previous !== ctx.iframeVideoMap.get(matched)) detection.schedule();
        };
        window.addEventListener('message', onWindowMessage);
        ctx.cleanup.push(() => window.removeEventListener('message', onWindowMessage));

        const onFrameLoad = (event) => {
            if (event?.isTrusted === false) return;
            const target = event?.target;
            if (!target || target === window || !isIframeElement(target) || !target.contentWindow) return;
            const frame = videoFloating.core.utils.findFrameElement(target.contentWindow);
            if (!frame || frame !== target) return;
            frameKeysBySource.delete(target.contentWindow);
            ctx.iframeFrameKeys.delete(frame);
            ctx.iframeVideoMap.delete(frame);
            floatingSession.onFloatedFrameReloaded?.(frame);
            detection.schedule();
            floatingSession.requestFrameKey?.(frame);
        };
        window.addEventListener('load', onFrameLoad, true);
        ctx.cleanup.push(() => window.removeEventListener('load', onFrameLoad, true));

        // State and quality levels from the floated player's agent (or the nested frame playing for it).
        ctx.cleanup.push(
            channel.onMessage((data) => {
                if (!ctx.floatedIframe || !ctx.floatedIframeKey || data.root !== ctx.floatedIframeKey) return;
                if (data.kind === 'state' && data.state && typeof data.state === 'object') {
                    // Presentation (fit/zoom/rotate) is owned by the top frame and never read from the agent.
                    applyIframeState(data.state);
                    uiControls.syncFloatedIframeUI();
                } else if (data.kind === 'quality') {
                    uiControls.showIframeQuality(data.detail);
                }
            })
        );

        const onTouchSwitchVideo = (event) => {
            const dir = Number(event.detail) || 0;
            if (!dir) return;
            if (ctx.floatedIframe) {
                postToFloatedIframe({ command: dir > 0 ? 'next-video' : 'prev-video' });
                return;
            }
            floatingSession.switchVid(dir);
        };
        window.addEventListener(videoFloating.core.config.TOUCH_SWITCH_VIDEO_EVENT, onTouchSwitchVideo);
        ctx.cleanup.push(() => window.removeEventListener(videoFloating.core.config.TOUCH_SWITCH_VIDEO_EVENT, onTouchSwitchVideo));

        autoSync.bindEvents(floatingSession);
        ctx.cleanup.push(uiControls.bindQualityEvents());

        // The floating UI (#fvp-container, icon, menu) is only created once the page actually has media,
        // so ordinary pages carry no extension DOM (the manifest still injects the stylesheet everywhere).
        let domReady = false;
        let destroyed = false;
        function initDom() {
            if (destroyed || !document.body) return;
            if (domReady) {
                // Already bound; only re-attach shell nodes the host page removed (see shell.js).
                shell.ensureInitialized(menu.menuVideoIcon);
                return;
            }
            domReady = true;
            shell.ensureInitialized(menu.menuVideoIcon);
            gesturesHandler.setupWrapperGestures();
            iconHandler.setupIconGestures();
            shell.setupOutsideClickGuard();
            uiControls.bindButtons();
            ctx.cleanup.push(uiControls.bindKeyboardAndResize());
            ctx.cleanup.push(seekController.bind());
            ctx.cleanup.push(() => dragResizeHandler.destroy?.());

            // Wire up resize/drag handles in DOM
            const dragHandle = videoFloating.core.utils.$('fvp-left-drag');
            const resizeBr = document.querySelector('.fvp-resize-br');
            const resizeBl = document.querySelector('.fvp-resize-bl');

            if (dragHandle) {
                dragHandle.addEventListener('pointerdown', (e) => dragResizeHandler.beginBoxInteraction(e, 'drag'), true);
            }

            if (resizeBr) {
                resizeBr.addEventListener('pointerdown', (e) => dragResizeHandler.beginBoxInteraction(e, 'resize', 'br'), true);
            }

            if (resizeBl) {
                resizeBl.addEventListener('pointerdown', (e) => dragResizeHandler.beginBoxInteraction(e, 'resize', 'bl'), true);
            }
        }

        const startLoad = videoFloating.core.config.loadCfgAsync();
        Promise.resolve(startLoad)
            .catch(() => {})
            .then(() => {
                if (destroyed) return;
                if (videoFloating.core.config.isFeatureEnabled()) floatingSession.updateVideoDetectionUI();
            });

        ctx.cleanup.push(() => detection.destroy());

        return {
            onConfigChange(nextConfig) {
                if (destroyed) return;
                if (nextConfig) videoFloating.core.config.applyConfig?.(nextConfig);
                if (!videoFloating.core.config.isFeatureEnabled()) {
                    floatingSession.restore();
                    return;
                }
                floatingSession.updateVideoDetectionUI();
            },
            destroy() {
                if (destroyed) return;
                destroyed = true;
                try {
                    floatingSession.restore();
                } catch {
                    // Best-effort restore so teardown always completes.
                }
                clearTimeout(ctx.state.idleTimer);
                ctx.state.idleTimer = null;
                ctx.cleanup.splice(0).forEach((fn) => {
                    try {
                        fn();
                    } catch {
                        /* ignore */
                    }
                });
                ctx.iframeVideoMap.clear();
                ctx.iconRef?.destroy();
                ctx.menuRef?.destroy();
                ctx.box?.remove();
                ctx.iconRef = null;
                ctx.menuRef = null;
                ctx.box = null;
                ctx.origPar = null;
                ctx.ph = null;
                ctx.iframeOrigPar = null;
                ctx.iframePh = null;
            }
        };
    };
})();
