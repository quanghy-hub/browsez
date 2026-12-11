    // A site that meters free previews also locks through the progress stream: any reported position
    // at or past the allowance ends the video. The meter that this file stops is the same site, so
    // its progress stream is muted for the rest of the page's life, floated or not.
    let guardModeActive = false;
    const isSiteProgressMessage = (data) => {
        if (!data || typeof data !== 'object') return false;
        const type = data.type || data.event;
        if (type === 'PLAYER_PROGRESS' || type === 'timeupdate') return true;
        const currentTime = Number(data.currentTime);
        return Number.isFinite(currentTime) && currentTime > 0;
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
    // it was what let a site mute every frame's messages.
    //
    // Detection lives above (noteMeter): it reads the meter's key and never installs a hook.
    const meteredTab = () => {
        try {
            return window.top === window ? meterStopped : window.top.__fvpPreviewMeterStopped === true;
        } catch {
            return false;
        }
    };

    // Content script <-> page world talk only over same-window postMessage with the bridge
    // marker; CustomEvent.detail objects are unreadable across Firefox Xrays.
    window.addEventListener('message', (e) => {
        if (!e || !e.data || typeof e.data !== 'object') return;
        if (e.source !== window || e.data.source !== FVP_IFRAME_BRIDGE) return;
        if (e.data.type === 'fvp-page-get-quality') {
            handleGetQuality();
        } else if (e.data.type === 'fvp-page-set-quality' && e.data.item && typeof e.data.item === 'object') {
            handleSetQuality(e.data.item);
        } else if (e.data.type === 'fvp-page-attach-hls' && typeof e.data.url === 'string') {
            handleAttachHls(e.data.url);
        } else if (e.data.type === 'fvp-page-destroy-hls') {
            handleDestroyHls();
        } else if (e.data.type === 'fvp-page-suspend-guards') {
            suspendPlaybackGuards();
        } else if (e.data.type === 'fvp-page-seek') {
            applySeek(e.data);
        } else if (e.data.type === 'fvp-page-guard-mode') {
            guardModeActive = e.data.active === true;
        }
    });
})();
