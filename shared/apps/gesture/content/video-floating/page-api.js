    // A site that meters free previews also locks through the progress stream: any reported position
    // at or past the allowance ends the video. The meter that this file stops is the same site, so
    // its progress stream is muted for the rest of the page's life, floated or not.
    let guardModeActive = false;
    const isSiteProgressMessage = (data) => {
        if (!data || typeof data !== 'object') return false;
        const type = data.type || data.event;
        if (type === 'PLAYER_PROGRESS' || type === 'timeupdate') return true;
        return typeof data.currentTime === 'number' && Number.isFinite(data.currentTime) && data.currentTime > 0;
    };

    // Muting a message is a denial-of-service lever, so it is scoped to the frame the guard actually
    // watches: the player frame of the metered site. A frame on another origin is never that player
    // (the meter and its player share the site's storage), so chat, payment and SSO embeds keep their
    // timeupdate messages even when the switch below is on. Same-origin frames are muted only when
    // they are the media frame, or when they cannot be inspected at all.
    const isWatchedPlayerFrame = (source, origin) => {
        if (!source || source === window) return false;
        if (origin && origin !== location.origin) return false;
        const frames = document.querySelectorAll?.('iframe') || [];
        for (const frame of frames) {
            let frameWindow;
            try {
                frameWindow = frame.contentWindow;
            } catch {
                frameWindow = null;
            }
            if (!frameWindow || frameWindow !== source) continue;
            try {
                return !!frameWindow.document?.querySelector?.('video, audio');
            } catch {
                // Opaque frame: not provably the player, so its messages are left alone.
                return false;
            }
        }
        // Nested frame (not a direct child of this document) or a host without iframe nodes.
        return true;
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
    // allowlisted quality types) and re-validate/clamp downstream (known quality levels, https
    // URL via URL parsing in handleAttachHls, seek clamped to duration) so forged/malformed
    // payloads are ignored or harmlessly clamped, without breaking the legitimate protocol.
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
        try {
            const parsed = new URL(url);
            return (parsed.protocol === 'https:' || parsed.protocol === 'http:') && !!parsed.hostname && !parsed.username && !parsed.password;
        } catch {
            return false;
        }
    };
    // Exact payload keys per bridge command: a forged message smuggling extra fields
    // (e.g. a url on destroy-hls) is malformed for that command and ignored. This cannot
    // authenticate the sender (see residual note above), it only narrows the forgeable shape.
    const BRIDGE_PAYLOAD_KEYS = {
        'fvp-page-get-quality': new Set(['source', 'type']),
        'fvp-page-set-quality': new Set(['source', 'type', 'item']),
        'fvp-page-attach-hls': new Set(['source', 'type', 'url']),
        'fvp-page-destroy-hls': new Set(['source', 'type']),
        'fvp-page-suspend-guards': new Set(['source', 'type']),
        'fvp-page-seek': new Set(['source', 'type', 'time', 'ratio']),
        'fvp-page-guard-mode': new Set(['source', 'type', 'active'])
    };
    const hasOnlyBridgeKeys = (data) => {
        const allowed = BRIDGE_PAYLOAD_KEYS[data.type];
        return !!allowed && Object.keys(data).every((key) => allowed.has(key));
    };
    window.addEventListener('message', (e) => {
        if (!e || !e.data || typeof e.data !== 'object' || Array.isArray(e.data)) return;
        if (e.source !== window || e.data.source !== FVP_IFRAME_BRIDGE) return;
        // Same-window legitimate posters report this window's origin; a foreign origin
        // (e.g. a sandboxed/opaque poster) is never a legitimate bridge sender.
        if (e.origin && e.origin !== 'null' && e.origin !== location.origin) return;
        if (!hasOnlyBridgeKeys(e.data)) return;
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
            if (typeof e.data.active === 'boolean') guardModeActive = e.data.active;
        }
    });
})();
