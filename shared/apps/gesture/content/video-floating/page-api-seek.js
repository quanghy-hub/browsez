    const clampSeekTime = (value, max) => Math.min(Math.max(0, value), Math.max(0, max));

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
        const media = resolveSeekMedia();
        if (!media || typeof media.currentTime !== 'number') return;
        const duration = Number.isFinite(media.duration) && media.duration > 0 ? media.duration : 0;
        if (duration <= 0) return;
        const ratio = Number(payload && payload.ratio);
        const absolute = Number(payload && payload.time);
        const requested = Number.isFinite(absolute) && absolute >= 0 ? absolute : (Number.isFinite(ratio) ? ratio : 0) * duration;
        const target = clampSeekTime(requested, duration - 0.15);
        const hls = window.hlsInstance || null;
        try {
            media.currentTime = target;
        } catch {
            return;
        }
        nudgeHls(hls, target);
        setTimeout(() => {
            if (Math.abs(media.currentTime - target) <= 1.5) return;
            try {
                media.currentTime = target;
            } catch {
                return;
            }
            nudgeHls(hls, target);
        }, 700);
    };
