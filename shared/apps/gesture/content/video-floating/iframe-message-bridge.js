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

        // Self-register the routing key with the SW (first-contact fix): the SW learns
        // key->frameId only from a frame's own sends, but a cold player frame cannot
        // send anything before a session exists, and a session needs a delivered
        // command. Sending a relay message to our OWN key registers from->frameId
        // (browser-supplied, trustworthy) and the self-delivery is ignored below
        // (non-command kind). Throttled for the periodic reportVideos contact point.
        let lastRegisteredAt = 0;
        const registerRelayKey = (force = false) => {
            const now = Date.now();
            if (!force && now - lastRegisteredAt < 5000) return;
            lastRegisteredAt = now;
            channel.send(channel.key, { kind: 'register' });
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
                channel.send(entry.key, data);
            }
        };

        const getTotalCount = () => ownVideoCount + [...childFrames.values()].reduce((sum, entry) => sum + entry.count, 0);

        const announceTo = (targetOrigin, count, { includeKey = false } = {}) => {
            try {
                // Never leak the routing key to page context unsolicited: the embedding page's
                // own scripts share the parent window and could read a key broadcast to the
                // referrer origin. Keyed reports are sent only when the verified parent window
                // explicitly asks (fvp-iframe-hello, includeKey) and never to '*'.
                // Residual: even then the key travels over postMessage in the parent window, so
                // parent page scripts can still read it — MAIN-world postMessage cannot be made
                // confidential; what this prevents is key disclosure to pages that never asked
                // and to wildcard/opaque origins. Receivers tolerate a missing key (count-only).
                const payload =
                    includeKey && targetOrigin !== '*'
                        ? { type: 'fvp-iframe-videos', count, key: channel.key }
                        : { type: 'fvp-iframe-videos', count };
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
            registerRelayKey();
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

        const MAX_FORWARD_HOPS = 8;
        const FORWARDED_ALLOWED_KEYS = new Set(['kind', 'command', 'active', 'reloaded', 'ratio', 'delta', 'dir', 'level', 'rate', 'speed', 'value', 'url', 'mode']);

        const pickForwarded = (data, origin, hops) => {
            const out = { replyTo: origin.replyTo, root: origin.root, hops };
            for (const [k, v] of Object.entries(data || {})) {
                if (FORWARDED_ALLOWED_KEYS.has(k)) out[k] = v;
            }
            return out;
        };

        const handleCommand = (command, data, origin) => {
            const hops = Number.isInteger(data?._hops) ? data._hops : Number.isInteger(data?.hops) ? data.hops : 0;
            if (hops >= MAX_FORWARD_HOPS) return;
            const forwarded = pickForwarded(data, origin, hops + 1);
            if (command === 'set-floating-active') {
                if (data.active) {
                    if (session && (session.replyTo !== origin.replyTo || session.root !== origin.root)) return;
                    session = origin;
                } else {
                    if (!session || session.replyTo !== origin.replyTo || session.root !== origin.root) return;
                    session = null;
                }
                setFloatingActive(!!data.active, { reloaded: data.reloaded === true });
                forwardToChildren(forwarded);
                postIframeState();
                return;
            }
            if (session && (session.replyTo !== origin.replyTo || session.root !== origin.root)) return;
            if (!session) {
                // Validate first-command session adoption: only a direct command from the
                // controller itself (from === replyTo) may establish the session. A forwarded
                // command (from is an intermediate bridge) must arrive after set-floating-active
                // already established the session, or it is ignored instead of hijacking it.
                if (origin.from !== origin.replyTo) return;
                session = origin;
            }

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
            // No replyTo default: a sender omitting replyTo must not satisfy the
            // from===replyTo direct-controller adoption check by accident. Legit
            // senders always set replyTo (top controller; pickForwarded for relays).
            const replyTo = data.replyTo;
            const root = videoFloating.isFrameKey(data.root) ? data.root : channel.key;
            if (!videoFloating.isFrameKey(replyTo)) return;
            handleCommand(command, data, { replyTo, root, from });
        };

        let lastQualityForwardAt = 0;
        const isIframeElement = (node) =>
            !!node &&
            (typeof HTMLIFrameElement === 'function'
                ? node instanceof HTMLIFrameElement
                : String(node.tagName || '').toUpperCase() === 'IFRAME');

        const onWindowMessage = (event) => {
            if (!event || !event.data || typeof event.data !== 'object') return;

            if (event.source === window && event.data.source === FVP_IFRAME_BRIDGE) {
                if (event.data.type === 'fvp-page-quality-result') {
                    const now = Date.now();
                    if (now - lastQualityForwardAt < 250) return;
                    lastQualityForwardAt = now;
                    sendToSession({ kind: 'quality', detail: sanitizeQualityLevels(event.data.detail) });
                }
                return;
            }

            if (event.data.type === 'fvp-iframe-hello') {
                // The parent asks for our routing key (it floated us, or it never got a report).
                if (event.source !== window.parent) return;
                const origin = event.origin && event.origin !== 'null' ? event.origin : '*';
                announceTo(origin, getTotalCount(), { includeKey: true });
                // Re-register after an SW restart: the parent just proved it knows our
                // key exists, so bind it again before its next command (heartbeat path).
                registerRelayKey(true);
                return;
            }

            if (event.data.type === 'fvp-iframe-videos') {
                if (event.source === window) return;
                const frame = findFrameElement(event.source);
                if (!frame) return;
                const expectedOrigin = getOriginOf(frame.src || frame.getAttribute?.('src'));
                if (expectedOrigin && event.origin && event.origin !== expectedOrigin) return;
                // Pin the first accepted key per source Window (see core/controller.js): a later
                // differing or missing key from the same Window is ignored silently (key and count),
                // and self/duplicate keys are rejected to prevent forwarding IPC loops.
                const incomingKey = event.data.key;
                if (incomingKey === channel.key) return;
                if (videoFloating.isFrameKey(incomingKey)) {
                    for (const [otherFrame, entry] of childFrames) {
                        if (otherFrame !== frame && entry.key === incomingKey) return;
                    }
                }
                const sourceIsObject = !!event.source && (typeof event.source === 'object' || typeof event.source === 'function');
                if (sourceIsObject) {
                    const pinnedKey = childFrameKeysBySource.get(event.source);
                    if (pinnedKey && incomingKey !== pinnedKey) return;
                    if (!pinnedKey && videoFloating.isFrameKey(incomingKey)) childFrameKeysBySource.set(event.source, incomingKey);
                }
                const count = Math.max(0, Math.min(1000, Number(event.data.count) || 0));
                if (count > 0 && videoFloating.isFrameKey(incomingKey)) childFrames.set(frame, { key: incomingKey, count });
                else if (count > 0) {
                    // Count-only announce: keep a known frame's key (update count only)
                    // instead of deleting the entry — deleting strands nested forwarding
                    // when the keyed hello was missed. Only count==0 deletes.
                    const existing = childFrames.get(frame);
                    if (existing) childFrames.set(frame, { key: existing.key, count });
                } else childFrames.delete(frame);
                postVideoCount();
            }
        };

        const onFrameLoad = (event) => {
            if (event?.isTrusted === false) return;
            const target = event?.target;
            if (!target || target === window || !isIframeElement(target) || !target.contentWindow) return;
            const frame = findFrameElement(target.contentWindow);
            if (!frame || frame !== target) return;
            childFrameKeysBySource.delete(target.contentWindow);
            childFrames.delete(frame);
            postVideoCount();
            try {
                target.contentWindow.postMessage({ type: 'fvp-iframe-hello' }, '*');
            } catch {
                // Frame may be mid-navigation; its own startup announce will re-pin.
            }
        };

        const install = () => {
            window.addEventListener('message', onWindowMessage);
            window.addEventListener('load', onFrameLoad, true);
            const removeChannelListener = channel.onMessage(onChannelMessage);
            registerRelayKey(true);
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
