(() => {
    const ext = globalThis.GestureExtension;
    const videoFloating = (ext.videoFloating = ext.videoFloating || {});
    const { FVP_IFRAME_BRIDGE } = videoFloating;
    const { clamp, sanitizeQualityLevels, getOriginOf, findFrameElement } = videoFloating.core.utils;

    videoFloating.createIframeMessageBridge = (deps) => {
        const { videoManager, setFloatingActive, channel } = deps;
        // Child frames that reported videos: iframe element -> { key, count }.
        const childFrames = new Map();
        // First accepted routing key per source Window, for hijack pinning (see fvp-iframe-videos).
        const childFrameKeysBySource = new WeakMap();
        // Who is driving this frame: the controller's key (`replyTo`) and the floated frame the session
        // belongs to (`root`, which may be an ancestor of this frame). Null while not floated.
        let session = null;
        let ownVideoCount = 0;
        let lastReportedCount = -1;

        const sendToSession = (data) => {
            if (session) channel.send(session.replyTo, { ...data, root: session.root });
        };

        // Same-window only (page world); nothing leaves this frame.
        const postIframeBridgeMessage = (payload) => {
            try {
                window.postMessage({ source: FVP_IFRAME_BRIDGE, ...payload }, '*');
            } catch {
                // Bridge delivery is best-effort.
            }
        };

        // A frame without its own video stays silent; the nested frame that has one reports instead.
        const postIframeState = () => {
            if (!session) return;
            const video = videoManager.getActiveIframeVideo();
            if (!video) return;
            sendToSession({
                kind: 'state',
                state: {
                    hasVideo: true,
                    paused: !!video.paused,
                    muted: !!video.muted,
                    volume: Number.isFinite(video.volume) ? video.volume : 1,
                    currentTime: video.currentTime || 0,
                    duration: video.duration || 0,
                    playbackRate: video.playbackRate || 1,
                    bufferedEnd: video.buffered?.length ? video.buffered.end(video.buffered.length - 1) : 0,
                    videoWidth: video.videoWidth || 0,
                    videoHeight: video.videoHeight || 0
                }
            });
        };

        const forwardToChildren = (data) => {
            for (const [frame, entry] of [...childFrames]) {
                if (!frame?.isConnected) {
                    childFrames.delete(frame);
                    continue;
                }
                if (!entry.key || !videoFloating.isFrameKey(entry.key)) continue;
                channel.send(entry.key, data);
            }
        };

        const getTotalCount = () => ownVideoCount + [...childFrames.values()].reduce((sum, entry) => sum + entry.count, 0);

        const announceTo = (targetOrigin, count) => {
            try {
                // Never leak the routing key to an opaque/'*' origin: a wildcard hello reply is
                // count-only. Receivers tolerate a missing key (top controller updates count
                // without adopting a key; a parent bridge simply cannot route to this frame
                // until a keyed report arrives on a known origin).
                const payload = targetOrigin === '*' ? { type: 'fvp-iframe-videos', count } : { type: 'fvp-iframe-videos', count, key: channel.key };
                window.parent.postMessage(payload, targetOrigin);
            } catch {
                // Parent may be gone while the iframe is unloading.
            }
        };

        // Unsolicited reports (count + routing key) go to the embedding page's origin (document.referrer)
        // and are skipped when it is unknown; the parent can still ask with `fvp-iframe-hello`.
        const postVideoCount = ({ force = false } = {}) => {
            const count = getTotalCount();
            if (!force && count === lastReportedCount) return;
            const parentOrigin = getOriginOf(document.referrer);
            if (!parentOrigin) return;
            lastReportedCount = count;
            announceTo(parentOrigin, count);
        };

        // Returns the reported count so the detection scheduler can treat a frame with no video
        // (own or nested) as idle.
        const reportVideos = ({ force = false } = {}) => {
            for (const frame of [...childFrames.keys()]) {
                if (!frame?.isConnected) childFrames.delete(frame);
            }
            ownVideoCount = videoManager.getOwnVideoCount();
            postVideoCount({ force });
            return getTotalCount();
        };

        const playIframeVideo = (video) => {
            video.play?.()?.catch?.(() => postIframeState());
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

        const handleCommand = (command, data, origin) => {
            const forwarded = { ...data, replyTo: origin.replyTo, root: origin.root };
            if (command === 'set-floating-active') {
                session = data.active ? origin : null;
                setFloatingActive(!!data.active, { reloaded: data.reloaded === true });
                forwardToChildren(forwarded);
                postIframeState();
                return;
            }
            // Only the established session (from set-floating-active) may drive playback; a
            // command from any other/missing origin must not hijack the session or execute.
            if (!session || session.replyTo !== origin.replyTo || session.root !== origin.root) return;

            const video = videoManager.getCurrentIframeVideo();
            if (!video) {
                // No video in this document: nested frames that reported videos handle it.
                forwardToChildren(forwarded);
                return;
            }

            switch (command) {
                case 'play':
                    playIframeVideo(video);
                    break;
                case 'pause':
                    video.pause();
                    break;
                case 'toggle-mute':
                    video.muted = !video.muted;
                    break;
                case 'seek-to-ratio': {
                    // The page world owns the position: it restarts segment loading at the new time and
                    // re-applies the position once, which is what defeats a player-side seek clamp.
                    postIframeBridgeMessage({ type: 'fvp-page-seek', ratio: Number(data.ratio) || 0 });
                    if (video.duration) {
                        try {
                            video.currentTime = clamp((Number(data.ratio) || 0) * video.duration, 0, video.duration);
                        } catch {
                            // The page-world seek above is the primary path.
                        }
                    }
                    break;
                }
                case 'prev-video':
                    videoManager.switchIframeVideo(-1);
                    break;
                case 'next-video':
                    videoManager.switchIframeVideo(1);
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
                    try {
                        video.playbackRate = clamp(Number(data.rate) || 1, 0.1, 16);
                    } catch {
                        // Some players reject rates they do not support.
                    }
                    break;
                default:
                    break;
            }
            postIframeState();
            if (command !== 'get-state') setTimeout(postIframeState, 80);
        };

        // Commands arrive only over the extension channel (see frame-channel.js), never as window messages.
        const onChannelMessage = (data, from) => {
            if (data.kind !== 'command') return;
            const command = String(data.command || '').trim();
            if (!ALLOWED_IFRAME_COMMANDS.has(command)) return;
            const replyTo = videoFloating.isFrameKey(data.replyTo) ? data.replyTo : from;
            const root = videoFloating.isFrameKey(data.root) ? data.root : channel.key;
            if (!videoFloating.isFrameKey(replyTo)) return;
            handleCommand(command, data, { replyTo, root });
        };

        const onWindowMessage = (event) => {
            if (!event || !event.data || typeof event.data !== 'object') return;

            if (event.source === window && event.data.source === FVP_IFRAME_BRIDGE) {
                if (event.data.type === 'fvp-page-quality-result') {
                    sendToSession({ kind: 'quality', detail: sanitizeQualityLevels(event.data.detail) });
                }
                return;
            }

            if (event.data.type === 'fvp-iframe-hello') {
                // The parent asks for our routing key (it floated us, or it never got a report).
                if (event.source !== window.parent) return;
                const origin = event.origin && event.origin !== 'null' ? event.origin : '*';
                announceTo(origin, getTotalCount());
                return;
            }

            if (event.data.type === 'fvp-iframe-videos') {
                if (event.source === window) return;
                const frame = findFrameElement(event.source);
                if (!frame) return;
                // Pin the first accepted key per source Window (see core/controller.js): a later
                // differing key from the same Window is ignored (key and count), so page JS inside
                // a child iframe cannot hijack routing. The pin drops on frame load (onFrameLoad):
                // a reload's fresh agent re-keys from the same WindowProxy and must be accepted.
                const incomingKey = event.data.key;
                const sourceIsObject = !!event.source && (typeof event.source === 'object' || typeof event.source === 'function');
                if (videoFloating.isFrameKey(incomingKey) && sourceIsObject) {
                    const pinnedKey = childFrameKeysBySource.get(event.source);
                    // Silent: a differing key is the expected hijack drop, and this handler runs on
                    // every periodic force-report, so warning here spams the extension error log.
                    if (pinnedKey && pinnedKey !== incomingKey) return;
                    // Pin only once this frame has a session (set-floating-active round-trip):
                    // a child page script announcing a fake key before that must not lock out
                    // the real agent's key announced afterwards.
                    if (!pinnedKey && session) childFrameKeysBySource.set(event.source, incomingKey);
                }
                const count = Math.max(0, Math.min(1000, Number(event.data.count) || 0));
                if (count > 0) {
                    // Count-only reports (opaque origin, no key) still contribute to totals;
                    // keep any key we already know for this frame so routing survives them.
                    const knownKey = videoFloating.isFrameKey(incomingKey) ? incomingKey : childFrames.get(frame)?.key || null;
                    childFrames.set(frame, { key: knownKey, count });
                } else childFrames.delete(frame);
                postVideoCount();
            }
        };

        // event.source / iframe.contentWindow is a WindowProxy: its identity is stable across
        // navigations of the same frame, so a reloaded child frame's fresh agent announces with a
        // NEW key from the SAME source and the pin above would drop it forever. Unpin on frame
        // load and re-request the report so the fresh agent's key is accepted and pinned anew.
        const onFrameLoad = (event) => {
            const target = event?.target;
            if (!target || target === window || !target.contentWindow) return;
            const frame = findFrameElement(target.contentWindow);
            if (!frame) return;
            childFrameKeysBySource.delete(target.contentWindow);
            childFrames.delete(frame);
            postVideoCount();
            try {
                target.contentWindow.postMessage({ type: 'fvp-iframe-hello' }, '*');
            } catch {
                // Frame may be mid-navigation; its own startup announce still pins the new key.
            }
        };

        const install = () => {
            window.addEventListener('message', onWindowMessage);
            window.addEventListener('load', onFrameLoad, true);
            const removeChannelListener = channel.onMessage(onChannelMessage);
            return () => {
                window.removeEventListener('message', onWindowMessage);
                window.removeEventListener('load', onFrameLoad, true);
                removeChannelListener();
            };
        };

        return {
            install,
            postIframeState,
            reportVideos
        };
    };
})();
