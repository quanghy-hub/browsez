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
            getCoord: videoFloating.core.utils.getCoord,
            getRect: videoFloating.core.utils.getRect,
            clamp: videoFloating.core.utils.clamp,
            formatTime: videoFloating.core.utils.formatTime,
            touch: ext?.shared?.touchCore,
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
            applyTransform: () => floatingSession.applyTransform()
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
            videoFloating.core.config.bindStorageListener(() => {
                if (!videoFloating.core.config.isFeatureEnabled()) floatingSession.restore();
                floatingSession.updateVideoDetectionUI();
            })
        );

        // Event-driven detection (DOM/media changes) with a slow fallback poll, paused while hidden.
        const detection = videoFloating.core.utils.createDetectionScheduler(() => floatingSession.updateVideoDetectionUI());

        // Window messages carry only video counts and routing keys (no secrets, no commands).
        // Routing-key pinning: the first valid key accepted from a given source Window is pinned
        // for that Window (WeakMap keyed by the source window). A later differing key from the
        // same Window (e.g. page JS inside the iframe forging `fvp-iframe-videos`) is ignored
        // entirely — key and count — so it cannot hijack routing. A legitimate re-key after an
        // iframe reload presents a new Window object and is therefore accepted.
        const frameKeysBySource = new WeakMap();
        const isWeakMapKey = (value) => !!value && (typeof value === 'object' || typeof value === 'function');
        const onWindowMessage = (event) => {
            if (event.data?.type !== 'fvp-iframe-videos' || event.source === window) return;
            const matched = videoFloating.core.utils.findFrameElement(event.source);
            if (!matched) return;
            const { key } = event.data;
            if (videoFloating.isFrameKey(key) && isWeakMapKey(event.source)) {
                const pinnedKey = frameKeysBySource.get(event.source);
                if (pinnedKey && pinnedKey !== key) {
                    try {
                        console?.warn?.('[browsez] ignoring fvp-iframe-videos with a differing key from an already-keyed frame window');
                    } catch {
                        // Warning is best-effort.
                    }
                    return;
                }
                if (!pinnedKey) frameKeysBySource.set(event.source, key);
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
        function initDom() {
            if (domReady || !document.body) return;
            domReady = true;
            shell.ensureInitialized(menu.menuVideoIcon);
            gesturesHandler.setupWrapperGestures();
            iconHandler.setupIconGestures();
            shell.setupOutsideClickGuard();
            uiControls.bindButtons();
            ctx.cleanup.push(uiControls.bindKeyboardAndResize());
            ctx.cleanup.push(seekController.bind());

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

        videoFloating.core.config.loadCfgAsync();
        floatingSession.updateVideoDetectionUI();

        ctx.cleanup.push(() => detection.destroy());

        return {
            onConfigChange() {
                if (!videoFloating.core.config.isFeatureEnabled()) floatingSession.restore();
                floatingSession.updateVideoDetectionUI();
            },
            destroy() {
                floatingSession.restore();
                clearTimeout(ctx.state.idleTimer);
                ctx.cleanup.splice(0).forEach((fn) => {
                    try {
                        fn();
                    } catch {
                        /* ignore */
                    }
                });
                ctx.iconRef?.destroy();
                ctx.menuRef?.destroy();
                ctx.box?.remove();
            }
        };
    };
})();
