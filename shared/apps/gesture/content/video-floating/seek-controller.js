(() => {
    const ext = globalThis.GestureExtension;
    const videoFloating = (ext.videoFloating = ext.videoFloating || {});

    videoFloating.createSeekController = (ctx, deps) => {
        const { $, clamp, formatTime } = deps;

        // Live streams report duration === Infinity; ratio * Infinity throws in Chromium (and would
        // wedge seek state), so only a finite, positive duration is seekable.
        const getActiveSeekDuration = () => {
            const duration = ctx.floatedIframe ? ctx.iframePlaybackState.duration || 0 : ctx.curVid?.duration || 0;
            return Number.isFinite(duration) && duration > 0 ? duration : 0;
        };
        const renderSeekPreview = (ratio) => {
            const seek = $('fvp-seek');
            if (seek) seek.value = Math.round(clamp(ratio, 0, 1) * 10000);
            const duration = getActiveSeekDuration();
            const currentTime = duration > 0 ? clamp(ratio, 0, 1) * duration : 0;
            const td = $('fvp-time-display');
            if (td) td.textContent = `${formatTime(currentTime)}/${formatTime(duration)}`;
        };
        let seekResetTimer = 0;

        const flushPendingSeek = (force = false) => {
            ctx.state.seekApplyRaf = 0;
            if (ctx.state.pendingSeekRatio === null) return;
            // NaN ratio (unparsable slider value) must never be posted to the iframe.
            if (!Number.isFinite(ctx.state.pendingSeekRatio)) {
                ctx.state.pendingSeekRatio = null;
                return;
            }
            const ratio = clamp(ctx.state.pendingSeekRatio, 0, 1);
            const now = performance.now();
            if (!force && now - ctx.state.lastSeekCommitAt < 70) {
                ctx.state.seekApplyRaf = requestAnimationFrame(() => flushPendingSeek(false));
                return;
            }
            ctx.state.lastSeekCommitAt = now;
            if (!force) ctx.state.pendingSeekRatio = null;
            if (ctx.floatedIframe) {
                deps.postToFloatedIframe({ command: 'seek-to-ratio', ratio });
            } else if (Number.isFinite(ctx.curVid?.duration) && ctx.curVid.duration > 0) {
                try {
                    ctx.curVid.currentTime = ratio * ctx.curVid.duration;
                } catch {
                    // A non-finite/throwing assignment must not wedge seek state.
                }
            }
        };
        const scheduleSeekApply = (ratio) => {
            ctx.state.pendingSeekRatio = ratio;
            ctx.state.seekPreviewRatio = ratio;
            renderSeekPreview(ratio);
            if (ctx.state.seekApplyRaf) return;
            ctx.state.seekApplyRaf = requestAnimationFrame(() => flushPendingSeek(false));
        };
        const endSeekInteraction = () => {
            ctx.state.seekDragActive = false;
            try {
                if (ctx.state.seekApplyRaf) {
                    cancelAnimationFrame(ctx.state.seekApplyRaf);
                    ctx.state.seekApplyRaf = 0;
                }
                if (ctx.state.pendingSeekRatio !== null) {
                    flushPendingSeek(true);
                    ctx.state.pendingSeekRatio = null;
                }
            } finally {
                // Keep isSeeking = true and preserve seekPreviewRatio briefly so the player catches up
                // without snapping back to the old playback position. Runs even if the final flush
                // threw, so seek state can never wedge.
                clearTimeout(seekResetTimer);
                seekResetTimer = setTimeout(() => {
                    seekResetTimer = 0;
                    if (!ctx.state.seekDragActive) {
                        ctx.state.isSeeking = false;
                        ctx.state.seekPreviewRatio = null;
                    }
                }, 400);
            }
        };

        const bind = () => {
            const seekEl = $('fvp-seek');
            if (!seekEl) return () => {};

            const handleInput = () => {
                ctx.state.isSeeking = true;
                ctx.state.seekDragActive = true;
                const ratio = parseFloat(seekEl.value) / 10000;
                scheduleSeekApply(ratio);
            };

            const handleChange = () => {
                const ratio = parseFloat(seekEl.value) / 10000;
                ctx.state.pendingSeekRatio = ratio;
                endSeekInteraction();
            };

            seekEl.addEventListener('input', handleInput);
            seekEl.addEventListener('change', handleChange);

            return () => {
                clearTimeout(seekResetTimer);
                seekResetTimer = 0;
                seekEl.removeEventListener('input', handleInput);
                seekEl.removeEventListener('change', handleChange);
            };
        };

        return {
            bind,
            renderSeekPreview,
            endSeekInteraction
        };
    };
})();
