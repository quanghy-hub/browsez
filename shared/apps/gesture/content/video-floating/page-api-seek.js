    const clampSeekTime = (value, max) => Math.min(Math.max(0, value), Math.max(0, max));

    // The HLS instance this bridge attached (page-api-quality.js, same bundle scope) restarts
    // after a seek just like the site's own instance; fall back to window.hlsInstance.
    const resolveSeekHls = () => {
        try {
            if (typeof attachedHls !== 'undefined' && attachedHls) return attachedHls;
        } catch {
            // attachedHls lives in an earlier section of the bundle and may not be loaded yet.
        }
        return window.hlsInstance || null;
    };

    // The 700ms confirmation is cancellable: a newer seek, unfloat (guard-mode off) or HLS
    // destroy bumps the generation and clears the timer, so a stale confirmation can never
    // re-seek media the user has since moved elsewhere.
    let seekConfirmTimer = null;
    let seekGeneration = 0;
    const cancelPendingSeekConfirm = () => {
        seekGeneration += 1;
        if (seekConfirmTimer !== null) {
            try {
                clearTimeout(seekConfirmTimer);
            } catch {
                // The generation check in the callback still invalidates it.
            }
            seekConfirmTimer = null;
        }
    };

    const resolveSeekMedia = () => {
        const art = window.artInstance;
        if (art && art.video) return art.video;
        return getFloatingVideo();
    };

    const nudgeHls = (hls, position) => {
        if (!hls || typeof hls.startLoad !== 'function') return;
        try {
            hls.startLoad(Math.max(0, position));
        } catch {
            // Players that expose startLoad with a different signature keep the plain seek.
        }
    };

    // The player clamps forward seeks in its own seek handler, and hls.js can stall after a jump
    // until the loader is restarted at the new position. Both are handled here: set the position,
    // restart segment loading there, then confirm the position held.
    const applySeek = (payload) => {
        // Strict shape (defense in depth; the bridge receiver validates too): payload must be a
        // non-array object carrying a finite-number `time` (>= 0) and/or finite-number `ratio`.
        // String/NaN/Infinity/malformed seeks are ignored rather than coerced. Out-of-range
        // positions are still clamped to the duration below.
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return;
        const hasTime = payload.time !== undefined;
        const hasRatio = payload.ratio !== undefined;
        if (!hasTime && !hasRatio) return;
        if (hasTime && (typeof payload.time !== 'number' || !Number.isFinite(payload.time) || payload.time < 0)) return;
        if (hasRatio && (typeof payload.ratio !== 'number' || !Number.isFinite(payload.ratio))) return;
        const media = resolveSeekMedia();
        if (!media || typeof media.currentTime !== 'number') return;
        const duration = Number.isFinite(media.duration) && media.duration > 0 ? media.duration : 0;
        if (duration <= 0) return;
        const requested = hasTime ? payload.time : payload.ratio * duration;
        const target = clampSeekTime(requested, duration - 0.15);
        try {
            media.currentTime = target;
        } catch {
            return;
        }
        cancelPendingSeekConfirm();
        const generation = seekGeneration;
        nudgeHls(resolveSeekHls(), target);
        seekConfirmTimer = setTimeout(() => {
            if (generation !== seekGeneration) return;
            seekConfirmTimer = null;
            if (resolveSeekMedia() !== media) return;
            if (typeof media.currentTime !== 'number' || Math.abs(media.currentTime - target) <= 1.5) return;
            try {
                media.currentTime = target;
            } catch {
                return;
            }
            nudgeHls(resolveSeekHls(), target);
        }, 700);
    };
