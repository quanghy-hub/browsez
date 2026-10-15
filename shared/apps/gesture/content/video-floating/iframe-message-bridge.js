(() => {
    const ext = globalThis.GestureExtension;
    const videoFloating = (ext.videoFloating = ext.videoFloating || {});
    const { FVP_IFRAME_BRIDGE } = videoFloating;
    const { queryAllDeep, clamp, ensureFrameBridgeToken, sanitizeQualityLevels, getOriginOf } = videoFloating.core.utils;

    videoFloating.createIframeMessageBridge = (deps) => {
        const { videoManager, iframeUiState, setFloatingActive } = deps;
        const childFrameVideoMap = new Map();
        // Origin of the parent that sent us an authenticated command. Playback state and
        // quality results are only posted there — never broadcast with '*'.
        let trustedParentOrigin = '';
        let ownVideoCount = 0;
        let lastReportedCount = -1;
        ensureFrameBridgeToken();

        const postToTrustedParent = (message) => {
            if (!trustedParentOrigin) return;
            try {
                window.parent.postMessage(message, trustedParentOrigin);
            } catch {
                // Parent may be gone while the iframe is unloading.
            }
        };

        // Same-window only (page-world bridge); nothing leaves this frame, so '*' is not a leak here.
        const postIframeBridgeMessage = (payload) => {
            try {
                window.postMessage({ source: FVP_IFRAME_BRIDGE, ...payload }, '*');
            } catch {
                // Bridge delivery is best-effort.
            }
        };

        const postIframeState = () => {
            if (!trustedParentOrigin) return;
            const video = videoManager.getCurrentIframeVideo();
            postToTrustedParent({
                type: 'fvp-iframe-state',
                state: video
                    ? {
                          hasVideo: true,
                          paused: !!video.paused,
                          muted: !!video.muted,
                          volume: video.volume || 1,
                          currentTime: video.currentTime || 0,
                          duration: video.duration || 0,
                          playbackRate: video.playbackRate || 1,
                          bufferedEnd: video.buffered?.length ? video.buffered.end(video.buffered.length - 1) : 0,
                          videoWidth: video.videoWidth || 0,
                          videoHeight: video.videoHeight || 0,
                          fitIdx: iframeUiState.fitIdx,
                          zoomIdx: iframeUiState.zoomIdx,
                          rotationAngle: iframeUiState.rotationAngle
                      }
                    : {
                          hasVideo: false,
                          paused: true,
                          muted: false,
                          volume: 1,
                          currentTime: 0,
                          duration: 0,
                          playbackRate: 1,
                          bufferedEnd: 0,
                          videoWidth: 0,
                          videoHeight: 0,
                          fitIdx: 0,
                          zoomIdx: 0,
                          rotationAngle: 0
                      }
            });
        };

        const forwardCommandToChildren = (data) => {
            for (const frame of [...childFrameVideoMap.keys()]) {
                // The forwarded message carries the bridge token, so it goes only to the child's origin.
                const origin = getOriginOf(frame.src);
                if (!origin) continue;
                try {
                    frame.contentWindow?.postMessage({ type: 'fvp-iframe-command', ...data }, origin);
                } catch {
                    // Best-effort forwarding to nested frames.
                }
            }
        };

        const pruneChildFrames = () => {
            for (const frame of [...childFrameVideoMap.keys()]) {
                if (!frame?.isConnected) childFrameVideoMap.delete(frame);
            }
        };

        // Only a video count goes out unsolicited (the parent needs it to show the float icon). It is
        // addressed to the embedding page's origin (document.referrer) and skipped when that is unknown.
        const postVideoCount = ({ force = false } = {}) => {
            const count = ownVideoCount + [...childFrameVideoMap.values()].reduce((sum, value) => sum + value, 0);
            if (!force && count === lastReportedCount) return;
            const parentOrigin = getOriginOf(document.referrer);
            if (!parentOrigin) return;
            lastReportedCount = count;
            try {
                window.parent.postMessage({ type: 'fvp-iframe-videos', count }, parentOrigin);
            } catch {
                // Parent may be gone while the iframe is unloading.
            }
        };

        const reportVideos = ({ force = false } = {}) => {
            pruneChildFrames();
            ownVideoCount = videoManager.getOwnVideoCount();
            postVideoCount({ force });
        };

        const findChildFrame = (source) => {
            const match = (list) => Array.from(list).find((iframe) => iframe.contentWindow === source);
            // Cheap light-DOM lookup first; deep (shadow DOM) walk only as a fallback.
            return match(document.querySelectorAll('iframe')) || match(queryAllDeep('iframe'));
        };

        const isKnownChildWindow = (source) => {
            for (const frame of childFrameVideoMap.keys()) {
                if (frame.contentWindow === source) return true;
            }
            return false;
        };

        const playIframeVideo = (video) => {
            if (!video) return;
            video.play?.().catch(() => {
                postIframeState();
            });
        };

        const ALLOWED_IFRAME_COMMANDS = new Set([
            'set-floating-active',
            'play',
            'pause',
            'toggle-mute',
            'seek-to-ratio',
            'prev-video',
            'next-video',
            'get-state',
            'get-quality',
            'set-quality',
            'set-speed'
        ]);

        const onMessage = (event) => {
            if (!event || !event.data || typeof event.data !== 'object') return;

            if (event.source === window && event.data?.source === FVP_IFRAME_BRIDGE) {
                if (event.data?.type === 'fvp-page-quality-result') {
                    postToTrustedParent({ type: 'fvp-iframe-quality-result', detail: sanitizeQualityLevels(event.data.detail) });
                }
                return;
            }

            if (event.data?.type === 'fvp-iframe-videos') {
                if (event.source === window) return;
                const frame = findChildFrame(event.source);
                if (frame) {
                    const count = Math.max(0, Math.min(1000, Number(event.data.count) || 0));
                    if (count > 0) childFrameVideoMap.set(frame, count);
                    else childFrameVideoMap.delete(frame);
                    postVideoCount();
                }
                return;
            }

            if (event.data?.type === 'fvp-iframe-state' && event.source !== window) {
                // Relay nested player state only from child frames we track, only to our trusted parent.
                if (!isKnownChildWindow(event.source)) return;
                if (event.data.state && typeof event.data.state === 'object') {
                    postToTrustedParent({ type: 'fvp-iframe-state', state: event.data.state });
                }
                return;
            }

            if (event.data?.type !== 'fvp-iframe-command') return;

            // Only process commands from our parent/top frame that carry the extension-only token.
            if (event.source !== window.parent && event.source !== window.top) {
                return;
            }

            const command = String(event.data.command || '').trim();
            if (!ALLOWED_IFRAME_COMMANDS.has(command)) {
                return;
            }

            const { source, origin } = event;
            const data = event.data;
            ensureFrameBridgeToken().then((token) => {
                if (!token || data.token !== token) return;
                if (source === window.parent && origin && origin !== 'null') trustedParentOrigin = origin;
                handleCommand(command, data);
            });
        };

        const handleCommand = (command, data) => {
            if (command === 'set-floating-active') {
                setFloatingActive(!!data.active);
                forwardCommandToChildren(data);
                return;
            }

            const video = videoManager.getCurrentIframeVideo();
            if (!video) {
                // No video in this document — forward to nested frames that reported videos.
                forwardCommandToChildren(data);
                return;
            }

            switch (command) {
                case 'play':
                    playIframeVideo(video);
                    break;
                case 'pause':
                    if (video) video.pause();
                    break;
                case 'toggle-mute':
                    if (video) video.muted = !video.muted;
                    break;
                case 'seek-to-ratio':
                    if (video?.duration) video.currentTime = clamp((Number(data.ratio) || 0) * video.duration, 0, video.duration);
                    break;
                case 'prev-video':
                    videoManager.switchIframeVideo(-1);
                    break;
                case 'next-video':
                    videoManager.switchIframeVideo(1);
                    break;
                case 'get-state':
                    break;
                case 'get-quality':
                    postIframeBridgeMessage({ type: 'fvp-page-get-quality' });
                    break;
                case 'set-quality': {
                    // page-api re-validates against the player's current levels before applying.
                    const [item] = sanitizeQualityLevels([data.item]);
                    if (item) postIframeBridgeMessage({ type: 'fvp-page-set-quality', item });
                    break;
                }
                case 'set-speed':
                    if (video) video.playbackRate = Number(data.rate) || 1;
                    break;
                default:
                    break;
            }
            postIframeState();
            if (command !== 'get-state') setTimeout(postIframeState, 80);
        };

        const install = () => {
            window.addEventListener('message', onMessage);
            return () => {
                window.removeEventListener('message', onMessage);
            };
        };

        return {
            install,
            postIframeState,
            reportVideos
        };
    };
})();
