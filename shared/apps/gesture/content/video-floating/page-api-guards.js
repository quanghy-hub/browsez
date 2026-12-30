    // Some embed players keep a client-side preview cap: a set of listeners on the player
    // instance that pause playback at N seconds and revert any forward seek. The media itself is
    // a normal full-length manifest, so lifting the cap means detaching exactly those entries.
    // They stay detached: re-attaching on unfloat would snap playback back to the cap on the very
    // next timeupdate, which reads as the extension breaking the player.
    const PLAYER_GUARD_EVENTS = ['seek', 'video:seeking', 'video:seeked', 'video:timeupdate', 'video:pause'];
    const PLAYER_GUARD_SOURCE = /checkSeekLimit|maxWatchedTime/;
    const MAX_GUARD_ATTEMPTS = 10;
    const GUARD_RETRY_MS = 500;

    const guardsHandled = new WeakSet();
    let guardAttempts = 0;
    let guardTimer = null;

    const scheduleGuardRetry = () => {
        if (guardTimer || guardAttempts >= MAX_GUARD_ATTEMPTS) return;
        guardAttempts += 1;
        guardTimer = setTimeout(() => {
            guardTimer = null;
            suspendPlaybackGuards();
        }, GUARD_RETRY_MS);
    };

    // The cap function is registered on several events; the pair that is always present is
    // (seek, video:seeked), so identity across those two lists identifies it without reading
    // source text. Source matching then catches the wrapped variants around it.
    const findGuardFns = (table) => {
        const seeked = new Set((table['video:seeked'] || []).map((entry) => entry && entry.fn));
        return new Set((table.seek || []).map((entry) => entry && entry.fn).filter((fn) => typeof fn === 'function' && seeked.has(fn)));
    };

    let guardKeepAliveTimer = null;
    let guardKeepAliveRuns = 0;

    // A player that rebuilds itself hands out a fresh instance with the cap re-attached, so after
    // the first successful detach the sweep keeps running for a while. The situation is temporary
    // by nature; after GUARD_KEEPALIVE_RUNS the player has settled.
    const GUARD_KEEPALIVE_MS = 1500;
    const GUARD_KEEPALIVE_RUNS = 12;

    const sweepGuards = (art) => {
        const table = art && art.e;
        if (!table || typeof table !== 'object' || typeof art.off !== 'function') return 0;
        const guards = findGuardFns(table);
        let removed = 0;
        for (const eventName of PLAYER_GUARD_EVENTS) {
            for (const entry of [...(table[eventName] || [])]) {
                const fn = entry && entry.fn;
                if (typeof fn !== 'function') continue;
                let fnSource = '';
                try {
                    fnSource = String(fn);
                } catch {
                    fnSource = '';
                }
                if (!guards.has(fn) && !PLAYER_GUARD_SOURCE.test(fnSource)) continue;
                try {
                    art.off(eventName, fn);
                    removed += 1;
                } catch {
                    // A player that refuses the detach keeps its cap; nothing else to do here.
                }
            }
        }
        return removed;
    };

    const keepGuardsOff = () => {
        if (guardKeepAliveTimer) return;
        guardKeepAliveTimer = setInterval(() => {
            if (document.hidden) return;
            guardKeepAliveRuns += 1;
            const art = window.artInstance;
            if (!art) return;
            if (sweepGuards(art) > 0) guardsHandled.add(art);
            if (guardKeepAliveRuns >= GUARD_KEEPALIVE_RUNS) {
                clearInterval(guardKeepAliveTimer);
                guardKeepAliveTimer = null;
            }
        }, GUARD_KEEPALIVE_MS);
    };

    function suspendPlaybackGuards() {
        const art = window.artInstance;
        const table = art && art.e;
        if (!art || typeof art.off !== 'function' || !table || typeof table !== 'object') {
            // Nothing to lift unless the player library is still loading; pages without it never retry.
            if (!window.Artplayer) return;
            scheduleGuardRetry();
            return;
        }
        if (guardsHandled.has(art)) return;
        if (sweepGuards(art) > 0) {
            guardsHandled.add(art);
            keepGuardsOff();
            return;
        }
        scheduleGuardRetry();
    }
