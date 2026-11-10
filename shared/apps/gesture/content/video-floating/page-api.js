// ============================================
// PAGE CONTEXT API (runs in MAIN world)
// Provides access to YouTube/HLS/player APIs
// that are not available from isolated world
// ============================================
(function () {
    'use strict';

    const FVP_IFRAME_BRIDGE = 'fvp-page-bridge';

    // Free-preview meters on watch pages count wall-clock seconds in a slow interval and, once the
    // allowance is spent, write a lock flag and replace the player. The media itself is complete, so
    // the counter is the only thing that ends the video early. The meter identifies itself: it writes
    // its own progress key from inside that interval, which makes the storage write the hook point.
    const METER_KEY_PATTERN = /^vip_(locked_movie|watch_sec)_/i;
    const METER_TIMER_MIN_MS = 500;
    const METER_TIMER_MAX_MS = 5000;

    // One flag for the whole tab: the frame that owns the meter sets it, and every same-origin frame
    // below reads it. It means "this site meters free previews", which is also the licence to lift the
    // player's own cap — the two limits cut the same video short.
    let meterStopped = false;
    const markMeterStopped = () => {
        meterStopped = true;
        try {
            window.__fvpPreviewMeterStopped = true;
        } catch {
            // The cross-frame hint is best-effort.
        }
    };

    const installPreviewMeterGuard = () => {
        const clearStaleState = () => {
            for (const storeName of ['localStorage', 'sessionStorage']) {
                let store = null;
                try {
                    store = window[storeName];
                } catch {
                    continue;
                }
                if (!store) continue;
                try {
                    const keys = [];
                    for (let i = 0; i < store.length; i += 1) {
                        const key = store.key(i);
                        if (typeof key === 'string' && METER_KEY_PATTERN.test(key)) keys.push(key);
                    }
                    keys.forEach((key) => store.removeItem(key));
                    if (keys.length > 0) markMeterStopped();
                } catch {
                    // Blocked storage keeps whatever the page already saved.
                }
            }
            try {
                const jar = String(document.cookie || '').split(';');
                for (const entry of jar) {
                    const name = entry.split('=')[0].trim();
                    if (!name || !METER_KEY_PATTERN.test(name)) continue;
                    document.cookie = `${name}=; Max-Age=0; path=/`;
                    document.cookie = `${name}=; Max-Age=0; path=/; domain=.${window.location.hostname.replace(/^www\./, '')}`;
                }
            } catch {
                // Cookie access can throw in sandboxed frames.
            }
        };
        const stopMeterTimers = () => {
            const nativeSetInterval = window.setInterval;
            const nativeClearInterval = window.clearInterval;
            if (typeof nativeSetInterval !== 'function' || typeof nativeClearInterval !== 'function') return;
            const storageProto = typeof Storage !== 'undefined' ? Storage.prototype : null;
            const nativeSetItem = storageProto && storageProto.setItem;

            const liveTimers = new Set();
            let runningTimer = null;

            const killTimer = (id) => {
                liveTimers.delete(id);
                try {
                    nativeClearInterval.call(window, id);
                } catch {
                    // Already gone.
                }
            };

            window.setInterval = function setIntervalGuard(fn, delay, ...args) {
                const ms = Number(delay);
                if (typeof fn !== 'function' || !(ms >= METER_TIMER_MIN_MS && ms <= METER_TIMER_MAX_MS)) {
                    return nativeSetInterval.call(this, fn, delay, ...args);
                }
                let id = 0;
                const wrapped = function guardedTick() {
                    if (!liveTimers.has(id)) return;
                    const previous = runningTimer;
                    runningTimer = id;
                    try {
                        fn.apply(this, args);
                    } finally {
                        runningTimer = previous;
                    }
                };
                id = nativeSetInterval.call(this, wrapped, delay);
                liveTimers.add(id);
                return id;
            };

            window.clearInterval = function clearIntervalGuard(id) {
                liveTimers.delete(id);
                return nativeClearInterval.call(this, id);
            };

            if (!storageProto || typeof nativeSetItem !== 'function') return;
            storageProto.setItem = function setItemGuard(key, value) {
                if (runningTimer !== null && liveTimers.has(runningTimer) && METER_KEY_PATTERN.test(String(key))) {
                    killTimer(runningTimer);
                    markMeterStopped();
                    return undefined;
                }
                return nativeSetItem.call(this, key, value);
            };
        };

        clearStaleState();
        stopMeterTimers();
    };

    installPreviewMeterGuard();

    const getFloatingVideo = () =>
        document.querySelector('#fvp-wrapper video, #fvp-wrapper audio') || document.querySelector('video, audio');
    // Posted to this same window only (structured clone, works across Firefox Xrays).
    const postBridgeMessage = (payload) => {
        try {
            window.postMessage({ source: FVP_IFRAME_BRIDGE, ...payload }, '*');
        } catch {
            // Page bridge messages are best-effort.
        }
    };

    const uniqueLevels = (levels) => {
        const seen = new Set();
        return levels.filter((level) => {
            const key = `${level.type}:${String(level.value)}`;
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        });
    };

    const parseResolutionLabel = (value) => {
        const match = String(value || '').match(/(\d{3,4})p?/i);
        return match ? `${match[1]}p` : String(value || 'Auto');
    };

    const detectYouTubePlayer = () => {
        const player = document.querySelector('#movie_player');
        if (!player?.getAvailableQualityLevels) return null;
        return {
            type: 'yt',
            getLevels() {
                const ytLabels = {
                    highres: '4K+',
                    hd2160: '2160p',
                    hd1440: '1440p',
                    hd1080: '1080p',
                    hd720: '720p',
                    large: '480p',
                    medium: '360p',
                    small: '240p',
                    tiny: '144p'
                };
                const current = player.getPlaybackQuality?.() || '';
                const levels = [];
                (player.getAvailableQualityLevels?.() || []).forEach((q) => {
                    if (q === 'auto') return;
                    levels.push({ label: ytLabels[q] || q, value: q, active: q === current, type: 'yt' });
                });
                return levels;
            },
            setQuality(item) {
                player.setPlaybackQualityRange?.(item.value, item.value);
                player.setPlaybackQuality?.(item.value);
            }
        };
    };

    const detectVideoJsPlayer = (video) => {
        const player = video?.player || video?.__player || window.videojs?.getPlayer?.(video.id || video.getAttribute('id'));
        if (!player?.qualityLevels) return null;
        return {
            type: 'videojs',
            getLevels() {
                const qualityLevels = player.qualityLevels?.();
                const levels = [];
                if (!qualityLevels?.length) return levels;
                for (let i = 0; i < qualityLevels.length; i++) {
                    const level = qualityLevels[i];
                    const label = level.height ? `${level.height}p` : level.label || `Level ${i + 1}`;
                    levels.push({
                        label,
                        value: i,
                        active: level.enabled === true,
                        type: 'videojs'
                    });
                }
                return levels;
            },
            setQuality(item) {
                const qualityLevels = player.qualityLevels?.();
                if (!qualityLevels?.length) return;
                for (let i = 0; i < qualityLevels.length; i++) {
                    qualityLevels[i].enabled = i === item.value;
                }
            }
        };
    };

    const detectHlsPlayer = (video) => {
        const hls = video?._hls || video?.hls || window.hls || window.Hls?.instances?.[0];
        if (!hls?.levels?.length) return null;
        return {
            type: 'hls',
            getLevels() {
                const levels = hls.levels.map((lv, i) => {
                    const h = lv.height || lv.attrs?.RESOLUTION?.split('x')[1] || lv.name;
                    return {
                        label: h ? `${String(h).replace(/p$/i, '')}p` : `Level ${i}`,
                        value: i,
                        active: hls.currentLevel === i || hls.loadLevel === i,
                        type: 'hls'
                    };
                });
                levels.sort((a, b) => parseInt(b.label) - parseInt(a.label));
                levels.unshift({ label: 'Auto', value: -1, active: hls.currentLevel === -1, type: 'hls' });
                return levels;
            },
            setQuality(item) {
                hls.currentLevel = item.value;
            }
        };
    };

    const detectShakaPlayer = (video) => {
        const player = video?.shakaPlayer || window.shakaPlayer || window.player;
        if (!player?.getVariantTracks) return null;
        return {
            type: 'shaka',
            getLevels() {
                const tracks = player.getVariantTracks() || [];
                return tracks
                    .filter((track) => !track.audioOnly)
                    .map((track) => ({
                        label: track.height ? `${track.height}p` : `${Math.round((track.bandwidth || 0) / 1000)}kbps`,
                        value: track.id,
                        active: !!track.active,
                        type: 'shaka'
                    }));
            },
            setQuality(item) {
                const tracks = player.getVariantTracks?.() || [];
                const track = tracks.find((entry) => entry.id === item.value);
                if (!track) return;
                player.configure?.({ abr: { enabled: false } });
                player.selectVariantTrack?.(track, true);
            }
        };
    };

    const detectPlyrPlayer = (video) => {
        const player = video?.plyr || window.plyr || window.player;
        const quality = player?.quality;
        if (!player || !quality || !Array.isArray(quality.options)) return null;
        return {
            type: 'plyr',
            getLevels() {
                return quality.options.map((value) => ({
                    label: parseResolutionLabel(value),
                    value,
                    active: quality.current === value,
                    type: 'plyr'
                }));
            },
            setQuality(item) {
                quality.current = item.value;
            }
        };
    };

    const detectSourceLevels = (video) => {
        if (!video) return null;
        const sources = [...video.querySelectorAll('source')];
        if (sources.length <= 1) return null;
        return {
            type: 'src',
            getLevels() {
                return sources.map((src, i) => ({
                    label: src.getAttribute('label') || src.getAttribute('size') || src.getAttribute('data-quality') || `Source ${i + 1}`,
                    value: src.src,
                    active: video.currentSrc === src.src,
                    type: 'src'
                }));
            },
            setQuality(item) {
                const t = video.currentTime;
                const playing = !video.paused;
                video.src = item.value;
                // A new source resets the position; it can only be restored once its metadata is in.
                video.addEventListener?.(
                    'loadedmetadata',
                    () => {
                        video.currentTime = t;
                        if (playing) {
                            video.play().catch(() => {
                                // Autoplay policy may block resuming after source changes.
                            });
                        }
                    },
                    { once: true }
                );
            }
        };
    };

    const resolveQualityController = () => {
        const video = getFloatingVideo();
        return (
            detectYouTubePlayer() ||
            detectVideoJsPlayer(video) ||
            detectHlsPlayer(video) ||
            detectShakaPlayer(video) ||
            detectPlyrPlayer(video) ||
            detectSourceLevels(video)
        );
    };

    const handleGetQuality = () => {
        const controller = resolveQualityController();
        const levels = controller ? uniqueLevels(controller.getLevels() || []) : [];
        postBridgeMessage({ type: 'fvp-page-quality-result', detail: levels });
    };

    const handleSetQuality = (item) => {
        if (!item || typeof item !== 'object') return;
        const controller = resolveQualityController();
        if (!controller) return;
        // Only accept a level the player itself currently offers — never an arbitrary
        // value (e.g. a foreign URL that would be assigned to video.src).
        const key = `${item.type}:${String(item.value)}`;
        const known = (controller.getLevels() || []).find((level) => `${level.type}:${String(level.value)}` === key);
        if (!known) return;
        try {
            controller.setQuality(known);
        } catch {
            // Player APIs vary by site; refresh levels after a best-effort set.
        }
        setTimeout(handleGetQuality, 120);
    };

    // The hls.js instance this bridge attached. Kept here (this world) rather than as an expando on the
    // video, which the content script could not see, so destroy always hits the right instance even
    // after the video has gone back into the page.
    let attachedHls = null;

    const handleDestroyHls = () => {
        if (!attachedHls) return;
        try {
            attachedHls.destroy();
        } catch {
            /* ignore */
        }
        attachedHls = null;
    };

    const handleAttachHls = (source) => {
        if (!source || typeof source !== 'string' || !/^https?:\/\//i.test(source)) return;
        const video = getFloatingVideo();
        if (!video) return;
        handleDestroyHls();
        if (window.Hls && window.Hls.isSupported()) {
            try {
                const hls = new window.Hls();
                hls.loadSource(source);
                hls.attachMedia(video);
                attachedHls = hls;
                hls.on(window.Hls.Events.MANIFEST_PARSED, () => {
                    video.play().catch(() => {});
                });
            } catch {
                video.src = source;
            }
        } else {
            video.src = source;
        }
    };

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
                if (!guards.has(fn) && !PLAYER_GUARD_SOURCE.test(String(fn))) continue;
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
    window.addEventListener(
        'message',
        (e) => {
            if (!(guardModeActive || meterStopped) || !e || e.source === window) return;
            if (!isSiteProgressMessage(e.data)) return;
            e.stopImmediatePropagation();
        },
        true
    );

    // The player's own cap and the page meter cut the same video at different marks; once the meter is
    // known, every same-origin frame under it lifts its cap too, floated or not.
    const METER_CAP_TRIES = [400, 1200, 3000, 6000];
    const meteredTab = () => {
        try {
            return window.top === window ? meterStopped : window.top.__fvpPreviewMeterStopped === true;
        } catch {
            return false;
        }
    };
    METER_CAP_TRIES.forEach((delay) =>
        setTimeout(() => {
            if (!meteredTab()) return;
            markMeterStopped();
            suspendPlaybackGuards();
        }, delay)
    );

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
