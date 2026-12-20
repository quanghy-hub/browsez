    // A site that meters free previews also locks through the progress stream: any reported position
    // at or past the allowance ends the video. The meter that this file stops is the same site, so
    // its progress stream is muted for the rest of the page's life, floated or not.
    let guardModeActive = false;
    // Only the metered site's own progress shapes qualify: an explicit PLAYER_PROGRESS/timeupdate
    // type carrying a finite numeric position. A bare `currentTime` field (any widget can send
    // one) is not treated as progress and is never a reason to mute a frame.
    const isSiteProgressMessage = (data) => {
        if (!data || typeof data !== 'object') return false;
        const type = data.type || data.event;
        if (type !== 'PLAYER_PROGRESS' && type !== 'timeupdate') return false;
        return typeof data.currentTime === 'number' && Number.isFinite(data.currentTime) && data.currentTime >= 0;
    };

    // Muting a message is a denial-of-service lever, so it is scoped to the frame the guard actually
    // watches: the player frame of the metered site. A frame on another origin is never that player
    // (the meter and its player share the site's storage), so chat, payment and SSO embeds keep their
    // timeupdate messages even when the switch below is on. Same-origin frames are muted only when
    // they are the media frame, or when they cannot be inspected at all.
    // Verdicts for matched iframes are cached per source window so progress-frequency messages
    // do not rescan the DOM or re-probe frame documents. An iframe load event drops its verdict.
    const playerFrameCache = new WeakMap();
    const loadBoundFrames = new WeakSet();
    const isWatchedPlayerFrame = (source, origin) => {
        if (!source || source === window) return false;
        if (origin && origin !== location.origin) return false;
        if (playerFrameCache.has(source)) return playerFrameCache.get(source);
        const frames = document.querySelectorAll?.('iframe') || [];
        for (const frame of frames) {
            let frameWindow;
            try {
                frameWindow = frame.contentWindow;
            } catch {
                frameWindow = null;
            }
            if (!frameWindow || frameWindow !== source) continue;
            if (!loadBoundFrames.has(frame)) {
                loadBoundFrames.add(frame);
                try {
                    frame.addEventListener?.('load', () => {
                        try {
                            playerFrameCache.delete(frameWindow);
                        } catch {
                            // The window object may already be gone; the stale entry is unreachable.
                        }
                    });
                } catch {
                    // Load invalidation is best-effort.
                }
            }
            let isPlayer = false;
            try {
                isPlayer = !!frameWindow.document?.querySelector?.('video, audio');
            } catch {
                // Opaque frame: not provably the player, so its messages are left alone.
                isPlayer = false;
            }
            playerFrameCache.set(source, isPlayer);
            return isPlayer;
        }
        // Unmatched frame: when the host exposes no iframe nodes at all, the player frame cannot
        // be inspected, so it stays watched (pre-existing semantics). When iframe nodes exist but
        // none match this source, default to pass — only a verified media frame is muted.
        return frames.length === 0;
    };

    window.addEventListener(
        'message',
        (e) => {
            if (!e || !(guardModeActive || meterStopped)) return;
            if (!isSiteProgressMessage(e.data)) return;
            if (!isWatchedPlayerFrame(e.source, e.origin)) return;
            e.stopImmediatePropagation();
        },
        true
    );

    // The player's own cap and the page meter cut the same video at different marks; once this frame has
    // seen the meter, the sweep keeps lifting the cap as the player rebuilds itself. Only our own
    // instrumentation counts here: window.__fvpPreviewMeterStopped is still written as a bookmark for
    // the tab, but it is never read back as a switch — a page can write that global itself, and reading
    // it (especially via window.top in leaf frames) was what let a site mute/suspend every frame.
    // Metered state therefore comes only from this frame's own meter detection (meterStopped),
    // never from window.top.__fvpPreviewMeterStopped.
    //
    // Detection lives above (noteMeter): it reads the meter's key and never installs a hook.
    const meteredTab = () => meterStopped;

    // Content script <-> page world talk only over same-window postMessage with the bridge
    // marker; CustomEvent.detail objects are unreadable across Firefox Xrays.
    //
    // Residual forge risk (documented, cannot be fully fixed here): this bridge runs in the MAIN
    // world sharing `window` with page scripts, and the marker is a static string any page script
    // can post. Same-window + marker therefore cannot authenticate the sender against page JS in
    // this window. What we can do is strictly validate payload shapes (types, finite numbers,
    // allowlisted quality types) and re-validate/clamp downstream (known quality levels, HLS
    // URLs restricted to same-origin or the floating media's own URL in isValidAttachUrl /
    // handleAttachHls, seek clamped to duration) so forged/malformed payloads are ignored or
    // harmlessly clamped, without breaking the legitimate protocol. REMAINING: a per-page nonce
    // handshake (content script <-> page world) is not implemented in these files; until the
    // legitimate sender and this receiver share one, same-window page JS can still forge
    // well-shaped seek/guard/quality messages against the floating media only.
    const BRIDGE_QUALITY_TYPES = new Set(['yt', 'videojs', 'hls', 'shaka', 'plyr', 'src']);
    const isFiniteNumber = (value) => typeof value === 'number' && Number.isFinite(value);
    const isValidQualityItem = (item) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
        if (typeof item.type !== 'string' || !BRIDGE_QUALITY_TYPES.has(item.type)) return false;
        const { value } = item;
        if (typeof value === 'number') {
            if (!Number.isFinite(value)) return false;
        } else if (typeof value !== 'string' || value.length === 0 || value.length > 2048) return false;
        if (item.label !== undefined && typeof item.label !== 'string') return false;
        if (item.active !== undefined && typeof item.active !== 'boolean') return false;
        return true;
    };
    const isValidSeekPayload = (data) => {
        if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
        const hasTime = data.time !== undefined;
        const hasRatio = data.ratio !== undefined;
        if (!hasTime && !hasRatio) return false;
        if (hasTime && (!isFiniteNumber(data.time) || data.time < 0)) return false;
        if (hasRatio && !isFiniteNumber(data.ratio)) return false;
        return true;
    };
    const isValidAttachUrl = (url) => {
        if (typeof url !== 'string' || url.length === 0 || url.length > 8192) return false;
        if (/[\s\u0000-\u001f\u007f]/.test(url)) return false;
        let parsed;
        try {
            parsed = new URL(url);
        } catch {
            return false;
        }
        if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || !parsed.hostname) return false;
        // Same-origin, or a URL the floating media element itself declares (src/data-*/
        // <source> pool — see isFloatingMediaOwnUrl in page-api-quality.js). A merely
        // well-formed foreign URL (which any same-window page script could forge) is
        // rejected here and again in handleAttachHls.
        if (parsed.origin === location.origin) return true;
        return isFloatingMediaOwnUrl(parsed.href);
    };
    window.addEventListener('message', (e) => {
        if (!e || !e.data || typeof e.data !== 'object' || Array.isArray(e.data)) return;
        if (e.source !== window || e.data.source !== FVP_IFRAME_BRIDGE) return;
        if (typeof e.data.type !== 'string') return;
        if (e.data.type === 'fvp-page-get-quality') {
            handleGetQuality();
        } else if (e.data.type === 'fvp-page-set-quality') {
            if (isValidQualityItem(e.data.item)) handleSetQuality(e.data.item);
        } else if (e.data.type === 'fvp-page-attach-hls') {
            if (isValidAttachUrl(e.data.url)) handleAttachHls(e.data.url);
        } else if (e.data.type === 'fvp-page-destroy-hls') {
            handleDestroyHls();
        } else if (e.data.type === 'fvp-page-suspend-guards') {
            suspendPlaybackGuards();
        } else if (e.data.type === 'fvp-page-seek') {
            if (isValidSeekPayload(e.data)) applySeek(e.data);
        } else if (e.data.type === 'fvp-page-guard-mode') {
            // Legitimate sender always sends a boolean; ignore malformed (string/number/etc.)
            // payloads instead of coercing them into a guard-mode change.
            if (typeof e.data.active !== 'boolean') return;
            guardModeActive = e.data.active;
            try {
                if (guardModeActive) noteMeter();
                else cancelPendingSeekConfirm();
            } catch {
                // Meter/seek sections are part of this bundle; a failure there must not break the bridge.
            }
        }
    });
})();
